// Encode mock Valhalla shapes in millionths of a degree.
export function encodeLine(points) {
  let lat = 0,
    lon = 0,
    line = ''
  function put(number) {
    let value = number < 0 ? ~(number << 1) : number << 1
    while (value >= 32) {
      line += String.fromCharCode((value & 31) + 95)
      value >>>= 5
    }
    line += String.fromCharCode(value + 63)
  }
  for (const point of points) {
    const x = Math.round(point.lon * 1e6),
      y = Math.round(point.lat * 1e6)
    put(y - lat)
    put(x - lon)
    lat = y
    lon = x
  }
  return line
}
