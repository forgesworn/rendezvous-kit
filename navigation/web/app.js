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
import { pickPoint } from './picker.js'
import { glyphFor, laneArrows, laneKind, laneMarks, legs, paths } from './glyphs.js'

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
  saved: null,
  arrived: false,
  wake: null,
  paused: false,
  wakeNoted: false,
}
for (const el of document.querySelectorAll('.host')) el.textContent = service.host

// ---------- Formatting ----------
const distance = (m) => (m < 1000 ? Math.max(10, Math.round(m / 10) * 10) + ' m' : (m / 1000).toFixed(m < 10000 ? 1 : 0) + ' km')
/** Where a route starts or ends away from the pins: straight-line distances, not the walk. */
const missedWay = (start, end) =>
  start && end
    ? 'Starts about ' + distance(start) + ' from your start and ends about ' + distance(end) + ' from the destination'
    : start
      ? 'Starts about ' + distance(start) + ' from your start'
      : end
        ? 'Ends about ' + distance(end) + ' from the destination'
        : null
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
  // The map sits in the guidance layout while following, and in the app grid otherwise.
  const map = $('map')
  if (section === 'guide') $('guide-map').prepend(map)
  else if (map.parentElement !== $('app')) $('app').prepend(map)
  map.querySelector('svg').toggleAttribute('aria-hidden', section === 'guide')
  if (section === 'guide') map.querySelector('svg').removeAttribute('role')
  else map.querySelector('svg').setAttribute('role', 'img')
}
// A glyph as an inline SVG on the 32 grid. Left types mirror about x = 16.
function glyphSvg(type, roundaboutExit) {
  const g = glyphFor(type, roundaboutExit)
  if (!g) return null
  const ns = 'http://www.w3.org/2000/svg'
  const svg = document.createElementNS(ns, 'svg')
  svg.setAttribute('viewBox', '0 0 32 32')
  svg.setAttribute('aria-hidden', 'true')
  const path = document.createElementNS(ns, 'path')
  path.setAttribute('d', paths[g.glyph])
  if (g.mirror) path.setAttribute('transform', 'translate(32 0) scale(-1 1)')
  svg.append(path)
  return { svg, count: g.count }
}
function announce(text) {
  // With the voice on, the voice speaks and nothing is announced twice.
  if (state.voiceOn) return
  const live = $('guide-announce')
  live.textContent = ''
  setTimeout(() => (live.textContent = text), 50)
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
// Structure: title, lede, labelled facts, then a verb. Facts name {host} and
// say what the server sees.
const browserPositioning = 'Your browser decides how, and may use nearby Wi-Fi or mobile networks.'
const disclosures = {
  postcode: (area) => ({
    title: 'Look up postcode area ' + area,
    lede: 'Your full postcode is matched on this device, from a list for its area.',
    facts: [
      ['Sent to', service.host],
      ['What is sent', 'Only the area letters, ' + area + '.'],
      ['The server sees', 'Your IP address and the area.'],
    ],
    yes: 'Look up',
  }),
  location: () => ({
    title: 'Use your location',
    lede: 'Your position is read once, to set the start.',
    facts: [
      ['Sent to', 'Nowhere now.'],
      ['Later', 'If you find routes from it, your position is sent as the start of that request.'],
      ['Positioning', browserPositioning],
      ['Permission', 'Your browser asks for permission next.'],
    ],
    yes: 'Use location',
  }),
  route: () => ({
    title: 'Find routes online',
    lede: 'Routes are calculated on a server.',
    facts: [
      ['Sent to', service.host],
      ['What is sent', 'Your start and destination, nothing else.'],
      ['The server sees', 'Your IP address and these two points. Repeated requests can reveal your movement.'],
      ['On this device', 'Comparing the routes.'],
    ],
    yes: 'Find routes',
  }),
  traffic: () => ({
    title: 'Check traffic reports',
    lede: 'Two shared files, the same for everyone.',
    facts: [
      ['Sent to', service.host],
      ['What is sent', 'Nothing about your routes.'],
      ['The server sees', 'Your IP address.'],
      ['On this device', 'Matching reports to your routes. Welsh reports expire after 20 minutes, and each Scottish entry when its works end.'],
    ],
    yes: 'Check reports',
  }),
  follow: () => ({
    title: 'Follow with your location',
    lede: 'Your position guides you turn by turn.',
    facts: [
      ['On this device', 'This app does not send your position while you follow the route. Asking for a new route sends it, and you are asked first.'],
      ['Positioning', browserPositioning],
      ['In the background', 'Guidance pauses if you leave this page, and resumes when you return.'],
      ['Stops', 'When you arrive or press Stop.'],
      ['Permission', 'Your browser asks for permission next.'],
    ],
    yes: 'Start guidance',
  }),
  reroute: (staged) => ({
    title: 'New route from here',
    lede: 'A new route is calculated on the server.',
    facts: [
      ['Sent to', service.host],
      ['What is sent', staged ? 'Your current position and where this part of the journey ends.' : 'Your current position and the destination.'],
      ['The server sees', 'Your IP address and where you are now.'],
    ],
    yes: 'Find new route',
  }),
  walk: (first, gap) => ({
    title: first ? 'Check the first walk' : 'Check the final walk',
    lede: first
      ? 'The road route starts about ' + distance(gap) + ' from your start, in a straight line.'
      : 'The road route ends about ' + distance(gap) + ' from the destination, in a straight line.',
    facts: [
      ['Sent to', service.host],
      ['What is sent', first ? 'Your start and where the road route begins, nothing else.' : 'Where the road route ends and your destination, nothing else.'],
      ['The server sees', 'Your IP address and these two points.'],
      ['Then', 'A walk that reaches both points is added to this route. Check parking and access.'],
    ],
    yes: 'Check walk',
  }),
  lists: () => ({
    title: 'Download the full place lists',
    lede: "The planner's full street and place lists for Great Britain and Ireland, searched on this device.",
    facts: [
      ['Sent to', service.host],
      ['What is sent', 'Nothing about your search. Two shared files, the same for everyone, 16 MB in all.'],
      ['The server sees', 'Your IP address.'],
      ['On this device', 'The lists are kept until you close this page.'],
    ],
    yes: 'Download',
  }),
  save: () => ({
    title: 'Save for offline use',
    lede: '',
    facts: [
      ['Kept on', 'This device, until you delete it.'],
      ...(state.saved ? [['Replaces', 'Your saved route to ' + state.saved.journey.name + '.']] : []),
      ['Also kept', 'The app’s own files, so it opens without a connection.'],
      ['Not covered', 'A different route still needs a connection.'],
    ],
    yes: 'Save',
  }),
}
function ask(kind, ...args) {
  // A postcode lookup names its area, so each area is asked about separately.
  const key = kind === 'postcode' ? kind + ':' + args[0] : kind
  if (state.allowed.has(key)) return Promise.resolve(true)
  const { title, lede, facts, yes: verb } = disclosures[kind](...args)
  const dialog = $('consent')
  $('consent-title').textContent = title
  $('consent-text').textContent = lede
  $('consent-text').hidden = !lede
  $('consent-facts').replaceChildren(
    ...facts.flatMap(([label, value]) => [element('dt', { textContent: label }), element('dd', { textContent: value })]),
  )
  $('consent-yes').textContent = verb
  dialog.returnValue = 'no'
  return new Promise((resolve) => {
    dialog.addEventListener(
      'close',
      () => {
        const yes = dialog.returnValue === 'yes'
        // Saving, rerouting and checking a walk are confirmed every time.
        if (yes && !['save', 'reroute', 'walk'].includes(kind)) state.allowed.add(key)
        resolve(yes)
      },
      { once: true },
    )
    dialog.showModal()
  })
}

// ---------- Search ----------
/** Keep a distance with its unit when a hint wraps: "15 m", "1.8 km". */
const keepUnits = (text) => text.replace(/(\d) (k?m)\b/g, '$1\u00a0$2')

// The town, landmark and town-centre street lists ship with the app (sw.js
// keeps them offline), so a search sends nothing and never names its text.
let directory = null
let townBytes = null
function loadDirectory() {
  directory ??= (async () => {
    const files = await Promise.all(
      ['cities.json.gz', 'landmarks.json.gz', 'centres.bin.gz'].map(async (name) => {
        const res = await fetch('./shared/' + name)
        if (!res.ok) throw Error('The place lists could not be loaded.')
        return gunzip(new Uint8Array(await res.arrayBuffer()))
      }),
    )
    townBytes = files[0]
    return core.directory(...files)
  })().catch((e) => {
    directory = null // try again on the next search
    throw e
  })
  return directory
}

// The planner's full venue and street lists: two shared files, fetched only
// after consent and kept in memory for this page. Searching them sends nothing.
// The row under the matches shows the download: idle, loading, failed or ready.
const fullLists = { state: 'idle', message: '' }
async function loadFullLists() {
  await loadDirectory() // the town rows come from the bundled lists
  const [venues, streets] = await Promise.all(
    ['map/venues.json.gz', 'map/streets.bin.gz'].map(async (path) =>
      gunzip(await request(new URL(path, service), { limit: 24 << 20, timeout: 120000 }), 48 << 20),
    ),
  )
  // Free the bundled lists first: Wasm memory never shrinks, so only one is held.
  const small = await directory
  directory = null
  small.free()
  directory = Promise.resolve(core.directory(townBytes, venues, streets, true))
}

async function searchFullLists(which) {
  const input = $(which)
  if (!(await ask('lists'))) {
    input.focus()
    return status('Full lists not downloaded. The built-in lists stay in use.')
  }
  // The other field's row may be pressed while a download runs or after it.
  if (fullLists.state === 'loading' || fullLists.state === 'ready') return input.focus()
  Object.assign(fullLists, { state: 'loading', message: '' })
  status('Downloading the full lists…')
  showListState()
  input.focus()
  try {
    await loadFullLists()
    fullLists.state = 'ready'
    status('The full lists are ready. Searches stay on this device.')
  } catch (e) {
    Object.assign(fullLists, { state: 'failed', message: e.message })
    status('The full lists could not be downloaded. ' + e.message)
  }
  showListState()
}

/** Search both fields again, so each shows the lists' state; a chosen match stays. */
function showListState() {
  for (const which of ['to', 'from']) if (!state[which] && $(which).value.trim().length >= 2) search(which)
}

function choose(which, place) {
  state[which] = place
  fieldError(which, '')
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
    const button = element(
      'button',
      { type: 'button', className: 'result' },
      element('span', { className: 'name', textContent: 'Look up postcode ' + q.toUpperCase() }),
      element('span', { className: 'hint', textContent: 'Asks first. Sends only ' + area + '.' }),
    )
    button.addEventListener('click', async () => {
      if (!(await ask('postcode', area))) return status('Postcode not looked up. Try a place, a street or coordinates.')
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
  const places = await loadDirectory()
  if (input.value.trim() !== q) return
  // The other end, once chosen, ranks nearby matches first. It stays here.
  const other = state[which === 'to' ? 'from' : 'to']
  const hits = places.search(q, other ? { lat: other.lat, lon: other.lon } : undefined)
  list.replaceChildren(
    ...hits.map((hit) => {
      const button = element(
        'button',
        { type: 'button', className: 'result' },
        element('span', { className: 'name', textContent: hit.name }),
        hit.hint ? element('span', { className: 'hint', textContent: keepUnits(hit.hint) }) : null,
      )
      button.dataset.kind = hit.kind
      button.addEventListener('click', () => choose(which, { name: hit.label ?? hit.name, lat: hit.lat, lon: hit.lon }))
      return element('li', {}, button)
    }),
  )
  if (hits.some((hit) => hit.kind === 'place' || hit.kind === 'street'))
    list.append(element('li', { className: 'hint credit', textContent: 'Places © OpenStreetMap contributors' }))
  const ready = fullLists.state === 'ready'
  if (!hits.length)
    list.replaceChildren(
      element('li', { className: 'hint', textContent: (ready ? 'Not in the full lists.' : 'Not in the built-in lists.') + ' Try a town, a postcode or coordinates.' }),
    )
  // Coordinates need no list, so the offer stays away from them.
  if (hits.some((hit) => hit.kind === 'coordinates')) return
  if (fullLists.state === 'loading') list.append(element('li', { className: 'hint', textContent: 'Downloading the full lists…' }))
  else if (!ready) {
    const failed = fullLists.state === 'failed'
    const more = element(
      'button',
      { type: 'button', className: 'result more' },
      element('span', { className: 'name', textContent: failed ? 'Try the full lists again' : 'Search the full lists' }),
      element('span', {
        className: 'hint',
        textContent: failed ? 'The download failed. ' + fullLists.message : "The planner's full street and place lists. Downloads 16\u00a0MB, after asking.",
      }),
    )
    more.dataset.kind = 'lists'
    more.addEventListener('click', () => searchFullLists(which))
    list.append(element('li', {}, more))
  }
}
for (const which of ['to', 'from']) {
  let timer
  // Open the bundled lists while the traveller starts typing.
  $(which).addEventListener('focus', () => loadDirectory().catch(() => {}), { once: true })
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

// Choosing a point on the map. The map is drawn here from the bundled outline
// and town list, so moving it sends nothing. The point is named as typed
// coordinates are, by the core.
let townRows = null
for (const button of document.querySelectorAll('.pick'))
  button.addEventListener('click', async () => {
    const which = button.dataset.field
    const other = which === 'to' ? 'from' : 'to'
    let places
    try {
      places = await loadDirectory()
    } catch (e) {
      return status(e.message)
    }
    land ??= fetch('./shared/land.json').then((r) => r.json()).catch(() => null)
    townRows ??= JSON.parse(new TextDecoder().decode(townBytes)).filter((r) => r[1] === 'GB' || r[1] === 'IE')
    $('picker-title').textContent = which === 'to' ? 'Choose the destination' : 'Choose the start'
    // Both ends, as already chosen, to aim by.
    const marks = [state.from && { ...state.from, kind: 'start' }, state.to && { ...state.to, kind: 'end' }].filter(Boolean)
    const point = await pickPoint($('picker'), { land: await land, towns: townRows, marks, centre: state[which] ?? state[other] })
    // Back to the button, as a closed dialog should; WebKit does not focus a clicked button itself.
    button.focus()
    if (!point) return
    const [hit] = places.search(point.lat.toFixed(5) + ', ' + point.lon.toFixed(5)).filter((h) => h.kind === 'coordinates')
    if (!hit) return status('That point could not be used. Try typing coordinates.')
    choose(which, { name: hit.name, lat: hit.lat, lon: hit.lon })
    status((which === 'to' ? 'Destination' : 'Start') + ' set to the point on the map.')
  })

function status(text) {
  $('status').textContent = text
}
// An error belongs under its field, with the field edge and focus (empty clears it).
function fieldError(which, text) {
  $(which + '-error').textContent = text
  $(which + '-error').hidden = !text
  if (text) $(which).setAttribute('aria-invalid', 'true')
  else $(which).removeAttribute('aria-invalid')
}
for (const which of ['to', 'from'])
  $(which).addEventListener('input', () => fieldError(which, ''))
// Return in the destination moves to the start.
$('to').addEventListener('keydown', (e) => {
  if (e.key === 'Enter') {
    e.preventDefault()
    $('from').focus()
  }
})

// ---------- Routes ----------
const mode = () => document.querySelector('input[name=mode]:checked').value
const avoid = () => [...document.querySelectorAll('input[name=avoid]:checked')].map((i) => i.value)
document.querySelectorAll('input[name=mode]').forEach((i) =>
  i.addEventListener('change', () => ($('drive-options').hidden = mode() !== 'drive')),
)
const modeName = { drive: 'Car', cycle: 'Bike', walk: 'On foot' }

/** Whether both points are chosen and the start is not an old position; says why not. */
function ready() {
  if (!state.to) return fieldError('to', 'Choose a destination from the list.'), $('to').focus(), false
  if (!state.from) return fieldError('from', 'Choose a start from the list, or use your location.'), $('from').focus(), false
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
  // The places as asked for: the fields stay editable while the answer is on its way.
  const places = { to: state.to, from: state.from }
  const req = {
    from: { lat: state.from.lat, lon: state.from.lon },
    to: { lat: state.to.lat, lon: state.to.lon },
    mode: mode(),
    alternates: true,
    ...(mode() === 'drive' && avoid().length ? { avoid: avoid() } : {}),
  }
  status('Finding routes…')
  $('find').disabled = true
  const label = $('find').textContent
  // Only a slow answer shows as busy.
  const busy = setTimeout(() => ($('find').textContent = 'Finding routes…'), 300)
  try {
    const body = core.routeRequest(req)
    const bytes = await request(new URL('api/route', service), { body, limit: 16 << 20, timeout: 30000 })
    openPlan(req, core.plan(req, bytes), places)
    status('')
  } catch (e) {
    status(navigator.onLine && !e.offline ? 'No route: ' + e.message : (navigator.onLine ? e.message : 'You are offline.') + ' Finding a route needs a connection; saved journeys still work.')
  } finally {
    clearTimeout(busy)
    $('find').textContent = label
    $('find').disabled = false
  }
})

function openPlan(req, plan, places) {
  state.plan?.free()
  clearTraffic()
  state.plan = plan
  state.request = req
  state.planTo = places.to
  state.summary = plan.summary()
  state.selected = 0
  state.journey = null
  $('routes-to').textContent = places.to.name
  $('routes-from').textContent = 'From ' + places.from.name + ' · ' + modeName[req.mode]
  $('routes-status').textContent = ''
  $('traffic-section').hidden = req.mode !== 'drive'
  $('check-traffic').hidden = false
  $('check-traffic').textContent = 'Check traffic reports'
  $('save').hidden = false
  $('traffic-note').textContent = 'Optional. Official reports for Wales and road works in Scotland.'
  show('routes')
  $('routes-title').tabIndex = -1
  $('routes-title').focus({ preventScroll: true })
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

function triangle(kind) {
  const ns = 'http://www.w3.org/2000/svg'
  const svg = document.createElementNS(ns, 'svg')
  svg.setAttribute('viewBox', '0 0 20 20')
  svg.setAttribute('aria-hidden', 'true')
  const path = document.createElementNS(ns, 'path')
  path.setAttribute('d', 'M10 2L19 18H1Z')
  path.setAttribute('class', kind)
  svg.append(path)
  return svg
}

function renderRoutes() {
  // A report may have ended while the page slept; judge again before drawing.
  if (state.traffic?.due <= Date.now()) judgeTraffic()
  const traffic = state.traffic
  const only = state.summary.length === 1
  $('route-list').replaceChildren(
    ...state.summary.map((route, i) => {
      const via = route.via.length ? 'via ' + route.via.slice(0, 2).join(' and ') : null
      const slower = route.slowerSeconds >= 30 ? duration(route.slowerSeconds / 60) + ' slower' : null
      const missed = missedWay(route.gaps[0], route.gaps[1])
      const flags = [route.toll ? 'Tolls' : null, route.motorway ? 'Motorway' : null, route.ferry ? 'Ferry' : null].filter(Boolean)
      const tag = traffic ? trafficTag(traffic.routes[i] ?? [], traffic.cover[i]) : null
      const reports = traffic?.routes[i] ?? []
      const spoken = [
        duration(route.seconds / 60),
        distance(route.metres),
        ...route.reasons.map((r) => r.toLowerCase()),
        ...flags.map((f) => f.toLowerCase()),
        slower,
        via,
        route.walks,
        missed?.toLowerCase(),
        tag,
      ].filter(Boolean)
      const input = element('input', { type: 'radio', name: 'route-choice', checked: i === state.selected })
      input.setAttribute('aria-label', spoken.join(', '))
      const label = element(
        'label',
        { className: 'route' + (i === state.selected ? ' selected' : '') },
        input,
        only ? element('span') : element('span', { className: 'mark', ariaHidden: 'true' }),
        element('span', { className: 'route-time', textContent: duration(route.seconds / 60) }),
        element('span', { className: 'route-distance', textContent: distance(route.metres) }),
        slower ? element('span', { className: 'route-extra', textContent: slower }) : null,
        via ? element('span', { className: 'route-extra', textContent: via }) : null,
        route.walks ? element('span', { className: 'route-extra', textContent: route.walks }) : null,
        missed ? element('span', { className: 'route-extra route-missed', textContent: missed }) : null,
        element(
          'span',
          { className: 'tags' },
          ...route.reasons.map((t) => element('span', { className: 'tag reason', textContent: t })),
          ...flags.map((t) => element('span', { className: 'tag flag', textContent: t })),
          // Last in the card, so the card's text ends with it.
          tag ? element('span', { className: 'tag traffic' }, reports.length ? triangle(reports[0].kind) : null, tag) : null,
        ),
      )
      input.addEventListener('change', () => {
        state.selected = i
        renderRoutes()
        // Rendering replaces the cards; focus returns to the checked one.
        $('route-list').querySelectorAll('input')[i]?.focus()
      })
      return element('li', {}, label)
    }),
  )
  const reports = traffic?.routes[state.selected] ?? []
  $('alerts').replaceChildren(
    ...reports.map((r) =>
      element(
        'li',
        { className: 'alert ' + r.kind },
        triangle(r.kind),
        element('span', {}, element('strong', { textContent: alertLabel(r) + ' · ' + distance(r.metres) + ' along' }), ' ' + r.title + (r.detail ? ', ' + r.detail : ''), element('small', { textContent: alertTimes(r) })),
      ),
    ),
  )
  renderWalks()
  const journey = state.plan.journey(state.selected, state.planTo.name)
  renderSteps(journey)
  drawMap($('canvas'), {
    routes: state.summary.map((r) => r.path),
    selected: state.selected,
    start: state.request.from,
    end: state.request.to,
    alerts: reports,
  })
}

// ---------- Walks ----------
// A road that starts or ends 15-500 m from a pin may add a walking route for
// that gap, asked for separately; the core checks it meets both points.
function renderWalks() {
  const route = state.summary?.[state.selected]
  const offer = !!route && (route.checkFirstWalk || route.checkWalk || route.walks)
  $('walks-section').hidden = !offer
  if (!offer) return
  $('check-first-walk').hidden = !route.checkFirstWalk
  $('check-walk').hidden = !route.checkWalk
  const access = state.request.mode === 'cycle' ? 'Check cycle parking and access.' : 'Check parking and access.'
  $('walks-note').textContent = route.walks ? route.walks + '. ' + access : 'Optional. A walking route across the gap, asked for separately.'
}
async function checkWalk(key) {
  const plan = state.plan
  const index = state.selected
  const first = key === 'firstWalk'
  const gap = state.summary[index].gaps[first ? 0 : 1]
  if (!(await ask('walk', first, gap))) return ($('routes-status').textContent = 'No request sent.')
  if (state.plan !== plan) return
  let req
  try {
    req = plan.walkRequest(index, key)
  } catch {
    return
  }
  // One check at a time.
  const buttons = [$('check-first-walk'), $('check-walk')]
  for (const b of buttons) b.disabled = true
  $('routes-status').textContent = first ? 'Checking the path to the road…' : 'Checking the path to your destination…'
  try {
    const bytes = await request(new URL('api/route', service), { body: core.routeRequest(req), limit: 4 << 20, timeout: 30000 })
    if (state.plan !== plan) return
    state.summary = plan.walk(index, key, bytes)
    $('routes-status').textContent = first ? 'First walk added.' : 'Final walk added.'
    renderRoutes()
  } catch (e) {
    if (state.plan !== plan) return
    $('routes-status').textContent =
      e.offline || !navigator.onLine
        ? (navigator.onLine ? e.message : 'You are offline.') + ' Checking a walk needs a connection.'
        : 'Could not confirm a walking connection. Check access across the ' + distance(gap) + ' gap.'
  } finally {
    for (const b of buttons) b.disabled = false
  }
}
$('check-first-walk').addEventListener('click', () => checkWalk('firstWalk'))
$('check-walk').addEventListener('click', () => checkWalk('walk'))

function renderSteps(journey) {
  const guide = core.guide(journey)
  try {
    const info = guide.info()
    const between = legs(info.steps)
    $('step-list').replaceChildren(
      ...info.steps.map((s, i) => {
        const glyph = glyphSvg(s.type, s.roundaboutExit)
        return element(
          'li',
          {},
          glyph ? glyph.svg : element('span'),
          element('span', { textContent: s.text }),
          element('span', { className: 'leg', textContent: between[i] === null ? '' : distance(between[i]) }),
        )
      }),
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
  $('plan-title').tabIndex = -1
  $('plan-title').focus({ preventScroll: true })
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
  $('check-traffic').textContent = 'Check traffic reports'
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
  $('check-traffic').disabled = true
  const round = ++state.trafficRound
  const plan = state.plan
  const fetched = await Promise.allSettled(sources.map((s) => request(new URL(s.file, service), { limit: s.limit, timeout: 15000 })))
  $('check-traffic').disabled = false
  if (round !== state.trafficRound || plan !== state.plan || $('routes').hidden) return
  clearTraffic()
  state.traffic = { held: {}, routes: [], cover: [], due: Infinity }
  sources.forEach((source, i) => {
    const got = fetched[i]
    state.traffic.held[source.name] =
      got.status === 'fulfilled' ? { bytes: got.value } : { error: source.label + ' unavailable: ' + got.reason.message }
  })
  judgeTraffic()
  $('check-traffic').textContent = 'Check again'
  renderRoutes()
})

// ---------- Guidance ----------
function currentJourney() {
  return state.plan ? state.plan.journey(state.selected, state.planTo.name) : state.journey
}

$('start').addEventListener('click', () => startGuidance(currentJourney()))

// The glyph slot: a glyph for the step's type, the off-route mark, or nothing.
function setGlyph(type, roundaboutExit, away = false) {
  const slot = $('glyph')
  slot.className = 'glyph' + (away ? ' away' : '')
  if (away) {
    const ns = 'http://www.w3.org/2000/svg'
    const svg = document.createElementNS(ns, 'svg')
    svg.setAttribute('viewBox', '0 0 32 32')
    const path = document.createElementNS(ns, 'path')
    path.setAttribute('d', paths.offroute)
    svg.append(path)
    return slot.replaceChildren(svg)
  }
  const glyph = glyphSvg(type, roundaboutExit)
  if (!glyph) {
    slot.className = 'glyph none'
    return slot.replaceChildren()
  }
  slot.replaceChildren(glyph.svg, ...(glyph.count ? [element('b', { className: 'turn-count', textContent: String(glyph.count) })] : []))
}

// Lanes ahead: the core's diagram, redrawn only when the junction changes. A cue
// lasts 5 s from its fix, so a lost signal never leaves an old junction up.
function setLanes(lane, time) {
  clearTimeout(state.laneExpiry)
  if (!lane) {
    state.laneOrder = null
    return ($('lanes').hidden = true)
  }
  $('lanes').hidden = false
  // At the turn itself the turn's own distance says when; "In N m" would repeat it.
  $('lanes-when').hidden = !!lane.atTurn
  $('lanes-when').textContent = lane.atTurn ? '' : 'In ' + distance(lane.until)
  if (state.laneOrder !== lane.order) {
    state.laneOrder = lane.order
    $('lanes-choice').textContent = lane.choice
    $('lanes-row').setAttribute('aria-label', lane.described)
    $('lanes-row').replaceChildren(...lane.lanes.map(laneTile))
  }
  state.laneExpiry = setTimeout(() => setLanes(null), Math.max(0, 5000 - Math.abs(Date.now() - time)))
}
function laneTile(lane) {
  const ns = 'http://www.w3.org/2000/svg'
  const svg = document.createElementNS(ns, 'svg')
  svg.setAttribute('viewBox', '0 0 32 36')
  svg.setAttribute('aria-hidden', 'true')
  for (const mark of laneMarks(lane)) {
    const path = document.createElementNS(ns, 'path')
    path.setAttribute('d', laneArrows[mark.shape])
    if (mark.mirror) path.setAttribute('transform', 'translate(32 0) scale(-1 1)')
    if (mark.thin) path.setAttribute('class', 'thin')
    svg.append(path)
  }
  return element('span', { className: laneKind(lane) }, svg)
}

// Then: the following step, with its distance only when the core reports it as close.
function setThen(step, next) {
  const row = $('then')
  const following = state.info.steps[step + 1]
  if (!following) return row.replaceChildren()
  const glyph = glyphSvg(following.type)
  row.replaceChildren(
    ...(glyph ? [glyph.svg] : []),
    element('span', {}, element('b', { textContent: 'Then ' }), following.text + (next ? ' after ' + distance(next.metres) : '')),
  )
}

function setTrip(minutes, left, planned = false) {
  $('arrival').hidden = true
  document.querySelector('.guide-bar .trip').hidden = false
  $('eta').replaceChildren(endsAbout(), element('b', { textContent: clock(Date.now() + minutes * 60000) }))
  $('left').textContent = planned ? duration(minutes) + ' · ' + distance(left) : duration(minutes) + ' · ' + distance(left) + ' left'
}
/** The time line names the end of this stage when another follows. */
const endsAbout = () =>
  state.info.stage === 'firstWalk' ? 'First walk ends about ' : state.info.next ? 'Road route ends about ' : 'Arrive about '

function wakeWarning() {
  if (state.wakeNoted) return
  state.wakeNoted = true
  guideStatus('Keep this page open and the screen on to keep guidance going.')
}
// Hold the screen awake while guiding; without it the page says so, once.
async function holdScreen() {
  if (state.wake) return
  try {
    if (!navigator.wakeLock) return wakeWarning()
    state.wake = await navigator.wakeLock.request('screen')
    state.wake.addEventListener?.('release', () => (state.wake = null))
  } catch {
    wakeWarning()
  }
}
function releaseScreen() {
  const wake = state.wake
  state.wake = null
  wake?.release?.().catch?.(() => {})
}

/** Follow `journey` from `stage`, or from its first stage: the first walk when it has one. */
async function startGuidance(journey, stage) {
  if (!(await ask('follow'))) return ($('routes-status').textContent = 'Location not used. You can still read the directions below.')
  stopGuidance()
  state.journey = journey
  state.session = core.guide(journey, stage ?? (journey.firstWalk ? 'firstWalk' : 'road'))
  state.info = state.session.info()
  // The road's own gap to the destination, kept through a new route, which ends at the road's end.
  state.stageGap = state.info.stage === 'road' ? (state.info.endGap ?? 0) : 0
  state.nextStage = null
  state.arrived = false
  state.paused = false
  show('guide')
  $('stop').textContent = 'Stop'
  $('panel').classList.remove('away')
  setGlyph(state.info.steps[0].type, state.info.steps[0].roundaboutExit)
  $('turn-distance').textContent = ''
  $('turn-text').textContent = state.info.steps[0].text
  setThen(0, null)
  setLanes(null)
  setTrip(state.info.minutes, state.info.metres, true)
  $('reroute').hidden = true
  $('reroute').disabled = false
  $('next-stage').hidden = true
  guideStatus('Waiting for your position…', true)
  drawGuide(null)
  state.stopWatch = watchLocation(onFix, onLocationError)
  waitForFix()
  holdScreen()
  $('panel').tabIndex = -1
  $('panel').focus({ preventScroll: true })
}

function waitForFix() {
  clearTimeout(state.noFix)
  state.noFix = setTimeout(() => guideStatus('Still waiting for a position. Check that location is on.'), 20000)
}

// The banner over the map. A waiting banner carries a dot, which is static under reduced motion.
function guideStatus(text, waiting = false) {
  const note = $('guide-status')
  note.replaceChildren(...(waiting ? [element('span', { className: 'dot' })] : []), text)
}

function say(text) {
  if (state.voiceOn && voice) voice.say(text)
}

function onFix(lat, lon, accuracy, time) {
  if (!state.session) return
  if (!Number.isFinite(time) || Math.abs(Date.now() - time) > 20000) {
    setLanes(null)
    return guideStatus('Waiting for a fresh position.')
  }
  waitForFix()
  let out
  try {
    out = state.session.fix(lat, lon, accuracy, time)
  } catch {
    setLanes(null)
    return guideStatus('Waiting for a fresh position.')
  }
  setLanes(out.state === 'following' ? out.lane : null, time)
  state.lastFix = { lat, lon }
  state.paused = false
  if (out.state === 'uncertain') {
    guideStatus('Position unclear. Waiting for a better signal.')
    if (out.prompt) {
      say('Waiting for a clearer position.')
      announce('Waiting for a clearer position.')
    }
    return drawGuide(null)
  }
  if (out.state === 'away') {
    $('panel').classList.add('away')
    setGlyph(0, 0, true)
    $('turn-distance').textContent = 'Off route'
    $('turn-text').textContent = 'Head ' + out.direction + ' to rejoin the route.'
    $('then').replaceChildren()
    $('reroute').hidden = false
    guideStatus('You can ask for a new route from here. That sends your position.')
    // Speak once the core reports a sustained, confident deviation.
    if (out.deviation) {
      say('Off route. Head ' + out.direction + ' to rejoin.')
      announce('Off route. Head ' + out.direction + ' to rejoin.')
    }
    return drawGuide(out)
  }
  $('panel').classList.remove('away')
  $('reroute').hidden = true
  setGlyph(out.type, out.roundaboutExit)
  $('turn-distance').textContent = out.until > 0 ? distance(out.until) : ''
  $('turn-text').textContent = out.text
  setThen(out.step, out.next)
  setTrip(out.minutes, out.remaining)
  guideStatus('')
  if (out.prompt) {
    say(out.speech)
    announce(out.speech)
  }
  drawGuide(out)
  if (out.state === 'arrived') arrive()
}

function onLocationError(error) {
  if (error.code === 1) {
    stopLocation()
    guideStatus('Location permission denied. Stop guidance to read the directions.')
  } else guideStatus('Waiting for your position…', true)
}

function arrive() {
  stopLocation()
  releaseScreen()
  const { next, endNote, stage, stages, rerouted, endGap } = state.info
  // A stage that hands on to another: location stops, and the next starts on a tap.
  state.arrived = !next
  $('panel').classList.remove('away')
  setGlyph(4)
  setLanes(null)
  const gap = state.stageGap
  const text = next
    ? endNote
    : rerouted && (gap || endGap)
      ? 'The new route ends near the original one. Check access to the destination.'
      : gap
        ? 'The road ends about ' + gap + ' m from the destination. Check the way in.'
        : 'You have arrived.'
  // At a stage end the note says it ("First walk ends here."), so the large line stays empty.
  $('turn-distance').textContent = next ? '' : 'Arrived'
  $('turn-text').textContent = text
  $('then').replaceChildren()
  document.querySelector('.guide-bar .trip').hidden = true
  $('arrival').hidden = false
  $('arrival').textContent = 'Location stopped. This app did not send your position while you followed the route, except with a new route you asked for.'
  $('reroute').hidden = true
  $('next-stage').hidden = !next
  $('next-stage').textContent = next ?? ''
  $('stop').textContent = next ? 'Stop' : 'Done'
  guideStatus('')
  say(next ? endNote : 'You have arrived.')
  announce(next ? endNote : 'You have arrived.')
  if (next) {
    state.nextStage = stages[stages.indexOf(stage) + 1]
    $('next-stage').focus({ preventScroll: true })
  }
}
$('next-stage').addEventListener('click', () => {
  if (!state.journey || !state.nextStage) return
  const stage = state.nextStage
  state.nextStage = null
  startGuidance(state.journey, stage)
})

function stopLocation() {
  state.stopWatch?.()
  state.stopWatch = null
  clearTimeout(state.noFix)
  state.lastFix = null
}

function stopGuidance() {
  state.nextStage = null
  setLanes(null)
  stopLocation()
  releaseScreen()
  state.session?.free()
  state.session = null
  voice?.stop()
}

$('stop').addEventListener('click', async () => {
  const arrived = state.arrived
  stopGuidance()
  if (state.plan) {
    show('routes')
    renderRoutes()
  } else await openSaved().catch((e) => status(e.message))
  $('routes-status').textContent = arrived ? 'You arrived. Location is off.' : 'Guidance stopped. Location is off.'
})

// A hidden page cannot guide reliably: location pauses, and resumes on return.
document.addEventListener('visibilitychange', () => {
  if (!state.session) return
  if (document.hidden) {
    if (!state.stopWatch) return
    state.paused = true
    setLanes(null)
    stopLocation()
    releaseScreen()
  } else if (state.paused) {
    state.stopWatch = watchLocation(onFix, onLocationError)
    waitForFix()
    holdScreen()
    guideStatus('Guidance paused while this page was hidden.')
  }
})

async function setVoice(on) {
  state.voiceOn = on
  $('voice').setAttribute('aria-checked', String(on))
}
$('voice').addEventListener('click', async () => {
  if (!state.voiceOn) {
    guideStatus('Checking voices…')
    if (!(await voice?.ready())) {
      await setVoice(false)
      return guideStatus('No English on-device voice, so directions stay on screen.')
    }
    guideStatus('')
  }
  await setVoice(!state.voiceOn)
})

$('reroute').addEventListener('click', async () => {
  const here = state.lastFix
  if (!here || !state.session) return
  if (!(await ask('reroute', state.info.stages.length > 1))) return
  if (!state.session || !state.lastFix) return
  // To this stage's planned end, by its own mode and with the same roads avoided.
  let req
  try {
    req = state.session.reroute(state.lastFix.lat, state.lastFix.lon)
  } catch (e) {
    return guideStatus('No new route: ' + e.message)
  }
  guideStatus('Finding a new route…')
  $('reroute').disabled = true
  const label = $('reroute').textContent
  $('reroute').textContent = 'Finding a new route…'
  const session = state.session
  // Only the guidance that asked, and is still following, takes the answer.
  const current = () => state.session === session && state.stopWatch
  try {
    const bytes = await request(new URL('api/route', service), { body: core.routeRequest(req), limit: 16 << 20, timeout: 30000 })
    if (!current()) return
    // Followed in place only if it still starts here, ends at this stage's end
    // and meets the next stage; otherwise this route stays.
    state.info = session.replace(req, bytes)
    $('reroute').hidden = true
    $('panel').classList.remove('away')
    setGlyph(state.info.steps[0].type, state.info.steps[0].roundaboutExit)
    $('turn-distance').textContent = ''
    $('turn-text').textContent = state.info.steps[0].text
    setThen(0, null)
    guideStatus('New route ready.')
    announce('New route ready.')
    setTimeout(() => $('guide-status').textContent === 'New route ready.' && guideStatus(''), 4000)
  } catch (e) {
    if (!current()) return
    guideStatus(
      navigator.onLine && !e.offline
        ? e.message === 'No suitable replacement'
          ? 'No new route that keeps to this journey. Head back to the route.'
          : 'No new route: ' + e.message
        : (navigator.onLine ? e.message : 'You are offline.') + ' Head back to the route; a new one needs a connection.',
    )
  } finally {
    $('reroute').disabled = false
    $('reroute').textContent = label
  }
})

function drawGuide(out) {
  state.lastOut = out
  const path = state.info.path
  drawMap($('canvas'), {
    routes: [path],
    selected: 0,
    start: { lat: path[0][0], lon: path[0][1] },
    end: { lat: path.at(-1)[0], lon: path.at(-1)[1] },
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
  state.saved = saved
  $('saved').hidden = !saved
  if (saved) {
    $('saved-name').textContent = saved.journey.name
    $('saved-detail').textContent = modeName[saved.journey.mode] + ' · saved ' + new Date(saved.savedAt).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric' })
    $('open-saved').setAttribute('aria-label', 'Open saved route to ' + saved.journey.name)
    $('forget-saved').setAttribute('aria-label', 'Delete saved route')
    // Offline at launch with a saved route: it moves to the top.
    if (!navigator.onLine) {
      document.querySelector('.plan-a').prepend($('saved'))
      status('You are offline. Your saved route works; a new route needs a connection.')
    } else document.querySelector('.plan-b').insertBefore($('saved'), $('status').nextSibling)
  }
  return saved
}

async function openSaved() {
  const saved = await readJourney()
  if (!saved) return refreshSaved()
  state.plan?.free()
  state.plan = null
  clearTraffic()
  state.journey = saved.journey
  $('walks-section').hidden = true
  const guide = core.guide(saved.journey)
  const info = guide.info()
  guide.free()
  state.to = { name: info.name, lat: info.path.at(-1)[0], lon: info.path.at(-1)[1] }
  $('routes-to').textContent = info.name
  $('routes-from').textContent = modeName[saved.journey.mode] + ' · saved route'
  $('routes-status').textContent = ''
  $('traffic-section').hidden = false
  $('check-traffic').hidden = true
  $('save').hidden = true
  $('traffic-note').textContent = 'Saved route. Traffic reports are not stored with it.'
  $('route-list').replaceChildren(
    element(
      'li',
      {},
      element(
        'div',
        { className: 'route selected' },
        element('span'),
        element('span', { className: 'route-time', textContent: duration(info.minutes) }),
        element('span', { className: 'route-distance', textContent: distance(info.metres) }),
        info.walks ? element('span', { className: 'route-extra', textContent: info.walks }) : null,
        element('span', { className: 'route-extra', textContent: 'Saved on this device' }),
      ),
    ),
  )
  renderSteps(saved.journey)
  show('routes')
  $('routes-title').tabIndex = -1
  $('routes-title').focus({ preventScroll: true })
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
  status('Saved route deleted from this device.')
})

// ---------- Home ----------
let land = null
async function drawHome() {
  land ??= fetch('./shared/land.json').then((r) => r.json()).catch(() => null)
  drawMap($('canvas'), { land: await land, start: state.from, end: state.to })
}

// A turned screen is drawn again, so the map keeps its framing.
let resizing = 0
addEventListener('resize', () => {
  clearTimeout(resizing)
  resizing = setTimeout(() => {
    const view = document.body.dataset.view
    if (view === 'plan') drawHome()
    else if (view === 'guide' && state.info) drawGuide(state.lastOut)
    else if (view === 'routes' && state.plan) renderRoutes()
  }, 120)
})

show('plan')
drawHome()
refreshSaved()
document.body.dataset.ready = 'true'
