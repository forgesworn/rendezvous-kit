// Synthetic itineraries calculated with the same offline engine as the custom planner.
import { OfflineEngine, intersectPolygonsAll } from './lib/index.js'
import { unwrapLongitude } from './lib/geohash/geodesy.js'
const locations = [
  [
    'taveuni',
    'Taveuni · Fiji',
    'Cross the date line on one island',
    'walk',
    30,
    [
      [-16.8, 179.989],
      [-16.8, -179.989],
      [-16.793, 179.997],
    ],
    [
      ['Meridian garden', -16.8, 180],
      ['Island café', -16.797, 179.996],
      ['Eastern terrace', -16.799, -179.995],
    ],
  ],
  [
    'innsbruck',
    'Innsbruck · Austria',
    'Cycle across the Inn valley',
    'cycle',
    30,
    [
      [47.269, 11.348],
      [47.278, 11.436],
      [47.252, 11.401],
    ],
    [
      ['River terrace', 47.269, 11.396],
      ['Old town square', 47.268, 11.391],
      ['Museum café', 47.266, 11.401],
    ],
  ],
  [
    'kyoto',
    'Kyoto · Japan',
    'Meet on either side of the Kamo River',
    'walk',
    35,
    [
      [35.01, 135.753],
      [35.004, 135.785],
      [35.022, 135.774],
    ],
    [
      ['Riverside tea', 35.009, 135.77],
      ['Bridge café', 35.012, 135.772],
      ['West garden', 35.01, 135.763],
    ],
  ],
  [
    'sydney',
    'Sydney · Australia',
    'See the limits of straight-line estimates across a harbour',
    'cycle',
    25,
    [
      [-33.844, 151.21],
      [-33.868, 151.186],
      [-33.873, 151.23],
    ],
    [
      ['Quay café', -33.861, 151.21],
      ['Park pavilion', -33.868, 151.215],
      ['Harbour terrace', -33.859, 151.203],
    ],
  ],
]
export async function internationalTrips() {
  const engine = new OfflineEngine()
  return Promise.all(
    locations.map(async ([id, name, description, mode, maxTimeMinutes, origins, places]) => {
      const participants = origins.map(([lat, lon], i) => ({ lat, lon, label: ['Alice', 'Bob', 'Carol'][i] }))
      const venues = places.map(([name, lat, lon]) => ({
        name,
        lat,
        lon,
        venueType: 'cafe',
        travelTimes: {},
      }))
      const matrix = await engine.computeRouteMatrix(participants, venues, mode)
      for (const { originIndex, destinationIndex, durationMinutes } of matrix.entries) {
        venues[destinationIndex].travelTimes[participants[originIndex].label] =
          Math.round(durationMinutes * 10) / 10
      }
      const isochrones = await Promise.all(
        participants.map(async (p) => {
          const { polygon } = await engine.computeIsochrone(p, mode, maxTimeMinutes)
          return localArea(polygon, participants[0].lon)
        }),
      )
      return {
        id,
        name,
        description: description + ' · Illustrative places and direct estimates',
        mode,
        maxTimeMinutes,
        participants,
        venues,
        venueTypes: ['cafe'],
        isochrones,
        intersection: intersectPolygonsAll(isochrones),
      }
    }),
  )
}

export function localArea(polygon, meridian) {
  return {
    type: 'Polygon',
    coordinates: polygon.coordinates.map((ring) =>
      ring.map(([lon, lat]) => [unwrapLongitude(lon, meridian), lat]),
    ),
  }
}
