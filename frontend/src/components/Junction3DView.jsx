import React, { useEffect, useRef, useState } from 'react';
import * as THREE from 'three';
import { OrbitControls } from 'three/examples/jsm/controls/OrbitControls.js';
import { Box, Camera, Layers, Move3d } from 'lucide-react';
import { JUNCTION_META } from '../data/fallbackFixtures';

const CAMERA_PRESETS = {
  iso: { label: 'Isometric', pos: [26, 26, 30], target: [0, 0, 0] },
  top: { label: 'Top-Down', pos: [0.1, 48, 0.1], target: [0, 0, 0] },
  street: { label: 'Street Level', pos: [-24, 5.5, 11], target: [6, 1.5, 0] },
};

// Procedural 3D Indian vehicle meshes
function createVehicleMesh(type) {
  const g = new THREE.Group();

  if (type === 'two_wheeler') {
    const body = new THREE.Mesh(
      new THREE.BoxGeometry(0.45, 0.65, 1.75),
      new THREE.MeshStandardMaterial({ color: 0x06b6d4, roughness: 0.4, metalness: 0.3 })
    );
    body.position.y = 0.5;
    g.add(body);
    const rider = new THREE.Mesh(
      new THREE.BoxGeometry(0.42, 0.72, 0.45),
      new THREE.MeshStandardMaterial({ color: 0x0f172a, roughness: 0.6 })
    );
    rider.position.set(0, 1.05, -0.05);
    g.add(rider);
    const head = new THREE.Mesh(
      new THREE.SphereGeometry(0.18, 8, 8),
      new THREE.MeshStandardMaterial({ color: 0xe2e8f0, roughness: 0.3 })
    );
    head.position.set(0, 1.56, -0.05);
    g.add(head);
    const hl = new THREE.Mesh(
      new THREE.BoxGeometry(0.24, 0.12, 0.08),
      new THREE.MeshBasicMaterial({ color: 0xfef9c3 })
    );
    hl.position.set(0, 0.72, 0.9);
    g.add(hl);
    g.userData.length = 2.0;
  } else if (type === 'auto_rickshaw') {
    // Classic yellow & black Indian auto-rickshaw
    const lower = new THREE.Mesh(
      new THREE.BoxGeometry(1.3, 0.7, 2.3),
      new THREE.MeshStandardMaterial({ color: 0x1e293b, roughness: 0.5 })
    );
    lower.position.y = 0.55;
    g.add(lower);
    const canopy = new THREE.Mesh(
      new THREE.BoxGeometry(1.34, 0.85, 2.0),
      new THREE.MeshStandardMaterial({ color: 0xfacc15, roughness: 0.35 })
    );
    canopy.position.set(0, 1.3, -0.1);
    g.add(canopy);
    const hl = new THREE.Mesh(
      new THREE.BoxGeometry(0.4, 0.16, 0.08),
      new THREE.MeshBasicMaterial({ color: 0xfef08a })
    );
    hl.position.set(0, 0.6, 1.17);
    g.add(hl);
    g.userData.length = 2.6;
  } else if (type === 'bus') {
    const body = new THREE.Mesh(
      new THREE.BoxGeometry(2.35, 2.35, 8.6),
      new THREE.MeshStandardMaterial({ color: 0xdc2626, roughness: 0.4, metalness: 0.2 })
    );
    body.position.y = 1.5;
    g.add(body);
    const stripe = new THREE.Mesh(
      new THREE.BoxGeometry(2.39, 0.55, 8.64),
      new THREE.MeshStandardMaterial({ color: 0xf8fafc, roughness: 0.4 })
    );
    stripe.position.y = 1.85;
    g.add(stripe);
    const windshield = new THREE.Mesh(
      new THREE.BoxGeometry(2.15, 0.75, 0.08),
      new THREE.MeshStandardMaterial({ color: 0x0f172a, roughness: 0.15, metalness: 0.8 })
    );
    windshield.position.set(0, 1.9, 4.32);
    g.add(windshield);
    g.userData.length = 9.0;
  } else {
    // Car
    const colors = [0xe2e8f0, 0x94a3b8, 0x3b82f6, 0xf1f5f9, 0x64748b];
    const col = colors[Math.floor(Math.random() * colors.length)];
    const lower = new THREE.Mesh(
      new THREE.BoxGeometry(1.75, 0.68, 3.8),
      new THREE.MeshStandardMaterial({ color: col, roughness: 0.3, metalness: 0.45 })
    );
    lower.position.y = 0.58;
    g.add(lower);
    const cabin = new THREE.Mesh(
      new THREE.BoxGeometry(1.58, 0.58, 2.0),
      new THREE.MeshStandardMaterial({ color: col, roughness: 0.3, metalness: 0.4 })
    );
    cabin.position.set(0, 1.18, -0.15);
    g.add(cabin);
    const glass = new THREE.Mesh(
      new THREE.BoxGeometry(1.61, 0.42, 1.7),
      new THREE.MeshStandardMaterial({ color: 0x0f172a, roughness: 0.15, metalness: 0.8 })
    );
    glass.position.set(0, 1.18, -0.15);
    g.add(glass);
    const hlL = new THREE.Mesh(new THREE.BoxGeometry(0.32, 0.14, 0.08), new THREE.MeshBasicMaterial({ color: 0xfef9c3 }));
    hlL.position.set(-0.55, 0.6, 1.92);
    const hlR = hlL.clone();
    hlR.position.x = 0.55;
    g.add(hlL, hlR);
    const tlL = new THREE.Mesh(new THREE.BoxGeometry(0.32, 0.14, 0.08), new THREE.MeshBasicMaterial({ color: 0xef4444 }));
    tlL.position.set(-0.55, 0.6, -1.92);
    const tlR = tlL.clone();
    tlR.position.x = 0.55;
    g.add(tlL, tlR);
    g.userData.length = 4.2;
  }

  g.traverse((obj) => {
    if (obj.isMesh) {
      obj.castShadow = true;
      obj.receiveShadow = true;
    }
  });
  return g;
}

function createAmbulanceMesh() {
  const g = new THREE.Group();
  const body = new THREE.Mesh(
    new THREE.BoxGeometry(2.05, 1.95, 5.2),
    new THREE.MeshStandardMaterial({ color: 0xffffff, roughness: 0.25, metalness: 0.15 })
  );
  body.position.y = 1.25;
  g.add(body);

  const stripe = new THREE.Mesh(
    new THREE.BoxGeometry(2.1, 0.28, 5.24),
    new THREE.MeshStandardMaterial({ color: 0xe11d48, emissive: 0xe11d48, emissiveIntensity: 0.25 })
  );
  stripe.position.y = 0.95;
  g.add(stripe);

  const glass = new THREE.Mesh(
    new THREE.BoxGeometry(1.85, 0.58, 0.12),
    new THREE.MeshStandardMaterial({ color: 0x0f172a, roughness: 0.1, metalness: 0.9 })
  );
  glass.position.set(0, 1.65, 2.62);
  g.add(glass);

  const redBeacon = new THREE.Mesh(
    new THREE.BoxGeometry(0.42, 0.22, 0.42),
    new THREE.MeshBasicMaterial({ color: 0xff2244 })
  );
  redBeacon.position.set(-0.45, 2.34, 1.2);
  g.add(redBeacon);

  const blueBeacon = new THREE.Mesh(
    new THREE.BoxGeometry(0.42, 0.22, 0.42),
    new THREE.MeshBasicMaterial({ color: 0x0ea5e9 })
  );
  blueBeacon.position.set(0.45, 2.34, 1.2);
  g.add(blueBeacon);

  const redLight = new THREE.PointLight(0xff2244, 0, 14);
  redLight.position.set(-0.5, 2.8, 1.2);
  const blueLight = new THREE.PointLight(0x0ea5e9, 0, 14);
  blueLight.position.set(0.5, 2.8, 1.2);
  g.add(redLight, blueLight);

  g.userData = { redBeacon, blueBeacon, redLight, blueLight };
  return g;
}

function createSignalGantry(x, z, rotY) {
  const g = new THREE.Group();
  const poleMat = new THREE.MeshStandardMaterial({ color: 0x334155, metalness: 0.7, roughness: 0.35 });
  const pole = new THREE.Mesh(new THREE.CylinderGeometry(0.18, 0.22, 6.2, 10), poleMat);
  pole.position.y = 3.1;
  g.add(pole);

  const arm = new THREE.Mesh(new THREE.BoxGeometry(0.22, 0.22, 4.2), poleMat);
  arm.position.set(0, 5.8, -2.0);
  g.add(arm);

  const box = new THREE.Mesh(
    new THREE.BoxGeometry(0.55, 1.65, 0.42),
    new THREE.MeshStandardMaterial({ color: 0x090d16, roughness: 0.5 })
  );
  box.position.set(0, 5.3, -3.5);
  g.add(box);

  const mkLamp = (y, hex) => {
    const m = new THREE.Mesh(
      new THREE.SphereGeometry(0.2, 12, 12),
      new THREE.MeshBasicMaterial({ color: hex })
    );
    m.position.set(0.28, y, -3.5);
    return m;
  };
  const red = mkLamp(5.82, 0x3f1219);
  const yellow = mkLamp(5.3, 0x3f2e08);
  const green = mkLamp(4.78, 0x083a2b);
  g.add(red, yellow, green);

  g.position.set(x, 0, z);
  g.rotation.y = rotY;
  g.userData = { red, yellow, green };
  return g;
}

function setLampState(gantry, state) {
  const { red, yellow, green } = gantry.userData;
  red.material.color.setHex(state === 'ALL_RED' ? 0xf43f5e : 0x331218);
  yellow.material.color.setHex(state === 'YELLOW' ? 0xfbbf24 : 0x33270a);
  green.material.color.setHex(state === 'GREEN' ? 0x10b981 : 0x0b2c22);
}

function createPedestrian(color = 0x34d399) {
  const g = new THREE.Group();
  const body = new THREE.Mesh(
    new THREE.CylinderGeometry(0.18, 0.22, 1.0, 8),
    new THREE.MeshStandardMaterial({ color, roughness: 0.5 })
  );
  body.position.y = 0.72;
  const head = new THREE.Mesh(
    new THREE.SphereGeometry(0.18, 8, 8),
    new THREE.MeshStandardMaterial({ color: 0xfde68a, roughness: 0.5 })
  );
  head.position.y = 1.42;
  g.add(body, head);
  return g;
}

function pickIndianType(idx) {
  const r = (idx * 37) % 100;
  if (r < 50) return 'two_wheeler';
  if (r < 68) return 'auto_rickshaw';
  if (r < 93) return 'car';
  return 'bus';
}

export default function Junction3DView({
  tick,
  selectedJunctionId,
  onSelectJunction,
}) {
  const containerRef = useRef(null);
  const cameraRef = useRef(null);
  const controlsRef = useRef(null);
  const stateRef = useRef({ tick, selectedJunctionId });
  const [webglError, setWebglError] = useState(null);
  const [preset, setPreset] = useState('iso');

  stateRef.current = { tick, selectedJunctionId };

  const activeJunc =
    (tick?.junctions || []).find((j) => j.id === selectedJunctionId) ||
    tick?.junctions?.[1] ||
    tick?.junctions?.[0] ||
    null;
  const meta = JUNCTION_META.find((m) => m.id === (activeJunc?.id || selectedJunctionId));

  const applyPreset = (key) => {
    setPreset(key);
    const p = CAMERA_PRESETS[key];
    if (cameraRef.current && controlsRef.current && p) {
      cameraRef.current.position.set(...p.pos);
      controlsRef.current.target.set(...p.target);
      controlsRef.current.update();
    }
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
    } catch (err) {
      setWebglError('WebGL unavailable in this browser — switch to 2D Corridor Map.');
      return;
    }

    renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
    renderer.setSize(el.clientWidth || 800, el.clientHeight || 390);
    renderer.shadowMap.enabled = true;
    renderer.shadowMap.type = THREE.PCFSoftShadowMap;
    el.innerHTML = '';
    el.appendChild(renderer.domElement);

    const scene = new THREE.Scene();
    scene.background = new THREE.Color(0x070d1a);
    scene.fog = new THREE.FogExp2(0x070d1a, 0.011);

    const camera = new THREE.PerspectiveCamera(
      44,
      (el.clientWidth || 800) / (el.clientHeight || 390),
      0.5,
      220
    );
    camera.position.set(...CAMERA_PRESETS.iso.pos);
    cameraRef.current = camera;

    const controls = new OrbitControls(camera, renderer.domElement);
    controls.enableDamping = true;
    controls.dampingFactor = 0.07;
    controls.maxPolarAngle = Math.PI / 2.08;
    controls.minDistance = 12;
    controls.maxDistance = 75;
    controlsRef.current = controls;

    // Lighting (bright smart-city dusk for crystal-clear vehicle visibility)
    const hemi = new THREE.HemisphereLight(0xbfdbfe, 0x1e293b, 1.35);
    scene.add(hemi);
    const dir = new THREE.DirectionalLight(0xffffff, 1.45);
    dir.position.set(24, 46, 18);
    dir.castShadow = true;
    dir.shadow.mapSize.set(1024, 1024);
    scene.add(dir);

    // Ground & subtle urban grid
    const ground = new THREE.Mesh(
      new THREE.PlaneGeometry(180, 180),
      new THREE.MeshStandardMaterial({ color: 0x0d1526, roughness: 0.95 })
    );
    ground.rotation.x = -Math.PI / 2;
    ground.receiveShadow = true;
    scene.add(ground);
    const grid = new THREE.GridHelper(140, 28, 0x1e293b, 0x111d33);
    grid.position.y = 0.01;
    scene.add(grid);

    // Roads: EW 4-lane arterial (width 15), NS 2-lane cross-street (width 9)
    const asphaltMat = new THREE.MeshStandardMaterial({ color: 0x1e2430, roughness: 0.88 });
    const ewRoad = new THREE.Mesh(new THREE.BoxGeometry(110, 0.08, 15), asphaltMat);
    ewRoad.position.y = 0.04;
    ewRoad.receiveShadow = true;
    scene.add(ewRoad);
    const nsRoad = new THREE.Mesh(new THREE.BoxGeometry(9, 0.09, 110), asphaltMat);
    nsRoad.position.y = 0.045;
    nsRoad.receiveShadow = true;
    scene.add(nsRoad);

    // Yellow median on EW arterial
    const medMat = new THREE.MeshBasicMaterial({ color: 0xfacc15 });
    for (const s of [-1, 1]) {
      const m = new THREE.Mesh(new THREE.BoxGeometry(42, 0.02, 0.24), medMat);
      m.position.set(s * 27.5, 0.1, 0);
      scene.add(m);
    }

    // Dashed lane dividers on EW
    const whiteMat = new THREE.MeshBasicMaterial({ color: 0xe2e8f0 });
    for (let x = -46; x <= 46; x += 5) {
      if (Math.abs(x) < 7) continue;
      for (const z of [-3.75, 3.75]) {
        const dash = new THREE.Mesh(new THREE.BoxGeometry(2.2, 0.02, 0.14), whiteMat);
        dash.position.set(x, 0.1, z);
        scene.add(dash);
      }
    }

    // Zebra crosswalks on all 4 legs
    const addCrosswalk = (cx, cz, vertical) => {
      for (let i = -3; i <= 3; i++) {
        const stripe = vertical
          ? new THREE.Mesh(new THREE.BoxGeometry(2.4, 0.02, 0.65), whiteMat)
          : new THREE.Mesh(new THREE.BoxGeometry(0.65, 0.02, 2.4), whiteMat);
        stripe.position.set(
          vertical ? cx : cx + i * 1.15,
          0.11,
          vertical ? cz + i * 1.9 : cz
        );
        scene.add(stripe);
      }
    };
    addCrosswalk(-6.2, 0, true);
    addCrosswalk(6.2, 0, true);
    addCrosswalk(0, -9.2, false);
    addCrosswalk(0, 9.2, false);

    // Corner buildings placed back from intersection so the isometric camera stays unobstructed
    const bldMat = new THREE.MeshStandardMaterial({
      color: 0x1a2a47,
      roughness: 0.5,
      metalness: 0.25,
    });
    const corners = [
      [-24, -26, 14, 13, 12],
      [-40, -26, 12, 10, 11],
      [24, -26, 15, 16, 12],
      [40, -26, 12, 11, 11],
      [-26, 26, 13, 5.5, 10],
      [28, 28, 12, 4.5, 10],
    ];
    corners.forEach(([x, z, w, h, d]) => {
      const b = new THREE.Mesh(new THREE.BoxGeometry(w, h, d), bldMat);
      b.position.set(x, h / 2, z);
      b.castShadow = true;
      b.receiveShadow = true;
      scene.add(b);
      const edge = new THREE.LineSegments(
        new THREE.EdgesGeometry(new THREE.BoxGeometry(w, h, d)),
        new THREE.LineBasicMaterial({ color: 0x26416b })
      );
      edge.position.copy(b.position);
      scene.add(edge);
    });

    // 4 Signal gantries
    const gantries = {
      ewW: createSignalGantry(-7.8, 9.2, 0),
      ewE: createSignalGantry(7.8, -9.2, Math.PI),
      nsN: createSignalGantry(-6.4, -9.8, -Math.PI / 2),
      nsS: createSignalGantry(6.4, 9.8, Math.PI / 2),
    };
    Object.values(gantries).forEach((gt) => scene.add(gt));

    // Exit-road blocker hazard car + warning zone (shown when blocked_exit_junc matches)
    const blockerGroup = new THREE.Group();
    const hazardCar = createVehicleMesh('car');
    hazardCar.rotation.y = Math.PI / 2;
    hazardCar.position.set(17, 0, 3.7);
    blockerGroup.add(hazardCar);
    const dangerZone = new THREE.Mesh(
      new THREE.PlaneGeometry(18, 6.8),
      new THREE.MeshBasicMaterial({ color: 0xf43f5e, transparent: true, opacity: 0.32, side: THREE.DoubleSide })
    );
    dangerZone.rotation.x = -Math.PI / 2;
    dangerZone.position.set(17, 0.12, 3.7);
    blockerGroup.add(dangerZone);
    const coneMat = new THREE.MeshBasicMaterial({ color: 0xf97316 });
    [13.5, 19.5].forEach((cx) => {
      const cone = new THREE.Mesh(new THREE.ConeGeometry(0.32, 0.85, 8), coneMat);
      cone.position.set(cx, 0.43, 1.5);
      blockerGroup.add(cone);
    });
    blockerGroup.visible = false;
    scene.add(blockerGroup);

    // 3D Ambulance (flashing beacons)
    const ambulance = createAmbulanceMesh();
    ambulance.rotation.y = Math.PI / 2;
    ambulance.position.set(-48, 0, 1.9);
    ambulance.visible = false;
    scene.add(ambulance);

    // Fleet of mixed Indian vehicles across EW & NS lanes
    const vehicles = [];
    const spawnLane = (dir, count, laneOffsets) => {
      for (let i = 0; i < count; i++) {
        const type = pickIndianType(i + (dir === 'EB' ? 1 : dir === 'WB' ? 13 : dir === 'SB' ? 27 : 41));
        const mesh = createVehicleMesh(type);
        const laneZ = laneOffsets[i % laneOffsets.length];
        const subJitter = type === 'two_wheeler' ? ((i % 3) - 1) * 0.55 : 0;
        const speedBase = type === 'two_wheeler' ? 11.5 : type === 'bus' ? 7.2 : type === 'auto_rickshaw' ? 8.2 : 10.2;
        const pos = -46 + (i * 9.5) % 92;

        if (dir === 'EB') {
          mesh.rotation.y = Math.PI / 2;
          mesh.position.set(pos, 0, laneZ + subJitter);
        } else if (dir === 'WB') {
          mesh.rotation.y = -Math.PI / 2;
          mesh.position.set(-pos, 0, laneZ + subJitter);
        } else if (dir === 'SB') {
          mesh.rotation.y = 0;
          mesh.position.set(laneZ + subJitter, 0, pos);
        } else {
          mesh.rotation.y = Math.PI;
          mesh.position.set(laneZ + subJitter, 0, -pos);
        }
        scene.add(mesh);
        vehicles.push({ mesh, dir, speed: speedBase, maxSpeed: speedBase, active: true, type });
      }
    };
    spawnLane('EB', 11, [2.0, 5.4]);
    spawnLane('WB', 9, [-2.0, -5.4]);
    spawnLane('SB', 5, [-2.2]);
    spawnLane('NB', 5, [2.2]);

    // Pedestrians waiting & crossing EW crosswalks
    const peds = [];
    for (let i = 0; i < 6; i++) {
      const p = createPedestrian(i % 2 === 0 ? 0x34d399 : 0x60a5fa);
      const side = i < 3 ? -6.2 : 6.2;
      p.position.set(side, 0, -8.5 + (i % 3) * 1.4);
      scene.add(p);
      peds.push({ mesh: p, side, phase: i * 0.8, dir: i % 2 === 0 ? 1 : -1 });
    }

    // Force one initial synchronous render so canvas is immediately populated
    controls.update();
    renderer.render(scene, camera);

    // ResizeObserver
    const ro = new ResizeObserver(() => {
      const w = el.clientWidth || 800;
      const h = el.clientHeight || 390;
      camera.aspect = w / h;
      camera.updateProjectionMatrix();
      renderer.setSize(w, h);
    });
    ro.observe(el);

    let animId = 0;
    let lastT = performance.now();
    let flashT = 0;
    let ambX = -48;

    const animate = (now) => {
      animId = requestAnimationFrame(animate);
      const dt = Math.min(0.05, (now - lastT) / 1000);
      lastT = now;
      flashT += dt;

      const { tick: curTick, selectedJunctionId: selId } = stateRef.current;
      const junc =
        (curTick?.junctions || []).find((j) => j.id === selId) ||
        curTick?.junctions?.[0] ||
        { signal_state: 'GREEN', phase: 0, pcu_queue_in: 12, exit_occ: 0.3, evp_state: 'NORMAL' };

      const isBlocked =
        curTick?.faults?.blocked_exit_junc === junc.id ||
        junc.decision_reason === 'SPILLBACK_BLOCK' ||
        Number(junc.exit_occ || 0) >= 0.85;
      const ewActive = Number(junc.phase || 0) < 3;
      const ewState = ewActive ? junc.signal_state : 'ALL_RED';
      const nsState = ewActive ? 'ALL_RED' : junc.signal_state;

      setLampState(gantries.ewW, ewState);
      setLampState(gantries.ewE, ewState);
      setLampState(gantries.nsN, nsState);
      setLampState(gantries.nsS, nsState);

      // Blocker visual
      blockerGroup.visible = isBlocked;
      if (isBlocked) {
        dangerZone.material.opacity = 0.22 + 0.16 * Math.abs(Math.sin(flashT * 4.0));
      }

      // Ambulance visual
      const ambActive =
        Boolean(curTick?.ambulance?.active) ||
        junc.evp_state === 'QUEUE_FLUSH' ||
        junc.evp_state === 'GREEN_HOLD';
      ambulance.visible = ambActive;
      if (ambActive) {
        ambX += dt * 16.5;
        if (ambX > 48) ambX = -48;
        ambulance.position.set(ambX, 0, 1.9);
        const blink = Math.sin(flashT * 14) > 0;
        ambulance.userData.redBeacon.material.color.setHex(blink ? 0xff2244 : 0x440011);
        ambulance.userData.blueBeacon.material.color.setHex(blink ? 0x001a33 : 0x0ea5e9);
        ambulance.userData.redLight.intensity = blink ? 2.5 : 0.0;
        ambulance.userData.blueLight.intensity = blink ? 0.0 : 2.5;
      }

      // Active vehicle count scales softly with PCU queue
      const qTarget = Math.max(8, Math.min(30, Math.round(Number(junc.pcu_queue_in || 10) * 1.15 + 6)));
      vehicles.forEach((v, idx) => {
        v.mesh.visible = idx < qTarget;
        if (!v.mesh.visible) return;

        const isEW = v.dir === 'EB' || v.dir === 'WB';
        const light = isEW ? ewState : nsState;
        const coord =
          v.dir === 'EB'
            ? v.mesh.position.x
            : v.dir === 'WB'
            ? -v.mesh.position.x
            : v.dir === 'SB'
            ? v.mesh.position.z
            : -v.mesh.position.z;

        const stopLine = isEW ? -8.5 : -11.5;
        let shouldStop = light !== 'GREEN' && coord < stopLine && coord > stopLine - 18;
        if (v.dir === 'EB' && isBlocked && coord > 4 && coord < 12) shouldStop = true;

        const targetSpeed = shouldStop ? 0 : v.maxSpeed;
        v.speed += (targetSpeed - v.speed) * Math.min(1, dt * 5.0);
        const step = v.speed * dt;

        if (v.dir === 'EB') {
          v.mesh.position.x += step;
          if (v.mesh.position.x > 48) v.mesh.position.x = -48;
        } else if (v.dir === 'WB') {
          v.mesh.position.x -= step;
          if (v.mesh.position.x < -48) v.mesh.position.x = 48;
        } else if (v.dir === 'SB') {
          v.mesh.position.z += step;
          if (v.mesh.position.z > 48) v.mesh.position.z = -48;
        } else {
          v.mesh.position.z -= step;
          if (v.mesh.position.z < -48) v.mesh.position.z = 48;
        }
      });

      // Animate pedestrians crossing when EW is red
      peds.forEach((p) => {
        if (ewState === 'ALL_RED') {
          p.mesh.position.z += p.dir * dt * 2.2;
          if (p.mesh.position.z > 8.2) p.dir = -1;
          if (p.mesh.position.z < -8.2) p.dir = 1;
        }
      });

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
      {/* Header Bar */}
      <div className="flex flex-wrap items-center justify-between gap-2 px-3.5 py-2 border-b border-room-border bg-room-850/90">
        <div className="flex items-center gap-2">
          <Box className="w-4 h-4 text-emerald-400" />
          <h2 className="text-xs font-bold uppercase tracking-wider text-slate-200">
            3D Live Junction Twin (Three.js) &mdash; {activeJunc?.id || selectedJunctionId}: {meta?.shortName || ''}
          </h2>
        </div>

        <div className="flex items-center gap-2">
          {/* Junction selector */}
          <div className="flex rounded bg-room-950 border border-room-border p-0.5 text-[10px]">
            {['J1', 'J2', 'J3', 'J4'].map((jid) => (
              <button
                key={jid}
                onClick={() => onSelectJunction(jid)}
                className={`px-2 py-0.5 rounded font-bold transition ${
                  (activeJunc?.id || selectedJunctionId) === jid
                    ? 'bg-emerald-600 text-white'
                    : 'text-slate-400 hover:text-slate-200'
                }`}
              >
                {jid}
              </button>
            ))}
          </div>

          {/* Camera presets */}
          <div className="hidden sm:flex items-center gap-1 rounded bg-room-950 border border-room-border p-0.5 text-[10px]">
            <Camera className="w-3 h-3 text-slate-500 ml-1" />
            {Object.entries(CAMERA_PRESETS).map(([k, v]) => (
              <button
                key={k}
                onClick={() => applyPreset(k)}
                className={`px-2 py-0.5 rounded font-medium transition ${
                  preset === k ? 'bg-slate-700 text-white' : 'text-slate-400 hover:text-slate-200'
                }`}
              >
                {v.label}
              </button>
            ))}
          </div>
        </div>
      </div>

      {/* 3D Canvas Container */}
      <div className="relative w-full h-[360px] xl:h-[395px] bg-[#070d1a]">
        {webglError ? (
          <div className="h-full flex flex-col items-center justify-center text-slate-300 text-xs gap-2 p-6 text-center">
            <Layers className="w-8 h-8 text-amber-400" />
            <p>{webglError}</p>
          </div>
        ) : (
          <div ref={containerRef} className="w-full h-full cursor-grab active:cursor-grabbing" />
        )}

        {/* Corner Telemetry HUD */}
        {activeJunc && !webglError && (
          <div className="pointer-events-none absolute top-3 left-3 rounded-lg bg-slate-950/80 backdrop-blur border border-slate-700/70 px-3 py-2 text-[10.5px] space-y-1 shadow-xl">
            <div className="flex items-center gap-2 font-bold text-white">
              <span>{activeJunc.id} Live State</span>
              <span
                className={`px-1.5 py-0.5 rounded text-[9px] ${
                  activeJunc.signal_state === 'GREEN'
                    ? 'bg-emerald-500/20 text-emerald-300'
                    : activeJunc.signal_state === 'YELLOW'
                    ? 'bg-amber-500/20 text-amber-300'
                    : 'bg-rose-500/20 text-rose-300'
                }`}
              >
                {activeJunc.signal_state}
              </span>
            </div>
            <div className="font-mono text-slate-300">
              Queue: <span className="text-emerald-300">{Number(activeJunc.pcu_queue_in || 0).toFixed(1)} PCU</span>
              {' '}&bull; Exit: <span className="text-slate-100">{Math.round(Number(activeJunc.exit_occ || 0) * 100)}%</span>
            </div>
            <div className="text-slate-400 text-[9.5px]">
              {activeJunc.decision_reason} &bull; {activeJunc.sensor_health}
            </div>
          </div>
        )}

        {/* Fleet Legend */}
        {!webglError && (
          <div className="pointer-events-none absolute bottom-2.5 left-3 right-3 flex flex-wrap items-center justify-between gap-2 text-[9.5px]">
            <div className="flex items-center gap-2.5 bg-slate-950/75 backdrop-blur border border-slate-800 rounded px-2.5 py-1 text-slate-300">
              <span className="flex items-center gap-1"><span className="h-2 w-2 rounded-sm bg-cyan-400" /> 2W (50%)</span>
              <span className="flex items-center gap-1"><span className="h-2 w-2 rounded-sm bg-yellow-400" /> Auto (18%)</span>
              <span className="flex items-center gap-1"><span className="h-2 w-2 rounded-sm bg-slate-300" /> Car (25%)</span>
              <span className="flex items-center gap-1"><span className="h-2 w-2 rounded-sm bg-red-500" /> Bus (7%)</span>
              <span className="flex items-center gap-1"><span className="h-2 w-2 rounded-sm bg-emerald-400" /> Ped</span>
            </div>
            <div className="flex items-center gap-1 bg-slate-950/75 backdrop-blur border border-slate-800 rounded px-2 py-1 text-slate-400">
              <Move3d className="w-3 h-3" /> Drag to orbit &bull; Scroll to zoom
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
