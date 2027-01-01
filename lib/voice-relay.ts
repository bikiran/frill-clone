// The real-time voice server (voice-server/): is it set up, and is it there?
//
// Twilio connects a caller to it straight after we hand the call over. If the
// server is down, Twilio ends the call on the spot (64102) with "an application
// error has occurred", and never comes back to us (not even to <Connect
// action>), so there's nothing to fall back to by then. So it's checked first,
// by opening the same connection Twilio would. With no answer, the AI takes the
// call turn by turn, which doesn't need the server (lib/phone-agent).
import http from 'node:http'
import https from 'node:https'
import { randomBytes } from 'node:crypto'

export function relayConfigured(): boolean {
  return !!(process.env.VOICE_RELAY_URL && process.env.VOICE_RELAY_SECRET)
}

// A caller is waiting, so not for long.
const TIMEOUT_MS = 1500
// Calls close together share an answer; kept short, so the AI goes back to
// real-time soon after the server does.
const KEEP_MS = 15_000

let last: { url: string; at: number; up: boolean } | null = null
let asking: { url: string; up: Promise<boolean> } | null = null

/** Opens a WebSocket to the address and closes it again: true if the server took it. Never throws. */
function opens(url: string, timeoutMs: number): Promise<boolean> {
  return new Promise(resolve => {
    let req: http.ClientRequest | null = null
    let done = false
    const finish = (up: boolean) => {
      if (done) return
      done = true
      clearTimeout(timer)
      resolve(up)
      if (!up) req?.destroy()
    }
    const timer = setTimeout(() => finish(false), timeoutMs)
    try {
      const u = new URL(url)
      if (u.protocol !== 'wss:' && u.protocol !== 'ws:') return finish(false)
      const secure = u.protocol === 'wss:'
      req = (secure ? https : http).request({
        hostname: u.hostname, port: u.port || (secure ? 443 : 80), path: `${u.pathname}${u.search}`, agent: false,
        headers: { Connection: 'Upgrade', Upgrade: 'websocket', 'Sec-WebSocket-Version': '13', 'Sec-WebSocket-Key': randomBytes(16).toString('base64') },
      })
      req.on('upgrade', (_res, socket) => {
        socket.on('error', () => {})
        // A proper goodbye: an empty, masked close frame.
        socket.end(Buffer.from([0x88, 0x80, 0, 0, 0, 0]))
        setTimeout(() => socket.destroy(), 500).unref?.()
        finish(true)
      })
      // An ordinary web answer (404, 502, "application not found") isn't a voice server.
      req.on('response', res => { res.resume(); finish(false) })
      req.on('error', () => finish(false))
      req.end()
    } catch { finish(false) }
  })
}

/** Can a caller be connected to the real-time voice server right now? */
export async function relayUp(): Promise<boolean> {
  if (!relayConfigured()) return false
  const url = process.env.VOICE_RELAY_URL!
  if (last && last.url === url && Date.now() - last.at < KEEP_MS) return last.up
  if (asking?.url === url) return asking.up
  const up = opens(url, TIMEOUT_MS).then(ok => {
    last = { url, at: Date.now(), up: ok }
    asking = null
    if (!ok) console.error('[phone agent] the real-time voice server isn’t answering (VOICE_RELAY_URL): calls are answered turn by turn until it does')
    return ok
  })
  asking = { url, up }
  return up
}
