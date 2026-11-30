'use client';

import React, { useMemo, useRef, useState } from 'react';
import {
  Upload,
  Plus,
  Download,
  AlertTriangle,
  CheckCircle2,
  HardDrive,
  Search,
  Trash2,
} from 'lucide-react';
import { DeviceState, PartitionEntry } from '@/lib/types';
import {
  createSyntheticPitBuffer,
  formatBytes,
  parseGptText,
  parsePitBinary,
} from '@/lib/parsers';

interface PartitionWorkspaceProps {
  device: DeviceState;
  partitions: PartitionEntry[];
  onChangePartitions: React.Dispatch<React.SetStateAction<PartitionEntry[]>>;
  onEmitLog: (
    source: 'adb' | 'fastboot' | 'heimdall' | 'dmesg' | 'bridge',
    level: 'INFO' | 'WARN' | 'ERR' | 'USB',
    line: string
  ) => void;
}

export default function PartitionWorkspace({
  device,
  partitions,
  onChangePartitions,
  onEmitLog,
}: PartitionWorkspaceProps) {
  const pitFileRef = useRef<HTMLInputElement>(null);
  const [search, setSearch] = useState('');
  const [selectedId, setSelectedId] = useState<number | null>(partitions[0]?.id ?? null);
  const [gptImportOpen, setGptImportOpen] = useState(false);
  const [gptInput, setGptInput] = useState('');
  const [parseError, setParseError] = useState('');

  // New Partition Planner form state
  const [newName, setNewName] = useState('custom_vendor');
  const [newSizeMiB, setNewSizeMiB] = useState(128);
  const [newFs, setNewFs] = useState<PartitionEntry['filesystem']>('ext4');

  const sortedPartitions = useMemo(
    () => [...partitions].sort((a, b) => a.lbaStart - b.lbaStart),
    [partitions]
  );

  const filteredPartitions = useMemo(() => {
    const q = search.trim().toLowerCase();
    if (!q) return sortedPartitions;
    return sortedPartitions.filter(
      (p) =>
        p.name.toLowerCase().includes(q) ||
        p.flashFilename.toLowerCase().includes(q) ||
        p.filesystem.toLowerCase().includes(q)
    );
  }, [sortedPartitions, search]);

  const overlapErrors = useMemo(() => {
    const issues: string[] = [];
    for (let i = 0; i < sortedPartitions.length - 1; i++) {
      const curr = sortedPartitions[i];
      const next = sortedPartitions[i + 1];
      const currEnd = curr.lbaStart + curr.lbaCount - 1;
      if (currEnd >= next.lbaStart) {
        issues.push(
          `LBA overlap: ${curr.name} ends at ${currEnd} >= ${next.name} start ${next.lbaStart}`
        );
      }
    }
    return issues;
  }, [sortedPartitions]);

  const totalAllocatedBytes = useMemo(
    () => sortedPartitions.reduce((acc, p) => acc + p.sizeBytes, 0),
    [sortedPartitions]
  );

  const selectedPartition =
    sortedPartitions.find((p) => p.id === selectedId) ?? sortedPartitions[0] ?? null;

  const handleUploadPit = async (file: File | undefined) => {
    if (!file) return;
    setParseError('');
    try {
      const buf = await file.arrayBuffer();
      const parsed = parsePitBinary(buf);
      onChangePartitions(parsed);
      setSelectedId(parsed[0]?.id ?? null);
      onEmitLog(
        'heimdall',
        'INFO',
        `Parsed binary PIT "${file.name}": ${parsed.length} partition entries extracted.`
      );
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Failed to parse PIT binary.';
      setParseError(msg);
      onEmitLog('heimdall', 'ERR', `PIT parse error: ${msg}`);
    }
  };

  const handleImportGptText = () => {
    setParseError('');
    try {
      const parsed = parseGptText(gptInput);
      onChangePartitions(parsed);
      setSelectedId(parsed[0]?.id ?? null);
      setGptImportOpen(false);
      onEmitLog('adb', 'INFO', `Imported ${parsed.length} GPT partitions from sgdisk dump.`);
    } catch (err) {
      setParseError(err instanceof Error ? err.message : 'Failed to parse GPT text.');
    }
  };

  const handleCreatePartition = (e: React.FormEvent) => {
    e.preventDefault();
    const cleanName = newName.trim().replace(/\s+/g, '_');
    if (!cleanName || newSizeMiB <= 0) return;

    const sectorSize = sortedPartitions[0]?.sectorSize ?? 4096;
    const lastPart = sortedPartitions[sortedPartitions.length - 1];
    const nextStartRaw = lastPart ? lastPart.lbaStart + lastPart.lbaCount : 2048;
    // Align to 1 MiB boundary
    const sectorsPerMiB = (1024 * 1024) / sectorSize;
    const alignedStart = Math.ceil(nextStartRaw / sectorsPerMiB) * sectorsPerMiB;
    const lbaCount = Math.round((newSizeMiB * 1024 * 1024) / sectorSize);
    const maxId = sortedPartitions.reduce((m, p) => Math.max(m, p.id), 0);

    const created: PartitionEntry = {
      id: maxId + 1,
      name: cleanName,
      flashFilename: `${cleanName}.img`,
      pitBinaryType: 0,
      pitDeviceType: device.protocolMode === 'heimdall' ? 8 : 2,
      lbaStart: alignedStart,
      lbaCount,
      sectorSize,
      sizeBytes: lbaCount * sectorSize,
      filesystem: newFs,
      flags: ['CUSTOM', '4K_ALIGNED'],
      alignmentOk: true,
      readOnly: false,
      slot: 'common',
    };

    onChangePartitions((prev) => [...prev, created]);
    setSelectedId(created.id);
    onEmitLog(
      device.protocolMode === 'heimdall' ? 'heimdall' : 'fastboot',
      'INFO',
      `Planned partition "${created.name}" (${newSizeMiB} MiB, LBA ${alignedStart}..${alignedStart + lbaCount - 1})`
    );
  };

  const handleExportPit = () => {
    const buf = createSyntheticPitBuffer(sortedPartitions);
    const blob = new Blob([buf], { type: 'application/octet-stream' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `${device.codename}-layout.pit`;
    a.click();
    URL.revokeObjectURL(url);
  };

  const handleExportSgdiskScript = () => {
    const lines = [
      '#!/usr/bin/env bash',
      `# Partition Plan for ${device.label} (${device.codename})`,
      ...sortedPartitions.map(
        (p) =>
          `sgdisk --new=${p.id}:${p.lbaStart}:${p.lbaStart + p.lbaCount - 1} --change-name=${p.id}:"${p.name}" /dev/block/sda`
      ),
    ];
    const blob = new Blob([lines.join('\n')], { type: 'text/x-shellscript' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `${device.codename}-partitions.sh`;
    a.click();
    URL.revokeObjectURL(url);
  };

  return (
    <div className="space-y-6">
      {/* Toolbar & Importers */}
      <div className="rounded-lg border border-slate-200 bg-white p-5 dark:border-slate-800 dark:bg-[#111827]">
        <div className="flex flex-wrap items-center justify-between gap-4">
          <div>
            <h2 className="font-display text-sm font-semibold text-slate-900 dark:text-slate-100">
              PIT & GPT Partition Geometry Analyzer
            </h2>
            <p className="mt-0.5 text-xs text-slate-500 dark:text-slate-400">
              Inspect binary Samsung <span className="font-mono-tabular">.pit</span> tables or{' '}
              <span className="font-mono-tabular">sgdisk -p</span> dumps, validate 4K/1MiB LBA alignment, and stage custom partitions.
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <input
              ref={pitFileRef}
              type="file"
              accept=".pit,.bin"
              onChange={(e) => handleUploadPit(e.target.files?.[0])}
              className="hidden"
            />
            <button
              onClick={() => pitFileRef.current?.click()}
              className="inline-flex items-center gap-1.5 rounded-md border border-slate-200 px-3 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50 dark:border-slate-700 dark:text-slate-300 dark:hover:bg-slate-800"
            >
              <Upload className="h-3.5 w-3.5" />
              Load .pit Binary
            </button>
            <button
              onClick={() => setGptImportOpen((v) => !v)}
              className="inline-flex items-center gap-1.5 rounded-md border border-slate-200 px-3 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50 dark:border-slate-700 dark:text-slate-300 dark:hover:bg-slate-800"
            >
              <HardDrive className="h-3.5 w-3.5" />
              Paste sgdisk -p
            </button>
            <button
              onClick={handleExportPit}
              className="inline-flex items-center gap-1.5 rounded-md border border-slate-200 px-3 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50 dark:border-slate-700 dark:text-slate-300 dark:hover:bg-slate-800"
            >
              <Download className="h-3.5 w-3.5" />
              Export .pit
            </button>
            <button
              onClick={handleExportSgdiskScript}
              className="inline-flex items-center gap-1.5 rounded-md bg-sky-600 px-3 py-1.5 text-xs font-semibold text-white hover:bg-sky-700 dark:bg-sky-500 dark:text-slate-950 dark:hover:bg-sky-400"
            >
              <Download className="h-3.5 w-3.5" />
              Export sgdisk .sh
            </button>
          </div>
        </div>

        {parseError && (
          <div className="mt-3 rounded-md border border-red-200 bg-red-50 p-3 text-xs text-red-700 dark:border-red-900/60 dark:bg-red-950/40 dark:text-red-300">
            {parseError}
          </div>
        )}

        {gptImportOpen && (
          <div className="mt-4 space-y-2 border-t border-slate-200 pt-4 dark:border-slate-800">
            <textarea
              rows={5}
              value={gptInput}
              onChange={(e) => setGptInput(e.target.value)}
              placeholder={`Paste rows like:\n  12          131072          262143   512.0 MiB   0700  boot_a`}
              className="w-full rounded-md border border-slate-200 bg-slate-50 p-3 font-mono-tabular text-xs text-slate-900 dark:border-slate-700 dark:bg-[#0B0F17] dark:text-slate-100"
            />
            <div className="flex justify-end gap-2">
              <button
                onClick={() => setGptImportOpen(false)}
                className="rounded-md border border-slate-200 px-3 py-1.5 text-xs text-slate-600 dark:border-slate-700 dark:text-slate-300"
              >
                Cancel
              </button>
              <button
                onClick={handleImportGptText}
                className="rounded-md bg-sky-600 px-3 py-1.5 text-xs font-semibold text-white dark:bg-sky-500 dark:text-slate-950"
              >
                Parse GPT Table
              </button>
            </div>
          </div>
        )}

        {/* Proportional Block Map */}
        <div className="mt-5">
          <div className="mb-1.5 flex items-center justify-between text-xs text-slate-500 dark:text-slate-400">
            <span>Block Allocation Map ({sortedPartitions.length} entries)</span>
            <span className="font-mono-tabular">
              Total Mapped: {formatBytes(totalAllocatedBytes)}
            </span>
          </div>
          <div className="flex h-7 w-full overflow-hidden rounded-md border border-slate-200 bg-slate-100 dark:border-slate-800 dark:bg-[#0B0F17]">
            {sortedPartitions.map((p) => {
              const pct = Math.max(
                4,
                totalAllocatedBytes > 0 ? (p.sizeBytes / totalAllocatedBytes) * 100 : 10
              );
              const isSelected = selectedPartition?.id === p.id;
              return (
                <button
                  key={p.id}
                  onClick={() => setSelectedId(p.id)}
                  style={{ width: `${pct}%` }}
                  title={`${p.name} (${formatBytes(p.sizeBytes)})`}
                  className={`truncate border-r border-slate-200 px-1.5 font-mono-tabular text-[10px] font-medium transition-colors last:border-r-0 dark:border-slate-800 ${
                    isSelected
                      ? 'bg-sky-600 text-white dark:bg-sky-500 dark:text-slate-950'
                      : p.readOnly
                        ? 'bg-slate-200/80 text-slate-700 hover:bg-slate-300 dark:bg-slate-800 dark:text-slate-300'
                        : 'bg-white text-slate-800 hover:bg-sky-50 dark:bg-[#111827] dark:text-slate-200 dark:hover:bg-slate-800/80'
                  }`}
                >
                  {p.name}
                </button>
              );
            })}
          </div>
        </div>

        {/* Overlap & Alignment Check Banner */}
        <div className="mt-3 flex flex-wrap items-center justify-between gap-2 text-xs">
          {overlapErrors.length > 0 ? (
            <div className="flex items-center gap-1.5 text-red-600 dark:text-red-400">
              <AlertTriangle className="h-3.5 w-3.5" />
              <span>{overlapErrors[0]}</span>
            </div>
          ) : (
            <div className="flex items-center gap-1.5 text-emerald-600 dark:text-emerald-400">
              <CheckCircle2 className="h-3.5 w-3.5" />
              <span>Zero LBA overlaps detected across {sortedPartitions.length} partitions</span>
            </div>
          )}
          <span className="font-mono-tabular text-slate-500 dark:text-slate-400">
            Sector Size: {sortedPartitions[0]?.sectorSize ?? 4096} B
          </span>
        </div>
      </div>

      {/* Main Split: Partition Table + Inspector / Creator */}
      <div className="grid grid-cols-1 gap-6 lg:grid-cols-12">
        {/* Table */}
        <div className="lg:col-span-8">
          <div className="rounded-lg border border-slate-200 bg-white dark:border-slate-800 dark:bg-[#111827]">
            <div className="flex items-center justify-between gap-4 border-b border-slate-200 px-4 py-3 dark:border-slate-800">
              <span className="text-xs font-semibold text-slate-900 dark:text-slate-100">
                Partition Table
              </span>
              <div className="relative w-56">
                <Search className="pointer-events-none absolute top-2 left-2.5 h-3.5 w-3.5 text-slate-400" />
                <input
                  type="text"
                  value={search}
                  onChange={(e) => setSearch(e.target.value)}
                  placeholder="Filter name, image, fs..."
                  className="w-full rounded-md border border-slate-200 bg-slate-50 py-1.5 pr-3 pl-8 text-xs text-slate-900 focus:border-sky-500 focus:outline-none dark:border-slate-700 dark:bg-[#0B0F17] dark:text-slate-100"
                />
              </div>
            </div>

            <div className="overflow-x-auto">
              <table className="w-full text-left text-xs">
                <thead>
                  <tr className="border-b border-slate-200 bg-slate-50 text-slate-500 dark:border-slate-800 dark:bg-[#0B0F17] dark:text-slate-400">
                    <th className="px-3 py-2 font-medium">ID</th>
                    <th className="px-3 py-2 font-medium">Name</th>
                    <th className="px-3 py-2 font-medium">Flash File</th>
                    <th className="px-3 py-2 text-right font-medium">LBA Start</th>
                    <th className="px-3 py-2 text-right font-medium">Size</th>
                    <th className="px-3 py-2 font-medium">FS / Align</th>
                    <th className="px-3 py-2 text-right font-medium">Del</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100 dark:divide-slate-800/80">
                  {filteredPartitions.map((p) => {
                    const isSelected = selectedPartition?.id === p.id;
                    return (
                      <tr
                        key={p.id}
                        onClick={() => setSelectedId(p.id)}
                        className={`cursor-pointer transition-colors ${
                          isSelected
                            ? 'bg-sky-50/70 dark:bg-sky-950/25'
                            : 'hover:bg-slate-50 dark:hover:bg-slate-800/30'
                        }`}
                      >
                        <td className="px-3 py-2 font-mono-tabular text-slate-500">{p.id}</td>
                        <td className="px-3 py-2 font-mono-tabular font-semibold text-slate-900 dark:text-slate-100">
                          {p.name}
                        </td>
                        <td className="px-3 py-2 font-mono-tabular text-slate-600 dark:text-slate-400">
                          {p.flashFilename}
                        </td>
                        <td className="px-3 py-2 text-right font-mono-tabular text-slate-700 dark:text-slate-300">
                          {p.lbaStart.toLocaleString()}
                        </td>
                        <td className="px-3 py-2 text-right font-mono-tabular text-slate-700 dark:text-slate-300">
                          {formatBytes(p.sizeBytes)}
                        </td>
                        <td className="px-3 py-2 font-mono-tabular text-[11px]">
                          <span className="text-slate-700 dark:text-slate-300">{p.filesystem}</span>
                          <span className="mx-1 text-slate-400">·</span>
                          <span
                            className={
                              p.alignmentOk
                                ? 'text-emerald-600 dark:text-emerald-400'
                                : 'text-amber-600 dark:text-amber-400'
                            }
                          >
                            {p.alignmentOk ? '4K-OK' : 'UNALIGNED'}
                          </span>
                        </td>
                        <td className="px-3 py-2 text-right">
                          <button
                            onClick={(e) => {
                              e.stopPropagation();
                              onChangePartitions((prev) => prev.filter((item) => item.id !== p.id));
                            }}
                            disabled={p.readOnly}
                            title={p.readOnly ? 'Protected critical partition' : 'Delete planned partition'}
                            className="rounded p-1 text-slate-400 hover:bg-slate-100 hover:text-red-600 disabled:cursor-not-allowed disabled:opacity-30 dark:hover:bg-slate-800 dark:hover:text-red-400"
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
          </div>
        </div>

        {/* Right Column: Inspector + Create New Partition */}
        <div className="space-y-6 lg:col-span-4">
          {selectedPartition && (
            <div className="rounded-lg border border-slate-200 bg-white p-4 dark:border-slate-800 dark:bg-[#111827]">
              <div className="flex items-center justify-between border-b border-slate-200 pb-2.5 dark:border-slate-800">
                <h3 className="font-mono-tabular text-sm font-semibold text-slate-900 dark:text-slate-100">
                  {selectedPartition.name}
                </h3>
                <span className="font-mono-tabular text-xs text-slate-500">
                  ID #{selectedPartition.id}
                </span>
              </div>
              <dl className="mt-3 space-y-2 text-xs">
                <div className="flex justify-between">
                  <dt className="text-slate-500 dark:text-slate-400">Start LBA</dt>
                  <dd className="font-mono-tabular text-slate-900 dark:text-slate-100">
                    {selectedPartition.lbaStart.toLocaleString()}
                  </dd>
                </div>
                <div className="flex justify-between">
                  <dt className="text-slate-500 dark:text-slate-400">End LBA</dt>
                  <dd className="font-mono-tabular text-slate-900 dark:text-slate-100">
                    {(selectedPartition.lbaStart + selectedPartition.lbaCount - 1).toLocaleString()}
                  </dd>
                </div>
                <div className="flex justify-between">
                  <dt className="text-slate-500 dark:text-slate-400">Byte Offset</dt>
                  <dd className="font-mono-tabular text-slate-900 dark:text-slate-100">
                    0x{(selectedPartition.lbaStart * selectedPartition.sectorSize).toString(16)}
                  </dd>
                </div>
                <div className="flex justify-between">
                  <dt className="text-slate-500 dark:text-slate-400">Exact Bytes</dt>
                  <dd className="font-mono-tabular text-slate-900 dark:text-slate-100">
                    {selectedPartition.sizeBytes.toLocaleString()} B
                  </dd>
                </div>
                <div className="flex justify-between">
                  <dt className="text-slate-500 dark:text-slate-400">Flags</dt>
                  <dd className="font-mono-tabular text-slate-700 dark:text-slate-300">
                    {selectedPartition.flags.join(' · ')}
                  </dd>
                </div>
              </dl>
            </div>
          )}

          {/* Create Custom Partition */}
          <form
            onSubmit={handleCreatePartition}
            className="rounded-lg border border-slate-200 bg-white p-4 dark:border-slate-800 dark:bg-[#111827]"
          >
            <h3 className="font-display text-sm font-semibold text-slate-900 dark:text-slate-100">
              Create Planned Partition
            </h3>
            <p className="mt-0.5 text-xs text-slate-500 dark:text-slate-400">
              Appends an aligned 1MiB-boundary partition to the layout plan.
            </p>
            <div className="mt-3 space-y-3 text-xs">
              <div>
                <label className="block font-medium text-slate-700 dark:text-slate-300">
                  Partition Name
                </label>
                <input
                  type="text"
                  value={newName}
                  onChange={(e) => setNewName(e.target.value)}
                  className="mt-1 w-full rounded-md border border-slate-200 bg-slate-50 px-3 py-1.5 font-mono-tabular text-slate-900 dark:border-slate-700 dark:bg-[#0B0F17] dark:text-slate-100"
                />
              </div>
              <div className="grid grid-cols-2 gap-2">
                <div>
                  <label className="block font-medium text-slate-700 dark:text-slate-300">
                    Size (MiB)
                  </label>
                  <input
                    type="number"
                    min={1}
                    max={65536}
                    value={newSizeMiB}
                    onChange={(e) => setNewSizeMiB(Number(e.target.value))}
                    className="mt-1 w-full rounded-md border border-slate-200 bg-slate-50 px-3 py-1.5 font-mono-tabular text-slate-900 dark:border-slate-700 dark:bg-[#0B0F17] dark:text-slate-100"
                  />
                </div>
                <div>
                  <label className="block font-medium text-slate-700 dark:text-slate-300">
                    Filesystem
                  </label>
                  <select
                    value={newFs}
                    onChange={(e) => setNewFs(e.target.value as PartitionEntry['filesystem'])}
                    className="mt-1 w-full rounded-md border border-slate-200 bg-slate-50 px-3 py-1.5 font-mono-tabular text-slate-900 dark:border-slate-700 dark:bg-[#0B0F17] dark:text-slate-100"
                  >
                    <option value="ext4">ext4</option>
                    <option value="f2fs">f2fs</option>
                    <option value="erofs">erofs</option>
                    <option value="raw">raw</option>
                  </select>
                </div>
              </div>
              <button
                type="submit"
                className="inline-flex w-full items-center justify-center gap-1.5 rounded-md bg-sky-600 px-3 py-2 text-xs font-semibold text-white hover:bg-sky-700 dark:bg-sky-500 dark:text-slate-950 dark:hover:bg-sky-400"
              >
                <Plus className="h-3.5 w-3.5" />
                Append Aligned Partition
              </button>
            </div>
          </form>
        </div>
      </div>
    </div>
  );
}
