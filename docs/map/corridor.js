// XYZ in fractional tile units. Keep the two edges of the world in range.
function project(point, n) {
  if (!Array.isArray(point)) throw RangeError('Invalid route point')
  const [lat, lon] = point
  if (!Number.isFinite(lat) || !Number.isFinite(lon) || Math.abs(lat) > 90 || Math.abs(lon) > 180)
    throw RangeError('Invalid route point')
  const clip = (v) => Math.max(0, Math.min(n - Number.EPSILON * n, v * n))
  return [clip((lon + 180) / 360), clip((1 - Math.asinh(Math.tan(lat * (Math.PI / 180))) / Math.PI) / 2)]
}

/**
 * Tiles along a latitude-first polyline, crossing the shorter longitude arc.
 * Returns unique [x,y] pairs sorted by column then row, or null above limit.
 * Margin 1 includes adjacent tiles. No I/O, even for interpolated segments.
 */
export function routeTiles(path, zoom, margin = 1, limit = 256) {
  if (
    !Array.isArray(path) ||
    !path.length ||
    !Number.isInteger(zoom) ||
    zoom < 0 ||
    zoom > 24 ||
    (margin !== 0 && margin !== 1) ||
    !Number.isSafeInteger(limit) ||
    limit < 1
  )
    throw RangeError('Invalid route tile options')
  const n = 2 ** zoom,
    tiles = new Set()
  function add(x, y) {
    for (let i = x - margin; i <= x + margin; i++)
      for (let j = Math.max(0, y - margin); j <= Math.min(n - 1, y + margin); j++) {
        tiles.add(((i + n) % n) * n + j)
        if (tiles.size > limit) return false
      }
    return true
  }
  let [a, b] = project(path[0], n)
  if (!add(Math.floor(a), Math.floor(b))) return null
  for (let i = 1; i < path.length; i++) {
    const [u, v] = project(path[i], n)
    const shift = u - a > n / 2 ? -n : u - a < -n / 2 ? n : 0
    const dx = u + shift - a,
      dy = v - b
    let x = Math.floor(a),
      y = Math.floor(b)
    const endX = Math.floor(u) + shift,
      endY = Math.floor(v)
    const sx = Math.sign(endX - x),
      sy = Math.sign(endY - y)
    // Compare the distances to the next grid lines without division. At an
    // exact corner advance both axes. Never pass the final cell on either axis.
    while (x !== endX || y !== endY) {
      const tx = x === endX ? Infinity : Math.abs((x + (sx > 0 ? 1 : 0) - a) * dy)
      const ty = y === endY ? Infinity : Math.abs((y + (sy > 0 ? 1 : 0) - b) * dx)
      if (tx <= ty) x += sx
      if (ty <= tx) y += sy
      if (!add(x, y)) return null
    }
    a = u
    b = v
  }
  return Array.from(tiles)
    .sort((a, b) => a - b)
    .map((k) => [Math.floor(k / n), k % n])
}
