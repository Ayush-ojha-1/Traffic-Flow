"""PCU max-pressure score for each phase.

pressure = sum over open movements of share * (queue in - queue on the exit road)

Every lane is treated as having the same saturation flow, so that factor cancels out
when two phases are compared.
"""

from __future__ import annotations

from dataclasses import dataclass

from engine.sensors.pcu_estimator import QueueState

# guess of how a shared lane splits, since the cameras cannot see who will turn
TURN_WEIGHT = {"s": 0.70, "r": 0.15, "l": 0.15}


@dataclass
class Movement:
    link: int  # position in the signal state string
    phase: int
    from_edge: str
    from_lane: int
    to_edge: str
    to_lane: int
    direction: str  # s, r or l
    share: float = 1.0  # part of the lane queue that belongs to this movement


def set_shares(movements: list[Movement]) -> None:
    """Split each lane between its movements so a shared lane is not counted twice."""
    totals: dict[tuple[str, int], float] = {}
    for m in movements:
        key = (m.from_edge, m.from_lane)
        totals[key] = totals.get(key, 0.0) + TURN_WEIGHT.get(m.direction, 0.15)
    for m in movements:
        m.share = TURN_WEIGHT.get(m.direction, 0.15) / totals[(m.from_edge, m.from_lane)]


def blocked_links(movements: list[Movement], phase: int, state: QueueState) -> set[int]:
    return {m.link for m in movements if m.phase == phase and m.to_edge in state.blocked_exits}


def phase_open(movements: list[Movement], phase: int, state: QueueState) -> bool:
    """A phase is worth serving if at least one straight movement can leave."""
    return any(
        m.phase == phase and m.direction == "s" and m.to_edge not in state.blocked_exits
        for m in movements
    )


def worst_exit(movements: list[Movement], phase: int, state: QueueState) -> float:
    return max(state.exit_jam.get(m.to_edge, 0.0) for m in movements if m.phase == phase)


def phase_pressure(movements: list[Movement], phase: int, state: QueueState) -> float:
    total = 0.0
    for m in movements:
        if m.phase != phase or m.to_edge in state.blocked_exits:
            continue
        queue_in = state.lane_queue.get((m.from_edge, m.from_lane), 0.0)
        queue_out = state.exit_queue.get((m.to_edge, m.to_lane), 0.0)
        total += m.share * (queue_in - queue_out)
    return total
