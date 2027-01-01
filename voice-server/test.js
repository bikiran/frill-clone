// Local check of the relay: a fake Colvy (streams a reply) and a fake Twilio
// (a WebSocket client sending ConversationRelay messages). Run: npm test
import http from 'node:http'
import crypto from 'node:crypto'
process.env.VOICE_RELAY_SECRET = 'test-secret'
const colvyCalls = []
let memos = false, turns = 0
const saved = []
const colvy = http.createServer((req, res) => {
  let body = ''
  req.on('data', c => body += c)
  req.on('end', async () => {
    const b = JSON.parse(body); colvyCalls.push({ ...b, secret: req.headers['x-relay-secret'] })
    if (b.event === 'start' && memos) { res.end('{"ok":true,"memo":"start-memo"}'); return }
    if (b.event !== 'prompt') { res.end('{"ok":true}'); return }
    if (/memo/i.test(b.said)) {
      // A Colvy that finishes the words, saves for a while, then gives the call back.
      const n = ++turns
      res.writeHead(200, { 'Content-Type': 'application/x-ndjson' })
      res.write(JSON.stringify({ t: 'text', text: `Answer ${n}.` }) + '\n')
      if (/acting/i.test(b.said)) { res.write(JSON.stringify({ t: 'memo', memo: null }) + '\n'); await new Promise(r => setTimeout(r, 300)); res.write(JSON.stringify({ t: 'memo', memo: `mid-${n}` }) + '\n') }
      if (/long/i.test(b.said)) await new Promise(r => setTimeout(r, 1500))
      res.write(JSON.stringify({ t: 'last' }) + '\n')
      await new Promise(r => setTimeout(r, 400))
      saved.push(n)
      res.end(JSON.stringify({ t: 'done', end: false, memo: `memo-${n}` }) + '\n'); return
    }
    res.writeHead(200, { 'Content-Type': 'application/x-ndjson' })
    if (/goodbye/i.test(b.said)) { res.write(JSON.stringify({ t: 'text', text: 'Thanks, bye!' }) + '\n'); res.end(JSON.stringify({ t: 'done', end: true }) + '\n'); return }
    if (/slow/i.test(b.said)) { res.write(JSON.stringify({ t: 'text', text: 'Let me check ' }) + '\n'); await new Promise(r => setTimeout(r, 1500)); res.end(JSON.stringify({ t: 'done', end: false }) + '\n'); return }
    for (const w of ['We are ', 'open until ', '5pm today.']) { res.write(JSON.stringify({ t: 'text', text: w }) + '\n'); await new Promise(r => setTimeout(r, 30)) }
    res.end(JSON.stringify({ t: 'done', end: false }) + '\n')
  })
}).listen(0)
await new Promise(r => colvy.on('listening', r))
process.env.COLVY_URL = `http://127.0.0.1:${colvy.address().port}`
const { startServer } = await import('./server.js')
const { WebSocket } = await import('ws')
const relay = startServer(0)
await new Promise(r => relay.on('listening', r))
const url = `ws://127.0.0.1:${relay.address().port}/relay`

let pass = 0, fail = 0
const ok = (c, m) => { if (c) { pass++; console.log('ok  ', m) } else { fail++; console.log('FAIL', m) } }
const pass_ = (exp = Math.floor(Date.now() / 1000) + 600, secret = 'test-secret') => {
  const p = { callRowId: 'call1', companyId: 'co1', exp: String(exp) }
  return { ...p, sig: crypto.createHmac('sha256', secret).update(`${p.callRowId}.${p.companyId}.${p.exp}`).digest('hex') }
}
const open = (params) => new Promise(resolve => {
  const ws = new WebSocket(url); const got = []; let closed = null
  ws.on('message', m => got.push(JSON.parse(String(m))))
  ws.on('close', code => { closed = code })
  ws.on('open', () => { ws.send(JSON.stringify({ type: 'setup', callSid: 'CA1', customParameters: params })); resolve({ ws, got, closedCode: () => closed }) })
})
const wait = (ms) => new Promise(r => setTimeout(r, ms))

// 1. A good pass: a prompt streams back word by word, then last:true
let c = await open(pass_())
c.ws.send(JSON.stringify({ type: 'prompt', voicePrompt: 'When do you close?', last: true }))
await wait(400)
const texts = c.got.filter(m => m.type === 'text')
ok(texts.length === 4 && texts.slice(0, 3).map(t => t.token).join('') === 'We are open until 5pm today.' && texts[3].last === true, `reply streamed in pieces then marked last (${JSON.stringify(texts)})`)
ok(colvyCalls[0]?.event === 'start' && colvyCalls[0].callRowId === 'call1' && colvyCalls[0].secret === 'test-secret', 'Colvy told the call started as soon as it connects')
const firstPrompt = colvyCalls.find(x => x.event === 'prompt')
ok(firstPrompt?.said === 'When do you close?' && firstPrompt.secret === 'test-secret' && firstPrompt.callRowId === 'call1', 'forwarded to Colvy with the secret and the call')

// 2. Caller talks over a reply: it's cut off and Colvy hears what they heard
c.ws.send(JSON.stringify({ type: 'prompt', voicePrompt: 'Something slow please', last: true }))
await wait(200)
c.ws.send(JSON.stringify({ type: 'interrupt', utteranceUntilInterrupt: 'Let me', durationUntilInterruptMs: 400 }))
await wait(1700)
ok(colvyCalls.some(x => x.event === 'interrupt' && x.heard === 'Let me'), 'interrupt reported to Colvy')
ok(!c.got.slice(4).some(m => m.type === 'text' && m.last === true), 'the cut-off reply is not finished off')

// 3. Pressing 0 → voicemail handoff
c.ws.send(JSON.stringify({ type: 'dtmf', digit: '0' }))
await wait(100)
const end = c.got.find(m => m.type === 'end')
ok(end && JSON.parse(end.handoffData).action === 'voicemail', `0 ends the session with a voicemail handoff (${JSON.stringify(end)})`)

// 4. Goodbye from Colvy ends the session
const c2 = await open(pass_())
c2.ws.send(JSON.stringify({ type: 'prompt', voicePrompt: 'ok goodbye', last: true }))
await wait(300)
const end2 = c2.got.find(m => m.type === 'end')
ok(c2.got.some(m => m.token === 'Thanks, bye!') && end2 && JSON.parse(end2.handoffData).action === 'hangup', 'goodbye: speaks then ends the session')

// 5. Partial prompts are ignored (only final speech is answered)
const before = colvyCalls.filter(x => x.event === 'prompt').length
c2.ws.send(JSON.stringify({ type: 'prompt', voicePrompt: 'hal', last: false }))
await wait(150)
ok(colvyCalls.filter(x => x.event === 'prompt').length === before, 'partial speech is not sent to Colvy')

// 6. Hang-up tells Colvy to save
c2.ws.close(); await wait(150)
ok(colvyCalls.some(x => x.event === 'closed'), 'call end reported to Colvy')

// 6b. Colvy gives the call back after each reply; it goes with the caller's next words
memos = true
const say = (c, t) => c.ws.send(JSON.stringify({ type: 'prompt', voicePrompt: t, last: true }))
const interrupt = (c, t) => c.ws.send(JSON.stringify({ type: 'interrupt', utteranceUntilInterrupt: t }))
const since = (n, ev) => colvyCalls.slice(n).filter(x => x.event === ev)
let n0 = colvyCalls.length
const m = await open(pass_())
await wait(100); say(m, 'memo one'); await wait(150)
ok(since(n0, 'prompt')[0]?.memo === 'start-memo', 'the first words carry the memo from the start of the call')
ok(m.got.filter(x => x.last === true).length === 1 && !saved.includes(turns), 'the reply is marked finished before Colvy has saved the call')
await wait(500)
ok(m.got.filter(x => x.last === true).length === 1, 'and only once')
say(m, 'memo two'); await wait(600)
ok(since(n0, 'prompt')[1]?.memo === `memo-${turns - 1}` && since(n0, 'prompt')[1].cut === undefined, 'the next words carry the newest memo')

// Talking again while Colvy is still saving: the save is left to finish, then both go together
say(m, 'memo three'); await wait(150)
say(m, 'and another memo'); await wait(30); say(m, 'please'); await wait(700)
const p4 = since(n0, 'prompt')[3]
ok(saved.includes(turns - 1) && p4?.memo === `memo-${turns - 1}` && p4.said === 'and another memo please', `words said during a save wait for it and aren't lost (${JSON.stringify(p4)})`)
await wait(300)

// Talking over a finished reply: what they heard goes with their next words, and is saved after the turn
say(m, 'memo five'); await wait(150); interrupt(m, 'Answ'); await wait(50)
ok(since(n0, 'interrupt').length === 0, 'an interruption is saved after the reply it is about, not before')
await wait(500)
ok(since(n0, 'interrupt').length === 1 && since(n0, 'interrupt')[0].heard === 'Answ', 'and then it is')
say(m, 'memo six'); await wait(700)
ok(since(n0, 'prompt').at(-1).heard === 'Answ', 'what they heard goes with their next words')

// Cut off twice while replies are still being written: nothing they said is lost
const before6 = `memo-${turns}`
say(m, 'long memo seven'); await wait(150); interrupt(m, 'Answer'); await wait(30)
say(m, 'long memo eight'); await wait(100); interrupt(m, ''); say(m, 'memo nine'); await wait(200)
const p9 = since(n0, 'prompt').at(-1)
ok(p9.said === 'memo nine' && p9.memo === before6 && JSON.stringify(p9.cut) === JSON.stringify([{ said: 'long memo seven', heard: 'Answer' }, { said: 'long memo eight', heard: '' }]), `the next words bring everything since the last memo (${JSON.stringify(p9)})`)

// Cut off during, or just after, something the AI did in the reply (took a message)
await wait(500)
say(m, 'long acting memo ten'); await wait(150); interrupt(m, 'Ans'); await wait(20); say(m, 'memo eleven'); await wait(150)
const p11 = since(n0, 'prompt').at(-1)
ok(p11.said === 'memo eleven' && !('memo' in p11) && !('cut' in p11), `cut off while it was being done: Colvy reads the call itself (${JSON.stringify(p11)})`)
await wait(500)
say(m, 'long acting memo twelve'); await wait(450); interrupt(m, 'Answer'); await wait(20); say(m, 'memo thirteen'); await wait(150)
const p13 = since(n0, 'prompt').at(-1)
ok(/^mid-/.test(p13.memo) && JSON.stringify(p13.cut) === JSON.stringify([{ said: 'long acting memo twelve', heard: 'Answer' }]), `cut off once it was done: the next words say so (${JSON.stringify(p13)})`)

// Hanging up while Colvy saves: the end of the call is written after it
m.ws.close(); await wait(50)
ok(since(n0, 'closed').length === 0, 'hanging up waits for the last reply to be saved')
await wait(500)
ok(since(n0, 'closed').length === 1, 'then the end of the call is reported')
memos = false

// 7. Bad passes are refused: wrong secret, expired, missing
for (const [label, p] of [['wrong secret', pass_(undefined, 'other')], ['expired', pass_(Math.floor(Date.now() / 1000) - 5)], ['missing', {}]]) {
  const n = colvyCalls.length
  const x = await open(p); await wait(150)
  x.ws.readyState === 1 && x.ws.send(JSON.stringify({ type: 'prompt', voicePrompt: 'hi', last: true }))
  await wait(150)
  ok(x.closedCode() === 1008 && colvyCalls.length === n, `${label} pass: connection refused, nothing sent to Colvy`)
}

// 8. Colvy down → the caller hears an apology and goes to voicemail
const port = colvy.address().port
colvy.close(); colvy.closeAllConnections?.()
await wait(100)
const c3 = await open(pass_())
c3.ws.send(JSON.stringify({ type: 'prompt', voicePrompt: 'hello', last: true }))
await wait(500)
const end3 = c3.got.find(m => m.type === 'end')
ok(c3.got.some(m => /trouble/.test(m.token || '')) && end3 && JSON.parse(end3.handoffData).action === 'voicemail', `Colvy unreachable → apology + voicemail (port ${port})`)

// 9. Health check for the host
const h = await fetch(`http://127.0.0.1:${relay.address().port}/health`).then(r => r.text())
ok(h === 'ok', 'health check answers ok')

console.log(`\n${pass} passed, ${fail} failed`)
relay.close(); process.exit(fail ? 1 : 0)
