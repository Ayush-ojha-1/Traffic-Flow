"""Compile Pimpri OSM XML into a SUMO sublane network, detectors, and metadata.

Outputs:
  - simulation/network/corridor.net.xml
  - simulation/network/detectors.add.xml
  - simulation/network/corridor_metadata.json
"""

from __future__ import annotations

import json
import math
import subprocess
import sys
import xml.etree.ElementTree as ET
from pathlib import Path

PROJECT_ROOT = Path(__file__).resolve().parent.parent.parent
if str(PROJECT_ROOT) not in sys.path:
    sys.path.insert(0, str(PROJECT_ROOT))

import sumolib  # noqa: E402

from engine.config import (  # noqa: E402
    CORRIDOR_JUNCTIONS,
    CORRIDOR_METADATA_FILE,
    CORRIDOR_NET_FILE,
    CORRIDOR_OSM_FILE,
    DETECTORS_FILE,
    GREEN_WAVE_SPEED_MPS,
    NETWORK_DIR,
    OUTPUTS_DIR,
    SUBLANE_RESOLUTION_M,
)
from simulation.osm.extract_osm import build_deterministic_pimpri_osm  # noqa: E402


def _is_drivable_lane(lane) -> bool:
    """Return True if the lane permits passenger vehicles or motorcycles."""
    return lane.allows("passenger") or lane.allows("motorcycle")


def _run_netconvert(osm_path: Path, net_path: Path) -> None:
    netconvert_bin = sumolib.checkBinary("netconvert")
    cmd = [
        netconvert_bin,
        "--osm-files",
        str(osm_path),
        "--output-file",
        str(net_path),
        "--tls.guess",
        "true",
        "--tls.default-type",
        "static",
        "--sidewalks.guess",
        "true",
        "--crossings.guess",
        "true",
        "--no-turnarounds.tls",
        "true",
        "--junctions.join",
        "true",
        "--proj.utm",
        "true",
        "--no-warnings",
        "false",
    ]
    proc = subprocess.run(cmd, capture_output=True, text=True, check=False)
    if proc.returncode != 0:
        raise RuntimeError(
            f"netconvert failed (exit {proc.returncode}):\nSTDOUT:\n{proc.stdout}\nSTDERR:\n{proc.stderr}"
        )
    print(f"[build_network] Compiled SUMO network -> {net_path}")


def _extract_tls_phases(net_path: Path) -> dict[str, list[dict[str, object]]]:
    tree = ET.parse(net_path)
    root = tree.getroot()
    phases_by_tls: dict[str, list[dict[str, object]]] = {}
    for tl in root.findall("tlLogic"):
        tl_id = tl.attrib["id"]
        phases: list[dict[str, object]] = []
        for idx, ph in enumerate(tl.findall("phase")):
            state = ph.attrib["state"]
            is_green = ("G" in state or "g" in state) and ("y" not in state)
            is_yellow = "y" in state
            phases.append(
                {
                    "index": idx,
                    "duration": float(ph.attrib["duration"]),
                    "state": state,
                    "type": "YELLOW" if is_yellow else ("GREEN" if is_green else "ALL_RED"),
                }
            )
        phases_by_tls[tl_id] = phases
    return phases_by_tls


def _xy_to_latlon_factory(net_path: Path, net):
    """Return a callable (x, y) -> (lat, lon), using pyproj if available else OSM linear mapping."""
    try:
        net.getGeoProj()
        return lambda x, y: (net.convertXY2LonLat(x, y)[1], net.convertXY2LonLat(x, y)[0])
    except Exception:
        # Pure-stdlib linear mapping from corridor.net.xml <location> header
        root = ET.parse(net_path).getroot()
        loc = root.find("location")
        conv_b = [float(v) for v in loc.attrib["convBoundary"].split(",")]
        orig_b = [float(v) for v in loc.attrib["origBoundary"].split(",")]
        min_x, min_y, max_x, max_y = conv_b
        min_lon, min_lat, max_lon, max_lat = orig_b
        dx = max(max_x - min_x, 1e-9)
        dy = max(max_y - min_y, 1e-9)

        def _convert(x: float, y: float) -> tuple[float, float]:
            lat = min_lat + ((y - min_y) / dy) * (max_lat - min_lat)
            lon = min_lon + ((x - min_x) / dx) * (max_lon - min_lon)
            return lat, lon

        return _convert


def _match_canonical_junctions(net, xy_to_latlon) -> list[tuple[dict[str, object], object]]:
    """Order the 4 primary arterial TLS junctions west-to-east -> J1..J4."""
    tls_nodes = []
    for node in net.getNodes():
        if node.getType() in ("traffic_light", "traffic_light_unregulated", "traffic_light_right_on_red"):
            x, y = node.getCoord()
            lat, lon = xy_to_latlon(x, y)
            tls_nodes.append((node, lat, lon))

    if len(tls_nodes) < len(CORRIDOR_JUNCTIONS):
        raise RuntimeError(
            f"Expected at least {len(CORRIDOR_JUNCTIONS)} signalized junctions, found {len(tls_nodes)}"
        )

    # Match each canonical J1..J4 to its closest SUMO TLS node
    remaining = list(tls_nodes)
    matched: list[tuple[dict[str, object], object]] = []
    for cj in CORRIDOR_JUNCTIONS:
        c_lat, c_lon = float(cj["lat"]), float(cj["lon"])
        best_idx = min(
            range(len(remaining)),
            key=lambda i: (remaining[i][1] - c_lat) ** 2 + (remaining[i][2] - c_lon) ** 2,
        )
        node, _, _ = remaining.pop(best_idx)
        matched.append((cj, node))
    return matched


def _generate_detectors_and_metadata(net_path: Path) -> None:
    net = sumolib.net.readNet(str(net_path), withInternal=False)
    xy_to_latlon = _xy_to_latlon_factory(net_path, net)
    phases_by_tls = _extract_tls_phases(net_path)
    matched = _match_canonical_junctions(net, xy_to_latlon)

    additional = ET.Element(
        "additional",
        {
            "xmlns:xsi": "http://www.w3.org/2001/XMLSchema-instance",
            "xsi:noNamespaceSchemaLocation": "http://sumo.dlr.de/xsd/additional_file.xsd",
        },
    )

    junctions_meta: list[dict[str, object]] = []
    det_output_rel = "../outputs/detectors_out.xml"

    net_root = ET.parse(net_path).getroot()
    crossings_by_node: dict[str, list[str]] = {}
    for edge_el in net_root.findall("edge"):
        if edge_el.attrib.get("function") == "crossing":
            cid = edge_el.attrib["id"]
            # Crossing ID format in SUMO: :<node_id>_c<idx>
            node_prefix = cid[1:].split("_c")[0] if cid.startswith(":") and "_c" in cid else ""
            if node_prefix:
                crossings_by_node.setdefault(node_prefix, []).append(cid)

    for cj, node in matched:
        jid = str(cj["id"])
        tls_id = node.getTLSID() or node.getID()
        x, y = node.getCoord()
        lat, lon = xy_to_latlon(x, y)

        incoming_edges = [
            e for e in node.getIncoming() if not e.getID().startswith(":")
        ]
        exit_edges = [
            e for e in node.getOutgoing() if not e.getID().startswith(":")
        ]
        crosswalks = crossings_by_node.get(node.getID(), [])

        e1_ids: list[str] = []
        e2_in_ids: list[str] = []
        e2_out_ids: list[str] = []
        incoming_meta: list[dict[str, object]] = []
        exit_meta: list[dict[str, object]] = []

        # Incoming E1 loops + E2 lane-area queue cameras
        for edge in sorted(incoming_edges, key=lambda e: e.getID()):
            edge_id = edge.getID()
            drivable_lanes = [l for l in edge.getLanes() if _is_drivable_lane(l)]
            if not drivable_lanes:
                continue
            incoming_meta.append(
                {
                    "edge_id": edge_id,
                    "length_m": round(edge.getLength(), 2),
                    "num_lanes": len(drivable_lanes),
                    "from_node": edge.getFromNode().getID(),
                }
            )
            for lane in drivable_lanes:
                lid = lane.getID()
                lidx = lane.getIndex()
                llen = lane.getLength()

                # E1 induction loop 2.0 m behind stop line
                e1_id = f"e1_{jid}_{edge_id}_l{lidx}"
                e1_pos = max(0.5, llen - 2.0)
                ET.SubElement(
                    additional,
                    "inductionLoop",
                    {
                        "id": e1_id,
                        "lane": lid,
                        "pos": f"{e1_pos:.2f}",
                        "freq": "1",
                        "file": det_output_rel,
                    },
                )
                e1_ids.append(e1_id)

                # E2 lane-area camera covering the ENTIRE incoming lane (fix: 80m was too short for queues/T_flush)
                e2_id = f"e2_in_{jid}_{edge_id}_l{lidx}"
                e2_pos = 0.50
                e2_len = max(5.0, round(llen - 1.0, 2))
                ET.SubElement(
                    additional,
                    "laneAreaDetector",
                    {
                        "id": e2_id,
                        "lane": lid,
                        "pos": f"{e2_pos:.2f}",
                        "length": f"{e2_len:.2f}",
                        "freq": "1",
                        "file": det_output_rel,
                    },
                )
                e2_in_ids.append(e2_id)

        # Outgoing / Exit E2 spillback cameras (up to 150 m downstream for stopped-queue jam detection)
        for edge in sorted(exit_edges, key=lambda e: e.getID()):
            edge_id = edge.getID()
            drivable_lanes = [l for l in edge.getLanes() if _is_drivable_lane(l)]
            if not drivable_lanes:
                continue
            exit_meta.append(
                {
                    "edge_id": edge_id,
                    "length_m": round(edge.getLength(), 2),
                    "num_lanes": len(drivable_lanes),
                    "to_node": edge.getToNode().getID(),
                }
            )
            for lane in drivable_lanes:
                lid = lane.getID()
                lidx = lane.getIndex()
                llen = lane.getLength()
                e2_out_id = f"e2_out_{jid}_{edge_id}_l{lidx}"
                e2_out_len = min(150.0, max(5.0, round(llen - 1.0, 2)))
                ET.SubElement(
                    additional,
                    "laneAreaDetector",
                    {
                        "id": e2_out_id,
                        "lane": lid,
                        "pos": "0.50",
                        "length": f"{e2_out_len:.2f}",
                        "freq": "1",
                        "file": det_output_rel,
                    },
                )
                e2_out_ids.append(e2_out_id)

        junctions_meta.append(
            {
                "id": jid,
                "sumo_node_id": node.getID(),
                "sumo_tls_id": tls_id,
                "name": str(cj["name"]),
                "lat": round(lat, 6),
                "lon": round(lon, 6),
                "signal_source": "assumed_corridor_model",
                "real_signal_verified_on_map": False,
                "incoming_edges": incoming_meta,
                "exit_edges": exit_meta,
                "crosswalks": sorted(set(crosswalks)),
                "detectors": {
                    "e1": e1_ids,
                    "e2_in": e2_in_ids,
                    "e2_out": e2_out_ids,
                },
                "tls_phases": phases_by_tls.get(tls_id, []),
            }
        )

    # Save detectors.add.xml
    OUTPUTS_DIR.mkdir(parents=True, exist_ok=True)
    ET.indent(additional, space="  ")
    ET.ElementTree(additional).write(DETECTORS_FILE, encoding="utf-8", xml_declaration=True)
    print(f"[build_network] Generated detectors -> {DETECTORS_FILE}")

    # Corridor links between consecutive J_i -> J_{i+1}
    corridor_links: list[dict[str, object]] = []
    for i in range(len(matched) - 1):
        cj_a, node_a = matched[i]
        cj_b, node_b = matched[i + 1]
        xa, ya = node_a.getCoord()
        xb, yb = node_b.getCoord()
        dist_m = round(math.hypot(xb - xa, yb - ya), 1)
        corridor_links.append(
            {
                "from": str(cj_a["id"]),
                "to": str(cj_b["id"]),
                "distance_m": dist_m,
                "nominal_travel_time_sec": round(dist_m / GREEN_WAVE_SPEED_MPS, 1),
            }
        )

    # Boundary entry/exit edges for Stage 2 demand generation
    all_drivable = [
        e for e in net.getEdges(withInternal=False)
        if any(_is_drivable_lane(l) for l in e.getLanes())
    ]
    boundary_entries = sorted(
        e.getID() for e in all_drivable if len(e.getFromNode().getIncoming()) <= 1
    )
    boundary_exits = sorted(
        e.getID() for e in all_drivable if len(e.getToNode().getOutgoing()) <= 1
    )

    metadata = {
        "corridor_name": "Pimpri-Sant Tukaram Nagar Arterial Corridor",
        "city": "Pimpri-Chinchwad, Pune, Maharashtra",
        "sublane_resolution_m": SUBLANE_RESOLUTION_M,
        "e2_in_coverage": "full_incoming_lane",
        "pcu_standard": "IRC:106-1990 (>=10% urban composition)",
        "junctions": junctions_meta,
        "corridor_links": corridor_links,
        "boundary_entry_edges": boundary_entries,
        "boundary_exit_edges": boundary_exits,
        "all_drivable_edges": sorted(e.getID() for e in all_drivable),
    }
    CORRIDOR_METADATA_FILE.write_text(json.dumps(metadata, indent=2), encoding="utf-8")
    print(f"[build_network] Generated metadata -> {CORRIDOR_METADATA_FILE}")


def main() -> None:
    NETWORK_DIR.mkdir(parents=True, exist_ok=True)
    if not CORRIDOR_OSM_FILE.exists():
        build_deterministic_pimpri_osm(CORRIDOR_OSM_FILE)
    _run_netconvert(CORRIDOR_OSM_FILE, CORRIDOR_NET_FILE)
    _generate_detectors_and_metadata(CORRIDOR_NET_FILE)


if __name__ == "__main__":
    main()
