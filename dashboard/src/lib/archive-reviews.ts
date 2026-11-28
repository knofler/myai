// Today › Runner reviews › "Archive everything older than 7 days" — the pure
// half of /api/tasks/archive-reviews (route files may only export handlers).

/** Runner reviews untouched this long are "old" on Today. */
export const REVIEW_ARCHIVE_AGE_DAYS = 7;

/** The notes an archived review keeps: a dated marker, then what was there —
 *  the agent's result text survives, and the marker says it was not reviewed. */
export function archivedNotes(existing: string | undefined, day: string): string {
  const marker = `[archived unreviewed from Today ${day} — older than ${REVIEW_ARCHIVE_AGE_DAYS} days]`;
  return existing ? `${marker} ${existing}` : marker;
}
