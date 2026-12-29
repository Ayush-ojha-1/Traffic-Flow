import React from 'react';
import { JUNCTION_META } from '../data/fallbackFixtures';

const LAMP_STYLE = {
  GREEN: 'bg-emerald-500 shadow-[0_0_8px_rgba(16,185,129,0.8)]',
  YELLOW: 'bg-amber-400 shadow-[0_0_8px_rgba(251,191,36,0.8)]',
  ALL_RED: 'bg-rose-500 shadow-[0_0_8px_rgba(244,63,94,0.8)]',
};

const HEALTH_STYLE = {
  HEALTHY: 'bg-emerald-500/15 text-emerald-300 border-emerald-500/30',
  NOISY_FILTERED: 'bg-amber-500/15 text-amber-300 border-amber-500/30',
  ESTIMATED_FALLBACK: 'bg-orange-500/15 text-orange-300 border-orange-500/30',
};

const EVP_STYLE = {
  NORMAL: 'bg-slate-700/40 text-slate-300 border-slate-600/40',
  QUEUE_FLUSH: 'bg-amber-500/20 text-amber-300 border-amber-500/40',
  GREEN_HOLD: 'bg-rose-500/20 text-rose-300 border-rose-500/40',
  RECOVERY: 'bg-blue-500/20 text-blue-300 border-blue-500/40',
};

export default function SignalPhaseStrip({
  junctions = [],
  selectedJunctionId = null,
  onSelectJunction = () => {},
}) {
  return (
    <div className="grid grid-cols-2 lg:grid-cols-4 gap-2.5">
      {junctions.map((j) => {
        const meta = JUNCTION_META.find((m) => m.id === j.id);
        const pedWait = Number(j.ped_wait_sec || 0);
        const pedPct = Math.min(100, (pedWait / 90) * 100);
        const pedBarColor =
          pedWait >= 70 ? 'bg-rose-500' : pedWait >= 50 ? 'bg-amber-400' : 'bg-emerald-500';
        const exitOccPct = Math.round(Number(j.exit_occ || 0) * 100);
        const blocked = j.decision_reason === 'SPILLBACK_BLOCK' || exitOccPct >= 85;
        const isSelected = selectedJunctionId === j.id;

        return (
          <button
            type="button"
            key={j.id}
            onClick={() => onSelectJunction(j.id)}
            className={`text-left rounded-lg border p-2.5 bg-room-900 transition cursor-pointer ${
              blocked
                ? 'border-rose-500/70 shadow-[0_0_12px_rgba(244,63,94,0.2)]'
                : isSelected
                ? 'border-emerald-500/80 ring-1 ring-emerald-500/40 bg-room-850'
                : 'border-room-border hover:border-slate-600'
            }`}
          >
            {/* Header */}
            <div className="flex items-center justify-between mb-2">
              <div className="min-w-0">
                <div className="flex items-center gap-1.5">
                  <span className={`h-2.5 w-2.5 rounded-full ${LAMP_STYLE[j.signal_state] || LAMP_STYLE.ALL_RED}`} />
                  <span className="text-xs font-bold text-white">{j.id}</span>
                  <span className="text-[10px] text-slate-400 truncate">{meta?.shortName || ''}</span>
                </div>
              </div>
              <span className="text-[10px] font-mono text-slate-300 bg-room-950 px-1.5 py-0.5 rounded border border-room-border">
                P{j.phase} &bull; {j.elapsed_sec}s
              </span>
            </div>

            {/* Key stats */}
            <div className="grid grid-cols-2 gap-1.5 text-[11px] mb-2">
              <div className="bg-room-950 rounded px-2 py-1 border border-room-border/60">
                <div className="text-[9px] text-slate-400 uppercase">Queue In</div>
                <div className="font-mono font-semibold text-emerald-300">
                  {Number(j.pcu_queue_in || 0).toFixed(1)} PCU
                </div>
              </div>
              <div className="bg-room-950 rounded px-2 py-1 border border-room-border/60">
                <div className="text-[9px] text-slate-400 uppercase">Exit Occ</div>
                <div className={`font-mono font-semibold ${blocked ? 'text-rose-400' : 'text-slate-200'}`}>
                  {exitOccPct}%
                </div>
              </div>
            </div>

            {/* Pedestrian Wait Bar vs 70s trigger / 90s ceiling */}
            <div className="mb-2">
              <div className="flex justify-between text-[9.5px] mb-0.5">
                <span className="text-slate-400">Ped Wait (Trigger 70s)</span>
                <span className="font-mono text-slate-200">{Math.round(pedWait)} / 90s</span>
              </div>
              <div className="relative h-1.5 rounded-full bg-slate-800 overflow-hidden">
                <div className={`h-full transition-all duration-300 ${pedBarColor}`} style={{ width: `${pedPct}%` }} />
                <div
                  title="70s override trigger"
                  className="absolute top-0 bottom-0 w-0.5 bg-amber-300/90"
                  style={{ left: `${(70 / 90) * 100}%` }}
                />
              </div>
            </div>

            {/* Status Badges */}
            <div className="flex flex-wrap gap-1">
              <span className="text-[9px] font-semibold px-1.5 py-0.5 rounded bg-slate-800 text-slate-200 border border-slate-700">
                {j.decision_reason}
              </span>
              <span
                className={`text-[9px] font-semibold px-1.5 py-0.5 rounded border ${
                  HEALTH_STYLE[j.sensor_health] || HEALTH_STYLE.HEALTHY
                }`}
              >
                {j.sensor_health === 'ESTIMATED_FALLBACK'
                  ? 'FALLBACK'
                  : j.sensor_health === 'NOISY_FILTERED'
                  ? 'EMA FILTERED'
                  : 'SENSOR OK'}
              </span>
              {j.evp_state !== 'NORMAL' && (
                <span
                  className={`text-[9px] font-semibold px-1.5 py-0.5 rounded border ${
                    EVP_STYLE[j.evp_state] || EVP_STYLE.NORMAL
                  }`}
                >
                  EVP: {j.evp_state}
                </span>
              )}
            </div>
          </button>
        );
      })}
    </div>
  );
}
