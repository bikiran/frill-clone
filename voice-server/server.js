// Colvy voice relay — the always-on piece of the AI phone agent.
//
// Twilio ConversationRelay holds a WebSocket open for the whole call: it sends
// what the caller says (already turned into text) and reads aloud whatever text
// we send back. Vercel can't hold WebSockets, so this small server does, and
// forwards each turn to Colvy (POST /api/phone-agent/relay), streaming Colvy's
// reply back to Twilio word by word. All the business logic stays in Colvy;
// this server only needs Colvy's address and a shared secret.
//
// Env: COLVY_URL (https://colvy.com), VOICE_RELAY_SECRET (same as on Vercel), PORT.

import http from 'node:http'
import crypto from 'node:crypto'
import { WebSocketServer } from 'ws'

const PORT = Number(process.env.PORT || 8080)
const COLVY_URL = String(process.env.COLVY_URL || 'https://colvy.com').replace(/\/$/, '')
const SECRET = process.env.VOICE_RELAY_SECRET || ''
if (!SECRET) console.warn('[relay] VOICE_RELAY_SECRET is not set — every call will be refused')

const sleep = (ms) => new Promise(r => setTimeout(r, ms))
const log = (...a) => console.log(new Date().toISOString(), ...a)

// The pass Colvy put in the call's TwiML: valid for this call, for an hour.
export function passOk(p, now = Date.now()) {
  if (!SECRET || !p?.callRowId || !p?.companyId || !p?.exp || !p?.sig) return false
  if (Number(p.exp) * 1000 < now) return false
  const want = crypto.createHmac('sha256', SECRET).update(`${p.callRowId}.${p.companyId}.${p.exp}`).digest('hex')
  const a = Buffer.from(String(p.sig)), b = Buffer.from(want)
  return a.length === b.length && crypto.timingSafeEqual(a, b)
}

function colvy(event, call, extra = {}, signal) {
  return fetch(`${COLVY_URL}/api/phone-agent/relay`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'x-relay-secret': SECRET },
    body: JSON.stringify({ event, callRowId: call.callRowId, companyId: call.companyId, ...extra }),
    signal,
  })
}

export function handleConnection(ws) {
  let call = null            // { callRowId, companyId } once the pass checks out
  let turn = null            // the reply being worked out: { ctrl, said, memo, cut, spoken, finished }
  let memo = null            // the call as Colvy last gave it back (sealed: only Colvy can read it)
  let cut = []               // since that memo: what they said, and heard back, in replies they talked over
  let heard                  // what they heard of the last finished reply, when they talked over it
  let waiting = ''           // what they've said that hasn't been sent yet
  let prompts = 0
  const send = (o) => { if (ws.readyState === 1) ws.send(JSON.stringify(o)) }
  const endWith = (action) => send({ type: 'end', handoffData: JSON.stringify({ action }) })

  // Once a reply's words are finished, Colvy is only saving the call. That's
  // left to finish (it's never cut off), and brings back an up-to-date memo.
  const saving = (ms) => (turn?.spoken ? Promise.race([turn.finished, sleep(ms)]) : Promise.resolve())
  // Stop a reply still being written. The next one picks up from the call as it
  // was before this one, with what was said since. Without a memo it can't:
  // Colvy then reads the call from the database. True when a reply was stopped.
  function cutOff(heardOfIt = '') {
    if (!turn || turn.spoken) return false
    turn.ctrl.abort()
    memo = turn.memo
    heard = turn.heard
    cut = memo ? [...turn.cut, { said: turn.said, heard: heardOfIt }] : []
    turn = null
    return true
  }

  async function reply(words) {
    const mine = ++prompts
    const t0 = Date.now()
    waiting = waiting ? `${waiting} ${words}` : words
    cutOff()
    await saving(1500)
    if (mine !== prompts) return   // they said more meanwhile: it goes together
    const said = waiting
    waiting = ''
    const ctrl = new AbortController()
    let finish
    const me = { ctrl, said, memo, heard, cut, spoken: false, finished: new Promise(r => { finish = r }) }
    turn = me
    const extra = { said, n: mine, ...(memo ? { memo, ...(heard !== undefined ? { heard } : {}), ...(cut.length ? { cut } : {}) } : {}) }
    memo = null
    heard = undefined
    cut = []
    let firstAt = 0
    const wordsDone = () => { if (!me.spoken) { me.spoken = true; send({ type: 'text', token: '', last: true }) } }
    try {
      const res = await colvy('prompt', call, extra, ctrl.signal)
      if (!res.ok || !res.body) throw new Error(`Colvy answered ${res.status}`)
      const reader = res.body.getReader()
      const dec = new TextDecoder()
      let buf = ''
      for (;;) {
        const { value, done } = await reader.read()
        if (done) break
        buf += dec.decode(value, { stream: true })
        let nl
        while ((nl = buf.indexOf('\n')) >= 0) {
          const line = buf.slice(0, nl).trim()
          buf = buf.slice(nl + 1)
          if (!line) continue
          let m
          try { m = JSON.parse(line) } catch { continue }
          if (m.t === 'text' && m.text) {
            if (!firstAt) { firstAt = Date.now(); log('[relay] first words after', firstAt - t0, 'ms', call.callRowId) }
            send({ type: 'text', token: m.text, last: false })
          } else if (m.t === 'memo') {
            // What the call knows changed mid-reply (a message taken, say). It
            // already counts what came with these words.
            if (turn === me) { me.memo = m.memo || null; me.heard = undefined; me.cut = [] }
          } else if (m.t === 'last') {
            wordsDone()
          } else if (m.t === 'done') {
            wordsDone()
            if (turn === me && m.memo) memo = m.memo
            if (m.end) endWith(m.voicemail ? 'voicemail' : 'hangup')
          }
        }
      }
    } catch (e) {
      if (ctrl.signal.aborted) return
      log('[relay] turn failed', call?.callRowId, e?.message || e)
      if (me.spoken) return   // the caller has their answer; only the save was lost sight of
      send({ type: 'text', token: 'Sorry, I’m having trouble on my end, so I’ll pass you to voicemail.', last: true })
      endWith('voicemail')
    } finally {
      if (turn === me) turn = null
      finish()
    }
  }

  ws.on('message', (raw) => {
    let msg
    try { msg = JSON.parse(String(raw)) } catch { return }
    if (msg.type === 'setup') {
      const p = msg.customParameters || {}
      if (!passOk(p)) { log('[relay] refused a call with a bad pass', msg.callSid || ''); ws.close(1008, 'forbidden'); return }
      call = { callRowId: p.callRowId, companyId: p.companyId }
      log('[relay] call connected', call.callRowId)
      // Colvy loads what the agent needs to know while the greeting plays.
      colvy('start', call)
        .then(r => r.json())
        .then(r => { if (!prompts && r?.memo) memo = r.memo })
        .catch(e => log('[relay] start failed', call.callRowId, e?.message || e))
      return
    }
    if (!call) return
    if (msg.type === 'prompt' && msg.last !== false) {
      const said = String(msg.voicePrompt || '').trim()
      if (said) reply(said)   // never rejects: it deals with its own failures
    } else if (msg.type === 'interrupt') {
      const said = msg.utteranceUntilInterrupt || ''
      // Stopped mid-reply: what they heard goes with their next words.
      if (cutOff(said) && memo) return
      if (turn || memo) heard = said
      // Saved too, once the reply it's about has been.
      saving(3000).then(() => colvy('interrupt', call, { heard: said })).catch(() => {})
    } else if (msg.type === 'dtmf' && String(msg.digit) === '0') {
      cutOff()
      endWith('voicemail')
    } else if (msg.type === 'error') {
      log('[relay] Twilio reported an error', call.callRowId, msg.description)
    }
  })
  ws.on('close', () => {
    prompts++
    cutOff()
    // After the last reply's save, so the end of the call isn't written over it.
    if (call) saving(3000).then(() => colvy('closed', call)).catch(() => {})
  })
}

export function startServer(port = PORT) {
  const server = http.createServer((req, res) => {
    if (req.url === '/health' || req.url === '/') { res.writeHead(200, { 'Content-Type': 'text/plain' }); res.end('ok'); return }
    res.writeHead(404); res.end()
  })
  const wss = new WebSocketServer({ server, path: '/relay' })
  wss.on('connection', handleConnection)
  server.listen(port, () => log(`[relay] listening on ${port}, Colvy at ${COLVY_URL}`))
  return server
}

if (process.argv[1] && import.meta.url === new URL(`file://${process.argv[1]}`).href) startServer()
