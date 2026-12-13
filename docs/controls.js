import { address, localSearch, localMatches, permission, endpoint } from './maps.js'
import { chooseRegion } from './search-area.js'
import { home, postcode, sameTown } from './places.js'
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
/** Keyboard and touch search shared by the group and single-journey forms. */
export function placeField(field, results, status, { select, hint, change, near, online }) {
  let pending,
    timer,
    epoch = 0,
    highlighted = -1
  function clearOptions() {
    highlighted = -1
    results.replaceChildren()
    field.setAttribute('aria-expanded', 'false')
    field.removeAttribute('aria-activedescendant')
  }
  function cancel() {
    epoch++
    clearTimeout(timer)
    pending?.abort()
    clearOptions()
  }
  function reset() {
    cancel()
    field.value = ''
    status.textContent = hint
  }
  function draw(rows, append = false) {
    if (!append) clearOptions()
    for (const point of rows) {
      const b = document.createElement('button')
      b.id = results.id + '-' + results.children.length
      b.setAttribute('role', 'option')
      b.setAttribute('aria-selected', 'false')
      b.tabIndex = -1
      b.textContent = point.name
      if (point.kind) b.dataset.kind = point.kind
      if (point.locality) b.dataset.locality = 'true'
      if (point.hint) {
        const detail = document.createElement('small')
        detail.textContent = point.hint
        if (point.access && change) {
          const count = point.access.length - 1
          const main = point.access.filter((p) => p.kind === 'main').length === 1
          detail.textContent += main
            ? ' · Main entrance'
            : ' · ' + count + ' access point' + (count === 1 ? '' : 's')
        }
        b.append(detail)
      }
      b.onclick = () => {
        if (point.run) return point.run()
        reset()
        if (point.lookup) point.lookup()
        else select(point)
      }
      results.append(b)
    }
    field.setAttribute('aria-expanded', String(!!results.children.length))
  }
  field.oninput = async () => {
    cancel()
    change?.()
    const key = epoch
    const q = field.value.trim()
    if (q.length < 2) {
      status.textContent = hint
      return
    }
    if (postcode(q)) {
      status.textContent = $('photon').value.trim()
        ? 'Search your address service after checking the details.'
        : 'Look up the postcode area to match the full code on this device.'
      if (!online)
        draw([
          {
            name: $('photon').value.trim() ? 'Search address' : 'Look up postcode',
            hint: q.toUpperCase(),
            lookup: () => {
              field.value = q
              lookup()
            },
          },
        ])
      return
    }
    const pair = q.match(/^(-?\d+(?:\.\d+)?)\s*,\s*(-?\d+(?:\.\d+)?)$/)
    if (pair && Math.abs(+pair[1]) <= 90 && Math.abs(+pair[2]) <= 180) {
      draw([{ name: q, lat: +pair[1], lon: +pair[2] }])
      status.textContent = 'Use these coordinates.'
      return
    }
    status.textContent = 'Searching on this device…'
    const places = await localSearch(q)
    if (key !== epoch) return
    const localities = places.map((p) => ({ ...p, locality: true }))
    draw(localities)
    if (places.length) status.textContent = 'Local matches · Choose a place.'
    const point = near?.()
    let revision = 0
    async function show(allowDownload = false, all = false) {
      const request = ++revision
      const current = () => key === epoch && request === revision
      try {
        const { items, offer, missing, unavailable, more, regional, region } = await localMatches(
          q,
          point,
          !!places.length,
          allowDownload,
          { all, current },
        )
        if (!current()) return
        if (all && unavailable) {
          status.textContent = 'More results unavailable. Try again or choose an existing match.'
          return
        }
        if (offer)
          items.unshift({
            name: 'Check house number',
            kind: 'lookup',
            hint: 'Britain and Ireland · 20.9 MB · Search on this device',
            async run() {
              if (
                !(await permission(
                  'Load house numbers?',
                  'dl.forgesworn.dev on Hetzner receives your IP and a request for the same 20.9 MB file for all of Britain and Ireland. Your search stays on this device. This browser will keep the file if space allows. Remove it in Maps & offline.',
                ))
              )
                return
              if (key !== epoch) return
              clearOptions()
              status.textContent = 'Loading house numbers…'
              await show(true)
            },
          })
        if (region) {
          items.push({
            name: 'Save ' + region.label + ' · ' + region.size,
            kind: 'region',
            hint: 'Streets, places and house numbers · Shares region',
            async run() {
              try {
                const ok = await chooseRegion(region, permission, () => {
                  if (key !== epoch) return
                  revision++
                  status.textContent = 'Loading search area…'
                })
                if (ok && key === epoch) {
                  clearOptions()
                  draw(localities)
                  await show()
                }
              } catch {
                if (key === epoch)
                  status.textContent = 'Search area unavailable. Try again or check the nationwide file.'
              }
            },
          })
        }
        if (more) {
          let loading = false
          items.push({
            name: regional
              ? 'Search all of Britain and Ireland'
              : offer
                ? 'Find street instead'
                : 'More matches',
            kind: 'more',
            hint: 'Search the full lists on this device · up to 15.8 MB',
            async run() {
              if (loading || key !== epoch) return
              loading = true
              status.textContent = 'Searching the full lists on this device…'
              try {
                await show(false, true)
              } finally {
                loading = false
              }
            },
          })
        }
        // Keep an active keyboard choice stable. Otherwise let street and
        // place suggestions precede towns that only match the prefix.
        if (regional && highlighted < 0 && !results.contains(document.activeElement)) {
          const exact = (p) => sameTown(p.name.slice(0, -4), q)
          const extra = localities.filter((p) => !exact(p))
          const split = Math.min(3, items.filter((p) => p.kind !== 'more').length)
          draw([...localities.filter(exact), ...items.slice(0, split), ...extra, ...items.slice(split)])
        } else if (all) draw([...localities, ...items])
        else draw(items, true)
        status.textContent = missing
          ? 'No mapped number here. Check the street or use a pin.'
          : unavailable
            ? 'Place list unavailable. Try a town, UK postcode or pin.'
            : regional
              ? items.some((item) => item.kind !== 'more')
                ? 'Search area · Choose a match.'
                : 'No match in this area. Try a town or search nationwide.'
              : offer
                ? 'Check the number or look up the street.'
                : results.children.length
                  ? 'Local matches · Choose a place.'
                  : 'No local match. Try a town, a UK postcode or a map pin.'
      } catch {
        if (!current()) return
        if (!allowDownload) {
          status.textContent = 'Place list unavailable. Try a town, UK postcode or pin.'
          return
        }
        await show(false)
        if (key === epoch) status.textContent = 'House numbers unavailable. Try again or use a street pin.'
      }
    }
    timer = setTimeout(() => show(), 80)
  }
  field.onkeydown = (e) => {
    if (e.isComposing) return
    const items = [...results.children]
    if (e.key === 'Escape' && (field.value || items.length)) {
      e.preventDefault()
      if (change) {
        cancel()
        field.value = ''
        change()
      } else reset()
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

  async function lookup() {
    const q = field.value.trim()
    if (q.length < 2) {
      status.textContent = 'Enter a town, postcode or public address first.'
      field.focus()
      return
    }
    const key = ++epoch
    clearTimeout(timer)
    clearOptions()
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

  if (online) online.onclick = lookup
  return { reset, cancel }
}

/** A group search adds a traveller. No typed text is sent to an address service without consent. */
export function placeControls(add, isActive, near) {
  const field = $('where'),
    status = $('guidance')
  const format = () =>
    ($('online').textContent = $('photon').value.trim() ? 'Search address' : 'Look up postcode')
  $('photon').addEventListener('input', format)
  let epoch = 0
  const box = placeField(field, $('matches'), status, {
    select(point) {
      epoch++
      if (isActive()) add(point.lat, point.lon, undefined, point.name)
    },
    hint: 'Try a street and town or tap the map. Add up to five people.',
    near,
    online: $('online'),
  })
  const reset = () => {
    epoch++
    box.reset()
  }
  field.addEventListener('input', () => epoch++)
  field.addEventListener('keydown', (event) => {
    if (event.key === 'Escape') epoch++
  })
  $('locate').onclick = () => {
    if (!navigator.geolocation) {
      status.textContent = 'Location unavailable. Search a town or tap the map.'
      return
    }
    box.cancel()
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
