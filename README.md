# dsh-voice-input

<p align="center">
  <img src="https://img.shields.io/badge/English-4C8DFF?style=for-the-badge" alt="English">
  <a href="README.zh-CN.md"><img src="https://img.shields.io/badge/%E7%AE%80%E4%BD%93%E4%B8%AD%E6%96%87-FF6B6B?style=for-the-badge" alt="简体中文"></a>
</p>

An unofficial [Cordis](https://github.com/cordiverse/cordis) plugin for **DeepSeek Harness (DSH)** that adds voice input to the composer: hold or double-click the microphone, speak, and the transcript lands in the draft. Say an end word (default `over`) and the draft can be proofread and sent without touching the keyboard.

Not affiliated with DeepSeek.

- Push-to-talk and hands-free modes, one rebindable shortcut (`Ctrl+Shift+Space`).
- Streaming segmentation: pauses of about 0.7 s or 8 s chunks are transcribed while you keep talking, so the text appears as you go.
- Nothing is sent by itself. The transcript is inserted at the caret; you decide when to submit, or use the end word.
- End word stops the recording and submits; configurable, accepts extra spellings the recognizer tends to produce.
- Optional proofreading before the send: the model DSH is running in that conversation, or a local OpenAI-compatible model.
- Optional wake word with a spoken acknowledgement before recording.
- Answer `ask_user_question` cards by voice too: a second mic docks above the question card — say an ordinal, an option label, a sentence, or "submit".
- Optional voice scrolling: while DSH is in front and focused, say "上" / "下" (or "up" / "down") once to scroll a share of the visible conversation height (50% by default, adjustable 10%–100%).
- Optional wake-window helper (**Windows desktop only**): with the opt-in enabled, a wake from another app can raise DSH and start recording — covered windows record in the current conversation, tray/hidden/minimized windows open a new conversation first.
- Local by default: recordings and transcripts stay on the machine unless you point the plugin at an HTTP ASR endpoint.

## How it works

```
mic (browser)
  -> 16 kHz mono PCM, sliced at pauses / 8 s
  -> POST /api/voice-input/transcribe  (WAV)
  -> host bridge -> your ASR service (HTTP or resident line-JSON server)
  -> transcript inserted into the composer draft
  -> end word hits: stop, drop that slice, wait for pending slices
  -> optional polish (API: ctx.llm.stream of this conversation; local: OpenAI-compatible URL)
  -> draft replaced, composer submitted
```

The plugin is two halves: `client.js` (browser side, bundled as the `client` export) and `index.js` plus the two bridges (host side, mounted as a Cordis plugin). The client asks the host for everything else; the host owns the network and process work.

## Requirements

| Part | Required | Notes |
| --- | --- | --- |
| DSH | yes | A 0.2.x profile that loads bundle patches (`dsh.profile.bundles`) |
| Node.js | yes | 22 or newer; the host half runs inside DSH |
| ASR service | yes | Either an HTTP endpoint or a resident line-JSON server, see below |
| ffmpeg | optional | Only needed when the page sends compressed audio; PCM WAV needs no ffmpeg |
| TTS server | optional | Only for the spoken wake acknowledgement |
| Local chat model | optional | Only for local proofreading; any OpenAI-compatible endpoint, e.g. [llama.cpp](https://github.com/ggml-org/llama.cpp) or [Ollama](https://ollama.com/) |

### Platform support and Windows-only features

Voice input, the ASR/TTS bridges, proofreading, question-card answers and voice scrolling are browser/Node features and run on any platform DSH supports. These parts are **Windows-only**:

| Feature | Why it is Windows-only | What happens elsewhere |
| --- | --- | --- |
| Wake-window helper (`POST /api/voice-input/window`, `window-control.py`) — used by **Raise DSH and start listening when it is not in front** | Uses Win32 ctypes (`EnumWindows`, `IsWindowVisible`, `SetForegroundWindow`, …) to tell a window covered by another app from one minimized/hidden in the tray, and to raise the DSH desktop window. Needs a Python interpreter (`windowPythonPath` or `pythonPath`) and the Windows DSH desktop window (`windowExeName`, default `DeepSeek Harness.exe`). | The endpoint answers `{ ok: false, error: "window control is only supported on Windows" }`. The client falls back to page visibility, which cannot distinguish covered from hidden — keep the toggle off. |
| Local proofreading launcher (`llmScript` run through `pwshPath` with `-NoProfile -File … -Serve/-Stop`) | Spawns a PowerShell launcher with Windows-style flags. | Leave `llmScript`/`pwshPath` empty and run your own OpenAI-compatible server. |
| Restoring a hidden/tray window on a wake | The plugin only writes an optional request file (`summonFile`); a desktop-shell hook has to watch it and show the window. | Without such a hook, minimized/tray wake hits still start a new conversation but cannot unhide the window by themselves. |

## Install

### 1. Get the code

```sh
git clone https://github.com/SDCS-Zyx/dsh-voice-input.git
```

Anywhere on disk is fine. Do not copy it into the DSH application directory: this is a userland profile bundle.

### 2. Register the bundle in your profile

Edit the profile package file, for example `~/.dsh/profiles/desktop/package.json`
(`%USERPROFILE%\.dsh\profiles\desktop\package.json` on Windows):

```json
{
  "dsh": {
    "profile": {
      "bundles": [
        "@deepseek-ai/dsh-base",
        "@deepseek-ai/dsh-web-app",
        "dsh-voice-input"
      ]
    }
  },
  "dependencies": {
    "dsh-voice-input": "link:/absolute/path/to/dsh-voice-input"
  }
}
```

Keep the bundles that are already listed; add the two entries above.

### 3. Point the plugin at your ASR service

The bundle already inserts a `voice-input` row with defaults. Override the values
in the same profile's `cordis.patch.yml` (see `cordis.patch.example.yml`):

```yaml
- id: voice-input
  config:
    dataDir: '/home/me/.dsh-voice-data'
    transcribeUrl: 'http://127.0.0.1:8080/transcribe'
```

### 4. Restart DSH

The microphone appears to the left of the composer in every session. Open
**设置 → 语音输入** (Settings → Voice input) to choose the device and the end word.

If the mic button never appears, the bundle is not mounted: check that the
package name is spelled the same in `dependencies`, `dsh.profile.bundles` and
the patch row, then restart DSH again.

## ASR service: the wire protocol

### Option A: plain HTTP

`transcribeUrl` receives one POST per recording slice:

- Request: body is a 16 kHz mono 16-bit WAV file, `Content-Type: audio/wav`.
- Response: JSON, either `{"text": "..."}` (a bare `{"result": "..."}` is accepted too) or `{"ok": false, "error": "..."}`.

Anything that answers that shape works: a [faster-whisper](https://github.com/SYSTRAN/faster-whisper)
server, a [whisper.cpp](https://github.com/ggml-org/whisper.cpp) `--server` wrapper, a small
FastAPI shim around [SenseVoice](https://github.com/FunAudioLLM/SenseVoice), and so on.
For a remote endpoint use `https://`: the WAV is posted as-is, so plain `http`
sends the recording over the network in clear.

### Option B: resident line-JSON server

Set `pythonPath`, `asrScript` and (optionally) `ffmpegPath`. The plugin starts
`pythonPath asrScript --port <asrPort> --threads <threads> --idle-timeout <seconds>` (plus
`--token <asrToken>` when `asrToken` is configured) on first use and speaks to it over
loopback TCP, one JSON object per line:

```json
{"path": "/tmp/rec-abc123.wav"}
{"ok": true, "text": "hello world", "seconds": 2.1, "decodeMs": 180}
```

This is what the reference setup uses (SenseVoice inside a small Python process):
the model loads once and a sentence costs well under a second afterwards.

## Speech recognition

The plugin deliberately ships **no recognizer**: it defines the wire protocol and lets you
bring the model you already trust. This section is what the reference setup uses, what was
measured, and how to get good Chinese transcripts out of it.

### The reference stack

- **[sherpa-onnx](https://github.com/k2-fsa/sherpa-onnx) + [SenseVoice small](https://huggingface.co/csukuangfj/sherpa-onnx-sense-voice-zh-en-ja-ko-yue-2024-07-17)** (int8),
  CPU only, wrapped in a small resident Python process that speaks the line-JSON protocol
  above. A working copy is in [`examples/asr_server.py`](examples/asr_server.py) —
  `pip install sherpa-onnx numpy`, download the ~228 MB model, run it, done.
  (Model family page: [FunAudioLLM/SenseVoice](https://github.com/FunAudioLLM/SenseVoice).)
- **Resident, not per-request**: loading the model costs 3–5 s, so the process keeps it
  loaded and answers in 0.1–1 s per sentence. The plugin starts it on first use and it exits
  by itself after `idleTimeoutSeconds`.
- **Measured** on 24 read-aloud Chinese sentences (quiet room, USB condenser mic):
  character error rate **2.0 %** raw, **0.9 %** after a short term list; an 8 s slice
  decodes in about **0.7 s** on CPU; punctuation is produced by the model itself.
- **A model that was measured and not chosen**: [Paraformer-zh](https://github.com/modelscope/FunASR) (int8) scored 2.4 % raw and
  0.9 % with the same term list — about 20 % slower and without punctuation, so SenseVoice
  stayed the default.
- SenseVoice understands Chinese, English, Japanese and Korean; the reference setup pins
  the language to Chinese because mixed short utterances were being misdetected.

### What you can plug in instead

| Stack | How | Trade-off |
| --- | --- | --- |
| [faster-whisper](https://github.com/SYSTRAN/faster-whisper) server | `transcribeUrl` | Easy, GPU or CPU; tune VAD so 1–8 s slices are not cut mid-word |
| [whisper.cpp](https://github.com/ggml-org/whisper.cpp) `--server` | `transcribeUrl` (small shim for the reply shape) | Very light on CPU with quantized models; slower than SenseVoice on Chinese |
| sherpa-onnx SenseVoice | resident line-JSON script | Best measured latency on CPU, punctuation included, ~230 MB model |
| Any cloud ASR | `transcribeUrl` | Least setup, but the audio leaves the machine (use https) and latency varies |

Whatever you pick, keep one rule: transcribe 16 kHz mono WAV and answer fast. The composer
sends small slices continuously, so a 3 s round trip per slice is felt as lag.

### Getting the words right: a term list

Raw recognition is usually fine on ordinary sentences and reliably wrong on the words you
care about most — product names, your name, jargon. A tiny post-processing list fixes most
of it. The plugin does not ship one; apply it inside your ASR server, before returning `text`.

Three rule kinds cover almost everything:

```text
视屏 → 视频                         exact homophone fix
长安 → 长按   (only before 键/按钮/… )   context-guarded fix, so 长安街 stays 长安街
t ?c\s*口 → Type-C 口                   regex for spacing and capitalisation
```

Keep the list short (10–30 rules), and every time you add a rule, re-read a handful of
sentences to make sure it did not break a correct one. Set `polishTerms` to the same words so
the optional proofreader knows the same vocabulary.

### Tuning the capture side

- 16 kHz mono; slices at a 0.7 s pause or 8 s, whichever comes first. Longer slices are more
  accurate but lag behind your voice; shorter ones feel responsive but cut sentences in half.
- The browser enables noise suppression and AGC by default. With a condenser mic in a quiet
  room that is fine; on a noisy desk, try a headset instead.
- Bluetooth headsets switch to hands-free (narrowband) mode while the microphone is open.
  Accuracy drops noticeably — a USB or 3.5 mm microphone is worth it.

### Measure it yourself

Keep 20–30 sentences you actually say, record them once per mic/model change, and compare
character error rate before and after your term rules. Reuse the same sentences and the same
microphone: numbers from different setups are not comparable. This is exactly how the 2.0 %
→ 0.9 % figure above was produced.

## Settings

| Setting | Default | Meaning |
| --- | --- | --- |
| Recording device | system default | Which microphone to open; click **允许麦克风** once so device names show up |
| End word | `over` | Say it alone, or at the end of a sentence, to stop and send. Empty disables it |
| End word spellings | empty | Extra spellings the recognizer returns, comma separated |
| Polish before sending | off | off / API (the model this conversation runs) / local model |
| Local polish runs on | GPU | Passed to the launcher; a GPU choice that cannot start falls back to CPU |
| Keep polish records | off | Write original and polished text into `<workDir>/polish/`; kept for 14 days |
| Wake word | empty (off) | Optional; see below |
| Wake word spellings | empty | Extra spellings for the wake word |
| Say this when woken | 嗯，我在听 | The acknowledgement spoken before recording |
| Raise DSH and start listening when it is not in front | off | **Windows desktop only.** Covered window → raise and record in the current conversation; tray/hidden/minimized → raise, open a new conversation, then record. Off → wake only works while DSH is already in front |
| Answer question cards by voice | on | Dock a mic above an open `ask_user_question` card; see below |
| Voice scrolling | off | Say "上" / "下" (or "up" / "down") once to scroll while DSH is in front, focused and not recording; shares the wake microphone stream |
| Scroll distance per command | 50% | Share of the visible conversation height (10%–100%, 5% steps) |

## Wake word

Wake listening keeps the microphone open, transcribes short slices locally and
starts a recording when the wake word (or one of its spellings) appears. A hit
first requests a spoken acknowledgement through the TTS server, then records.

Two caveats from the reference setup: it runs inside the window's renderer, so
the window has to be alive (a quit DSH cannot hear anything), and Bluetooth
headsets switch to hands-free mode while listening, which can silence playback.
With `summonFile` configured the plugin also writes that file on a hit, so a
desktop watcher can bring the window forward.

### When DSH is not in front (Windows desktop only)

With **Raise DSH and start listening when it is not in front** enabled, a wake
hit checks the window state before speaking the acknowledgement:

| Window state | What happens |
| --- | --- |
| Visible and active (focused) | Record in the current conversation, as usual |
| Visible but covered by another app | Raise the window and record in the current conversation; no new conversation |
| Minimized, hidden, or in the tray | Raise the window, open a new conversation, then start recording once the new composer mounts |
| Opt-in off (default) | None of the away cases do anything; wake listening continues |

On Windows the host asks `window-control.py` (via `/api/voice-input/window`)
because Chromium reports a fully covered window as `visibilityState === 'hidden'`
too. The helper finds the DSH window by process executable name (`windowExeName`)
and window class. A visible-but-covered window is raised with Win32 focus
fallbacks. A hidden/minimized window is not force-shown with Win32 `ShowWindow`
(that can leave an Electron window visible but blank): the helper writes
`summonFile` (when configured) so the desktop shell shows itself, waits for the
window to appear, then asks for one more show and only activates the visible
window. Without the `summonFile` hook the helper cannot reveal a hidden/tray
window by itself. On macOS/Linux the helper is unavailable, the client falls
back to page visibility, and this toggle should stay off.

The listening stream is kept alive for 2 seconds across the session switch so the
newly mounted composer mic can take over recording; if no new composer mounts
within 8 seconds the recording is abandoned with a notice.

## Voice scrolling

Turn on **Voice scrolling** in the settings (off by default). While it is on, the
plugin shares the wake-listening microphone stream (so the mic stays open even
when wake listening is off; a Bluetooth headset switches to hands-free mode).
Voice scrolling only acts while DSH is visible, focused and not recording; losing
focus or starting a dictation cancels any in-flight command.

- Say "上" / "下" / "up" / "down" — the accepted forms are the Chinese 上/下 commands
  (optional leading 嗯/呃/啊, optional trailing particles, repeated characters like
  "上上") and the English words `up` / `down`. Anything else is ignored.
- One utterance = one step. The detector waits for 200 ms of silence after speech,
  trims leading silence, pads the tail, normalizes the level, and sends one probe
  to the configured ASR service. Overlapping speech while a probe is in flight is
  ignored.
- Each step scrolls the conversation scrollport (`[data-conversation-scroll]`, or
  the largest scrollable area if that element is absent) by the configured share
  of its visible height, animated over 220 ms and clamped to the scroll bounds.
- Default step is **50%** of the visible height; the settings slider adjusts it
  from **10% to 100%** in 5% steps.

## Proofreading

- **off** (default): the transcript is sent exactly as recognized.
- **API**: calls `ctx.llm.stream` with the model of the current conversation, so
  switching the model in the composer applies to the next send. Costs platform
  usage; the text leaves the machine only through DSH's own model call.
- **local**: POSTs to an OpenAI-compatible `/v1/chat/completions` URL — for example [llama.cpp](https://github.com/ggml-org/llama.cpp) `llama-server` with a [Qwen2.5](https://huggingface.co/Qwen/Qwen2.5-7B-Instruct) GGUF, [Ollama](https://ollama.com/), or LM Studio. When
  `llmScript` is set the plugin starts the server on record start (pre-warm) and
  stops it after five idle minutes; otherwise the server must be running already.
  Small local models fix names and punctuation but often copy a misheard
  sentence verbatim.

Both flavours pass one guard: if the rewrite drops or adds too much text, changes
a digit sequence or changes the number of negation words (不 / 没 / 别 / 勿 / 未),
the original transcript is sent instead and nothing is reported.

## Answering question cards by voice

When DSH asks with `ask_user_question`, the question card takes over the composer and the
composer mic unmounts with it. The plugin docks a second mic above the card, so the card can
be answered by voice:

- Say an ordinal or a number — "first", "the second one", "3" — to pick that option. With a
  multi-select question say two of them ("the first and the third") to check both.
- Say an option's own label to pick it; a sentence that contains exactly one label still picks it.
- Say anything else and it becomes the custom answer, appended as you keep talking.
- Say "submit", "ok" or "send" to press the card's primary button; "skip", "previous" and
  "next" drive the rest of the footer.
- A sentence that names two options never guesses: it becomes text instead.
- The end word works here too: say "the second one, over" and the card is answered and submitted.

The dock is driven by the card's own markup (`data-question-key`, the option buttons' roles and
ARIA labels, the footer buttons), so an answer goes through the same draft and submit path a
click would use. It also reports its own state: a hint pill when the card appears,
`Listening…` while recording and `Transcribing…` while the slice is decoded. Turn it off with
**Answer question cards by voice** in the settings.

## Privacy

With defaults the plugin never leaves the machine: the browser sends audio to the
DSH host over the existing authenticated bridge, and the host forwards it to
`transcribeUrl` or to the resident server. Text leaves only when you choose the
API proofreading mode. Recordings are deleted as soon as they are transcribed;
acknowledgement wavs are cached under `<workDir>` and pruned after six hours.

The optional polish log (`<workDir>/polish/`) stores the original and the
polished text as plain JSONL. Files older than 14 days are removed
automatically, on load or on the next record.

## Limits

- One recording is capped at 10 minutes; slices are cut every pause / 8 s.
- No partial (streaming) results: a slice appears after it is transcribed.
- The reference services are Windows-friendly PowerShell/Python scripts; the
  plugin itself is cross-platform, the launcher is not.
- The wake word needs the window alive, and Bluetooth headsets may go silent
  while listening. Raising a covered/minimized/tray window on a wake is
  **Windows desktop only**; other platforms fall back to page visibility and
  cannot tell covered from hidden.
- Voice scrolling keeps the shared microphone stream open whenever it is enabled,
  and only scrolls the main conversation area (not inner menus or code blocks).
- The question-card dock reads the card's DOM markup. If DSH changes it, the dock
  reports that instead of clicking the wrong controls.
- Resident services listen on fixed loopback ports (`asrPort`, `ttsPort`, `llmPort`). The
  plugin probes the port and does not verify which process owns it: if another local
  program already occupies that port, requests go to it. Set `asrToken` (and the matching
  `--token` on the reference server) to require a shared token for ASR requests.

## Development

```sh
npm test                      # everything below
node test-endword.mjs         # end-word matcher cases
node test-polish.mjs          # proofreading guard and reply cleanup
node test-wake-away.mjs       # wake-window decision matrix
node test-voice-scroll.mjs    # scroll command parsing and detector
```

They run on plain Node with no dependencies, and CI runs them on Node 22 and 24
(plus `py_compile` for the Python examples and the Windows-only helper).

## Links

Everything the reference setup touches, so you can jump straight to the source:

| Part | Link |
| --- | --- |
| Speech recognition runtime | [k2-fsa/sherpa-onnx](https://github.com/k2-fsa/sherpa-onnx) · [docs](https://k2-fsa.github.io/sherpa/onnx/) |
| Reference model (SenseVoice small) | [sherpa-onnx-sense-voice-zh-en-ja-ko-yue-2024-07-17](https://huggingface.co/csukuangfj/sherpa-onnx-sense-voice-zh-en-ja-ko-yue-2024-07-17) · [FunAudioLLM/SenseVoice](https://github.com/FunAudioLLM/SenseVoice) |
| Other models to try | [faster-whisper](https://github.com/SYSTRAN/faster-whisper) · [whisper.cpp](https://github.com/ggml-org/whisper.cpp) · [Paraformer / FunASR](https://github.com/modelscope/FunASR) |
| Voice activity detection | [Silero VAD](https://github.com/snakers4/silero-vad) |
| Local proofreading model | [llama.cpp](https://github.com/ggml-org/llama.cpp) (`llama-server`) · [Qwen2.5](https://huggingface.co/Qwen/Qwen2.5-7B-Instruct) · [Ollama](https://ollama.com/) · [LM Studio](https://lmstudio.ai/) |
| DSH / Cordis | [DeepSeek Harness](https://github.com/deepseek-ai/deepseek-harness) · [Cordis](https://github.com/cordiverse/cordis) |

## License

MIT.
