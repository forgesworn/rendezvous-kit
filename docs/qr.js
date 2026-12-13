import { encode } from './lib/qr/encode.js'
import { toSvg } from './lib/qr/svg.js'

// Only the local encoder is needed. Keep the output in an image context.
export function qrImage(text, title, ecc = 'M') {
  const img = new Image()
  img.alt = title
  const svg = toSvg(encode(text, { ecc }), { title })
  img.src = 'data:image/svg+xml,' + encodeURIComponent(svg)
  return img
}
