// Produce a dependency-free routing package with the exact adapter code and types.
import { execFileSync } from 'node:child_process'
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { strict as assert } from 'node:assert'
import { pathToFileURL } from 'node:url'
const { version, repository } = JSON.parse(readFileSync('package.json', 'utf8'))
const target = resolve('artifacts')
mkdirSync(target, { recursive: true })
const dir = mkdtempSync(join(tmpdir(), 'routing-kit-'))
try {
  const pkg = {
    name: '@forgesworn/routing-kit',
    version,
    type: 'module',
    license: 'MIT',
    sideEffects: false,
    repository,
    exports: { '.': { types: './routing.d.ts', default: './routing.js' } },
  }
  writeFileSync(join(dir, 'package.json'), JSON.stringify(pkg, null, 2) + '\n')
  copyFileSync('LICENSE', join(dir, 'LICENSE'))
  copyFileSync('node_modules/geohash-kit/LICENSE', join(dir, 'GEODESY-LICENSE'))
  writeFileSync(
    join(dir, 'README.md'),
    '# @forgesworn/routing-kit\n\nSee [engine support](https://github.com/forgesworn/rendezvous-kit#engine-support). Import the engines from @forgesworn/routing-kit when using this archive.\n',
  )
  mkdirSync(join(dir, 'engines'))
  for (const mod of [
    'routing',
    'guidance',
    'lanes',
    'validate',
    'speeds',
    'types',
    'geodesy',
    'geojson',
    'engines/polyline',
    'engines/timetable',
    ...['offline', 'cached', 'osrm', 'openrouteservice', 'graphhopper', 'valhalla'].map(
      (n) => 'engines/' + n,
    ),
  ]) {
    const root = ['geodesy', 'geojson'].includes(mod) ? 'node_modules/geohash-kit/dist/' : 'dist/'
    for (const ext of ['.js', '.d.ts']) {
      const file = mod + ext
      const content = readFileSync(root + file, 'utf8')
        .replace(/^\/\/# sourceMappingURL=.*$/gm, '')
        .replaceAll("'geohash-kit/geodesy'", "'../geodesy.js'")
      writeFileSync(join(dir, file), content)
    }
  }
  const api = await import(pathToFileURL(join(dir, 'routing.js')))
  assert.match(readFileSync(join(dir, 'routing.d.ts'), 'utf8'), /\bRouteSign\b/)
  assert.match(readFileSync(join(dir, 'routing.d.ts'), 'utf8'), /\bLaneJunction\b/)
  const trip = (shape) => ({
    summary: { time: 2, length: 0.002 },
    legs: [
      {
        shape,
        lane_guidance: [
          {
            geometry_index: 1,
            location: [0, 0.00001],
            lanes: [
              { indications: ['left'], valid: true, active: true, valid_indication: 'left' },
              { indications: ['straight'], valid: false, active: false },
            ],
          },
        ],
        maneuvers: [
          {
            type: 26,
            roundabout_exit_count: 2,
            instruction: 'Take the second exit.',
            length: 0.002,
            time: 2,
            sign: { exit_branch_elements: [{ text: 'A1' }] },
          },
        ],
      },
    ],
  })
  const router = new api.ValhallaEngine({
    baseUrl: 'http://localhost:8002',
    fetch: async (_, init) => {
      assert.equal(JSON.parse(init.body).alternates, 2)
      return Response.json({ trip: trip('??S??S'), alternates: [{ trip: trip('???SS?') }] })
    },
  })
  const routes = await router.computeRoutes({ lat: 0, lon: 0 }, { lat: 0.00001, lon: 0.00001 }, 'walk')
  assert.deepEqual(
    routes.map((route) => route.geometry.coordinates[1]),
    [
      [0, 0.00001],
      [0.00001, 0],
    ],
  )
  for (const route of routes) {
    assert.equal(route.legs[0].roundaboutExit, 2)
    assert.deepEqual(route.legs[0].sign.branches, ['A1'])
  }
  const drives = await router.computeRoutes({ lat: 0, lon: 0 }, { lat: 0.00001, lon: 0.00001 }, 'drive')
  assert.ok(api.isLaneGuidance(drives[0].laneGuidance, 3))
  assert.equal(drives[0].laneGuidance[0].lanes[0].selected, 'left')
  assert.equal(drives[1].laneGuidance, undefined)
  assert.equal(routes[0].laneGuidance, undefined)
  assert.equal(api.timetableQuery({ lat: 0, lon: 0 }, { lat: 1, lon: 1 }).read({}), null)
  const cues = new api.GuidanceCues('walk')
  assert.equal(cues.update({ state: 'following', step: 1, until: 20 }).prompt, 'near')
  const engine = new api.CachedEngine(new api.OfflineEngine())
  const { entries } = await engine.computeRouteMatrix([{ lat: 0, lon: 0 }], [{ lat: 0, lon: 0 }], 'walk')
  assert.equal(entries[0].durationMinutes, 0)
  console.log(
    execFileSync('npm', ['pack', '--silent', '--ignore-scripts', '--pack-destination', target], {
      cwd: dir,
      encoding: 'utf8',
    }).trim(),
  )
} finally {
  rmSync(dir, { recursive: true, force: true })
}
