//! The shared vectors in `../vectors.json`, which the WebAssembly build and
//! the planner also read.

use crate::json::{field, parse, Value};
use crate::{alerts_on, coverage, Source};
use forgesworn_map::track::Track;

/// Expand `{"$repeat": n, "item": x}` into n copies of x.
fn expand(value: &Value) -> Value {
    match value {
        Value::Obj(fields) => {
            if let (Some(n), Some(item)) = (value.get("$repeat").and_then(Value::num), value.get("item")) {
                return Value::Arr(vec![expand(item); n as usize]);
            }
            Value::Obj(fields.iter().map(|(k, v)| (k.clone(), expand(v))).collect())
        }
        Value::Arr(items) => Value::Arr(items.iter().map(expand).collect()),
        other => other.clone(),
    }
}

fn path(value: &Value) -> Vec<[f64; 2]> {
    value.arr().unwrap().iter().map(|p| [p.arr().unwrap()[0].num().unwrap(), p.arr().unwrap()[1].num().unwrap()]).collect()
}

#[test]
fn shared_vectors() {
    let file = parse(include_bytes!("../../vectors.json")).unwrap();
    let routes = file.get("routes").unwrap();
    let cases = file.get("cases").and_then(Value::arr).unwrap();
    assert!(cases.len() >= 40);
    for case in cases {
        let name = case.get("name").and_then(Value::str).unwrap();
        let source = Source::from_name(case.get("source").and_then(Value::str).unwrap()).unwrap();
        let now = case.get("now").and_then(Value::num).unwrap();
        let route = path(routes.get(case.get("route").and_then(Value::str).unwrap()).unwrap());
        let expect = case.get("expect").unwrap();
        let got = source.parse(&expand(case.get("snapshot").unwrap()), now);
        if let Some(error) = expect.get("error").and_then(Value::str) {
            assert_eq!(got.err(), Some(error), "{name}");
            continue;
        }
        let bulletin = got.unwrap_or_else(|e| panic!("{name}: {e}"));
        assert_eq!(bulletin.reports.len() as f64, expect.get("reports").and_then(Value::num).unwrap(), "{name}");
        assert_eq!(bulletin.expires, expect.get("expires").and_then(Value::num).unwrap(), "{name}");
        assert_eq!(bulletin.next_change, field(expect, "nextChange").and_then(Value::num), "{name}");
        let track = Track::new(&route).unwrap();
        let alerts = alerts_on(&track, &bulletin);
        let titles: Vec<&str> = alerts.iter().map(|a| bulletin.reports[a.report].title.as_str()).collect();
        if let Some(most) = expect.get("maxOffset").and_then(Value::num) {
            assert!(alerts.iter().all(|a| a.offset <= most), "{name}: {:?}", alerts.iter().map(|a| a.offset).collect::<Vec<_>>());
        }
        if let Some(near) = expect.get("atNear").map(|p| path(&Value::Arr(vec![p.clone()]))[0]) {
            for a in &alerts {
                assert!(crate::distance(a.at[0], a.at[1], near[0], near[1]) <= 6., "{name}: pin at {:?}", a.at);
            }
        }
        let wanted: Vec<&str> = expect.get("alerts").and_then(Value::arr).unwrap().iter().map(|t| t.str().unwrap()).collect();
        assert_eq!(titles, wanted, "{name}");
        let share = coverage(source, &route);
        match expect.get("coverage").unwrap() {
            Value::Num(n) => assert_eq!(share, *n, "{name}"),
            Value::Arr(range) => {
                let (low, high) = (range[0].num().unwrap(), range[1].num().unwrap());
                assert!(share >= low && share <= high, "{name}: {share}");
            }
            _ => panic!("{name}: coverage"),
        }
    }
}
