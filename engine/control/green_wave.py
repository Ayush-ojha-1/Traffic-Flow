"""Green wave along J1 to J4, in both directions.

When vehicles cross the stop line at one junction they reach the next one about
distance / speed seconds later. In that window the main road phase at the next
junction gets a small bonus.
"""

from __future__ import annotations

from collections import deque

from engine.config import GREEN_WAVE_BONUS_CAP
from engine.sensors.pcu_estimator import QueueState

# config.py has 8.9 m/s (82 s per link), but in our network vehicles really take about
# 57 s for the 718 m link, so the bonus would come after the platoon had stopped.
PLATOON_SPEED_MPS = 12.0
WINDOW_BEFORE_SEC = 4
WINDOW_AFTER_SEC = 6
FULL_PLATOON = 6  # vehicles in the window that earn the full bonus


class GreenWave:
    def __init__(self, junctions: list[dict], links: list[dict], speed: float = PLATOON_SPEED_MPS):
        by_id = {j["id"]: j for j in junctions}
        self.routes: list[dict] = []
        for link in links:
            offset = round(float(link["distance_m"]) / speed)
            for start, end in ((link["from"], link["to"]), (link["to"], link["from"])):
                shared = {e["edge_id"] for e in by_id[start]["exit_edges"]}
                shared &= {e["edge_id"] for e in by_id[end]["incoming_edges"]}
                feeder = self._opposite_approach(by_id[start], shared)
                self.routes.append({"to": end, "offset": offset, "feeder": feeder, "log": deque()})

    @staticmethod
    def _opposite_approach(junction: dict, exit_edges: set[str]) -> str:
        """The main road approach that goes straight into the shared road."""
        for edge in junction["incoming_edges"]:
            edge_id = edge["edge_id"]
            other_way = edge_id[1:] if edge_id.startswith("-") else "-" + edge_id
            if edge["num_lanes"] >= 2 and other_way not in exit_edges:
                return edge_id
        raise ValueError(f"no main road approach found at {junction['id']}")

    def update(self, state: QueueState) -> None:
        for route in self.routes:
            crossed = state.crossed.get(route["feeder"], 0)
            if crossed:
                route["log"].append((state.sim_time, crossed))
            oldest = state.sim_time - route["offset"] - WINDOW_AFTER_SEC
            while route["log"] and route["log"][0][0] < oldest:
                route["log"].popleft()

    def bonus(self, junction_id: str, sim_time: float, max_pressure: float) -> float:
        """Extra pressure for the main road phase, never above 25% of the top pressure."""
        arriving = 0
        for route in self.routes:
            if route["to"] != junction_id:
                continue
            latest = sim_time - route["offset"] + WINDOW_BEFORE_SEC
            arriving += sum(n for t, n in route["log"] if t <= latest)
        strength = min(1.0, arriving / FULL_PLATOON)
        return GREEN_WAVE_BONUS_CAP * max(0.0, max_pressure) * strength
