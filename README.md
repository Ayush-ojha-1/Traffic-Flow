# Pravah

> **Queue-Aware Adaptive Traffic Signal Timing for Non-Lane-Based Indian Junctions**  
> *With Secondary / Bonus Module: **Pravah-EVP** (Predictive Ambulance Green-Corridor Engine)*

| Metadata | Details |
| :--- | :--- |
| **Event** | INCURSION 2027 (24-Hour National Level Hackathon) — GDG on Campus, DYPIT, Pimpri, Pune |
| **Track** | Sector 05 — **Survival City** (*Smart Cities & Civic Services*) |
| **Problem Statement** | **SC-2: Traffic** — *Adaptive Traffic Signal Timing for Indian Junctions* |
| **Team** | **404 Traffic Not Found** — KLE Technological University (Team Leader: Shivaraj Shegunasi) |
| **Corridor** | Pimpri–Chinchwad / Sant Tukaram Nagar (4 consecutive signalized junctions near DYPIT, OpenStreetMap) |
| **Stack** | 100% Open Source — SUMO + TraCI, Python (FastAPI, NumPy, SciPy), Node.js (Express, Socket.io), React + Tailwind + Leaflet, Redis/PostgreSQL (with in-memory/SQLite fallbacks) |
| **Status** | Architecture & Specification Phase (simulation-only; no live infrastructure control) |

---

## Table of Contents

1. [The Problem](#the-problem)
2. [Primary Focus: Pravah (Everyday Adaptive Traffic Control)](#primary-focus-pravah-everyday-adaptive-traffic-control)
3. [Secondary / Bonus Module: Pravah-EVP (Ambulance Priority)](#secondary--bonus-module-pravah-evp-ambulance-priority)
4. [System Architecture & Tech Stack](#system-architecture--tech-stack)
5. [7-Stage Development Roadmap & Concurrent Dual-AI Workflow](#7-stage-development-roadmap--concurrent-dual-ai-workflow)
6. [Planned Monorepo Structure](#planned-monorepo-structure)
7. [Fair A/B Evaluation Methodology & Targets](#fair-ab-evaluation-methodology--targets)
8. [Prerequisites & Local Setup](#prerequisites--local-setup)
9. [Team Roles](#team-roles)
10. [References](#references)

---

## The Problem

Most urban junctions in India still operate on rigid fixed-time signal cycles that ignore actual standing queues:

- **Fixed timers waste green time:** Empty approaches receive full green phases while heavily queued approaches keep backing up across peak, off-peak, and sudden event surges.
- **Mixed, non-lane-based traffic:** Indian roads blend two-wheelers (~75% of registered vehicles per MoRTH, FY2020), auto-rickshaws, cars, buses, and pedestrians sharing road width without strict lane discipline.
- **Severe congestion cost:** Congestion costs an estimated ₹1.47 lakh crore annually across Delhi, Mumbai, Bengaluru, and Kolkata (BCG, 2018), with Bengaluru averaging 17.6 km/h in 2024 (TomTom / Deccan Herald).
- **Downstream spillback & pedestrian starvation:** Turning an approach green when the exit road ahead is already choked causes box-junction gridlock, while throughput-only timing can starve pedestrians.
- **Unreliable field sensors:** Junction cameras and induction loops suffer outages and noisy readings in real deployments.

---

## Primary Focus: Pravah (Everyday Adaptive Traffic Control)

**Pravah** is our core SC-2 engine and the primary focus of the project (Stages 1–4). It replaces static signal timers with an explainable, zero-training-data mathematical controller tailored for Indian traffic:

### 1. Mixed-Traffic PCU Queue Modeling (SUMO Sublane Model)
Instead of assuming strict lanes or car-only flows, simulations run with SUMO's sublane model (`--lateral-resolution 0.8`) and weight vehicle classes using **Indo-HCM (2017) / IRC:106-1990** Passenger Car Unit (PCU) equivalents:

| Vehicle Class | PCU Weight | Default Share | Lateral Behavior |
| :--- | :---: | :---: | :--- |
| Two-Wheeler (`two_wheeler`) | `0.5` | 50% | Filters/weaves between stopped queues |
| Auto-Rickshaw (`auto_rickshaw`) | `1.0` | 18% | Aggressive gap-seeking |
| Car (`car`) | `1.0` | 25% | Standard discharge headway |
| Bus (`bus`) | `3.0` | 7% | Heavy PCU footprint, slower acceleration |
| Pedestrian (`pedestrian`) | N/A | Crosswalks | Individual wait time tracked per crossing |

### 2. Spillback-Gated Max-Pressure Control Law
Every `1.0 s` control step, each junction scores feasible phases from **virtual detector readings only** (never oracle simulation state):

```text
Q_pcu(e, t) = Σ (w_c × N_det(e, c, t))
P(φ, t)     = Σ sat_flow × (Q_pcu_in − Q_pcu_out) + B_gw(φ, t)
```

- **Hard Safety Guarantees (applied in strict precedence):**
  1. **Mandatory Intergreen:** Always run `3 s` yellow + `2 s` all-red (`T_intergreen = 5 s`) between distinct phases.
  2. **Green Bounds:** `g_min = 10 s` minimum green and `g_max = 60 s` maximum continuous green.
  3. **Pedestrian Starvation Override:** Hard ceiling `W_max = 90 s` — forces the waiting crosswalk phase next regardless of pressure.
  4. **Hard Downstream Spillback Gate:** Excludes any movement whose exit-link E2 occupancy reaches `>= 85%` (`0.85`), preventing box-junction gridlock.

### 3. Sensor-Dropout & Noise Resilience (SC-2 Bonus Target)
When detectors drop out or emit jittery readings (tested at `0%`, `20%`, `30%` dropout and `±15%` clipped Gaussian noise):
- **Noisy sensors** pass through EMA smoothing (`NOISY_FILTERED`).
- **Offline / stale detectors (> 2 s)** automatically switch to `ESTIMATED_FALLBACK`, blending upstream-junction flow propagated by travel time (`α = 0.60`) with historical time-of-day demand profiles (`0.40`).

### 4. Multi-Junction Green Wave (SC-2 Bonus Target)
Consecutive arterial junctions (`J1 → J2 → J3 → J4`) coordinate through-phases using dynamic link travel-time offsets and a bounded platoon progression bonus `B_gw` (never overriding spillback or pedestrian safety bounds).

---

## Secondary / Bonus Module: Pravah-EVP (Ambulance Priority)

Built **after** the core traffic controller (Stage 5) using the exact same PCU queue model, **Pravah-EVP** targets the SC-2 emergency-vehicle priority bonus:

- **Predictive Queue Dissipation (`T_flush`):** Standard 10-second Western proximity triggers trap Indian ambulances behind standing traffic with no shoulder. Pravah-EVP computes flush time dimensionally in seconds (`PCU` divided by `PCU/s`):
  ```text
  T_flush(j, l, t) = (Q_pcu(l, t) / s_eff(l)) + T_buffer     # T_buffer = 5.0 s
  Trigger QUEUE_FLUSH when: ETA_live <= T_flush + T_intergreen
  ```
- **4-State Automaton:** `NORMAL → QUEUE_FLUSH → GREEN_HOLD → RECOVERY` (measuring side-road recovery time explicitly).
- **Backward Spillback Flush:** Clears choked downstream exits before releasing the upstream preemption phase.
- **Dynamic Bottleneck Re-Routing:** Treats `edge_cost = T_travel + T_flush` in Dijkstra routing; bypasses blocked or `T_flush >= 90 s` junctions via parallel roads.
- **Multi-Ambulance Conflict Arbitration:** Resolves converging ambulances by severity (`Code-1` Cardiac/Trauma > `Code-2` Transfer), active `GREEN_HOLD` lock, `ETA_live`, and downstream capacity headroom.
- **Anti-Misuse, Mock Enforcement & Public Audit:** One-time HMAC-SHA256 hospital/108 dispatch tokens bound to destination geofences, simulation-only mock ANPR flags under MV Act §194E (*human-review flag only, never auto-fining*), live Hospital ER trauma-bay ETA updates, and a tamper-evident **SHA-256 hash-chained** public audit trail.

---

## System Architecture & Tech Stack

A **100% open-source** 4-layer closed-loop pipeline (`dt = 1.0 s`):

| Layer | Technologies | Responsibilities |
| :--- | :--- | :--- |
| **1. Edge & Telemetry** | SUMO Virtual `E1` Loops & `E2` Lane-Area Cameras, Fault Injector, React Driver PWA | Mixed-class queue counts, occupancy, injected noise/dropouts, 1 Hz ambulance GPS |
| **2. Ingestion & Broker** | Node.js, Express, Socket.io, GeoJSON Geofences, Redis *(auto-fallback: in-memory Map)* | 1 Hz real-time fanout, geofence triggers, live phase/queue cache |
| **3. Core Decision Engine** | Python, FastAPI, NumPy, SciPy, TraCI, sumolib | PCU estimation, fallback estimator, Max-Pressure + Green Wave, `Pravah-EVP`, HMAC tokens, SHA-256 audit chain |
| **4. Twin, UI & Storage** | SUMO + OSM, React, Vite, Tailwind CSS, **Leaflet** *(no Mapbox)*, PostgreSQL *(auto-fallback: SQLite)*, Virtual HW Adapter API | Digital twin, live A/B KPIs, fault toggles, ER board, public audit trail, ATCS/hardware mock endpoint |

**Zero-blocker fallbacks:** Docker Compose runs `Redis` + `PostgreSQL` when available; if Docker is off, the backend and broker automatically fall back to **in-memory state + local SQLite** with zero manual reconfiguration.

---

## 7-Stage Development Roadmap & Concurrent Dual-AI Workflow

Development uses a strict **7-stage pipeline** with separation between implementation and verification:
- **Right Stream (Builder AI):** Implements application code for Stage *N* only (no test files), then pauses at **`TESTING STAGE`**.
- **Left Stream (Testing AI):** Independently authors and runs verification checks exclusively inside `tests/`. Stage *N+1* begins after the gate passes.

| Stage | Focus | Scope | Key Deliverable |
| :---: | :--- | :--- | :--- |
| **1** | **Repo & SUMO OSM Corridor** | *Primary Traffic Core* | Pimpri–Sant Tukaram Nagar 4-junction corridor, sublane model (`0.8 m`), vTypes, crosswalks, E1/E2 detectors |
| **2** | **Demand & Webster Baseline** | *Primary Traffic Core* | Seeded `peak`, `offpeak`, `event` flows + Webster fixed-time plans + ground-truth KPI logger |
| **3** | **Core Adaptive Engine (Mode 1)** | *Primary Traffic Core* | Detector-only PCU Max-Pressure, 85% hard spillback gate, `g_min`/`g_max`, yellow/all-red, `W_max = 90 s` |
| **4** | **Fault Tolerance & Green Wave** | *Primary Traffic Core* | 0/20/30% dropout + ±15% noise injector, TOD + upstream fallback estimator, corridor progression bonus |
| **5** | **Pravah-EVP Engine (Mode 2)** | *Secondary / Bonus* | `T_flush`, 4-state machine, backward flush, dynamic rerouting, dual-amb arbiter, HMAC tokens, mock §194E, SHA-256 audit |
| **6** | **APIs, Node Broker & Persistence** | *Platform* | FastAPI REST + virtual HW adapter mock, Node.js Socket.io hub, Redis/Postgres + local fallbacks |
| **7** | **React + Leaflet UI & Driver PWA** | *Platform* | Control Room live map & A/B KPIs, Fault panel, Driver PWA, Hospital ER ETA board, Public Audit explorer |

---

## Planned Monorepo Structure

```text
Traffic-Flow/
├── README.md
├── simulation/          # OSM corridor, SUMO net/vtypes/detectors, seeded demand, Webster TLS
├── engine/              # Python core: config, TraCI runner, sensors, control, evp, security, audit, db, api
├── broker/              # Node.js Express + Socket.io 1 Hz telemetry hub & GeoJSON geofences
├── frontend/            # React + Vite + Tailwind + Leaflet (Control Room, Driver PWA, ER Board, Audit)
├── infra/               # Optional Docker Compose (Redis 7 + PostgreSQL 16)
├── data/                # Saved reproducible benchmark summaries (JSON/CSV)
└── tests/               # Owned exclusively by the Left Stream Testing AI
```

---

## Fair A/B Evaluation Methodology & Targets

- **Fair Baseline:** Compared against a **Webster-optimal fixed-time plan** (not an arbitrary timer) on identical `.rou.xml` traffic across `peak`, `offpeak`, and `event` regimes using 5 fixed seeds (`[42, 101, 202, 303, 404]`).
- **Detector-Only Isolation:** Controllers read *only* virtual E1/E2 detectors. Oracle SUMO waiting/queue metrics are accessed strictly by the post-step KPI logger for scoring.

> **Important:** All percentage figures below are **project targets**, *not* measured results. Measured values will replace them after Stage 2–5 benchmark runs complete.

| Metric | Baseline | Target |
| :--- | :--- | :--- |
| Average vehicle waiting time (s/veh) | Webster fixed-time *(to be measured)* | ↓ 25–35% |
| Queue length (m / veh) | Webster fixed-time *(to be measured)* | ↓ ~30%, zero spillback lockups |
| Pedestrian crossing delay (s) | Webster fixed-time *(to be measured)* | Strictly bounded ≤ `90 s` safe max-wait |
| Corridor throughput (veh/h) | Webster fixed-time *(to be measured)* | Higher than fixed-time on identical demand |
| Waiting time with 30% sensors offline | Webster fixed-time *(to be measured)* | Still better than fixed-time |
| Emergency corridor travel time *(Bonus)* | Fixed-time *(to be measured)* | ↓ 40–55% *(with side-road recovery time logged)* |

---

## Prerequisites & Local Setup

1. **Install Eclipse SUMO** (from [sumo.dlr.de](https://sumo.dlr.de/) or `winget install EclipseFoundation.SUMO`), set `SUMO_HOME`, and add `%SUMO_HOME%\bin` (Windows) or `$SUMO_HOME/bin` (Linux/macOS) to `PATH`. Verify with:
   ```bash
   sumo --version && netconvert --version
   ```
2. **Python** (`3.12+` recommended; `3.14` supported where wheels exist) — dependencies will be installed from `engine/requirements.txt` starting in Stage 1.
3. **Node.js** (`v20+`) — for `broker/` (Stage 6) and `frontend/` (Stage 7).
4. **Docker Desktop** *(optional)* — only needed if running Redis + PostgreSQL containers instead of the automatic in-memory/SQLite fallback.

---

## Team Roles

**Team 404 Traffic Not Found** — KLE Technological University *(Team Leader: Shivaraj Shegunasi)*

- **Member 1:** Backend & SUMO Simulation Lead (`simulation/`, `engine/sim/`, `engine/baseline/`)
- **Member 2:** Signal Optimization & EVP Engine Lead (`engine/sensors/`, `engine/control/`, `engine/evp/`)
- **Member 3:** Telemetry Broker, Security & Persistence Lead (`engine/api/`, `engine/security/`, `engine/audit/`, `engine/db/`, `broker/`, `infra/`)
- **Member 4:** Frontend Digital Twin, Driver PWA & Audit UI Lead (`frontend/`)

---

## References

1. P. Varaiya, *"Max pressure control of a network of signalized intersections,"* Transportation Research Part C, 36, 2013.
2. F. V. Webster, *"Traffic Signal Settings,"* Road Research Technical Paper No. 39, HMSO, 1958.
3. CSIR-CRRI, *Indian Highway Capacity Manual (Indo-HCM)*, 2017; IRC:106-1990 PCU values.
4. P. A. Lopez et al., *"Microscopic Traffic Simulation using SUMO,"* IEEE ITSC, 2018.
5. BCG, *"Unlocking Cities: The impact of ridesharing across India,"* 2018.
6. MoRTH Registered-Vehicle Statistics (FY2020); TomTom Traffic Index & Deccan Herald (2024–2025 Bengaluru speeds & BATCS/Hudson Circle reports).
7. Motor Vehicles Act 1988, §194E (2019 amendment) — obstruction of emergency vehicles (simulated human-review flag only).
