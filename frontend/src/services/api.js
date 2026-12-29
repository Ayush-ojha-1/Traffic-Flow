const API_BASE = import.meta.env.VITE_API_BASE || '';

async function request(path, options = {}) {
  const res = await fetch(`${API_BASE}${path}`, {
    headers: { 'Content-Type': 'application/json', ...(options.headers || {}) },
    ...options,
  });
  if (!res.ok) {
    const text = await res.text().catch(() => '');
    throw new Error(`HTTP ${res.status}: ${text || res.statusText}`);
  }
  return res.json();
}

export function getSimStatus() {
  return request('/api/sim/status');
}

export function startSim({ mode = 'pravah', scenario = 'peak', seed = 42, speed_multiplier = 10 }) {
  return request('/api/sim/start', {
    method: 'POST',
    body: JSON.stringify({ mode, scenario, seed, speed_multiplier }),
  });
}

export function stopSim(run_id) {
  return request('/api/sim/stop', {
    method: 'POST',
    body: JSON.stringify({ run_id }),
  });
}

export function updateFaults({
  dropout_pct = 0.0,
  noise_std_pct = 0.0,
  offline_junctions = [],
  blocked_exit_junc = null,
}) {
  return request('/api/faults/config', {
    method: 'POST',
    body: JSON.stringify({ dropout_pct, noise_std_pct, offline_junctions, blocked_exit_junc }),
  });
}

export function dispatchAmbulance({ ambulance_id = 'AMB-108-01', severity = 'CODE_1' }) {
  return request('/api/evp/dispatch', {
    method: 'POST',
    body: JSON.stringify({ ambulance_id, severity }),
  });
}

export function getBenchmarks(scenario = 'all') {
  return request(`/api/benchmarks/results?scenario=${encodeURIComponent(scenario)}`);
}

export function verifyAudit() {
  return request('/api/audit/verify');
}

export function connectTelemetryWs({ onTick, onConnectionChange }) {
  const customUrl = import.meta.env.VITE_WS_URL;
  const proto = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
  const wsUrl = customUrl || `${proto}//${window.location.host}/ws/telemetry`;

  let ws = null;
  let closedByCaller = false;
  let retryTimer = null;

  const open = () => {
    if (closedByCaller) return;
    try {
      ws = new WebSocket(wsUrl);
    } catch {
      onConnectionChange(false);
      retryTimer = setTimeout(open, 2500);
      return;
    }

    ws.onopen = () => {
      onConnectionChange(true);
    };

    ws.onmessage = (event) => {
      try {
        const data = JSON.parse(event.data);
        if (data && typeof data === 'object') {
          onTick(data);
        }
      } catch {
        // Ignore malformed frame
      }
    };

    ws.onerror = () => {
      onConnectionChange(false);
    };

    ws.onclose = () => {
      onConnectionChange(false);
      if (!closedByCaller) {
        retryTimer = setTimeout(open, 2500);
      }
    };
  };

  open();

  return () => {
    closedByCaller = true;
    if (retryTimer) clearTimeout(retryTimer);
    if (ws) {
      try {
        ws.close();
      } catch {
        // ignore
      }
    }
  };
}
