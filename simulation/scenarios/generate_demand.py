"""Deterministic seeded traffic & pedestrian demand generator for Pravah (SC-2).

Supports three calibrated urban demand regimes:
  - offpeak : balanced low-to-moderate demand
  - peak    : asymmetric AM/PM rush hour (heavier eastbound)
  - event   : moderate baseline with a t=900..1800s surge around J2/J3
              (calibrated overload stress test, lowered from unrealistic 2800+1100)

Enforces DEFAULT_MODAL_SPLIT from engine/config.py deterministically via RNG seed.
"""

from __future__ import annotations

import argparse
import json
import random
import sys
import xml.etree.ElementTree as ET
from pathlib import Path

PROJECT_ROOT = Path(__file__).resolve().parent.parent.parent
if str(PROJECT_ROOT) not in sys.path:
    sys.path.insert(0, str(PROJECT_ROOT))

import sumolib  # noqa: E402

from engine.config import (  # noqa: E402
    CORRIDOR_METADATA_FILE,
    CORRIDOR_NET_FILE,
    DEFAULT_MODAL_SPLIT,
    EVAL_SEEDS,
    HISTORY_SEEDS,
    SCENARIOS_DIR,
)

# Calibrated hourly demand profiles (veh/h per direction, pedestrians/h per junction)
SCENARIO_PROFILES: dict[str, dict[str, object]] = {
    "offpeak": {
        "label": "Off-Peak Steady Flow",
        "is_overload_test": False,
        "arterial_eb_vph": 700,
        "arterial_wb_vph": 650,
        "sideroad_vph": 220,
        "ped_per_junc_hr": 150,
        "surge_window": None,
    },
    "peak": {
        "label": "Peak Asymmetric Rush Hour",
        "is_overload_test": False,
        "arterial_eb_vph": 1300,
        "arterial_wb_vph": 900,
        "sideroad_vph": 400,
        "ped_per_junc_hr": 300,
        "surge_window": None,
    },
    "event": {
        "label": "Event Surge Stress Test (calibrated)",
        "is_overload_test": True,
        "arterial_eb_vph": 850,
        "arterial_wb_vph": 850,
        "sideroad_vph": 300,
        "ped_per_junc_hr": 240,
        "surge_window": {
            "start_sec": 900,
            "end_sec": 1800,
            "arterial_eb_vph": 1650,
            "arterial_wb_vph": 1650,
            "sideroad_vph": 600,
            "ped_per_junc_hr": 480,
        },
    },
}


def _choose_vtype(rng: random.Random) -> str:
    r = rng.random()
    acc = 0.0
    for vtype, share in DEFAULT_MODAL_SPLIT.items():
        acc += share
        if r <= acc:
            return vtype
    return "car"


def _build_od_catalog(net, meta: dict[str, object]) -> dict[str, list[tuple[str, ...]]]:
    """Precompute valid shortest-path edge tuples grouped by direction."""
    entries = meta["boundary_entry_edges"]
    exits = meta["boundary_exit_edges"]
    j1_in = [e["edge_id"] for e in meta["junctions"][0]["incoming_edges"]]
    j4_in = [e["edge_id"] for e in meta["junctions"][-1]["incoming_edges"]]

    eb_routes: list[tuple[str, ...]] = []
    wb_routes: list[tuple[str, ...]] = []
    side_routes: list[tuple[str, ...]] = []

    def _edge_center_x(edge_id: str) -> float:
        e = net.getEdge(edge_id)
        x0, _ = e.getFromNode().getCoord()
        x1, _ = e.getToNode().getCoord()
        return 0.5 * (x0 + x1)

    for src in entries:
        se = net.getEdge(src)
        sx = _edge_center_x(src)
        for dst in exits:
            if src == dst:
                continue
            de = net.getEdge(dst)
            dx = _edge_center_x(dst)
            path, _ = net.getShortestPath(se, de)
            if path is None or len(path) < 2:
                continue
            edge_ids = tuple(e.getID() for e in path)
            is_arterial_src = src in j1_in or src in j4_in
            dist_x = dx - sx
            if is_arterial_src and dist_x > 1500:
                eb_routes.append(edge_ids)
            elif is_arterial_src and dist_x < -1500:
                wb_routes.append(edge_ids)
            elif abs(dist_x) <= 1500:
                side_routes.append(edge_ids)

    # Fallbacks if any bucket is empty
    all_valid = eb_routes + wb_routes + side_routes
    if not eb_routes:
        eb_routes = all_valid
    if not wb_routes:
        wb_routes = all_valid
    if not side_routes:
        side_routes = all_valid

    return {"eb": eb_routes, "wb": wb_routes, "side": side_routes}


def _rate_at_time(profile: dict[str, object], key: str, t: float) -> float:
    surge = profile.get("surge_window")
    if isinstance(surge, dict) and surge["start_sec"] <= t < surge["end_sec"]:
        return float(surge[key])
    return float(profile[key])


def generate_route_file(
    scenario: str,
    seed: int,
    duration: int = 3600,
    output_path: Path | None = None,
) -> Path:
    if scenario not in SCENARIO_PROFILES:
        raise ValueError(f"Unknown scenario '{scenario}'. Choose from {list(SCENARIO_PROFILES)}")

    profile = SCENARIO_PROFILES[scenario]
    rng = random.Random(seed)
    net = sumolib.net.readNet(str(CORRIDOR_NET_FILE), withInternal=False)
    meta = json.loads(CORRIDOR_METADATA_FILE.read_text(encoding="utf-8"))
    catalog = _build_od_catalog(net, meta)

    # Sample vehicle departures via inhomogeneous Poisson process (1s Bernoulli)
    vehicles: list[tuple[float, str, str, tuple[str, ...]]] = []
    vid = 0
    for t in range(duration):
        for bucket, rate_key in (
            ("eb", "arterial_eb_vph"),
            ("wb", "arterial_wb_vph"),
            ("side", "sideroad_vph"),
        ):
            rate_per_sec = _rate_at_time(profile, rate_key, float(t)) / 3600.0
            # Support rates > 3600 cleanly via int + Bernoulli remainder
            count = int(rate_per_sec)
            if rng.random() < (rate_per_sec - count):
                count += 1
            for _ in range(count):
                depart = round(t + rng.random(), 2)
                vtype = _choose_vtype(rng)
                route_edges = rng.choice(catalog[bucket])
                vehicles.append((depart, f"{scenario}_{vtype}_{vid}", vtype, route_edges))
                vid += 1

    # Pedestrian walk pairs around each junction (uses drivable edges that allow pedestrians)
    ped_pairs: list[tuple[str, str]] = []
    for j in meta["junctions"]:
        in_edges = [e["edge_id"] for e in j["incoming_edges"]]
        out_edges = [e["edge_id"] for e in j["exit_edges"]]
        valid_j_edges = [
            eid for eid in in_edges + out_edges if net.getEdge(eid).allows("pedestrian")
        ]
        if len(valid_j_edges) >= 2:
            for src in in_edges:
                if src not in valid_j_edges:
                    continue
                for dst in out_edges:
                    if dst == src or dst not in valid_j_edges:
                        continue
                    path, _ = net.getShortestPath(net.getEdge(src), net.getEdge(dst))
                    if path is not None and len(path) >= 2:
                        ped_pairs.append((src, dst))

    persons: list[tuple[float, str, str, str]] = []
    pid = 0
    num_junc = len(meta["junctions"])
    if ped_pairs:
        for t in range(duration):
            total_ped_rate = (_rate_at_time(profile, "ped_per_junc_hr", float(t)) * num_junc) / 3600.0
            count = int(total_ped_rate)
            if rng.random() < (total_ped_rate - count):
                count += 1
            for _ in range(count):
                depart = round(t + rng.random(), 2)
                src, dst = rng.choice(ped_pairs)
                persons.append((depart, f"{scenario}_ped_{pid}", src, dst))
                pid += 1

    # Merge vehicles and persons sorted strictly by depart time
    events: list[tuple[float, int, str, object]] = []
    for v in vehicles:
        events.append((v[0], 0, "veh", v))
    for p in persons:
        events.append((p[0], 1, "ped", p))
    events.sort(key=lambda x: (x[0], x[1]))

    routes = ET.Element(
        "routes",
        {
            "xmlns:xsi": "http://www.w3.org/2001/XMLSchema-instance",
            "xsi:noNamespaceSchemaLocation": "http://sumo.dlr.de/xsd/routes_file.xsd",
        },
    )

    for _, _, kind, payload in events:
        if kind == "veh":
            depart, veh_id, vtype, route_edges = payload  # type: ignore[misc]
            v_el = ET.SubElement(
                routes,
                "vehicle",
                {
                    "id": veh_id,
                    "type": vtype,
                    "depart": f"{depart:.2f}",
                    "departLane": "best",
                    "departSpeed": "max",
                },
            )
            ET.SubElement(v_el, "route", {"edges": " ".join(route_edges)})
        else:
            depart, ped_id, src, dst = payload  # type: ignore[misc]
            p_el = ET.SubElement(
                routes,
                "person",
                {
                    "id": ped_id,
                    "type": "pedestrian",
                    "depart": f"{depart:.2f}",
                },
            )
            ET.SubElement(p_el, "walk", {"from": src, "to": dst})

    SCENARIOS_DIR.mkdir(parents=True, exist_ok=True)
    out = output_path or (SCENARIOS_DIR / f"{scenario}_seed_{seed}.rou.xml")
    ET.indent(routes, space="  ")
    ET.ElementTree(routes).write(out, encoding="utf-8", xml_declaration=True)
    print(
        f"[generate_demand] {scenario} seed={seed} duration={duration}s -> "
        f"{out.name} (vehicles={len(vehicles)}, persons={len(persons)})"
    )
    return out


def main() -> None:
    parser = argparse.ArgumentParser(description="Generate seeded SUMO demand scenarios.")
    parser.add_argument("--scenarios", nargs="+", default=["offpeak", "peak", "event"])
    parser.add_argument("--seeds", nargs="+", type=int, default=[42])
    parser.add_argument("--all-eval-seeds", action="store_true")
    parser.add_argument("--history-seeds", action="store_true")
    parser.add_argument("--duration", type=int, default=3600)
    args = parser.parse_args()

    seeds = list(args.seeds)
    if args.all_eval_seeds:
        seeds = list(EVAL_SEEDS)
    elif args.history_seeds:
        seeds = list(HISTORY_SEEDS)

    for scenario in args.scenarios:
        for seed in seeds:
            generate_route_file(scenario, seed, duration=args.duration)


if __name__ == "__main__":
    main()
