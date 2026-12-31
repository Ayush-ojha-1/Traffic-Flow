import React, { useEffect, useRef, useState } from 'react';
import * as THREE from 'three';
import { OrbitControls } from 'three/examples/jsm/controls/OrbitControls.js';
import { Box, Camera, Layers, Move3d, Navigation, Siren, Volume2, VolumeX } from 'lucide-react';
import { JUNCTION_META } from '../data/fallbackFixtures';

// Continuous 4-junction Pimpri corridor layout along the X axis
const CORRIDOR_X = { J1: -120, J2: -40, J3: 40, J4: 120 };
const JUNC_IDS = ['J1', 'J2', 'J3', 'J4'];
const CORRIDOR_HALF_LEN = 235; // x in [-235, +235]
const CROSS_HALF_LEN = 88;     // z in [-88, +88]
const J1_LAT = 18.627921;
const J1_LON = 73.800915;
const J4_LAT = 18.619467;
const J4_LON = 73.8198;

// IRC:106-1990 PCU weights matching engine/config.py
const PCU_WEIGHT = {
  two_wheeler: 0.75,
  auto_rickshaw: 2.0,
  car: 1.0,
  bus: 3.7,
};

// Smart 3D adaptive signal bounds (responsive visual cadence)
const VIS_MIN_GREEN = 5.5;
const VIS_MAX_GREEN = 12.0;
const VIS_STARVATION_CAP = 20.0;
const VIS_YELLOW = 2.0;
const VIS_ALL_RED = 1.2;

// Rounded Webster Fixed benchmark numbers shown above every signal gantry in Fixed mode
const WEBSTER_FIXED_SEC = { peak: 52, offpeak: 26, event: 55 };

// Pedestrian safe curb coordinates (strictly outside the 16m EW road ±8m)
const CURB_Z = 9.8;
const ON_ROAD_Z = 8.9;
const PED_WALK_SPEED = 2.6;

const CAMERA_PRESETS = {
  corridor: { label: 'Full Corridor', pos: [0, 102, 168], target: [0, 0, 0] },
  iso: { label: 'Junction Iso', posOff: [26, 25, 30], targetOff: [0, 0, 0] },
  top: { label: 'Top-Down', posOff: [0.1, 48, 0.1], targetOff: [0, 0, 0] },
  street: { label: 'Street Level', posOff: [-24, 5.5, 11], targetOff: [6, 1.5, 0] },
};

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

// Procedural Indian vehicle meshes (oriented facing +Z locally)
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
    const tlMat = new THREE.MeshBasicMaterial({ color: 0x7f1d1d });
    const tlL = new THREE.Mesh(new THREE.BoxGeometry(0.32, 0.13, 0.08), tlMat);
    tlL.position.set(-0.54, 0.58, -1.92);
    const tlR = tlL.clone(); tlR.position.x = 0.54;
    g.add(lower, cabin, glass, hlL, hlR, tlL, tlR);
    g.userData.length = 4.2;
    g.userData.brakeMat = tlMat;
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

  const halo = new THREE.Mesh(
    new THREE.RingGeometry(2.6, 3.5, 24),
    new THREE.MeshBasicMaterial({ color: 0xf43f5e, transparent: true, opacity: 0.75, side: THREE.DoubleSide })
  );
  halo.rotation.x = -Math.PI / 2;
  halo.position.y = 0.16;

  // Dynamic rear brake lights so ambulance visibly brakes behind traffic
  const brakeMat = new THREE.MeshBasicMaterial({ color: 0x7f1d1d });
  const tlL = new THREE.Mesh(new THREE.BoxGeometry(0.34, 0.16, 0.08), brakeMat);
  tlL.position.set(-0.62, 0.65, -2.57);
  const tlR = tlL.clone();
  tlR.position.x = 0.62;

  g.add(body, stripe, glass, redBeacon, blueBeacon, redLight, blueLight, halo, tlL, tlR);
  g.userData = { redBeacon, blueBeacon, redLight, blueLight, halo, brakeMat, length: 5.2 };
  return g;
}

function drawTimerBadgeCanvas(canvas, label, state = 'GREEN') {
  const palette =
    state === 'GREEN'
      ? { border: '#10b981', text: '#34d399' }
      : state === 'YELLOW'
      ? { border: '#fbbf24', text: '#fde047' }
      : { border: '#f43f5e', text: '#fda4af' };

  const ctx = canvas.getContext('2d');
  ctx.clearRect(0, 0, canvas.width, canvas.height);
  ctx.fillStyle = 'rgba(9, 14, 26, 0.94)';
  ctx.strokeStyle = palette.border;
  ctx.lineWidth = 6;
  ctx.beginPath();
  ctx.roundRect(6, 6, canvas.width - 12, canvas.height - 12, 16);
  ctx.fill();
  ctx.stroke();

  ctx.fillStyle = palette.text;
  ctx.font = 'bold 42px Segoe UI, sans-serif';
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.fillText(label, canvas.width / 2, canvas.height / 2 + 1);
}

function createTimerBadgeSprite(initialLabel = '52s', initialState = 'GREEN') {
  const canvas = document.createElement('canvas');
  canvas.width = 128;
  canvas.height = 76;
  drawTimerBadgeCanvas(canvas, initialLabel, initialState);
  const tex = new THREE.CanvasTexture(canvas);
  const mat = new THREE.SpriteMaterial({ map: tex, transparent: true, depthTest: false });
  const sprite = new THREE.Sprite(mat);
  sprite.scale.set(2.8, 1.65, 1);
  sprite.visible = false;
  sprite.userData = {
    canvas,
    texture: tex,
    cacheKey: `${initialLabel}|${initialState}`,
  };
  return sprite;
}

function updateTimerBadge(sprite, label, state) {
  if (!sprite) return;
  const cacheKey = `${label}|${state}`;
  if (sprite.userData.cacheKey === cacheKey) return;
  sprite.userData.cacheKey = cacheKey;
  drawTimerBadgeCanvas(sprite.userData.canvas, label, state);
  sprite.userData.texture.needsUpdate = true;
}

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

  const topBar = new THREE.Mesh(
    new THREE.BoxGeometry(0.55, 0.26, 4.2),
    new THREE.MeshBasicMaterial({ color: 0x10b981 })
  );
  topBar.position.set(0, 6.8, -2.0);

  const timerSprite = createTimerBadgeSprite('52s', 'GREEN');
  timerSprite.position.set(0, 8.15, -2.2);

  g.add(pole, arm, box, red, yellow, green, topBar, timerSprite);
  g.position.set(x, 0, z);
  g.rotation.y = rotY;
  g.userData = { red, yellow, green, topBar, timerSprite };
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
  dispatchSeq = 0,
  mode = 'pravah',
  scenario = 'peak',
  speed = 1,
  onLiveTelemetry = null,
}) {
  const containerRef = useRef(null);
  const cameraRef = useRef(null);
  const controlsRef = useRef(null);
  const sirenRef = useRef(null);
  const stateRef = useRef({
    tick,
    selectedJunctionId,
    simRunning,
    followAmb: false,
    preset: 'corridor',
    dispatchSeq: 0,
    sirenMuted: false,
    mode: 'pravah',
    scenario: 'peak',
    speed: 1,
    onLiveTelemetry: null,
  });
  const [webglError, setWebglError] = useState(null);
  const [preset, setPreset] = useState('corridor');
  const [followAmb, setFollowAmb] = useState(false);
  const [sirenMuted, setSirenMuted] = useState(false);
  const [hudSnapshot, setHudSnapshot] = useState({
    ewState: 'GREEN',
    nsState: 'ALL_RED',
    reason: 'ADAPTIVE BALANCE',
    ewPcu: 0,
    nsPcu: 0,
    pedsCrossing: 0,
    ambActive: false,
    ambElapsedSec: 0,
    ambSpeedKmh: 0,
    ambStatus: 'IDLE',
    ambProgressPct: 0,
  });

  const stopSiren = () => {
    const s = sirenRef.current;
    if (!s) return;
    sirenRef.current = null;
    try {
      s.osc.stop();
      s.lfo.stop();
      s.osc.disconnect();
      s.lfo.disconnect();
      s.lfoGain.disconnect();
      s.gain.disconnect();
      if (s.ctx.state !== 'closed') {
        s.ctx.close().catch(() => {});
      }
    } catch {
      // Ignore Web Audio teardown errors
    }
  };

  const startSiren = () => {
    try {
      if (sirenRef.current) {
        if (sirenRef.current.ctx.state === 'suspended') {
          sirenRef.current.ctx.resume().catch(() => {});
        }
        sirenRef.current.gain.gain.setTargetAtTime(
          stateRef.current.sirenMuted ? 0 : 0.055,
          sirenRef.current.ctx.currentTime,
          0.04
        );
        return;
      }
      const AudioCtx = window.AudioContext || window.webkitAudioContext;
      if (!AudioCtx) return;
      const ctx = new AudioCtx();
      if (ctx.state === 'suspended') {
        ctx.resume().catch(() => {});
      }
      const osc = ctx.createOscillator();
      const lfo = ctx.createOscillator();
      const lfoGain = ctx.createGain();
      const gain = ctx.createGain();

      // Classic two-tone alternating emergency siren: 650 Hz <-> 920 Hz
      osc.type = 'sawtooth';
      osc.frequency.value = 785;
      lfo.type = 'triangle';
      lfo.frequency.value = 1.45;
      lfoGain.gain.value = 135;

      gain.gain.value = stateRef.current.sirenMuted ? 0 : 0.055;

      lfo.connect(lfoGain);
      lfoGain.connect(osc.frequency);
      osc.connect(gain);
      gain.connect(ctx.destination);

      osc.start();
      lfo.start();
      sirenRef.current = { ctx, osc, lfo, lfoGain, gain };
    } catch {
      // Audio unavailable or blocked by browser autoplay policy
    }
  };

  const toggleSirenMute = () => {
    setSirenMuted((prev) => {
      const next = !prev;
      const s = sirenRef.current;
      if (s) {
        try {
          if (!next && s.ctx.state === 'suspended') {
            s.ctx.resume().catch(() => {});
          }
          s.gain.gain.setTargetAtTime(next ? 0 : 0.055, s.ctx.currentTime, 0.04);
        } catch {
          // Ignore gain update errors
        }
      }
      return next;
    });
  };

  const ambActiveProp = Boolean(tick?.ambulance?.active);

  const prevAmbActiveRef = useRef(false);
  const prevDispatchSeqRef = useRef(dispatchSeq);
  useEffect(() => {
    const newDispatch = dispatchSeq > prevDispatchSeqRef.current;
    if (newDispatch || (ambActiveProp && !prevAmbActiveRef.current)) {
      setFollowAmb(true);
      setPreset('follow');
    }
    prevAmbActiveRef.current = ambActiveProp;
    prevDispatchSeqRef.current = dispatchSeq;
  }, [ambActiveProp, dispatchSeq]);

  stateRef.current = {
    tick,
    selectedJunctionId,
    simRunning,
    followAmb,
    preset,
    dispatchSeq,
    sirenMuted,
    mode,
    scenario,
    speed,
    onLiveTelemetry,
  };

  const activeJunc =
    (tick?.junctions || []).find((j) => j.id === selectedJunctionId) ||
    tick?.junctions?.[1] ||
    tick?.junctions?.[0] ||
    null;
  const meta = JUNCTION_META.find((m) => m.id === (activeJunc?.id || selectedJunctionId));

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
      700
    );
    camera.position.set(...CAMERA_PRESETS.corridor.pos);
    cameraRef.current = camera;

    const controls = new OrbitControls(camera, renderer.domElement);
    controls.enableDamping = true;
    controls.dampingFactor = 0.08;
    controls.maxPolarAngle = Math.PI / 2.06;
    controls.minDistance = 12;
    controls.maxDistance = 300;
    controlsRef.current = controls;

    scene.add(new THREE.HemisphereLight(0xbfdbfe, 0x1e293b, 1.35));
    const dir = new THREE.DirectionalLight(0xffffff, 1.35);
    dir.position.set(40, 85, 55);
    scene.add(dir);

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
    const sidewalkMat = new THREE.MeshStandardMaterial({ color: 0x263145, roughness: 0.95 });
    const whiteMat = new THREE.MeshBasicMaterial({ color: 0xe2e8f0 });
    const yellowMat = new THREE.MeshBasicMaterial({ color: 0xfacc15 });
    const bldMat = new THREE.MeshStandardMaterial({ color: 0x16243d, roughness: 0.55, metalness: 0.25 });
    const bldEdgeMat = new THREE.LineBasicMaterial({ color: 0x26416b });

    // Ground plane + grid
    const ground = new THREE.Mesh(
      new THREE.PlaneGeometry(620, 280),
      new THREE.MeshStandardMaterial({ color: 0x0d1526, roughness: 0.95 })
    );
    ground.rotation.x = -Math.PI / 2;
    scene.add(ground);
    const grid = new THREE.GridHelper(580, 58, 0x1e293b, 0x111d33);
    grid.position.y = 0.01;
    scene.add(grid);

    // Continuous 4-lane EW arterial
    const ewRoad = new THREE.Mesh(new THREE.BoxGeometry(CORRIDOR_HALF_LEN * 2, 0.08, 16), asphaltMat);
    ewRoad.position.y = 0.04;
    scene.add(ewRoad);

    // Southern parallel bypass road
    const bypass = new THREE.Mesh(new THREE.BoxGeometry(CORRIDOR_HALF_LEN * 2, 0.06, 6), bypassMat);
    bypass.position.set(0, 0.03, 30);
    scene.add(bypass);

    // Yellow median center divider
    for (let x = -CORRIDOR_HALF_LEN + 6; x < CORRIDOR_HALF_LEN - 6; x += 4) {
      if (JUNC_IDS.some((id) => Math.abs(x - CORRIDOR_X[id]) < 8.8)) continue;
      const dash = new THREE.Mesh(new THREE.BoxGeometry(3.8, 0.02, 0.25), yellowMat);
      dash.position.set(x, 0.1, 0);
      scene.add(dash);
    }

    // Dashed EW lane dividers
    for (let x = -CORRIDOR_HALF_LEN + 6; x < CORRIDOR_HALF_LEN - 6; x += 6) {
      if (JUNC_IDS.some((id) => Math.abs(x - CORRIDOR_X[id]) < 8.8)) continue;
      for (const z of [-3.85, 3.85]) {
        const dash = new THREE.Mesh(new THREE.BoxGeometry(2.4, 0.02, 0.14), whiteMat);
        dash.position.set(x, 0.1, z);
        scene.add(dash);
      }
    }

    // Build all 4 signalized junctions J1..J4 + smart adaptive controller states
    const juncRig = {};
    const juncCtrl = {};
    const peds = [];

    JUNC_IDS.forEach((jid, idx) => {
      const jx = CORRIDOR_X[jid];
      const metaJ = JUNCTION_META.find((m) => m.id === jid);

      // NS cross-street (wider & slightly longer so side roads feel proportional)
      const nsRoad = new THREE.Mesh(new THREE.BoxGeometry(11.5, 0.09, CROSS_HALF_LEN * 2), asphaltMat);
      nsRoad.position.set(jx, 0.045, 0);
      scene.add(nsRoad);

      // Dashed yellow center divider along NS cross-street
      for (let z = 12; z < CROSS_HALF_LEN - 4; z += 4.5) {
        for (const sz of [-1, 1]) {
          const nsDash = new THREE.Mesh(new THREE.BoxGeometry(0.22, 0.02, 2.4), yellowMat);
          nsDash.position.set(jx, 0.1, sz * z);
          scene.add(nsDash);
        }
      }

      // Raised sidewalk waiting pads at the 4 corners (where pedestrians safely wait!)
      for (const sx of [-1, 1]) {
        for (const sz of [-1, 1]) {
          const pad = new THREE.Mesh(new THREE.BoxGeometry(4.2, 0.18, 4.2), sidewalkMat);
          pad.position.set(jx + sx * 8.0, 0.09, sz * 10.4);
          scene.add(pad);
        }
      }

      // Zebra crosswalks (4 legs)
      const addCw = (cx, cz, vertical) => {
        for (let i = -3; i <= 3; i++) {
          const s = vertical
            ? new THREE.Mesh(new THREE.BoxGeometry(2.2, 0.02, 0.65), whiteMat)
            : new THREE.Mesh(new THREE.BoxGeometry(0.65, 0.02, 2.2), whiteMat);
          s.position.set(vertical ? cx : cx + i * 1.42, 0.11, vertical ? cz + i * 2.0 : cz);
          scene.add(s);
        }
      };
      addCw(jx - 7.5, 0, true);
      addCw(jx + 7.5, 0, true);
      addCw(jx, -9.4, false);
      addCw(jx, 9.4, false);

      // High-visibility road-surface stop-line LED strips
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
        eb: mkStrip(0.55, 6.8, jx - 9.3, 4.1),
        wb: mkStrip(0.55, 6.8, jx + 9.3, -4.1),
        sb: mkStrip(5.0, 0.55, jx - 2.85, -11.2),
        nb: mkStrip(5.0, 0.55, jx + 2.85, 11.2),
      };

      // Queue-threshold detector lines (visible only in Pravah Adaptive mode)
      const mkThresh = (w, d, sx, sz) => {
        const line = new THREE.Mesh(
          new THREE.BoxGeometry(w, 0.04, d),
          new THREE.MeshBasicMaterial({ color: 0x06b6d4, transparent: true, opacity: 0.45 })
        );
        line.position.set(sx, 0.125, sz);
        scene.add(line);
        return line;
      };
      const threshLines = {
        eb: mkThresh(0.55, 7.6, jx - 24, 4.0),
        wb: mkThresh(0.55, 7.6, jx + 24, -4.0),
        sb: mkThresh(5.5, 0.55, jx - 2.85, -24.5),
        nb: mkThresh(5.5, 0.55, jx + 2.85, 24.5),
      };

      // 4 Signal gantries
      const gantries = {
        ewW: createSignalGantry(jx - 9.6, 9.5, 0, poleMat, boxMat),
        ewE: createSignalGantry(jx + 9.6, -9.5, Math.PI, poleMat, boxMat),
        nsN: createSignalGantry(jx - 7.4, -10.5, -Math.PI / 2, poleMat, boxMat),
        nsS: createSignalGantry(jx + 7.4, 10.5, Math.PI / 2, poleMat, boxMat),
      };
      Object.values(gantries).forEach((gt) => scene.add(gt));

      // Floating J1..J4 sign sprite
      const sprite = createJunctionLabelSprite(jid, metaJ?.shortName || jid);
      sprite.position.set(jx, 12.2, -2);
      scene.add(sprite);

      // North-side background buildings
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

      // Exit-road blocker hazard car + warning zone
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

      // 2 Smart pedestrians per junction starting SAFELY on the raised curb (±CURB_Z)
      for (let pi = 0; pi < 2; pi++) {
        const p = createPedestrian(pi === 0 ? 0x34d399 : 0x60a5fa);
        const px = jx + (pi === 0 ? -7.5 : 7.5);
        const startZ = pi === 0 ? -CURB_Z : CURB_Z;
        p.position.set(px, 0, startZ);
        scene.add(p);
        peds.push({
          mesh: p,
          jId: jid,
          state: 'WAITING_CURB', // WAITING_CURB | CROSSING
          z: startZ,
          targetZ: -startZ,
          cooldown: 1.5 + pi * 2.0 + idx * 0.7,
        });
      }

      // Stagger initial phases across J1..J4 so NS and EW both shine immediately!
      const startStates = [
        { state: 'EW_GREEN', elapsed: 0.5 },
        { state: 'NS_GREEN', elapsed: 0.5 },
        { state: 'EW_GREEN', elapsed: 3.5 },
        { state: 'NS_GREEN', elapsed: 2.0 },
      ];
      juncCtrl[jid] = {
        ...startStates[idx],
        ewWait: 0,
        nsWait: 0,
        pedWait: 0,
        reason: idx % 2 === 0 ? 'EW MAX-PRESSURE' : 'NS SIDE-ROAD GREEN',
        ewPcu: 0,
        nsPcu: 0,
        pedsOnRoad: 0,
      };
      juncRig[jid] = { x: jx, gantries, strips, threshLines, blockerGroup, dangerZone };
    });

    // Real-lane Ambulance (joins EB_2.45 traffic track — NEVER passes through other vehicles!)
    const ambulance = createAmbulanceMesh();
    ambulance.rotation.y = Math.PI / 2;
    ambulance.position.set(-CORRIDOR_HALF_LEN + 8, 0, 2.45);
    ambulance.visible = false;
    scene.add(ambulance);

    const ambVehicle = {
      mesh: ambulance,
      type: 'ambulance',
      length: 5.2,
      coord: -CORRIDOR_HALF_LEN + 8,
      speed: 0,
      maxSpeed: 18.5,
      isAmbulance: true,
      activeInTrack: false,
      jId: null,
    };

    // Balanced, breathable Indian mixed-traffic tracks (zero overcrowding & zero overlap!)
    const tracks = [];
    const addTrack = (id, dir, coordFixed, vlist, axis, sign, jId = null) => {
      tracks.push({ id, dir, coordFixed, vehicles: vlist, axis, sign, jId });
    };

    const spawnTrack = (dir, coordFixed, types, startCoord, spacing, jId = null) => {
      const list = [];
      types.forEach((type, i) => {
        const mesh = createVehicleMesh(type, sharedMats);
        const maxSpeed =
          type === 'two_wheeler' ? 16.0 : type === 'bus' ? 11.0 : type === 'auto_rickshaw' ? 12.5 : 14.5;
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
          coord: pos,
          speed: maxSpeed * 0.7,
          maxSpeed,
          waitingRespawn: false,
          tripWaitSec: 0,
          respawnDelay: 0,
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

    // Balanced EW arterial scaled for the extended 470m corridor
    spawnTrack('EB', 5.4, ['car', 'bus', 'auto_rickshaw', 'car', 'car', 'auto_rickshaw', 'car'], 205, 62);
    spawnTrack('EB', 2.45, ['car', 'auto_rickshaw', 'car', 'car', 'auto_rickshaw', 'car'], 190, 70);
    spawnTrack('EB', 3.95, ['two_wheeler', 'two_wheeler', 'two_wheeler', 'two_wheeler', 'two_wheeler'], 195, 80);

    spawnTrack('WB', -5.4, ['bus', 'car', 'auto_rickshaw', 'car', 'bus', 'car'], 200, 70);
    spawnTrack('WB', -2.45, ['car', 'auto_rickshaw', 'car', 'car', 'auto_rickshaw'], 185, 82);
    spawnTrack('WB', -3.95, ['two_wheeler', 'two_wheeler', 'two_wheeler', 'two_wheeler'], 190, 92);

    // Responsive NS cross-streets scaled for the extended 176m side roads
    JUNC_IDS.forEach((jid, idx) => {
      const jx = CORRIDOR_X[jid];
      spawnTrack('SB', jx - 2.85, ['car', 'auto_rickshaw', 'car', 'two_wheeler'], 58 - idx * 4, 32, jid);
      spawnTrack('NB', jx + 2.85, ['two_wheeler', 'car', 'auto_rickshaw', 'car'], 60 - idx * 3, 32, jid);
    });

    const ewBoxOccupied = (jx) =>
      tracks.some(
        (tr) =>
          (tr.dir === 'EB' || tr.dir === 'WB') &&
          tr.vehicles.some((v) => {
            if (v.waitingRespawn) return false;
            const worldX = tr.sign * v.coord;
            return worldX > jx - 9.0 && worldX < jx + 9.0;
          })
      );
    const nsBoxOccupied = (jid) =>
      tracks.some(
        (tr) =>
          (tr.dir === 'SB' || tr.dir === 'NB') &&
          tr.jId === jid &&
          tr.vehicles.some((v) => {
            if (v.waitingRespawn) return false;
            const worldZ = tr.sign * v.coord;
            return worldZ > -9.2 && worldZ < 9.2;
          })
      );

    // Measure actual live 3D PCU queue/approach pressure per junction
    const measurePressure = (jid) => {
      const jx = CORRIDOR_X[jid];
      let pcuEW = 0;
      let pcuNS = 0;
      tracks.forEach((tr) => {
        if (tr.axis === 'x') {
          tr.vehicles.forEach((v) => {
            if (v.waitingRespawn) return;
            const front = v.coord + 0.5 * v.length;
            const stopCoord = tr.sign * jx - 9.7;
            const dist = stopCoord - front;
            if (dist >= -2 && dist <= 46) {
              pcuEW += PCU_WEIGHT[v.type] || 1.0;
            }
          });
        } else if (tr.jId === jid) {
          tr.vehicles.forEach((v) => {
            if (v.waitingRespawn) return;
            const front = v.coord + 0.5 * v.length;
            const stopCoord = -11.5;
            const dist = stopCoord - front;
            if (dist >= -2 && dist <= 34) {
              pcuNS += PCU_WEIGHT[v.type] || 1.0;
            }
          });
        }
      });
      return { pcuEW, pcuNS };
    };

    const checkThresholds = (jid) => {
      const jx = CORRIDOR_X[jid];
      const hitForDir = (tr, stopCoord, threshCoord) => {
        let nearStop = false;
        let crossedThresh = false;
        tr.vehicles.forEach((v) => {
          if (v.waitingRespawn || v.isAmbulance) return;
          const front = v.coord + 0.5 * v.length;
          const rear = v.coord - 0.5 * v.length;
          const distToStop = stopCoord - front;
          if (distToStop >= -1 && distToStop <= 10 && v.speed < 3.5) nearStop = true;
          if (v.speed < 5.5 && rear <= threshCoord + 2.5 && rear >= threshCoord - 12) crossedThresh = true;
        });
        return nearStop && crossedThresh;
      };

      let ebThreshHit = false;
      let wbThreshHit = false;
      let sbThreshHit = false;
      let nbThreshHit = false;
      tracks.forEach((tr) => {
        if (tr.dir === 'EB') {
          if (hitForDir(tr, jx - 9.7, jx - 24)) ebThreshHit = true;
        } else if (tr.dir === 'WB') {
          if (hitForDir(tr, -jx - 9.7, -jx - 24)) wbThreshHit = true;
        } else if (tr.jId === jid && tr.dir === 'SB') {
          if (hitForDir(tr, -11.5, -24.5)) sbThreshHit = true;
        } else if (tr.jId === jid && tr.dir === 'NB') {
          if (hitForDir(tr, -11.5, -24.5)) nbThreshHit = true;
        }
      });
      return {
        ebThreshHit,
        wbThreshHit,
        sbThreshHit,
        nbThreshHit,
        ewThreshHit: ebThreshHit || wbThreshHit,
        nsThreshHit: sbThreshHit || nbThreshHit,
      };
    };

    const pedsCrossingAt = (jid) =>
      peds.filter((p) => p.jId === jid && p.state === 'CROSSING' && Math.abs(p.z) < ON_ROAD_Z).length;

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
    let simClock = 0;
    let hudTimer = 0;
    let smoothAmbX = CORRIDOR_X.J1 - 16;
    let ambElapsedSec = 0;
    let lastTripSec = null;
    let lastTripMode = null;
    let lastDispatchSeqSeen = stateRef.current.dispatchSeq;
    let prevTickAmbOn = false;
    let prevSimMode = stateRef.current.mode;
    let prevSimScenario = stateRef.current.scenario;
    let caseElapsedSec = 0;
    let completedWaits = [];
    let completedTimes = [];
    let emaQueue = 0;
    let emaWait = 0;
    let rollingMaxPed = 0;
    const recordedFixedBaseline = {};
    const RESPAWN_DELAY_BY_SCENARIO = { offpeak: 4.0, peak: 0.8, event: 0.15 };
    const SUMO_FIXED_FALLBACK = {
      peak: { avg_wait_sec: 51.3, mean_queue_veh: 5.1, max_ped_delay_sec: 76.8, throughput_vph: 2172 },
      offpeak: { avg_wait_sec: 25.8, mean_queue_veh: 2.3, max_ped_delay_sec: 54.0, throughput_vph: 1450 },
      event: { avg_wait_sec: 54.7, mean_queue_veh: 5.8, max_ped_delay_sec: 82.0, throughput_vph: 2240 },
    };

    const animate = (now) => {
      animId = requestAnimationFrame(animate);
      const rawDt = Math.min(0.05, (now - lastT) / 1000);
      lastT = now;
      clock += rawDt;
      hudTimer += rawDt;

      const {
        tick: curTick,
        followAmb: follow,
        selectedJunctionId: selId,
        dispatchSeq: curDispatchSeq,
        mode: curMode,
        scenario: curScenario,
        speed: curSpeed,
      } = stateRef.current;
      const isFixedMode = curMode === 'fixed';
      const fixedSec = WEBSTER_FIXED_SEC[curScenario] ?? 52;
      if (curMode !== prevSimMode || curScenario !== prevSimScenario) {
        prevSimMode = curMode;
        prevSimScenario = curScenario;
        caseElapsedSec = 0;
        completedWaits = [];
        completedTimes = [];
        emaQueue = 0;
        emaWait = 0;
        rollingMaxPed = 0;
        tracks.forEach((tr) => {
          tr.vehicles.forEach((v) => {
            if (!v.isAmbulance) v.tripWaitSec = 0;
          });
        });
        JUNC_IDS.forEach((id) => {
          juncCtrl[id].pedWait = 0;
        });
      }
      const speedMult = Math.max(0.25, Number(curSpeed) || 1);
      const totalSimDt = rawDt * speedMult;
      const subSteps = Math.max(1, Math.min(20, Math.ceil(totalSimDt / 0.04)));
      const dt = totalSimDt / subSteps;
      const jList = curTick?.junctions || [];
      const blockedJunc = curTick?.faults?.blocked_exit_junc || null;
      const amb = curTick?.ambulance;
      const ambOn = Boolean(amb?.active);

      const shouldLaunchAmb =
        curDispatchSeq > lastDispatchSeqSeen || (ambOn && !prevTickAmbOn);
      lastDispatchSeqSeen = curDispatchSeq;
      prevTickAmbOn = ambOn;

      // Full-journey ambulance lifecycle decoupled from backend tick.ambulance.active
      // Launches on dispatch and stays active until physically reaching J4 + 45m!
      const ebInnerTrack = tracks.find((t) => t.id === 'EB_2.45_main');
      if (ebInnerTrack && shouldLaunchAmb && !ambVehicle.activeInTrack) {
        const activeOnLane = ebInnerTrack.vehicles
          .filter((v) => !v.waitingRespawn && !v.isAmbulance)
          .sort((a, b) => a.coord - b.coord);
        let spawnX = -CORRIDOR_HALF_LEN + 6;
        if (activeOnLane.length > 0) {
          const rear = activeOnLane[0];
          spawnX = Math.min(spawnX, rear.coord - (0.5 * rear.length + 0.5 * ambVehicle.length + 5.0));
        }
        ambVehicle.coord = Math.max(-CORRIDOR_HALF_LEN + 3, spawnX);
        ambVehicle.speed = 6.0;
        ambVehicle.activeInTrack = true;
        ambElapsedSec = 0;
        ambulance.visible = true;
        ambulance.position.set(ambVehicle.coord, 0, 2.45);
        ebInnerTrack.vehicles.push(ambVehicle);
        startSiren();
      }
      if (ambVehicle.activeInTrack) {
        smoothAmbX = ambVehicle.coord;
      }

      // Sub-step simulation physics & signal timers so 1x / 5x / 10x / 20x stay smooth & clip-free
      let lightMap = {};
      let ambReason = 'IDLE';
      const MIN_GAP = 2.1;
      const IDM_T = 1.15;     // Desired time headway (s)
      const IDM_A = 4.6;      // Comfortable acceleration (m/s^2)
      const IDM_B = 6.2;      // Comfortable deceleration (m/s^2)
      const IDM_SQRT_AB = 2.0 * Math.sqrt(IDM_A * IDM_B);
      const AMB_DEST_X = CORRIDOR_X.J4 + 45;

      for (let step = 0; step < subSteps; step++) {
        simClock += dt;
        caseElapsedSec += dt;
        if (ambVehicle.activeInTrack) ambElapsedSec += dt;
      // 1. Update Smart Adaptive Signal Controller for each junction (J1..J4)
      lightMap = {};
      JUNC_IDS.forEach((jid) => {
        const jData = jList.find((j) => j.id === jid) || { id: jid, exit_occ: 0.3, evp_state: 'NORMAL' };
        const isBlocked =
          blockedJunc === jid ||
          jData.decision_reason === 'SPILLBACK_BLOCK' ||
          Number(jData.exit_occ || 0) >= 0.85;
        const jx = CORRIDOR_X[jid];
        const evpFlushHere =
          !isFixedMode &&
          ambVehicle.activeInTrack &&
          smoothAmbX < jx + 12 &&
          smoothAmbX > jx - 105;

        const c = juncCtrl[jid];
        c.elapsed += dt;
        const { pcuEW, pcuNS } = measurePressure(jid);
        const {
          ebThreshHit,
          wbThreshHit,
          sbThreshHit,
          nbThreshHit,
          ewThreshHit,
          nsThreshHit,
        } = checkThresholds(jid);
        c.ewPcu = pcuEW;
        c.nsPcu = pcuNS;
        const pedsOnRoad = pedsCrossingAt(jid);
        c.pedsOnRoad = pedsOnRoad;
        const pedWaitingHere = peds.some((p) => p.jId === jid && p.state === 'WAITING_CURB');
        c.pedWait = pedsOnRoad > 0 ? 0 : pedWaitingHere ? Math.min(90, c.pedWait + dt) : c.pedWait;

        // Track side-road wait-time aging so NS NEVER starves
        if (c.state === 'EW_GREEN') {
          c.nsWait += dt;
          c.ewWait = 0;
        } else if (c.state === 'NS_GREEN') {
          c.ewWait += dt;
          c.nsWait = 0;
        }

        const ewPressure = pcuEW + c.ewWait * 0.45;
        const nsPressure = pcuNS + c.nsWait * 0.65;

        // Finite State Machine with Queue-Threshold Trigger + Immediate Ambulance EVP Override!
        if (c.state === 'EW_GREEN') {
          c.reason = isFixedMode
            ? `WEBSTER FIXED (${fixedSec}s)`
            : evpFlushHere
            ? 'EVP OVERRIDE (BYPASS THRESHOLD)'
            : 'EW MAX-PRESSURE';
          const wantSwitch = isFixedMode
            ? c.elapsed >= fixedSec
            : !evpFlushHere &&
              (isBlocked ||
                c.elapsed >= VIS_STARVATION_CAP ||
                (c.elapsed >= VIS_MIN_GREEN && nsThreshHit) ||
                (c.elapsed >= VIS_MIN_GREEN && pcuEW === 0 && pcuNS > 0));
          if (wantSwitch) {
            c.state = 'EW_YELLOW';
            c.elapsed = 0;
            c.reason = isFixedMode
              ? `WEBSTER FIXED (${fixedSec}s)`
              : isBlocked
              ? 'EXIT BLOCKED → SWITCH'
              : nsThreshHit
              ? 'NS THRESHOLD TRIGGERED'
              : 'EW YELLOW CLEARANCE';
          }
        } else if (c.state === 'EW_YELLOW') {
          c.reason = isFixedMode
            ? `WEBSTER FIXED (${fixedSec}s)`
            : isBlocked
            ? 'EXIT BLOCKED → CLEAR'
            : 'YELLOW CLEARANCE';
          if (c.elapsed >= VIS_YELLOW) {
            c.state = 'EW_TO_NS_CLEAR';
            c.elapsed = 0;
          }
        } else if (c.state === 'EW_TO_NS_CLEAR') {
          c.reason = isFixedMode
            ? `WEBSTER FIXED (${fixedSec}s)`
            : pedsOnRoad > 0
            ? 'PED CROSSING HOLD'
            : 'ALL-RED CLEARANCE';
          if (c.elapsed >= VIS_ALL_RED && !ewBoxOccupied(jx) && pedsOnRoad === 0) {
            if (!isFixedMode && evpFlushHere && !isBlocked) {
              c.state = 'EW_GREEN';
              c.elapsed = 0;
            } else {
              c.state = 'NS_GREEN';
              c.elapsed = 0;
              c.reason = isFixedMode ? `WEBSTER FIXED (${fixedSec}s)` : 'NS SIDE-ROAD GREEN';
            }
          }
        } else if (c.state === 'NS_GREEN') {
          c.reason = isFixedMode
            ? `WEBSTER FIXED (${fixedSec}s)`
            : isBlocked
            ? 'NS GREEN (EW BLOCKED)'
            : 'NS SIDE-ROAD GREEN';
          const wantBackToEW = isFixedMode
            ? c.elapsed >= fixedSec
            : !isBlocked &&
              (evpFlushHere ||
                c.elapsed >= VIS_STARVATION_CAP ||
                (c.elapsed >= VIS_MIN_GREEN && ewThreshHit) ||
                (c.elapsed >= VIS_MIN_GREEN && pcuNS === 0 && pcuEW > 0));
          if (wantBackToEW) {
            c.state = 'NS_YELLOW';
            c.elapsed = 0;
            c.reason = isFixedMode
              ? `WEBSTER FIXED (${fixedSec}s)`
              : evpFlushHere
              ? 'EVP OVERRIDE → CLEARING NS'
              : ewThreshHit
              ? 'EW THRESHOLD TRIGGERED'
              : 'NS YELLOW CLEARANCE';
          }
        } else if (c.state === 'NS_YELLOW') {
          c.reason = isFixedMode ? `WEBSTER FIXED (${fixedSec}s)` : 'YELLOW CLEARANCE';
          if (c.elapsed >= VIS_YELLOW) {
            c.state = 'NS_TO_EW_CLEAR';
            c.elapsed = 0;
          }
        } else if (c.state === 'NS_TO_EW_CLEAR') {
          c.reason = isFixedMode
            ? `WEBSTER FIXED (${fixedSec}s)`
            : pedsOnRoad > 0
            ? 'PED CROSSING HOLD'
            : 'ALL-RED CLEARANCE';
          if (c.elapsed >= VIS_ALL_RED && !nsBoxOccupied(jid) && pedsOnRoad === 0) {
            c.state = 'EW_GREEN';
            c.elapsed = 0;
            c.reason = isFixedMode
              ? `WEBSTER FIXED (${fixedSec}s)`
              : evpFlushHere
              ? 'EVP GREEN WAVE'
              : 'EW MAX-PRESSURE';
          }
        }

        // Map controller state to visual colors
        let ewState = 'ALL_RED';
        let nsState = 'ALL_RED';
        if (c.state === 'EW_GREEN') ewState = 'GREEN';
        else if (c.state === 'EW_YELLOW') ewState = 'YELLOW';
        else if (c.state === 'NS_GREEN') nsState = 'GREEN';
        else if (c.state === 'NS_YELLOW') nsState = 'YELLOW';

        // Allow new pedestrians to START crossing ONLY during NS_GREEN with time left (so they finish before EW turns green!)
        const pedWalkWindowOpen = c.state === 'NS_GREEN' && c.elapsed < VIS_MIN_GREEN - 0.5 && !evpFlushHere;

        lightMap[jid] = {
          ewState,
          nsState,
          isBlocked,
          pedWalkWindowOpen,
          reason: c.reason,
          ebThreshHit,
          wbThreshHit,
          sbThreshHit,
          nbThreshHit,
          ewThreshHit,
          nsThreshHit,
          evpFlushHere,
        };
      });

      // 2. Smart Pedestrian State Machine (NEVER freezes mid-road!)
      peds.forEach((p) => {
        const lm = lightMap[p.jId];
        if (p.state === 'WAITING_CURB') {
          p.cooldown = Math.max(0, p.cooldown - dt);
          if (lm.pedWalkWindowOpen && p.cooldown <= 0) {
            p.state = 'CROSSING';
            p.targetZ = p.z < 0 ? CURB_Z : -CURB_Z;
          }
        } else {
          // ALWAYS finish crossing completely to the opposite sidewalk curb!
          const dir = p.targetZ > p.z ? 1 : -1;
          p.z += dir * PED_WALK_SPEED * dt;
          if ((dir > 0 && p.z >= p.targetZ) || (dir < 0 && p.z <= p.targetZ)) {
            p.z = p.targetZ;
            p.state = 'WAITING_CURB';
            p.cooldown = 3.0;
          }
        }
        p.mesh.position.z = p.z;
      });

      // 3. Smart Driver IDM Physics (every vehicle + ambulance brakes, stops & accelerates smoothly!)
      ambReason = 'IDLE';

      tracks.forEach((tr) => {
        const isEW = tr.axis === 'x';
        const limit = isEW ? CORRIDOR_HALF_LEN : CROSS_HALF_LEN;

        // Exclude waitingRespawn vehicles from IDM sorting, leader checks, and movement
        const activeVehicles = tr.vehicles.filter((v) => !v.waitingRespawn);
        activeVehicles.sort((a, b) => b.coord - a.coord);

        for (let i = 0; i < activeVehicles.length; i++) {
          const v = activeVehicles[i];
          const front = v.coord + 0.5 * v.length;

          // Siren-aware yield: EB vehicles within 115m ahead of the active ambulance accelerate briskly to clear the lane
          const aheadOfAmb =
            tr.id === 'EB_2.45_main' &&
            ambVehicle.activeInTrack &&
            !v.isAmbulance &&
            v.coord > ambVehicle.coord &&
            v.coord - ambVehicle.coord <= 115;
          const effMaxSpeed = aheadOfAmb ? v.maxSpeed * 1.55 : v.maxSpeed;
          const effAccel = aheadOfAmb ? IDM_A * 1.9 : IDM_A;

          // Nearest obstacle distance (s_gap) & approaching speed diff (dv)
          let minGap = 9999;
          let dvAhead = 0;
          let hardMaxCoord = Infinity;
          let obstacleKind = 'NONE';

          // Obstacle A: Leader vehicle ahead in the exact same lane (cars, buses, autos, bikes & ambulance!)
          if (i > 0) {
            const ahead = activeVehicles[i - 1];
            const minCenterDist = 0.5 * v.length + 0.5 * ahead.length + MIN_GAP;
            const gap = ahead.coord - v.coord - minCenterDist;
            hardMaxCoord = Math.min(hardMaxCoord, ahead.coord - minCenterDist);
            if (gap < minGap) {
              minGap = gap;
              dvAhead = v.speed - ahead.speed;
              obstacleKind = 'VEHICLE';
            }
          }

          // Obstacle B: Red/Yellow stop lines, mid-crosswalk peds, conflict box & J2 stalled hazard car
          if (isEW) {
            for (const jid of JUNC_IDS) {
              const jx = CORRIDOR_X[jid];
              const stopCoord = tr.sign * jx - 9.7;
              const distToStop = stopCoord - front;
              const st = lightMap[jid];
              const pedOnCw = pedsCrossingAt(jid) > 0;
              const needStop =
                st.ewState !== 'GREEN' ||
                pedOnCw ||
                (distToStop >= -0.2 && distToStop < 3.5 && nsBoxOccupied(jid));
              if (needStop && distToStop >= -0.6 && distToStop < minGap) {
                hardMaxCoord = Math.min(hardMaxCoord, stopCoord - 0.5 * v.length);
                minGap = distToStop;
                dvAhead = v.speed; // stationary obstacle
                obstacleKind = pedOnCw ? 'PEDESTRIAN' : 'SIGNAL';
              }
              if (tr.dir === 'EB' && st.isBlocked) {
                const hazardBack = jx + 15.0;
                const dHaz = hazardBack - front;
                if (dHaz >= -0.6 && dHaz < minGap) {
                  hardMaxCoord = Math.min(hardMaxCoord, hazardBack - 0.5 * v.length);
                  minGap = dHaz;
                  dvAhead = v.speed;
                  obstacleKind = 'BLOCKED_EXIT';
                }
              }
            }
          } else {
            const st = lightMap[tr.jId];
            const stopCoord = -11.5;
            const distToStop = stopCoord - front;
            const needStop =
              st.nsState !== 'GREEN' ||
              (distToStop >= -0.2 && distToStop < 3.5 && ewBoxOccupied(CORRIDOR_X[tr.jId]));
            if (needStop && distToStop >= -0.6 && distToStop < minGap) {
              hardMaxCoord = Math.min(hardMaxCoord, stopCoord - 0.5 * v.length);
              minGap = distToStop;
              dvAhead = v.speed;
              obstacleKind = 'SIGNAL';
            }
          }

          // Intelligent Driver Model (IDM) smooth acceleration / braking
          const freeTerm = Math.pow(v.speed / Math.max(effMaxSpeed, 0.1), 4);
          let intTerm = 0;
          if (minGap < 60) {
            const sStar =
              (obstacleKind === 'VEHICLE' ? 1.5 : 0.8) +
              Math.max(0, v.speed * IDM_T + (v.speed * dvAhead) / IDM_SQRT_AB);
            intTerm = Math.pow(sStar / Math.max(minGap, 0.2), 2);
          }
          const accel = Math.max(-12.0, Math.min(effAccel * 1.4, effAccel * (1.0 - freeTerm - intTerm)));

          const prevSpeed = v.speed;
          v.speed = Math.max(0, Math.min(effMaxSpeed, v.speed + accel * dt));
          if (minGap <= 0.35 && dvAhead >= 0) v.speed = 0;

          v.coord = Math.min(hardMaxCoord, v.coord + v.speed * dt);
          if (!v.isAmbulance && v.speed < 0.8) {
            v.tripWaitSec = (v.tripWaitSec || 0) + dt;
          }

          // Update dynamic brake lights
          if (v.mesh.userData.brakeMat) {
            const isBraking = accel < -1.0 || v.speed < 0.4 || (prevSpeed - v.speed) > 0.05;
            v.mesh.userData.brakeMat.color.setHex(isBraking ? 0xff1e1e : 0x5c1111);
          }

          // Track live ambulance status for HUD
          if (v.isAmbulance) {
            if (v.speed <= 0.6) {
              ambReason =
                obstacleKind === 'VEHICLE'
                  ? 'WAITING BEHIND VEHICLE'
                  : obstacleKind === 'BLOCKED_EXIT'
                  ? 'STOPPED AT EXIT BLOCK'
                  : obstacleKind === 'PEDESTRIAN'
                  ? 'YIELDING TO PEDESTRIAN'
                  : 'WAITING AT SIGNAL';
            } else if (v.speed < 11.5 && minGap < 28) {
              ambReason =
                obstacleKind === 'VEHICLE'
                  ? 'SLOWING FOR TRAFFIC'
                  : obstacleKind === 'BLOCKED_EXIT'
                  ? 'SLOWING FOR BLOCKAGE'
                  : 'SLOWING FOR SIGNAL';
            } else {
              ambReason = 'CRUISING (CLEAR LANE)';
            }
          }

          // Destination-only removal/recycle: vehicles NEVER disappear mid-road
          if (v.isAmbulance) {
            if (v.coord >= AMB_DEST_X) {
              lastTripSec = ambElapsedSec;
              lastTripMode = curMode;
              tr.vehicles = tr.vehicles.filter((x) => !x.isAmbulance);
              ambVehicle.activeInTrack = false;
              ambulance.visible = false;
              stopSiren();
              continue;
            }
          } else if (v.coord >= limit) {
            completedWaits.push(v.tripWaitSec || 0);
            if (completedWaits.length > 40) completedWaits.shift();
            completedTimes.push(simClock);
            v.tripWaitSec = 0;
            v.respawnDelay = RESPAWN_DELAY_BY_SCENARIO[curScenario] ?? 0.8;
            v.waitingRespawn = true;
            v.mesh.visible = false;
            v.speed = 0;
            continue;
          }

          if (isEW) v.mesh.position.x = tr.sign * v.coord;
          else v.mesh.position.z = tr.sign * v.coord;
        }

        // Respawn waiting vehicles cleanly at entry (-limit) only after scenario delay & clear headway
        const waiting = tr.vehicles.filter((v) => v.waitingRespawn && !v.isAmbulance);
        if (waiting.length > 0) {
          waiting.forEach((wv) => {
            wv.respawnDelay = Math.max(0, (wv.respawnDelay || 0) - dt);
          });
          const ready = waiting.filter((wv) => (wv.respawnDelay || 0) <= 0);
          if (ready.length > 0) {
            const remainingActive = tr.vehicles.filter((v) => !v.waitingRespawn);
            const rearMost = remainingActive.reduce(
              (m, x) => (!m || x.coord < m.coord ? x : m),
              null
            );
            const spawnCoord = -limit;
            for (const wv of ready) {
              const minSpawnClear =
                rearMost ? 0.5 * wv.length + 0.5 * rearMost.length + MIN_GAP + 4.0 : 0;
              if (!rearMost || rearMost.coord - spawnCoord > minSpawnClear) {
                wv.waitingRespawn = false;
                wv.tripWaitSec = 0;
                wv.coord = spawnCoord;
                wv.speed = wv.maxSpeed * 0.55;
                wv.mesh.visible = true;
                if (isEW) wv.mesh.position.x = tr.sign * wv.coord;
                else wv.mesh.position.z = tr.sign * wv.coord;
                break;
              }
            }
          }
        }
      });
      } // end sub-step simulation loop

      // Per-frame visual updates for signal gantries, countdown badges, stop-line strips & blocker pulse
      JUNC_IDS.forEach((jid) => {
        const lm = lightMap[jid];
        const c = juncCtrl[jid];
        const rig = juncRig[jid];
        if (!lm || !c || !rig) return;

        setLampState(rig.gantries.ewW, lm.ewState);
        setLampState(rig.gantries.ewE, lm.ewState);
        setLampState(rig.gantries.nsN, lm.nsState);
        setLampState(rig.gantries.nsS, lm.nsState);

        if (isFixedMode) {
          const clearTime = VIS_YELLOW + VIS_ALL_RED;
          let ewRem = 1;
          let nsRem = 1;
          if (c.state === 'EW_GREEN') {
            ewRem = Math.max(1, Math.ceil(fixedSec - c.elapsed));
            nsRem = Math.max(1, Math.ceil(fixedSec - c.elapsed + clearTime));
          } else if (c.state === 'EW_YELLOW') {
            ewRem = Math.max(1, Math.ceil(VIS_YELLOW - c.elapsed));
            nsRem = Math.max(1, Math.ceil(VIS_YELLOW - c.elapsed + VIS_ALL_RED));
          } else if (c.state === 'EW_TO_NS_CLEAR') {
            nsRem = Math.max(1, Math.ceil(VIS_ALL_RED - c.elapsed));
            ewRem = Math.max(1, Math.ceil(VIS_ALL_RED - c.elapsed + fixedSec + clearTime));
          } else if (c.state === 'NS_GREEN') {
            nsRem = Math.max(1, Math.ceil(fixedSec - c.elapsed));
            ewRem = Math.max(1, Math.ceil(fixedSec - c.elapsed + clearTime));
          } else if (c.state === 'NS_YELLOW') {
            nsRem = Math.max(1, Math.ceil(VIS_YELLOW - c.elapsed));
            ewRem = Math.max(1, Math.ceil(VIS_YELLOW - c.elapsed + VIS_ALL_RED));
          } else if (c.state === 'NS_TO_EW_CLEAR') {
            ewRem = Math.max(1, Math.ceil(VIS_ALL_RED - c.elapsed));
            nsRem = Math.max(1, Math.ceil(VIS_ALL_RED - c.elapsed + fixedSec + clearTime));
          }

          rig.gantries.ewW.userData.timerSprite.visible = true;
          rig.gantries.ewE.userData.timerSprite.visible = true;
          rig.gantries.nsN.userData.timerSprite.visible = true;
          rig.gantries.nsS.userData.timerSprite.visible = true;
          updateTimerBadge(rig.gantries.ewW.userData.timerSprite, `${ewRem}s`, lm.ewState);
          updateTimerBadge(rig.gantries.ewE.userData.timerSprite, `${ewRem}s`, lm.ewState);
          updateTimerBadge(rig.gantries.nsN.userData.timerSprite, `${nsRem}s`, lm.nsState);
          updateTimerBadge(rig.gantries.nsS.userData.timerSprite, `${nsRem}s`, lm.nsState);
        } else {
          Object.values(rig.gantries).forEach((gt) => {
            if (gt.userData.timerSprite) gt.userData.timerSprite.visible = false;
          });
        }

        rig.strips.eb.material.color.setHex(colorHexForState(lm.ewState));
        rig.strips.wb.material.color.setHex(colorHexForState(lm.ewState));
        rig.strips.sb.material.color.setHex(colorHexForState(lm.nsState));
        rig.strips.nb.material.color.setHex(colorHexForState(lm.nsState));

        // Queue-threshold detector lines (shown only in Pravah Adaptive mode)
        if (rig.threshLines) {
          const tl = rig.threshLines;
          Object.values(tl).forEach((m) => {
            m.visible = !isFixedMode;
          });
          if (!isFixedMode) {
            if (lm.evpFlushHere) {
              tl.eb.material.color.setHex(0xf43f5e);
              tl.eb.material.opacity = 0.7 + 0.3 * Math.abs(Math.sin(clock * 8.0));
            } else if (lm.ebThreshHit) {
              tl.eb.material.color.setHex(0xf59e0b);
              tl.eb.material.opacity = 0.95;
            } else {
              tl.eb.material.color.setHex(0x06b6d4);
              tl.eb.material.opacity = 0.45;
            }
            tl.wb.material.color.setHex(lm.wbThreshHit ? 0xf59e0b : 0x06b6d4);
            tl.wb.material.opacity = lm.wbThreshHit ? 0.95 : 0.45;
            tl.sb.material.color.setHex(lm.sbThreshHit ? 0xf59e0b : 0x06b6d4);
            tl.sb.material.opacity = lm.sbThreshHit ? 0.95 : 0.45;
            tl.nb.material.color.setHex(lm.nbThreshHit ? 0xf59e0b : 0x06b6d4);
            tl.nb.material.opacity = lm.nbThreshHit ? 0.95 : 0.45;
          }
        }

        rig.blockerGroup.visible = lm.isBlocked;
        if (lm.isBlocked) {
          rig.dangerZone.material.opacity = 0.24 + 0.16 * Math.abs(Math.sin(clock * 4.5));
        }
      });

      // 4. Ambulance Beacons & Follow Camera (synced to REAL obstacle-respecting 3D position!)
      ambulance.visible = ambVehicle.activeInTrack;
      if (ambVehicle.activeInTrack) {
        smoothAmbX = ambVehicle.coord;
        const blink = Math.sin(clock * 15.0) > 0;
        ambulance.userData.redBeacon.material.color.setHex(blink ? 0xff2244 : 0x440011);
        ambulance.userData.blueBeacon.material.color.setHex(blink ? 0x001a33 : 0x0ea5e9);
        ambulance.userData.redLight.intensity = blink ? 3.0 : 0.0;
        ambulance.userData.blueLight.intensity = blink ? 0.0 : 3.0;
        ambulance.userData.halo.scale.setScalar(1.0 + 0.14 * Math.sin(clock * 6.0));

        if (follow) {
          const desiredTarget = new THREE.Vector3(smoothAmbX + 8, 1.5, 2.45);
          const desiredPos = new THREE.Vector3(smoothAmbX - 24, 15, 24);
          controls.target.lerp(desiredTarget, Math.min(1, rawDt * 3.5));
          camera.position.lerp(desiredPos, Math.min(1, rawDt * 2.5));
        }
      }

      // Update lightweight React HUD ~4x/sec
      if (hudTimer >= 0.25) {
        hudTimer = 0;
        const jid = selId || 'J1';
        const lm = lightMap[jid];
        const c = juncCtrl[jid];
        const realAmbPct = Math.max(
          0,
          Math.min(100, ((ambVehicle.coord - CORRIDOR_X.J1) / (CORRIDOR_X.J4 - CORRIDOR_X.J1)) * 100)
        );
        if (lm && c) {
          setHudSnapshot({
            ewState: lm.ewState,
            nsState: lm.nsState,
            reason: c.reason,
            ewPcu: c.ewPcu,
            nsPcu: c.nsPcu,
            pedsCrossing: c.pedsOnRoad,
            ambActive: ambVehicle.activeInTrack,
            ambElapsedSec,
            ambSpeedKmh: Math.round(ambVehicle.speed * 3.6),
            ambStatus: ambReason,
            ambProgressPct: realAmbPct,
          });
        }

        const telemetryCb = stateRef.current.onLiveTelemetry;
        if (telemetryCb) {
          let queuedNow = 0;
          let ebAheadCount = 0;
          let activeWaitSum = 0;
          let activeVehCount = 0;
          tracks.forEach((tr) => {
            tr.vehicles.forEach((v) => {
              if (v.waitingRespawn || v.isAmbulance) return;
              activeVehCount++;
              activeWaitSum += v.tripWaitSec || 0;
              if (v.speed < 1.0) queuedNow++;
              if (
                tr.id === 'EB_2.45_main' &&
                ambVehicle.activeInTrack &&
                v.coord > ambVehicle.coord
              ) {
                ebAheadCount++;
              }
            });
          });

          // Trim completedTimes to the last 120 simulated seconds
          while (completedTimes.length > 0 && simClock - completedTimes[0] > 120) {
            completedTimes.shift();
          }

          // Real measured average wait from completed trips + active vehicles' accumulated wait
          const waitCount = completedWaits.length + activeVehCount;
          const completedSum = completedWaits.reduce((s, w) => s + w, 0);
          const rawAvgWait = waitCount > 0 ? (completedSum + activeWaitSum) / waitCount : 0;
          emaWait = emaWait === 0 ? rawAvgWait : emaWait * 0.78 + rawAvgWait * 0.22;

          // Real measured queue length (EMA across the 4-junction corridor)
          emaQueue = emaQueue === 0 ? queuedNow : emaQueue * 0.8 + queuedNow * 0.2;

          // Real rolling max pedestrian delay across J1..J4
          const curMaxPed = JUNC_IDS.reduce((m, id) => Math.max(m, juncCtrl[id].pedWait), 0);
          rollingMaxPed = Math.max(rollingMaxPed, curMaxPed);

          // Real measured throughput (vehicles per hour) over the active rolling window
          const windowSec = Math.max(5, Math.min(120, caseElapsedSec));
          const realTput = Math.round((completedTimes.length / windowSec) * 3600);

          const activeKpis = {
            avg_wait_sec: Number(emaWait.toFixed(1)),
            mean_queue_veh: Number(emaQueue.toFixed(1)),
            max_ped_delay_sec: Number(rollingMaxPed.toFixed(1)),
            throughput_vph: realTput,
          };

          if (isFixedMode && caseElapsedSec >= 8) {
            recordedFixedBaseline[curScenario] = { ...activeKpis };
          }

          const baselineKpis = isFixedMode
            ? activeKpis
            : recordedFixedBaseline[curScenario] || SUMO_FIXED_FALLBACK[curScenario] || SUMO_FIXED_FALLBACK.peak;

          const liveJunctions = JUNC_IDS.map((id) => {
            const jc = juncCtrl[id];
            const lmJ = lightMap[id];
            const jx = CORRIDOR_X[id];
            let evpState = 'NORMAL';
            if (!isFixedMode && ambVehicle.activeInTrack) {
              if (ambVehicle.coord < jx - 10 && ambVehicle.coord > jx - 90) {
                evpState = 'QUEUE_FLUSH';
              } else if (ambVehicle.coord >= jx - 10 && ambVehicle.coord <= jx + 14) {
                evpState = 'GREEN_HOLD';
              } else if (ambVehicle.coord > jx + 14 && ambVehicle.coord <= jx + 42) {
                evpState = 'RECOVERY';
              }
            }
            const decisionReason = isFixedMode
              ? 'WEBSTER_FIXED'
              : evpState === 'QUEUE_FLUSH' || evpState === 'GREEN_HOLD'
              ? 'EVP_GREEN_WAVE'
              : lmJ?.isBlocked
              ? 'SPILLBACK_BLOCK'
              : jc.pedsOnRoad > 0
              ? 'PED_CLEARANCE'
              : 'MAX_PRESSURE';

            return {
              id,
              signal_state: lmJ?.ewState || 'ALL_RED',
              phase: jc.state.startsWith('EW') ? 0 : 1,
              elapsed_sec: Math.floor(jc.elapsed),
              pcu_queue_in: Number((jc.ewPcu + jc.nsPcu).toFixed(1)),
              ped_wait_sec: Number(jc.pedWait.toFixed(1)),
              decision_reason: decisionReason,
              evp_state: evpState,
            };
          });

          const etaSec = ambVehicle.activeInTrack
            ? Math.max(0, (AMB_DEST_X - ambVehicle.coord) / Math.max(ambVehicle.speed, 8.0))
            : 0;
          const tFlushSec =
            !isFixedMode && ambVehicle.activeInTrack ? ebAheadCount * 2.2 : 0;

          telemetryCb({
            simTime: Math.floor(simClock),
            mode: curMode,
            scenario: curScenario,
            junctions: liveJunctions,
            ambulance: {
              active: ambVehicle.activeInTrack,
              elapsed_sec: Number(ambElapsedSec.toFixed(1)),
              eta_sec: Number(etaSec.toFixed(1)),
              t_flush_sec: Number(tFlushSec.toFixed(1)),
              speed_kmh: Math.round(ambVehicle.speed * 3.6),
              status: ambReason,
              progress_pct: realAmbPct,
              last_trip_sec: lastTripSec == null ? null : Number(lastTripSec.toFixed(1)),
              last_trip_mode: lastTripMode,
            },
            kpis: activeKpis,
            baseline_kpis: baselineKpis,
          });
        }
      }

      controls.update();
      renderer.render(scene, camera);
    };
    animId = requestAnimationFrame(animate);

    return () => {
      cancelAnimationFrame(animId);
      stopSiren();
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

        {/* Ambulance Progress Bar (stays visible for the entire J1->J4 3D journey) */}
        {hudSnapshot.ambActive && !webglError && (
          <div className="absolute top-3 left-1/2 -translate-x-1/2 w-[340px] sm:w-[430px] rounded-lg bg-slate-950/90 backdrop-blur border border-rose-500/60 px-3 py-2 shadow-xl">
            <div className="flex items-center justify-between gap-2 text-[10px] mb-1">
              <span className="flex items-center gap-1.5 font-bold text-rose-300">
                <Siren className="w-3.5 h-3.5 animate-pulse" />
                {tick?.ambulance?.id || 'AMB'} &bull; {hudSnapshot.ambSpeedKmh} km/h &bull; {hudSnapshot.ambElapsedSec.toFixed(1)}s
              </span>
              <div className="flex items-center gap-1.5">
                <span
                  className={`font-mono text-[9px] font-bold px-1.5 py-0.5 rounded ${
                    hudSnapshot.ambStatus.startsWith('WAITING') || hudSnapshot.ambStatus.startsWith('STOPPED')
                      ? 'bg-rose-500/25 text-rose-200'
                      : hudSnapshot.ambStatus.startsWith('SLOWING')
                      ? 'bg-amber-500/25 text-amber-200'
                      : 'bg-emerald-500/25 text-emerald-200'
                  }`}
                >
                  {hudSnapshot.ambStatus}
                </span>
                <button
                  type="button"
                  onClick={toggleSirenMute}
                  title={sirenMuted ? 'Unmute ambulance siren' : 'Mute ambulance siren'}
                  className="p-1 rounded bg-slate-800/90 hover:bg-slate-700 border border-slate-700 text-slate-200 transition"
                >
                  {sirenMuted ? (
                    <VolumeX className="w-3 h-3 text-slate-400" />
                  ) : (
                    <Volume2 className="w-3 h-3 text-rose-300" />
                  )}
                </button>
              </div>
            </div>
            <div className="relative h-1.5 rounded-full bg-slate-800 mt-1.5">
              <div
                className="h-full rounded-full bg-gradient-to-r from-rose-500 to-amber-400 transition-all duration-300"
                style={{ width: `${hudSnapshot.ambProgressPct || ambProgressPct}%` }}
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

        {/* Top-Left Smart Adaptive Signal & Pedestrian Clearance HUD */}
        {!webglError && (
          <div className="pointer-events-none absolute top-3 left-3 rounded-lg bg-slate-950/85 backdrop-blur border border-slate-700/70 px-2.5 py-1.5 text-[10px] space-y-0.5 shadow-lg">
            <div className="font-bold text-white flex items-center gap-1.5">
              <span>{selectedJunctionId}:</span>
              <span className="text-emerald-300">{hudSnapshot.reason}</span>
            </div>
            <div className="font-mono text-[9.5px] flex items-center gap-2 text-slate-300">
              <span>
                EW:{' '}
                <strong className={hudSnapshot.ewState === 'GREEN' ? 'text-emerald-400' : hudSnapshot.ewState === 'YELLOW' ? 'text-amber-300' : 'text-rose-400'}>
                  {hudSnapshot.ewState}
                </strong>{' '}
                ({hudSnapshot.ewPcu.toFixed(1)} PCU)
              </span>
              <span>
                NS:{' '}
                <strong className={hudSnapshot.nsState === 'GREEN' ? 'text-emerald-400' : hudSnapshot.nsState === 'YELLOW' ? 'text-amber-300' : 'text-rose-400'}>
                  {hudSnapshot.nsState}
                </strong>{' '}
                ({hudSnapshot.nsPcu.toFixed(1)} PCU)
              </span>
            </div>
            {hudSnapshot.pedsCrossing > 0 && (
              <div className="text-[9px] font-semibold text-amber-300">
                Pedestrians clearing crosswalk ({hudSnapshot.pedsCrossing}) — holding vehicle green
              </div>
            )}
          </div>
        )}

        {/* Bottom Legend */}
        {!webglError && (
          <div className="pointer-events-none absolute bottom-2.5 left-3 right-3 flex flex-wrap items-center justify-between gap-2 text-[9.5px]">
            <div className="flex items-center gap-2.5 bg-slate-950/80 backdrop-blur border border-slate-800 rounded px-2.5 py-1 text-slate-300">
              <span className="flex items-center gap-1"><span className="h-2 w-2 rounded-sm bg-cyan-400" /> 2W</span>
              <span className="flex items-center gap-1"><span className="h-2 w-2 rounded-sm bg-yellow-400" /> Auto</span>
              <span className="flex items-center gap-1"><span className="h-2 w-2 rounded-sm bg-slate-300" /> Car</span>
              <span className="flex items-center gap-1"><span className="h-2 w-2 rounded-sm bg-red-500" /> Bus</span>
              <span className="flex items-center gap-1"><span className="h-2 w-2 rounded-sm bg-emerald-400" /> Ped (Curb-to-Curb)</span>
              <span className="flex items-center gap-1"><span className="h-2 w-2 rounded-full bg-rose-500" /> Ambulance</span>
              {mode !== 'fixed' && (
                <span className="flex items-center gap-1"><span className="h-1.5 w-3 rounded-sm bg-cyan-400" /> Threshold</span>
              )}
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
