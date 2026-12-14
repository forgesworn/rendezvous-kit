// Web host for the navigation core. This file wires the screen, consent and
// platform services to core.wasm; it makes no routing or guidance decisions.
import { loadCore } from './core.js'
import {
  serviceBase,
  request,
  gunzip,
  watchLocation,
  currentLocation,
  localVoice,
  saveJourney,
  readJourney,
  forgetJourney,
  installShell,
} from './host.js'
import { drawMap } from './map.js'

const $ = (id) => document.getElementById(id)
const service = serviceBase()
const core = await loadCore()
const voice = localVoice()

const state = {
  to: null,
  from: null,
  plan: null,
  request: null,
  summary: [],
  selected: 0,
  traffic: null,
  trafficTimer: 0,
  trafficRound: 0,
  journey: null,
  info: null,
  session: null,
  stopWatch: null,
  noFix: 0,
  lastFix: null,
  voiceOn: false,
  allowed: new Set(),
}

// ---------- Formatting ----------
const distance = (m) => (m < 1000 ? Math.max(10, Math.round(m / 10) * 10) + ' m' : (m / 1000).toFixed(m < 10000 ? 1 : 0) + ' km')
const duration = (minutes) => {
  const total = Math.max(1, Math.round(minutes))
  const h = Math.floor(total / 60)
  return h ? h + ' h ' + (total % 60) + ' min' : total + ' min'
}
const clock = (ms) => new Date(ms).toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit' })
const ago = (ms) => {
  const min = Math.max(0, Math.round((Date.now() - ms) / 60000))
  return min < 1 ? 'just now' : min < 90 ? min + ' min ago' : Math.round(min / 60) + ' hours ago'
}
const when = (ms) =>
  new Date(ms).toLocaleString('en-GB', { weekday: 'short', day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' })
function show(section) {
  for (const id of ['plan', 'routes', 'guide']) $(id).hidden = id !== section
  document.body.dataset.view = section
}
function element(tag, props = {}, ...children) {
  const node = document.createElement(tag)
  Object.assign(node, props)
  node.append(...children.filter((c) => c !== null && c !== undefined && c !== false))
  return node
}

// ---------- Consent ----------
// Each kind of disclosure is explained before its first use on this page.
// A refusal is never remembered as consent; nothing is stored between visits.
const disclosures = {
  postcode: (area) => [
    'Look up a postcode',
    'Download the postcode list for area ' + area + ' from ' + service.host + '. Only the area letters are sent; the full postcode is matched on this device. The server also sees your IP address.',
  ],
  location: () => [
    'Use your location',
    'Read this device’s position to set the start. It stays on this device unless you then ask for routes, which sends the start point.',
  ],
  route: () => [
    'Find routes online',
    'Send the start and destination to ' + service.host + ' to calculate road routes. The server receives your IP address and these two points. Repeated requests can reveal your movement. Comparing the routes then happens on this device.',
  ],
  traffic: () => [
    'Check traffic reports',
    'Download two shared files from ' + service.host + ': current Traffic Wales reports and the daily Scottish road works register. Everyone receives the same files and no route details are sent. Reports are matched to your routes on this device. Welsh reports expire after 20 minutes, and each Scottish entry when its works end.',
  ],
  follow: () => [
    'Follow with your location',
    'Use this device’s position to guide you. Positions are processed on this device and never uploaded. Location stops when you press Stop or arrive.',
  ],
  reroute: () => [
    'New route from here',
    'Send your current position and the destination to ' + service.host + ' for a new route. Each new route reveals where you are.',
  ],
  save: () => [
    'Save for offline use',
    'Keep this route on this device until you delete it. The app also stores its own files so it opens without a connection. A different route still needs a connection.',
  ],
}
function ask(kind, ...args) {
  // A postcode lookup names its area, so each area is asked about separately.
  const key = kind === 'postcode' ? kind + ':' + args[0] : kind
  if (state.allowed.has(key)) return Promise.resolve(true)
  const [title, text] = disclosures[kind](...args)
  const dialog = $('consent')
  $('consent-title').textContent = title
  $('consent-text').textContent = text
  dialog.returnValue = 'no'
  return new Promise((resolve) => {
    dialog.addEventListener(
      'close',
      () => {
        const yes = dialog.returnValue === 'yes'
        // Saving and rerouting are confirmed every time.
        if (yes && !['save', 'reroute'].includes(kind)) state.allowed.add(key)
        resolve(yes)
      },
      { once: true },
    )
    dialog.showModal()
  })
}

// ---------- Search ----------
let directory = null
function loadDirectory() {
  directory ??= (async () => {
    const res = await fetch('./shared/cities.json.gz')
    if (!res.ok) throw Error('The town list could not be loaded.')
    return core.towns(await gunzip(new Uint8Array(await res.arrayBuffer())))
  })().catch((e) => {
    directory = null // try again on the next search
    throw e
  })
  return directory
}

function choose(which, place) {
  state[which] = place
  $(which).value = place.name
  $(which + '-results').replaceChildren()
  drawHome()
}

async function search(which) {
  const input = $(which)
  const list = $(which + '-results')
  const q = input.value.trim()
  state[which] = null
  if (q.length < 2) return list.replaceChildren()
  const area = core.postcodeArea(q)
  if (area) {
    const button = element('button', { type: 'button', className: 'result', textContent: 'Look up postcode ' + q.toUpperCase() })
    button.addEventListener('click', async () => {
      if (!(await ask('postcode', area))) return status('Postcode not looked up. Try a town or coordinates.')
      try {
        const pack = await gunzip(await request(new URL('postal/' + area + '.json.gz', service), { limit: 8 << 20 }))
        const [hit] = core.postcodeMatch(pack, q)
        if (hit) choose(which, hit)
        else status('That postcode is not in the list.')
      } catch (e) {
        status('Postcode lookup failed: ' + e.message)
      }
    })
    return list.replaceChildren(element('li', {}, button))
  }
  const towns = await loadDirectory()
  if (input.value.trim() !== q) return
  const hits = towns.search(q)
  list.replaceChildren(
    ...hits.map((hit) => {
      const button = element(
        'button',
        { type: 'button', className: 'result' },
        element('span', { className: 'name', textContent: hit.name }),
        hit.hint ? element('span', { className: 'hint', textContent: hit.hint }) : null,
      )
      button.addEventListener('click', () => choose(which, hit))
      return element('li', {}, button)
    }),
  )
  if (!hits.length) list.replaceChildren(element('li', { className: 'hint', textContent: 'No match in the local directory.' }))
}
for (const which of ['to', 'from']) {
  let timer
  $(which).addEventListener('input', () => {
    clearTimeout(timer)
    timer = setTimeout(() => search(which).catch((e) => status(e.message)), 120)
  })
}

$('here').addEventListener('click', async () => {
  if (!(await ask('location'))) return
  status('Finding your position…')
  try {
    const { lat, lon } = await currentLocation()
    // Named with its time, so a position left from much earlier is recognisable.
    const at = Date.now()
    choose('from', { name: 'Your location at ' + clock(at), lat, lon, at })
    status('Start set to your location.')
  } catch (e) {
    status(e.message + ' Search for a start instead.')
  }
})

function status(text) {
  $('status').textContent = text
}

// ---------- Routes ----------
const mode = () => document.querySelector('input[name=mode]:checked').value
const avoid = () => [...document.querySelectorAll('input[name=avoid]:checked')].map((i) => i.value)
document.querySelectorAll('input[name=mode]').forEach((i) =>
  i.addEventListener('change', () => ($('drive-options').hidden = mode() !== 'drive')),
)

/** Whether both points are chosen and the start is not an old position; says why not. */
function ready() {
  if (!state.to) return status('Choose a destination from the matches first.'), false
  if (!state.from) return status('Choose a start, or use your location.'), false
  if (state.from.at && Date.now() - state.from.at > 5 * 60_000) {
    const at = state.from.at
    state.from = null
    $('from').value = ''
    return status('Your location from ' + clock(at) + ' is out of date. Use your location again, or search for a start.'), false
  }
  return true
}

$('search').addEventListener('submit', async (event) => {
  event.preventDefault()
  if (!ready()) return
  if (!(await ask('route'))) return status('No request sent. Routes need a connection to ' + service.host + '.')
  // The start may have aged while the question was open.
  if (!ready()) return
  const req = {
    from: { lat: state.from.lat, lon: state.from.lon },
    to: { lat: state.to.lat, lon: state.to.lon },
    mode: mode(),
    alternates: true,
    ...(mode() === 'drive' && avoid().length ? { avoid: avoid() } : {}),
  }
  status('Finding routes…')
  $('find').disabled = true
  try {
    const body = core.routeRequest(req)
    const bytes = await request(new URL('api/route', service), { body, limit: 16 << 20, timeout: 30000 })
    openPlan(req, core.plan(req, bytes))
    status('')
  } catch (e) {
    status(navigator.onLine && !e.offline ? 'No route: ' + e.message : (navigator.onLine ? e.message : 'You are offline.') + ' Finding a route needs a connection; saved journeys still work.')
  } finally {
    $('find').disabled = false
  }
})

function openPlan(req, plan) {
  state.plan?.free()
  clearTraffic()
  state.plan = plan
  state.request = req
  state.summary = plan.summary()
  state.selected = 0
  state.journey = null
  $('routes-to').textContent = state.to.name
  $('check-traffic').hidden = req.mode !== 'drive'
  $('traffic-note').textContent = req.mode === 'drive' ? 'Optional. Official reports for Wales and road works in Scotland.' : ''
  show('routes')
  renderRoutes()
}

// Planned until the register says it has started, and while its start is ahead.
const planned = (r, now = Date.now()) => r.status === 'planned' || r.start > now
function alertLabel(r) {
  if (r.source === 'scotland' && planned(r)) return r.kind === 'closure' ? 'Planned closure' : 'Planned road works'
  if (r.source === 'scotland') return r.kind === 'closure' ? 'Road closed' : 'Road works'
  return r.kind === 'works' ? 'Roadworks' : 'Incident'
}
function alertTimes(r) {
  if (r.times) return ' (' + r.times + ')'
  if (r.start === undefined) return ''
  if (r.start > Date.now()) return ' (planned from ' + when(r.start) + ' until ' + when(r.end) + ')'
  if (r.status === 'planned') return ' (planned from ' + when(r.start) + ', not confirmed as started; until ' + when(r.end) + ')'
  return ' (until ' + when(r.end) + ')'
}

// The route tag says only what the sources that cover the route can support.
function trafficTag(reports, cover) {
  if (!cover) return null
  const now = Date.now()
  const ahead = reports.filter((r) => planned(r, now)).length
  const where = cover.full ? '' : ' in ' + cover.areas.join(' and ') + ' (rest of route not covered)'
  if (!reports.length) return 'No reports nearby' + where
  return reports.length + (reports.length === 1 ? ' report' : ' reports') + ' nearby' + where + (ahead ? ', ' + ahead + ' planned' : '')
}

function renderRoutes() {
  // A report may have ended while the page slept; judge again before drawing.
  if (state.traffic?.due <= Date.now()) judgeTraffic()
  const traffic = state.traffic
  $('route-list').replaceChildren(
    ...state.summary.map((route, i) => {
      const extra = [
        route.slowerSeconds >= 30 ? '+' + duration(route.slowerSeconds / 60) : null,
        route.via.length ? 'via ' + route.via.join(', ') : null,
      ].filter(Boolean)
      const tags = [
        ...route.reasons,
        route.toll ? 'Toll' : null,
        route.motorway ? 'Motorway' : null,
        route.ferry ? 'Ferry' : null,
        traffic ? trafficTag(traffic.routes[i] ?? [], traffic.cover[i]) : null,
      ].filter(Boolean)
      const button = element(
        'button',
        { type: 'button', className: 'route' + (i === state.selected ? ' selected' : '') },
        element('span', { className: 'route-time', textContent: duration(route.seconds / 60) }),
        element('span', { className: 'route-distance', textContent: distance(route.metres) }),
        extra.length ? element('span', { className: 'route-extra', textContent: extra.join(' · ') }) : null,
        element('span', { className: 'tags' }, ...tags.map((t) => element('span', { className: 'tag', textContent: t }))),
      )
      button.setAttribute('aria-pressed', String(i === state.selected))
      button.addEventListener('click', () => {
        state.selected = i
        renderRoutes()
      })
      return element('li', {}, button)
    }),
  )
  const reports = traffic?.routes[state.selected] ?? []
  $('alerts').replaceChildren(
    ...reports.map((r) =>
      element(
        'li',
        { className: 'alert ' + r.kind },
        element('strong', { textContent: alertLabel(r) + ' · ' + distance(r.metres) + ' along' }),
        ' ' + r.title + (r.detail ? ', ' + r.detail : '') + alertTimes(r),
      ),
    ),
  )
  const journey = state.plan.journey(state.selected, state.to.name)
  renderSteps(journey)
  drawMap($('canvas'), {
    routes: state.summary.map((r) => r.path),
    selected: state.selected,
    start: state.request.from,
    end: state.request.to,
    alerts: reports,
  })
}

function renderSteps(journey) {
  const guide = core.guide(journey)
  try {
    const info = guide.info()
    $('step-list').replaceChildren(
      ...info.steps.map((s) => element('li', {}, element('span', { textContent: s.text }), element('span', { className: 'hint', textContent: ' ' + distance(s.metres) }))),
    )
  } finally {
    guide.free()
  }
}

$('back').addEventListener('click', () => {
  stopGuidance()
  state.plan?.free()
  state.plan = null
  clearTraffic()
  show('plan')
  drawHome()
})

// ---------- Traffic ----------
// Each source is fetched, judged and expired on its own, so one outage or
// stale file never hides the other.
const sources = [
  { name: 'wales', area: 'Wales', file: 'traffic/wales-v1.json', limit: 512 * 1024, label: 'Welsh reports', stale: 'have expired' },
  { name: 'scotland', area: 'Scotland', file: 'traffic/scotland-v1.json', limit: 4 << 20, label: 'Scottish road works', stale: 'are out of date' },
]
function clearTraffic(note = '') {
  state.trafficRound++ // answers still on their way are ignored
  clearTimeout(state.trafficTimer)
  state.traffic = null
  $('traffic-note').textContent = note
  $('alerts').replaceChildren()
}
// Match what is held against the routes as it stands now. Reports that have
// ended drop out here, without another download.
function judgeTraffic() {
  clearTimeout(state.trafficTimer)
  const now = Date.now()
  const routes = state.summary.map(() => [])
  // The outlines never overlap, so the shares of usable sources add up.
  const cover = state.summary.map(() => ({ share: 0, areas: [] }))
  const notes = []
  let next = Infinity
  let usable = false
  for (const source of sources) {
    const held = state.traffic.held[source.name]
    if (held.error) {
      notes.push(held.error)
      continue
    }
    try {
      const result = state.plan.traffic(held.bytes, now, source.name)
      result.routes.forEach((list, i) => routes[i].push(...list))
      // An area is named when it covers part of the route or reported on it.
      result.coverage.forEach((share, i) => {
        if (share < 0.01 && !result.routes[i].length) return
        cover[i].share += share
        cover[i].areas.push(source.area)
      })
      notes.push(result.credit + ' Published ' + ago(result.asOf) + '.')
      next = Math.min(next, result.expires, result.nextChange ?? Infinity)
      usable = true
    } catch {
      held.error = held.seen ? source.label + ' ' + source.stale + '. Check again for current ones.' : 'No current ' + source.label + ' are available.'
      notes.push(held.error)
      continue
    }
    held.seen = true
  }
  for (const list of routes) list.sort((a, b) => a.metres - b.metres)
  state.traffic.routes = routes
  // A route that no usable source covers gets no traffic tag at all, and
  // one partly covered is told which part was checked.
  state.traffic.cover = cover.map((c) => (c.areas.length ? { full: c.share >= 0.99, areas: c.areas } : undefined))
  state.traffic.due = next
  if (usable && !state.traffic.cover.some(Boolean)) notes.push('No current official reports cover these routes.')
  $('traffic-note').textContent = notes.join(' ') + ' Open Government Licence v3.0. Reports are advisory and never change a route time.'
  if (next < Infinity)
    state.trafficTimer = setTimeout(() => {
      judgeTraffic()
      if (!$('routes').hidden) renderRoutes() // never draw over guidance
    }, Math.min(2 ** 31 - 1, Math.max(0, next - now) + 50))
}
$('check-traffic').addEventListener('click', async () => {
  if (!(await ask('traffic'))) return ($('traffic-note').textContent = 'Not checked. Routes are compared without reports.')
  $('traffic-note').textContent = 'Checking…'
  const round = ++state.trafficRound
  const plan = state.plan
  const fetched = await Promise.allSettled(sources.map((s) => request(new URL(s.file, service), { limit: s.limit, timeout: 15000 })))
  if (round !== state.trafficRound || plan !== state.plan || $('routes').hidden) return
  clearTraffic()
  state.traffic = { held: {}, routes: [], cover: [], due: Infinity }
  sources.forEach((source, i) => {
    const got = fetched[i]
    state.traffic.held[source.name] =
      got.status === 'fulfilled' ? { bytes: got.value } : { error: source.label + ' unavailable: ' + got.reason.message }
  })
  judgeTraffic()
  renderRoutes()
})

// ---------- Guidance ----------
function currentJourney() {
  return state.plan ? state.plan.journey(state.selected, state.to.name) : state.journey
}

$('start').addEventListener('click', () => startGuidance(currentJourney()))

async function startGuidance(journey) {
  if (!(await ask('follow'))) return ($('routes-status').textContent = 'Location not used. You can still read the directions below.')
  stopGuidance()
  state.journey = journey
  state.session = core.guide(journey)
  state.info = state.session.info()
  show('guide')
  $('turn-distance').textContent = ''
  $('turn-text').textContent = state.info.steps[0].text
  $('then').textContent = ''
  $('eta').textContent = 'Arrive about ' + clock(Date.now() + state.info.minutes * 60000)
  $('left').textContent = distance(state.info.metres)
  $('reroute').hidden = true
  guideStatus('Waiting for your position…')
  drawGuide(null)
  state.stopWatch = watchLocation(onFix, onLocationError)
  waitForFix()
}

function waitForFix() {
  clearTimeout(state.noFix)
  state.noFix = setTimeout(() => guideStatus('Waiting for a fresh position. Directions are still listed after you stop.'), 20000)
}

function guideStatus(text) {
  $('guide-status').textContent = text
}

function say(text) {
  if (state.voiceOn && voice) voice.say(text)
}

function onFix(lat, lon, accuracy, time) {
  if (!state.session) return
  if (!Number.isFinite(time) || Math.abs(Date.now() - time) > 20000) return guideStatus('Waiting for a fresh position.')
  waitForFix()
  let out
  try {
    out = state.session.fix(lat, lon, accuracy, time)
  } catch {
    return guideStatus('Waiting for a fresh position.')
  }
  state.lastFix = { lat, lon }
  if (out.state === 'uncertain') {
    guideStatus('Low accuracy. Waiting for a clearer position.')
    if (out.prompt) say('Waiting for a clearer position.')
    return drawGuide(null)
  }
  if (out.state === 'away') {
    $('banner').classList.add('away')
    $('turn-distance').textContent = 'Off route'
    $('turn-text').textContent = 'Head ' + out.direction + ' to rejoin the route.'
    $('then').textContent = ''
    $('reroute').hidden = false
    guideStatus('You can ask for a new route from here. That sends your position.')
    // Speak once the core reports a sustained, confident deviation.
    if (out.deviation) say('Off route. Head ' + out.direction + ' to rejoin.')
    return drawGuide(out)
  }
  $('banner').classList.remove('away')
  $('reroute').hidden = true
  $('turn-distance').textContent = out.until > 0 ? distance(out.until) : ''
  $('turn-text').textContent = out.text
  $('then').textContent = out.next ? 'Then ' + out.next.text : ''
  $('eta').textContent = 'Arrive about ' + clock(Date.now() + out.minutes * 60000)
  $('left').textContent = distance(out.remaining) + ' left'
  guideStatus('')
  if (out.prompt) say(out.speech)
  drawGuide(out)
  if (out.state === 'arrived') arrive()
}

function onLocationError(error) {
  if (error.code === 1) {
    stopLocation()
    guideStatus('Location permission denied. Stop guidance to read the directions.')
  } else guideStatus('Waiting for a position…')
}

function arrive() {
  stopLocation()
  $('turn-distance').textContent = 'Arrived'
  $('turn-text').textContent = state.info.endGap
    ? 'The road route ends here. The destination is about ' + state.info.endGap + ' m away. Check access.'
    : 'You have arrived.'
  $('then').textContent = ''
  guideStatus('Location stopped. Nothing about this trip was uploaded or kept.')
  say('You have arrived.')
}

function stopLocation() {
  state.stopWatch?.()
  state.stopWatch = null
  clearTimeout(state.noFix)
  state.lastFix = null
}

function stopGuidance() {
  stopLocation()
  state.session?.free()
  state.session = null
  voice?.stop()
}

$('stop').addEventListener('click', () => {
  stopGuidance()
  if (state.plan) {
    show('routes')
    renderRoutes()
  } else openSaved()
  $('routes-status').textContent = 'Guidance stopped. Location is off.'
})

$('voice').addEventListener('click', async () => {
  if (!state.voiceOn && !(await voice?.ready())) {
    $('voice').textContent = 'No offline voice'
    return guideStatus('This device has no English on-device voice, so directions stay on screen.')
  }
  state.voiceOn = !state.voiceOn
  $('voice').textContent = state.voiceOn ? 'Voice on' : 'Voice off'
  $('voice').setAttribute('aria-pressed', String(state.voiceOn))
})

$('reroute').addEventListener('click', async () => {
  const here = state.lastFix
  if (!here || !state.journey) return
  if (!(await ask('reroute'))) return
  const end = state.journey.path.at(-1)
  const req = { from: here, to: { lat: end[0], lon: end[1] }, mode: state.journey.mode, ...(state.journey.avoid ? { avoid: state.journey.avoid } : {}) }
  guideStatus('Finding a new route…')
  const session = state.session
  // Only the guidance that asked, and is still following, takes the answer.
  const current = () => state.session === session && state.stopWatch
  try {
    const bytes = await request(new URL('api/route', service), { body: core.routeRequest(req), limit: 16 << 20, timeout: 30000 })
    if (!current()) return
    const plan = core.plan(req, bytes)
    const journey = plan.journey(0, state.journey.name)
    plan.free()
    state.session.free()
    state.journey = journey
    state.session = core.guide(journey)
    state.info = state.session.info()
    $('reroute').hidden = true
    guideStatus('New route ready.')
  } catch (e) {
    if (!current()) return
    guideStatus(navigator.onLine && !e.offline ? 'No new route: ' + e.message : (navigator.onLine ? e.message : 'You are offline.') + ' Head back to the route; a new one needs a connection.')
  }
})

function drawGuide(out) {
  drawMap($('canvas'), {
    routes: [state.journey.path],
    selected: 0,
    start: { lat: state.journey.path[0][0], lon: state.journey.path[0][1] },
    end: { lat: state.journey.path.at(-1)[0], lon: state.journey.path.at(-1)[1] },
    position: out?.point ? { lat: out.point[0], lon: out.point[1], away: out.state === 'away' } : null,
    follow: true,
  })
}

// ---------- Saved journey ----------
$('save').addEventListener('click', async () => {
  const journey = currentJourney()
  if (!(await ask('save'))) return
  try {
    await installShell()
    await saveJourney(journey)
    $('routes-status').textContent = 'Saved on this device. Open it from the start screen, even without a connection.'
    refreshSaved()
  } catch (e) {
    $('routes-status').textContent = 'Not saved: ' + e.message
  }
})

async function refreshSaved() {
  const saved = await readJourney().catch(() => null)
  $('saved').hidden = !saved
  if (saved) $('saved-name').textContent = saved.journey.name + ' (' + saved.journey.mode + ', saved ' + new Date(saved.savedAt).toLocaleDateString('en-GB') + ')'
  return saved
}

async function openSaved() {
  const saved = await readJourney()
  if (!saved) return refreshSaved()
  state.plan?.free()
  state.plan = null
  clearTraffic()
  state.journey = saved.journey
  const guide = core.guide(saved.journey)
  const info = guide.info()
  guide.free()
  state.to = { name: info.name, lat: info.path.at(-1)[0], lon: info.path.at(-1)[1] }
  $('routes-to').textContent = info.name
  $('check-traffic').hidden = true
  $('traffic-note').textContent = 'Saved journey. Traffic reports are not stored with it.'
  $('route-list').replaceChildren(
    element(
      'li',
      {},
      element(
        'div',
        { className: 'route selected' },
        element('span', { className: 'route-time', textContent: duration(info.minutes) }),
        element('span', { className: 'route-distance', textContent: distance(info.metres) }),
        element('span', { className: 'route-extra', textContent: 'Saved on this device' }),
      ),
    ),
  )
  renderSteps(saved.journey)
  show('routes')
  drawMap($('canvas'), {
    routes: [info.path],
    selected: 0,
    start: { lat: info.path[0][0], lon: info.path[0][1] },
    end: { lat: info.path.at(-1)[0], lon: info.path.at(-1)[1] },
  })
}
$('open-saved').addEventListener('click', () => openSaved().catch((e) => status(e.message)))
$('forget-saved').addEventListener('click', async () => {
  await forgetJourney()
  await refreshSaved()
  status('Saved journey deleted from this device.')
})

// ---------- Home ----------
let land = null
async function drawHome() {
  land ??= fetch('./shared/land.json').then((r) => r.json()).catch(() => null)
  drawMap($('canvas'), { land: await land, start: state.from, end: state.to })
}

show('plan')
drawHome()
refreshSaved()
document.body.dataset.ready = 'true'
