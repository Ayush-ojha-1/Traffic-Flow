"""The adaptive controller. Call step() once per simulated second.

Rule order, first match wins (same as RULE_PRIORITY_ORDER in config.py):
  1. yellow and all-red always finish
  2. minimum green
  3. exit road full: those movements stay red
  4. ambulance request
  5. pedestrian waiting 70 s or more
  6. maximum green, then max-pressure plus the green wave bonus

Two optional hooks, both None by default:
  fault_fn(snapshot) returns a snapshot
      Runs between the detectors and the PCU step. For a dead sensor set its values to
      None. A fallback can put its own queue in est_pcu and must set health.
  evp_override(sim_time, edge_queue) returns None or {"J2": {"phase": 0, "state": "QUEUE_FLUSH"}}
      edge_queue is the PCU queue per incoming edge. phase 0 is the main road and 1 is
      the side road, or use controller.phase_for_edge(). While the request is active the
      ambulance green may run past 60 s.
"""

from __future__ import annotations

import json
from collections import deque
from dataclasses import dataclass
from typing import Callable

import sumolib
import traci

from engine.config import CORRIDOR_METADATA_FILE, CORRIDOR_NET_FILE, PED_OVERRIDE_TRIGGER_SEC
from engine.control.green_wave import GreenWave
from engine.control.max_pressure import (
    Movement,
    blocked_links,
    phase_open,
    phase_pressure,
    set_shares,
    worst_exit,
)
from engine.control.signal_safety import GREEN, STAGES, SignalSafety
from engine.sensors.detector_reader import DetectorReader
from engine.sensors.pcu_estimator import PcuEstimator, QueueState

PROGRAM_ID = "pravah_adaptive"
FLOW_WINDOW_SEC = 8
FULL_FLOW_PCU_SEC = 0.5  # 1800 PCU per hour per lane, as in webster.py


@dataclass
class ControlSettings:
    """Tuned on seeds 11, 22, 33, 44 and 55. The evaluation seeds were not used."""

    moving_weight: float = 0.0  # how much a moving vehicle counts compared to a stopped one
    switch_ratio: float = 1.5  # the other phase must be this much stronger
    switch_extra: float = 5.0  # plus this many PCU, to pay for the lost time
    flow_weight: float = 1.0  # how much a weak discharge lowers the running phase
    green_wave: bool = True


class AdaptiveController:
    def __init__(
        self,
        conn,
        fault_fn: Callable | None = None,
        evp_override: Callable | None = None,
        settings: ControlSettings | None = None,
    ) -> None:
        self.conn = conn
        self.fault_fn = fault_fn
        self.evp_override = evp_override
        self.settings = settings or ControlSettings()

        meta = json.loads(CORRIDOR_METADATA_FILE.read_text(encoding="utf-8"))
        self.junctions = meta["junctions"]
        net = sumolib.net.readNet(str(CORRIDOR_NET_FILE), withInternal=False)

        self.signals: dict[str, SignalSafety] = {}
        self.movements: dict[str, list[Movement]] = {}
        self.sent: dict[str, list[str]] = {}
        self.reasons: dict[str, str] = {}
        for j in self.junctions:
            self._set_up_junction(j, net)

        walk_phases = {j["id"]: [0, len(STAGES)] for j in self.junctions}
        self.reader = DetectorReader(conn, self.junctions, walk_phases)
        self.estimator = PcuEstimator(self.junctions, self.settings.moving_weight)
        self.wave = GreenWave(self.junctions, meta["corridor_links"])
        self.lanes = {e["edge_id"]: e["num_lanes"] for j in self.junctions for e in j["incoming_edges"]}
        self.flow = {edge: deque(maxlen=FLOW_WINDOW_SEC) for edge in self.lanes}

    def _set_up_junction(self, j: dict, net) -> None:
        jid = j["id"]
        crossings = len(j["crosswalks"])
        # the network plan has the main road green first, then the side road green
        greens = [
            p["state"] for p in j["tls_phases"]
            if p["type"] == "GREEN" and "G" in p["state"][-crossings:]
        ]
        vehicle_links = len(greens[0]) - crossings
        signal = SignalSafety(greens[:2], vehicle_links)

        movements = []
        for edge in j["incoming_edges"]:
            for conns in net.getEdge(edge["edge_id"]).getOutgoing().values():
                for c in conns:
                    link = c.getTLLinkIndex()
                    if link < 0 or link >= vehicle_links:
                        continue
                    phase = 0 if greens[0][link] in "Gg" else 1
                    movements.append(
                        Movement(
                            link=link,
                            phase=phase,
                            from_edge=c.getFrom().getID(),
                            from_lane=c.getFromLane().getIndex(),
                            to_edge=c.getTo().getID(),
                            to_lane=c.getToLane().getIndex(),
                            direction=c.getDirection(),
                        )
                    )
        set_shares(movements)

        self.signals[jid] = signal
        self.movements[jid] = movements
        self.reasons[jid] = "MIN_GREEN"
        self.sent[jid] = self._plain_program(signal)
        self._send_program(j["sumo_tls_id"], self.sent[jid])
        self.conn.trafficlight.setPhase(j["sumo_tls_id"], 0)

    @staticmethod
    def _plain_program(signal: SignalSafety) -> list[str]:
        states = []
        for phase in range(2):
            for stage in STAGES:
                probe = SignalSafety(signal.green_states, signal.vehicle_links)
                probe.phase = phase
                probe.stage = stage
                states.append(probe.state_string())
        return states

    def _send_program(self, tls_id: str, states: list[str]) -> None:
        # long durations, so SUMO never moves to the next phase by itself
        phases = [traci.trafficlight.Phase(100000, s, 100000, 100000) for s in states]
        logic = traci.trafficlight.Logic(PROGRAM_ID, 0, 0, phases)
        self.conn.trafficlight.setProgramLogic(tls_id, logic)
        self.conn.trafficlight.setProgram(tls_id, PROGRAM_ID)

    def phase_for_edge(self, junction_id: str, edge_id: str) -> int:
        for m in self.movements[junction_id]:
            if m.from_edge == edge_id:
                return m.phase
        raise KeyError(f"{edge_id} does not enter {junction_id}")

    def step(self, sim_time: float) -> dict[str, dict[str, object]]:
        snap = self.reader.read_all(sim_time)
        if self.fault_fn is not None:
            snap = self.fault_fn(snap)
        state = self.estimator.compute(snap)
        self.wave.update(state)
        for edge, log in self.flow.items():
            log.append(state.crossed.get(edge, 0) * self.estimator.mean_pcu(edge))

        requests = {}
        if self.evp_override is not None:
            requests = self.evp_override(sim_time, dict(state.edge_queue)) or {}

        decisions = {}
        for j in self.junctions:
            jid = j["id"]
            signal = self.signals[jid]
            request = requests.get(jid)
            new_green = signal.tick(snap.ped_calls[jid])
            self._decide(jid, state, request, new_green)
            self._show(j["sumo_tls_id"], jid)
            decisions[jid] = self._report(j, state, request)
        return decisions

    def _decide(self, jid: str, state: QueueState, request: dict | None, new_green: bool) -> None:
        signal = self.signals[jid]
        moves = self.movements[jid]

        if signal.stage != GREEN:
            return  # change already running, keep the reason that started it
        closed = blocked_links(moves, signal.phase, state)
        if new_green:
            signal.close_links(closed, at_start=True)
        if not signal.can_decide():
            if new_green:
                self.reasons[jid] = "SPILLBACK_BLOCK" if closed else "MIN_GREEN"
            return
        signal.close_links(closed)

        now = signal.phase
        other = 1 - now
        target, reason = self._pick_phase(jid, state, request, now, other)
        if target == now and closed and reason == "MAX_PRESSURE":
            reason = "SPILLBACK_BLOCK"
        self.reasons[jid] = reason
        if target != now:
            signal.start_change(target)

    def _pick_phase(self, jid, state, request, now, other) -> tuple[int, str]:
        signal = self.signals[jid]
        moves = self.movements[jid]
        now_open = phase_open(moves, now, state)
        other_open = phase_open(moves, other, state)

        # an ambulance cannot use a road whose exit is full either
        if request is not None:
            wanted = int(request["phase"])
            if phase_open(moves, wanted, state):
                return wanted, "EVP_OVERRIDE"

        # people can still cross when the exits are full, the cars just stay red
        if signal.ped_wait[other] >= PED_OVERRIDE_TRIGGER_SEC:
            return other, "PED_OVERRIDE"
        if signal.at_max_green():
            return other, "MAX_GREEN"

        if not now_open and not other_open:
            calmer = worst_exit(moves, other, state) < worst_exit(moves, now, state)
            return (other if calmer else now), "ALL_EXITS_SATURATED"
        if not now_open:
            return other, "SPILLBACK_BLOCK"
        if not other_open:
            return now, "SPILLBACK_BLOCK"

        pressure = [phase_pressure(moves, 0, state), phase_pressure(moves, 1, state)]
        if self.settings.green_wave:
            pressure[0] += self.wave.bonus(jid, state.sim_time, max(pressure))
        pressure[now] *= 1 - self.settings.flow_weight * (1 - self._discharge(jid, now))
        needed = max(0.0, pressure[now]) * self.settings.switch_ratio + self.settings.switch_extra
        if pressure[other] > needed:
            return other, "MAX_PRESSURE"
        return now, "MAX_PRESSURE"

    def _discharge(self, jid: str, phase: int) -> float:
        """How busy the stop line is right now, from 0 (empty) to 1 (full flow)."""
        edges = {m.from_edge for m in self.movements[jid] if m.phase == phase}
        flow = sum(sum(self.flow[e]) for e in edges) / FLOW_WINDOW_SEC
        return min(1.0, flow / (FULL_FLOW_PCU_SEC * sum(self.lanes[e] for e in edges)))

    def _show(self, tls_id: str, jid: str) -> None:
        signal = self.signals[jid]
        index = signal.program_index
        light = signal.state_string()
        if self.sent[jid][index] != light:
            self.sent[jid][index] = light
            self._send_program(tls_id, self.sent[jid])
        self.conn.trafficlight.setPhase(tls_id, index)

    def _report(self, j: dict, state: QueueState, request: dict | None) -> dict[str, object]:
        jid = j["id"]
        signal = self.signals[jid]
        exits = [e["edge_id"] for e in j["exit_edges"]]
        in_change = signal.stage not in (GREEN, "WALK_OFF")
        return {
            "phase": signal.phase,
            "signal_state": signal.signal_state,
            "elapsed_sec": signal.stage_elapsed if in_change else signal.green_elapsed,
            "pcu_queue_in": round(sum(state.edge_queue[e["edge_id"]] for e in j["incoming_edges"]), 2),
            "exit_occ": round(max(state.exit_occ[e] for e in exits), 3),
            "ped_wait_sec": max(signal.ped_wait),
            "decision_reason": "INTERGREEN" if in_change else self.reasons[jid],
            "sensor_health": state.health[jid],
            "evp_state": request.get("state", "NORMAL") if request else "NORMAL",
            "blocked_exits": sorted(e for e in exits if e in state.blocked_exits),
        }
