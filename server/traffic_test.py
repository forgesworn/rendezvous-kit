import unittest
from pathlib import Path
from tempfile import TemporaryDirectory
from traffic import snapshot, publish

NOW = 1797229907

def feed(kind, data=''):
    name = 'Roadworks' if kind == 'roadworks' else 'Incidents and Events'
    return f'<rss xmlns:georss="http://www.georss.org/georss"><channel><title>Traffic Wales RSS for {name}</title>{data}</channel></rss>'.encode()

ITEM = """<item><title>A1 : Northbound : Lane closed : Nights only :</title>
<description>Description: Private text, Start time: 14/12/2026 20:00 , End Date:  15/12/2026 6:00, Severity: Road closure, Source: Welsh Government</description>
<guid>private-id</guid><georss:point>51.5 -3.2</georss:point></item>"""

class Traffic(unittest.TestCase):
    def test_extract(self):
        calls = []
        def source(kind):
            calls.append(kind)
            return (feed(kind, ITEM), NOW - (50 if kind == 'roadworks' else 190))
        data = snapshot(source, NOW)
        self.assertEqual(set(calls), {'roadworks','incidents-events'})
        self.assertEqual(data['asOf'], (NOW - 190) * 1000)
        self.assertEqual(data['credit'], 'Traffic Wales © Crown copyright 2026')
        self.assertEqual([r['kind'] for r in data['reports']], ['event','works'])
        self.assertEqual(data['reports'][1], dict(lat=51.5,lon=-3.2,kind='works',
            title='A1 : Northbound : Lane closed : Nights only', times='14/12/2026 20:00 – 15/12/2026 06:00'))
        self.assertNotIn('private',str(data).lower())
        self.assertEqual(snapshot(lambda kind: (feed(kind), NOW), NOW)['reports'], [])
    def test_failed_refresh(self):
        with TemporaryDirectory() as temp:
            path = Path(temp)/'alerts.json'
            path.write_text('previous')
            for xml, stamp in [(b'<html/>',NOW),(feed('roadworks'),NOW),(feed('incidents-events'),NOW-1300),
                               (feed('incidents-events',ITEM.replace('51.5','5')),NOW),
                               (feed('incidents-events',ITEM.replace('A1','a@example.org')),NOW)]:
                with self.assertRaises(ValueError):
                    publish(path, lambda kind: (xml,stamp), NOW)
                self.assertEqual(path.read_text(),'previous')
            publish(path,lambda kind: (feed(kind), NOW),NOW)
            self.assertIn('Traffic Wales',path.read_text())
            self.assertEqual(list(Path(temp).iterdir()),[path])

if __name__ == '__main__':
    unittest.main()
