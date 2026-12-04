import React, { useMemo, useState } from 'react';
import { Download, Search } from 'lucide-react';
import { buildLogsJson, downloadTextFile } from '../engine/csvExport';
import { ExecutionLogEntry, LogLevel } from '../engine/types';

interface ExecutionLogViewProps {
  logs: ExecutionLogEntry[];
}

export const ExecutionLogView: React.FC<ExecutionLogViewProps> = ({ logs }) => {
  const [levelFilter, setLevelFilter] = useState<'ALL' | LogLevel>('ALL');
  const [query, setQuery] = useState('');

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    return logs.filter((entry) => {
      if (levelFilter !== 'ALL' && entry.level !== levelFilter) return false;
      if (
        q &&
        !entry.symbol.toLowerCase().includes(q) &&
        !entry.message.toLowerCase().includes(q) &&
        !entry.module.toLowerCase().includes(q)
      ) {
        return false;
      }
      return true;
    });
  }, [logs, levelFilter, query]);

  const handleExportJson = () => {
    const json = buildLogsJson(filtered);
    downloadTextFile(
      `marketlab-execution-log-${new Date().toISOString().slice(0, 10)}.json`,
      json,
      'application/json;charset=utf-8'
    );
  };

  const levelColor = (level: LogLevel) => {
    switch (level) {
      case 'ORDER_FILL':
      case 'RISK_PASS':
        return 'text-[#22C55E]';
      case 'RISK_BLOCK':
        return 'text-[#EF4444]';
      case 'SIGNAL':
        return 'text-[#38BDF8]';
      default:
        return 'text-[#94A3B8]';
    }
  };

  return (
    <section
      aria-label="Structured Execution and Audit Log"
      className="bg-[#111827] border border-[#1E293B] rounded-lg"
    >
      <div className="p-4 border-b border-[#1E293B] flex flex-wrap items-center justify-between gap-3">
        <div>
          <h2 className="text-base font-semibold text-white">
            Structured Execution & Audit Log
          </h2>
          <p className="text-xs text-[#94A3B8] mt-0.5">
            Immutable JSON-structured ledger capturing live NSE feed updates, confluence signals, risk gate decisions, and paper fills
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2.5">
          <div className="flex items-center gap-1 p-1 bg-[#0B111A] border border-[#1E293B] rounded-md">
            {(['ALL', 'SIGNAL', 'RISK_PASS', 'RISK_BLOCK', 'ORDER_FILL'] as const).map((lvl) => (
              <button
                key={lvl}
                type="button"
                onClick={() => setLevelFilter(lvl)}
                className={`px-2.5 py-1 text-xs font-medium rounded transition-colors whitespace-nowrap shrink-0 ${
                  levelFilter === lvl
                    ? 'bg-[#2563EB] text-white'
                    : 'text-[#94A3B8] hover:text-white'
                }`}
              >
                {lvl === 'ALL' ? 'All' : lvl.replace('_', ' ')}
              </button>
            ))}
          </div>

          <div className="relative">
            <Search
              aria-hidden="true"
              className="w-3.5 h-3.5 text-[#64748B] absolute left-2.5 top-1/2 -translate-y-1/2"
            />
            <label className="sr-only" htmlFor="log-search-input">
              Search execution logs
            </label>
            <input
              id="log-search-input"
              type="text"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder="Filter logs..."
              className="h-8 pl-8 pr-3 w-40 text-xs bg-[#0B111A] border border-[#1E293B] rounded-md text-white placeholder:text-[#64748B] focus:outline-none focus:border-[#3B82F6]"
            />
          </div>

          <button
            type="button"
            onClick={handleExportJson}
            className="h-8 px-3 text-xs font-medium bg-[#1E293B] hover:bg-[#334155] text-white rounded-md transition-colors flex items-center gap-1.5 whitespace-nowrap shrink-0"
          >
            <Download className="w-3.5 h-3.5" />
            <span>Export JSON</span>
          </button>
        </div>
      </div>

      {filtered.length === 0 ? (
        <div className="p-10 text-center text-xs text-[#94A3B8]">
          No audit log entries match the active filter.
        </div>
      ) : (
        <div className="overflow-x-auto">
          <table className="w-full text-left border-collapse text-xs">
            <thead>
              <tr className="border-b border-[#1E293B] text-[11px] text-[#94A3B8] bg-[#0F172A]/60">
                <th className="py-2.5 px-4">Timestamp (IST)</th>
                <th className="py-2.5 px-3">Event</th>
                <th className="py-2.5 px-3">Module</th>
                <th className="py-2.5 px-3">Symbol</th>
                <th className="py-2.5 px-3">Message</th>
                <th className="py-2.5 px-4">Structured Payload</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-[#1E293B]/70 font-mono tabular-nums">
              {filtered.map((entry) => (
                <tr key={entry.id} className="hover:bg-[#1E293B]/40">
                  <td className="py-2.5 px-4 text-[#94A3B8] whitespace-nowrap">
                    {entry.timestamp}
                  </td>
                  <td className={`py-2.5 px-3 font-semibold whitespace-nowrap ${levelColor(entry.level)}`}>
                    {entry.level}
                  </td>
                  <td className="py-2.5 px-3 text-[#94A3B8] whitespace-nowrap">
                    {entry.module}
                  </td>
                  <td className="py-2.5 px-3 text-white font-semibold whitespace-nowrap">
                    {entry.symbol}
                  </td>
                  <td className="py-2.5 px-3 font-sans text-[#E2E8F0]">{entry.message}</td>
                  <td className="py-2.5 px-4 text-[11px] text-[#94A3B8]">
                    {Object.entries(entry.metadata)
                      .map(([k, v]) => `${k}=${v}`)
                      .join(' · ')}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </section>
  );
};
