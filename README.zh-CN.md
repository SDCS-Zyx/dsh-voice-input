# dsh-voice-input

<p align="center">
  <a href="README.md"><img src="https://img.shields.io/badge/English-4C8DFF?style=for-the-badge" alt="English"></a>
  <img src="https://img.shields.io/badge/%E7%AE%80%E4%BD%93%E4%B8%AD%E6%96%87-FF6B6B?style=for-the-badge" alt="简体中文">
</p>

DeepSeek Harness（DSH）的非官方 [Cordis](https://github.com/cordiverse/cordis) 插件：给输入框加语音输入。按住或双击麦克风说话，转写直接落进草稿；说一个收尾词（默认 `over`），草稿可以过一遍整理后自动发送，全程不用碰键盘。

与 DeepSeek 官方无关。

- 双击免提、按住说话两种手势，快捷键 `Ctrl+Shift+Space` 可改
- 边说边切段：停顿约 0.7 秒或满 8 秒就送去转写，文字跟着你说话往上走
- 默认不自动发送：转写只插进输入框，发不发由你决定，或者说收尾词
- 收尾词：停下录音、丢掉那一段、等前面的段落落地，再发送；可改词、可加识别常听错的同音写法
- 可选「发送前整理」：用当前对话正在跑的 DSH 模型，或本地一个 OpenAI 兼容的模型
- 可选唤醒词：命中后先让 TTS 说一句应答，再开始录音
- 也能用嘴答 `ask_user_question` 的问题卡片：卡片上方浮一个麦克风，说序号、选项名、一句话或「提交」
- 可选语音滚动：DSH 在前台且有焦点时，说一次「上」/「下」（或英文 `up` / `down`）滚动对话可见高度的一定比例（默认 50%，设置里可调 10%~100%）
- 可选唤醒窗口行为（**仅 Windows 桌面版**）：打开开关后，被别的程序挡住时会拉起窗口并在当前对话录音；收到托盘/隐藏/最小化时会拉起窗口、开新对话再录音
- 默认全在本机：录音和文字都不出机器，只有你配了 HTTP 转写地址或选了 API 整理才会离开

## 它是怎么跑的

```
麦克风（浏览器）
  -> 16 kHz 单声道 PCM，按停顿 / 满 8 秒切片
  -> POST /api/voice-input/transcribe（WAV）
  -> Host 侧 bridge -> 你的转写服务（HTTP，或常驻的 line-JSON 服务）
  -> 转写文本插进输入框草稿
  -> 命中收尾词：停录音、丢这一段、等已提交的段落
  -> 可选整理（API：当前对话的 ctx.llm.stream；本地：OpenAI 兼容 URL）
  -> 写回草稿并提交
```

插件分两半：`client.js`（浏览器侧，作为 `client` 导出给前端打包）和 `index.js` 加两个 bridge（Host 侧，作为一个 Cordis 插件挂载）。前端只做手势、采集和上屏，网络和进程都归 Host。

## 环境要求

| 部分 | 必须 | 说明 |
| --- | --- | --- |
| DSH | 必须 | 0.2.x，profile 能加载 bundle patch（`dsh.profile.bundles`） |
| Node.js | 必须 | 22 或更新；Host 那半边在 DSH 里跑 |
| 转写服务 | 必须 | HTTP 接口或常驻 line-JSON 服务，二选一，见下文 |
| ffmpeg | 可选 | 只有页面发压缩音频时才需要；PCM WAV 不用 |
| TTS 服务 | 可选 | 只有唤醒应答要用 |
| 本地对话模型 | 可选 | 只有本地整理要用，任意 OpenAI 兼容接口（[llama.cpp](https://github.com/ggml-org/llama.cpp) / [Ollama](https://ollama.com/) / [LM Studio](https://lmstudio.ai/)） |

### 平台支持与仅 Windows 功能

语音输入、ASR/TTS 桥、整理、问题卡片语音回答、语音滚动都是浏览器/Node 能力，DSH 能跑的平台上都能用。下面这些是 **仅 Windows**：

| 功能 | 为什么仅 Windows | 其它平台会怎样 |
| --- | --- | --- |
| 唤醒窗口接口（`POST /api/voice-input/window`、`window-control.py`，供「DSH 不在前台时自动拉起并录音」使用） | 用 Win32 ctypes（`EnumWindows`、`IsWindowVisible`、`SetForegroundWindow` 等）区分「被别的程序挡住」和「最小化/隐藏到托盘」，并把 DSH 桌面窗口拉到最前。需要 Python 解释器（`windowPythonPath` 或 `pythonPath`），并按进程名（`windowExeName`，默认 `DeepSeek Harness.exe`）找 DSH 桌面窗口。 | 接口返回 `{ ok: false, error: "window control is only supported on Windows" }`；客户端退回页面可见性判断，分不出「被挡住」和「隐藏」，所以这个开关请保持关闭。 |
| 本地整理启动器（用 `pwshPath` 跑 `llmScript`，带 `-NoProfile -File … -Serve/-Stop`） | 启动的是 PowerShell 脚本，参数按 Windows 写法传。 | 把 `llmScript`/`pwshPath` 留空，自己先跑一个 OpenAI 兼容服务。 |
| 唤醒时恢复隐藏/托盘窗口 | 插件只写一个可选的请求文件（`summonFile`），需要桌面壳自己监听并显示窗口。 | 没有这个钩子时，最小化/托盘唤醒仍会开新对话，但没法单靠插件把窗口显示出来。 |

## 安装

### 1. 取代码

```sh
git clone https://github.com/SDCS-Zyx/dsh-voice-input.git
```

放哪都行，不要塞进 DSH 的应用目录：这是用户层的 profile bundle。

### 2. 在 profile 里登记这个 bundle

改 profile 的 package.json，例如 `~/.dsh/profiles/desktop/package.json`
（Windows 上是 `%USERPROFILE%\.dsh\profiles\desktop\package.json`）：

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

原来的 bundles 保留，把上面这两处加进去就行。

### 3. 告诉插件用哪个转写服务

bundle 自己会插入一条 `voice-input` 的配置，值是默认的。在你的 profile 的
`cordis.patch.yml` 里覆盖需要的项（照 `cordis.patch.example.yml` 抄）：

```yaml
- id: voice-input
  config:
    dataDir: '/home/me/.dsh-voice-data'
    transcribeUrl: 'http://127.0.0.1:8080/transcribe'
```

### 4. 重启 DSH

麦克风出现在输入框左边，每个会话都有。打开「设置 → 语音输入」选设备、改收尾词。

如果麦克风一直不出现，说明 bundle 没挂上：检查 `dependencies`、`dsh.profile.bundles`
和 patch 里的包名是不是同一个字符串，然后再重启一次 DSH。

## 转写服务怎么写（协议）

### 方式 A：普通 HTTP

`transcribeUrl` 每收一段录音就收到一个 POST：

- 请求体：16 kHz 单声道 16 位 WAV，`Content-Type: audio/wav`
- 响应：JSON，`{"text": "..."}`（只给 `{"result": "..."}` 也认），或者 `{"ok": false, "error": "..."}`

faster-whisper 的接口、whisper.cpp `--server` 外面套一层、[SenseVoice](https://github.com/FunAudioLLM/SenseVoice) 加个 FastAPI
壳子，只要回这个形状都能用。远端地址请用 `https://`：音频是原样 POST 的，`http` 会在网络上明文传输。

### 方式 B：常驻 line-JSON 服务

配 `pythonPath`、`asrScript`（需要的话再加 `ffmpegPath`）。插件第一次用到时拉起
`pythonPath asrScript --port <asrPort> --threads <threads> --idle-timeout <秒>`（配了 `asrToken` 时再加 `--token <asrToken>`），
然后走本机 TCP，一行一个 JSON 对象：

```json
{"path": "/tmp/rec-abc123.wav"}
{"ok": true, "text": "你好世界", "seconds": 2.1, "decodeMs": 180}
```

参考配置用的就是这条：SenseVoice 装在一个小 Python 进程里，模型只加载一次，
之后一句话远不到一秒。

## 语音识别

插件故意**不自带识别模型**：它只定义协议，模型用你信得过的那个。这一节讲参考配置用了什么、
实测到什么数字、以及怎么把中文识别调到好用。

### 参考配置

- **[sherpa-onnx](https://github.com/k2-fsa/sherpa-onnx) + [SenseVoice small](https://huggingface.co/csukuangfj/sherpa-onnx-sense-voice-zh-en-ja-ko-yue-2024-07-17)（int8）**，纯 CPU，外面套一个常驻的小 Python 进程，
  走上面那套 line-JSON 协议。仓库里带了一份能直接跑的：
  [`examples/asr_server.py`](examples/asr_server.py)——`pip install sherpa-onnx numpy`、
  下载约 228 MB 的模型、跑起来就行
- **常驻而不是每次新起**：加载模型要 3~5 秒，进程常驻之后每句只要 0.1~1 秒。插件第一次用时
  拉起它，空闲超过 `idleTimeoutSeconds` 自己退出
- **实测**（24 句真人朗读、安静房间、USB 电容麦）：字错率原始 **2.0%**，过一份短词表后
  **0.9%**；8 秒一段在 CPU 上解码约 **0.7 秒**；标点是模型自己带的
- **测过但没选**：[Paraformer-zh](https://github.com/modelscope/FunASR)（int8）同样词表下 2.4% / 0.9%，慢约 20% 而且不带标点，
  所以默认还是 SenseVoice
- SenseVoice 支持中英日韩；参考配置把语种固定在中文，因为中英混着的短句容易被判错语种

### 可以换成什么

| 方案 | 怎么接 | 代价 |
| --- | --- | --- |
| [faster-whisper](https://github.com/SYSTRAN/faster-whisper) server | `transcribeUrl` | 好接，CPU/GPU 都行；VAD 要调，别把 1~8 秒的切片从中间切碎 |
| [whisper.cpp](https://github.com/ggml-org/whisper.cpp) `--server` | `transcribeUrl`（补一层回复格式） | 量化模型很轻，中文比 SenseVoice 慢 |
| sherpa-onnx SenseVoice | 常驻 line-JSON 脚本 | CPU 上实测延迟最低，自带标点，模型约 230 MB |
| 云识别 | `transcribeUrl` | 最省事，但音频出门（用 https），延迟看服务商 |

不管选哪个，记住一条：认 16 kHz 单声道 WAV、回得越快越好。输入框是连续小段发出去的，
一段要 3 秒才回，体感就是卡。

### 把词认对：词表

普通句子原始识别通常够用，最容易错的偏偏是你最在意的词——产品名、你自己的名字、行话。
一份很小的后处理词表能修掉大部分。插件不自带词表，在 ASR 服务回 `text` 之前套一层就行。

三种规则基本覆盖所有情况：

```text
视屏 → 视频                        同音字直接换
长安 → 长按   （只在后面跟 键/按钮/… 时）   带上下文的替换，保证「长安街」不被改
t ?c\s*口 → Type-C 口                  正则处理空格和大小写
```

词表别写太长（10~30 条）；每加一条，回头把那几句常说的话再读一遍，确认没把对的句子改坏。
`polishTerms` 填同一批词，可选的整理模型就知道这套词汇。

### 采集侧怎么调

- 16 kHz 单声道；停顿 0.7 秒或满 8 秒切一段，先到先切。段越长越准但跟不上嘴，段越短越跟手
  但会把句子切成两半
- 浏览器默认开着降噪和自动增益。安静房间用个电容麦没问题；桌面嘈杂就换耳机麦
- 蓝牙耳机开麦时会切到免提窄带，准确率明显掉；值得配一只 USB 或 3.5 mm 麦克风

### 自己量

留 20~30 句你真会说的话，每换一次麦或模型录一遍，比较词表前后的字错率。句子和麦克风要保持
一样，不同配置的数字不能比。上面那个 2.0% → 0.9% 就是这么来的。

## 设置项

| 设置 | 默认 | 作用 |
| --- | --- | --- |
| 录音设备 | 系统默认 | 用哪只麦克风；点一次「允许麦克风」之后才看得到设备名 |
| 收尾词 | `over` | 单独说或句尾说就停录音并发送；留空关闭 |
| 收尾词容错 | 空 | 识别常回来的别的写法，逗号分隔 |
| 发送前整理 | 不整理 | 不整理 / API（当前对话的模型）/ 本地模型 |
| 本地整理用 | 显卡 | 交给启动器；选了显卡但起不来会自动退回 CPU |
| 保留整理记录 | 关 | 把原文和整理结果写进 `<workDir>/polish/`，只留 14 天 |
| 唤醒词 | 空（关闭） | 见下面 |
| 唤醒同音词 | 空 | 唤醒词的其它写法 |
| 唤醒后说 | 嗯，我在听 | 开录前先说的那句应答 |
| DSH 不在前台时自动拉起并录音 | 关 | **仅 Windows 桌面版。** 被挡住 → 拉前并在当前对话录音；托盘/隐藏/最小化 → 拉前、开新对话再录音；关着时只在 DSH 本来就在前台时唤醒录音 |
| 问题卡片用语音回答 | 开 | 打开的问题卡片上方浮一个麦克风，见下面 |
| 语音滚动 | 关 | DSH 在前台且有焦点、没在录音时说一次「上」/「下」（或 `up` / `down`）滚动一段；和唤醒共用一路麦克风流 |
| 每次滚动距离 | 50% | 按对话可见高度的百分比算（10%~100%，5% 一档） |

## 唤醒词

开着唤醒时麦克风一直开着，短片段先在本地转写，命中唤醒词就请求 TTS 说一句应答，
然后开始录音。命中时如果配了 `summonFile`，插件还会写这个文件，Host 侧的守护程序
可以据此把窗口叫到前面。

参考配置里的两个坑：唤醒跑在窗口的渲染进程里，DSH 完全退出就听不到；蓝牙耳机会切到
免提模式，可能把播放声音吞掉。

### DSH 不在前台时（仅 Windows 桌面版）

打开「DSH 不在前台时自动拉起并录音」后，唤醒命中会先看窗口状态再决定怎么做：

| 窗口状态 | 结果 |
| --- | --- |
| 可见且是当前活动窗口 | 照旧，在当前对话播应答并开始录音 |
| 可见但被别的程序挡住 | 把窗口拉到最前，在当前对话开始录音（不开新对话） |
| 最小化 / 隐藏到托盘 / 被隐藏 | 把窗口拉到最前，开一个新对话，新输入框挂载后接力开始录音 |
| 开关关着（默认） | 上面两种「不在前台」都不做，继续听唤醒 |

Windows 上宿主会调用 `window-control.py`（通过 `/api/voice-input/window`），因为 Chromium
把被完全遮挡的窗口也报成 `visibilityState === 'hidden'`。脚本按进程名（`windowExeName`）
和窗口类找到 DSH 窗口：可见但被挡住的窗口用 Win32 焦点兜底拉到最前；隐藏/最小化窗口
不会用 Win32 `ShowWindow` 强显（Electron 窗口会变成可见但不重绘的白窗口），而是先在配了
`summonFile` 时写请求文件让桌面壳自己 `show()`，等窗口出现后再补一次 show 请求，并且只激活
已经可见的窗口。没配 `summonFile` 钩子时，脚本自己没法把隐藏/托盘窗口显示出来。
macOS/Linux 上这个脚本不可用，客户端退回页面可见性判断，所以这个开关请保持关闭。

换会话时监听流会保留 2 秒宽限，让新挂载的输入框麦克风接力录音；8 秒内新输入框没挂上就
放弃本次录音并提示。

## 语音滚动

在设置里打开「语音滚动」（默认关）。打开后和唤醒监听共用同一路麦克风流（所以即使唤醒没开
麦克风也会常开，蓝牙耳机会进免提模式）。只在 DSH 可见、有焦点、没有在录音时生效；失焦或
开始录音都会取消正在进行的命令。

- 说「上」「向上」「往上」「up」或「下」「向下」「往下」「down」——中文可带可选的
  嗯/呃/啊 前缀、重复字（如「上上」）和句尾语气词；其它识别结果一律忽略
- 一次说一句 = 滚一步：说完静音 200 ms 收尾，剪掉前导静音、补尾巴、归一化电平后送一次
  识别；识别在途时新来的声音忽略
- 每一步按滚动容器（`[data-conversation-scroll]`，找不到就取当前最大的可滚区域）的可见
  高度乘设置百分比滚一段，220 ms 平滑动画，夹在滚动边界内
- 默认滚 **50%** 可见高度，设置里的滑块可以按 5% 一档在 **10%~100%** 之间调

## 发送前整理

- **不整理**（默认）：识别成什么就发什么
- **API**：走 `ctx.llm.stream`，用当前对话的模型——在输入框旁边换了模型，下一次发送就生效。
  计入平台用量，文本经由 DSH 自己的模型调用出去
- **本地**：POST 到 OpenAI 兼容的 `/v1/chat/completions`——比如 [llama.cpp](https://github.com/ggml-org/llama.cpp) 的 `llama-server` 挂 [Qwen2.5](https://huggingface.co/Qwen/Qwen2.5-7B-Instruct) 的 GGUF、[Ollama](https://ollama.com/) 或 [LM Studio](https://lmstudio.ai/)。配了 `llmScript` 的话，插件在你
  按下麦克风时预热、空闲五分钟关掉；没配就得自己先把服务跑起来。本地小模型改专名和标点
  还行，整句被听错时多半只会原样抄

两种整理都过同一道守卫：改完比原文短太多/长太多、数字序列变了、否定词（不 / 没 / 别 / 勿 / 未）
个数变了，就丢掉整理结果、按原文发送。

## 问题卡片用语音回答

DSH 用 `ask_user_question` 提问时，问题卡片会顶掉整个输入框，输入框旁的麦克风也一起没了。
插件会在这张卡片上方另挂一个麦克风，卡片里的问题就能用嘴答：

- 说「第一个」「第二个」「第三个」（中文、数字都行）选对应选项；多选就说「第一个和第三个」一次勾两个
- 直接说选项上的字也能选中；一句话里带着选项名也认
- 说别的话就当自定义答案填进文本框，分几段说会接着往后写
- 说「提交」「确定」「发送」按卡片的主按钮；「跳过」「上一题」「下一题」管剩下的按钮
- 一句话里同时提到两个选项名时不猜，整句当自定义答案
- 收尾词照旧：「第二个 over」就是选中第二个并交卷

这套是读卡片自己的标记（`data-question-key`、选项按钮的 role 和 aria-label、footer 里的按钮），
走的就是你手点时那条草稿和提交路径。它自己也会报状态：卡片出现时先冒一条提示，
录音时写「正在听…」，识别时写「识别中…」。设置里「问题卡片用语音回答」可以关。

## 隐私

默认不出机器：浏览器把音频通过 DSH 已有的认证桥交给 Host，Host 再交给 `transcribeUrl` 或
常驻服务。只有你选 API 整理时文字才会出门。录音转写完立刻删；应答 wav 缓存在
`<workDir>`，超过六小时清掉。

可选的整理日志（`<workDir>/polish/`）是明文 JSONL，只保留最近 14 天，过期自动删（加载时或下一次写入时）。

## 已知限制

- 单次录音上限 10 分钟；每段按停顿 / 满 8 秒切
- 没有流式中间结果，一段转写完才上屏
- 参考服务是 Windows 向的 PowerShell/Python 脚本；插件本身跨平台，启动器不是
- 唤醒需要窗口活着；蓝牙耳机监听时可能没声音。唤醒时把被挡住/最小化/托盘的窗口拉起来是 **仅 Windows 桌面版**功能；其它平台退回页面可见性判断，分不出被挡住和隐藏
- 语音滚动开着时共享麦克风流会一直占着麦克风，而且只滚主对话区域（不滚内层菜单或代码块）
- 问题卡片的语音回答靠卡片的 DOM 结构（`data-question-key`、选项按钮的 role/aria-label、footer 按钮）；DSH 改标记时要跟着更新，对不上时只提示、不乱点
- 常驻服务用固定的 loopback 端口（`asrPort`、`ttsPort`、`llmPort`）；插件只探端口、不校验占用进程的身份，本机别的程序先占了端口就会收到请求。可以配 `asrToken`（参考服务同时加同名 `--token`）让 ASR 请求要求共享口令

## 开发与测试

```sh
npm test                      # 下面全部
node test-endword.mjs         # 收尾词匹配用例
node test-polish.mjs          # 整理守卫和回复清洗
node test-wake-away.mjs       # 唤醒窗口判定矩阵
node test-voice-scroll.mjs    # 滚动命令解析和检测状态机
```

这些脚本都是纯 Node、无依赖，CI 会在 Node 22 和 24 上各跑一遍（另外用 `py_compile` 检查
Python 示例和仅 Windows 的窗口脚本）。

## 相关链接

参考配置碰到的都在这里，方便直接跳：

| 部分 | 链接 |
| --- | --- |
| 识别运行时 | [k2-fsa/sherpa-onnx](https://github.com/k2-fsa/sherpa-onnx) · [文档](https://k2-fsa.github.io/sherpa/onnx/) |
| 参考模型（SenseVoice small） | [sherpa-onnx-sense-voice-zh-en-ja-ko-yue-2024-07-17](https://huggingface.co/csukuangfj/sherpa-onnx-sense-voice-zh-en-ja-ko-yue-2024-07-17) · [FunAudioLLM/SenseVoice](https://github.com/FunAudioLLM/SenseVoice) |
| 还可以试的模型 | [faster-whisper](https://github.com/SYSTRAN/faster-whisper) · [whisper.cpp](https://github.com/ggml-org/whisper.cpp) · [Paraformer / FunASR](https://github.com/modelscope/FunASR) |
| 语音活动检测 | [Silero VAD](https://github.com/snakers4/silero-vad) |
| 本地整理模型 | [llama.cpp](https://github.com/ggml-org/llama.cpp)（`llama-server`） · [Qwen2.5](https://huggingface.co/Qwen/Qwen2.5-7B-Instruct) · [Ollama](https://ollama.com/) · [LM Studio](https://lmstudio.ai/) |
| DSH / Cordis | [DeepSeek Harness](https://github.com/deepseek-ai/deepseek-harness) · [Cordis](https://github.com/cordiverse/cordis) |

## 许可证

MIT。
