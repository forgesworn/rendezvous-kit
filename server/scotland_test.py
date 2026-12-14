import csv
import io
import json
import unittest
import zipfile
from pathlib import Path
from tempfile import TemporaryDirectory
from scotland import snapshot, publish, export_file, LIFETIME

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
