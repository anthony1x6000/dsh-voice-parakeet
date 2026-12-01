import { test } from 'node:test'
import assert from 'node:assert/strict'
import { LIVE_MIN_INTERVAL_MS, liveIntervalMs, liveSpan } from '../client/live.js'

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
