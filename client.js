window.__ModuleLoader__.load({
  id: 'dsh-voice-input',
  factory(require) {
    /**
     * Composer voice input for DeepSeek Harness.
     *
     * Gestures:
     *   - double-click the mic button -> hands-free recording; one click ends it
     *   - press and hold the mic button -> push-to-talk; release ends it
     *   - Ctrl+Shift+Space -> same toggle as double-click / click
     *   - Escape while recording -> discard the recording
     *   - optional wake word: while wake listening is on, the mic stays open, a
     *     short segment is transcribed locally, and a hit makes the speech
     *     service say one line before the recording starts
     * Recording goes to the Host route `POST /api/voice-input/transcribe` and the
     * transcript is inserted at the caret captured when recording started.
     * `POST /api/voice-input/ack` returns the cached line played before a
     * wake-triggered recording; `POST /api/voice-input/polish` tidies the draft
     * before an end-word send; `POST /api/voice-input/warm` starts the local
     * polish model while the user is still speaking.
     */
    const React = require('react');
    const h = React.createElement;

    const PACKAGE = 'dsh-voice-input';
    const TRANSCRIBE_ENDPOINT = '/api/voice-input/transcribe';
    const ACK_ENDPOINT = '/api/voice-input/ack';
    const SUMMON_ENDPOINT = '/api/voice-input/summon';
    const WINDOW_ENDPOINT = '/api/voice-input/window';
    const POLISH_ENDPOINT = '/api/voice-input/polish';
    const WARM_ENDPOINT = '/api/voice-input/warm';
    /** A polish that takes longer than this gives up and the original text goes out. */
    const POLISH_WAIT_MS = 25000;
    const NS = 'voice-input';
    const HOLD_MS = 260;
    const DOUBLE_CLICK_MS = 320;
    const TIP_MS = 4000;
    /** One recording is capped so a forgotten hands-free session cannot grow without bound. */
    const MAX_RECORD_MS = 600000; // 10 minutes; bounded so a forgotten hands-free session cannot grow without limit
    /** Wake listening: analyser polling and segment bounds. */
    const WAKE_SILENCE_MS = 700;
    const WAKE_MAX_SEGMENT_MS = 4000;
    const WAKE_MIN_SEGMENT_MS = 300;
    const WAKE_THRESHOLD_MIN = 0.008;
    const WAKE_THRESHOLD_MAX = 0.06;
    const SETTINGS_KEY = 'dsh-voice-input:settings:v1';
    const DEFAULT_ACK_TEXT = '嗯，我在听';
    /** MeloTTS writes the acknowledgement around -19 dBFS peak: lift it like the reminder voice. */
    const ACK_GAIN = 2.2;
    /** Default end word: say it alone (or at the end of a sentence) to stop and send. */
    const DEFAULT_END_WORD = 'over';
    /** Voice scrolling: say "上"/"下" once while DSH is focused to scroll one step (default off). */
    const SCROLL_END_SILENCE_MS = 200;
    const SCROLL_MIN_SPEECH_MS = 150;
    const SCROLL_MAX_SPEECH_MS = 4000;
    const SCROLL_PROBE_PAD_MS = 250;
    const SCROLL_STEP_PERCENT_DEFAULT = 50;
    const SCROLL_STEP_PERCENT_MIN = 10;
    const SCROLL_STEP_PERCENT_MAX = 100;
    const SCROLL_STEP_ANIMATION_MS = 220;
    const SCROLL_THRESHOLD_MIN = 0.008;
    const SCROLL_THRESHOLD_MAX = 0.06;

    /** Split a comma/space separated alias list into words ("a, b c" -> ['a','b','c']). */
    function splitAliases(text) {
      return String(text || '')
        .split(/[,，、;；\s]+/u)
        .map((part) => part.trim())
        .filter((part) => part !== '');
    }

    const ZH = {
      start: '语音输入',
      hintIdle: '双击开始听，按住说话也行；Ctrl+Shift+Space 可在「设置 → 快捷键」里改',
      hintRecording: '正在听…点一下结束，Esc 取消',
      stop: '结束录音',
      transcribing: '识别中…',
      empty: '没听清，再说一次',
      denied: '麦克风打不开',
      unsupported: '这个窗口不能录音',
      failed: '识别失败',
      inserted: '已填进输入框',
      noComposer: '找不到输入框，文字没能填进去',
      wakeHint: '唤醒词「{word}」在听',
      waking: '听到了，我在听…',
      title: '语音输入',
      lead: '录音默认在本机转文字，唤醒词也在这台电脑上识别；只有配置了远端转写地址或开启 API 整理，内容才会离开这台电脑。',
      deviceLabel: '录音设备',
      deviceDefault: '跟随系统默认',
      deviceGrant: '允许麦克风',
      deviceGranted: '麦克风已就绪',
      deviceDenied: '还没拿到麦克风权限：点一次麦克风按钮，或点上面的「允许麦克风」',
      wakeLabel: '唤醒词',
      wakePlaceholder: '例如 小助手',
      aliasLabel: '唤醒同音词',
      aliasPlaceholder: '逗号分隔，例如 小珠手,小助手啊',
      aliasNote: '识别常把唤醒词听成别的写法，可以在这里多列几个；留空只认上面那一个词。',
      wakeToggle: '常开听唤醒词',
      wakeDeviceLabel: '唤醒用哪个麦克风',
      wakeFollowRecord: '跟录音设备一样',
      wakeAckToggle: '唤醒后先说一句',
      wakeAckLabel: '说什么',
      wakeAckPlaceholder: '嗯，我在听',
      wakeNote: '唤醒开着时麦克风是常开的，会一直占着它；蓝牙耳机这时会进通话模式（听歌/游戏音质会降）。想保音质就把唤醒关掉，或唤醒设备选电脑麦克风。',
      wakeBtConfirm: '耳机麦克风常开会让耳机一直停在通话模式：一旦进通话模式，音乐和游戏声音可能完全消失，本机语音（包括唤醒应答）也听不到，只有关掉唤醒、几秒后才恢复。部分蓝牙耳机有这个问题；插一只 3.5mm 小咪到主板粉色孔（或 USB 麦）并选它，就能避开。确认仍然开启吗？',
      wakeConfirmOn: '仍然开启',
      wakeConfirmCancel: '先不开',
      wakeBtOnNote: '唤醒用的是蓝牙耳机麦克风时，耳机一直处于通话模式，音质会降。插一只电脑麦克风并在上面「录音设备」里选它，或把唤醒关掉，就能恢复。',
      wakeAwayToggle: 'DSH 不在前台时自动拉起并录音（仅 Windows 桌面版）',
      wakeAwayNote: '默认关闭。开着时：窗口被别的程序挡住，会拉到最前并直接在当前对话开始录音（不开新对话）；DSH 收到托盘、隐藏或最小化，会拉到最前、开一个新对话并开始录音。关着时这两种情况都不做，只在 DSH 本来就在前台时照旧唤醒录音。区分「被挡住」和「最小化/托盘」靠 Win32 窗口接口，只有 Windows 桌面版支持；其它系统上会退回页面可见性判断，建议保持关闭。托盘/隐藏窗口要靠桌面壳的 summonFile 钩子叫出来。',
      deviceNonePlugged: '没有检测到可用的电脑麦克风（录出来是静音），只能用耳机麦克风。插一只 3.5mm 小咪到主板粉色孔或 USB 麦，这里就会多出它。',
      shortcutLabel: '语音输入：开始 / 结束听写',
      shortcutNoSession: '先在会话里打开输入框',
      wakeStatusOn: '正在听唤醒词',
      wakeStatusOff: '唤醒没开',
      wakeStatusNoSession: '在会话里才会开始听',
      scrollToggle: '语音滚动（说「上 / 下」滚动）',
      scrollNote: '默认关闭。开启后麦克风会一直开着（和唤醒监听一样，蓝牙耳机会进通话模式）；只有 DSH 在前台并且有焦点、而且没有在录音时才生效。每次说「上」向上、说「下」向下滚动一段，距离按对话可见高度的比例算（默认 50%，可在下面调），说完就停，不用拖长音。用的是唤醒监听选的那个麦克风。',
      scrollHint: '语音滚动在听：说「上 / 下」滚动',
      scrollStepLabel: '每次滚动距离',
      scrollStepNote: '按对话可见高度的百分比算：50% 就是滚半屏，默认 50%；可调 10%~100%。',
      scrollStatusOn: '语音滚动在听（DSH 在前台且有焦点时生效）',
      scrollStatusOff: '语音滚动没开',
      bluetoothNote: '选的是蓝牙免提设备：录音那几秒耳机音质会降，这是 Windows 的蓝牙通话模式，正常。',
      none: '无',
      endWordLabel: '收尾词',
      endAliasLabel: '收尾词容错',
      endAliasPlaceholder: '逗号分隔，例如 欧沃',
      endWordPlaceholder: 'over',
      endWordNote: '单独说「{word}」（或句尾说）会结束录音并发送；留空关闭。',
      polishLabel: '发送前整理',
      polishOff: '不整理（默认）',
      polishLocal: '本地模型（不出门，显卡约 0.4 秒）',
      polishApi: 'API（DSH 当前模型）',
      polishNote: '默认不整理，听到什么就发什么。想修整句被听错的话就切 API（计入平台用量、这段文本会离开这台电脑）；本地模型只在这台机器上跑，改专名和标点还行，整句听错多半只能原样抄。整理失败会按原文发送。',
      accelLabel: '本地整理用',
      accelGpu: '显卡（快，占约 5 GB 显存）',
      accelCpu: 'CPU（慢几秒，不占显存）',
      accelNote: '开着游戏或生图时可以先切 CPU；选显卡而显卡起不来会自动退回 CPU。',
      polishLogLabel: '保留整理记录（默认关）',
      polishLogNote: '开启后每次整理会把原文和结果写进插件的 polish 日志目录，方便对照；只保留最近 14 天，过期自动删。',
      polishing: '整理中…',
      polishFailed: '整理失败，按原文发送',
      polishEmpty: '没有内容可发送',
      sent: '已发送',
      sendFallback: '这个 DSH 版本没有发送接口，文字已填进输入框',
      polishLog: '每次整理都记在插件的 polish 日志里',
      qStart: '语音回答问题',
      qHint: '说「第一个」选选项，说一段话当自定义答案，说「提交」交卷；句尾带收尾词也会直接提交',
      qSelected: '已选：{label}',
      qChecked: '已勾选：{label}',
      qFilled: '已填进答案：{text}',
      qSubmitted: '已提交',
      qNext: '已到下一题',
      qSkipped: '已跳过这题',
      qPrev: '回到上一题',
      qNav: '已翻到下一题',
      qNavEdge: '已经是这头了',
      qNoSubmit: '现在没有能提交的答案',
      qNoCard: '问题卡片已经关掉了',
      qLocked: '这组问题现在不能回答（已回答过或正在提交）',
      qNoAnswer: '没对上选项，也没有可填的答案框',
      qExpand: '问题卡片收起来了，先点开再说话',
      qSettingsNote: '遇到要选选项的问题时，卡片右上角会多一个麦克风：说「第二个」选选项、说一段话当自定义答案、说「提交」交卷；句尾带收尾词也会直接提交。',
      qToggle: '问题卡片用语音回答',
      qListening: '正在听…',
      qTranscribing: '识别中…',
      qHintShort: '语音回答：说选项或一句话',
      qPlanHint: '计划审阅：说「同意」或「要求修改」',
      qPlanApprove: '已同意执行',
      qPlanDiscuss: '已要求修改',
    };

    const EN = {
      start: 'Voice input',
      hintIdle: 'Double-click to listen, or press and hold; Ctrl+Shift+Space is configurable in Settings → Keyboard shortcuts',
      hintRecording: 'Listening… click to stop, Esc to cancel',
      stop: 'Stop recording',
      transcribing: 'Transcribing…',
      empty: 'Did not catch that, try again',
      denied: 'Microphone unavailable',
      unsupported: 'This window cannot record audio',
      failed: 'Transcription failed',
      inserted: 'Inserted into the composer',
      noComposer: 'Composer not found; the transcript was not inserted',
      wakeHint: 'Wake word "{word}" is listening',
      waking: 'Heard you, listening…',
      title: 'Voice input',
      lead: 'Recordings are transcribed locally by default, and the wake word is recognised on this computer. Content leaves the machine only when a remote transcribe endpoint is configured or API polish is enabled.',
      deviceLabel: 'Recording microphone',
      deviceDefault: 'Follow system default',
      deviceGrant: 'Allow microphone',
      deviceGranted: 'Microphone ready',
      deviceDenied: 'No microphone permission yet: click the mic button once, or use "Allow microphone" above',
      wakeLabel: 'Wake word',
      wakePlaceholder: 'for example hey-helper',
      aliasLabel: 'Wake word spellings',
      aliasPlaceholder: 'comma separated, for example hey helper,hey-helpa',
      aliasNote: 'Speech recognition often returns a different spelling of the wake word; list the alternatives here. Leave it empty to accept only the word above.',
      wakeToggle: 'Always listen for the wake word',
      wakeDeviceLabel: 'Microphone for the wake word',
      wakeFollowRecord: 'Same as recording',
      wakeAckToggle: 'Say a line after waking',
      wakeAckLabel: 'Say this',
      wakeAckPlaceholder: 'I am listening',
      wakeNote: 'While wake listening is on the microphone stays open. A Bluetooth headset switches to hands-free mode, which lowers music/game audio quality. Turn wake off, or pick the computer microphone, to keep the quality.',
      wakeBtConfirm: 'Keeping a headset microphone open keeps the headset in hands-free (call) mode. In that mode music and game audio can go completely silent, and local speech (including the wake acknowledgement) may not be heard either; it comes back a few seconds after wake listening is turned off. Some Bluetooth headsets behave this way. A 3.5 mm mic in the pink jack (or a USB mic) selected as the recording device avoids it. Turn it on anyway?',
      wakeConfirmOn: 'Turn on anyway',
      wakeConfirmCancel: 'Not now',
      wakeBtOnNote: 'While wake listening uses the Bluetooth headset microphone, the headset stays in hands-free mode and audio quality drops. Plug in a computer microphone and pick it under "Recording microphone", or turn wake off.',
      wakeAwayToggle: 'Raise DSH and start listening when it is not in front (Windows desktop only)',
      wakeAwayNote: 'Off by default. On: when another app covers DSH, DSH comes to the front and starts recording in the current conversation without a new conversation; when DSH is in the tray, hidden or minimized, it comes to the front, opens a new conversation and starts recording. Off: neither happens; wake listening only works as before when DSH is already in front. Telling "covered" apart from "minimized/tray" uses a Win32 window helper, so it is only supported on the Windows desktop; other systems fall back to page visibility, so keep it off there. Restoring a tray/hidden window also needs the desktop shell summonFile hook.',
      deviceNonePlugged: 'No computer microphone was detected (recordings are silent), so the headset microphone is the only usable one. A 3.5 mm mic in the pink jack or a USB mic will show up here.',
      shortcutLabel: 'Voice input: start / stop dictation',
      shortcutNoSession: 'Open a session and its composer first',
      wakeStatusOn: 'Listening for the wake word',
      wakeStatusOff: 'Wake listening is off',
      wakeStatusNoSession: 'Starts once a session is open',
      scrollToggle: 'Voice scrolling (say "上" / "下")',
      scrollNote: 'Off by default. While on, the microphone stays open (like wake listening; a Bluetooth headset switches to hands-free mode). It only works while DSH is in front with keyboard focus and not recording. Each "上" scrolls up and each "下" scrolls down by a share of the visible conversation height (50% by default, adjustable below); no need to hold the sound. Uses the microphone selected for wake listening.',
      scrollHint: 'Voice scrolling is listening: say "上" / "下"',
      scrollStepLabel: 'Scroll distance per command',
      scrollStepNote: 'Percent of the visible conversation height: 50% scrolls half a screen (default 50%, adjustable 10%–100%).',
      scrollStatusOn: 'Voice scrolling is listening (works while DSH is in front and focused)',
      scrollStatusOff: 'Voice scrolling is off',
      bluetoothNote: 'This is a Bluetooth hands-free device: audio quality drops while recording. That is Windows hands-free mode, not a bug.',
      none: 'None',
      endWordLabel: 'End word',
      endAliasLabel: 'End word spellings',
      endAliasPlaceholder: 'comma separated, for example oh-ver',
      endWordPlaceholder: 'over',
      endWordNote: 'Say "{word}" alone (or at the end of a sentence) to stop and send. Leave it empty to disable.',
      polishLabel: 'Polish before sending',
      polishOff: 'Off (default)',
      polishLocal: 'Local model (stays here, about 0.4 s on the GPU)',
      polishApi: 'API (the model DSH runs)',
      polishNote: 'Off by default: a dictation is sent exactly as transcribed. Pick the API to repair whole misheard sentences (counts toward platform usage and the text leaves this machine); the local model stays on this machine and fixes names and punctuation, but usually copies a misheard sentence as-is. If polishing fails, the original text is sent.',
      accelLabel: 'Local model runs on',
      accelGpu: 'GPU (fast, uses about 5 GB of video memory)',
      accelCpu: 'CPU (a few seconds slower, no video memory)',
      accelNote: 'Switch to CPU while a game or an image job is using the GPU; a GPU choice that cannot start falls back to CPU automatically.',
      polishLogLabel: 'Keep polish records (off by default)',
      polishLogNote: 'When on, every polish run writes the original and the result into the plugin polish log directory for comparison. Files older than 14 days are removed automatically.',
      polishing: 'Polishing…',
      polishFailed: 'Polish failed; sending the original text',
      polishEmpty: 'Nothing to send',
      sent: 'Sent',
      sendFallback: 'This DSH version has no send action; the text is in the composer',
      polishLog: 'Every polish run is logged in the plugin polish log',
      qStart: 'Answer by voice',
      qHint: 'Say "the second one" to pick an option, say a sentence to fill the custom answer, or say "submit"; saying the end word submits too',
      qSelected: 'Selected: {label}',
      qChecked: 'Checked: {label}',
      qFilled: 'Filled in: {text}',
      qSubmitted: 'Submitted',
      qNext: 'Moved to the next question',
      qSkipped: 'Question skipped',
      qPrev: 'Back to the previous question',
      qNav: 'Moved to the next question',
      qNavEdge: 'Already at the edge',
      qNoSubmit: 'Nothing to submit yet',
      qNoCard: 'The question card is already closed',
      qLocked: 'This question cannot be answered now (already answered or submitting)',
      qNoAnswer: 'No option matched and there is no answer field',
      qExpand: 'The question card is collapsed — expand it first',
      qSettingsNote: 'While an ask_user_question card is open, a second mic docks above it: say "the second one" to pick an option, say a sentence to fill the custom answer, or say "submit"; the end word submits too.',
      qToggle: 'Answer question cards by voice',
      qListening: 'Listening…',
      qTranscribing: 'Transcribing…',
      qHintShort: 'Voice answer: say an option or a sentence',
      qPlanHint: 'Plan review: say "approve" or "request changes"',
      qPlanApprove: 'Approved',
      qPlanDiscuss: 'Changes requested',
    };

    const CSS = [
      '.dsvi-wrap{position:relative;display:inline-flex;align-items:center}',
      '.dsvi-btn{display:inline-flex;align-items:center;justify-content:center;gap:5px;height:24px;min-width:24px;padding:0 5px;border:0;border-radius:6px;background:transparent;color:var(--dsw-alias-label-secondary);cursor:pointer;font:inherit}',
      '.dsvi-btn:hover:not(:disabled){background:var(--dsw-alias-bg-layer-2);color:var(--dsw-alias-label-primary)}',
      '.dsvi-btn:focus-visible{outline:1px solid var(--dsw-alias-brand-primary);outline-offset:1px}',
      '.dsvi-btn:disabled{cursor:default;opacity:.65}',
      '.dsvi-btn-recording{background:rgba(229,72,77,.14);color:#e5484d}',
      '.dsvi-btn-recording:hover:not(:disabled){background:rgba(229,72,77,.2);color:#e5484d}',
      '.dsvi-dot{width:7px;height:7px;border-radius:50%;background:currentColor;animation:dsvi-pulse 1.1s ease-in-out infinite}',
      '.dsvi-time{font-size:11px;line-height:1;font-variant-numeric:tabular-nums;letter-spacing:.02em}',
      '.dsvi-spin{width:10px;height:10px;border-radius:50%;border:1.5px solid currentColor;border-top-color:transparent;animation:dsvi-spin .8s linear infinite}',
      '.dsvi-wake{width:5px;height:5px;border-radius:50%;background:#1f9d55;animation:dsvi-listen 2.6s ease-in-out infinite}',
      '.dsvi-tip{position:absolute;right:0;bottom:calc(100% + 9px);z-index:6;width:max-content;max-width:264px;padding:6px 11px;border-radius:10px;background:var(--dsw-alias-bg-overlay,#fff);border:.5px solid var(--dsw-alias-border-l2);box-shadow:0 8px 24px rgba(0,0,0,.2);color:var(--dsw-alias-label-primary);font-size:12px;line-height:17px;white-space:normal;word-break:break-word;pointer-events:none}',
      '.dsvi-tip::after{content:"";position:absolute;right:12px;top:calc(100% - 4px);width:8px;height:8px;transform:rotate(45deg);background:inherit;border-right:.5px solid var(--dsw-alias-border-l2);border-bottom:.5px solid var(--dsw-alias-border-l2)}',
      '.dsvi-qhost{position:fixed;left:0;top:0;z-index:60;pointer-events:none}',
      '.dsvi-qhost:not([data-active]){display:none}',
      '.dsvi-qhost .dsvi-wrap{pointer-events:auto}',
      '.dsvi-qhost .dsvi-btn{height:34px;min-width:34px;padding:0 8px;border-radius:10px;border:.5px solid var(--dsw-alias-border-l2);background:var(--dsw-alias-bg-layer-2);box-shadow:0 2px 10px rgba(0,0,0,.16);color:var(--dsw-alias-label-primary)}',
      '.dsvi-qhost .dsvi-btn:hover:not(:disabled){background:var(--dsw-alias-bg-layer-3)}',
      /* The docked mic styles above must not flatten the recording state: repeat it with equal weight. */
      '.dsvi-qhost .dsvi-btn-recording{background:rgba(229,72,77,.16);border-color:rgba(229,72,77,.55);color:#e5484d;animation:dsvi-ring 1.4s ease-out infinite}',
      '.dsvi-qhost .dsvi-btn-recording:hover:not(:disabled){background:rgba(229,72,77,.22);color:#e5484d}',
      '.dsvi-qhost .dsvi-btn-recording .dsvi-dot{width:9px;height:9px}',
      '.dsvi-qhost .dsvi-btn-recording .dsvi-time{font-size:12px;font-weight:600;letter-spacing:.04em}',
      '.dsvi-qhost .dsvi-spin{width:14px;height:14px;border-width:2px}',
      '.dsvi-qdock{position:relative;display:inline-flex;align-items:center}',
      '.dsvi-qstate{position:absolute;right:calc(100% + 6px);top:50%;transform:translateY(-50%);white-space:nowrap;padding:4px 9px;border-radius:999px;border:.5px solid var(--dsw-alias-border-l2);background:var(--dsw-alias-bg-overlay,#fff);box-shadow:0 2px 10px rgba(0,0,0,.14);color:var(--dsw-alias-label-primary);font-size:12px;line-height:16px}',
      '.dsvi-qstate-rec{background:#e5484d;border-color:#e5484d;color:#fff;animation:dsvi-listen 1.2s ease-in-out infinite}',
      '.dsvi-qstate-hint{color:var(--dsw-alias-label-secondary)}',
      '.dsvi-settings{display:flex;flex-direction:column;gap:14px;padding:4px 0;max-width:760px;color:var(--dsw-alias-label-primary)}',
      '.dsvi-title{margin:0;font-size:14px;font-weight:500;line-height:22px}',
      '.dsvi-lead{margin:0;font-size:12px;line-height:20px;color:var(--dsw-alias-label-secondary)}',
      '.dsvi-group{display:flex;flex-direction:column;gap:8px;padding:12px 14px;border:.5px solid var(--dsw-alias-border-l2);border-radius:12px;background:var(--dsw-alias-bg-layer-1)}',
      '.dsvi-row{display:flex;align-items:center;gap:10px;font-size:13px;line-height:20px}',
      '.dsvi-row-label{flex:none;min-width:112px;color:var(--dsw-alias-label-secondary)}',
      '.dsvi-inline{display:inline-flex;align-items:center;gap:8px;flex-wrap:wrap}',
      '.dsvi-select,.dsvi-input{height:28px;min-width:220px;padding:0 8px;border-radius:7px;border:.5px solid var(--dsw-alias-border-l2);background:var(--dsw-alias-bg-base);color:inherit;font:inherit;font-size:13px}',
      '.dsvi-mini{height:26px;padding:0 10px;border-radius:7px;border:.5px solid var(--dsw-alias-border-l2);background:var(--dsw-alias-bg-layer-2);color:inherit;font:inherit;font-size:12px;cursor:pointer}',
      '.dsvi-mini:disabled{opacity:.6;cursor:default}',
      '.dsvi-check{display:flex;align-items:center;gap:8px;font-size:13px;line-height:20px}',
      '.dsvi-note{margin:0;font-size:12px;line-height:18px;color:var(--dsw-alias-label-secondary)}',
      '.dsvi-warn{margin:0;font-size:12px;line-height:18px;color:#b54708}',
      '.dsvi-confirm{display:flex;flex-direction:column;gap:8px;padding:10px 12px;border-radius:10px;background:rgba(181,71,8,.07);border:.5px solid rgba(181,71,8,.25)}',
      '.dsvi-buttons{display:flex;gap:8px}',
      '.dsvi-danger{border-color:rgba(181,71,8,.5);color:#b54708}',
      '@keyframes dsvi-pulse{0%,100%{opacity:1;transform:scale(1)}50%{opacity:.35;transform:scale(.78)}}',
      '@keyframes dsvi-spin{to{transform:rotate(360deg)}}',
      '@keyframes dsvi-listen{0%,100%{opacity:1}50%{opacity:.25}}',
      '@keyframes dsvi-ring{0%{box-shadow:0 0 0 2px rgba(229,72,77,.35),0 2px 12px rgba(229,72,77,.2)}100%{box-shadow:0 0 0 12px rgba(229,72,77,0),0 2px 12px rgba(229,72,77,.2)}}',
    ].join('');

    /* ── settings store ─────────────────────────────────────────────────── */

    /** Bridge between the shortcut registry and the mounted composer. */
    const voiceToggle = { current: null };
    /** Dictation instances that are currently recording; voice scrolling stays quiet meanwhile. */
    const activeDictations = new Set();

    /** Settings revision: lets a shipped default change follow saved settings. */
    const SETTINGS_REV = 1;

    const DEFAULTS = {
      recordDeviceId: '',
      wakeEnabled: false,
      wakeWord: '',
      wakeAliases: '',
      wakeFollowRecord: true,
      wakeDeviceId: '',
      wakeAckEnabled: true,
      wakeAckText: DEFAULT_ACK_TEXT,
      /* Opt-in (Windows desktop only): wake from another app raises DSH and records. */
      wakeNewSessionWhenAway: false,
      /* Opt-in: say "上"/"下" to scroll while DSH is focused and not recording. */
      voiceScrollEnabled: false,
      scrollStepPercent: SCROLL_STEP_PERCENT_DEFAULT,
      endWord: DEFAULT_END_WORD,
      endWordAliases: '',
      settingsRev: SETTINGS_REV,
      /* Off by default: a dictation goes out exactly as transcribed unless the
       * user picks the API or the local model. */
      polishMode: 'off',
      polishAccel: 'gpu',
      polishLog: false,
      /* Answer an ask_user_question card with the docked mic (2026-12-13). */
      questionVoiceEnabled: true,
    };

    /** Saved defaults from older revisions follow the current shipped default. */
    function migrate(merged, parsed) {
      const rev = typeof parsed.settingsRev === 'number' ? parsed.settingsRev : 1;
      if (rev < SETTINGS_REV) merged.settingsRev = SETTINGS_REV;
      return merged;
    }

    function readSettings() {
      try {
        const raw = window.localStorage.getItem(SETTINGS_KEY);
        if (!raw) return { ...DEFAULTS };
        const parsed = JSON.parse(raw);
        if (parsed === null || typeof parsed !== 'object') return { ...DEFAULTS };
        const merged = { ...DEFAULTS };
        for (const key of Object.keys(DEFAULTS)) {
          if (parsed[key] !== undefined && typeof parsed[key] === typeof DEFAULTS[key]) merged[key] = parsed[key];
        }
        const saved = migrate(merged, parsed);
        if (saved.settingsRev !== parsed.settingsRev) {
          try {
            window.localStorage.setItem(SETTINGS_KEY, JSON.stringify(saved));
          } catch (error) {
            /* the migrated value still applies for this page load */
          }
        }
        return saved;
      } catch (error) {
        return { ...DEFAULTS };
      }
    }

    let settings = readSettings();
    const settingsListeners = new Set();

    function getSettings() {
      return settings;
    }

    function subscribeSettings(listener) {
      settingsListeners.add(listener);
      return () => settingsListeners.delete(listener);
    }

    function updateSettings(patch) {
      settings = { ...settings, ...patch };
      try {
        window.localStorage.setItem(SETTINGS_KEY, JSON.stringify(settings));
      } catch (error) {
        /* private mode: the choice still applies for this page load */
      }
      for (const listener of Array.from(settingsListeners)) listener();
    }

    function useVoiceSettings() {
      return React.useSyncExternalStore(subscribeSettings, getSettings, getSettings);
    }

    /* ── microphone helpers ─────────────────────────────────────────────── */

    function audioConstraints(deviceId) {
      const base = { channelCount: 1, echoCancellation: true, noiseSuppression: true, autoGainControl: true };
      return deviceId ? { audio: { ...base, deviceId: { exact: deviceId } }, video: false } : { audio: base, video: false };
    }

    async function listInputs() {
      try {
        const all = await navigator.mediaDevices.enumerateDevices();
        const inputs = all.filter((device) => device.kind === 'audioinput');
        const seen = new Set();
        const result = [];
        for (const device of inputs) {
          if (seen.has(device.deviceId)) continue;
          seen.add(device.deviceId);
          result.push({
            id: device.deviceId,
            label: device.label || ('Microphone ' + (result.length + 1)),
          });
        }
        return result;
      } catch (error) {
        return [];
      }
    }

    function isBluetoothHandsFree(label) {
      return /bluetooth|hands-free|免提|通话|hfp/i.test(label || '');
    }

    function stopStream(stream) {
      if (!stream) return;
      try {
        for (const track of stream.getTracks()) track.stop();
      } catch (error) {
        /* tracks may already be gone */
      }
    }

        /** Open the configured microphone, falling back to the system default when it is gone. */
    async function openRecordingStream(deviceId) {
      try {
        return await navigator.mediaDevices.getUserMedia(audioConstraints(deviceId));
      } catch (error) {
        if (error && error.name === 'OverconstrainedError' && deviceId) {
          if (getSettings().recordDeviceId === deviceId) updateSettings({ recordDeviceId: '' });
          return await navigator.mediaDevices.getUserMedia(audioConstraints(''));
        }
        throw error;
      }
    }

    function normalizeWords(text) {
      return String(text || '').replace(/[\s\p{P}\p{S}]/gu, '').toLowerCase();
    }

    function escapeRegExp(text) {
      return String(text).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    }

    /**
     * Detect the end word in one transcribed segment: either the whole segment is
     * the word, or the segment ends with it (the leftover text is kept).
     * Extra spellings the recognizer tends to produce live in the comma separated
     * `endWordAliases` setting (for example the Chinese homophone of "over").
     * @param {string} text - one segment transcript.
     * @param {string} endWord - configured end word.
     * @returns {{hit: boolean, rest: string}} hit plus the text before the end word.
     */
    function detectEndWord(text, endWord) {
      const raw = String(text || '');
      const word = normalizeWords(endWord);
      if (word === '' || raw.trim() === '') return { hit: false, rest: raw };
      const spoken = normalizeWords(raw);
      const variants = new Set([word, ...splitAliases(settings.endWordAliases).map(normalizeWords)]);
      for (const variant of variants) {
        if (variant === '') continue;
        if (spoken === variant) return { hit: true, rest: '' };
      }
      for (const variant of variants) {
        if (variant === '') continue;
        const tail = new RegExp('[\\s\\p{P}\\p{S}]*' + escapeRegExp(variant) + '[\\s\\p{P}\\p{S}]*$', 'iu');
        if (!tail.test(raw)) continue;
        const rest = raw.replace(tail, '');
        if (normalizeWords(rest) !== '') return { hit: true, rest };
      }
      return { hit: false, rest: raw };
    }

    function matchesWake(text) {
      const spoken = normalizeWords(text);
      if (spoken === '') return false;
      const variants = new Set([normalizeWords(settings.wakeWord), ...splitAliases(settings.wakeAliases).map(normalizeWords)]);
      for (const variant of variants) {
        if (variant !== '' && spoken.includes(variant)) return true;
      }
      return false;
    }

    /**
     * Read one scroll transcript: only "上" / "下" (with optional repetition,
     * leading filler or trailing particles) is a scroll command. Anything else
     * is ignored so ordinary speech never moves the conversation.
     * @param {string} text - one transcript segment.
     * @returns {'up'|'down'|null} scroll direction.
     */
    function parseScrollCommand(text) {
      const spoken = normalizeSpeech(text);
      if (spoken === '') return null;
      if (/^(?:嗯|呃|啊)?(?:向上|往上|上)[上啊呀吧哦嘛呢]*$/.test(spoken)) return 'up';
      if (/^(?:嗯|呃|啊)?(?:向下|往下|下)[下啊呀吧哦嘛呢]*$/.test(spoken)) return 'down';
      if (/^up$/.test(spoken)) return 'up';
      if (/^down$/.test(spoken)) return 'down';
      return null;
    }

    /** Clamp the settings value to the supported percent range. */
    function normalizeScrollPercent(value) {
      const n = Number(value);
      if (!Number.isFinite(n)) return SCROLL_STEP_PERCENT_DEFAULT;
      return Math.max(SCROLL_STEP_PERCENT_MIN, Math.min(SCROLL_STEP_PERCENT_MAX, Math.round(n)));
    }

    /** Pixels to scroll for one command: a share of the visible viewport height. */
    function scrollStepPxFor(viewportHeight, percent) {
      const height = Number(viewportHeight);
      const safeHeight = Number.isFinite(height) && height > 0 ? height : 0;
      return Math.max(1, Math.round(safeHeight * normalizeScrollPercent(percent) / 100));
    }

    /**
     * Energy-gated command detector for voice scrolling: each spoken 上/下
     * scrolls one viewport-ratio step. It records one utterance (loud block then
     * ~0.2 s of silence), sends the trimmed slice to the recognizer once, and
     * emits one command when the transcript is 上/下. Losing focus / starting a
     * recording or turning the setting off resets it. Pure apart from the
     * injected dependencies, so tests drive it.
     * @param {object} deps - now, transcribe, onCommand, isAllowed.
     * @returns {{block: Function, abort: Function, reset: Function, snapshot: Function}}
     */
    function createVoiceScrollDetector(deps) {
      const now = typeof deps.now === 'function' ? deps.now : () => Date.now();
      const transcribe = deps.transcribe;
      const onCommand = deps.onCommand;
      const isAllowed = deps.isAllowed;
      const state = {
        phase: 'idle',
        noiseFloor: 0.006,
        sampleRate: 16000,
        voicedMs: 0,
        lastLoudAt: 0,
        preroll: [],
        parts: [],
        partsMs: 0,
        segmentId: 0,
      };

      function clearSegment() {
        state.phase = 'idle';
        state.voicedMs = 0;
        state.lastLoudAt = 0;
        state.preroll = [];
        state.parts = [];
        state.partsMs = 0;
        state.segmentId += 1;
      }

      function finishSegment(sr) {
        const parts = state.parts;
        const voicedMs = state.voicedMs;
        const id = state.segmentId;
        state.parts = [];
        state.partsMs = 0;
        state.voicedMs = 0;
        state.lastLoudAt = 0;
        state.preroll = [];
        if (voicedMs < SCROLL_MIN_SPEECH_MS || parts.length === 0) {
          state.phase = 'idle';
          return;
        }
        const samples = concatFloat32(parts);
        state.phase = 'probing';
        Promise.resolve()
          .then(() => transcribe(samples, sr))
          .then((text) => {
            if (state.segmentId !== id || state.phase !== 'probing') return;
            if (typeof isAllowed === 'function' && !isAllowed()) {
              clearSegment();
              return;
            }
            const direction = parseScrollCommand(text);
            state.phase = 'idle';
            if (direction !== null && typeof onCommand === 'function') onCommand(direction);
          })
          .catch(() => {
            if (state.segmentId === id && state.phase === 'probing') state.phase = 'idle';
          });
      }

      function block(mono, sampleRate) {
        if (mono === null || mono === undefined || mono.length === 0) return;
        if (typeof isAllowed === 'function' && !isAllowed()) {
          if (state.phase !== 'idle') clearSegment();
          return;
        }
        if (state.phase === 'probing') return;
        const sr = sampleRate > 0 ? sampleRate : 16000;
        const blockMs = (mono.length / sr) * 1000;
        let sum = 0;
        for (let i = 0; i < mono.length; i += 1) sum += mono[i] * mono[i];
        const rms = Math.sqrt(sum / mono.length);
        const threshold = Math.max(SCROLL_THRESHOLD_MIN, Math.min(SCROLL_THRESHOLD_MAX, state.noiseFloor * 3));
        const t = now();
        const loud = rms > threshold;

        if (state.phase === 'idle') {
          if (!loud) {
            if (rms < threshold * 1.5) state.noiseFloor = state.noiseFloor * 0.98 + Math.min(rms, threshold) * 0.02;
            /* Keep a short pre-roll so a quiet consonant before the word is not cut off. */
            state.preroll.push(mono);
            while (state.preroll.length > 2) state.preroll.shift();
            return;
          }
          state.sampleRate = sr;
          state.segmentId += 1;
          state.phase = 'recording';
          state.voicedMs = blockMs;
          state.lastLoudAt = t;
          state.parts = state.preroll.concat([mono]);
          state.partsMs = blockMs;
          state.preroll = [];
          return;
        }

        if (loud) {
          state.lastLoudAt = t;
          state.voicedMs += blockMs;
          if (state.partsMs < SCROLL_MAX_SPEECH_MS) {
            state.parts.push(mono);
            state.partsMs += blockMs;
          }
          return;
        }
        if (rms < threshold * 1.5) state.noiseFloor = state.noiseFloor * 0.98 + rms * 0.02;
        if (t - state.lastLoudAt > SCROLL_END_SILENCE_MS) finishSegment(sr);
      }

      return {
        block,
        abort() { clearSegment(); },
        reset() {
          clearSegment();
          state.noiseFloor = 0.006;
        },
        snapshot() {
          return {
            phase: state.phase,
            voicedMs: state.voicedMs,
            segmentId: state.segmentId,
          };
        },
      };
    }

    /* ── wake listening engine (one module-level instance) ──────────────── */

    const wake = {
      running: false,
      starting: false,
      stream: null,
      capture: null,
      context: null,
      sampleRate: 16000,
      noiseFloor: 0.006,
      speechSeen: false,
      lastLoudAt: 0,
      segStartedAt: 0,
      preroll: [],
      chunks: [],
      pending: 0,
      queue: Promise.resolve(),
      suspended: false,
      onWake: null,
      level: 0,
      lastError: '',
      notice: '',
      epoch: 0,
      listeners: new Set(),
    };

    let wakeCached = { running: false, suspended: false, pending: 0, level: 0, error: '', notice: '' };

    /**
     * Composer mic and the question-panel mic can overlap for one commit while a
     * question takes over the composer; the wake stream is shared, so it only
     * stops when the last mic that wants it unmounts.
     */
    const wakeWatchers = new Set();

    /**
     * One wake handler per mounted mic, newest last: a mic that takes the
     * composer seat does not unset the previous owner's handler, so whichever
     * stays mounted still answers the wake word.
     */
    const wakeHandlers = [];

    /** Client application context, kept for the opt-in wake flow that opens a new conversation. */
    let clientContext = null;
    /** Conversation currently shown by the composer mic. */
    let currentSessionId = '';
    /** Do not tear down the wake stream during a session switch (the mic remounts). */
    const WAKE_REMOUNT_GRACE_MS = 2000;
    /** Give the new conversation's composer time to mount before giving up on recording. */
    const PENDING_NEW_SESSION_MS = 8000;
    let wakeStopTimer = 0;
    let pendingWakeRecord = null;
    let pendingWakeRecordTimer = 0;

    function publishWakeHandler() {
      wake.onWake = wakeHandlers.length === 0 ? null : wakeHandlers[wakeHandlers.length - 1];
    }

    /** The wake hit's window/focus decision (kept pure so tests can drive it). */
    function wakeActionFor(view, wakeFromAway) {
      if (view === null || view === undefined || view.visibility !== 'visible') {
        /* In the tray, hidden or minimized: the opt-in opens a new conversation, off does nothing. */
        return wakeFromAway === true
          ? { action: 'new-session', raise: true }
          : { action: 'ignore', raise: false };
      }
      if (view.focused === true) {
        /* Already the active visible window: the regular wake flow. */
        return { action: 'record', raise: false };
      }
      /* Visible but covered by another app: the opt-in raises and records, never a new conversation. */
      return wakeFromAway === true
        ? { action: 'record', raise: true }
        : { action: 'ignore', raise: false };
    }

    /** Map the host's window state to the same view shape; unknown values keep the fallback. */
    function viewFromHostState(state, fallback) {
      if (state === 'foreground') return { visibility: 'visible', focused: true };
      if (state === 'visible') return { visibility: 'visible', focused: false };
      if (state === 'hidden') return { visibility: 'hidden', focused: false };
      return fallback;
    }

    /** Ask the host for the real window state (Windows desktop only): covered != hidden/minimized/tray. */
    async function hostWindowView(fallback) {
      try {
        const response = await fetch(WINDOW_ENDPOINT, {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ action: 'state' }),
          signal: AbortSignal.timeout(3000),
        });
        const data = await response.json().catch(() => null);
        if (response.ok && data !== null && data.ok === true && typeof data.state === 'string') {
          return viewFromHostState(data.state, fallback);
        }
      } catch (error) {
        /* older host without this route, non-Windows host, or the query failed: use the page view */
      }
      return fallback;
    }

    /** Snapshot the two window facts the wake flow uses. */
    function readWindowView() {
      let visibility = 'visible';
      try {
        if (typeof document !== 'undefined' && document.visibilityState !== 'visible') visibility = 'hidden';
      } catch (error) {
        /* keep the visible default */
      }
      let focused = true;
      try {
        focused = typeof document !== 'undefined' && typeof document.hasFocus === 'function'
          ? document.hasFocus() === true
          : true;
      } catch (error) {
        focused = true;
      }
      return { visibility, focused };
    }

    function clearPendingWakeRecord() {
      pendingWakeRecord = null;
      if (pendingWakeRecordTimer) {
        window.clearTimeout(pendingWakeRecordTimer);
        pendingWakeRecordTimer = 0;
      }
    }

    /** Start listening to the user in the current composer, or resume wake listening if unavailable. */
    function deliverWakeRecord() {
      if (typeof wake.onWake === 'function') wake.onWake();
      else resumeWake();
    }

    /**
     * Open a new conversation for a wake hit from another app, then let the newly
     * mounted composer mic take over and start recording. An already-blank
     * conversation is reused directly (no navigation or mic remount is needed).
     */
    function wakeIntoNewConversation() {
      let workspace = null;
      let sessions = null;
      try {
        if (clientContext !== null && typeof clientContext.get === 'function') {
          workspace = clientContext.get('uiWorkspace');
          sessions = clientContext.get('sessions');
        }
      } catch (error) {
        workspace = null;
        sessions = null;
      }
      if (workspace === undefined || workspace === null || typeof workspace.startSession !== 'function') {
        setWakeNotice('this DSH version has no new-conversation API; recording did not start');
        resumeWake();
        return;
      }
      let blank = false;
      try {
        const list = sessions !== null && sessions !== undefined && sessions.list !== undefined
          ? sessions.list.getSnapshot()
          : null;
        const row = list !== null && list !== undefined && currentSessionId !== ''
          ? list.byId[currentSessionId]
          : null;
        blank = row !== null && row !== undefined && row.blank === true;
      } catch (error) {
        blank = false;
      }
      if (blank) {
        deliverWakeRecord();
        return;
      }
      const token = { fromSessionId: currentSessionId };
      pendingWakeRecord = token;
      if (pendingWakeRecordTimer) window.clearTimeout(pendingWakeRecordTimer);
      pendingWakeRecordTimer = window.setTimeout(() => {
        if (pendingWakeRecord !== token) return;
        pendingWakeRecord = null;
        pendingWakeRecordTimer = 0;
        setWakeNotice('the new conversation did not open; recording did not start');
        resumeWake();
        if (wakeWatchers.size === 0) scheduleStopWake();
      }, PENDING_NEW_SESSION_MS);
      try {
        workspace.startSession();
      } catch (error) {
        clearPendingWakeRecord();
        setWakeNotice('could not open a new conversation: ' + describeLite(error));
        resumeWake();
      }
    }

    function scheduleStopWake() {
      if (wakeStopTimer) window.clearTimeout(wakeStopTimer);
      wakeStopTimer = window.setTimeout(() => {
        wakeStopTimer = 0;
        if (needsWakeStream()) return;
        if (wakeWatchers.size === 0 && pendingWakeRecord === null) stopWake();
      }, WAKE_REMOUNT_GRACE_MS);
    }

    function cancelStopWake() {
      if (!wakeStopTimer) return;
      window.clearTimeout(wakeStopTimer);
      wakeStopTimer = 0;
    }

    /** The shared microphone stream runs while wake or voice scrolling needs it. */
    function needsWakeStream() {
      const current = getSettings();
      return (current.wakeEnabled === true && wakeWatchers.size > 0)
        || current.voiceScrollEnabled === true;
    }

    /** Start or stop the shared listening stream after a setting / watcher change. */
    function syncWakeStream() {
      if (needsWakeStream()) {
        cancelStopWake();
        if (!wake.running && !wake.starting) void startWake();
        return;
      }
      if (wakeWatchers.size > 0 || pendingWakeRecord !== null) return;
      cancelStopWake();
      if (wake.running || wake.starting) stopWake();
    }

    function emitWake() {
      wakeCached = {
        running: wake.running,
        suspended: wake.suspended,
        pending: wake.pending,
        level: wake.level,
        error: wake.lastError,
        notice: wake.notice,
      };
      for (const listener of Array.from(wake.listeners)) listener();
    }

    /** One-line diagnostic shown in the composer (e.g. the wake acknowledgement stayed silent). */
    function setWakeNotice(text) {
      const next = String(text || '');
      if (wake.notice === next) return;
      wake.notice = next;
      emitWake();
    }

    function subscribeWake(listener) {
      wake.listeners.add(listener);
      return () => wake.listeners.delete(listener);
    }

    function wakeSnapshot() {
      return wakeCached;
    }

    function useWakeState() {
      return React.useSyncExternalStore(subscribeWake, wakeSnapshot, wakeSnapshot);
    }

    function wakeThreshold() {
      return Math.max(WAKE_THRESHOLD_MIN, Math.min(WAKE_THRESHOLD_MAX, wake.noiseFloor * 3));
    }

    function resetWakeSegment() {
      wake.preroll = [];
      wake.chunks = [];
      wake.speechSeen = false;
      wake.lastLoudAt = 0;
      wake.segStartedAt = 0;
    }

    /** Hand the finished wake slice to the recognizer as a 16-bit WAV blob. */
    function finishWakeSegment() {
      const parts = wake.chunks;
      const hadSpeech = wake.speechSeen;
      const started = wake.segStartedAt;
      resetWakeSegment();
      if (!hadSpeech || parts.length === 0) return;
      const samples = concatFloat32(parts);
      if (samples.length < wake.sampleRate * 0.3) return;
      void started;
      enqueueWakeSegment(encodeWav(samples, wake.sampleRate));
    }

    /** Energy gate over one captured block; keeps a short pre-roll for the onset. */
    function wakeBlock(mono) {
      if (!wake.running || wake.suspended || mono.length === 0) return;
      /* Voice scrolling shares the same PCM stream; it is gated by its own setting,
       * foreground focus and the dictation hold. */
      scrollDetector.block(mono, wake.sampleRate);
      if (getSettings().wakeEnabled !== true || wake.onWake === null || wake.onWake === undefined) return;
      let sum = 0;
      for (let i = 0; i < mono.length; i += 1) sum += mono[i] * mono[i];
      const rms = Math.sqrt(sum / mono.length);
      wake.level = rms;
      const threshold = wakeThreshold();
      const now = Date.now();
      if (wake.chunks.length === 0) {
        if (rms <= threshold) {
          if (wake.preroll.length >= 3) wake.preroll.shift();
          wake.preroll.push(mono);
          return;
        }
        wake.chunks = wake.preroll.concat([mono]);
        wake.preroll = [];
        wake.speechSeen = true;
        wake.segStartedAt = now;
        wake.lastLoudAt = now;
        return;
      }
      wake.chunks.push(mono);
      if (rms > threshold) {
        wake.lastLoudAt = now;
        return;
      }
      if (rms < threshold * 1.5) wake.noiseFloor = wake.noiseFloor * 0.98 + rms * 0.02;
      if (now - wake.lastLoudAt > WAKE_SILENCE_MS || now - wake.segStartedAt > WAKE_MAX_SEGMENT_MS) {
        finishWakeSegment();
      }
    }

    function enqueueWakeSegment(blob) {
      wake.pending += 1;
      emitWake();
      const run = async () => {
        try {
          await transcribeWakeSegment(blob);
        } finally {
          wake.pending = Math.max(0, wake.pending - 1);
          emitWake();
        }
      };
      wake.queue = wake.queue.then(run, run);
    }

    async function transcribeWakeSegment(blob) {
      try {
        const response = await fetch(TRANSCRIBE_ENDPOINT, {
          method: 'POST',
          headers: { 'content-type': blob.type || 'audio/wav' },
          body: blob,
        });
        let data = null;
        try {
          data = await response.json();
        } catch (error) {
          data = null;
        }
        if (response.ok && data !== null && data.ok === true && matchesWake(data.text)) {
          await onWakeDetected();
        }
      } catch (error) {
        /* a failed segment is just a missed wake; the next one tries again */
      }
    }

    /**
     * Play the spoken acknowledgement.
     *
     * Two paths on purpose: the wake hit, the wav was synthesized, but nothing
     * came out of the headphones — the capture AudioContext at 16 kHz was the only player):
     *   1. the wake capture context through a gain node (ACK_GAIN lifts MeloTTS' low level);
     *   2. an <audio> element on a blob URL, which does not depend on the capture context.
     * Whichever path wins is reported, so a silent wake can be diagnosed from the UI.
     * @returns {Promise<{ok: boolean, how: string, error?: string}>}
     */
    async function playAck() {
      const text = String(settings.wakeAckText || '').trim() || DEFAULT_ACK_TEXT;
      let bytes = null;
      try {
        const response = await fetch(ACK_ENDPOINT, {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ text }),
        });
        if (!response.ok) return { ok: false, how: 'ack-http-' + String(response.status) };
        bytes = await response.arrayBuffer();
      } catch (error) {
        return { ok: false, how: 'ack-fetch', error: describeLite(error) };
      }
      if (bytes === null || bytes.byteLength === 0) return { ok: false, how: 'ack-empty' };

      const context = wake.context;
      if (context !== null) {
        try {
          if (context.state === 'suspended') {
            await Promise.race([
              context.resume(),
              new Promise((resolve) => window.setTimeout(resolve, 1200)),
            ]);
          }
          const buffer = await context.decodeAudioData(bytes.slice(0));
          const source = context.createBufferSource();
          const gain = context.createGain();
          gain.gain.value = ACK_GAIN;
          source.buffer = buffer;
          source.connect(gain);
          gain.connect(context.destination);
          await new Promise((resolve) => {
            let settled = false;
            const finish = () => {
              if (settled) return;
              settled = true;
              resolve();
            };
            source.onended = finish;
            window.setTimeout(finish, Math.min(10_000, buffer.duration * 1000 + 800));
            source.start();
          });
          return { ok: true, how: 'webaudio' };
        } catch (error) {
          /* fall through to the media element */
        }
      }

      try {
        const url = URL.createObjectURL(new Blob([bytes], { type: 'audio/wav' }));
        const audio = new window.Audio(url);
        audio.volume = 1;
        await new Promise((resolve, reject) => {
          let settled = false;
          const finish = (error) => {
            if (settled) return;
            settled = true;
            window.clearTimeout(timer);
            if (error) reject(error);
            else resolve();
          };
          const timer = window.setTimeout(() => finish(null), 6000);
          audio.onended = () => finish(null);
          audio.onerror = () => finish(new Error('audio element playback failed'));
          const started = audio.play();
          if (started && typeof started.catch === 'function') {
            started.catch((error) => finish(error));
          }
        });
        window.setTimeout(() => URL.revokeObjectURL(url), 1500);
        return { ok: true, how: 'audio-element' };
      } catch (error) {
        return {
          ok: false,
          how: context === null ? 'no-capture-context' : 'webaudio+audio-element',
          error: describeLite(error),
        };
      }
    }

    /** Raise the desktop window: Windows Win32 state/raise first, then the legacy show-request channel. */
    async function summonWindow() {
      try {
        const response = await fetch(WINDOW_ENDPOINT, {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ action: 'raise' }),
          signal: AbortSignal.timeout(12000),
        });
        const data = await response.json().catch(() => null);
        if (response.ok && data !== null && data.ok === true) return;
      } catch (error) {
        /* older host without this route, non-Windows host: fall back to the show-request file below */
      }
      try {
        await fetch(SUMMON_ENDPOINT, { method: 'POST' });
      } catch (error) {
        /* the window may already be visible, or the shell is gone */
      }
    }

    async function onWakeDetected() {
      if (wake.suspended) return;
      wake.suspended = true;
      scrollDetector.reset();
      emitWake();
      try {
        const pageView = readWindowView();
        const awayOptIn = settings.wakeNewSessionWhenAway === true;
        /* With DSH focused the page facts are enough. When it is not, only Win32
         * (Windows desktop) can tell a covered window from a minimized/hidden/tray
         * one (Chromium reports both as visibilityState hidden). */
        const view = awayOptIn && pageView.focused !== true
          ? await hostWindowView(pageView)
          : pageView;
        const decision = wakeActionFor(view, awayOptIn);
        if (decision.action === 'ignore') {
          /* Not in front with the opt-in off: leave the window and composer alone. */
          resumeWake();
          return;
        }
        if (decision.raise) await summonWindow();
        if (settings.wakeAckEnabled) {
          const spoken = await playAck();
          if (spoken.ok) setWakeNotice('');
          else {
            setWakeNotice('the wake acknowledgement did not play (' + spoken.how + (spoken.error ? ': ' + spoken.error : '') + ')');
            beep();
          }
        } else {
          beep();
        }
        /* Give the headset microphone a moment to settle after playback. */
        await new Promise((resolve) => setTimeout(resolve, 120));
        if (decision.action === 'new-session') wakeIntoNewConversation();
        else deliverWakeRecord();
      } catch (error) {
        resumeWake();
      }
    }

    function beep() {
      const context = wake.context;
      if (context === null) return;
      try {
        const oscillator = context.createOscillator();
        const gain = context.createGain();
        oscillator.frequency.value = 880;
        gain.gain.value = 0.2;
        oscillator.connect(gain);
        gain.connect(context.destination);
        oscillator.start();
        oscillator.stop(context.currentTime + 0.12);
      } catch (error) {
        /* a silent beep is not worth failing the wake */
      }
    }

    let wakeGestureHooked = false;

    async function requestWakeStream() {
      const settingsNow = getSettings();
      const deviceId = settingsNow.wakeFollowRecord ? settingsNow.recordDeviceId : settingsNow.wakeDeviceId;
      try {
        return await navigator.mediaDevices.getUserMedia(audioConstraints(deviceId));
      } catch (error) {
        if (error && error.name === 'OverconstrainedError' && deviceId) {
          if (settingsNow.wakeFollowRecord) updateSettings({ recordDeviceId: '' });
          else updateSettings({ wakeDeviceId: '' });
          return await navigator.mediaDevices.getUserMedia(audioConstraints(''));
        }
        throw error;
      }
    }

    async function startWake() {
      if (wake.running || wake.starting) return;
      cancelStopWake();
      if (!navigator.mediaDevices || !window.AudioContext) {
        wake.lastError = 'this window cannot keep listening';
        emitWake();
        return;
      }
      wake.starting = true;
      const epoch = wake.epoch;
      emitWake();
      try {
        const stream = await requestWakeStream();
        if (epoch !== wake.epoch) {
          /* stopped while the permission prompt was open */
          stopStream(stream);
          return;
        }
        const capture = createPcmCapture(stream, wakeBlock);
        wake.stream = stream;
        wake.capture = capture;
        wake.context = capture.context;
        wake.sampleRate = capture.sampleRate || 16000;
        wake.noiseFloor = 0.006;
        wake.pending = 0;
        wake.queue = Promise.resolve();
        wake.lastError = '';
        resetWakeSegment();
        scrollDetector.reset();
        wake.running = true;
        wake.suspended = false;
        if (wake.context.state === 'suspended') {
          void wake.context.resume().catch(() => undefined);
          if (!wakeGestureHooked) {
            wakeGestureHooked = true;
            const resume = () => {
              if (wake.context !== null && wake.context.state === 'suspended') {
                void wake.context.resume().catch(() => undefined);
              }
              window.removeEventListener('pointerdown', resume, true);
              window.removeEventListener('keydown', resume, true);
            };
            window.addEventListener('pointerdown', resume, true);
            window.addEventListener('keydown', resume, true);
          }
        }
        emitWake();
      } catch (error) {
        wake.lastError = 'wake listening could not open the microphone: ' + describeError(error);
        emitWake();
      } finally {
        wake.starting = false;
        emitWake();
      }
    }

    function stopWake() {
      cancelStopWake();
      clearPendingWakeRecord();
      wake.epoch += 1;
      wake.starting = false;
      const capture = wake.capture;
      wake.capture = null;
      wake.context = null;
      if (capture !== null) capture.close();
      stopStream(wake.stream);
      wake.stream = null;
      wake.running = false;
      wake.suspended = false;
      wake.pending = 0;
      wake.level = 0;
      resetWakeSegment();
      scrollDetector.reset();
      emitWake();
    }

    function suspendWake() {
      if (!wake.running) return;
      wake.suspended = true;
      resetWakeSegment();
      scrollDetector.reset();
      emitWake();
    }

    function resumeWake() {
      if (!wake.running) return;
      wake.suspended = false;
      resetWakeSegment();
      scrollDetector.reset();
      emitWake();
    }

    /* ── voice scrolling controller (browser side) ──────────────────────── */

    const scroll = {
      active: false,
      target: null,
      frame: 0,
      from: 0,
      to: 0,
      startedAt: 0,
      duration: SCROLL_STEP_ANIMATION_MS,
    };

    function elementScrollable(el) {
      if (el === null || el === undefined) return false;
      if (el.isConnected === false) return false;
      const height = typeof el.clientHeight === 'number' ? el.clientHeight : 0;
      if (height <= 0) return false;
      const content = typeof el.scrollHeight === 'number' ? el.scrollHeight : 0;
      if (content <= height + 1) return false;
      try {
        if (typeof window.getComputedStyle === 'function') {
          const style = window.getComputedStyle(el);
          const overflowY = String((style && (style.overflowY || style.overflow)) || '');
          if (overflowY !== '' && !/(auto|scroll|overlay)/i.test(overflowY)) return false;
        }
      } catch (error) {
        /* jsdom / restricted views: fall back to the size check */
      }
      return true;
    }

    /** Prefer the conversation scrollport; otherwise the largest visible scrollable area. */
    function findScrollTarget() {
      try {
        if (typeof document === 'undefined' || document === null || typeof document.querySelectorAll !== 'function') {
          return null;
        }
        const conversation = typeof document.querySelector === 'function'
          ? document.querySelector('[data-conversation-scroll]')
          : null;
        if (conversation !== null && conversation !== undefined && elementScrollable(conversation)) return conversation;
        const all = document.querySelectorAll('*');
        let best = null;
        let bestArea = 0;
        for (let i = 0; i < all.length; i += 1) {
          const el = all[i];
          if (!elementScrollable(el)) continue;
          const area = (el.clientWidth || 0) * (el.clientHeight || 0);
          if (area > bestArea) {
            bestArea = area;
            best = el;
          }
        }
        return best;
      } catch (error) {
        return null;
      }
    }

    function workspaceFocusedNow() {
      try {
        if (typeof document === 'undefined' || document === null) return false;
        if (document.visibilityState !== 'visible') return false;
        return typeof document.hasFocus === 'function' && document.hasFocus() === true;
      } catch (error) {
        return false;
      }
    }

    function isScrollAllowedNow() {
      if (getSettings().voiceScrollEnabled !== true) return false;
      if (activeDictations.size > 0) return false;
      if (wake.running && wake.suspended) return false;
      return workspaceFocusedNow();
    }

    function stopVoiceScroll() {
      if (scroll.frame) {
        try { window.cancelAnimationFrame(scroll.frame); } catch (error) { /* page unloading */ }
        scroll.frame = 0;
      }
      scroll.active = false;
      scroll.target = null;
      scroll.from = 0;
      scroll.to = 0;
      scroll.startedAt = 0;
    }

    /** One recognized 上/下 scrolls one viewport-ratio step (smooth glide, same total distance). */
    function startVoiceScroll(direction) {
      stopVoiceScroll();
      const target = findScrollTarget();
      if (target === null || typeof window.requestAnimationFrame !== 'function') return;
      const viewport = (target.clientHeight || 0) > 0
        ? target.clientHeight
        : (typeof window.innerHeight === 'number' && window.innerHeight > 0 ? window.innerHeight : 600);
      const stepPx = scrollStepPxFor(viewport, getSettings().scrollStepPercent);
      const maxTop = Math.max(0, (target.scrollHeight || 0) - (target.clientHeight || 0));
      const current = typeof target.scrollTop === 'number' ? target.scrollTop : 0;
      const delta = direction === 'up' ? -stepPx : stepPx;
      const to = Math.max(0, Math.min(maxTop, current + delta));
      if (to === current) return;
      scroll.active = true;
      scroll.target = target;
      scroll.from = current;
      scroll.to = to;
      scroll.startedAt = Date.now();
      scroll.duration = SCROLL_STEP_ANIMATION_MS;
      const step = () => {
        scroll.frame = 0;
        if (!scroll.active) return;
        const targetNow = scroll.target;
        if (targetNow === null || targetNow.isConnected === false || !isScrollAllowedNow()) {
          stopVoiceScroll();
          return;
        }
        const elapsed = Date.now() - scroll.startedAt;
        const progress = Math.max(0, Math.min(1, elapsed / scroll.duration));
        const eased = 1 - Math.pow(1 - progress, 3);
        const next = scroll.from + (scroll.to - scroll.from) * eased;
        if (typeof targetNow.scrollTop === 'number') targetNow.scrollTop = next;
        if (progress >= 1) {
          stopVoiceScroll();
          return;
        }
        scroll.frame = window.requestAnimationFrame(step);
      };
      scroll.frame = window.requestAnimationFrame(step);
    }

    /**
     * Drop leading silence before recognizing a scroll probe. The capture keeps a
     * little pre-roll for a quiet consonant, but feeding 0.3–0.5 s of silence in
     * front makes the recognizer misread short 上/下 probes.
     * @param {Float32Array} samples - captured mono PCM.
     * @param {number} sampleRate - samples per second.
     * @returns {Float32Array} the slice starting at the first loud 20 ms frame.
     */
    function trimLeadingSilence(samples, sampleRate) {
      if (samples === null || samples === undefined || samples.length === 0) return samples;
      const sr = sampleRate > 0 ? sampleRate : 16000;
      const frameLen = Math.max(1, Math.round(sr * 0.02));
      const frames = Math.floor(samples.length / frameLen);
      if (frames === 0) return samples;
      const levels = new Float32Array(frames);
      let peakRms = 0;
      for (let f = 0; f < frames; f += 1) {
        let sum = 0;
        const start = f * frameLen;
        for (let i = 0; i < frameLen; i += 1) {
          const v = samples[start + i];
          sum += v * v;
        }
        const r = Math.sqrt(sum / frameLen);
        levels[f] = r;
        if (r > peakRms) peakRms = r;
      }
      const threshold = Math.max(0.0015, peakRms * 0.08);
      let first = -1;
      for (let f = 0; f < frames; f += 1) {
        if (levels[f] > threshold) {
          first = f;
          break;
        }
      }
      if (first <= 0) return samples;
      const startSample = Math.max(0, first * frameLen - Math.round(sr * 0.01));
      return samples.subarray(startSample);
    }

    /** Turn one utterance into a trimmed, padded, level-normalized WAV and recognize it. */
    async function transcribeScrollProbe(samples, sampleRate) {
      const sr = sampleRate > 0 ? sampleRate : 16000;
      const trimmed = trimLeadingSilence(samples, sr);
      const pad = Math.round(sr * SCROLL_PROBE_PAD_MS / 1000);
      const out = new Float32Array(trimmed.length + pad);
      let peak = 0;
      for (let i = 0; i < trimmed.length; i += 1) {
        const abs = trimmed[i] < 0 ? -trimmed[i] : trimmed[i];
        if (abs > peak) peak = abs;
      }
      const gain = peak > 0 ? Math.min(20, 0.5 / peak) : 1;
      for (let i = 0; i < trimmed.length; i += 1) out[i] = trimmed[i] * gain;
      const blob = encodeWav(out, sr);
      const response = await fetch(TRANSCRIBE_ENDPOINT, {
        method: 'POST',
        headers: { 'content-type': 'audio/wav' },
        body: blob,
        signal: AbortSignal.timeout(6000),
      });
      let data = null;
      try {
        data = await response.json();
      } catch (error) {
        data = null;
      }
      if (!response.ok || data === null || data.ok !== true) return '';
      return typeof data.text === 'string' ? data.text : '';
    }

    const scrollDetector = createVoiceScrollDetector({
      now: () => Date.now(),
      transcribe: transcribeScrollProbe,
      onCommand: startVoiceScroll,
      isAllowed: isScrollAllowedNow,
    });

    /* ── presentation helpers ───────────────────────────────────────────── */

    function describeError(error) {
      if (error === null || error === undefined) return '';
      if (typeof error === 'string') return error;
      const name = typeof error.name === 'string' ? error.name : '';
      const message = typeof error.message === 'string' ? error.message : String(error);
      if (name === 'NotAllowedError') return ' (permission denied)';
      if (name === 'NotFoundError') return ' (no microphone found)';
      if (name === 'NotReadableError') return ' (microphone is busy)';
      if (name === 'OverconstrainedError') return ' (this device is gone)';
      return message ? ' (' + message + ')' : '';
    }

    function describeLite(error) {
      if (error === null || error === undefined) return '';
      if (typeof error === 'string') return error;
      const name = typeof error.name === 'string' ? error.name : '';
      const message = typeof error.message === 'string' ? error.message : String(error);
      if (name && message) return name + ': ' + message;
      return message || name;
    }

    function formatSeconds(ms) {
      const total = Math.floor(ms / 1000);
      const minutes = Math.floor(total / 60);
      const seconds = total % 60;
      return minutes + ':' + (seconds < 10 ? '0' + seconds : String(seconds));
    }

    const MIC_ICON = h('svg', { viewBox: '0 0 16 16', width: 16, height: 16, 'aria-hidden': 'true' },
      h('path', {
        d: 'M8 2.1a2.1 2.1 0 0 0-2.1 2.1v3.4a2.1 2.1 0 0 0 4.2 0V4.2A2.1 2.1 0 0 0 8 2.1Z',
        fill: 'none', stroke: 'currentColor', strokeWidth: 1.3,
      }),
      h('path', {
        d: 'M4.3 7.4v.3a3.7 3.7 0 0 0 7.4 0v-.3M8 11.4v2.5M6.2 13.9h3.6',
        fill: 'none', stroke: 'currentColor', strokeWidth: 1.3, strokeLinecap: 'round',
      }));

    /* ── dictation engine (segments cut at pauses, each transcribed as it lands) ── */

/** Silence that ends one dictated segment. */
const DICT_SILENCE_MS = 700;
/** Longest single segment before it is cut anyway. */
const DICT_MAX_SEGMENT_MS = 8000;
/** A segment with no speech at all is recycled after this long. */
const DICT_MUTE_SEGMENT_MS = 15000;

/**
 * One dictation session: a single microphone stream sliced by an energy gate.
 * Every slice with speech is transcribed while the next slice already records,
 * and each transcript is inserted at the caret when it arrives, so a long
 * dictation shows text at each pause instead of only at the end.
 * @param {object} host - component bridges: setPhase, setElapsed, insert, fail, done, suspend, resume.
 * @returns {{start: Function, stop: Function, cancel: Function, dispose: Function, isActive: Function}}
 */
function concatFloat32(parts) {
  let total = 0;
  for (const part of parts) total += part.length;
  const out = new Float32Array(total);
  let offset = 0;
  for (const part of parts) {
    out.set(part, offset);
    offset += part.length;
  }
  return out;
}

/**
 * Encode mono float samples as a 16-bit PCM WAV blob. Sending WAV means the
 * Host never needs ffmpeg for dictation: `asr_server.py` reads any sample rate.
 * @param {Float32Array} samples - mono float samples in [-1, 1].
 * @param {number} sampleRate - samples per second.
 * @returns {Blob} `audio/wav` payload.
 */
function encodeWav(samples, sampleRate) {
  const frames = samples.length;
  const buffer = new ArrayBuffer(44 + frames * 2);
  const view = new DataView(buffer);
  const write = (offset, text) => {
    for (let i = 0; i < text.length; i += 1) view.setUint8(offset + i, text.charCodeAt(i));
  };
  write(0, 'RIFF');
  view.setUint32(4, 36 + frames * 2, true);
  write(8, 'WAVE');
  write(12, 'fmt ');
  view.setUint32(16, 16, true);
  view.setUint16(20, 1, true);
  view.setUint16(22, 1, true);
  view.setUint32(24, sampleRate, true);
  view.setUint32(28, sampleRate * 2, true);
  view.setUint16(32, 2, true);
  view.setUint16(34, 16, true);
  write(36, 'data');
  view.setUint32(40, frames * 2, true);
  let offset = 44;
  for (let i = 0; i < frames; i += 1) {
    let value = samples[i];
    if (value > 1) value = 1;
    else if (value < -1) value = -1;
    view.setInt16(offset, value < 0 ? value * 0x8000 : value * 0x7fff, true);
    offset += 2;
  }
  return new Blob([view], { type: 'audio/wav' });
}

/**
 * Capture mono PCM from a microphone stream without a codec.
 * A zero-gain sink keeps the script processor pulled by the audio graph.
 * @param {MediaStream} stream - microphone stream.
 * @param {(mono: Float32Array) => void} onBlock - called per audio block with mono samples.
 * @returns {{context: AudioContext, sampleRate: number, close: () => void}}
 */
function createPcmCapture(stream, onBlock) {
  const context = new window.AudioContext({ sampleRate: 16000 });
  const source = context.createMediaStreamSource(stream);
  const processor = context.createScriptProcessor(4096, 1, 1);
  processor.onaudioprocess = (event) => {
    const input = event.inputBuffer;
    const channels = input.numberOfChannels;
    const frames = input.length;
    let mono = null;
    if (channels === 1) {
      mono = new Float32Array(frames);
      mono.set(input.getChannelData(0));
    } else {
      mono = new Float32Array(frames);
      for (let c = 0; c < channels; c += 1) {
        const data = input.getChannelData(c);
        const scale = 1 / channels;
        for (let i = 0; i < frames; i += 1) mono[i] += data[i] * scale;
      }
    }
    onBlock(mono);
  };
  const sink = context.createGain();
  sink.gain.value = 0;
  source.connect(processor);
  processor.connect(sink);
  sink.connect(context.destination);
  return {
    context,
    sampleRate: context.sampleRate,
    close() {
      processor.onaudioprocess = null;
      try { processor.disconnect(); } catch (error) { /* already detached */ }
      try { source.disconnect(); } catch (error) { /* already detached */ }
      try { sink.disconnect(); } catch (error) { /* already detached */ }
      void context.close().catch(() => undefined);
    },
  };
}

/**
 * One dictation session: a single microphone stream sliced by an energy gate.
 * Every slice with speech becomes a WAV blob transcribed while the next slice is
 * already being captured, and each transcript is inserted at the caret when it
 * arrives, so a long dictation shows text at each pause instead of only at the end.
 * @param {object} host - component bridges: setPhase, setElapsed, insert, fail, done, suspend, resume.
 * @returns {{start: Function, stop: Function, cancel: Function, dispose: Function, isActive: Function}}
 */
function createDictationApi(host) {
  const state = {
    active: false,
    finished: true,
    cancelled: false,
    stream: null,
    ownsStream: false,
    capture: null,
    sampleRate: 16000,
    noiseFloor: 0.006,
    speechSeen: false,
    speechStartedAt: 0,
    lastLoudAt: 0,
    segSpeech: false,
    segStartedAt: 0,
    startedAt: 0,
    chunks: [],
    blocks: 0,
    pending: 0,
    inserted: 0,
    autoSend: false,
    queue: Promise.resolve(),
  };

  function closeCapture() {
    const capture = state.capture;
    state.capture = null;
    if (capture !== null) capture.close();
  }

  function closeStream() {
    if (state.ownsStream) stopStream(state.stream);
    state.stream = null;
    state.ownsStream = false;
  }

  function finish() {
    if (state.finished) return;
    state.finished = true;
    state.active = false;
    activeDictations.delete(state);
    closeCapture();
    closeStream();
    host.setPhase('idle');
    host.done(state.inserted);
    host.resume();
    if (state.autoSend) {
      state.autoSend = false;
      if (typeof host.autoSend === 'function') host.autoSend();
    }
  }

  function maybeFinish() {
    if (state.finished) return;
    if (!state.active && state.pending === 0) finish();
  }

  async function transcribeSegment(blob) {
    if (state.cancelled || state.finished) return;
    try {
      const response = await fetch(TRANSCRIBE_ENDPOINT, {
        method: 'POST',
        headers: { 'content-type': blob.type || 'application/octet-stream' },
        body: blob,
      });
      let data = null;
      try {
        data = await response.json();
      } catch (error) {
        data = null;
      }
      if (state.cancelled || state.finished) return;
      if (!response.ok || data === null || data.ok !== true) {
        const reason = data !== null && typeof data.error === 'string' ? data.error : 'HTTP ' + response.status;
        host.fail(reason);
        return;
      }
      const text = String(data.text || '').trim();
      if (text === '') return;
      const end = detectEndWord(text, getSettings().endWord);
      if (end.hit) {
        /* The end word stops the recording and queues an automatic send after the
         * remaining segments settle; a sentence-final "over" keeps the text before it. */
        if (end.rest !== '' && host.insert(end.rest)) state.inserted += 1;
        state.autoSend = true;
        stop();
        return;
      }
      if (host.insert(text)) state.inserted += 1;
    } catch (error) {
      if (!state.cancelled && !state.finished) host.fail(describeError(error));
    }
  }

  function enqueue(blob) {
    state.pending += 1;
    const run = async () => {
      try {
        await transcribeSegment(blob);
      } finally {
        state.pending -= 1;
        maybeFinish();
      }
    };
    state.queue = state.queue.then(run, run);
  }

  /** Hand the current slice to the transcriber and start a fresh one immediately. */
  function cut(discard) {
    const parts = state.chunks;
    const hadSpeech = state.segSpeech && !discard;
    state.chunks = [];
    state.segSpeech = false;
    state.speechSeen = false;
    state.speechStartedAt = 0;
    state.lastLoudAt = 0;
    state.segStartedAt = Date.now();
    if (!hadSpeech || parts.length === 0) return;
    const samples = concatFloat32(parts);
    if (samples.length < state.sampleRate * 0.2) return;
    enqueue(encodeWav(samples, state.sampleRate));
  }

  /** Energy gate over one captured block; slices at pauses and at the segment cap. */
  function block(mono) {
    if (!state.active || mono.length === 0) return;
    state.chunks.push(mono);
    state.blocks += 1;
    if (state.blocks % 10 === 0) host.setElapsed(Date.now() - state.startedAt);
    if (Date.now() - state.startedAt > MAX_RECORD_MS) {
      stop();
      return;
    }
    let sum = 0;
    for (let i = 0; i < mono.length; i += 1) sum += mono[i] * mono[i];
    const rms = Math.sqrt(sum / mono.length);
    const threshold = Math.max(WAKE_THRESHOLD_MIN, Math.min(WAKE_THRESHOLD_MAX, state.noiseFloor * 3));
    const now = Date.now();
    if (rms > threshold) {
      state.lastLoudAt = now;
      if (!state.speechSeen) {
        state.speechSeen = true;
        state.speechStartedAt = now;
      }
      state.segSpeech = true;
      return;
    }
    if (rms < threshold * 1.5) state.noiseFloor = state.noiseFloor * 0.98 + rms * 0.02;
    if (state.speechSeen && now - state.lastLoudAt > DICT_SILENCE_MS) {
      cut(false);
      return;
    }
    if (state.speechSeen && now - state.speechStartedAt > DICT_MAX_SEGMENT_MS) {
      cut(false);
      return;
    }
    if (!state.speechSeen && now - state.segStartedAt > DICT_MUTE_SEGMENT_MS) cut(true);
  }

  function stop() {
    if (!state.active) return;
    state.active = false;
    activeDictations.delete(state);
    host.setPhase('transcribing');
    cut(false);
    maybeFinish();
  }

  function cancel() {
    if (state.finished) return;
    state.cancelled = true;
    state.active = false;
    activeDictations.delete(state);
    state.chunks = [];
    state.pending = 0;
    state.autoSend = false;
    finish();
  }

  return {
    start(stream, ownsStream) {
      if (state.active || !state.finished) return false;
      let capture = null;
      try {
        capture = createPcmCapture(stream, block);
      } catch (error) {
        host.fail(describeError(error));
        return false;
      }
      state.finished = false;
      state.active = true;
      activeDictations.add(state);
      state.cancelled = false;
      state.stream = stream;
      state.ownsStream = ownsStream;
      state.capture = capture;
      state.sampleRate = capture.sampleRate || 16000;
      state.startedAt = Date.now();
      state.segStartedAt = Date.now();
      state.noiseFloor = 0.006;
      state.chunks = [];
      state.blocks = 0;
      state.pending = 0;
      state.inserted = 0;
      state.autoSend = false;
      state.speechSeen = false;
      state.segSpeech = false;
      state.queue = Promise.resolve();
      host.suspend();
      host.setPhase('recording');
      host.setElapsed(0);
      return true;
    },
    stop,
    cancel,
    dispose() {
      cancel();
      activeDictations.delete(state);
      state.finished = true;
    },
    isActive() {
      return state.active;
    },
  };
}

/* ── mic button ─────────────────────────────────────────────────────── */

    function MicButton(props) {
      const inputActions = props.inputActions;
      const t = props.t;
      /* Injected per session by the slot registry: the host resolves this session's
       * model so API polish follows the conversation's model, not the deployment default. */
      const sessionId = typeof props.sessionId === 'string' ? props.sessionId : '';
      const voice = useVoiceSettings();
      const wakeState = useWakeState();
      const draft = typeof props.useInput === 'function' ? props.useInput((state) => state.draft) : '';
      const draftRef = React.useRef('');
      draftRef.current = typeof draft === 'string' ? draft : '';

      const [phase, setPhase] = React.useState('idle');
      const [elapsed, setElapsed] = React.useState(0);
      const [tip, setTip] = React.useState(null);

      const live = React.useRef({
        phase: 'idle',
        tipTimer: 0,
        starting: false,
        disposed: false,
      });
      /* Identity of this mounted mic in the shared wake-stream roster. */
      const watcherToken = React.useRef({});

      const setUiPhase = React.useCallback((next) => {
        live.current.phase = next;
        setPhase(next);
      }, []);

      const showTip = React.useCallback((text, timeout) => {
        setTip(text);
        if (live.current.tipTimer) window.clearTimeout(live.current.tipTimer);
        live.current.tipTimer = window.setTimeout(() => {
          live.current.tipTimer = 0;
          setTip(null);
        }, timeout || TIP_MS);
      }, []);

      /* Wake diagnostics (e.g. the acknowledgement stayed silent) surface in the composer. */
      React.useEffect(() => {
        if (wakeState.notice) showTip(wakeState.notice, 8000);
      }, [wakeState.notice, showTip]);

      const insertTranscript = React.useCallback((text, span) => {
        if (!inputActions) {
          showTip(t('noComposer'));
          return false;
        }
        if (span && typeof inputActions.insertText === 'function') {
          try {
            if (inputActions.insertText(text, span)) return true;
          } catch (error) {
            /* the revision guard refused; fall back to appending */
          }
        }
        if (typeof inputActions.setDraft === 'function') {
          const current = draftRef.current;
          const needsSpace = current !== '' && /[A-Za-z0-9.,!?;:]$/.test(current);
          inputActions.setDraft(current + (needsSpace ? ' ' : '') + text);
          return true;
        }
        showTip(t('noComposer'));
        return false;
      }, [inputActions, showTip, t]);

      /* Engine callbacks read these refs so the engine keeps one stable identity. */
      const insertRef = React.useRef(null);
      const tipRef = React.useRef(showTip);
      const tRef = React.useRef(t);
      insertRef.current = (text) => {
        const span = inputActions && typeof inputActions.captureInsertion === 'function'
          ? inputActions.captureInsertion()
          : null;
        return insertTranscript(text, span);
      };
      tipRef.current = showTip;
      tRef.current = t;

      /**
       * Automatic send after the end word: polish the draft (local model or API),
       * replace the draft with the result, then submit. A failed polish falls back
       * to the original text so the message always goes out.
       */
      const autoSendRef = React.useRef(null);
      autoSendRef.current = async () => {
        if (!inputActions) {
          showTip(t('noComposer'));
          return;
        }
        const original = String(draftRef.current || '').trim();
        if (original === '') {
          showTip(t('polishEmpty'));
          return;
        }
        const mode = getSettings().polishMode || 'off';
        const accel = getSettings().polishAccel === 'cpu' ? 'cpu' : 'gpu';
        let text = original;
        let failed = false;
        if (mode !== 'off') {
          setUiPhase('polishing');
          showTip(t('polishing'), POLISH_WAIT_MS + 2000);
          try {
            const response = await fetch(POLISH_ENDPOINT, {
              method: 'POST',
              headers: { 'content-type': 'application/json' },
              body: JSON.stringify({ text: original, mode: mode, accel: accel, session: sessionId, log: getSettings().polishLog === true }),
              signal: AbortSignal.timeout(POLISH_WAIT_MS),
            });
            const data = await response.json().catch(() => null);
            if (response.ok && data !== null && data.ok === true
              && typeof data.text === 'string' && data.text.trim() !== '') {
              text = data.text.trim();
            } else {
              failed = true;
            }
          } catch (error) {
            failed = true;
          }
        }
        try {
          if (typeof inputActions.setDraft === 'function') inputActions.setDraft(text);
          else throw new Error('no setDraft');
        } catch (error) {
          showTip(t('noComposer'));
          setUiPhase('idle');
          return;
        }
        if (failed) showTip(t('polishFailed'), 6000);
        if (typeof inputActions.submit === 'function') {
          try {
            /* Let the draft store settle before the submit reads it. */
            await new Promise((resolve) => setTimeout(resolve, 30));
            inputActions.submit();
            showTip(t('sent'));
          } catch (error) {
            showTip(t('sendFallback'), 6000);
          }
        } else {
          showTip(t('sendFallback'), 6000);
        }
        setUiPhase('idle');
      };

      const dictApi = React.useRef(null);
      if (dictApi.current === null) {
        dictApi.current = createDictationApi({
          setPhase: (next) => {
            live.current.phase = next;
            setPhase(next);
          },
          setElapsed: (ms) => setElapsed(ms),
          insert: (text) => insertRef.current(text),
          fail: (reason) => tipRef.current(tRef.current('failed') + '：' + reason),
          done: (count) => {
            if (count > 0) tipRef.current(tRef.current('inserted'));
          },
          suspend: () => suspendWake(),
          resume: () => resumeWake(),
          autoSend: () => { void autoSendRef.current(); },
        });
      }

      const startRecording = React.useCallback(async (mode, overrideStream) => {
        if (live.current.phase !== 'idle' || live.current.starting) return;
        live.current.starting = true;
        /* Warm the local polish model while the user speaks: the 3–7 s load then does
         * not land on top of the send. */
        if (getSettings().polishMode === 'local') {
          void fetch(WARM_ENDPOINT, {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify({ accel: getSettings().polishAccel === 'cpu' ? 'cpu' : 'gpu' }),
          }).catch(() => null);
        }
        if (!navigator.mediaDevices || typeof navigator.mediaDevices.getUserMedia !== 'function'
          || !window.AudioContext) {
          live.current.starting = false;
          showTip(t('unsupported'));
          return;
        }
        let stream = overrideStream || null;
        let ownsStream = false;
        if (stream === null && wake.running && wake.stream !== null) {
          /* Reuse the always-on capture when both settings name the same device. */
          const wakeDeviceId = voice.wakeFollowRecord ? voice.recordDeviceId : voice.wakeDeviceId;
          if (wakeDeviceId === voice.recordDeviceId) {
            stream = wake.stream;
            ownsStream = false;
          }
        }
        if (stream === null) {
          try {
            stream = await openRecordingStream(voice.recordDeviceId);
            ownsStream = true;
          } catch (error) {
            live.current.starting = false;
            showTip(t('denied') + describeError(error));
            return;
          }
        }
        if (live.current.disposed || live.current.phase !== 'idle') {
          live.current.starting = false;
          if (ownsStream) stopStream(stream);
          return;
        }
        const started = dictApi.current.start(stream, ownsStream);
        if (!started && ownsStream) stopStream(stream);
        live.current.starting = false;
      }, [showTip, t, voice.recordDeviceId, voice.wakeDeviceId, voice.wakeFollowRecord]);

      const stopRecording = React.useCallback(() => {
        if (live.current.phase !== 'recording') return;
        dictApi.current.stop();
      }, []);

      const cancelRecording = React.useCallback(() => {
        dictApi.current.cancel();
      }, []);

      const toggle = React.useCallback(() => {
        if (live.current.phase === 'recording') stopRecording();
        else if (live.current.phase === 'idle') void startRecording('toggle');
      }, [startRecording, stopRecording]);

      /* Wake listening belongs to this session's composer: start/stop with the settings. */
      React.useEffect(() => {
        if (sessionId !== '') currentSessionId = sessionId;
        const token = watcherToken.current;
        const handler = () => {
          if (live.current.phase !== 'idle') {
            resumeWake();
            return;
          }
          const stream = wake.stream;
          if (stream === null) {
            resumeWake();
            return;
          }
          setTip(t('waking'));
          void startRecording('toggle', stream);
        };
        wakeHandlers.push(handler);
        publishWakeHandler();
        if (voice.wakeEnabled) wakeWatchers.add(token);
        else wakeWatchers.delete(token);
        syncWakeStream();
        /* A wake from another app asked for a new conversation: the freshly mounted mic starts recording. */
        if (pendingWakeRecord !== null && sessionId !== '' && sessionId !== pendingWakeRecord.fromSessionId) {
          clearPendingWakeRecord();
          window.setTimeout(() => {
            if (live.current.disposed) resumeWake();
            else handler();
          }, 0);
        }
        return () => {
          const at = wakeHandlers.indexOf(handler);
          if (at >= 0) wakeHandlers.splice(at, 1);
          publishWakeHandler();
          /* Another mic (the question panel) or a remount after a session switch may still want the stream. */
          if (wakeWatchers.delete(token) && wakeWatchers.size === 0) scheduleStopWake();
        };
      }, [startRecording, t, voice.wakeDeviceId, voice.wakeEnabled, voice.wakeFollowRecord, sessionId]);

      /* Escape discards the current dictation; the toggle itself is a real DSH shortcut. */
      React.useEffect(() => {
        const onKeyDown = (event) => {
          if (event.defaultPrevented || event.isComposing) return;
          if (event.key !== 'Escape' || live.current.phase !== 'recording') return;
          event.preventDefault();
          cancelRecording();
        };
        window.addEventListener('keydown', onKeyDown, true);
        return () => window.removeEventListener('keydown', onKeyDown, true);
      }, [cancelRecording]);

      /* Publish the toggle for the DSH shortcut registry: it appears in
       * Settings → Keyboard shortcuts and can be rebound there. */
      React.useEffect(() => {
        voiceToggle.current = toggle;
        return () => {
          /* The question-panel mic may have published its own toggle already. */
          if (voiceToggle.current === toggle) voiceToggle.current = null;
        };
      }, [toggle]);

      /* Unmounting (session switch, page unload) must release the microphone. */
      React.useEffect(() => () => {
        live.current.disposed = true;
        if (live.current.tipTimer) window.clearTimeout(live.current.tipTimer);
        dictApi.current.cancel();
      }, []);

      const gesture = React.useRef({ lastTapAt: 0, holdTimer: 0, consumed: false });

      const clearHold = () => {
        if (gesture.current.holdTimer) {
          window.clearTimeout(gesture.current.holdTimer);
          gesture.current.holdTimer = 0;
        }
      };

      const onPointerDown = (event) => {
        if (event.button !== 0) return;
        /* Keep the editor's caret and focus where they were. */
        event.preventDefault();
        if (live.current.phase === 'recording') {
          gesture.current.consumed = true;
          stopRecording();
          return;
        }
        if (live.current.phase !== 'idle') return;
        gesture.current.consumed = false;
        if (gesture.current.holdTimer) return;
        gesture.current.holdTimer = window.setTimeout(() => {
          gesture.current.holdTimer = 0;
          if (live.current.phase === 'idle') void startRecording('hold');
        }, HOLD_MS);
      };

      const onPointerUp = () => {
        clearHold();
        if (gesture.current.consumed) {
          gesture.current.consumed = false;
          return;
        }
        if (live.current.phase === 'recording') {
          stopRecording();
          return;
        }
        if (live.current.phase !== 'idle') return;
        const now = Date.now();
        if (gesture.current.lastTapAt !== 0 && now - gesture.current.lastTapAt <= DOUBLE_CLICK_MS) {
          gesture.current.lastTapAt = 0;
          void startRecording('toggle');
          return;
        }
        gesture.current.lastTapAt = now;
      };

      const onPointerLeave = () => {
        clearHold();
        if (live.current.phase === 'recording' && live.current.mode === 'hold') stopRecording();
      };

      const onPointerCancel = () => {
        clearHold();
        if (live.current.phase === 'recording' && live.current.mode === 'hold') stopRecording();
      };

      const recording = phase === 'recording';
      const busy = phase === 'transcribing' || phase === 'polishing';
      const listening = (voice.wakeEnabled || voice.voiceScrollEnabled === true)
        && wakeState.running && !wakeState.suspended;
      const label = recording ? t('stop')
        : phase === 'polishing' ? t('polishing')
          : busy ? t('transcribing') : t('start');
      const title = recording
        ? t('hintRecording')
        : voice.wakeEnabled ? t('wakeHint').replace('{word}', voice.wakeWord)
          : voice.voiceScrollEnabled === true ? t('scrollHint') : t('hintIdle');

      return h('span', { className: 'dsvi-wrap' },
        h('button', {
          type: 'button',
          className: 'dsvi-btn' + (recording ? ' dsvi-btn-recording' : ''),
          'aria-label': label,
          'aria-pressed': recording,
          title: title,
          disabled: busy,
          onPointerDown: onPointerDown,
          onPointerUp: onPointerUp,
          onPointerLeave: onPointerLeave,
          onPointerCancel: onPointerCancel,
          onContextMenu: (event) => event.preventDefault(),
        },
        recording ? h('span', { className: 'dsvi-dot' }) : MIC_ICON,
        recording ? h('span', { className: 'dsvi-time' }, formatSeconds(elapsed)) : null,
        busy ? h('span', { className: 'dsvi-spin' }) : null,
        !recording && !busy && listening ? h('span', { className: 'dsvi-wake' }) : null),
        tip === null ? null : h('span', { className: 'dsvi-tip', role: 'status' }, tip));
    }

    /* ── answering a question card by voice ─────────────────────────────── */

    /**
     * `ask_user_question` takes over the composer seat, which unmounts the
     * composer mic. This layer docks one more MicButton above the question card
     * and routes each transcript into the card: an ordinal ("第二个") or an
     * option label selects, anything else becomes the custom answer, and the
     * submit/skip/navigation words drive the footer. Clicking the card's own
     * controls keeps its draft store authoritative, so the panel, the countdown
     * and the submit path stay exactly what the core plugin renders
     * when the option card takes the composer seat.
     */
    const QUESTION_CARD_SELECTOR = '[data-question-key],[data-plan-review-key]';
    /** Gap between two programmatic option clicks: the panel re-renders in between. */
    const PICK_GAP_MS = 60;

    const CN_DIGITS = { 零: 0, 〇: 0, 一: 1, 二: 2, 两: 2, 三: 3, 四: 4, 五: 5, 六: 6, 七: 7, 八: 8, 九: 9, 十: 10 };
    /** Spoken lead-ins and trailing particles around a pick ("那就选第二个吧"). */
    const PICK_LEAD = /^(?:请|帮我|那就|那么就|那么|我就|我要|我|要|想要|就|选择|选|挑|用|拿|点|按)+/;
    const PICK_TAIL = /(?:吧|呢|啊|呀|哦|嘛|了|就行|就可以|好不好|好啦)+$/;
    const PICK_UNIT = /(?:个|项|条|号|题|选项|方案|路)+$/;

    /**
     * Normalize a transcript or a label for matching: full-width forms folded,
     * lower case, punctuation and whitespace dropped.
     * @param text - transcript or label.
     * @returns comparable text.
     */
    function normalizeSpeech(text) {
      return String(text ?? '').normalize('NFKC').toLowerCase().replace(/[\s\p{P}\p{S}]/gu, '');
    }

    /**
     * Drop the spoken lead-ins and particles that never carry meaning here.
     * @param text - transcript.
     * @returns comparable text without the filler edges.
     */
    function stripSpeechFillers(text) {
      return normalizeSpeech(text).replace(PICK_LEAD, '').replace(PICK_TAIL, '');
    }

    /**
     * Read one spoken ordinal: "第二个", "第 2 个", "选二", "二" or "2".
     * @param raw - one pick fragment of the transcript.
     * @returns the 1-based ordinal, or null when the fragment is not one.
     */
    function parseOrdinal(raw) {
      const text = stripSpeechFillers(raw).replace(/^第/, '').replace(PICK_UNIT, '').replace(/^第/, '');
      if (/^[0-9]{1,2}$/.test(text)) return Number(text);
      if (text.length === 1 && Object.prototype.hasOwnProperty.call(CN_DIGITS, text)) return CN_DIGITS[text];
      return null;
    }

    /**
     * Read a whole transcript as one or more option picks ("第一个和第三个").
     * @param utterance - transcript.
     * @param optionCount - options currently shown.
     * @returns 0-based indexes, or null when the transcript is not a pick.
     */
    function parseSelection(utterance, optionCount) {
      if (!Number.isInteger(optionCount) || optionCount <= 0) return null;
      const parts = normalizeSpeech(utterance)
        .split(/(?:或者|还是|以及|还有|和|跟|与|及|、)/)
        .filter((part) => part !== '');
      if (parts.length === 0 || parts.length > optionCount) return null;
      const picked = [];
      for (const part of parts) {
        const ordinal = parseOrdinal(part);
        if (ordinal === null || ordinal < 1 || ordinal > optionCount) return null;
        if (!picked.includes(ordinal - 1)) picked.push(ordinal - 1);
      }
      return picked;
    }

    /** Footer words that are not an answer: send, skip, and paging. */
    const VOICE_COMMANDS = [
      ['submit', /^(?:提交|提交答案|交卷|确定|确认|发送|就这样|就这个|好了|好|可以了|没问题|ok|okay|yes|send|submit)$/],
      ['skip', /^(?:跳过|跳过这个|跳过这题|跳过这道|skip)$/],
      ['prev', /^(?:上一题|上一个|上一条|往回|往前|back|previous)$/],
      ['next', /^(?:下一题|下一个|下一条|next)$/],
    ];

    /**
     * Read a footer command out of a transcript.
     * @param utterance - transcript.
     * @returns command name, or null.
     */
    function readCommand(utterance) {
      const raw = normalizeSpeech(utterance);
      const soft = stripSpeechFillers(utterance);
      for (const [name, pattern] of VOICE_COMMANDS) {
        if (pattern.test(raw) || pattern.test(soft)) return name;
      }
      return null;
    }

    /**
     * Score every option label against a transcript.
     * @param utterance - transcript.
     * @param labels - option labels as the card shows them.
     * @returns matches sorted best first.
     */
    function matchOptionLabels(utterance, labels) {
      const raw = normalizeSpeech(utterance);
      const soft = stripSpeechFillers(utterance);
      const hits = [];
      labels.forEach((label, index) => {
        const normalized = normalizeSpeech(label);
        if (normalized === '') return;
        if (raw === normalized || soft === normalized) {
          hits.push({ index, score: 1000 + normalized.length });
          return;
        }
        if (normalized.length >= 2 && raw.includes(normalized)) {
          hits.push({ index, score: 400 + normalized.length });
          return;
        }
        if (normalized.length >= 2 && raw.length >= 2 && normalized.includes(raw)) {
          hits.push({ index, score: 300 + raw.length });
        }
      });
      hits.sort((left, right) => right.score - left.score);
      return hits;
    }

    /**
     * The question card currently in the composer seat.
     * @returns the card element, or null when no question is open.
     */
    function readQuestionCard() {
      const cards = document.querySelectorAll(QUESTION_CARD_SELECTOR);
      for (const card of cards) {
        if (!card.isConnected) continue;
        /* a card kept mounted in a hidden pane is not the one to answer */
        if (typeof card.checkVisibility === 'function' && !card.checkVisibility()) continue;
        return card;
      }
      return null;
    }

    /**
     * @param card - question card element.
     * @returns the panel's request key.
     */
    function cardKeyOf(card) {
      return card.getAttribute('data-question-key') ?? card.getAttribute('data-plan-review-key') ?? '';
    }

    /**
     * Session from a card key (`question:<sessionId>:<callId>`); empty when the
     * request carried no tool call. Only used so API polish follows the
     * conversation's model.
     * @param key - card key.
     * @returns session id or ''.
     */
    function sessionIdOfKey(key) {
      const parts = String(key).split(':');
      return parts.length >= 3 && parts[0] === 'question' ? parts[1] : '';
    }

    /**
     * The visible card inside the frame: the frame spans the whole composer
     * width, so anchoring to it would put the mic at the window edge instead of
     * next to the question.
     * @param card - question card frame element.
     * @returns the card's section, or the frame when it has none.
     */
    function panelOf(card) {
      const section = card.querySelector('section');
      return section === null ? card : section;
    }

    /**
     * @param card - question card element.
     * @returns option buttons with their display label and checked state.
     */
    function optionEntries(card) {
      return Array.from(card.querySelectorAll('button[role="radio"],button[role="checkbox"]')).map((el) => ({
        el,
        label: (el.getAttribute('aria-label') ?? el.textContent ?? '').trim(),
        checked: el.getAttribute('aria-checked') === 'true',
      }));
    }

    /**
     * Split the card's footer into its pager and its action buttons.
     * @param card - question card element.
     * @returns both groups, or null for a card without a footer.
     */
    function footerParts(card) {
      const footer = card.querySelector('footer');
      if (footer === null) return null;
      const actionsBox = footer.lastElementChild;
      const pagerBox = footer.firstElementChild;
      const buttonsIn = (box) => (box === null ? [] : Array.from(box.querySelectorAll('button')));
      return {
        pager: pagerBox === null || pagerBox === actionsBox ? [] : buttonsIn(pagerBox),
        actions: buttonsIn(actionsBox),
      };
    }

    /**
     * @param el - element to activate.
     * @returns whether the click was delivered (disabled controls are skipped).
     */
    function clickElement(el) {
      if (!el || el.disabled) return false;
      el.click();
      return true;
    }

    /**
     * Write a textarea's value the way React's controlled onChange expects it.
     * @param el - the answer field.
     * @param value - new value.
     */
    function setTextareaValue(el, value) {
      const descriptor = Object.getOwnPropertyDescriptor(Object.getPrototypeOf(el), 'value');
      if (descriptor && typeof descriptor.set === 'function') descriptor.set.call(el, value);
      else el.value = value;
      el.dispatchEvent(new Event('input', { bubbles: true }));
    }

    /**
     * Fill `{name}` holes in a localized line.
     * @param t - locale lookup.
     * @param key - locale key.
     * @param vars - values by hole name.
     * @returns the line to display.
     */
    function formatSpeechMessage(t, key, vars) {
      let line = t(key);
      if (vars === undefined) return line;
      for (const name of Object.keys(vars)) {
        line = line.split('{' + name + '}').join(String(vars[name]));
      }
      return line;
    }

    /**
     * Route one transcript to the open question card.
     * @param t - locale lookup for the tip text.
     * @returns the router: `answer` maps a transcript to a locale key and holes.
     */
    function createQuestionAnswerer(t) {
      const result = (localeKey, vars) => ({ localeKey, vars });

      function clickPicks(entries, indexes) {
        const queue = indexes.slice();
        const first = queue.shift();
        if (first === undefined || !clickElement(entries[first].el)) return result('qNoAnswer');
        if (queue.length > 0) {
          /* One click per task: the panel derives its draft from the last
           * render, so a second synchronous click starts from the pre-click
           * state and overwrites the first. */
          const cardAtStart = readQuestionCard();
          const key = cardAtStart === null ? '' : cardKeyOf(cardAtStart);
          const step = () => {
            const next = queue.shift();
            if (next === undefined) return;
            const card = readQuestionCard();
            if (card === null || cardKeyOf(card) !== key) return;
            /* The card re-renders between picks; the stored node may be gone. */
            let entry = entries[next];
            if (entry === undefined || !entry.el.isConnected) {
              const label = entry === undefined ? '' : normalizeSpeech(entry.label);
              entry = optionEntries(card).find((item) => normalizeSpeech(item.label) === label);
            }
            if (entry !== undefined && clickElement(entry.el)) window.setTimeout(step, PICK_GAP_MS);
          };
          window.setTimeout(step, PICK_GAP_MS);
        }
        const label = indexes.map((index) => entries[index].label).join('、');
        return indexes.length > 1 ? result('qChecked', { label }) : result('qSelected', { label });
      }

      function appendAnswer(text) {
        const card = readQuestionCard();
        const field = card === null ? null : card.querySelector('textarea');
        if (field === null || field.disabled) return false;
        const current = field.value;
        const spaced = current !== '' && /[A-Za-z0-9]$/.test(current) && /^[A-Za-z0-9]/.test(text);
        setTextareaValue(field, current + (spaced ? ' ' : '') + text);
        return true;
      }

      function runCommand(card, command) {
        const parts = footerParts(card);
        if (command === 'submit') {
          const submit = parts === null ? undefined : parts.actions[parts.actions.length - 1];
          if (submit === undefined || !clickElement(submit)) return result('qNoSubmit');
          return /下一|next/i.test(submit.textContent ?? '') ? result('qNext') : result('qSubmitted');
        }
        if (command === 'skip') {
          const skip = parts === null ? undefined : parts.actions[0];
          return clickElement(skip) ? result('qSkipped') : result('qNoSubmit');
        }
        const button = parts === null ? undefined : parts.pager[command === 'prev' ? 0 : 1];
        if (!clickElement(button)) return result('qNavEdge');
        return command === 'prev' ? result('qPrev') : result('qNav');
      }

      function answerQuestion(card, text) {
        const entries = optionEntries(card);
        const labels = entries.map((entry) => entry.label);
        const multi = entries.length > 0 && entries[0].el.getAttribute('role') === 'checkbox';
        const field = card.querySelector('textarea');
        const parts = footerParts(card);
        /* A collapsed card renders only its header strip: nothing to answer yet. */
        if (entries.length === 0 && field === null && parts === null) return result('qExpand');
        const locked = entries.length > 0
          ? entries.every((entry) => entry.el.disabled)
          : field === null || field.disabled;
        if (locked) return result('qLocked');

        const normalized = normalizeSpeech(text);
        const soft = stripSpeechFillers(text);
        const exact = labels.findIndex((label) => {
          const candidate = normalizeSpeech(label);
          return candidate !== '' && (candidate === normalized || candidate === soft);
        });
        if (exact >= 0) return clickPicks(entries, [exact]);

        const command = readCommand(text);
        if (command !== null) return runCommand(card, command);

        const picked = parseSelection(text, entries.length);
        /* One pick for a single-select question: a second click would land on
         * the question the card already advanced to. */
        if (picked !== null) return clickPicks(entries, multi ? picked : picked.slice(0, 1));

        const hits = matchOptionLabels(text, labels);
        if (hits.length > 0) {
          const best = hits[0];
          /* One sentence naming two options ("甲还是乙") does not say which one
           * is the choice, so it becomes text instead of a guess. */
          const rival = hits.some((hit) => hit.index !== best.index && best.score - hit.score < 50);
          if (!multi && rival && best.score < 900) {
            if (appendAnswer(text)) return result('qFilled', { text: text.trim().slice(0, 24) });
            return result('qNoAnswer');
          }
          return clickPicks(entries, multi ? hits.map((hit) => hit.index) : [best.index]);
        }

        if (appendAnswer(text)) return result('qFilled', { text: text.trim().slice(0, 24) });
        return result('qNoAnswer');
      }

      function answerPlan(card, text) {
        const buttons = Array.from(card.querySelectorAll('footer button'));
        if (buttons.length === 0) return result('qNoSubmit');
        const discuss = buttons[0];
        const approve = buttons[buttons.length - 1];
        const raw = normalizeSpeech(text);
        const soft = stripSpeechFillers(text);
        const approveWords = /^(?:同意|同意执行|批准|通过|可以|行|approve|yes|ok|okay)$/;
        const discussWords = /^(?:要求修改|修改|讨论|退回|不同意|拒绝|不行|decline|reject|no)$/;
        const approveText = normalizeSpeech(approve.textContent ?? '');
        const discussText = normalizeSpeech(discuss.textContent ?? '');
        const wantsApprove = approveWords.test(raw) || approveWords.test(soft)
          || (raw.length >= 2 && approveText.includes(raw));
        const wantsDiscuss = discussWords.test(raw) || discussWords.test(soft)
          || (raw.length >= 2 && discussText.includes(raw));
        if (wantsApprove && !wantsDiscuss) return clickElement(approve) ? result('qPlanApprove') : result('qNoSubmit');
        if (wantsDiscuss && !wantsApprove) return clickElement(discuss) ? result('qPlanDiscuss') : result('qNoSubmit');
        return result('qPlanHint');
      }

      return {
        /**
         * @param text - one transcript segment.
         * @returns locale key and holes for the tip shown afterwards.
         */
        answer(text) {
          const card = readQuestionCard();
          if (card === null) return result('qNoCard');
          if (card.hasAttribute('data-plan-review-key')) return answerPlan(card, text);
          return answerQuestion(card, text);
        },
      };
    }

    /**
     * Draft mirror read by MicButton's auto-send path: the custom answer text, or
     * the last utterance when the answer was a pick, so a sentence-final end word
     * still submits instead of reporting an empty draft.
     * @returns store with a selector hook shaped like the composer's `useInput`.
     */
    function createDraftMirror() {
      let text = '';
      let snapshot = { draft: '' };
      const listeners = new Set();
      const subscribe = (listener) => {
        listeners.add(listener);
        return () => { listeners.delete(listener); };
      };
      const read = () => snapshot;
      const write = (next) => {
        if (next === text) return;
        text = next;
        snapshot = { draft: text };
        for (const listener of Array.from(listeners)) listener();
      };
      function useInput(selector) {
        const state = React.useSyncExternalStore(subscribe, read, read);
        return typeof selector === 'function' ? selector(state) : state;
      }
      return { write, useInput, reset: () => { write(''); } };
    }

    /**
     * Synthetic composer actions handed to the second MicButton: a transcript
     * becomes a card answer instead of composer text.
     * @param deps - locale lookup, draft mirror, flush and countdown freeze.
     * @returns the input actions the composer slot would have provided.
     */
    function createQuestionActions(deps) {
      const answerer = createQuestionAnswerer(deps.t);
      let message = '';
      return {
        /** Tip text for the last handled utterance. */
        lastMessage() { return message; },
        /** Kept so MicButton takes its insert path instead of the draft fallback. */
        captureInsertion() { return { voice: true }; },
        insertText(text) {
          const outcome = answerer.answer(text);
          message = formatSpeechMessage(deps.t, outcome.localeKey, outcome.vars);
          deps.engage();
          const card = readQuestionCard();
          const field = card === null ? null : card.querySelector('textarea');
          const filled = outcome.localeKey === 'qFilled' && field !== null ? field.value : '';
          deps.draft.write(filled !== '' ? filled : String(text).trim() || message);
          /* Best effort: MicButton's auto-send reads the draft through the last
           * render, and this flush gets it there before the send runs. */
          if (typeof deps.flush === 'function') {
            try {
              deps.flush();
            } catch (error) {
              /* React refuses a nested flush; the next render lands anyway */
            }
          }
          return true;
        },
        setDraft(text) {
          const card = readQuestionCard();
          const field = card === null ? null : card.querySelector('textarea');
          if (field === null || field.disabled) return;
          const picked = optionEntries(card).some((entry) => entry.checked);
          /* An option stands and the custom field is empty: polish must not replace it. */
          if (picked && field.value.trim() === '') return;
          setTextareaValue(field, String(text));
          deps.draft.write(String(text));
        },
        submit() {
          const card = readQuestionCard();
          if (card === null) return;
          if (card.hasAttribute('data-plan-review-key')) {
            const buttons = Array.from(card.querySelectorAll('footer button'));
            if (buttons.length > 0) clickElement(buttons[buttons.length - 1]);
            return;
          }
          const parts = footerParts(card);
          if (parts !== null && parts.actions.length > 0) clickElement(parts.actions[parts.actions.length - 1]);
        },
      };
    }

    /**
     * The mic docked above a question card. A status pill mirrors the button's
     * own state classes, so "is it recording?" is answerable without staring at
     * a small icon.
     * @param props - actions, locale override, draft hook and session id.
     * @returns the mic with its state label.
     */
    function QuestionMic(props) {
      const dock = React.useRef(null);
      const [phase, setPhase] = React.useState('idle');
      /* The hint pill shows once per card so the dock is noticed at all. */
      const [hinting, setHinting] = React.useState(true);
      React.useEffect(() => {
        const timer = window.setTimeout(() => { setHinting(false); }, 6000);
        return () => window.clearTimeout(timer);
      }, []);
      React.useEffect(() => {
        const node = dock.current;
        if (node === null) return undefined;
        const read = () => {
          const button = node.querySelector('button.dsvi-btn');
          if (button === null) {
            setPhase('idle');
            return;
          }
          if (button.classList.contains('dsvi-btn-recording')) setPhase('recording');
          else if (button.querySelector('.dsvi-spin') !== null) setPhase('busy');
          else setPhase('idle');
        };
        read();
        const observer = new MutationObserver(read);
        observer.observe(node, { attributes: true, attributeFilter: ['class'], childList: true, subtree: true });
        return () => observer.disconnect();
      }, []);
      const label = phase === 'recording'
        ? props.t('qListening')
        : phase === 'busy' ? props.t('qTranscribing') : hinting ? props.t('qHintShort') : '';
      const tone = phase === 'recording'
        ? ' dsvi-qstate-rec'
        : phase === 'idle' ? ' dsvi-qstate-hint' : '';
      return h('span', { className: 'dsvi-qdock', ref: dock },
        h(MicButton, {
          inputActions: props.actions,
          t: props.t,
          useInput: props.useInput,
          sessionId: props.sessionId,
        }),
        label === '' ? null : h('span', {
          className: 'dsvi-qstate' + tone,
          role: 'status',
        }, label));
    }

    /**
     * Watch for a question card and keep one voice mic docked above it. The card
     * is found in the DOM (its own `data-question-key`), so this needs no slot
     * inside a plugin that does not declare one.
     * @param ctx - client context, used only to reach the pending-interaction source.
     * @param t - locale lookup.
     * @returns disposer.
     */
    function installQuestionVoice(ctx, t) {
      if (typeof document === 'undefined' || document.body === null) return () => {};
      let client = null;
      let flush = null;
      try {
        client = require('react-dom/client');
        const reactDom = require('react-dom');
        const flushSync = reactDom !== null && reactDom !== undefined && typeof reactDom.flushSync === 'function'
          ? reactDom.flushSync
          : null;
        if (flushSync !== null) flush = () => { flushSync(() => {}); };
      } catch (error) {
        console.warn('[voice-input] question answers need react-dom', error);
        return () => {};
      }
      if (client === null || typeof client.createRoot !== 'function') return () => {};

      const layer = document.createElement('div');
      layer.className = 'dsvi-qhost';
      document.body.appendChild(layer);
      const root = client.createRoot(layer);
      const draft = createDraftMirror();
      /* A timed question freezes its countdown once the user starts answering. */
      const engage = () => {
        try {
          const ui = typeof ctx.get === 'function' ? ctx.get('uiSession') : undefined;
          if (ui === undefined || ui === null || ui.sessionStatus === undefined) return;
          const statuses = ui.sessionStatus.getSnapshot();
          if (statuses === undefined || statuses === null) return;
          const card = readQuestionCard();
          if (card === null) return;
          const key = cardKeyOf(card);
          for (const status of statuses.values()) {
            const pending = status === undefined || status === null ? undefined : status.pendingInteraction;
            if (pending !== undefined && pending !== null && pending.key === key && typeof pending.engage === 'function') {
              pending.engage();
            }
          }
        } catch (error) {
          /* the card keeps its own countdown */
        }
      };
      const actions = createQuestionActions({ t, draft, engage, flush });
      const micT = (key, vars) => {
        if (key === 'start') return t('qStart');
        if (key === 'hintIdle') return t('qHint');
        if (key === 'noComposer') return t('qNoCard');
        if (key === 'inserted') {
          const message = actions.lastMessage();
          return message === '' ? t('inserted') : message;
        }
        return t(key, vars);
      };

      let currentCard = null;
      let currentPanel = null;
      let renderedKey = null;
      let scheduled = false;

      function position() {
        const card = currentCard;
        if (card === null || !card.isConnected) {
          layer.removeAttribute('data-active');
          return;
        }
        const panel = panelOf(card);
        const rect = panel.getBoundingClientRect();
        if (rect.width === 0 && rect.height === 0) {
          layer.removeAttribute('data-active');
          return;
        }
        const size = 38;
        let left = Math.round(rect.right - size - 4);
        let top = Math.round(rect.top - size - 6);
        if (top < 8) {
          /* A card taller than the viewport: sit beside it, or below its header. */
          if (rect.right + size + 12 <= window.innerWidth) {
            left = Math.round(rect.right + 8);
            top = Math.round(rect.top + 4);
          } else {
            top = Math.round(rect.top + 44);
          }
        }
        left = Math.max(8, Math.min(left, window.innerWidth - size - 8));
        layer.style.transform = 'translate(' + String(left) + 'px,' + String(top) + 'px)';
        layer.setAttribute('data-active', '');
      }

      function sync() {
        scheduled = false;
        const card = getSettings().questionVoiceEnabled === false ? null : readQuestionCard();
        if (card !== currentCard) {
          currentCard = card;
          currentPanel = null;
        }
        if (card === null) {
          layer.removeAttribute('data-active');
          if (renderedKey !== null) {
            renderedKey = null;
            root.render(null);
          }
          return;
        }
        const panel = panelOf(card);
        if (panel !== currentPanel) {
          currentPanel = panel;
          if (sizer !== null) {
            sizer.disconnect();
            sizer.observe(panel);
          }
        }
        position();
        const key = cardKeyOf(card);
        if (key === renderedKey) return;
        renderedKey = key;
        draft.reset();
        root.render(h(QuestionMic, {
          key,
          actions,
          t: micT,
          useInput: draft.useInput,
          sessionId: sessionIdOfKey(key),
        }));
      }

      function schedule() {
        if (scheduled) return;
        scheduled = true;
        window.requestAnimationFrame(sync);
      }

      const observer = new MutationObserver((records) => {
        for (const record of records) {
          if (layer.contains(record.target)) continue;
          schedule();
          return;
        }
      });
      observer.observe(document.body, { childList: true, subtree: true });
      const sizer = typeof ResizeObserver === 'function' ? new ResizeObserver(() => { position(); }) : null;
      const reposition = () => { position(); };
      window.addEventListener('resize', reposition);
      document.addEventListener('scroll', reposition, true);
      /* Turning the setting off hides the dock without a page reload. */
      const offSettings = subscribeSettings(() => { schedule(); });

      sync();

      return () => {
        observer.disconnect();
        offSettings();
        if (sizer !== null) sizer.disconnect();
        window.removeEventListener('resize', reposition);
        document.removeEventListener('scroll', reposition, true);
        try {
          root.unmount();
        } catch (error) {
          /* the root may already be gone with the page */
        }
        layer.remove();
      };
    }

    /* ── settings section ───────────────────────────────────────────────── */

    function VoiceSettingsPage(props) {
      const t = props.t;
      const voice = useVoiceSettings();
      const wakeState = useWakeState();
      const [devices, setDevices] = React.useState([]);
      const [granted, setGranted] = React.useState(false);
      const [busy, setBusy] = React.useState(false);
      const [wakeConfirm, setWakeConfirm] = React.useState(false);

      const refresh = React.useCallback(async () => {
        const inputs = await listInputs();
        setDevices(inputs);
        setGranted(inputs.some((device) => device.label !== '' && !/^(麦克风|Microphone) ?\d+$/.test(device.label)));
      }, []);

      React.useEffect(() => {
        void refresh();
        const media = navigator.mediaDevices;
        if (!media || typeof media.addEventListener !== 'function') return undefined;
        const onChange = () => { void refresh(); };
        media.addEventListener('devicechange', onChange);
        return () => media.removeEventListener('devicechange', onChange);
      }, [refresh]);

      const grant = React.useCallback(async () => {
        setBusy(true);
        try {
          const stream = await navigator.mediaDevices.getUserMedia(audioConstraints(''));
          stopStream(stream);
          await refresh();
        } catch (error) {
          /* the granted flag stays false and the hint below explains it */
        } finally {
          setBusy(false);
        }
      }, [refresh]);

      const recordLabel = devices.find((device) => device.id === voice.recordDeviceId);
      const wakeLabel = devices.find((device) => device.id === voice.wakeDeviceId);
      const selectedRecord = voice.recordDeviceId === ''
        ? t('deviceDefault')
        : (recordLabel ? recordLabel.label : voice.recordDeviceId);
      const selectedWake = voice.wakeFollowRecord
        ? selectedRecord
        : (wakeLabel ? wakeLabel.label : t('deviceDefault'));
      const wakeIsBluetooth = isBluetoothHandsFree(selectedWake);
      const onlyHeadset = devices.length > 0 && devices.every((device) => isBluetoothHandsFree(device.label));
      const onWakeToggle = (event) => {
        /* Warn whenever the only usable input is the headset microphone — including "system default". */
        if (event.target.checked && (wakeIsBluetooth || onlyHeadset)) {
          setWakeConfirm(true);
          return;
        }
        setWakeConfirm(false);
        updateSettings({ wakeEnabled: event.target.checked });
      };

      const deviceOptions = devices.map((device) => h('option', { key: device.id, value: device.id }, device.label));

      const children = [
        h('h3', { className: 'dsvi-title' }, t('title')),
        h('p', { className: 'dsvi-lead' }, t('lead')),

        h('div', { className: 'dsvi-group' },
          h('label', { className: 'dsvi-row' },
            h('span', { className: 'dsvi-row-label' }, t('deviceLabel')),
            h('select', {
              className: 'dsvi-select',
              value: voice.recordDeviceId,
              onChange: (event) => updateSettings({ recordDeviceId: event.target.value }),
            }, h('option', { value: '' }, t('deviceDefault')), deviceOptions),
            h('button', {
              type: 'button',
              className: 'dsvi-mini',
              disabled: busy,
              onClick: () => { void grant(); },
            }, granted ? t('deviceGranted') : t('deviceGrant'))),
          h('p', { className: 'dsvi-note' }, selectedRecord),
          granted ? null : h('p', { className: 'dsvi-note' }, t('deviceDenied')),
          granted && onlyHeadset ? h('p', { className: 'dsvi-warn' }, t('deviceNonePlugged')) : null,
          isBluetoothHandsFree(selectedRecord) ? h('p', { className: 'dsvi-warn' }, t('bluetoothNote')) : null),

        h('div', { className: 'dsvi-group' },
          h('label', { className: 'dsvi-row' },
            h('span', { className: 'dsvi-row-label' }, t('endWordLabel')),
            h('input', {
              className: 'dsvi-input',
              type: 'text',
              maxLength: 16,
              value: voice.endWord,
              placeholder: t('endWordPlaceholder'),
              onChange: (event) => updateSettings({ endWord: event.target.value.slice(0, 16) }),
            })),
          h('p', { className: 'dsvi-note' },
            t('endWordNote').replace('{word}', voice.endWord.trim() === '' ? t('endWordPlaceholder') : voice.endWord.trim())),
          h('label', { className: 'dsvi-row' },
            h('span', { className: 'dsvi-row-label' }, t('endAliasLabel')),
            h('input', {
              className: 'dsvi-input',
              type: 'text',
              value: voice.endWordAliases,
              placeholder: t('endAliasPlaceholder'),
              onChange: (event) => updateSettings({ endWordAliases: event.target.value }),
            })),
          h('label', { className: 'dsvi-row' },
            h('span', { className: 'dsvi-row-label' }, t('polishLabel')),
            h('select', {
              className: 'dsvi-select',
              value: voice.polishMode,
              onChange: (event) => updateSettings({ polishMode: event.target.value }),
            },
            h('option', { value: 'off' }, t('polishOff')),
            h('option', { value: 'api' }, t('polishApi')),
            h('option', { value: 'local' }, t('polishLocal')))),
          voice.polishMode === 'local' ? h('div', null,
            h('label', { className: 'dsvi-row' },
              h('span', { className: 'dsvi-row-label' }, t('accelLabel')),
              h('select', {
                className: 'dsvi-select',
                value: voice.polishAccel,
                onChange: (event) => updateSettings({ polishAccel: event.target.value }),
              },
              h('option', { value: 'gpu' }, t('accelGpu')),
              h('option', { value: 'cpu' }, t('accelCpu')))),
            h('p', { className: 'dsvi-note' }, t('accelNote'))) : null,
          h('p', { className: 'dsvi-note' }, t('polishNote')),
          h('label', { className: 'dsvi-check' },
            h('input', {
              type: 'checkbox',
              checked: voice.polishLog === true,
              onChange: (event) => updateSettings({ polishLog: event.target.checked }),
            }),
            h('span', null, t('polishLogLabel'))),
          h('p', { className: 'dsvi-note' }, t('polishLogNote'))),

        h('div', { className: 'dsvi-group' },
          h('label', { className: 'dsvi-check' },
            h('input', {
              type: 'checkbox',
              checked: voice.wakeEnabled,
              onChange: onWakeToggle,
            }),
            h('span', null, t('wakeToggle'))),
          wakeConfirm ? h('div', { className: 'dsvi-confirm' },
            h('p', { className: 'dsvi-warn' }, t('wakeBtConfirm')),
            h('div', { className: 'dsvi-buttons' },
              h('button', {
                type: 'button',
                className: 'dsvi-mini dsvi-danger',
                onClick: () => {
                  setWakeConfirm(false);
                  updateSettings({ wakeEnabled: true });
                },
              }, t('wakeConfirmOn')),
              h('button', {
                type: 'button',
                className: 'dsvi-mini',
                onClick: () => setWakeConfirm(false),
              }, t('wakeConfirmCancel')))) : null,
          voice.wakeEnabled && wakeIsBluetooth ? h('p', { className: 'dsvi-warn' }, t('wakeBtOnNote')) : null,
          h('label', { className: 'dsvi-check' },
            h('input', {
              type: 'checkbox',
              checked: voice.wakeNewSessionWhenAway === true,
              onChange: (event) => updateSettings({ wakeNewSessionWhenAway: event.target.checked }),
            }),
            h('span', null, t('wakeAwayToggle'))),
          h('p', { className: 'dsvi-note' }, t('wakeAwayNote')),
          h('label', { className: 'dsvi-row' },
            h('span', { className: 'dsvi-row-label' }, t('wakeLabel')),
            h('input', {
              className: 'dsvi-input',
              type: 'text',
              maxLength: 16,
              value: voice.wakeWord,
              placeholder: t('wakePlaceholder'),
              onChange: (event) => updateSettings({ wakeWord: event.target.value.slice(0, 16) }),
            })),
          h('label', { className: 'dsvi-row' },
            h('span', { className: 'dsvi-row-label' }, t('aliasLabel')),
            h('input', {
              className: 'dsvi-input',
              type: 'text',
              value: voice.wakeAliases,
              placeholder: t('aliasPlaceholder'),
              onChange: (event) => updateSettings({ wakeAliases: event.target.value }),
            })),
          h('p', { className: 'dsvi-note' }, t('aliasNote')),
          h('label', { className: 'dsvi-check' },
            h('input', {
              type: 'checkbox',
              checked: voice.wakeFollowRecord,
              onChange: (event) => updateSettings({ wakeFollowRecord: event.target.checked }),
            }),
            h('span', null, t('wakeFollowRecord'))),
          voice.wakeFollowRecord ? null : h('label', { className: 'dsvi-row' },
            h('span', { className: 'dsvi-row-label' }, t('wakeDeviceLabel')),
            h('select', {
              className: 'dsvi-select',
              value: voice.wakeDeviceId,
              onChange: (event) => updateSettings({ wakeDeviceId: event.target.value }),
            }, h('option', { value: '' }, t('deviceDefault')), deviceOptions)),
          h('label', { className: 'dsvi-check' },
            h('input', {
              type: 'checkbox',
              checked: voice.wakeAckEnabled,
              onChange: (event) => updateSettings({ wakeAckEnabled: event.target.checked }),
            }),
            h('span', null, t('wakeAckToggle'))),
          voice.wakeAckEnabled ? h('label', { className: 'dsvi-row' },
            h('span', { className: 'dsvi-row-label' }, t('wakeAckLabel')),
            h('input', {
              className: 'dsvi-input',
              type: 'text',
              maxLength: 40,
              value: voice.wakeAckText,
              placeholder: t('wakeAckPlaceholder'),
              onChange: (event) => updateSettings({ wakeAckText: event.target.value }),
            })) : null,
          !voice.wakeFollowRecord && wakeLabel !== undefined && isBluetoothHandsFree(wakeLabel.label)
            ? h('p', { className: 'dsvi-warn' }, t('bluetoothNote')) : null,
          h('p', { className: 'dsvi-note' }, t('wakeNote')),
          h('p', { className: 'dsvi-note' },
            (voice.wakeEnabled ? t('wakeStatusOn') : t('wakeStatusOff'))
            + (wakeState.error ? '：' + wakeState.error : ''))),

        h('div', { className: 'dsvi-group' },
          h('label', { className: 'dsvi-check' },
            h('input', {
              type: 'checkbox',
              checked: voice.voiceScrollEnabled === true,
              onChange: (event) => updateSettings({ voiceScrollEnabled: event.target.checked }),
            }),
            h('span', null, t('scrollToggle'))),
          voice.voiceScrollEnabled === true && wakeIsBluetooth ? h('p', { className: 'dsvi-warn' }, t('wakeBtOnNote')) : null,
          h('p', { className: 'dsvi-note' }, t('scrollNote')),
          h('label', { className: 'dsvi-row' },
            h('span', { className: 'dsvi-row-label' }, t('scrollStepLabel')),
            h('input', {
              type: 'range',
              min: SCROLL_STEP_PERCENT_MIN,
              max: SCROLL_STEP_PERCENT_MAX,
              step: 5,
              value: normalizeScrollPercent(voice.scrollStepPercent),
              style: { flex: '1', maxWidth: '280px' },
              onChange: (event) => updateSettings({ scrollStepPercent: normalizeScrollPercent(event.target.value) }),
            }),
            h('span', null, normalizeScrollPercent(voice.scrollStepPercent) + '%')),
          h('p', { className: 'dsvi-note' }, t('scrollStepNote')),
          h('p', { className: 'dsvi-note' },
            (voice.voiceScrollEnabled === true ? t('scrollStatusOn') : t('scrollStatusOff'))
            + (voice.voiceScrollEnabled === true && wakeState.error ? '：' + wakeState.error : ''))),

        h('div', { className: 'dsvi-group' },
          h('label', { className: 'dsvi-check' },
            h('input', {
              type: 'checkbox',
              checked: voice.questionVoiceEnabled !== false,
              onChange: (event) => updateSettings({ questionVoiceEnabled: event.target.checked }),
            }),
            h('span', null, t('qToggle'))),
          h('p', { className: 'dsvi-note' }, t('hintIdle')),
          h('p', { className: 'dsvi-note' }, t('qSettingsNote'))),
      ];
      return h('div', { className: 'dsvi-settings' }, ...children);
    }

    /* ── plugin entry ───────────────────────────────────────────────────── */

    return {
      inject: ['slots', 'locale', 'shortcuts'],
      apply(ctx) {
        clientContext = ctx;
        ctx.effect(() => ctx.locale.register(NS, { zh: ZH, en: EN }), 'voice-input: locale');
        const t = ctx.locale.bind(NS);

        /* Wake and voice scrolling share one microphone stream; react to the settings
         * subscription (turning voice scrolling on listens even without wake watchers). */
        ctx.effect(() => {
          const off = subscribeSettings(() => {
            if (getSettings().voiceScrollEnabled !== true) scrollDetector.reset();
            syncWakeStream();
          });
          syncWakeStream();
          return off;
        }, 'voice-input: listening lifecycle');

        ctx.effect(() => {
          const styleEl = document.createElement('style');
          styleEl.dataset.plugin = PACKAGE;
          styleEl.dataset.pluginCss = PACKAGE + '/voice-input.css';
          styleEl.textContent = CSS;
          document.head.appendChild(styleEl);
          return () => styleEl.remove();
        }, 'voice-input: styles');

        /* The toggle is a real DSH command: it appears in Settings → Keyboard
         * shortcuts and can be rebound. */
        ctx.effect(() => ctx.shortcuts.register({
          id: 'voice-input.toggle',
          label: () => t('shortcutLabel'),
          aliases: ['voice input', 'dictate', '语音输入'],
          /**
           * No `desktop:linux` / `web:linux` rows on purpose: `bindingIssue` treats
           * every `Space` combination outside the desktop-Windows/macOS shells and
           * the Web three-or-four-modifier escape as reserved, so a Linux row makes
           * `shortcuts.register` throw and takes the whole Web boot down.
           * An absent profile simply leaves the command unbound.
           */
          defaults: {
            'desktop:windows': { code: 'Space', modifiers: ['primary', 'shift'] },
            'desktop:macos': { code: 'Space', modifiers: ['primary', 'shift'] },
            'web:windows': { code: 'Space', modifiers: ['primary', 'shift'] },
            'web:macos': { code: 'Space', modifiers: ['primary', 'shift'] },
          },
          regions: ['page', 'editable'],
          modals: [],
          resolve: () => {
            const run = voiceToggle.current;
            return run === null
              ? { status: 'blocked', reason: t('shortcutNoSession') }
              : { status: 'handled', run };
          },
        }), 'voice-input: toggle shortcut');

        ctx.slots.inject('conversation.input.right', () => ctx.slots.register({
          name: 'conversation.input.right',
          id: 'voice-input',
          order: 5,
          locale: NS,
          /* Hand the MicButton its session id so the host can read that session's model. */
          inject: (sessionId) => ({ sessionId: sessionId }),
        }, (props) => h(MicButton, Object.assign({}, props, { t: t }))));

        ctx.slots.inject('settings.section', () => ctx.slots.register({
          name: 'settings.section',
          id: 'voice-input',
          order: 14,
          label: () => t('title'),
          locale: NS,
        }, (props) => h(VoiceSettingsPage, Object.assign({}, props, { t: t }))));

        /* A question card replaces the composer (and its mic), so dock a second one above it. */
        ctx.effect(() => {
          try {
            return installQuestionVoice(ctx, t);
          } catch (error) {
            console.warn('[voice-input] question answers are unavailable', error);
            return () => {};
          }
        }, 'voice-input: question answers');
      },
      /** Pure helpers behind the wake-window behavior; `node test-wake-away.mjs` drives them. */
      __wakeControl: {
        wakeActionFor,
        viewFromHostState,
        defaultSettings: () => ({ ...DEFAULTS }),
      },
      /** Pure helpers behind voice scrolling; `node test-voice-scroll.mjs` drives them. */
      __voiceScroll: {
        parseScrollCommand,
        trimLeadingSilence,
        normalizeScrollPercent,
        scrollStepPxFor,
        createVoiceScrollDetector,
        defaultSettings: () => ({ ...DEFAULTS }),
      },
    };
  },
});
