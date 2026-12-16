// Web host for the navigation core. This file wires the screen, consent and
// platform services to core.wasm; it makes no routing or guidance decisions.
import { canPair, checkedAt, clearPairing, consentKey, dropIncoming, featureRows, incoming, isKey, offers, readInfo, readPairing, refusal, takeFragment, writePairing } from './service.js'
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
import { clearCorridor, coveredMetres, createStreet, credit, drawable, fetchCorridor, forgetStreet, remember, remembered } from './street.js'
import { pickPoint } from './picker.js'
import { glyphFor, laneArrows, laneKind, laneMarks, legs, paths } from './glyphs.js'
import {
  canReverse,
  describeTrip,
  distance,
  duration,
  finishIn,
  maxStops,
  moveStop,
  reverseTrip,
  startLabel,
  stayLabel,
  stayOptions,
  stopProblem,
  stoppedStatus,
  timeLinePrefix,
  tripStatus,
} from './stops.js'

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
  // Trips with stops. `stops` are the Plan rows; `trip` holds the legs while Routes is open.
  stops: [],
  trip: null,
  savedTrip: null,
  leg: null,
  record: null,
  resume: null,
  nextStep: null,
  finding: null,
}
for (const el of document.querySelectorAll('.host')) el.textContent = service.host

// ---------- What the service offers ----------
// This browser is paired with the service that served this page, by a key held in this
// origin's storage. Nothing that needs the service is offered without one, and a feature
// the service does not list is not offered either.
const paired = () => !!readPairing()
const has = (feature) => offers(paired(), readPairing()?.info, feature)
const trafficHint = () => {
  const wales = has('trafficWales')
  const scotland = has('trafficScotland')
  return wales && !scotland ? 'Optional. Official reports for Wales.' : scotland && !wales ? 'Optional. Road works in Scotland.' : 'Optional. Official reports for Wales and road works in Scotland.'
}
const trafficSources = () => sources.filter((s) => has(s.name === 'wales' ? 'trafficWales' : 'trafficScotland'))

// ---------- The street map ----------
// Offered only by a checked service that names street tiles, in a browser that can draw them. On only
// after the person agreed for this service; a refusal is never kept. On Routes it reads the service's
// squares as they are looked at; while following, only the corridor fetched once at Start.
const streetOffered = () => paired() && drawable() && !!readPairing()?.info?.features?.tiles
const streetOn = () => streetOffered() && remembered() === service.host
const liveTiles = () => service.origin + service.pathname + 'tiles/islands/{z}/{x}/{y}.mvt'
const street = createStreet({
  parts: { box: $('street'), caption: $('street-caption'), recentre: $('street-recentre'), orient: $('street-orient') },
  service,
  key: () => readPairing()?.key,
  follow: (step) => core.mapFollow(step),
  onCaption: (text) => announce(text),
  onKeyRefused: () => document.dispatchEvent(new Event('service-refusal')),
})
/** Draw the map as before, and the street map over it when it is on and has squares for this screen. */
function paint(args) {
  drawMap($('canvas'), args)
  const view = document.body.dataset.view
  state.painted = args
  let wanted = null
  if (streetOn()) {
    if (view === 'guide') wanted = state.corridor === 'ready' ? 'corridor://follow/{z}/{x}/{y}' : null
    else if (view === 'routes' && navigator.onLine) wanted = liveTiles()
  }
  street.update({ ...args, time: state.lastTime, mode: state.info?.mode ?? 'drive' }, wanted)
  $('street-pill').hidden = !(view === 'routes' && streetOffered() && !streetOn())
}
$('street-pill').addEventListener('click', async () => {
  if (!(await ask('tiles'))) {
    $('routes-status').textContent = 'Street map off. Nothing was sent.'
    return announce('Street map off. Nothing was sent.')
  }
  remember(service.host)
  street.reset()
  $('routes-status').textContent = 'Street map on.'
  if (state.painted) paint(state.painted)
  $('routes-title').focus({ preventScroll: true })
})

// ---------- Formatting ----------
/** Where a route starts or ends away from the pins: straight-line distances, not the walk. */
const missedWay = (start, end, from = 'your start', to = 'the destination') =>
  start && end
    ? 'Starts about ' + distance(start) + ' from ' + from + ' and ends about ' + distance(end) + ' from ' + to
    : start
      ? 'Starts about ' + distance(start) + ' from ' + from
      : end
        ? 'Ends about ' + distance(end) + ' from ' + to
        : null
const clock = (ms) => new Date(ms).toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit' })
const ago = (ms) => {
  const min = Math.max(0, Math.round((Date.now() - ms) / 60000))
  return min < 1 ? 'just now' : min < 90 ? min + ' min ago' : Math.round(min / 60) + ' hours ago'
}
const when = (ms) =>
  new Date(ms).toLocaleString('en-GB', { weekday: 'short', day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' })
function show(section) {
  for (const id of ['plan', 'service', 'pair', 'routes', 'guide']) $(id).hidden = id !== section
  document.body.dataset.view = section
  // The map sits in the guidance layout while following, and in the app grid otherwise.
  const map = $('map')
  if (section === 'guide') $('guide-map').prepend(map)
  else if (map.parentElement !== $('app')) $('app').prepend(map)
  // A pairing link that arrived during guidance waits until guidance ends.
  if (section !== 'guide' && incoming()) queueMicrotask(handleIncoming)
  // The street map belongs to Routes and Guidance only, and its pill to Routes.
  street.caption(null)
  if (section !== 'routes' && section !== 'guide') street.remove()
  if (section !== 'routes') $('street-pill').hidden = true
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
// say what whoever runs the service sees.
/** What the saved slot holds, route or trip: its place, mode and (for a trip) its stops. */
const savedInfo = (saved) => {
  const j = saved.journey
  return j.version === 2 ? { trip: true, name: j.parts.at(-1).name, mode: j.parts[0].mode, stops: j.parts.length - 1 } : { trip: false, name: j.name, mode: j.mode }
}
const browserPositioning = 'Your browser decides how, and may use nearby Wi-Fi or mobile networks.'
const disclosures = {
  postcode: (area) => ({
    title: 'Look up postcode area ' + area,
    lede: 'Your full postcode is matched on this device, from a list for its area.',
    facts: [
      ['Sent to', service.host],
      ['What is sent', 'Only the area letters, ' + area + '.'],
      ['Whoever runs this service sees', 'Your IP address and the area.'],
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
      ['What is sent', 'Your start and destination, how you travel and any roads to avoid. Nothing else.'],
      ['Whoever runs this service sees', 'Your IP address and these two points. Repeated requests can reveal your movement.'],
      ['On this device', 'Comparing the routes.'],
    ],
    yes: 'Find routes',
  }),
  // A trip is never covered by the route consent, and never covers it.
  stops: (legs) => ({
    title: 'Find routes with stops',
    lede: 'Each leg of the trip is calculated on a server, one leg at a time.',
    facts: [
      ['Sent to', service.host],
      ['What is sent', legs + " requests, one for each leg. Each carries only its leg's two points, how you travel and any roads to avoid. Nothing else."],
      ['Whoever runs this service sees', 'Your IP address and the points of each request. Requests from one IP address can be linked, so together they can show your whole trip.'],
      ['On this device', 'Your stay times, and putting the legs together into one trip.'],
      ['If you cancel', 'Legs already requested have been sent. The rest are not.'],
    ],
    yes: 'Find routes',
  }),
  traffic: () => {
    const wales = has('trafficWales')
    const scotland = has('trafficScotland')
    return {
      title: 'Check traffic reports',
      lede: wales && scotland ? 'Two shared files, the same for everyone.' : 'One shared file, the same for everyone.',
      facts: [
        ['Sent to', service.host],
        ['What is sent', 'Nothing about your routes.'],
        ['Whoever runs this service sees', 'Your IP address.'],
        [
          'On this device',
          wales && scotland
            ? 'Matching reports to your routes. Welsh reports expire after 20 minutes, and each Scottish entry when its works end.'
            : wales
              ? 'Matching reports to your routes. Welsh reports expire after 20 minutes.'
              : 'Matching reports to your routes. Each Scottish entry expires when its works end.',
        ],
      ],
      yes: 'Check reports',
    }
  },
  connect: (replaces) => ({
    title: 'Connect to ' + service.host,
    lede: 'Routes you find will be calculated by this service.',
    facts: [
      ['Sent to', service.host],
      ['What is sent now', 'One request with your service key, to read what the service offers.'],
      ['Whoever runs this service sees', 'Your IP address now. Later, the points of each route you ask for, and when. Choose a service you run, or one run by someone you trust.'],
      ['On this device', 'The key, until you unpair this browser. The key is not shown again in full.'],
      ...(replaces ? [['Replaces', 'The key this browser holds for ' + service.host + '. Questions you answered for it are asked again.']] : []),
    ],
    yes: 'Connect',
  }),
  forgetService: () => ({
    title: 'Unpair this browser',
    lede: 'The key for ' + service.host + ' is removed from this browser. Your saved route stays. To find routes here again, pair this browser.',
    facts: [],
    yes: 'Unpair',
  }),
  tiles: () => ({
    title: 'Show the street map',
    lede: 'Map squares come from your service as you look around.',
    facts: [
      ['Sent to', service.host],
      ['What is sent', 'Which map squares to draw: roughly the area you are looking at, and how closely. Nothing else.'],
      ['Whoever runs this service sees', 'Your IP address and the areas you view. Looking at the same places often can show where you live or go.'],
      ['While you follow a route', 'The map along the route is fetched in one go when you press Start. That shows ' + service.host + ' when you set off and which route you chose. Nothing is fetched because of where you are.'],
      ['On this device', 'Map squares are kept only while the app is open. A saved route keeps its own map until you delete it.'],
      ['Remembered', 'Until you turn off the street map in Map and alerts.'],
    ],
    yes: 'Show street map',
  }),
  follow: () => ({
    title: 'Follow with your location',
    lede: 'Your position guides you turn by turn.',
    facts: [
      ['On this device', 'This app does not send your position while you follow the route. Asking for a new route sends it, and you are asked first.'],
      ['Positioning', browserPositioning],
      ['In the background', 'Guidance pauses if you leave this page, and resumes when you return.'],
      ['Stops', 'When you arrive or press Stop.'],
      ...(streetOn() ? [['Street map', 'The map along the route is fetched in one go from ' + service.host + ' as guidance starts, which shows when you set off and which route you chose. Nothing is fetched because of where you are.']] : []),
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
      ['Whoever runs this service sees', 'Your IP address and where you are now.'],
      ...(streetOn() ? [['Also fetched', 'The map along the new route, once.']] : []),
    ],
    yes: 'Find new route',
  }),
  // `where` names the end of a trip's leg: { stop: i } for a stop, or { trip: true } for the destination.
  walk: (first, gap, where = {}) => ({
    title: first ? 'Check the first walk' : 'Check the final walk',
    lede: first
      ? 'The road route starts about ' + distance(gap) + ' from your start, in a straight line.'
      : 'The road route ends about ' + distance(gap) + ' from ' + (where.stop ? 'stop ' + where.stop : 'the destination') + ', in a straight line.',
    facts: [
      ['Sent to', service.host],
      [
        'What is sent',
        first
          ? 'Your start and where the road route begins, nothing else.'
          : 'Where the road route ends and ' + (where.stop ? 'stop ' + where.stop : 'your destination') + ', nothing else.',
      ],
      ['Whoever runs this service sees', 'Your IP address and these two points.'],
      ['Then', 'A walk that reaches both points is added to this ' + (where.stop || where.trip ? 'leg' : 'route') + '. Check parking and access.'],
    ],
    yes: 'Check walk',
  }),
  forget: (saved) => ({
    title: 'Delete saved trip',
    lede: 'The trip to ' + saved.name + ', with its ' + saved.stops + ' stops, is removed from this device.',
    facts: [],
    yes: 'Delete',
  }),
  lists: () => ({
    title: 'Download the full place lists',
    lede: "The planner's full street and place lists for Great Britain and Ireland, searched on this device.",
    facts: [
      ['Sent to', service.host],
      ['What is sent', 'Nothing about your search. Two shared files, the same for everyone, 16 MB in all.'],
      ['Whoever runs this service sees', 'Your IP address.'],
      ['On this device', 'The lists are kept until you close this page.'],
    ],
    yes: 'Download',
  }),
  // `trip` is the number of stops when a trip with stops is being saved.
  save: (trip) => ({
    title: 'Save for offline use',
    lede: '',
    facts: [
      ['Kept on', 'This device, until you delete it.'],
      ...(trip === undefined ? [] : [['Includes', 'Your start, ' + trip + (trip === 1 ? ' stop' : ' stops') + ' and destination, the stay times, and the chosen route for each leg.']]),
      ...(state.saved ? [['Replaces', savedInfo(state.saved).trip ? 'Your saved trip to ' + savedInfo(state.saved).name + ', with its ' + savedInfo(state.saved).stops + ' stops.' : 'Your saved route to ' + savedInfo(state.saved).name + '.']] : []),
      ['Also kept', 'The app’s own files, so it opens without a connection.'],
      ['Not covered', 'A different route still needs a connection.'],
    ],
    yes: 'Save',
  }),
}
function ask(kind, ...args) {
  // A postcode lookup names its area, so each area is asked about separately.
  const key = consentKey(service.host, kind, kind === 'postcode' ? args[0] : undefined)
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
        // Saving, rerouting, checking a walk and a trip with stops are confirmed every time.
        if (yes && !['save', 'reroute', 'walk', 'stops', 'forget', 'connect', 'forgetService'].includes(kind)) state.allowed.add(key)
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

async function searchFullLists(f) {
  const input = f.input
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

/** Search every field again, so each shows the lists' state; a chosen match stays. */
function showListState() {
  for (const f of allFields()) if (!f.get() && f.input.value.trim().length >= 2) search(f)
}

/** A place field: the destination, the start or a stop. */
const placeField = ({ input, list, error, get, set, near, next, title, said }) => ({ input, list, error, get, set, near, next, title, said })
const fields = {
  to: placeField({
    input: $('to'),
    list: $('to-results'),
    error: $('to-error'),
    get: () => state.to,
    set: (p) => (state.to = p),
    near: () => state.from,
    next: () => $('from'),
    title: () => 'Choose the destination',
    said: () => 'Destination set to the point on the map.',
  }),
  from: placeField({
    input: $('from'),
    list: $('from-results'),
    error: $('from-error'),
    get: () => state.from,
    set: (p) => (state.from = p),
    near: () => state.to,
    next: () => state.stops[0]?.field.input ?? null,
    title: () => 'Choose the start',
    said: () => 'Start set to the point on the map.',
  }),
}
const allFields = () => [fields.to, fields.from, ...state.stops.map((s) => s.field)]

/** Reverse is offered only when it can swap two chosen places, never a position. */
function syncPlan() {
  $('reverse').hidden = !canReverse(state)
}

function choose(f, place) {
  f.set(place)
  fieldError(f, '')
  f.input.value = place.name
  f.list.replaceChildren()
  syncPlan()
  drawHome()
}

async function search(f) {
  const input = f.input
  const list = f.list
  const q = input.value.trim()
  f.set(null)
  syncPlan()
  if (q.length < 2) return list.replaceChildren()
  const area = core.postcodeArea(q)
  if (area && !has('postcodes'))
    return list.replaceChildren(
      element('li', { className: 'hint', textContent: !paired() ? 'Postcodes are looked up on ' + service.host + ' once this browser is paired. Try a place, a street or coordinates.' : 'Your service does not look up postcodes. Try a place, a street or coordinates.' }),
    )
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
        if (hit) choose(f, hit)
        else status('That postcode is not in the list.')
      } catch (e) {
        status('Postcode lookup failed: ' + e.message)
      }
    })
    return list.replaceChildren(element('li', {}, button))
  }
  const places = await loadDirectory()
  if (input.value.trim() !== q) return
  // The point before it, once chosen, ranks nearby matches first. It stays here.
  const other = f.near()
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
      button.addEventListener('click', () => choose(f, { name: hit.label ?? hit.name, lat: hit.lat, lon: hit.lon }))
      return element('li', {}, button)
    }),
  )
  if (hits.some((hit) => hit.kind === 'place' || hit.kind === 'street'))
    list.append(element('li', { className: 'hint credit', textContent: 'Places © OpenStreetMap contributors' }))
  const ready = fullLists.state === 'ready'
  if (!hits.length)
    list.replaceChildren(
      element('li', { className: 'hint', textContent: has('postcodes') ? (ready ? 'Not in the full lists.' : 'Not in the built-in lists.') + ' Try a town, a postcode or coordinates.' : 'Not in the built-in lists. Try a town or coordinates.' }),
    )
  // Coordinates need no list, so the offer stays away from them.
  if (hits.some((hit) => hit.kind === 'coordinates')) return
  if (!has('fullLists') && !ready) return
  if (fullLists.state === 'loading') list.append(element('li', { className: 'hint', textContent: 'Downloading the full lists…' }))
  else if (!ready) {
    const failed = fullLists.state === 'failed'
    const more = element(
      'button',
      { type: 'button', className: 'result more' },
      element('span', { className: 'name', textContent: failed ? 'Try the full lists again' : 'Search the full lists' }),
      element('span', {
        className: 'hint',
        textContent: failed ? 'The download failed. ' + fullLists.message : "The planner's full street and place lists. Downloads 16 MB, after asking.",
      }),
    )
    more.dataset.kind = 'lists'
    more.addEventListener('click', () => searchFullLists(f))
    list.append(element('li', {}, more))
  }
}
/** Search as the traveller types, clear the field's error, and let Return move on. */
function bindField(f) {
  let timer
  // Open the bundled lists while the traveller starts typing.
  f.input.addEventListener('focus', () => loadDirectory().catch(() => {}), { once: true })
  f.input.addEventListener('input', () => {
    fieldError(f, '')
    clearTimeout(timer)
    timer = setTimeout(() => search(f).catch((e) => status(e.message)), 120)
  })
  f.input.addEventListener('keydown', (e) => {
    if (e.key !== 'Enter') return
    const next = f.next?.()
    if (!next) return
    e.preventDefault()
    next.focus()
  })
}
for (const f of [fields.to, fields.from]) bindField(f)

$('here').addEventListener('click', async () => {
  if (!(await ask('location'))) return
  status('Finding your position…')
  try {
    const { lat, lon } = await currentLocation()
    // Named with its time, so a position left from much earlier is recognisable.
    const at = Date.now()
    choose(fields.from, { name: 'Your location at ' + clock(at), lat, lon, at })
    status('Start set to your location.')
  } catch (e) {
    status(e.message + ' Search for a start instead.')
  }
})

// Choosing a point on the map. The map is drawn here from the bundled outline
// and town list, so moving it sends nothing. The point is named as typed
// coordinates are, by the core.
let townRows = null
function bindPick(button, f) {
  button.addEventListener('click', async () => {
    let places
    try {
      places = await loadDirectory()
    } catch (e) {
      return status(e.message)
    }
    land ??= fetch('./shared/land.json').then((r) => r.json()).catch(() => null)
    townRows ??= JSON.parse(new TextDecoder().decode(townBytes)).filter((r) => r[1] === 'GB' || r[1] === 'IE')
    $('picker-title').textContent = f.title()
    // Every place already chosen, to aim by.
    const marks = [
      state.from && { ...state.from, kind: 'start' },
      ...state.stops.map((s) => s.place && s.field !== f && { ...s.place, kind: 'stop' }),
      state.to && { ...state.to, kind: 'end' },
    ].filter(Boolean)
    const point = await pickPoint($('picker'), { land: await land, towns: townRows, marks, centre: f.get() ?? f.near() ?? state.from ?? state.to })
    // Back to the button, as a closed dialog should; WebKit does not focus a clicked button itself.
    button.focus()
    if (!point) return
    const [hit] = places.search(point.lat.toFixed(5) + ', ' + point.lon.toFixed(5)).filter((h) => h.kind === 'coordinates')
    if (!hit) return status('That point could not be used. Try typing coordinates.')
    choose(f, { name: hit.name, lat: hit.lat, lon: hit.lon })
    status(f.said())
  })
}
for (const button of document.querySelectorAll('.pick')) bindPick(button, fields[button.dataset.field])

function status(text) {
  $('status').textContent = text
}
// An error belongs under its field, with the field edge and focus (empty clears it).
function fieldError(f, text) {
  f.error.textContent = text
  f.error.hidden = !text
  if (text) f.input.setAttribute('aria-invalid', 'true')
  else f.input.removeAttribute('aria-invalid')
}

// ---------- Stops ----------
// Up to four stops sit between the start and the destination, in travel
// order. Each row owns its elements; its ids follow its place in the list.
function planAnnounce(text) {
  const live = $('plan-announce')
  live.textContent = ''
  setTimeout(() => (live.textContent = text), 50)
}
const arrow = (d) => {
  const ns = 'http://www.w3.org/2000/svg'
  const svg = document.createElementNS(ns, 'svg')
  svg.setAttribute('viewBox', '0 0 24 24')
  svg.setAttribute('aria-hidden', 'true')
  const path = document.createElementNS(ns, 'path')
  path.setAttribute('d', d)
  svg.append(path)
  return svg
}

function makeStop() {
  const stop = { place: null, stay: 0 }
  const p = {
    badge: element('span', { className: 'badge' }),
    label: element('label', { className: 'sr-only' }),
    input: element('input', { type: 'search', placeholder: 'Place, street or postcode' }),
    error: element('p', { className: 'error', hidden: true }),
    list: element('ul', { className: 'results' }),
    pick: element('button', { type: 'button', className: 'pick', textContent: 'Choose on the map' }),
    stayLabel: element('label', { textContent: 'Stay' }),
    stay: element('select', {}, ...stayOptions.map((m) => element('option', { value: String(m), textContent: stayLabel(m) }))),
    up: element('button', { type: 'button', className: 'arrow' }, arrow('M12 19L12 5M6 11L12 5L18 11')),
    down: element('button', { type: 'button', className: 'arrow' }, arrow('M12 5L12 19M6 13L12 19L18 13')),
    remove: element('button', { type: 'button', className: 'text', textContent: 'Remove' }),
  }
  p.badge.setAttribute('aria-hidden', 'true')
  p.input.setAttribute('inputmode', 'search')
  const index = () => state.stops.indexOf(stop)
  stop.parts = p
  stop.field = placeField({
    input: p.input,
    list: p.list,
    error: p.error,
    get: () => stop.place,
    set: (place) => (stop.place = place),
    near: () => (index() > 0 ? state.stops[index() - 1].place : state.from),
    next: () => state.stops[index() + 1]?.field.input ?? $('find'),
    title: () => 'Choose stop ' + (index() + 1),
    said: () => 'Stop ' + (index() + 1) + ' set to the point on the map.',
  })
  stop.el = element(
    'li',
    { className: 'via' },
    p.badge,
    element(
      'div',
      { className: 'stop-body' },
      p.label,
      p.input,
      p.error,
      p.list,
      p.pick,
      element('div', { className: 'stop-controls' }, element('span', { className: 'stay' }, p.stayLabel, p.stay), p.up, p.down, p.remove),
    ),
  )
  p.stay.addEventListener('change', () => (stop.stay = Number(p.stay.value)))
  p.up.addEventListener('click', () => moveRow(stop, -1))
  p.down.addEventListener('click', () => moveRow(stop, 1))
  p.remove.addEventListener('click', () => removeRow(stop))
  bindField(stop.field)
  bindPick(p.pick, stop.field)
  return stop
}

/** Number every row again, so ids, names and the ends of the arrows follow the order. */
function renumberStops() {
  const n = state.stops.length
  state.stops.forEach((stop, i) => {
    const k = i + 1
    const p = stop.parts
    p.badge.textContent = String(k)
    p.input.id = 'via-' + k
    p.input.setAttribute('aria-controls', 'via-' + k + '-results')
    p.input.setAttribute('aria-describedby', 'via-' + k + '-error')
    p.label.htmlFor = p.input.id
    p.label.textContent = 'Stop ' + k
    p.error.id = 'via-' + k + '-error'
    p.list.id = 'via-' + k + '-results'
    p.list.setAttribute('aria-label', 'Stop ' + k + ' matches')
    p.stay.id = 'stay-' + k
    p.stay.value = String(stop.stay)
    p.stay.setAttribute('aria-label', 'Stay at stop ' + k)
    p.stayLabel.htmlFor = p.stay.id
    p.up.setAttribute('aria-label', 'Move stop ' + k + ' earlier')
    p.down.setAttribute('aria-label', 'Move stop ' + k + ' later')
    // Disabled, not hidden, at the ends, so a row never shifts; both go with one stop.
    p.up.disabled = i === 0
    p.down.disabled = i === n - 1
    p.up.hidden = p.down.hidden = n < 2
    p.remove.setAttribute('aria-label', 'Remove stop ' + k)
  })
  $('stops').hidden = !n
  $('add-stop').hidden = n >= maxStops
  $('stops-full').hidden = n < maxStops
  syncPlan()
  drawHome()
}

$('add-stop').addEventListener('click', () => {
  if (state.stops.length >= maxStops) return
  const stop = makeStop()
  state.stops.push(stop)
  $('stop-list').append(stop.el)
  renumberStops()
  stop.parts.input.focus()
})

function moveRow(stop, by) {
  const i = state.stops.indexOf(stop)
  const next = moveStop(state.stops, i, by)
  if (next === state.stops) return
  state.stops = next
  $('stop-list').append(...state.stops.map((s) => s.el))
  renumberStops()
  planAnnounce('Stop moved. It is now stop ' + (i + by + 1) + '.')
  // Focus stays on the same arrow in its new place, or on the other when that end is now disabled.
  const same = by < 0 ? stop.parts.up : stop.parts.down
  ;(same.disabled ? (by < 0 ? stop.parts.down : stop.parts.up) : same).focus()
}

function removeRow(stop) {
  const i = state.stops.indexOf(stop)
  state.stops.splice(i, 1)
  stop.el.remove()
  renumberStops()
  planAnnounce('Stop ' + (i + 1) + ' removed.')
  ;(state.stops[i]?.parts.input ?? state.stops[i - 1]?.parts.input ?? $('add-stop')).focus()
}

$('reverse').addEventListener('click', () => {
  if (!canReverse(state)) return
  const swapped = reverseTrip({ from: state.from, to: state.to, stops: state.stops })
  Object.assign(state, { from: swapped.from, to: swapped.to, stops: swapped.stops })
  fields.from.input.value = state.from.name
  fields.to.input.value = state.to.name
  for (const f of allFields()) fieldError(f, '')
  $('stop-list').append(...state.stops.map((s) => s.el))
  renumberStops()
  planAnnounce('Trip reversed.')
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
  if (!state.to) return fieldError(fields.to, 'Choose a destination from the list.'), $('to').focus(), false
  if (!state.from) return fieldError(fields.from, 'Choose a start from the list, or use your location.'), $('from').focus(), false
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
  if (state.finding) return
  // With no key nothing is sent and nothing is asked: say so first, before any field check.
  if (!paired()) return noService()
  if (!ready()) return
  if (state.stops.length) return findTrip()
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
    status(navigator.onLine && !e.offline ? (e.service ? e.message : 'No route: ' + e.message) : (navigator.onLine ? e.message : 'You are offline.') + ' Finding a route needs a connection; saved journeys still work.')
  } finally {
    clearTimeout(busy)
    $('find').textContent = label
    $('find').disabled = false
  }
})

// ---------- Trip with stops ----------
// One request for each leg, in travel order, one at a time. A leg counts as
// sent from the moment its request starts; nothing links one to the next.
async function findTrip() {
  const problem = stopProblem(state.from, state.stops)
  if (problem) {
    const f = state.stops[problem.index].field
    fieldError(f, problem.text)
    return f.input.focus()
  }
  const n = state.stops.length + 1
  if (!(await ask('stops', n))) return status('No request sent. Routes need a connection to ' + service.host + '.')
  // The start may have aged while the question was open.
  if (!ready()) return
  if (!navigator.onLine) return status('You are offline. Finding a route needs a connection; saved journeys still work.')
  // The places as asked for: the fields stay editable while the answers are on their way.
  const places = {
    from: state.from,
    to: state.to,
    stops: state.stops.map((s) => s.place),
    stays: state.stops.map((s) => s.stay),
  }
  const points = [places.from, ...places.stops, places.to]
  const how = { mode: mode(), ...(mode() === 'drive' && avoid().length ? { avoid: avoid() } : {}) }
  const find = { abort: new AbortController(), cancelled: false, sent: 0 }
  state.finding = find
  $('find').hidden = true
  $('cancel-find').hidden = false
  $('cancel-find').focus()
  const reqs = []
  const plans = []
  const tripCore = core.trip()
  let adopted = false
  let message = ''
  const failure = (kind, leg, reason) => tripStatus(kind, { leg, legs: n, sent: find.sent, host: service.host, reason })
  try {
    for (let k = 0; k < n && !find.cancelled; k++) {
      const req = {
        from: { lat: points[k].lat, lon: points[k].lon },
        to: { lat: points[k + 1].lat, lon: points[k + 1].lon },
        mode: how.mode,
        alternates: true,
        ...(how.avoid ? { avoid: how.avoid } : {}),
      }
      status('Finding leg ' + (k + 1) + ' of ' + n + '…')
      find.sent++
      let bytes
      try {
        bytes = await request(new URL('api/route', service), { body: core.routeRequest(req), limit: 16 << 20, timeout: 30000, signal: find.abort.signal })
      } catch (e) {
        if (find.cancelled) break
        message = !navigator.onLine ? failure('offline', k + 1) : e.offline ? failure('lost', k + 1) : e.service ? failure('service', k + 1, e.message) : failure('noRoute', k + 1, e.message)
        break
      }
      if (find.cancelled) break
      // The core decides whether a leg has a usable option: an answer that does not fit, or a pin too far from a road.
      let plan
      try {
        plan = core.plan(req, bytes)
        tripCore.set(k, plan, 0)
      } catch (e) {
        plan?.free()
        message = /more than 500 m from a road|^No usable route/.test(e.message) ? failure('unusable', k + 1) : failure('noRoute', k + 1, e.message)
        break
      }
      plans.push(plan)
      reqs.push(req)
    }
    if (find.cancelled) message = failure('cancelled')
    if (message) {
      for (const plan of plans) plan.free()
      return status(message)
    }
    openTrip(tripCore, plans, reqs, places, how)
    adopted = true
    status('')
  } finally {
    if (!adopted) tripCore.free()
    state.finding = null
    $('cancel-find').hidden = true
    $('find').hidden = false
    if (message) $('find').focus()
  }
}
$('cancel-find').addEventListener('click', () => {
  state.finding?.abort.abort()
  if (state.finding) state.finding.cancelled = true
})

/** Release every plan and the trip they were copied into. */
function freePlans() {
  if (state.trip) {
    for (const leg of state.trip.legs) leg.plan.free()
    state.trip.core.free()
    state.trip = null
  } else state.plan?.free()
  Object.assign(state, { plan: null, savedTrip: null, leg: null, record: null, resume: null })
}

/** The Routes screen as a single route shows it. */
/** The Routes heading: its words, then the place they lead to. */
function heading(words, place = '') {
  $('routes-words').textContent = words
  $('routes-to').textContent = place
}

function singleRoutes() {
  $('routes').dataset.mode = 'single'
  $('leg-line').hidden = true
  $('start').textContent = 'Start'
  $('start').className = 'primary'
  $('save').hidden = false
  $('traffic-title').textContent = 'Traffic'
  $('alerts').setAttribute('aria-label', 'Reports along this route')
}

function openTrip(tripCore, plans, reqs, places, how) {
  freePlans()
  clearTraffic()
  const legs = plans.map((plan, k) => ({
    plan,
    req: reqs[k],
    summary: plan.summary(),
    selected: 0,
    from: k === 0 ? places.from : places.stops[k - 1],
    to: k === plans.length - 1 ? places.to : places.stops[k],
  }))
  state.trip = { core: tripCore, legs, places, mode: how.mode, stays: places.stays }
  $('routes-status').textContent = ''
  $('check-traffic').textContent = 'Check traffic reports'
  $('traffic-note').textContent = trafficHint()
  show('routes')
  renderTrip()
  $('routes-title').tabIndex = -1
  $('routes-title').focus({ preventScroll: true })
}

const tripNames = () => [...state.trip.places.stops.map((p) => p.name), state.trip.places.to.name]

/**
 * The Traffic section by screen. The trip screen offers the one check (car only); a leg view lists the
 * chosen option's reports once it has been made; a saved trip never offers it.
 */
function trafficSection(where) {
  const checked = !!state.traffic
  const drive = state.trip ? state.trip.mode === 'drive' : true
  $('traffic-section').hidden = where === 'leg' ? !checked : !drive
  $('traffic-title').textContent = where === 'leg' ? 'Reports on this leg' : 'Traffic'
  $('alerts').setAttribute('aria-label', where === 'leg' ? 'Reports on this leg' : 'Reports along this route')
  $('check-traffic').hidden = where !== 'trip'
}
/** Each leg's traffic chip, for the option chosen in it, and the kind of its first report. */
function legTraffic() {
  const t = state.trip
  const units = state.traffic?.units
  const chips = t.legs.map((l, k) => (units ? trafficTag(units[k].routes[l.selected] ?? [], units[k].cover[l.selected]) : null))
  return { chips, kinds: t.legs.map((l, k) => units?.[k].routes[l.selected]?.[0]?.kind ?? null) }
}

/** Routes with stops: totals and one row for each leg, from the core's summary. */
function renderTrip() {
  const t = state.trip
  state.leg = null
  state.plan = null
  $('routes').dataset.mode = 'trip'
  $('leg-line').hidden = true
  trafficSection('trip')
  $('save').hidden = false
  $('alerts').replaceChildren()
  const stops = t.places.stops.length
  heading('Trip to ', t.places.to.name)
  $('routes-from').textContent = 'From ' + t.places.from.name + ' · ' + stops + (stops === 1 ? ' stop · ' : ' stops · ') + modeName[t.mode]
  if (state.traffic?.due <= Date.now()) judgeTraffic()
  const { chips, kinds } = legTraffic()
  const words = describeTrip(t.core.summary(t.stays), {
    names: tripNames(),
    choices: t.legs.map((l) => l.summary.length),
    selected: t.legs.map((l) => l.selected),
    traffic: chips,
  })
  fillTripBlock(words, openLeg, kinds)
  $('start').textContent = startLabel(state.resume, t.legs.length)
  $('start').className = 'primary'
  drawTripMap()
}
/** The totals and one button per leg, from the core's words for them. */
function fillTripBlock(words, open, kinds = []) {
  $('trip-time').textContent = words.time
  $('trip-km').textContent = words.distance
  $('trip-spoken').textContent = words.spoken
  $('trip-stays').textContent = words.stays ?? ''
  $('trip-stays').hidden = !words.stays
  $('trip-ferry').textContent = words.ferry ?? ''
  $('trip-ferry').hidden = !words.ferry
  const last = words.legs.length - 1
  $('leg-list').replaceChildren(
    ...words.legs.map((leg, k) => {
      const button = element(
        'button',
        { type: 'button', className: 'leg' },
        element('span', { className: k === last ? 'badge dest' : 'badge', textContent: k === last ? '' : String(k + 1) }),
        element('span', { className: 'leg-name', textContent: leg.name }),
        element('span', { className: 'leg-time', textContent: leg.time }),
        element('span', { className: 'leg-line', textContent: leg.detail }),
        ...leg.lines.map((line) => element('span', { className: 'leg-line', textContent: line })),
        leg.chips.length
          ? element(
              'span',
              { className: 'tags' },
              // The traffic chip is last, as on a route card, with its triangle when there is a report.
              ...leg.chips.map((c, i) =>
                leg.traffic && i === leg.chips.length - 1
                  ? element('span', { className: 'tag traffic' }, kinds[k] ? triangle(kinds[k]) : null, c)
                  : element('span', { className: 'tag flag', textContent: c }),
              ),
            )
          : null,
        element('span', { className: 'leg-choice', textContent: leg.choice }),
      )
      button.setAttribute('aria-label', leg.label)
      button.firstChild.setAttribute('aria-hidden', 'true')
      button.addEventListener('click', () => open(k))
      return element('li', {}, button)
    }),
  )
}

function drawTripMap() {
  const t = state.trip
  paint({
    legs: t.legs.map((l) => l.summary[l.selected].path),
    stops: t.places.stops,
    start: t.places.from,
    end: t.places.to,
  })
}

/** One leg as the Routes screen shows a single route: its cards, walks and directions. */
function openLeg(k) {
  const t = state.trip
  const leg = t.legs[k]
  Object.assign(state, { leg: k, plan: leg.plan, summary: leg.summary, selected: leg.selected, request: leg.req, planTo: leg.to })
  $('routes').dataset.mode = 'leg'
  heading('Leg ' + (k + 1) + ' of ' + t.legs.length)
  $('routes-from').textContent = leg.from.name + ' to ' + leg.to.name + ' · ' + modeName[t.mode]
  $('routes-status').textContent = ''
  trafficSection('leg')
  $('save').hidden = true
  $('start').textContent = 'Start from this leg'
  $('start').className = 'secondary'
  $('routes-title').tabIndex = -1
  $('routes-title').focus({ preventScroll: true })
  renderRoutes()
}
function closeLeg() {
  const k = state.leg
  if (state.trip) renderTrip()
  else renderSavedTrip()
  $('routes-status').textContent = ''
  $('leg-list').children[k]?.querySelector('button').focus()
}
/** The open leg's chosen option and checked walks go back into the trip. */
function syncLeg() {
  if (state.leg === null) return
  const leg = state.trip.legs[state.leg]
  leg.summary = state.summary
  leg.selected = state.selected
  state.trip.core.set(state.leg, leg.plan, leg.selected)
  // A change to this leg's option or walks can remove the stage a stopped trip would resume at.
  if (state.resume?.part === state.leg) state.resume = { part: state.leg }
}
/** Where a leg's straight-line gaps are measured from and to. */
function legEnds() {
  if (state.leg === null) return []
  const last = state.trip.legs.length - 1
  return [state.leg === 0 ? 'your start' : 'stop ' + state.leg, state.leg === last ? 'the destination' : 'stop ' + (state.leg + 1)]
}

function openPlan(req, plan, places) {
  freePlans()
  clearTraffic()
  singleRoutes()
  state.plan = plan
  state.request = req
  state.planTo = places.to
  state.summary = plan.summary()
  state.selected = 0
  state.journey = null
  heading('Routes to ', places.to.name)
  $('routes-from').textContent = 'From ' + places.from.name + ' · ' + modeName[req.mode]
  $('routes-status').textContent = ''
  $('traffic-section').hidden = req.mode !== 'drive'
  $('check-traffic').hidden = false
  $('check-traffic').textContent = 'Check traffic reports'
  $('traffic-note').textContent = trafficHint()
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
  // In a trip's leg view the reports are the open leg's own.
  const traffic = state.traffic && state.trip ? state.traffic.units[state.leg] : state.traffic
  const only = state.summary.length === 1
  $('route-list').replaceChildren(
    ...state.summary.map((route, i) => {
      const via = route.via.length ? 'via ' + route.via.slice(0, 2).join(' and ') : null
      const slower = route.slowerSeconds >= 30 ? duration(route.slowerSeconds / 60) + ' slower' : null
      const missed = missedWay(route.gaps[0], route.gaps[1], ...legEnds())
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
        syncLeg()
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
  if (state.leg !== null) {
    const mine = state.trip.core.summary(state.trip.stays).legs[state.leg]
    $('leg-line').textContent = 'In this trip: ' + duration(mine.minutes) + ' · ' + distance(mine.km * 1000) + (mine.walks ? ', with walks' : '')
    $('leg-line').hidden = false
  }
  const last = state.trip ? state.trip.legs.length - 1 : 0
  paint({
    routes: state.summary.map((r) => r.path),
    selected: state.selected,
    start: state.request.from,
    end: state.request.to,
    // A leg between stops shows the stops' own markers at its ends.
    startStop: state.leg > 0 ? state.leg : undefined,
    endStop: state.leg !== null && state.leg < last ? state.leg + 1 : undefined,
    alerts: reports,
  })
}

// ---------- Walks ----------
// A road that starts or ends 15-500 m from a pin may add a walking route for
// that gap, asked for separately; the core checks it meets both points.
function renderWalks() {
  const route = state.summary?.[state.selected]
  // Only the first leg of a trip starts at the traveller's own pin.
  const firstWalk = !!route?.checkFirstWalk && !state.leg
  const offer = !!route && (firstWalk || route.checkWalk || route.walks)
  $('walks-section').hidden = !offer
  if (!offer) return
  $('check-first-walk').hidden = !firstWalk
  $('check-walk').hidden = !route.checkWalk
  const access = state.request.mode === 'cycle' ? 'Check cycle parking and access.' : 'Check parking and access.'
  $('walks-note').textContent = route.walks ? route.walks + '. ' + access : 'Optional. A walking route across the gap, asked for separately.'
}
async function checkWalk(key) {
  const plan = state.plan
  const index = state.selected
  const first = key === 'firstWalk'
  const gap = state.summary[index].gaps[first ? 0 : 1]
  const [, endName] = legEnds()
  const stop = endName?.startsWith('stop ') ? Number(endName.slice(5)) : 0
  if (!(await ask('walk', first, gap, { trip: state.leg !== null, stop }))) return ($('routes-status').textContent = 'No request sent.')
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
  $('routes-status').textContent = first ? 'Checking the path to the road…' : stop ? 'Checking the path to stop ' + stop + '…' : 'Checking the path to your destination…'
  try {
    const bytes = await request(new URL('api/route', service), { body: core.routeRequest(req), limit: 4 << 20, timeout: 30000 })
    if (state.plan !== plan) return
    state.summary = plan.walk(index, key, bytes)
    syncLeg()
    $('routes-status').textContent = first ? 'First walk added.' : 'Final walk added.'
    renderRoutes()
  } catch (e) {
    if (state.plan !== plan) return
    $('routes-status').textContent =
      e.offline || !navigator.onLine
        ? (navigator.onLine ? e.message : 'You are offline.') + ' Checking a walk needs a connection.'
        : e.service
          ? e.message
          : 'Could not confirm a walking connection. Check access across the ' + distance(gap) + ' gap.'
  } finally {
    for (const b of buttons) b.disabled = false
  }
}
$('check-first-walk').addEventListener('click', () => checkWalk('firstWalk'))
$('check-walk').addEventListener('click', () => checkWalk('walk'))

function renderSteps(journey, session) {
  const guide = session ?? core.guide(journey)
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
    if (!session) guide.free()
  }
}

$('back').addEventListener('click', () => {
  if (state.leg !== null) return closeLeg()
  stopGuidance()
  freePlans()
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
  // A single route is one unit; a trip is one for each leg, each judged by its own plan.
  const units = state.trip ? state.trip.legs.map((l) => ({ plan: l.plan, n: l.summary.length })) : [{ plan: state.plan, n: state.summary.length }]
  const judged = units.map((u) => ({
    routes: Array.from({ length: u.n }, () => []),
    // The outlines never overlap, so the shares of usable sources add up.
    cover: Array.from({ length: u.n }, () => ({ share: 0, areas: [] })),
  }))
  const notes = []
  let next = Infinity
  let usable = false
  for (const source of sources.filter((x) => state.traffic.held[x.name])) {
    const held = state.traffic.held[source.name]
    if (held.error) {
      notes.push(held.error)
      continue
    }
    try {
      let credit
      units.forEach((u, k) => {
        const result = u.plan.traffic(held.bytes, now, source.name)
        result.routes.forEach((list, i) => judged[k].routes[i].push(...list))
        // An area is named when it covers part of the route or reported on it.
        result.coverage.forEach((share, i) => {
          if (share < 0.01 && !result.routes[i].length) return
          judged[k].cover[i].share += share
          judged[k].cover[i].areas.push(source.area)
        })
        credit = result
        next = Math.min(next, result.expires, result.nextChange ?? Infinity)
      })
      notes.push(credit.credit + ' Published ' + ago(credit.asOf) + '.')
      usable = true
    } catch {
      held.error = held.seen ? source.label + ' ' + source.stale + '. Check again for current ones.' : 'No current ' + source.label + ' are available.'
      notes.push(held.error)
      continue
    }
    held.seen = true
  }
  // A route that no usable source covers gets no traffic tag at all, and
  // one partly covered is told which part was checked.
  for (const j of judged) {
    for (const list of j.routes) list.sort((a, b) => a.metres - b.metres)
    j.cover = j.cover.map((c) => (c.areas.length ? { full: c.share >= 0.99, areas: c.areas } : undefined))
  }
  if (state.trip) state.traffic.units = judged
  else Object.assign(state.traffic, judged[0])
  state.traffic.due = next
  if (usable && !judged.some((j) => j.cover.some(Boolean))) notes.push('No current official reports cover ' + (state.trip ? 'this trip.' : 'these routes.'))
  $('traffic-note').textContent = notes.join(' ') + ' Open Government Licence v3.0. Reports are advisory and never change a route time.'
  if (next < Infinity)
    state.trafficTimer = setTimeout(() => {
      judgeTraffic()
      if ($('routes').hidden) return // never draw over guidance
      if (state.trip && state.leg === null) renderTrip()
      else renderRoutes()
    }, Math.min(2 ** 31 - 1, Math.max(0, next - now) + 50))
}
$('check-traffic').addEventListener('click', async () => {
  if (!(await ask('traffic'))) return ($('traffic-note').textContent = 'Not checked. Routes are compared without reports.')
  $('traffic-note').textContent = 'Checking…'
  $('check-traffic').disabled = true
  const round = ++state.trafficRound
  const owner = state.trip ?? state.plan
  const asked = trafficSources()
  const fetched = await Promise.allSettled(asked.map((s) => request(new URL(s.file, service), { limit: s.limit, timeout: 15000 })))
  $('check-traffic').disabled = false
  if (round !== state.trafficRound || owner !== (state.trip ?? state.plan) || $('routes').hidden) return
  clearTraffic()
  state.traffic = { held: {}, routes: [], cover: [], due: Infinity }
  asked.forEach((source, i) => {
    const got = fetched[i]
    state.traffic.held[source.name] =
      got.status === 'fulfilled' ? { bytes: got.value } : { error: source.label + ' unavailable: ' + got.reason.message }
  })
  judgeTraffic()
  $('check-traffic').textContent = 'Check again'
  if (state.trip) renderTrip()
  else renderRoutes()
})

// ---------- Guidance ----------
function currentJourney() {
  return state.plan ? state.plan.journey(state.selected, state.planTo.name) : state.journey
}

$('start').addEventListener('click', () => {
  if (state.trip || state.savedTrip) return startTrip(state.leg !== null ? { part: state.leg } : (state.resume ?? { part: 0 }))
  startGuidance(currentJourney())
})
/** Follow a trip from `at.part` (and `at.stage`, or its first stage). The record is built now, from the options as chosen. */
function startTrip(at) {
  let record
  try {
    record = state.trip ? state.trip.core.record(tripNames(), state.trip.stays, 0) : state.savedTrip.record
  } catch (e) {
    return ($('routes-status').textContent = 'This trip could not be followed: ' + e.message)
  }
  return startGuidance(null, at.stage, { record, part: at.part })
}
/** A part's first stage: its first walk when it has one. */
function openFirst(record, part) {
  try {
    return core.guidePart(record, part, 'firstWalk')
  } catch {
    return core.guidePart(record, part, 'road')
  }
}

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
  // The trip's end, from the core's own figure for what follows this stage; nothing is added up here.
  const rest = finishIn(state.info, minutes)
  $('finish').hidden = rest === null
  $('finish').textContent = rest === null ? '' : 'Finish about ' + clock(Date.now() + rest * 60000) + ', with stays'
}
/** The time line names where this stage ends: a walk, the road, a stop or the destination. */
const endsAbout = () => timeLinePrefix(state.info)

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

/**
 * Follow `journey` from `stage`, or from its first stage: the first walk when
 * it has one. A trip with stops passes its record and the part to follow.
 */
async function startGuidance(journey, stage, trip) {
  if (!(await ask('follow'))) return ($('routes-status').textContent = 'Location not used. You can still read the directions below.')
  stopGuidance()
  state.journey = journey
  state.record = trip?.record ?? null
  state.session = trip
    ? stage
      ? core.guidePart(trip.record, trip.part, stage)
      : openFirst(trip.record, trip.part)
    : core.guide(journey, stage ?? (journey.firstWalk ? 'firstWalk' : 'road'))
  state.info = state.session.info()
  // The road's own gap to the destination, kept through a new route, which ends at the road's end.
  state.stageGap = state.info.stage === 'road' ? (state.info.endGap ?? 0) : 0
  state.nextStep = null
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
  $('next-stage').removeAttribute('aria-describedby')
  guideStatus('Waiting for your position…', true)
  state.corridor = null
  drawGuide(null)
  getCorridor()
  state.stopWatch = watchLocation(onFix, onLocationError)
  waitForFix()
  holdScreen()
  $('panel').tabIndex = -1
  $('panel').focus({ preventScroll: true })
}

/**
 * Fetch the map along the route being followed, once, in the background: guidance carries on over the
 * route line meanwhile, and over it again if the fetch fails. Nothing is retried while following.
 */
async function getCorridor() {
  if (!streetOn() || !state.session) return
  const run = (state.corridorRun = (state.corridorRun ?? 0) + 1)
  const path = state.info.path
  state.corridor = 'loading'
  const gone = () => run !== state.corridorRun || !state.session
  const squares = core.mapCorridor(path)
  const result = await fetchCorridor({
    squares,
    cancelled: gone,
    fetchBatch: async (zoom, tiles) => gunzip(await request(new URL('api/tiles', service), { body: { zoom, tiles }, limit: 24 << 20, timeout: 60000 }), 48 << 20),
  }).catch(() => ({ failed: true }))
  if (gone()) return
  state.corridor = result.failed ? 'failed' : 'ready'
  const said = result.failed
    ? 'Street map not loaded. Guidance continues on the route line.'
    : result.stopped
      ? 'Street map covers the first ' + distance(await coveredMetres(path)) + ' of this route.'
      : null
  if (said) {
    street.caption(said)
    announce(said)
    setTimeout(() => run === state.corridorRun && street.caption(credit), 6000)
  }
  if (state.painted) paint(state.painted)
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
  state.lastTime = time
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
  const { next, endNote, stage, stages, rerouted, endGap, part, parts, nextPart, nextStage } = state.info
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
  $('finish').hidden = true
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
    // The core says where a stop leads; inside a part the next stage follows this one.
    const atStop = nextPart !== undefined
    state.nextStep = atStop ? { part: nextPart, stage: nextStage } : { part, stage: stages[stages.indexOf(stage) + 1] }
    $('next-desc').textContent = atStop ? 'Starts leg ' + (nextPart + 1) + ' of ' + parts + ' and turns location on.' : ''
    if (atStop) $('next-stage').setAttribute('aria-describedby', 'next-desc')
    $('next-stage').focus({ preventScroll: true })
  }
}
$('next-stage').addEventListener('click', () => {
  const step = state.nextStep
  if (!step || (!state.journey && !state.record)) return
  state.nextStep = null
  startGuidance(state.journey, step.stage, state.record ? { record: state.record, part: step.part } : undefined)
})

function stopLocation() {
  state.stopWatch?.()
  state.stopWatch = null
  clearTimeout(state.noFix)
  state.lastFix = null
}

function stopGuidance() {
  state.corridorRun = (state.corridorRun ?? 0) + 1
  if (state.corridor) clearCorridor().catch(() => {})
  state.corridor = null
  state.nextStep = null
  setLanes(null)
  stopLocation()
  releaseScreen()
  state.session?.free()
  state.session = null
  voice?.stop()
}

$('stop').addEventListener('click', async () => {
  const arrived = state.arrived
  const { info, nextStep } = state
  stopGuidance()
  if (state.trip || state.savedTrip) {
    // Start resumes at the stage in progress, or at what Next would have opened; held in memory only.
    state.resume = arrived ? null : (nextStep ?? { part: info.part, stage: info.stage })
    show('routes')
    if (state.trip) renderTrip()
    else renderSavedTrip()
    $('routes-status').textContent = arrived ? 'You arrived. Location is off.' : stoppedStatus(info, !!nextStep && info.nextPart !== undefined)
    return
  }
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
  if (!(await ask('reroute', state.info.stages.length > 1 || (state.info.parts ?? 1) > 1))) return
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
    // The new route has its own map, fetched once.
    getCorridor()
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
          : e.service
            ? e.message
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
  paint({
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
  let journey
  let kind = []
  if (state.trip) {
    // The trip as chosen, as the planner's saved itinerary.
    try {
      journey = state.trip.core.record(tripNames(), state.trip.stays, 0)
    } catch (e) {
      return ($('routes-status').textContent = 'Not saved: ' + e.message)
    }
    kind = [state.trip.places.stops.length]
  } else journey = currentJourney()
  if (!(await ask('save', ...kind))) return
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
    const info = savedInfo(saved)
    $('saved-title').textContent = info.trip ? 'Saved trip' : 'Saved route'
    $('saved-name').textContent = info.name
    $('saved-detail').textContent =
      modeName[info.mode] + (info.trip ? ' · ' + info.stops + ' stops' : '') + ' · saved ' + new Date(saved.savedAt).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric' })
    $('open-saved').setAttribute('aria-label', 'Open saved ' + (info.trip ? 'trip' : 'route') + ' to ' + info.name)
    $('forget-saved').setAttribute('aria-label', 'Delete saved ' + (info.trip ? 'trip' : 'route'))
    // Offline at launch with a saved route: it moves to the top and says so in the card, above the fold
    // however long the plan is.
    // With no service, or offline, the saved card moves to the top and says so in the card, above the
    // fold however long the plan is.
    const note = $('saved-offline')
    const kind = info.trip ? 'trip' : 'route'
    note.hidden = navigator.onLine && paired()
    if (!paired()) {
      document.querySelector('.plan-a').prepend($('saved'))
      note.textContent = 'No service is connected. Your saved ' + kind + ' works; a new route needs a service.'
    } else if (!navigator.onLine) {
      document.querySelector('.plan-a').prepend($('saved'))
      note.textContent = 'You are offline. Your saved ' + kind + ' works; a new route needs a connection.'
    } else document.querySelector('.plan-b').insertBefore($('saved'), $('status').nextSibling)
    // A saved route settles the first-run card in the footer for good.
    if (!paired()) rememberCardMoved()
  }
  syncService()
  return saved
}

async function openSaved() {
  const saved = await readJourney()
  if (!saved) return refreshSaved()
  if (saved.journey.version === 2) return openSavedTrip(saved)
  freePlans()
  clearTraffic()
  singleRoutes()
  $('save').hidden = true
  state.journey = saved.journey
  $('walks-section').hidden = true
  const guide = core.guide(saved.journey)
  const info = guide.info()
  guide.free()
  state.to = { name: info.name, lat: info.path.at(-1)[0], lon: info.path.at(-1)[1] }
  heading('Routes to ', info.name)
  $('routes-from').textContent = modeName[saved.journey.mode] + ' · saved route'
  $('routes-status').textContent = ''
  $('traffic-section').hidden = false
  $('check-traffic').hidden = true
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
  paint({
    routes: [info.path],
    selected: 0,
    start: { lat: info.path[0][0], lon: info.path[0][1] },
    end: { lat: info.path.at(-1)[0], lon: info.path.at(-1)[1] },
  })
}
$('open-saved').addEventListener('click', () => openSaved().catch((e) => status(e.message)))
$('forget-saved').addEventListener('click', async () => {
  const info = state.saved ? savedInfo(state.saved) : null
  // A trip is confirmed first; a single route is deleted at once, as before.
  if (info?.trip && !(await ask('forget', info))) return $('forget-saved').focus()
  await forgetJourney()
  await refreshSaved()
  status(info?.trip ? 'Saved trip deleted from this device.' : 'Saved route deleted from this device.')
})

// A saved trip: the record as stored, totalled by the core, one part followed at a time.
function openSavedTrip(saved) {
  freePlans()
  clearTraffic()
  singleRoutes()
  let summary
  try {
    summary = core.savedTripSummary(saved.journey)
  } catch (e) {
    return status(e.message)
  }
  state.savedTrip = { record: saved.journey, summary }
  state.plan = null
  $('routes-status').textContent = ''
  show('routes')
  renderSavedTrip()
  $('routes-title').tabIndex = -1
  $('routes-title').focus({ preventScroll: true })
}
const savedNames = () => state.savedTrip.record.parts.map((p) => p.name)
function renderSavedTrip() {
  const t = state.savedTrip
  const parts = t.record.parts
  state.leg = null
  $('routes').dataset.mode = 'trip'
  $('leg-line').hidden = true
  trafficSection('saved')
  $('traffic-section').hidden = false
  $('traffic-note').textContent = 'Saved trip. Traffic reports are not stored with it.'
  $('save').hidden = true
  heading('Trip to ', parts.at(-1).name)
  $('routes-from').textContent = modeName[parts[0].mode] + ' · ' + (parts.length - 1) + (parts.length === 2 ? ' stop' : ' stops') + ' · saved route'
  fillTripBlock(describeTrip(t.summary, { names: savedNames(), choices: parts.map(() => 1), selected: parts.map(() => 0) }), (k) => openSavedLeg(k))
  $('start').textContent = startLabel(state.resume, parts.length)
  $('start').className = 'primary'
  paint(savedMap())
}
function savedMap(only) {
  const parts = state.savedTrip.record.parts
  const at = (path, i) => ({ lat: path.at(i)[0], lon: path.at(i)[1] })
  if (only !== undefined)
    return { routes: [parts[only].path], start: at(parts[only].path, 0), end: at(parts[only].path, -1), startStop: only > 0 ? only : undefined, endStop: only < parts.length - 1 ? only + 1 : undefined }
  return { legs: parts.map((p) => p.path), stops: parts.slice(0, -1).map((p) => at(p.path, -1)), start: at(parts[0].path, 0), end: at(parts.at(-1).path, -1) }
}
/** One saved leg: its single route and directions, with no choice to make. */
function openSavedLeg(k) {
  const t = state.savedTrip
  const parts = t.record.parts
  const session = core.guidePart(t.record, k, 'road')
  let info
  try {
    info = session.info()
    renderSteps(null, session)
  } finally {
    session.free()
  }
  state.leg = k
  $('routes').dataset.mode = 'leg'
  heading('Leg ' + (k + 1) + ' of ' + parts.length)
  $('routes-from').textContent = (k ? parts[k - 1].name + ' to ' : 'To ') + parts[k].name + ' · ' + modeName[parts[0].mode]
  const mine = t.summary.legs[k]
  $('leg-line').textContent = 'In this trip: ' + duration(mine.minutes) + ' · ' + distance(mine.km * 1000) + (mine.walks ? ', with walks' : '')
  $('leg-line').hidden = false
  $('routes-status').textContent = ''
  $('walks-section').hidden = true
  $('traffic-section').hidden = true
  $('start').textContent = 'Start from this leg'
  $('start').className = 'secondary'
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
        element('span', { className: 'route-extra', textContent: 'Saved on this device' }),
      ),
    ),
  )
  paint(savedMap(k))
  $('routes-title').tabIndex = -1
  $('routes-title').focus({ preventScroll: true })
}

// ---------- Home ----------
let land = null
async function drawHome() {
  land ??= fetch('./shared/land.json').then((r) => r.json()).catch(() => null)
  drawMap($('canvas'), { land: await land, start: state.from, end: state.to, stops: state.stops.map((s) => s.place) })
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
    else if (view === 'routes' && state.trip && state.leg === null) drawTripMap()
    else if (view === 'routes' && state.savedTrip) paint(savedMap(state.leg ?? undefined))
  }, 120)
})

// ---------- Your service ----------
const cardMovedKey = 'navigation-service-card-moved'
const cardMoved = () => {
  try {
    return localStorage.getItem(cardMovedKey) === '1'
  } catch {
    return false
  }
}
/** The card never comes back to the top once it has gone to the footer. */
function rememberCardMoved() {
  try {
    localStorage.setItem(cardMovedKey, '1')
  } catch {
    // Without storage the card simply stays where it is for this visit.
  }
  syncService()
}
const svcStatus = (text) => ($('service-status').textContent = text)
let opener = null

/** Everything that depends on whether this browser is paired. */
function syncService() {
  const on = paired()
  document.body.dataset.service = on ? 'on' : 'off'
  document.body.dataset.traffic = has('trafficWales') || has('trafficScotland') ? 'on' : 'off'
  document.body.dataset.walks = on ? 'on' : 'off'
  for (const el of document.querySelectorAll('.svc')) el.textContent = on ? service.host : 'your service'
  $('privacy-line').textContent = on
    ? 'Routes and other online features come from your service, ' + service.host + ', only after you agree. Whoever runs it sees each request and your IP address. No account, ads, analytics or tracking.'
    : 'This browser is not paired with ' + service.host + ' yet. Until it is, nothing is sent to it except loading this page. No account, ads, analytics or tracking.'
  $('open-service').setAttribute('aria-label', on ? 'Your service, ' + service.host : 'Your service, not connected')
  const card = $('service-card')
  // A key the service refused asks to pair again, in the footer.
  const refused = on && refusal.on
  card.hidden = on && !refused
  if (refused) {
    $('service-card-title').textContent = 'Pair again with your service'
    $('card-lead').textContent = service.host + " did not accept this device's key. If the key was changed, open the new pairing link."
    $('card-rest').textContent = ''
    $('card-connect').textContent = 'Pair again'
    $('card-later').hidden = true
    $('card-foot').append(card)
  } else if (!on) {
    $('service-card-title').textContent = 'Pair this browser'
    $('card-connect').textContent = 'Pair this browser'
    // First run, with nothing saved and the card not yet moved: it heads the plan. Otherwise it sits in the footer.
    const top = !cardMoved() && !state.saved
    $(top ? 'card-top' : 'card-foot').append(card)
    $('card-later').hidden = !top
    // Short screens keep only the first sentence, so the destination field stays in view.
    $('card-lead').textContent = 'Routes and other online features come from ' + service.host + ', the service that serves this page, once this browser is paired with it.'
    $('card-rest').textContent = ' Search, the map and saved routes work without it.'
  }
  if (!$('service').hidden) renderService()
}

/** Nothing is sent and nothing is asked: the card moves under the status and says what to do. */
function noService() {
  status('Finding routes needs this browser to be paired with ' + service.host + '. Pair it below.')
  rememberCardMoved()
}

function svgIcon(path) {
  const ns = 'http://www.w3.org/2000/svg'
  const svg = document.createElementNS(ns, 'svg')
  svg.setAttribute('viewBox', '0 0 24 24')
  svg.setAttribute('aria-hidden', 'true')
  const d = document.createElementNS(ns, 'path')
  d.setAttribute('d', path)
  svg.append(d)
  return svg
}

/** Draw the screen from what is stored: not paired, or the facts and features of the pairing. */
function renderService() {
  const record = readPairing()
  $('service-intro').textContent = record ? '' : 'This browser is not paired with ' + service.host + ' yet. Paste the pairing link or the key to find routes here.'
  // A refused key brings the Connect section back, so the new link can be pasted.
  $('svc-none').hidden = !!record && !refusal.on
  $('svc-yes').hidden = !record
  $('svc-nolink').textContent = 'No pairing link? Whoever runs ' + service.host + " can make one with the setup's pair step."
  if (!record) return
  const info = record.info
  const facts = [['Address', service.href]]
  if (info?.name) facts.push(['Name', info.name])
  facts.push(['Key', 'Ending ' + record.key.slice(-4)])
  if (record.checked) facts.push(['Checked', checkedAt(record.checked)])
  $('svc-facts').replaceChildren(...facts.flatMap(([label, value]) => [element('dt', { textContent: label }), element('dd', { textContent: value })]))
  const rows = info ? featureRows(info) : []
  $('svc-features').replaceChildren(
    ...(info
      ? rows.map((row) => {
          const item = element(
            'li',
            { className: row.offered ? 'on' : 'off' },
            svgIcon(row.offered ? 'M5 12.5L10 17.5L19 7' : 'M6 12L18 12'),
            element('span', {}, row.name, element('span', { className: 'sr-only', textContent: row.offered ? ', offered' : ', not offered by this service' })),
            row.detail ? element('span', { className: 'detail', textContent: row.detail }) : null,
          )
          return item
        })
      : [element('li', { className: 'hint', textContent: 'Use Test connection to see what this service offers.' })]),
  )
  $('svc-sees').textContent =
    'Whoever runs ' + service.host + ' sees the start and end of each route you find, your IP address and when you asked. Every device paired with this service uses the same key.'
  const credits = [...(info?.credits ?? []), ...(info?.version ? ['Service software ' + info.version] : [])]
  $('svc-credits').hidden = !credits.length
  $('svc-credit-list').replaceChildren(...credits.map((line) => element('li', { textContent: line })))
}

function openService({ from, paste = false } = {}) {
  opener = from ?? null
  show('service')
  renderService()
  svcStatus('')
  if (paste && !paired()) $('paste').focus()
  else $('service-title').focus()
}
function closeService() {
  show('plan')
  ;(opener?.getClientRects().length ? opener : $('open-service')).focus()
}
$('open-service').addEventListener('click', (e) => openService({ from: e.currentTarget }))
$('card-connect').addEventListener('click', (e) => openService({ from: e.currentTarget, paste: true }))
$('card-later').addEventListener('click', rememberCardMoved)
$('service-back').addEventListener('click', closeService)

/** Whether a pairing link names this page's own service: a link can never move the key to another host. */
const ownService = (address) => new URL(address).href === service.href
const clipboardWords = "The clipboard has no pairing link. Copy it from your service's setup."

/** The key is held in memory only until the consent closes. */
async function connectWith(key) {
  const replaces = paired()
  if (!(await ask('connect', replaces))) {
    $('key').value = ''
    return svcStatus('Not connected. Nothing was sent.')
  }
  const buttons = [$('paste'), $('key-connect')]
  const slow = setTimeout(() => svcStatus('Connecting to ' + service.host + '…'), 300)
  for (const b of buttons) b.disabled = true
  try {
    const bytes = await request(new URL('info.json', service), { limit: 16 * 1024, timeout: 15000, key })
    const info = readInfo(bytes, service.host)
    writePairing({ key, info, checked: Date.now() })
    refusal.on = false
    dropServiceData()
    $('key').value = ''
    clearTimeout(slow)
    svcStatus('Connected to ' + service.host + '.')
    syncService()
    refreshSaved()
    showListState()
    $('service-title').focus()
  } catch (e) {
    clearTimeout(slow)
    svcStatus(e.service || e.kind ? e.message : e.message || 'Not connected.')
    if (e.kind === 'key') $('key').value = ''
  } finally {
    for (const b of buttons) b.disabled = false
  }
}

/** Read pasted or typed text as a pairing link or key, then ask before anything is sent. */
function receive(text, { typed = false } = {}) {
  const value = text.trim()
  const looksLinked = /^(https?|evenway):/i.test(value) || /^[A-Za-z0-9_=-]{32,}$/.test(value)
  if (!value || (!typed && !looksLinked)) return svcStatus(clipboardWords)
  let parsed
  try {
    parsed = core.pairing(value, ['localhost', '127.0.0.1'].includes(location.hostname))
  } catch (e) {
    return typed ? keyError(e.message) : svcStatus(e.message)
  }
  if (parsed.service && !ownService(parsed.service)) {
    const words = 'This link is for another service. To use it, open its address.'
    return typed ? keyError(words) : svcStatus(words)
  }
  keyError('')
  return connectWith(parsed.key)
}
function keyError(text) {
  $('key-error').textContent = text
  $('key-error').hidden = !text
  if (text) $('key').setAttribute('aria-invalid', 'true')
  else $('key').removeAttribute('aria-invalid')
  if (text) svcStatus('')
}

function openKeyForm() {
  $('key-form').hidden = false
  $('key-toggle').setAttribute('aria-expanded', 'true')
}
$('key-toggle').addEventListener('click', () => {
  if ($('key-form').hidden) {
    openKeyForm()
    $('key').focus()
  } else {
    $('key-form').hidden = true
    $('key-toggle').setAttribute('aria-expanded', 'false')
  }
})
$('key-show').addEventListener('click', () => {
  const show = $('key').type === 'password'
  $('key').type = show ? 'text' : 'password'
  $('key-show').setAttribute('aria-pressed', String(show))
})
$('key').addEventListener('input', () => keyError(''))
$('key').addEventListener('focus', () => $('key').scrollIntoView({ block: 'nearest' }))
$('paste').addEventListener('click', async () => {
  svcStatus('')
  let text
  try {
    text = await navigator.clipboard.readText()
  } catch {
    openKeyForm()
    $('key').focus()
    return svcStatus('Paste the pairing link or key into the field.')
  }
  receive(text)
})
$('key-form').addEventListener('submit', (event) => {
  event.preventDefault()
  const text = $('key').value.trim()
  if (!text || (!/^(https?|evenway):/i.test(text) && !isKey(text))) return keyError('This key is not complete. Paste it again, or open the pairing link.')
  receive(text, { typed: true })
})

$('svc-test').addEventListener('click', async () => {
  const record = readPairing()
  if (!record) return
  svcStatus('Checking ' + service.host + '…')
  $('svc-test').disabled = true
  try {
    const bytes = await request(new URL('info.json', service), { limit: 16 * 1024, timeout: 15000 })
    const info = readInfo(bytes, service.host)
    const at = Date.now()
    writePairing({ key: record.key, info, checked: at })
    svcStatus('Connected. Checked at ' + clock(at) + '.')
    syncService()
    showListState()
  } catch (e) {
    // A failed test changes nothing that is stored.
    svcStatus(e.message)
  } finally {
    $('svc-test').disabled = false
  }
})

/** Forget what was answered, downloaded or matched for the service this browser was paired with. */
function dropServiceData() {
  state.allowed.clear()
  forgetStreet()
  street.remove()
  state.corridor = null
  clearCorridor().catch(() => {})
  if (fullLists.state !== 'idle') {
    const old = directory
    directory = null
    old?.then((d) => d.free()).catch(() => {})
    Object.assign(fullLists, { state: 'idle', message: '' })
  }
  if (state.plan || state.trip) clearTraffic()
}
$('svc-forget').addEventListener('click', async () => {
  if (!(await ask('forgetService'))) return
  clearPairing()
  dropServiceData()
  svcStatus(state.saved ? 'Service forgotten. Your saved ' + (savedInfo(state.saved).trip ? 'trip' : 'route') + ' stays on this device.' : 'Service forgotten.')
  syncService()
  await refreshSaved()
  showListState()
  $('connect-title').focus()
})

document.addEventListener('service-refusal', syncService)

// ---------- Pairing links opened in this page ----------
const touch = () => matchMedia('(any-pointer: coarse)').matches
let pairKey = null
/** The link that hands a key to the app: the package is named on Android, so no other app can take it. */
function handoff(key) {
  const base = encodeURIComponent(service.href)
  if (/Android/i.test(navigator.userAgent)) {
    const pkg = document.querySelector('meta[name="navigation-android-package"]')?.content ?? ''
    return 'intent://pair#Intent;scheme=evenway;package=' + pkg + ';S.service=' + base + ';S.key=' + key + ';end'
  }
  return 'evenway://pair#service=' + base + '&key=' + key
}
function leavePair() {
  pairKey = null
  $('open-app').setAttribute('href', '#')
  $('pair-status').textContent = ''
}
function handleIncoming() {
  const text = incoming()
  if (!text || !$('guide').hidden) return
  dropIncoming()
  let link
  try {
    link = core.pairing(location.origin + '/#' + text, ['localhost', '127.0.0.1'].includes(location.hostname))
  } catch {
    return status('This pairing link is not complete. Ask whoever runs the service for a new one.')
  }
  if (link.service && !ownService(link.service)) return status('This link is for another service. To use it, open its address.')
  if (!touch()) {
    openService()
    return connectWith(link.key)
  }
  pairKey = link.key
  $('pair-title').textContent = 'Connect to ' + service.host
  $('pair-body').textContent = 'This link pairs a device with the service at ' + service.host + '. Whoever runs it sees the routes you find.'
  $('open-app').setAttribute('href', handoff(link.key))
  show('pair')
  $('pair-title').focus()
}
$('open-app').addEventListener('click', () => {
  $('pair-status').textContent = 'Opening the app. If nothing happens, install the app, or use this browser.'
})
$('pair-browser').addEventListener('click', () => {
  const key = pairKey
  leavePair()
  openService()
  connectWith(key)
})
$('pair-later').addEventListener('click', () => {
  leavePair()
  show('plan')
  $('open-service').focus()
})
window.addEventListener('hashchange', () => {
  takeFragment()
  handleIncoming()
})

show('plan')
syncService()
drawHome()
refreshSaved()
document.body.dataset.ready = 'true'
handleIncoming()
