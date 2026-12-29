"""Reads the virtual E1 loops and E2 cameras. This is all the controller can see.

SUMO calls the controller side is allowed to use:
  inductionloop: LAST_STEP_VEHICLE_DATA (length of each vehicle over the loop)
  lanearea: LAST_STEP_VEHICLE_NUMBER, LAST_STEP_VEHICLE_HALTING_NUMBER,
            JAM_LENGTH_METERS, LAST_STEP_OCCUPANCY
  trafficlight.getServedPersonCount (works like the push button at a crossing)

No vehicle.*, person.*, edge.* or lane.* calls. Those give the true state of the
simulation and only the KPI logger may use them.
"""

from __future__ import annotations

from dataclasses import dataclass, field

import traci.constants as tc

HEALTHY = "HEALTHY"
NOISY_FILTERED = "NOISY_FILTERED"
ESTIMATED_FALLBACK = "ESTIMATED_FALLBACK"

E2_VARS = (
    tc.LAST_STEP_VEHICLE_NUMBER,
    tc.LAST_STEP_VEHICLE_HALTING_NUMBER,
    tc.JAM_LENGTH_METERS,
    tc.LAST_STEP_OCCUPANCY,
)


@dataclass
class LaneReading:
    """One E2 camera for one second. A value of None means the sensor is down."""

    det_id: str
    junction_id: str
    edge_id: str
    lane_index: int
    count: float | None
    halting: float | None
    jam_m: float | None
    occupancy: float | None  # 0 to 1
    health: str = HEALTHY
    est_pcu: float | None = None  # a fallback estimator can fill this in


@dataclass
class LoopReading:
    """Lengths (m) of the vehicles that left the stop line loop this second."""

    det_id: str
    junction_id: str
    edge_id: str
    lane_index: int
    lengths: tuple[float, ...] | None
    health: str = HEALTHY


@dataclass
class DetectorSnapshot:
    sim_time: float
    lanes_in: dict[str, LaneReading] = field(default_factory=dict)
    lanes_out: dict[str, LaneReading] = field(default_factory=dict)
    loops: dict[str, LoopReading] = field(default_factory=dict)
    # junction id -> [waiting for phase 0 walk, waiting for phase 1 walk]
    ped_calls: dict[str, list[bool]] = field(default_factory=dict)


def split_detector_id(det_id: str, prefix: str) -> tuple[str, int]:
    """e2_in_J1_-5001_l2 with prefix e2_in_J1_ gives (-5001, 2)."""
    edge_id, lane = det_id[len(prefix):].rsplit("_l", 1)
    return edge_id, int(lane)


class DetectorReader:
    def __init__(self, conn, junctions: list[dict], walk_phases: dict[str, list[int]]) -> None:
        self.conn = conn
        self.junctions = junctions
        self.walk_phases = walk_phases
        self.places: dict[str, tuple[str, str, int]] = {}

        for j in junctions:
            jid = j["id"]
            dets = j["detectors"]
            for kind, ids in (("e1", dets["e1"]), ("e2_in", dets["e2_in"]), ("e2_out", dets["e2_out"])):
                for det_id in ids:
                    edge_id, lane = split_detector_id(det_id, f"{kind}_{jid}_")
                    self.places[det_id] = (jid, edge_id, lane)
                    if kind == "e1":
                        conn.inductionloop.subscribe(det_id, [tc.LAST_STEP_VEHICLE_DATA])
                    else:
                        conn.lanearea.subscribe(det_id, list(E2_VARS))

    def read_all(self, sim_time: float) -> DetectorSnapshot:
        snap = DetectorSnapshot(sim_time=sim_time)
        cameras = self.conn.lanearea.getAllSubscriptionResults()
        loops = self.conn.inductionloop.getAllSubscriptionResults()

        for j in self.junctions:
            jid = j["id"]
            for det_id in j["detectors"]["e2_in"]:
                snap.lanes_in[det_id] = self._lane_reading(det_id, cameras[det_id])
            for det_id in j["detectors"]["e2_out"]:
                snap.lanes_out[det_id] = self._lane_reading(det_id, cameras[det_id])
            for det_id in j["detectors"]["e1"]:
                _, edge_id, lane = self.places[det_id]
                data = loops[det_id][tc.LAST_STEP_VEHICLE_DATA]
                # a stopped vehicle shows up every second, so count it only when it leaves
                left = tuple(float(v[1]) for v in data if v[3] >= 0)
                snap.loops[det_id] = LoopReading(det_id, jid, edge_id, lane, left)
            snap.ped_calls[jid] = [
                self.conn.trafficlight.getServedPersonCount(j["sumo_tls_id"], phase) > 0
                for phase in self.walk_phases[jid]
            ]
        return snap

    def _lane_reading(self, det_id: str, values: dict) -> LaneReading:
        jid, edge_id, lane = self.places[det_id]
        return LaneReading(
            det_id=det_id,
            junction_id=jid,
            edge_id=edge_id,
            lane_index=lane,
            count=float(values[tc.LAST_STEP_VEHICLE_NUMBER]),
            halting=float(values[tc.LAST_STEP_VEHICLE_HALTING_NUMBER]),
            jam_m=max(0.0, float(values[tc.JAM_LENGTH_METERS])),
            occupancy=min(1.0, max(0.0, float(values[tc.LAST_STEP_OCCUPANCY]) / 100.0)),
        )
