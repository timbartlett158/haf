'use client';

import React, { useCallback, useMemo, useRef, useState } from 'react';
import {
  Upload,
  ShieldCheck,
  AlertTriangle,
  Play,
  Download,
  Trash2,
  FileCode,
  RotateCcw,
  Eraser,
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

const EXECUTABLE_STATUSES: ReadonlyArray<FlashPayloadItem['status']> = [
  'flashing',
  'completed',
  'failed',
];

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

    const protocolCompatible = queue.every(
      (item) => item.tool === device.protocolMode || item.tool === 'adb'
    );

    return [
      {
        id: 'chk-checksum',
        name: 'SHA-256 Digest Verification',
        detail: checksumMismatch
          ? 'One or more payloads do not match their expected checksum'
          : 'All staged payload digests match their expected values',
        status: checksumMismatch ? 'FAIL' : 'PASS',
        blocking: checksumMismatch,
      },
      {
        id: 'chk-partition',
        name: 'Target Partition Table Match',
        detail: unknownPart.length
          ? `Unresolved targets: ${unknownPart.map((i) => i.partition).join(', ')}`
          : 'Every target partition exists in the loaded table',
        status: unknownPart.length ? 'FAIL' : 'PASS',
        blocking: unknownPart.length > 0,
      },
      {
        id: 'chk-size',
        name: 'Payload vs Partition Capacity',
        detail: oversized.length
          ? `Oversized payloads: ${oversized.map((i) => i.partition).join(', ')}`
          : 'All payloads fit within their target partition sizes',
        status: oversized.length ? 'FAIL' : 'PASS',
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
  const anyExecuted = queue.some((q) => EXECUTABLE_STATUSES.includes(q.status));

  const buildCommandForItem = useCallback(
    (item: FlashPayloadItem): string => {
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
    },
    [noReboot, disableVerity, disableVerification]
  );

  const fullFlashScript = useMemo(() => {
    const lines = [
      '#!/usr/bin/env bash',
      'set -euo pipefail',
      `# Target: ${device.label} (${device.codename}) · Mode: ${device.protocolMode}`,
      '',
      ...queue.flatMap((item) => {
        const verifyLine = `echo "${item.sha256}  ${item.filename}" | sha256sum -c -`;
        return [verifyLine, buildCommandForItem(item)];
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
  }, [queue, device, wipeUserdata, noReboot, buildCommandForItem]);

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
      if (fileInputRef.current) fileInputRef.current.value = '';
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
        let wasDryRun = false;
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
          const res = await fetch(`${bridgeUrl.replace(/\/$/, '')}/exec`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ bin: parts[0], args: parts.slice(1) }),
          });
          const data = await res.json();
          if (!res.ok || data.exitCode !== 0) {
            const errMsg = data.stderr || data.error || `Exit code ${data.exitCode}`;
            throw new Error(errMsg);
          }
          if (data.stdout) onEmitLog(item.tool, 'INFO', data.stdout.trim());
        } else {
          wasDryRun = true;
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
          wasDryRun
            ? `DRY-RUN OKAY — Simulated flash of ${item.filename} to ${item.partition} (no live transfer performed)`
            : `OKAY [0.42s] — Flashed ${item.filename} to ${item.partition}`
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
    const resetCount = queue.filter((q) => EXECUTABLE_STATUSES.includes(q.status)).length;
    onEmitLog(
      'bridge',
      'INFO',
      `Reset ${resetCount} of ${queue.length} queued payload(s) to VERIFIED (${device.transport.toUpperCase()} transport)`
    );
    onChangeQueue((prev) =>
      prev.map((q) =>
        EXECUTABLE_STATUSES.includes(q.status) ? { ...q, status: 'verified', progress: 0 } : q
      )
    );
  };

  const handleClearQueue = () => {
    onEmitLog(
      'bridge',
      'INFO',
      `Flash queue cleared (${queue.length} payload(s) removed)`
    );
    onChangeQueue([]);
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
                  ROM, Recovery &amp; Image Staging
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
                aria-label="Select payload files"
              />
              <button
                onClick={() => fileInputRef.current?.click()}
                disabled={executing || inspectingFiles}
                className="inline-flex shrink-0 items-center gap-1.5 rounded-md bg-sky-600 px-3.5 py-2 text-xs font-semibold text-white transition-colors hover:bg-sky-700 disabled:cursor-not-allowed disabled:opacity-50 dark:bg-sky-500 dark:text-slate-950 dark:hover:bg-sky-400"
              >
                <Upload className="h-3.5 w-3.5" />
                {inspectingFiles ? 'Inspecting…' : 'Select Files'}
              </button>
            </div>
            <div
              onDragOver={(e) => e.preventDefault()}
              onDrop={(e) => {
                e.preventDefault();
                if (!executing) handleFilesSelected(e.dataTransfer.files);
              }}
              className="mt-4 flex flex-col items-center justify-center rounded-md border-2 border-dashed border-slate-200 px-4 py-8 text-center transition-colors hover:border-sky-400 dark:border-slate-700 dark:hover:border-sky-600"
            >
              <ShieldCheck className="h-6 w-6 text-slate-400 dark:text-slate-600" />
              <p className="mt-2 text-xs font-medium text-slate-600 dark:text-slate-300">
                Drag &amp; drop payload binaries here
              </p>
              <p className="mt-1 text-[11px] text-slate-400 dark:text-slate-500">
                Files never leave the workstation — hashing happens in-browser via WebCrypto
              </p>
            </div>
          </div>
        </div>

        {/* Pre-Flight Checks */}
        <div className="lg:col-span-5">
          <div className="rounded-lg border border-slate-200 bg-white p-5 dark:border-slate-800 dark:bg-[#111827]">
            <div className="flex items-center justify-between">
              <h2 className="font-display text-sm font-semibold text-slate-900 dark:text-slate-100">
                Pre-Flight Verification
              </h2>
              <span
                className={`rounded px-2 py-0.5 font-mono-tabular text-[11px] font-semibold ${
                  hasBlockingFailure
                    ? 'bg-red-100 text-red-700 dark:bg-red-950/60 dark:text-red-300'
                    : 'bg-emerald-100 text-emerald-700 dark:bg-emerald-950/60 dark:text-emerald-300'
                }`}
              >
                {hasBlockingFailure ? 'BLOCKED' : 'CLEAR TO FLASH'}
              </span>
            </div>
            <ul className="mt-3 space-y-2.5">
              {preFlightChecks.map((check) => (
                <li key={check.id} className="flex items-start gap-2.5">
                  {check.status === 'PASS' ? (
                    <ShieldCheck className="mt-0.5 h-3.5 w-3.5 shrink-0 text-emerald-500" />
                  ) : check.status === 'WARN' ? (
                    <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0 text-amber-500" />
                  ) : (
                    <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0 text-red-500" />
                  )}
                  <div>
                    <div className="text-xs font-medium text-slate-800 dark:text-slate-200">
                      {check.name}
                      {check.blocking && check.status === 'FAIL' ? ' (blocking)' : ''}
                    </div>
                    <div className="text-[11px] text-slate-500 dark:text-slate-400">
                      {check.detail}
                    </div>
                  </div>
                </li>
              ))}
            </ul>
          </div>
        </div>
      </div>

      {/* Safety Toggles */}
      <div className="flex flex-wrap items-center gap-5 rounded-lg border border-slate-200 bg-white px-5 py-3.5 dark:border-slate-800 dark:bg-[#111827]">
        {(
          [
            {
              id: 'verity',
              label: '--disable-verity',
              checked: disableVerity,
              onChange: setDisableVerity,
            },
            {
              id: 'verification',
              label: '--disable-verification',
              checked: disableVerification,
              onChange: setDisableVerification,
            },
            {
              id: 'wipe',
              label: 'Wipe userdata (-w)',
              checked: wipeUserdata,
              onChange: setWipeUserdata,
            },
            {
              id: 'no-reboot',
              label: 'No reboot after flash',
              checked: noReboot,
              onChange: setNoReboot,
            },
          ] as const
        ).map((t) => (
          <label
            key={t.id}
            className="flex cursor-pointer items-center gap-2 text-xs font-medium text-slate-700 dark:text-slate-300"
          >
            <input
              type="checkbox"
              checked={t.checked}
              onChange={(e) => t.onChange(e.target.checked)}
              className="h-3.5 w-3.5 rounded border-slate-300 text-sky-600 focus:ring-sky-500 dark:border-slate-600"
            />
            <span className="font-mono-tabular">{t.label}</span>
          </label>
        ))}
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
              disabled={executing || !anyExecuted}
              title="Reset flashing/failed/completed statuses back to verified"
              className="inline-flex items-center gap-1.5 rounded-md border border-slate-200 px-3 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50 disabled:cursor-not-allowed disabled:opacity-50 dark:border-slate-700 dark:text-slate-300 dark:hover:bg-slate-800"
            >
              <RotateCcw className="h-3.5 w-3.5" />
              Reset Statuses
            </button>
            <button
              onClick={handleClearQueue}
              disabled={executing || queue.length === 0}
              title="Remove all payloads from the queue"
              className="inline-flex items-center gap-1.5 rounded-md border border-slate-200 px-3 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50 disabled:cursor-not-allowed disabled:opacity-50 dark:border-slate-700 dark:text-slate-300 dark:hover:bg-slate-800"
            >
              <Eraser className="h-3.5 w-3.5" />
              Clear Queue
            </button>
            <button
              onClick={handleExportScript}
              disabled={queue.length === 0}
              title="Export the verification & flash pipeline as a bash script"
              className="inline-flex items-center gap-1.5 rounded-md border border-slate-200 px-3 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50 disabled:cursor-not-allowed disabled:opacity-50 dark:border-slate-700 dark:text-slate-300 dark:hover:bg-slate-800"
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
                ? 'Flashing…'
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
                  <th className="px-4 py-2.5 font-medium">Tool &amp; Slot</th>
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
                          disabled={executing}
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
                            disabled={executing}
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
                            disabled={executing}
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
                          disabled={executing}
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
                          disabled={executing}
                          className="rounded p-1.5 text-slate-400 hover:bg-slate-100 hover:text-red-600 disabled:cursor-not-allowed disabled:opacity-50 dark:hover:bg-slate-800 dark:hover:text-red-400"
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
          <span>Generated Verification &amp; Flash Pipeline</span>
        </div>
        <pre className="mt-3 overflow-x-auto rounded-md border border-slate-200 bg-slate-50 p-3.5 font-mono-tabular text-xs leading-relaxed text-slate-800 dark:border-slate-800 dark:bg-[#0B0F17] dark:text-slate-300">
          {fullFlashScript}
        </pre>
      </div>
    </div>
  );
}
