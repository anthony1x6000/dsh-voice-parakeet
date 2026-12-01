import process from 'node:process'
import { createInterface } from 'node:readline'

if (process.env.FAKE_WORKER_MODE === 'load-failure') {
  process.stdout.write(JSON.stringify({ type: 'error', message: 'no model for you' }) + '\n')
  process.exit(1)
}
process.stdout.write(JSON.stringify({ type: 'ready', model: 'fake' }) + '\n')

const lines = createInterface({ input: process.stdin })
lines.on('line', (line) => {
  let request
  try { request = JSON.parse(line) } catch { return }
  if (request.op === 'shutdown') process.exit(0)
  if (process.env.FAKE_WORKER_MODE === 'crash') process.exit(9)
  if (process.env.FAKE_WORKER_MODE === 'query-error') {
    process.stdout.write(JSON.stringify({ id: request.id, error: 'decode exploded' }) + '\n')
    return
  }
  process.stdout.write(JSON.stringify({ id: request.id, text: ' hello world ', inferenceSeconds: 0.5 }) + '\n')
})
