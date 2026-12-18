import { createEngine } from './engine.mjs'
import { DEFAULT_FILLERS, stripFillers } from './text.mjs'
import { validateWave } from './wave.mjs'

export const PROVIDER_ID = 'parakeet-tdt-v3'

/**
 * Process arguments and environment for the configured recognition worker.
 * @param {object} config resolved plugin configuration
 */
export function workerLaunch(config) {
  if (config.backend === 'parakeet') {
    return {
      args: [
        '--lib', config.parakeetLibDir,
        '--model', config.parakeetModel,
        '--threads', String(config.threads),
        '--vad-model', config.parakeetVadModel,
      ],
      // parakeet.cpp reads its own GGUF files; the ONNX Hugging Face cache is irrelevant.
      env: {},
    }
  }
  return {
    args: ['--model', config.model, '--quantization', config.quantization, '--threads', String(config.threads)],
    env: { HF_HOME: config.hfHome },
  }
}

/**
 * Build the SpeechProvider consumed by ctx.speechToText.
 * @param {object} options provider configuration and optional injected engine.
 */
export function createProvider({ config, engine, logger, spawnFn, ensure } = {}) {
  const launch = workerLaunch(config)
  const instance = engine ?? createEngine({
    pythonPath: config.pythonPath,
    workerPath: config.workerPath,
    args: launch.args,
    env: launch.env,
    startupTimeoutMs: config.startupTimeoutMs,
    idleTimeoutMs: config.idleTimeoutMs,
    logger,
    spawnFn,
  })
  let disposed = false

  return {
    info: {
      id: PROVIDER_ID,
      name: 'Parakeet TDT 0.6B v3',
      location: 'host-local',
      languages: ['auto'],
      setupEstimate: {
        recommendedDiskBytes: 2 * 1024 ** 3,
        expectedMemoryBytes: 2 * 1024 ** 3,
        minimumMinutes: 2,
        maximumMinutes: 15,
      },
    },

    async transcribe(input, signal) {
      if (input.language && input.language !== 'auto') {
        throw new Error(`Parakeet TDT v3 detects the language automatically; unsupported hint: ${input.language}`)
      }
      const { durationSeconds } = validateWave(input.audio, config.maxDurationSeconds)
      await ensure?.()
      const result = await instance.transcribe(input.audio, signal)
      const raw = String(result.text ?? '').trim()
      return {
        text: config.stripFillers === false ? raw : stripFillers(raw, config.fillers ?? DEFAULT_FILLERS),
        audioSeconds: durationSeconds,
        inferenceSeconds: Number(result.inferenceSeconds ?? 0),
      }
    },

    async dispose() {
      if (disposed) return
      disposed = true
      await instance.close()
    },
  }
}
