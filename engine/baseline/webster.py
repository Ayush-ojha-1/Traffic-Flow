"""Webster (1958) optimal fixed-time traffic signal baseline generator.

Computes optimal cycle length C0 and proportional green splits g_i using
mixed PCU critical flow ratios (IRC:106-1990) and writes a valid SUMO
additional file: simulation/configs/webster_baseline.add.xml
"""

from __future__ import annotations

import json
import sys
import xml.etree.ElementTree as ET
from pathlib import Path

PROJECT_ROOT = Path(__file__).resolve().parent.parent.parent
if str(PROJECT_ROOT) not in sys.path:
    sys.path.insert(0, str(PROJECT_ROOT))

from engine.config import (  # noqa: E402
    ALL_RED_SEC,
    CONFIGS_DIR,
    CORRIDOR_METADATA_FILE,
    DEFAULT_MODAL_SPLIT,
    G_MIN_SEC,
    PCU_WEIGHTS,
    WEBSTER_TLS_FILE,
    YELLOW_SEC,
)


def avg_pcu_factor() -> float:
    """Weighted average PCU per vehicle for DEFAULT_MODAL_SPLIT."""
    return sum(DEFAULT_MODAL_SPLIT[k] * PCU_WEIGHTS[k] for k in DEFAULT_MODAL_SPLIT)


def compute_webster_timing(
    critical_flow_ratios: list[float],
    yellow_sec: int = YELLOW_SEC,
    all_red_sec: int = ALL_RED_SEC,
    min_green: int = G_MIN_SEC,
    min_cycle: int = 40,
    max_cycle: int = 140,
) -> dict[str, object]:
    """Compute Webster optimal cycle length C0 and effective green splits.

    C0 = (1.5 * L + 5) / (1 - Y)
    g_i = (y_i / Y) * (C0 - L)
    """
    n_phases = len(critical_flow_ratios)
    if n_phases == 0:
        raise ValueError("critical_flow_ratios must be non-empty.")

    lost_time = n_phases * (yellow_sec + all_red_sec)
    raw_y = sum(max(0.0, float(y)) for y in critical_flow_ratios)
    y_sum = min(raw_y, 0.90)
    if y_sum <= 1e-6:
        y_sum = 0.50
        ratios = [y_sum / n_phases] * n_phases
    else:
        scale = y_sum / raw_y if raw_y > 0 else 1.0
        ratios = [max(0.01, float(y) * scale) for y in critical_flow_ratios]

    c0 = (1.5 * lost_time + 5.0) / (1.0 - y_sum)
    cycle_sec = int(round(max(min_cycle, min(max_cycle, c0))))

    eff_green = max(n_phases * min_green, cycle_sec - lost_time)
    splits = [max(min_green, int(round((yi / sum(ratios)) * eff_green))) for yi in ratios]
    actual_cycle = sum(splits) + lost_time

    return {
        "cycle_sec": actual_cycle,
        "raw_webster_cycle_sec": round(c0, 2),
        "lost_time_sec": lost_time,
        "Y": round(y_sum, 4),
        "green_splits": splits,
    }


def _ped_clearance_state(green_state: str, num_vehicle_signals: int) -> str:
    """Turn pedestrian walk signals (last chars past vehicles) to red while holding vehicle green."""
    chars = list(green_state)
    for idx in range(num_vehicle_signals, len(chars)):
        if chars[idx] in ("G", "g"):
            chars[idx] = "r"
    return "".join(chars)


def _yellow_state(green_state: str, num_vehicle_signals: int) -> str:
    chars = list(green_state)
    for idx in range(len(chars)):
        if idx < num_vehicle_signals and chars[idx] in ("G", "g"):
            chars[idx] = "y"
        elif idx >= num_vehicle_signals:
            chars[idx] = "r"
    return "".join(chars)


def generate_webster_tls_file(output_path: Path = WEBSTER_TLS_FILE) -> dict[str, object]:
    """Generate Webster fixed-time tlLogic definitions for all 4 corridor junctions."""
    meta = json.loads(CORRIDOR_METADATA_FILE.read_text(encoding="utf-8"))
    pcu_per_veh = avg_pcu_factor()

    # Peak critical approach flow ratios (arterial 2-lane vs. side-road 1-lane)
    sat_flow_per_lane_pcu_hr = 1800.0
    arterial_crit_pcu_hr = 1300.0 * pcu_per_veh
    sideroad_crit_pcu_hr = 400.0 * pcu_per_veh
    y_arterial = arterial_crit_pcu_hr / (2.0 * sat_flow_per_lane_pcu_hr)
    y_sideroad = sideroad_crit_pcu_hr / (1.0 * sat_flow_per_lane_pcu_hr)

    timing = compute_webster_timing([y_arterial, y_sideroad])
    g_art, g_side = timing["green_splits"]  # type: ignore[misc]
    ped_clear_sec = 5

    additional = ET.Element(
        "additional",
        {
            "xmlns:xsi": "http://www.w3.org/2001/XMLSchema-instance",
            "xsi:noNamespaceSchemaLocation": "http://sumo.dlr.de/xsd/additional_file.xsd",
        },
    )

    junction_plans: dict[str, dict[str, object]] = {}
    for j in meta["junctions"]:
        tls_id = str(j["sumo_tls_id"])
        phases = j["tls_phases"]
        # Identify the two primary green phases from netconvert's static TLS plan
        green_states = [
            str(p["state"]) for p in phases if p["type"] == "GREEN" and ("G" in p["state"] or "g" in p["state"])
        ]
        # Distinct major green phases: usually index 0 (arterial) and index 3 (side road)
        major_greens = [s for s in green_states if s != _ped_clearance_state(s, max(0, len(s) - 4))]
        if len(major_greens) < 2:
            major_greens = green_states[:2] if len(green_states) >= 2 else [phases[0]["state"], phases[0]["state"]]

        g0_state, g1_state = major_greens[0], major_greens[1]
        n_sig = len(g0_state)
        n_veh = max(0, n_sig - len(j.get("crosswalks", [])))

        all_red_state = "r" * n_sig
        tl_el = ET.SubElement(
            additional,
            "tlLogic",
            {
                "id": tls_id,
                "type": "static",
                "programID": "webster_fixed",
                "offset": "0",
            },
        )

        # Phase 1: Arterial Green (+ ped walk) -> ped clearance -> yellow -> all-red
        g0_walk = max(G_MIN_SEC, g_art - ped_clear_sec)
        g1_walk = max(G_MIN_SEC, g_side - ped_clear_sec)

        phase_defs = [
            (g0_walk, g0_state),
            (ped_clear_sec, _ped_clearance_state(g0_state, n_veh)),
            (YELLOW_SEC, _yellow_state(g0_state, n_veh)),
            (ALL_RED_SEC, all_red_state),
            (g1_walk, g1_state),
            (ped_clear_sec, _ped_clearance_state(g1_state, n_veh)),
            (YELLOW_SEC, _yellow_state(g1_state, n_veh)),
            (ALL_RED_SEC, all_red_state),
        ]
        for dur, st in phase_defs:
            ET.SubElement(tl_el, "phase", {"duration": str(dur), "state": st})

        junction_plans[str(j["id"])] = {
            "sumo_tls_id": tls_id,
            "cycle_sec": sum(d for d, _ in phase_defs),
            "arterial_green_sec": g_art,
            "sideroad_green_sec": g_side,
        }

    CONFIGS_DIR.mkdir(parents=True, exist_ok=True)
    ET.indent(additional, space="  ")
    ET.ElementTree(additional).write(output_path, encoding="utf-8", xml_declaration=True)
    print(
        f"[webster] Wrote {output_path} | cycle={timing['cycle_sec']}s "
        f"(arterial_green={g_art}s, sideroad_green={g_side}s, Y={timing['Y']})"
    )
    return {"timing": timing, "pcu_per_veh": round(pcu_per_veh, 4), "junctions": junction_plans}


def main() -> None:
    generate_webster_tls_file()


if __name__ == "__main__":
    main()
