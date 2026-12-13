import unittest

from landmarks import aliases, category, enrich, segment


class Landmarks(unittest.TestCase):
    def test_labels(self):
        tags = {'name': 'Town Pier', 'alt_name': 'Pier; Town Pier; Pier',
                'official_name': 'Town Marine Pier', 'wikipedia': 'en:Town Palace Pier',
                'name:cy': 'Pier y Dref', 'old_name': 'Replaced', 'url': 'example'}
        self.assertEqual(set(aliases(tags, 'Town Pier')),
                         {'Pier', 'Town Marine Pier', 'Town Palace Pier', 'Pier y Dref'})
        for text in ('en:Category:Places', 'en:Town#Fragment', 'en:https://example.org',
                     'en:Unrelated Title', 'en:Other\nTown', 'en:Town\u202e', 'en:'+'Town'*40):
            self.assertEqual(aliases({'wikipedia': text}, 'Town Pier'), [])
        self.assertEqual(aliases({'alt_name': 'PIER; Pier; pier'}, 'Pier'), [])

    def test_bounds(self):
        self.assertEqual(category({'tourism': 'artwork'}), 'artwork')
        self.assertEqual(category({'historic': 'castle'}), 'castle')
        self.assertEqual(category({'tourism': 'artwork', 'artwork_type': 'statue'}), 'statue')
        for tags in ({'access': 'private'}, {'indoor': 'yes'}, {'foot': 'no'}, {'disused': 'yes'}):
            self.assertIsNone(category({'tourism': 'artwork', **tags}))
        self.assertIsNone(category({'tourism': 'information'}))
        self.assertEqual(segment([(5100000, -18000), (5100010, -18010)]), (5100005, -18005))
        self.assertIsNone(segment([(0, 0), (0, 0)]))

    def test_no_join_by_proximity(self):
        sources = [['Pier', 'attraction', 5100000, -18000, 'w42'],
                   ['Pier', 'attraction', 5100001, -18000, 'n42']]
        rows = [sources[0][:4] + [[[5100002, -18000, 'main']], 'encoded'], sources[1][:4]]
        extra = [['Sculpture', 'artwork', 5100000, -18001]]
        alt = {'w42': ['Town Pier']}
        joined = enrich(rows, sources, alt, extra + extra)
        self.assertEqual(joined, [rows[0] + [['Town Pier']], extra[0], rows[1]])
        self.assertEqual(enrich(joined, sources, alt, extra), joined)
        with self.assertRaises(ValueError):
            enrich(rows, sources[1:], alt, extra)


if __name__ == '__main__':
    unittest.main()
