// Content-address the complete local app. Never add live requests or group state.
import { readdirSync, readFileSync, writeFileSync } from 'node:fs'
import { createHash } from 'node:crypto'
const hash = createHash('sha256')
const files = readdirSync('docs', { recursive: true })
  .filter(
    (f) =>
      /\.(html|woff2|css|js|json|gz|png|wasm|svg|pbf)$/.test(f) &&
      !['offline.js', 'live.html', 'regenerate-scenarios.js'].includes(f),
  )
  .sort()
for (const f of files) hash.update(f).update(readFileSync('docs/' + f))
const template = readFileSync('scripts/worker.js', 'utf8')
const source = template
  .replace('/*FILES*/', JSON.stringify(files, null, 2))
  .replace('/*REV*/', hash.update(template).digest('hex').slice(0, 18))
if (process.argv.includes('--check')) {
  if (readFileSync('docs/offline.js', 'utf8') !== source) throw Error('Run node scripts/offline.mjs')
} else writeFileSync('docs/offline.js', source)
