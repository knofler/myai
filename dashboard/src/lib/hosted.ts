// Mac-only features on the hosted dashboard — the API-route reply. Copy and
// rationale: lib/mac-only.ts. Features with an Atlas path use it instead
// (status, swarm); these are the ones only a Mac's gateway can serve.
import { NextResponse } from 'next/server';
import { macOnlyMessage } from '@/lib/mac-only';

export { MAC_ONLY_SHORT, macOnlyMessage } from '@/lib/mac-only';

/**
 * The reply for an API route whose gateway call couldn't connect: 503 with
 * `code: 'MAC_ONLY'`, and `error` carrying the sentence the page shows.
 */
export function macOnlyResponse(what: string, extra: Record<string, unknown> = {}): NextResponse {
  return NextResponse.json({ ...extra, code: 'MAC_ONLY', error: macOnlyMessage(what) }, { status: 503 });
}
