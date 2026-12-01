import { test } from 'node:test'
import assert from 'node:assert/strict'
import { MAX_SECONDS, recordingNotice, SOFT_SECONDS, WARN_SECONDS } from '../client/limits.js'

test('an ordinary take gets no notice', () => {
  assert.deepEqual(recordingNotice(0), { kind: 'ok' })
  assert.deepEqual(recordingNotice(SOFT_SECONDS - 1), { kind: 'ok' })
})

test('a long take says the transcript is finalized when the take stops', () => {
  assert.deepEqual(recordingNotice(SOFT_SECONDS), { kind: 'long' })
  assert.deepEqual(recordingNotice(MAX_SECONDS - WARN_SECONDS - 1), { kind: 'long' })
})

test('the ceiling counts down before it stops the take', () => {
  assert.deepEqual(recordingNotice(MAX_SECONDS - WARN_SECONDS), { kind: 'ending', remaining: WARN_SECONDS })
  assert.deepEqual(recordingNotice(MAX_SECONDS - 5), { kind: 'ending', remaining: 5 })
  assert.deepEqual(recordingNotice(MAX_SECONDS + 3), { kind: 'ending', remaining: 0 })
})

test('a disabled ceiling never counts down', () => {
  assert.deepEqual(recordingNotice(9999, { limitSeconds: 0 }), { kind: 'long' })
})
