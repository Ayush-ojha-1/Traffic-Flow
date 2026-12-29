"""Stage 3 and 4A checks that do not need SUMO running."""

import json
import re
import sys
from pathlib import Path

import pytest

ROOT = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(ROOT))

from engine.config import CORRIDOR_METADATA_FILE, PCU_WEIGHTS
from engine.control.green_wave import GreenWave
from engine.control.max_pressure import Movement, blocked_links, phase_open, phase_pressure, set_shares
from engine.control.signal_safety import SignalSafety
from engine.sensors.pcu_estimator import QueueState, pcu_from_length

GREENS = ["GGrrGr", "rrGGrG"]  # four vehicle links, two crossings


def test_change_runs_walk_off_yellow_all_red():
    s = SignalSafety(GREENS, 4)
    for _ in range(10):
        s.tick([False, False])
    s.start_change(1)
    seen = []
    for _ in range(11):
        seen.append(s.state_string())
        s.tick([False, False])
    assert seen == ["GGrrrr"] * 5 + ["yyrrrr"] * 3 + ["rrrrrr"] * 2 + ["rrGGrG"]


def test_green_cannot_end_before_minimum():
    s = SignalSafety(GREENS, 4)
    for _ in range(9):
        s.tick([False, False])
    with pytest.raises(RuntimeError):
        s.start_change(1)


def test_closed_link_gets_yellow_first():
    s = SignalSafety(GREENS, 4)
    s.close_links({0})
    seen = []
    for _ in range(4):
        seen.append(s.state_string()[0])
        s.tick([False, False])
    assert seen == ["y", "y", "y", "r"]
    assert s.state_string()[1] == "G"


def test_pressure_and_exit_block():
    moves = [
        Movement(0, 0, "a", 1, "x", 1, "s"),
        Movement(1, 0, "a", 1, "y", 1, "r"),
        Movement(2, 1, "b", 1, "z", 1, "s"),
    ]
    set_shares(moves)
    assert sum(m.share for m in moves[:2]) == pytest.approx(1.0)

    state = QueueState(0.0, lane_queue={("a", 1): 10.0, ("b", 1): 4.0})
    assert phase_pressure(moves, 0, state) == pytest.approx(10.0)
    state.exit_queue[("x", 1)] = 10.0
    assert phase_pressure(moves, 0, state) < 10.0

    state.blocked_exits = {"x"}
    assert blocked_links(moves, 0, state) == {0}
    assert not phase_open(moves, 0, state)
    assert phase_open(moves, 1, state)


def test_wave_bonus_is_timed_and_capped():
    meta = json.loads(CORRIDOR_METADATA_FILE.read_text(encoding="utf-8"))
    wave = GreenWave(meta["junctions"], meta["corridor_links"])
    assert {r["feeder"] for r in wave.routes} == {"5000", "5001", "5002", "-5002", "-5003", "-5004"}
    offset = wave.routes[0]["offset"]
    for t in range(200):
        wave.update(QueueState(float(t), crossed={"5000": 50} if t == 100 else {}))
        bonus = wave.bonus("J2", t, 20.0)
        assert bonus <= 5.0
        if 100 + offset - 4 <= t <= 100 + offset + 6:
            assert bonus == 5.0
        else:
            assert bonus == 0.0


def test_length_classes_match_the_fleet():
    text = (ROOT / "simulation/network/vtypes.add.xml").read_text(encoding="utf-8")
    fleet = dict(re.findall(r'<vType id="(\w+)" vClass="\w+"\s+length="([\d.]+)"', text))
    for vclass, pcu in PCU_WEIGHTS.items():
        assert pcu_from_length(float(fleet[vclass])) == pcu


def test_controller_side_only_uses_detectors():
    banned = re.compile(r"\.(vehicle|person|edge|lane|simulation|vehicletype)\.\w+\(|metrics_logger")
    files = list((ROOT / "engine/sensors").glob("*.py")) + list((ROOT / "engine/control").glob("*.py"))
    assert len(files) >= 8
    for path in files:
        assert not banned.search(path.read_text(encoding="utf-8")), path.name
