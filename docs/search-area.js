import { prepareDirectory } from './lookup.js'
import { regionFor } from './regions.js'
import { areas } from './map/areas.js'
import { areas as original } from './map/areas-20261212.js'
import { areas as previous } from './map/areas-20261213.js'
import { home, towns } from './places.js'

// A single fixed key stores only the public pack and grid identifier.
// No typed location, selection history or coordinates are persisted.
const edition = '20261214'
const scope = new URL('./', import.meta.url)
const store = 'rendezvous-region:' + scope.href
const key = new URL('saved-search-area', scope).href
const $ = (id) => document.getElementById(id)
let active, opening, download
let generation = 0
const measure = (id) => {
  const bytes = areas[id].size
  return bytes < 100000 ? Math.ceil(bytes / 1000) + ' kB' : (bytes / 1e6).toFixed(1) + ' MB'
}
function bounds(id) {
  const lat = 49 + Math.floor((+id - 10) / 7),
    lon = ((+id - 10) % 7) * 2 - 11
  const meridian = (x) => Math.abs(x) + '°' + (x < 0 ? 'W' : 'E')
  return lat + '–' + (lat + 1) + '°N, ' + meridian(lon) + '–' + meridian(lon + 2)
}
const labels = new Map()
function primaryTown(rows, id) {
  return rows.find(([, code, lat, lon]) => (code === 'GB' || code === 'IE') && regionFor({ lat, lon }) === id)
}
/** A stable label for the whole grid cell, independent of the user's input. */
export function regionInfo(rows, point) {
  const id = regionFor(point)
  if (!Object.hasOwn(areas, id)) return null
  if (!labels.has(id)) {
    const primary = primaryTown(rows, id)
    labels.set(id, primary ? primary[0] + ' area' : bounds(id))
  }
  return { id, label: labels.get(id), size: measure(id) }
}
/** Anchor prefix ranking to the public regional label when there is no map reference. */
export function regionCentre(rows, id) {
  const town = primaryTown(rows, id)
  return town ? { lat: town[2], lon: town[3] } : undefined
}
async function open(id, bytes, catalogue = areas) {
  const find = await prepareDirectory(bytes, { region: id, entry: catalogue[id] })
  const section = (name) => (args) => find({ ...args, section: name })
  return {
    id,
    earlier: catalogue !== areas,
    streets: section('streets'),
    numbers: section('numbers'),
    venues: section('venues'),
    close: () => find.close?.(),
  }
}
async function restore(token) {
  try {
    const cached = await globalThis.caches?.match(key, { cacheName: store })
    if (!cached || token !== generation) return
    const id = cached.headers.get('X-Region')
    if (!Object.hasOwn(areas, id)) return
    // The first edition had no version header. Check its original digest
    // and let the owner choose when to replace it, even when online.
    const version = cached.headers.get('X-Area-Version')
    if (version !== null && version !== '20261213' && version !== edition) return
    const catalogue = version === null ? original : version === edition ? areas : previous
    const area = await open(id, await cached.arrayBuffer(), catalogue)
    if (token !== generation) area.close()
    else active = area
  } catch {
    // Unavailable, evicted or obsolete data never triggers an online refresh.
  }
}
/** Recover the previous area on demand. Never fetch an archive in this path. */
export async function savedSearch() {
  if (!active) await (opening ??= restore(generation))
  return active
}
function summary(area) {
  $('clear-area').hidden = !area && !download
  $('clear-area').textContent = download ? 'Cancel and delete search area' : 'Delete search area'
  $('search-summary').textContent = area
    ? (area.temporary ? 'This tab · ' : 'Saved search · ') + (labels.get(area.id) ?? bounds(area.id))
    : 'Save a search area'
}
function report(message) {
  summary(active)
  $('area-status').textContent = message
}

/** Ask before requesting one fixed area from ForgeSworn, regardless of the page host. */
export async function chooseRegion(region, permission, progress) {
  const { id, label, size } = region
  if (download) throw Error('A search area is already downloading.')
  const before = generation
  const ok = await permission(
    'Save ' + label + '?',
    'Download ' +
      size +
      ' of streets, house numbers and places. dl.forgesworn.dev on Hetzner sees your IP and this broad area (' +
      bounds(id) +
      '). Your search text stays on this device. If storage allows, this replaces the previous search area in this browser. Remove it in Maps & offline.',
  )
  if (!ok || before !== generation) return false
  const controller = (download = new AbortController())
  const token = ++generation
  report('Loading ' + label + '…')
  progress?.()
  let next
  try {
    const url = home + 'search/' + edition + '/areas/' + id + '.bin.gz'
    const res = await fetch(url, {
      credentials: 'omit',
      referrerPolicy: 'no-referrer',
      redirect: 'error',
      cache: 'no-store',
      signal: AbortSignal.any([controller.signal, AbortSignal.timeout(120000)]),
    })
    if (!res.ok) throw Error('Area unavailable')
    const bytes = await res.arrayBuffer()
    controller.signal.throwIfAborted()
    const copy = new Response(bytes, { headers: { 'X-Region': id, 'X-Area-Version': edition } })
    next = await open(id, bytes)
    if (token !== generation) return false
    try {
      const cache = await caches.open(store)
      controller.signal.throwIfAborted()
      await cache.put(key, copy)
    } catch {
      next.temporary = true
    }
    if (token !== generation) return false
    active?.close()
    active = next
    next = null
    report((active.temporary ? 'Open in this tab only · ' : 'Saved · ') + label + ' · ' + size)
    $('area-query').value = ''
    $('area-choices').replaceChildren()
    return true
  } catch {
    if (token !== generation) return false
    report('Search area unavailable. Try again or use nationwide search.')
    throw Error('Search area unavailable.')
  } finally {
    next?.close()
    if (download === controller) download = null
    summary(active)
  }
}
/** Forget the public archive and release all workers, including on full reset. */
export async function clearRegion() {
  generation++
  download?.abort()
  download = null
  active?.close()
  active = null
  opening = null
  await globalThis.caches?.delete(store)
  report('Deleted the search area.')
}

/** Settings use the bundled town list only, even before the first search. */
export function installSearchArea(cities, permission) {
  const field = $('area-query'),
    list = $('area-choices')
  // Start the verified local worker while the visitor chooses their endpoints.
  savedSearch().then(async (saved) => {
    if (!saved) return
    const rows = await cities
    if (saved !== active || download || saved.temporary) return
    const primary = primaryTown(rows, saved.id)
    if (primary) regionInfo(rows, { lat: primary[2], lon: primary[3] })
    report(
      saved.earlier
        ? 'Earlier edition · ' + bounds(saved.id) + '. Choose a town to update the area.'
        : 'Saved · ' + bounds(saved.id) + ' · ' + measure(saved.id),
    )
  })
  $('clear-area').onclick = () =>
    clearRegion().catch(() => report('Could not delete the search area. Check browser storage.'))
  field.oninput = async () => {
    const q = field.value.trim()
    list.replaceChildren()
    if (q.length < 2) return
    const rows = await cities
    if (field.value.trim() !== q) return
    for (const town of towns(rows, q)) {
      if (!/,( GB| IE)$/.test(town.name)) continue
      const region = regionInfo(rows, town)
      if (!region) continue
      const b = document.createElement('button')
      b.textContent = town.name
      const detail = document.createElement('small')
      detail.textContent = [town.hint, region.label, region.size].filter(Boolean).join(' · ')
      b.append(detail)
      b.onclick = () => chooseRegion(region, permission).catch((e) => report(e.message))
      list.append(b)
    }
    if (!list.children.length) list.textContent = 'Try a town in Britain or Ireland.'
  }
  field.onkeydown = (e) => {
    if (e.key === 'Enter' && !e.isComposing) {
      e.preventDefault()
      list.querySelector('button')?.click()
    }
  }
}
