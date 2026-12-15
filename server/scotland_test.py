import csv
import io
import json
import unittest
import zipfile
from pathlib import Path
from tempfile import TemporaryDirectory
import math
from scotland import snapshot, publish, encode, export_file, LIFETIME, grid_to_osgb36, grid_to_wgs84, parts_of, simplify, geometry, MAX_POINTS

NOW = 1797229907  # 2026-12-14T05:11:47Z
HOUR = 3600

CURRENT = ['Version', 'LocalReference', 'ActivityReference', 'PhaseNumber', 'Category', 'LicenceType',
           'IsExcavationRequired', 'IsPhaseTrafficSensitive', 'TrafficManagement', 'TrafficImpact',
           'ActivityStatus', 'ActivityRecordedDateTimeUTC', 'StartDateTimeUTC', 'EndDateTimeUTC',
           'EarliestStartDateTimeUTC', 'LatestPossibleEndDateTimeUTC', 'ActualStartDateTimeUTC',
           'LastUpdatedDateTimeUTC', 'PhaseDuration', 'RoadAuthorityName', 'WorksPromoterName',
           'RoadAuthorityNumber', 'WorksPromoterNumber', 'Location', 'Description', 'OnABusRoute',
           'PotentialBusServicesAffected', 'PotentialBusServicesAffectedCount',
           'PotentialBusDeparturesAffectedCount', 'UniqueStreetReferenceNumber', 'Street', 'Locality',
           'Town', 'County', 'Easting', 'Northing', 'Latitude', 'Longitude', 'GeometryCentroid',
           'GeometryFull']
COMPLETED = ['Version', 'LocalReference', 'ActivityReference', 'PhaseNumber', 'NoticeTypeName',
             'NoticeIssuedDateTimeUTC', 'ActualEndDateTimeUTC']


def stamp(seconds):
    from datetime import datetime, timezone
    return datetime.fromtimestamp(seconds, timezone.utc).strftime('%Y-%m-%dT%H:%M:%SZ')


def activity(ref, **fields):
    row = dict.fromkeys(CURRENT, '')
    row.update(Version='00', ActivityReference=ref, PhaseNumber='1', TrafficManagement='Road Closure',
               ActivityStatus='In Progress', StartDateTimeUTC=stamp(NOW - 2 * HOUR),
               EndDateTimeUTC=stamp(NOW + 6 * HOUR), LastUpdatedDateTimeUTC=stamp(NOW - 3 * HOUR),
               Street='Princes Street', Town='Edinburgh', Location='between Hanover Street and Frederick Street',
               Description='Private works detail, call 0131 496 0000', WorksPromoterName='Example Utility',
               Latitude='55.9521', Longitude='-3.1965', GeometryFull='LINESTRING (1 2, 3 4)')
    row.update(fields)
    return row


def completion(ref, kind='Works Closed', phase='1'):
    row = dict.fromkeys(COMPLETED, '')
    row.update(Version='00', ActivityReference=ref, PhaseNumber=phase, NoticeTypeName=kind,
               NoticeIssuedDateTimeUTC=stamp(NOW - HOUR), ActualEndDateTimeUTC=stamp(NOW - HOUR))
    return row


def table(columns, rows):
    out = io.StringIO()
    writer = csv.DictWriter(out, columns, lineterminator='\r\n')
    writer.writeheader()
    writer.writerows(rows)
    return '﻿' + out.getvalue()


def export(current, completed=(), extra=None):
    out = io.BytesIO()
    with zipfile.ZipFile(out, 'w', zipfile.ZIP_DEFLATED) as z:
        z.writestr('CurrentActivities.csv', table(CURRENT, current))
        z.writestr('CompletedActivities.csv', table(COMPLETED, completed))
        z.writestr('PotentialBusConflicts.csv', 'Version,LocalReference\r\n')
        for name, data in (extra or {}).items():
            z.writestr(name, data)
    return out.getvalue()


def source(data, age=4 * HOUR):
    return lambda: (data, NOW - age)


class Scotland(unittest.TestCase):
    def test_extract(self):
        rows = [
            activity('A-OPEN'),
            activity('A-LANE', TrafficManagement='Lane Closure', ActivityStatus='Proposed',
                     StartDateTimeUTC=stamp(NOW + 10 * HOUR), EndDateTimeUTC=stamp(NOW + 30 * HOUR),
                     Location='Contact works@example.org for access'),
            activity('A-DONE'),
            activity('A-CANCELLED', ActivityStatus='Proposed'),
            activity('A-ENDED', EndDateTimeUTC=stamp(NOW - 60)),
            activity('A-LATER', StartDateTimeUTC=stamp(NOW + 3 * 24 * HOUR), EndDateTimeUTC=stamp(NOW + 4 * 24 * HOUR)),
            activity('A-FOOTWAY', TrafficManagement='Works Entirely On The Footway'),
            activity('A-PHASE', PhaseNumber='2'),
            activity('DG001-DS/B/2018/004', StartDateTimeUTC=stamp(NOW - NOW % 86400 + 8 * HOUR),
                     EndDateTimeUTC=stamp(NOW - NOW % 86400)),
        ]
        completed = [completion('A-DONE'), completion('A-CANCELLED', 'Cancellation'),
                     completion('A-PHASE', phase='1')]
        data = snapshot(source(export(rows, completed)), NOW)
        self.assertEqual(data['version'], 1)
        self.assertEqual(data['asOf'], (NOW - 4 * HOUR) * 1000)
        self.assertEqual(data['lifetime'], LIFETIME * 1000)
        self.assertEqual(data['interval'], 'daily')
        self.assertIn('Scottish Road Works Register', data['credit'])
        self.assertIn('open-government-licence/version/3', data['licence'])
        ids = [r['id'] for r in data['reports']]
        # Completed and cancelled phases never appear; another phase of the
        # same activity still does.
        self.assertEqual(ids, ['A-OPEN/1', 'A-LANE/1', 'A-PHASE/2', 'DG001-DS/B/2018/004/1'])
        # An end date without a time means the end of that day.
        self.assertEqual(data['reports'][3]['end'], (NOW - NOW % 86400 + 86400 - 60) * 1000)
        first = data['reports'][0]
        self.assertEqual(first, dict(id='A-OPEN/1', lat=55.9521, lon=-3.1965, kind='closure',
                                     title='Princes Street, Edinburgh: road closed',
                                     detail='between Hanover Street and Frederick Street',
                                     status='active', start=(NOW - 2 * HOUR) * 1000, end=(NOW + 6 * HOUR) * 1000))
        lane = data['reports'][1]
        self.assertEqual((lane['kind'], lane['status'], lane['title']), ('works', 'planned', 'Princes Street, Edinburgh: lane closure'))
        self.assertNotIn('detail', lane)
        text = json.dumps(data).lower()
        for private in ['private', '0131', 'example', 'linestring', 'utility']:
            self.assertNotIn(private, text)

    def test_duplicates_keep_the_latest_update(self):
        rows = [activity('A-DUP', Street='New Road', LastUpdatedDateTimeUTC=stamp(NOW - HOUR)),
                activity('A-DUP', Street='Old Road'),
                activity('A-DUP', Street='Older Road', LastUpdatedDateTimeUTC=stamp(NOW - 9 * HOUR))]
        data = snapshot(source(export(rows)), NOW)
        self.assertEqual([r['title'] for r in data['reports']], ['New Road, Edinburgh: road closed'])

    def test_lengths_count_utf16_units_like_the_client(self):
        wide = '\U0001D504' * 45  # 45 characters, 90 UTF-16 units
        data = snapshot(source(export([activity('A-WIDE', Street=wide, Location=wide * 2)])), NOW)
        self.assertEqual(data['reports'][0]['title'], 'Unnamed road, Edinburgh: road closed')
        self.assertNotIn('detail', data['reports'][0])

    def test_only_the_publishers_export_file_is_followed(self):
        good = ('https://srwrexport.blob.core.windows.net/prod-disruptions-export/SRWRDisruptionsExport20261214.zip'
                '?se=2026-12-14T12%3A06%3A40Z&sp=r&sv=2026-10-06&sr=b&sig=a%2Bb%2Fc+d%3D')
        self.assertTrue(export_file(good))
        for bad in [good.replace('https:', 'http:'), good.replace('srwrexport.', 'evil.'),
                    good.replace('.net/', '.net.evil.org/'), good.replace('20261214', '2026121'),
                    good.replace('.zip', '.exe'), good.replace('srwrexport.blob', 'user@srwrexport.blob'),
                    good.replace('.windows.net', '.windows.net:8443'), good + '#x']:
            self.assertFalse(export_file(bad), bad)

    def test_the_newest_row_decides_even_when_it_no_longer_applies(self):
        older = activity('A-MOVED', LastUpdatedDateTimeUTC=stamp(NOW - 5 * HOUR))
        ended = activity('A-MOVED', EndDateTimeUTC=stamp(NOW - 60), LastUpdatedDateTimeUTC=stamp(NOW - HOUR))
        footway = activity('A-MOVED', TrafficManagement='Works Entirely On The Footway', LastUpdatedDateTimeUTC=stamp(NOW - HOUR))
        for rows in ([older, ended], [ended, older], [older, footway], [footway, older]):
            self.assertEqual(snapshot(source(export(rows)), NOW)['reports'], [])

    def test_unknown_status_is_left_out_and_recorded_is_planned(self):
        rows = [activity('A-ODD', ActivityStatus='Cancelled'), activity('A-REC', ActivityStatus='Recorded')]
        data = snapshot(source(export(rows)), NOW)
        self.assertEqual([(r['id'], r['status']) for r in data['reports']], [('A-REC/1', 'planned')])

    def test_contact_details_in_any_phone_format_are_dropped(self):
        for phone in ['+44 131 496 0000', '+441314960000', '0131 496 0000', '(0131) 4960000']:
            data = snapshot(source(export([activity('A-TEL', Location='call ' + phone, Street=phone)])), NOW)
            self.assertEqual(data['reports'][0]['title'], 'Unnamed road, Edinburgh: road closed', phone)
            self.assertNotIn('detail', data['reports'][0])

    def test_short_rows_are_skipped_not_fatal(self):
        good = export([activity(f'A-{i}') for i in range(40)])
        out = io.BytesIO()
        with zipfile.ZipFile(io.BytesIO(good)) as z, zipfile.ZipFile(out, 'w') as w:
            for name in z.namelist():
                data = z.read(name)
                w.writestr(name, data + b'00,123\r\n' if name.startswith('C') else data)
        self.assertEqual(len(snapshot(source(out.getvalue()), NOW)['reports']), 40)

    def test_grid_conversion_matches_the_ordnance_survey_worked_example(self):
        lat, lon = grid_to_osgb36(651409.903, 313177.270)
        self.assertAlmostEqual(math.degrees(lat), 52.657570306, places=7)
        self.assertAlmostEqual(math.degrees(lon), 1.717921583, places=7)

    def test_grid_conversion_agrees_with_the_registers_own_coordinates(self):
        # A centroid and the latitude and longitude the register gives for it.
        lat, lon = grid_to_wgs84(324030.41, 675913.02)
        self.assertLess(math.hypot((lat - 55.97018) * 111195, (lon + 3.21873) * 62300), 2)

    def test_every_wkt_kind_becomes_parts(self):
        self.assertEqual(parts_of('POINT (1 2)'), [[(1, 2)]])
        self.assertEqual(parts_of('MULTIPOINT ((1 2), (3 4))'), [[(1, 2)], [(3, 4)]])
        self.assertEqual(parts_of('MULTIPOINT (1 2, 3 4)'), [[(1, 2)], [(3, 4)]])
        self.assertEqual(parts_of('LINESTRING (1 2, 3 4.5)'), [[(1, 2), (3, 4.5)]])
        self.assertEqual(parts_of('MULTILINESTRING ((1 2, 3 4), (5 6, 7 8))'), [[(1, 2), (3, 4)], [(5, 6), (7, 8)]])
        self.assertEqual(parts_of('POLYGON ((0 0, 1 0, 1 1, 0 0), (0.2 0.2, 0.3 0.2, 0.2 0.2))'),
                         [[(0, 0), (1, 0), (1, 1), (0, 0)], [(0.2, 0.2), (0.3, 0.2), (0.2, 0.2)]])
        self.assertEqual(len(parts_of('MULTIPOLYGON (((0 0, 1 0, 0 0)), ((5 5, 6 5, 5 5)))')), 2)
        for bad in ['', 'CIRCLE (1 2)', 'POINT (1)', 'LINESTRING (1 2, x 4)', 'POINT (1 2 3)', 'LINESTRING EMPTY', 'POINT (1e5 2)']:
            self.assertEqual(parts_of(bad), [], bad)

    def test_simplifying_keeps_the_ends_and_the_shape(self):
        line = [(0, 0), (50, 0.5), (100, 0), (100, 100)]
        self.assertEqual(simplify(line, 2), [(0, 0), (100, 0), (100, 100)])
        self.assertEqual(simplify(line, 0.1), line)
        self.assertEqual(simplify([(0, 0), (1, 1)], 10), [(0, 0), (1, 1)])

    def test_geometry_is_bounded_and_converted(self):
        centre = (325600, 673950)
        point = grid_to_wgs84(*centre)
        shape = geometry('LINESTRING (325500 673940, 325600 673950, 325700 673960)', centre, point)
        self.assertEqual(len(shape), 1)
        self.assertTrue(all(55.9 < lat < 56 and -3.3 < lon < -3.1 for lat, lon in shape[0]))
        self.assertTrue(all(round(v, 5) == v for p in shape[0] for v in p))
        # A long winding line is simplified to at most MAX_POINTS.
        wiggle = ', '.join(f'{325000 + i} {673950 + (i % 7) * 0.5}' for i in range(0, 3000, 5))
        long = geometry(f'LINESTRING ({wiggle})', centre, point)
        self.assertLessEqual(sum(map(len, long)), MAX_POINTS)
        self.assertEqual(long[0][0], [round(v, 5) for v in grid_to_wgs84(325000, 673950)])
        # Too far from its centre, too many parts or unreadable: centre point only.
        self.assertIsNone(geometry('LINESTRING (325600 673950, 345600 673950)', centre, point))
        self.assertIsNone(geometry('MULTIPOINT (' + ', '.join(f'{325600 + i} 673950' for i in range(17)) + ')', centre, point))
        self.assertIsNone(geometry('LINESTRING (oops)', centre, point))
        # More than 8 m of simplification would be needed: centre point only.
        zigzag = ', '.join(f'{325000 + i * 20} {673950 + (i % 2) * 40}' for i in range(200))
        self.assertIsNone(geometry(f'LINESTRING ({zigzag})', centre, point))
        # Longer than 50 km in all, though within 10 km of its centre.
        laps = ', '.join(f'{325600 + (i % 2) * 9000} 673950' for i in range(6))  # 45 km
        self.assertIsNotNone(geometry(f'LINESTRING ({laps})', centre, point))
        laps = ', '.join(f'{325600 + (i % 2) * 9000} 673950' for i in range(7))  # 54 km
        self.assertIsNone(geometry(f'LINESTRING ({laps})', centre, point))

    def test_geometry_that_disagrees_with_the_register_is_left_out(self):
        point = grid_to_wgs84(325600, 673950)
        # A placeholder centroid and geometry far from the row's own point.
        self.assertIsNone(geometry('POINT (0 0)', (0, 0), point))
        # A consistent centroid and line, but in the wrong town.
        self.assertIsNone(geometry('LINESTRING (258400 666360, 258420 666370)', (258410, 666365), point))
        # Easting and northing swapped.
        self.assertIsNone(geometry('POINT (673950 325600)', (673950, 325600), point))
        # Off the grid, absurd or non-finite values never raise.
        for wkt, centroid in [('POINT (325600 99999999999)', (325600, 99999999999)), ('POINT (1' + '0' * 200 + ' 2)', (325600, 673950)),
                              ('POINT (325600 673950)', (float('inf'), 673950)), ('POINT (-5 673950)', (325600, 673950))]:
            self.assertIsNone(geometry(wkt, centroid, point), wkt[:40])

    def test_a_placeholder_geometry_never_reaches_the_snapshot(self):
        rows = [activity('A-ZERO', Latitude='55.95191', Longitude='-3.19940', GeometryCentroid='POINT (0 0)', GeometryFull='POINT (0 0)')]
        data = snapshot(source(export(rows)), NOW)
        self.assertEqual(len(data['reports']), 1)
        self.assertNotIn('geometry', data['reports'][0])

    def test_reports_carry_their_geometry_when_the_register_gives_one(self):
        lat, lon = grid_to_wgs84(325600, 673950)
        rows = [activity('A-LINE', Latitude=str(round(lat, 5)), Longitude=str(round(lon, 5)),
                         GeometryCentroid='POINT (325600 673950)', GeometryFull='LINESTRING (325500 673940, 325700 673960)'),
                activity('A-NONE', GeometryCentroid='', GeometryFull='')]
        reports = {r['id']: r for r in snapshot(source(export(rows)), NOW)['reports']}
        self.assertEqual(len(reports['A-LINE/1']['geometry'][0]), 2)
        self.assertNotIn('geometry', reports['A-NONE/1'])

    def test_geometry_gives_way_to_the_size_limit(self):
        import scotland
        # 100 long lines reaching 600 m, and 100 small outlines within 20 m of their point.
        long = [[55.95 + i / 1e4, -3.19] for i in range(64)]
        small = [[55.95 + i / 1e6, -3.19] for i in range(64)]
        data = {'version': 1, 'reports': [{'id': f'L{i}/1', 'lat': 55.95, 'lon': -3.19, 'geometry': [long]} for i in range(100)]
                + [{'id': f'S{i}/1', 'lat': 55.95, 'lon': -3.19, 'geometry': [small]} for i in range(100)]}
        size = lambda d: len(json.dumps(d, ensure_ascii=False, separators=(',', ':')).encode())
        full = size(data)
        one = len(json.dumps([small], separators=(',', ':'))) + len(',"geometry":')
        old = scotland.MAX_BYTES
        try:
            # Room for all but ten small outlines: exactly ten small ones go, no long ones.
            scotland.MAX_BYTES = full - 10 * one
            fitted = json.loads(encode(json.loads(json.dumps(data))))
            dropped = [r['id'] for r in fitted['reports'] if 'geometry' not in r]
            self.assertEqual(len(dropped), 10)
            self.assertTrue(all(d.startswith('S') for d in dropped))
            self.assertLessEqual(size(fitted), scotland.MAX_BYTES)
            scotland.MAX_BYTES = 100
            with self.assertRaises(ValueError):
                encode(json.loads(json.dumps(data)))
        finally:
            scotland.MAX_BYTES = old

    def test_empty_export(self):
        self.assertEqual(snapshot(source(export([])), NOW)['reports'], [])

    def test_damaged_rows_are_skipped_but_not_many(self):
        good = [activity(f'A-{i}') for i in range(60)]
        bad = [activity('A-BAD', Latitude='5'), activity('A-NAN', Longitude='nan'),
               activity('A-DATE', EndDateTimeUTC='soon')]
        data = snapshot(source(export(good + bad)), NOW)
        self.assertEqual(len(data['reports']), 60)
        with self.assertRaises(ValueError):
            snapshot(source(export(good[:10] + bad * 2)), NOW)

    def test_refused_exports(self):
        good = export([activity('A-OPEN')])
        cases = [
            source(good, LIFETIME + 60),          # stale: a day was missed
            source(good, -300),                   # from the future
            source(b'<!DOCTYPE html><html></html>'),
            source(b'PK\x03\x04broken'),
            source(export([activity('A-OPEN')], extra={'../escape.csv': 'x'})),
            source(good.replace(b'CurrentActivities.csv', b'CurrentActivitiez.csv')),
        ]
        header = table(CURRENT, [activity('A-OPEN')]).replace('Latitude', 'Lat')
        out = io.BytesIO()
        with zipfile.ZipFile(out, 'w') as z:
            z.writestr('CurrentActivities.csv', header)
            z.writestr('CompletedActivities.csv', table(COMPLETED, []))
        cases.append(source(out.getvalue()))
        for case in cases:
            with self.assertRaises(ValueError):
                snapshot(case, NOW)

    def test_failed_refresh_keeps_the_previous_file(self):
        with TemporaryDirectory() as temp:
            path = Path(temp) / 'scotland-v1.json'
            path.write_text('previous')
            with self.assertRaises(ValueError):
                publish(path, source(export([activity('A-OPEN')]), LIFETIME + 60), NOW)
            self.assertEqual(path.read_text(), 'previous')
            publish(path, source(export([activity('A-OPEN')])), NOW)
            self.assertIn('Scottish Road Works Register', path.read_text())
            self.assertEqual(list(Path(temp).iterdir()), [path])


if __name__ == '__main__':
    unittest.main()
