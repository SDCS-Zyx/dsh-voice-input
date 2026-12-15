# examples/asr_server.py

A working resident ASR server for `dsh-voice-input`, in one file: [sherpa-onnx](https://github.com/k2-fsa/sherpa-onnx) + [SenseVoice](https://github.com/FunAudioLLM/SenseVoice)
small (int8, CPU), speaking the plugin's line-JSON protocol. It is the same shape as the
reference setup — start it once, keep the model in memory, answer each slice in a fraction of
a second.

## 1. Install the dependencies

```sh
pip install sherpa-onnx numpy
```

## 2. Download a model

SenseVoice small handles Chinese, English, Japanese, Korean and Cantonese with punctuation. Model card: [sherpa-onnx-sense-voice-zh-en-ja-ko-yue-2024-07-17](https://huggingface.co/csukuangfj/sherpa-onnx-sense-voice-zh-en-ja-ko-yue-2024-07-17)

```sh
# ~228 MB int8 model
wget https://github.com/k2-fsa/sherpa-onnx/releases/download/asr-models/sherpa-onnx-sense-voice-zh-en-ja-ko-yue-2024-07-17.tar.bz2
tar -xjf sherpa-onnx-sense-voice-zh-en-ja-ko-yue-2024-07-17.tar.bz2
```

The extracted folder must contain `model.int8.onnx` and `tokens.txt` (a plain `model.onnx`
also works).

Any other [sherpa-onnx offline model](https://k2-fsa.github.io/sherpa/onnx/pretrained_models/index.html) with the same layout works as well: set `--language`
accordingly (`zh`, `en`, `ja`, `ko`, `yue`, or `auto`).

## 3. Run it

```sh
python asr_server.py --model-dir ./sherpa-onnx-sense-voice-zh-en-ja-ko-yue-2024-07-17 \
  --port 18743 --threads 4 --idle-timeout 900 \
  --allow-dir /path/to/recordings --token change-me
```

## 4. Point the plugin at it

In your DSH profile's `cordis.patch.yml`:

```yaml
- id: voice-input
  config:
    pythonPath: '/usr/bin/python3'
    asrScript: '/absolute/path/to/examples/asr_server.py'
    asrPort: 18743
    threads: 4
    idleTimeoutSeconds: 900
```

The plugin then starts and stops the script for you. Leave `transcribeUrl` empty: it takes
precedence over this path.

If you prefer to start the server yourself (a systemd unit, a scheduled task, a terminal),
keep it running and leave `pythonPath` / `asrScript` empty — the plugin only probes the port.

## Checking it by hand

```sh
printf '{"path": "/absolute/path/to/16k-mono.wav"}\n' | nc 127.0.0.1 18743
```

A good answer looks like:

```json
{"ok": true, "text": "今天外面风挺大的，晚上可能还要下雨。", "seconds": 8.2, "decodeMs": 281}
```

## Notes

- The server answers one request at a time, which is all the composer needs.
- Requests must name an absolute path inside the current working directory (or one of
  the directories passed with repeatable `--allow-dir`); the file is read, transcribed
  and left for the plugin to delete. The plugin starts the server with `workDir` as cwd,
  so its recordings are allowed automatically.
- Request lines are capped at 64 KiB and audio at `--max-bytes` (default 64 MiB).
- Pass `--token <secret>` to require a shared token; set the same value as `asrToken` in
  the plugin config (the plugin then sends it with each request and passes `--token`
  when it starts the server itself).
- `--idle-timeout 0` keeps it alive forever; the default 900 s matches the plugin's
  `idleTimeoutSeconds`.
- This file is an example, not the only option: any service that answers the protocol
  (resident) or a POST with `{"text": "..."}` (`transcribeUrl`) works.

---

## 中文速览

`examples/asr_server.py` 是一份能直接跑的常驻识别服务：sherpa-onnx + SenseVoice small（int8、纯 CPU），
说插件那套 line-JSON 协议。

1. `pip install sherpa-onnx numpy`
2. 下载模型 `sherpa-onnx-sense-voice-zh-en-ja-ko-yue-2024-07-17.tar.bz2`（约 228 MB）并解压，
   目录里要有 `model.int8.onnx` 和 `tokens.txt`
3. 跑：`python asr_server.py --model-dir <模型目录> --port 18743 --threads 4 --idle-timeout 900`
4. 在 profile 的 `cordis.patch.yml` 里把 `pythonPath`、`asrScript`、`asrPort` 指过去
   （`transcribeUrl` 留空，它优先级更高）；也可以自己常驻着跑，插件只探端口

手动验一句：`printf '{"path": "<绝对路径>/16k.wav"}\n' | nc 127.0.0.1 18743`（文件要在服务当前工作目录下，
或用 `--allow-dir <目录>` 放开；配了 `--token` 就在 JSON 里加 `"token": "..."`），
正常会回 `{"ok": true, "text": "…", "seconds": 8.2, "decodeMs": 281}`。服务默认只读当前工作目录下的 WAV、
单行请求上限 64 KiB、音频默认上限 64 MiB。
