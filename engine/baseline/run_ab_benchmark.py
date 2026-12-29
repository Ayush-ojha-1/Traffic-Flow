"""Webster fixed time against Pravah on the same traffic and the same seeds.

    python -m engine.baseline.run_ab_benchmark                 full run, 45 simulations
    python -m engine.baseline.run_ab_benchmark --seeds 42 --scenarios peak --out test.json

Controllers: webster_fixed, pravah, pravah_no_wave (same controller, green wave off).
"""

from __future__ import annotations

import argparse
import json
import statistics
import sys
import tempfile
import xml.etree.ElementTree as ET
from concurrent.futures import ProcessPoolExecutor
from pathlib import Path

PROJECT_ROOT = Path(__file__).resolve().parent.parent.parent
if str(PROJECT_ROOT) not in sys.path:
    sys.path.insert(0, str(PROJECT_ROOT))

from engine.config import BENCHMARKS_DIR, EVAL_SEEDS, SCENARIOS_DIR, WEBSTER_TLS_FILE  # noqa: E402
from engine.control.controller import AdaptiveController, ControlSettings  # noqa: E402
from engine.sim.metrics_logger import MetricsLogger  # noqa: E402
from engine.sim.traci_runner import SumoRunner  # noqa: E402
from simulation.scenarios.generate_demand import generate_route_file  # noqa: E402

CONTROLLERS = ("webster_fixed", "pravah", "pravah_no_wave")
SCENARIOS = ("peak", "offpeak", "event")
MAIN_ROAD_LINKS = {"5001", "5002", "5003"}  # the three roads between J1 and J4


def route_path(scenario: str, seed: int, duration: int) -> Path:
    if duration == 3600:
        return SCENARIOS_DIR / f"{scenario}_seed_{seed}.rou.xml"
    return SCENARIOS_DIR / f"{scenario}_seed_{seed}_{duration}s.rou.xml"


def read_trips(trip_file: Path, route_file: Path) -> dict[str, float]:
    """Numbers the KPI logger does not have.

    The logger's average wait only looks at the last 100 s of each vehicle (SUMO's
    default waiting time memory), so long waits are cut off. The trip file has the full
    wait, and also the time a vehicle stood outside because the entry road was full.
    """
    corridor = set()
    vehicles = ET.parse(route_file).getroot().findall("vehicle")
    for veh in vehicles:
        edges = veh.find("route").get("edges").split()
        if sum(e.lstrip("-") in MAIN_ROAD_LINKS for e in edges) >= 2:
            corridor.add(veh.get("id"))

    trips = ET.parse(trip_file).getroot().findall("tripinfo")
    stops = [int(t.get("waitingCount")) for t in trips]
    corridor_stops = [int(t.get("waitingCount")) for t in trips if t.get("id") in corridor]
    waits = [float(t.get("waitingTime")) for t in trips]
    delay = [float(t.get("departDelay")) for t in trips]
    return {
        "avg_full_wait_sec": round(statistics.fmean(waits), 3),
        "stops_per_vehicle": round(statistics.fmean(stops), 3),
        "stops_per_corridor_vehicle": round(statistics.fmean(corridor_stops), 3),
        "avg_entry_delay_sec": round(statistics.fmean(delay), 3),
    }


def run_one(
    controller: str,
    scenario: str,
    seed: int,
    duration: int = 3600,
    fault_fn=None,
    fault_config: dict | None = None,
    save_timeseries: bool = False,
) -> dict[str, object]:
    route_file = route_path(scenario, seed, duration)
    if not route_file.exists():
        generate_route_file(scenario, seed, duration=duration, output_path=route_file)
    loaded = len(ET.parse(route_file).getroot().findall("vehicle"))
    run_id = f"{controller}_{scenario}_seed{seed}"
    logger = MetricsLogger(run_id, controller, scenario, seed, duration, loaded, fault_config)
    longest_red = 0

    with tempfile.TemporaryDirectory() as tmp:
        trip_file = Path(tmp) / "trips.xml"
        with SumoRunner(label=run_id) as runner:
            runner.start(
                route_file=route_file,
                seed=seed,
                tls_file=WEBSTER_TLS_FILE,
                extra_args=[
                    "--no-warnings",
                    "--tripinfo-output", str(trip_file),
                    "--tripinfo-output.write-unfinished",
                ],
            )
            conn = runner.get_connection()
            brain = None
            if controller == "webster_fixed":
                for j in logger.meta["junctions"]:
                    conn.trafficlight.setProgram(j["sumo_tls_id"], "webster_fixed")
            else:
                settings = ControlSettings(green_wave=controller != "pravah_no_wave")
                brain = AdaptiveController(conn, fault_fn=fault_fn, settings=settings)

            for _ in range(duration):
                now = runner.step()
                decisions = brain.step(now) if brain else None
                if decisions:
                    longest_red = max(longest_red, *(d["ped_wait_sec"] for d in decisions.values()))
                logger.record_step(conn, now, decisions, capture_tick=save_timeseries)
        extra = read_trips(trip_file, route_file)

    result = logger.summarize()
    result["metrics"].update(extra)
    # wait for a walk signal as the controller saw it, not known for the fixed plan
    result["metrics"]["max_walk_signal_wait_sec"] = longest_red if brain else None
    if save_timeseries:
        path = BENCHMARKS_DIR / f"{run_id}_timeseries.json"
        path.write_text(json.dumps(logger.timeseries), encoding="utf-8")
    return result


def _run_job(job: tuple) -> dict[str, object]:
    controller, scenario, seed, duration, save = job
    return run_one(controller, scenario, seed, duration, save_timeseries=save)


def summarize(runs: list[dict]) -> list[dict[str, object]]:
    """Mean and spread per scenario and controller, plus the change against Webster."""
    groups: dict[tuple[str, str], list[dict]] = {}
    for run in runs:
        groups.setdefault((run["scenario"], run["controller"]), []).append(run["metrics"])

    rows = []
    for (scenario, controller), metrics in groups.items():
        base = groups.get((scenario, "webster_fixed"))
        row = {"scenario": scenario, "controller": controller, "seeds": len(metrics)}
        row["mean"], row["std"], row["change_vs_webster_pct"] = {}, {}, {}
        for key in metrics[0]:
            values = [m[key] for m in metrics]
            if any(v is None for v in values):
                continue
            mean = statistics.fmean(values)
            row["mean"][key] = round(mean, 3)
            row["std"][key] = round(statistics.stdev(values), 3) if len(values) > 1 else 0.0
            if base and controller != "webster_fixed" and base[0].get(key) is not None:
                before = statistics.fmean(m[key] for m in base)
                if before:
                    row["change_vs_webster_pct"][key] = round(100 * (mean - before) / before, 1)
        rows.append(row)
    return rows


def main() -> None:
    parser = argparse.ArgumentParser(description="Fixed time vs Pravah benchmark.")
    parser.add_argument("--controllers", nargs="+", default=list(CONTROLLERS), choices=CONTROLLERS)
    parser.add_argument("--scenarios", nargs="+", default=list(SCENARIOS), choices=SCENARIOS)
    parser.add_argument("--seeds", nargs="+", type=int, default=list(EVAL_SEEDS))
    parser.add_argument("--duration", type=int, default=3600)
    parser.add_argument("--workers", type=int, default=6)
    parser.add_argument("--save-timeseries", action="store_true")
    parser.add_argument("--out", default="final_results.json", help="file name in data/benchmarks")
    args = parser.parse_args()

    # make the traffic files first, so parallel runs never write the same file
    for scenario in args.scenarios:
        for seed in args.seeds:
            path = route_path(scenario, seed, args.duration)
            if not path.exists():
                generate_route_file(scenario, seed, duration=args.duration, output_path=path)

    jobs = [
        (c, sc, seed, args.duration, args.save_timeseries)
        for sc in args.scenarios for c in args.controllers for seed in args.seeds
    ]
    runs = []
    with ProcessPoolExecutor(max_workers=args.workers) as pool:
        for run in pool.map(_run_job, jobs):
            runs.append(run)
            m = run["metrics"]
            print(
                f"{run['run_id']}: wait={m['avg_waiting_time_sec']} full_wait={m['avg_full_wait_sec']} queue={m['mean_queue_length_veh']} "
                f"ped_avg={m['avg_pedestrian_delay_sec']} ped_max={m['max_pedestrian_delay_sec']} "
                f"arrived={m['vehicles_arrived']} never_in={m['vehicles_never_entered']} "
                f"teleported={m['vehicles_teleported']}",
                flush=True,
            )

    BENCHMARKS_DIR.mkdir(parents=True, exist_ok=True)
    out = BENCHMARKS_DIR / args.out
    out.write_text(json.dumps({"summary": summarize(runs), "runs": runs}, indent=2), encoding="utf-8")
    print(f"saved {out}")


if __name__ == "__main__":
    main()
