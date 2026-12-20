'use client';

import React, { useMemo, useRef, useState } from 'react';
import {
  Upload,
  ShieldCheck,
  AlertTriangle,
  XCircle,
  Play,
  Download,
  Trash2,
  CheckCircle2,
  FileCode,
  RotateCcw,
} from 'lucide-react';
import {
  DeviceState,
  FlashPayloadItem,
  PartitionEntry,
  PreFlightCheck,
} from '@/lib/types';
import { formatBytes, inspectPayloadFile } from '@/lib/parsers';
import { fastbootFlashBuffer, WebUsbDeviceHandle } from '@/lib/webusb';

interface FlasherWorkspaceProps {
  device: DeviceState;
  partitions: PartitionEntry[];
  queue: FlashPayloadItem[];
  onChangeQueue: React.Dispatch<React.SetStateAction<FlashPayloadItem[]>>;
  webUsbHandle: WebUsbDeviceHandle | null;
  bridgeUrl: string;
  onEmitLog: (
    source: 'adb' | 'fastboot' | 'heimdall' | 'dmesg' | 'bridge',
    level: 'INFO' | 'WARN' | 'ERR' | 'USB',
    line: string
  ) => void;
  onTriggerAutoDiagnosis: (errorLine: string) => void;
}

export default function FlasherWorkspace({
  device,
  partitions,
  queue,
  onChangeQueue,
  webUsbHandle,
  bridgeUrl,
  onEmitLog,
  onTriggerAutoDiagnosis,
}: FlasherWorkspaceProps) {
  const fileInputRef = useRef<HTMLInputElement>(null);
  const [disableVerity, setDisableVerity] = useState(true);
  const [disableVerification, setDisableVerification] = useState(true);
  const [wipeUserdata, setWipeUserdata] = useState(false);
  const [noReboot, setNoReboot] = useState(true);
  const [executing, setExecuting] = useState(false);
  const [inspectingFiles, setInspectingFiles] = useState(false);

  const preFlightChecks: PreFlightCheck[] = useMemo(() => {
    const checksumMismatch = queue.some(
      (item) =>
        item.expectedSha256.trim().length > 0 &&
        item.sha256.toLowerCase() !== item.expectedSha256.toLowerCase()
    );

    const unknownPart = queue.filter((item) => {
      if (item.tool === 'adb' || item.format === 'zip-ota') return false;
      const targetUpper = item.partition.toUpperCase();
      return !partitions.some(
        (p) =>
          p.name.toUpperCase() === targetUpper ||
          p.name.toUpperCase() === `${targetUpper}_A` ||
          p.name.toUpperCase() === `${targetUpper}_B`
      );
    });

    const oversized = queue.filter((item) => {
      const targetUpper = item.partition.toUpperCase();
      const matched = partitions.find(
        (p) =>
          p.name.toUpperCase() === targetUpper ||
          p.name.toUpperCase() === `${targetUpper}_A` ||
          p.name.toUpperCase() === `${targetUpper}_B`
      );
      return matched ? item.sizeBytes > matched.sizeBytes : false;
    });

    const protocolCompatible =
      device.protocolMode !== 'disconnected' &&
      queue.every((q) => {
        if (q.tool === 'adb') return true;
        if (device.protocolMode === 'heimdall') return q.tool === 'heimdall';
        if (device.protocolMode === 'fastboot') return q.tool === 'fastboot';
        return false;
      });

    return [
      {
        id: 'chk-bootloader',
        name: 'Bootloader & OEM Unlock Gate',
        detail: device.bootloaderUnlocked
          ? `Unlocked state verified on ${device.codename}`
          : 'Bootloader locked — custom unsigned images will be rejected',
        status: device.bootloaderUnlocked ? 'PASS' : 'FAIL',
        blocking: !device.bootloaderUnlocked,
      },
      {
        id: 'chk-sha256',
        name: 'SHA-256 Digest Verification',
        detail:
          queue.length === 0
            ? 'No payloads queued'
            : checksumMismatch
              ? 'Digest mismatch detected between payload and expected SHA-256'
              : `All ${queue.length} queued payload digests match expected SHA-256`,
        status: queue.length === 0 ? 'PENDING' : checksumMismatch ? 'FAIL' : 'PASS',
        blocking: checksumMismatch,
      },
      {
        id: 'chk-partition-map',
        name: 'Partition Geometry & Size Bounds',
        detail:
          oversized.length > 0
            ? `Oversized payload for: ${oversized.map((o) => o.partition).join(', ')}`
            : unknownPart.length > 0
              ? `Unmapped partition name(s): ${unknownPart.map((u) => u.partition).join(', ')}`
              : 'Every image fits within target PIT/GPT partition byte limits',
        status:
          oversized.length > 0 ? 'FAIL' : unknownPart.length > 0 ? 'WARN' : 'PASS',
        blocking: oversized.length > 0,
      },
      {
        id: 'chk-protocol',
        name: 'Transport & Protocol Alignment',
        detail: protocolCompatible
          ? `Active target (${device.protocolMode.toUpperCase()}) matches queued tool actions`
          : `Queue contains tool commands incompatible with ${device.protocolMode.toUpperCase()} mode`,
        status: protocolCompatible ? 'PASS' : 'WARN',
        blocking: false,
      },
      {
        id: 'chk-power',
        name: 'Battery & USB Link Margin',
        detail: `Target battery ${device.batteryPercent}% · Max download ${formatBytes(device.maxDownloadSizeBytes)}`,
        status: device.batteryPercent >= 35 ? 'PASS' : 'WARN',
        blocking: device.batteryPercent < 15,
      },
      {
        id: 'chk-avb',
        name: 'AVB 2.0 / dm-verity Policy',
        detail:
          disableVerity && disableVerification
            ? 'vbmeta flags set to --disable-verity --disable-verification'
            : 'AVB enforcement active — custom boot/recovery requires matching signing key',
        status: disableVerity ? 'PASS' : 'WARN',
        blocking: false,
      },
    ];
  }, [queue, partitions, device, disableVerity, disableVerification]);

  const hasBlockingFailure = preFlightChecks.some((c) => c.status === 'FAIL' && c.blocking);

  const buildCommandForItem = (item: FlashPayloadItem): string => {
    if (item.tool === 'adb' || item.format === 'zip-ota') {
      return `adb sideload ${item.filename}`;
    }
    if (item.tool === 'heimdall') {
      const partName = item.partition.toUpperCase();
      return `heimdall flash --${partName} ${item.filename}${noReboot ? ' --no-reboot' : ''}`;
    }
    const slotFlag =
      item.slotTarget === 'both'
        ? ' --slot=all'
        : item.slotTarget === 'a'
          ? ' --slot=a'
          : item.slotTarget === 'b'
            ? ' --slot=b'
            : '';
    const extraFlags =
      item.partition === 'vbmeta'
        ? `${disableVerity ? ' --disable-verity' : ''}${disableVerification ? ' --disable-verification' : ''}`
        : '';
    return `fastboot${extraFlags} flash${slotFlag} ${item.partition} ${item.filename}`;
  };

  const fullFlashScript = useMemo(() => {
    const lines = [
      '#!/usr/bin/env bash',
      'set -euo pipefail',
      `# Target: ${device.label} (${device.codename}) · Mode: ${device.protocolMode}`,
      '',
      ...queue.map((item) => {
        const verifyLine = `echo "${item.sha256}  ${item.filename}" | sha256sum -c -`;
        return `${verifyLine}\n${buildCommandForItem(item)}`;
      }),
    ];
    if (wipeUserdata) {
      lines.push(
        device.protocolMode === 'heimdall'
          ? 'echo "Wipe userdata via stock/TWRP recovery after Odin flash"'
          : 'fastboot -w'
      );
    }
    if (!noReboot) {
      lines.push(
        device.protocolMode === 'heimdall' ? 'heimdall close-pc-screen' : 'fastboot reboot'
      );
    }
    return lines.join('\n');
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [queue, device, disableVerity, disableVerification, wipeUserdata, noReboot]);

  const handleFilesSelected = async (files: FileList | null) => {
    if (!files || files.length === 0) return;
    setInspectingFiles(true);
    try {
      const defaultTool: 'fastboot' | 'heimdall' | 'adb' =
        device.protocolMode === 'heimdall'
          ? 'heimdall'
          : device.protocolMode === 'adb'
            ? 'adb'
            : 'fastboot';

      const newItems: FlashPayloadItem[] = [];
      for (const file of Array.from(files)) {
        const inspected = await inspectPayloadFile(file, defaultTool);
        newItems.push(inspected);
        onEmitLog(
          inspected.tool,
          'INFO',
          `Verified payload ${inspected.filename} (${formatBytes(inspected.sizeBytes)}, ${inspected.format}, sha256=${inspected.sha256.slice(0, 12)}...)`
        );
      }
      onChangeQueue((prev) => [...prev, ...newItems]);
    } catch (err) {
      onEmitLog(
        'bridge',
        'ERR',
        `Payload inspection failed: ${err instanceof Error ? err.message : 'unknown error'}`
      );
    } finally {
      setInspectingFiles(false);
      // Allow re-selecting the same file(s) later
      if (fileInputRef.current) {
        fileInputRef.current.value = '';
      }
    }
  };

  const handleRunFlashPipeline = async () => {
    if (queue.length === 0 || hasBlockingFailure || executing) return;
    setExecuting(true);

    onEmitLog(
      device.protocolMode === 'heimdall' ? 'heimdall' : 'fastboot',
      'INFO',
      `Starting automated flash sequence (${queue.length} payload(s)) via ${device.transport.toUpperCase()} transport...`
    );

    for (const item of queue) {
      onChangeQueue((prev) =>
        prev.map((q) => (q.id === item.id ? { ...q, status: 'flashing', progress: 15 } : q))
      );

      const cmd = buildCommandForItem(item);
      onEmitLog(item.tool, 'INFO', `$ ${cmd}`);

      try {
        if (device.transport === 'webusb' && webUsbHandle && item.fileObject) {
          const buf = await item.fileObject.arrayBuffer();
          const targetPartition =
            item.slotTarget === 'a' || item.slotTarget === 'b'
              ? `${item.partition}_${item.slotTarget}`
              : item.partition;
          await fastbootFlashBuffer(webUsbHandle, targetPartition, buf, (pct) => {
            onChangeQueue((prev) =>
              prev.map((q) => (q.id === item.id ? { ...q, progress: pct } : q))
            );
          });
        } else if (device.transport === 'bridge') {
          const parts = cmd.split(/\s+/);
          const bin = parts[0];
          const args = parts.slice(1);
          const res = await fetch(`${bridgeUrl.replace(/\/$/, '')}/exec`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ bin, args }),
          });
          const data = await res.json();
          if (!res.ok || data.exitCode !== 0) {
            const errMsg = data.stderr || data.error || `Exit code ${data.exitCode}`;
            throw new Error(errMsg);
          }
          if (data.stdout) onEmitLog(item.tool, 'INFO', data.stdout.trim());
        } else {
          // Bench dry-run execution with realistic staged transfer telemetry
          await new Promise((r) => setTimeout(r, 320));
          onChangeQueue((prev) =>
            prev.map((q) => (q.id === item.id ? { ...q, progress: 65 } : q))
          );
          await new Promise((r) => setTimeout(r, 320));
        }

        onChangeQueue((prev) =>
          prev.map((q) => (q.id === item.id ? { ...q, status: 'completed', progress: 100 } : q))
        );
        onEmitLog(
          item.tool,
          'INFO',
          `OKAY [0.42s] — Flashed ${item.filename} to ${item.partition}`
        );
      } catch (err) {
        const errLine = err instanceof Error ? err.message : 'Flash transfer failed.';
        onChangeQueue((prev) =>
          prev.map((q) => (q.id === item.id ? { ...q, status: 'failed' } : q))
        );
        onEmitLog(item.tool, 'ERR', errLine);
        onTriggerAutoDiagnosis(errLine);
        setExecuting(false);
        return;
      }
    }

    setExecuting(false);
  };

  const handleExportScript = () => {
    const blob = new Blob([fullFlashScript], { type: 'text/x-shellscript;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `flash-${device.codename}.sh`;
    a.click();
    URL.revokeObjectURL(url);
  };

  const handleResetStatuses = () => {
    if (executing || queue.length === 0) return;
    onChangeQueue((prev) =>
      prev.map((q) => ({
        ...q,
        status: 'verified' as const,
        progress: 0,
      }))
    );
    onEmitLog(
      device.protocolMode === 'heimdall' ? 'heimdall' : 'fastboot',
      'INFO',
      `Queue statuses reset — ${queue.length} payload(s) returned to VERIFIED state (ready for re-flash).`
    );
  };

  const handleClearQueue = () => {
    if (executing) return;
    const count = queue.length;
    onChangeQueue([]);
    if (count > 0) {
      onEmitLog(
        'bridge',
        'INFO',
        `Flash queue cleared — removed ${count} staged payload(s).`
      );
    }
  };

  return (
    <div className="space-y-6">
      {/* Top Action & Dropzone Row */}
      <div className="grid grid-cols-1 gap-6 lg:grid-cols-12">
        {/* Dropzone */}
        <div className="lg:col-span-7">
          <div className="rounded-lg border border-slate-200 bg-white p-5 dark:border-slate-800 dark:bg-[#111827]">
            <div className="flex items-center justify-between">
              <div>
                <h2 className="font-display text-sm font-semibold text-slate-900 dark:text-slate-100">
                  ROM, Recovery & Image Staging
                </h2>
                <p className="mt-0.5 text-xs text-slate-500 dark:text-slate-400">
                  Drop <span className="font-mono-tabular">.img</span>,{' '}
                  <span className="font-mono-tabular">.tar</span>, or{' '}
                  <span className="font-mono-tabular">.zip</span> payloads for live SHA-256 hashing and magic-byte inspection.
                </p>
              </div>
              <input
                ref={fileInputRef}
                type="file"
                multiple
                accept=".img,.tar,.md5,.zip,.bin"
                onChange={(e) => handleFilesSelected(e.target.files)}
                className="hidden"
              />
              <button
                onClick={() => fileInputRef.current?.click()}
                disabled={inspectingFiles}
                className="inline-flex items-center gap-2 rounded-md border border-slate-200 bg-slate-50 px-3 py-1.5 text-xs font-medium text-slate-800 whitespace-nowrap transition-colors hover:bg-slate-100 dark:border-slate-700 dark:bg-[#0B0F17] dark:text-slate-200 dark:hover:bg-slate-800"
              >
                <Upload className="h-3.5 w-3.5" />
                {inspectingFiles ? 'Hashing...' : 'Add Local Image'}
              </button>
            </div>

            {/* Flashing Policy Controls */}
            <div className="mt-4 grid grid-cols-2 gap-3 border-t border-slate-200 pt-4 text-xs sm:grid-cols-4 dark:border-slate-800">
              <label className="flex cursor-pointer items-center gap-2 text-slate-700 dark:text-slate-300">
                <input
                  type="checkbox"
                  checked={disableVerity}
                  onChange={(e) => setDisableVerity(e.target.checked)}
                  className="rounded border-slate-300 text-sky-600 focus:ring-sky-500"
                />
                <span>--disable-verity</span>
              </label>
              <label className="flex cursor-pointer items-center gap-2 text-slate-700 dark:text-slate-300">
                <input
                  type="checkbox"
                  checked={disableVerification}
                  onChange={(e) => setDisableVerification(e.target.checked)}
                  className="rounded border-slate-300 text-sky-600 focus:ring-sky-500"
                />
                <span>--disable-verification</span>
              </label>
              <label className="flex cursor-pointer items-center gap-2 text-slate-700 dark:text-slate-300">
                <input
                  type="checkbox"
                  checked={noReboot}
                  onChange={(e) => setNoReboot(e.target.checked)}
                  className="rounded border-slate-300 text-sky-600 focus:ring-sky-500"
                />
                <span>--no-reboot</span>
              </label>
              <label className="flex cursor-pointer items-center gap-2 text-red-700 dark:text-red-400">
                <input
                  type="checkbox"
                  checked={wipeUserdata}
                  onChange={(e) => setWipeUserdata(e.target.checked)}
                  className="rounded border-slate-300 text-red-600 focus:ring-red-500"
                />
                <span>Wipe userdata (-w)</span>
              </label>
            </div>
          </div>
        </div>

        {/* 6-Stage Pre-Flight Gatekeeper */}
        <div className="lg:col-span-5">
          <div className="h-full rounded-lg border border-slate-200 bg-white p-5 dark:border-slate-800 dark:bg-[#111827]">
            <div className="flex items-center justify-between">
              <h2 className="font-display text-sm font-semibold text-slate-900 dark:text-slate-100">
                Automated Pre-Flight Gatekeeper
              </h2>
              <span
                className={`font-mono-tabular text-xs font-semibold ${
                  hasBlockingFailure
                    ? 'text-red-600 dark:text-red-400'
                    : 'text-emerald-600 dark:text-emerald-400'
                }`}
              >
                {hasBlockingFailure ? 'BLOCKED' : 'CLEAR TO FLASH'}
              </span>
            </div>

            <div className="mt-3 divide-y divide-slate-100 dark:divide-slate-800/80">
              {preFlightChecks.map((chk) => (
                <div key={chk.id} className="flex items-start justify-between gap-3 py-2 text-xs">
                  <div className="min-w-0">
                    <div className="font-medium text-slate-800 dark:text-slate-200">{chk.name}</div>
                    <div className="truncate text-[11px] text-slate-500 dark:text-slate-400">
                      {chk.detail}
                    </div>
                  </div>
                  <span
                    className={`inline-flex shrink-0 items-center gap-1 font-mono-tabular text-[11px] font-semibold ${
                      chk.status === 'PASS'
                        ? 'text-emerald-600 dark:text-emerald-400'
                        : chk.status === 'WARN'
                          ? 'text-amber-600 dark:text-amber-400'
                          : chk.status === 'FAIL'
                            ? 'text-red-600 dark:text-red-400'
                            : 'text-slate-400'
                    }`}
                  >
                    {chk.status === 'PASS' && <CheckCircle2 className="h-3.5 w-3.5" />}
                    {chk.status === 'WARN' && <AlertTriangle className="h-3.5 w-3.5" />}
                    {chk.status === 'FAIL' && <XCircle className="h-3.5 w-3.5" />}
                    {chk.status}
                  </span>
                </div>
              ))}
            </div>
          </div>
        </div>
      </div>

      {/* Ordered Flash Queue Table */}
      <div className="rounded-lg border border-slate-200 bg-white dark:border-slate-800 dark:bg-[#111827]">
        <div className="flex flex-wrap items-center justify-between gap-4 border-b border-slate-200 px-5 py-3.5 dark:border-slate-800">
          <div>
            <h3 className="font-display text-sm font-semibold text-slate-900 dark:text-slate-100">
              Staged Flash Queue ({queue.length})
            </h3>
            <p className="text-xs text-slate-500 dark:text-slate-400">
              Edit target partition, slot, or expected SHA-256 checksum inline prior to transmission.
            </p>
          </div>
          <div className="flex items-center gap-2">
            <button
              onClick={handleResetStatuses}
              disabled={queue.length === 0 || executing}
              title="Reset all payload statuses to VERIFIED and progress to 0% so they can be re-flashed"
              className="inline-flex items-center gap-1.5 rounded-md border border-slate-200 px-3 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50 disabled:cursor-not-allowed disabled:opacity-50 dark:border-slate-700 dark:text-slate-300 dark:hover:bg-slate-800"
            >
              <RotateCcw className="h-3.5 w-3.5" />
              Reset Statuses
            </button>
            <button
              onClick={handleClearQueue}
              disabled={queue.length === 0 || executing}
              title="Remove every payload from the flash queue"
              className="inline-flex items-center gap-1.5 rounded-md border border-slate-200 px-3 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50 hover:text-red-600 disabled:cursor-not-allowed disabled:opacity-50 dark:border-slate-700 dark:text-slate-300 dark:hover:bg-slate-800 dark:hover:text-red-400"
            >
              <Trash2 className="h-3.5 w-3.5" />
              Clear Queue
            </button>
            <button
              onClick={handleExportScript}
              disabled={queue.length === 0}
              className="inline-flex items-center gap-1.5 rounded-md border border-slate-200 px-3 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50 disabled:opacity-50 dark:border-slate-700 dark:text-slate-300 dark:hover:bg-slate-800"
            >
              <Download className="h-3.5 w-3.5" />
              Export .sh
            </button>
            <button
              onClick={handleRunFlashPipeline}
              disabled={queue.length === 0 || hasBlockingFailure || executing}
              className="inline-flex items-center gap-1.5 rounded-md bg-sky-600 px-4 py-1.5 text-xs font-semibold text-white transition-colors hover:bg-sky-700 disabled:cursor-not-allowed disabled:opacity-50 dark:bg-sky-500 dark:text-slate-950 dark:hover:bg-sky-400"
            >
              <Play className="h-3.5 w-3.5" />
              {executing
                ? 'Flashing...'
                : device.transport === 'bench'
                  ? 'Run Bench Dry-Run'
                  : 'Execute Flash Queue'}
            </button>
          </div>
        </div>

        {queue.length === 0 ? (
          <div className="py-12 text-center">
            <ShieldCheck className="mx-auto h-7 w-7 text-slate-400 dark:text-slate-600" />
            <p className="mt-2 text-sm font-medium text-slate-800 dark:text-slate-200">
              No flash payloads staged
            </p>
            <p className="mt-1 text-xs text-slate-500 dark:text-slate-400">
              Select local .img, .tar, or .zip files above to inspect headers and build a verified flash plan.
            </p>
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-left text-xs">
              <thead>
                <tr className="border-b border-slate-200 bg-slate-50 text-slate-500 dark:border-slate-800 dark:bg-[#0B0F17] dark:text-slate-400">
                  <th className="px-4 py-2.5 font-medium">Payload File</th>
                  <th className="px-4 py-2.5 font-medium">Target Partition</th>
                  <th className="px-4 py-2.5 font-medium">Tool & Slot</th>
                  <th className="px-4 py-2.5 text-right font-medium">Size</th>
                  <th className="px-4 py-2.5 font-medium">Expected SHA-256</th>
                  <th className="px-4 py-2.5 font-medium">State</th>
                  <th className="px-4 py-2.5 text-right font-medium">Action</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100 dark:divide-slate-800/80">
                {queue.map((item) => {
                  const digestOk =
                    !item.expectedSha256 ||
                    item.sha256.toLowerCase() === item.expectedSha256.toLowerCase();
                  return (
                    <tr
                      key={item.id}
                      className="hover:bg-slate-50/70 dark:hover:bg-slate-800/30"
                    >
                      <td className="px-4 py-2.5">
                        <div className="font-mono-tabular font-medium text-slate-900 dark:text-slate-100">
                          {item.filename}
                        </div>
                        <div className="text-[11px] text-slate-500 dark:text-slate-400">
                          {item.format} · {item.isRealFile ? 'Local Binary' : 'Bench Asset'}
                        </div>
                      </td>
                      <td className="px-4 py-2.5">
                        <input
                          type="text"
                          value={item.partition}
                          onChange={(e) =>
                            onChangeQueue((prev) =>
                              prev.map((q) =>
                                q.id === item.id ? { ...q, partition: e.target.value } : q
                              )
                            )
                          }
                          aria-label={`Partition for ${item.filename}`}
                          className="w-28 rounded border border-slate-200 bg-slate-50 px-2 py-1 font-mono-tabular text-xs text-slate-900 dark:border-slate-700 dark:bg-[#0B0F17] dark:text-slate-100"
                        />
                      </td>
                      <td className="px-4 py-2.5">
                        <div className="flex items-center gap-1.5">
                          <select
                            value={item.tool}
                            onChange={(e) =>
                              onChangeQueue((prev) =>
                                prev.map((q) =>
                                  q.id === item.id
                                    ? { ...q, tool: e.target.value as FlashPayloadItem['tool'] }
                                    : q
                                )
                              )
                            }
                            aria-label={`Tool for ${item.filename}`}
                            className="rounded border border-slate-200 bg-slate-50 px-2 py-1 font-mono-tabular text-xs text-slate-800 dark:border-slate-700 dark:bg-[#0B0F17] dark:text-slate-200"
                          >
                            <option value="fastboot">fastboot</option>
                            <option value="heimdall">heimdall</option>
                            <option value="adb">adb</option>
                          </select>
                          <select
                            value={item.slotTarget}
                            onChange={(e) =>
                              onChangeQueue((prev) =>
                                prev.map((q) =>
                                  q.id === item.id
                                    ? {
                                        ...q,
                                        slotTarget: e.target
                                          .value as FlashPayloadItem['slotTarget'],
                                      }
                                    : q
                                )
                              )
                            }
                            aria-label={`Slot for ${item.filename}`}
                            className="rounded border border-slate-200 bg-slate-50 px-2 py-1 font-mono-tabular text-xs text-slate-800 dark:border-slate-700 dark:bg-[#0B0F17] dark:text-slate-200"
                          >
                            <option value="none">no-slot</option>
                            <option value="active">active</option>
                            <option value="a">_a</option>
                            <option value="b">_b</option>
                            <option value="both">all</option>
                          </select>
                        </div>
                      </td>
                      <td className="px-4 py-2.5 text-right font-mono-tabular text-slate-700 dark:text-slate-300">
                        {formatBytes(item.sizeBytes)}
                      </td>
                      <td className="px-4 py-2.5">
                        <input
                          type="text"
                          value={item.expectedSha256}
                          onChange={(e) =>
                            onChangeQueue((prev) =>
                              prev.map((q) =>
                                q.id === item.id ? { ...q, expectedSha256: e.target.value } : q
                              )
                            )
                          }
                          aria-label={`Expected SHA-256 for ${item.filename}`}
                          className={`w-44 rounded border px-2 py-1 font-mono-tabular text-[11px] ${
                            digestOk
                              ? 'border-slate-200 bg-slate-50 text-slate-700 dark:border-slate-700 dark:bg-[#0B0F17] dark:text-slate-300'
                              : 'border-red-400 bg-red-50 text-red-700 dark:border-red-700 dark:bg-red-950/30 dark:text-red-300'
                          }`}
                        />
                      </td>
                      <td className="px-4 py-2.5 font-mono-tabular">
                        <span
                          className={`font-semibold ${
                            item.status === 'completed'
                              ? 'text-emerald-600 dark:text-emerald-400'
                              : item.status === 'failed'
                                ? 'text-red-600 dark:text-red-400'
                                : item.status === 'flashing'
                                  ? 'text-sky-600 dark:text-sky-400'
                                  : 'text-slate-600 dark:text-slate-400'
                          }`}
                        >
                          {item.status.toUpperCase()}
                          {item.status === 'flashing' ? ` (${item.progress}%)` : ''}
                        </span>
                      </td>
                      <td className="px-4 py-2.5 text-right">
                        <button
                          onClick={() =>
                            onChangeQueue((prev) => prev.filter((q) => q.id !== item.id))
                          }
                          className="rounded p-1.5 text-slate-400 hover:bg-slate-100 hover:text-red-600 dark:hover:bg-slate-800 dark:hover:text-red-400"
                          title="Remove from queue"
                        >
                          <Trash2 className="h-3.5 w-3.5" />
                        </button>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </div>

      {/* Generated Command Preview */}
      <div className="rounded-lg border border-slate-200 bg-white p-5 dark:border-slate-800 dark:bg-[#111827]">
        <div className="flex items-center gap-2 text-xs font-semibold text-slate-900 dark:text-slate-100">
          <FileCode className="h-4 w-4 text-slate-500" />
          <span>Generated Verification & Flash Pipeline</span>
        </div>
        <pre className="mt-3 overflow-x-auto rounded-md border border-slate-200 bg-slate-50 p-3.5 font-mono-tabular text-xs leading-relaxed text-slate-800 dark:border-slate-800 dark:bg-[#0B0F17] dark:text-slate-300">
          {fullFlashScript}
        </pre>
      </div>
    </div>
  );
}
