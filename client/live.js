/**
 * Live-transcript bookkeeping, kept free of JSX so it can be unit tested.
 *
 * The composer face is insert-only: `insertText(text, span)` splices `text`
 * over `span` and refuses when the draft revision moved. A live transcript
 * therefore owns one range — the text it inserted at the caret when the take
 * started — and rewrites that range on every pass, which is what lets a later,
 * better transcription replace an earlier one instead of piling up duplicates.
 */

/** Delay before the first live pass; short takes get their text when they stop. */
export const LIVE_FIRST_MS = 900

/** Floor for the pass interval. */
export const LIVE_MIN_INTERVAL_MS = 1400

/** Interval growth per second of captured audio; inference is ~9x realtime. */
export const LIVE_INTERVAL_RATIO = 180

/**
 * How long to wait before transcribing the take again.
 * Each pass re-transcribes everything captured so far, so the cost grows with
 * the take; the interval grows with it and keeps one pass well under the gap
 * between passes.
 * @param {number} audioSeconds captured length.
 * @param {number} [minMs] floor for very short takes.
 * @param {number} [ratio] milliseconds of interval per second of audio.
 * @returns {number} delay in milliseconds.
 */
export function liveIntervalMs(audioSeconds, minMs = LIVE_MIN_INTERVAL_MS, ratio = LIVE_INTERVAL_RATIO) {
  const seconds = Number.isFinite(audioSeconds) && audioSeconds > 0 ? audioSeconds : 0
  return Math.max(minMs, Math.round(seconds * ratio))
}

/**
 * The span that replaces this take's own text with a newer transcription.
 * @param {object} options - the live region and the editor's current caret.
 * @param {number} options.originStart - where the take's text starts.
 * @param {string} options.liveText - text this take has already inserted.
 * @param {{ start: number, end: number, draftRev: number }} [options.caret]
 *   the composer's current selection snapshot, or undefined when unavailable.
 * @param {{ start: number, end: number }} [options.firstSpan] the selection
 *   captured when the take started, used for the first insertion.
 * @returns {{ start: number, end: number, draftRev: number } | null} the span to
 *   overwrite, or null when the region is no longer safe to rewrite.
 */
export function liveSpan({ originStart, liveText, caret, firstSpan }) {
  if (!caret || typeof caret.draftRev !== 'number') return null
  if (liveText === '') {
    if (!firstSpan) return null
    return { start: firstSpan.start, end: firstSpan.end, draftRev: caret.draftRev }
  }
  const end = originStart + liveText.length
  // The rewrite is only safe while the caret still sits at one edge of the text
  // this take owns: at its start (the editor left it where the take began) or
  // just past its end. Anything else means the user moved or edited the draft.
  const atEnd = caret.start === end && caret.end === end
  const atStart = caret.start === originStart && caret.end === originStart
  if (!atEnd && !atStart) return null
  return { start: originStart, end, draftRev: caret.draftRev }
}
