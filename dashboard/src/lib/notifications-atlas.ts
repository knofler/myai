// Notifications on the HOSTED app (coordinator spec 2026-10-28: the bell, the
// list, preferences and phone push all work from Vercel, which can't reach the
// gateway on the Mac). The gateway owns delivery — it records every event to
// Atlas (`notifications`) and sends Web Push with the VAPID private key that
// never leaves the Mac. This module is the dashboard's Atlas half:
//  - preferences read/write (`notificationprefs`), validated like the gateway
//    (runtime/src/notifications/preferences.ts — duplicated per app, as
//    worker-lanes-atlas.ts does; the gateway picks a change up within its 30s
//    cache);
//  - push subscriptions (`pushsubscriptions`), so a phone that subscribes on
//    the hosted app is one the gateway pushes to;
//  - the VAPID PUBLIC key from the Vercel env (VAPID_PUBLIC_KEY) — public by
//    design; the private key is only ever in the gateway's env.
// Server-only (mongoose).
import mongoose from 'mongoose';
import { connectDB } from '@/lib/db';
import { tenantFilter } from '@/lib/tenant-cookie';

export const EVENT_FAMILIES = ['operator', 'task', 'plan', 'runner', 'dispatch', 'message', 'other'] as const;

export interface NotificationPrefs {
  inApp: boolean;
  push: boolean;
  email: boolean;
  slack: boolean;
  slackWebhookUrl?: string;
  events: Record<string, boolean>;
  quietStart?: string;
  quietEnd?: string;
}

export const DEFAULT_PREFS: NotificationPrefs = {
  inApp: true,
  push: true,
  email: false,
  slack: false,
  events: Object.fromEntries(EVENT_FAMILIES.map((f) => [f, true])),
};

const HHMM = /^([01]\d|2[0-3]):[0-5]\d$/;

/** The gateway's sanitizePrefsPatch, rule for rule. Throws a plain message on bad input. */
export function sanitizePrefsPatch(input: unknown): Partial<NotificationPrefs> {
  if (!input || typeof input !== 'object') throw new Error('preferences body must be an object');
  const raw = input as Record<string, unknown>;
  const patch: Partial<NotificationPrefs> = {};
  for (const key of ['inApp', 'push', 'email', 'slack'] as const) {
    if (raw[key] !== undefined) {
      if (typeof raw[key] !== 'boolean') throw new Error(`${key} must be a boolean`);
      patch[key] = raw[key] as boolean;
    }
  }
  if (raw.slackWebhookUrl !== undefined) {
    if (raw.slackWebhookUrl === null || raw.slackWebhookUrl === '') patch.slackWebhookUrl = undefined;
    else if (typeof raw.slackWebhookUrl === 'string' && /^https:\/\/hooks\.slack\.com\/services\//.test(raw.slackWebhookUrl)) patch.slackWebhookUrl = raw.slackWebhookUrl;
    else throw new Error('slackWebhookUrl must be a valid https://hooks.slack.com/services/... URL, or empty to clear');
  }
  if (raw.events !== undefined) {
    if (!raw.events || typeof raw.events !== 'object' || Array.isArray(raw.events)) throw new Error('events must be an object of booleans');
    const events: Record<string, boolean> = {};
    for (const [family, val] of Object.entries(raw.events as Record<string, unknown>)) {
      if (typeof val !== 'boolean') throw new Error(`events.${family} must be a boolean`);
      if ((EVENT_FAMILIES as readonly string[]).includes(family)) events[family] = val;
    }
    patch.events = events;
  }
  for (const key of ['quietStart', 'quietEnd'] as const) {
    if (raw[key] !== undefined) {
      if (raw[key] === null || raw[key] === '') patch[key] = undefined;
      else if (typeof raw[key] === 'string' && HHMM.test(raw[key] as string)) patch[key] = raw[key] as string;
      else throw new Error(`${key} must be "HH:MM" (24h) or empty to clear`);
    }
  }
  return patch;
}

/** A stored prefs document over the defaults (absent families stay enabled). */
export function mergePrefs(doc: Partial<NotificationPrefs> | null | undefined): NotificationPrefs {
  if (!doc) return { ...DEFAULT_PREFS, events: { ...DEFAULT_PREFS.events } };
  return {
    inApp: doc.inApp ?? DEFAULT_PREFS.inApp,
    push: doc.push ?? DEFAULT_PREFS.push,
    email: doc.email ?? DEFAULT_PREFS.email,
    slack: doc.slack ?? DEFAULT_PREFS.slack,
    ...(doc.slackWebhookUrl ? { slackWebhookUrl: doc.slackWebhookUrl } : {}),
    events: { ...DEFAULT_PREFS.events, ...(doc.events ?? {}) },
    ...(doc.quietStart ? { quietStart: doc.quietStart } : {}),
    ...(doc.quietEnd ? { quietEnd: doc.quietEnd } : {}),
  };
}

export function vapidPublicKey(env: Record<string, string | undefined> = process.env): string | undefined {
  return env.VAPID_PUBLIC_KEY?.trim() || undefined;
}

export function isValidSubscription(input: unknown): input is { endpoint: string; keys: { p256dh: string; auth: string } } {
  if (!input || typeof input !== 'object') return false;
  const sub = input as { endpoint?: unknown; keys?: { p256dh?: unknown; auth?: unknown } };
  return typeof sub.endpoint === 'string' && sub.endpoint.startsWith('https://') && sub.endpoint.length < 2048
    && !!sub.keys && typeof sub.keys.p256dh === 'string' && typeof sub.keys.auth === 'string';
}

async function col(name: string) {
  await connectDB();
  const db = mongoose.connection.db;
  if (!db) throw new Error('database not connected');
  return db.collection(name);
}

/** What GET /api/notifications/preferences returns, from Atlas (no Slack URL echo). */
export async function readPrefsAtlas(tenantId: string) {
  const doc = await (await col('notificationprefs')).findOne(tenantFilter(tenantId));
  const prefs = mergePrefs(doc as Partial<NotificationPrefs> | null);
  const { slackWebhookUrl, ...safe } = prefs;
  return {
    ...safe,
    pushConfigured: !!vapidPublicKey(),
    emailConfigured: false,
    slackConfigured: Boolean(slackWebhookUrl),
    subscriptions: await countSubscriptionsAtlas(tenantId),
    hosted: true,
  };
}

export async function writePrefsAtlas(tenantId: string, patch: Partial<NotificationPrefs>) {
  const $set: Record<string, unknown> = { tenantId, updatedAt: new Date() };
  const $unset: Record<string, ''> = {};
  for (const [k, v] of Object.entries(patch)) {
    if (k === 'events') for (const [f, on] of Object.entries(v as Record<string, boolean>)) $set[`events.${f}`] = on;
    else if (v === undefined) $unset[k] = '';
    else $set[k] = v;
  }
  await (await col('notificationprefs')).updateOne(
    { tenantId },
    { $set, ...(Object.keys($unset).length ? { $unset } : {}), $setOnInsert: { createdAt: new Date() } },
    { upsert: true },
  );
  const { subscriptions: _s, ...rest } = await readPrefsAtlas(tenantId);
  return rest;
}

export async function countSubscriptionsAtlas(tenantId: string): Promise<number> {
  try {
    return await (await col('pushsubscriptions')).countDocuments(tenantFilter(tenantId));
  } catch {
    return 0;
  }
}

/** Upsert by endpoint (globally unique), like the gateway's saveSubscription. */
export async function savePushSubscriptionAtlas(tenantId: string, sub: { endpoint: string; keys: { p256dh: string; auth: string } }, userAgent?: string): Promise<number> {
  await (await col('pushsubscriptions')).updateOne(
    { endpoint: sub.endpoint },
    { $set: { tenantId, keys: { p256dh: sub.keys.p256dh, auth: sub.keys.auth }, ...(userAgent ? { userAgent: userAgent.slice(0, 300) } : {}), updatedAt: new Date() }, $setOnInsert: { createdAt: new Date() } },
    { upsert: true },
  );
  return countSubscriptionsAtlas(tenantId);
}

export async function removePushSubscriptionAtlas(tenantId: string, endpoint: string): Promise<boolean> {
  const res = await (await col('pushsubscriptions')).deleteOne({ ...tenantFilter(tenantId), endpoint });
  return (res.deletedCount ?? 0) > 0;
}
