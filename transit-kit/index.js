// Timetable v1. Integer seconds throughout the search, epoch milliseconds at the API boundary.
const board = 120,
  interchange = 180,
  horizon = 4 * 3600
const whole = (n, a, b) => Number.isSafeInteger(n) && n >= a && n <= b
const check = (ok) => {
  if (!ok) throw new RangeError('Invalid regional timetable')
}
const point = ({ lat, lon }) => [lon, lat]
const distance = (a, b) =>
  Math.hypot((a.lat - b.lat) * 111200, ((a.lon - b.lon) * (a.scale + (b.scale ?? a.scale))) / 2)
const walk = (metres) => Math.ceil(metres / 54) * 60

// Start times have already been filtered to the search window and sorted.
function startFor(starts, threshold, reverse) {
  let lo = 0,
    hi = starts.length
  while (lo < hi) {
    const mid = (hi + lo) >>> 1
    if (starts[mid] < threshold + Number(reverse)) lo = mid + 1
    else hi = mid
  }
  return starts[reverse ? lo - 1 : lo] ?? (reverse ? -Infinity : Infinity)
}

function shapeBetween([flat, sequence], a, b) {
  const start = sequence[3 * a + 2],
    end = sequence[3 * b + 2]
  const line = []
  if (start < 0 || end <= start) return line
  let y = 0,
    x = 0
  for (let i = 0; i <= end; i++) {
    y += flat[2 * i]
    x += flat[2 * i + 1]
    if (i >= start) line.push([x / 1e5, y / 1e5])
  }
  return line
}

/** Index a single regional pack. Keep the supplied pack immutable for the lifetime of this index. */
export function createTimetable({ version, days, stops, paths, runs }, { footpaths } = {}) {
  check(
    version === 1 &&
      whole(days.length, 1, 30) &&
      whole(stops.length, 2, 60000) &&
      whole(paths.length, 1, 20000) &&
      whole(runs.length, 1, 120000),
  )
  days.forEach((d, i) => check(whole(d, 0, 1e11) && (!i || whole(d - days[i - 1], 82800, 90000))))
  const stations = stops.map(([y, x, name]) => {
    check(
      whole(y, -8000000, 8000000) &&
        whole(x, -18000000, 18000000) &&
        typeof name === 'string' &&
        name.length <= 240,
    )
    return { lat: y / 1e5, lon: x / 1e5, name, scale: 111200 * Math.cos((y * Math.PI) / 18e6), routes: [] }
  })
  const variants = paths.map(([flat, seq], p) => {
    check(
      flat.length % 2 === 0 && flat.length <= 100000 && seq.length % 3 === 0 && whole(seq.length, 6, 1536),
    )
    let y = 0,
      x = 0
    for (let i = 0; i < flat.length; i += 2)
      check(whole((y += flat[i]), -9000000, 9000000) && whole((x += flat[i + 1]), -18000000, 18000000))
    for (let i = 0; i < seq.length; i += 3) {
      check(
        whole(seq[i], 0, stations.length - 1) &&
          whole(seq[i + 1], 0, 3) &&
          whole(seq[i + 2], flat.length ? 0 : -1, flat.length / 2 - 1) &&
          (!i || seq[i + 2] >= seq[i - 1]),
      )
      stations[seq[i]].routes.push(p)
    }
    return []
  })
  for (const r of runs) {
    const [path, mode, service, head, times, starts] = r
    check(
      whole(path, 0, paths.length - 1) &&
        ['TRAM', 'BUS'].includes(mode) &&
        [service, head].every((t) => typeof t === 'string' && t.length <= 240),
    )
    check(
      times.length === (paths[path][1].length / 3) * 2 &&
        times[0] === 0 &&
        starts.length >= 2 &&
        starts.length % 2 === 0,
    )
    for (let i = 0; i < times.length; i++) check(whole(times[i], times[i - 1] ?? 0, 172799))
    for (let i = 0; i < starts.length; i += 2)
      check(
        whole(starts[i], starts[i - 2] ?? 0, 172799 - times.at(-1)) &&
          whole(starts[i + 1], 1, 2 ** days.length - 1),
      )
    variants[path].push(r)
  }

  // Nearby transfer stops only. A transfer never chains across multiple footpaths.
  const grid = new Map()
  const key = (y, x) => y * 100000 + x
  stations.forEach(({ lat, lon }, i) => {
    const cell = key(Math.floor(lat * 500), Math.floor(lon * 100))
    if (!grid.has(cell)) grid.set(cell, [])
    grid.get(cell).push(i)
  })
  // A missing link in a supplied network is unreachable. Never assume that a
  // river, wall or closed path can be crossed at the straight-line speed.
  function links(pin, candidates, reverse, limit) {
    if (!footpaths) return candidates
    const matches = footpaths.routes(
      pin,
      candidates.map(([j]) => stations[j]),
      { reverse, limit, geometry: false },
    )
    const result = []
    for (const [i, link] of matches.entries()) {
      if (link) result.push([candidates[i][0], walk(link.metres)])
    }
    return result
  }
  function neighbours(i, reverse) {
    const stop = stations[i]
    const cache = reverse && footpaths ? 'incoming' : 'outgoing'
    if (stop[cache]) return stop[cache]
    const near = []
    const y = Math.floor(stop.lat * 500),
      x = Math.floor(stop.lon * 100)
    for (let a = y - 1; a <= y + 1; a++)
      for (let b = x - 1; b <= x + 1; b++) {
        for (const j of grid.get(key(a, b)) || []) {
          const gap = distance(stop, stations[j])
          if (gap <= 180) near.push([j, walk(gap)])
        }
      }
    return (stop[cache] = links(stop, near, reverse, 300))
  }
  function access(pin, reverse) {
    check(
      Number.isFinite(pin.lat) &&
        Math.abs(pin.lat) <= 80 &&
        Number.isFinite(pin.lon) &&
        Math.abs(pin.lon) <= 180,
    )
    const times = new Map()
    stations.forEach((s, i) => {
      if (Math.abs(s.lat - pin.lat) > 0.007) return
      const gap = distance(s, pin)
      if (gap <= 700) times.set(i, walk(gap))
    })
    return footpaths ? new Map(links(pin, [...times], reverse, 1100)) : times
  }

  // A group can ask about many destinations at the same time. Keep one
  // window of scheduled services in memory, independent of the locations.
  let window
  function services(first, last) {
    if (window?.first === first && window.last === last) return window.active
    const dates = days
      .map((day, i) => ({ day, bit: 1 << i }))
      .filter(({ day }) => day <= last && day + 172800 >= first)
    if (!dates.length) return
    const active = variants.map((patterns) => {
      const choices = []
      for (const run of patterns) {
        const offsets = run[4],
          times = run[5]
        const earliest = first - offsets[offsets.length - 1]
        let starts
        for (const { day, bit } of dates) {
          if (day + times[0] > last || day + times[times.length - 2] < earliest) continue
          for (let i = 0; i < times.length; i += 2) {
            const t = day + times[i]
            if (t > last) break
            if (t >= earliest && times[i + 1] & bit) {
              starts ??= []
              starts.push(t)
            }
          }
        }
        // A late-night run can overlap the next service day.
        if (starts) choices.push({ run, starts: starts.sort((a, b) => a - b) })
      }
      return choices
    })
    window = { first, last, active }
    return active
  }

  /** Search up to three rides. Supply exactly one epoch millisecond deadline or start. */
  function journeys(from, to, { leaveAt, arriveBy, geometry = true }) {
    const reverse = arriveBy !== undefined
    check(reverse === (leaveAt === undefined) && Number.isSafeInteger(arriveBy ?? leaveAt))
    const t = reverse ? Math.floor(arriveBy / 1000) : Math.ceil(leaveAt / 1000)
    const sign = reverse ? -1 : 1
    const limit = t + sign * horizon
    const before = access(from, false),
      after = access(to, true)
    if (!before.size || !after.size) return []
    const active = services(Math.min(t, limit), Math.max(t, limit))
    if (!active) return []
    const target = reverse ? before : after
    const better = (a, b) => (reverse ? a > b : a < b)
    const ready = new Array(stations.length)
    let pathsToScan = new Set()
    function mark(i, time, parent) {
      const old = ready[i]
      if (old && !better(time, old.time)) return
      ready[i] = { time, parent }
      for (const id of stations[i].routes) pathsToScan.add(id)
    }
    for (const [i, secs] of reverse ? after : before) mark(i, reverse ? t - secs : t + secs + board, null)
    // Keep a separate winner per sequence of services at the destination.
    // Faster rides sharing a stop must not erase useful alternatives.
    const choices = new Map()
    const order = (a, b) =>
      sign * (a.time - b.time) ||
      a.chain.length - b.chain.length ||
      a.arrival - a.departure - (b.arrival - b.departure)
    function consider(stop, ride) {
      const time = ride.time + sign * (target.get(stop) + (reverse ? board : 0))
      if (!better(time, limit)) return
      const chain = []
      for (let prev = ride; prev; prev = prev.parent) chain.push(prev)
      if (!reverse) chain.reverse()
      const start = chain[0]
      const origin = paths[start.run[0]][1][3 * start.a]
      const departure = start.base + start.run[4][2 * start.a + 1] - before.get(origin) - board
      const end = chain.at(-1)
      const last = paths[end.run[0]][1][3 * end.b]
      const finish = end.base + end.run[4][2 * end.b] + after.get(last)
      if (finish <= departure) return
      const key = JSON.stringify(chain.map(({ run }) => run.slice(1, 3)))
      const existing = choices.get(key)
      const candidate = { chain, time, departure, arrival: finish }
      if (!existing || order(candidate, existing) < 0) choices.set(key, candidate)
    }

    // Each round reads only the previous round's reachable stops. Within a
    // timing pattern no two departures overtake, so one boarding suffices.
    for (let round = 1; round <= 3 && pathsToScan.size; round++) {
      const reached = new Map()
      for (const id of pathsToScan) {
        const seq = paths[id][1],
          count = seq.length / 3
        for (const { run, starts } of active[id]) {
          const times = run[4]
          let base = reverse ? -Infinity : Infinity,
            index,
            parent
          for (let j = reverse ? count - 1 : 0; j >= 0 && j < count; j += sign) {
            const stop = seq[j * 3],
              flags = seq[j * 3 + 1]
            const label = ready[stop]
            if (index !== undefined && flags & (reverse ? 1 : 2)) {
              const time = base + times[2 * j + Number(reverse)]
              const improves = better(time, reached.get(stop)?.time ?? limit)
              if (better(time, limit) && (improves || target.has(stop))) {
                const ride = { run, time, base, parent, a: reverse ? j : index, b: reverse ? index : j }
                if (target.has(stop)) consider(stop, ride)
                if (improves) reached.set(stop, ride)
              }
            }
            if (!label || !(flags & (reverse ? 2 : 1))) continue
            const threshold = label.time - times[2 * j + Number(!reverse)]
            if (!better(threshold, base)) continue
            const candidate = startFor(starts, threshold, reverse)
            if (!better(candidate, base)) continue
            base = candidate
            index = j
            parent = label.parent
          }
        }
      }
      pathsToScan = new Set()
      for (const [stop, ride] of reached) {
        if (round < 3)
          for (const [j, secs] of neighbours(stop, reverse))
            mark(j, ride.time + sign * (secs + interchange), ride)
      }
    }

    const plans = []
    for (const { chain, departure, arrival } of [...choices.values()].sort(order)) {
      const legs = []
      let prev = { ...from, name: 'Start' },
        clock = departure,
        prevStop
      function approach(next, seconds) {
        if (!seconds) return
        let shape = geometry ? [point(prev), point(next)] : []
        let walkInfo
        if (footpaths && geometry) {
          const [route] = footpaths.routes(prev, [next], { limit: 1100 })
          if (!route || walk(route.metres) !== seconds) throw Error('Inconsistent walking link')
          shape = route.coordinates
          const { metres, steps, via, gaps } = route
          walkInfo = { metres, steps, via, gaps }
        }
        legs.push({
          mode: 'WALK',
          from: prev.name,
          to: next.name,
          departure: clock * 1000,
          arrival: (clock + seconds) * 1000,
          coordinates: shape,
          ...(walkInfo ? { walk: walkInfo } : {}),
        })
      }
      for (const [i, { run, base, a, b }] of chain.entries()) {
        const [id, mode, service, headsign, times] = run
        const path = paths[id],
          u = path[1][a * 3],
          v = path[1][b * 3]
        const first = stations[u],
          last = stations[v]
        const transfer =
          i && neighbours(reverse ? u : prevStop, reverse).find(([stop]) => stop === (reverse ? prevStop : u))
        approach(first, i ? transfer[1] : before.get(u))
        prevStop = v
        clock = base + times[b * 2]
        legs.push({
          mode,
          service,
          headsign,
          from: first.name,
          to: last.name,
          departure: (base + times[a * 2 + 1]) * 1000,
          arrival: clock * 1000,
          coordinates: geometry ? shapeBetween(path, a, b) : [],
        })
        prev = last
      }
      approach({ ...to, name: 'Destination' }, arrival - clock)
      plans.push({
        regional: true,
        ...(footpaths ? { mappedWalks: true } : {}),
        departure: departure * 1000,
        arrival: arrival * 1000,
        durationMinutes: (arrival - departure) / 60,
        requiredMinutes: ((reverse ? t : arrival) - departure) / 60,
        legs,
      })
      if (plans.length === 3) break
    }
    return plans
  }
  return { journeys }
}
