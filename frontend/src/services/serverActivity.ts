/**
 * What the app can tell about the server without asking it: which requests are
 * still waiting, and how long ago the server last answered.
 *
 * There is no "asleep" signal to read, because any question wakes the server.
 * A slow request after a long quiet spell is taken as the server waking up; any
 * other slow request is only slow.
 */

/** Past this, a request is slow enough to mention. */
export const SLOW_REQUEST_MS = 1500;
/** With no answer for this long, the server has probably gone to sleep. */
export const QUIET_SPELL_MS = 10 * 60_000;

export type ServerActivity = "idle" | "slow" | "waking";

interface PendingRequest {
  /** It was sent after a quiet spell. */
  afterQuietSpell: boolean;
  slow: boolean;
}

const pending = new Set<PendingRequest>();
const listeners = new Set<() => void>();
let lastAnswerAt: number | null = null;
let activity: ServerActivity = "idle";

function update(): void {
  const slow = [...pending].filter((r) => r.slow);
  const next = slow.some((r) => r.afterQuietSpell) ? "waking" : slow.length > 0 ? "slow" : "idle";
  if (next === activity) return;
  activity = next;
  listeners.forEach((listener) => listener());
}

/** True once the server has answered on this load, but not for a while. */
export function isAfterQuietSpell(): boolean {
  return lastAnswerAt !== null && Date.now() - lastAnswerAt >= QUIET_SPELL_MS;
}

export function hasPendingRequests(): boolean {
  return pending.size > 0;
}

/** Follows one request, retries included. Call the returned function when it ends. */
export function trackRequest(): () => void {
  const request: PendingRequest = { afterQuietSpell: isAfterQuietSpell(), slow: false };
  pending.add(request);
  const timer = setTimeout(() => {
    request.slow = true;
    update();
  }, SLOW_REQUEST_MS);
  return () => {
    clearTimeout(timer);
    pending.delete(request);
    update();
  };
}

/** The app itself replied, whatever it said (not a gateway in front of it). */
export function recordServerAnswer(): void {
  lastAnswerAt = Date.now();
}

export function getServerActivity(): ServerActivity {
  return activity;
}

export function subscribeToServerActivity(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}
