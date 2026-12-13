import { read, endpoint } from './maps.js'
const $ = (id) => document.getElementById(id)
/** Optional group-owned mailbox for encrypted replies and meeting updates. */
export function mailbox(session, receive) {
  let active, timer
  function status(message) {
    $('sync-status').textContent = message
  }
  function stop(message = '') {
    clearTimeout(timer)
    active?.controller.abort()
    active = null
    $('connect').textContent = 'Connect'
    $('relay').disabled = false
    status(message)
  }
  async function tick(state) {
    try {
      const res = await read(state.url, { cache: 'no-store', signal: state.controller.signal })
      const packets = await res.json()
      if (!Array.isArray(packets) || packets.length > 32) throw Error()
      for (const packet of packets) {
        if (active !== state) return
        if (typeof packet !== 'string' || packet.length > 2048 || state.seen.has(packet)) continue
        if (state.seen.size >= 64) throw Error()
        state.seen.add(packet)
        try {
          await receive(packet)
        } catch {
          /* A malformed or replayed message cannot stop other replies. */
        }
      }
      if (active !== state) return
      if (Date.now() >= state.until) {
        stop('Disconnected after one hour.')
        return
      }
      timer = setTimeout(() => tick(state), 5000)
    } catch {
      if (active === state) stop('Relay unavailable. Share codes in your chat instead.')
    }
  }
  $('connect').onclick = () => {
    if (active) {
      stop('Disconnected.')
      return
    }
    const current = session()
    if (!current) {
      status('Create or open an invitation first.')
      return
    }
    try {
      const url = endpoint('relay')
      url.pathname = url.pathname.replace(/\/$/, '') + '/rooms/' + current.plan.id
      url.search = ''
      active = { url, controller: new AbortController(), until: Date.now() + 3600000, seen: new Set() }
      $('connect').textContent = 'Disconnect'
      $('relay').disabled = true
      status('Checking for encrypted messages every five seconds.')
      tick(active)
    } catch {
      status('Enter the HTTPS address of your group relay.')
    }
  }
  return {
    stop,
    async send(packet) {
      const state = active
      if (!state) return ''
      try {
        await read(state.url, { method: 'POST', body: packet, signal: state.controller.signal })
        return ' Sent to the group relay.'
      } catch {
        return ' Could not reach the relay. Share the code manually.'
      }
    },
  }
}
