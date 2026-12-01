# dsh-voice-parakeet

Hold-to-talk dictation in the DeepSeek Harness Web composer, transcribed by
[NVIDIA Parakeet TDT 0.6B v3](https://huggingface.co/nvidia/parakeet-tdt-0.6b-v3)
through [onnx-asr](https://github.com/istupakov/onnx-asr) on the Host that runs DSH.

Press and hold the microphone beside the composer, speak, and release. The
transcript is inserted into the draft at the caret where recording started so a
late arrival never overwrites text typed meanwhile. `Alt+V` performs the same
hold gesture from the keyboard; `Escape` cancels.

Only the browser records. The WAV is sent over the authenticated DSH Web Remote
to this Host, recognized in memory, and discarded; transcripts are never added
to the Session until you submit the draft.

## Requirements

- The Web UI, with a browser that may use the microphone over HTTPS or localhost.
  A tailnet address such as `http://100.x.y.z:4890` is a secure context in Chrome
  only where the browser treats the origin as trustworthy; the `dsh-remote`
  plugin's token URL over Tailscale Serve/`https://*.ts.net` works.
- `uv` and `python3` on the Host for the one-time engine setup.
- About 660 MB of disk for the INT8 model, roughly 2 GB of RAM while the worker
  is loaded (it is released after ten idle minutes).

## Install

```sh
# 1. Prepare the Host engine (idempotent; downloads weights once).
node scripts/setup-engine.mjs

# 2. Install this directory as a profile bundle, then enable it in
#    Settings → Plugins if needed.
```

The bundle supplies the experimental speech-to-text service, its authenticated
Web Remote, and the provider. Nothing else needs enabling.

## Configuration

Edit the `voice-parakeet` row in the profile's `cordis.patch.yml`:

| Key | Default | Meaning |
| --- | --- | --- |
| `dataRoot` | `~/.dsh/voice-parakeet` | Venv, Hugging Face cache and worker data |
| `pythonPath` | `<dataRoot>/venv/bin/python` | Interpreter with `onnx-asr` installed |
| `model` | `nemo-parakeet-tdt-0.6b-v3` | onnx-asr model name or local directory |
| `quantization` | `int8` | `int8`, `fp32`, or empty for the checkpoint default |
| `threads` | `2` | ONNX Runtime intra-op threads |
| `startupTimeoutMs` | `600000` | First request may include a cold model load |
| `idleTimeoutMs` | `600000` | Kill the worker after this idle time; `0` keeps it |
| `maxDurationSeconds` | `120` | Rejected recordings above this length |

The UI caps a single hold at 60 seconds and shows a level meter while recording.

## Limits

- The multilingual checkpoint detects the language itself; the service hint is
  `auto`. Parakeet is most accurate on its 25 supported European languages.
- One request runs at a time; a second hold waits for the first.
- The Host engine is CPU-only. On this VM a 6-second clip transcribes in well
  under a second after the model is warm.
- The browser half is a prebuilt bundle pinned to DSH `0.2.2-rc.5`'s generated
  speech Remote. After upgrading DSH, run `pnpm install && pnpm run build:client`
  and restart the Host so descriptors match again.

## Development

```sh
pnpm install
pnpm test
pnpm run build:client
```
