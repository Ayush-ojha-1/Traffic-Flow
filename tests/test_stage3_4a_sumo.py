"""Stage 3 and 4A checks on the real corridor in SUMO."""

import dataclasses
import random
import sys
from concurrent.futures import ProcessPoolExecutor
from pathlib import Path

import pytest

ROOT = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(ROOT))

from engine.config import CORRIDOR_SUMOCFG, WEBSTER_TLS_FILE
from engine.control.controller import AdaptiveController
from engine.sim.traci_runner import SumoRunner
from simulation.scenarios.generate_demand import generate_route_file

DURATION = 900
SEED = 11
TLS = {"J1": "1001", "J2": "1004", "J3": "1007", "J4": "1010"}


def make_fault(kind):
    rng = random.Random(1)

    def break_lane(reading):
        if reading.junction_id == "J2" and kind == "j2_down":
            down = True
        else:
            down = kind == "drop30" and rng.random() < 0.3
        if not down:
            return reading
        return dataclasses.replace(reading, count=None, halting=None, jam_m=None, occupancy=None)

    def fault(snap):
        snap.lanes_in = {k: break_lane(v) for k, v in snap.lanes_in.items()}
        snap.lanes_out = {k: break_lane(v) for k, v in snap.lanes_out.items()}
        return snap

    return fault


def drive(job):
    kind, route_file = job
    log = []
    fault = make_fault(kind) if kind in ("drop30", "j2_down") else None
    evp = None
    if kind == "evp":
        def evp(now, queues):
            return {"J2": {"phase": 1, "state": "QUEUE_FLUSH"}} if 300 <= now < 400 else None

    with SumoRunner(CORRIDOR_SUMOCFG, label=f"test_{kind}") as runner:
        runner.start(route_file=route_file, seed=SEED, tls_file=WEBSTER_TLS_FILE, extra_args=["--no-warnings"])
        conn = runner.get_connection()
        brain = AdaptiveController(conn, fault_fn=fault, evp_override=evp)
        for step in range(DURATION):
            if kind == "blocked" and step == 60:
                # two parked cars close the road from J2 to J3
                conn.route.add("park", ["5002"])
                for lane in (1, 2):
                    conn.vehicle.add(f"park{lane}", "park", typeID="car", departLane=str(lane), departPos="140")
                    conn.vehicle.setStop(f"park{lane}", "5002", pos=165, laneIndex=lane, duration=5000)
            now = runner.step()
            out = brain.step(now)
            lights = {j: conn.trafficlight.getRedYellowGreenState(t) for j, t in TLS.items()}
            log.append((out, lights))
    return kind, log


@pytest.fixture(scope="module")
def runs(tmp_path_factory):
    route_file = tmp_path_factory.mktemp("routes") / "peak.rou.xml"
    generate_route_file("peak", SEED, duration=DURATION, output_path=route_file)
    kinds = ["plain", "again", "drop30", "j2_down", "evp", "blocked"]
    with ProcessPoolExecutor(6) as pool:
        return dict(pool.map(drive, [(k, route_file) for k in kinds]))


def stretches(log, jid):
    """List of [state, phase, seconds] in order, first and last one dropped."""
    out = []
    for decisions, _ in log:
        d = decisions[jid]
        key = [d["signal_state"], d["phase"]]
        if out and out[-1][:2] == key:
            out[-1][2] += 1
        else:
            out.append(key + [1])
    return out[1:-1]


@pytest.mark.parametrize("kind", ["plain", "drop30", "j2_down", "evp", "blocked"])
def test_signal_order_and_lengths(runs, kind):
    for jid in TLS:
        parts = stretches(runs[kind], jid)
        assert len(parts) > 6
        for a, b in zip(parts, parts[1:]):
            assert (a[0], b[0]) in {("GREEN", "YELLOW"), ("YELLOW", "ALL_RED"), ("ALL_RED", "GREEN")}
        for state, _, seconds in parts:
            if state == "YELLOW":
                assert seconds == 3
            elif state == "ALL_RED":
                assert seconds == 2
            elif kind != "evp":
                assert 10 <= seconds <= 60


@pytest.mark.parametrize("kind", ["plain", "drop30", "j2_down", "evp", "blocked"])
def test_lights_on_the_street(runs, kind):
    """Check what SUMO really shows, link by link."""
    for jid in TLS:
        for (_, before), (_, after) in zip(runs[kind], runs[kind][1:]):
            for i, (a, b) in enumerate(zip(before[jid], after[jid])):
                if i < 14:
                    assert not (a in "Gg" and b == "r"), "green went to red without yellow"
                    assert not (a == "y" and b in "Gg")


@pytest.mark.parametrize("kind", ["plain", "drop30", "j2_down", "blocked"])
def test_walk_wait_stays_under_90(runs, kind):
    assert max(d["ped_wait_sec"] for out, _ in runs[kind] for d in out.values()) <= 90


def test_same_seed_same_result(runs):
    assert runs["plain"] == runs["again"]


def test_blocked_exit_gets_no_green(runs):
    # links 11 and 12 at J2 go straight into road 5002, 10 s covers minimum green
    blocked_for = 0
    checked = 0
    for out, lights in runs["blocked"]:
        blocked_for = blocked_for + 1 if "5002" in out["J2"]["blocked_exits"] else 0
        if blocked_for > 15:
            checked += 1
            assert lights["J2"][11] not in "Gg" and lights["J2"][12] not in "Gg"
    assert checked > 100
    reasons = {out["J2"]["decision_reason"] for out, _ in runs["blocked"]}
    assert "SPILLBACK_BLOCK" in reasons


def test_blocked_road_does_not_stop_the_other_way(runs):
    seen = [l["J2"][4] for out, l in runs["blocked"] if "5002" in out["J2"]["blocked_exits"]]
    assert "G" in seen


def test_ambulance_request_is_served(runs):
    window = [out["J2"] for out, _ in runs["evp"][330:395]]
    assert all(d["phase"] == 1 and d["signal_state"] == "GREEN" for d in window)
    assert all(d["evp_state"] == "QUEUE_FLUSH" for d in window)
    assert runs["evp"][500][0]["J2"]["evp_state"] == "NORMAL"


def test_dead_sensors_are_reported(runs):
    assert all(out["J2"]["sensor_health"] == "ESTIMATED_FALLBACK" for out, _ in runs["j2_down"])
    assert all(out["J2"]["sensor_health"] == "HEALTHY" for out, _ in runs["plain"])
