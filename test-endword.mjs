/* Mirror of the end-word matcher in client.js; run with `node test-endword.mjs`. */

function normalizeWords(text) {
  return String(text || '').replace(/[\s\p{P}\p{S}]/gu, '').toLowerCase()
}

function escapeRegExp(text) {
  return String(text).replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
}

/** Split a comma/space separated alias list into words ("a, b c" -> ['a','b','c']). */
function splitAliases(text) {
  return String(text || '')
    .split(/[,，、;；\s]+/u)
    .map((part) => part.trim())
    .filter((part) => part !== '')
}

function detectEndWord(text, endWord, aliases) {
  const raw = String(text || '')
  const word = normalizeWords(endWord)
  if (word === '' || raw.trim() === '') return { hit: false, rest: raw }
  const spoken = normalizeWords(raw)
  const variants = new Set([word, ...splitAliases(aliases).map(normalizeWords)])
  for (const variant of variants) {
    if (variant === '') continue
    if (spoken === variant) return { hit: true, rest: '' }
  }
  for (const variant of variants) {
    if (variant === '') continue
    const tail = new RegExp('[\\s\\p{P}\\p{S}]*' + escapeRegExp(variant) + '[\\s\\p{P}\\p{S}]*$', 'iu')
    if (!tail.test(raw)) continue
    const rest = raw.replace(tail, '')
    if (normalizeWords(rest) !== '') return { hit: true, rest }
  }
  return { hit: false, rest: raw }
}

const cases = [
  { text: 'over', word: 'over', aliases: '', hit: true, rest: '' },
  { text: 'Over.', word: 'over', aliases: '', hit: true, rest: '' },
  { text: '帮我查一下天气 over', word: 'over', aliases: '', hit: true, rest: '帮我查一下天气' },
  { text: '帮我查一下天气，over。', word: 'over', aliases: '', hit: true, rest: '帮我查一下天气' },
  { text: '今天天气不错', word: 'over', aliases: '', hit: false, rest: '今天天气不错' },
  { text: 'over over', word: 'over', aliases: '', hit: true, rest: 'over' },
  { text: '发送', word: '发送', aliases: '', hit: true, rest: '' },
  { text: '发送', word: 'over', aliases: '', hit: false, rest: '发送' },
  /* an alias the recognizer tends to produce */
  { text: '欧沃', word: 'over', aliases: '欧沃,欧佛', hit: true, rest: '' },
  { text: '帮我订个闹钟 欧佛', word: 'over', aliases: '欧沃,欧佛', hit: true, rest: '帮我订个闹钟' },
  /* an alias must not fire on its own when it is not configured */
  { text: '欧沃', word: 'over', aliases: '', hit: false, rest: '欧沃' },
  /* empty end word disables the trigger */
  { text: 'over', word: '', aliases: '欧沃', hit: false, rest: 'over' },
]

let failed = 0
for (const item of cases) {
  const got = detectEndWord(item.text, item.word, item.aliases)
  const ok = got.hit === item.hit && normalizeWords(got.rest) === normalizeWords(item.rest)
  if (!ok) failed += 1
  console.log((ok ? 'PASS' : 'FAIL') + '  "' + item.text + '" word="' + item.word
    + '" aliases="' + item.aliases + '" -> hit=' + got.hit + ' rest="' + got.rest + '"')
}
if (failed > 0) {
  console.log(failed + ' failed')
  process.exitCode = 1
} else {
  console.log('all passed')
}
