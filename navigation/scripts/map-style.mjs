// The street map's style, written once and generated for each host, so the web, Android and iOS draw the same
// map. The style is built here in code and never fetched: it names no host and no sprite. A host fills in what
// only it knows (the tile template, the glyph address, the text scale) before it sets the style.
//
//   node navigation/scripts/map-style.mjs           write web/style.js, MapStyle.kt and MapStyle.swift
//   node navigation/scripts/map-style.mjs --check   regenerate in memory, diff against the files, and check the styles
//
// Schema: Protomaps basemap v4 vector tiles (layers earth, water, landuse, buildings, roads, places), whose
// `roads.kind_detail` is the OSM highway value.
import assert from 'node:assert/strict'
import { readFileSync, writeFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { resolve } from 'node:path'

const here = fileURLToPath(new URL('..', import.meta.url))
export const outputs = {
  web: resolve(here, 'web/style.js'),
  kotlin: resolve(here, 'native/android/src/dev/forgesworn/navigation/app/MapStyle.kt'),
  swift: resolve(here, 'native/ios/Navigate/MapStyle.swift'),
}

/** Placeholders a host replaces in the serialised style: the text scale (a number, 1 to 1.5), the tile template and the glyph address. */
export const placeholders = { textScale: '@text', glyphs: '@glyphs' }

const palettes = {
  day: {
    land: '#EEF1EC', water: '#A9CCDB', park: '#D7E6CC', wood: '#CADCBE', building: '#E1E4E0', path: '#8C979F',
    minor: '#FFFFFF', minorCase: '#B4BCC3', cCase: '#9DA7AF', b: '#FFFFFF', bCase: '#7F8B95', a: '#FFFFFF', aCase: '#5E6B77',
    trunk: '#CDE4D3', trunkCase: '#2A6247', mway: '#C4D7EE', mwayCase: '#2D5B96', rail: '#A2ABB2',
    label: '#2B3741', place: '#13202A', halo: '#FFFFFF', placeHalo: '#FFFFFF',
    route: '#B05A00', routeCase: '#FFFFFF', alt: '#5F7790', travelled: '#8C9AA8', accent: '#0B5CAD', onAccent: '#FFFFFF', surface: '#FFFFFF', danger: '#B3261E',
    works: '#B05A00', event: '#B3261E',
  },
  night: {
    land: '#101B25', water: '#0B2C3C', park: '#14261E', wood: '#132A1F', building: '#1B2834', path: '#56656F',
    minor: '#2E3C49', minorCase: '#2E3C49', cCase: '#384756', b: '#44535F', bCase: '#44535F', a: '#5A6B7B', aCase: '#5A6B7B',
    trunk: '#1F4434', trunkCase: '#4F9A75', mway: '#20385C', mwayCase: '#5A88CC', rail: '#3A4752',
    label: '#C3CED8', place: '#EEF2F6', halo: '#101B25', placeHalo: '#101B25',
    route: '#FFB627', routeCase: '#101B25', alt: '#6F87A0', travelled: '#56687A', accent: '#6CB4FF', onAccent: '#04121F', surface: '#101B25', danger: '#FF8A80',
    works: '#FFB627', event: '#FF8A80',
  },
}

/** Marker shapes on a 24 grid, drawn by each host from these paths (nothing is fetched). */
export const markers = {
  works: { path: 'M12 3L22 20L2 20Z', kind: 'works' },
  incident: { path: 'M12 2L22 12L12 22L2 12Z', bar: 'M11 7h2v7h-2Z', dot: 'M11 16h2v2h-2Z', kind: 'event' },
}

const z = (...stops) => ['interpolate', ['exponential', 1.6], ['zoom'], ...stops]
const kd = (...v) => ['in', ['get', 'kind_detail'], ['literal', v]]
const text = (...stops) => z(...stops.map((x, i) => (i % 2 ? ['*', placeholders.textScale, x] : x)))
const link = ['case', ['==', ['get', 'is_link'], true], 0.7, 1]
const linked = (stops) => z(...stops.map((x, i) => (i % 2 ? ['*', x, link] : x)))

// Line widths in pixels by zoom: [zoom, width, ...].
const widths = {
  mway: [6, 1, 10, 2.5, 13, 5, 15, 9, 18, 26],
  trunk: [6, 0.8, 10, 2, 13, 4.5, 15, 8, 18, 24],
  a: [8, 0.6, 11, 1.5, 13, 3.5, 15, 7, 18, 22],
  b: [10, 0.8, 12, 1.5, 14, 4, 15, 6, 18, 18],
  c: [11, 0.6, 13, 1.5, 15, 5, 18, 16],
  minor: [13, 0.8, 14, 1.5, 15, 3.5, 18, 12],
  service: [14, 0.8, 15, 2, 18, 7],
}
// From zoom 12 a casing adds 2.5 to the fill's width.
const casingWidths = Object.fromEntries(Object.entries(widths).map(([k, v]) => [k, v.map((x, i) => (i % 2 && v[i - 1] >= 12 ? x + 2.5 : x))]))

export function style(theme) {
  const p = palettes[theme]
  const tunnel = ['case', ['==', ['get', 'is_tunnel'], true], 0.6, 1]
  const road = (id, filter, color, width, extra = {}, layout = {}) => ({
    id, type: 'line', source: 'street', 'source-layer': 'roads', filter,
    layout: { 'line-cap': 'round', 'line-join': 'round', ...layout },
    paint: { 'line-color': color, 'line-width': linked(width), ...extra },
  })
  const lines = [
    ['mway', kd('motorway', 'motorway_link'), 6, p.mway, p.mwayCase],
    ['trunk', kd('trunk', 'trunk_link'), 6, p.trunk, p.trunkCase],
    ['a', kd('primary', 'primary_link'), 8, p.a, p.aCase],
    ['b', kd('secondary', 'secondary_link'), 10, p.b, p.bCase],
    ['c', kd('tertiary', 'tertiary_link'), 11, p.minor, p.cCase],
    ['minor', kd('residential', 'unclassified', 'living_street', 'road'), 13, p.minor, p.minorCase],
    ['service', kd('service'), 14, p.minor, p.minorCase],
  ]
  // Casings draw under every fill, minor first; fills draw minor first, motorway last.
  const casings = lines.slice().reverse().map(([id, filter, from, , edge]) => ({ ...road(id + '-case', filter, edge, casingWidths[id], { 'line-opacity': tunnel }), minzoom: Math.max(12, from) }))
  const fills = lines.slice().reverse().map(([id, filter, from, fill]) => ({ ...road(id, filter, fill, widths[id], { 'line-opacity': tunnel }), minzoom: id === 'mway' || id === 'trunk' ? 12 : from }))
  // Below zoom 12 a motorway or trunk road is one line in its casing colour: the pale fill vanishes at overview scale.
  const overview = [
    { ...road('mway-overview', kd('motorway', 'motorway_link'), p.mwayCase, widths.mway.slice(0, 8)), minzoom: 6, maxzoom: 12 },
    { ...road('trunk-overview', kd('trunk', 'trunk_link'), p.trunkCase, widths.trunk.slice(0, 8)), minzoom: 6, maxzoom: 12 },
  ]
  const font = ['Noto Sans Regular']
  const route = (id, filter, color, width, paint = {}, layout = {}) => ({ id, type: 'line', source: 'routes', filter, layout: { 'line-cap': 'round', 'line-join': 'round', ...layout }, paint: { 'line-color': color, 'line-width': z(...width), ...paint } })
  const role = (...r) => ['in', ['get', 'role'], ['literal', r]]
  const marks = (id, type, filter, paint, layout = {}) => ({ id, type, source: 'marks', filter, layout, paint })
  const kind = (...k) => ['in', ['get', 'kind'], ['literal', k]]
  return {
    version: 8,
    name: 'Evenway ' + theme,
    glyphs: placeholders.glyphs,
    sources: {
      street: { type: 'vector', tiles: [], minzoom: 0, maxzoom: 15 },
      routes: { type: 'geojson', data: { type: 'FeatureCollection', features: [] } },
      marks: { type: 'geojson', data: { type: 'FeatureCollection', features: [] } },
    },
    layers: [
      { id: 'background', type: 'background', paint: { 'background-color': p.land } },
      { id: 'earth', type: 'fill', source: 'street', 'source-layer': 'earth', paint: { 'fill-color': p.land } },
      { id: 'park', type: 'fill', source: 'street', 'source-layer': 'landuse', filter: ['in', ['get', 'kind'], ['literal', ['park', 'grass', 'garden', 'recreation_ground', 'pitch', 'playground', 'golf_course', 'cemetery', 'nature_reserve', 'meadow']]], paint: { 'fill-color': p.park } },
      { id: 'wood', type: 'fill', source: 'street', 'source-layer': 'landuse', filter: ['in', ['get', 'kind'], ['literal', ['wood', 'forest']]], paint: { 'fill-color': p.wood } },
      { id: 'water', type: 'fill', source: 'street', 'source-layer': 'water', filter: ['==', ['geometry-type'], 'Polygon'], paint: { 'fill-color': p.water } },
      { id: 'river', type: 'line', source: 'street', 'source-layer': 'water', filter: ['==', ['geometry-type'], 'LineString'], paint: { 'line-color': p.water, 'line-width': z(10, 0.5, 15, 2, 18, 6) } },
      { id: 'building', type: 'fill', source: 'street', 'source-layer': 'buildings', minzoom: 14, paint: { 'fill-color': p.building } },
      { id: 'path', type: 'line', source: 'street', 'source-layer': 'roads', minzoom: 15, filter: ['==', ['get', 'kind'], 'path'], paint: { 'line-color': p.path, 'line-width': z(15, 0.8, 18, 2), 'line-dasharray': [2, 1.5] } },
      { id: 'rail', type: 'line', source: 'street', 'source-layer': 'roads', minzoom: 10, filter: ['==', ['get', 'kind'], 'rail'], paint: { 'line-color': p.rail, 'line-width': z(10, 0.6, 16, 1.6) } },
      ...overview, ...casings, ...fills,
      // Road names sit under the route's labels and above its line, so the street being driven stays named.
      route('route-alt-case', role('alt'), p.routeCase, [8, 7, 15, 11, 18, 16], { 'line-opacity': 0.85 }),
      route('route-alt', role('alt'), p.alt, [8, 3, 15, 7, 18, 12], { 'line-opacity': 0.85 }),
      route('route-case', role('main', 'done'), p.routeCase, [8, 8, 15, 16, 18, 24]),
      route('route-done', role('done'), p.travelled, [8, 4, 15, 10, 18, 16]),
      route('route', role('main'), p.route, [8, 4, 15, 10, 18, 16]),
      {
        id: 'road-name', type: 'symbol', source: 'street', 'source-layer': 'roads', minzoom: 13,
        filter: ['all', ['has', 'name'], ['any', ['in', ['get', 'kind'], ['literal', ['major_road', 'highway']]], ['all', ['>=', ['zoom'], 15], ['==', ['get', 'kind'], 'minor_road']]]],
        layout: { 'symbol-placement': 'line', 'text-field': ['get', 'name'], 'text-font': font, 'text-size': text(13, 12, 17, 16), 'text-letter-spacing': 0.02, 'symbol-spacing': 320, 'text-padding': 6, 'text-max-angle': 30 },
        paint: { 'text-color': p.label, 'text-halo-color': p.halo, 'text-halo-width': 2 },
      },
      {
        id: 'shield', type: 'symbol', source: 'street', 'source-layer': 'roads', minzoom: 8,
        filter: ['all', ['has', 'shield_text'], kd('motorway', 'trunk', 'primary', 'secondary')],
        layout: { 'symbol-placement': 'line', 'text-field': ['get', 'ref'], 'text-font': font, 'text-size': text(8, 12, 15, 14), 'symbol-spacing': 400, 'text-rotation-alignment': 'viewport', 'text-padding': 6 },
        paint: { 'text-color': ['match', ['get', 'kind_detail'], 'motorway', '#FFFFFF', 'trunk', '#FFD84A', p.place], 'text-halo-color': ['match', ['get', 'kind_detail'], 'motorway', p.mwayCase, 'trunk', p.trunkCase, p.halo], 'text-halo-width': 4 },
      },
      {
        id: 'place', type: 'symbol', source: 'street', 'source-layer': 'places',
        filter: ['any', kd('city', 'town'), ['all', ['>=', ['zoom'], 11], kd('village', 'suburb')], ['all', ['>=', ['zoom'], 14], kd('neighbourhood', 'hamlet')]],
        layout: { 'text-field': ['get', 'name'], 'text-font': font, 'text-size': ['*', placeholders.textScale, ['match', ['get', 'kind_detail'], 'city', 20, 'town', 17, 'suburb', 14, 13]], 'text-max-width': 8, 'text-padding': 6, 'symbol-sort-key': ['*', -1, ['coalesce', ['get', 'population_rank'], 0]] },
        paint: { 'text-color': p.place, 'text-halo-color': p.placeHalo, 'text-halo-width': 2.2 },
      },
      // The person's marks: start, destination, numbered stops, a report's pin, and the position.
      marks('start', 'circle', kind('start'), { 'circle-radius': 7, 'circle-color': p.surface, 'circle-stroke-color': p.accent, 'circle-stroke-width': 4 }),
      marks('end', 'circle', kind('end'), { 'circle-radius': 9, 'circle-color': p.route, 'circle-stroke-color': p.routeCase, 'circle-stroke-width': 3 }),
      marks('stop', 'circle', kind('stop'), { 'circle-radius': 13, 'circle-color': p.accent, 'circle-stroke-color': p.routeCase, 'circle-stroke-width': 3 }),
      marks('stop-number', 'symbol', kind('stop'), { 'text-color': p.onAccent }, { 'text-field': ['to-string', ['get', 'number']], 'text-font': font, 'text-size': ['*', placeholders.textScale, 14], 'text-allow-overlap': true, 'text-ignore-placement': true }),
      marks('alert', 'symbol', kind('works', 'event'), {}, { 'icon-image': ['get', 'icon'], 'icon-allow-overlap': true, 'icon-size': 1 }),
      marks('position-halo', 'circle', kind('position'), { 'circle-radius': 16, 'circle-color': ['case', ['==', ['get', 'away'], true], p.danger, p.accent], 'circle-opacity': 0.25 }),
      marks('position', 'circle', kind('position'), { 'circle-radius': 8, 'circle-color': ['case', ['==', ['get', 'away'], true], p.danger, p.accent], 'circle-stroke-color': p.surface, 'circle-stroke-width': 3 }),
    ],
  }
}

const json = (value) => JSON.stringify(value)
const header = 'Generated by navigation/scripts/map-style.mjs from one table. Do not edit: run the script.'

/** The text of each generated file. */
export function generate() {
  const day = json(style('day'))
  const night = json(style('night'))
  const kinds = json(markers)
  assert.ok(day.length < 60000 && night.length < 60000, 'a style must fit one Kotlin string constant')
  return {
    web:
      `// ${header}\nexport const placeholders = ${json(placeholders)}\nexport const markers = ${kinds}\nexport const styles = {\n  day: ${day},\n  night: ${night},\n}\n`,
    kotlin:
      `package dev.forgesworn.navigation.app\n\n// ${header}\n\n/** The street map's day and night styles, with [TEXT_SCALE] and [GLYPHS] to fill in, and its marker shapes. */\n` +
      `internal object MapStyle {\n    const val TEXT_SCALE = ${json(placeholders.textScale)}\n    const val GLYPHS = ${json(placeholders.glyphs)}\n    val MARKERS = """${kinds}"""\n    val DAY = """${day}"""\n    val NIGHT = """${night}"""\n}\n`,
    swift:
      `// ${header}\n\n/// The street map's day and night styles, with \`textScale\` and \`glyphs\` to fill in, and its marker shapes.\nenum MapStyle {\n    static let textScale = ${json(placeholders.textScale)}\n    static let glyphs = ${json(placeholders.glyphs)}\n    static let markers = #"""\n${kinds}\n"""#\n    static let day = #"""\n${day}\n"""#\n    static let night = #"""\n${night}\n"""#\n}\n`,
  }
}

if (process.argv[1] && fileURLToPath(import.meta.url) === resolve(process.argv[1])) {
  const files = generate()
  if (process.argv.includes('--check')) {
    for (const [host, text] of Object.entries(files)) {
      let found = null
      try {
        found = readFileSync(outputs[host], 'utf8')
      } catch {}
      assert.equal(found, text, outputs[host] + ' is not what map-style.mjs generates: run node navigation/scripts/map-style.mjs')
    }
    // The styles name no host: only placeholders stand where an address belongs. No sprite, no remote source kinds.
    for (const theme of ['day', 'night']) {
      const text = json(style(theme))
      assert.ok(!/https?:|mapbox:|maptiler:|pmtiles:|"sprite"/.test(text), theme + ' names an address, a sprite or a foreign source')
      const s = JSON.parse(text.replaceAll('"' + placeholders.textScale + '"', '1').replace(placeholders.glyphs, 'x/{fontstack}/{range}.pbf'))
      assert.deepEqual(Object.keys(s.sources), ['street', 'routes', 'marks'])
      assert.deepEqual(s.sources.street.tiles, [], 'the tile template is the host\'s to fill in')
      const ids = s.layers.map((l) => l.id)
      assert.equal(new Set(ids).size, ids.length, 'layer ids are unique')
      for (const l of s.layers) if (l.source) assert.ok(s.sources[l.source], l.id + ' names a source that exists')
    }
    console.log('Map style: web/style.js, MapStyle.kt and MapStyle.swift match the table; both styles name no address')
  } else {
    for (const [host, text] of Object.entries(files)) writeFileSync(outputs[host], text)
    console.log('Wrote ' + Object.values(outputs).map((f) => f.replace(here, 'navigation/')).join(', '))
  }
}
