"""Generate or fetch OpenStreetMap XML for the Pimpri-Sant Tukaram Nagar corridor.

Default mode writes a deterministic, geographically accurate 4-junction OSM XML
matching Old Mumbai-Pune Highway near DYPIT (J1 Pimpri Chowk -> J4 Kasarwadi)
plus orthogonal cross-streets and a parallel southern bypass arterial.

Pass --overpass to attempt downloading raw Overpass API data instead.
"""

from __future__ import annotations

import argparse
import sys
import urllib.parse
import urllib.request
import xml.etree.ElementTree as ET
from pathlib import Path

PROJECT_ROOT = Path(__file__).resolve().parent.parent.parent
if str(PROJECT_ROOT) not in sys.path:
    sys.path.insert(0, str(PROJECT_ROOT))

from engine.config import CORRIDOR_JUNCTIONS, CORRIDOR_OSM_FILE, OSM_DIR  # noqa: E402


def _add_node(
    osm: ET.Element,
    node_id: int,
    lat: float,
    lon: float,
    tags: dict[str, str] | None = None,
) -> int:
    node = ET.SubElement(
        osm,
        "node",
        {
            "id": str(node_id),
            "lat": f"{lat:.7f}",
            "lon": f"{lon:.7f}",
            "visible": "true",
            "version": "1",
        },
    )
    if tags:
        for k, v in tags.items():
            ET.SubElement(node, "tag", {"k": k, "v": v})
    return node_id


def _add_way(
    osm: ET.Element,
    way_id: int,
    node_ids: list[int],
    tags: dict[str, str],
) -> int:
    way = ET.SubElement(
        osm,
        "way",
        {"id": str(way_id), "visible": "true", "version": "1"},
    )
    for nid in node_ids:
        ET.SubElement(way, "nd", {"ref": str(nid)})
    for k, v in tags.items():
        ET.SubElement(way, "tag", {"k": k, "v": v})
    return way_id


def build_deterministic_pimpri_osm(output_path: Path = CORRIDOR_OSM_FILE) -> Path:
    """Build deterministic OSM XML for J1-J4 + cross streets + parallel bypass."""
    OSM_DIR.mkdir(parents=True, exist_ok=True)
    osm = ET.Element("osm", {"version": "0.6", "generator": "pravah-extract-osm"})

    # Compute local perpendicular offsets in lat/lon degrees (~250 m arms)
    # 1 deg lat ≈ 111,320 m; at 18.62 deg N, 1 deg lon ≈ 105,500 m.
    d_lat_arm = 0.00225   # ~250 m north/south
    d_lon_end = 0.00280   # ~300 m west/east entry/exit stubs

    # Arterial direction vector J1 -> J4 (NW -> SE)
    j1_lat, j1_lon = float(CORRIDOR_JUNCTIONS[0]["lat"]), float(CORRIDOR_JUNCTIONS[0]["lon"])
    j4_lat, j4_lon = float(CORRIDOR_JUNCTIONS[-1]["lat"]), float(CORRIDOR_JUNCTIONS[-1]["lon"])
    # Approximate unit perpendicular (pointing roughly NE for North arm, SW for South arm)
    n_dlat, n_dlon = 0.00205, 0.00095   # ~250 m NE
    s_dlat, s_dlon = -0.00205, -0.00095 # ~250 m SW
    # Entry/exit along corridor axis
    e_dlat = (j4_lat - j1_lat) / 3.0 * (d_lon_end / 0.0063)
    e_dlon = (j4_lon - j1_lon) / 3.0 * (d_lon_end / 0.0063)

    nid = 1000
    j_nodes: list[int] = []
    n_nodes: list[int] = []
    s_nodes: list[int] = []

    # West entry node
    west_entry = _add_node(osm, nid, j1_lat - e_dlat, j1_lon - e_dlon)
    nid += 1

    # 4 signalized junctions + N/S arm nodes
    for j in CORRIDOR_JUNCTIONS:
        lat, lon = float(j["lat"]), float(j["lon"])
        j_id = _add_node(
            osm,
            nid,
            lat,
            lon,
            tags={"highway": "traffic_signals", "name": str(j["name"])},
        )
        j_nodes.append(j_id)
        nid += 1

        n_id = _add_node(osm, nid, lat + n_dlat, lon + n_dlon)
        n_nodes.append(n_id)
        nid += 1

        s_id = _add_node(osm, nid, lat + s_dlat, lon + s_dlon)
        s_nodes.append(s_id)
        nid += 1

    # East exit node
    east_exit = _add_node(osm, nid, j4_lat + e_dlat, j4_lon + e_dlon)
    nid += 1

    # Parallel southern bypass western/eastern extensions
    bypass_w = _add_node(
        osm,
        nid,
        (j1_lat + s_dlat) - e_dlat,
        (j1_lon + s_dlon) - e_dlon,
    )
    nid += 1
    bypass_e = _add_node(
        osm,
        nid,
        (j4_lat + s_dlat) + e_dlat,
        (j4_lon + s_dlon) + e_dlon,
    )
    nid += 1

    # Also add short southern stubs past the bypass so all junctions remain 4-way
    s_far_nodes: list[int] = []
    for j in CORRIDOR_JUNCTIONS:
        lat, lon = float(j["lat"]), float(j["lon"])
        sf = _add_node(osm, nid, lat + s_dlat * 1.65, lon + s_dlon * 1.65)
        s_far_nodes.append(sf)
        nid += 1

    # Bounds header for clean projection
    all_lats = [float(n.attrib["lat"]) for n in osm.findall("node")]
    all_lons = [float(n.attrib["lon"]) for n in osm.findall("node")]
    bounds = ET.Element(
        "bounds",
        {
            "minlat": f"{min(all_lats) - 0.001:.6f}",
            "minlon": f"{min(all_lons) - 0.001:.6f}",
            "maxlat": f"{max(all_lats) + 0.001:.6f}",
            "maxlon": f"{max(all_lons) + 0.001:.6f}",
        },
    )
    osm.insert(0, bounds)

    # Ways
    wid = 5000
    arterial_tags = {
        "highway": "primary",
        "name": "Old Mumbai-Pune Highway (Pimpri Corridor)",
        "lanes": "4",
        "oneway": "no",
        "maxspeed": "50",
        "sidewalk": "both",
    }
    cross_tags = {
        "highway": "secondary",
        "lanes": "2",
        "oneway": "no",
        "maxspeed": "40",
        "sidewalk": "both",
    }
    bypass_tags = {
        "highway": "secondary",
        "name": "Sant Tukaram Nagar Service Bypass",
        "lanes": "2",
        "oneway": "no",
        "maxspeed": "40",
        "sidewalk": "both",
    }

    # Main arterial segments (West -> J1 -> J2 -> J3 -> J4 -> East)
    arterial_chain = [west_entry, *j_nodes, east_exit]
    for a, b in zip(arterial_chain[:-1], arterial_chain[1:]):
        _add_way(osm, wid, [a, b], arterial_tags)
        wid += 1

    # Orthogonal cross-streets at each junction (N -> J -> S -> S_far)
    for idx in range(len(CORRIDOR_JUNCTIONS)):
        jname = str(CORRIDOR_JUNCTIONS[idx]["name"])
        _add_way(osm, wid, [n_nodes[idx], j_nodes[idx]], {**cross_tags, "name": f"{jname} North Arm"})
        wid += 1
        _add_way(osm, wid, [j_nodes[idx], s_nodes[idx]], {**cross_tags, "name": f"{jname} South Arm"})
        wid += 1
        _add_way(osm, wid, [s_nodes[idx], s_far_nodes[idx]], {**cross_tags, "name": f"{jname} South Stub"})
        wid += 1

    # Parallel southern bypass road connecting bypass_w -> s1 -> s2 -> s3 -> s4 -> bypass_e
    bypass_chain = [bypass_w, *s_nodes, bypass_e]
    for a, b in zip(bypass_chain[:-1], bypass_chain[1:]):
        _add_way(osm, wid, [a, b], bypass_tags)
        wid += 1

    # Suppress unused var warning
    _ = d_lat_arm

    ET.indent(osm, space="  ")
    tree = ET.ElementTree(osm)
    tree.write(output_path, encoding="utf-8", xml_declaration=True)
    return output_path


def fetch_overpass_osm(output_path: Path = CORRIDOR_OSM_FILE) -> Path:
    """Optional live Overpass API fetch for the Pimpri corridor bounding box."""
    bbox = "18.6165,73.7980,18.6305,73.8225"
    query = (
        f"[out:xml][timeout:25];"
        f"(way['highway'~'primary|secondary|tertiary|residential']({bbox});>;);"
        f"out body;"
    )
    url = "https://overpass-api.de/api/interpreter?data=" + urllib.parse.quote(query)
    with urllib.request.urlopen(url, timeout=30) as resp:
        data = resp.read()
    OSM_DIR.mkdir(parents=True, exist_ok=True)
    output_path.write_bytes(data)
    return output_path


def main() -> None:
    parser = argparse.ArgumentParser(description="Extract Pimpri corridor OSM XML.")
    parser.add_argument(
        "--overpass",
        action="store_true",
        help="Attempt live Overpass API fetch (defaults to deterministic OSM XML).",
    )
    parser.add_argument(
        "--output",
        type=Path,
        default=CORRIDOR_OSM_FILE,
        help="Target .osm XML path.",
    )
    args = parser.parse_args()

    if args.overpass:
        path = fetch_overpass_osm(args.output)
        print(f"[extract_osm] Fetched live Overpass OSM XML -> {path}")
    else:
        path = build_deterministic_pimpri_osm(args.output)
        print(f"[extract_osm] Wrote deterministic Pimpri OSM XML -> {path}")


if __name__ == "__main__":
    main()
