import { test } from 'node:test'
import { readFileSync } from 'node:fs'
import assert from 'node:assert/strict'
import { LIVE_MIN_INTERVAL_MS, appendTranscript, liveIntervalMs, liveSpan, locateLive, regionAfterEdit } from '../client/live.js'

test('the live interval grows with the take and never drops below the floor', () => {
  assert.equal(liveIntervalMs(0), LIVE_MIN_INTERVAL_MS, 'an empty take still waits the floor')
  assert.equal(liveIntervalMs(2), LIVE_MIN_INTERVAL_MS, 'a short take keeps the floor')
  assert.equal(liveIntervalMs(10), 1800, 'interval grows with the audio')
  assert.equal(liveIntervalMs(60), 10800, 'a long take waits proportionally longer')
  assert.equal(liveIntervalMs(Number.NaN), LIVE_MIN_INTERVAL_MS, 'a nonsense length keeps the floor')
})

test('the first pass replaces the selection captured when the take started', () => {
  const first = { start: 4, end: 9 }
  assert.deepEqual(
    liveSpan({ originStart: 4, liveText: '', caret: { start: 4, end: 4, draftRev: 7 }, firstSpan: first }),
    { start: 4, end: 9, draftRev: 7 },
    'an existing selection is replaced, not appended to',
  )
  assert.equal(liveSpan({ originStart: 4, liveText: '', caret: { start: 4, end: 4, draftRev: 7 } }), null, 'without the start span there is nothing safe to replace')
})

test('later passes rewrite exactly the range the take owns', () => {
  assert.deepEqual(
    liveSpan({ originStart: 4, liveText: 'hello there', caret: { start: 15, end: 15, draftRev: 8 } }),
    { start: 4, end: 15, draftRev: 8 },
  )
})

test('a caret parked where the take began still allows the rewrite', () => {
  assert.deepEqual(
    liveSpan({ originStart: 4, liveText: 'hello there', caret: { start: 4, end: 4, draftRev: 8 } }),
    { start: 4, end: 15, draftRev: 8 },
    'an editor that leaves the caret at the insertion point is safe to rewrite',
  )
})

test('a caret outside the owned range stops live rewriting', () => {
  assert.equal(liveSpan({ originStart: 4, liveText: 'hello there', caret: { start: 3, end: 3, draftRev: 8 } }), null, 'caret moved before the region')
  assert.equal(liveSpan({ originStart: 4, liveText: 'hello there', caret: { start: 15, end: 17, draftRev: 8 } }), null, 'a real selection is not clobbered')
  assert.equal(liveSpan({ originStart: 4, liveText: 'hello there', caret: undefined }), null, 'no caret snapshot, no rewrite')
})

test('locateLive finds the take text after edits elsewhere in the draft', () => {
  const found = locateLive({ draft: 'ok hello there', start: 0, text: 'hello there' })
  assert.deepEqual(found, { found: true, start: 3, end: 14 }, 'typing before the take shifts it, it is not lost')
  assert.deepEqual(
    locateLive({ draft: 'hello there and hello there', start: 17, text: 'hello there' }),
    { found: true, start: 16, end: 27 },
    'with duplicates the occurrence nearest the previous start wins',
  )
  assert.deepEqual(locateLive({ draft: '', start: 0, text: '' }), { found: true, start: 0, end: 0 }, 'an empty region is the insertion point')
  assert.equal(locateLive({ draft: 'user typed over it', start: 0, text: 'hello there' }).found, false, 'an edited region is no longer found')
})

test('regionAfterEdit carries the owned range through a user edit', () => {
  assert.deepEqual(
    regionAfterEdit({ previousDraft: 'say hello there now', draft: 'say helXlo there now', start: 4, end: 15 }),
    { start: 4, end: 16 },
    'one character typed inside the region grows it',
  )
  assert.deepEqual(
    regionAfterEdit({ previousDraft: 'say hello there now', draft: 'say helo there now', start: 4, end: 15 }),
    { start: 4, end: 14 },
    'a replacement inside the region shrinks it',
  )
  assert.deepEqual(
    regionAfterEdit({ previousDraft: 'say hello there now', draft: 'well, say hello there now', start: 4, end: 15 }),
    { start: 10, end: 21 },
    'typing before the region shifts it',
  )
  assert.deepEqual(
    regionAfterEdit({ previousDraft: 'say hello there now!', draft: 'say hello there now, please', start: 4, end: 15 }),
    { start: 4, end: 15 },
    'typing after the region leaves it alone',
  )
})

test('appendTranscript adds only words the draft does not already carry', () => {
  assert.equal(appendTranscript('hello', 'hello there'), ' there', 'a longer pass appends its tail')
  assert.equal(appendTranscript('hello there', 'hello there'), '', 'an unchanged pass appends nothing')
  assert.equal(appendTranscript('hello there', 'hello there.'), '.', 'punctuation is appended too')
  assert.equal(appendTranscript('hello there', 'hello their'), '', 'a correction is never appended as a duplicate')
  assert.equal(appendTranscript('', 'hello'), 'hello', 'the first pass of an emptied region fills it')
})

test('the live lifecycle is drained by promise and abort, never by a timer poll', () => {
  // The engine cancels a superseded live pass and finishes the take with its
  // own signal. Polling for `inFlight` with a 50 ms timer wasted up to two
  // seconds on every stop and could not abort the pass it was waiting for.
  const source = readFileSync(new URL('../client/index.jsx', import.meta.url), 'utf8')
  assert.ok(!source.includes('settleLive'), 'stopping does not poll for a live pass to finish')
  assert.ok(!/setTimeout\([^)]*50\b/.test(source), 'no 50 ms polling loop remains')
  assert.ok(source.includes('live.promise'), 'the live pass keeps the promise that stop awaits')
  assert.ok(source.includes('live.abort'), 'the live pass has its own abort controller')
  assert.ok(source.includes('await live.promise'), 'stop awaits the drained live pass')
})
