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
  return min < 1 ? 'just now' : min + ' min ago'
}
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
    'Check Welsh traffic reports',
    'Download the current Traffic Wales snapshot from ' + service.host + '. Everyone receives the same file and no route details are sent. Reports are matched to your routes on this device and expire after 20 minutes.',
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
  if (state.allowed.has(kind)) return Promise.resolve(true)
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
        if (yes && !['save', 'reroute'].includes(kind)) state.allowed.add(kind)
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
    const bytes = await gunzip(new Uint8Array(await (await fetch('./shared/cities.json.gz')).arrayBuffer()))
    return core.towns(bytes)
  })()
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
    choose('from', { name: 'Current location', lat, lon })
    status('Start set to your current location.')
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

$('search').addEventListener('submit', async (event) => {
  event.preventDefault()
  if (!state.to) return status('Choose a destination from the matches first.')
  if (!state.from) return status('Choose a start, or use your location.')
  if (!(await ask('route'))) return status('No request sent. Routes need a connection to ' + service.host + '.')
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
  $('traffic-note').textContent = req.mode === 'drive' ? 'Optional. Official reports for Wales only.' : ''
  show('routes')
  renderRoutes()
}

function renderRoutes() {
  const traffic = state.traffic
  $('route-list').replaceChildren(
    ...state.summary.map((route, i) => {
      const reports = traffic?.routes[i]
      const extra = [
        route.slowerSeconds >= 30 ? '+' + duration(route.slowerSeconds / 60) : null,
        route.via.length ? 'via ' + route.via.join(', ') : null,
      ].filter(Boolean)
      const tags = [
        ...route.reasons,
        route.toll ? 'Toll' : null,
        route.motorway ? 'Motorway' : null,
        route.ferry ? 'Ferry' : null,
        reports ? (reports.length ? reports.length + (reports.length === 1 ? ' report' : ' reports') + ' nearby' : 'No reports nearby') : null,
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
        element('strong', { textContent: (r.kind === 'works' ? 'Roadworks' : 'Incident') + ' · ' + distance(r.metres) + ' along' }),
        ' ' + r.title + (r.times ? ' (' + r.times + ')' : ''),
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
function clearTraffic(note = '') {
  clearTimeout(state.trafficTimer)
  state.traffic = null
  $('traffic-note').textContent = note
  $('alerts').replaceChildren()
}
$('check-traffic').addEventListener('click', async () => {
  if (!(await ask('traffic'))) return ($('traffic-note').textContent = 'Not checked. Routes are compared without reports.')
  $('traffic-note').textContent = 'Checking…'
  try {
    const bytes = await request(new URL('traffic/wales-v1.json', service), { limit: 512 * 1024, timeout: 12000 })
    const result = state.plan.traffic(bytes, Date.now())
    clearTraffic()
    state.traffic = result
    $('traffic-note').textContent =
      result.credit + ' · Open Government Licence v3.0 · published ' + ago(result.asOf) + '. Reports are advisory and never change a route time.'
    state.trafficTimer = setTimeout(() => {
      clearTraffic('Those reports have expired. Check again for current ones.')
      renderRoutes()
    }, Math.max(0, result.expires - Date.now()))
    renderRoutes()
  } catch (e) {
    clearTraffic(e.message === 'No current bulletin' ? 'No current Welsh reports are available. Routes are unchanged.' : 'Reports unavailable: ' + e.message)
    renderRoutes()
  }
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
    if (out.prompt) say('Off route. Head ' + out.direction + ' to rejoin.')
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

$('voice').addEventListener('click', () => {
  if (!voice?.available()) {
    $('voice').textContent = 'No offline voice'
    $('voice').disabled = true
    return guideStatus('This device has no on-device voice, so directions stay on screen.')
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
  try {
    const bytes = await request(new URL('api/route', service), { body: core.routeRequest(req), limit: 16 << 20, timeout: 30000 })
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
