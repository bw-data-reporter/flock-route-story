#!/usr/bin/env python
"""Build data/routes.js (route geometry + camera matches) and data/cameras.js (background dots).

Usage (from the project root):
    python scripts/build_routes.py              # fetch real driving routes (internet required), then match cameras
    python scripts/build_routes.py --draft      # OFFLINE placeholder geometry only -- NOT for publication
    python scripts/build_routes.py --base-url http://localhost:5000   # your own OSRM server

Requires: pandas, numpy.  Routing uses the OSRM HTTP API (default: the public demo server, which is meant for
light use -- three requests is fine; do not point a high-traffic site at it).

Every matched camera is also written to verification/<route>_cameras.csv so each hit can be checked by hand.

Also writes data/explorer.js (agency, county and source details for every camera) for the interactive map at the end of the story.
"""
import argparse, json, math, sys, time, urllib.request, urllib.parse
from datetime import date
from pathlib import Path
import numpy as np
import pandas as pd

ROOT = Path(__file__).resolve().parent.parent
CSV = ROOT / "data" / "cameras_with_agencies_mi.csv"
BUFFERS = [25, 50, 100]          # meters; the middle value is the headline number
HEADLINE = 50
DISPLAY_TOLERANCE_M = 4          # Douglas-Peucker tolerance for the line drawn on the map (matching uses full geometry)
USER_AGENT = "DetroitNewsGraphics-FlockRouteStory/1.0 (build-time use, 3 requests)"

# ----------------------------------------------------------------------------------------------
# Hypothetical trips. Coordinates are approximate civic landmarks -- VERIFY / ADJUST before publishing.
# `draft` waypoints are only used with --draft and are rough sketches, not real road geometry.
# ----------------------------------------------------------------------------------------------

ROUTES = [
    dict(
        id="commute", from_name="Sterling Heights (near 13 Mile)", from_ll=(42.5210, -82.9939),
         to_name="Downtown Detroit", to_ll=(42.3318, -83.0467),
         draft=[(42.5803, -83.0302), (42.5300, -83.0450), (42.4750, -83.0640), (42.4000, -83.0700), (42.3318, -83.0467)]
         ),
    dict(
        id="airport", from_name="Novi (near Grand River)", from_ll=(42.4730, -83.4565),
        to_name="DTW Airport", to_ll=(42.2069, -83.3555),
        draft=[(42.5803, -83.0302), (42.5300, -83.0450), (42.4750, -83.0640), (42.4000, -83.0700), (42.3318, -83.0467)]
    )
    # dict(id="suburban", from_name="Novi (Civic Center area)", from_ll=(42.4817, -83.4755),
    #      to_name="St. Clair Shores (City Hall area)", to_ll=(42.4963, -82.8886),
    #      draft=[(42.4817, -83.4755), (42.4700, -83.3900), (42.4670, -83.3000), (42.4680, -83.2200), (42.4770, -83.1400),
    #             (42.4770, -83.0500), (42.4960, -82.9400), (42.4963, -82.8886)]),
    # dict(id="outstate", from_name="Downtown Detroit (Campus Martius)", from_ll=(42.3318, -83.0467),
    #      to_name="Traverse City (downtown)", to_ll=(44.7631, -85.6206),
    #      draft=[(42.3318, -83.0467), (42.4000, -83.1000), (42.5000, -83.1500), (42.6600, -83.2900), (42.7900, -83.5800),
    #             (43.0200, -83.7000), (43.2500, -83.7900), (43.6000, -83.9300), (44.2700, -84.2400), (44.6600, -84.7300),
    #             (44.7300, -85.1800), (44.7631, -85.6206)]),
]

# ----------------------------------------------------------------------------------------------
M_LAT = 110574.0
def m_lon(lat): return 111320.0 * math.cos(math.radians(lat))

def seg_lengths(lat, lon):
    mid = (lat[:-1] + lat[1:]) / 2
    dx = (lon[1:] - lon[:-1]) * 111320.0 * np.cos(np.radians(mid))
    dy = (lat[1:] - lat[:-1]) * M_LAT
    return np.hypot(dx, dy)

def douglas_peucker(pts_m, tol):
    n = len(pts_m)
    keep = np.zeros(n, bool); keep[0] = keep[-1] = True
    stack = [(0, n - 1)]
    while stack:
        a, b = stack.pop()
        if b <= a + 1: continue
        p, q = pts_m[a], pts_m[b]
        d = q - p; L = math.hypot(*d)
        seg = pts_m[a + 1:b]
        dist = np.hypot(*(seg - p).T) if L == 0 else np.abs(d[0] * (seg[:, 1] - p[1]) - d[1] * (seg[:, 0] - p[0])) / L
        i = int(np.argmax(dist))
        if dist[i] > tol:
            k = a + 1 + i; keep[k] = True; stack += [(a, k), (k, b)]
    return np.flatnonzero(keep)

def fetch_osrm(base, a, b):
    coords = f"{a[1]},{a[0]};{b[1]},{b[0]}"
    url = f"{base.rstrip('/')}/route/v1/driving/{coords}?overview=full&geometries=geojson&alternatives=false&steps=false"
    req = urllib.request.Request(url, headers={"User-Agent": USER_AGENT})
    with urllib.request.urlopen(req, timeout=60) as r:
        data = json.load(r)
    if data.get("code") != "Ok":
        raise RuntimeError(f"OSRM error for {coords}: {data.get('code')} {data.get('message', '')}")
    rt = data["routes"][0]
    ll = np.array([(c[1], c[0]) for c in rt["geometry"]["coordinates"]])   # (lat, lon)
    return ll, rt["distance"] / 1000.0, rt["duration"] / 60.0

def densify(wps, step_m=150):
    out = [wps[0]]
    for a, b in zip(wps[:-1], wps[1:]):
        L = math.hypot((b[1] - a[1]) * m_lon((a[0] + b[0]) / 2), (b[0] - a[0]) * M_LAT)
        k = max(1, int(L // step_m))
        for i in range(1, k + 1):
            t = i / k; out.append((a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t))
    return np.array(out)

def match(cams, ll):
    """Return DataFrame of cameras within max buffer of the route with distance (m) and position along route (km)."""
    lat, lon = ll[:, 0], ll[:, 1]
    sl = seg_lengths(lat, lon)
    cum = np.concatenate([[0], np.cumsum(sl)])
    pad = 0.0015
    box = cams[(cams.latitude.between(lat.min() - pad, lat.max() + pad)) & (cams.longitude.between(lon.min() - pad, lon.max() + pad))]
    cl, co = box.latitude.to_numpy(), box.longitude.to_numpy()
    best_d = np.full(len(box), np.inf); best_at = np.zeros(len(box))
    mid = (lat[:-1] + lat[1:]) / 2
    cosm = np.cos(np.radians(mid))
    CH = 400
    for s in range(0, len(sl), CH):
        e = min(s + CH, len(sl))
        ax, ay = lon[s:e], lat[s:e]
        c = cosm[s:e] * 111320.0
        # segment vector (m) and camera offsets from segment start (m)
        vx = (lon[s + 1:e + 1] - ax) * c; vy = (lat[s + 1:e + 1] - ay) * M_LAT
        wx = (co[:, None] - ax[None, :]) * c[None, :]; wy = (cl[:, None] - ay[None, :]) * M_LAT
        vv = vx * vx + vy * vy
        t = np.where(vv > 0, (wx * vx + wy * vy) / np.where(vv > 0, vv, 1), 0.0)
        t = np.clip(t, 0, 1)
        d = np.hypot(wx - t * vx, wy - t * vy)
        j = np.argmin(d, axis=1); dm = d[np.arange(len(box)), j]
        better = dm < best_d
        best_d = np.where(better, dm, best_d)
        best_at = np.where(better, cum[s + j] + t[np.arange(len(box)), j] * sl[s + j], best_at)
    box = box.assign(dist_m=best_d, at_km=best_at / 1000.0)
    hits = box[box.dist_m <= max(BUFFERS)].sort_values("at_km").reset_index(drop=True)
    return hits, cum[-1] / 1000.0

def stats(hits, total_km, duration_min):
    s = {}
    for b in BUFFERS: s[f"n{b}"] = int((hits.dist_m <= b).sum())
    h = hits[hits.dist_m <= HEADLINE]
    s["unique_locations"] = int(h.drop_duplicates(["latitude", "longitude"]).shape[0])
    s["agency_count"] = int(h.agency_name.nunique())
    ag = (h.groupby(["agency_name", "operated_by_name"]).size().reset_index(name="n").sort_values("n", ascending=False))
    s["agencies"] = [dict(n=r.agency_name, op=r.operated_by_name, count=int(r.n)) for r in ag.itertuples()]
    s["confirmed"] = int((h.source_tier == "a_confirmed").sum())
    pts = [0.0] + [float(x) for x in h.at_km] + [total_km]
    gaps = np.diff(pts); i = int(np.argmax(gaps))
    s["longest_gap_km"] = round(float(gaps[i]), 2); s["longest_gap_from_km"] = round(pts[i], 2); s["longest_gap_to_km"] = round(pts[i + 1], 2)
    s["per_10_miles"] = round(len(h) / (total_km / 1.609344) * 10, 2) if total_km else 0
    s["median_gap_km"] = round(float(np.median(np.diff(pts[1:-1]))), 2) if len(h) > 1 else None
    return s


# ----------------------------------------------------------------------------------------------
# Data for the interactive explorer map at the end of the story (data/explorer.js)
# ----------------------------------------------------------------------------------------------
# Michigan county FIPS (state 26) = 2n-1 for the n-th county alphabetically
MI_COUNTIES = ["Alcona","Alger","Allegan","Alpena","Antrim","Arenac","Baraga","Barry","Bay","Benzie","Berrien","Branch",
 "Calhoun","Cass","Charlevoix","Cheboygan","Chippewa","Clare","Clinton","Crawford","Delta","Dickinson","Eaton",
 "Emmet","Genesee","Gladwin","Gogebic","Grand Traverse","Gratiot","Hillsdale","Houghton","Huron","Ingham","Ionia",
 "Iosco","Iron","Isabella","Jackson","Kalamazoo","Kalkaska","Kent","Keweenaw","Lake","Lapeer","Leelanau","Lenawee",
 "Livingston","Luce","Mackinac","Macomb","Manistee","Marquette","Mason","Mecosta","Menominee","Midland","Missaukee",
 "Monroe","Montcalm","Montmorency","Muskegon","Newaygo","Oakland","Oceana","Ogemaw","Ontonagon","Osceola","Oscoda",
 "Otsego","Ottawa","Presque Isle","Roscommon","Saginaw","St. Clair","St. Joseph","Sanilac","Schoolcraft",
 "Shiawassee","Tuscola","Van Buren","Washtenaw","Wayne","Wexford"]
assert len(MI_COUNTIES) == 83
COUNTY_BY_FIPS = {26000 + 2 * i + 1: n for i, n in enumerate(MI_COUNTIES)}
ROLES = ["municipal", "sheriff", "tribal"]
TIERS = ["a_confirmed", "b_arcgis_or_leak", "c_osm_only"]

def write_explorer(df):
    assert set(df.source_tier) <= set(TIERS), "unexpected source_tier value"
    assert set(df.role) <= set(ROLES), "unexpected role value"
    ag = (df.groupby(["agency_name", "ori", "role", "operated_by_name"]).size().reset_index(name="n")
            .sort_values("agency_name").reset_index(drop=True))
    assert ag.agency_name.is_unique
    a_idx = {n: i for i, n in enumerate(ag.agency_name)}
    fips = sorted({int(c) for c in df.county_geoid})
    c_idx = {c: i for i, c in enumerate(fips)}
    rows = []
    for r in df.itertuples(index=False):
        # flags bitmask: 1 visually_confirmed, 2 in_analysis, 4 in_arcgis, 8 in_osm, 16 in_leak
        flags = (bool(r.visually_confirmed) * 1) | (bool(r.in_analysis) * 2) | (bool(r.in_arcgis) * 4) | (bool(r.in_osm) * 8) | (bool(r.in_leak) * 16)
        rows.append([r.camera_id, round(r.latitude, 6), round(r.longitude, 6), a_idx[r.agency_name],
                     c_idx[int(r.county_geoid)], TIERS.index(r.source_tier), int(flags)])
    payload = dict(
        counties=[COUNTY_BY_FIPS.get(c, f"County {c}") for c in fips],
        agencies=[dict(n=a.agency_name, ori=a.ori, role=ROLES.index(a.role), op=a.operated_by_name) for a in ag.itertuples()],
        cameras=rows)
    (ROOT / "data" / "explorer.js").write_text("window.FLOCK_EXPLORER = " + json.dumps(payload, separators=(",", ":")) + ";\n", encoding="utf-8")
    print(f"Wrote data/explorer.js ({len(rows):,} cameras, {len(ag)} agencies, {len(fips)} counties)")

def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--draft", action="store_true", help="offline placeholder geometry (NOT for publication)")
    ap.add_argument("--base-url", default="https://router.project-osrm.org")
    args = ap.parse_args()

    df = pd.read_csv(CSV)
    out_routes = []
    (ROOT / "verification").mkdir(exist_ok=True)
    for r in ROUTES:
        if args.draft:
            ll = densify(r["draft"]); lat, lon = ll[:, 0], ll[:, 1]
            km = float(seg_lengths(lat, lon).sum() / 1000.0); dur = None
        else:
            print(f"Routing {r['id']} ...", flush=True)
            ll, km, dur = fetch_osrm(args.base_url, r["from_ll"], r["to_ll"]); time.sleep(1.2)
        hits, total_km = match(df, ll)
        st = stats(hits, total_km, dur)
        # display geometry
        proj = np.column_stack([(ll[:, 1] - ll[0, 1]) * m_lon(ll[:, 0].mean()), (ll[:, 0] - ll[0, 0]) * M_LAT])
        keep = douglas_peucker(proj, DISPLAY_TOLERANCE_M)
        disp = ll[keep]
        out_routes.append(dict(
            id=r["id"], from_=dict(name=r["from_name"], lat=r["from_ll"][0], lng=r["from_ll"][1]),
            to=dict(name=r["to_name"], lat=r["to_ll"][0], lng=r["to_ll"][1]),
            distance_km=round(total_km, 2), duration_min=None if dur is None else round(dur, 1),
            coords=[[round(float(a), 5), round(float(b), 5)] for a, b in disp],
            hits=[dict(id=h.camera_id, lat=round(h.latitude, 6), lng=round(h.longitude, 6), agency=h.agency_name, op=h.operated_by_name,
                       tier=h.source_tier, d=round(float(h.dist_m), 1), at=round(float(h.at_km), 3)) for h in hits.itertuples()],
            stats=st))
        v = hits[["camera_id", "latitude", "longitude", "agency_name", "operated_by_name", "source_tier", "dist_m", "at_km"]].copy()
        v["dist_m"] = v.dist_m.round(1); v["at_km"] = v.at_km.round(3); v["at_mile"] = (v.at_km / 1.609344).round(2)
        v["analyst_check"] = ""   # fill in: ok / wrong road / cross street / duplicate ...
        v.to_csv(ROOT / "verification" / f"{r['id']}_cameras.csv", index=False)
        print(f"  {r['id']}: {km/1.609344:.1f} mi, display pts {len(disp)}/{len(ll)}, "
              f"cameras <=25m: {st['n25']}, <=50m: {st['n50']}, <=100m: {st['n100']}")
    payload = dict(generated=date.today().isoformat(), draft=bool(args.draft), buffers=BUFFERS, headline=HEADLINE, routes=out_routes)
    js = json.dumps(payload, separators=(",", ":")).replace('"from_"', '"from"')
    (ROOT / "data" / "routes.js").write_text("window.ROUTE_STORY = " + js + ";\n", encoding="utf-8")

    # background dots: [lat, lng, tier index]
    tiers = ["a_confirmed", "b_arcgis_or_leak", "c_osm_only"]
    dots = [[round(a, 5), round(b, 5), tiers.index(t)] for a, b, t in zip(df.latitude, df.longitude, df.source_tier)]
    (ROOT / "data" / "cameras.js").write_text("window.FLOCK_DOTS = " + json.dumps(dots, separators=(",", ":")) + ";\n", encoding="utf-8")
    print(f"Wrote data/routes.js ({'DRAFT geometry' if args.draft else 'real routes'}) and data/cameras.js ({len(dots):,} dots)")
    write_explorer(df)

if __name__ == "__main__":
    main()
