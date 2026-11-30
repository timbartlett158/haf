'use client';

import React, { useState } from 'react';
import {
  Send,
  AlertTriangle,
  Copy,
  Check,
  Terminal,
  Stethoscope,
  Trash2,
  Play,
  X,
} from 'lucide-react';
import {
  AdvisorMessage,
  BootImageHeader,
  DeviceState,
  DiagnosticResult,
  LogEntry,
  WorkspaceModule,
} from '@/lib/types';

let advisorMsgSeq = 0;
function nextAdvisorMeta(prefix: 'u' | 'a'): { id: string; timestamp: string } {
  advisorMsgSeq += 1;
  return {
    id: `${prefix}-${advisorMsgSeq}`,
    timestamp: new Date().toLocaleTimeString('en-US', { hour12: false }),
  };
}

interface IntelligenceRailProps {
  activeModule: WorkspaceModule;
  device: DeviceState;
  bootHeader: BootImageHeader | null;
  logs: LogEntry[];
  diagnostics: DiagnosticResult[];
  diagnosing: boolean;
  onRunDiagnosis: (errorLine: string) => void;
  onClearDiagnostics: () => void;
  onExecuteSuggestedCommand: (cmd: string) => void;
  onClose?: () => void;
}

export default function IntelligenceRail({
  activeModule,
  device,
  bootHeader,
  logs,
  diagnostics,
  diagnosing,
  onRunDiagnosis,
  onClearDiagnostics,
  onExecuteSuggestedCommand,
  onClose,
}: IntelligenceRailProps) {
  const [railTab, setRailTab] = useState<'diagnostics' | 'advisor'>('diagnostics');
  const [query, setQuery] = useState('');
  const [advisorLoading, setAdvisorLoading] = useState(false);
  const [advisorError, setAdvisorError] = useState('');
  const [copiedCmd, setCopiedCmd] = useState<string | null>(null);
  const [messages, setMessages] = useState<AdvisorMessage[]>([
    {
      id: 'init-advisor',
      role: 'assistant',
      content:
        'Command Advisor ready. Ask about Heimdall PIT mappings, Fastbootd dynamic partitions, AVB2.0 vbmeta flags, kernel cmdline overrides, or paste a failing stderr trace.',
      timestamp: 'Ready',
    },
  ]);

  const handleCopy = async (cmd: string) => {
    await navigator.clipboard.writeText(cmd);
    setCopiedCmd(cmd);
    setTimeout(() => setCopiedCmd(null), 1600);
  };

  const handleAskAdvisor = async (e?: React.FormEvent, presetQuery?: string) => {
    if (e) e.preventDefault();
    const text = (presetQuery ?? query).trim();
    if (!text || advisorLoading) return;

    const meta = nextAdvisorMeta('u');
    const userMsg: AdvisorMessage = {
      id: meta.id,
      role: 'user',
      content: text,
      timestamp: meta.timestamp,
    };

    setMessages((prev) => [...prev, userMsg]);
    if (!presetQuery) setQuery('');
    setAdvisorLoading(true);
    setAdvisorError('');

    try {
      const recentErrors = logs
        .filter((l) => l.level === 'ERR' || l.level === 'WARN')
        .slice(-5)
        .map((l) => `[${l.source}] ${l.rawLine}`);

      const res = await fetch('/api/advisor', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          query: text,
          activeModule,
          deviceContext: {
            codename: device.codename,
            manufacturer: device.manufacturer,
            protocolMode: device.protocolMode,
            bootloaderUnlocked: device.bootloaderUnlocked,
            activeSlot: device.activeSlot,
            antiRollbackIndex: device.antiRollbackIndex,
          },
          bootHeaderSummary: bootHeader
            ? {
                filename: bootHeader.filename,
                headerVersion: bootHeader.headerVersion,
                pageSize: bootHeader.pageSize,
                cmdline: bootHeader.cmdline,
              }
            : null,
          recentErrors,
        }),
      });

      const data = await res.json();
      if (!res.ok) {
        throw new Error(data.error || `HTTP ${res.status}`);
      }

      const assistantMeta = nextAdvisorMeta('a');
      const assistantMsg: AdvisorMessage = {
        id: assistantMeta.id,
        role: 'assistant',
        content: data.result?.answer || 'No advisory response returned.',
        commands: Array.isArray(data.result?.commands) ? data.result.commands : [],
        timestamp: assistantMeta.timestamp,
      };

      setMessages((prev) => [...prev, assistantMsg]);
    } catch (err) {
      setAdvisorError(err instanceof Error ? err.message : 'Advisor request failed.');
    } finally {
      setAdvisorLoading(false);
    }
  };

  const latestErrorLog = [...logs].reverse().find((l) => l.level === 'ERR');

  return (
    <aside className="flex h-full flex-col border-l border-slate-200 bg-white dark:border-slate-800 dark:bg-[#111827]">
      {/* Rail Header */}
      <div className="flex items-center justify-between border-b border-slate-200 px-4 py-3 dark:border-slate-800">
        <div className="flex items-center gap-1 rounded-md bg-slate-100 p-0.5 dark:bg-[#0B0F17]">
          <button
            onClick={() => setRailTab('diagnostics')}
            className={`flex items-center gap-1.5 rounded px-2.5 py-1 text-xs font-medium whitespace-nowrap transition-colors ${
              railTab === 'diagnostics'
                ? 'bg-white text-slate-900 shadow-xs dark:bg-[#1A2234] dark:text-slate-100'
                : 'text-slate-600 hover:text-slate-900 dark:text-slate-400 dark:hover:text-slate-200'
            }`}
          >
            <Stethoscope className="h-3.5 w-3.5" />
            Diagnostics ({diagnostics.length})
          </button>
          <button
            onClick={() => setRailTab('advisor')}
            className={`flex items-center gap-1.5 rounded px-2.5 py-1 text-xs font-medium whitespace-nowrap transition-colors ${
              railTab === 'advisor'
                ? 'bg-white text-slate-900 shadow-xs dark:bg-[#1A2234] dark:text-slate-100'
                : 'text-slate-600 hover:text-slate-900 dark:text-slate-400 dark:hover:text-slate-200'
            }`}
          >
            <Terminal className="h-3.5 w-3.5" />
            Command Advisor
          </button>
        </div>

        <div className="flex items-center gap-1">
          {railTab === 'diagnostics' && diagnostics.length > 0 && (
            <button
              onClick={onClearDiagnostics}
              title="Clear diagnostics"
              className="rounded p-1.5 text-slate-400 transition-colors hover:bg-slate-100 hover:text-slate-700 dark:hover:bg-slate-800 dark:hover:text-slate-200"
            >
              <Trash2 className="h-3.5 w-3.5" />
            </button>
          )}
          {onClose && (
            <button
              onClick={onClose}
              title="Close advisor rail"
              className="rounded p-1.5 text-slate-400 transition-colors hover:bg-slate-100 hover:text-slate-700 xl:hidden dark:hover:bg-slate-800 dark:hover:text-slate-200"
            >
              <X className="h-3.5 w-3.5" />
            </button>
          )}
        </div>
      </div>

      {/* Diagnostics View */}
      {railTab === 'diagnostics' && (
        <div className="flex-1 overflow-y-auto p-4 space-y-4">
          {latestErrorLog && (
            <div className="flex items-center justify-between gap-2 border-b border-slate-200 pb-3 dark:border-slate-800">
              <div className="min-w-0">
                <div className="text-[11px] font-medium text-slate-500 dark:text-slate-400">
                  Latest Active Fault · {latestErrorLog.source.toUpperCase()}
                </div>
                <p className="truncate font-mono-tabular text-xs text-red-600 dark:text-red-400">
                  {latestErrorLog.rawLine}
                </p>
              </div>
              <button
                onClick={() => onRunDiagnosis(latestErrorLog.rawLine)}
                disabled={diagnosing}
                className="shrink-0 rounded-md bg-sky-600 px-3 py-1.5 text-xs font-semibold text-white whitespace-nowrap transition-colors hover:bg-sky-700 disabled:opacity-50 dark:bg-sky-500 dark:text-slate-950 dark:hover:bg-sky-400"
              >
                {diagnosing ? 'Analyzing...' : 'Diagnose Fault'}
              </button>
            </div>
          )}

          {diagnosing && (
            <div className="space-y-2 rounded-md border border-slate-200 p-4 dark:border-slate-800">
              <div className="h-3 w-2/3 animate-pulse rounded bg-slate-200 dark:bg-slate-800" />
              <div className="h-3 w-full animate-pulse rounded bg-slate-200 dark:bg-slate-800" />
              <div className="h-3 w-4/5 animate-pulse rounded bg-slate-200 dark:bg-slate-800" />
            </div>
          )}

          {diagnostics.length === 0 && !diagnosing ? (
            <div className="py-10 text-center">
              <Stethoscope className="mx-auto h-7 w-7 text-slate-400 dark:text-slate-600" />
              <p className="mt-3 text-sm font-medium text-slate-800 dark:text-slate-200">
                Real-Time Error Watcher Active
              </p>
              <p className="mx-auto mt-1 max-w-xs text-xs leading-relaxed text-slate-500 dark:text-slate-400">
                When stderr faults or USB handshake errors occur in Logs or Flashing, Gemini automatically
                isolates root causes and corrective CLI commands here.
              </p>
            </div>
          ) : (
            <div className="space-y-4">
              {diagnostics.map((diag) => (
                <div
                  key={diag.id}
                  className="rounded-md border border-slate-200 bg-slate-50/70 p-3.5 dark:border-slate-800 dark:bg-[#0B0F17]"
                >
                  <div className="flex items-center justify-between gap-2 text-xs">
                    <span
                      className={`font-mono-tabular font-semibold ${
                        diag.severity === 'CRITICAL' || diag.severity === 'HIGH'
                          ? 'text-red-600 dark:text-red-400'
                          : 'text-amber-600 dark:text-amber-400'
                      }`}
                    >
                      {diag.severity} · {diag.subsystem}
                    </span>
                    <span className="font-mono-tabular text-[11px] text-slate-500">
                      {diag.createdAt}
                    </span>
                  </div>

                  <p className="mt-1.5 text-xs font-semibold leading-snug text-slate-900 dark:text-slate-100">
                    {diag.summary}
                  </p>
                  <p className="mt-1.5 text-xs leading-relaxed text-slate-600 dark:text-slate-400">
                    {diag.rootCause}
                  </p>

                  {diag.remediationSteps.length > 0 && (
                    <ol className="mt-3 space-y-1 border-t border-slate-200 pt-2.5 text-xs text-slate-700 dark:border-slate-800 dark:text-slate-300">
                      {diag.remediationSteps.map((step, i) => (
                        <li key={i} className="flex gap-2">
                          <span className="font-mono-tabular text-slate-400">{i + 1}.</span>
                          <span>{step}</span>
                        </li>
                      ))}
                    </ol>
                  )}

                  {diag.suggestedCommands.length > 0 && (
                    <div className="mt-3 space-y-2 border-t border-slate-200 pt-2.5 dark:border-slate-800">
                      {diag.suggestedCommands.map((sc, idx) => (
                        <div
                          key={idx}
                          className="rounded border border-slate-200 bg-white p-2 dark:border-slate-800 dark:bg-[#111827]"
                        >
                          <div className="flex items-center justify-between gap-2">
                            <span className="font-mono-tabular text-[11px] font-medium text-sky-700 dark:text-sky-400">
                              {sc.risk}
                            </span>
                            <div className="flex items-center gap-1">
                              <button
                                onClick={() => handleCopy(sc.command)}
                                className="rounded p-1 text-slate-500 hover:bg-slate-100 dark:hover:bg-slate-800"
                                title="Copy command"
                              >
                                {copiedCmd === sc.command ? (
                                  <Check className="h-3 w-3 text-emerald-500" />
                                ) : (
                                  <Copy className="h-3 w-3" />
                                )}
                              </button>
                              <button
                                onClick={() => onExecuteSuggestedCommand(sc.command)}
                                className="inline-flex items-center gap-1 rounded px-1.5 py-0.5 text-[11px] font-medium text-sky-700 hover:bg-sky-50 dark:text-sky-400 dark:hover:bg-sky-950/50"
                                title="Run or simulate command"
                              >
                                <Play className="h-3 w-3" />
                                Run
                              </button>
                            </div>
                          </div>
                          <code className="mt-1 block break-all font-mono-tabular text-[11px] text-slate-900 dark:text-slate-100">
                            {sc.command}
                          </code>
                          <p className="mt-1 text-[11px] text-slate-500 dark:text-slate-400">
                            {sc.purpose}
                          </p>
                        </div>
                      ))}
                    </div>
                  )}

                  {diag.safetyWarning && (
                    <div className="mt-3 flex items-start gap-2 rounded bg-amber-50 p-2 text-[11px] text-amber-900 dark:bg-amber-950/40 dark:text-amber-200">
                      <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0" />
                      <span>{diag.safetyWarning}</span>
                    </div>
                  )}
                </div>
              ))}
            </div>
          )}
        </div>
      )}

      {/* Command Advisor View */}
      {railTab === 'advisor' && (
        <div className="flex flex-1 flex-col overflow-hidden">
          {/* Quick Context Prompts */}
          <div className="flex flex-wrap gap-1.5 border-b border-slate-200 px-4 py-2.5 dark:border-slate-800">
            {[
              'Verify vbmeta flags for custom kernel',
              'Fix Heimdall LIBUSB_ERROR_BUSY',
              'Explain fastbootd dynamic super resize',
            ].map((preset) => (
              <button
                key={preset}
                onClick={() => handleAskAdvisor(undefined, preset)}
                className="rounded border border-slate-200 bg-slate-50 px-2 py-1 text-[11px] text-slate-700 transition-colors hover:border-sky-400 hover:text-slate-900 dark:border-slate-700 dark:bg-[#0B0F17] dark:text-slate-300 dark:hover:border-sky-500"
              >
                {preset}
              </button>
            ))}
          </div>

          {/* Conversation */}
          <div className="flex-1 space-y-3 overflow-y-auto p-4">
            {messages.map((m) => (
              <div
                key={m.id}
                className={`rounded-md border p-3 text-xs ${
                  m.role === 'user'
                    ? 'border-sky-200 bg-sky-50/60 text-slate-900 dark:border-sky-900/60 dark:bg-sky-950/25 dark:text-slate-100'
                    : 'border-slate-200 bg-slate-50 text-slate-800 dark:border-slate-800 dark:bg-[#0B0F17] dark:text-slate-200'
                }`}
              >
                <div className="mb-1 flex items-center justify-between text-[11px] text-slate-500 dark:text-slate-400">
                  <span className="font-semibold">
                    {m.role === 'user' ? 'Engineer' : 'Command Advisor'}
                  </span>
                  <span className="font-mono-tabular">{m.timestamp}</span>
                </div>
                <p className="whitespace-pre-wrap leading-relaxed">{m.content}</p>
                {m.commands && m.commands.length > 0 && (
                  <div className="mt-2.5 space-y-2 border-t border-slate-200 pt-2 dark:border-slate-800">
                    {m.commands.map((c, idx) => (
                      <div
                        key={idx}
                        className="rounded border border-slate-200 bg-white p-2 dark:border-slate-800 dark:bg-[#111827]"
                      >
                        <div className="flex items-center justify-between gap-2">
                          <span className="font-mono-tabular text-[11px] text-slate-500">
                            {c.risk}
                          </span>
                          <div className="flex items-center gap-1">
                            <button
                              onClick={() => handleCopy(c.command)}
                              className="rounded p-1 text-slate-500 hover:bg-slate-100 dark:hover:bg-slate-800"
                              title="Copy command"
                            >
                              {copiedCmd === c.command ? (
                                <Check className="h-3 w-3 text-emerald-500" />
                              ) : (
                                <Copy className="h-3 w-3" />
                              )}
                            </button>
                            <button
                              onClick={() => onExecuteSuggestedCommand(c.command)}
                              className="inline-flex items-center gap-1 rounded px-1.5 py-0.5 text-[11px] font-medium text-sky-700 hover:bg-sky-50 dark:text-sky-400 dark:hover:bg-sky-950/50"
                            >
                              <Play className="h-3 w-3" />
                              Run
                            </button>
                          </div>
                        </div>
                        <code className="mt-1 block break-all font-mono-tabular text-[11px] text-slate-900 dark:text-slate-100">
                          {c.command}
                        </code>
                        <p className="mt-1 text-[11px] text-slate-500 dark:text-slate-400">
                          {c.description}
                        </p>
                      </div>
                    ))}
                  </div>
                )}
              </div>
            ))}
            {advisorLoading && (
              <div className="rounded-md border border-slate-200 p-3 dark:border-slate-800">
                <div className="h-3 w-3/4 animate-pulse rounded bg-slate-200 dark:bg-slate-800" />
                <div className="mt-2 h-3 w-1/2 animate-pulse rounded bg-slate-200 dark:bg-slate-800" />
              </div>
            )}
            {advisorError && (
              <div className="rounded-md border border-red-200 bg-red-50 p-2.5 text-xs text-red-700 dark:border-red-900/60 dark:bg-red-950/40 dark:text-red-300">
                {advisorError}
              </div>
            )}
          </div>

          {/* Input */}
          <form
            onSubmit={handleAskAdvisor}
            className="border-t border-slate-200 p-3 dark:border-slate-800"
          >
            <div className="flex items-center gap-2">
              <input
                type="text"
                value={query}
                onChange={(e) => setQuery(e.target.value)}
                placeholder={`Ask about ${device.codename} (${device.protocolMode})...`}
                className="flex-1 rounded-md border border-slate-200 bg-slate-50 px-3 py-2 text-xs text-slate-900 placeholder:text-slate-400 focus:border-sky-500 focus:outline-none dark:border-slate-700 dark:bg-[#0B0F17] dark:text-slate-100"
              />
              <button
                type="submit"
                disabled={advisorLoading || !query.trim()}
                className="inline-flex items-center justify-center rounded-md bg-sky-600 p-2 text-white transition-colors hover:bg-sky-700 disabled:opacity-50 dark:bg-sky-500 dark:text-slate-950 dark:hover:bg-sky-400"
                aria-label="Send command question"
              >
                <Send className="h-3.5 w-3.5" />
              </button>
            </div>
          </form>
        </div>
      )}
    </aside>
  );
}
