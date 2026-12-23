import { test } from 'node:test'
import assert from 'node:assert/strict'
import { isSendButton, isSendEnter, SEND_LABELS } from '../client/send-gate.js'

const button = (label) => ({ tagName: 'BUTTON', getAttribute: (name) => (name === 'aria-label' ? label : null) })

test('recognizes the composer primary button in every shipped locale', () => {
  assert.ok(SEND_LABELS.has('Send message'))
  assert.ok(SEND_LABELS.has('Queue message'))
  assert.ok(SEND_LABELS.has('Steer message'))
  assert.ok(SEND_LABELS.has('发送消息'))
  assert.ok(SEND_LABELS.has('メッセージを送信'))
})

test('matches only buttons whose label is a send label', () => {
  assert.equal(isSendButton(button('Queue message')), true)
  assert.equal(isSendButton(button('Steer message')), true)
  assert.equal(isSendButton(button('Stop')), false)
  assert.equal(isSendButton({ tagName: 'DIV', getAttribute: () => 'Queue message' }), false)
  assert.equal(isSendButton(undefined), false)
})

test('treats plain and modified Enter as submit gestures, but not Shift+Enter or IME Enter', () => {
  const enter = (extra = {}) => ({ key: 'Enter', shiftKey: false, altKey: false, isComposing: false, repeat: false, ...extra })
  assert.equal(isSendEnter(enter()), true)
  assert.equal(isSendEnter(enter({ ctrlKey: true })), true)
  assert.equal(isSendEnter(enter({ metaKey: true })), true)
  assert.equal(isSendEnter(enter({ shiftKey: true })), false)
  assert.equal(isSendEnter(enter({ isComposing: true })), false)
  assert.equal(isSendEnter(enter({ key: 'a' })), false)
})
