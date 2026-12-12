/* Checks for the polish guard and reply cleanup; run with `node test-polish.mjs`. */
import { cleanReply, guarded } from './polish-bridge.js'

const guardCases = [
  /* the model copied the sentence: keep it */
  { source: '明天下午三点提醒我开会。', polished: '明天下午三点提醒我开会。', keep: true },
  /* a homophone fix is a normal edit */
  { source: '帮我把这个 t c 口的事记一下', polished: '帮我把这个 Type-C 口的事记一下。', keep: true },
  /* the model dropped a whole clause: refuse */
  { source: '记得买牛奶和鸡蛋，别忘了带钱包。', polished: '记得买牛奶和鸡蛋。', keep: false },
  /* the model invented text: refuse */
  { source: '给小明发个消息。', polished: '给小明发个消息，然后重启服务器，再检查日志。', keep: false },
  /* a number changed: refuse */
  { source: '明天 10 点叫我。', polished: '明天 11 点叫我。', keep: false },
  /* a negation disappeared: refuse */
  { source: '先别动那个文件。', polished: '先动那个文件。', keep: false },
  /* empty polish result: refuse */
  { source: '随便说点什么。', polished: '   ', keep: false },
]

let failed = 0
for (const item of guardCases) {
  const got = guarded(item.source, item.polished)
  const ok = got === item.keep
  if (!ok) failed += 1
  console.log((ok ? 'PASS' : 'FAIL') + '  keep=' + got + ' (want ' + item.keep + ')  "' + item.source + '"')
}

const cleanCases = [
  { raw: '  ```\n明天开会。\n```  ', want: '明天开会。' },
  { raw: '"明天开会。"', want: '明天开会。' },
  { raw: '第一段。\n\n\n第二段。', want: '第一段。\n第二段。' },
]
for (const item of cleanCases) {
  const got = cleanReply(item.raw)
  const ok = got === item.want
  if (!ok) failed += 1
  console.log((ok ? 'PASS' : 'FAIL') + '  cleanReply -> ' + JSON.stringify(got))
}

if (failed > 0) {
  console.log(failed + ' failed')
  process.exitCode = 1
} else {
  console.log('all passed')
}
