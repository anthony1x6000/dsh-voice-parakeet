"""JSON-lines stdin/stdout bridge to onnx-asr.

Loads Parakeet TDT 0.6B v3 once, then recognizes one canonical 16 kHz mono
PCM16 WAV per line. The Node half owns process lifetime and serialization.
"""
import argparse
import base64
import io
import json
import sys
import time
import wave

import numpy as np


def decode_wav(data):
    with wave.open(io.BytesIO(data), "rb") as source:
        if source.getnchannels() != 1 or source.getframerate() != 16000 or source.getsampwidth() != 2:
            raise ValueError("audio must be canonical 16 kHz mono PCM16 WAV")
        frames = source.readframes(source.getnframes())
    if not frames:
        raise ValueError("audio contains no samples")
    return np.frombuffer(frames, dtype="<i2").astype(np.float32) / 32768.0


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("--model", default="nemo-parakeet-tdt-0.6b-v3")
    parser.add_argument("--quantization", default="int8")
    parser.add_argument("--threads", type=int, default=2)
    args = parser.parse_args()

    import onnx_asr
    import onnxruntime as ort

    session_options = ort.SessionOptions()
    session_options.intra_op_num_threads = args.threads
    session_options.inter_op_num_threads = 1
    session_options.execution_mode = ort.ExecutionMode.ORT_SEQUENTIAL
    try:
        options = {"providers": ["CPUExecutionProvider"], "sess_options": session_options}
        if args.quantization:
            options["quantization"] = args.quantization
        model = onnx_asr.load_model(args.model, **options)
    except Exception as error:  # load failure must be visible to the Host
        print(json.dumps({"type": "error", "message": f"failed to load {args.model}: {error}"}), flush=True)
        return 1

    print(json.dumps({"type": "ready", "model": args.model}), flush=True)
    for line in sys.stdin:
        line = line.strip()
        if not line:
            continue
        try:
            request = json.loads(line)
        except ValueError:
            continue
        if request.get("op") == "shutdown":
            break
        request_id = request.get("id")
        try:
            samples = decode_wav(base64.b64decode(request["audio"]))
            started = time.perf_counter()
            text = model.recognize(samples, sample_rate=16000) or ""
            elapsed = time.perf_counter() - started
            print(json.dumps({"id": request_id, "text": str(text), "inferenceSeconds": round(elapsed, 3)}), flush=True)
        except Exception as error:
            print(json.dumps({"id": request_id, "error": str(error)}), flush=True)
    return 0


if __name__ == "__main__":
    sys.exit(main())
