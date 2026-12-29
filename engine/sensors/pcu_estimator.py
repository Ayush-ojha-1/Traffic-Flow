"""Turns raw detector counts into PCU queues and exit road blocking."""

from __future__ import annotations

from collections import deque
from dataclasses import dataclass, field

from engine.config import (
    DEFAULT_MODAL_SPLIT,
    PCU_WEIGHTS,
    SPILLBACK_EXIT_JAM_FRACTION,
    SPILLBACK_EXIT_MIN_JAM_M,
)
from engine.sensors.detector_reader import (
    ESTIMATED_FALLBACK,
    HEALTHY,
    NOISY_FILTERED,
    DetectorSnapshot,
    LaneReading,
)

# upper length limit (m) for each class, from the sizes in vtypes.add.xml
LENGTH_CLASSES = (
    (2.3, "two_wheeler"),
    (3.4, "auto_rickshaw"),
    (4.8, "car"),
    (7.0, "ambulance"),
    (99.0, "bus"),
)

MIX_WINDOW = 30  # vehicles remembered per approach
MIX_PRIOR = 10  # how many "average" vehicles the default mix counts for
RELEASE_FRACTION = 0.45  # a blocked exit opens again once the jam is this short
EXIT_CAMERA_M = 150.0

AVERAGE_PCU = sum(DEFAULT_MODAL_SPLIT[k] * PCU_WEIGHTS[k] for k in DEFAULT_MODAL_SPLIT)


def pcu_from_length(length_m: float) -> float:
    for limit, vclass in LENGTH_CLASSES:
        if length_m <= limit:
            return PCU_WEIGHTS[vclass]
    return PCU_WEIGHTS["bus"]


@dataclass
class QueueState:
    sim_time: float
    lane_queue: dict[tuple[str, int], float] = field(default_factory=dict)  # incoming, PCU
    exit_queue: dict[tuple[str, int], float] = field(default_factory=dict)  # first 150 m, PCU
    edge_queue: dict[str, float] = field(default_factory=dict)  # incoming, PCU
    exit_occ: dict[str, float] = field(default_factory=dict)
    exit_jam: dict[str, float] = field(default_factory=dict)  # jam length / camera length
    blocked_exits: set[str] = field(default_factory=set)
    crossed: dict[str, int] = field(default_factory=dict)  # vehicles over the stop line
    health: dict[str, str] = field(default_factory=dict)  # per junction


class PcuEstimator:
    def __init__(self, junctions: list[dict], moving_weight: float) -> None:
        self.moving_weight = moving_weight
        self.mix: dict[str, deque] = {}
        self.last_good: dict[str, LaneReading] = {}
        self.blocked: set[str] = set()
        self.exit_length: dict[str, float] = {}
        for j in junctions:
            for edge in j["incoming_edges"]:
                self.mix[edge["edge_id"]] = deque(maxlen=MIX_WINDOW)
            for edge in j["exit_edges"]:
                self.exit_length[edge["edge_id"]] = min(EXIT_CAMERA_M, float(edge["length_m"]))

    def mean_pcu(self, edge_id: str) -> float:
        """Average PCU per vehicle lately seen on this approach."""
        seen = self.mix.get(edge_id, ())
        return (sum(seen) + MIX_PRIOR * AVERAGE_PCU) / (len(seen) + MIX_PRIOR)

    def compute(self, snap: DetectorSnapshot) -> QueueState:
        state = QueueState(sim_time=snap.sim_time)

        for loop in snap.loops.values():
            lengths = loop.lengths or ()
            self.mix[loop.edge_id].extend(pcu_from_length(x) for x in lengths)
            state.crossed[loop.edge_id] = state.crossed.get(loop.edge_id, 0) + len(lengths)
            self._note_health(state, loop.junction_id, loop.health, loop.lengths is None)

        for raw in snap.lanes_in.values():
            lane = self._usable(raw)
            queue = self._pcu(lane, self.moving_weight)
            state.lane_queue[(lane.edge_id, lane.lane_index)] = queue
            state.edge_queue[lane.edge_id] = state.edge_queue.get(lane.edge_id, 0.0) + queue
            self._note_health(state, raw.junction_id, raw.health, self._is_down(raw))

        for raw in snap.lanes_out.values():
            lane = self._usable(raw)
            edge_id = lane.edge_id
            state.exit_queue[(edge_id, lane.lane_index)] = self._pcu(lane, 0.0)
            jam = (lane.jam_m or 0.0) / self.exit_length[edge_id]
            state.exit_jam[edge_id] = max(jam, state.exit_jam.get(edge_id, 0.0))
            state.exit_occ[edge_id] = max(lane.occupancy or 0.0, state.exit_occ.get(edge_id, 0.0))
            self._note_health(state, raw.junction_id, raw.health, self._is_down(raw))

        for edge_id, jam in state.exit_jam.items():
            jam_m = jam * self.exit_length[edge_id]
            if jam >= SPILLBACK_EXIT_JAM_FRACTION and jam_m >= SPILLBACK_EXIT_MIN_JAM_M:
                self.blocked.add(edge_id)
            elif jam < RELEASE_FRACTION:
                self.blocked.discard(edge_id)
        state.blocked_exits = set(self.blocked)
        return state

    def _pcu(self, lane: LaneReading, moving_weight: float) -> float:
        if lane.est_pcu is not None:
            return max(0.0, lane.est_pcu)
        halting = max(0.0, lane.halting or 0.0)
        moving = max(0.0, (lane.count or 0.0) - halting)
        return (halting + moving_weight * moving) * self.mean_pcu(lane.edge_id)

    @staticmethod
    def _is_down(lane: LaneReading) -> bool:
        values = (lane.count, lane.halting, lane.jam_m, lane.occupancy)
        # x != x is only true for NaN
        return any(v is None or v != v for v in values)

    def _usable(self, lane: LaneReading) -> LaneReading:
        """If a camera is down and nobody filled it in, keep using its last good reading."""
        if not self._is_down(lane):
            self.last_good[lane.det_id] = lane
            return lane
        old = self.last_good.get(lane.det_id)
        return LaneReading(
            det_id=lane.det_id,
            junction_id=lane.junction_id,
            edge_id=lane.edge_id,
            lane_index=lane.lane_index,
            count=old.count if old else 0.0,
            halting=old.halting if old else 0.0,
            jam_m=old.jam_m if old else 0.0,
            occupancy=old.occupancy if old else 0.0,
            est_pcu=lane.est_pcu,
        )

    @staticmethod
    def _note_health(state: QueueState, jid: str, health: str, down: bool) -> None:
        rank = {HEALTHY: 0, NOISY_FILTERED: 1, ESTIMATED_FALLBACK: 2}
        if down:
            health = ESTIMATED_FALLBACK
        if rank[health] >= rank[state.health.get(jid, HEALTHY)]:
            state.health[jid] = health
