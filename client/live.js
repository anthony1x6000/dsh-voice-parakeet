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

/**
 * The character range one draft edit replaced.
 *
 * `start` is the first changed offset; `removed` and `inserted` are the lengths
 * of the old and new text at that offset. A pure insertion has `removed` 0, a
 * pure deletion `inserted` 0, and a replacement has both.
 * @param {string} previousDraft the draft before the edit.
 * @param {string} draft the draft after it.
 * @returns {{ start: number, removed: number, inserted: number }} the edit.
 */
export function draftEdit(previousDraft, draft) {
  const previous = String(previousDraft ?? '')
  const next = String(draft ?? '')
  const limit = Math.min(previous.length, next.length)
  let start = 0
  while (start < limit && previous[start] === next[start]) start += 1
  let tail = 0
  while (tail < limit - start && previous[previous.length - 1 - tail] === next[next.length - 1 - tail]) tail += 1
  return { start, removed: previous.length - start - tail, inserted: next.length - start - tail }
}

/**
 * Find the text this take owns in the current draft.
 *
 * The take inserts text into a draft the user can keep editing, so offsets move
 * and the text may be corrected or replaced. Content, not the old offset, is
 * the truth: the nearest occurrence of the take's text is its region, and no
 * occurrence means the user rewrote it (the cause is owned, not clobbered).
 * @param {object} options the draft and the take's current text.
 * @param {string} options.draft the whole current draft.
 * @param {number} options.start the last known region start, for duplicate text.
 * @param {string} options.text the text this take last wrote.
 * @returns {{ found: true, start: number, end: number } | { found: false }} the region.
 */
export function locateLive({ draft, start, text }) {
  const document = String(draft ?? '')
  const body = String(text ?? '')
  if (body === '') return { found: true, start, end: start }
  let best = -1
  for (let at = document.indexOf(body); at !== -1; at = document.indexOf(body, at + 1)) {
    if (at === start) return { found: true, start: at, end: at + body.length }
    if (best === -1 || Math.abs(at - start) < Math.abs(best - start)) best = at
  }
  return best === -1 ? { found: false } : { found: true, start: best, end: best + body.length }
}

/**
 * Carry the take's owned range through one user edit.
 *
 * Called when the take's text was rewritten in place, so the range can no
 * longer be found by content: the edit's own span decides whether the range
 * moved (edit before it), stayed (edit after it), or changed length (edit
 * inside it, including a deletion that empties it).
 * @param {object} options the drafts and the last known range.
 * @param {string} options.previousDraft the draft at the previous sync.
 * @param {string} options.draft the current draft.
 * @param {number} options.start region start before the edit.
 * @param {number} options.end region end before the edit.
 * @returns {{ start: number, end: number }} the range after the edit.
 */
export function regionAfterEdit({ previousDraft, draft, start, end }) {
  if (previousDraft === draft) return { start, end }
  const edit = draftEdit(previousDraft, draft)
  const delta = edit.inserted - edit.removed
  if (edit.start + edit.removed <= start) return { start: start + delta, end: end + delta }
  if (edit.start >= end) return { start, end }
  return { start, end: Math.max(start, end + delta) }
}

/**
 * The part of a new transcription the draft does not already carry.
 *
 * A later pass re-transcribes the whole take, so it normally extends its
 * predecessor word for word; that tail can be appended without touching the
 * user's own corrections. When the two texts differ anywhere but the tail, the
 * pass is a correction and must not be appended (it would duplicate words).
 * @param {string} previous the transcript this take last applied.
 * @param {string} next the transcript a later pass produced.
 * @returns {string} text to append, or '' when appending is unsafe.
 */
export function appendTranscript(previous, next) {
  const body = String(previous ?? '')
  const transcript = String(next ?? '')
  if (body === '') return transcript
  return transcript.startsWith(body) ? transcript.slice(body.length) : ''
}
