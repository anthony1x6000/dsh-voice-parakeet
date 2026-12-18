# dsh-voice-parakeet

Toggle-to-talk dictation in the DeepSeek Harness Web composer, transcribed by
[NVIDIA Parakeet TDT 0.6B v3](https://huggingface.co/nvidia/parakeet-tdt-0.6b-v3)
through [parakeet.cpp](https://github.com/mudler/parakeet.cpp) on the Host that
runs DSH. The runtime uses an NVIDIA GPU through CUDA when it finds one and
falls back to the CPU otherwise; the older onnx-asr engine remains available as
the `onnx` backend for other platforms.

Click the microphone beside the composer to start recording and click it again
(or the stop button that appears) to transcribe. The microphone is a switch, not
a hold: nothing ends a take when you let go of a button, so a long answer stays
open until you close it. `Alt+V` toggles from the keyboard; `Escape` discards the
take without inserting anything. Focusing another window, switching tabs or
minimizing keeps the take recording — page focus is not a recording input, so
you can think out loud while looking somewhere else and the draft keeps filling.

**The draft fills in as you speak.** While the take is open, the plugin
re-transcribes everything captured so far every second or two and rewrites the
text that take owns, so an early rough pass is corrected by the next one instead
of piling up. The final pass when you stop replaces it with the whole take's
transcript. Because the composer face is insert-only, the take owns one range —
but that range is found by its text, not by its old offsets: you can edit the
draft while the take is still recording, and typing elsewhere moves the range
instead of breaking it. Edit the transcript itself and the take keeps your
words, then only appends the tail a later pass adds; a correction is never
appended as a duplicate, and a pass that no longer fits leaves the draft
exactly as you typed it.

Only the browser records. Capture reads PCM straight from a Web Audio graph —
no MediaRecorder container, so no `decodeAudioData` step that can reject a good
take. The WAV is sent over the authenticated DSH Web Remote to this Host,
recognized in memory, and discarded; transcripts are never added to the Session
until you submit the draft.

## Requirements

- The Web UI in a browser, on a page served from a **secure context**: `https://`
  or `localhost`. A tailnet URL such as `http://100.x.y.z:4890` is not one, and
  browsers then hide `navigator.mediaDevices` completely — the mic button says
  the page is on plain HTTP and to open the HTTPS URL. Three ways to get a
  secure page, no code changes needed for any of them:
  - `dsh-tailnet`'s TLS listener: `https://<host>:8443` (self-signed certificate
    until `tailscale cert` is available).
  - Tailscale Serve: `sudo tailscale serve --bg --https=4890 http://127.0.0.1:4890`,
    then open `https://<host>.ts.net:4890`.
  - An SSH local forward (`ssh -L 4890:127.0.0.1:4890 <host>`), then open
    `http://127.0.0.1:4890` — loopback is always a secure context.
- **Linux x64** on the Host for the default parakeet.cpp backend, with Python 3
  (the standard library is enough for its worker; no venv or packages) and
  `tar`, plus libgomp. The CUDA runtime archive needs glibc 2.38 or newer; the
  small CPU archive needs glibc 2.34. On other platforms the plugin defaults to
  the ONNX engine, which needs `uv` and `python3` instead.
- An optional NVIDIA GPU. The installer picks the CUDA runtime when
  `/dev/nvidia0` exists and the 1.5 MB CPU runtime otherwise; CUDA is also
  chosen at inference time when available, and a machine without a working GPU
  falls back to CPU automatically. The CUDA 12 runtime and cuBLAS libraries are
  bundled in the runtime archive, so no system CUDA install is required. On a
  Quadro P1000 (4 GB, compute 6.1) the model needs about 1 GB of VRAM and the
  CUDA backend works, with CUDA graphs disabled by the driver/toolkit.
- About 1.7 GB to download on first setup (758 MB CUDA runtime, 941 MB q8 model,
  1.3 MB Silero VAD model), about 2 GB on disk afterwards; the ONNX fallback
  downloads about 660 MB. Roughly 2 GB of RAM while the worker is loaded. The
  worker is released after ten idle minutes; the next take pays the model load
  again (around a second warm, a few seconds after a reboot).

### When the page must stay on plain HTTP

The block is the browser's, not the plugin's: in an insecure context Chromium
removes `navigator.mediaDevices` before any page script runs, so nothing served
over `http://` can work around it from the server side. What can be changed is
the browser's opinion of *one origin*.

Chromium, Edge and Brave accept an origin allowlist flag. Pass the origin
exactly as the address bar shows it (scheme, host, port, no path), and use a
separate profile — Chromium ignores the flag for the default profile, so keep
`--user-data-dir` out of your normal browsing profile and paste the token URL
once:

```sh
# Linux
brave --user-data-dir=/tmp/dsh-http \
  --unsafely-treat-insecure-origin-as-secure=http://your-host.your-tailnet.ts.net:4890 \
  "http://your-host.your-tailnet.ts.net:4890/?token=..."

# macOS
"/Applications/Brave Browser.app/Contents/MacOS/Brave Browser" \
  --user-data-dir=/tmp/dsh-http \
  --unsafely-treat-insecure-origin-as-secure=http://your-host.your-tailnet.ts.net:4890 \
  "http://your-host.your-tailnet.ts.net:4890/?token=..."
```

On Windows, add the flags to a shortcut's target, or start the browser with them
from `cmd`:

```bat
"C:\Program Files\BraveSoftware\Brave-Browser\Application\brave.exe" ^
  --user-data-dir=%TEMP%\dsh-http ^
  --unsafely-treat-insecure-origin-as-secure=http://your-host.your-tailnet.ts.net:4890 ^
  "http://your-host.your-tailnet.ts.net:4890/?token=..."
```

Firefox has the same idea as a preference: set
`dom.securecontext.allowlist` in `about:config` to `http://your-host.your-tailnet.ts.net:4890`
(comma-separate several origins).

Safari, and every iOS browser, has no equivalent, so those devices need one of
the HTTPS options above.

A quick way to confirm the flag took effect: open the GUI's console and check
`window.isSecureContext` — it must be `true`, and `navigator.mediaDevices` must
exist, before the mic button can work.

## Install

Install this directory as a profile bundle, then enable it in Settings → Plugins
if needed. Nothing else needs enabling.

The plugin prepares its own Host engine when DSH loads it: on Linux x64 it
downloads and checksum-verifies the parakeet.cpp runtime (CUDA when an NVIDIA
device is present, CPU otherwise), the q8 Parakeet GGUF and the Silero VAD GGUF,
unpacks the runtime, and warms the worker so the model is ready before the first
take. A take made before that finishes waits for it instead of failing. The
first run therefore takes a few minutes and about 1.7 GB of downloads. The DSH
log shows progress. Steps that are already done are skipped, and a failed
download is discarded rather than left half-written.

To do the same work now with output on the terminal, run:

```sh
node scripts/setup-engine.mjs
# or pick an engine explicitly:
node scripts/setup-engine.mjs --backend parakeet
node scripts/setup-engine.mjs --backend onnx
```

Both paths are idempotent: finished steps are reused. With the `onnx` backend
(and on non-Linux-x64 hosts) the installer instead creates a venv, installs
`onnx-asr[cpu,hub]` and downloads the INT8 weights, as before; `--python`
selects the interpreter for the parakeet worker and the base interpreter for the
venv. The setup script takes `--data-root`, `--backend`, `--model`,
`--quantization`, `--threads`, `--uv`, `--python` and `--skip-warm`.

## Configuration

Edit the `voice-parakeet` row in the profile's `cordis.patch.yml`:

| Key | Default | Meaning |
| --- | --- | --- |
| `dataRoot` | `~/.dsh/voice-parakeet` | Runtime, model and worker data (plus the venv/Hugging Face cache for the ONNX backend) |
| `backend` | `auto` | `auto` selects `parakeet` on Linux x64 and `onnx` elsewhere; `parakeet` and `onnx` force a choice |
| `pythonPath` | `python3` (parakeet) / `<dataRoot>/venv/bin/python` (onnx) | Interpreter for the worker; for ONNX a custom path is never installed into |
| `autoInstall` | `true` | Prepare the selected engine on load; `false` leaves installing to `scripts/setup-engine.mjs` |
| `model` | `nemo-parakeet-tdt-0.6b-v3` | ONNX backend only: onnx-asr model name or local directory |
| `quantization` | `int8` | ONNX backend only: `int8`, `fp32`, or empty for the checkpoint default |
| `threads` | `2` | Worker CPU threads (ONNX intra-op threads; parakeet.cpp thread pool) |
| `startupTimeoutMs` | `600000` | First request may include a cold model load |
| `idleTimeoutMs` | `600000` | Kill the worker after this idle time; `0` keeps it |
| `maxDurationSeconds` | `600` | Recording ceiling in seconds; `0` removes it |
| `stripFillers` | `true` | Drop filler words from every transcript |
| `fillers` | `um, uh, er, erm, ah, yeah` | Words treated as fillers; `null` keeps them all |

Fillers are removed on the Host, so live text and the final transcript agree:
`um`, `uh`, `er`, `erm`, `ah` and `yeah` are dropped by default, along with the
punctuation they drag along, and a sentence that opened with one stays
capitalized. Set `stripFillers: false` to keep every word, or `fillers: [...]`
to choose your own list (`fillers: null` keeps them all).

A take has no practical short cap: `maxDurationSeconds` defaults to ten
minutes, the label warns once a take passes two minutes, and the last thirty
seconds before the ceiling count down in the label before the take stops.
`maxDurationSeconds: 0` removes the ceiling entirely, which only makes sense on
a machine with the time for the whole recording — the WAV is sent in one request
at the end, so ten minutes is about 19 MB of base64. Single-pass GPU attention
allocates memory quadratically: on the 4 GB test card the direct path succeeded
up to 3 minutes (about 1.7 GB for the inference graph, plus about 1 GB of
weights) and crashed with CUDA out of memory at 4 minutes. The parakeet worker
therefore switches to Silero VAD segmentation for clips longer than two minutes
(`--vad-after-seconds 120`, segments capped at 30 s). On the 4 GB test machine a
two-minute clip takes about 5–6 s either way; a five-minute clip is handled in
about 11–13 s through VAD instead of crashing, and a ten-minute clip completes
in about 20–25 s. The ONNX fallback has no such limit but is several times
slower.


## Limits

- The multilingual checkpoint detects the language itself; the service hint is
  `auto`. Parakeet is most accurate on its 25 supported European languages.
- One request runs at a time; a press is ignored while a take is being finalized.
- The parakeet.cpp worker runs on the NVIDIA GPU when it is usable and falls
  back to the CPU automatically; the ONNX backend is CPU-only. On a Quadro
  P1000, a warm 6-second clip is about 0.25 s and 30 seconds about 1.05 s, where
  the ONNX CPU backend takes roughly 1–10 s for the same clips. Clips over two
  minutes go through Silero VAD, which cuts at pauses rather than sentence
  boundaries, so a cut point can change punctuation, capitalization, or the
  split of a word at that point; the words stay intact in every long-audio test
  so far. On the LibriSpeech dev-dummy fixtures, normalized WER was 3.4% for
  24 short clips with parakeet.cpp q8 (vs 11.3% for ONNX int8, which also
  returned two empty transcripts); over 32–240 s concatenations it was 3.5–5.2%
  per clip (4.4% across 32–183 s direct, 4.7% the same clips through VAD, 5.2%
  at 240 s through VAD). ONNX int8 matched that WER at 32 s and 62 s and
  reported 5.1% at 122 s but took 2.8–17.4 s where parakeet took 1.2–10.5 s.
  q8, f16 and CPU parakeet outputs were byte-identical on the short set.
- The parakeet.cpp runtime and GGUF files require the pinned checksums in
  `lib/install.mjs`; setup downloads them and does not vendor them. The GPU
  path depends on the driver's CUDA 12 support and a card with enough VRAM.
- The browser half is a prebuilt bundle pinned to DSH `0.3.0-rc.2`'s generated
  speech Remote. After upgrading DSH, run `pnpm install && pnpm run build:client`
  and restart the Host so descriptors match again.

## Development

```sh
pnpm install
pnpm test
pnpm run build:client
```
