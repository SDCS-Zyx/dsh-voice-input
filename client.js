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
      deviceNonePlugged: '没有检测到可用的电脑麦克风（录出来是静音），只能用耳机麦克风。插一只 3.5mm 小咪到主板粉色孔或 USB 麦，这里就会多出它。',
      shortcutLabel: '语音输入：开始 / 结束听写',
      shortcutNoSession: '先在会话里打开输入框',
      wakeStatusOn: '正在听唤醒词',
      wakeStatusOff: '唤醒没开',
      wakeStatusNoSession: '在会话里才会开始听',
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
      polishLogNote: '开启后每次整理会把原文和结果写进插件的 polish 日志目录，方便对照；日志不会自动清理，记得手动删。',
      polishing: '整理中…',
      polishFailed: '整理失败，按原文发送',
      polishEmpty: '没有内容可发送',
      sent: '已发送',
      sendFallback: '这个 DSH 版本没有发送接口，文字已填进输入框',
      polishLog: '每次整理都记在插件的 polish 日志里',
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
      deviceNonePlugged: 'No computer microphone was detected (recordings are silent), so the headset microphone is the only usable one. A 3.5 mm mic in the pink jack or a USB mic will show up here.',
      shortcutLabel: 'Voice input: start / stop dictation',
      shortcutNoSession: 'Open a session and its composer first',
      wakeStatusOn: 'Listening for the wake word',
      wakeStatusOff: 'Wake listening is off',
      wakeStatusNoSession: 'Starts once a session is open',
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
      polishLogNote: 'When on, every polish run writes the original and the result into the plugin polish log directory for comparison. The log is never pruned automatically; delete it yourself when done.',
      polishing: 'Polishing…',
      polishFailed: 'Polish failed; sending the original text',
      polishEmpty: 'Nothing to send',
      sent: 'Sent',
      sendFallback: 'This DSH version has no send action; the text is in the composer',
      polishLog: 'Every polish run is logged in the plugin polish log',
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
      '.dsvi-tip{position:absolute;right:0;bottom:calc(100% + 6px);z-index:6;max-width:280px;padding:6px 9px;border-radius:8px;background:var(--dsw-alias-bg-overlay,#fff);border:.5px solid var(--dsw-alias-border-l2);box-shadow:0 4px 18px rgba(0,0,0,.14);color:var(--dsw-alias-label-primary);font-size:12px;line-height:17px;white-space:normal;pointer-events:none}',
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
    ].join('');

    /* ── settings store ─────────────────────────────────────────────────── */

    /** Bridge between the shortcut registry and the mounted composer. */
    const voiceToggle = { current: null };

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
      endWord: DEFAULT_END_WORD,
      endWordAliases: '',
      settingsRev: SETTINGS_REV,
      /* Off by default: a dictation goes out exactly as transcribed unless the
       * user picks the API or the local model. */
      polishMode: 'off',
      polishAccel: 'gpu',
      polishLog: false,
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

    /** Ask the desktop shell to show its window; safe when it is already visible. */
    async function summonWindow() {
      try {
        await fetch(SUMMON_ENDPOINT, { method: 'POST' });
      } catch (error) {
        /* the window may already be visible, or the shell is gone */
      }
    }

    async function onWakeDetected() {
      if (wake.suspended) return;
      wake.suspended = true;
      emitWake();
      try {
        await summonWindow();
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
        if (typeof wake.onWake === 'function') wake.onWake();
        else resumeWake();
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
      emitWake();
    }

    function suspendWake() {
      if (!wake.running) return;
      wake.suspended = true;
      resetWakeSegment();
      emitWake();
    }

    function resumeWake() {
      if (!wake.running) return;
      wake.suspended = false;
      resetWakeSegment();
      emitWake();
    }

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
    host.setPhase('transcribing');
    cut(false);
    maybeFinish();
  }

  function cancel() {
    if (state.finished) return;
    state.cancelled = true;
    state.active = false;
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
        wake.onWake = () => {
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
        if (voice.wakeEnabled) void startWake();
        else stopWake();
        return () => {
          wake.onWake = null;
          stopWake();
        };
      }, [startRecording, t, voice.wakeDeviceId, voice.wakeEnabled, voice.wakeFollowRecord]);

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
          voiceToggle.current = null;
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
      const listening = voice.wakeEnabled && wakeState.running && !wakeState.suspended;
      const label = recording ? t('stop')
        : phase === 'polishing' ? t('polishing')
          : busy ? t('transcribing') : t('start');
      const title = recording
        ? t('hintRecording')
        : voice.wakeEnabled ? t('wakeHint').replace('{word}', voice.wakeWord) : t('hintIdle');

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
          h('p', { className: 'dsvi-note' }, t('hintIdle'))),
      ];
      return h('div', { className: 'dsvi-settings' }, ...children);
    }

    /* ── plugin entry ───────────────────────────────────────────────────── */

    return {
      inject: ['slots', 'locale', 'shortcuts'],
      apply(ctx) {
        ctx.effect(() => ctx.locale.register(NS, { zh: ZH, en: EN }), 'voice-input: locale');
        const t = ctx.locale.bind(NS);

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
      },
    };
  },
});
