/**
 * Transcript cleanup applied on the Host, so every client and every live pass
 * sees the same text.
 */

/** Spoken fillers that carry no meaning in dictation. */
export const DEFAULT_FILLERS = ['um', 'uh', 'er', 'erm', 'ah', 'yeah']

/** Word characters a filler may consist of before it is normalized. */
const WORD_RE = /[A-Za-z][A-Za-z']*/g

/** Punctuation that belongs to a filler rather than to the sentence. */
const TRAILING_PUNCTUATION = /[,.!?;:]/

/**
 * Remove standalone filler words and the punctuation they drag along, then fix
 * the spacing and capitalization that removing a sentence-opening filler left
 * behind. Words only match whole: "umbrella" is never touched.
 * @param {string} text transcript to clean.
 * @param {string[]} [fillers] words to drop, case-insensitive.
 * @returns {string} cleaned transcript.
 */
export function stripFillers(text, fillers = DEFAULT_FILLERS) {
  if (typeof text !== 'string' || text === '') return ''
  const drop = new Set(
    (Array.isArray(fillers) ? fillers : [])
      .map((filler) => String(filler).toLowerCase().replace(/[^a-z']/g, ''))
      .filter((filler) => filler !== ''),
  )
  if (drop.size === 0) return text

  let out = ''
  let cursor = 0
  let capitalizeNext = false
  for (const match of text.matchAll(WORD_RE)) {
    const word = match[0]
    const start = match.index
    const before = text.slice(cursor, start)
    if (!drop.has(word.toLowerCase())) {
      const fixed = capitalizeNext ? word[0].toUpperCase() + word.slice(1) : word
      out += before + fixed
      capitalizeNext = false
      cursor = start + word.length
      continue
    }
    // Drop the filler plus the punctuation that follows it, and the space in
    // front of it, so the neighbours close up cleanly.
    let after = start + word.length
    while (after < text.length && TRAILING_PUNCTUATION.test(text[after])) after += 1
    const kept = before.replace(/[ \t]+$/u, '')
    const prior = `${out}${kept}`.trimEnd()
    if (prior === '' || /[.!?]$/u.test(prior)) capitalizeNext = true
    out += kept
    cursor = after
  }
  out += text.slice(cursor)
  return out
    .replace(/[ \t]{2,}/gu, ' ')
    .replace(/\s+([,.!?;:])/gu, '$1')
    .replace(/^[\s,;:.]+/u, '')
    .trim()
}
