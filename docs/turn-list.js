import { duration } from './arrival.js'
import { diagram, preferred } from './lanes.js'
import { ManoeuvreType as turn } from './lib/index.js'
import { turnSearch, signLines } from './turns.js'

const $ = (name) => document.getElementById('turns-' + name)
const straight = 'M16 28V5M8 13l8-8 8 8'
const right = 'M9 28V16q0-6 6-6h12M21 4l6 6-6 6'
const sharp = 'M7 28V11q0-9 7-4l12 10M25 9l1 8-9 1'
const slight = 'M9 28V17L22 5M13 5h9v9'
const reverse = 'M7 28V13a9 9 0 0 1 18 0v7M19 14l6 6 6-6'
const fork = 'M8 28v-6q0-6 6-10l11-7M15 3l10 2-2 10'
const merge = 'M8 28q0-8 5-11t5-9V4M11 11l7-7 7 7'
const flag = 'M7 29V5h18l-4 6 4 6H7'
const circle = 'M16 29v-3a10 10 0 1 1 .1 0M16 6V3M6 16H3M26 16h3'
const boat = 'M3 26q3 4 7 0 3 4 6 0 4 4 7 0 3 4 6 0M7 21l-3-7 12-4 12 4-3 7M10 11V5h12v6'
const icons = new Map([
  [turn.kStraight, straight],
  [turn.kRampStraight, straight],
  [turn.kStayStraight, straight],
  [turn.kStart, straight],
  [turn.kStartRight, slight],
  [turn.kStartLeft, slight],
  [turn.kRight, right],
  [turn.kLeft, right],
  [turn.kSlightRight, slight],
  [turn.kSlightLeft, slight],
  [turn.kSharpRight, sharp],
  [turn.kSharpLeft, sharp],
  [turn.kUturnRight, reverse],
  [turn.kUturnLeft, reverse],
  [turn.kRampRight, fork],
  [turn.kRampLeft, fork],
  [turn.kExitRight, fork],
  [turn.kExitLeft, fork],
  [turn.kStayRight, fork],
  [turn.kStayLeft, fork],
  [turn.kMergeRight, merge],
  [turn.kMergeLeft, merge],
  [turn.kDestination, flag],
  [turn.kDestinationRight, flag],
  [turn.kDestinationLeft, flag],
  [turn.kRoundaboutEnter, circle],
  [turn.kRoundaboutExit, circle],
  [turn.kFerryEnter, boat],
  [turn.kFerryExit, boat],
])
const left = new Set([
  turn.kStartLeft,
  turn.kLeft,
  turn.kSlightLeft,
  turn.kSharpLeft,
  turn.kUturnLeft,
  turn.kRampLeft,
  turn.kExitLeft,
  turn.kStayLeft,
  turn.kMergeLeft,
])

function node(tag, className, text) {
  const el = document.createElement(tag)
  el.className = className
  if (text) el.textContent = text
  return el
}

// Direction comes from the typed manoeuvre. Never guess from prose or locale.
// Roundabouts show the exit count without inferring circulation or exit angle.
function symbol(step) {
  const d = icons.get(step.type)
  if (!d) return
  const box = node('span', 'turn-symbol')
  box.setAttribute('aria-hidden', 'true')
  const ns = 'http://www.w3.org/2000/svg'
  const svg = document.createElementNS(ns, 'svg')
  svg.setAttribute('viewBox', '0 0 32 32')
  const path = document.createElementNS(ns, 'path')
  if (left.has(step.type)) path.setAttribute('transform', 'translate(32 0) scale(-1 1)')
  path.setAttribute('d', d)
  svg.append(path)
  box.append(svg)
  if (step.roundaboutExit) box.append(node('b', 'turn-count', String(step.roundaboutExit)))
  return box
}
function shields(step, full) {
  const details = signLines(step)
  if (!details.length) return
  const signs = node('span', 'turn-signs')
  for (const label of details.slice(0, full ? details.length : 2)) signs.append(node('span', '', label))
  return signs
}

/** Refresh the instruction panel only on a step change or a paused location fix. */
export function turnBanner(step) {
  const badge = document.getElementById('guide-symbol')
  const signs = document.getElementById('guide-signs')
  badge.replaceChildren()
  signs.replaceChildren()
  if (!step) return
  const icon = symbol(step)
  if (icon) badge.append(icon)
  if (step.sign) {
    const labels = shields(step, false)
    if (labels) signs.append(labels)
  }
}

/** Browse and search a single stage on this device. Render a bounded page
 * even on long routes, then discard the search and labels on close. */
export function turnList({ steps, guide, step, selectedLane, title, distance, choose, signal }) {
  const dialog = $('list')
  if (dialog.open || signal.aborted) return
  const search = turnSearch(steps)
  const input = $('query')
  const size = 20
  const metres = new Intl.NumberFormat('en-GB', { maximumFractionDigits: 0 })
  const tabs = ['all', 'junctions', 'lanes']
  const { lanes } = guide
  const marked = new Map(lanes.filter((lane) => lane.atTurn).map((lane) => [lane.step, lane]))
  $('lanes').hidden = !lanes.length
  const hint = $('hint').textContent
  let tab = selectedLane ? 'lanes' : 'all',
    start = Math.floor((selectedLane?.order ?? step) / size) * size,
    matches = []
  const results = $('results')
  $('name').textContent = title
  input.value = ''
  function page() {
    results.replaceChildren()
    $('count').textContent = matches.length
      ? start + 1 + '–' + Math.min(start + size, matches.length) + ' of ' + matches.length
      : 'No matches'
    $('prev').disabled = start === 0
    $('more').disabled = start + size >= matches.length
    $('prev').hidden = $('more').hidden = matches.length <= size
    for (const n of matches.slice(start, start + size)) {
      const browsing = tab === 'lanes'
      const lane = browsing ? lanes[n] : marked.get(n)
      const i = browsing ? lane.step : n
      const entry = steps[i]
      const button = node('button', 'turn-item')
      button.value = String(n)
      if (browsing ? lane === (selectedLane ?? marked.get(step)) : i === step)
        button.setAttribute('aria-current', 'step')
      const meta = node('span', 'turn-meta')
      const at = lane?.metres ?? guide.starts[i]
      const elapsed = Math.round(guide.times[0] - (lane?.minutes ?? guide.times[i]))
      const fromStart = browsing ? metres.format(at) + ' m' : distance(at)
      const length = at === 0 ? 'Start' : fromStart + (elapsed > 0 ? ' · ' + duration(elapsed) : '')
      const between = lane && !lane.atTurn
      const name = browsing ? 'Diagram ' + (n + 1) : 'Step ' + (i + 1)
      meta.append(node('b', '', name), node('span', '', length))
      const text = node('span', 'turn-body')
      text.append(meta)
      if (between) {
        button.classList.add('lane-item')
        text.append(node('strong', '', entry.street || 'After step ' + (i + 1)))
      } else {
        text.append(node('strong', '', entry.text))
        const signs = shields(entry, true)
        if (signs) text.append(signs)
        button.append(symbol(entry) ?? node('span', 'turn-symbol', String(i + 1)))
      }
      if (lane) {
        text.append(diagram(lane.lanes), node('span', 'lane-numbers', preferred(lane.lanes)))
      }
      button.append(text)
      results.append(button)
    }
    if (!matches.length)
      results.append(
        node(
          'p',
          '',
          tab !== 'all' ? 'Try All steps or change the search.' : 'Try another road, place or exit.',
        ),
      )
    results.scrollTop = 0
  }
  function filter(only) {
    tab = only
    for (const id of tabs) $(id).setAttribute('aria-pressed', String(tab === id))
    $('hint').textContent =
      tab === 'lanes'
        ? 'From the left, green lanes are preferred. Outlined lanes also fit. Check road signs. Distances from stage start.'
        : hint
    matches = search(input.value, tab === 'junctions')
    if (tab === 'lanes') {
      const visible = new Set(matches)
      matches = lanes.filter((lane) => visible.has(lane.step)).map((lane) => lane.order)
    }
    page()
  }
  const show = (only) => {
    start = 0
    filter(only)
  }
  for (const id of tabs) $(id).onclick = () => show(id)
  input.oninput = () => show(tab)
  $('prev').onclick = () => {
    start -= size
    page()
  }
  $('more').onclick = () => {
    start += size
    page()
  }
  $('close').onclick = () => dialog.close()
  results.onclick = (event) => {
    const button = event.target.closest('.turn-item')
    if (!button || !dialog.open || signal.aborted) return
    dialog.close()
    const n = Number(button.value)
    if (tab === 'lanes') choose(lanes[n].step, lanes[n])
    else choose(n)
  }
  const close = () => dialog.close()
  signal.addEventListener('abort', close, { once: true })
  dialog.onclose = () => {
    signal.removeEventListener('abort', close)
    dialog.onclose = null
    input.oninput = results.onclick = null
    $('hint').textContent = hint
    $('lanes').hidden = true
    for (const id of [...tabs, 'prev', 'more', 'close']) $(id).onclick = null
    results.replaceChildren()
    $('count').textContent = $('name').textContent = input.value = ''
  }
  filter(tab)
  dialog.showModal()
  const selected = results.querySelector('[aria-current]')
  if (selected) results.scrollTop = selected.offsetTop - results.clientHeight / 3
}
