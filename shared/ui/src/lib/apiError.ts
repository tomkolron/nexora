/**
 * A message to show the user for a failed API call: the backend's text when
 * it sent one (`{ error: code, message }` from newer endpoints, `{ error }`
 * from older ones), otherwise what went wrong in transit.
 */
export function apiErrorMessage(e: unknown, fallback: string): string {
  const err = e as { response?: { status?: number; data?: { error?: unknown; message?: unknown } }; message?: string };
  const data = err?.response?.data;
  for (const msg of [data?.message, data?.error]) {
    if (typeof msg === 'string' && msg.trim()) return msg;
  }
  if (err?.response?.status === 401) return 'Your session has expired — sign in again.';
  if (err && !err.response && err.message) return `Couldn't reach the server (${err.message}).`;
  return fallback;
}
