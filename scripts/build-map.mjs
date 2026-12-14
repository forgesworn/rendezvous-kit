import { build } from 'esbuild'
import { readFileSync, mkdirSync, writeFileSync } from 'node:fs'
const check = process.argv.includes('--check')
const root = 'docs/map/'
function write(file, data, dir = root) {
  if (check) {
    if (!Buffer.from(data).equals(readFileSync(dir + file))) throw Error(dir + file + ' is stale')
  } else {
    mkdirSync(dir, { recursive: true })
    writeFileSync(dir + file, data)
  }
}
// The planner reads Welsh snapshots through Traffic Kit.
for (const file of ['index.js', 'traffic.wasm', 'LICENSE']) write(file, readFileSync('traffic-kit/' + file), 'docs/traffic-kit/')
for (const file of [
  'index.js',
  'labels.js',
  'names.js',
  'corridor.js',
  'streets.js',
  'archive.js',
  'tiles.wasm',
  'LICENSE',
  'FLOCK-LICENSE',
])
  write(file, readFileSync('map-kit/' + file))
const pkg = await build({
  entryPoints: ['scripts/vector.js'],
  format: 'esm',
  minify: true,
  bundle: true,
  write: false,
  metafile: true,
})
write('vector.js', pkg.outputFiles[0].contents)
let notices = ''
for (const path of Object.keys(pkg.metafile.inputs)) {
  if (!path.startsWith('node_modules/')) continue
  const name = path.match(/^node_modules\/((?:@[^/]+\/)?[^/]+)/)[1]
  if (notices.includes('\n' + name + '\n')) continue
  const license =
    name === 'pmtiles'
      ? 'map-kit/PMTILES-LICENSE'
      : 'node_modules/' + name + (name === '@mapbox/vector-tile' ? '/LICENSE.txt' : '/LICENSE')
  notices += '\n' + name + '\n' + readFileSync(license, 'utf8') + '\n'
}
write('vector-LICENSE.txt', notices)
write(
  'maplibre.js',
  readFileSync('node_modules/maplibre-gl/dist/maplibre-gl.js', 'utf8')
    .replace(/\/\/# sourceMappingURL=.*$/gm, '')
    .trimEnd() + '\n',
)
write('maplibre-LICENSE.txt', readFileSync('node_modules/maplibre-gl/dist/LICENSE.txt'))
