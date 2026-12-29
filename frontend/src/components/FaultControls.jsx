import React from 'react';
import { AlertTriangle, RotateCcw, ShieldAlert, WifiOff } from 'lucide-react';

export default function FaultControls({ faults, onUpdateFaults, busy }) {
  const dropoutPct = Number(faults?.dropout_pct || 0);
  const noisePct = Number(faults?.noise_std_pct || 0);
  const offline = faults?.offline_junctions || [];
  const blockedJunc = faults?.blocked_exit_junc || null;

  const setDropout = (val) =>
    onUpdateFaults({ dropout_pct: val, noise_std_pct: noisePct, offline_junctions: offline, blocked_exit_junc: blockedJunc });

  const toggleNoise = () =>
    onUpdateFaults({
      dropout_pct: dropoutPct,
      noise_std_pct: noisePct > 0 ? 0.0 : 0.15,
      offline_junctions: offline,
      blocked_exit_junc: blockedJunc,
    });

  const toggleJunctionOffline = (jid) => {
    const next = offline.includes(jid) ? offline.filter((x) => x !== jid) : [...offline, jid];
    onUpdateFaults({
      dropout_pct: dropoutPct,
      noise_std_pct: noisePct,
      offline_junctions: next,
      blocked_exit_junc: blockedJunc,
    });
  };

  const toggleBlockJ2 = () =>
    onUpdateFaults({
      dropout_pct: dropoutPct,
      noise_std_pct: noisePct,
      offline_junctions: offline,
      blocked_exit_junc: blockedJunc === 'J2' ? null : 'J2',
    });

  const resetAll = () =>
    onUpdateFaults({
      dropout_pct: 0.0,
      noise_std_pct: 0.0,
      offline_junctions: [],
      blocked_exit_junc: null,
    });

  const hasAnyFault = dropoutPct > 0 || noisePct > 0 || offline.length > 0 || blockedJunc !== null;

  return (
    <div className="rounded-xl border border-room-border bg-room-900 shadow-lg p-3.5 space-y-3">
      <div className="flex items-center justify-between">
        <div className="flex items-center gap-2">
          <ShieldAlert className="w-4 h-4 text-amber-400" />
          <h2 className="text-xs font-bold uppercase tracking-wider text-slate-200">
            Resilience &amp; Fault Injector
          </h2>
        </div>
        {hasAnyFault && (
          <button
            onClick={resetAll}
            disabled={busy}
            className="flex items-center gap-1 text-[10px] font-semibold text-slate-300 hover:text-white bg-room-950 border border-room-border px-2 py-0.5 rounded transition"
          >
            <RotateCcw className="w-3 h-3" /> Reset
          </button>
        )}
      </div>

      {/* Detector Dropout */}
      <div>
        <div className="flex justify-between text-[10px] text-slate-400 mb-1">
          <span>Detector Dropout</span>
          <span className="font-mono text-amber-300">{Math.round(dropoutPct * 100)}%</span>
        </div>
        <div className="grid grid-cols-3 gap-1.5">
          {[0.0, 0.2, 0.3].map((v) => (
            <button
              key={v}
              onClick={() => setDropout(v)}
              disabled={busy}
              className={`py-1 rounded text-[11px] font-semibold border transition ${
                Math.abs(dropoutPct - v) < 0.01
                  ? 'bg-amber-500/20 text-amber-300 border-amber-500/50'
                  : 'bg-room-950 text-slate-400 border-room-border hover:text-slate-200'
              }`}
            >
              {Math.round(v * 100)}%
            </button>
          ))}
        </div>
      </div>

      {/* Gaussian Noise + Block J2 Exit */}
      <div className="grid grid-cols-2 gap-2">
        <button
          onClick={toggleNoise}
          disabled={busy}
          className={`flex items-center justify-center gap-1.5 py-2 rounded-md text-[11px] font-semibold border transition ${
            noisePct > 0
              ? 'bg-amber-500/20 text-amber-300 border-amber-500/50'
              : 'bg-room-950 text-slate-300 border-room-border hover:border-amber-500/40'
          }`}
        >
          <AlertTriangle className="w-3.5 h-3.5" />
          Noise: {noisePct > 0 ? '±15% ON' : 'OFF'}
        </button>

        <button
          onClick={toggleBlockJ2}
          disabled={busy}
          className={`flex items-center justify-center gap-1.5 py-2 rounded-md text-[11px] font-semibold border transition ${
            blockedJunc === 'J2'
              ? 'bg-rose-600 text-white border-rose-400 shadow-[0_0_12px_rgba(244,63,94,0.35)]'
              : 'bg-room-950 text-slate-300 border-room-border hover:border-rose-500/40'
          }`}
        >
          <AlertTriangle className="w-3.5 h-3.5" />
          {blockedJunc === 'J2' ? 'J2 Exit BLOCKED' : 'Block J2 Exit'}
        </button>
      </div>

      {/* Per-Junction Camera Offline */}
      <div>
        <div className="text-[10px] text-slate-400 mb-1 flex items-center gap-1">
          <WifiOff className="w-3 h-3" /> Force Junction Sensor Offline
        </div>
        <div className="grid grid-cols-4 gap-1.5">
          {['J1', 'J2', 'J3', 'J4'].map((jid) => {
            const isOff = offline.includes(jid);
            return (
              <button
                key={jid}
                onClick={() => toggleJunctionOffline(jid)}
                disabled={busy}
                className={`py-1 rounded text-[11px] font-bold border transition ${
                  isOff
                    ? 'bg-orange-500/25 text-orange-300 border-orange-500/60'
                    : 'bg-room-950 text-slate-400 border-room-border hover:text-slate-200'
                }`}
              >
                {jid}
              </button>
            );
          })}
        </div>
      </div>
    </div>
  );
}
