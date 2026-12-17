# dsh-voice-parakeet

Toggle-to-talk dictation in the DeepSeek Harness Web composer, transcribed by
[NVIDIA Parakeet TDT 0.6B v3](https://huggingface.co/nvidia/parakeet-tdt-0.6b-v3)
through [onnx-asr](https://github.com/istupakov/onnx-asr) on the Host that runs DSH.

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
- `uv` and `python3` on the Host. The plugin sets up its own engine from them
  (see Install); without `uv` the first take reports the install hint instead.
- About 660 MB of disk for the INT8 model, roughly 2 GB of RAM while the worker
  is loaded (it is released after ten idle minutes).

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

The plugin prepares its own Host engine when DSH loads it: it creates the venv,
installs onnx-asr and downloads the INT8 weights in the background. A take made
before that finishes waits for it instead of failing. The first run therefore
takes a few minutes and about 660 MB of disk. The DSH log shows progress.

To do the same work now with output on the terminal, run:

```sh
node scripts/setup-engine.mjs
```

Both paths are idempotent: finished steps are reused.

## Configuration

Edit the `voice-parakeet` row in the profile's `cordis.patch.yml`:

| Key | Default | Meaning |
| --- | --- | --- |
| `dataRoot` | `~/.dsh/voice-parakeet` | Venv, Hugging Face cache and worker data |
| `pythonPath` | `<dataRoot>/venv/bin/python` | Interpreter with `onnx-asr` installed; a custom path is never installed into |
| `autoInstall` | `true` | Prepare the default engine on load; `false` leaves installing to `scripts/setup-engine.mjs` |
| `model` | `nemo-parakeet-tdt-0.6b-v3` | onnx-asr model name or local directory |
| `quantization` | `int8` | `int8`, `fp32`, or empty for the checkpoint default |
| `threads` | `2` | ONNX Runtime intra-op threads |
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
a machine with the RAM and CPU time for the whole recording — the WAV is sent in
one request at the end, so ten minutes is about 19 MB of base64 and roughly a
minute of CPU inference.


## Limits

- The multilingual checkpoint detects the language itself; the service hint is
  `auto`. Parakeet is most accurate on its 25 supported European languages.
- One request runs at a time; a press is ignored while a take is being finalized.
- The Host engine is CPU-only. On this VM a 6-second clip transcribes in well
  under a second after the model is warm.
- The browser half is a prebuilt bundle pinned to DSH `0.3.0-rc.2`'s generated
  speech Remote. After upgrading DSH, run `pnpm install && pnpm run build:client`
  and restart the Host so descriptors match again.

## Development

```sh
pnpm install
pnpm test
pnpm run build:client
```
