'use client';

import React, { useCallback, useEffect, useRef, useState } from 'react';
import { MotionConfig, motion, AnimatePresence } from 'motion/react';
import {
  Sun,
  Moon,
  PanelRightClose,
  PanelRightOpen,
  Usb,
  Terminal,
  Cpu,
} from 'lucide-react';
import {
  BootImageHeader,
  DeviceState,
  DiagnosticResult,
  FlashPayloadItem,
  KernelSymbol,
  LogEntry,
  LogLevel,
  LogSource,
  PartitionEntry,
  TransportMode,
  WorkspaceModule,
} from '@/lib/types';
import { BENCH_PROFILES, loadBenchBootHeader } from '@/lib/bench-profiles';
import { DEFAULT_KERNEL_SYMBOLS } from '@/lib/command-catalog';
import { BRIDGE_DEFAULT_URL } from '@/lib/bridge-script';
import { sendFastbootCommand, WebUsbDeviceHandle } from '@/lib/webusb';
import ConnectModal, { BridgeHealth } from './ConnectModal';
import DeviceConnectionPanel from './DeviceConnectionPanel';
import IntelligenceRail from './IntelligenceRail';
import FlasherWorkspace from './FlasherWorkspace';
import PartitionWorkspace from './PartitionWorkspace';
import KernelLabWorkspace from './KernelLabWorkspace';
import LogViewerWorkspace from './LogViewerWorkspace';
import CommandCatalogWorkspace from './CommandCatalogWorkspace';

const NAV_ITEMS: Array<{ id: WorkspaceModule; label: string }> = [
  { id: 'flasher', label: 'Flasher' },
  { id: 'partitions', label: 'Partitions' },
  { id: 'kernel', label: 'Kernel Lab' },
  { id: 'logs', label: 'Logs' },
  { id: 'commands', label: 'Command Ref' },
];

export default function WorkstationShell() {
  const [activeModule, setActiveModule] = useState<WorkspaceModule>('flasher');
  const [darkMode, setDarkMode] = useState(true);
  const [railOpen, setRailOpen] = useState(true);
  const [connectOpen, setConnectOpen] = useState(false);

  // Active bench profile + live device state
  const [profileIndex, setProfileIndex] = useState(0);
  const [device, setDevice] = useState<DeviceState>(BENCH_PROFILES[0].device);
  const [partitions, setPartitions] = useState<PartitionEntry[]>(BENCH_PROFILES[0].partitions);
  const [queue, setQueue] = useState<FlashPayloadItem[]>(BENCH_PROFILES[0].sampleQueue);
  const [logs, setLogs] = useState<LogEntry[]>(BENCH_PROFILES[0].sampleLogs);
  const [bootHeader, setBootHeader] = useState<BootImageHeader | null>(null);
  const [symbols, setSymbols] = useState<KernelSymbol[]>(DEFAULT_KERNEL_SYMBOLS);

  // Transport handles
  const [webUsbHandle, setWebUsbHandle] = useState<WebUsbDeviceHandle | null>(null);
  const [bridgeUrl, setBridgeUrl] = useState(BRIDGE_DEFAULT_URL);
  const [bridgeHealth, setBridgeHealth] = useState<BridgeHealth | null>(null);

  // Diagnostics state
  const [diagnostics, setDiagnostics] = useState<DiagnosticResult[]>([]);
  const [diagnosing, setDiagnosing] = useState(false);
  const [diagError, setDiagError] = useState('');

  const profileIndexRef = useRef(0);

  // Load initial bench boot header binary on mount
  useEffect(() => {
    let active = true;
    loadBenchBootHeader(BENCH_PROFILES[0]).then((hdr) => {
      if (active) setBootHeader(hdr);
    });
    return () => {
      active = false;
    };
  }, []);

  // Sync Tailwind dark class on <html>
  useEffect(() => {
    const root = document.documentElement;
    if (darkMode) {
      root.classList.add('dark');
    } else {
      root.classList.remove('dark');
    }
  }, [darkMode]);

  const emitLog = useCallback((source: LogSource, level: LogLevel, rawLine: string) => {
    const now = new Date();
    const ts = now.toLocaleTimeString('en-US', { hour12: false }) + '.' + String(now.getMilliseconds()).padStart(3, '0');
    setLogs((prev) => [
      ...prev.slice(-249),
      {
        id: `log-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
        timestamp: ts,
        monotonicSec: Number((performance.now() / 1000).toFixed(3)),
        source,
        level,
        rawLine,
        bookmarked: level === 'ERR',
      },
    ]);
  }, []);

  const runDiagnosis = useCallback(
    async (errorLine: string) => {
      setRailOpen(true);
      setDiagnosing(true);
      setDiagError('');
      try {
        const res = await fetch('/api/diagnose', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            errorLog: errorLine,
            recentLogs: logs.slice(-8).map((l) => `[${l.source}] ${l.rawLine}`),
            activeModule,
            deviceContext: {
              codename: device.codename,
              manufacturer: device.manufacturer,
              protocolMode: device.protocolMode,
              bootloaderUnlocked: device.bootloaderUnlocked,
              activeSlot: device.activeSlot,
              transport: device.transport,
            },
          }),
        });
        const data = await res.json();
        if (!res.ok) {
          throw new Error(data.error || `Diagnostic endpoint returned HTTP ${res.status}`);
        }
        const diag = data.diagnosis;
        const entry: DiagnosticResult = {
          id: `diag-${Date.now()}`,
          createdAt: new Date().toLocaleTimeString('en-US', { hour12: false }),
          triggerLine: errorLine,
          summary: diag.summary || 'Fault diagnosed',
          rootCause: diag.rootCause || '',
          subsystem: diag.subsystem || 'USB / Protocol',
          severity: diag.severity || 'MEDIUM',
          remediationSteps: Array.isArray(diag.remediationSteps) ? diag.remediationSteps : [],
          suggestedCommands: Array.isArray(diag.suggestedCommands) ? diag.suggestedCommands : [],
          safetyWarning: diag.safetyWarning || '',
        };
        setDiagnostics((prev) => [entry, ...prev]);
      } catch (err) {
        const msg = err instanceof Error ? err.message : 'Diagnostics call failed.';
        setDiagError(msg);
      } finally {
        setDiagnosing(false);
      }
    },
    [logs, activeModule, device]
  );

  const handleSelectBenchProfile = async (idx: number) => {
    const profile = BENCH_PROFILES[idx];
    if (!profile) return;
    setProfileIndex(idx);
    profileIndexRef.current = idx;
    setDevice({ ...profile.device, transport: 'bench' });
    setPartitions(profile.partitions);
    setQueue(profile.sampleQueue);
    setLogs(profile.sampleLogs);
    const hdr = await loadBenchBootHeader(profile);
    if (profileIndexRef.current === idx) {
      setBootHeader(hdr);
    }
  };

  const handleSelectTransport = (mode: TransportMode) => {
    if (mode === 'bench') {
      handleSelectBenchProfile(profileIndex);
    } else if (mode === 'webusb' && !webUsbHandle) {
      setConnectOpen(true);
    } else if (mode === 'bridge' && !bridgeHealth) {
      setConnectOpen(true);
    } else {
      setDevice((prev) => ({ ...prev, transport: mode }));
    }
  };

  const handleWebUsbConnected = (
    handle: WebUsbDeviceHandle,
    fastbootVars: Record<string, string>
  ) => {
    setWebUsbHandle(handle);
    setDevice((prev) => ({
      ...prev,
      label: `${handle.manufacturerName} ${handle.productName}`,
      codename: fastbootVars['product'] || prev.codename,
      manufacturer: handle.manufacturerName,
      protocolMode: handle.mode === 'unknown' ? 'fastboot' : handle.mode,
      serial: handle.serial,
      vidPid: handle.vidPid,
      usbBusPort: 'WebUSB Bulk Endpoint',
      bootloaderUnlocked:
        fastbootVars['unlocked'] === 'yes' ? true : prev.bootloaderUnlocked,
      activeSlot:
        fastbootVars['current-slot'] === 'b'
          ? 'b'
          : fastbootVars['current-slot'] === 'a'
            ? 'a'
            : prev.activeSlot,
      transport: 'webusb',
    }));
  };

  const handleBridgeConnected = (health: BridgeHealth, url: string) => {
    setBridgeUrl(url);
    setBridgeHealth(health);
    setDevice((prev) => ({
      ...prev,
      transport: 'bridge',
      usbBusPort: `Linux Bridge (${health.arch || 'x86_64'})`,
    }));
  };

  const handleExecuteCommand = async (cmd: string) => {
    const firstCmd = cmd.split('&&')[0].trim();
    const parts = firstCmd.split(/\s+/);
    const bin = parts[0];
    const args = parts.slice(1);
    const logSource: LogSource =
      bin === 'adb' || bin === 'fastboot' || bin === 'heimdall' ? bin : 'bridge';

    emitLog(logSource, 'INFO', `$ ${cmd}`);

    if (device.transport === 'bridge' && bridgeHealth?.ok) {
      try {
        const res = await fetch(`${bridgeUrl.replace(/\/$/, '')}/exec`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ bin, args }),
        });
        const data = await res.json();
        if (data.stdout) emitLog(logSource, 'INFO', data.stdout.trim());
        if (data.stderr) {
          const level: LogLevel = data.exitCode !== 0 ? 'ERR' : 'WARN';
          emitLog(logSource, level, data.stderr.trim());
          if (data.exitCode !== 0) runDiagnosis(data.stderr.trim());
        }
      } catch (err) {
        emitLog(
          'bridge',
          'ERR',
          `Bridge exec error: ${err instanceof Error ? err.message : 'failed'}`
        );
      }
      return;
    }

    if (device.transport === 'webusb' && webUsbHandle && bin === 'fastboot') {
      const SINGLE_VALUE_VERBS = new Set(['getvar', 'erase', 'boot', 'download', 'fetch', 'set_active']);
      let fbCmd: string | null = null;
      if (args.length === 1) {
        fbCmd = args[0];
      } else if (args.length === 2 && SINGLE_VALUE_VERBS.has(args[0])) {
        fbCmd = `${args[0]}:${args[1]}`;
      }
      if (!fbCmd) {
        emitLog(
          'fastboot',
          'WARN',
          `WebUSB fastboot supports simple commands ("fastboot reboot", "fastboot getvar <var>"). Use the Linux Bridge transport or the Flasher queue for multi-argument and payload operations: ${cmd}`
        );
        return;
      }
      try {
        const res = await sendFastbootCommand(webUsbHandle, fbCmd);
        emitLog('fastboot', res.status === 'FAIL' ? 'ERR' : 'INFO', `${res.status} ${res.payload}`);
        if (res.status === 'FAIL') runDiagnosis(res.payload);
      } catch (err) {
        const msg = err instanceof Error ? err.message : 'WebUSB command failed';
        emitLog('fastboot', 'ERR', msg);
        runDiagnosis(msg);
      }
      return;
    }

    emitLog(
      logSource,
      'INFO',
      `[Dry-Run Verified] Command queued for ${device.codename} (${device.protocolMode} mode). Connect Linux Bridge or WebUSB to execute on hardware.`
    );
  };

  return (
    <MotionConfig reducedMotion="user">
      <div className="flex min-h-screen flex-col bg-slate-50 text-slate-900 dark:bg-[#0B0F17] dark:text-slate-100">
        {/* Strict 3-Zone Top Bar Contract */}
        <header className="flex h-14 items-center justify-between gap-8 border-b border-slate-200 bg-white px-6 dark:border-slate-800 dark:bg-[#111827]">
          {/* Zone 1: Single text element wordmark */}
          <a
            href="#top"
            onClick={(e) => {
              e.preventDefault();
              setActiveModule('flasher');
            }}
            className="font-display text-base font-bold tracking-tight text-slate-900 whitespace-nowrap shrink-0 dark:text-slate-100"
          >
            HAF-Lab
          </a>

          {/* Zone 2: 5 concise single-line text nav links */}
          <nav className="hidden items-center gap-6 md:flex">
            {NAV_ITEMS.map((item) => {
              const active = activeModule === item.id;
              return (
                <button
                  key={item.id}
                  onClick={() => setActiveModule(item.id)}
                  className={`border-b-2 py-4 text-xs font-medium whitespace-nowrap shrink-0 transition-colors ${
                    active
                      ? 'border-sky-600 text-slate-900 dark:border-sky-400 dark:text-slate-100'
                      : 'border-transparent text-slate-500 hover:text-slate-900 dark:text-slate-400 dark:hover:text-slate-200'
                  }`}
                >
                  {item.label}
                </button>
              );
            })}
          </nav>

          {/* Zone 3: 1 primary CTA */}
          <div className="flex items-center shrink-0">
            <button
              onClick={() => setConnectOpen(true)}
              className="rounded-md bg-sky-600 px-4 py-2 text-xs font-semibold text-white whitespace-nowrap shrink-0 transition-colors hover:bg-sky-700 dark:bg-sky-500 dark:text-slate-950 dark:hover:bg-sky-400"
            >
              Connect Device
            </button>
          </div>
        </header>

        {/* Mobile Nav Row */}
        <div className="flex items-center gap-4 overflow-x-auto border-b border-slate-200 bg-white px-4 py-2 md:hidden dark:border-slate-800 dark:bg-[#111827]">
          {NAV_ITEMS.map((item) => (
            <button
              key={item.id}
              onClick={() => setActiveModule(item.id)}
              className={`text-xs font-medium whitespace-nowrap shrink-0 ${
                activeModule === item.id
                  ? 'text-sky-600 dark:text-sky-400'
                  : 'text-slate-500 dark:text-slate-400'
              }`}
            >
              {item.label}
            </button>
          ))}
        </div>

        {/* Workspace Toolbar */}
        <div className="flex flex-wrap items-center justify-between gap-4 border-b border-slate-200 bg-slate-50 px-6 py-2.5 dark:border-slate-800 dark:bg-[#0B0F17]">
          <div className="flex flex-wrap items-center gap-3">
            {/* Transport Switcher */}
            <div className="flex items-center gap-1 rounded-md border border-slate-200 bg-white p-0.5 dark:border-slate-800 dark:bg-[#111827]">
              {(
                [
                  { id: 'webusb', label: 'WebUSB', icon: Usb },
                  { id: 'bridge', label: 'Linux Bridge', icon: Terminal },
                  { id: 'bench', label: 'Bench Profile', icon: Cpu },
                ] as const
              ).map((t) => {
                const Icon = t.icon;
                const active = device.transport === t.id;
                return (
                  <button
                    key={t.id}
                    onClick={() => handleSelectTransport(t.id)}
                    className={`inline-flex items-center gap-1.5 rounded px-2.5 py-1 text-xs font-medium whitespace-nowrap transition-colors ${
                      active
                        ? 'bg-slate-900 text-white dark:bg-slate-100 dark:text-slate-900'
                        : 'text-slate-600 hover:text-slate-900 dark:text-slate-400 dark:hover:text-slate-200'
                    }`}
                  >
                    <Icon className="h-3.5 w-3.5" />
                    {t.label}
                  </button>
                );
              })}
            </div>

            {/* Hardware Profile Switcher */}
            <select
              value={profileIndex}
              onChange={(e) => handleSelectBenchProfile(Number(e.target.value))}
              aria-label="Select reference target profile"
              className="rounded-md border border-slate-200 bg-white px-2.5 py-1.5 text-xs font-medium text-slate-800 dark:border-slate-800 dark:bg-[#111827] dark:text-slate-200"
            >
              {BENCH_PROFILES.map((p, idx) => (
                <option key={p.device.id} value={idx}>
                  {p.device.label} · {p.device.protocolMode.toUpperCase()}
                </option>
              ))}
            </select>
          </div>

          <div className="flex items-center gap-2">
            <button
              onClick={() => setDarkMode((d) => !d)}
              className="inline-flex items-center gap-1.5 rounded-md border border-slate-200 bg-white px-2.5 py-1.5 text-xs font-medium text-slate-700 transition-colors hover:bg-slate-100 dark:border-slate-800 dark:bg-[#111827] dark:text-slate-300 dark:hover:bg-slate-800"
              aria-label="Toggle color theme"
            >
              {darkMode ? <Sun className="h-3.5 w-3.5" /> : <Moon className="h-3.5 w-3.5" />}
              <span>{darkMode ? 'Light' : 'Dark'}</span>
            </button>
            <button
              onClick={() => setRailOpen((o) => !o)}
              className="inline-flex items-center gap-1.5 rounded-md border border-slate-200 bg-white px-2.5 py-1.5 text-xs font-medium text-slate-700 transition-colors hover:bg-slate-100 dark:border-slate-800 dark:bg-[#111827] dark:text-slate-300 dark:hover:bg-slate-800"
            >
              {railOpen ? (
                <PanelRightClose className="h-3.5 w-3.5" />
              ) : (
                <PanelRightOpen className="h-3.5 w-3.5" />
              )}
              <span>Advisor Rail</span>
            </button>
          </div>
        </div>

        {/* Main Split: Workspace + Real-Time Intelligence Rail */}
        <div className="flex flex-1 overflow-hidden">
          <main className="flex-1 overflow-y-auto p-6 space-y-6">
            {/* Clean Unboxed Target Telemetry Strip */}
            <div className="flex flex-wrap items-center justify-between gap-4 border-b border-slate-200 pb-4 dark:border-slate-800">
              <div>
                <h1 className="font-display text-xl font-semibold tracking-tight text-slate-900 dark:text-slate-100">
                  {device.label}
                </h1>
                <div className="mt-1 flex flex-wrap items-center gap-2 font-mono-tabular text-xs text-slate-500 dark:text-slate-400">
                  <span className="font-semibold text-sky-600 dark:text-sky-400">
                    {device.protocolMode.toUpperCase()}
                  </span>
                  <span aria-hidden="true">·</span>
                  <span>{device.vidPid}</span>
                  <span aria-hidden="true">·</span>
                  <span>SN {device.serial}</span>
                  <span aria-hidden="true">·</span>
                  <span>{device.usbBusPort}</span>
                </div>
              </div>

              <div className="flex flex-wrap items-center gap-6 font-mono-tabular text-xs">
                <div>
                  <div className="text-[11px] text-slate-500 dark:text-slate-400">Bootloader</div>
                  <div
                    className={`font-semibold ${
                      device.bootloaderUnlocked
                        ? 'text-emerald-600 dark:text-emerald-400'
                        : 'text-red-600 dark:text-red-400'
                    }`}
                  >
                    {device.bootloaderUnlocked ? 'UNLOCKED' : 'LOCKED'}
                  </div>
                </div>
                <div>
                  <div className="text-[11px] text-slate-500 dark:text-slate-400">Active Slot</div>
                  <div className="font-semibold text-slate-900 dark:text-slate-100">
                    {device.activeSlot === 'none' ? 'LEGACY (NO A/B)' : `SLOT _${device.activeSlot.toUpperCase()}`}
                  </div>
                </div>
                <div>
                  <div className="text-[11px] text-slate-500 dark:text-slate-400">Anti-Rollback</div>
                  <div className="font-semibold text-slate-900 dark:text-slate-100">
                    IDX {device.antiRollbackIndex}
                  </div>
                </div>
                <div>
                  <div className="text-[11px] text-slate-500 dark:text-slate-400">Battery</div>
                  <div className="font-semibold text-slate-900 dark:text-slate-100">
                    {device.batteryPercent}%
                  </div>
                </div>
              </div>
            </div>

            {/* Device Connection Panel Component */}
            <DeviceConnectionPanel
              device={device}
              transportMode={device.transport}
              bridgeUrl={bridgeUrl}
              onWebUsbConnected={handleWebUsbConnected}
              onBridgeConnected={handleBridgeConnected}
              onSelectTransport={handleSelectTransport}
              onEmitLog={emitLog}
            />

            {diagError && (
              <div className="rounded-md border border-red-200 bg-red-50 px-4 py-2.5 text-xs text-red-700 dark:border-red-900/60 dark:bg-red-950/40 dark:text-red-300">
                Diagnostics error: {diagError}
              </div>
            )}

            <AnimatePresence mode="wait">
              <motion.div
                key={activeModule}
                initial={{ opacity: 0, y: 4 }}
                animate={{ opacity: 1, y: 0 }}
                exit={{ opacity: 0, y: -4 }}
                transition={{ duration: 0.16, ease: [0.16, 1, 0.3, 1] }}
              >
                {activeModule === 'flasher' && (
                  <FlasherWorkspace
                    device={device}
                    partitions={partitions}
                    queue={queue}
                    onChangeQueue={setQueue}
                    webUsbHandle={webUsbHandle}
                    bridgeUrl={bridgeUrl}
                    onEmitLog={emitLog}
                    onTriggerAutoDiagnosis={runDiagnosis}
                  />
                )}
                {activeModule === 'partitions' && (
                  <PartitionWorkspace
                    device={device}
                    partitions={partitions}
                    onChangePartitions={setPartitions}
                    onEmitLog={emitLog}
                  />
                )}
                {activeModule === 'kernel' && (
                  <KernelLabWorkspace
                    device={device}
                    bootHeader={bootHeader}
                    onChangeBootHeader={setBootHeader}
                    symbols={symbols}
                    onChangeSymbols={setSymbols}
                    onEmitLog={emitLog}
                  />
                )}
                {activeModule === 'logs' && (
                  <LogViewerWorkspace
                    device={device}
                    logs={logs}
                    bridgeUrl={bridgeUrl}
                    onChangeLogs={setLogs}
                    onDiagnoseLine={runDiagnosis}
                    onEmitLog={emitLog}
                  />
                )}
                {activeModule === 'commands' && (
                  <CommandCatalogWorkspace
                    onRunCommand={handleExecuteCommand}
                    onDiagnoseErrorExample={runDiagnosis}
                  />
                )}
              </motion.div>
            </AnimatePresence>
          </main>

          {/* Right Intelligence Rail */}
          {railOpen && (
            <div className="fixed inset-y-0 right-0 z-40 w-full max-w-sm shadow-2xl xl:static xl:z-auto xl:w-96 xl:max-w-none xl:shrink-0 xl:shadow-none">
              <IntelligenceRail
                activeModule={activeModule}
                device={device}
                bootHeader={bootHeader}
                logs={logs}
                diagnostics={diagnostics}
                diagnosing={diagnosing}
                onRunDiagnosis={runDiagnosis}
                onClearDiagnostics={() => setDiagnostics([])}
                onExecuteSuggestedCommand={handleExecuteCommand}
                onClose={() => setRailOpen(false)}
              />
            </div>
          )}
        </div>

        {/* Connect Modal */}
        <ConnectModal
          open={connectOpen}
          onClose={() => setConnectOpen(false)}
          transportMode={device.transport}
          onSelectTransport={handleSelectTransport}
          onWebUsbConnected={handleWebUsbConnected}
          onBridgeConnected={handleBridgeConnected}
          onEmitLog={emitLog}
        />
      </div>
    </MotionConfig>
  );
}
