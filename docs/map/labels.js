// Screen coordinates, with y increasing downwards. Sizes include any desired halo or padding.
const positive = (n) => Number.isFinite(n) && n > 0

/** A centred rectangle. The angle is clockwise in radians. */
export function labelBox(x, y, width, height, angle = 0) {
  if (
    !Number.isFinite(x) ||
    !Number.isFinite(y) ||
    !positive(width) ||
    !positive(height) ||
    !Number.isFinite(angle)
  )
    throw RangeError('Invalid label bounds')
  const cos = Math.cos(angle),
    sin = Math.sin(angle)
  const dx = (Math.abs(cos) * width + Math.abs(sin) * height) / 2
  const dy = (Math.abs(sin) * width + Math.abs(cos) * height) / 2
  return { x, y, width, height, angle, cos, sin, dx, dy }
}

/** Fit upright text along the visible part of a straight segment. Null when it cannot fit. */
export function lineLabel(x1, y1, x2, y2, viewWidth, viewHeight, width, height) {
  if (!positive(width) || !positive(height) || !positive(viewWidth) || !positive(viewHeight)) return null
  const x = x2 - x1,
    y = y2 - y1
  const length = Math.hypot(x, y)
  if (!Number.isFinite(length) || length < width) return null
  const reverse = x < 0 || (x === 0 && y < 0)
  const box = labelBox(0, 0, width, height, reverse ? Math.atan2(-y, -x) : Math.atan2(y, x))
  if (2 * box.dx > viewWidth || 2 * box.dy > viewHeight) return null
  // Intersect the interval for the baseline with the viewport inset by the rotated box.
  let lo = width / (2 * length),
    hi = 1 - lo
  if (x) {
    const a = (box.dx - x1) / x,
      b = (viewWidth - box.dx - x1) / x
    lo = Math.max(lo, Math.min(a, b))
    hi = Math.min(hi, Math.max(a, b))
  } else if (x1 < box.dx || x1 > viewWidth - box.dx) return null
  if (y) {
    const a = (box.dy - y1) / y,
      b = (viewHeight - box.dy - y1) / y
    lo = Math.max(lo, Math.min(a, b))
    hi = Math.min(hi, Math.max(a, b))
  } else if (y1 < box.dy || y1 > viewHeight - box.dy) return null
  if (lo > hi) return null
  const t = (lo + hi) / 2
  box.x = x1 + x * t
  box.y = y1 + y * t
  return box
}

/** Test two oriented rectangles. A shared edge alone does not count as overlap. */
export function overlaps(a, b) {
  const x = b.x - a.x,
    y = b.y - a.y
  if (Math.abs(x) >= a.dx + b.dx || Math.abs(y) >= a.dy + b.dy) return false
  // Separating axes of the two rectangles, projecting each onto the other.
  const c = Math.abs(a.cos * b.cos + a.sin * b.sin)
  const s = Math.abs(a.sin * b.cos - a.cos * b.sin)
  return (
    2 * Math.abs(x * a.cos + y * a.sin) < a.width + c * b.width + s * b.height &&
    2 * Math.abs(y * a.cos - x * a.sin) < a.height + c * b.height + s * b.width &&
    2 * Math.abs(x * b.cos + y * b.sin) < b.width + c * a.width + s * a.height &&
    2 * Math.abs(y * b.cos - x * b.sin) < b.height + c * a.height + s * a.width
  )
}
