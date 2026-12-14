"""Check the destination import offline with synthetic OpenStreetMap records."""
import unittest
from types import SimpleNamespace as Item

from entrances import collect
from entrances_test import member, node, way
from venues_extra import category, combine, extend


class ExtraPlaces(unittest.TestCase):
    def test_categories_and_access(self):
        for key, value in [('amenity', 'marketplace'), ('leisure', 'stadium'),
                           ('tourism', 'gallery'), ('shop', 'mall')]:
            self.assertEqual(category({key: value}), value)
            for restrictions in [{'access': 'no'}, {'indoor': 'yes'}, {'access': 'private'},
                                 {'construction': 'yes'}, {'level': '2'}, {'foot': 'no'}]:
                self.assertIsNone(category({key: value, **restrictions}))
        self.assertIsNone(category({'shop': 'gallery'}))

    def test_keep_namesakes_but_skip_repeat_imports(self):
        prior = [['The Market', 'marketplace', 5100000, -10000]]
        extra = [['The Market', 'marketplace', 5150000, -10000],
                 ['THE MARKET', 'marketplace', 5100002, -10000],
                 ['Arts Hall', 'arts_centre', 5010000, -10000]]
        got = combine(prior, extra)
        self.assertEqual(got, [extra[2], prior[0], extra[0]])
        self.assertEqual(combine(got, extra), got)

    def test_mapped_sites_preserve_aliases_and_only_outer_doors(self):
        objects = {'r': [Item(id=1, tags={'name': 'Market'}, members=[
            member('w', 'outer', 1), member('w', 'inner', 2)])],
            'w': [way(1, 1, 2, 3, 1), way(2, 1, 4), way(3, 1, 2, 3, name='Hall'),
                  way(4, 1, 99, name='Missing'), way(5, 1, 2, name='Private', access='private')],
            'n': [node(1), node(2, -0.101), node(3, -0.102, entrance='main'),
                  node(4, -0.103, entrance='main')]}
        def join(rows, outlines, pins):
            def read(key, ids):
                return (obj for obj in objects[key] if obj.id in ids)
            return collect(rows, read, outlines, pins)
        rows = [['Market', 'marketplace', None, None, 'r1'],
                ['Hall', 'gallery', None, None, 'w3'],
                ['Missing', 'stadium', None, None, 'w4'],
                ['Private', 'stadium', None, None, 'w5'],
                ['Art', 'gallery', 5100000, -10000, 'n1']]
        market, hall, art = extend(rows, {'r1': ['Fair']}, join)
        self.assertEqual(market[4], [[5100000, -10200, 'main']])
        self.assertTrue(market[5])
        self.assertEqual(market[6], ['Fair'])
        self.assertEqual(hall[1], 'gallery')
        self.assertEqual(art, ['Art', 'gallery', 5100000, -10000])


if __name__ == '__main__':
    unittest.main()
