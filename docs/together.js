import { mailbox } from './room.js'
import { newKey, seal, open, validatePlan, mergeReply, calendar } from './session.js'
import { decode } from './lib/geohash/core.js'
const $ = (id) => document.getElementById(id)
const row = (p, sharedHash) => [sharedHash(p), p.mode, p.maxTimeMinutes, p.weight ?? 1]
const place = (v) => [v.name.replace(/[\u0000-\u001f]/g, ' ').slice(0, 100), v.lat, v.lon, v.venueType]
const unpack = ([name, lat, lon, venueType]) => ({ name, lat, lon, venueType })
const traveller = ([geohash, mode, maxTimeMinutes, weight], i) => ({
  geohash,
  mode,
  maxTimeMinutes,
  weight,
  label: 'ABCDE'[i],
  ...decode(geohash),
})
const meetingTime = () => Date.parse($('when').value) || 0
async function copy(text) {
  try {
    await navigator.clipboard.writeText(text)
    return 'Copied'
  } catch {
    window.prompt('Copy this code or link', text)
    return 'Ready'
  }
}
async function link(plan, secret, kind) {
  const url = new URL(location.href)
  url.search = ''
  url.hash = kind + '=' + secret + '.' + (await seal(plan, secret, kind))
  return url.href
}
function snapshot(state) {
  const { points, ranked, selected, votes, sharedHash, destinationId } = state
  const places = ranked.map((r) => r.venue)
  return validatePlan({
    people: points.map((p) => row(p, sharedHash)),
    // An exact calculated centre could reveal a private start to another traveller.
    places: places.map((v) => place(v.venueType === 'centroid' ? { ...v, ...decode(sharedHash(v)) } : v)),
    choice: places.length ? selected : -1,
    votes: points.map((p) => places.findIndex((v) => votes.get(p) === destinationId(v))),
    fairness: $('fairness').value,
    when: meetingTime(),
    id: newKey(),
    rev: 1,
  })
}
/** Client-held session with independently encrypted, replay-checked replies. */
export function collaboration({ current, restore, append }) {
  let host,
    guest,
    chosen,
    confirmed,
    ics,
    meetingMarker,
    sequence = 0
  const relay = mailbox(
    () => host || guest,
    async (packet) => {
      if (host && packet.startsWith('r.')) await collect('rv1.' + packet.slice(2))
      if (!host && guest && packet.startsWith('m.')) {
        const session = guest
        const data = await open(packet.slice(2), session.secret, 'meeting')
        if (
          session !== guest ||
          data.id !== session.plan.id ||
          !Number.isSafeInteger(data.at) ||
          data.at <= (session.updated || 0)
        )
          return
        validatePlan({
          ...session.plan,
          places: [data.place],
          votes: session.plan.votes.map(() => -1),
          when: data.when,
          choice: 0,
        })
        const text = publish(data.place, data.when)
        session.updated = data.at
        $('arrival').textContent = 'Meeting update · ' + text
        $('sync-status').textContent = 'Group update · ' + text
      }
    },
  )
  function clearMeeting() {
    confirmed = null
    $('confirmed').hidden = true
    $('meeting').textContent = ''
    if (ics) URL.revokeObjectURL(ics)
  }
  function reset() {
    relay.stop()
    meetingMarker?.remove()
    sequence++
    host = guest = chosen = null
    $('when').value = $('incoming').value = ''
    $('response').hidden = true
    $('invite-qr').replaceChildren()
    for (const key of ['invited', 'replied', 'merged']) $(key).textContent = ''
    clearMeeting()
  }
  $('when').onchange = clearMeeting
  $('invite').onclick = async () => {
    const state = current()
    if (!state.points.length) {
      $('invited').textContent = 'Add your first traveller to invite friends.'
      return
    }
    if (!state.custom) {
      $('invited').textContent = 'Use Your group to invite friends.'
      return
    }

    const epoch = ++sequence
    try {
      const plan = snapshot(state),
        secret = newKey()
      const url = await link(plan, secret, 'invite')
      if (epoch !== sequence) return
      relay.stop()
      host = { plan, secret, seen: [] }
      $('response').hidden = true
      guest = null
      $('collect').open = true
      $('invited').textContent =
        (await copy(url)) +
        ' · Send privately. Keep this tab open to collect replies. A new invitation replaces the previous one.'
      $('invite-qr').replaceChildren()
      const { qrImage } = await import('./qr.js')
      if (epoch === sequence)
        try {
          $('invite-qr').append(qrImage(url, 'Encrypted invitation'))
        } catch {
          $('invited').textContent += ' Too large for a QR code.'
        }
    } catch {
      $('invited').textContent = 'Invitation unavailable. Use a secure browser and a smaller shortlist.'
    }
  }
  function people(points) {
    if (!guest) return
    const select = $('my-person')
    select.replaceChildren()
    for (const [i, p] of points.entries())
      if (!guest.original.has(p))
        select.add(new Option(p.label + ' · ' + (p.origin || p.geohash || 'Map pin'), String(i)))
    $('reply').disabled = !select.length
  }
  $('reply').onclick = async () => {
    try {
      const { points, sharedHash } = current()
      const p = points[+$('my-person').value]
      if (!guest || !p || guest.original.has(p)) throw Error()
      const { id, rev } = guest.plan
      const code = await seal(
        { id, rev, token: guest.token, person: row(p, sharedHash), vote: +$('my-vote').value },
        guest.secret,
        'reply',
      )
      const result = await copy('rv1.' + code)
      $('replied').textContent =
        result +
        ' · Share with the organiser. Approximate start, travel settings and vote only.' +
        (await relay.send('r.' + code))
    } catch {
      $('replied').textContent = 'Add yourself to the group first.'
    }
  }
  $('merge').onclick = () => {
    const incoming = $('incoming').value.trim()
    $('incoming').value = ''
    return collect(incoming)
  }
  async function collect(incoming) {
    const session = host
    if (!session) {
      $('merged').textContent = 'Open the tab that created the invitation.'
      return
    }
    try {
      if (!incoming.startsWith('rv1.')) throw Error()
      const response = await open(incoming.slice(4), session.secret, 'reply')
      if (host !== session) throw Error()
      const merged = mergeReply(session.plan, response, session.seen)
      const { points, custom } = current()
      if (!custom || points.length >= 5) throw Error()
      const next = traveller(merged.people.at(-1), points.length)
      next.label = [...'ABCDE'].find((c) => !points.some((p) => p.label === c))
      session.seen.push(response.token)
      await append(next, response.vote >= 0 ? unpack(session.plan.places[response.vote]) : null)
      $('merged').textContent =
        'Added ' + next.label + ' and updated the group. Send an updated invitation after collecting replies.'
    } catch {
      $('merged').textContent = 'Invalid, duplicate or outdated reply, or the group is full.'
    }
  }
  function publish(place, when) {
    clearMeeting()
    const [name, lat, lon] = place
    const text =
      name + ' · ' + new Date(when).toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' })
    confirmed = { place, when }
    $('meeting').textContent = text
    ics = URL.createObjectURL(new Blob([calendar(place, when)], { type: 'text/calendar' }))
    $('calendar').href = ics
    $('navigate').href =
      'https://www.openstreetmap.org/?mlat=' + lat + '&mlon=' + lon + '#map=17/' + lat + '/' + lon
    $('confirmed').hidden = false
    return text
  }
  $('finalise').onclick = () => {
    if (!chosen || !current().custom) {
      $('meeting').textContent = 'Choose a destination for your group first.'
      return
    }
    const when = meetingTime()
    if (when < Date.now()) {
      $('meeting').textContent = 'Choose a future date and time.'
      return
    }
    publish(place(chosen), when)
    if (host) {
      const snapshot = confirmed
      const session = host
      seal({ ...snapshot, id: session.plan.id, at: Date.now() }, session.secret, 'meeting').then(
        async (code) => {
          if (confirmed === snapshot && host === session) {
            const result = await relay.send('m.' + code)
            if (confirmed === snapshot) $('meeting').textContent += result
          }
        },
      )
    }
  }
  $('send-meeting').onclick = async () => {
    if (!confirmed) return
    const url = await link(confirmed, newKey(), 'meet')
    $('meeting').textContent += ' · ' + (await copy(url)) + ' destination and time only.'
  }
  return {
    people,
    reset,
    selected(v) {
      if (chosen !== v) clearMeeting()
      chosen = v
    },
    async restore() {
      const params = new URLSearchParams(location.hash.slice(1))
      const kind = params.has('invite') ? 'invite' : params.has('meet') ? 'meet' : null
      if (!kind) return false
      history.replaceState(null, '', location.pathname)
      const arrival = $('arrival')
      arrival.hidden = false
      try {
        const pieces = params.get(kind).split('.')
        if (pieces.length !== 2) throw Error()
        const [secret, packet] = pieces
        const body = await open(packet, secret, kind)
        if (kind === 'meet') {
          const { place, when } = body
          validatePlan({
            places: [place],
            when,
            people: [['u', 'walk', 1, 1]],
            choice: 0,
            votes: [-1],
            fairness: 'min_max',
            id: newKey(),
            rev: 1,
          })
          if (!when) throw Error()
          await restore({ fairness: 'min_max' }, [], [], new Map())
          window._map.setView([place[1], place[2]], 15)
          const title = document.createElement('span')
          title.textContent = place[0]
          meetingMarker = L.circleMarker([place[1], place[2]], { radius: 10, color: '#de422a' })
            .bindTooltip(title, { permanent: true })
            .addTo(window._map)
          arrival.textContent = 'Confirmed · ' + publish(place, when)
          const go = document.createElement('button')
          go.textContent = 'Calendar & directions ↓'
          go.onclick = () => $('decision').scrollIntoView({ block: 'center' })
          arrival.append(go)
        } else {
          const plan = validatePlan(body)
          const starting = plan.people.map(traveller)
          const places = plan.places.map(unpack)
          const votes = new Map()
          plan.votes.forEach((v, i) => {
            if (v >= 0) votes.set(starting[i], current().destinationId(places[v]))
          })
          guest = { plan, secret, original: new Set(starting), token: newKey() }
          $('my-vote').replaceChildren(new Option('No preference', '-1'))
          places.forEach((v, i) => $('my-vote').add(new Option(v.name, String(i))))
          $('response').hidden = false
          if (plan.when) {
            const d = new Date(plan.when)
            $('when').value = new Date(plan.when - d.getTimezoneOffset() * 60000).toISOString().slice(0, 16)
          }
          await restore(plan, starting, places, votes)
          arrival.textContent =
            starting.length >= 5
              ? 'Shared plan · All five places are filled.'
              : 'You’re invited. Add yourself, set your travel preferences, then copy your reply below.'
          const go = document.createElement('button')
          go.textContent = 'Reply & vote ↓'
          go.onclick = () => $('response').scrollIntoView({ block: 'center' })
          arrival.append(go)
        }
        $('planner').scrollIntoView()
        return true
      } catch {
        arrival.textContent = 'Invalid or damaged invitation. Ask for a new link.'
        return false
      }
    },
  }
}
