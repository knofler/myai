// Work's three tabs (dashboard redesign phase 5, operator GO 2026-10-21): Queue,
// Schedule, Stuck — down from nine (Up Next, Running, Needs You, Scheduled
// Runs, Recurring, 10-Day Plans, Dead Letter, Runner Leases, Blockers). Every
// old ?tab= id keeps working: it resolves to the tab that now holds it plus the
// section to open first, so saved views, Today's links, the command palette and
// bookmarks land where they used to point. Pure logic — the page renders it.

export type WorkTab = 'queue' | 'schedule' | 'stuck';

export type WorkSection =
  | 'pending'
  | 'running'
  | 'runners'
  | 'runs'
  | 'recurring'
  | 'plans'
  | 'review'
  | 'retries'
  | 'blockers';

export interface WorkTabRoute {
  tab: WorkTab;
  section?: WorkSection;
}

export const WORK_TABS: readonly WorkTab[] = ['queue', 'schedule', 'stuck'];

/** Old tab id → where it lives now. */
export const LEGACY_WORK_TABS: Record<string, WorkTabRoute> = {
  queue: { tab: 'queue', section: 'pending' },
  orchestration: { tab: 'queue', section: 'running' },
  leases: { tab: 'queue', section: 'runners' },
  schedules: { tab: 'schedule', section: 'runs' },
  recurring: { tab: 'schedule', section: 'recurring' },
  plans: { tab: 'schedule', section: 'plans' },
  review: { tab: 'stuck', section: 'review' },
  deadletter: { tab: 'stuck', section: 'retries' },
  blockers: { tab: 'stuck', section: 'blockers' },
};

const SECTIONS_OF: Record<WorkTab, readonly WorkSection[]> = {
  queue: ['pending', 'running', 'runners'],
  schedule: ['runs', 'recurring', 'plans'],
  stuck: ['review', 'retries', 'blockers'],
};

/** Resolve ?tab= (new or old id) and an optional ?section= to a route.
 *  Unknown values fall back to Queue, never to a blank board. */
export function resolveWorkTab(requested?: string, section?: string): WorkTabRoute {
  const route: WorkTabRoute =
    requested && (WORK_TABS as readonly string[]).includes(requested)
      ? { tab: requested as WorkTab }
      : (requested && LEGACY_WORK_TABS[requested]) || { tab: 'queue' };
  if (section && (SECTIONS_OF[route.tab] as readonly string[]).includes(section)) {
    return { tab: route.tab, section: section as WorkSection };
  }
  return route;
}

/** The sections of a tab, the requested one first (it renders open). */
export function orderedSections(route: WorkTabRoute): WorkSection[] {
  const all = [...SECTIONS_OF[route.tab]];
  if (!route.section) return all;
  return [route.section, ...all.filter((s) => s !== route.section)];
}
