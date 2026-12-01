'use client';

import React, { useState } from 'react';
import {
  Usb,
  RefreshCw,
  CheckCircle2,
  AlertTriangle,
  Terminal,
  Cpu,
} from 'lucide-react';
import {
  isWebUsbSupported,
  requestAndroidWebUsbDevice,
  sendFastbootCommand,
  USBDevice,
  USBDeviceFilter,
  WebUsbDeviceHandle,
} from '@/lib/webusb';
import { DeviceState, TransportMode } from '@/lib/types';
import { BridgeHealth } from './ConnectModal';

interface NavigatorWithUsb extends Navigator {
  usb?: {
    requestDevice(options: { filters: USBDeviceFilter[] }): Promise<USBDevice>;
    getDevices?(): Promise<USBDevice[]>;
  };
}

interface DeviceConnectionPanelProps {
  device: DeviceState;
  transportMode: TransportMode;
  bridgeUrl: string;
  onWebUsbConnected: (handle: WebUsbDeviceHandle, fastbootVars: Record<string, string>) => void;
  onBridgeConnected: (health: BridgeHealth, url: string) => void;
  onSelectTransport: (mode: TransportMode) => void;
  onEmitLog: (
    source: 'adb' | 'fastboot' | 'heimdall' | 'dmesg' | 'bridge',
    level: 'INFO' | 'WARN' | 'ERR' | 'USB',
    line: string
  ) => void;
}

export default function DeviceConnectionPanel({
  device,
  transportMode,
  bridgeUrl,
  onWebUsbConnected,
  onBridgeConnected,
  onSelectTransport,
  onEmitLog,
}: DeviceConnectionPanelProps) {
  const [pairedDevices, setPairedDevices] = useState<USBDevice[]>([]);
  const [scanning, setScanning] = useState(false);
  const [scanError, setScanError] = useState('');
  const [bridgeStatus, setBridgeStatus] = useState<'idle' | 'checking' | 'online' | 'offline'>('idle');
  const [bridgeInfo, setBridgeInfo] = useState<BridgeHealth | null>(null);

  const handleScanDevices = async () => {
    setScanError('');
    const nav = typeof navigator !== 'undefined' ? (navigator as NavigatorWithUsb) : undefined;
    if (!isWebUsbSupported() || !nav?.usb?.getDevices) {
      setScanError('WebUSB getDevices is not supported in this browser context.');
      return;
    }
    try {
      const devices = await nav.usb.getDevices();
      setPairedDevices(devices);
      if (devices.length === 0) {
        setScanError(
          'No previously paired WebUSB devices found. Click "Reconnect Device" to prompt for USB permission.'
        );
      }
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Failed to query paired USB devices.';
      if (msg.includes('permissions policy') || msg.includes('disallowed')) {
        setScanError(
          'WebUSB access is restricted by iframe Permissions Policy. Use the Local Linux Bridge or Hardware Bench Profile.'
        );
      } else {
        setScanError(msg);
      }
    }
  };

  const handleCheckBridge = async () => {
    setBridgeStatus('checking');
    try {
      const res = await fetch(`${bridgeUrl.replace(/\/$/, '')}/health`, {
        method: 'GET',
        signal: AbortSignal.timeout(3000),
      });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const data = (await res.json()) as BridgeHealth;
      setBridgeInfo(data);
      setBridgeStatus('online');
      onBridgeConnected(data, bridgeUrl);
    } catch (err) {
      setBridgeStatus('offline');
      onEmitLog(
        'bridge',
        'WARN',
        `Linux bridge offline (${bridgeUrl}): ${err instanceof Error ? err.message : 'Failed to fetch'}. Start companion daemon with: node linux-bridge-daemon.mjs`
      );
    }
  };

  const handleReconnectWebUsb = async () => {
    setScanError('');
    setScanning(true);
    try {
      const handle = await requestAndroidWebUsbDevice();
      onEmitLog(
        handle.mode === 'heimdall' ? 'heimdall' : handle.mode === 'adb' ? 'adb' : 'fastboot',
        'USB',
        `WebUSB reconnected: ${handle.manufacturerName} ${handle.productName} (${handle.vidPid}) mode=${handle.mode}`
      );

      const vars: Record<string, string> = {};
      if (handle.mode === 'fastboot') {
        for (const key of ['product', 'current-slot', 'unlocked', 'max-download-size']) {
          try {
            const res = await sendFastbootCommand(handle, `getvar:${key}`);
            if (res.status === 'OKAY') vars[key] = res.payload;
          } catch {}
        }
      }

      onWebUsbConnected(handle, vars);
      onSelectTransport('webusb');
      await handleScanDevices();
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Reconnect failed.';
      if (msg.includes('permissions policy') || msg.includes('disallowed')) {
        setScanError(
          'WebUSB feature is disallowed by Permissions Policy in this iframe. Switch to Local Linux Bridge or Bench Profile.'
        );
      } else {
        setScanError(msg);
      }
      onEmitLog('dmesg', 'ERR', `WebUSB reconnect error: ${msg}`);
    } finally {
      setScanning(false);
    }
  };

  return (
    <div className="space-y-4 rounded-lg border border-slate-200 bg-white p-5 shadow-xs dark:border-slate-800 dark:bg-[#111827]">
      <div className="flex items-center justify-between border-b border-slate-200 pb-3 dark:border-slate-800">
        <div className="flex items-center gap-2">
          <Usb className="h-4 w-4 text-sky-600 dark:text-sky-400" />
          <h3 className="font-display text-sm font-semibold text-slate-900 dark:text-slate-100">
            Device Connection Panel
          </h3>
        </div>
        <div className="flex items-center gap-2">
          <span
            className={`inline-flex items-center gap-1 rounded px-2 py-0.5 font-mono-tabular text-[11px] font-semibold ${
              device.protocolMode !== 'disconnected'
                ? 'bg-emerald-50 text-emerald-700 dark:bg-emerald-950/40 dark:text-emerald-300'
                : 'bg-amber-50 text-amber-700 dark:bg-amber-950/40 dark:text-amber-300'
            }`}
          >
            {device.protocolMode !== 'disconnected' ? (
              <CheckCircle2 className="h-3 w-3" />
            ) : (
              <AlertTriangle className="h-3 w-3" />
            )}
            {device.protocolMode.toUpperCase()}
          </span>
          <button
            onClick={handleScanDevices}
            className="inline-flex items-center gap-1 rounded-md border border-slate-200 px-2.5 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50 dark:border-slate-700 dark:text-slate-300 dark:hover:bg-slate-800"
            title="Scan paired WebUSB devices"
          >
            Scan USB
          </button>
          <button
            onClick={handleReconnectWebUsb}
            disabled={scanning}
            className="inline-flex items-center gap-1.5 rounded-md bg-sky-600 px-3 py-1.5 text-xs font-semibold text-white transition-colors hover:bg-sky-700 disabled:opacity-50 dark:bg-sky-500 dark:text-slate-950 dark:hover:bg-sky-400"
          >
            <RefreshCw className={`h-3 w-3 ${scanning ? 'animate-spin' : ''}`} />
            {scanning ? 'Connecting...' : 'Reconnect Device'}
          </button>
        </div>
      </div>

      {scanError && (
        <div className="rounded-md border border-amber-200 bg-amber-50 p-3 text-xs text-amber-900 dark:border-amber-900/60 dark:bg-amber-950/40 dark:text-amber-200">
          <div className="flex items-center gap-2 font-semibold">
            <AlertTriangle className="h-3.5 w-3.5 shrink-0" />
            <span>Connection Notice</span>
          </div>
          <p className="mt-1 leading-relaxed">{scanError}</p>
        </div>
      )}

      {/* Active Device Info Grid */}
      <div className="grid grid-cols-1 gap-3 sm:grid-cols-3 text-xs">
        <div className="rounded-md border border-slate-200 bg-slate-50 p-3 dark:border-slate-800 dark:bg-[#0B0F17]">
          <div className="text-[11px] text-slate-500 dark:text-slate-400">Target Model & Codename</div>
          <div className="mt-1 font-mono-tabular font-semibold text-slate-900 dark:text-slate-100">
            {device.label} ({device.codename})
          </div>
          <div className="mt-0.5 text-[11px] text-slate-500">Manufacturer: {device.manufacturer}</div>
        </div>

        <div className="rounded-md border border-slate-200 bg-slate-50 p-3 dark:border-slate-800 dark:bg-[#0B0F17]">
          <div className="text-[11px] text-slate-500 dark:text-slate-400">USB Protocol & Transport</div>
          <div className="mt-1 font-mono-tabular font-semibold text-slate-900 dark:text-slate-100">
            {device.transport.toUpperCase()} · {device.protocolMode.toUpperCase()}
          </div>
          <div className="mt-0.5 font-mono-tabular text-[11px] text-slate-500">{device.vidPid}</div>
        </div>

        <div className="rounded-md border border-slate-200 bg-slate-50 p-3 dark:border-slate-800 dark:bg-[#0B0F17]">
          <div className="flex items-center justify-between">
            <div className="text-[11px] text-slate-500 dark:text-slate-400">Linux Bridge Daemon</div>
            <button
              onClick={handleCheckBridge}
              className="text-[10px] text-sky-600 hover:underline dark:text-sky-400"
            >
              Test
            </button>
          </div>
          <div className="mt-1 flex items-center gap-1.5 font-mono-tabular font-semibold">
            <span
              className={`h-2 w-2 rounded-full ${
                bridgeStatus === 'online' ? 'bg-emerald-500' : 'bg-amber-500'
              }`}
            />
            <span className={bridgeStatus === 'online' ? 'text-emerald-600 dark:text-emerald-400' : 'text-amber-600 dark:text-amber-400'}>
              {bridgeStatus === 'online' ? `Online (PID ${bridgeInfo?.pid})` : 'Offline / Click Test'}
            </span>
          </div>
          <div className="mt-0.5 text-[11px] text-slate-500">
            {bridgeStatus === 'online' ? bridgeUrl : 'Run: node linux-bridge-daemon.mjs'}
          </div>
        </div>
      </div>

      {/* Paired WebUSB Devices List */}
      {pairedDevices.length > 0 && (
        <div className="border-t border-slate-200 pt-3 dark:border-slate-800">
          <div className="text-xs font-medium text-slate-700 dark:text-slate-300">
            Previously Paired WebUSB Devices ({pairedDevices.length})
          </div>
          <div className="mt-2 flex flex-wrap gap-2">
            {pairedDevices.map((d, idx) => (
              <div
                key={idx}
                className="inline-flex items-center gap-2 rounded-md border border-slate-200 bg-slate-50 px-3 py-1.5 font-mono-tabular text-xs dark:border-slate-700 dark:bg-[#0B0F17]"
              >
                <Usb className="h-3.5 w-3.5 text-sky-500" />
                <span>{d.productName || 'Android Device'}</span>
                <span className="text-[10px] text-slate-400">
                  (VID:{d.vendorId.toString(16)} PID:{d.productId.toString(16)})
                </span>
              </div>
            ))}
          </div>
        </div>
      )}
    </div>
  );
}
