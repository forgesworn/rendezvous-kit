// Live routing, venue discovery and the recorded trip player.
// Uses global maplibregl from CDN script tag

import {
  ValhallaEngine,
  ValhallaError,
  intersectPolygonsAll,
  searchVenues,
  computeSearchHull,
  chooseStrategy,
  findRendezvous,
  computeFairnessScore as computeFairness,
} from './lib/index.js'

// QR code library — loaded dynamically to avoid CJS→ESM breakage at module init
let _QRCode = null
const loadQR = () =>
  import('https://esm.sh/qrcode@1.5.4')
    .then((mod) => {
      _QRCode = mod.default || mod
    })
    .catch((e) => console.warn('QR library failed to load:', e))

const COLOURS = ['#856bef', '#1dade9', '#33be92', '#de881c', '#e86b94']
const INTERSECTION_COLOUR = '#fa6544'
let activeSearch, activeRoutes

let map
let currentScenario = null
let currentFairness = 'min_max'
let participantMarkers = [] // { marker, index } — linked to isochrone layers
let venueMarkers = [] // { marker, venue } — kept separate for rank updates
let selectedParticipant = null // index of currently highlighted participant
let animationId = 0 // incremented on each load to cancel stale animations

// --- Interactive mode state ---
let interactiveMode = false
let interactiveParticipants = [] // { lat, lon, label, marker }
let interactiveEngine = null // ValhallaEngine instance
let interactiveResults = null // results from last interactive run
let selectedMode = 'drive'
let selectedTime = 15
let selectedStrategy = 'auto' // 'auto' | 'hull' | 'isochrone'
let routeLayers = [] // track route layers for cleanup: { layerId, handlers: { click, mouseenter, mouseleave } }
let routePopup = null // active route popup
let currentRoutes = new Map() // participantIndex → RouteGeometry (for directions display)
let routeGeneration = 0 // incremented on each venue selection to discard stale route results
let paymentPollTimer = null // setInterval ID
const PARTICIPANT_LABELS = ['A', 'B', 'C', 'D', 'E']
const VALHALLA_URL = 'https://routing.trotters.cc'
const OVERPASS_URL = 'https://overpass.trotters.cc/api/interpreter'
const L402_STORAGE_KEY = 'rendezvous-l402'

// --- Bottom sheet state (mobile) ---
const SHEET_PEEK = 68 // px from bottom
const SHEET_HALF = 0.5 // fraction of viewport
const SHEET_FULL = 0.9 // fraction of viewport
let sheetState = 'half' // 'peek' | 'half' | 'full'
let sheetEl = null // set in init()
let isMobile = false // updated on resize

// --- Manoeuvre type → SVG icon map ---
// Valhalla type values: https://valhalla.github.io/valhalla/api/turn-by-turn/api-reference/
const MANOEUVRE_ICONS = {
  // Start / destination
  1: `<svg viewBox="0 0 16 16" width="16" height="16"><circle cx="8" cy="8" r="5" fill="currentColor"/></svg>`,
  2: `<svg viewBox="0 0 16 16" width="16" height="16"><circle cx="8" cy="8" r="5" fill="currentColor"/></svg>`,
  3: `<svg viewBox="0 0 16 16" width="16" height="16"><circle cx="8" cy="8" r="5" fill="currentColor"/></svg>`,
  4: `<svg viewBox="0 0 16 16" width="16" height="16"><path d="M8 1a5 5 0 0 0-5 5c0 4 5 9 5 9s5-5 5-9a5 5 0 0 0-5-5zm0 7a2 2 0 1 1 0-4 2 2 0 0 1 0 4z" fill="currentColor"/></svg>`,
  5: `<svg viewBox="0 0 16 16" width="16" height="16"><path d="M8 1a5 5 0 0 0-5 5c0 4 5 9 5 9s5-5 5-9a5 5 0 0 0-5-5zm0 7a2 2 0 1 1 0-4 2 2 0 0 1 0 4z" fill="currentColor"/></svg>`,
  6: `<svg viewBox="0 0 16 16" width="16" height="16"><path d="M8 1a5 5 0 0 0-5 5c0 4 5 9 5 9s5-5 5-9a5 5 0 0 0-5-5zm0 7a2 2 0 1 1 0-4 2 2 0 0 1 0 4z" fill="currentColor"/></svg>`,
  // Straight
  8: `<svg viewBox="0 0 16 16" width="16" height="16"><path d="M8 2v12M8 2l-3 3M8 2l3 3" stroke="currentColor" stroke-width="2" fill="none" stroke-linecap="round" stroke-linejoin="round"/></svg>`,
  // Slight right
  9: `<svg viewBox="0 0 16 16" width="16" height="16"><path d="M6 14V6l5-3" stroke="currentColor" stroke-width="2" fill="none" stroke-linecap="round" stroke-linejoin="round"/><path d="M8 3l3 0 0 3" stroke="currentColor" stroke-width="2" fill="none" stroke-linecap="round" stroke-linejoin="round"/></svg>`,
  // Right
  10: `<svg viewBox="0 0 16 16" width="16" height="16"><path d="M4 4v4a4 4 0 0 0 4 4h4" stroke="currentColor" stroke-width="2" fill="none" stroke-linecap="round" stroke-linejoin="round"/><path d="M9 8l3 4-3 4" stroke="currentColor" stroke-width="2" fill="none" stroke-linecap="round" stroke-linejoin="round"/></svg>`,
  // Sharp right
  11: `<svg viewBox="0 0 16 16" width="16" height="16"><path d="M4 3v11l7-7" stroke="currentColor" stroke-width="2" fill="none" stroke-linecap="round" stroke-linejoin="round"/><path d="M11 10V7H8" stroke="currentColor" stroke-width="2" fill="none" stroke-linecap="round" stroke-linejoin="round"/></svg>`,
  // U-turn right
  12: `<svg viewBox="0 0 16 16" width="16" height="16"><path d="M5 14V6a3 3 0 0 1 6 0v8" stroke="currentColor" stroke-width="2" fill="none" stroke-linecap="round" stroke-linejoin="round"/><path d="M8 10l3 4 3-4" stroke="currentColor" stroke-width="2" fill="none" stroke-linecap="round" stroke-linejoin="round"/></svg>`,
  // U-turn left
  13: `<svg viewBox="0 0 16 16" width="16" height="16"><path d="M11 14V6a3 3 0 0 0-6 0v8" stroke="currentColor" stroke-width="2" fill="none" stroke-linecap="round" stroke-linejoin="round"/><path d="M8 10l-3 4-3-4" stroke="currentColor" stroke-width="2" fill="none" stroke-linecap="round" stroke-linejoin="round"/></svg>`,
  // Sharp left
  14: `<svg viewBox="0 0 16 16" width="16" height="16"><path d="M12 3v11L5 7" stroke="currentColor" stroke-width="2" fill="none" stroke-linecap="round" stroke-linejoin="round"/><path d="M5 10V7h3" stroke="currentColor" stroke-width="2" fill="none" stroke-linecap="round" stroke-linejoin="round"/></svg>`,
  // Left
  15: `<svg viewBox="0 0 16 16" width="16" height="16"><path d="M12 4v4a4 4 0 0 1-4 4H4" stroke="currentColor" stroke-width="2" fill="none" stroke-linecap="round" stroke-linejoin="round"/><path d="M7 8l-3 4 3 4" stroke="currentColor" stroke-width="2" fill="none" stroke-linecap="round" stroke-linejoin="round"/></svg>`,
  // Slight left
  16: `<svg viewBox="0 0 16 16" width="16" height="16"><path d="M10 14V6L5 3" stroke="currentColor" stroke-width="2" fill="none" stroke-linecap="round" stroke-linejoin="round"/><path d="M8 3l-3 0 0 3" stroke="currentColor" stroke-width="2" fill="none" stroke-linecap="round" stroke-linejoin="round"/></svg>`,
  // Ramp straight / right / left
  17: `<svg viewBox="0 0 16 16" width="16" height="16"><path d="M8 2v12M8 2l-3 3M8 2l3 3" stroke="currentColor" stroke-width="2" fill="none" stroke-linecap="round" stroke-linejoin="round" stroke-dasharray="2 2"/></svg>`,
  18: `<svg viewBox="0 0 16 16" width="16" height="16"><path d="M4 4v4a4 4 0 0 0 4 4h4" stroke="currentColor" stroke-width="2" fill="none" stroke-linecap="round" stroke-linejoin="round" stroke-dasharray="2 2"/><path d="M9 8l3 4-3 4" stroke="currentColor" stroke-width="2" fill="none" stroke-linecap="round" stroke-linejoin="round"/></svg>`,
  19: `<svg viewBox="0 0 16 16" width="16" height="16"><path d="M12 4v4a4 4 0 0 1-4 4H4" stroke="currentColor" stroke-width="2" fill="none" stroke-linecap="round" stroke-linejoin="round" stroke-dasharray="2 2"/><path d="M7 8l-3 4 3 4" stroke="currentColor" stroke-width="2" fill="none" stroke-linecap="round" stroke-linejoin="round"/></svg>`,
  // Merge
  25: `<svg viewBox="0 0 16 16" width="16" height="16"><path d="M4 14l4-6 4-6M12 14l-4-6" stroke="currentColor" stroke-width="2" fill="none" stroke-linecap="round" stroke-linejoin="round"/></svg>`,
  // Roundabout enter / exit
  26: `<svg viewBox="0 0 16 16" width="16" height="16"><circle cx="8" cy="7" r="4" stroke="currentColor" stroke-width="2" fill="none"/><path d="M8 11v4" stroke="currentColor" stroke-width="2" stroke-linecap="round"/><path d="M10.8 9.8l1.5 1.5" stroke="currentColor" stroke-width="2" stroke-linecap="round"/></svg>`,
  27: `<svg viewBox="0 0 16 16" width="16" height="16"><circle cx="8" cy="7" r="4" stroke="currentColor" stroke-width="2" fill="none"/><path d="M8 11v4" stroke="currentColor" stroke-width="2" stroke-linecap="round"/><path d="M8 2l-2 2M8 2l2 2" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/></svg>`,
  // Ferry enter / exit
  28: `<svg viewBox="0 0 16 16" width="16" height="16"><path d="M3 10c1-1 2-1 3 0s2 1 3 0 2-1 3 0M4 6l4-4 4 4M8 2v7" stroke="currentColor" stroke-width="2" fill="none" stroke-linecap="round" stroke-linejoin="round"/></svg>`,
  29: `<svg viewBox="0 0 16 16" width="16" height="16"><path d="M3 10c1-1 2-1 3 0s2 1 3 0 2-1 3 0M4 6l4-4 4 4M8 2v7" stroke="currentColor" stroke-width="2" fill="none" stroke-linecap="round" stroke-linejoin="round"/></svg>`,
  // Merge right / left
  37: `<svg viewBox="0 0 16 16" width="16" height="16"><path d="M4 14l4-6 4-6M12 14l-4-6" stroke="currentColor" stroke-width="2" fill="none" stroke-linecap="round" stroke-linejoin="round"/></svg>`,
  38: `<svg viewBox="0 0 16 16" width="16" height="16"><path d="M12 14l-4-6-4-6M4 14l4-6" stroke="currentColor" stroke-width="2" fill="none" stroke-linecap="round" stroke-linejoin="round"/></svg>`,
}

// Fallback icon for unknown manoeuvre types
const MANOEUVRE_ICON_DEFAULT = `<svg viewBox="0 0 16 16" width="16" height="16"><circle cx="8" cy="8" r="3" fill="currentColor"/></svg>`

function getManoeuvreIcon(type) {
  if (type == null) return MANOEUVRE_ICON_DEFAULT
  return MANOEUVRE_ICONS[type] ?? MANOEUVRE_ICON_DEFAULT
}

function renderBadges(leg) {
  const badges = []
  if (leg.toll) badges.push('<span class="step-badge badge-toll">TOLL</span>')
  if (leg.highway) badges.push('<span class="step-badge badge-highway">MOTORWAY</span>')
  if (leg.ferry) badges.push('<span class="step-badge badge-ferry">FERRY</span>')
  if (leg.rough) badges.push('<span class="step-badge badge-rough">UNPAVED</span>')
  if (leg.gate) badges.push('<span class="step-badge badge-gate">GATE</span>')
  return badges.length ? `<div class="step-badges">${badges.join('')}</div>` : ''
}

const THEME_KEY = 'rendezvous-theme'
const DARK_STYLE = 'https://tiles.openfreemap.org/styles/dark'
const LIGHT_STYLE = 'https://tiles.openfreemap.org/styles/positron'

// --- Credit balance tracking ---
// Watch credit headers only for this studio's configured routing service.
const nativeFetch = window.fetch.bind(window)
window.fetch = async (input, init) => {
  const response = await nativeFetch(input, init)
  const url = typeof input === 'string' ? input : input?.url
  if (url?.startsWith(VALHALLA_URL + '/')) {
    const credit = response.headers.get('X-Credit-Balance')
    const free = response.headers.get('X-Free-Remaining')
    if (credit !== null) updateCredit('sats', parseInt(credit, 10))
    else if (free !== null) updateCredit('free', parseInt(free, 10))
  }
  return response
}

function updateCredit(type, remaining) {
  const el = document.getElementById('credit-balance')
  if (!el) return
  if (type === 'sats') {
    el.textContent = `⚡ ${remaining} sats`
    el.className = remaining <= 0 ? 'credit-badge depleted' : 'credit-badge paid'
  } else {
    el.textContent = `Free: ${remaining} left`
    el.className = remaining <= 0 ? 'credit-badge depleted' : 'credit-badge'
  }
}

// --- Helpers ---

function esc(str) {
  return String(str)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
}

const FAIRNESS_DESCRIPTIONS = {
  min_max: 'Minimise worst-case travel time',
  min_total: 'Minimise total travel for the group',
  min_variance: 'Equalise travel times across everyone',
}

function updateFairnessDesc() {
  const el = document.getElementById('fairness-desc')
  el.textContent = FAIRNESS_DESCRIPTIONS[currentFairness] ?? ''
  el.classList.remove('flash')
  // Force reflow to retrigger animation
  void el.offsetWidth
  el.classList.add('flash')
}

function updateInteractiveFairnessDesc() {
  const el = document.getElementById('interactive-fairness-desc')
  el.textContent = FAIRNESS_DESCRIPTIONS[currentFairness] ?? ''
  el.classList.remove('flash')
  void el.offsetWidth
  el.classList.add('flash')
}

// --- Initialisation ---

function createEngine() {
  const stored = localStorage.getItem(L402_STORAGE_KEY)
  const headers = {}
  if (stored) {
    try {
      const { macaroon, preimage } = JSON.parse(stored)
      headers['Authorization'] = `L402 ${macaroon}:${preimage}`
    } catch (_) {
      /* ignore corrupt storage */
    }
  }
  return new ValhallaEngine({ baseUrl: VALHALLA_URL, headers })
}

function init() {
  const savedTheme = localStorage.getItem(THEME_KEY) || 'light'
  const mapStyle = savedTheme === 'light' ? LIGHT_STYLE : DARK_STYLE

  map = new maplibregl.Map({
    container: 'map',
    style: mapStyle,
    center: [-2.59, 51.45],
    zoom: 12,
  })
  window._map = map // Expose for demo recording

  map.on('load', () => {
    switchMode(true)
  })
  document.getElementById('here').onclick = () => {
    if (navigator.geolocation) {
      navigator.geolocation.getCurrentPosition(
        (pos) => {
          if (!interactiveResults && interactiveParticipants.length === 0) {
            map.flyTo({ center: [pos.coords.longitude, pos.coords.latitude], zoom: 13, duration: 1200 })
          }
        },
        () => showError('Location unavailable. Choose your starting points on the map.'),
        { timeout: 5000 },
      )
    }
  }

  // Map click — interactive mode adds markers, showcase mode clears selection
  map.on('click', (e) => {
    if (interactiveMode) {
      // Don't add participants while results are displayed — must Clear first
      if (!interactiveResults && interactiveParticipants.length < 5) {
        addInteractiveParticipant(e.lngLat.lat, e.lngLat.lng)
      }
    } else {
      clearSelection()
    }
  })

  // Scenario picker
  document.getElementById('scenario-picker').addEventListener('change', (e) => {
    loadScenario(e.target.value)
  })

  // Fairness strategy picker (showcase)
  document.getElementById('fairness-picker').addEventListener('change', (e) => {
    currentFairness = e.target.value
    updateFairnessDesc()
    if (currentScenario) {
      clearSelection()
      displayResults()
      updateCodePanel(currentScenario)
    }
  })

  // Fairness strategy picker (interactive)
  document.getElementById('interactive-fairness').addEventListener('change', (e) => {
    currentFairness = e.target.value
    updateInteractiveFairnessDesc()
    if (interactiveResults) {
      clearSelection()
      displayResults()
      updateInteractiveCodePanel()
    }
  })

  // Tab switching
  document.querySelectorAll('.tab').forEach((tab) => {
    tab.addEventListener('click', () => {
      document.querySelectorAll('.tab').forEach((t) => t.classList.remove('active'))
      tab.classList.add('active')
      switchMode(tab.dataset.tab === 'interactive')
    })
  })

  // --- Interactive controls ---

  // Mode buttons
  document.querySelectorAll('.mode-btn').forEach((btn) => {
    btn.addEventListener('click', () => {
      document.querySelectorAll('.mode-btn').forEach((b) => b.classList.remove('active'))
      btn.classList.add('active')
      invalidateSearch()
      selectedMode = btn.dataset.mode
    })
  })

  // Strategy buttons
  document.querySelectorAll('.strategy-btn').forEach((btn) => {
    btn.addEventListener('click', () => {
      document.querySelectorAll('.strategy-btn').forEach((b) => b.classList.remove('active'))
      btn.classList.add('active')
      invalidateSearch()
      selectedStrategy = btn.dataset.strategy
    })
  })

  // Venue type chips
  document.querySelectorAll('.venue-chip').forEach((chip) => {
    chip.addEventListener('click', () => {
      invalidateSearch()
      chip.classList.toggle('active')
    })
  })

  // Time slider
  const slider = document.getElementById('time-slider')
  const timeValue = document.getElementById('time-value')
  slider.addEventListener('input', () => {
    invalidateSearch()
    selectedTime = parseInt(slider.value, 10)
    timeValue.textContent = `${selectedTime} min`
  })

  // Find button
  document.getElementById('btn-find').addEventListener('click', () => {
    runInteractive()
  })

  // Clear button
  document.getElementById('btn-clear').addEventListener('click', () => {
    clearInteractive()
  })

  // Theme toggle
  initTheme()
  document.getElementById('theme-toggle').addEventListener('click', toggleTheme)

  // Restore L402 token and create engine
  interactiveEngine = createEngine()

  // Initialise bottom sheet for mobile
  initSheet()
}

// --- Theme ---

function initTheme() {
  if (localStorage.getItem(THEME_KEY) !== 'dark') {
    document.documentElement.dataset.theme = 'light'
    document.getElementById('theme-toggle').textContent = '◐'
  }
}

function toggleTheme() {
  const current = document.documentElement.dataset.theme
  const next = current === 'light' ? 'dark' : 'light'
  applyTheme(next)
  localStorage.setItem(THEME_KEY, next)
}

function applyTheme(theme) {
  activeSearch?.abort()
  resetFindButton()
  document.documentElement.dataset.theme = theme === 'light' ? 'light' : ''
  document.getElementById('theme-toggle').textContent = theme === 'light' ? '◐' : '◑'

  // Switch map base style
  if (map) {
    const style = theme === 'light' ? LIGHT_STYLE : DARK_STYLE
    const center = map.getCenter()
    const zoom = map.getZoom()

    // Cancel running animations and clear ALL markers before setStyle
    // (setStyle removes layers/sources but NOT marker DOM elements)
    animationId++
    participantMarkers.forEach((pm) => pm.marker.remove())
    participantMarkers = []
    venueMarkers.forEach((vm) => vm.marker.remove())
    venueMarkers = []
    // Also clear interactive participant markers (stored separately)
    if (currentScenario) interactiveParticipants.forEach((p) => p.marker.remove())
    selectedParticipant = null
    clearRouteLayers()
    resetPipeline()

    const savedScenario = currentScenario
    const generation = animationId

    map.setStyle(style)

    // Wait for the new style to be fully loaded before re-adding layers
    function waitAndRender() {
      if (generation !== animationId) return
      if (!map.isStyleLoaded()) {
        requestAnimationFrame(waitAndRender)
        return
      }
      map.setCenter(center)
      map.setZoom(zoom)
      if (savedScenario) {
        currentScenario = savedScenario
        const thisAnimation = ++animationId
        reRenderScenario(thisAnimation)
      }
    }
    requestAnimationFrame(waitAndRender)
  }
}

/** Re-add all scenario layers instantly (no animation) after a style swap. */
function reRenderScenario(expectedId) {
  const s = currentScenario
  if (!s) return

  // Participants
  if (interactiveMode && interactiveParticipants.length) {
    // Re-create interactive participant markers (draggable)
    interactiveParticipants.forEach((p, i) => {
      const colour = COLOURS[i % COLOURS.length]
      const el = document.createElement('div')
      el.className = 'marker-participant'
      el.style.background = colour
      el.style.boxShadow = `0 0 10px ${colour}`
      el.style.color = colour
      const label = document.createElement('span')
      label.className = 'participant-label'
      label.textContent = p.label
      label.style.color = colour
      el.appendChild(label)
      el.addEventListener('click', (e) => e.stopPropagation())
      const marker = new maplibregl.Marker({ element: el, draggable: true })
        .setLngLat([p.lon, p.lat])
        .addTo(map)
      // Old marker was already removed in applyTheme
      p.marker = marker
      marker.on('dragend', () => {
        invalidateSearch()
        const lngLat = marker.getLngLat()
        p.lat = lngLat.lat
        p.lon = lngLat.lng
      })
    })
  } else if (s.participants) {
    addParticipantMarkers(s.participants)
  }

  if (animationId !== expectedId) return

  // Isochrones
  if (s.isochrones) {
    s.isochrones.forEach((iso, i) => addIsochrone(i, iso))
    markStep('isochrones', s.isochrones.length, s.isochrones.length)
  }

  if (animationId !== expectedId) return

  // Intersection
  if (s.intersection) {
    const intersection = s.intersection
    addIntersection(intersection)
    markStep('intersection', intersection.length > 1 ? intersection.length : undefined)
  }

  if (animationId !== expectedId) return

  // Venues
  if (s.venues) {
    addVenueMarkers(s.venues)
    markStep('venues', s.venues.length)
    displayResults()
    markStep('scored')
  }
}

// --- Mode switching ---

function switchMode(isInteractive) {
  activeSearch?.abort()
  resetFindButton()
  ++animationId // Cancel any in-flight showcase animation
  interactiveMode = isInteractive

  const showcasePanel = document.getElementById('showcase-panel')
  const interactivePanel = document.getElementById('interactive-panel')

  if (isInteractive) {
    showcasePanel.classList.add('hidden')
    interactivePanel.classList.remove('hidden')
    clearMap()
    clearRouteLayers()
    resetPipeline()
    currentScenario = null
    interactiveResults = null
    map.getCanvas().style.cursor = 'crosshair'
    document.getElementById('code-content').textContent = ''
    if (isMobile) setSheetState('half')
    // Sync interactive fairness picker to current value
    document.getElementById('interactive-fairness').value = currentFairness
  } else {
    interactivePanel.classList.add('hidden')
    showcasePanel.classList.remove('hidden')
    clearInteractive()
    map.getCanvas().style.cursor = ''
    // Sync showcase fairness picker to current value
    document.getElementById('fairness-picker').value = currentFairness
    // Reload current scenario
    const picker = document.getElementById('scenario-picker')
    loadScenario(picker.value)
    if (isMobile) setSheetState('half')
  }
}

// --- Interactive participant management ---

// A changed start or budget invalidates both pending and displayed results.
function invalidateSearch() {
  if (!interactiveMode || !activeSearch) return
  activeSearch.abort()
  activeSearch = undefined
  ++animationId
  clearMap()
  clearRouteLayers()
  resetPipeline()
  resetFindButton()
  currentScenario = null
  interactiveResults = null
  document.getElementById('code-content').textContent = ''
}

function addInteractiveParticipant(lat, lon) {
  invalidateSearch()
  const index = interactiveParticipants.length
  const label = PARTICIPANT_LABELS[index]
  const colour = COLOURS[index % COLOURS.length]

  // Create draggable marker
  const el = document.createElement('div')
  el.className = 'marker-participant'
  el.style.background = colour
  el.style.boxShadow = `0 0 10px ${colour}`
  el.style.color = colour
  el.title = label

  const labelSpan = document.createElement('span')
  labelSpan.className = 'participant-label'
  labelSpan.textContent = label
  labelSpan.style.color = colour
  el.appendChild(labelSpan)

  el.addEventListener('click', (e) => {
    e.stopPropagation()
  })

  const marker = new maplibregl.Marker({ element: el, draggable: true }).setLngLat([lon, lat]).addTo(map)

  const participant = { lat, lon, label, marker }
  interactiveParticipants.push(participant)

  // Update coordinates on drag end
  marker.on('dragend', () => {
    invalidateSearch()
    const lngLat = marker.getLngLat()
    participant.lat = lngLat.lat
    participant.lon = lngLat.lng
  })

  updateParticipantList()
  updateFindButton()
  hideError()
  // Drop sheet to peek so map is maximised for placing markers
  if (isMobile) setSheetState(interactiveParticipants.length < 2 ? 'peek' : 'half')
}

function removeParticipant(index) {
  invalidateSearch()
  // Remove the marker from the map
  interactiveParticipants[index].marker.remove()
  interactiveParticipants.splice(index, 1)

  // Re-label remaining participants
  interactiveParticipants.forEach((p, i) => {
    p.label = PARTICIPANT_LABELS[i]
    const colour = COLOURS[i % COLOURS.length]
    const el = p.marker.getElement()
    el.style.background = colour
    el.style.boxShadow = `0 0 10px ${colour}`
    el.style.color = colour
    el.title = p.label
    const labelSpan = el.querySelector('.participant-label')
    labelSpan.textContent = p.label
    labelSpan.style.color = colour
  })

  updateParticipantList()
  updateFindButton()
}

function updateParticipantList() {
  const container = document.getElementById('participant-list')

  if (interactiveParticipants.length === 0) {
    container.innerHTML = '<span class="control-hint">Click the map to place 2\u20135 markers</span>'
    return
  }

  container.innerHTML = interactiveParticipants
    .map((p, i) => {
      const colour = COLOURS[i % COLOURS.length]
      return `<span class="participant-chip">
      <span class="chip-dot" style="background:${colour}"></span>
      ${esc(p.label)}
      <button class="chip-remove" data-index="${i}">\u00d7</button>
    </span>`
    })
    .join('')

  // Wire remove buttons
  container.querySelectorAll('.chip-remove').forEach((btn) => {
    btn.addEventListener('click', (e) => {
      e.stopPropagation()
      removeParticipant(parseInt(btn.dataset.index, 10))
    })
  })
}

function updateFindButton() {
  const btn = document.getElementById('btn-find')
  btn.disabled = interactiveParticipants.length < 2
}

function clearInteractive() {
  ++animationId
  activeSearch?.abort()
  // Remove participant markers
  interactiveParticipants.forEach((p) => p.marker.remove())
  interactiveParticipants = []

  // Cancel any payment polling
  if (paymentPollTimer) {
    clearInterval(paymentPollTimer)
    paymentPollTimer = null
  }

  // Clear map layers
  clearMap()
  clearRouteLayers()
  resetPipeline()

  // Reset UI
  interactiveResults = null
  currentScenario = null
  updateParticipantList()
  updateFindButton()
  hideError()
  document.getElementById('payment-panel').classList.add('hidden')
  document.getElementById('code-content').textContent = ''
  if (isMobile) setSheetState('half')
  resetFindButton()
}

// --- Interactive controls helpers ---

function getSelectedVenueTypes() {
  const chips = document.querySelectorAll('.venue-chip.active')
  return Array.from(chips).map((chip) => chip.dataset.venue)
}

function resetFindButton() {
  const btn = document.getElementById('btn-find')
  btn.textContent = 'Find rendezvous'
  btn.disabled = interactiveParticipants.length < 2
}

function showError(msg) {
  const el = document.getElementById('interactive-error')
  el.textContent = msg
  el.classList.remove('hidden')
}

function hideError() {
  const el = document.getElementById('interactive-error')
  el.textContent = ''
  el.classList.add('hidden')
}

// --- Live interactive pipeline ---

async function runInteractive() {
  // Validate
  if (interactiveParticipants.length < 2) {
    showError('Place at least 2 participants on the map.')
    return
  }

  const venueTypes = getSelectedVenueTypes()
  if (venueTypes.length === 0) {
    showError('Select at least one venue type.')
    return
  }

  hideError()

  // Disable find button
  const findBtn = document.getElementById('btn-find')
  findBtn.disabled = true
  findBtn.textContent = 'Computing...'

  // Cancel stale animations
  const thisAnimation = ++animationId

  // Clear previous results
  clearMap()
  clearRouteLayers()
  resetPipeline()
  interactiveResults = null
  currentScenario = null

  // Re-add participant markers (clearMap removed all markers)
  interactiveParticipants.forEach((p, i) => {
    const colour = COLOURS[i % COLOURS.length]
    const el = document.createElement('div')
    el.className = 'marker-participant'
    el.style.background = colour
    el.style.boxShadow = `0 0 10px ${colour}`
    el.style.color = colour
    el.title = p.label

    const labelSpan = document.createElement('span')
    labelSpan.className = 'participant-label'
    labelSpan.textContent = p.label
    labelSpan.style.color = colour
    el.appendChild(labelSpan)

    el.addEventListener('click', (e) => {
      e.stopPropagation()
    })

    const marker = new maplibregl.Marker({ element: el, draggable: true })
      .setLngLat([p.lon, p.lat])
      .addTo(map)

    // Update old marker reference
    p.marker.remove()
    p.marker = marker

    marker.on('dragend', () => {
      invalidateSearch()
      const lngLat = marker.getLngLat()
      p.lat = lngLat.lat
      p.lon = lngLat.lng
    })
  })

  const showIso = document.getElementById('show-isochrones')?.checked ?? true
  activeSearch?.abort()
  activeSearch = new AbortController()
  const { signal } = activeSearch
  const participants = interactiveParticipants.map(({ lat, lon, label }) => ({ lat, lon, label }))
  const mode = selectedMode,
    maxTimeMinutes = selectedTime
  const strategy =
    selectedStrategy === 'auto' ? chooseStrategy(participants, mode, maxTimeMinutes) : selectedStrategy
  const isochrones = []
  let intersection = []
  const adapter = {
    name: interactiveEngine.name,
    async computeIsochrone(origin, mode, time, signal) {
      const iso = await interactiveEngine.computeIsochrone(origin, mode, time, signal)
      signal.throwIfAborted()
      const i = participants.findIndex(
        (p, i) => p.lat === origin.lat && p.lon === origin.lon && !isochrones[i],
      )
      if (i >= 0) {
        isochrones[i] = iso.polygon
        if (showIso) addIsochrone(i, iso.polygon)
        markStep('isochrones', isochrones.filter(Boolean).length, participants.length)
      }
      return iso
    },
    computeRouteMatrix: interactiveEngine.computeRouteMatrix.bind(interactiveEngine),
  }
  try {
    if (strategy === 'hull') {
      addHullOutline(computeSearchHull(participants, mode, maxTimeMinutes))
      markStep('hull', 1, 1)
    }
    const results = await findRendezvous(adapter, {
      participants,
      mode,
      maxTimeMinutes,
      venueTypes,
      strategy,
      signal,
      fairness: currentFairness,
      limit: 50,
      async venueSearch(region, types, signal) {
        if (strategy === 'isochrone') {
          intersection = intersectPolygonsAll(isochrones)
          addIntersection(intersection)
          markStep('intersection', intersection.length)
        }
        const venues = await searchVenues(region, types, OVERPASS_URL, 200, signal)
        signal.throwIfAborted()
        markStep('venues', venues.length)
        return venues.slice(0, 50)
      },
    })
    if (animationId !== thisAnimation || signal.aborted) return
    if (!results.length) {
      showError('No shared destination within this limit. Try more time or a different transport mode.')
      return
    }
    const venues = results.map(({ venue, travelTimes }) => ({ ...venue, travelTimes }))
    currentScenario = { participants, isochrones, intersection, venues, mode, maxTimeMinutes, venueTypes }
    interactiveResults = currentScenario
    addVenueMarkers(venues)
    displayResults()
    markStep('scored', venues.length)
    if (isMobile) {
      setSheetState('full')
      document.getElementById('results-list').scrollIntoView({ block: 'nearest' })
    }
    fitToScenario(currentScenario)
    updateInteractiveCodePanel()
    if (showIso && strategy === 'hull') {
      const overlays = await Promise.allSettled(
        participants.map((p) => adapter.computeIsochrone(p, mode, maxTimeMinutes, signal)),
      )
      if (signal.aborted) return
      if (overlays.every((area) => area.status === 'fulfilled')) fadeOutHull()
      else showError('Some travel areas could not be drawn. Ranked journeys are still available.')
    }
  } catch (err) {
    if (signal.aborted) return
    activeSearch.abort()
    if (err instanceof ValhallaError && err.status === 402) {
      handlePaymentRequired(err)
      return
    }
    console.error('Interactive pipeline error:', err)
    showError(`Error: ${err.message}`)
  } finally {
    if (animationId === thisAnimation) {
      resetFindButton()
    }
  }
}

// --- L402 payment flow ---

function handlePaymentRequired(err) {
  let paymentData
  try {
    paymentData = JSON.parse(err.body)
  } catch (_) {
    showError('Payment required but could not parse payment details.')
    resetFindButton()
    return
  }

  const { invoice, macaroon, payment_hash, payment_url, amount_sats } = paymentData

  if (!invoice || !macaroon || !payment_hash) {
    showError('Payment required but response is missing required fields.')
    resetFindButton()
    return
  }

  showPaymentUI(invoice, macaroon, payment_hash, payment_url, amount_sats)
  if (isMobile) setSheetState('full')
}

function qrFallbackHtml(bolt11) {
  return `<a href="lightning:${esc(bolt11)}" class="qr-fallback-link">
    <div class="qr-fallback">${esc(bolt11)}</div>
  </a>`
}

function showPaymentUI(bolt11, macaroon, paymentHash, paymentUrl, amountSats) {
  const panel = document.getElementById('payment-panel')
  panel.classList.remove('hidden', 'paid')

  panel.innerHTML = `
    <h4>Lightning Payment Required</h4>
    <div class="amount">${amountSats != null ? esc(String(amountSats)) + ' sats' : 'Amount in invoice'}</div>
    <div class="qr-placeholder"><div class="qr-loading" style="padding:20px;color:var(--text-dim);font-size:13px;">Generating QR...</div></div>
    <a href="lightning:${esc(bolt11)}" class="wallet-btn">Open in wallet</a>
    <button class="copy-btn">Copy invoice</button>
    <button class="cancel-btn">Cancel</button>
    <div class="status">Waiting for payment...</div>
  `

  // Render QR asynchronously after panel is shown
  const renderQR = async () => {
    if (!_QRCode) await loadQR()
    const container = panel.querySelector('.qr-placeholder')
    if (!container) return

    if (_QRCode && _QRCode.toString) {
      try {
        const svg = await _QRCode.toString(bolt11.toUpperCase(), {
          type: 'svg',
          width: 280,
          errorCorrectionLevel: 'L',
          margin: 2,
        })
        container.innerHTML = `<a href="lightning:${esc(bolt11)}" class="qr-link"><div class="qr-container">${svg}</div></a>`
      } catch (e) {
        console.warn('QR generation failed:', e)
        container.innerHTML = qrFallbackHtml(bolt11)
      }
    } else {
      container.innerHTML = qrFallbackHtml(bolt11)
    }
  }
  renderQR()

  // Scroll payment panel into view on mobile
  requestAnimationFrame(() => panel.scrollIntoView({ behavior: 'smooth', block: 'nearest' }))

  // Copy button
  panel.querySelector('.copy-btn').addEventListener('click', () => {
    navigator.clipboard
      .writeText(bolt11)
      .then(() => {
        panel.querySelector('.copy-btn').textContent = 'Copied!'
        setTimeout(() => {
          const copyBtn = panel.querySelector('.copy-btn')
          if (copyBtn) copyBtn.textContent = 'Copy invoice'
        }, 2000)
      })
      .catch(() => {
        // Fallback: select text
        const ta = document.createElement('textarea')
        ta.value = bolt11
        document.body.appendChild(ta)
        ta.select()
        document.execCommand('copy')
        document.body.removeChild(ta)
        panel.querySelector('.copy-btn').textContent = 'Copied!'
      })
  })

  // Cancel button
  panel.querySelector('.cancel-btn').addEventListener('click', () => {
    cancelPayment()
  })

  // Start polling
  pollForPayment(paymentHash, paymentUrl, macaroon)
}

function pollForPayment(paymentHash, paymentUrl, macaroon) {
  if (paymentPollTimer) clearInterval(paymentPollTimer)

  // Use payment_url from toll-booth (includes status token) if available,
  // otherwise fall back to bare path (will 404 without token)
  const statusUrl = paymentUrl
    ? `${VALHALLA_URL}${paymentUrl}`
    : `${VALHALLA_URL}/invoice-status/${paymentHash}`

  paymentPollTimer = setInterval(async () => {
    try {
      const res = await fetch(statusUrl)
      if (!res.ok) return // silent retry

      const data = await res.json()
      const tokenSuffix = data.preimage || data.token_suffix
      if (data.paid && tokenSuffix) {
        // Payment confirmed!
        clearInterval(paymentPollTimer)
        paymentPollTimer = null

        // Store L402 token (preimage for Lightning, token_suffix for Cashu)
        localStorage.setItem(
          L402_STORAGE_KEY,
          JSON.stringify({
            macaroon,
            preimage: tokenSuffix,
          }),
        )

        // Create authenticated engine
        interactiveEngine = createEngine()

        // Flash paid animation
        const panel = document.getElementById('payment-panel')
        const statusEl = panel.querySelector('.status')
        if (statusEl) statusEl.textContent = 'Paid!'
        panel.classList.add('paid')

        // Hide after animation
        setTimeout(() => {
          panel.classList.add('hidden')
          // Re-run the pipeline
          runInteractive()
        }, 1200)
      }
    } catch (_) {
      // Silent retry on network errors
    }
  }, 3000)
}

function cancelPayment() {
  if (paymentPollTimer) {
    clearInterval(paymentPollTimer)
    paymentPollTimer = null
  }
  document.getElementById('payment-panel').classList.add('hidden')
  resetFindButton()
  resetPipeline()
}

// --- Bottom sheet (mobile) ---

function initSheet() {
  sheetEl = document.getElementById('panel')
  const handle = document.getElementById('sheet-handle')
  if (!handle || !sheetEl) return

  checkMobile()
  window.addEventListener('resize', checkMobile)
  let startY, height, dragged
  handle.onpointerdown = (e) => {
    if (!isMobile) return
    handle.setPointerCapture(e.pointerId)
    startY = e.clientY
    height = sheetEl.offsetHeight
    dragged = false
    sheetEl.style.transition = 'none'
  }
  handle.onpointermove = (e) => {
    if (!handle.hasPointerCapture(e.pointerId)) return
    const dy = startY - e.clientY
    if (Math.abs(dy) > 4) dragged = true
    sheetEl.style.height = Math.max(SHEET_PEEK, height + dy) + 'px'
  }
  handle.onlostpointercapture = () => {
    sheetEl.style.transition = ''
    if (!dragged) return
    const states = ['peek', 'half', 'full']
    const distance = (state) => Math.abs(sheetHeight(state) - sheetEl.offsetHeight)
    setSheetState(states.sort((a, b) => distance(a) - distance(b))[0])
  }
  handle.onclick = (e) => {
    if (!e.detail || !dragged) setSheetState(sheetState === 'full' ? 'half' : 'full')
  }
}

function checkMobile() {
  isMobile = window.innerWidth <= 768
  if (isMobile) setSheetState(sheetState)
  else sheetEl.style.height = ''
}

function sheetHeight(state) {
  if (state === 'peek') return SHEET_PEEK
  return sheetEl.parentElement.clientHeight * (state === 'half' ? SHEET_HALF : SHEET_FULL)
}

function setSheetState(state) {
  if (!isMobile || !sheetEl) return
  sheetState = state
  sheetEl.style.height = sheetHeight(state) + 'px'
  document.getElementById('sheet-handle').setAttribute('aria-expanded', String(state === 'full'))
}

// --- Route display ---

function clearRouteLayers() {
  activeRoutes?.abort()
  // Close any route popup
  if (routePopup) {
    routePopup.remove()
    routePopup = null
  }

  // Remove route layers and sources
  const style = map.getStyle()
  if (!style) return

  for (const { layerId, handlers } of routeLayers) {
    map.off('click', layerId, handlers.click)
    map.off('mouseenter', layerId, handlers.mouseenter)
    map.off('mouseleave', layerId, handlers.mouseleave)
    if (map.getLayer(layerId)) map.removeLayer(layerId)
  }

  // Remove corresponding sources
  for (const { layerId } of routeLayers) {
    const sourceId = layerId.replace(/-line$/, '')
    if (map.getSource(sourceId)) map.removeSource(sourceId)
  }

  routeLayers = []
  currentRoutes.clear()
}

// --- Hull visualisation ---
const HULL_COLOUR = '#de5b32'

function addHullOutline(hull) {
  const coordinates = [...hull, hull[0]]
  map.addSource('demo-hull', {
    type: 'geojson',
    data: {
      type: 'Feature',
      geometry: { type: 'Polygon', coordinates: [coordinates] },
      properties: {},
    },
  })
  map.addLayer({
    id: 'demo-hull-fill',
    type: 'fill',
    source: 'demo-hull',
    paint: { 'fill-color': HULL_COLOUR, 'fill-opacity': 0.06 },
  })
  map.addLayer({
    id: 'demo-hull-line',
    type: 'line',
    source: 'demo-hull',
    paint: {
      'line-color': HULL_COLOUR,
      'line-width': 2,
      'line-dasharray': [4, 4],
      'line-opacity': 0.7,
    },
  })
}

function fadeOutHull() {
  const generation = animationId
  if (!map.getLayer('demo-hull-fill')) return
  let opacity = 0.06
  const interval = setInterval(() => {
    if (generation !== animationId) {
      clearInterval(interval)
      return
    }
    opacity -= 0.002
    if (opacity <= 0) {
      clearInterval(interval)
      removeHull()
      return
    }
    if (map.getLayer('demo-hull-fill')) {
      map.setPaintProperty('demo-hull-fill', 'fill-opacity', opacity)
    }
    if (map.getLayer('demo-hull-line')) {
      map.setPaintProperty('demo-hull-line', 'line-opacity', opacity * 10)
    }
  }, 20)
}

function removeHull() {
  for (const id of ['demo-hull-fill', 'demo-hull-line']) {
    if (map.getLayer(id)) map.removeLayer(id)
  }
  if (map.getSource('demo-hull')) map.removeSource('demo-hull')
}

function addRouteLayer(participantIndex, route) {
  const colour = COLOURS[participantIndex % COLOURS.length]
  const sourceId = `demo-route-${participantIndex}-${Date.now()}`
  const layerId = `${sourceId}-line`

  map.addSource(sourceId, {
    type: 'geojson',
    data: {
      type: 'Feature',
      geometry: route.geometry,
      properties: {
        participantIndex,
        durationMinutes: route.durationMinutes,
        distanceKm: route.distanceKm,
      },
    },
  })

  map.addLayer({
    id: layerId,
    type: 'line',
    source: sourceId,
    paint: {
      'line-color': colour,
      'line-width': 3,
      'line-opacity': 0.8,
      'line-dasharray': [2, 2],
    },
  })

  // Named handler references so they can be removed in clearRouteLayers()
  const clickHandler = (e) => {
    e.originalEvent.stopPropagation()

    const label = interactiveMode
      ? (interactiveParticipants[participantIndex]?.label ?? PARTICIPANT_LABELS[participantIndex])
      : (currentScenario?.participants[participantIndex]?.label ?? PARTICIPANT_LABELS[participantIndex])

    const mins = route.durationMinutes.toFixed(1)
    const km = route.distanceKm.toFixed(1)

    let legsHtml = ''
    if (route.legs && route.legs.length > 0) {
      let cumKm = 0
      legsHtml =
        '<ol class="route-popup-legs">' +
        route.legs
          .map((leg, i) => {
            cumKm += leg.distanceKm
            const icon = getManoeuvreIcon(leg.type)
            const instruction =
              leg.verbalInstruction && leg.verbalInstruction.length > leg.instruction.length
                ? leg.verbalInstruction
                : leg.instruction
            const badges = renderBadges(leg)
            const streets = leg.streetNames
              ? `<div class="popup-streets">${esc(leg.streetNames.join(' / '))}</div>`
              : ''
            return `<li class="route-popup-step">
          <span class="popup-icon">${icon}</span>
          <div class="popup-step-content">
            <div class="popup-instruction">${esc(instruction)}</div>
            ${streets}
            ${badges}
            <div class="popup-meta">${leg.distanceKm.toFixed(2)} km · ${leg.durationMinutes.toFixed(1)} min — ${cumKm.toFixed(1)} of ${km} km</div>
          </div>
        </li>`
          })
          .join('') +
        '</ol>'
    }

    const html = `<div class="route-popup">
      <div class="route-popup-header">
        <span class="leg-dot" style="background:${colour}"></span>
        <span class="leg-info"><strong>${esc(label)}</strong> · ${mins} min · ${km} km</span>
      </div>
      ${legsHtml}
    </div>`

    if (routePopup) routePopup.remove()
    document.getElementById('map').classList.add('popup-open')
    routePopup = new maplibregl.Popup({ closeOnClick: true, className: 'route-popup-container' })
      .setLngLat(e.lngLat)
      .setHTML(html)
      .addTo(map)
    routePopup.on('close', () => {
      document.getElementById('map').classList.remove('popup-open')
    })
  }

  const mouseenterHandler = () => {
    map.getCanvas().style.cursor = 'pointer'
  }

  const mouseleaveHandler = () => {
    map.getCanvas().style.cursor = interactiveMode ? 'crosshair' : ''
  }

  // Click handler for directions popup
  map.on('click', layerId, clickHandler)

  // Cursor change on hover
  map.on('mouseenter', layerId, mouseenterHandler)
  map.on('mouseleave', layerId, mouseleaveHandler)

  routeLayers.push({
    layerId,
    handlers: { click: clickHandler, mouseenter: mouseenterHandler, mouseleave: mouseleaveHandler },
  })
}

async function showRoutesForVenue(venue) {
  clearRouteLayers()
  const thisRoute = ++routeGeneration
  activeRoutes = new AbortController()

  if (interactiveMode && interactiveEngine) {
    // Live route computation
    let firstPaymentErr = null
    const promises = interactiveParticipants.map((p, i) =>
      interactiveEngine
        .computeRoute(
          { lat: p.lat, lon: p.lon },
          { lat: venue.lat, lon: venue.lon },
          selectedMode,
          activeRoutes.signal,
        )
        .then((route) => ({ index: i, route }))
        .catch((err) => {
          if (err instanceof ValhallaError && err.status === 402 && !firstPaymentErr) {
            firstPaymentErr = err
          }
          return null
        }),
    )

    const results = await Promise.all(promises)
    if (routeGeneration !== thisRoute) return // stale — user selected a different venue
    if (firstPaymentErr) {
      handlePaymentRequired(firstPaymentErr)
      return
    }
    currentRoutes.clear()
    for (const result of results) {
      if (result) {
        addRouteLayer(result.index, result.route)
        currentRoutes.set(result.index, result.route)
      }
    }
    renderDirections()
  } else if (currentScenario?.routes) {
    // Pre-baked routes from scenario
    currentRoutes.clear()
    const venueRoutes = currentScenario.routes[venue.name]
    if (venueRoutes) {
      venueRoutes.forEach((route, i) => {
        if (route) {
          addRouteLayer(i, route)
          currentRoutes.set(i, route)
        }
      })
    }
    renderDirections()
  }
}

// --- Scenario loading ---

async function loadScenario(name) {
  const thisAnimation = ++animationId

  const res = await fetch(`scenarios/${name}.json`)
  if (!res.ok) {
    document.getElementById('results-list').innerHTML =
      `<div class="result-card"><div class="result-info">Failed to load scenario: ${esc(name)}</div></div>`
    return
  }
  const data = await res.json()
  if (thisAnimation !== animationId) return
  data.venues = data.venues.filter((v) =>
    Object.values(v.travelTimes).every((t) => Number.isFinite(t) && t >= 0 && t <= data.maxTimeMinutes),
  )
  currentScenario = data

  // Update transport mode display
  const modeIcons = { drive: '🚗', cycle: '🚲', walk: '🚶', public_transit: '🚌' }
  document.getElementById('mode-display').textContent =
    modeIcons[currentScenario.mode] ?? currentScenario.mode

  // Reset and animate
  resetPipeline()
  clearMap()
  clearRouteLayers()
  await animatePipeline(thisAnimation)
}

// --- Map layer management ---

function clearMap() {
  // Remove markers
  participantMarkers.forEach((pm) => pm.marker.remove())
  participantMarkers = []
  selectedParticipant = null
  venueMarkers.forEach((vm) => vm.marker.remove())
  venueMarkers = []

  // Remove demo layers and sources
  const style = map.getStyle()
  if (!style) return

  style.layers.filter((l) => l.id.startsWith('demo-')).forEach((l) => map.removeLayer(l.id))

  Object.keys(style.sources)
    .filter((s) => s.startsWith('demo-'))
    .forEach((s) => map.removeSource(s))
}

function addIsochrone(index, polygon) {
  const id = `demo-iso-${index}`
  const colour = COLOURS[index % COLOURS.length]

  map.addSource(id, {
    type: 'geojson',
    data: { type: 'Feature', geometry: polygon, properties: {} },
  })

  map.addLayer({
    id: `${id}-fill`,
    type: 'fill',
    source: id,
    paint: { 'fill-color': colour, 'fill-opacity': 0.12 },
  })
}

function addIntersection(polygons) {
  for (let i = 0; i < polygons.length; i++) {
    const id = `demo-intersection-${i}`

    map.addSource(id, {
      type: 'geojson',
      data: { type: 'Feature', geometry: polygons[i], properties: {} },
    })

    map.addLayer({
      id: `${id}-fill`,
      type: 'fill',
      source: id,
      paint: { 'fill-color': INTERSECTION_COLOUR, 'fill-opacity': 0.12 },
    })
  }
}

function addParticipantMarkers(participants) {
  participants.forEach((p, i) => {
    const colour = COLOURS[i % COLOURS.length]
    const el = document.createElement('div')
    el.className = 'marker-participant'
    el.style.background = colour
    el.style.boxShadow = `0 0 10px ${colour}`
    el.style.color = colour
    el.title = p.label

    // Permanent name label
    const label = document.createElement('span')
    label.className = 'participant-label'
    label.textContent = p.label
    label.style.color = colour
    el.appendChild(label)

    // Click to highlight this participant's isochrone
    el.addEventListener('click', (e) => {
      e.stopPropagation()
      selectParticipant(i)
    })

    const marker = new maplibregl.Marker({ element: el }).setLngLat([p.lon, p.lat]).addTo(map)

    participantMarkers.push({ marker, index: i })
  })
}

function addVenueMarkers(venues) {
  venues.forEach((v, index) => {
    const el = document.createElement('div')
    el.className = 'marker-venue'
    el.title = v.name

    // Rank number
    const num = document.createElement('span')
    num.className = 'venue-num'
    el.appendChild(num)

    // Floating name label (visible only on #1)
    const label = document.createElement('span')
    label.className = 'venue-label'
    label.textContent = v.name
    el.appendChild(label)

    // Click marker → highlight result card in sidebar
    el.addEventListener('click', (e) => {
      e.stopPropagation()
      selectVenue(index)
    })

    const marker = new maplibregl.Marker({ element: el }).setLngLat([v.lon, v.lat]).addTo(map)

    venueMarkers.push({ marker, venue: v })
  })
}

// --- Selection: map ↔ sidebar linking ---

function selectVenue(index) {
  clearParticipantHighlight()

  // Highlight the result card in the sidebar
  document.querySelectorAll('.result-card').forEach((card) => {
    card.classList.toggle('selected', Number(card.dataset.venue) === index)
  })

  // Highlight the marker on the map and fly to it
  let matchedVenue = null
  for (const { marker, venue } of venueMarkers) {
    const el = marker.getElement()
    const match = venue === currentScenario.venues[index]
    el.classList.toggle('selected', match)
    if (match) {
      map.flyTo({ center: marker.getLngLat(), zoom: Math.max(map.getZoom(), 13), duration: 600 })
      matchedVenue = venue
    }
  }

  // Show routes to this venue
  if (matchedVenue) {
    if (isMobile) setSheetState('half')
    showRoutesForVenue(matchedVenue)
  }
}

function selectParticipant(index) {
  clearSelection()

  // Toggle — click same participant again to deselect
  if (selectedParticipant === index) {
    clearParticipantHighlight()
    return
  }
  selectedParticipant = index

  // Highlight the marker
  for (const pm of participantMarkers) {
    pm.marker.getElement().classList.toggle('selected', pm.index === index)
  }

  // Brighten this participant's isochrone, dim the others
  const s = currentScenario
  if (!s) return
  const isoCount = s.isochrones ? s.isochrones.length : 0
  for (let i = 0; i < isoCount; i++) {
    const id = `demo-iso-${i}`
    if (i === index) {
      map.setPaintProperty(`${id}-fill`, 'fill-opacity', 0.25)
    } else {
      map.setPaintProperty(`${id}-fill`, 'fill-opacity', 0.04)
    }
  }
}

function clearParticipantHighlight() {
  selectedParticipant = null
  for (const pm of participantMarkers) {
    pm.marker.getElement().classList.remove('selected')
  }
  // Restore all isochrones to default opacity
  const s = currentScenario
  if (!s) return
  const isoCount = s.isochrones ? s.isochrones.length : 0
  for (let i = 0; i < isoCount; i++) {
    const id = `demo-iso-${i}`
    try {
      map.setPaintProperty(`${id}-fill`, 'fill-opacity', 0.12)
    } catch (_) {
      /* layer may not exist yet during animation */
    }
  }
}

function clearSelection() {
  document.querySelectorAll('.result-card.selected').forEach((c) => c.classList.remove('selected'))
  for (const { marker } of venueMarkers) {
    marker.getElement().classList.remove('selected')
  }
  clearParticipantHighlight()
  clearRouteLayers()
  document.querySelectorAll('.directions-section').forEach((el) => el.remove())
}

// --- Pipeline animation ---

function resetPipeline() {
  document.querySelectorAll('.step').forEach((step) => {
    step.classList.remove('done')
    step.querySelector('.step-icon').textContent = '○'
    const count = step.querySelector('.step-count')
    if (count) count.textContent = ''
  })
  document.getElementById('results-list').innerHTML = ''
}

function markStep(name, count, total) {
  const step = document.getElementById(`step-${name}`)
  step.classList.add('done')
  step.querySelector('.step-icon').textContent = '✓'
  const countEl = step.querySelector('.step-count')
  if (countEl && count != null) {
    countEl.textContent = total ? `(${count}/${total})` : `(${count})`
  }
}

function delay(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms))
}

async function animatePipeline(expectedId) {
  const s = currentScenario

  // Show participant markers first
  addParticipantMarkers(s.participants)
  await delay(300)
  if (animationId !== expectedId) return

  // Isochrones — staggered
  for (let i = 0; i < s.isochrones.length; i++) {
    addIsochrone(i, s.isochrones[i])
    markStep('isochrones', i + 1, s.isochrones.length)
    await delay(250)
    if (animationId !== expectedId) return
  }
  await delay(300)
  if (animationId !== expectedId) return

  // Show every connected component.
  const intersection = s.intersection
  addIntersection(intersection)
  markStep('intersection', intersection.length > 1 ? intersection.length : undefined)
  await delay(300)
  if (animationId !== expectedId) return

  // Venues
  addVenueMarkers(s.venues)
  markStep('venues', s.venues.length)
  await delay(300)
  if (animationId !== expectedId) return

  // Score and display results
  displayResults()
  markStep('scored')

  // Fit map to show everything
  fitToScenario(s)

  // Update code panel
  updateCodePanel(s)
}

// --- Results panel ---

function highlightClass(times, name, strategy) {
  const vals = Object.values(times)
  const t = times[name]
  switch (strategy) {
    case 'min_max':
      return t === Math.max(...vals) ? 'time-hot' : ''
    case 'min_variance': {
      const min = Math.min(...vals)
      const max = Math.max(...vals)
      return t === max ? 'time-hot' : t === min ? 'time-cool' : ''
    }
    default:
      return ''
  }
}

function scoreLabel(strategy) {
  switch (strategy) {
    case 'min_max':
      return 'Worst'
    case 'min_total':
      return 'Total'
    case 'min_variance':
      return 'Spread'
    default:
      return 'Score'
  }
}

function renderDirections() {
  // Remove any existing directions sections
  document.querySelectorAll('.directions-section').forEach((el) => el.remove())

  if (currentRoutes.size === 0) return

  // Find the selected result card
  const selectedCard = document.querySelector('.result-card.selected')
  if (!selectedCard) return

  // Build directions HTML
  const participants = interactiveMode ? interactiveParticipants : (currentScenario?.participants ?? [])

  // Enrich result-times spans with ride distance from computed routes
  const timeSpans = selectedCard.querySelectorAll('.result-times span')
  for (const span of timeSpans) {
    const text = span.textContent
    // Match "Label: Xmin" and append distance
    for (const [index, route] of currentRoutes) {
      const label = participants[index]?.label ?? PARTICIPANT_LABELS[index]
      if (text.startsWith(label + ':') && !text.includes('km')) {
        span.textContent = `${label}: ${route.durationMinutes.toFixed(1)}min / ${route.distanceKm.toFixed(1)}km`
      }
    }
  }

  const section = document.createElement('div')
  section.className = 'directions-section'

  for (const [index, route] of currentRoutes) {
    const label = participants[index]?.label ?? PARTICIPANT_LABELS[index]
    const colour = COLOURS[index % COLOURS.length]
    const hasLegs = route.legs && route.legs.length > 0

    const block = document.createElement('div')
    block.className = 'directions-block'

    const header = document.createElement('button')
    header.className = 'directions-header'
    header.innerHTML = `
      <span class="directions-dot" style="background:${colour}"></span>
      <span class="directions-label">${esc(label)}</span>
      <span class="directions-summary">${route.durationMinutes.toFixed(1)} min · ${route.distanceKm.toFixed(1)} km</span>
      <span class="directions-toggle">${hasLegs ? '▶' : ''}</span>
    `

    block.appendChild(header)

    if (hasLegs) {
      const body = document.createElement('div')
      body.className = 'directions-body collapsed'

      const timeline = document.createElement('div')
      timeline.className = 'directions-timeline'
      timeline.style.setProperty('--route-colour', colour)

      let cumulativeKm = 0
      let cumulativeMin = 0

      route.legs.forEach((leg, i) => {
        cumulativeKm += leg.distanceKm
        cumulativeMin += leg.durationMinutes

        const step = document.createElement('div')
        step.className = 'directions-step'

        const stepNum = i + 1
        const icon = getManoeuvreIcon(leg.type)

        // Instruction: prefer verbalInstruction if available and longer
        const instructionText =
          leg.verbalInstruction && leg.verbalInstruction.length > leg.instruction.length
            ? leg.verbalInstruction
            : leg.instruction

        // Street names (only show if not already present in the instruction)
        let streetsHtml = ''
        const names = leg.streetNames ?? leg.beginStreetNames
        if (names && names.length > 0) {
          const joined = names.join(' / ')
          if (!instructionText.includes(joined) && !names.every((n) => instructionText.includes(n))) {
            streetsHtml = `<div class="step-streets">${esc(joined)}</div>`
          }
        }

        // Badges
        const badgesHtml = renderBadges(leg)

        // Progress line
        const progressHtml = `<div class="step-meta">
          ${leg.distanceKm.toFixed(2)} km · ${leg.durationMinutes.toFixed(1)} min
          <span class="step-progress">${cumulativeKm.toFixed(1)} of ${route.distanceKm.toFixed(1)} km</span>
        </div>`

        step.innerHTML = `
          <div class="step-marker">
            <span class="step-number">${stepNum}</span>
          </div>
          <div class="step-icon">${icon}</div>
          <div class="step-content">
            <div class="step-instruction">${esc(instructionText)}</div>
            ${streetsHtml}
            ${badgesHtml}
            ${progressHtml}
          </div>
        `

        timeline.appendChild(step)
      })

      body.appendChild(timeline)
      block.appendChild(body)

      header.addEventListener('click', (e) => {
        e.stopPropagation()
        const isCollapsed = body.classList.contains('collapsed')
        body.classList.toggle('collapsed')
        header.querySelector('.directions-toggle').textContent = isCollapsed ? '▼' : '▶'
      })
    }

    section.appendChild(block)
  }

  // Append directions section inside the selected result card
  selectedCard.appendChild(section)

  // Scroll directions into view on mobile so ride distance is visible
  requestAnimationFrame(() => section.scrollIntoView({ behavior: 'smooth', block: 'nearest' }))
}

function displayResults() {
  const s = currentScenario
  if (!s || !s.venues) return
  const scored = s.venues
    .map((v, index) => ({
      ...v,
      index,
      score: computeFairness(Object.values(v.travelTimes), currentFairness),
    }))
    .sort((a, b) => a.score - b.score)

  const label = scoreLabel(currentFairness)
  const unit = ' min'

  const list = document.getElementById('results-list')
  list.innerHTML = !scored.length
    ? '<p>No venues within this time limit.</p>'
    : scored
        .map(
          (v, i) => `
    <div class="result-card" role="button" tabindex="0" data-venue="${v.index}">
      <div class="result-rank">${i + 1}</div>
      <div class="result-info">
        <div class="result-name">${esc(v.name)}</div>
        <div class="result-times">
          ${Object.entries(v.travelTimes)
            .map(
              ([name, t]) =>
                `<span class="${highlightClass(v.travelTimes, name, currentFairness)}">${esc(name)}: ${t}min</span>`,
            )
            .join(' ')}
        </div>
        <div class="result-score">${label}: ${v.score.toFixed(1)}${unit}</div>
      </div>
    </div>
  `,
        )
        .join('')

  // Click result card → highlight marker on map and fly to it
  list.querySelectorAll('.result-card[data-venue]').forEach((card) => {
    card.addEventListener('click', () => selectVenue(Number(card.dataset.venue)))
    card.addEventListener('keydown', (e) => {
      if (e.key === ' ' || e.key === 'Enter') {
        e.preventDefault()
        card.click()
      }
    })
  })

  // Venue names can repeat. Use the original index to link each card to its pin.
  scored.forEach(({ index }, rank) => {
    const el = venueMarkers[index]?.marker.getElement()
    if (!el) return
    el.dataset.rank = String(rank + 1)
    el.querySelector('.venue-num').textContent = String(rank + 1)
  })
}

// --- Fit map bounds ---

function fitToScenario(s) {
  const bounds = new maplibregl.LngLatBounds()
  s.participants.forEach((p) => bounds.extend([p.lon, p.lat]))
  s.venues.forEach((v) => bounds.extend([v.lon, v.lat]))

  // Also include isochrone extents for a good view
  for (const iso of s.isochrones) {
    for (const coord of iso.coordinates[0]) {
      bounds.extend(coord)
    }
  }

  // Include intersection extents
  for (const inter of s.intersection) {
    for (const coord of inter.coordinates[0]) {
      bounds.extend(coord)
    }
  }

  map.fitBounds(bounds, { padding: 60, duration: 800 })
}

// --- Code panel ---

function updateCodePanel(s) {
  const participantLines = s.participants
    .map((p) => `    { lat: ${p.lat}, lon: ${p.lon}, label: '${p.label}' },`)
    .join('\n')

  const code = `import { findRendezvous, ValhallaEngine } from 'rendezvous-kit'

const engine = new ValhallaEngine({ baseUrl: 'https://valhalla.example.com' })

const results = await findRendezvous(engine, {
  participants: [
${participantLines}
  ],
  mode: '${s.mode}',
  maxTimeMinutes: ${s.maxTimeMinutes},
  venueTypes: ${JSON.stringify(s.venueTypes)},
  fairness: '${currentFairness}',
})

console.log(results)
// → ${s.venues.length} ranked venue suggestions with travel times`

  document.getElementById('code-content').textContent = code
}

function updateInteractiveCodePanel() {
  if (!interactiveResults) return

  const s = interactiveResults
  const participantLines = interactiveParticipants
    .map((p) => `    { lat: ${p.lat.toFixed(5)}, lon: ${p.lon.toFixed(5)}, label: '${p.label}' },`)
    .join('\n')

  const code = `import { findRendezvous, ValhallaEngine } from 'rendezvous-kit'

const engine = new ValhallaEngine({ baseUrl: '${VALHALLA_URL}' })

const results = await findRendezvous(engine, {
  participants: [
${participantLines}
  ],
  overpassUrl: '${OVERPASS_URL}',
  strategy: '${selectedStrategy}',
  limit: 50,
  mode: '${selectedMode}',
  maxTimeMinutes: ${selectedTime},
  venueTypes: ${JSON.stringify(getSelectedVenueTypes())},
  fairness: '${currentFairness}',
})

console.log(results)
// → ${s.venues.length} ranked venue suggestions with travel times`

  document.getElementById('code-content').textContent = code
}

// --- Start ---

init()
