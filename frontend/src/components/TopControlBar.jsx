import React from 'react';
import {
  Activity,
  Gauge,
  Play,
  Radio,
  Square,
  WifiOff,
} from 'lucide-react';

export default function TopControlBar({
  wsConnected,
  simStatus,
  tick,
  mode,
  setMode,
  scenario,
  setScenario,
  speed,
  setSpeed,
  onStart,
  onStop,
  busy,
}) {
  const isRunning = Boolean(simStatus?.running);
  const backendLabel =
    simStatus?.backend === 'sumo_traci'
      ? 'SUMO TraCI'
      : simStatus?.backend === 'replay_fallback'
      ? 'Replay Engine'
      : 'Standby';

  const formatSimTime = (sec) => {
    const s = Math.max(0, Math.floor(Number(sec) || 0));
    const m = Math.floor(s / 60);
    const rem = s % 60;
    return `${String(m).padStart(2, '0')}:${String(rem).padStart(2, '0')} (${s}s)`;
  };

  return (
    <header className="border-b border-room-border bg-room-900/95 backdrop-blur px-4 py-2.5">
      <div className="max-w-[1600px] mx-auto flex flex-wrap items-center justify-between gap-3">
        {/* Brand */}
        <div className="flex items-center gap-3">
          <div className="h-9 w-9 rounded-lg bg-emerald-500/15 border border-emerald-500/40 flex items-center justify-center">
            <Activity className="w-5 h-5 text-emerald-400" />
          </div>
          <div>
            <div className="flex items-center gap-2">
              <h1 className="text-base font-bold tracking-tight text-white">PRAVAH</h1>
              <span className="text-[10px] font-semibold uppercase tracking-wider px-1.5 py-0.5 rounded bg-emerald-500/15 text-emerald-300 border border-emerald-500/30">
                Primary: Adaptive Traffic
              </span>
              <span className="hidden sm:inline-block text-[10px] font-semibold uppercase tracking-wider px-1.5 py-0.5 rounded bg-rose-500/10 text-rose-300 border border-rose-500/25">
                Bonus: Lite EVP
              </span>
            </div>
            <p className="text-[11px] text-slate-400 leading-tight">
              Pimpri&ndash;Sant Tukaram Nagar 4-Junction Corridor &bull; SC-2 Control Room
            </p>
          </div>
        </div>

        {/* Controls */}
        <div className="flex flex-wrap items-center gap-2">
          {/* Controller Toggle */}
          <div className="flex rounded-md bg-room-950 border border-room-border p-0.5 text-xs">
            <button
              onClick={() => setMode('pravah')}
              className={`px-2.5 py-1 rounded font-medium transition ${
                mode === 'pravah'
                  ? 'bg-emerald-600 text-white shadow'
                  : 'text-slate-400 hover:text-slate-200'
              }`}
            >
              Pravah Adaptive
            </button>
            <button
              onClick={() => setMode('fixed')}
              className={`px-2.5 py-1 rounded font-medium transition ${
                mode === 'fixed'
                  ? 'bg-blue-600 text-white shadow'
                  : 'text-slate-400 hover:text-slate-200'
              }`}
            >
              Webster Fixed
            </button>
          </div>

          {/* Scenario */}
          <select
            value={scenario}
            onChange={(e) => setScenario(e.target.value)}
            aria-label="Scenario"
            className="bg-room-950 border border-room-border text-slate-200 text-xs rounded-md px-2.5 py-1.5 focus:outline-none focus:border-emerald-500"
          >
            <option value="peak">Peak Rush Hour</option>
            <option value="offpeak">Off-Peak Flow</option>
            <option value="event">Event Surge</option>
          </select>

          {/* Speed Multiplier */}
          <div className="flex items-center gap-1 bg-room-950 border border-room-border rounded-md px-2 py-1 text-xs">
            <Gauge className="w-3.5 h-3.5 text-slate-400" />
            <select
              value={speed}
              onChange={(e) => setSpeed(Number(e.target.value))}
              aria-label="Simulation speed"
              className="bg-transparent text-slate-200 focus:outline-none"
            >
              <option value={1} className="bg-room-900">1x</option>
              <option value={5} className="bg-room-900">5x</option>
              <option value={10} className="bg-room-900">10x</option>
              <option value={20} className="bg-room-900">20x</option>
            </select>
          </div>

          {/* Start / Stop */}
          {!isRunning ? (
            <button
              onClick={onStart}
              disabled={busy}
              className="flex items-center gap-1.5 bg-emerald-600 hover:bg-emerald-500 disabled:opacity-50 text-white text-xs font-semibold px-3 py-1.5 rounded-md transition shadow-sm"
            >
              <Play className="w-3.5 h-3.5 fill-current" />
              Start Sim
            </button>
          ) : (
            <button
              onClick={onStop}
              disabled={busy}
              className="flex items-center gap-1.5 bg-rose-600 hover:bg-rose-500 disabled:opacity-50 text-white text-xs font-semibold px-3 py-1.5 rounded-md transition shadow-sm"
            >
              <Square className="w-3.5 h-3.5 fill-current" />
              Stop
            </button>
          )}
        </div>

        {/* Status Chips */}
        <div className="flex items-center gap-2 text-[11px]">
          <div className="font-mono px-2 py-1 rounded bg-room-950 border border-room-border text-slate-200">
            t = <span className="text-emerald-400 font-semibold">{formatSimTime(tick?.sim_time)}</span>
          </div>
          {wsConnected ? (
            <div className="flex items-center gap-1.5 px-2 py-1 rounded bg-emerald-500/10 border border-emerald-500/30 text-emerald-300 font-medium">
              <Radio className="w-3 h-3 animate-pulse" />
              <span>LIVE &bull; {backendLabel}</span>
            </div>
          ) : (
            <div className="flex items-center gap-1.5 px-2 py-1 rounded bg-amber-500/10 border border-amber-500/30 text-amber-300 font-medium">
              <WifiOff className="w-3 h-3" />
              <span>LOCAL FIXTURE</span>
            </div>
          )}
        </div>
      </div>
    </header>
  );
}
