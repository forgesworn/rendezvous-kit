import unittest

from squares import category, combine


class AreaTest(unittest.TestCase):
    def test_explicit_areas_only(self):
        self.assertEqual(category({'place': 'square'}), 'square')
        tags = {'highway': 'pedestrian', 'area': 'yes'}
        self.assertEqual(category(tags), 'pedestrian_area')
        self.assertIsNone(category({'highway': 'pedestrian'}))
        for attrs in ({'access': 'private'}, {'foot': 'no'}, {'indoor': 'yes'},
                      {'access': 'customers'}, {'building': 'yes'}):
            self.assertIsNone(category({**tags, **attrs}))

    def test_add_once_leave_access_points_intact(self):
        venue = ['Gallery', 'museum', 5140000, 0, [[5140001, 1, 'main']]]
        square = ['Plaza', 'square', 5130000, 0]
        rows = combine([venue], [square, square])
        self.assertEqual(rows, [square, venue])
        self.assertEqual(combine(rows, [square]), rows)


if __name__ == '__main__':
    unittest.main()
