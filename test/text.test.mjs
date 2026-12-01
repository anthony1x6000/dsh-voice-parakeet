import { test } from 'node:test'
import assert from 'node:assert/strict'
import { DEFAULT_FILLERS, stripFillers } from '../lib/text.mjs'

test('drops spoken fillers and the punctuation they carry', () => {
  assert.equal(stripFillers('um, so I think we should go'), 'So I think we should go')
  assert.equal(stripFillers('I think, um, yeah, that works'), 'I think, that works')
  assert.equal(stripFillers('The um thing'), 'The thing')
  assert.equal(stripFillers('I said um'), 'I said')
  assert.equal(stripFillers('um'), '')
  assert.equal(stripFillers('Um.'), '')
  assert.equal(stripFillers('uh, er, ah'), '')
})

test('never touches a word that merely starts with a filler', () => {
  assert.equal(stripFillers('the umbrella and the uhhuh'), 'the umbrella and the uhhuh')
  assert.equal(stripFillers('Yemen and yeahs'), 'Yemen and yeahs')
})

test('capitalizes the word that takes over a removed sentence opening', () => {
  assert.equal(stripFillers('Yeah so anyway'), 'So anyway')
  assert.equal(stripFillers('It works. Um. So we ship it'), 'It works. So we ship it')
})

test('a custom list replaces the defaults', () => {
  assert.equal(stripFillers('well um yes', ['well']), 'Um yes')
  assert.equal(stripFillers('um uh yeah', []), 'um uh yeah')
  assert.equal(stripFillers('um uh yeah', ['um', 'uh']), 'Yeah', 'the surviving word opens the sentence')
  assert.deepEqual(DEFAULT_FILLERS, ['um', 'uh', 'er', 'erm', 'ah', 'yeah'])
})

test('empty and non-string input pass through unchanged', () => {
  assert.equal(stripFillers(''), '')
  assert.equal(stripFillers(undefined), '')
  assert.equal(stripFillers('already clean'), 'already clean')
})
