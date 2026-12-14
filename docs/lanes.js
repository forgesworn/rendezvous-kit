// Arrow paths share a stem. An inactive branch of a preferred lane stays dim.
// Valhalla does not specify a side for a U-turn, so show a U without guessing.
const paths = {
  straight: 'M16 32V5M10 11l6-6 6 6',
  right: 'M16 32V19q0-6 6-6h7M24 8l5 5-5 5',
  'slight right': 'M16 32V20L28 6M20 6h8v8',
  'sharp right': 'M16 32V12q0-6 5-1l8 9M29 13v7h-7',
  uturn: 'M12 5v6a4 4 0 0 0 8 0V5M16 21v11',
}
const ns = 'http://www.w3.org/2000/svg'
function arrow({ directions, selected }) {
  const svg = document.createElementNS(ns, 'svg')
  svg.setAttribute('viewBox', '0 0 32 36')
  svg.setAttribute('aria-hidden', 'true')
  const arrows = selected ? [...directions.filter((d) => d !== selected), selected] : directions
  for (const d of arrows) {
    const path = document.createElementNS(ns, 'path')
    if (d.endsWith('left')) path.setAttribute('transform', 'translate(32 0) scale(-1 1)')
    path.setAttribute('d', paths[d.replace('left', 'right')])
    if (selected && selected !== d) path.setAttribute('opacity', '0.4')
    svg.append(path)
  }
  if (!directions.length) {
    const dash = document.createElementNS(ns, 'path')
    dash.setAttribute('d', 'M12 18h8')
    svg.append(dash)
  }
  return svg
}

/** Group the preferred lane numbers, counted from the left. */
export function preferred(lanes) {
  const numbers = []
  for (let i = 0; i < lanes.length; i++) {
    if (!lanes[i].active) continue
    const start = i + 1
    while (lanes[i + 1]?.active) i++
    numbers.push(start === i + 1 ? String(start) : start + '–' + (i + 1))
  }
  const value = numbers.join(', ')
  return (
    (lanes.filter((lane) => lane.active).length === 1 ? 'Lane ' : 'Lanes ') + value + ' of ' + lanes.length
  )
}

/** Preserve every lane, including those with no known direction. */
export function diagram(lanes) {
  const row = document.createElement('span')
  row.className = 'lane-row'
  row.setAttribute('role', 'img')
  const labels = []
  for (const [i, lane] of lanes.entries()) {
    const box = document.createElement('span')
    const { active, selected } = lane
    box.className = active ? 'lane-preferred' : selected ? 'lane-valid' : 'lane-other'
    box.append(arrow(lane))
    row.append(box)
    const choice = active ? 'preferred ' : selected ? 'also possible ' : 'outside route '
    labels.push('Lane ' + (i + 1) + ' ' + choice + (selected || lane.directions.join(' or ') || 'unmarked'))
  }
  row.setAttribute('aria-label', 'From left to right. ' + labels.join('. '))
  return row
}

/** Update just the distance on subsequent fixes for this approach. */
export function laneStrip() {
  const strip = document.getElementById('guide-lanes')
  let last, caption, expiry
  return function display(row, label, timestamp) {
    clearTimeout(expiry)
    // Live lane cues age out sooner than the general location status.
    // Manual previews have no timestamp and last until the selection changes.
    if (row && timestamp !== undefined) {
      const remaining = 5000 - Math.abs(Date.now() - timestamp)
      if (remaining > 0) expiry = setTimeout(display, remaining)
      else row = undefined
    }
    if (last !== row?.lanes) {
      last = row?.lanes
      strip.replaceChildren()
      if (!row) return
      const text = document.createElement('div')
      caption = document.createElement('small')
      const choice = document.createElement('strong')
      choice.textContent = preferred(row.lanes)
      text.append(caption, choice)
      strip.append(text, diagram(row.lanes))
    }
    if (row) caption.textContent = label
  }
}
