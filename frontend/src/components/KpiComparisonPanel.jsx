import React, { useEffect, useMemo, useState } from 'react';
import {
  Bar,
  BarChart,
  CartesianGrid,
  Legend,
  Line,
  LineChart,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from 'recharts';
import { BarChart3, TrendingDown } from 'lucide-react';

function deltaPct(curr, base) {
  const b = Number(base);
  const c = Number(curr);
  if (!Number.isFinite(b) || b <= 0 || !Number.isFinite(c)) return null;
  return ((c - b) / b) * 100;
}

function MetricCard({ label, value, unit, baselineVal, lowerIsBetter = true }) {
  const delta = deltaPct(value, baselineVal);
  const isGood =
    delta == null ? null : lowerIsBetter ? delta <= 0 : delta >= 0;

  return (
    <div className="rounded-lg border border-room-border bg-room-950 p-2.5">
      <div className="text-[10px] text-slate-400 uppercase tracking-wide mb-1">{label}</div>
      <div className="flex items-baseline justify-between gap-2">
        <div className="text-lg font-bold font-mono text-white">
          {Number(value || 0).toFixed(label.includes('Throughput') ? 0 : 1)}
          <span className="text-[10px] font-sans font-normal text-slate-400 ml-1">{unit}</span>
        </div>
        {delta != null && (
          <span
            className={`text-[10px] font-mono font-semibold px-1.5 py-0.5 rounded ${
              isGood
                ? 'bg-emerald-500/15 text-emerald-300'
                : 'bg-rose-500/15 text-rose-300'
            }`}
          >
            {delta > 0 ? '+' : ''}
            {delta.toFixed(1)}%
          </span>
        )}
      </div>
      <div className="text-[10px] text-slate-500 mt-0.5 font-mono">
        Webster: {Number(baselineVal || 0).toFixed(label.includes('Throughput') ? 0 : 1)} {unit}
      </div>
    </div>
  );
}

const CONTROLLER_LABEL = {
  webster_fixed: 'Webster Fixed',
  pravah: 'Pravah (Full)',
  pravah_no_wave: 'Pravah (No GW)',
};

export default function KpiComparisonPanel({
  tick,
  history = [],
  benchmarks = [],
  benchmarkSource = 'final_results.json',
  mode = 'pravah',
  scenario = 'peak',
  liveSessions = {},
}) {
  const [activeTab, setActiveTab] = useState('live');
  const [benchScenario, setBenchScenario] = useState(scenario);

  useEffect(() => {
    setBenchScenario(scenario);
  }, [scenario]);

  const kpis = tick?.kpis || {};
  const baseKpis = tick?.baseline_kpis || kpis;

  const filteredBench = useMemo(
    () => benchmarks.filter((r) => r.scenario === benchScenario),
    [benchmarks, benchScenario]
  );

  const displayBenchRows = useMemo(() => {
    const sessionForScenario = liveSessions[benchScenario] || {};
    const overlaid = filteredBench.map((row) => {
      const liveOverride =
        row.controller === 'webster_fixed'
          ? sessionForScenario.fixed
          : row.controller === 'pravah'
          ? sessionForScenario.pravah
          : null;
      if (!liveOverride) return { ...row, isLiveData: false };
      return {
        ...row,
        isLiveData: true,
        mean: {
          ...(row.mean || {}),
          avg_waiting_time_sec: Number(liveOverride.avg_wait_sec ?? row.mean?.avg_waiting_time_sec ?? 0),
          mean_queue_length_veh: Number(liveOverride.mean_queue_veh ?? row.mean?.mean_queue_length_veh ?? 0),
          max_pedestrian_delay_sec: Number(liveOverride.max_ped_delay_sec ?? row.mean?.max_pedestrian_delay_sec ?? 0),
          throughput_veh_per_hr: Number(liveOverride.throughput_vph ?? row.mean?.throughput_veh_per_hr ?? 0),
        },
      };
    });
    const websterRow = overlaid.find((r) => r.controller === 'webster_fixed');
    const websterWait = Number(websterRow?.mean?.avg_waiting_time_sec ?? 0);
    return overlaid.map((row) => {
      if (row.controller === 'webster_fixed' || websterWait <= 0) return row;
      const w = Number(row.mean?.avg_waiting_time_sec ?? 0);
      return {
        ...row,
        change_vs_webster_pct: {
          ...(row.change_vs_webster_pct || {}),
          avg_waiting_time_sec: Number((((w - websterWait) / websterWait) * 100).toFixed(1)),
        },
      };
    });
  }, [filteredBench, liveSessions, benchScenario]);

  const chartData = useMemo(() => {
    const metrics = [
      { key: 'avg_waiting_time_sec', name: 'Avg Wait (s)' },
      { key: 'mean_queue_length_veh', name: 'Mean Queue (veh)' },
      { key: 'max_pedestrian_delay_sec', name: 'Max Ped Delay (s)' },
    ];
    return metrics.map((mt) => {
      const entry = { metric: mt.name };
      displayBenchRows.forEach((row) => {
        entry[CONTROLLER_LABEL[row.controller] || row.controller] = Number(
          row.mean?.[mt.key] ?? 0
        );
      });
      return entry;
    });
  }, [displayBenchRows]);

  return (
    <div className="rounded-xl border border-room-border bg-room-900 shadow-lg overflow-hidden">
      {/* Tabs Header */}
      <div className="flex flex-wrap items-center justify-between gap-2 px-3.5 py-2 border-b border-room-border bg-room-850/90">
        <div className="flex items-center gap-2">
          <BarChart3 className="w-4 h-4 text-emerald-400" />
          <h2 className="text-xs font-bold uppercase tracking-wider text-slate-200">
            Fair A/B Evaluation &mdash; Fixed vs. Pravah
          </h2>
        </div>

        <div className="flex rounded-md bg-room-950 border border-room-border p-0.5 text-[11px]">
          <button
            onClick={() => setActiveTab('live')}
            className={`px-2.5 py-1 rounded font-medium transition ${
              activeTab === 'live'
                ? 'bg-emerald-600 text-white'
                : 'text-slate-400 hover:text-slate-200'
            }`}
          >
            Live Same-Time A/B
          </button>
          <button
            onClick={() => setActiveTab('bench')}
            className={`px-2.5 py-1 rounded font-medium transition ${
              activeTab === 'bench'
                ? 'bg-emerald-600 text-white'
                : 'text-slate-400 hover:text-slate-200'
            }`}
          >
            Benchmarks
          </button>
        </div>
      </div>

      {activeTab === 'live' ? (
        <div className="p-3.5 space-y-3">
          <div className="grid grid-cols-2 md:grid-cols-4 gap-2.5">
            <MetricCard
              label="Avg Waiting Time"
              value={kpis.avg_wait_sec}
              baselineVal={baseKpis.avg_wait_sec}
              unit="s/veh"
              lowerIsBetter
            />
            <MetricCard
              label="Mean Queue Length"
              value={kpis.mean_queue_veh}
              baselineVal={baseKpis.mean_queue_veh}
              unit="veh"
              lowerIsBetter
            />
            <MetricCard
              label="Max Ped Delay"
              value={kpis.max_ped_delay_sec}
              baselineVal={baseKpis.max_ped_delay_sec}
              unit="s"
              lowerIsBetter
            />
            <MetricCard
              label="Throughput"
              value={kpis.throughput_vph}
              baselineVal={baseKpis.throughput_vph}
              unit="vph"
              lowerIsBetter={false}
            />
          </div>

          <div className="rounded-lg border border-room-border bg-room-950 p-2.5">
            <div className="flex items-center justify-between mb-1.5">
              <span className="text-[10px] font-semibold uppercase tracking-wider text-slate-400 flex items-center gap-1">
                <TrendingDown className="w-3 h-3 text-emerald-400" />
                Live Waiting Time Trend &mdash;{' '}
                <span className={mode === 'fixed' ? 'text-blue-400' : 'text-emerald-400'}>
                  {mode === 'fixed' ? 'Webster Fixed' : 'Pravah Adaptive'}
                </span>
              </span>
              <span className="text-[10px] text-slate-500 font-mono">
                {history.length} ticks
              </span>
            </div>
            <div className="h-[155px] w-full">
              <ResponsiveContainer width="100%" height="100%">
                <LineChart data={history} margin={{ top: 5, right: 12, left: -12, bottom: 0 }}>
                  <CartesianGrid stroke="#1e293b" strokeDasharray="3 3" />
                  <XAxis dataKey="time" stroke="#64748b" tick={{ fontSize: 10 }} />
                  <YAxis stroke="#64748b" tick={{ fontSize: 10 }} />
                  <Tooltip
                    contentStyle={{
                      backgroundColor: '#0f172a',
                      borderColor: '#334155',
                      fontSize: 11,
                      color: '#f1f5f9',
                    }}
                  />
                  <Legend wrapperStyle={{ fontSize: 10 }} />
                  <Line
                    type="monotone"
                    dataKey="pravahWait"
                    name={mode === 'fixed' ? 'Active (Webster Fixed)' : 'Pravah Wait (s)'}
                    stroke={mode === 'fixed' ? '#60a5fa' : '#10b981'}
                    strokeWidth={2}
                    dot={false}
                    isAnimationActive={false}
                  />
                  <Line
                    type="monotone"
                    dataKey="baselineWait"
                    name="Webster Wait (s)"
                    stroke="#60a5fa"
                    strokeWidth={2}
                    strokeDasharray="4 3"
                    dot={false}
                    isAnimationActive={false}
                  />
                </LineChart>
              </ResponsiveContainer>
            </div>
          </div>
        </div>
      ) : (
        <div className="p-3.5 space-y-3">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex gap-1.5">
              {['peak', 'offpeak', 'event'].map((sc) => (
                <button
                  key={sc}
                  onClick={() => setBenchScenario(sc)}
                  className={`px-2.5 py-1 rounded text-[11px] font-semibold uppercase tracking-wide border transition ${
                    benchScenario === sc
                      ? 'bg-emerald-600/20 text-emerald-300 border-emerald-500/50'
                      : 'bg-room-950 text-slate-400 border-room-border hover:text-slate-200'
                  }`}
                >
                  {sc}
                </button>
              ))}
            </div>
            <span className="text-[10px] font-mono text-slate-400">
              Source: <span className="text-emerald-400">live 3D sim</span> (updates real-time)
            </span>
          </div>

          <div className="h-[165px] w-full rounded-lg border border-room-border bg-room-950 p-2">
            <ResponsiveContainer width="100%" height="100%">
              <BarChart data={chartData} margin={{ top: 5, right: 12, left: -10, bottom: 0 }}>
                <CartesianGrid stroke="#1e293b" strokeDasharray="3 3" />
                <XAxis dataKey="metric" stroke="#64748b" tick={{ fontSize: 10 }} />
                <YAxis stroke="#64748b" tick={{ fontSize: 10 }} />
                <Tooltip
                  cursor={{ fill: 'rgba(148, 163, 184, 0.1)' }}
                  contentStyle={{
                    backgroundColor: '#0f172a',
                    borderColor: '#334155',
                    fontSize: 11,
                    color: '#f1f5f9',
                  }}
                />
                <Legend wrapperStyle={{ fontSize: 10 }} />
                <Bar dataKey="Webster Fixed" fill="#60a5fa" radius={[3, 3, 0, 0]} isAnimationActive={false} />
                <Bar dataKey="Pravah (Full)" fill="#10b981" radius={[3, 3, 0, 0]} isAnimationActive={false} />
                <Bar dataKey="Pravah (No GW)" fill="#f59e0b" radius={[3, 3, 0, 0]} isAnimationActive={false} />
              </BarChart>
            </ResponsiveContainer>
          </div>

          <div className="overflow-x-auto rounded-lg border border-room-border">
            <table className="w-full text-[11px] text-left">
              <thead className="bg-room-950 text-slate-400 uppercase text-[10px]">
                <tr>
                  <th className="px-2.5 py-2">Controller</th>
                  <th className="px-2 py-2 text-right">Avg Wait</th>
                  <th className="px-2 py-2 text-right">Queue</th>
                  <th className="px-2 py-2 text-right">Ped Max</th>
                  <th className="px-2 py-2 text-right">Tput (vph)</th>
                  <th className="px-2 py-2 text-right">Tele / NeverIn</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-room-border">
                {displayBenchRows.map((row) => {
                  const m = row.mean || {};
                  const dw = row.change_vs_webster_pct?.avg_waiting_time_sec;
                  const isActiveLive =
                    benchScenario === scenario &&
                    ((row.controller === 'pravah' && mode === 'pravah') ||
                      (row.controller === 'webster_fixed' && mode === 'fixed'));
                  return (
                    <tr key={`${row.scenario}-${row.controller}`} className="bg-room-900 hover:bg-room-850">
                      <td className="px-2.5 py-1.5 font-medium text-slate-100">
                        <span className="inline-flex items-center gap-1.5">
                          {CONTROLLER_LABEL[row.controller] || row.controller}
                          {isActiveLive && (
                            <span className="text-[8.5px] font-bold px-1 py-0.5 rounded bg-emerald-500/20 text-emerald-300 border border-emerald-500/40 animate-pulse">
                              LIVE
                            </span>
                          )}
                          {!isActiveLive && row.isLiveData && (
                            <span className="text-[8.5px] font-medium px-1 py-0.5 rounded bg-blue-500/15 text-blue-300 border border-blue-500/30">
                              MEASURED
                            </span>
                          )}
                        </span>
                      </td>
                      <td className="px-2 py-1.5 text-right font-mono">
                        {Number(m.avg_waiting_time_sec ?? 0).toFixed(2)}s
                        {dw != null && (
                          <span className={`ml-1 text-[10px] ${dw <= 0 ? 'text-emerald-400' : 'text-rose-400'}`}>
                            ({dw > 0 ? '+' : ''}{dw}%)
                          </span>
                        )}
                      </td>
                      <td className="px-2 py-1.5 text-right font-mono">
                        {Number(m.mean_queue_length_veh ?? 0).toFixed(2)}
                      </td>
                      <td className="px-2 py-1.5 text-right font-mono">
                        {Number(m.max_pedestrian_delay_sec ?? 0).toFixed(1)}s
                      </td>
                      <td className="px-2 py-1.5 text-right font-mono">
                        {Number(m.throughput_veh_per_hr ?? 0).toFixed(0)}
                      </td>
                      <td className="px-2 py-1.5 text-right font-mono text-slate-400">
                        {Number(m.vehicles_teleported ?? 0).toFixed(1)} / {Number(m.vehicles_never_entered ?? 0).toFixed(0)}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        </div>
      )}
    </div>
  );
}
