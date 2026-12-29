import React, { useEffect, useRef } from 'react';
import L from 'leaflet';
import { ARTERIAL_COORDS, BYPASS_COORDS, JUNCTION_META } from '../data/fallbackFixtures';

const SIGNAL_COLORS = {
  GREEN: { bg: '#10b981', border: '#6ee7b7', text: '#ecfdf5' },
  YELLOW: { bg: '#f59e0b', border: '#fde68a', text: '#fffbeb' },
  ALL_RED: { bg: '#f43f5e', border: '#fda4af', text: '#fff1f2' },
};

const HEALTH_DOT = {
  HEALTHY: '#10b981',
  NOISY_FILTERED: '#f59e0b',
  ESTIMATED_FALLBACK: '#f97316',
};

function buildJunctionHtml(j, meta) {
  const sig = SIGNAL_COLORS[j.signal_state] || SIGNAL_COLORS.ALL_RED;
  const hDot = HEALTH_DOT[j.sensor_health] || '#10b981';
  const isBlocked = j.decision_reason === 'SPILLBACK_BLOCK' || j.exit_occ >= 0.85;
  const isEvpActive = j.evp_state === 'QUEUE_FLUSH' || j.evp_state === 'GREEN_HOLD';
  const pulseColor = isBlocked ? '#f43f5e' : isEvpActive ? '#38bdf8' : null;
  const labelAbove = j.id === 'J1' || j.id === 'J3';

  const labelPill = `
    <div style="padding:1.5px 6px; border-radius:4px; background:rgba(15,23,42,0.94); border:1px solid ${isBlocked ? '#f43f5e' : '#334155'}; color:#f1f5f9; font-size:9px; font-weight:600; white-space:nowrap; box-shadow:0 2px 6px rgba(0,0,0,0.45);">
      ${meta?.shortName || j.id} &bull; <span style="color:#34d399; font-family:monospace;">${Number(j.pcu_queue_in || 0).toFixed(1)} PCU</span>
    </div>
  `;

  return `
    <div style="position:relative; display:flex; flex-direction:column; align-items:center; transform:translate(-50%, -50%);">
      ${labelAbove ? `<div style="margin-bottom:4px;">${labelPill}</div>` : ''}
      <div style="position:relative; display:flex; align-items:center; justify-content:center;">
        ${
          pulseColor
            ? `<div class="pravah-pulse-ring" style="position:absolute; width:44px; height:44px; border-radius:9999px; border:3px solid ${pulseColor}; pointer-events:none;"></div>`
            : ''
        }
        <div style="width:34px; height:34px; border-radius:9999px; background:#0f172a; border:3.5px solid ${sig.bg}; box-shadow:0 0 14px ${sig.bg}80; display:flex; align-items:center; justify-content:center; color:#f8fafc; font-weight:800; font-size:11px; position:relative;">
          ${j.id}
          <span title="Sensor: ${j.sensor_health}" style="position:absolute; top:-3px; right:-3px; width:10px; height:10px; border-radius:9999px; background:${hDot}; border:2px solid #0f172a;"></span>
        </div>
      </div>
      ${!labelAbove ? `<div style="margin-top:4px;">${labelPill}</div>` : ''}
      ${
        isBlocked
          ? `<div style="margin-top:2px; padding:0.5px 5px; border-radius:3px; background:#e11d48; color:#fff; font-size:8px; font-weight:700; letter-spacing:0.04em;">EXIT BLOCKED</div>`
          : isEvpActive
          ? `<div style="margin-top:2px; padding:0.5px 5px; border-radius:3px; background:#0284c7; color:#fff; font-size:8px; font-weight:700; letter-spacing:0.04em;">${j.evp_state.replace('_', ' ')}</div>`
          : ''
      }
    </div>
  `;
}

export default function CorridorMap({ tick }) {
  const mapContainerRef = useRef(null);
  const mapRef = useRef(null);
  const markersRef = useRef({});
  const ambulanceMarkerRef = useRef(null);
  const blockLineRef = useRef(null);

  const junctions = tick?.junctions || [];
  const ambulance = tick?.ambulance || {};
  const blockedJunc = tick?.faults?.blocked_exit_junc || null;

  // Initialize Leaflet map once
  useEffect(() => {
    if (!mapContainerRef.current || mapRef.current) return;

    const map = L.map(mapContainerRef.current, {
      center: [18.6238, 73.8102],
      zoom: 15,
      zoomControl: true,
    });

    L.tileLayer('https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png', {
      maxZoom: 19,
      attribution: '&copy; OpenStreetMap contributors',
    }).addTo(map);

    // Parallel southern Sant Tukaram Nagar bypass
    L.polyline(BYPASS_COORDS, {
      color: '#64748b',
      weight: 3,
      dashArray: '6, 6',
      opacity: 0.75,
    }).addTo(map);

    // Main Old Mumbai-Pune Highway arterial
    L.polyline(ARTERIAL_COORDS, {
      color: '#10b981',
      weight: 5,
      opacity: 0.85,
    }).addTo(map);

    map.fitBounds(L.latLngBounds(ARTERIAL_COORDS).pad(0.24));
    mapRef.current = map;

    return () => {
      map.remove();
      mapRef.current = null;
      markersRef.current = {};
      ambulanceMarkerRef.current = null;
      blockLineRef.current = null;
    };
  }, []);

  // Update J1..J4 markers, exit-block overlay, and ambulance marker
  useEffect(() => {
    const map = mapRef.current;
    if (!map) return;

    junctions.forEach((j) => {
      const meta = JUNCTION_META.find((m) => m.id === j.id);
      const lat = Number(j.lat ?? meta?.lat);
      const lon = Number(j.lon ?? meta?.lon);
      if (Number.isNaN(lat) || Number.isNaN(lon)) return;

      const icon = L.divIcon({
        className: 'pravah-junction-icon',
        html: buildJunctionHtml(j, meta),
        iconSize: [140, 68],
        iconAnchor: [0, 0],
      });

      const popupHtml = `
        <div style="font-size:11px; line-height:1.45; min-width:165px;">
          <div style="font-weight:700; font-size:12px; color:#f8fafc; margin-bottom:4px;">${j.id}: ${meta?.name || j.id}</div>
          <div>Signal: <strong>${j.signal_state}</strong> (Phase ${j.phase})</div>
          <div>Queue In: <strong>${Number(j.pcu_queue_in || 0).toFixed(1)} PCU</strong></div>
          <div>Exit Occ: <strong>${Math.round(Number(j.exit_occ || 0) * 100)}%</strong></div>
          <div>Ped Wait: <strong>${Number(j.ped_wait_sec || 0).toFixed(0)} s</strong> (max 90s)</div>
          <div>Reason: <code>${j.decision_reason}</code></div>
          <div>Sensor: <strong>${j.sensor_health}</strong></div>
          <div>EVP: <strong>${j.evp_state}</strong></div>
        </div>
      `;

      if (markersRef.current[j.id]) {
        markersRef.current[j.id].setLatLng([lat, lon]);
        markersRef.current[j.id].setIcon(icon);
        markersRef.current[j.id].setPopupContent(popupHtml);
      } else {
        markersRef.current[j.id] = L.marker([lat, lon], { icon })
          .addTo(map)
          .bindPopup(popupHtml);
      }
    });

    // Highlight blocked exit road segment (e.g., J2 -> J3)
    if (blockLineRef.current) {
      map.removeLayer(blockLineRef.current);
      blockLineRef.current = null;
    }
    if (blockedJunc) {
      const idx = JUNCTION_META.findIndex((m) => m.id === blockedJunc);
      if (idx >= 0 && idx < JUNCTION_META.length - 1) {
        const a = JUNCTION_META[idx];
        const b = JUNCTION_META[idx + 1];
        blockLineRef.current = L.polyline(
          [
            [a.lat, a.lon],
            [b.lat, b.lon],
          ],
          { color: '#f43f5e', weight: 8, opacity: 0.85, dashArray: '10, 6' }
        ).addTo(map);
      }
    }

    // Ambulance marker
    if (ambulance?.active && ambulance.lat != null && ambulance.lon != null) {
      const ambIcon = L.divIcon({
        className: 'pravah-ambulance-icon',
        html: `
          <div style="transform:translate(-50%,-50%); display:flex; flex-direction:column; align-items:center;">
            <div style="padding:3px 7px; border-radius:9999px; background:#e11d48; border:2px solid #fff; color:#fff; font-size:10px; font-weight:800; box-shadow:0 0 14px rgba(244,63,94,0.9); white-space:nowrap;">
              &#x1F691; ${ambulance.id || 'AMB'}
            </div>
            ${
              ambulance.eta_sec != null
                ? `<div style="margin-top:2px; padding:1px 5px; border-radius:3px; background:rgba(15,23,42,0.92); color:#fda4af; font-size:8.5px; font-family:monospace; border:1px solid #f43f5e;">ETA ${Number(ambulance.eta_sec).toFixed(0)}s &bull; T_flush ${Number(ambulance.t_flush_sec || 0).toFixed(0)}s</div>`
                : ''
            }
          </div>
        `,
        iconSize: [120, 44],
        iconAnchor: [0, 0],
      });

      if (ambulanceMarkerRef.current) {
        ambulanceMarkerRef.current.setLatLng([ambulance.lat, ambulance.lon]);
        ambulanceMarkerRef.current.setIcon(ambIcon);
      } else {
        ambulanceMarkerRef.current = L.marker([ambulance.lat, ambulance.lon], {
          icon: ambIcon,
          zIndexOffset: 1000,
        }).addTo(map);
      }
    } else if (ambulanceMarkerRef.current) {
      map.removeLayer(ambulanceMarkerRef.current);
      ambulanceMarkerRef.current = null;
    }
  }, [junctions, ambulance, blockedJunc]);

  return (
    <div className="relative rounded-xl border border-room-border overflow-hidden bg-room-900 shadow-lg">
      <div className="flex items-center justify-between px-3.5 py-2 border-b border-room-border bg-room-850/90">
        <div className="flex items-center gap-2">
          <span className="h-2 w-2 rounded-full bg-emerald-400" />
          <h2 className="text-xs font-bold uppercase tracking-wider text-slate-200">
            Live OpenStreetMap Corridor (Leaflet &bull; 100% Open Source)
          </h2>
        </div>
        <div className="flex items-center gap-3 text-[10px] text-slate-400">
          <span className="flex items-center gap-1">
            <span className="h-2 w-2 rounded-full bg-emerald-500" /> Green
          </span>
          <span className="flex items-center gap-1">
            <span className="h-2 w-2 rounded-full bg-amber-500" /> Yellow
          </span>
          <span className="flex items-center gap-1">
            <span className="h-2 w-2 rounded-full bg-rose-500" /> Red / Blocked
          </span>
          <span className="hidden sm:flex items-center gap-1">
            <span className="w-4 border-t-2 border-dashed border-slate-500" /> Parallel Bypass
          </span>
        </div>
      </div>
      <div ref={mapContainerRef} className="w-full h-[360px] xl:h-[395px]" />
    </div>
  );
}
