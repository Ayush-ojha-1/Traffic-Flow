"""Ground-truth Oracle KPI Evaluator & Webster baseline runner for Pravah (SC-2).

IMPORTANT FAIRNESS RULE:
  This module reads oracle SUMO metrics (vehicle waiting times, person waiting
  times, halting counts, teleported/never-entered/never-finished counts) ONLY
  for post-step A/B evaluation. Controllers MUST NEVER import this module.
"""

from __future__ import annotations

import argparse
import json
import math
import sys
import xml.etree.ElementTree as ET
from pathlib import Path

PROJECT_ROOT = Path(__file__).resolve().parent.parent.parent
if str(PROJECT_ROOT) not in sys.path:
    sys.path.insert(0, str(PROJECT_ROOT))

from engine.baseline.webster import generate_webster_tls_file  # noqa: E402
from engine.config import (  # noqa: E402
    BENCHMARKS_DIR,
    CORRIDOR_METADATA_FILE,
    DATA_DIR,
    SCENARIOS_DIR,
    SPILLBACK_EXIT_JAM_FRACTION,
    SPILLBACK_EXIT_MIN_JAM_M,
    WEBSTER_TLS_FILE,
)
from engine.sim.traci_runner import SumoRunner  # noqa: E402
from simulation.scenarios.generate_demand import generate_route_file  # noqa: E402


def _count_route_vehicles(route_file: Path) -> int:
    root = ET.parse(route_file).getroot()
    return len(root.findall("vehicle"))


def _safe_float(val: float, default: float = 0.0) -> float:
    return default if (val is None or math.isnan(val) or math.isinf(val)) else round(float(val), 3)


class MetricsLogger:
    """Tracks oracle SC-2 metrics and per-second telemetry timeseries."""

    def __init__(
        self,
        run_id: str,
        controller: str,
        scenario: str,
        seed: int,
        duration_sec: int,
        vehicles_loaded: int,
        fault_config: dict[str, object] | None = None,
    ) -> None:
        self.run_id = run_id
        self.controller = controller
        self.scenario = scenario
        self.seed = seed
        self.duration_sec = duration_sec
        self.vehicles_loaded = vehicles_loaded
        self.fault_config = fault_config or {
            "dropout_pct": 0.0,
            "noise_std_pct": 0.0,
            "blocked_exit_junc": None,
        }

        self.meta = json.loads(CORRIDOR_METADATA_FILE.read_text(encoding="utf-8"))
        self.incoming_edges: list[str] = sorted(
            {e["edge_id"] for j in self.meta["junctions"] for e in j["incoming_edges"]}
        )
        self.exit_e2_map: dict[str, list[tuple[str, float]]] = {}
        for j in self.meta["junctions"]:
            len_by_edge = {e["edge_id"]: float(e["length_m"]) for e in j["exit_edges"]}
            pairs: list[tuple[str, float]] = []
            for det_id in j["detectors"]["e2_out"]:
                # Format: e2_out_{jid}_{edge_id}_l{idx}
                prefix = f"e2_out_{j['id']}_"
                rest = det_id[len(prefix):]
                edge_id = rest.rsplit("_l", 1)[0]
                pairs.append((det_id, min(150.0, len_by_edge.get(edge_id, 150.0))))
            self.exit_e2_map[j["id"]] = pairs

        self.departed_total = 0
        self.arrived_total = 0
        self.teleported_total = 0
        self.veh_max_wait: dict[str, float] = {}
        self.ped_max_wait: dict[str, float] = {}
        self.step_mean_queues_veh: list[float] = []
        self.max_queue_m = 0.0
        self.spillback_lockup_seconds = 0
        self.emergency_travel_time_sec: float | None = None
        self._amb_depart_time: dict[str, float] = {}
        self.timeseries: list[dict[str, object]] = []

    def record_step(
        self,
        conn,
        sim_time: float,
        junction_decisions: dict[str, dict[str, object]] | None = None,
        ambulance_state: dict[str, object] | None = None,
        capture_tick: bool = True,
    ) -> dict[str, object] | None:
        self.departed_total += int(conn.simulation.getDepartedNumber())
        self.arrived_total += int(conn.simulation.getArrivedNumber())
        self.teleported_total += int(conn.simulation.getStartingTeleportNumber())

        # Per-vehicle accumulated waiting time (max seen per vehicle ID)
        for vid in conn.vehicle.getIDList():
            wt = float(conn.vehicle.getAccumulatedWaitingTime(vid))
            prev = self.veh_max_wait.get(vid, 0.0)
            if wt > prev:
                self.veh_max_wait[vid] = wt
            if "ambulance" in vid and vid not in self._amb_depart_time:
                self._amb_depart_time[vid] = sim_time

        for aid in conn.simulation.getArrivedIDList():
            if aid in self._amb_depart_time:
                self.emergency_travel_time_sec = round(sim_time - self._amb_depart_time[aid], 2)

        # Per-pedestrian waiting time
        for pid in conn.person.getIDList():
            pwt = float(conn.person.getWaitingTime(pid))
            prev_p = self.ped_max_wait.get(pid, 0.0)
            if pwt > prev_p:
                self.ped_max_wait[pid] = pwt

        # Incoming queues (vehicles + metres approximation)
        total_halting = 0
        for eid in self.incoming_edges:
            halting = int(conn.edge.getLastStepHaltingNumber(eid))
            total_halting += halting
            if halting > 0:
                mean_len = float(conn.edge.getLastStepLength(eid))
                est_q_m = halting * (mean_len + 1.5)
                if est_q_m > self.max_queue_m:
                    self.max_queue_m = est_q_m
        mean_q_per_edge = total_halting / max(1, len(self.incoming_edges))
        self.step_mean_queues_veh.append(mean_q_per_edge)

        # Exit spillback check via stopped-queue jam length (not occupancy alone)
        any_spillback = False
        exit_occ_by_j: dict[str, float] = {}
        for j in self.meta["junctions"]:
            jid = j["id"]
            max_occ = 0.0
            for det_id, det_len in self.exit_e2_map[jid]:
                jam_m = float(conn.lanearea.getJamLengthMeters(det_id))
                occ = float(conn.lanearea.getLastStepOccupancy(det_id)) / 100.0
                if occ > max_occ:
                    max_occ = occ
                if jam_m >= SPILLBACK_EXIT_MIN_JAM_M and (jam_m / max(det_len, 1.0)) >= SPILLBACK_EXIT_JAM_FRACTION:
                    any_spillback = True
            exit_occ_by_j[jid] = round(max_occ, 3)
        if any_spillback:
            self.spillback_lockup_seconds += 1

        if not capture_tick:
            return None

        # Build normalized per-second tick matching /ws/telemetry contract (with run_id & controller)
        j_ticks: list[dict[str, object]] = []
        for j in self.meta["junctions"]:
            jid = j["id"]
            tls_id = j["sumo_tls_id"]
            phase_idx = int(conn.trafficlight.getPhase(tls_id))
            ryg = conn.trafficlight.getRedYellowGreenState(tls_id)
            if "y" in ryg:
                sig_state = "YELLOW"
            elif "G" in ryg or "g" in ryg:
                sig_state = "GREEN"
            else:
                sig_state = "ALL_RED"

            j_halting = sum(int(conn.edge.getLastStepHaltingNumber(e["edge_id"])) for e in j["incoming_edges"])
            dec = (junction_decisions or {}).get(jid, {})
            j_ticks.append(
                {
                    "id": jid,
                    "lat": j["lat"],
                    "lon": j["lon"],
                    "phase": phase_idx,
                    "signal_state": dec.get("signal_state", sig_state),
                    "elapsed_sec": dec.get("elapsed_sec", 0),
                    "pcu_queue_in": dec.get("pcu_queue_in", round(float(j_halting), 2)),
                    "exit_occ": exit_occ_by_j[jid],
                    "ped_wait_sec": dec.get("ped_wait_sec", 0.0),
                    "decision_reason": dec.get("decision_reason", "WEBSTER_FIXED"),
                    "sensor_health": dec.get("sensor_health", "HEALTHY"),
                    "evp_state": dec.get("evp_state", "NORMAL"),
                }
            )

        elapsed_hr = max(sim_time / 3600.0, 1e-6)
        avg_wait = sum(self.veh_max_wait.values()) / max(1, len(self.veh_max_wait))
        max_ped = max(self.ped_max_wait.values()) if self.ped_max_wait else 0.0

        tick = {
            "run_id": self.run_id,
            "controller": self.controller,
            "scenario": self.scenario,
            "sim_time": int(sim_time),
            "mode": "fixed" if "fixed" in self.controller or "webster" in self.controller else "pravah",
            "faults": self.fault_config,
            "junctions": j_ticks,
            "ambulance": ambulance_state
            or {"active": False, "id": None, "eta_sec": None, "t_flush_sec": None, "lat": None, "lon": None},
            "kpis": {
                "avg_wait_sec": _safe_float(avg_wait),
                "mean_queue_veh": _safe_float(mean_q_per_edge),
                "max_ped_delay_sec": _safe_float(max_ped),
                "throughput_vph": _safe_float(self.arrived_total / elapsed_hr),
            },
        }
        self.timeseries.append(tick)
        return tick

    def summarize(self) -> dict[str, object]:
        avg_wait = sum(self.veh_max_wait.values()) / max(1, len(self.veh_max_wait))
        mean_q = sum(self.step_mean_queues_veh) / max(1, len(self.step_mean_queues_veh))
        avg_ped = sum(self.ped_max_wait.values()) / max(1, len(self.ped_max_wait))
        max_ped = max(self.ped_max_wait.values()) if self.ped_max_wait else 0.0
        duration_hr = max(self.duration_sec / 3600.0, 1e-6)
        never_entered = max(0, self.vehicles_loaded - self.departed_total)
        never_finished = max(0, self.departed_total - self.arrived_total)

        return {
            "run_id": self.run_id,
            "controller": self.controller,
            "scenario": self.scenario,
            "seed": self.seed,
            "duration_sec": self.duration_sec,
            "fault_config": self.fault_config,
            "metrics": {
                "avg_waiting_time_sec": _safe_float(avg_wait),
                "mean_queue_length_veh": _safe_float(mean_q),
                "max_queue_length_m": _safe_float(self.max_queue_m),
                "avg_pedestrian_delay_sec": _safe_float(avg_ped),
                "max_pedestrian_delay_sec": _safe_float(max_ped),
                "throughput_veh_per_hr": _safe_float(self.arrived_total / duration_hr),
                "spillback_lockup_seconds": int(self.spillback_lockup_seconds),
                "emergency_travel_time_sec": self.emergency_travel_time_sec,
                # Integrity counts (Plan Fix #2 / Blueprint Fix #9)
                "vehicles_loaded": int(self.vehicles_loaded),
                "vehicles_departed": int(self.departed_total),
                "vehicles_arrived": int(self.arrived_total),
                "vehicles_teleported": int(self.teleported_total),
                "vehicles_never_entered": int(never_entered),
                "vehicles_never_finished": int(never_finished),
            },
        }


def run_webster_baseline(
    scenario: str,
    seed: int = 42,
    duration: int = 3600,
    save_timeseries: bool = True,
) -> tuple[dict[str, object], list[dict[str, object]]]:
    route_file = SCENARIOS_DIR / f"{scenario}_seed_{seed}.rou.xml"
    if not route_file.exists():
        generate_route_file(scenario, seed, duration=duration, output_path=route_file)
    if not WEBSTER_TLS_FILE.exists():
        generate_webster_tls_file(WEBSTER_TLS_FILE)

    veh_loaded = _count_route_vehicles(route_file)
    run_id = f"baseline_{scenario}_seed{seed}"
    logger = MetricsLogger(
        run_id=run_id,
        controller="webster_fixed",
        scenario=scenario,
        seed=seed,
        duration_sec=duration,
        vehicles_loaded=veh_loaded,
    )

    with SumoRunner(label=run_id) as runner:
        runner.start(route_file=route_file, seed=seed, gui=False, tls_file=WEBSTER_TLS_FILE)
        conn = runner.get_connection()
        for j in logger.meta["junctions"]:
            conn.trafficlight.setProgram(j["sumo_tls_id"], "webster_fixed")
        for _ in range(duration):
            sim_t = runner.step()
            logger.record_step(conn, sim_t, capture_tick=save_timeseries)

    summary = logger.summarize()
    BENCHMARKS_DIR.mkdir(parents=True, exist_ok=True)
    if save_timeseries:
        ts_path = BENCHMARKS_DIR / f"{run_id}_timeseries.json"
        ts_path.write_text(json.dumps(logger.timeseries), encoding="utf-8")
        print(f"[metrics_logger] Saved timeseries ({len(logger.timeseries)} ticks) -> {ts_path.name}")

    m = summary["metrics"]
    print(
        f"[baseline] {scenario} seed={seed} | wait={m['avg_waiting_time_sec']}s "
        f"q={m['mean_queue_length_veh']}veh max_q={m['max_queue_length_m']}m "
        f"ped_avg={m['avg_pedestrian_delay_sec']}s ped_max={m['max_pedestrian_delay_sec']}s "
        f"tput={m['throughput_veh_per_hr']}vph | loaded={m['vehicles_loaded']} "
        f"dep={m['vehicles_departed']} arr={m['vehicles_arrived']} "
        f"tele={m['vehicles_teleported']} never_in={m['vehicles_never_entered']} "
        f"never_fin={m['vehicles_never_finished']}"
    )
    return summary, logger.timeseries


def main() -> None:
    parser = argparse.ArgumentParser(description="Run Webster fixed-time baseline and log SC-2 KPIs.")
    parser.add_argument("--scenarios", nargs="+", default=["offpeak", "peak", "event"])
    parser.add_argument("--seed", type=int, default=42)
    parser.add_argument("--duration", type=int, default=3600)
    parser.add_argument("--write-sample-tick", action="store_true")
    args = parser.parse_args()

    results: list[dict[str, object]] = []
    peak_timeseries: list[dict[str, object]] = []
    for scenario in args.scenarios:
        summary, ts = run_webster_baseline(scenario, seed=args.seed, duration=args.duration)
        results.append(summary)
        if scenario == "peak":
            peak_timeseries = ts

    BENCHMARKS_DIR.mkdir(parents=True, exist_ok=True)
    summary_path = BENCHMARKS_DIR / "baseline_summary.json"
    summary_path.write_text(json.dumps(results, indent=2), encoding="utf-8")
    print(f"[metrics_logger] Saved baseline summary -> {summary_path}")

    if args.write_sample_tick and peak_timeseries:
        # Pick 30 active ticks after queues have built up (t=600..629s)
        sample = peak_timeseries[599:629] if len(peak_timeseries) >= 629 else peak_timeseries[:30]
        DATA_DIR.mkdir(parents=True, exist_ok=True)
        sample_path = DATA_DIR / "sample_tick.json"
        sample_path.write_text(json.dumps(sample, indent=2), encoding="utf-8")
        print(f"[metrics_logger] Saved UI fixture ({len(sample)} ticks) -> {sample_path}")


if __name__ == "__main__":
    main()
