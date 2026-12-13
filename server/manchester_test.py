"""Check a synthetic service before using the full feed."""
import datetime as dt
import io
import unittest
import zipfile
from manchester import compile_feed, publication


class FeedTests(unittest.TestCase):
    def test_freshness(self):
        headers = "Last-Modified: Sun, 13 Dec 2026 22:00:12 GMT"
        now = int(dt.datetime(2026, 12, 13, 23, tzinfo=dt.timezone.utc).timestamp())
        self.assertEqual(publication(headers, now), now - 3588)
        for stamp, epoch in [("", now), (headers, now + 3*86400), (headers, now - 7200)]:
            with self.assertRaises(ValueError):
                publication(stamp, epoch)

    def test_overnight(self):
        files = {
            "agency": "agency_timezone\nEurope/London",
            "calendar": "service_id,monday,tuesday,wednesday,thursday,friday,saturday,sunday,start_date,end_date\n1,1,1,1,1,1,1,1,20260101,20261231",
            "calendar_dates": "service_id,date,exception_type\n1,20260328,2\n2,20260328,1",
            "routes": "route_id,route_type,route_short_name\nr,0,Yellow",
            "trips": "trip_id,route_id,service_id,shape_id,trip_headsign\na,r,1,x,Port\nb,r,2,x,Port",
            "stops": "stop_id,stop_name,stop_lat,stop_lon\nu,Park,53.5,-2\nv,Port,53.5,-2.01",
            "shapes": "shape_id,shape_pt_lat,shape_pt_lon,shape_pt_sequence,shape_dist_traveled\nx,53.5,-2,1,0\nx,53.501,-2.005,2,400\nx,53.5,-2.01,3,800",
            "stop_times": "trip_id,arrival_time,departure_time,stop_id,stop_sequence,pickup_type,drop_off_type,shape_dist_traveled\n" +
                "\n".join(f"{n},24:05:00,24:05:00,u,1,0,1,0\n{n},24:15:00,24:15:00,v,2,1,0,800" for n in "ab"),
        }
        with zipfile.ZipFile(io.BytesIO(), "w") as z:
            for k, text in files.items():
                z.writestr(k + ".txt", text + "\n")
            result = compile_feed(z, dt.date(2026, 3, 28))
        self.assertEqual(result["days"][1] - result["days"][0], 23 * 3600)
        self.assertEqual(len(result["runs"]), 1)
        path, mode, line, head, times, starts = result["runs"][0]
        self.assertEqual((mode, line, head), ("TRAM", "Yellow", "Port"))
        self.assertEqual(times, [0, 0, 600, 600])
        self.assertEqual(starts[0::2], [86700, 86700])
        self.assertEqual(sorted(value & 3 for value in starts[1::2]), [1, 2])
        self.assertEqual(result["paths"][path][1], [0, 1, 0, 1, 2, 2])
        self.assertIn("OpenStreetMap", result["attribution"])


if __name__ == "__main__":
    unittest.main()
