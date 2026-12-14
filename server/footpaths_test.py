"""OSM import and a small route network shared with browser and library tests."""
import sys
import unittest
from pathlib import Path

from footpaths import Network, access, profile, blocked


def fixture():
    # A bridge connects two paths. Adjacent points at the south end are on opposite banks.
    net = Network()
    path = profile({'highway': 'footway', 'name': 'Quay'})
    net.way([(1, 5347700, -223000), (2, 5348000, -223000)], path)
    net.way([(2, 5348000, -223000), (3, 5348000, -222900)], profile({'highway':'steps', 'name':'Bridge'}))
    net.way([(3, 5348000, -222900), (4, 5347700, -222900)], path)
    net.way([(5,5347700,-222850),(6,5348000,-222850)], path)
    net.way([(7,5347700,-226000),(8,5347700,-226200)], profile({'highway':'footway','oneway:foot':'-1'}))
    net.way([(9,5347700,-229000),(10,5348000,-229000)], path)
    net.way([(11,5347800,-229100),(12,5347800,-228900)], path)
    return net.pack('Test network')


class ImportTests(unittest.TestCase):
    def test_public_paths(self):
        for kind in ['motorway', 'motorway_link', 'trunk', 'proposed', 'construction', 'raceway', 'cycleway']:
            self.assertIsNone(profile({'highway': kind}))
        for tags in [{'foot':'no'}, {'access':'private'}, {'foot:conditional':'no @ (22:00-07:00)'},
                     {'area':'yes'}, {'access':'customers'}, {'ford':'yes'}, {'sidewalk':'separate'}]:
            self.assertIsNone(profile({'highway':'residential', **tags}))
        self.assertTrue(access({'access':'private','foot':'yes'}))
        self.assertIsNotNone(profile({'highway':'cycleway','foot':'designated'}))
        self.assertIsNotNone(profile({'railway':'platform'}))
        self.assertTrue(blocked({'barrier':'wall'}))
        self.assertTrue(blocked({'barrier':'yes'}))
        self.assertTrue(blocked({'barrier':'gate','locked':'yes'}))
        self.assertFalse(blocked({'barrier':'bollard'}))
        self.assertFalse(blocked({'barrier':'gate','foot':'yes'}))

    def test_reproducible(self):
        self.assertEqual(fixture(), fixture())


if __name__ == '__main__':
    if sys.argv[1:] == ["-"]:
        sys.stdout.buffer.write(fixture())
    elif len(sys.argv) == 2:
        Path(sys.argv[1]).write_bytes(fixture())
    else:
        unittest.main()
