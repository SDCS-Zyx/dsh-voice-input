/*
 * Wake-window decision test: `node test-wake-away.mjs`
 *
 * Loads the client bundle without a DOM and checks the pure wake-action matrix:
 * the regular foreground window, one window covered by another app (opt-in
 * raises and records in the current conversation), and a tray/hidden/minimized
 * window (opt-in raises and opens a new conversation). With the opt-in off
 * neither away state does anything.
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
if (plugin === null || plugin === undefined || plugin.__wakeControl === undefined) {
  throw new Error('client.js did not expose __wakeControl')
}
const { wakeActionFor, viewFromHostState, defaultSettings } = plugin.__wakeControl

let failed = 0
function check(name, ok, detail) {
  if (!ok) failed += 1
  console.log((ok ? 'PASS  ' : 'FAIL  ') + name + (detail === undefined ? '' : '  ' + detail))
}
function same(actual, expected) {
  return JSON.stringify(actual) === JSON.stringify(expected)
}

check('new-session-when-away defaults to off', defaultSettings().wakeNewSessionWhenAway === false)

check('visible + focused -> record in the current conversation, no raise',
  same(wakeActionFor({ visibility: 'visible', focused: true }, false), { action: 'record', raise: false }))
check('visible + focused with the opt-in on stays on the current conversation',
  same(wakeActionFor({ visibility: 'visible', focused: true }, true), { action: 'record', raise: false }))

check('visible + covered by another app, opt-in off -> ignore everything',
  same(wakeActionFor({ visibility: 'visible', focused: false }, false), { action: 'ignore', raise: false }))
check('visible + covered by another app, opt-in on -> raise and record in the current conversation, no new conversation',
  same(wakeActionFor({ visibility: 'visible', focused: false }, true), { action: 'record', raise: true }))

for (const focused of [false, true]) {
  check('tray/hidden window (' + (focused ? 'stale focus' : 'no focus') + '), opt-in off -> ignore everything',
    same(wakeActionFor({ visibility: 'hidden', focused }, false), { action: 'ignore', raise: false }))
  check('tray/hidden window (' + (focused ? 'stale focus' : 'no focus') + '), opt-in on -> raise, new conversation, then record',
    same(wakeActionFor({ visibility: 'hidden', focused }, true), { action: 'new-session', raise: true }))
}
check('a missing view is treated as hidden and the opt-in still applies',
  same(wakeActionFor(null, false), { action: 'ignore', raise: false }))
check('a missing view with the opt-in on -> raise, new conversation, then record',
  same(wakeActionFor(null, true), { action: 'new-session', raise: true }))

const fallback = { visibility: 'hidden', focused: false }
check('host state foreground maps to visible + focused',
  same(viewFromHostState('foreground', fallback), { visibility: 'visible', focused: true }))
check('host state visible (covered by another app) maps to visible + unfocused',
  same(viewFromHostState('visible', fallback), { visibility: 'visible', focused: false }))
check('host state hidden (tray/minimized) maps to hidden',
  same(viewFromHostState('hidden', fallback), { visibility: 'hidden', focused: false }))
check('an unknown host state keeps the page fallback',
  same(viewFromHostState('bogus', fallback), fallback))

console.log(failed === 0 ? 'all passed' : failed + ' failed')
process.exit(failed === 0 ? 0 : 1)
