'use client';

import React, { useState } from 'react';
import {
  Usb,
  Terminal,
  Download,
  Copy,
  Check,
  RefreshCw,
  X,
  ShieldCheck,
  AlertTriangle,
  Cpu,
} from 'lucide-react';
import {
  BRIDGE_DEFAULT_URL,
  LINUX_BRIDGE_DAEMON_SCRIPT,
  UDEV_RULES_CONTENT,
} from '@/lib/bridge-script';
import {
  isWebUsbSupported,
  requestAndroidWebUsbDevice,
  sendFastbootCommand,
  WebUsbDeviceHandle,
} from '@/lib/webusb';
import { TransportMode } from '@/lib/types';

export interface BridgeHealth {
  ok: boolean;
  platform?: string;
  arch?: string;
  pid?: number;
  binaries?: Record<string, string | boolean>;
  devices?: Array<{ protocol: string; raw: string }>;
}

interface ConnectModalProps {
  open: boolean;
  onClose: () => void;
  transportMode: TransportMode;
  onSelectTransport: (mode: TransportMode) => void;
  onWebUsbConnected: (handle: WebUsbDeviceHandle, fastbootVars: Record<string, string>) => void;
  onBridgeConnected: (health: BridgeHealth, url: string) => void;
  onEmitLog: (source: 'adb' | 'fastboot' | 'heimdall' | 'dmesg' | 'bridge', level: 'INFO' | 'WARN' | 'ERR' | 'USB', line: string) => void;
}

export default function ConnectModal({
  open,
  onClose,
  transportMode,
  onSelectTransport,
  onWebUsbConnected,
  onBridgeConnected,
  onEmitLog,
}: ConnectModalProps) {
  const [activeTab, setActiveTab] = useState<'webusb' | 'bridge' | 'udev'>(
    transportMode === 'bridge' ? 'bridge' : 'webusb'
  );
  const [bridgeUrl, setBridgeUrl] = useState(BRIDGE_DEFAULT_URL);
  const [bridgeStatus, setBridgeStatus] = useState<'idle' | 'probing' | 'connected' | 'error'>('idle');
  const [bridgeError, setBridgeError] = useState('');
  const [bridgeHealth, setBridgeHealth] = useState<BridgeHealth | null>(null);
  const [usbConnecting, setUsbConnecting] = useState(false);
  const [usbError, setUsbError] = useState('');
  const [copiedId, setCopiedId] = useState<string | null>(null);

  if (!open) return null;

  const copyText = async (id: string, text: string) => {
    await navigator.clipboard.writeText(text);
    setCopiedId(id);
    setTimeout(() => setCopiedId(null), 1800);
  };

  const downloadFile = (filename: string, content: string) => {
    const blob = new Blob([content], { type: 'text/plain;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = filename;
    a.click();
    URL.revokeObjectURL(url);
  };

  const handleWebUsbConnect = async () => {
    setUsbError('');
    setUsbConnecting(true);
    try {
      const handle = await requestAndroidWebUsbDevice();
      onEmitLog(
        handle.mode === 'heimdall' ? 'heimdall' : handle.mode === 'adb' ? 'adb' : 'fastboot',
        'USB',
        `WebUSB attached: ${handle.manufacturerName} ${handle.productName} (${handle.vidPid}) serial=${handle.serial} mode=${handle.mode}`
      );

      const vars: Record<string, string> = {};
      if (handle.mode === 'fastboot') {
        for (const key of ['product', 'current-slot', 'unlocked', 'max-download-size']) {
          try {
            const res = await sendFastbootCommand(handle, `getvar:${key}`);
            if (res.status === 'OKAY') {
              vars[key] = res.payload;
            }
          } catch (err) {
            onEmitLog(
              'fastboot',
              'WARN',
              `getvar:${key} failed: ${err instanceof Error ? err.message : 'unknown error'}`
            );
          }
        }
      }

      onWebUsbConnected(handle, vars);
      onSelectTransport('webusb');
      onClose();
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'WebUSB device request failed.';
      setUsbError(msg);
      onEmitLog('dmesg', 'ERR', `WebUSB connection error: ${msg}`);
    } finally {
      setUsbConnecting(false);
    }
  };

  const handleProbeBridge = async () => {
    setBridgeError('');
    setBridgeStatus('probing');
    try {
      const res = await fetch(`${bridgeUrl.replace(/\/$/, '')}/health`, {
        method: 'GET',
      });
      if (!res.ok) {
        throw new Error(`Bridge responded with HTTP ${res.status}`);
      }
      const data = (await res.json()) as BridgeHealth;
      setBridgeHealth(data);
      setBridgeStatus('connected');
      onEmitLog(
        'bridge',
        'INFO',
        `Linux bridge connected at ${bridgeUrl} (${data.platform}/${data.arch}, pid ${data.pid})`
      );
      onBridgeConnected(data, bridgeUrl);
      onSelectTransport('bridge');
    } catch (err) {
      const msg =
        err instanceof Error
          ? err.message
          : 'Could not reach local bridge daemon on 127.0.0.1:27183.';
      setBridgeStatus('error');
      setBridgeError(
        `${msg} Start the companion daemon locally with: node linux-bridge-daemon.mjs`
      );
      onEmitLog('bridge', 'ERR', `Linux bridge probe failed (${bridgeUrl}): ${msg}`);
    }
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/60 p-4 backdrop-blur-xs"
      role="dialog"
      aria-modal="true"
      aria-labelledby="connect-modal-title"
    >
      <div className="w-full max-w-2xl rounded-lg border border-slate-200 bg-white shadow-2xl dark:border-slate-800 dark:bg-[#111827]">
        {/* Header */}
        <div className="flex items-center justify-between border-b border-slate-200 px-6 py-4 dark:border-slate-800">
          <div>
            <h2
              id="connect-modal-title"
              className="font-display text-base font-semibold text-slate-900 dark:text-slate-100"
            >
              Device Transport & Linux Bridge Setup
            </h2>
            <p className="mt-0.5 text-xs text-slate-500 dark:text-slate-400">
              Attach hardware via direct WebUSB, local Linux companion daemon, or configure udev rules.
            </p>
          </div>
          <button
            onClick={onClose}
            className="rounded-md p-2 text-slate-500 transition-colors hover:bg-slate-100 hover:text-slate-900 dark:text-slate-400 dark:hover:bg-slate-800 dark:hover:text-slate-100"
            aria-label="Close transport modal"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        {/* Mode Tabs */}
        <div className="flex gap-1 border-b border-slate-200 bg-slate-50 px-6 py-2 dark:border-slate-800 dark:bg-[#0B0F17]">
          <button
            onClick={() => setActiveTab('webusb')}
            className={`flex items-center gap-2 rounded-md px-3 py-1.5 text-xs font-medium whitespace-nowrap transition-colors ${
              activeTab === 'webusb'
                ? 'bg-white text-slate-900 shadow-xs dark:bg-[#1A2234] dark:text-slate-100'
                : 'text-slate-600 hover:text-slate-900 dark:text-slate-400 dark:hover:text-slate-200'
            }`}
          >
            <Usb className="h-3.5 w-3.5" />
            WebUSB Direct
          </button>
          <button
            onClick={() => setActiveTab('bridge')}
            className={`flex items-center gap-2 rounded-md px-3 py-1.5 text-xs font-medium whitespace-nowrap transition-colors ${
              activeTab === 'bridge'
                ? 'bg-white text-slate-900 shadow-xs dark:bg-[#1A2234] dark:text-slate-100'
                : 'text-slate-600 hover:text-slate-900 dark:text-slate-400 dark:hover:text-slate-200'
            }`}
          >
            <Terminal className="h-3.5 w-3.5" />
            Linux Bridge Daemon
          </button>
          <button
            onClick={() => setActiveTab('udev')}
            className={`flex items-center gap-2 rounded-md px-3 py-1.5 text-xs font-medium whitespace-nowrap transition-colors ${
              activeTab === 'udev'
                ? 'bg-white text-slate-900 shadow-xs dark:bg-[#1A2234] dark:text-slate-100'
                : 'text-slate-600 hover:text-slate-900 dark:text-slate-400 dark:hover:text-slate-200'
            }`}
          >
            <ShieldCheck className="h-3.5 w-3.5" />
            Linux 51-android.rules
          </button>
        </div>

        {/* Body */}
        <div className="p-6">
          {activeTab === 'webusb' && (
            <div className="space-y-4">
              <div className="flex items-start justify-between gap-4 border-b border-slate-200 pb-4 dark:border-slate-800">
                <div className="space-y-1">
                  <div className="text-sm font-medium text-slate-900 dark:text-slate-100">
                    Direct Browser USB Bulk Transport
                  </div>
                  <p className="text-xs leading-relaxed text-slate-600 dark:text-slate-400">
                    Enumerates Fastboot (<span className="font-mono-tabular">0xFF/0x42/0x03</span>), ADB, and
                    Samsung Odin/Download (<span className="font-mono-tabular">0x04E8</span>) endpoints directly
                    from Chromium on Linux. Note: on Linux, ensure no kernel{' '}
                    <span className="font-mono-tabular">adb</span> server or{' '}
                    <span className="font-mono-tabular">cdc_acm</span> driver currently holds the interface.
                  </p>
                </div>
                <span className="shrink-0 font-mono-tabular text-xs font-medium text-slate-600 dark:text-slate-400">
                  {isWebUsbSupported() ? 'API READY' : 'UNAVAILABLE'}
                </span>
              </div>

              {usbError && (
                <div className="rounded-md border border-red-200 bg-red-50 p-3 text-xs text-red-800 dark:border-red-900/60 dark:bg-red-950/40 dark:text-red-300">
                  <div className="flex items-center gap-2 font-semibold">
                    <AlertTriangle className="h-3.5 w-3.5 shrink-0" />
                    <span>USB Handshake Error</span>
                  </div>
                  <p className="mt-1 font-mono-tabular">{usbError}</p>
                </div>
              )}

              <div className="flex flex-wrap items-center justify-between gap-3 pt-2">
                <button
                  onClick={() => {
                    onSelectTransport('bench');
                    onClose();
                  }}
                  className="rounded-md border border-slate-200 px-4 py-2 text-xs font-medium text-slate-700 transition-colors hover:bg-slate-50 dark:border-slate-700 dark:text-slate-300 dark:hover:bg-slate-800"
                >
                  Use Hardware Bench Profile
                </button>
                <button
                  onClick={handleWebUsbConnect}
                  disabled={usbConnecting || !isWebUsbSupported()}
                  className="inline-flex items-center gap-2 rounded-md bg-sky-600 px-4 py-2 text-xs font-semibold text-white transition-colors hover:bg-sky-700 disabled:cursor-not-allowed disabled:opacity-50 dark:bg-sky-500 dark:text-slate-950 dark:hover:bg-sky-400"
                >
                  <Usb className="h-3.5 w-3.5" />
                  {usbConnecting ? 'Requesting USB Interface...' : 'Request USB Device'}
                </button>
              </div>
            </div>
          )}

          {activeTab === 'bridge' && (
            <div className="space-y-4">
              <div className="space-y-1">
                <div className="text-sm font-medium text-slate-900 dark:text-slate-100">
                  Local Linux Companion Bridge (<span className="font-mono-tabular">127.0.0.1:27183</span>)
                </div>
                <p className="text-xs leading-relaxed text-slate-600 dark:text-slate-400">
                  Run this zero-dependency Node.js daemon on your Linux machine so HAF-Lab can spawn local{' '}
                  <span className="font-mono-tabular">heimdall</span>,{' '}
                  <span className="font-mono-tabular">adb</span>,{' '}
                  <span className="font-mono-tabular">fastboot</span>,{' '}
                  <span className="font-mono-tabular">sgdisk</span>, and{' '}
                  <span className="font-mono-tabular">dmesg</span> binaries directly.
                </p>
              </div>

              <div className="flex items-center gap-2">
                <input
                  type="text"
                  value={bridgeUrl}
                  onChange={(e) => setBridgeUrl(e.target.value)}
                  aria-label="Linux Bridge URL"
                  className="flex-1 rounded-md border border-slate-200 bg-slate-50 px-3 py-2 font-mono-tabular text-xs text-slate-900 focus:border-sky-500 focus:outline-none dark:border-slate-700 dark:bg-[#0B0F17] dark:text-slate-100"
                />
                <button
                  onClick={handleProbeBridge}
                  disabled={bridgeStatus === 'probing'}
                  className="inline-flex items-center gap-2 rounded-md bg-sky-600 px-4 py-2 text-xs font-semibold text-white whitespace-nowrap transition-colors hover:bg-sky-700 disabled:opacity-50 dark:bg-sky-500 dark:text-slate-950 dark:hover:bg-sky-400"
                >
                  <RefreshCw className={`h-3.5 w-3.5 ${bridgeStatus === 'probing' ? 'animate-spin' : ''}`} />
                  {bridgeStatus === 'probing' ? 'Probing...' : 'Probe & Connect'}
                </button>
              </div>

              {bridgeError && (
                <div className="rounded-md border border-amber-200 bg-amber-50 p-3 text-xs text-amber-900 dark:border-amber-900/60 dark:bg-amber-950/40 dark:text-amber-200">
                  {bridgeError}
                </div>
              )}

              {bridgeHealth && bridgeHealth.ok && (
                <div className="rounded-md border border-emerald-200 bg-emerald-50 p-3 text-xs text-emerald-900 dark:border-emerald-900/60 dark:bg-emerald-950/30 dark:text-emerald-200">
                  <div className="flex items-center justify-between font-semibold">
                    <span>Bridge Online ({bridgeHealth.platform} / {bridgeHealth.arch})</span>
                    <span className="font-mono-tabular">PID {bridgeHealth.pid}</span>
                  </div>
                  {bridgeHealth.binaries && (
                    <div className="mt-2 flex flex-wrap gap-x-4 gap-y-1 font-mono-tabular text-[11px]">
                      {Object.entries(bridgeHealth.binaries).map(([bin, found]) => (
                        <span key={bin}>
                          {bin}: {found ? 'OK' : 'MISSING'}
                        </span>
                      ))}
                    </div>
                  )}
                </div>
              )}

              <div className="flex items-center justify-between border-t border-slate-200 pt-3 dark:border-slate-800">
                <span className="font-mono-tabular text-xs text-slate-500 dark:text-slate-400">
                  Run locally: node linux-bridge-daemon.mjs
                </span>
                <div className="flex items-center gap-2">
                  <button
                    onClick={() => copyText('bridge', LINUX_BRIDGE_DAEMON_SCRIPT)}
                    className="inline-flex items-center gap-1.5 rounded-md border border-slate-200 px-3 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50 dark:border-slate-700 dark:text-slate-300 dark:hover:bg-slate-800"
                  >
                    {copiedId === 'bridge' ? <Check className="h-3.5 w-3.5 text-emerald-500" /> : <Copy className="h-3.5 w-3.5" />}
                    Copy Script
                  </button>
                  <button
                    onClick={() => downloadFile('linux-bridge-daemon.mjs', LINUX_BRIDGE_DAEMON_SCRIPT)}
                    className="inline-flex items-center gap-1.5 rounded-md border border-slate-200 px-3 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50 dark:border-slate-700 dark:text-slate-300 dark:hover:bg-slate-800"
                  >
                    <Download className="h-3.5 w-3.5" />
                    Download .mjs
                  </button>
                </div>
              </div>
            </div>
          )}

          {activeTab === 'udev' && (
            <div className="space-y-4">
              <div className="flex items-start justify-between gap-4">
                <div className="space-y-1">
                  <div className="text-sm font-medium text-slate-900 dark:text-slate-100">
                    Linux Non-Root USB Permissions (<span className="font-mono-tabular">/etc/udev/rules.d/51-android.rules</span>)
                  </div>
                  <p className="text-xs text-slate-600 dark:text-slate-400">
                    Resolves <span className="font-mono-tabular">LIBUSB_ERROR_ACCESS</span> and{' '}
                    <span className="font-mono-tabular">insufficient permissions for device</span> across Google,
                    Samsung Odin, OnePlus, Xiaomi, Sony, and Qualcomm EDL interfaces.
                  </p>
                </div>
                <Cpu className="h-4 w-4 shrink-0 text-slate-400" />
              </div>

              <pre className="max-h-56 overflow-auto rounded-md border border-slate-200 bg-slate-50 p-3 font-mono-tabular text-[11px] leading-relaxed text-slate-800 dark:border-slate-800 dark:bg-[#0B0F17] dark:text-slate-300">
                {UDEV_RULES_CONTENT}
              </pre>

              <div className="flex items-center justify-end gap-2">
                <button
                  onClick={() => copyText('udev', UDEV_RULES_CONTENT)}
                  className="inline-flex items-center gap-1.5 rounded-md border border-slate-200 px-3 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50 dark:border-slate-700 dark:text-slate-300 dark:hover:bg-slate-800"
                >
                  {copiedId === 'udev' ? <Check className="h-3.5 w-3.5 text-emerald-500" /> : <Copy className="h-3.5 w-3.5" />}
                  Copy Rules
                </button>
                <button
                  onClick={() => downloadFile('51-android.rules', UDEV_RULES_CONTENT)}
                  className="inline-flex items-center gap-1.5 rounded-md bg-sky-600 px-3 py-1.5 text-xs font-semibold text-white hover:bg-sky-700 dark:bg-sky-500 dark:text-slate-950 dark:hover:bg-sky-400"
                >
                  <Download className="h-3.5 w-3.5" />
                  Download 51-android.rules
                </button>
              </div>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
