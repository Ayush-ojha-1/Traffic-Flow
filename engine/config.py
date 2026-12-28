"""Central engineering constants & filesystem paths for Pravah (SC-2).

All modules across Stages 1-7 import locked constants from this file rather
than hardcoding local magic numbers.
"""

from pathlib import Path

# ---------------------------------------------------------------------------
# Repository Paths
# ---------------------------------------------------------------------------
PROJECT_ROOT: Path = Path(__file__).resolve().parent.parent
SIMULATION_DIR: Path = PROJECT_ROOT / "simulation"
OSM_DIR: Path = SIMULATION_DIR / "osm"
NETWORK_DIR: Path = SIMULATION_DIR / "network"
CONFIGS_DIR: Path = SIMULATION_DIR / "configs"
SCENARIOS_DIR: Path = SIMULATION_DIR / "scenarios"
OUTPUTS_DIR: Path = SIMULATION_DIR / "outputs"
DATA_DIR: Path = PROJECT_ROOT / "data"
BENCHMARKS_DIR: Path = DATA_DIR / "benchmarks"

CORRIDOR_OSM_FILE: Path = OSM_DIR / "pimpri_corridor.osm"
CORRIDOR_NET_FILE: Path = NETWORK_DIR / "corridor.net.xml"
CORRIDOR_METADATA_FILE: Path = NETWORK_DIR / "corridor_metadata.json"
VTYPES_FILE: Path = NETWORK_DIR / "vtypes.add.xml"
DETECTORS_FILE: Path = NETWORK_DIR / "detectors.add.xml"
CORRIDOR_SUMOCFG: Path = CONFIGS_DIR / "corridor.sumocfg"
WEBSTER_TLS_FILE: Path = CONFIGS_DIR / "webster_baseline.add.xml"

# ---------------------------------------------------------------------------
# Simulation Physics (SUMO Sublane Model)
# ---------------------------------------------------------------------------
SIM_STEP_SEC: float = 1.0
SUBLANE_RESOLUTION_M: float = 0.8
TIME_TO_TELEPORT_SEC: int = 300

# ---------------------------------------------------------------------------
# Mixed Indian Fleet Calibration (IRC:106-1990, >=10% urban composition)
# ---------------------------------------------------------------------------
PCU_WEIGHTS: dict[str, float] = {
    "two_wheeler": 0.75,
    "auto_rickshaw": 2.0,
    "car": 1.0,
    "bus": 3.7,
    "ambulance": 1.5,
}

DEFAULT_MODAL_SPLIT: dict[str, float] = {
    "two_wheeler": 0.50,
    "auto_rickshaw": 0.18,
    "car": 0.25,
    "bus": 0.07,
}

# ---------------------------------------------------------------------------
# Signal Safety & Adaptive Control Bounds (Mode 1 Core)
# ---------------------------------------------------------------------------
G_MIN_SEC: int = 10
G_MAX_SEC: int = 60
YELLOW_SEC: int = 3
ALL_RED_SEC: int = 2
INTERGREEN_SEC: int = YELLOW_SEC + ALL_RED_SEC  # 5 s
PED_OVERRIDE_TRIGGER_SEC: int = 70  # Triggers early so 70 + 10 min_green + 5 intergreen = 85 <= 90 s
PED_W_MAX_SEC: int = 90
SPILLBACK_EXIT_JAM_FRACTION: float = 0.65  # Primary stopped-queue exit-block trigger
SPILLBACK_EXIT_MIN_JAM_M: float = 35.0
SPILLBACK_OCC_THRESHOLD: float = 0.85  # Secondary/legacy reference only (unreliable alone in sublane jams)

# Canonical single priority order when controller rules conflict
RULE_PRIORITY_ORDER: tuple[str, ...] = (
    "INTERGREEN",
    "MIN_GREEN",
    "EXIT_BLOCK",
    "AMBULANCE",
    "PEDESTRIAN",
    "MAX_PRESSURE",
)

# ---------------------------------------------------------------------------
# Sensor Resilience & Corridor Green Wave (Bonuses #1 & #3)
# ---------------------------------------------------------------------------
FALLBACK_ALPHA: float = 0.60
NOISE_EMA_BETA: float = 0.35
GREEN_WAVE_SPEED_MPS: float = 8.9  # ~32 km/h urban arterial progression
GREEN_WAVE_BONUS_CAP: float = 0.25
FAULT_DROPOUT_LEVELS: tuple[float, ...] = (0.0, 0.20, 0.30)
FAULT_NOISE_STD_PCT: float = 0.15

# ---------------------------------------------------------------------------
# Secondary Lite Ambulance Priority (Pravah-EVP Bonus #2)
# ---------------------------------------------------------------------------
EVP_SAFETY_BUFFER_SEC: float = 5.0
EVP_REROUTE_THRESHOLD_SEC: float = 90.0
TOKEN_TTL_SEC: int = 300

# ---------------------------------------------------------------------------
# Fair A/B Evaluation Seeds & Disjoint History Seeds (No Data Leakage)
# ---------------------------------------------------------------------------
HISTORY_SEEDS: tuple[int, ...] = (11, 22, 33)
EVAL_SEEDS: tuple[int, ...] = (42, 101, 202, 303, 404)

# ---------------------------------------------------------------------------
# Corridor Canonical Junction Coordinates (Pimpri-Chinchwad, Pune)
# ---------------------------------------------------------------------------
CORRIDOR_JUNCTIONS: tuple[dict[str, object], ...] = (
    {
        "id": "J1",
        "name": "Pimpri Chowk",
        "lat": 18.6279,
        "lon": 73.8009,
    },
    {
        "id": "J2",
        "name": "Sant Tukaram Nagar Metro",
        "lat": 18.6251,
        "lon": 73.8072,
    },
    {
        "id": "J3",
        "name": "Vallabhnagar ST Stand",
        "lat": 18.6223,
        "lon": 73.8135,
    },
    {
        "id": "J4",
        "name": "Kasarwadi / Nashik Phata Approach",
        "lat": 18.6195,
        "lon": 73.8198,
    },
)
