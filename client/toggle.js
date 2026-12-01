/**
 * Microphone intent, kept free of JSX so it can be unit tested.
 *
 * The microphone is a switch, never a hold: one press opens a take and the
 * next press closes it. Nothing observes a pointer release or a key release,
 * so letting go of the button (or of `Alt+V`) can never cut a take short.
 */

/**
 * What a press on the microphone should do in the current phase.
 * @param {string} phase composer phase: `idle`, `starting`, `recording`, `transcribing` or `error`.
 * @returns {'start' | 'stop' | 'ignore'} press intent.
 */
export function micAction(phase) {
  if (phase === 'recording') return 'stop'
  if (phase === 'idle' || phase === 'error') return 'start'
  return 'ignore'
}
