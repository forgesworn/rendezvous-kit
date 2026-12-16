// The "Your service" setting: pairing, consent to connect, what the service
// offers, and the words for a page that has no service. Nothing is requested
// until Connect is confirmed, and the key is shown only by its last four.
import {
  clearPairing, connect, connected, dropIncoming, guide, hosted, hostName, home, incoming, lastFour, readLink,
  readPairing, readTyped, refusal,
} from './own.js'
import { onNeedService, permission } from './maps.js'

const $ = (id) => document.getElementById(id)
const when = (ms) =>
  new Date(ms).toLocaleString('en-GB', { day: 'numeric', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit' })
const day = (text) => new Date(text).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric', timeZone: 'UTC' })
const stamp = (text) => new Date(text).toLocaleString('en-GB', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' })

/** The rows under "What it offers": text carries every state, so nothing depends on colour. */
export function offerRows(info) {
  const f = info.features
  const row = (name, value, detail) => ({ name, offered: !!value, detail: value ? detail : 'Not offered by this service' })
  return [
    row('Roads, reach and matrices', true, info.graph ? 'Map data from ' + day(info.graph) : ''),
    row('Postcodes', f.postcodes, f.postcodes && 'GeoNames, ' + day(f.postcodes)),
    row('Street map tiles', f.tiles, f.tiles && day(f.tiles)),
    row('Greater Manchester timetable', f.timetable, f.timetable && 'Updated ' + stamp(f.timetable)),
    row('Greater Manchester walking network', f.walks, f.walks && day(f.walks)),
    row('House number and search area packs', f.searchPacks, f.searchPacks && day(f.searchPacks)),
    row('Map downloads for offline use', f.extract, ''),
    row('Welsh traffic reports', f.trafficWales, f.trafficWales && 'Last updated ' + stamp(f.trafficWales)),
    row('Scottish road works', f.trafficScotland, f.trafficScotland && 'Last updated ' + stamp(f.trafficScotland)),
  ]
}

/** Set the service-backed fields for a connected service, or empty them. */
export function applyFields(pairing = readPairing()) {
  const on = hosted() && pairing
  const has = (name) => on && (!pairing.info || name in pairing.info.features)
  $('valhalla').value = has('routes') ? home + 'api' : ''
  $('streets').value = has('tiles') ? home + 'map.json' : ''
  $('extractor').value = has('extract') ? home + 'api/extract' : ''
  $('extractor').closest('details').hidden = !has('extract')
}

function line() {
  const el = $('service-line')
  el.hidden = false
  el.replaceChildren()
  const link = document.createElement('a')
  link.href = '#service'
  link.textContent = 'Your service'
  link.addEventListener('click', open)
  if (!hosted()) {
    el.append('Published copy: no service, nothing is sent. ', link, ' explains how to run the planner on your own.')
  } else if (!connected()) {
    el.append('No service is connected, so nothing is sent. Roads, postcodes and street tiles need one. ', link, '.')
  } else if (refusal.on) {
    el.append(hostName() + ' did not accept this device’s key. ', link, ' to connect again.')
  } else {
    el.append('Connected to ' + hostName() + '. ', link, '.')
  }
}

function render() {
  const pairing = readPairing()
  const state = !hosted() ? 'published' : pairing ? 'ready' : 'connect'
  $('service-published').hidden = state !== 'published'
  $('service-connect').hidden = state !== 'connect'
  $('service-ready').hidden = state !== 'ready'
  $('service-intro').textContent =
    state === 'connect'
      ? 'This planner finds roads, postcodes and street maps on a service that you run, or that someone you trust runs for you. It is served by yours: ' +
        hostName() +
        '. Whoever runs it can see what you ask for, so the choice is yours.'
      : state === 'ready'
        ? ''
        : ''
  $('service-guide').href = guide
  for (const a of document.querySelectorAll('#service .guide-link')) a.href = guide
  if (state === 'ready') {
    const facts = $('service-facts')
    facts.replaceChildren()
    const add = (label, value) => {
      const dt = document.createElement('dt')
      const dd = document.createElement('dd')
      dt.textContent = label
      dd.textContent = value
      facts.append(dt, dd)
    }
    add('Address', home)
    if (pairing.info?.name) add('Name', pairing.info.name)
    add('Key', 'Ending ' + lastFour(pairing.key))
    if (pairing.checked) add('Checked', when(pairing.checked))
    const list = $('service-offers')
    list.replaceChildren()
    for (const r of offerRows(pairing.info ?? { features: { routes: true } })) {
      const li = document.createElement('li')
      li.textContent = r.name + (r.offered ? ', offered.' : ', not offered by this service.')
      if (r.detail) {
        const small = document.createElement('small')
        small.textContent = r.detail
        li.append(small)
      }
      list.append(li)
    }
    $('service-sees').textContent =
      'Whoever runs ' +
      hostName() +
      ', and the company hosting it if there is one, sees the places, postcode areas and routes you ask for, your IP address and when you asked, and may keep them. Every device paired with this service uses the same key.'
    const credits = $('service-credits')
    credits.replaceChildren()
    for (const text of pairing.info?.credits ?? []) {
      const li = document.createElement('li')
      li.textContent = text
      credits.append(li)
    }
    if (pairing.info?.version) {
      const li = document.createElement('li')
      li.textContent = 'Service software ' + pairing.info.version
      credits.append(li)
    }
  }
  applyFields(pairing)
  line()
}

const status = (text) => ($('service-status').textContent = text)

function open(event) {
  event?.preventDefault()
  render()
  if (!$('service').open) $('service').showModal()
}

/** Ask, then read info.json once with this key, and keep the pairing only when it is a service. */
async function start(key) {
  const host = hostName()
  const ok = await permission(
    'Connect to ' + host + '?',
    'Sent to: ' +
      host +
      '\nSent now: one request carrying your service key, to read what the service offers.\nWhoever runs this service sees: your IP address now. Later, the places, postcode areas and routes you ask for, and when.' +
      ' Choose a service you run, or one run by someone you trust.\nOn this device: the key, until you forget the service. It is shown only by its last four characters.',
  )
  if (!ok) {
    status('Not connected. Nothing was sent.')
    return
  }
  status('Connecting to ' + host + '…')
  try {
    await connect(key)
    status('Connected to ' + host + '.')
    render()
  } catch (e) {
    status(e.message)
  }
}

async function paste() {
  let text
  try {
    text = await navigator.clipboard.readText()
  } catch {
    $('service-typed').open = true
    $('service-key').focus()
    status('Paste the pairing link or key into the field.')
    return
  }
  try {
    if (!text.trim()) throw Error('The clipboard has no pairing link. Copy it from your service’s setup, or enter the address and key.')
    await start(readLink(text).key)
  } catch (e) {
    status(e.message)
  }
}

let installed = false
/** Wire the dialog and the planner's service-backed fields. Safe to call once at load. */
export function installService() {
  if (installed) return
  installed = true
  onNeedService(() => open())
  for (const id of ['service-open', 'service-footer', 'credit-service', 'providers-service']) $(id).addEventListener('click', open)
  $('service-paste').addEventListener('click', paste)
  $('service-show').addEventListener('change', () => ($('service-key').type = $('service-show').checked ? 'text' : 'password'))
  $('service-form').addEventListener('submit', async (event) => {
    event.preventDefault()
    try {
      const raw = $('service-key').value
      const key = /pair=|^https?:/.test(raw) ? readLink(raw).key : readTyped($('service-address').value, raw).key
      $('service-key').value = ''
      await start(key)
    } catch (e) {
      status(e.message)
    }
  })
  $('service-test').addEventListener('click', async () => {
    const pairing = readPairing()
    if (!pairing) return
    status('Checking ' + hostName() + '…')
    try {
      await connect(pairing.key)
      status('Connected. Checked at ' + new Date().toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit' }) + '.')
      render()
    } catch (e) {
      status(e.message)
    }
  })
  $('service-forget').addEventListener('click', () => {
    clearPairing()
    status('Service forgotten.')
    render()
  })
  document.addEventListener('service-refusal', line)
  render()
  // A pairing link opened in this page: read and removed from the address bar at load, held in memory.
  const held = incoming()
  if (held) {
    dropIncoming()
    open()
    try {
      const { key } = readLink('pair=' + held.replace(/^pair=/, ''))
      start(key)
    } catch (e) {
      status(e.message)
    }
  }
}
