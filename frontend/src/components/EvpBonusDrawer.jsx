import React, { useState } from 'react';
import { CheckCircle2, ChevronDown, ChevronUp, ShieldCheck, Siren, XCircle } from 'lucide-react';

const STATE_BADGE = {
  NORMAL: 'bg-slate-800 text-slate-300 border-slate-700',
  QUEUE_FLUSH: 'bg-amber-500/20 text-amber-300 border-amber-500/50',
  GREEN_HOLD: 'bg-rose-500/20 text-rose-300 border-rose-500/50',
  RECOVERY: 'bg-blue-500/20 text-blue-300 border-blue-500/50',
};

export default function EvpBonusDrawer({
  tick,
  lastDispatch,
  auditResult,
  onDispatch,
  onVerifyAudit,
  busy,
}) {
  const [severity, setSeverity] = useState('CODE_1');
  const [ambulanceId, setAmbulanceId] = useState('AMB-108-01');
  const [showLogs, setShowLogs] = useState(false);

  const ambulance = tick?.ambulance || {};
  const junctions = tick?.junctions || [];

  return (
    <div className="rounded-xl border border-room-border bg-room-900 shadow-lg p-3.5 space-y-3">
      {/* Header */}
      <div className="flex items-center justify-between gap-2">
        <div className="flex items-center gap-2">
          <Siren className="w-4 h-4 text-rose-400" />
          <div>
            <h2 className="text-xs font-bold uppercase tracking-wider text-slate-200 leading-none">
              Pravah-EVP (Ambulance Priority)
            </h2>
            <p className="text-[9.5px] text-slate-400 mt-0.5">
              Secondary / Bonus Module &bull; Simulated Hospital Token
            </p>
          </div>
        </div>
        {ambulance?.active && (
          <span className="text-[9.5px] font-bold px-2 py-0.5 rounded bg-rose-600 text-white animate-pulse">
            ACTIVE
          </span>
        )}
      </div>

      {/* Dispatch Form */}
      <div className="grid grid-cols-2 gap-2">
        <input
          value={ambulanceId}
          onChange={(e) => setAmbulanceId(e.target.value)}
          aria-label="Ambulance ID"
          className="bg-room-950 border border-room-border rounded px-2 py-1.5 text-xs font-mono text-slate-100 focus:outline-none focus:border-rose-500"
        />
        <select
          value={severity}
          onChange={(e) => setSeverity(e.target.value)}
          aria-label="Severity"
          className="bg-room-950 border border-room-border rounded px-2 py-1.5 text-xs text-slate-100 focus:outline-none focus:border-rose-500"
        >
          <option value="CODE_1">Code-1 (Critical)</option>
          <option value="CODE_2">Code-2 (Transfer)</option>
        </select>
      </div>

      <button
        onClick={() => onDispatch({ ambulance_id: ambulanceId, severity })}
        disabled={busy}
        className="w-full flex items-center justify-center gap-2 bg-rose-600 hover:bg-rose-500 disabled:opacity-50 text-white text-xs font-semibold py-2 rounded-md transition shadow"
      >
        <Siren className="w-3.5 h-3.5" />
        Dispatch Verified Ambulance
      </button>

      {/* Active Token / Route States */}
      {lastDispatch && (
        <div className="rounded-md bg-room-950 border border-room-border p-2 text-[10.5px] space-y-1">
          <div className="flex items-center justify-between">
            <span className="text-slate-400">Token Check</span>
            <span className={lastDispatch.accepted ? 'text-emerald-400 font-semibold' : 'text-rose-400 font-semibold'}>
              {lastDispatch.accepted ? 'VERIFIED' : 'REJECTED'} ({lastDispatch.token_label})
            </span>
          </div>
          {ambulance?.eta_sec != null && (
            <div className="flex items-center justify-between font-mono text-slate-200">
              <span>Live ETA / T_flush</span>
              <span>
                {Number(ambulance.eta_sec).toFixed(0)}s / {Number(ambulance.t_flush_sec || 0).toFixed(0)}s
              </span>
            </div>
          )}
        </div>
      )}

      {/* J1..J4 EVP State Strip */}
      <div className="grid grid-cols-4 gap-1">
        {junctions.map((j) => (
          <div
            key={j.id}
            className={`text-center rounded border px-1 py-1 text-[9px] font-bold ${
              STATE_BADGE[j.evp_state] || STATE_BADGE.NORMAL
            }`}
          >
            <div>{j.id}</div>
            <div className="text-[7.5px] font-normal truncate">{j.evp_state.replace('_', ' ')}</div>
          </div>
        ))}
      </div>

      {/* Audit Hash Chain Verification */}
      <div className="pt-2 border-t border-room-border space-y-2">
        <div className="flex items-center gap-2">
          <button
            onClick={onVerifyAudit}
            disabled={busy}
            className="flex-1 flex items-center justify-center gap-1.5 bg-room-950 hover:bg-room-800 border border-emerald-500/40 text-emerald-300 text-[11px] font-semibold py-1.5 rounded-md transition"
          >
            <ShieldCheck className="w-3.5 h-3.5" />
            Verify SHA-256 Chain
          </button>
          <button
            onClick={() => setShowLogs((s) => !s)}
            className="p-1.5 rounded-md bg-room-950 border border-room-border text-slate-300 hover:text-white"
            title="Toggle Audit Log Entries"
          >
            {showLogs ? <ChevronUp className="w-3.5 h-3.5" /> : <ChevronDown className="w-3.5 h-3.5" />}
          </button>
        </div>

        {auditResult && (
          <div
            className={`flex items-center justify-between text-[10.5px] px-2.5 py-1.5 rounded border ${
              auditResult.valid
                ? 'bg-emerald-500/10 border-emerald-500/35 text-emerald-300'
                : 'bg-rose-500/10 border-rose-500/35 text-rose-300'
            }`}
          >
            <span className="flex items-center gap-1.5 font-bold">
              {auditResult.valid ? (
                <CheckCircle2 className="w-3.5 h-3.5" />
              ) : (
                <XCircle className="w-3.5 h-3.5" />
              )}
              {auditResult.valid ? 'CHAIN VALID' : 'CHAIN BROKEN'}
            </span>
            <span className="font-mono text-[10px]">{auditResult.checked} entries</span>
          </div>
        )}

        {showLogs && auditResult?.logs?.length > 0 && (
          <div className="max-h-36 overflow-y-auto space-y-1 bg-room-950 border border-room-border rounded p-1.5 text-[9.5px] font-mono">
            {auditResult.logs.slice(0, 12).map((entry) => (
              <div key={entry.seq ?? entry.entry_hash} className="border-b border-room-border/60 pb-1 last:border-0">
                <div className="flex justify-between text-emerald-300">
                  <span>#{entry.seq} {entry.event_type}</span>
                  <span className="text-slate-500">{String(entry.entry_hash || '').slice(0, 10)}&hellip;</span>
                </div>
              </div>
            ))}
          </div>
        )}
      </div>
    </div>
  );
}
