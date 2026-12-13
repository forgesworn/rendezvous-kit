// Verify every checked-in site asset, including the JS modules and fonts.
import { execFileSync } from 'node:child_process'
import { readFileSync } from 'node:fs'
import { setTimeout as delay } from 'node:timers/promises'
const { name } = JSON.parse(readFileSync('package.json'))
const base = process.env.SITE_URL || 'https://forgesworn.github.io/' + name + '/'
const files = execFileSync('git', ['ls-files', '-z', 'docs/'], { encoding: 'utf8' })
  .split('\0')
  .filter(Boolean)
if (!files.includes('docs/index.html')) throw Error('No Pages entry point')
let pending = files.slice()
for (const wait of [0, 5000, 15000, 30000, 60000, 90000]) {
  if (!pending.length) break
  await delay(wait)
  const failed = []
  const check = async () => {
    while (pending.length) {
      const file = pending.pop()
      const url = base + (file === 'docs/index.html' ? '' : file.slice(5))
      try {
        const res = await fetch(url, { signal: AbortSignal.timeout(15000) })
        if (!res.ok || !readFileSync(file).equals(Buffer.from(await res.arrayBuffer()))) failed.push(file)
      } catch {
        failed.push(file)
      }
    }
  }
  await Promise.all(Array.from({ length: 5 }, check))
  pending = failed
  console.log(base, files.length - pending.length, 'of', files.length, 'assets match')
}
if (pending.length) throw Error('Mismatched Pages assets ' + pending.join(', '))
