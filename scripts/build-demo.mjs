// Pages serves docs/ directly. Keep its ESM modules in sync with the compiled library.
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'

function emit(path, code) {
  if (process.argv.includes('--check')) {
    if (readFileSync(path, 'utf8') !== code) throw new Error(path + ' is stale. Run npm run build:demo.')
  } else {
    mkdirSync(dirname(path), { recursive: true })
    writeFileSync(path, code)
  }
}

// Resolve only the public entry points used here, then copy their local imports.
// This also avoids copying unrelated files left behind by previous builds.
const seen = new Set()
function visit(input, output, depth = '') {
  if (seen.has(output)) return
  seen.add(output)
  const code = readFileSync(input, 'utf8')
    .replace(/^\/\/# sourceMappingURL=.*$/gm, '')
    .replace(/from 'geohash-kit\/(core|coverage|geometry|geodesy)'/g, (_, name) => {
      visit('node_modules/geohash-kit/dist/' + name + '.js', 'docs/lib/geohash/' + name + '.js')
      return "from '" + (depth || './') + 'geohash/' + name + ".js'"
    })
  for (const [, path] of code.matchAll(/from ['"](\.\.?\/(?!geohash\/)[^'"]+\.js)['"]/g)) {
    const next = join(dirname(output), path)
    const nextDepth = '../'.repeat(next.split('/').length - 3)
    visit(join(dirname(input), path), next, nextDepth)
  }
  emit(output, code.trimEnd() + '\n')
}
visit('dist/index.js', 'docs/lib/index.js')
visit('node_modules/geohash-kit/dist/nostr.js', 'docs/lib/geohash/nostr.js')
emit('docs/lib/geohash/LICENSE', readFileSync('node_modules/geohash-kit/LICENSE', 'utf8'))
for (const module of ['encode', 'svg']) {
  visit('node_modules/@forgesworn/qr/dist/' + module + '.js', 'docs/lib/qr/' + module + '.js')
}
emit('docs/lib/qr/LICENSE', readFileSync('node_modules/@forgesworn/qr/LICENSE', 'utf8'))
emit('docs/lib/transit-kit.js', readFileSync('transit-kit/index.js', 'utf8'))
emit('docs/lib/itinerary-kit.js', readFileSync('itinerary-kit/index.js', 'utf8'))
emit('docs/lib/footpath-kit.js', readFileSync('footpath-kit/index.js', 'utf8'))
