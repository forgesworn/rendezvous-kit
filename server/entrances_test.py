"""Check the offline join with synthetic objects. No map downloads or packages."""
import unittest
from types import SimpleNamespace as Item

from entrances import collect, pack, encode_outline


def node(number, lon=-0.1, **tags):
    return Item(id=number, location=Item(lat=51, lon=lon), tags=tags)


def way(number, *nodes, **tags):
    return Item(id=number, nodes=[Item(ref=i) for i in nodes], tags=tags)


def member(kind, role, ref):
    return Item(type=kind, role=role, ref=ref)


class Entrances(unittest.TestCase):
    def setUp(self):
        self.rows = [
            ['Museum', 'museum', 5100000, -10010, 'w100'],
            ['Gardens', 'garden', 5100000, -10010, 'r200'],
            ['Cafe', 'cafe', 5100000, -10010, 'n100'],
            ['No source', 'park', 5100000, -10010, None],
        ]

    def build(self, nodes, ways, relations=()):
        def read(kind, ids):
            for obj in {'n': nodes, 'w': ways, 'r': relations}[kind]:
                if obj.id in ids:
                    yield obj

        hits = collect(self.rows, read)
        return pack(self.rows, hits)

    def test_boundaries_use_the_overview_delta_format(self):
        self.assertEqual(encode_outline([[(51, -1), (47, 1)]], 51, -1), 'A?GF')
        self.assertIsNone(encode_outline([[(51, -1), (51, -1)]], 51, -1))
        self.assertIsNone(encode_outline([[(51, -1), (5100000, -1)]], 51, -1))

    def test_only_complete_outer_segments_with_entrances(self):
        rel = Item(id=200, tags={'name': 'Gardens'}, members=[
            member('w', 'outer', 90), member('w', 'inner', 91)])
        nodes = [node(1, -0.1001), node(2, -0.10008, entrance='main'), node(3, -0.1003)]
        ways = [way(90, 1, 2, 1), way(91, 2, 3), way(100, 2, 4, name='Museum')]
        def read(kind, ids):
            for obj in {'n': nodes, 'w': ways, 'r': [rel]}[kind]:
                if obj.id in ids:
                    yield obj
        outlines = {}
        hits = collect(self.rows, read, outlines)
        result = pack(self.rows, hits, outlines)
        self.assertEqual(result[1][5], 'A?G?F?')
        self.assertEqual(len(result[0]), 5)

    def test_only_tagged_doors_on_the_right_boundary(self):
        entries = [node(1, entrance='yes'), node(2, -0.1005, entrance='main'),
                   node(3, -0.1004, entrance='main')]
        result = self.build(entries, [way(100, 1, 2, 1, name='Museum'), way(101, 3, name='Museum')])
        self.assertEqual(result[0][4], [[5100000, -10050, 'main'], [5100000, -10000, 'entrance']])
        self.assertEqual(result[1:], [row[:4] for row in self.rows[1:]])
        self.assertEqual(self.build(entries, [way(100, 1, name='Other')])[0], self.rows[0][:4])

    def test_restricted_or_ambiguous(self):
        for tags in [{'access': 'private'}, {'foot': 'no'}, {'locked': 'yes'}, {'level': '1'},
                     {'entrance': 'emergency'}, {'entrance': 'service'}, {'entrance': 'exit'},
                     {'entrance': 'garage'}, {'barrier': 'wall'}, {'access:foot': 'private'},
                     {'exit_only': 'yes'}, {'disused': 'yes'}, {'construction': 'yes'}, {'door': 'no'},
                     {'entrance': 'yes', 'barrier': 'gate'}, {'locked:conditional': 'yes @ (sunset-sunrise)'}, {'entrance': 'no'}, {'access:conditional': 'no @ (Mo)'}]:
            with self.subTest(tags=tags):
                result = self.build([node(1, **{'entrance': 'yes', **tags})],
                                    [way(100, 1, name='Museum')])
                self.assertEqual(result[0], self.rows[0][:4])
        for attrs in [{'access': 'private'}, {'foot': 'no'}]:
            self.assertEqual(len(self.build([node(1, entrance='yes')],
                                             [way(100, 1, name='Museum', **attrs)])[0]), 4)

    def test_outer_boundary_and_explicit_entrance_roles_only(self):
        rel = Item(id=200, tags={'type': 'multipolygon', 'name': 'Gardens'}, members=[
            member('w', 'outer', 90), member('w', 'inner', 91), member('n', 'entrance', 3)])
        result = self.build([node(1, barrier='gate', foot='yes'), node(2, -0.1003, entrance='yes'),
                             node(3, -0.1002, entrance='main'), node(4, 1, entrance='main'),
                             node(5, barrier='gate')],
                            [way(90, 1, 4, 5), way(91, 2)], [rel])
        self.assertEqual(result[1][4], [[5100000, -10020, 'main'], [5100000, -10000, 'gate']])

    def test_door_on_original_pin_does_not_hide_an_ambiguous_main(self):
        entries = [node(1, -0.1001, entrance='main'), node(2, -0.1005, entrance='main')]
        result = self.build(entries, [way(100, 1, 2, name='Museum')])
        self.assertEqual(result[0][4], [[5100000, -10050, 'entrance']])

    def test_same_coordinates_once_and_limited_choices(self):
        nodes = [node(i, -0.10 - i / 10000, entrance='yes') for i in range(12)]
        nodes.append(node(12, entrance='main'))
        result = self.build(nodes, [way(100, *range(13), name='Museum')])
        self.assertEqual(len(result[0][4]), 8)
        self.assertEqual(result[0][4][0], [5100000, -10000, 'main'])
        self.assertEqual(len({tuple(item[:2]) for item in result[0][4]}), 8)


if __name__ == '__main__':
    unittest.main()
