/**
 * Host side of the voice-input bundle: turn one browser recording into text, and
 * synthesize the spoken "I'm listening" acknowledgement.
 *
 * Two ways to transcribe, chosen by configuration:
 *   - plain HTTP: set `transcribeUrl` and the recording is POSTed as bytes; the
 *     reply must be JSON with a `text` string. Works with any local ASR server
 *     (faster-whisper, whisper.cpp server, a SenseVoice wrapper, ...).
 *   - the bundled toolchain: a resident Python server started from `asrScript`
 *     and spoken to over a loopback line-JSON socket. Faster on a LAN-less box
 *     because the model stays loaded; it is what the reference setup uses.
 *
 * Recordings are deleted as soon as they have been transcribed; nothing leaves
 * the machine unless `transcribeUrl` points somewhere else.
 *
 * The acknowledgement uses a resident TTS server (same line-JSON protocol) and
 * caches the wav per phrase, so the second wake is instant. Playback happens in
 * the browser, which also knows the exact duration.
 */

import { spawn } from 'node:child_process'
import { createHash } from 'node:crypto'
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { connect } from 'node:net'

/** How long a warm-up model load may take before the request gives up. */
const SERVER_READY_TIMEOUT_MS = 60_000
/** One recognition or synthesis round trip (after the model is loaded). */
const SERVER_ANSWER_TIMEOUT_MS = 60_000
/** ffmpeg decode of one recording. */
const FFMPEG_TIMEOUT_MS = 20_000
/** Recordings and acknowledgement caches older than this are removed at load. */
const STALE_FILE_MS = 6 * 60 * 60 * 1000

/**
 * @param {object} config - resolved bundle config.
 * @param {string} config.workDir - writable directory for recordings and the ack cache.
 * @param {string} [config.pythonPath] - Python interpreter for the resident servers.
 * @param {string} [config.asrScript] - resident ASR server script (line-JSON protocol).
 * @param {string} [config.ttsScript] - resident TTS server script (line-JSON protocol).
 * @param {string} [config.ffmpegPath] - ffmpeg used only for non-WAV recordings.
 * @param {string} [config.asrToken] - optional shared token sent to the resident server.
 * @param {string} [config.transcribeUrl] - HTTP ASR endpoint; bypasses the resident server.
 * @param {number} config.asrPort - loopback port of the resident ASR server.
 * @param {number} config.ttsPort - loopback port of the resident TTS server.
 * @param {number} config.threads - CPU threads for the resident ASR server.
 * @param {number} config.idleTimeoutSeconds - resident server idle exit.
 * @param {number} config.maxBytes - largest accepted recording.
 * @returns {{transcribe: (bytes: Buffer, contentType: string) => Promise<object>, acknowledge: (text: string) => Promise<object>, dispose: () => void}}
 */
export function createBridge(config) {
  const tmpDir = config.workDir
  const pythonPath = config.pythonPath || ''
  const asrScript = config.asrScript || ''
  const ttsScript = config.ttsScript || ''
  const ffmpegPath = config.ffmpegPath || ''
  const asrToken = config.asrToken || ''
  const transcribeUrl = config.transcribeUrl || ''
  const asrPort = config.asrPort
  const ttsPort = config.ttsPort
  const maxBytes = config.maxBytes

  let chain = Promise.resolve()
  let asrChild = null
  let ttsChild = null
  let seq = 0

  function ensureTmpDir() {
    mkdirSync(tmpDir, { recursive: true })
  }

  function removeQuietly(path) {
    try {
      rmSync(path, { force: true })
    } catch {
      /* cleanup never fails a request */
    }
  }

  /** @returns {Promise<boolean>} whether a loopback service answers a bare connection. */
  function probe(port) {
    return new Promise((resolve) => {
      const socket = connect({ host: '127.0.0.1', port })
      const done = (ok) => {
        socket.removeAllListeners()
        socket.destroy()
        resolve(ok)
      }
      socket.setTimeout(400)
      socket.once('connect', () => done(true))
      socket.once('timeout', () => done(false))
      socket.once('error', () => done(false))
    })
  }

  /**
   * Ensure one resident Python service is up, spawning it when needed.
   * @param {number} port - loopback port to probe.
   * @param {string} script - absolute script path.
   * @param {string[]} extraArgs - arguments after `--port`.
   * @param {() => object | null} owns - reader of the currently owned child.
   * @param {(child: object | null) => void} setOwned - setter for the owned child.
   */
  async function ensureService(port, script, extraArgs, owns, setOwned) {
    if (await probe(port)) return
    if (pythonPath === '' || !existsSync(pythonPath)) {
      throw new Error('resident ASR/TTS server: pythonPath is not configured or missing')
    }
    if (script === '' || !existsSync(script)) {
      throw new Error('resident ASR/TTS server script is not configured or missing')
    }
    const previous = owns()
    if (previous !== null) {
      try { previous.kill() } catch { /* already gone */ }
      setOwned(null)
    }
    const child = spawn(pythonPath, [script, '--port', String(port), ...extraArgs], {
      cwd: config.workDir, detached: true, stdio: 'ignore', windowsHide: true,
    })
    child.on('error', () => { /* surfaced by the readiness timeout below */ })
    child.unref()
    setOwned(child)
    const deadline = Date.now() + SERVER_READY_TIMEOUT_MS
    while (Date.now() < deadline) {
      await new Promise((resolve) => setTimeout(resolve, 200))
      if (await probe(port)) return
    }
    throw new Error('resident ASR/TTS server did not come up in time')
  }

  function ensureAsr() {
    const extraArgs = [
      '--threads', String(config.threads),
      '--idle-timeout', String(config.idleTimeoutSeconds),
    ]
    if (asrToken !== '') extraArgs.push('--token', asrToken)
    return ensureService(asrPort, asrScript, extraArgs, () => asrChild, (child) => { asrChild = child })
  }

  function ensureTts() {
    return ensureService(ttsPort, ttsScript, [
      '--preset', 'melo',
      '--threads', String(config.ttsThreads || 4),
      '--idle-timeout', String(config.idleTimeoutSeconds),
    ], () => ttsChild, (child) => { ttsChild = child })
  }

  /**
   * Send one line-JSON request to a resident service.
   * @param {number} port - loopback port.
   * @param {object} payload - request object (written as one JSON line).
   * @returns {Promise<object>} the parsed reply.
   */
  function request(port, payload) {
    return new Promise((resolve, reject) => {
      const socket = connect({ host: '127.0.0.1', port })
      let buffer = ''
      let settled = false
      const finish = (error, reply) => {
        if (settled) return
        settled = true
        socket.destroy()
        if (error) reject(error)
        else resolve(reply)
      }
      socket.setTimeout(SERVER_ANSWER_TIMEOUT_MS)
      socket.once('timeout', () => finish(new Error('voice service timed out')))
      socket.once('error', (error) => finish(error))
      socket.once('connect', () => {
        socket.write(JSON.stringify(payload) + '\n')
      })
      socket.on('data', (chunk) => {
        buffer += chunk.toString('utf8')
        const end = buffer.indexOf('\n')
        if (end < 0) return
        try {
          finish(null, JSON.parse(buffer.slice(0, end)))
        } catch {
          finish(new Error('voice service returned unparseable data'))
        }
      })
      socket.once('close', () => {
        if (buffer.length === 0) finish(new Error('voice service closed the connection'))
      })
    })
  }

  function runFfmpeg(input, output) {
    return new Promise((resolve, reject) => {
      if (ffmpegPath === '' || !existsSync(ffmpegPath)) {
        reject(new Error('ffmpegPath is not configured; send 16 kHz WAV instead of a compressed recording'))
        return
      }
      const args = ['-hide_banner', '-loglevel', 'error', '-y', '-i', input,
        '-ac', '1', '-ar', '16000', '-c:a', 'pcm_s16le', output]
      const proc = spawn(ffmpegPath, args, { windowsHide: true })
      let stderr = ''
      const timer = setTimeout(() => {
        try { proc.kill() } catch { /* already exited */ }
        reject(new Error('recording decode timed out'))
      }, FFMPEG_TIMEOUT_MS)
      proc.stderr.on('data', (chunk) => { stderr += chunk.toString('utf8') })
      proc.once('error', (error) => {
        clearTimeout(timer)
        reject(error)
      })
      proc.once('close', (code) => {
        clearTimeout(timer)
        if (code === 0) resolve()
        else reject(new Error('recording decode failed (ffmpeg ' + String(code) + ')'
          + (stderr.trim() === '' ? '' : ': ' + stderr.trim().slice(0, 200))))
      })
    })
  }

  /** POST one WAV to a plain HTTP ASR endpoint and read its `text` field. */
  async function transcribeOverHttp(wavPath) {
    const bytes = readFileSync(wavPath)
    const response = await fetch(transcribeUrl, {
      method: 'POST',
      headers: { 'content-type': 'audio/wav' },
      body: bytes,
      signal: AbortSignal.timeout(SERVER_ANSWER_TIMEOUT_MS),
    })
    const data = await response.json().catch(() => null)
    if (!response.ok) {
      const reason = data !== null && typeof data.error === 'string' ? data.error : 'HTTP ' + response.status
      return { ok: false, error: reason }
    }
    const text = data !== null && typeof data === 'object' && typeof data.text === 'string'
      ? data.text
      : (data !== null && typeof data === 'object' && typeof data.result === 'string' ? data.result : '')
    if (typeof data === 'object' && data !== null && data.ok === false) {
      return { ok: false, error: typeof data.error === 'string' ? data.error : 'transcription failed' }
    }
    return { ok: true, text: text, seconds: 0, decodeMs: 0 }
  }

  async function transcribeNow(bytes, contentType) {
    if (bytes.length === 0) return { ok: false, error: 'empty recording' }
    if (bytes.length > maxBytes) {
      return { ok: false, error: 'recording too large (' + Math.round(bytes.length / 1024) + ' KB)' }
    }
    ensureTmpDir()
    seq = (seq + 1) % 1_000_000
    const base = 'rec-' + Date.now().toString(36) + '-' + seq.toString(36)
    const rawExt = /audio\/wav/i.test(contentType) ? '.wav' : /audio\/ogg/i.test(contentType) ? '.ogg' : '.webm'
    const rawPath = join(tmpDir, base + rawExt)
    const wavPath = join(tmpDir, base + '.wav')
    const started = Date.now()
    /* PCM WAV from the page goes straight to the recognizer: no ffmpeg spawn. */
    const looksWav = /audio\/(x-)?wav/i.test(contentType)
      || (bytes.length > 12 && bytes[0] === 0x52 && bytes[1] === 0x49 && bytes[2] === 0x46 && bytes[3] === 0x46)
    try {
      if (looksWav) {
        writeFileSync(wavPath, bytes)
      } else {
        writeFileSync(rawPath, bytes)
        await runFfmpeg(rawPath, wavPath)
      }
      if (transcribeUrl !== '') {
        const http = await transcribeOverHttp(wavPath)
        return { ...http, totalMs: Date.now() - started }
      }
      await ensureAsr()
      const payload = { path: wavPath }
      if (asrToken !== '') payload.token = asrToken
      const reply = await request(asrPort, payload)
      if (reply === null || typeof reply !== 'object') return { ok: false, error: 'transcription returned nothing' }
      if (!reply.ok) return { ok: false, error: String(reply.error || 'transcription failed') }
      return {
        ok: true,
        text: String(reply.text || ''),
        seconds: Number(reply.seconds || 0),
        decodeMs: Number(reply.decodeMs || 0),
        totalMs: Date.now() - started,
      }
    } finally {
      removeQuietly(rawPath)
      removeQuietly(wavPath)
    }
  }

  /**
   * Synthesize the spoken acknowledgement through the resident TTS server.
   * The wav is cached per phrase, so only the first wake pays for synthesis.
   * @param {string} text - phrase to speak (one short sentence).
   * @returns {Promise<{ok: boolean, bytes?: Buffer, cached?: boolean, error?: string}>}
   */
  async function acknowledgeNow(text) {
    const phrase = String(text || '').trim()
    if (phrase === '') return { ok: false, error: 'empty acknowledgement text' }
    ensureTmpDir()
    const key = createHash('sha1').update(phrase).digest('hex').slice(0, 16)
    const cachePath = join(tmpDir, 'ack-' + key + '.wav')
    if (existsSync(cachePath)) {
      return { ok: true, bytes: readFileSync(cachePath), cached: true }
    }
    try {
      await ensureTts()
      const reply = await request(ttsPort, { text: phrase, out: cachePath, speed: 0.94, sid: 0 })
      if (!reply.ok) return { ok: false, error: String(reply.error || 'speech synthesis failed') }
      if (!existsSync(cachePath)) return { ok: false, error: 'speech synthesis produced no file' }
      return { ok: true, bytes: readFileSync(cachePath), cached: false }
    } catch (error) {
      return { ok: false, error: error instanceof Error ? error.message : String(error) }
    }
  }

  return {
    /** Serialize requests so one recording transcribes at a time. */
    transcribe(bytes, contentType) {
      const run = chain.then(() => transcribeNow(bytes, contentType), () => transcribeNow(bytes, contentType))
      chain = run.then(() => undefined, () => undefined)
      return run
    },
    /** Acknowledgements share the same queue: synthesis is never concurrent with ASR. */
    acknowledge(text) {
      const run = chain.then(() => acknowledgeNow(text), () => acknowledgeNow(text))
      chain = run.then(() => undefined, () => undefined)
      return run
    },
    dispose() {
      const children = [asrChild, ttsChild]
      asrChild = null
      ttsChild = null
      for (const child of children) {
        if (child === null) continue
        try { child.kill() } catch { /* already gone */ }
      }
    },
  }
}

/** Remove leftovers once at plugin load, before the first recording arrives. */
export function prepareTmpDir(workDir) {
  mkdirSync(workDir, { recursive: true })
  const now = Date.now()
  let names = []
  try {
    names = readdirSync(workDir)
  } catch {
    return
  }
  for (const name of names) {
    /* Only this plugin's own leftovers: rec-<ts>-<seq> and ack-<sha1>. */
    if (!/^(rec-|ack-)/u.test(name)) continue
    const path = join(workDir, name)
    try {
      const stat = statSync(path)
      if (!stat.isFile()) continue
      if (now - stat.mtimeMs > STALE_FILE_MS) rmSync(path, { force: true })
    } catch {
      /* ignore */
    }
  }
}
