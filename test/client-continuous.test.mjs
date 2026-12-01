import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'

const composer = readFileSync(fileURLToPath(new URL('../client/index.jsx', import.meta.url)), 'utf8')
const capture = readFileSync(fileURLToPath(new URL('../client/audio.js', import.meta.url)), 'utf8')

test('leaving the page never ends a take', () => {
  // Clicking another window (or switching tabs) used to cancel or finalize the
  // take, which looked exactly like the recording stopped on its own. A take
  // now ends only on the toggle, on Escape, or at the length ceiling.
  assert.ok(!composer.includes("'blur'"), 'no blur handler may end a take')
  assert.ok(!composer.includes("'visibilitychange'"), 'a hidden tab keeps recording')
  assert.ok(!composer.includes('document.hidden'), 'page visibility is not a recording input')
})

test('capture itself never watches page visibility', () => {
  assert.ok(!capture.includes('visibilitychange'), 'the microphone keeps collecting while hidden')
  assert.ok(!capture.includes('document.hidden'), 'the capture graph does not consult the page state')
})
