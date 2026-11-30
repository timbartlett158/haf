'use client';

import React, { useMemo, useState } from 'react';
import { Search, Copy, Check, Play, AlertTriangle, Terminal } from 'lucide-react';
import { COMMAND_CATALOG } from '@/lib/command-catalog';
import { CommandReferenceEntry } from '@/lib/types';

interface CommandCatalogWorkspaceProps {
  onRunCommand: (cmd: string) => void;
  onDiagnoseErrorExample: (errorText: string) => void;
}

export default function CommandCatalogWorkspace({
  onRunCommand,
  onDiagnoseErrorExample,
}: CommandCatalogWorkspaceProps) {
  const [toolFilter, setToolFilter] = useState<'ALL' | CommandReferenceEntry['tool']>('ALL');
  const [search, setSearch] = useState('');
  const [copiedId, setCopiedId] = useState<string | null>(null);

  const filtered = useMemo(() => {
    const q = search.trim().toLowerCase();
    return COMMAND_CATALOG.filter((entry) => {
      if (toolFilter !== 'ALL' && entry.tool !== toolFilter) return false;
      if (!q) return true;
      return (
        entry.command.toLowerCase().includes(q) ||
        entry.summary.toLowerCase().includes(q) ||
        entry.flags.some((f) => f.flag.toLowerCase().includes(q)) ||
        entry.commonErrors.some((e) => e.toLowerCase().includes(q))
      );
    });
  }, [toolFilter, search]);

  const handleCopy = async (id: string, text: string) => {
    await navigator.clipboard.writeText(text);
    setCopiedId(id);
    setTimeout(() => setCopiedId(null), 1600);
  };

  return (
    <div className="space-y-6">
      {/* Filter Header */}
      <div className="rounded-lg border border-slate-200 bg-white p-4 dark:border-slate-800 dark:bg-[#111827]">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex flex-wrap items-center gap-1 rounded-md bg-slate-100 p-0.5 dark:bg-[#0B0F17]">
            {(['ALL', 'heimdall', 'fastboot', 'adb', 'mkbootimg', 'udev'] as const).map((t) => (
              <button
                key={t}
                onClick={() => setToolFilter(t)}
                className={`rounded px-3 py-1 font-mono-tabular text-xs font-medium transition-colors ${
                  toolFilter === t
                    ? 'bg-white text-slate-900 shadow-xs dark:bg-[#1A2234] dark:text-slate-100'
                    : 'text-slate-600 hover:text-slate-900 dark:text-slate-400 dark:hover:text-slate-200'
                }`}
              >
                {t === 'ALL' ? 'All Tools' : t}
              </button>
            ))}
          </div>

          <div className="relative w-full sm:w-72">
            <Search className="pointer-events-none absolute top-2 left-3 h-3.5 w-3.5 text-slate-400" />
            <input
              type="text"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="Search flags, errors, commands..."
              className="w-full rounded-md border border-slate-200 bg-slate-50 py-1.5 pr-3 pl-9 text-xs text-slate-900 focus:border-sky-500 focus:outline-none dark:border-slate-700 dark:bg-[#0B0F17] dark:text-slate-100"
            />
          </div>
        </div>
      </div>

      {/* Command Cards */}
      <div className="space-y-4">
        {filtered.map((entry) => (
          <div
            key={entry.id}
            className="rounded-lg border border-slate-200 bg-white p-5 dark:border-slate-800 dark:bg-[#111827]"
          >
            <div className="flex flex-wrap items-start justify-between gap-4">
              <div className="space-y-1">
                <div className="flex items-center gap-2 text-xs">
                  <Terminal className="h-3.5 w-3.5 text-slate-400" />
                  <span className="font-mono-tabular font-semibold text-slate-900 dark:text-slate-100">
                    {entry.tool}
                  </span>
                  <span className="text-slate-400">·</span>
                  <span
                    className={`font-mono-tabular font-semibold ${
                      entry.risk === 'DESTRUCTIVE'
                        ? 'text-red-600 dark:text-red-400'
                        : entry.risk === 'ELEVATED'
                          ? 'text-amber-600 dark:text-amber-400'
                          : 'text-emerald-600 dark:text-emerald-400'
                    }`}
                  >
                    {entry.risk}
                  </span>
                  <span className="text-slate-400">·</span>
                  <span className="font-mono-tabular text-slate-500 dark:text-slate-400">
                    Modes: {entry.protocolModes.join(', ')}
                  </span>
                </div>
                <p className="text-xs leading-relaxed text-slate-600 dark:text-slate-400">
                  {entry.summary}
                </p>
              </div>

              <div className="flex items-center gap-1.5">
                <button
                  onClick={() => handleCopy(entry.id, entry.command)}
                  className="inline-flex items-center gap-1 rounded border border-slate-200 px-2.5 py-1 text-xs font-medium text-slate-700 hover:bg-slate-50 dark:border-slate-700 dark:text-slate-300 dark:hover:bg-slate-800"
                >
                  {copiedId === entry.id ? (
                    <Check className="h-3.5 w-3.5 text-emerald-500" />
                  ) : (
                    <Copy className="h-3.5 w-3.5" />
                  )}
                  Copy
                </button>
                <button
                  onClick={() => onRunCommand(entry.command)}
                  className="inline-flex items-center gap-1 rounded bg-sky-600 px-2.5 py-1 text-xs font-semibold text-white hover:bg-sky-700 dark:bg-sky-500 dark:text-slate-950"
                >
                  <Play className="h-3.5 w-3.5" />
                  Run
                </button>
              </div>
            </div>

            <pre className="mt-3 overflow-x-auto rounded border border-slate-200 bg-slate-50 p-3 font-mono-tabular text-xs text-slate-900 dark:border-slate-800 dark:bg-[#0B0F17] dark:text-slate-100">
              {entry.command}
            </pre>

            <div className="mt-4 grid grid-cols-1 gap-4 border-t border-slate-200 pt-4 md:grid-cols-2 dark:border-slate-800">
              <div>
                <h4 className="text-xs font-semibold text-slate-800 dark:text-slate-200">
                  Critical Flags
                </h4>
                <ul className="mt-2 space-y-2 text-xs">
                  {entry.flags.map((f) => (
                    <li key={f.flag}>
                      <code className="font-mono-tabular font-semibold text-sky-700 dark:text-sky-400">
                        {f.flag}
                      </code>
                      <p className="mt-0.5 text-[11px] text-slate-600 dark:text-slate-400">
                        {f.description}
                      </p>
                      {f.caution && (
                        <p className="mt-0.5 flex items-center gap-1 text-[11px] text-amber-700 dark:text-amber-400">
                          <AlertTriangle className="h-3 w-3 shrink-0" />
                          {f.caution}
                        </p>
                      )}
                    </li>
                  ))}
                </ul>
              </div>

              <div>
                <h4 className="text-xs font-semibold text-slate-800 dark:text-slate-200">
                  Known Failure Signatures (Click to Diagnose)
                </h4>
                <ul className="mt-2 space-y-1.5 text-xs">
                  {entry.commonErrors.map((errText) => (
                    <li key={errText}>
                      <button
                        onClick={() => onDiagnoseErrorExample(errText)}
                        className="w-full rounded border border-slate-200 bg-slate-50/70 p-2 text-left font-mono-tabular text-[11px] text-slate-700 transition-colors hover:border-sky-400 hover:bg-sky-50/50 dark:border-slate-800 dark:bg-[#0B0F17] dark:text-slate-300 dark:hover:border-sky-500"
                      >
                        {errText}
                      </button>
                    </li>
                  ))}
                </ul>
              </div>
            </div>
          </div>
        ))}
      </div>
    </div>
  );
}
