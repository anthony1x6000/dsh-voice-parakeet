"""JSON-lines stdin/stdout bridge to parakeet.cpp's C API.

Loads a Parakeet TDT 0.6B v3 GGUF (and an optional Silero VAD model) once, then
recognizes one canonical 16 kHz mono PCM16 WAV per line. The stdlib alone is
enough here: the C library talks to the GPU (or falls back to the CPU) itself.
Long clips are split by the VAD model before recognition so a single GPU
computer graph never outgrows the VRAM it happens to have.
"""
import argparse
import array
import base64
import ctypes
import io
import json
import os
import queue
import sys
import threading
import time
import wave

SAMPLE_RATE = 16000
THREADS_SYMBOL = "_ZN2pk15set_num_threadsEi"
SHUTDOWN_SYMBOL = "_ZN2pk16shutdown_backendEv"


def decode_wav(data):
    with wave.open(io.BytesIO(data), "rb") as source:
        if source.getnchannels() != 1 or source.getframerate() != SAMPLE_RATE or source.getsampwidth() != 2:
            raise ValueError("audio must be canonical 16 kHz mono PCM16 WAV")
        frames = source.readframes(source.getnframes())
    if not frames:
        raise ValueError("audio contains no samples")
    pcm = array.array("h")
    pcm.frombytes(frames)
    if sys.byteorder == "big":
        pcm.byteswap()
    return array.array("f", (value / 32768.0 for value in pcm))


def as_text(value):
    if isinstance(value, bytes):
        return value.decode("utf-8", "replace")
    return "" if value is None else str(value)


def read_requests(input_stream, requests, cancelled, lock):
    """Read stdin on a background thread so cancel lines are seen while the model runs."""
    for line in input_stream:
        line = line.strip()
        if not line:
            continue
        try:
            request = json.loads(line)
        except ValueError:
            continue
        if request.get("op") == "shutdown":
            requests.put(None)
            return
        if request.get("op") and not isinstance(request.get("id"), int):
            continue
        if request.get("op") == "cancel" and isinstance(request.get("id"), int):
            with lock:
                cancelled.add(request["id"])
            continue
        requests.put(request)
    requests.put(None)


class Cancelled(Exception):
    """Raised between VAD segments when a live pass has been superseded."""


class Library:
    """Thin owner of the loaded shared library and the prototypes it needs."""

    def __init__(self, lib_dir):
        self.raw = ctypes.CDLL(os.path.join(lib_dir, "libparakeet.so"))
        self._fn("parakeet_capi_load", [ctypes.c_char_p], ctypes.c_void_p)
        self._fn("parakeet_capi_load_error", [], ctypes.c_char_p)
        self._fn("parakeet_capi_last_error", [ctypes.c_void_p], ctypes.c_char_p)
        self._fn("parakeet_capi_free", [ctypes.c_void_p], None)
        self._fn("parakeet_capi_free_string", [ctypes.c_void_p], None)
        self._fn("parakeet_capi_transcribe_pcm",
                 [ctypes.c_void_p, ctypes.POINTER(ctypes.c_float), ctypes.c_int, ctypes.c_int, ctypes.c_int],
                 ctypes.c_void_p)
        self._fn("parakeet_capi_vad_pcm_json",
                 [ctypes.c_void_p, ctypes.POINTER(ctypes.c_float), ctypes.c_int, ctypes.c_int, ctypes.c_char_p],
                 ctypes.c_void_p)
        self.set_threads = self._optional_symbol(THREADS_SYMBOL, [ctypes.c_int], None)
        self.shutdown = self._optional_symbol(SHUTDOWN_SYMBOL, [], None)

    def _fn(self, name, argtypes, restype):
        function = getattr(self.raw, name)
        function.argtypes = argtypes
        function.restype = restype
        return function

    def _optional_symbol(self, name, argtypes, restype):
        function = getattr(self.raw, name, None)
        if function is not None:
            function.argtypes = argtypes
            function.restype = restype
        return function


def float_buffer(samples):
    return (ctypes.c_float * len(samples)).from_buffer(samples)


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("--lib", required=True, help="directory containing libparakeet.so")
    parser.add_argument("--model", required=True, help="Parakeet TDT GGUF")
    parser.add_argument("--threads", type=int, default=2)
    parser.add_argument("--vad-model", default="", help="Silero VAD GGUF; needed for long clips")
    parser.add_argument("--vad-after-seconds", type=float, default=120.0)
    parser.add_argument("--vad-max-seconds", type=float, default=30.0)
    args = parser.parse_args()

    try:
        library = Library(args.lib)
    except OSError as error:
        print(json.dumps({"type": "error", "message": f"failed to load libparakeet.so: {error}"}), flush=True)
        return 1
    if library.set_threads is not None:
        library.set_threads(args.threads)

    asr = None
    vad = None
    try:
        asr = library.raw.parakeet_capi_load(args.model.encode("utf-8"))
        if not asr:
            reason = as_text(library.raw.parakeet_capi_load_error())
            print(json.dumps({"type": "error", "message": f"failed to load {args.model}: {reason}"}), flush=True)
            return 1
        if args.vad_model:
            vad = library.raw.parakeet_capi_load(args.vad_model.encode("utf-8"))
            if not vad:
                reason = as_text(library.raw.parakeet_capi_load_error())
                print(json.dumps({"type": "error", "message": f"failed to load {args.vad_model}: {reason}"}), flush=True)
                return 1
        print(json.dumps({"type": "ready", "model": args.model}), flush=True)

        requests = queue.Queue()
        cancelled = set()
        lock = threading.Lock()
        reader = threading.Thread(target=read_requests, args=(sys.stdin, requests, cancelled, lock), daemon=True)
        reader.start()

        def try_cancelled(request_id):
            with lock:
                hit = request_id in cancelled
                cancelled.discard(request_id)
                return hit

        current_id = [None]

        def transcribe(samples):
            raw = library.raw.parakeet_capi_transcribe_pcm(asr, float_buffer(samples), len(samples), SAMPLE_RATE, 0)
            if not raw:
                raise RuntimeError(as_text(library.raw.parakeet_capi_last_error(asr)))
            try:
                return as_text(ctypes.string_at(raw))
            finally:
                library.raw.parakeet_capi_free_string(raw)

        def segment_texts(samples, started):
            """Silero segments -> per-segment transcripts, joined like the runtime does."""
            options = json.dumps({"mode": "segments", "max_segment": args.vad_max_seconds}).encode("utf-8")
            raw = library.raw.parakeet_capi_vad_pcm_json(vad, float_buffer(samples), len(samples), SAMPLE_RATE, options)
            if not raw:
                raise RuntimeError(as_text(library.raw.parakeet_capi_last_error(vad)))
            try:
                payload = json.loads(as_text(ctypes.string_at(raw)))
            finally:
                library.raw.parakeet_capi_free_string(raw)
            texts = []
            total = len(samples)
            for segment in payload.get("segments", []):
                start = max(0, min(total, int(round(segment["start"] * SAMPLE_RATE))))
                end = max(0, min(total, int(round(segment["end"] * SAMPLE_RATE))))
                if end <= start:
                    continue
                if try_cancelled(current_id[0]):
                    raise Cancelled()
                text = transcribe(samples[start:end])
                if text:
                    texts.append(text)
            return " ".join(texts), time.perf_counter() - started

        while True:
            request = requests.get()
            if request is None:
                break
            request_id = request.get("id")
            if not isinstance(request_id, int) or not isinstance(request.get("audio"), str):
                continue
            current_id[0] = request_id
            if try_cancelled(request_id):
                print(json.dumps({"id": request_id, "cancelled": True}), flush=True)
                continue
            try:
                samples = decode_wav(base64.b64decode(request["audio"]))
                started = time.perf_counter()
                if len(samples) > args.vad_after_seconds * SAMPLE_RATE:
                    if vad is None:
                        raise RuntimeError(
                            f"audio longer than {args.vad_after_seconds:g} seconds needs the VAD model (--vad-model)"
                        )
                    text, elapsed = segment_texts(samples, started)
                else:
                    text = transcribe(samples)
                    elapsed = time.perf_counter() - started
                if try_cancelled(request_id):
                    print(json.dumps({"id": request_id, "cancelled": True}), flush=True)
                    continue
                print(json.dumps({"id": request_id, "text": text, "inferenceSeconds": round(elapsed, 3)}), flush=True)
            except Cancelled:
                print(json.dumps({"id": request_id, "cancelled": True}), flush=True)
            except Exception as error:  # a bad request must not take the worker down
                try_cancelled(request_id)
                print(json.dumps({"id": request_id, "error": str(error)}), flush=True)
    finally:
        if vad:
            library.raw.parakeet_capi_free(vad)
        if asr:
            library.raw.parakeet_capi_free(asr)
        if library.shutdown is not None:
            library.shutdown()
    return 0


if __name__ == "__main__":
    sys.exit(main())
