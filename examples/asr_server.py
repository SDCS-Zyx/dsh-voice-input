#!/usr/bin/env python3
"""Reference resident ASR server for dsh-voice-input (line-JSON, loopback TCP).

Why resident: sherpa-onnx spends a few seconds loading the model, so one process keeps
it in memory and answers each slice in well under a second. The plugin starts this
script on first use (`pythonPath` + `asrScript`) and it exits after `--idle-timeout`
seconds without requests.

Protocol (one UTF-8 JSON object per line):
    request   {"path": "/abs/path/rec.wav"}
    reply     {"ok": true, "text": "...", "seconds": 1.8, "decodeMs": 240}
    failure   {"ok": false, "error": "..."}

Model: SenseVoice small, int8, CPU. Download from
    https://github.com/k2-fsa/sherpa-onnx/releases/tag/asr-models
    sherpa-onnx-sense-voice-zh-en-ja-ko-yue-2024-07-17.tar.bz2
and point --model-dir at the extracted folder (it must contain model.int8.onnx and
tokens.txt). Any sherpa-onnx offline model with the same layout works too.

Requirements: pip install sherpa-onnx numpy

Usage:
    python asr_server.py --model-dir /path/to/sense-voice --port 18743 --threads 4
"""

import argparse
import json
import os
import socket
import sys
import time
import wave

import numpy as np


TARGET_SR = 16000


def read_wav(path):
    """Read a PCM WAV of any rate / channel count as 16 kHz mono float32."""
    with wave.open(path, "rb") as handle:
        rate = handle.getframerate()
        channels = handle.getnchannels()
        width = handle.getsampwidth()
        frames = handle.getnframes()
        if frames <= 0:
            raise ValueError("empty audio: %s" % path)
        raw = handle.readframes(frames)
    if width == 2:
        samples = np.frombuffer(raw, dtype="<i2").astype(np.float32) / 32768.0
    elif width == 4:
        samples = np.frombuffer(raw, dtype="<i4").astype(np.float32) / 2147483648.0
    elif width == 1:
        samples = (np.frombuffer(raw, dtype=np.uint8).astype(np.float32) - 128.0) / 128.0
    else:
        raise ValueError("unsupported sample width %d: %s" % (width, path))
    if channels > 1:
        samples = samples.reshape(-1, channels).mean(axis=1)
    if rate != TARGET_SR:
        samples = resample(samples, rate, TARGET_SR)
    return samples


def resample(samples, rate_from, rate_to):
    if rate_from == rate_to or len(samples) == 0:
        return samples
    count = int(round(len(samples) * rate_to / rate_from))
    if count <= 0:
        return samples
    source = np.arange(len(samples), dtype=np.float64)
    target = np.linspace(0, len(samples) - 1, count, dtype=np.float64)
    return np.interp(target, source, samples).astype(np.float32)


def build_recognizer(model_dir, threads, language):
    import sherpa_onnx

    model = os.path.join(model_dir, "model.int8.onnx")
    if not os.path.exists(model):
        model = os.path.join(model_dir, "model.onnx")
    tokens = os.path.join(model_dir, "tokens.txt")
    if not os.path.exists(model) or not os.path.exists(tokens):
        raise SystemExit("model.int8.onnx / tokens.txt not found under %s" % model_dir)
    kwargs = dict(
        model=model,
        tokens=tokens,
        num_threads=threads,
        debug=False,
        use_itn=True,
        language=language,
    )
    if hasattr(sherpa_onnx.OfflineRecognizer, "from_sense_voice"):
        return sherpa_onnx.OfflineRecognizer.from_sense_voice(**kwargs)
    # Older sherpa-onnx releases expose one generic builder.
    return sherpa_onnx.OfflineRecognizer.from_transducer(**kwargs)


def transcribe(recognizer, path):
    samples = read_wav(path)
    started = time.time()
    stream = recognizer.create_stream()
    stream.accept_waveform(TARGET_SR, samples)
    recognizer.decode_stream(stream)
    text = stream.result.text.strip()
    decode_ms = int((time.time() - started) * 1000)
    return {
        "ok": True,
        "text": text,
        "seconds": round(len(samples) / float(TARGET_SR), 2),
        "decodeMs": decode_ms,
    }


def serve(recognizer, host, port, idle_timeout):
    listener = socket.socket(socket.AF_INET, socket.SOCK_STREAM)
    listener.setsockopt(socket.SOL_SOCKET, socket.SO_REUSEADDR, 1)
    listener.bind((host, port))
    listener.listen(8)
    print("listening on %s:%d" % (host, port), flush=True)
    last_used = time.time()
    while True:
        if idle_timeout > 0:
            remaining = idle_timeout - (time.time() - last_used)
            if remaining <= 0:
                print("idle for %ds, exiting" % idle_timeout, flush=True)
                return
            listener.settimeout(min(remaining, 5.0))
        else:
            listener.settimeout(None)
        try:
            connection, _ = listener.accept()
        except socket.timeout:
            continue
        with connection:
            last_used = time.time()
            buffer = b""
            while b"\n" not in buffer:
                chunk = connection.recv(65536)
                if not chunk:
                    break
                buffer += chunk
            line = buffer.split(b"\n", 1)[0].decode("utf-8", "replace").strip()
            if not line:
                continue
            try:
                request = json.loads(line)
                path = str(request.get("path") or "")
                if not path or not os.path.isabs(path):
                    raise ValueError("path must be an absolute file path")
                reply = transcribe(recognizer, path)
            except Exception as error:  # noqa: BLE001 - one bad request must not kill the server
                reply = {"ok": False, "error": "%s: %s" % (type(error).__name__, error)}
            connection.sendall((json.dumps(reply, ensure_ascii=False) + "\n").encode("utf-8"))


def main():
    parser = argparse.ArgumentParser(description="Resident ASR server for dsh-voice-input")
    parser.add_argument("--model-dir", required=True, help="folder with model.int8.onnx and tokens.txt")
    parser.add_argument("--host", default="127.0.0.1")
    parser.add_argument("--port", type=int, default=18743)
    parser.add_argument("--threads", type=int, default=4)
    parser.add_argument("--language", default="zh", help="zh, en, ja, ko, yue or auto")
    parser.add_argument("--idle-timeout", type=int, default=900, help="exit after this many idle seconds (0 = never)")
    args = parser.parse_args()

    recognizer = build_recognizer(args.model_dir, args.threads, args.language)
    try:
        serve(recognizer, args.host, args.port, args.idle_timeout)
    except KeyboardInterrupt:
        pass
    return 0


if __name__ == "__main__":
    sys.exit(main())
