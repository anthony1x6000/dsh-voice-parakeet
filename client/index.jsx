import speechRemote from '@deepseek-ai/dsh-experimental-api-speech-to-text/remote'
import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import { audioBase64, Capture, RecordingError } from './audio.js'
import { MAX_SECONDS, recordingNotice } from './limits.js'
import { LIVE_FIRST_MS, appendTranscript, liveIntervalMs, locateLive, regionAfterEdit } from './live.js'
import { STYLES } from './styles.js'
import { micAction } from './toggle.js'
import { isSendButton, isSendEnter } from './send-gate.js'

const NS = 'voice-parakeet'
const DICTIONARY = {
  en: {
    dictate: 'Dictate',
    hotkey: 'Click to start and stop; Alt+V does the same; Escape cancels',
    request: 'Requesting microphone…',
    recording: 'Recording — click the mic to stop',
    longTake: 'Long take — click stop when you are done.',
    limitSoon: 'Recording stops in {seconds}s — click stop to keep this take.',
    transcribing: 'Transcribing…',
    cancel: 'Cancel recording',
    stop: 'Stop and transcribe',
    empty: 'No speech was detected.',
    tooShort: 'Recording was too short — let it run while you speak.',
    conflict: 'The draft changed; insert the transcript manually.',
    insert: 'Insert',
    dismiss: 'Dismiss',
    failed: 'Transcription failed: {message}',
    permission: 'Microphone access was denied. Allow it for this site and try again.',
    insecure: 'This page is on {origin}, a plain-HTTP origin where browsers withhold the microphone. Open the HTTPS URL or localhost to dictate.',
    unavailable: 'This browser cannot record audio.',
    deviceMissing: 'No microphone was found.',
    interrupted: 'The microphone disconnected.',
    emptyCapture: 'No audio was captured.',
  },
}

export const inject = ['remote', 'slots', 'locale']

export async function apply(ctx) {
  const disposeRemote = await ctx.remote.$mount(speechRemote)
  const ui = ctx.inject(['remote.speech', 'slots', 'locale'], (scope) => registerUi(scope))
  try {
    await ui
  } catch (error) {
    await ui.dispose()
    await disposeRemote()
    throw error
  }
  return async () => {
    await ui.dispose()
    await disposeRemote()
  }
}

function registerUi(ctx) {
  ctx.effect(() => ctx.locale.register(NS, DICTIONARY))
  ctx.effect(() => {
    const style = document.createElement('style')
    style.setAttribute('data-plugin', 'dsh-voice-parakeet')
    style.textContent = STYLES
    document.head.append(style)
    return () => { style.remove() }
  })
  const captures = new Set()
  ctx.effect(() => async () => {
    await Promise.all([...captures].map((capture) => capture.dispose().catch(() => undefined)))
  })
  const actions = {
    createCapture: () => {
      const capture = new Capture(() => captures.delete(capture))
      captures.add(capture)
      return capture
    },
    transcribe: (request, signal) => ctx.remote.speech.transcribe(request, signal),
  }
  ctx.slots.inject('conversation.input.activity', () => ctx.slots.register({
    name: 'conversation.input.activity',
    locale: NS,
    inject: () => actions,
  }, VoiceInput))
}

function errorText(error, t) {
  if (error instanceof RecordingError) {
    if (error.kind === 'permission') return t('permission')
    if (error.kind === 'insecure') return t('insecure', { origin: globalThis.location?.origin ?? 'an insecure origin' })
    if (error.kind === 'unavailable') return t('unavailable')
    if (error.kind === 'deviceMissing') return t('deviceMissing')
    if (error.kind === 'interrupted') return t('interrupted')
    if (error.kind === 'tooShort') return t('tooShort')
    if (error.kind === 'empty') return t('emptyCapture')
  }
  return t('failed', { message: error instanceof Error ? error.message : String(error) })
}

function MicIcon() {
  return <svg width="18" height="18" viewBox="0 0 24 24" fill="none" aria-hidden="true">
    <rect x="9" y="3" width="6" height="11" rx="3" stroke="currentColor" strokeWidth="1.7" />
    <path d="M5.5 11.5a6.5 6.5 0 0 0 13 0M12 18v3" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" />
  </svg>
}

function StopIcon() {
  return <svg width="12" height="12" viewBox="0 0 12 12" aria-hidden="true">
    <rect x="2" y="2" width="8" height="8" rx="1.5" fill="currentColor" />
  </svg>
}

function CloseIcon() {
  return <svg width="12" height="12" viewBox="0 0 12 12" aria-hidden="true">
    <path d="M2.5 2.5l7 7m0-7l-7 7" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" />
  </svg>
}

const BAR_WEIGHTS = [0.45, 0.75, 1, 0.7, 0.4]

function VoiceInput({ sessionId, inputActions, useInput, locked, onActiveChange, createCapture, transcribe, t }) {
  const draft = useInput((state) => state.draft)
  const draftRef = useRef('')
  draftRef.current = draft
  const [phase, setPhase] = useState('idle')
  const [message, setMessage] = useState('')
  const [pending, setPending] = useState('')
  const [level, setLevel] = useState(0)
  const [elapsed, setElapsed] = useState(0)
  const active = useRef(undefined)
  const generation = useRef(0)
  const phaseRef = useRef('idle')
  const handlers = useRef({})
  const finishing = useRef(undefined)
  phaseRef.current = phase
  const expanded = phase !== 'idle'

  useLayoutEffect(() => {
    onActiveChange(expanded)
    return () => { onActiveChange(false) }
  }, [expanded, onActiveChange])

  const stopMeter = (current) => {
    if (current?.timer) { clearTimeout(current.timer); current.timer = undefined }
    if (current?.meter) { clearInterval(current.meter); current.meter = undefined }
    if (current?.live?.timer) { clearTimeout(current.live.timer); current.live.timer = undefined }
    const live = current?.live
    if (live) {
      live.active = false
      live.abort?.abort()
    }
  }

  // The take's text lives in a draft the user is allowed to edit while it is
  // still transcribing. Each pass re-locates the text by content, so typing
  // anywhere else moves the region instead of breaking the rewrite.
  const syncLive = (live, current) => {
    const located = locateLive({ draft: current, start: live.start, text: live.text })
    if (located.found) {
      live.start = located.start
      live.end = located.end
    } else {
      // The transcript was rewritten in place: keep the user's edit and keep
      // appending only the words a later pass adds after it.
      live.edited = true
      const region = regionAfterEdit({ previousDraft: live.lastDraft, draft: current, start: live.start, end: live.end })
      live.start = region.start
      live.end = region.end
    }
    live.lastDraft = current
  }

  const writeLive = (live, current, text, span, transcript) => {
    const caret = inputActions.captureInsertion()
    if (!caret || !inputActions.insertText(text, { ...span, draftRev: caret.draftRev })) return false
    live.end = span.start + text.length
    live.text = transcript
    live.firstSpan = undefined
    live.lastDraft = current.slice(0, span.start) + text + current.slice(span.end)
    return true
  }

  // Apply one transcription pass. An untouched region is rewritten (so a
  // better pass corrects the words); an edited one only gains the tail the
  // draft does not carry yet. A pass that cannot be applied safely leaves the
  // draft exactly as the user typed it.
  const applyLive = (current, transcript) => {
    const live = current?.live
    if (!live || transcript === '' || transcript === live.text) return false
    const currentDraft = draftRef.current ?? ''
    syncLive(live, currentDraft)
    if (live.text === '') {
      const first = live.firstSpan ?? { start: live.start, end: live.end }
      if (writeLive(live, currentDraft, transcript, first, transcript)) return true
      // The insertion point moved before the first pass landed: dictate at the
      // caret the user actually has instead of losing the take.
      const caret = inputActions.captureInsertion()
      if (!caret || !inputActions.insertText(transcript, caret)) return false
      live.start = caret.start
      live.end = caret.start + transcript.length
      live.text = transcript
      live.firstSpan = undefined
      live.lastDraft = undefined
      return true
    }
    if (live.edited) {
      const tail = appendTranscript(live.text, transcript)
      if (tail === '') return false
      return writeLive(live, currentDraft, tail, { start: live.end, end: live.end }, transcript)
    }
    return writeLive(live, currentDraft, transcript, { start: live.start, end: live.end }, transcript)
  }

  const clearLive = (current) => {
    const live = current?.live
    if (!live || live.text === '') return
    syncLive(live, draftRef.current ?? '')
    const caret = inputActions.captureInsertion()
    if (caret && !live.edited) {
      inputActions.insertText('', { start: live.start, end: live.end, draftRev: caret.draftRev })
    }
    live.text = ''
  }

  const scheduleLive = (current) => {
    const live = current.live
    if (!live?.active || live.promise || current.phase !== 'recording') return
    live.timer = setTimeout(() => { void livePass(current) }, liveIntervalMs((performance.now() - current.startedAt) / 1000))
  }

  // Re-transcribe the take so far and rewrite the text this take owns, so the
  // box fills in while you speak and a better pass corrects an earlier one.
  // Each pass has its own abort controller and a promise that stopping awaits;
  // a superseded pass is aborted instead of queued ahead of the final one.
  const livePass = async (current) => {
    const live = current.live
    const run = generation.current
    if (!live?.active || live.promise || current.phase !== 'recording' || active.current !== current) return
    if (performance.now() - current.startedAt < LIVE_FIRST_MS || current.capture.capturedSamples < current.capture.sampleRate * 0.3) {
      scheduleLive(current)
      return
    }
    const controller = new AbortController()
    live.abort = controller
    live.promise = (async () => {
      try {
        const audio = await current.capture.snapshot(MAX_SECONDS)
        if (generation.current !== run || current.phase !== 'recording' || controller.signal.aborted) return
        const result = await transcribe({ audioBase64: audioBase64(audio) }, controller.signal)
        if (generation.current !== run || current.phase !== 'recording' || controller.signal.aborted) return
        const text = result.ok ? String(result.value?.text ?? '').trim() : ''
        if (text !== '' && text !== live.text) applyLive(current, text)
      } catch {
        // A live pass is advisory: a failed pass leaves the take recording.
      } finally {
        live.promise = undefined
        if (live.abort === controller) live.abort = undefined
        if (generation.current === run) scheduleLive(current)
      }
    })()
    await live.promise
  }

  const cancel = () => {
    generation.current += 1
    const current = active.current
    active.current = undefined
    if (current) {
      stopMeter(current)
      clearLive(current)
      current.abort.abort()
      void current.capture.dispose().catch(() => undefined)
    }
    setPhase('idle'); setMessage(''); setPending(''); setLevel(0); setElapsed(0)
  }

  const fail = (text) => {
    const current = active.current
    if (current) stopMeter(current)
    active.current = undefined
    setPhase('error'); setMessage(text); setLevel(0); setElapsed(0)
  }

  // Resolves true only when the take produced text the draft now carries.
  const finishTake = async () => {
    const current = active.current
    if (!current || current.phase !== 'recording') return false
    current.phase = 'transcribing'
    const run = generation.current
    const live = current.live
    live.active = false
    stopMeter(current)
    if (live.timer) { clearTimeout(live.timer); live.timer = undefined }
    setPhase('transcribing'); setLevel(0)
    try {
      // The speech service handles one request at a time: stop the in-flight
      // live pass (and skip any queued one), wait for it to be done, and only
      // then ask for the whole take.
      live.abort?.abort()
      await live.promise
      const audio = await current.capture.stop(MAX_SECONDS)
      if (run !== generation.current) return false
      const result = await transcribe({ audioBase64: audioBase64(audio) }, current.abort.signal)
      if (run !== generation.current) return false
      const text = result.ok ? String(result.value?.text ?? '').trim() : ''
      const shown = current.live?.text ?? ''
      if (text === '') {
        // Keep what the live passes already wrote when the closing pass came
        // back empty or failed: the box is showing what was heard.
        if (shown === '') {
          fail(result.ok ? t('empty') : t('failed', { message: result.error?.message ?? 'unknown error' }))
          return false
        }
      } else {
        applyLive(current, text)
      }
      if (current.live) current.live.text = ''
      active.current = undefined
      setPhase('idle'); setMessage(''); setPending('')
      return true
    } catch (error) {
      if (run !== generation.current) return false
      if (current.live?.text) {
        current.live.text = ''
        active.current = undefined
        setPhase('idle'); setMessage(''); setPending('')
        return true
      }
      fail(errorText(error, t))
      return false
    } finally {
      if (active.current === current) active.current = undefined
    }
  }

  // Only the first call that finds a recording starts a take; any later call
  // gets the take already in flight, so a stop never races a second one.
  const finish = () => {
    if (active.current?.phase !== 'recording') return finishing.current ?? Promise.resolve(false)
    finishing.current = finishTake()
    return finishing.current
  }

  const start = async () => {
    if (locked || micAction(phaseRef.current) !== 'start') return
    const run = generation.current + 1
    generation.current = run
    const capture = createCapture()
    const insertion = inputActions.captureInsertion()
    const current = {
      capture,
      abort: new AbortController(),
      span: insertion,
      // The take owns the text it inserts: `text` is what it has written,
      // `firstSpan` is the selection it replaced when it started, `edited`
      // turns on when the user rewrites the transcript in place.
      live: {
        active: true, abort: undefined, promise: undefined, edited: false, firstSpan: insertion,
        start: insertion.start, end: insertion.end, text: '', lastDraft: draftRef.current ?? '', timer: undefined,
      },
      startedAt: performance.now(),
      phase: 'starting',
    }
    active.current = current
    setPhase('starting'); setMessage(''); setPending(''); setLevel(0); setElapsed(0)
    try {
      await capture.start((error) => {
        if (active.current !== current) return
        fail(errorText(error, t))
      })
      if (generation.current !== run || active.current !== current) return
      current.phase = 'recording'
      setPhase('recording')
      current.timer = setTimeout(() => { void finish() }, MAX_SECONDS * 1000)
      current.meter = setInterval(() => {
        if (active.current !== current || current.phase !== 'recording') return
        setLevel(current.capture.amplitude())
        setElapsed((performance.now() - current.startedAt) / 1000)
      }, 60)
      scheduleLive(current)
    } catch (error) {
      if (generation.current !== run) return
      fail(errorText(error, t))
    }
  }

  // One press opens a take and the next closes it; the intent comes from the
  // press, never from a release, so letting go cannot end what it started.
  const toggleRecording = () => {
    const action = micAction(phaseRef.current)
    if (action === 'stop') void finish()
    else if (action === 'start') void start()
  }

  const onPointerDown = (event) => {
    if (event.button !== 0) return
    // Keep the caret in the composer: the take inserts at the insertion point
    // it captured, which is where the user was typing.
    event.preventDefault()
    toggleRecording()
  }

  // A pointer press was already handled on pointerdown; `detail === 0` is a
  // keyboard activation (Enter or Space on the focused button).
  const onKeyClick = (event) => {
    if (event.detail !== 0) return
    toggleRecording()
  }

  handlers.current = { toggle: toggleRecording, cancel, finish }

  // While a take is open, Send, Queue and Ctrl/Cmd+Enter wait for the take to
  // finish, then replay the same gesture so the composer delivers it as usual.
  // A take that produced no text sends nothing, so the draft is never sent blank.
  useEffect(() => {
    let holding = false
    let replaying = false
    const busy = () => phaseRef.current === 'recording' || phaseRef.current === 'transcribing'
    const hold = async (replay) => {
      holding = true
      try {
        if (!await handlers.current.finish()) return
        replaying = true
        try { replay() } finally { replaying = false }
      } finally { holding = false }
    }
    const onClick = (event) => {
      if (replaying || !busy()) return
      const button = event.target?.closest?.('button')
      if (!isSendButton(button)) return
      event.preventDefault()
      event.stopPropagation()
      if (holding) return
      void hold(() => [...document.querySelectorAll('button')].find(isSendButton)?.click())
    }
    const onEnter = (event) => {
      if (replaying || !isSendEnter(event) || !busy()) return
      const editor = event.target?.closest?.('[contenteditable="true"]')
      if (!editor) return
      event.preventDefault()
      event.stopPropagation()
      if (event.repeat || holding) return
      const modifiers = { ctrlKey: event.ctrlKey, metaKey: event.metaKey }
      void hold(() => editor.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true, ...modifiers })))
    }
    document.addEventListener('click', onClick, true)
    document.addEventListener('keydown', onEnter, true)
    return () => {
      document.removeEventListener('click', onClick, true)
      document.removeEventListener('keydown', onEnter, true)
    }
  }, [sessionId])

  useEffect(() => {
    const onKeyDown = (event) => {
      if (event.key === 'Escape' && phaseRef.current !== 'idle') { event.preventDefault(); handlers.current.cancel(); return }
      if (event.altKey && !event.ctrlKey && !event.metaKey && !event.shiftKey && event.key.toLowerCase() === 'v') {
        // Alt+V toggles exactly like the button; holding the chord does not
        // count as repeated presses.
        if (event.repeat) return
        event.preventDefault()
        handlers.current.toggle()
      }
    }
    // Nothing watches the page state: leaving the window, switching tabs or
    // minimizing keeps the microphone and the take running, which is the whole
    // point of a toggle. Only the toggle, Escape and the length ceiling end it.
    document.addEventListener('keydown', onKeyDown)
    return () => {
      document.removeEventListener('keydown', onKeyDown)
      handlers.current.cancel()
    }
  }, [sessionId])

  if (!expanded) {
    return <button type="button" className="vp-trigger" disabled={locked}
      title={`${t('dictate')} — ${t('hotkey')}`}
      aria-label={`${t('dictate')}. ${t('hotkey')}`}
      onPointerDown={onPointerDown} onClick={onKeyClick}>
      <MicIcon />
    </button>
  }

  const notice = phase === 'recording' ? recordingNotice(elapsed) : { kind: 'ok' }
  const hint = phase === 'starting' ? t('request')
    : phase === 'recording'
      ? notice.kind === 'ending' ? t('limitSoon', { seconds: notice.remaining })
        : notice.kind === 'long' ? t('longTake')
          : t('recording')
      : phase === 'transcribing' ? t('transcribing')
        : message

  return <div className="vp-row">
    <button type="button" className="vp-round" aria-label={t('cancel')} title={t('cancel')} onClick={cancel}><CloseIcon /></button>
    {phase === 'recording'
      ? <span className="vp-bars" aria-hidden="true">{BAR_WEIGHTS.map((weight, index) =>
        <span key={index} className="vp-bar" style={{ height: `${Math.max(3, Math.min(1, level * 5) * 24 * weight)}px` }} />)}</span>
      : phase === 'transcribing' ? <span className="vp-dot" aria-hidden="true" /> : null}
    <span className="vp-hint" data-error={phase === 'error'} role="status" title={hint}>
      {hint}{phase === 'recording' && elapsed >= 1 ? ` · ${Math.floor(elapsed)}s` : ''}
    </span>
    {pending !== '' && phase === 'error'
      ? <button type="button" className="vp-inline" onClick={() => {
        if (inputActions.insertText(pending, inputActions.captureInsertion())) {
          setPending(''); setPhase('idle'); setMessage('')
        }
      }}>{t('insert')}</button>
      : null}
    {phase === 'recording'
      ? <button type="button" className="vp-round" data-stop="true" aria-label={t('stop')} title={t('stop')} onClick={() => { void finish() }}><StopIcon /></button>
      : phase === 'error'
        ? <button type="button" className="vp-round" aria-label={t('dismiss')} title={t('dismiss')} onClick={cancel}><CloseIcon /></button>
        : null}
  </div>
}
