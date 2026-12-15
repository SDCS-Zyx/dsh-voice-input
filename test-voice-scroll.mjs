/*
 * Voice-scroll test: `node test-voice-scroll.mjs`
 *
 * Loads the client bundle without a DOM and checks the pure scroll pieces:
 *  - the setting defaults to off and one command scrolls a fixed step;
 *  - "上"/"下" transcripts map to up/down, anything else is ignored;
 *  - leading silence is trimmed from the probe;
 *  - the command detector waits for one spoken utterance, transcribes it once,
 *    emits one fixed-step command only for 上/下, and respects the focus /
 *    recording gate.
 */
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { dirname, join } from 'node:path'

const here = dirname(fileURLToPath(import.meta.url))
const store = new Map()
const fakeWindow = {
  localStorage: {
    getItem: (key) => (store.has(key) ? store.get(key) : null),
    setItem: (key, value) => { store.set(key, String(value)) },
  },
  addEventListener() {},
  removeEventListener() {},
  setTimeout,
  clearTimeout,
  __ModuleLoader__: {
    load(registration) {
      fakeWindow.__plugin = registration.factory((name) => {
        if (name === 'react') return { createElement: () => null }
        throw new Error('unexpected module request: ' + name)
      })
    },
  },
}
const source = readFileSync(join(here, 'client.js'), 'utf8')
new Function('window', 'document', source)(fakeWindow, {})

const plugin = fakeWindow.__plugin
if (plugin === null || plugin === undefined || plugin.__voiceScroll === undefined) {
  throw new Error('client.js did not expose __voiceScroll')
}
const {
  parseScrollCommand,
  trimLeadingSilence,
  normalizeScrollPercent,
  scrollStepPxFor,
  createVoiceScrollDetector,
  defaultSettings,
} = plugin.__voiceScroll

let failed = 0
function check(name, ok, detail) {
  if (!ok) failed += 1
  console.log((ok ? 'PASS  ' : 'FAIL  ') + name + (detail === undefined ? '' : '  ' + detail))
}
const SR = 16000
function tone(amp, ms = 256) {
  const arr = new Float32Array(Math.round(SR * ms / 1000))
  arr.fill(amp)
  return arr
}
const flush = async () => {
  for (let i = 0; i < 6; i += 1) await Promise.resolve()
}

check('voice scrolling defaults to off', defaultSettings().voiceScrollEnabled === false)
check('scroll step defaults to half the visible height', defaultSettings().scrollStepPercent === 50)
check('default step is 50% of the viewport', scrollStepPxFor(900, 50) === 450 && scrollStepPxFor(800) === 400)
check('step scales with the viewport height',
  scrollStepPxFor(1000, 30) === 300 && scrollStepPxFor(600, 80) === 480)
check('step percent is clamped to 10..100',
  normalizeScrollPercent(5) === 10 && normalizeScrollPercent(200) === 100
    && normalizeScrollPercent('abc') === 50 && normalizeScrollPercent(45) === 45)
check('a tiny viewport still scrolls at least one pixel', scrollStepPxFor(1, 10) === 1)
check('input mode default is continuous dictation (unchanged)', defaultSettings().polishMode === 'off')

for (const text of ['上', '上。', '向上', '往上', '上上上', '上啊', '嗯上', '上呀']) {
  check('parse "' + text + '" -> up', parseScrollCommand(text) === 'up')
}
for (const text of ['下', '下。', '向下', '往下', '下下下', '下啊', '下吧', '嗯下']) {
  check('parse "' + text + '" -> down', parseScrollCommand(text) === 'down')
}
for (const text of ['', '好的', '拿上', '一下', '向上向下', 'Hello', 'Oh no']) {
  check('parse "' + text + '" -> ignored', parseScrollCommand(text) === null)
}

{
  const sr = 16000
  const samples = new Float32Array(Math.round(sr * 0.9))
  samples.fill(0.1, Math.round(sr * 0.4), Math.round(sr * 0.7))
  const trimmed = trimLeadingSilence(samples, sr)
  check('probe leading silence is trimmed',
    trimmed.length < samples.length * 0.6 && Math.max(...trimmed.slice(0, 2000)) > 0.05,
    'len=' + trimmed.length + '/' + samples.length)
  const silent = new Float32Array(Math.round(sr * 0.5))
  check('all-silent audio is left intact', trimLeadingSilence(silent, sr).length === silent.length)
}

function makeDetector(options = {}) {
  let nowMs = 0
  const events = { commands: [], probes: 0, allowed: true, lengths: [], resolve: null }
  const transcripts = options.transcripts === undefined ? null : options.transcripts
  const detector = createVoiceScrollDetector({
    now: () => nowMs,
    transcribe: async (samples) => {
      events.probes += 1
      events.lengths.push(samples.length)
      if (options.deferred === true) {
        return new Promise((resolve) => { events.resolve = resolve })
      }
      if (transcripts !== null) return transcripts[Math.min(events.probes - 1, transcripts.length - 1)]
      return options.transcript === undefined ? '上。' : options.transcript
    },
    onCommand: (direction) => { events.commands.push(direction) },
    isAllowed: () => events.allowed,
  })
  return { detector, events, setNow: (value) => { nowMs = value } }
}

{
  const { detector, events, setNow } = makeDetector()
  setNow(0)
  detector.block(tone(0.1, 100), SR)
  setNow(100)
  detector.block(tone(0.001), SR)
  setNow(356)
  detector.block(tone(0.001), SR)
  await flush()
  check('a tiny blip under the minimum speech length does nothing',
    events.probes === 0 && events.commands.length === 0 && detector.snapshot().phase === 'idle')
}

{
  const { detector, events, setNow } = makeDetector()
  setNow(0)
  detector.block(tone(0.1), SR)
  setNow(256)
  detector.block(tone(0.001), SR)
  await flush()
  check('one spoken "上" sends one probe and scrolls once', events.probes === 1 && events.commands.length === 1,
    JSON.stringify(events.commands))
  check('"上" maps to up', events.commands[0] === 'up')
  check('the detector is ready again after the command', detector.snapshot().phase === 'idle')
}

{
  const { detector, events, setNow } = makeDetector({ transcript: '下。' })
  setNow(0)
  detector.block(tone(0.1), SR)
  setNow(256)
  detector.block(tone(0.001), SR)
  await flush()
  check('one spoken "下" maps to down', events.commands.length === 1 && events.commands[0] === 'down')
}

{
  const { detector, events, setNow } = makeDetector({ transcript: '好的。' })
  setNow(0)
  detector.block(tone(0.1), SR)
  setNow(256)
  detector.block(tone(0.001), SR)
  await flush()
  check('non-command speech never scrolls', events.probes === 1 && events.commands.length === 0
    && detector.snapshot().phase === 'idle')
}

{
  const { detector, events, setNow } = makeDetector({ transcripts: ['上。', '下。'] })
  for (let turn = 0; turn < 2; turn += 1) {
    setNow(turn * 1000)
    detector.block(tone(0.1), SR)
    setNow(turn * 1000 + 256)
    detector.block(tone(0.001), SR)
    await flush()
  }
  check('two utterances produce two fixed-step commands',
    events.probes === 2 && events.commands.length === 2
      && events.commands[0] === 'up' && events.commands[1] === 'down',
    JSON.stringify(events.commands))
}

{
  const { detector, events, setNow } = makeDetector()
  for (let i = 0; i < 8; i += 1) {
    setNow(i * 256)
    detector.block(tone(0.1), SR)
    await flush()
  }
  check('a long drawn-out sound does not scroll before it ends', events.probes === 0 && events.commands.length === 0)
  setNow(8 * 256)
  detector.block(tone(0.001), SR)
  await flush()
  check('a long drawn-out sound scrolls exactly once when it ends',
    events.probes === 1 && events.commands.length === 1 && events.commands[0] === 'up')
  check('the whole utterance is sent once (capped at the max window)',
    events.lengths[0] > SR * 1.5 && events.lengths[0] <= SR * 4.6,
    'samples=' + events.lengths[0])
}

{
  const { detector, events, setNow } = makeDetector({ deferred: true })
  setNow(0)
  detector.block(tone(0.1), SR)
  setNow(256)
  detector.block(tone(0.001), SR)
  await flush()
  check('the detector is probing after the sound ends', detector.snapshot().phase === 'probing' && events.probes === 1)
  setNow(512)
  detector.block(tone(0.1), SR)
  setNow(768)
  detector.block(tone(0.001), SR)
  await flush()
  check('speech while a probe is in flight is ignored', events.probes === 1 && events.commands.length === 0)
  events.resolve('上。')
  await flush()
  check('the in-flight result still yields one command', events.commands.length === 1 && events.commands[0] === 'up')
}

{
  const { detector, events, setNow } = makeDetector()
  events.allowed = false
  setNow(0)
  detector.block(tone(0.1), SR)
  setNow(256)
  detector.block(tone(0.001), SR)
  await flush()
  check('while recording / unfocused the detector stays quiet',
    events.probes === 0 && events.commands.length === 0 && detector.snapshot().phase === 'idle')
}

{
  const { detector, events, setNow } = makeDetector({ deferred: true })
  setNow(0)
  detector.block(tone(0.1), SR)
  setNow(256)
  detector.block(tone(0.001), SR)
  await flush()
  events.allowed = false
  detector.block(tone(0.001), SR)
  events.allowed = true
  events.resolve('上。')
  await flush()
  check('losing focus while probing cancels the pending scroll', events.commands.length === 0)
}

console.log(failed === 0 ? 'all passed' : failed + ' failed')
process.exit(failed === 0 ? 0 : 1)
