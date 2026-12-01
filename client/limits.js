/**
 * Recording-length policy for the browser half, kept JSX-free for tests.
 *
 * The take is not supposed to end by surprise: once a recording gets long the
 * label says so, and near the ceiling it counts the seconds down first.
 */

/** Safety ceiling for one take; the Host rejects recordings above its own limit. */
export const MAX_SECONDS = 600

/** Past this length the label warns that the transcript is still coming. */
export const SOFT_SECONDS = 120

/** Countdown window before the ceiling stops the take. */
export const WARN_SECONDS = 30

/**
 * What the recording label should say about length.
 * @param {number} elapsedSeconds recorded length.
 * @param {object} [options] thresholds.
 * @param {number} [options.limitSeconds] ceiling; `0` disables it.
 * @param {number} [options.softSeconds] length that starts the warning.
 * @param {number} [options.warnSeconds] countdown before the ceiling.
 * @returns {{ kind: 'ok' | 'long' | 'ending', remaining?: number }} notice.
 */
export function recordingNotice(elapsedSeconds, {
  limitSeconds = MAX_SECONDS,
  softSeconds = SOFT_SECONDS,
  warnSeconds = WARN_SECONDS,
} = {}) {
  const elapsed = Number.isFinite(elapsedSeconds) && elapsedSeconds > 0 ? elapsedSeconds : 0
  if (limitSeconds > 0 && elapsed >= limitSeconds - warnSeconds) {
    return { kind: 'ending', remaining: Math.max(0, Math.ceil(limitSeconds - elapsed)) }
  }
  if (softSeconds > 0 && elapsed >= softSeconds) return { kind: 'long' }
  return { kind: 'ok' }
}
