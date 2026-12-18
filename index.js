import { existsSync } from 'node:fs'
import { homedir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { resolveConfig } from './lib/config.mjs'
import { ensureEngine, parakeetInstalled } from './lib/install.mjs'
import { createProvider } from './lib/provider.mjs'

export const name = 'dsh-voice-parakeet'
export const inject = ['speechToText']

const HERE = dirname(fileURLToPath(import.meta.url))

/**
 * Register Parakeet TDT 0.6B v3 as a speech-to-text provider. The browser
 * half mounts the authenticated `speech` Remote and renders the toggle-to-talk
 * microphone in the composer; every sample stays on this Host.
 */
export function apply(ctx, config = {}) {
  const resolved = resolveConfig(config, {
    home: process.env.DSH_HOME || join(process.env.HOME || homedir(), '.dsh'),
    packageRoot: HERE,
  })
  const installable = resolved.autoInstall && (resolved.backend === 'parakeet' || resolved.managedEngine)
  const ensure = installable ? () => ensureEngine({ config: resolved, logger: ctx.logger }) : undefined
  const provider = createProvider({ config: resolved, logger: ctx.logger, ensure })
  ctx.effect(() => {
    const dispose = ctx.speechToText.register(provider)
    return async () => {
      await dispose()
      await provider.dispose()
    }
  })
  const ready = resolved.backend === 'parakeet' ? parakeetInstalled(resolved) : existsSync(resolved.pythonPath)
  const label = resolved.backend === 'parakeet' ? resolved.parakeetModel : resolved.model
  if (ensure) {
    ensure().then(
      () => ctx.logger?.info?.(`[voice-parakeet] recognition engine ready (model ${label}, worker ${resolved.pythonPath})`),
      (error) => ctx.logger?.warn?.(`[voice-parakeet] recognition engine is not ready: ${error.message}; the next take retries`),
    )
  } else if (!ready) {
    ctx.logger?.warn?.(`[voice-parakeet] recognition engine is not installed; run: node ${join(HERE, 'scripts', 'setup-engine.mjs')}`)
  } else {
    ctx.logger?.info?.(`[voice-parakeet] Parakeet provider registered (model ${label}, worker ${resolved.pythonPath})`)
  }
}
