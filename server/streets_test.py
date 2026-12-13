import unittest

from streets import house, street, anchor, clean


class StreetTest(unittest.TestCase):
    def test_roads(self):
        self.assertEqual(street({'highway': 'residential', 'name': 'Mill Road'}), 'Mill Road')
        for attr in [{'highway': 'proposed'}, {'area': 'yes'}, {'access': 'private'},
                     {'highway': 'construction'}, {'highway': 'motorway'}, {'access': 'no'}]:
            self.assertIsNone(street({'name': 'Mill Road', 'highway': 'road', **attr}))

    def test_only_numbered_addresses(self):
        data = {'addr:street': 'Bridge Lane', 'addr:housenumber': '23a', 'name': 'Ignored'}
        self.assertEqual(house(data), ('Bridge Lane', '23A'))
        for value in ['24-29', '1;2', 'Flat 4', 'A', '23A, 23B', '1234567', '3 4', '']:
            self.assertIsNone(house({**data, 'addr:housenumber': value}))
        self.assertIsNone(house({'addr:housenumber': '3', 'addr:place': 'Island'}))
        self.assertIsNone(house({**data,'addr:street': ''}))

    def test_anchor(self):
        self.assertEqual(anchor(5150000,-12000,5150100,-11900), (5150050,-11950))
        self.assertIsNone(anchor(0,0,0,0))
        self.assertIsNone(clean('invalid\tstreet'))
        self.assertEqual(clean(' A   Street '), 'A Street')


if __name__ == '__main__':
    unittest.main()
