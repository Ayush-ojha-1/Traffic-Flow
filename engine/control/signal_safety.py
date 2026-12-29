"""Signal timing guard for one junction.

Every change goes green, walk off, yellow, all-red, next green. Nothing outside this
class can set a light, so no rule can skip the yellow or cut a green too short.
"""

from __future__ import annotations

from engine.config import ALL_RED_SEC, G_MAX_SEC, G_MIN_SEC, YELLOW_SEC

GREEN = "GREEN"
WALK_OFF = "WALK_OFF"  # vehicles still green, walk signal already red
YELLOW = "YELLOW"
ALL_RED = "ALL_RED"

STAGES = (GREEN, WALK_OFF, YELLOW, ALL_RED)
WALK_OFF_SEC = 5  # same as the Webster plan
STAGE_SEC = {WALK_OFF: WALK_OFF_SEC, YELLOW: YELLOW_SEC, ALL_RED: ALL_RED_SEC}
UNBLOCK_AFTER_SEC = 5


class SignalSafety:
    def __init__(self, green_states: list[str], vehicle_links: int) -> None:
        self.green_states = green_states
        self.vehicle_links = vehicle_links
        self.phase = 0
        self.stage = GREEN
        self.stage_elapsed = 0
        self.green_elapsed = 0  # vehicle green, so it includes the walk off part
        self.next_phase = 0
        self.closed: dict[int, int] = {}  # link index -> seconds since it was closed
        self.ped_wait = [0, 0]

    @property
    def program_index(self) -> int:
        return self.phase * len(STAGES) + STAGES.index(self.stage)

    @property
    def signal_state(self) -> str:
        return GREEN if self.stage == WALK_OFF else self.stage

    def can_decide(self) -> bool:
        return self.stage == GREEN and self.green_elapsed >= G_MIN_SEC

    def at_max_green(self) -> bool:
        return self.green_elapsed >= G_MAX_SEC - WALK_OFF_SEC

    def tick(self, ped_calls: list[bool]) -> bool:
        """Move the clock by one second. Returns True when a new green has just started."""
        for phase, waiting in enumerate(ped_calls):
            has_walk = self.stage == GREEN and self.phase == phase
            if waiting and not has_walk:
                self.ped_wait[phase] += 1
            else:
                self.ped_wait[phase] = 0

        self.stage_elapsed += 1
        if self.stage in (GREEN, WALK_OFF):
            self.green_elapsed += 1
            for link in self.closed:
                self.closed[link] += 1
        if self.stage == GREEN or self.stage_elapsed < STAGE_SEC[self.stage]:
            return False

        self.stage_elapsed = 0
        if self.stage == WALK_OFF:
            self.stage = YELLOW
        elif self.stage == YELLOW:
            self.stage = ALL_RED
        else:
            self.stage = GREEN
            self.phase = self.next_phase
            self.green_elapsed = 0
            self.closed = {}
            return True
        return False

    def start_change(self, next_phase: int) -> None:
        if not self.can_decide():
            raise RuntimeError("tried to end a green before the minimum")
        self.next_phase = next_phase
        self.stage = WALK_OFF
        self.stage_elapsed = 0

    def close_links(self, links: set[int], at_start: bool = False) -> None:
        """Keep vehicle links with a full exit road red.

        At the start of a green they never open. Later on they get a yellow first.
        """
        for link in links:
            if link not in self.closed:
                self.closed[link] = YELLOW_SEC if at_start else 0
        for link in list(self.closed):
            if link not in links and self.closed[link] >= YELLOW_SEC + UNBLOCK_AFTER_SEC:
                del self.closed[link]

    def state_string(self) -> str:
        if self.stage == ALL_RED:
            return "r" * len(self.green_states[self.phase])
        out = []
        for i, light in enumerate(self.green_states[self.phase]):
            if i >= self.vehicle_links:
                out.append(light if self.stage == GREEN else "r")
            elif light not in "Gg":
                out.append("r")
            elif i in self.closed:
                out.append("y" if self.closed[i] < YELLOW_SEC else "r")
            else:
                out.append("y" if self.stage == YELLOW else light)
        return "".join(out)
