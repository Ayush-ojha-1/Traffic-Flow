"""Clean TraCI simulation runner wrapper for Pravah.

Supports headless and GUI modes, deterministic seeds, custom TLS plans,
context-manager cleanup, and a built-in mixed-traffic + pedestrian smoke test:

    python -m engine.sim.traci_runner --smoke 3600
"""

from __future__ import annotations

import argparse
import json
import sys
import xml.etree.ElementTree as ET
from pathlib import Path
from typing import Iterable

PROJECT_ROOT = Path(__file__).resolve().parent.parent.parent
if str(PROJECT_ROOT) not in sys.path:
    sys.path.insert(0, str(PROJECT_ROOT))

import sumolib  # noqa: E402
import traci  # noqa: E402

from engine.config import (  # noqa: E402
    CORRIDOR_METADATA_FILE,
    CORRIDOR_NET_FILE,
    CORRIDOR_SUMOCFG,
    DETECTORS_FILE,
    OUTPUTS_DIR,
    SIM_STEP_SEC,
    SUBLANE_RESOLUTION_M,
    TIME_TO_TELEPORT_SEC,
    VTYPES_FILE,
)


class SumoRunner:
    """Lifecycle wrapper around a single SUMO/TraCI simulation instance."""

    def __init__(self, sumocfg: Path = CORRIDOR_SUMOCFG, label: str = "pravah") -> None:
        self.sumocfg = Path(sumocfg)
        self.label = label
        self._running = False
        self._teleported_total = 0

    def start(
        self,
        route_file: Path | str | None = None,
        seed: int = 42,
        gui: bool = False,
        tls_file: Path | str | None = None,
        extra_args: Iterable[str] | None = None,
    ) -> None:
        if self._running:
            self.close()

        OUTPUTS_DIR.mkdir(parents=True, exist_ok=True)
        binary = sumolib.checkBinary("sumo-gui" if gui else "sumo")
        cmd: list[str] = [
            binary,
            "-c",
            str(self.sumocfg),
            "--seed",
            str(seed),
            "--step-length",
            str(SIM_STEP_SEC),
            "--lateral-resolution",
            str(SUBLANE_RESOLUTION_M),
            "--time-to-teleport",
            str(TIME_TO_TELEPORT_SEC),
            "--start",
            "--quit-on-end",
        ]
        if route_file is not None:
            cmd.extend(["-r", str(route_file)])
        if tls_file is not None:
            additional = f"{VTYPES_FILE},{DETECTORS_FILE},{tls_file}"
            cmd.extend(["-a", additional])
        if extra_args:
            cmd.extend(list(extra_args))

        traci.start(cmd, label=self.label)
        self._running = True
        self._teleported_total = 0

    def step(self) -> float:
        if not self._running:
            raise RuntimeError("SumoRunner is not started.")
        conn = traci.getConnection(self.label)
        conn.simulationStep()
        self._teleported_total += conn.simulation.getStartingTeleportNumber()
        return float(conn.simulation.getTime())

    def get_sim_time(self) -> float:
        if not self._running:
            return 0.0
        return float(traci.getConnection(self.label).simulation.getTime())

    def get_teleported_count(self) -> int:
        return self._teleported_total

    def get_connection(self):
        if not self._running:
            raise RuntimeError("SumoRunner is not started.")
        return traci.getConnection(self.label)

    def is_running(self) -> bool:
        return self._running

    def close(self) -> None:
        if self._running:
            try:
                traci.getConnection(self.label).close()
            finally:
                self._running = False

    def __enter__(self) -> "SumoRunner":
        return self

    def __exit__(self, exc_type, exc, tb) -> None:
        self.close()


def _build_smoke_routes(out_path: Path, duration: int) -> Path:
    """Create a mixed-vehicle + pedestrian smoke route file inside simulation/outputs/."""
    net = sumolib.net.readNet(str(CORRIDOR_NET_FILE), withInternal=False)
    meta = json.loads(CORRIDOR_METADATA_FILE.read_text(encoding="utf-8"))

    entry_edges = meta["boundary_entry_edges"]
    exit_edges = meta["boundary_exit_edges"]

    # Pick valid connected (src, dst) OD pairs across the network
    valid_pairs: list[tuple[str, str]] = []
    for src in entry_edges:
        src_edge = net.getEdge(src)
        for dst in exit_edges:
            if src == dst:
                continue
            dst_edge = net.getEdge(dst)
            route = net.getShortestPath(src_edge, dst_edge)
            if route[0] is not None and len(route[0]) >= 2:
                valid_pairs.append((src, dst))

    if not valid_pairs:
        raise RuntimeError("No valid connected OD pairs found in corridor.net.xml")

    routes = ET.Element(
        "routes",
        {
            "xmlns:xsi": "http://www.w3.org/2001/XMLSchema-instance",
            "xsi:noNamespaceSchemaLocation": "http://sumo.dlr.de/xsd/routes_file.xsd",
        },
    )

    # Flows covering all 5 vehicle classes + pedestrians
    vtype_rates = [
        ("two_wheeler", 220),
        ("auto_rickshaw", 80),
        ("car", 110),
        ("bus", 30),
        ("ambulance", 6),
    ]
    fid = 0
    for idx, (vtype, vehs_per_hr) in enumerate(vtype_rates):
        for pair_offset in range(min(4, len(valid_pairs))):
            src, dst = valid_pairs[(idx * 3 + pair_offset) % len(valid_pairs)]
            ET.SubElement(
                routes,
                "flow",
                {
                    "id": f"smoke_{vtype}_{fid}",
                    "type": vtype,
                    "begin": "0",
                    "end": str(duration),
                    "vehsPerHour": str(max(1, vehs_per_hr // min(4, len(valid_pairs)))),
                    "from": src,
                    "to": dst,
                    "departLane": "best",
                    "departSpeed": "max",
                },
            )
            fid += 1

    # Pedestrian flows walking along arterial / cross-street edges
    ped_edges = [e for e in meta["all_drivable_edges"] if net.getEdge(e).allows("pedestrian")][:4]
    if len(ped_edges) >= 2:
        for i in range(0, len(ped_edges) - 1, 2):
            src, dst = ped_edges[i], ped_edges[i + 1]
            route = net.getShortestPath(net.getEdge(src), net.getEdge(dst))
            if route[0] is not None:
                pf = ET.SubElement(
                    routes,
                    "personFlow",
                    {
                        "id": f"smoke_ped_{i}",
                        "type": "pedestrian",
                        "begin": "0",
                        "end": str(duration),
                        "personsPerHour": "60",
                    },
                )
                ET.SubElement(pf, "walk", {"from": src, "to": dst})

    OUTPUTS_DIR.mkdir(parents=True, exist_ok=True)
    ET.indent(routes, space="  ")
    ET.ElementTree(routes).write(out_path, encoding="utf-8", xml_declaration=True)
    return out_path


def run_smoke_test(duration: int = 3600, seed: int = 42) -> None:
    smoke_rou = _build_smoke_routes(OUTPUTS_DIR / "smoke.rou.xml", duration)
    meta = json.loads(CORRIDOR_METADATA_FILE.read_text(encoding="utf-8"))
    e1_sample = meta["junctions"][0]["detectors"]["e1"]
    e2_sample = meta["junctions"][0]["detectors"]["e2_in"]

    departed = 0
    arrived = 0
    e1_hits = 0
    e2_nonzero = 0

    with SumoRunner(label="pravah_smoke") as runner:
        runner.start(route_file=smoke_rou, seed=seed, gui=False)
        conn = runner.get_connection()
        for _ in range(duration):
            runner.step()
            departed += conn.simulation.getDepartedNumber()
            arrived += conn.simulation.getArrivedNumber()
            for det_id in e1_sample:
                if conn.inductionloop.getLastStepVehicleNumber(det_id) > 0:
                    e1_hits += 1
            for det_id in e2_sample:
                if conn.lanearea.getLastStepVehicleNumber(det_id) > 0:
                    e2_nonzero += 1
        teleported = runner.get_teleported_count()

    print(
        f"[smoke] Completed {duration}s | departed={departed} arrived={arrived} "
        f"teleported={teleported} e1_hits={e1_hits} e2_nonzero={e2_nonzero}"
    )


def main() -> None:
    parser = argparse.ArgumentParser(description="Pravah SUMO/TraCI runner.")
    parser.add_argument(
        "--smoke",
        type=int,
        default=0,
        help="Run a mixed-traffic + pedestrian smoke simulation for N seconds (e.g. 3600).",
    )
    parser.add_argument("--seed", type=int, default=42)
    args = parser.parse_args()

    if args.smoke > 0:
        run_smoke_test(duration=args.smoke, seed=args.seed)
    else:
        parser.print_help()


if __name__ == "__main__":
    main()
