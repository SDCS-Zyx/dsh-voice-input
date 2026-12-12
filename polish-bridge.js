/**
 * Sending-time polish for voice input.
 *
 * One dictated draft goes in, tidier text comes out. Two modes:
 *   - local: an OpenAI-compatible chat endpoint on the same machine (`llmBaseUrl`,
 *     default llama.cpp's `/v1/chat/completions`). The server may be started on
 *     demand by a launcher script (`llmScript`) and stopped after an idle window,
 *     or be left to the user (`llmScript: ''`).
 *   - api: the model DSH itself runs, through `ctx.llm.stream()`. The selection is
 *     read per request, so a model switched inside the conversation applies to the
 *     next send. A direct-key fallback exists only for hosts without the llm
 *     service (`apiKeyFile` or `DEEPSEEK_API_KEY`).
 *
 * Every run is optionally appended to `<workDir>/polish/YYYYMMDD.jsonl` (off by
 * default; the composer setting turns it on) with the original transcript and the
 * polished text, so a bad rewrite can be compared with what was actually said.
 */

import { spawn } from 'node:child_process'
import { appendFileSync, existsSync, mkdirSync, readdirSync, readFileSync, rmSync, statSync } from 'node:fs'
import { join } from 'node:path'
import { connect } from 'node:net'

/** A voice draft is short; anything longer is refused instead of sent to a model. */
const MAX_TEXT_CHARS = 4000
/** Local model: first run may load several GB of weights. */
const LOCAL_TIMEOUT_MS = 90_000
/** Cold start allowance for the local server (model load included). */
const LOCAL_START_TIMEOUT_MS = 45_000
/** API: one short rewrite. */
const API_TIMEOUT_MS = 30_000
/** After the last polish the local server is stopped if unused for this long. */
const IDLE_STOP_MS = 5 * 60 * 1000
/** Guard against one runaway generation. */
const MAX_OUTPUT_CHARS = 8000
/** Polish records are kept for two weeks; older files are deleted on load or on the next write. */
const LOG_RETENTION_MS = 14 * 24 * 60 * 60 * 1000
/** Terms the proofreader is told to normalise; configurable per deployment. */
const DEFAULT_TERMS = ['DSH', 'USB', 'Type-C', 'GitHub', 'Wi-Fi']

/** Conservative proofreading prompt: keep every fact, only fix the noise. */
function proofreadingPrompt(terms) {
  const list = terms.length === 0 ? '' : '（' + terms.join('、') + '）'
  return [
    '你是中文语音转写的校对器，只做最小的改动。规则：',
    '1. 只改错别字、同音字、专有名词' + list + '，以及补全标点。',
    '2. 其它每个字原样保留、顺序不变：不换同义词，不改语序，不增字，不删字。',
    '3. 疑问句保持疑问句，不要回答问题，不要改语气。拿不准就保持原样。',
    '示例：',
    '输入：帮我把这个 t c 口的事记一下 别忘了',
    '输出：帮我把这个 Type-C 口的事记一下，别忘了。',
    '输入：明天下午三点提醒我开会',
    '输出：明天下午三点提醒我开会。',
    '只输出整理后的文本，不要解释。',
  ].join('\n')
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms))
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

/** llama-server opens its port before the weights finish loading (it answers 503 meanwhile). */
async function ready(baseUrl) {
  try {
    const response = await fetch(baseUrl + '/health', { signal: AbortSignal.timeout(1500) })
    if (!response.ok) return false
    const data = await response.json().catch(() => null)
    return data === null || data.status === undefined || data.status === 'ok'
  } catch {
    return false
  }
}

/** Strip code fences, surrounding quotes and repeated blank lines from a model reply. */
export function cleanReply(text) {
  let out = String(text || '').trim()
  out = out.replace(/^```[a-zA-Z]*\s*/u, '').replace(/```$/u, '').trim()
  out = out.replace(/^["'“”『』「」]+/u, '').replace(/["'“”『』「」]+$/u, '').trim()
  out = out.replace(/\n{2,}/g, '\n')
  if (out.length > MAX_OUTPUT_CHARS) out = out.slice(0, MAX_OUTPUT_CHARS)
  return out
}

/**
 * A rewrite that moves too far from the draft is refused and the draft goes out
 * instead: small local models occasionally rewrite a word they should have copied.
 */
export function guarded(source, polished) {
  const norm = (s) => s.replace(/[\s，。、！？：；「」『』（）()"'“”‘’,.!?:;~…—-]/gu, '')
  const a = norm(source)
  const b = norm(polished)
  if (b === '') return false
  if (a.length >= 6 && (b.length < a.length * 0.75 || b.length > a.length * 1.3)) return false
  const numbers = (s) => (String(s).match(/\d+/gu) || []).join(',')
  if (numbers(source) !== numbers(polished)) return false
  const negations = (s) => (String(s).match(/[不没别勿未]/gu) || []).length
  if (negations(source) !== negations(polished)) return false
  return true
}

/** Local calendar day for the log file name. */
function today() {
  const now = new Date()
  const p = (n) => String(n).padStart(2, '0')
  return now.getFullYear() + p(now.getMonth() + 1) + p(now.getDate())
}

/**
 * @param {object} config - resolved bundle config.
 * @param {string} config.workDir - writable directory (polish log lives under it).
 * @param {string} [config.llmBaseUrl] - OpenAI-compatible base URL of the local model.
 * @param {number} config.llmPort - loopback port used when `llmBaseUrl` is empty.
 * @param {string} [config.llmScript] - launcher that starts the local server; '' = never spawn.
 * @param {string} [config.pwshPath] - shell used to run `llmScript`.
 * @param {string} [config.llmAccel] - 'gpu' (default) or 'cpu', passed to the launcher.
 * @param {string} [config.apiKeyFile] - optional direct-key fallback for the api mode.
 * @param {string[]} [config.polishTerms] - proper nouns the proofreader should fix.
 * @param {object} [llm] - the DSH `ctx.llm` service (stream API).
 * @param {(session?: string) => object | null} [getModel] - reads the live model selection.
 * @returns {{polish: (text: string, mode: string, log?: boolean, accel?: string, session?: string) => Promise<object>,
 *   warm: (accel?: string) => Promise<object>, dispose: () => void}}
 */
export function createPolisher(config, llm, getModel) {
  const workDir = config.workDir
  const pwsh = config.pwshPath || ''
  const llmScript = config.llmScript || ''
  const keyPath = config.apiKeyFile || ''
  const logDir = join(workDir, 'polish')
  const llmPort = config.llmPort || 18744
  const baseUrl = (config.llmBaseUrl || ('http://127.0.0.1:' + llmPort)).replace(/\/+$/u, '')
  const configAccel = config.llmAccel === 'cpu' ? 'cpu' : 'gpu'
  const configProvider = config.llmProvider || ''
  const configModel = config.llmModel || ''
  const terms = Array.isArray(config.polishTerms) ? config.polishTerms : DEFAULT_TERMS
  const systemPrompt = proofreadingPrompt(terms)

  let child = null
  let idleTimer = null
  let chain = Promise.resolve()
  let ensureGate = Promise.resolve()

  function touchIdle() {
    if (idleTimer !== null) clearTimeout(idleTimer)
    idleTimer = setTimeout(() => {
      idleTimer = null
      stopLocal()
    }, IDLE_STOP_MS)
    if (typeof idleTimer.unref === 'function') idleTimer.unref()
  }

  function stopLocal() {
    if (child === null) return
    const dying = child
    child = null
    try {
      if (llmScript !== '' && pwsh !== '') {
        const kill = spawn(pwsh, ['-NoProfile', '-File', llmScript, '-Stop'], {
          cwd: workDir, windowsHide: true, stdio: 'ignore',
        })
        kill.on('error', () => undefined)
        kill.unref()
      }
    } catch {
      /* the server may already be gone */
    }
    try {
      dying.kill()
    } catch {
      /* already exited */
    }
  }

  /** Which accelerator the running server was started with, or null when unknown. */
  function runningAccel() {
    try {
      const state = JSON.parse(readFileSync(join(workDir, 'server.json'), 'utf8'))
      if (state !== null && typeof state === 'object') {
        if (state.gpu === true) return 'gpu'
        if (state.gpu === false) return 'cpu'
      }
    } catch {
      /* no state file yet, or a torn write */
    }
    return null
  }

  async function waitPortFree() {
    for (let i = 0; i < 60; i += 1) {
      await sleep(150)
      if (!(await probe(llmPort))) return
    }
  }

  async function startLocal(accel) {
    if (llmScript === '' || pwsh === '' || !existsSync(pwsh) || !existsSync(llmScript)) return false
    if (child !== null) {
      try { child.kill() } catch { /* already gone */ }
      child = null
    }
    const args = ['-NoProfile', '-File', llmScript, '-Serve']
    if (accel === 'gpu') args.push('-Gpu')
    child = spawn(pwsh, args, { cwd: workDir, windowsHide: true, stdio: 'ignore' })
    child.on('error', () => undefined)
    child.unref()
    return waitReady()
  }

  /** Polls until the local server both listens and has the weights loaded. */
  async function waitReady() {
    const deadline = Date.now() + LOCAL_START_TIMEOUT_MS
    while (Date.now() < deadline) {
      if (await probe(llmPort)) {
        if (await ready(baseUrl)) return true
      }
      await sleep(400)
    }
    return false
  }

  async function ensureLocal(accel) {
    const wanted = accel === 'cpu' ? 'cpu' : 'gpu'
    if (await probe(llmPort)) {
      const running = runningAccel()
      if (running === null || running === wanted) {
        if (await waitReady()) {
          touchIdle()
          return
        }
      }
      stopLocal()
      await waitPortFree()
    }
    let ok = await startLocal(wanted)
    if (!ok && wanted === 'gpu') {
      /* No usable GPU (driver, Vulkan or video memory): fall back to the CPU build. */
      stopLocal()
      await waitPortFree()
      ok = await startLocal('cpu')
    }
    if (!ok) throw new Error('local polish model is not reachable (' + baseUrl + ')')
    touchIdle()
  }

  /** Starts are serialized so a pre-warm and a polish never race on the same port. */
  function ensureOnce(accel) {
    const run = ensureGate.then(() => ensureLocal(accel), () => ensureLocal(accel))
    ensureGate = run.then(() => undefined, () => undefined)
    return run
  }

  async function askLocal(text, accel) {
    await ensureOnce(accel)
    const response = await fetch(baseUrl + '/v1/chat/completions', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        model: configModel || 'local',
        messages: [
          { role: 'system', content: systemPrompt },
          { role: 'user', content: text },
        ],
        max_tokens: 400,
        temperature: 0,
        stream: false,
      }),
      signal: AbortSignal.timeout(LOCAL_TIMEOUT_MS),
    })
    if (!response.ok) throw new Error('local polish model returned HTTP ' + response.status)
    const data = await response.json()
    const content = data && data.choices && data.choices[0]
      && data.choices[0].message && data.choices[0].message.content
    if (typeof content !== 'string' || content.trim() === '') throw new Error('local polish model returned no text')
    touchIdle()
    return content
  }

  function readApiKey() {
    const fromEnv = String(process.env.DEEPSEEK_API_KEY || '').trim()
    if (fromEnv !== '') return fromEnv
    if (keyPath === '' || !existsSync(keyPath)) return ''
    try {
      return readFileSync(keyPath, 'utf8').trim()
    } catch {
      return ''
    }
  }

  /** One auxiliary completion through the DSH model service (same account as chat). */
  async function askDsh(text, session) {
    if (llm === undefined || llm === null || typeof llm.stream !== 'function') {
      throw new Error('DSH llm service is unavailable')
    }
    /* The host reads the live selection per request, so a model switched inside the
     * conversation applies to the next send. Config values pin the route instead. */
    let selection = null
    try {
      selection = typeof getModel === 'function' ? getModel(session) : null
    } catch {
      selection = null
    }
    const provider = configProvider !== ''
      ? configProvider
      : selection !== null && selection !== undefined && typeof selection.provider === 'string'
        ? selection.provider
        : ''
    const model = configModel !== ''
      ? configModel
      : selection !== null && selection !== undefined && typeof selection.model === 'string'
        ? selection.model
        : ''
    if (provider === '' || model === '') throw new Error('DSH has no model selection')
    let out = ''
    for await (const chunk of llm.stream({
      provider: provider,
      model: model,
      messages: [
        { role: 'system', content: systemPrompt },
        { role: 'user', content: text },
      ],
      maxTokens: 400,
      temperature: 0,
    })) {
      if (chunk !== null && typeof chunk === 'object'
        && chunk.type === 'text-delta' && typeof chunk.text === 'string') out += chunk.text
    }
    if (out.trim() === '') throw new Error('DSH model returned no text')
    return out
  }

  async function askApi(text, session) {
    /* Prefer the DSH model: no separate key, the same account/credits as chat. */
    if (llm !== undefined && llm !== null && typeof llm.stream === 'function') return askDsh(text, session)
    /* Only a host without the llm service reaches the direct API; that path needs
     * its own key and its own model id. */
    const key = readApiKey()
    if (key === '') throw new Error('DSH llm service is unavailable and no API key is configured')
    const response = await fetch('https://api.deepseek.com/chat/completions', {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        authorization: 'Bearer ' + key,
      },
      body: JSON.stringify({
        model: config.deepseekModel || 'deepseek-chat',
        messages: [
          { role: 'system', content: systemPrompt },
          { role: 'user', content: text },
        ],
        max_tokens: 400,
        temperature: 0,
        stream: false,
      }),
      signal: AbortSignal.timeout(API_TIMEOUT_MS),
    })
    if (!response.ok) throw new Error('API returned HTTP ' + response.status)
    const data = await response.json()
    const content = data && data.choices && data.choices[0]
      && data.choices[0].message && data.choices[0].message.content
    if (typeof content !== 'string' || content.trim() === '') throw new Error('API returned no text')
    return content
  }

  /** Remove polish records older than two weeks. */
  function pruneOldLogs() {
    let names = []
    try {
      names = readdirSync(logDir)
    } catch {
      return
    }
    const now = Date.now()
    for (const name of names) {
      /* Only files this plugin writes: YYYYMMDD.jsonl. */
      if (!/^\d{8}\.jsonl$/u.test(name)) continue
      const path = join(logDir, name)
      try {
        const stat = statSync(path)
        if (!stat.isFile()) continue
        if (now - stat.mtimeMs > LOG_RETENTION_MS) rmSync(path, { force: true })
      } catch {
        /* a locked or vanished file must not fail a send */
      }
    }
  }
  pruneOldLogs()

  function record(entry, log) {
    if (log !== true) return
    try {
      pruneOldLogs()
      mkdirSync(logDir, { recursive: true })
      appendFileSync(join(logDir, today() + '.jsonl'), JSON.stringify(entry) + '\n', 'utf8')
    } catch {
      /* the log must never fail a send */
    }
  }

  async function polishNow(text, mode, log, accel, session) {
    const source = String(text || '').trim()
    if (source === '') return { ok: false, error: 'nothing to polish' }
    if (source.length > MAX_TEXT_CHARS) return { ok: false, error: 'text too long (over ' + MAX_TEXT_CHARS + ' chars)' }
    const started = Date.now()
    try {
      const raw = mode === 'api' ? await askApi(source, session) : await askLocal(source, accel)
      const polished = cleanReply(raw)
      if (polished === '') throw new Error('polish returned nothing')
      if (!guarded(source, polished)) {
        /* Keep what was said: a rewrite this far out is more likely damage than a fix. */
        const kept = {
          ts: new Date().toISOString(), mode: mode, ms: Date.now() - started,
          ok: true, kept: true, chars: source.length, text: source, polished: polished,
        }
        record(kept, log)
        return { ok: true, text: source, mode: mode, ms: kept.ms, kept: true }
      }
      const entry = {
        ts: new Date().toISOString(), mode: mode, ms: Date.now() - started,
        ok: true, chars: source.length, text: source, polished: polished,
      }
      record(entry, log)
      return { ok: true, text: polished, mode: mode, ms: entry.ms }
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error)
      record({
        ts: new Date().toISOString(), mode: mode, ms: Date.now() - started,
        ok: false, chars: source.length, text: source, polished: '', error: message,
      }, log)
      return { ok: false, error: message }
    }
  }

  return {
    polish(text, mode, log, accel, session) {
      const wanted = accel === 'cpu' || accel === 'gpu' ? accel : configAccel
      const run = chain.then(
        () => polishNow(text, mode, log, wanted, session),
        () => polishNow(text, mode, log, wanted, session),
      )
      chain = run.then(() => undefined, () => undefined)
      return run
    },
    /** Start the local server in the background (the composer pre-warms on record start). */
    async warm(accel) {
      const wanted = accel === 'cpu' || accel === 'gpu' ? accel : configAccel
      try {
        await ensureOnce(wanted)
        return { ok: true, accel: wanted }
      } catch (error) {
        return { ok: false, error: error instanceof Error ? error.message : String(error) }
      }
    },
    dispose() {
      if (idleTimer !== null) {
        clearTimeout(idleTimer)
        idleTimer = null
      }
      stopLocal()
    },
  }
}
