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
export function turnList({ steps, guide, step, title, distance, choose, signal }) {
  const dialog = $('list')
  if (dialog.open || signal.aborted) return
  const search = turnSearch(steps)
  const input = $('query')
  const size = 20
  let junctions = false,
    start = Math.floor(step / size) * size,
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
    for (const i of matches.slice(start, start + size)) {
      const entry = steps[i]
      const button = node('button', 'turn-item')
      button.value = String(i)
      if (i === step) button.setAttribute('aria-current', 'step')
      const meta = node('span', 'turn-meta')
      const at = guide.starts[i]
      const elapsed = Math.round(guide.times[0] - guide.times[i])
      const length = i === 0 ? 'Start' : distance(at) + (elapsed > 0 ? ' · ' + elapsed + ' min' : '')
      meta.append(node('b', '', 'Step ' + (i + 1)), node('span', '', length))
      const text = node('span', 'turn-body')
      text.append(meta, node('strong', '', entry.text))
      const signs = shields(entry, true)
      if (signs) text.append(signs)
      button.append(symbol(entry) ?? node('span', 'turn-symbol', String(i + 1)), text)
      results.append(button)
    }
    if (!matches.length)
      results.append(
        node('p', '', junctions ? 'Try All steps or change the search.' : 'Try another road, place or exit.'),
      )
    results.scrollTop = 0
  }
  function filter(only) {
    junctions = only
    $('junctions').setAttribute('aria-pressed', String(only))
    $('all').setAttribute('aria-pressed', String(!only))
    matches = search(input.value, only)
    page()
  }
  const show = (only) => {
    start = 0
    filter(only)
  }
  $('all').onclick = () => show(false)
  $('junctions').onclick = () => show(true)
  input.oninput = () => show(junctions)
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
    choose(Number(button.value))
  }
  const close = () => dialog.close()
  signal.addEventListener('abort', close, { once: true })
  dialog.onclose = () => {
    signal.removeEventListener('abort', close)
    dialog.onclose = null
    input.oninput = results.onclick = null
    for (const id of ['all', 'junctions', 'prev', 'more', 'close']) $(id).onclick = null
    results.replaceChildren()
    $('count').textContent = $('name').textContent = input.value = ''
  }
  filter(false)
  dialog.showModal()
  const selected = results.querySelector('[aria-current]')
  if (selected) results.scrollTop = selected.offsetTop - results.clientHeight / 3
}
