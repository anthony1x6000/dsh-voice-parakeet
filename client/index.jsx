import speechRemote from '@deepseek-ai/dsh-experimental-api-speech-to-text/remote'
import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import { audioBase64, Capture, RecordingError } from './audio.js'
import { MAX_SECONDS, recordingNotice } from './limits.js'
import { LIVE_FIRST_MS, liveIntervalMs, liveSpan } from './live.js'
import { STYLES } from './styles.js'

const NS = 'voice-parakeet'
const TAP_MS = 350
const DICTIONARY = {
  en: {
    dictate: 'Hold to talk',
    hotkey: 'Hold Alt+V to dictate, release to transcribe',
    request: 'Requesting microphone…',
    release: 'Release to transcribe',
    recording: 'Recording… click the mic to stop',
    longTake: 'Long take — release when you are done; the transcript is finalized then.',
    limitSoon: 'Recording stops in {seconds}s — release to keep this take.',
    transcribing: 'Transcribing…',
    cancel: 'Cancel recording',
    stop: 'Stop and transcribe',
    empty: 'No speech was detected.',
    tooShort: 'Recording was too short — hold the mic while you speak.',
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

function VoiceInput({ sessionId, inputActions, locked, onActiveChange, createCapture, transcribe, t }) {
  const [phase, setPhase] = useState('idle')
  const [message, setMessage] = useState('')
  const [pending, setPending] = useState('')
  const [level, setLevel] = useState(0)
  const [elapsed, setElapsed] = useState(0)
  const [toggle, setToggle] = useState(false)
  const active = useRef()
  const press = useRef()
  const generation = useRef(0)
  const phaseRef = useRef('idle')
  const toggleRef = useRef(false)
  const handlers = useRef({})
  phaseRef.current = phase
  toggleRef.current = toggle
  const expanded = phase !== 'idle'

  useLayoutEffect(() => {
    onActiveChange(expanded)
    return () => { onActiveChange(false) }
  }, [expanded, onActiveChange])

  const stopMeter = (current) => {
    if (current?.timer) { clearTimeout(current.timer); current.timer = undefined }
    if (current?.meter) { clearInterval(current.meter); current.meter = undefined }
    if (current?.live?.timer) { clearTimeout(current.live.timer); current.live.timer = undefined }
    if (current?.live) current.live.active = false
  }

  const applyLive = (current, text) => {
    const live = current.live
    if (!live) return
    const span = liveSpan({
      originStart: live.originStart,
      liveText: live.text,
      caret: inputActions.captureInsertion(),
      firstSpan: live.firstSpan,
    })
    if (!span || !inputActions.insertText(text, span)) {
      // The draft moved out from under us (typing, another insertion): stop
      // rewriting and let the finished take insert once at the caret.
      live.active = false
      return
    }
    live.text = text
    live.firstSpan = undefined
  }

  const replaceLive = (current, text) => {
    const live = current?.live
    if (!live || live.text === '') return false
    const caret = inputActions.captureInsertion()
    if (!caret) return false
    const span = { start: live.originStart, end: live.originStart + live.text.length, draftRev: caret.draftRev }
    if (!inputActions.insertText(text, span)) return false
    live.text = text
    return true
  }

  const clearLive = (current) => {
    const live = current?.live
    if (!live || live.text === '') return
    const caret = inputActions.captureInsertion()
    if (caret) inputActions.insertText('', { start: live.originStart, end: live.originStart + live.text.length, draftRev: caret.draftRev })
    live.text = ''
  }

  const scheduleLive = (current) => {
    const live = current.live
    if (!live?.active || current.phase !== 'recording') return
    live.timer = setTimeout(() => { void livePass(current) }, liveIntervalMs((performance.now() - current.startedAt) / 1000))
  }

  // Re-transcribe the take so far and rewrite the text this take owns, so the
  // box fills in while you speak and a better pass corrects an earlier one.
  const livePass = async (current) => {
    const live = current.live
    const run = generation.current
    if (!live?.active || live.inFlight || current.phase !== 'recording' || active.current !== current) return
    if (performance.now() - current.startedAt < LIVE_FIRST_MS || current.capture.capturedSamples < current.capture.sampleRate * 0.3) {
      scheduleLive(current)
      return
    }
    live.inFlight = true
    try {
      const audio = await current.capture.snapshot(MAX_SECONDS)
      if (generation.current !== run || current.phase !== 'recording') return
      const result = await transcribe({ audioBase64: audioBase64(audio) }, current.abort.signal)
      if (generation.current !== run || current.phase !== 'recording') return
      const text = result.ok ? String(result.value?.text ?? '').trim() : ''
      if (text !== '' && text !== live.text) applyLive(current, text)
    } catch {
      // A live pass is advisory: a failed pass leaves the take recording.
    } finally {
      live.inFlight = false
      if (generation.current === run) scheduleLive(current)
    }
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
    setPhase('idle'); setMessage(''); setPending(''); setToggle(false); setLevel(0); setElapsed(0)
  }

  const fail = (text) => {
    const current = active.current
    if (current) stopMeter(current)
    active.current = undefined
    setPhase('error'); setMessage(text); setLevel(0); setElapsed(0)
  }

  // A live pass may still be in flight; the speech service handles one request
  // at a time, so the closing pass waits for it instead of racing it.
  const settleLive = async (current) => {
    for (let attempt = 0; attempt < 40 && current.live?.inFlight; attempt++) {
      await new Promise((resolve) => { setTimeout(resolve, 50) })
    }
  }

  const finish = async () => {
    const current = active.current
    if (!current || current.phase !== 'recording') return
    current.phase = 'transcribing'
    stopMeter(current)
    setPhase('transcribing'); setLevel(0)
    const run = generation.current
    try {
      await settleLive(current)
      const audio = await current.capture.stop(MAX_SECONDS)
      if (run !== generation.current) return
      const result = await transcribe({ audioBase64: audioBase64(audio) }, current.abort.signal)
      if (run !== generation.current) return
      const text = result.ok ? String(result.value?.text ?? '').trim() : ''
      const shown = current.live?.text ?? ''
      if (text === '') {
        // Keep what the live passes already wrote when the closing pass came
        // back empty or failed: the box is showing what was heard.
        if (shown === '') {
          fail(result.ok ? t('empty') : t('failed', { message: result.error?.message ?? 'unknown error' }))
          return
        }
      } else if (shown !== '') {
        if (!replaceLive(current, text)) {
          setPending(text)
          fail(t('conflict'))
          return
        }
      } else if (!inputActions.insertText(text, current.span)) {
        setPending(text)
        fail(t('conflict'))
        return
      }
      if (current.live) current.live.text = ''
      active.current = undefined
      setPhase('idle'); setMessage(''); setPending(''); setToggle(false)
    } catch (error) {
      if (run !== generation.current) return
      if (current.live?.text) {
        current.live.text = ''
        active.current = undefined
        setPhase('idle'); setMessage(''); setPending(''); setToggle(false)
        return
      }
      fail(errorText(error, t))
    } finally {
      if (active.current === current) active.current = undefined
    }
  }

  const start = async (source = 'pointer') => {
    if (locked || phaseRef.current === 'recording' || phaseRef.current === 'starting' || phaseRef.current === 'transcribing') return
    const run = generation.current + 1
    generation.current = run
    const capture = createCapture()
    const insertion = inputActions.captureInsertion()
    const current = {
      capture,
      abort: new AbortController(),
      span: insertion,
      // The take owns the text it inserts: `text` is what it has written, and
      // `firstSpan` is the selection it replaced when it started.
      live: { active: true, inFlight: false, firstSpan: insertion, originStart: insertion.start, text: '', timer: undefined },
      startedAt: performance.now(),
      phase: 'starting',
      source,
    }
    active.current = current
    setPhase('starting'); setMessage(''); setPending(''); setToggle(false); setLevel(0); setElapsed(0)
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
      const pressed = press.current
      if (source === 'pointer' && pressed?.released) {
        if (performance.now() - pressed.at >= TAP_MS) { void finish(); return }
        setToggle(true)
      }
    } catch (error) {
      if (generation.current !== run) return
      fail(errorText(error, t))
    }
  }

  const release = () => {
    const current = press.current
    // A keyboard take ends on keyup, not because a mouse button was released
    // somewhere else on the page.
    if (!current || current.source !== 'pointer' || current.released) return
    current.released = true
    const recording = active.current
    if (!recording || recording.phase !== 'recording') return
    if (performance.now() - current.at >= TAP_MS) { void finish(); return }
    setToggle(true)
  }

  const onPointerDown = (event) => {
    if (event.button !== 0) return
    event.preventDefault()
    if (phaseRef.current === 'recording' && toggleRef.current) { void finish(); return }
    if (phaseRef.current === 'recording' || phaseRef.current === 'starting' || phaseRef.current === 'transcribing') return
    press.current = { at: performance.now(), released: false, source: 'pointer' }
    void start('pointer')
  }

  const onKeyClick = (event) => {
    if (event.detail !== 0) return
    if (phaseRef.current === 'recording') { void finish(); return }
    if (phaseRef.current === 'idle' || phaseRef.current === 'error') void start('keyboard')
  }

  handlers.current = { start, finish, cancel, release }

  useEffect(() => {
    const onKeyDown = (event) => {
      if (event.key === 'Escape' && phaseRef.current !== 'idle') { event.preventDefault(); handlers.current.cancel(); return }
      if (event.altKey && !event.ctrlKey && !event.metaKey && !event.shiftKey && event.key.toLowerCase() === 'v') {
        if (event.repeat) return
        if (phaseRef.current === 'idle' || phaseRef.current === 'error') {
          event.preventDefault()
          press.current = { at: performance.now(), released: false, source: 'keyboard' }
          void handlers.current.start('keyboard')
        }
      }
    }
    const onKeyUp = (event) => {
      if (event.key === 'Escape') return
      if ((event.key.toLowerCase() === 'v' || event.key === 'Alt') && phaseRef.current === 'recording') {
        event.preventDefault()
        void handlers.current.finish()
      }
    }
    const onBlur = () => { if (phaseRef.current !== 'idle' && phaseRef.current !== 'error') handlers.current.cancel() }
    const onVisibility = () => { if (document.hidden && phaseRef.current !== 'idle' && phaseRef.current !== 'error') handlers.current.cancel() }
    const onPointerUp = () => handlers.current.release()
    const onPointerCancel = () => handlers.current.cancel()
    window.addEventListener('pointerup', onPointerUp)
    window.addEventListener('pointercancel', onPointerCancel)
    window.addEventListener('blur', onBlur)
    document.addEventListener('visibilitychange', onVisibility)
    document.addEventListener('keydown', onKeyDown)
    document.addEventListener('keyup', onKeyUp)
    return () => {
      window.removeEventListener('pointerup', onPointerUp)
      window.removeEventListener('pointercancel', onPointerCancel)
      window.removeEventListener('blur', onBlur)
      document.removeEventListener('visibilitychange', onVisibility)
      document.removeEventListener('keydown', onKeyDown)
      document.removeEventListener('keyup', onKeyUp)
      handlers.current.cancel()
    }
  }, [sessionId])

  if (!expanded) {
    return <button type="button" className="vp-trigger" disabled={locked}
      data-recording={phase === 'recording'} title={`${t('dictate')} — ${t('hotkey')}`}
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
          : toggle ? t('recording') : t('release')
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
