/**
 * Where to go after login: a same-origin PATH only. An absolute (https://other.host),
 * protocol-relative (//other.host) or backslash (/\other.host) value would take the installed
 * home-screen app off its origin (iOS then shows browser chrome), and is an open redirect.
 */
export function safeNext(raw: string | null | undefined): string {
  const v = (raw ?? '').trim();
  if (!v.startsWith('/') || v.startsWith('//') || v.startsWith('/\\')) return '/';
  return v;
}
