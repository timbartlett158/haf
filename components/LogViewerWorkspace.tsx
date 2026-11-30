'use client';

import React, { useMemo, useState } from 'react';
import {
  Search,
  Bookmark,
  Stethoscope,
  Trash2,
  Download,
  Plus,
  RefreshCw,
} from 'lucide-react';
import { DeviceState, LogEntry, LogLevel, LogSource } from '@/lib/types';

interface LogViewerWorkspaceProps {
  device: DeviceState;
  logs: LogEntry[];
  bridgeUrl: string;
  onChangeLogs: React.Dispatch<React.SetStateAction<LogEntry[]>>;
  onDiagnoseLine: (errorLine: string) => void;
  onEmitLog: (
    source: LogSource,
    level: LogLevel,
    line: string
  ) => void;
}

export default function LogViewerWorkspace({
  device,
  logs,
  bridgeUrl,
  onChangeLogs,
  onDiagnoseLine,
  onEmitLog,
}: LogViewerWorkspaceProps) {
  const [sourceFilter, setSourceFilter] = useState<'ALL' | LogSource>('ALL');
  const [levelFilter, setLevelFilter] = useState<'ALL' | LogLevel>('ALL');
  const [onlyBookmarked, setOnlyBookmarked] = useState(false);
  const [searchQuery, setSearchQuery] = useState('');
  const [useRegex, setUseRegex] = useState(false);
  const [rawPaste, setRawPaste] = useState('');
  const [pasteSource, setPasteSource] = useState<LogSource>('dmesg');
  const [pullingBridge, setPullingBridge] = useState(false);

  const filteredLogs = useMemo(() => {
    let regex: RegExp | null = null;
    if (useRegex && searchQuery.trim()) {
      try {
        regex = new RegExp(searchQuery, 'i');
      } catch {
        regex = null;
      }
    }

    return logs.filter((entry) => {
      if (sourceFilter !== 'ALL' && entry.source !== sourceFilter) return false;
      if (levelFilter !== 'ALL' && entry.level !== levelFilter) return false;
      if (onlyBookmarked && !entry.bookmarked) return false;
      if (!searchQuery.trim()) return true;
      if (regex) return regex.test(entry.rawLine);
      return entry.rawLine.toLowerCase().includes(searchQuery.toLowerCase());
    });
  }, [logs, sourceFilter, levelFilter, onlyBookmarked, searchQuery, useRegex]);

  const handleIngestRawPaste = (e: React.FormEvent) => {
    e.preventDefault();
    const lines = rawPaste
      .split(/\r?\n/)
      .map((l) => l.trim())
      .filter(Boolean);
    if (lines.length === 0) return;

    lines.forEach((line) => {
      const lower = line.toLowerCase();
      const level: LogLevel =
        lower.includes('error') || lower.includes('failed') || lower.includes('panic') || lower.includes('libusb')
          ? 'ERR'
          : lower.includes('warn') || lower.includes('retry') || lower.includes('timeout')
            ? 'WARN'
            : lower.includes('usb')
              ? 'USB'
              : 'INFO';
      onEmitLog(pasteSource, level, line);
    });
    setRawPaste('');
  };

  const handlePullBridgeLogs = async (bin: 'dmesg' | 'adb') => {
    if (device.transport !== 'bridge') {
      onEmitLog(
        'bridge',
        'WARN',
        `Bridge offline — switch transport to Linux Bridge to pull live ${bin} output from your host.`
      );
      return;
    }
    setPullingBridge(true);
    try {
      const args = bin === 'dmesg' ? ['-T', '--level=err,warn,info'] : ['logcat', '-d', '-t', '40'];
      const res = await fetch(`${bridgeUrl.replace(/\/$/, '')}/exec`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ bin, args }),
      });
      const data = await res.json();
      const lines = String(data.stdout || data.stderr || '')
        .split(/\r?\n/)
        .filter(Boolean)
        .slice(-30);
      lines.forEach((l) => {
        const isErr = /error|fail|denied|timeout/i.test(l);
        onEmitLog(bin, isErr ? 'ERR' : 'INFO', l);
      });
    } catch (err) {
      onEmitLog(
        'bridge',
        'ERR',
        `Failed to pull ${bin}: ${err instanceof Error ? err.message : 'unknown error'}`
      );
    } finally {
      setPullingBridge(false);
    }
  };

  const handleExportLogs = () => {
    const content = filteredLogs
      .map((l) => `[${l.timestamp}] [${l.source.toUpperCase()}] [${l.level}] ${l.rawLine}`)
      .join('\n');
    const blob = new Blob([content], { type: 'text/plain;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `haf-lab-${device.codename}-logs.txt`;
    a.click();
    URL.revokeObjectURL(url);
  };

  return (
    <div className="space-y-6">
      {/* Filter & Live Pull Bar */}
      <div className="rounded-lg border border-slate-200 bg-white p-4 dark:border-slate-800 dark:bg-[#111827]">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex flex-wrap items-center gap-2">
            {/* Source Filter */}
            <div className="flex items-center gap-1 rounded-md bg-slate-100 p-0.5 dark:bg-[#0B0F17]">
              {(['ALL', 'adb', 'fastboot', 'heimdall', 'dmesg'] as const).map((src) => (
                <button
                  key={src}
                  onClick={() => setSourceFilter(src)}
                  className={`rounded px-2.5 py-1 font-mono-tabular text-xs font-medium transition-colors ${
                    sourceFilter === src
                      ? 'bg-white text-slate-900 shadow-xs dark:bg-[#1A2234] dark:text-slate-100'
                      : 'text-slate-600 hover:text-slate-900 dark:text-slate-400 dark:hover:text-slate-200'
                  }`}
                >
                  {src === 'ALL' ? 'All Sources' : src}
                </button>
              ))}
            </div>

            {/* Level Filter */}
            <select
              value={levelFilter}
              onChange={(e) => setLevelFilter(e.target.value as 'ALL' | LogLevel)}
              aria-label="Filter log severity"
              className="rounded-md border border-slate-200 bg-slate-50 px-2.5 py-1.5 font-mono-tabular text-xs text-slate-800 dark:border-slate-700 dark:bg-[#0B0F17] dark:text-slate-200"
            >
              <option value="ALL">All Levels</option>
              <option value="ERR">ERR only</option>
              <option value="WARN">WARN only</option>
              <option value="USB">USB only</option>
              <option value="INFO">INFO only</option>
            </select>

            <button
              onClick={() => setOnlyBookmarked((v) => !v)}
              className={`inline-flex items-center gap-1.5 rounded-md border px-2.5 py-1.5 text-xs font-medium transition-colors ${
                onlyBookmarked
                  ? 'border-sky-500 bg-sky-50 text-sky-700 dark:bg-sky-950/30 dark:text-sky-300'
                  : 'border-slate-200 text-slate-600 hover:bg-slate-50 dark:border-slate-700 dark:text-slate-400 dark:hover:bg-slate-800'
              }`}
            >
              <Bookmark className="h-3.5 w-3.5" />
              Bookmarked
            </button>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <button
              onClick={() => handlePullBridgeLogs('dmesg')}
              disabled={pullingBridge}
              className="inline-flex items-center gap-1.5 rounded-md border border-slate-200 px-2.5 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50 dark:border-slate-700 dark:text-slate-300 dark:hover:bg-slate-800"
            >
              <RefreshCw className={`h-3.5 w-3.5 ${pullingBridge ? 'animate-spin' : ''}`} />
              Pull dmesg
            </button>
            <button
              onClick={() => handlePullBridgeLogs('adb')}
              disabled={pullingBridge}
              className="inline-flex items-center gap-1.5 rounded-md border border-slate-200 px-2.5 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50 dark:border-slate-700 dark:text-slate-300 dark:hover:bg-slate-800"
            >
              Pull logcat
            </button>
            <button
              onClick={handleExportLogs}
              className="inline-flex items-center gap-1.5 rounded-md border border-slate-200 px-2.5 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50 dark:border-slate-700 dark:text-slate-300 dark:hover:bg-slate-800"
            >
              <Download className="h-3.5 w-3.5" />
              Export
            </button>
            <button
              onClick={() => onChangeLogs([])}
              className="inline-flex items-center gap-1.5 rounded-md border border-slate-200 px-2.5 py-1.5 text-xs font-medium text-slate-600 hover:text-red-600 dark:border-slate-700 dark:text-slate-400 dark:hover:text-red-400"
            >
              <Trash2 className="h-3.5 w-3.5" />
              Clear
            </button>
          </div>
        </div>

        {/* Search Bar */}
        <div className="mt-3 flex items-center gap-3">
          <div className="relative flex-1">
            <Search className="pointer-events-none absolute top-2 left-3 h-3.5 w-3.5 text-slate-400" />
            <input
              type="text"
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              placeholder="Filter transmission traces, USB IDs, or stderr messages..."
              className="w-full rounded-md border border-slate-200 bg-slate-50 py-1.5 pr-3 pl-9 font-mono-tabular text-xs text-slate-900 focus:border-sky-500 focus:outline-none dark:border-slate-700 dark:bg-[#0B0F17] dark:text-slate-100"
            />
          </div>
          <label className="flex cursor-pointer items-center gap-1.5 text-xs text-slate-600 dark:text-slate-400">
            <input
              type="checkbox"
              checked={useRegex}
              onChange={(e) => setUseRegex(e.target.checked)}
              className="rounded border-slate-300 text-sky-600"
            />
            Regex
          </label>
        </div>
      </div>

      {/* Log Stream Table */}
      <div className="rounded-lg border border-slate-200 bg-white dark:border-slate-800 dark:bg-[#111827]">
        <div className="max-h-[420px] divide-y divide-slate-100 overflow-y-auto font-mono-tabular text-xs dark:divide-slate-800/70">
          {filteredLogs.length === 0 ? (
            <div className="py-12 text-center font-sans text-xs text-slate-500 dark:text-slate-400">
              No log entries match the active filters.
            </div>
          ) : (
            filteredLogs.map((entry) => (
              <div
                key={entry.id}
                className={`flex items-start gap-3 px-4 py-2 transition-colors ${
                  entry.level === 'ERR'
                    ? 'bg-red-50/50 dark:bg-red-950/20'
                    : 'hover:bg-slate-50 dark:hover:bg-slate-800/30'
                }`}
              >
                <span className="shrink-0 text-[11px] text-slate-400">{entry.timestamp}</span>
                <span className="w-16 shrink-0 font-semibold text-slate-600 dark:text-slate-400">
                  {entry.source.toUpperCase()}
                </span>
                <span
                  className={`w-11 shrink-0 font-semibold ${
                    entry.level === 'ERR'
                      ? 'text-red-600 dark:text-red-400'
                      : entry.level === 'WARN'
                        ? 'text-amber-600 dark:text-amber-400'
                        : entry.level === 'USB'
                          ? 'text-sky-600 dark:text-sky-400'
                          : 'text-emerald-600 dark:text-emerald-400'
                  }`}
                >
                  {entry.level}
                </span>
                <span className="min-w-0 flex-1 break-all text-slate-900 dark:text-slate-100">
                  {entry.rawLine}
                </span>
                <div className="flex shrink-0 items-center gap-1">
                  <button
                    onClick={() =>
                      onChangeLogs((prev) =>
                        prev.map((l) =>
                          l.id === entry.id ? { ...l, bookmarked: !l.bookmarked } : l
                        )
                      )
                    }
                    className={`rounded p-1 transition-colors ${
                      entry.bookmarked
                        ? 'text-amber-500'
                        : 'text-slate-400 hover:text-slate-700 dark:hover:text-slate-200'
                    }`}
                    title="Toggle bookmark"
                  >
                    <Bookmark className="h-3.5 w-3.5" />
                  </button>
                  <button
                    onClick={() => onDiagnoseLine(entry.rawLine)}
                    className="inline-flex items-center gap-1 rounded px-2 py-0.5 font-sans text-[11px] font-medium text-sky-700 hover:bg-sky-50 dark:text-sky-400 dark:hover:bg-sky-950/50"
                    title="Analyze this log line with Gemini"
                  >
                    <Stethoscope className="h-3 w-3" />
                    Diagnose
                  </button>
                </div>
              </div>
            ))
          )}
        </div>
      </div>

      {/* Paste Stderr / Dmesg Trace for Immediate Diagnosis */}
      <form
        onSubmit={handleIngestRawPaste}
        className="rounded-lg border border-slate-200 bg-white p-4 dark:border-slate-800 dark:bg-[#111827]"
      >
        <div className="flex items-center justify-between gap-2">
          <span className="text-xs font-semibold text-slate-900 dark:text-slate-100">
            Ingest Raw Terminal Stderr / dmesg Trace
          </span>
          <select
            value={pasteSource}
            onChange={(e) => setPasteSource(e.target.value as LogSource)}
            aria-label="Source tag for pasted log"
            className="rounded border border-slate-200 bg-slate-50 px-2 py-1 font-mono-tabular text-xs dark:border-slate-700 dark:bg-[#0B0F17]"
          >
            <option value="dmesg">dmesg</option>
            <option value="heimdall">heimdall</option>
            <option value="fastboot">fastboot</option>
            <option value="adb">adb</option>
          </select>
        </div>
        <div className="mt-2.5 flex gap-2">
          <textarea
            rows={2}
            value={rawPaste}
            onChange={(e) => setRawPaste(e.target.value)}
            placeholder="Paste failing adb, fastboot, heimdall, or kernel dmesg output here..."
            className="flex-1 rounded-md border border-slate-200 bg-slate-50 p-2.5 font-mono-tabular text-xs text-slate-900 dark:border-slate-700 dark:bg-[#0B0F17] dark:text-slate-100"
          />
          <button
            type="submit"
            disabled={!rawPaste.trim()}
            className="inline-flex shrink-0 items-center gap-1.5 rounded-md bg-sky-600 px-4 py-2 text-xs font-semibold text-white hover:bg-sky-700 disabled:opacity-50 dark:bg-sky-500 dark:text-slate-950"
          >
            <Plus className="h-3.5 w-3.5" />
            Append & Watch
          </button>
        </div>
      </form>
    </div>
  );
}
