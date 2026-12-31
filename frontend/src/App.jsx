import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Box, Map } from 'lucide-react';
import TopControlBar from './components/TopControlBar';
import CorridorMap from './components/CorridorMap';
import Junction3DView from './components/Junction3DView';
import SignalPhaseStrip from './components/SignalPhaseStrip';
import KpiComparisonPanel from './components/KpiComparisonPanel';
import FaultControls from './components/FaultControls';
import EvpBonusDrawer from './components/EvpBonusDrawer';
import {
  FALLBACK_BENCHMARK_SUMMARY,
  FALLBACK_INITIAL_TICK,
} from './data/fallbackFixtures';
import {
  connectTelemetryWs,
  dispatchAmbulance,
  getBenchmarks,
  getSimStatus,
  startSim,
  stopSim,
  updateFaults,
  verifyAudit,
} from './services/api';

export default function App() {
  const [wsConnected, setWsConnected] = useState(false);
  const [simStatus, setSimStatus] = useState({ running: false, backend: 'standby' });
  const [tick, setTick] = useState(FALLBACK_INITIAL_TICK);
  const [history, setHistory] = useState([
    {
      time: FALLBACK_INITIAL_TICK.sim_time,
      pravahWait: FALLBACK_INITIAL_TICK.kpis.avg_wait_sec,
      baselineWait: FALLBACK_INITIAL_TICK.baseline_kpis.avg_wait_sec,
    },
  ]);

  const [mode, setMode] = useState('pravah');
  const [scenario, setScenario] = useState('peak');
  const [speed, setSpeed] = useState(1);
  const [activeView, setActiveView] = useState('3d');
  const [selectedJunctionId, setSelectedJunctionId] = useState('J2');

  const [benchmarks, setBenchmarks] = useState(FALLBACK_BENCHMARK_SUMMARY);
  const [benchmarkSource, setBenchmarkSource] = useState('local_fallback');
  const [lastDispatch, setLastDispatch] = useState(null);
  const [dispatchSeq, setDispatchSeq] = useState(0);
  const [live3d, setLive3d] = useState(null);
  const [liveSessions, setLiveSessions] = useState({});
  const [auditResult, setAuditResult] = useState(null);
  const lastHistoryTimeRef = useRef(-1);
  const activeViewRef = useRef(activeView);
  activeViewRef.current = activeView;
  const [busy, setBusy] = useState(false);
  const [bannerMsg, setBannerMsg] = useState(null);

  const showNotice = useCallback((text, kind = 'info') => {
    setBannerMsg({ text, kind });
    setTimeout(() => setBannerMsg(null), 4000);
  }, []);

  useEffect(() => {
    lastHistoryTimeRef.current = -1;
    setHistory([]);
  }, [mode, scenario]);

  const handleLiveTelemetry = useCallback((snap) => {
    setLive3d(snap);
    if (snap.scenario && snap.mode && snap.kpis) {
      setLiveSessions((prev) => ({
        ...prev,
        [snap.scenario]: {
          ...(prev[snap.scenario] || {}),
          [snap.mode]: snap.kpis,
        },
      }));
    }
    const t = snap.simTime ?? 0;
    if (lastHistoryTimeRef.current < 0 || Math.abs(t - lastHistoryTimeRef.current) >= 1) {
      lastHistoryTimeRef.current = t;
      setHistory((prev) => {
        const next = [
          ...prev,
          {
            time: t,
            pravahWait: Number(snap.kpis?.avg_wait_sec ?? 0),
            baselineWait: Number(snap.baseline_kpis?.avg_wait_sec ?? snap.kpis?.avg_wait_sec ?? 0),
          },
        ];
        return next.slice(-45);
      });
    }
  }, []);

  const effectiveTick = useMemo(() => {
    if (!live3d) return tick;
    const baseJuncById = Object.fromEntries((tick?.junctions || []).map((j) => [j.id, j]));
    const mergedJunctions = (live3d.junctions || []).map((lj) => {
      const bj = baseJuncById[lj.id] || {};
      return {
        ...bj,
        ...lj,
        sensor_health: bj.sensor_health || 'HEALTHY',
        exit_occ: bj.exit_occ ?? 0.25,
      };
    });
    return {
      ...tick,
      sim_time: live3d.simTime,
      junctions: mergedJunctions.length > 0 ? mergedJunctions : tick?.junctions || [],
      ambulance: {
        ...(tick?.ambulance || {}),
        ...live3d.ambulance,
        id: tick?.ambulance?.id || 'AMB-108-01',
      },
      kpis: live3d.kpis || tick?.kpis,
      baseline_kpis: live3d.baseline_kpis || tick?.baseline_kpis,
    };
  }, [tick, live3d]);

  const refreshStatus = useCallback(async () => {
    try {
      const s = await getSimStatus();
      setSimStatus(s);
    } catch {
      // Backend offline — remain in local fixture mode
    }
  }, []);

  // Load initial benchmarks & status
  useEffect(() => {
    refreshStatus();
    getBenchmarks('all')
      .then((res) => {
        if (Array.isArray(res?.summary) && res.summary.length > 0) {
          setBenchmarks(res.summary);
          setBenchmarkSource(res.source || 'final_results.json');
        }
      })
      .catch(() => {
        setBenchmarkSource('local_fallback');
      });
  }, [refreshStatus]);

  // Connect 1 Hz telemetry WebSocket
  useEffect(() => {
    const disconnect = connectTelemetryWs({
      onConnectionChange: (ok) => {
        setWsConnected(ok);
        if (ok) refreshStatus();
      },
      onTick: (data) => {
        setTick(data);
        if (activeViewRef.current !== '3d') {
          setHistory((prev) => {
            const t = data.sim_time ?? 0;
            if (prev.length > 0 && prev[prev.length - 1].time === t) return prev;
            const next = [
              ...prev,
              {
                time: t,
                pravahWait: Number(data.kpis?.avg_wait_sec ?? 0),
                baselineWait: Number(data.baseline_kpis?.avg_wait_sec ?? data.kpis?.avg_wait_sec ?? 0),
              },
            ];
            return next.slice(-45);
          });
        }
      },
    });
    return disconnect;
  }, [refreshStatus]);

  const handleStart = async () => {
    setBusy(true);
    try {
      const res = await startSim({ mode, scenario, seed: 42, speed_multiplier: speed });
      setSimStatus({ ...res, running: true });
      setHistory([]);
      showNotice(`Started ${res.mode} (${res.scenario}, ${res.speed_multiplier}x) via ${res.backend}`, 'ok');
    } catch (err) {
      showNotice(`Start failed: ${err.message}`, 'err');
    } finally {
      setBusy(false);
    }
  };

  const handleStop = async () => {
    if (!simStatus?.run_id) return;
    setBusy(true);
    try {
      await stopSim(simStatus.run_id);
      setSimStatus((prev) => ({ ...prev, running: false }));
      showNotice('Simulation stopped & summary saved to SQLite.', 'ok');
    } catch (err) {
      showNotice(`Stop failed: ${err.message}`, 'err');
    } finally {
      setBusy(false);
    }
  };

  const handleUpdateFaults = async (payload) => {
    setBusy(true);
    try {
      const res = await updateFaults(payload);
      setTick((prev) => ({ ...prev, faults: res }));
      showNotice('Fault configuration updated live.', 'ok');
    } catch (err) {
      // Also reflect locally in fixture mode for UI inspection
      setTick((prev) => ({ ...prev, faults: payload }));
      showNotice(`API offline (${err.message}) — previewed locally.`, 'warn');
    } finally {
      setBusy(false);
    }
  };

  const handleDispatch = async (payload) => {
    setBusy(true);
    try {
      const res = await dispatchAmbulance(payload);
      setLastDispatch(res);
      if (res.accepted) setDispatchSeq((n) => n + 1);
      showNotice(
        res.accepted
          ? `Dispatched ${res.ambulance_id} (${res.severity}) — token verified!`
          : `Dispatch rejected: ${res.verification_reason}`,
        res.accepted ? 'ok' : 'err'
      );
      const audit = await verifyAudit().catch(() => null);
      if (audit) setAuditResult(audit);
    } catch (err) {
      showNotice(`Dispatch failed: ${err.message}`, 'err');
    } finally {
      setBusy(false);
    }
  };

  const handleVerifyAudit = async () => {
    setBusy(true);
    try {
      const res = await verifyAudit();
      setAuditResult(res);
      showNotice(res.valid ? `Audit chain VALID (${res.checked} entries)` : 'Audit chain BROKEN!', res.valid ? 'ok' : 'err');
    } catch (err) {
      showNotice(`Audit verify failed: ${err.message}`, 'err');
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="min-h-screen flex flex-col bg-room-950 text-slate-100">
      <TopControlBar
        wsConnected={wsConnected}
        simStatus={simStatus}
        tick={effectiveTick}
        mode={mode}
        setMode={setMode}
        scenario={scenario}
        setScenario={setScenario}
        speed={speed}
        setSpeed={setSpeed}
        onStart={handleStart}
        onStop={handleStop}
        busy={busy}
      />

      {bannerMsg && (
        <div
          className={`text-xs font-medium px-4 py-1.5 text-center border-b ${
            bannerMsg.kind === 'ok'
              ? 'bg-emerald-500/15 border-emerald-500/30 text-emerald-200'
              : bannerMsg.kind === 'warn'
              ? 'bg-amber-500/15 border-amber-500/30 text-amber-200'
              : 'bg-rose-500/15 border-rose-500/30 text-rose-200'
          }`}
        >
          {bannerMsg.text}
        </div>
      )}

      <main className="flex-1 max-w-[1600px] w-full mx-auto p-3.5 grid grid-cols-1 xl:grid-cols-12 gap-3.5">
        {/* Left Main Area (3D/2D Switcher + Map/Twin + 4 Junctions + A/B KPIs) */}
        <section className="xl:col-span-8 flex flex-col gap-3.5">
          <div className="flex items-center justify-between gap-2">
            <div className="inline-flex rounded-lg bg-room-900 border border-room-border p-1 text-xs shadow">
              <button
                type="button"
                onClick={() => setActiveView('3d')}
                className={`flex items-center gap-1.5 px-3 py-1.5 rounded-md font-semibold transition ${
                  activeView === '3d'
                    ? 'bg-emerald-600 text-white shadow'
                    : 'text-slate-400 hover:text-slate-200'
                }`}
              >
                <Box className="w-3.5 h-3.5" />
                3D Live Junction (Three.js)
              </button>
              <button
                type="button"
                onClick={() => setActiveView('2d')}
                className={`flex items-center gap-1.5 px-3 py-1.5 rounded-md font-semibold transition ${
                  activeView === '2d'
                    ? 'bg-emerald-600 text-white shadow'
                    : 'text-slate-400 hover:text-slate-200'
                }`}
              >
                <Map className="w-3.5 h-3.5" />
                2D Corridor Map (Leaflet)
              </button>
            </div>
            <span className="hidden sm:inline text-[10.5px] text-slate-400">
              Click any junction card below to focus in 3D
            </span>
          </div>

          {activeView === '3d' ? (
            <Junction3DView
              tick={tick}
              simRunning={Boolean(simStatus?.running)}
              selectedJunctionId={selectedJunctionId}
              onSelectJunction={setSelectedJunctionId}
              dispatchSeq={dispatchSeq}
              mode={mode}
              scenario={scenario}
              speed={speed}
              onLiveTelemetry={handleLiveTelemetry}
            />
          ) : (
            <CorridorMap tick={effectiveTick} />
          )}

          <SignalPhaseStrip
            junctions={effectiveTick?.junctions || []}
            selectedJunctionId={selectedJunctionId}
            onSelectJunction={(jid) => {
              setSelectedJunctionId(jid);
              setActiveView('3d');
            }}
          />
          <KpiComparisonPanel
            tick={effectiveTick}
            history={history}
            benchmarks={benchmarks}
            benchmarkSource={benchmarkSource}
            mode={mode}
            scenario={scenario}
            liveSessions={liveSessions}
          />
        </section>

        {/* Right Controls Area (Fault Injector + Secondary Lite EVP & Audit) */}
        <aside className="xl:col-span-4 flex flex-col gap-3.5">
          <FaultControls
            faults={effectiveTick?.faults}
            onUpdateFaults={handleUpdateFaults}
            busy={busy}
          />
          <EvpBonusDrawer
            tick={effectiveTick}
            lastDispatch={lastDispatch}
            auditResult={auditResult}
            onDispatch={handleDispatch}
            onVerifyAudit={handleVerifyAudit}
            busy={busy}
            mode={mode}
          />
          <div className="rounded-xl border border-room-border bg-room-900/70 p-3 text-[10.5px] text-slate-400 space-y-1">
            <div className="font-semibold text-slate-200">Engineering Guardrails Active</div>
            <div>&bull; PCU weights: IRC:106-1990 (&ge;10% urban share)</div>
            <div>&bull; Safety bounds: g_min 10s &bull; g_max 60s &bull; Y/AR 3/2s</div>
            <div>&bull; Ped trigger: 70s &bull; Hard cap: 90s</div>
            <div>&bull; Exit block: stopped-queue jam &ge; 65% (&ge; 35 m)</div>
            <div>&bull; Controller reads virtual E1/E2 detectors only</div>
          </div>
        </aside>
      </main>
    </div>
  );
}
