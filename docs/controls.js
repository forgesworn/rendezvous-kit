import { address, localSearch, permission, endpoint } from './maps.js'
import { home, postcode } from './places.js'
const $ = (id) => document.getElementById(id)
/** Collapse or expand the map and a touch-draggable results sheet. */
export function mapControls(map, fit) {
  const desk = $('desk'),
    handle = $('handle')
  function expand(on) {
    desk.classList.toggle('expanded', on)
    $('expand').setAttribute('aria-pressed', String(on))
    $('expand').setAttribute('aria-label', on ? 'Exit full screen' : 'Expand map')
    requestAnimationFrame(() => {
      map.invalidateSize()
      fit()
    })
  }
  $('expand').onclick = () => expand(!desk.classList.contains('expanded'))
  document.addEventListener('keydown', (event) => {
    if (
      event.key === 'Escape' &&
      !event.defaultPrevented &&
      desk.classList.contains('expanded') &&
      !document.querySelector('dialog[open]')
    )
      expand(false)
  })
  function height(px) {
    const next = Math.min(innerHeight * 0.81, Math.max(58, px))
    desk.style.setProperty('--panel', next + 'px')
    handle.setAttribute('aria-expanded', String(next > 80))
    map.invalidateSize({ pan: false })
  }
  let start,
    dragged = false
  handle.onpointerdown = (e) => {
    handle.setPointerCapture(e.pointerId)
    start = e.clientY
    dragged = false
  }
  handle.onpointermove = (e) => {
    if (!handle.hasPointerCapture(e.pointerId)) return
    if (Math.abs(e.clientY - start) > 5) dragged = true
    if (dragged) height(innerHeight - e.clientY + 20)
  }
  handle.onpointerup = () => {
    if (dragged) fit()
  }
  handle.onclick = (e) => {
    if (!dragged || e.detail === 0) {
      height(handle.getAttribute('aria-expanded') === 'true' ? 58 : innerHeight * 0.52)
      fit()
    }
  }
  return () => expand(false)
}
/** Town matches never call Photon. Only an explicit search sends text. */
export function placeControls(add, isActive) {
  const field = $('where'),
    results = $('matches'),
    status = $('guidance')
  let pending,
    epoch = 0
  const format = () =>
    ($('online').textContent = $('photon').value.trim() ? 'Search address' : 'Look up postcode')
  $('photon').addEventListener('input', format)
  let highlighted = -1
  function clearOptions() {
    highlighted = -1
    results.replaceChildren()
    field.setAttribute('aria-expanded', 'false')
    field.removeAttribute('aria-activedescendant')
  }
  const reset = () => {
    epoch++
    pending?.abort()
    field.value = ''
    clearOptions()
    status.textContent = 'Search a town offline or tap the map. Add up to five people.'
  }
  const draw = (rows) => {
    clearOptions()
    field.setAttribute('aria-expanded', String(rows.length > 0))
    for (const [index, point] of rows.entries()) {
      const b = document.createElement('button')
      b.id = 'town-' + index
      b.setAttribute('role', 'option')
      b.setAttribute('aria-selected', 'false')
      b.tabIndex = -1
      b.textContent = point.name
      if (point.hint) {
        const hint = document.createElement('small')
        hint.textContent = point.hint
        b.append(hint)
      }
      b.onclick = () => {
        if (isActive()) {
          reset()
          add(point.lat, point.lon, undefined, point.name)
        }
      }
      results.append(b)
    }
  }
  field.oninput = async () => {
    const key = ++epoch
    pending?.abort()
    const q = field.value.trim()
    draw([])
    if (q.length < 2) {
      status.textContent = 'Search a town offline or tap the map. Add up to five people.'
      return
    }
    const rows = await localSearch(q)
    if (key !== epoch) return
    draw(rows)
    status.textContent = rows.length
      ? 'Local matches · Select a starting point.'
      : postcode(q)
        ? 'Choose Look up postcode. The full code stays on this device unless you set an address service.'
        : 'No local match. Try a nearby town, a UK postcode or a map pin.'
  }
  field.onkeydown = (e) => {
    if (e.isComposing) return
    const items = [...results.children]
    if (e.key === 'Escape' && (field.value || items.length)) {
      e.preventDefault()
      reset()
      return
    }
    if (!items.length) return
    if (e.key === 'Enter') {
      e.preventDefault()
      items[Math.max(0, highlighted)].click()
    }
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      e.preventDefault()
      const dir = e.key === 'ArrowDown' ? 1 : -1
      highlighted =
        highlighted < 0
          ? dir === 1
            ? 0
            : items.length - 1
          : (highlighted + dir + items.length) % items.length
      field.setAttribute('aria-activedescendant', items[highlighted].id)
      items.forEach((b, i) => b.setAttribute('aria-selected', String(i === highlighted)))
      items[highlighted].scrollIntoView({ block: 'nearest' })
    }
  }
  $('online').onclick = async () => {
    const q = field.value.trim()
    if (q.length < 2) {
      status.textContent = 'Enter a town, postcode or public address first.'
      field.focus()
      return
    }
    const key = ++epoch
    pending?.abort()
    pending = new AbortController()
    try {
      const custom = $('photon').value.trim()
      const area = postcode(q)
      if (!custom && !area) {
        status.textContent = 'Enter a full UK postcode, or add your own address service under Maps & offline.'
        return
      }
      const detail = custom
        ? endpoint('photon').host +
          ' will receive “' +
          q +
          '” and your IP. Use a public landmark to keep your address private.'
        : 'ForgeSworn on Hetzner (' +
          new URL(home).host +
          ') receives only the postcode area ' +
          area +
          ' and your IP. The full postcode is matched on this device.'
      if (
        !(await permission(custom ? 'Search your service?' : 'Get the ' + area + ' postcode area?', detail))
      )
        return
      if (key !== epoch) return
      status.textContent = 'Searching…'
      const rows = await address(q, pending.signal)
      if (key !== epoch) return
      draw(rows)
      status.textContent = rows.length
        ? 'Check the town and postcode before choosing a match.'
        : 'No matches. Try a nearby town or a map pin.'
    } catch {
      if (key === epoch) status.textContent = 'Address search unavailable. Towns and map pins still work.'
    }
  }
  $('locate').onclick = () => {
    if (!navigator.geolocation) {
      status.textContent = 'Location unavailable. Search a town or tap the map.'
      return
    }
    const key = ++epoch
    status.textContent = 'Finding your position…'
    navigator.geolocation.getCurrentPosition(
      ({ coords }) => {
        if (!isActive() || epoch !== key) return
        reset()
        add(coords.latitude, coords.longitude, undefined, 'My location')
      },
      () => {
        if (key === epoch) status.textContent = 'Location unavailable. Search a town or tap the map.'
      },
      { timeout: 10000 },
    )
  }
  $('manual').onclick = () => {
    $('advanced').hidden = !$('advanced').hidden
    if (!$('advanced').hidden) $('coords').focus()
  }
  $('more').onclick = () => field.focus()
  return reset
}

/** Keep the map in view while jumping between the three parts of the planning sheet. */
export function sections(map) {
  const sheet = $('sheet'),
    desk = $('desk'),
    jump = $('jump')
  const sections = { starts: 'group-tools', places: 'discover', trips: 'destination' }
  function mark(key) {
    for (const k of Object.keys(sections)) $('jump-' + k).setAttribute('aria-pressed', String(key === k))
  }
  function align(key, element = $(sections[key])) {
    if (jump.hidden) return
    if (desk.classList.contains('expanded') && $('handle').getAttribute('aria-expanded') === 'false')
      $('handle').click()
    const top = element.getBoundingClientRect().top - jump.getBoundingClientRect().bottom
    if (key === 'starts') sheet.scrollTop = 0
    else sheet.scrollTop += top - 10
    mark(key)
    if (!desk.classList.contains('expanded')) desk.scrollIntoView({ block: 'nearest' })
  }
  for (const key of Object.keys(sections)) $('jump-' + key).onclick = () => align(key)
  sheet.addEventListener('scroll', () => {
    if (jump.hidden) return
    const top = jump.getBoundingClientRect().bottom + 30
    const atEnd = sheet.scrollHeight - sheet.clientHeight - sheet.scrollTop < 2
    mark(
      !$('destination').hidden &&
        (atEnd ||
          $('destination').getBoundingClientRect().top <= top + Math.min(100, sheet.clientHeight * 0.25))
        ? 'trips'
        : !$('discover').hidden && $('discover').getBoundingClientRect().top <= top
          ? 'places'
          : 'starts',
    )
  })
  map.on('dragend', () => {
    if (!jump.hidden && !$('discover').hidden) $('search-view').hidden = false
  })
  return align
}
