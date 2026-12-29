import React, { useEffect, useRef, useState } from 'react';
import * as THREE from 'three';
import { OrbitControls } from 'three/examples/jsm/controls/OrbitControls.js';
import { Box, Camera, Layers, Move3d, Navigation, Siren } from 'lucide-react';
import { JUNCTION_META } from '../data/fallbackFixtures';

// Continuous 4-junction Pimpri corridor layout along the X axis
const CORRIDOR_X = { J1: -120, J2: -40, J3: 40, J4: 120 };
const JUNC_IDS = ['J1', 'J2', 'J3', 'J4'];
const CORRIDOR_HALF_LEN = 185; // x in [-185, +185]
const CROSS_HALF_LEN = 48;     // z in [-48, +48]
const J1_LAT = 18.627921;
const J1_LON = 73.800915;
const J4_LAT = 18.619467;
const J4_LON = 73.8198;

const CAMERA_PRESETS = {
  corridor: { label: 'Full Corridor', pos: [0, 92, 148], target: [0, 0, 0] },
  iso: { label: 'Junction Iso', posOff: [26, 25, 30], targetOff: [0, 0, 0] },
  top: { label: 'Top-Down', posOff: [0.1, 48, 0.1], targetOff: [0, 0, 0] },
  street: { label: 'Street Level', posOff: [-24, 5.5, 11], targetOff: [6, 1.5, 0] },
};

// Map 8-phase Webster/Pravah cycle to explicit (ewState, nsState)
function resolvePhaseStates(junc, blockedJunc, simRunning, previewClock, jIdx) {
  const isBlocked =
    blockedJunc === junc.id ||
    junc.decision_reason === 'SPILLBACK_BLOCK' ||
    Number(junc.exit_occ || 0) >= 0.85;

  let ewState = 'GREEN';
  let nsState = 'ALL_RED';

  if (simRunning) {
    const p = Number(junc.phase ?? 0);
    const sig = junc.signal_state || 'ALL_RED';
    if (p === 0 || p === 1) {
      ewState = sig === 'YELLOW' ? 'YELLOW' : 'GREEN';
      nsState = 'ALL_RED';
    } else if (p === 2) {
      ewState = 'YELLOW';
      nsState = 'ALL_RED';
    } else if (p === 3 || p === 7) {
      ewState = 'ALL_RED';
      nsState = 'ALL_RED';
    } else if (p === 4 || p === 5) {
      ewState = 'ALL_RED';
      nsState = sig === 'YELLOW' ? 'YELLOW' : 'GREEN';
    } else if (p === 6) {
      ewState = 'ALL_RED';
      nsState = 'YELLOW';
    }
  } else {
    // Staggered live preview cycle (30s) so R -> Y -> G transitions are visibly clear in standby
    const cycle = 30.0;
    const t = (previewClock + jIdx * 6.5) % cycle;
    if (t < 11) {
      ewState = 'GREEN'; nsState = 'ALL_RED';
    } else if (t < 13.5) {
      ewState = 'YELLOW'; nsState = 'ALL_RED';
    } else if (t < 15.5) {
      ewState = 'ALL_RED'; nsState = 'ALL_RED';
    } else if (t < 25.5) {
      ewState = 'ALL_RED'; nsState = 'GREEN';
    } else if (t < 28) {
      ewState = 'ALL_RED'; nsState = 'YELLOW';
    } else {
      ewState = 'ALL_RED'; nsState = 'ALL_RED';
    }
  }

  // Hard exit-road spillback block: never release EW into a choked exit
  if (isBlocked) {
    ewState = 'ALL_RED';
  }
  // EVP green-wave override clears EW for ambulance
  if (junc.evp_state === 'QUEUE_FLUSH' || junc.evp_state === 'GREEN_HOLD') {
    ewState = 'GREEN';
    nsState = 'ALL_RED';
  }

  return { ewState, nsState, isBlocked };
}

function colorHexForState(state) {
  if (state === 'GREEN') return 0x10b981;
  if (state === 'YELLOW') return 0xfbbf24;
  return 0xf43f5e;
}

// Compute continuous ambulance X position from live GPS (lat/lon)
function gpsToCorridorX(lat, lon) {
  if (lat == null || lon == null) return null;
  const dLat = J4_LAT - J1_LAT;
  const dLon = J4_LON - J1_LON;
  const denom = dLat * dLat + dLon * dLon;
  const proj = denom > 0 ? ((lat - J1_LAT) * dLat + (lon - J1_LON) * dLon) / denom : 0;
  const clamped = Math.max(-0.2, Math.min(1.2, proj));
  return CORRIDOR_X.J1 + clamped * (CORRIDOR_X.J4 - CORRIDOR_X.J1);
}

// Shared lightweight label sprite for J1..J4 above each intersection
function createJunctionLabelSprite(id, shortName) {
  const canvas = document.createElement('canvas');
  canvas.width = 256;
  canvas.height = 68;
  const ctx = canvas.getContext('2d');
  ctx.fillStyle = 'rgba(9, 14, 26, 0.92)';
  ctx.strokeStyle = '#10b981';
  ctx.lineWidth = 4;
  ctx.beginPath();
  ctx.roundRect(6, 6, 244, 56, 12);
  ctx.fill();
  ctx.stroke();

  ctx.fillStyle = '#34d399';
  ctx.font = 'bold 26px Segoe UI, sans-serif';
  ctx.textAlign = 'center';
  ctx.fillText(id, 128, 34);
  ctx.fillStyle = '#e2e8f0';
  ctx.font = '600 17px Segoe UI, sans-serif';
  ctx.fillText(shortName, 128, 54);

  const tex = new THREE.CanvasTexture(canvas);
  const mat = new THREE.SpriteMaterial({ map: tex, transparent: true, depthTest: false });
  const sprite = new THREE.Sprite(mat);
  sprite.scale.set(16, 4.3, 1);
  return sprite;
}

// Procedural Indian vehicle meshes (all oriented facing +Z locally)
function createVehicleMesh(type, sharedMats) {
  const g = new THREE.Group();

  if (type === 'two_wheeler') {
    const body = new THREE.Mesh(new THREE.BoxGeometry(0.42, 0.62, 1.7), sharedMats.bikeBody);
    body.position.y = 0.48;
    const rider = new THREE.Mesh(new THREE.BoxGeometry(0.38, 0.7, 0.42), sharedMats.rider);
    rider.position.set(0, 1.02, -0.04);
    const head = new THREE.Mesh(new THREE.SphereGeometry(0.17, 7, 7), sharedMats.helmet);
    head.position.set(0, 1.52, -0.04);
    const hl = new THREE.Mesh(new THREE.BoxGeometry(0.22, 0.1, 0.08), sharedMats.headlight);
    hl.position.set(0, 0.7, 0.86);
    g.add(body, rider, head, hl);
    g.userData.length = 2.1;
  } else if (type === 'auto_rickshaw') {
    const lower = new THREE.Mesh(new THREE.BoxGeometry(1.26, 0.68, 2.3), sharedMats.dark);
    lower.position.y = 0.52;
    const canopy = new THREE.Mesh(new THREE.BoxGeometry(1.3, 0.84, 2.0), sharedMats.autoYellow);
    canopy.position.set(0, 1.28, -0.1);
    const hl = new THREE.Mesh(new THREE.BoxGeometry(0.42, 0.16, 0.08), sharedMats.headlight);
    hl.position.set(0, 0.58, 1.16);
    g.add(lower, canopy, hl);
    g.userData.length = 2.7;
  } else if (type === 'bus') {
    const body = new THREE.Mesh(new THREE.BoxGeometry(2.28, 2.35, 8.6), sharedMats.busRed);
    body.position.y = 1.5;
    const stripe = new THREE.Mesh(new THREE.BoxGeometry(2.32, 0.54, 8.64), sharedMats.white);
    stripe.position.y = 1.85;
    const windshield = new THREE.Mesh(new THREE.BoxGeometry(2.05, 0.72, 0.08), sharedMats.glass);
    windshield.position.set(0, 1.9, 4.32);
    g.add(body, stripe, windshield);
    g.userData.length = 9.0;
  } else {
    const carMat = sharedMats.cars[Math.floor(Math.random() * sharedMats.cars.length)];
    const lower = new THREE.Mesh(new THREE.BoxGeometry(1.72, 0.66, 3.8), carMat);
    lower.position.y = 0.56;
    const cabin = new THREE.Mesh(new THREE.BoxGeometry(1.54, 0.56, 2.0), carMat);
    cabin.position.set(0, 1.16, -0.12);
    const glass = new THREE.Mesh(new THREE.BoxGeometry(1.57, 0.4, 1.65), sharedMats.glass);
    glass.position.set(0, 1.16, -0.12);
    const hlL = new THREE.Mesh(new THREE.BoxGeometry(0.32, 0.13, 0.08), sharedMats.headlight);
    hlL.position.set(-0.54, 0.58, 1.92);
    const hlR = hlL.clone(); hlR.position.x = 0.54;
    const tlL = new THREE.Mesh(new THREE.BoxGeometry(0.32, 0.13, 0.08), sharedMats.taillight);
    tlL.position.set(-0.54, 0.58, -1.92);
    const tlR = tlL.clone(); tlR.position.x = 0.54;
    g.add(lower, cabin, glass, hlL, hlR, tlL, tlR);
    g.userData.length = 4.2;
  }

  return g;
}

function createAmbulanceMesh() {
  const g = new THREE.Group();
  const body = new THREE.Mesh(
    new THREE.BoxGeometry(1.9, 1.95, 5.1),
    new THREE.MeshStandardMaterial({ color: 0xffffff, roughness: 0.25, metalness: 0.15 })
  );
  body.position.y = 1.25;
  const stripe = new THREE.Mesh(
    new THREE.BoxGeometry(1.96, 0.28, 5.14),
    new THREE.MeshStandardMaterial({ color: 0xe11d48, emissive: 0xe11d48, emissiveIntensity: 0.35 })
  );
  stripe.position.y = 0.96;
  const glass = new THREE.Mesh(
    new THREE.BoxGeometry(1.72, 0.58, 0.12),
    new THREE.MeshStandardMaterial({ color: 0x0f172a, roughness: 0.1, metalness: 0.9 })
  );
  glass.position.set(0, 1.66, 2.57);

  const redBeacon = new THREE.Mesh(
    new THREE.BoxGeometry(0.45, 0.26, 0.45),
    new THREE.MeshBasicMaterial({ color: 0xff2244 })
  );
  redBeacon.position.set(-0.42, 2.38, 1.1);
  const blueBeacon = new THREE.Mesh(
    new THREE.BoxGeometry(0.45, 0.26, 0.45),
    new THREE.MeshBasicMaterial({ color: 0x0ea5e9 })
  );
  blueBeacon.position.set(0.42, 2.38, 1.1);

  const redLight = new THREE.PointLight(0xff2244, 0, 18);
  redLight.position.set(-0.5, 3.0, 1.1);
  const blueLight = new THREE.PointLight(0x0ea5e9, 0, 18);
  blueLight.position.set(0.5, 3.0, 1.1);

  // Subtle glowing ground halo so ambulance stands out from aerial overview too
  const halo = new THREE.Mesh(
    new THREE.RingGeometry(2.6, 3.5, 24),
    new THREE.MeshBasicMaterial({ color: 0xf43f5e, transparent: true, opacity: 0.75, side: THREE.DoubleSide })
  );
  halo.rotation.x = -Math.PI / 2;
  halo.position.y = 0.16;

  g.add(body, stripe, glass, redBeacon, blueBeacon, redLight, blueLight, halo);
  g.userData = { redBeacon, blueBeacon, redLight, blueLight, halo };
  return g;
}

// High-visibility double-sided 3D signal gantry + glowing overhead bar
function createSignalGantry(x, z, rotY, poleMat, boxMat) {
  const g = new THREE.Group();
  const pole = new THREE.Mesh(new THREE.CylinderGeometry(0.2, 0.24, 6.8, 8), poleMat);
  pole.position.y = 3.4;
  const arm = new THREE.Mesh(new THREE.BoxGeometry(0.26, 0.26, 4.6), poleMat);
  arm.position.set(0, 6.4, -2.1);
  const box = new THREE.Mesh(new THREE.BoxGeometry(0.75, 2.1, 0.65), boxMat);
  box.position.set(0, 5.7, -3.5);

  const mkLamp = (y, hex) => {
    const m = new THREE.Mesh(
      new THREE.SphereGeometry(0.32, 10, 10),
      new THREE.MeshBasicMaterial({ color: hex })
    );
    m.position.set(0, y, -3.5);
    return m;
  };
  const red = mkLamp(6.32, 0x3f1219);
  const yellow = mkLamp(5.7, 0x3f2e08);
  const green = mkLamp(5.08, 0x083a2b);

  // Glowing overhead status bar for aerial visibility
  const topBar = new THREE.Mesh(
    new THREE.BoxGeometry(0.55, 0.26, 4.2),
    new THREE.MeshBasicMaterial({ color: 0x10b981 })
  );
  topBar.position.set(0, 6.8, -2.0);

  g.add(pole, arm, box, red, yellow, green, topBar);
  g.position.set(x, 0, z);
  g.rotation.y = rotY;
  g.userData = { red, yellow, green, topBar };
  return g;
}

function setLampState(gantry, state) {
  const { red, yellow, green, topBar } = gantry.userData;
  red.material.color.setHex(state === 'ALL_RED' ? 0xff2b55 : 0x2d1016);
  yellow.material.color.setHex(state === 'YELLOW' ? 0xfacc15 : 0x2d2409);
  green.material.color.setHex(state === 'GREEN' ? 0x10e599 : 0x09291e);
  topBar.material.color.setHex(colorHexForState(state));
}

function createPedestrian(color = 0x34d399) {
  const g = new THREE.Group();
  const body = new THREE.Mesh(
    new THREE.CylinderGeometry(0.18, 0.22, 1.0, 7),
    new THREE.MeshStandardMaterial({ color, roughness: 0.5 })
  );
  body.position.y = 0.72;
  const head = new THREE.Mesh(
    new THREE.SphereGeometry(0.18, 7, 7),
    new THREE.MeshStandardMaterial({ color: 0xfde68a, roughness: 0.5 })
  );
  head.position.y = 1.42;
  g.add(body, head);
  return g;
}

export default function Junction3DView({
  tick,
  simRunning = false,
  selectedJunctionId,
  onSelectJunction,
}) {
  const containerRef = useRef(null);
  const cameraRef = useRef(null);
  const controlsRef = useRef(null);
  const stateRef = useRef({ tick, selectedJunctionId, simRunning, followAmb: false, preset: 'corridor' });
  const [webglError, setWebglError] = useState(null);
  const [preset, setPreset] = useState('corridor');
  const [followAmb, setFollowAmb] = useState(false);

  const ambActiveProp = Boolean(tick?.ambulance?.active);

  // Automatically enable Follow Ambulance camera when an ambulance is dispatched
  const prevAmbActiveRef = useRef(false);
  useEffect(() => {
    if (ambActiveProp && !prevAmbActiveRef.current) {
      setFollowAmb(true);
      setPreset('follow');
    }
    prevAmbActiveRef.current = ambActiveProp;
  }, [ambActiveProp]);

  stateRef.current = { tick, selectedJunctionId, simRunning, followAmb, preset };

  const activeJunc =
    (tick?.junctions || []).find((j) => j.id === selectedJunctionId) ||
    tick?.junctions?.[1] ||
    tick?.junctions?.[0] ||
    null;
  const meta = JUNCTION_META.find((m) => m.id === (activeJunc?.id || selectedJunctionId));

  // Progress ratio along J1 -> J4 for the live journey progress bar
  const ambXLive = gpsToCorridorX(tick?.ambulance?.lat, tick?.ambulance?.lon);
  const ambProgressPct =
    ambXLive == null
      ? 0
      : Math.max(0, Math.min(100, ((ambXLive - CORRIDOR_X.J1) / (CORRIDOR_X.J4 - CORRIDOR_X.J1)) * 100));

  const focusJunctionCamera = (jid, presetKey = 'iso') => {
    const jx = CORRIDOR_X[jid] ?? 0;
    const p = CAMERA_PRESETS[presetKey] || CAMERA_PRESETS.iso;
    setFollowAmb(false);
    setPreset(presetKey);
    if (cameraRef.current && controlsRef.current) {
      cameraRef.current.position.set(jx + p.posOff[0], p.posOff[1], p.posOff[2]);
      controlsRef.current.target.set(jx + p.targetOff[0], p.targetOff[1], p.targetOff[2]);
      controlsRef.current.update();
    }
  };

  const handlePresetClick = (key) => {
    if (key === 'corridor') {
      setFollowAmb(false);
      setPreset('corridor');
      if (cameraRef.current && controlsRef.current) {
        cameraRef.current.position.set(...CAMERA_PRESETS.corridor.pos);
        controlsRef.current.target.set(...CAMERA_PRESETS.corridor.target);
        controlsRef.current.update();
      }
    } else if (key === 'follow') {
      setFollowAmb((v) => {
        const next = !v;
        setPreset(next ? 'follow' : 'corridor');
        return next;
      });
    } else {
      focusJunctionCamera(selectedJunctionId || 'J2', key);
    }
  };

  const handleSelectJunction = (jid) => {
    onSelectJunction(jid);
    focusJunctionCamera(jid, preset === 'top' || preset === 'street' ? preset : 'iso');
  };

  useEffect(() => {
    const el = containerRef.current;
    if (!el) return;

    let renderer;
    try {
      renderer = new THREE.WebGLRenderer({
        antialias: true,
        powerPreference: 'high-performance',
        preserveDrawingBuffer: true,
      });
    } catch {
      setWebglError('WebGL unavailable in this browser — switch to 2D Corridor Map.');
      return;
    }

    renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
    renderer.setSize(el.clientWidth || 800, el.clientHeight || 410);
    el.innerHTML = '';
    el.appendChild(renderer.domElement);

    const scene = new THREE.Scene();
    scene.background = new THREE.Color(0x070d1a);
    scene.fog = new THREE.FogExp2(0x070d1a, 0.0028);

    const camera = new THREE.PerspectiveCamera(
      45,
      (el.clientWidth || 800) / (el.clientHeight || 410),
      0.5,
      550
    );
    camera.position.set(...CAMERA_PRESETS.corridor.pos);
    cameraRef.current = camera;

    const controls = new OrbitControls(camera, renderer.domElement);
    controls.enableDamping = true;
    controls.dampingFactor = 0.08;
    controls.maxPolarAngle = Math.PI / 2.06;
    controls.minDistance = 12;
    controls.maxDistance = 240;
    controlsRef.current = controls;

    // Bright dusk lighting for crisp vehicle & signal visibility
    scene.add(new THREE.HemisphereLight(0xbfdbfe, 0x1e293b, 1.35));
    const dir = new THREE.DirectionalLight(0xffffff, 1.35);
    dir.position.set(40, 85, 55);
    scene.add(dir);

    // Shared materials
    const sharedMats = {
      bikeBody: new THREE.MeshStandardMaterial({ color: 0x06b6d4, roughness: 0.4, metalness: 0.3 }),
      rider: new THREE.MeshStandardMaterial({ color: 0x0f172a, roughness: 0.6 }),
      helmet: new THREE.MeshStandardMaterial({ color: 0xe2e8f0, roughness: 0.3 }),
      dark: new THREE.MeshStandardMaterial({ color: 0x1e293b, roughness: 0.5 }),
      autoYellow: new THREE.MeshStandardMaterial({ color: 0xfacc15, roughness: 0.35 }),
      busRed: new THREE.MeshStandardMaterial({ color: 0xdc2626, roughness: 0.4, metalness: 0.2 }),
      white: new THREE.MeshStandardMaterial({ color: 0xf8fafc, roughness: 0.4 }),
      glass: new THREE.MeshStandardMaterial({ color: 0x0f172a, roughness: 0.15, metalness: 0.8 }),
      headlight: new THREE.MeshBasicMaterial({ color: 0xfef9c3 }),
      taillight: new THREE.MeshBasicMaterial({ color: 0xef4444 }),
      cars: [
        new THREE.MeshStandardMaterial({ color: 0xe2e8f0, roughness: 0.3, metalness: 0.4 }),
        new THREE.MeshStandardMaterial({ color: 0x3b82f6, roughness: 0.3, metalness: 0.4 }),
        new THREE.MeshStandardMaterial({ color: 0x94a3b8, roughness: 0.3, metalness: 0.4 }),
        new THREE.MeshStandardMaterial({ color: 0x64748b, roughness: 0.3, metalness: 0.4 }),
      ],
    };

    const poleMat = new THREE.MeshStandardMaterial({ color: 0x475569, metalness: 0.7, roughness: 0.3 });
    const boxMat = new THREE.MeshStandardMaterial({ color: 0x090d16, roughness: 0.5 });
    const asphaltMat = new THREE.MeshStandardMaterial({ color: 0x1e2430, roughness: 0.9 });
    const bypassMat = new THREE.MeshStandardMaterial({ color: 0x182030, roughness: 0.92 });
    const whiteMat = new THREE.MeshBasicMaterial({ color: 0xe2e8f0 });
    const yellowMat = new THREE.MeshBasicMaterial({ color: 0xfacc15 });
    const bldMat = new THREE.MeshStandardMaterial({ color: 0x16243d, roughness: 0.55, metalness: 0.25 });
    const bldEdgeMat = new THREE.LineBasicMaterial({ color: 0x26416b });

    // Ground plane + grid
    const ground = new THREE.Mesh(
      new THREE.PlaneGeometry(520, 220),
      new THREE.MeshStandardMaterial({ color: 0x0d1526, roughness: 0.95 })
    );
    ground.rotation.x = -Math.PI / 2;
    scene.add(ground);
    const grid = new THREE.GridHelper(460, 46, 0x1e293b, 0x111d33);
    grid.position.y = 0.01;
    scene.add(grid);

    // Continuous 4-lane EW arterial (Old Mumbai-Pune Highway)
    const ewRoad = new THREE.Mesh(new THREE.BoxGeometry(CORRIDOR_HALF_LEN * 2, 0.08, 16), asphaltMat);
    ewRoad.position.y = 0.04;
    scene.add(ewRoad);

    // Parallel southern Sant Tukaram Nagar bypass (visual context)
    const bypass = new THREE.Mesh(new THREE.BoxGeometry(CORRIDOR_HALF_LEN * 2, 0.06, 6), bypassMat);
    bypass.position.set(0, 0.03, 30);
    scene.add(bypass);

    // Yellow median center divider along EW arterial (gap inside each intersection box)
    for (let x = -CORRIDOR_HALF_LEN + 6; x < CORRIDOR_HALF_LEN - 6; x += 4) {
      const inBox = JUNC_IDS.some((id) => Math.abs(x - CORRIDOR_X[id]) < 7.5);
      if (inBox) continue;
      const dash = new THREE.Mesh(new THREE.BoxGeometry(3.8, 0.02, 0.25), yellowMat);
      dash.position.set(x, 0.1, 0);
      scene.add(dash);
    }

    // Dashed lane dividers on EW arterial (z = ±3.8)
    for (let x = -CORRIDOR_HALF_LEN + 6; x < CORRIDOR_HALF_LEN - 6; x += 6) {
      const inBox = JUNC_IDS.some((id) => Math.abs(x - CORRIDOR_X[id]) < 7.5);
      if (inBox) continue;
      for (const z of [-3.85, 3.85]) {
        const dash = new THREE.Mesh(new THREE.BoxGeometry(2.4, 0.02, 0.14), whiteMat);
        dash.position.set(x, 0.1, z);
        scene.add(dash);
      }
    }

    // Build all 4 signalized junctions J1..J4
    const juncRig = {};
    const peds = [];
    JUNC_IDS.forEach((jid, idx) => {
      const jx = CORRIDOR_X[jid];
      const metaJ = JUNCTION_META.find((m) => m.id === jid);

      // NS cross-street
      const nsRoad = new THREE.Mesh(new THREE.BoxGeometry(9, 0.09, CROSS_HALF_LEN * 2), asphaltMat);
      nsRoad.position.set(jx, 0.045, 0);
      scene.add(nsRoad);

      // Crosswalks (4 legs)
      const addCw = (cx, cz, vertical) => {
        for (let i = -3; i <= 3; i++) {
          const s = vertical
            ? new THREE.Mesh(new THREE.BoxGeometry(2.2, 0.02, 0.65), whiteMat)
            : new THREE.Mesh(new THREE.BoxGeometry(0.65, 0.02, 2.2), whiteMat);
          s.position.set(vertical ? cx : cx + i * 1.12, 0.11, vertical ? cz + i * 2.0 : cz);
          scene.add(s);
        }
      };
      addCw(jx - 6.3, 0, true);
      addCw(jx + 6.3, 0, true);
      addCw(jx, -9.4, false);
      addCw(jx, 9.4, false);

      // High-visibility glowing road-surface stop-line LED strips (shows R/Y/G clearly from every angle)
      const mkStrip = (w, d, sx, sz) => {
        const st = new THREE.Mesh(
          new THREE.BoxGeometry(w, 0.05, d),
          new THREE.MeshBasicMaterial({ color: 0x10e599 })
        );
        st.position.set(sx, 0.125, sz);
        scene.add(st);
        return st;
      };
      const strips = {
        eb: mkStrip(0.55, 6.8, jx - 8.1, 4.1),
        wb: mkStrip(0.55, 6.8, jx + 8.1, -4.1),
        sb: mkStrip(4.0, 0.55, jx - 2.25, -11.2),
        nb: mkStrip(4.0, 0.55, jx + 2.25, 11.2),
      };

      // 4 Signal gantries
      const gantries = {
        ewW: createSignalGantry(jx - 8.4, 9.5, 0, poleMat, boxMat),
        ewE: createSignalGantry(jx + 8.4, -9.5, Math.PI, poleMat, boxMat),
        nsN: createSignalGantry(jx - 6.2, -10.5, -Math.PI / 2, poleMat, boxMat),
        nsS: createSignalGantry(jx + 6.2, 10.5, Math.PI / 2, poleMat, boxMat),
      };
      Object.values(gantries).forEach((gt) => scene.add(gt));

      // Floating J1..J4 sign sprite
      const sprite = createJunctionLabelSprite(jid, metaJ?.shortName || jid);
      sprite.position.set(jx, 12.2, -2);
      scene.add(sprite);

      // Low-rise corner buildings set well back on the north side (never block camera)
      const addBld = (bx, bz, w, h, d) => {
        const geom = new THREE.BoxGeometry(w, h, d);
        const b = new THREE.Mesh(geom, bldMat);
        b.position.set(bx, h / 2, bz);
        scene.add(b);
        const edge = new THREE.LineSegments(new THREE.EdgesGeometry(geom), bldEdgeMat);
        edge.position.copy(b.position);
        scene.add(edge);
      };
      addBld(jx - 19, -24, 15, 11 + (idx % 2) * 4, 12);
      addBld(jx + 19, -24, 15, 9 + ((idx + 1) % 2) * 5, 12);

      // Exit-road blocker hazard car + pulsing danger zone per junction
      const blockerGroup = new THREE.Group();
      const hazardCar = createVehicleMesh('car', sharedMats);
      hazardCar.rotation.y = Math.PI / 2;
      hazardCar.position.set(jx + 18, 0, 5.4);
      blockerGroup.add(hazardCar);
      const dangerZone = new THREE.Mesh(
        new THREE.PlaneGeometry(18, 6.8),
        new THREE.MeshBasicMaterial({ color: 0xf43f5e, transparent: true, opacity: 0.34, side: THREE.DoubleSide })
      );
      dangerZone.rotation.x = -Math.PI / 2;
      dangerZone.position.set(jx + 18, 0.13, 4.1);
      blockerGroup.add(dangerZone);
      const coneMat = new THREE.MeshBasicMaterial({ color: 0xf97316 });
      [14, 21].forEach((cx) => {
        const cone = new THREE.Mesh(new THREE.ConeGeometry(0.32, 0.85, 8), coneMat);
        cone.position.set(jx + cx, 0.43, 1.8);
        blockerGroup.add(cone);
      });
      blockerGroup.visible = false;
      scene.add(blockerGroup);

      // 2 Pedestrians per junction walking across the crosswalk when EW is red
      for (let pi = 0; pi < 2; pi++) {
        const p = createPedestrian(pi === 0 ? 0x34d399 : 0x60a5fa);
        const px = jx + (pi === 0 ? -6.3 : 6.3);
        p.position.set(px, 0, pi === 0 ? -8.2 : 8.2);
        scene.add(p);
        peds.push({ mesh: p, jIdx: idx, dir: pi === 0 ? 1 : -1 });
      }

      juncRig[jid] = { x: jx, gantries, strips, blockerGroup, dangerZone };
    });

    // Dedicated ambulance mesh traveling on clean inner emergency lane z = +0.9 (never clips queues!)
    const ambulance = createAmbulanceMesh();
    ambulance.rotation.y = Math.PI / 2;
    ambulance.position.set(CORRIDOR_X.J1 - 15, 0, 0.9);
    ambulance.visible = false;
    scene.add(ambulance);

    // Non-overlapping lateral sublane tracks (HARD zero pass-through physics!)
    const tracks = [];
    const addTrack = (id, dir, coordFixed, vlist, axis, sign, jId = null) => {
      tracks.push({ id, dir, coordFixed, vehicles: vlist, axis, sign, jId });
    };

    const spawnTrack = (dir, coordFixed, types, startCoord, spacing, jId = null) => {
      const list = [];
      types.forEach((type, i) => {
        const mesh = createVehicleMesh(type, sharedMats);
        const maxSpeed =
          type === 'two_wheeler' ? 14.5 : type === 'bus' ? 9.0 : type === 'auto_rickshaw' ? 10.5 : 12.2;
        const pos = startCoord - i * spacing;
        if (dir === 'EB') {
          mesh.rotation.y = Math.PI / 2;
          mesh.position.set(pos, 0, coordFixed);
        } else if (dir === 'WB') {
          mesh.rotation.y = -Math.PI / 2;
          mesh.position.set(-pos, 0, coordFixed);
        } else if (dir === 'SB') {
          mesh.rotation.y = 0;
          mesh.position.set(coordFixed, 0, pos);
        } else {
          mesh.rotation.y = Math.PI;
          mesh.position.set(coordFixed, 0, -pos);
        }
        scene.add(mesh);
        list.push({
          mesh,
          type,
          length: mesh.userData.length || 4.0,
          coord: pos, // Always monotonically increasing in travel direction!
          speed: maxSpeed * 0.65,
          maxSpeed,
          jId,
        });
      });
      addTrack(
        `${dir}_${coordFixed}_${jId || 'main'}`,
        dir,
        coordFixed,
        list,
        dir === 'EB' || dir === 'WB' ? 'x' : 'z',
        dir === 'EB' || dir === 'SB' ? 1 : -1,
        jId
      );
    };

    // EW Arterial — strictly separated non-overlapping lateral tracks!
    // EB outer (buses/cars/autos), EB inner (cars/autos), EB filter sublane (bikes), EB curb sublane (bikes)
    spawnTrack('EB', 5.4, ['car', 'bus', 'car', 'auto_rickshaw', 'car', 'bus', 'car', 'auto_rickshaw', 'car', 'car', 'auto_rickshaw', 'car'], 165, 29);
    spawnTrack('EB', 2.45, ['car', 'auto_rickshaw', 'car', 'car', 'auto_rickshaw', 'car', 'car', 'auto_rickshaw', 'car', 'car', 'car'], 155, 31);
    spawnTrack('EB', 3.95, ['two_wheeler', 'two_wheeler', 'two_wheeler', 'two_wheeler', 'two_wheeler', 'two_wheeler', 'two_wheeler', 'two_wheeler', 'two_wheeler', 'two_wheeler'], 148, 33);
    // WB outer, WB inner, WB filter sublane
    spawnTrack('WB', -5.4, ['bus', 'car', 'auto_rickshaw', 'car', 'car', 'bus', 'auto_rickshaw', 'car', 'car', 'car'], 160, 34);
    spawnTrack('WB', -2.45, ['car', 'car', 'auto_rickshaw', 'car', 'car', 'auto_rickshaw', 'car', 'car', 'car'], 145, 36);
    spawnTrack('WB', -3.95, ['two_wheeler', 'two_wheeler', 'two_wheeler', 'two_wheeler', 'two_wheeler', 'two_wheeler', 'two_wheeler', 'two_wheeler'], 140, 40);

    // NS Cross-Streets (one SB and one NB lane per junction)
    JUNC_IDS.forEach((jid, idx) => {
      const jx = CORRIDOR_X[jid];
      spawnTrack('SB', jx - 2.25, ['car', 'two_wheeler', 'auto_rickshaw', 'car'], 38 - idx * 5, 22, jid);
      spawnTrack('NB', jx + 2.25, ['auto_rickshaw', 'car', 'two_wheeler', 'car'], 34 - idx * 4, 22, jid);
    });

    // Helper: check if any perpendicular vehicle currently occupies a junction conflict box
    const ewBoxOccupied = (jx) =>
      tracks.some(
        (tr) =>
          (tr.dir === 'EB' || tr.dir === 'WB') &&
          tr.vehicles.some((v) => {
            const worldX = tr.sign * v.coord;
            return worldX > jx - 7.8 && worldX < jx + 7.8;
          })
      );
    const nsBoxOccupied = (jid) =>
      tracks.some(
        (tr) =>
          (tr.dir === 'SB' || tr.dir === 'NB') &&
          tr.jId === jid &&
          tr.vehicles.some((v) => {
            const worldZ = tr.sign * v.coord;
            return worldZ > -9.2 && worldZ < 9.2;
          })
      );

    // Synchronous initial render
    controls.update();
    renderer.render(scene, camera);

    const ro = new ResizeObserver(() => {
      const w = el.clientWidth || 800;
      const h = el.clientHeight || 410;
      camera.aspect = w / h;
      camera.updateProjectionMatrix();
      renderer.setSize(w, h);
    });
    ro.observe(el);

    let animId = 0;
    let lastT = performance.now();
    let clock = 0;
    let smoothAmbX = CORRIDOR_X.J1 - 16;

    const animate = (now) => {
      animId = requestAnimationFrame(animate);
      const dt = Math.min(0.04, (now - lastT) / 1000);
      lastT = now;
      clock += dt;

      const { tick: curTick, simRunning: liveOn, followAmb: follow } = stateRef.current;
      const jList = curTick?.junctions || [];
      const blockedJunc = curTick?.faults?.blocked_exit_junc || null;

      // 1. Resolve signal states & update 3D gantries + road-surface LED stop bars
      const lightMap = {};
      JUNC_IDS.forEach((jid, idx) => {
        const jData = jList.find((j) => j.id === jid) || { id: jid, phase: 0, signal_state: 'GREEN', exit_occ: 0.3, evp_state: 'NORMAL' };
        const st = resolvePhaseStates(jData, blockedJunc, liveOn, clock, idx);
        lightMap[jid] = st;

        const rig = juncRig[jid];
        setLampState(rig.gantries.ewW, st.ewState);
        setLampState(rig.gantries.ewE, st.ewState);
        setLampState(rig.gantries.nsN, st.nsState);
        setLampState(rig.gantries.nsS, st.nsState);

        const ewHex = colorHexForState(st.ewState);
        const nsHex = colorHexForState(st.nsState);
        rig.strips.eb.material.color.setHex(ewHex);
        rig.strips.wb.material.color.setHex(ewHex);
        rig.strips.sb.material.color.setHex(nsHex);
        rig.strips.nb.material.color.setHex(nsHex);

        rig.blockerGroup.visible = st.isBlocked;
        if (st.isBlocked) {
          rig.dangerZone.material.opacity = 0.24 + 0.16 * Math.abs(Math.sin(clock * 4.5));
        }
      });

      // 2. Hard collision-free car-following update per track (front-to-back)
      const MIN_GAP = 1.65;
      tracks.forEach((tr) => {
        const isEW = tr.axis === 'x';
        const limit = isEW ? CORRIDOR_HALF_LEN : CROSS_HALF_LEN;

        // Sort strictly from leader (highest coord) to follower (lowest coord)
        tr.vehicles.sort((a, b) => b.coord - a.coord);

        for (let i = 0; i < tr.vehicles.length; i++) {
          const v = tr.vehicles[i];
          let targetSpeed = v.maxSpeed;
          let hardMaxCoord = Infinity;

          // Rule A: Leader vehicle ahead in the exact same track (hard bumper clamp!)
          if (i > 0) {
            const ahead = tr.vehicles[i - 1];
            const minCenterDist = 0.5 * v.length + 0.5 * ahead.length + MIN_GAP;
            const gap = ahead.coord - v.coord - minCenterDist;
            hardMaxCoord = Math.min(hardMaxCoord, ahead.coord - minCenterDist);
            if (gap <= 0.25) {
              targetSpeed = 0;
            } else if (gap < 10.0) {
              targetSpeed = Math.min(targetSpeed, Math.max(0, ahead.speed * 0.9, (gap / 10.0) * v.maxSpeed));
            }
          }

          // Rule B: Traffic light stop lines & intersection conflict-box clearance lock
          const front = v.coord + 0.5 * v.length;
          if (isEW) {
            for (const jid of JUNC_IDS) {
              const jx = CORRIDOR_X[jid];
              const stopCoord = tr.sign * jx - 8.5; // stop line ahead of crosswalk
              const distToStop = stopCoord - front;
              const st = lightMap[jid];
              const needStop =
                st.ewState !== 'GREEN' ||
                (distToStop >= -0.2 && distToStop < 3.0 && nsBoxOccupied(jid));
              if (needStop && distToStop >= -0.5 && distToStop < 20.0) {
                hardMaxCoord = Math.min(hardMaxCoord, stopCoord - 0.5 * v.length);
                if (distToStop <= 0.6) targetSpeed = 0;
                else targetSpeed = Math.min(targetSpeed, (distToStop / 20.0) * v.maxSpeed);
              }
              // Hard stop behind blocked exit road hazard car on EB
              if (tr.dir === 'EB' && st.isBlocked) {
                const hazardBack = jx + 15.0;
                const dHaz = hazardBack - front;
                if (dHaz >= -0.5 && dHaz < 16.0) {
                  hardMaxCoord = Math.min(hardMaxCoord, hazardBack - 0.5 * v.length);
                  if (dHaz <= 0.8) targetSpeed = 0;
                  else targetSpeed = Math.min(targetSpeed, (dHaz / 16.0) * v.maxSpeed);
                }
              }
            }
          } else {
            const st = lightMap[tr.jId];
            const stopCoord = -11.5;
            const distToStop = stopCoord - front;
            const needStop =
              st.nsState !== 'GREEN' ||
              (distToStop >= -0.2 && distToStop < 3.0 && ewBoxOccupied(CORRIDOR_X[tr.jId]));
            if (needStop && distToStop >= -0.5 && distToStop < 18.0) {
              hardMaxCoord = Math.min(hardMaxCoord, stopCoord - 0.5 * v.length);
              if (distToStop <= 0.6) targetSpeed = 0;
              else targetSpeed = Math.min(targetSpeed, (distToStop / 18.0) * v.maxSpeed);
            }
          }

          // Smooth acceleration / braking
          const accelRate = targetSpeed < v.speed ? 10.0 : 4.2;
          v.speed += (targetSpeed - v.speed) * Math.min(1, dt * accelRate);
          if (v.speed < 0.08 && targetSpeed === 0) v.speed = 0;

          v.coord = Math.min(hardMaxCoord, v.coord + v.speed * dt);

          // Safe wrap-around respawn only if entry zone is completely clear
          if (v.coord > limit) {
            const rearMost = tr.vehicles[tr.vehicles.length - 1];
            const spawnCoord = -limit;
            const minSpawnClear = 0.5 * v.length + 0.5 * rearMost.length + MIN_GAP + 2.0;
            if (rearMost === v || rearMost.coord - spawnCoord > minSpawnClear) {
              v.coord = spawnCoord;
            }
          }

          if (isEW) {
            v.mesh.position.x = tr.sign * v.coord;
          } else {
            v.mesh.position.z = tr.sign * v.coord;
          }
        }
      });

      // 3. Animate pedestrians crossing safely when EW is red
      peds.forEach((p) => {
        const jid = JUNC_IDS[p.jIdx];
        if (lightMap[jid].ewState === 'ALL_RED') {
          p.mesh.position.z += p.dir * dt * 2.1;
          if (p.mesh.position.z > 8.2) p.dir = -1;
          if (p.mesh.position.z < -8.2) p.dir = 1;
        }
      });

      // 4. Continuous J1 -> J4 Ambulance journey synced to real 2D GPS progress
      const amb = curTick?.ambulance;
      const ambOn = Boolean(amb?.active);
      ambulance.visible = ambOn;
      if (ambOn) {
        const targetX = gpsToCorridorX(amb.lat, amb.lon);
        if (targetX != null) {
          smoothAmbX += (targetX - smoothAmbX) * Math.min(1, dt * 4.5);
        } else {
          smoothAmbX += dt * 18.0;
          if (smoothAmbX > CORRIDOR_X.J4 + 28) smoothAmbX = CORRIDOR_X.J1 - 24;
        }
        ambulance.position.set(smoothAmbX, 0, 0.9);
        const blink = Math.sin(clock * 15.0) > 0;
        ambulance.userData.redBeacon.material.color.setHex(blink ? 0xff2244 : 0x440011);
        ambulance.userData.blueBeacon.material.color.setHex(blink ? 0x001a33 : 0x0ea5e9);
        ambulance.userData.redLight.intensity = blink ? 3.0 : 0.0;
        ambulance.userData.blueLight.intensity = blink ? 0.0 : 3.0;
        ambulance.userData.halo.scale.setScalar(1.0 + 0.14 * Math.sin(clock * 6.0));

        // Follow Ambulance tracking camera!
        if (follow) {
          const desiredTarget = new THREE.Vector3(smoothAmbX + 8, 1.5, 0.9);
          const desiredPos = new THREE.Vector3(smoothAmbX - 24, 15, 24);
          controls.target.lerp(desiredTarget, Math.min(1, dt * 3.5));
          camera.position.lerp(desiredPos, Math.min(1, dt * 2.5));
        }
      }

      controls.update();
      renderer.render(scene, camera);
    };
    animId = requestAnimationFrame(animate);

    return () => {
      cancelAnimationFrame(animId);
      ro.disconnect();
      controls.dispose();
      renderer.dispose();
    };
  }, []);

  return (
    <div className="relative rounded-xl border border-room-border overflow-hidden bg-room-900 shadow-lg">
      {/* Header Controls */}
      <div className="flex flex-wrap items-center justify-between gap-2 px-3.5 py-2 border-b border-room-border bg-room-850/90">
        <div className="flex items-center gap-2">
          <Box className="w-4 h-4 text-emerald-400" />
          <h2 className="text-xs font-bold uppercase tracking-wider text-slate-200">
            3D 4-Junction Corridor &mdash; {activeJunc?.id || selectedJunctionId}: {meta?.shortName || ''}
          </h2>
        </div>

        <div className="flex flex-wrap items-center gap-1.5">
          {/* Junction focus buttons */}
          <div className="flex rounded bg-room-950 border border-room-border p-0.5 text-[10px]">
            {JUNC_IDS.map((jid) => (
              <button
                key={jid}
                onClick={() => handleSelectJunction(jid)}
                className={`px-2 py-0.5 rounded font-bold transition ${
                  preset !== 'corridor' && !followAmb && selectedJunctionId === jid
                    ? 'bg-emerald-600 text-white'
                    : 'text-slate-400 hover:text-slate-200'
                }`}
              >
                {jid}
              </button>
            ))}
          </div>

          {/* Camera mode presets */}
          <div className="flex items-center gap-0.5 rounded bg-room-950 border border-room-border p-0.5 text-[10px]">
            <Camera className="w-3 h-3 text-slate-500 ml-1 mr-0.5" />
            <button
              onClick={() => handlePresetClick('corridor')}
              className={`px-2 py-0.5 rounded font-medium transition ${
                preset === 'corridor' ? 'bg-slate-700 text-white' : 'text-slate-400 hover:text-slate-200'
              }`}
            >
              Corridor
            </button>
            <button
              onClick={() => handlePresetClick('iso')}
              className={`px-2 py-0.5 rounded font-medium transition ${
                preset === 'iso' ? 'bg-slate-700 text-white' : 'text-slate-400 hover:text-slate-200'
              }`}
            >
              Iso
            </button>
            <button
              onClick={() => handlePresetClick('top')}
              className={`px-2 py-0.5 rounded font-medium transition ${
                preset === 'top' ? 'bg-slate-700 text-white' : 'text-slate-400 hover:text-slate-200'
              }`}
            >
              Top
            </button>
            <button
              onClick={() => handlePresetClick('street')}
              className={`px-2 py-0.5 rounded font-medium transition ${
                preset === 'street' ? 'bg-slate-700 text-white' : 'text-slate-400 hover:text-slate-200'
              }`}
            >
              Street
            </button>
            <button
              onClick={() => handlePresetClick('follow')}
              className={`flex items-center gap-1 px-2 py-0.5 rounded font-bold transition ${
                followAmb
                  ? 'bg-rose-600 text-white shadow'
                  : 'text-rose-300 hover:bg-rose-500/20'
              }`}
            >
              <Navigation className="w-2.5 h-2.5" />
              Follow Amb
            </button>
          </div>
        </div>
      </div>

      {/* 3D Canvas */}
      <div className="relative w-full h-[380px] xl:h-[420px] bg-[#070d1a]">
        {webglError ? (
          <div className="h-full flex flex-col items-center justify-center text-slate-300 text-xs gap-2 p-6 text-center">
            <Layers className="w-8 h-8 text-amber-400" />
            <p>{webglError}</p>
          </div>
        ) : (
          <div ref={containerRef} className="w-full h-full cursor-grab active:cursor-grabbing" />
        )}

        {/* Ambulance Live Journey Progress Bar (visible when active!) */}
        {ambActiveProp && !webglError && (
          <div className="absolute top-3 left-1/2 -translate-x-1/2 w-[320px] sm:w-[400px] rounded-lg bg-slate-950/90 backdrop-blur border border-rose-500/60 px-3 py-2 shadow-xl">
            <div className="flex items-center justify-between text-[10px] mb-1.5">
              <span className="flex items-center gap-1.5 font-bold text-rose-300">
                <Siren className="w-3.5 h-3.5 animate-pulse" />
                {tick?.ambulance?.id || 'AMB'} &bull; {tick?.ambulance?.severity || 'CODE_1'}
              </span>
              <span className="font-mono text-slate-200">
                ETA {tick?.ambulance?.eta_sec != null ? `${Number(tick.ambulance.eta_sec).toFixed(0)}s` : '--'}
                {' '}&bull; T_flush {tick?.ambulance?.t_flush_sec != null ? `${Number(tick.ambulance.t_flush_sec).toFixed(0)}s` : '--'}
              </span>
            </div>
            <div className="relative h-1.5 rounded-full bg-slate-800">
              <div
                className="h-full rounded-full bg-gradient-to-r from-rose-500 to-amber-400 transition-all duration-500"
                style={{ width: `${ambProgressPct}%` }}
              />
              {JUNC_IDS.map((jid, i) => (
                <div
                  key={jid}
                  style={{ left: `${(i / 3) * 100}%` }}
                  className="absolute -top-1 -translate-x-1/2 flex flex-col items-center"
                >
                  <span className="h-3.5 w-3.5 rounded-full bg-slate-950 border-2 border-emerald-400 text-[6px] font-bold text-white flex items-center justify-center">
                    {i + 1}
                  </span>
                </div>
              ))}
            </div>
          </div>
        )}

        {/* Top-Left Live Signal Badge */}
        {!webglError && (
          <div className="pointer-events-none absolute top-3 left-3 rounded-lg bg-slate-950/80 backdrop-blur border border-slate-700/70 px-2.5 py-1.5 text-[10px]">
            <div className="font-bold text-white">
              {simRunning ? 'LIVE TELEMETRY SIGNALS' : 'PREVIEW SIGNAL CYCLE (Click Start Sim for Live)'}
            </div>
            <div className="text-slate-400 text-[9px]">
              Stop-line LED bars &amp; gantries glow <span className="text-emerald-400 font-semibold">Green</span> /{' '}
              <span className="text-amber-300 font-semibold">Yellow</span> /{' '}
              <span className="text-rose-400 font-semibold">Red</span>
            </div>
          </div>
        )}

        {/* Bottom Legend */}
        {!webglError && (
          <div className="pointer-events-none absolute bottom-2.5 left-3 right-3 flex flex-wrap items-center justify-between gap-2 text-[9.5px]">
            <div className="flex items-center gap-2.5 bg-slate-950/80 backdrop-blur border border-slate-800 rounded px-2.5 py-1 text-slate-300">
              <span className="flex items-center gap-1"><span className="h-2 w-2 rounded-sm bg-cyan-400" /> 2W Filter</span>
              <span className="flex items-center gap-1"><span className="h-2 w-2 rounded-sm bg-yellow-400" /> Auto</span>
              <span className="flex items-center gap-1"><span className="h-2 w-2 rounded-sm bg-slate-300" /> Car</span>
              <span className="flex items-center gap-1"><span className="h-2 w-2 rounded-sm bg-red-500" /> Bus</span>
              <span className="flex items-center gap-1"><span className="h-2 w-2 rounded-sm bg-emerald-400" /> Ped</span>
              <span className="flex items-center gap-1"><span className="h-2 w-2 rounded-full bg-rose-500" /> Ambulance</span>
            </div>
            <div className="flex items-center gap-1 bg-slate-950/80 backdrop-blur border border-slate-800 rounded px-2 py-1 text-slate-400">
              <Move3d className="w-3 h-3" /> Drag to orbit &bull; Right-drag to pan &bull; Scroll to zoom
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
