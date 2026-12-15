/**
 * Host entry of the voice-input bundle.
 *
 * Registers authenticated Fetch routes under the Connection's `/api` bridge, so
 * the desktop window and the browser both reach them:
 *
 *   POST /api/voice-input/transcribe  recording body (WAV or webm) -> { ok, text, ... }
 *   POST /api/voice-input/ack         { text } -> cached TTS wav (spoken wake ack)
 *   POST /api/voice-input/summon      optional: write a "show yourself" request file
 *   POST /api/voice-input/window      Windows desktop only: { action: 'state' | 'raise' } -> window state / bring forward
 *   POST /api/voice-input/polish      { text, mode, log, accel, session } -> { ok, text }
 *   POST /api/voice-input/warm        { accel } -> start the local model while the user speaks
 *
 * The routes belong to the browser Peer only (non-owner Peers get 403 from the
 * bridge), so only the owner's own Harness window can drive them.
 */

import { execFile } from 'node:child_process'
import { writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { createBridge, prepareTmpDir } from './asr-bridge.js'
import { createPolisher } from './polish-bridge.js'

/** Cordis plugin name. */
export const name = 'voice-input'

/** The local Connection service owns the `/api` bridge and its exact routes. */
export const inject = ['connection', 'llm', 'agentDefaultModel']

/** Bundle config defaults; every value stays changeable from cordis.patch.yml. */
const DEFAULT_CONFIG = {
  /** Where recordings and the polish log live; `<dataDir>/voice-input` when empty. */
  workDir: '',
  /** Base directory for the defaults below (defaults to the process working directory). */
  dataDir: '',
  asrPort: 18743,
  ttsPort: 18742,
  threads: 4,
  ttsThreads: 4,
  idleTimeoutSeconds: 900,
  maxBytes: 12 * 1024 * 1024,
  /** Plain HTTP ASR endpoint; when set the resident Python server below is unused. */
  transcribeUrl: '',
  pythonPath: '',
  asrScript: '',
  /** Optional shared token for the resident ASR server (passed as --token). */
  asrToken: '',
  ttsScript: '',
  ffmpegPath: '',
  /** Local polish model: OpenAI-compatible endpoint, optional launcher script. */
  llmPort: 18744,
  llmBaseUrl: '',
  llmScript: '',
  pwshPath: '',
  llmAccel: 'gpu',
  apiKeyFile: '',
  /** Proper nouns the proofreader is told to fix. */
  polishTerms: [],
  /** Pin the api mode to one model (otherwise the conversation's model is used). */
  llmProvider: '',
  llmModel: '',
  /** Optional desktop hook: write this file when a wake word should show the window. */
  summonFile: '',
  /**
   * Windows-only window state / raise helper (window-control.py uses Win32
   * APIs). `windowScript` defaults to the copy next to this file; the Python
   * interpreter defaults to `windowPythonPath`, then `pythonPath`, then `python`.
   */
  windowScript: '',
  windowPythonPath: '',
  /** Executable name of the DSH desktop window process (Windows). */
  windowExeName: 'DeepSeek Harness.exe',
}

/** Route path of the transcription endpoint. */
export const TRANSCRIBE_ROUTE = '/api/voice-input/transcribe'
/** Route path of the spoken acknowledgement endpoint. */
export const ACK_ROUTE = '/api/voice-input/ack'
/** Route path of the window-summon endpoint. */
export const SUMMON_ROUTE = '/api/voice-input/summon'
/** Route path of the Windows window state / raise endpoint. */
export const WINDOW_ROUTE = '/api/voice-input/window'
/** Route path of the send-time polish endpoint. */
export const POLISH_ROUTE = '/api/voice-input/polish'
/** Route path of the pre-warm endpoint (starts the local model while the user is still talking). */
export const WARM_ROUTE = '/api/voice-input/warm'
/** Fallback acknowledgement phrase when the client sends none. */
const DEFAULT_ACK_TEXT = '嗯，我在听'
/** An acknowledgement is one short sentence; longer text is clipped. */
const MAX_ACK_CHARS = 60

/** @param {object} config - bundle config from cordis.patch.yml. */
export function apply(ctx, config = {}) {
  const merged = { ...DEFAULT_CONFIG, ...config }
  const dataDir = merged.dataDir || process.cwd()
  const workDir = merged.workDir || join(dataDir, 'voice-input')
  const maxRecordingBytes = typeof merged.maxBytes === 'number' && merged.maxBytes > 0
    ? merged.maxBytes
    : DEFAULT_CONFIG.maxBytes
  const bridge = createBridge({ ...merged, workDir })
  /* The polish api mode reuses the model the current conversation is running on
   * (`ctx.llm.stream`). The composer sends its session id, so the selection is the
   * session's own model; without one it falls back to the deployment default. */
  let agentModel = null
  function defaultModel() {
    try {
      const next = ctx.agentDefaultModel.currentSelection()
      if (next !== null && next !== undefined) agentModel = next
    } catch {
      /* keep the previous value */
    }
    return agentModel
  }
  defaultModel()
  function sessionModel(sessionId) {
    if (typeof sessionId !== 'string' || sessionId === '') return null
    try {
      /* Not injected: a host without the agents service must still boot. */
      const agents = typeof ctx.get === 'function' ? ctx.get('agents') : null
      const agent = agents !== null && agents !== undefined && typeof agents.get === 'function'
        ? agents.get(sessionId)
        : null
      const model = agent !== null && agent !== undefined ? agent.model : null
      const selection = model !== null && model !== undefined && typeof model.current === 'function'
        ? model.current()
        : null
      if (selection !== null && selection !== undefined
        && typeof selection.provider === 'string' && typeof selection.model === 'string') {
        return { provider: selection.provider, model: selection.model }
      }
    } catch {
      /* fall back to the deployment default */
    }
    return null
  }
  const polisher = createPolisher(
    { ...merged, workDir },
    ctx.llm,
    (sessionId) => sessionModel(sessionId) || defaultModel(),
  )

  ctx.effect(() => {
    prepareTmpDir(workDir)
    return () => {
      bridge.dispose()
      polisher.dispose()
    }
  }, 'voice-input: bridge lifetime')

  ctx.effect(() => ctx.connection.fetch.register({
    path: TRANSCRIBE_ROUTE,
    methods: ['POST'],
    requestBody: 'streaming',
    fetch: async (request) => {
      try {
        const contentType = request.headers.get('content-type') || ''
        const body = await readBoundedBody(request, maxRecordingBytes)
        if (!body.ok) return json({ ok: false, error: body.error }, 413)
        const result = await bridge.transcribe(body.bytes, contentType)
        return json(result)
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error)
        return json({ ok: false, error: 'voice input failed: ' + message })
      }
    },
  }), 'voice-input: ' + TRANSCRIBE_ROUTE)

  ctx.effect(() => ctx.connection.fetch.register({
    path: ACK_ROUTE,
    methods: ['POST'],
    requestBody: 'buffered',
    fetch: async (request) => {
      let text = ''
      try {
        const body = await request.json()
        if (body !== null && typeof body === 'object' && typeof body.text === 'string') text = body.text
      } catch {
        /* an empty or non-JSON body falls back to the default phrase */
      }
      const phrase = text.trim() === '' ? DEFAULT_ACK_TEXT : text.trim().slice(0, MAX_ACK_CHARS)
      const result = await bridge.acknowledge(phrase)
      if (!result.ok) return json({ ok: false, error: result.error || 'speech synthesis failed' })
      return new Response(result.bytes, {
        headers: {
          'content-type': 'audio/wav',
          'cache-control': 'no-store',
          'x-voice-input-cached': result.cached === true ? '1' : '0',
        },
      })
    },
  }), 'voice-input: ' + ACK_ROUTE)

  /* Optional desktop hook: a host-side watcher may poll this file and show the window. */
  if (merged.summonFile !== '') {
    ctx.effect(() => ctx.connection.fetch.register({
      path: SUMMON_ROUTE,
      methods: ['POST'],
      requestBody: 'buffered',
      fetch: async () => {
        try {
          writeFileSync(merged.summonFile, new Date().toISOString(), 'utf8')
          return json({ ok: true })
        } catch (error) {
          return json({ ok: false, error: error instanceof Error ? error.message : String(error) })
        }
      },
    }), 'voice-input: ' + SUMMON_ROUTE)
  }

  /* Windows desktop only: report whether the DSH window is in front, covered by
   * another app, or hidden/minimized, and optionally raise it. Chromium reports
   * both "covered" and "minimized" as visibilityState hidden, so Win32 is the
   * only reliable source. Non-Windows hosts answer ok:false and the client keeps
   * using the page-level visibility check. */
  const windowScript = merged.windowScript || fileURLToPath(new URL('./window-control.py', import.meta.url))
  const windowPython = merged.windowPythonPath || merged.pythonPath || 'python'
  const runWindowControl = (action) => new Promise((resolve) => {
    if (process.platform !== 'win32') {
      resolve({ ok: false, error: 'window control is only supported on Windows' })
      return
    }
    const args = [windowScript, action]
    if (typeof merged.windowExeName === 'string' && merged.windowExeName !== '') {
      args.push('--exe', merged.windowExeName)
    }
    if (typeof merged.summonFile === 'string' && merged.summonFile !== '') {
      args.push('--show-request', merged.summonFile)
    }
    execFile(windowPython, args, {
      timeout: 12000,
      windowsHide: true,
      maxBuffer: 64 * 1024,
    }, (error, stdout, stderr) => {
      if (error) {
        resolve({ ok: false, error: error instanceof Error ? error.message : String(error) })
        return
      }
      try {
        const lines = String(stdout).trim().split(/\r?\n/).filter((line) => line !== '')
        const parsed = JSON.parse(lines.length > 0 ? lines[lines.length - 1] : '{}')
        if (parsed !== null && typeof parsed === 'object') {
          resolve({
            ok: parsed.ok === true,
            state: typeof parsed.state === 'string' ? parsed.state : 'hidden',
            handle: typeof parsed.handle === 'number' ? parsed.handle : 0,
          })
          return
        }
        resolve({ ok: false, error: 'window-control output: ' + String(stderr || stdout || 'empty') })
      } catch (parseError) {
        resolve({ ok: false, error: 'window-control output: ' + String(stderr || stdout || parseError) })
      }
    })
  })

  ctx.effect(() => ctx.connection.fetch.register({
    path: WINDOW_ROUTE,
    methods: ['POST'],
    requestBody: 'buffered',
    fetch: async (request) => {
      let action = 'state'
      try {
        const body = await request.json()
        if (body !== null && typeof body === 'object' && (body.action === 'state' || body.action === 'raise')) {
          action = body.action
        }
      } catch {
        /* an empty or non-JSON body asks for the current state */
      }
      const result = await runWindowControl(action)
      return json(result)
    },
  }), 'voice-input: ' + WINDOW_ROUTE)

  /* Sending-time polish: { text, mode: 'off' | 'local' | 'api', accel?, session? } -> { ok, text } */
  ctx.effect(() => ctx.connection.fetch.register({
    path: POLISH_ROUTE,
    methods: ['POST'],
    requestBody: 'buffered',
    fetch: async (request) => {
      try {
        const body = await request.json()
        const text = body !== null && typeof body === 'object' && typeof body.text === 'string'
          ? body.text
          : ''
        const mode = body !== null && typeof body === 'object' && typeof body.mode === 'string'
          ? body.mode
          : 'off'
        const log = body !== null && typeof body === 'object' && body.log === true
        const accel = body !== null && typeof body === 'object' && (body.accel === 'cpu' || body.accel === 'gpu')
          ? body.accel
          : undefined
        const session = body !== null && typeof body === 'object' && typeof body.session === 'string'
          ? body.session
          : ''
        if (mode === 'off') return json({ ok: true, text: text, mode: 'off', ms: 0 })
        if (mode !== 'local' && mode !== 'api') return json({ ok: false, error: 'unsupported polish mode' })
        const result = await polisher.polish(text, mode, log, accel, session)
        return json(result)
      } catch (error) {
        return json({ ok: false, error: 'polish failed: ' + (error instanceof Error ? error.message : String(error)) })
      }
    },
  }), 'voice-input: ' + POLISH_ROUTE)

  /* Pre-warm: the composer starts the local model the moment the microphone opens,
   * so the model load never lands on top of the send. */
  ctx.effect(() => ctx.connection.fetch.register({
    path: WARM_ROUTE,
    methods: ['POST'],
    requestBody: 'buffered',
    fetch: async (request) => {
      let accel
      try {
        const body = await request.json()
        if (body !== null && typeof body === 'object' && (body.accel === 'cpu' || body.accel === 'gpu')) {
          accel = body.accel
        }
      } catch {
        /* an empty body warms with the configured accelerator */
      }
      const result = await polisher.warm(accel)
      return json(result)
    },
  }), 'voice-input: ' + WARM_ROUTE)
}

function json(value, status = 200) {
  return new Response(JSON.stringify(value), {
    status,
    headers: { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' },
  })
}

/** Read a streaming request body up to `limit` bytes, never buffering past it. */
async function readBoundedBody(request, limit) {
  if (request.body === null) return { ok: true, bytes: Buffer.alloc(0) }
  const reader = request.body.getReader()
  const chunks = []
  let total = 0
  try {
    for (;;) {
      const { done, value } = await reader.read()
      if (done) break
      const chunk = Buffer.from(value)
      total += chunk.length
      if (total > limit) {
        try { await reader.cancel() } catch { /* the stream may already be closed */ }
        return { ok: false, error: 'recording too large (' + Math.round(total / 1024) + ' KB)' }
      }
      chunks.push(chunk)
    }
  } finally {
    try { reader.releaseLock() } catch { /* already released */ }
  }
  return { ok: true, bytes: Buffer.concat(chunks) }
}
