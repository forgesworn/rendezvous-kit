# Writes traffic-kit/vectors.json. Expectations are written by hand here, not
# taken from either implementation. Only offsets are computed.
#   python3 traffic-kit/vectors.py           rewrite vectors.json
#   python3 traffic-kit/vectors.py --check   fail if vectors.json is stale
import json, math, sys
from pathlib import Path
NOW = 1_800_000_000_000
MIN, HOUR = 60_000, 3_600_000
R = 6_371_000
def east(lat, lon, m): return [lat, round(lon + m / (R * math.radians(1) * math.cos(math.radians(lat))), 7)]
def north(lat, lon, m): return [round(lat + m / (R * math.radians(1)), 7), lon]

routes = {
  'cardiff': [[51.48, -3.18], [51.49, -3.18]],
  'edinburgh': [[55.9496, -3.2105], [55.9512, -3.2035], [55.9526, -3.1953], [55.9533, -3.1883]],
  'london-edinburgh': [[51.51, -0.13], [52.57, -0.24], [53.80, -1.10], [54.97, -1.61], [55.78, -2.00], [55.95, -3.19]],
  'carlisle-lockerbie': [[54.892, -2.932], [54.95, -2.98], [55.0, -3.06], [55.12, -3.35]],
}
WCREDIT = 'Traffic Wales © Crown copyright 2027'
SCREDIT = 'Contains Scottish Road Works Register data, 2027. Public sector information licensed under the Open Government Licence v3.0.'
def wr(title, at, kind='works', times=''):
  return {'lat': at[0], 'lon': at[1], 'kind': kind, 'title': title, 'times': times}
def wales(reports=None, **over):
  base = {'version': 1, 'asOf': NOW - MIN, 'credit': WCREDIT, 'source': 'https://traffic.wales/rss', 'reports': reports if reports is not None else [wr('A4161 Newport Road: lane closed', east(51.485, -3.18, 400))]}
  base.update(over); return base
def sr(title, at, start, end, kind='closure', status='active', **over):
  r = {'id': 'EX-' + title[:6].upper().replace(' ', '') + '/1', 'lat': at[0], 'lon': at[1], 'kind': kind, 'title': title, 'status': status, 'start': start, 'end': end}
  r.update(over); return r
def scotland(reports=None, **over):
  base = {'version': 1, 'asOf': NOW - 4 * HOUR, 'lifetime': 30 * HOUR, 'credit': SCREDIT, 'reports': reports if reports is not None else []}
  base.update(over); return base

# On Princes Street the line runs about 17 degrees north of east, so a point
# due north of it by h metres is h * cos(17 deg) metres from it.
mid = [55.9519, -3.1994]
k = math.cos(math.atan2(0.0014 * R * math.radians(1), 0.0082 * R * math.radians(1) * math.cos(math.radians(55.952))))
near60, far90 = north(*mid, 60 / k), north(*mid, 90 / k)

cases = []
def case(name, source, snapshot, expect, route='cardiff', now=NOW):
  cases.append({'name': name, 'source': source, 'now': now, 'route': route, 'snapshot': snapshot, 'expect': expect})
NOWALES = {'error': 'No current bulletin'}
NOSCOT = {'error': 'No current Scottish snapshot'}

# Wales: the whole snapshot is accepted or refused.
case('wales: a current snapshot is read and a report 400 m from the drive is matched', 'wales', wales(),
     {'reports': 1, 'expires': NOW - MIN + 20 * MIN, 'nextChange': None, 'alerts': ['A4161 Newport Road: lane closed'], 'coverage': 1})
case('wales: a report 600 m from the drive is not matched', 'wales', wales([wr('Far away', east(51.485, -3.18, 600))]),
     {'reports': 1, 'expires': NOW - MIN + 20 * MIN, 'nextChange': None, 'alerts': [], 'coverage': 1})
case('wales: reports are ordered by progress along the drive', 'wales',
     wales([wr('Second', east(51.488, -3.18, 100)), wr('First', east(51.482, -3.18, 100), 'event', '14/01/2027 10:00')]),
     {'reports': 2, 'expires': NOW - MIN + 20 * MIN, 'nextChange': None, 'alerts': ['First', 'Second'], 'coverage': 1})
case('wales: an empty feed can be genuine', 'wales', wales([]), {'reports': 0, 'expires': NOW - MIN + 20 * MIN, 'nextChange': None, 'alerts': [], 'coverage': 1})
case('wales: a snapshot one millisecond short of 20 minutes old is current', 'wales', wales(asOf=NOW - 20 * MIN + 1),
     {'reports': 1, 'expires': NOW + 1, 'nextChange': None, 'alerts': ['A4161 Newport Road: lane closed'], 'coverage': 1})
case('wales: a snapshot 20 minutes old has expired', 'wales', wales(asOf=NOW - 20 * MIN), NOWALES)
case('wales: a snapshot two minutes ahead of the clock is accepted', 'wales', wales(asOf=NOW + 2 * MIN),
     {'reports': 1, 'expires': NOW + 22 * MIN, 'nextChange': None, 'alerts': ['A4161 Newport Road: lane closed'], 'coverage': 1})
case('wales: a snapshot further ahead of the clock is refused', 'wales', wales(asOf=NOW + 2 * MIN + 1), NOWALES)
case('wales: a fractional asOf is refused', 'wales', wales(asOf=NOW - MIN + 0.5), NOWALES)
case('wales: an asOf as text is refused', 'wales', wales(asOf=str(NOW - MIN)), NOWALES)
case('wales: another version is refused', 'wales', wales(version=2), NOWALES)
case('wales: a credit without a four-digit year is refused', 'wales', wales(credit='Traffic Wales © Crown copyright 27'), NOWALES)
case('wales: another credit is refused', 'wales', wales(credit='Someone else 2027'), NOWALES)
case('wales: 1000 reports are accepted', 'wales', wales({'$repeat': 1000, 'item': wr('R', [52.5, -3.5])}),
     {'reports': 1000, 'expires': NOW - MIN + 20 * MIN, 'nextChange': None, 'alerts': [], 'coverage': 1})
case('wales: 1001 reports are refused', 'wales', wales({'$repeat': 1001, 'item': wr('R', [52.5, -3.5])}), NOWALES)
case('wales: one report outside the bounds refuses the snapshot', 'wales', wales([wr('North Sea', [54.5, -3.0])]), NOWALES)
case('wales: an unknown kind refuses the snapshot', 'wales', wales([wr('X', [52.5, -3.5], kind='closure')]), NOWALES)
case('wales: a blank title refuses the snapshot', 'wales', wales([wr('  　﻿', [52.5, -3.5])]), NOWALES)
case('wales: a title of 500 UTF-16 units is accepted', 'wales', wales([wr('\U0001D504' * 250, [52.5, -3.5])]),
     {'reports': 1, 'expires': NOW - MIN + 20 * MIN, 'nextChange': None, 'alerts': [], 'coverage': 1})
case('wales: a title of 501 UTF-16 units is refused', 'wales', wales([wr('a' + '\U0001D504' * 250, [52.5, -3.5])]), NOWALES)
case('wales: times longer than 40 units are refused', 'wales', wales([wr('X', [52.5, -3.5], times='x' * 41)]), NOWALES)
case('wales: reports that are not a list are refused', 'wales', wales({'first': wr('X', [52.5, -3.5])}), NOWALES)

# Scotland: a stale or damaged snapshot is refused; ended works drop out.
S = NOW - 4 * HOUR
active = sr('Princes Street, Edinburgh: road closed', near60, NOW - HOUR, NOW + 2 * HOUR, detail='between Hanover Street and Frederick Street')
planned = sr('Princes Street, Edinburgh: temporary lights', [55.9504, -3.2070], NOW + 3 * HOUR, NOW + 9 * HOUR, kind='works', status='planned')
case('scotland: works with only a centre point 60 m from the drive are matched and the next change is the earliest start or end', 'scotland', scotland([active, planned]),
     {'reports': 2, 'expires': S + 30 * HOUR, 'nextChange': NOW + 2 * HOUR, 'alerts': ['Princes Street, Edinburgh: temporary lights', 'Princes Street, Edinburgh: road closed'], 'coverage': 1}, 'edinburgh')
case('scotland: works with only a centre point 90 m from the drive are not matched', 'scotland', scotland([sr('Rose Street, Edinburgh: road closed', far90, NOW - HOUR, NOW + HOUR)]),
     {'reports': 1, 'expires': S + 30 * HOUR, 'nextChange': NOW + HOUR, 'alerts': [], 'coverage': 1}, 'edinburgh')
case('scotland: works that have ended drop out', 'scotland', scotland([sr('Ended', near60, NOW - 2 * HOUR, NOW - 1)]),
     {'reports': 0, 'expires': S + 30 * HOUR, 'nextChange': None, 'alerts': [], 'coverage': 1}, 'edinburgh')
case('scotland: works starting after the snapshot expires drop out', 'scotland', scotland([sr('Later', near60, S + 30 * HOUR + 1, S + 40 * HOUR)]),
     {'reports': 0, 'expires': S + 30 * HOUR, 'nextChange': None, 'alerts': [], 'coverage': 1}, 'edinburgh')
case('scotland: a missing detail is allowed', 'scotland', scotland([sr('Plain', near60, NOW - HOUR, NOW + HOUR, detail=None)]),
     {'reports': 1, 'expires': S + 30 * HOUR, 'nextChange': NOW + HOUR, 'alerts': ['Plain'], 'coverage': 1}, 'edinburgh')
case('scotland: a snapshot one millisecond short of 30 hours old is current', 'scotland', scotland(asOf=NOW - 30 * HOUR + 1),
     {'reports': 0, 'expires': NOW + 1, 'nextChange': None, 'alerts': [], 'coverage': 1}, 'edinburgh')
case('scotland: a snapshot 30 hours old is refused', 'scotland', scotland(asOf=NOW - 30 * HOUR), NOSCOT, 'edinburgh')
case('scotland: a snapshot more than two minutes ahead is refused', 'scotland', scotland(asOf=NOW + 2 * MIN + 1), NOSCOT, 'edinburgh')
case('scotland: another credit is refused', 'scotland', scotland(credit='Traffic Wales © Crown copyright 2027'), NOSCOT, 'edinburgh')
case('scotland: a credit over 300 units is refused', 'scotland', scotland(credit=SCREDIT + 'x' * (301 - len(SCREDIT))), NOSCOT, 'edinburgh')
case('scotland: works ending before they start refuse the snapshot', 'scotland', scotland([sr('Backwards', near60, NOW, NOW - 1)]), NOSCOT, 'edinburgh')
case('scotland: an unknown status refuses the snapshot', 'scotland', scotland([sr('Odd', near60, NOW, NOW + 1, status='cancelled')]), NOSCOT, 'edinburgh')
case('scotland: a title of 201 units refuses the snapshot', 'scotland', scotland([sr('x' * 201, near60, NOW, NOW + 1)]), NOSCOT, 'edinburgh')
case('scotland: a detail of 161 units refuses the snapshot', 'scotland', scotland([sr('Long', near60, NOW, NOW + 1, detail='x' * 161)]), NOSCOT, 'edinburgh')
case('scotland: a fractional start refuses the snapshot', 'scotland', scotland([sr('Frac', near60, NOW + 0.5, NOW + 1)]), NOSCOT, 'edinburgh')
case('scotland: a report south of the border bounds refuses the snapshot', 'scotland', scotland([sr('Carlisle', [54.4, -2.9], NOW, NOW + 1)]), NOSCOT, 'edinburgh')

# Scottish geometry: matched within 30 m of the works' own line or outline.
# Hanover Street meets the drive at its middle and runs about 1 km north, so
# its centre point is far from the drive but its line touches it.
hanover = [north(*mid, 10), north(*mid, 1000)]
hanover_centre = north(*mid, 505)
case('scotland: a long closure is matched where its line meets the drive, though its centre is 500 m away', 'scotland',
     scotland([sr('Hanover Street, Edinburgh: road closed', hanover_centre, NOW - HOUR, NOW + HOUR, geometry=[hanover])]),
     {'reports': 1, 'expires': S + 30 * HOUR, 'nextChange': NOW + HOUR, 'alerts': ['Hanover Street, Edinburgh: road closed'], 'coverage': 1}, 'edinburgh')
case('scotland: without its line, the same closure is too far from the drive', 'scotland',
     scotland([sr('Hanover Street, Edinburgh: road closed', hanover_centre, NOW - HOUR, NOW + HOUR)]),
     {'reports': 1, 'expires': S + 30 * HOUR, 'nextChange': NOW + HOUR, 'alerts': [], 'coverage': 1}, 'edinburgh')
parallel = [north(55.9514, -3.2023, 40 / k), north(55.9524, -3.1965, 40 / k)]
case('scotland: works whose own line runs 40 m from the drive are not matched, though their centre is within 75 m', 'scotland',
     scotland([sr('Rose Street, Edinburgh: lane closure', north(*mid, 40 / k), NOW - HOUR, NOW + HOUR, kind='works', geometry=[parallel])]),
     {'reports': 1, 'expires': S + 30 * HOUR, 'nextChange': NOW + HOUR, 'alerts': [], 'coverage': 1}, 'edinburgh')
for metres, matched in [(27, True), (33, False)]:
    line = [north(55.9514, -3.2023, metres / k), north(55.9524, -3.1965, metres / k)]
    case(f'scotland: works whose own line runs {metres} m from the drive are {"matched" if matched else "not matched"}', 'scotland',
         scotland([sr('Rose Street, Edinburgh: lane closure', north(*mid, metres / k), NOW - HOUR, NOW + HOUR, kind='works', geometry=[line])]),
         {'reports': 1, 'expires': S + 30 * HOUR, 'nextChange': NOW + HOUR, 'alerts': ['Rose Street, Edinburgh: lane closure'] if matched else [], 'coverage': 1}, 'edinburgh')
# Between points: each of these lines meets the drive only between points
# that are themselves 95 m or more away, so only sampling along them finds it.
# The crossings are off-centre, so sampling only each segment's midpoint
# would miss them.
crossing = [north(*mid, 100), north(*mid, -217)]
# maxOffset bounds the matched offset; atNear is where the pin must be, within 6 m.
case('scotland: a closed road crossing the drive is matched between its far-apart points', 'scotland',
     scotland([sr('Hanover Street, Edinburgh: road closed', north(*mid, 150), NOW - HOUR, NOW + HOUR, geometry=[crossing])]),
     {'reports': 1, 'expires': S + 30 * HOUR, 'nextChange': NOW + HOUR, 'alerts': ['Hanover Street, Edinburgh: road closed'], 'maxOffset': 6, 'atNear': mid, 'coverage': 1}, 'edinburgh')
case('scotland: works are matched when only their second part meets the drive', 'scotland',
     scotland([sr('Frederick Street, Edinburgh: road closed', north(*mid, 150), NOW - HOUR, NOW + HOUR, geometry=[[north(*mid, 500), north(*mid, 600)], crossing])]),
     {'reports': 1, 'expires': S + 30 * HOUR, 'nextChange': NOW + HOUR, 'alerts': ['Frederick Street, Edinburgh: road closed'], 'maxOffset': 6, 'atNear': mid, 'coverage': 1}, 'edinburgh')
case('scotland: works are not matched when none of their parts comes near the drive', 'scotland',
     scotland([sr('Frederick Street, Edinburgh: road closed', north(*mid, 150), NOW - HOUR, NOW + HOUR, geometry=[[north(*mid, 500), north(*mid, 600)], [north(*mid, -150), north(*mid, -140)]])]),
     {'reports': 1, 'expires': S + 30 * HOUR, 'nextChange': NOW + HOUR, 'alerts': [], 'coverage': 1}, 'edinburgh')
ring_ends = [[55.9514, -3.2023], [55.9524, -3.1965]]
ring = [north(*ring_ends[0], -217 / k), north(*ring_ends[1], -217 / k), north(*ring_ends[1], 100 / k), north(*ring_ends[0], 100 / k), north(*ring_ends[0], -217 / k)]
case('scotland: an outline the drive passes through is matched where the drive crosses its edge', 'scotland',
     scotland([sr('Princes Street Gardens, Edinburgh: works area', north(*mid, 150 / k), NOW - HOUR, NOW + HOUR, kind='works', geometry=[ring])]),
     {'reports': 1, 'expires': S + 30 * HOUR, 'nextChange': NOW + HOUR, 'alerts': ['Princes Street Gardens, Edinburgh: works area'], 'maxOffset': 6, 'coverage': 1}, 'edinburgh')
case('scotland: point works 20 m from the drive are matched', 'scotland',
     scotland([sr('Princes Street, Edinburgh: lane closure', north(*mid, 20 / k), NOW - HOUR, NOW + HOUR, kind='works', geometry=[[north(*mid, 20 / k)]])]),
     {'reports': 1, 'expires': S + 30 * HOUR, 'nextChange': NOW + HOUR, 'alerts': ['Princes Street, Edinburgh: lane closure'], 'coverage': 1}, 'edinburgh')
case('scotland: geometry of 128 points is accepted', 'scotland',
     scotland([sr('Many', near60, NOW - HOUR, NOW + HOUR, geometry=[[north(*mid, 200 + i) for i in range(128)]])]),
     {'reports': 1, 'expires': S + 30 * HOUR, 'nextChange': NOW + HOUR, 'alerts': [], 'coverage': 1}, 'edinburgh')
case('scotland: geometry of 129 points refuses the snapshot', 'scotland',
     scotland([sr('Too many', near60, NOW - HOUR, NOW + HOUR, geometry=[[north(*mid, 200 + i) for i in range(65)], [north(*mid, 400 + i) for i in range(64)]])]), NOSCOT, 'edinburgh')
case('scotland: geometry of 17 parts refuses the snapshot', 'scotland',
     scotland([sr('Parts', near60, NOW - HOUR, NOW + HOUR, geometry=[[north(*mid, 200 + i)] for i in range(17)])]), NOSCOT, 'edinburgh')
case('scotland: an empty geometry part refuses the snapshot', 'scotland',
     scotland([sr('Empty part', near60, NOW - HOUR, NOW + HOUR, geometry=[[]])]), NOSCOT, 'edinburgh')
case('scotland: a geometry point outside the bounds refuses the snapshot', 'scotland',
     scotland([sr('Far', near60, NOW - HOUR, NOW + HOUR, geometry=[[near60, [53.0, -3.2]]])]), NOSCOT, 'edinburgh')
case('scotland: a geometry point given as text refuses the snapshot', 'scotland',
     scotland([sr('Text', near60, NOW - HOUR, NOW + HOUR, geometry=[[[str(near60[0]), near60[1]]]])]), NOSCOT, 'edinburgh')

# Coverage: the share of the route each source reports on.
case('coverage: a Cardiff drive is wholly in Wales and outside Scotland', 'scotland', scotland(),
     {'reports': 0, 'expires': S + 30 * HOUR, 'nextChange': None, 'alerts': [], 'coverage': 0}, 'cardiff')
case('coverage: only the last stretch of London to Edinburgh is in Scotland', 'scotland', scotland(),
     {'reports': 0, 'expires': S + 30 * HOUR, 'nextChange': None, 'alerts': [], 'coverage': [0.05, 0.3]}, 'london-edinburgh')
case('coverage: London to Edinburgh is nowhere in Wales', 'wales', wales([]),
     {'reports': 0, 'expires': NOW - MIN + 20 * MIN, 'nextChange': None, 'alerts': [], 'coverage': 0}, 'london-edinburgh')
case('coverage: Carlisle to Lockerbie is partly in Scotland', 'scotland', scotland(),
     {'reports': 0, 'expires': S + 30 * HOUR, 'nextChange': None, 'alerts': [], 'coverage': [0.4, 0.8]}, 'carlisle-lockerbie')

out = {'version': 1, 'units': {'coordinates': '[lat, lon] WGS84 degrees', 'distance': 'metres', 'time': 'milliseconds since the Unix epoch'},
       'note': 'Shared by the Rust crate, the WebAssembly build and the planner. Expectations are written by hand, not produced by an implementation. A snapshot list written as {"$repeat": n, "item": x} stands for n copies of x. An expected coverage written as [low, high] is a range.',
       'routes': routes, 'cases': cases}
line = lambda v: json.dumps(v, ensure_ascii=False)
text = '{\n' + ''.join(f' {line(k)}: {line(out[k])},\n' for k in ('version', 'units', 'note'))
text += ' "routes": {\n' + ',\n'.join(f'  {line(k)}: {line(v)}' for k, v in routes.items()) + '\n },\n "cases": [\n' + ',\n'.join('  ' + json.dumps(c, ensure_ascii=False) for c in cases) + '\n ]\n}\n'
json.loads(text)
target = Path(__file__).with_name('vectors.json')
if '--check' in sys.argv:
    if target.read_text(encoding='utf-8') != text:
        sys.exit('traffic-kit/vectors.json is stale: run python3 traffic-kit/vectors.py')
else:
    target.write_text(text, encoding='utf-8')
print(len(cases), 'traffic vectors' + (' are current' if '--check' in sys.argv else ' written'))
