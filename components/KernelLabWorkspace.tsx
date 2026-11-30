'use client';

import React, { useMemo, useRef, useState } from 'react';
import {
  Upload,
  Cpu,
  Download,
  Copy,
  Check,
  Plus,
  FileDiff,
  Terminal,
  AlertTriangle,
} from 'lucide-react';
import {
  BootImageHeader,
  DeviceState,
  KconfigValue,
  KernelSymbol,
} from '@/lib/types';
import { formatBytes, parseBootImage } from '@/lib/parsers';

interface KernelLabWorkspaceProps {
  device: DeviceState;
  bootHeader: BootImageHeader | null;
  onChangeBootHeader: (header: BootImageHeader) => void;
  symbols: KernelSymbol[];
  onChangeSymbols: React.Dispatch<React.SetStateAction<KernelSymbol[]>>;
  onEmitLog: (
    source: 'adb' | 'fastboot' | 'heimdall' | 'dmesg' | 'bridge',
    level: 'INFO' | 'WARN' | 'ERR' | 'USB',
    line: string
  ) => void;
}

export default function KernelLabWorkspace({
  device,
  bootHeader,
  onChangeBootHeader,
  symbols,
  onChangeSymbols,
  onEmitLog,
}: KernelLabWorkspaceProps) {
  const bootFileRef = useRef<HTMLInputElement>(null);
  const [parseError, setParseError] = useState('');
  const [editedCmdline, setEditedCmdline] = useState(bootHeader?.cmdline ?? '');
  const [symbolFilter, setSymbolFilter] = useState('');
  const [categoryFilter, setCategoryFilter] = useState<string>('ALL');
  const [newSymbolName, setNewSymbolName] = useState('CONFIG_');
  const [newSymbolVal, setNewSymbolVal] = useState<KconfigValue>('y');
  const [copiedKey, setCopiedKey] = useState<string | null>(null);
  const [archTarget, setArchTarget] = useState<'arm64' | 'arm'>('arm64');
  const [clangToolchain, setClangToolchain] = useState('LLVM=1 LLVM_IAS=1');

  // Sync cmdline when bootHeader swaps from profile switch
  const currentCmdline = editedCmdline || bootHeader?.cmdline || '';

  const handleUploadBootImg = async (file: File | undefined) => {
    if (!file) return;
    setParseError('');
    try {
      const buf = await file.arrayBuffer();
      const parsed = await parseBootImage(buf, file.name, 'uploaded-binary');
      onChangeBootHeader(parsed);
      setEditedCmdline(parsed.cmdline);
      onEmitLog(
        'fastboot',
        'INFO',
        `Parsed ${file.name}: ANDROID! v${parsed.headerVersion}, page=${parsed.pageSize}B, kernel=${formatBytes(parsed.kernelSize)}, OS=${parsed.osVersionDecoded}`
      );
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Failed to parse boot.img binary.';
      setParseError(msg);
      onEmitLog('fastboot', 'ERR', `boot.img binary inspection failed: ${msg}`);
    }
  };

  const modifiedSymbols = useMemo(
    () => symbols.filter((s) => s.currentValue !== s.targetValue),
    [symbols]
  );

  const filteredSymbols = useMemo(() => {
    const q = symbolFilter.trim().toLowerCase();
    return symbols.filter((s) => {
      const catOk = categoryFilter === 'ALL' || s.category === categoryFilter;
      const textOk =
        !q || s.symbol.toLowerCase().includes(q) || s.description.toLowerCase().includes(q);
      return catOk && textOk;
    });
  }, [symbols, symbolFilter, categoryFilter]);

  const formatKconfigLine = (sym: string, val: KconfigValue): string => {
    if (val === 'n') return `# ${sym} is not set`;
    return `${sym}=${val}`;
  };

  const unifiedDiff = useMemo(() => {
    const lines = [
      `--- a/arch/${archTarget}/configs/${device.codename}_defconfig`,
      `+++ b/arch/${archTarget}/configs/${device.codename}_defconfig`,
      `@@ -1,${modifiedSymbols.length || 1} +1,${modifiedSymbols.length || 1} @@`,
    ];
    if (modifiedSymbols.length === 0 && currentCmdline === (bootHeader?.cmdline ?? '')) {
      lines.push('# No symbol or cmdline modifications staged.');
    } else {
      for (const s of modifiedSymbols) {
        lines.push(`-${formatKconfigLine(s.symbol, s.currentValue)}`);
        lines.push(`+${formatKconfigLine(s.symbol, s.targetValue)}`);
      }
      if (bootHeader && currentCmdline !== bootHeader.cmdline) {
        lines.push(`-# boot_cmdline: ${bootHeader.cmdline}`);
        lines.push(`+# boot_cmdline: ${currentCmdline}`);
      }
    }
    return lines.join('\n');
  }, [modifiedSymbols, archTarget, device.codename, currentCmdline, bootHeader]);

  const compileAndRepackScript = useMemo(() => {
    const hdrVer = bootHeader?.headerVersion ?? 2;
    const pageSz = bootHeader?.pageSize ?? 4096;
    const flashCmd =
      device.protocolMode === 'heimdall'
        ? `heimdall flash --BOOT boot-${device.codename}-patched.img --no-reboot`
        : `fastboot flash boot boot-${device.codename}-patched.img`;

    return [
      '#!/usr/bin/env bash',
      'set -euo pipefail',
      `# Target: ${device.label} · Kernel: ${device.kernelRelease}`,
      '',
      '# 1. Unpack reference boot image',
      `mkdir -p out_boot && unpackbootimg --boot_img ${bootHeader?.filename ?? 'boot.img'} --out out_boot`,
      '',
      '# 2. Apply defconfig fragment overrides & rebuild kernel',
      `make O=out ARCH=${archTarget} ${clangToolchain} ${device.codename}_defconfig`,
      ...modifiedSymbols.map((s) =>
        s.targetValue === 'n'
          ? `scripts/config --file out/.config --disable ${s.symbol.replace(/^CONFIG_/, '')}`
          : s.targetValue === 'm'
            ? `scripts/config --file out/.config --module ${s.symbol.replace(/^CONFIG_/, '')}`
            : `scripts/config --file out/.config --enable ${s.symbol.replace(/^CONFIG_/, '')}`
      ),
      `make O=out ARCH=${archTarget} ${clangToolchain} olddefconfig`,
      `make -j"$(nproc)" O=out ARCH=${archTarget} ${clangToolchain} Image.gz`,
      '',
      '# 3. Repack compliant Android boot image',
      `mkbootimg \\`,
      `  --kernel out/arch/${archTarget}/boot/Image.gz \\`,
      `  --ramdisk out_boot/ramdisk \\`,
      ...(hdrVer <= 2 ? [`  --dtb out_boot/dtb \\`, `  --pagesize ${pageSz} \\`] : []),
      `  --header_version ${hdrVer} \\`,
      `  --cmdline "${currentCmdline}" \\`,
      `  -o boot-${device.codename}-patched.img`,
      '',
      '# 4. Flash patched image',
      flashCmd,
    ].join('\n');
  }, [bootHeader, device, archTarget, clangToolchain, modifiedSymbols, currentCmdline]);

  const handleCopy = async (key: string, text: string) => {
    await navigator.clipboard.writeText(text);
    setCopiedKey(key);
    setTimeout(() => setCopiedKey(null), 1600);
  };

  const handleDownloadText = (filename: string, text: string) => {
    const blob = new Blob([text], { type: 'text/plain;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = filename;
    a.click();
    URL.revokeObjectURL(url);
  };

  const handleAddSymbol = (e: React.FormEvent) => {
    e.preventDefault();
    const sym = newSymbolName.trim().toUpperCase();
    if (!sym.startsWith('CONFIG_') || sym.length < 8) return;
    if (symbols.some((s) => s.symbol === sym)) return;
    onChangeSymbols((prev) => [
      {
        symbol: sym,
        category: 'Core',
        currentValue: 'n',
        targetValue: newSymbolVal,
        description: 'Custom user-added Kconfig symbol override.',
      },
      ...prev,
    ]);
    setNewSymbolName('CONFIG_');
  };

  return (
    <div className="space-y-6">
      {/* Boot Image Binary Header Inspector */}
      <div className="rounded-lg border border-slate-200 bg-white p-5 dark:border-slate-800 dark:bg-[#111827]">
        <div className="flex flex-wrap items-center justify-between gap-4">
          <div>
            <h2 className="font-display text-sm font-semibold text-slate-900 dark:text-slate-100">
              Android Boot Image Inspector (<span className="font-mono-tabular">ANDROID!</span> v0–v4)
            </h2>
            <p className="mt-0.5 text-xs text-slate-500 dark:text-slate-400">
              Drop a real <span className="font-mono-tabular">boot.img</span> or{' '}
              <span className="font-mono-tabular">init_boot.img</span> to decode page sizes, OS patch levels, memory offsets, and kernel cmdline.
            </p>
          </div>
          <div className="flex items-center gap-2">
            <input
              ref={bootFileRef}
              type="file"
              accept=".img,.bin"
              onChange={(e) => handleUploadBootImg(e.target.files?.[0])}
              className="hidden"
            />
            <button
              onClick={() => bootFileRef.current?.click()}
              className="inline-flex items-center gap-1.5 rounded-md bg-sky-600 px-3.5 py-1.5 text-xs font-semibold text-white hover:bg-sky-700 dark:bg-sky-500 dark:text-slate-950 dark:hover:bg-sky-400"
            >
              <Upload className="h-3.5 w-3.5" />
              Inspect Local boot.img
            </button>
          </div>
        </div>

        {parseError && (
          <div className="mt-3 flex items-center gap-2 rounded-md border border-red-200 bg-red-50 p-3 text-xs text-red-700 dark:border-red-900/60 dark:bg-red-950/40 dark:text-red-300">
            <AlertTriangle className="h-4 w-4 shrink-0" />
            <span>{parseError}</span>
          </div>
        )}

        {bootHeader && (
          <div className="mt-4 space-y-4 border-t border-slate-200 pt-4 dark:border-slate-800">
            <div className="grid grid-cols-2 gap-4 text-xs sm:grid-cols-3 lg:grid-cols-6">
              <div>
                <div className="text-slate-500 dark:text-slate-400">Image File</div>
                <div className="mt-0.5 truncate font-mono-tabular font-semibold text-slate-900 dark:text-slate-100">
                  {bootHeader.filename}
                </div>
              </div>
              <div>
                <div className="text-slate-500 dark:text-slate-400">Header / Page</div>
                <div className="mt-0.5 font-mono-tabular font-semibold text-slate-900 dark:text-slate-100">
                  v{bootHeader.headerVersion} · {bootHeader.pageSize} B
                </div>
              </div>
              <div>
                <div className="text-slate-500 dark:text-slate-400">Kernel Size</div>
                <div className="mt-0.5 font-mono-tabular font-semibold text-slate-900 dark:text-slate-100">
                  {formatBytes(bootHeader.kernelSize)}
                </div>
              </div>
              <div>
                <div className="text-slate-500 dark:text-slate-400">Ramdisk / DTB</div>
                <div className="mt-0.5 font-mono-tabular font-semibold text-slate-900 dark:text-slate-100">
                  {formatBytes(bootHeader.ramdiskSize)} / {formatBytes(bootHeader.dtbSize)}
                </div>
              </div>
              <div>
                <div className="text-slate-500 dark:text-slate-400">OS / Patch Level</div>
                <div className="mt-0.5 font-mono-tabular font-semibold text-slate-900 dark:text-slate-100">
                  {bootHeader.osVersionDecoded} · {bootHeader.securityPatchDecoded}
                </div>
              </div>
              <div>
                <div className="text-slate-500 dark:text-slate-400">Board / Addr</div>
                <div className="mt-0.5 truncate font-mono-tabular font-semibold text-slate-900 dark:text-slate-100">
                  {bootHeader.boardName} · {bootHeader.kernelAddr}
                </div>
              </div>
            </div>

            {/* Kernel Cmdline Patch Editor */}
            <div>
              <div className="flex items-center justify-between text-xs">
                <label
                  htmlFor="boot-cmdline-input"
                  className="font-medium text-slate-700 dark:text-slate-300"
                >
                  Kernel Boot Command Line (<span className="font-mono-tabular">cmdline</span>)
                </label>
                {currentCmdline !== bootHeader.cmdline && (
                  <button
                    onClick={() => setEditedCmdline(bootHeader.cmdline)}
                    className="text-sky-600 hover:underline dark:text-sky-400"
                  >
                    Revert to Original
                  </button>
                )}
              </div>
              <textarea
                id="boot-cmdline-input"
                rows={2}
                value={currentCmdline}
                onChange={(e) => setEditedCmdline(e.target.value)}
                className="mt-1.5 w-full rounded-md border border-slate-200 bg-slate-50 p-2.5 font-mono-tabular text-xs text-slate-900 focus:border-sky-500 focus:outline-none dark:border-slate-700 dark:bg-[#0B0F17] dark:text-slate-100"
              />
            </div>
          </div>
        )}
      </div>

      {/* Kconfig Defconfig Symbol Editor */}
      <div className="grid grid-cols-1 gap-6 lg:grid-cols-12">
        <div className="lg:col-span-7">
          <div className="rounded-lg border border-slate-200 bg-white dark:border-slate-800 dark:bg-[#111827]">
            <div className="flex flex-wrap items-center justify-between gap-3 border-b border-slate-200 px-4 py-3 dark:border-slate-800">
              <div className="flex items-center gap-2">
                <Cpu className="h-4 w-4 text-slate-500" />
                <h3 className="font-display text-sm font-semibold text-slate-900 dark:text-slate-100">
                  Kernel Kconfig / defconfig Editor ({modifiedSymbols.length} modified)
                </h3>
              </div>
              <div className="flex items-center gap-2">
                <select
                  value={categoryFilter}
                  onChange={(e) => setCategoryFilter(e.target.value)}
                  aria-label="Filter Kconfig category"
                  className="rounded border border-slate-200 bg-slate-50 px-2 py-1 text-xs text-slate-800 dark:border-slate-700 dark:bg-[#0B0F17] dark:text-slate-200"
                >
                  <option value="ALL">All Subsystems</option>
                  <option value="Core">Core</option>
                  <option value="Filesystem">Filesystem</option>
                  <option value="Networking">Networking</option>
                  <option value="Debugging">Debugging</option>
                  <option value="Security">Security</option>
                  <option value="USB/Gadget">USB/Gadget</option>
                </select>
                <input
                  type="text"
                  value={symbolFilter}
                  onChange={(e) => setSymbolFilter(e.target.value)}
                  placeholder="Search CONFIG_..."
                  className="w-40 rounded border border-slate-200 bg-slate-50 px-2.5 py-1 text-xs text-slate-900 dark:border-slate-700 dark:bg-[#0B0F17] dark:text-slate-100"
                />
              </div>
            </div>

            {/* Add custom symbol bar */}
            <form
              onSubmit={handleAddSymbol}
              className="flex flex-wrap items-center gap-2 border-b border-slate-200 bg-slate-50/70 px-4 py-2.5 text-xs dark:border-slate-800 dark:bg-[#0B0F17]"
            >
              <input
                type="text"
                value={newSymbolName}
                onChange={(e) => setNewSymbolName(e.target.value)}
                placeholder="CONFIG_CUSTOM_OPTION"
                className="flex-1 rounded border border-slate-200 bg-white px-2.5 py-1 font-mono-tabular text-xs text-slate-900 dark:border-slate-700 dark:bg-[#111827] dark:text-slate-100"
              />
              <select
                value={newSymbolVal}
                onChange={(e) => setNewSymbolVal(e.target.value as KconfigValue)}
                aria-label="New symbol target value"
                className="rounded border border-slate-200 bg-white px-2 py-1 font-mono-tabular text-xs text-slate-800 dark:border-slate-700 dark:bg-[#111827] dark:text-slate-200"
              >
                <option value="y">=y (built-in)</option>
                <option value="m">=m (module)</option>
                <option value="n">unset</option>
              </select>
              <button
                type="submit"
                className="inline-flex items-center gap-1 rounded bg-slate-900 px-2.5 py-1 font-medium text-white hover:bg-slate-800 dark:bg-slate-100 dark:text-slate-900 dark:hover:bg-slate-200"
              >
                <Plus className="h-3.5 w-3.5" />
                Add Symbol
              </button>
            </form>

            {/* Symbol rows */}
            <div className="max-h-[420px] divide-y divide-slate-100 overflow-y-auto dark:divide-slate-800/80">
              {filteredSymbols.map((sym) => {
                const changed = sym.currentValue !== sym.targetValue;
                return (
                  <div
                    key={sym.symbol}
                    className={`flex items-start justify-between gap-4 px-4 py-3 text-xs ${
                      changed ? 'bg-sky-50/40 dark:bg-sky-950/15' : ''
                    }`}
                  >
                    <div className="min-w-0">
                      <div className="flex items-center gap-2">
                        <span className="font-mono-tabular font-semibold text-slate-900 dark:text-slate-100">
                          {sym.symbol}
                        </span>
                        <span className="text-[11px] text-slate-500 dark:text-slate-400">
                          {sym.category}
                        </span>
                        {changed && (
                          <span className="font-mono-tabular text-[11px] font-semibold text-sky-600 dark:text-sky-400">
                            MODIFIED
                          </span>
                        )}
                      </div>
                      <p className="mt-0.5 text-[11px] leading-relaxed text-slate-600 dark:text-slate-400">
                        {sym.description}
                      </p>
                      {sym.dependencies && (
                        <p className="mt-0.5 font-mono-tabular text-[10px] text-slate-400">
                          Depends: {sym.dependencies.join(', ')}
                        </p>
                      )}
                    </div>

                    <div className="flex shrink-0 items-center gap-1 rounded bg-slate-100 p-0.5 dark:bg-[#0B0F17]">
                      {(['y', 'm', 'n'] as KconfigValue[]).map((val) => (
                        <button
                          key={val}
                          onClick={() =>
                            onChangeSymbols((prev) =>
                              prev.map((item) =>
                                item.symbol === sym.symbol ? { ...item, targetValue: val } : item
                              )
                            )
                          }
                          className={`rounded px-2 py-1 font-mono-tabular text-[11px] font-semibold transition-colors ${
                            sym.targetValue === val
                              ? val === 'n'
                                ? 'bg-white text-slate-700 shadow-xs dark:bg-[#1A2234] dark:text-slate-300'
                                : 'bg-sky-600 text-white shadow-xs dark:bg-sky-500 dark:text-slate-950'
                              : 'text-slate-500 hover:text-slate-900 dark:text-slate-400 dark:hover:text-slate-200'
                          }`}
                        >
                          {val === 'n' ? 'off' : `=${val}`}
                        </button>
                      ))}
                    </div>
                  </div>
                );
              })}
            </div>
          </div>
        </div>

        {/* Unified Patch & Recompile Pipeline */}
        <div className="space-y-6 lg:col-span-5">
          <div className="rounded-lg border border-slate-200 bg-white p-4 dark:border-slate-800 dark:bg-[#111827]">
            <div className="flex items-center justify-between">
              <div className="flex items-center gap-2 text-xs font-semibold text-slate-900 dark:text-slate-100">
                <FileDiff className="h-4 w-4 text-slate-500" />
                <span>Generated defconfig.patch</span>
              </div>
              <div className="flex items-center gap-1.5">
                <button
                  onClick={() => handleCopy('diff', unifiedDiff)}
                  className="rounded p-1.5 text-slate-500 hover:bg-slate-100 dark:hover:bg-slate-800"
                  title="Copy patch"
                >
                  {copiedKey === 'diff' ? (
                    <Check className="h-3.5 w-3.5 text-emerald-500" />
                  ) : (
                    <Copy className="h-3.5 w-3.5" />
                  )}
                </button>
                <button
                  onClick={() => handleDownloadText(`${device.codename}-defconfig.patch`, unifiedDiff)}
                  className="rounded p-1.5 text-slate-500 hover:bg-slate-100 dark:hover:bg-slate-800"
                  title="Download .patch"
                >
                  <Download className="h-3.5 w-3.5" />
                </button>
              </div>
            </div>
            <pre className="mt-2.5 max-h-44 overflow-auto rounded border border-slate-200 bg-slate-50 p-3 font-mono-tabular text-[11px] leading-relaxed text-slate-800 dark:border-slate-800 dark:bg-[#0B0F17] dark:text-slate-300">
              {unifiedDiff}
            </pre>
          </div>

          <div className="rounded-lg border border-slate-200 bg-white p-4 dark:border-slate-800 dark:bg-[#111827]">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-2 text-xs font-semibold text-slate-900 dark:text-slate-100">
                <Terminal className="h-4 w-4 text-slate-500" />
                <span>Recompile & Repack Pipeline</span>
              </div>
              <div className="flex items-center gap-1.5">
                <select
                  value={archTarget}
                  onChange={(e) => setArchTarget(e.target.value as 'arm64' | 'arm')}
                  aria-label="Target architecture"
                  className="rounded border border-slate-200 bg-slate-50 px-2 py-1 font-mono-tabular text-[11px] dark:border-slate-700 dark:bg-[#0B0F17]"
                >
                  <option value="arm64">arm64</option>
                  <option value="arm">arm</option>
                </select>
                <select
                  value={clangToolchain}
                  onChange={(e) => setClangToolchain(e.target.value)}
                  aria-label="Compiler toolchain"
                  className="rounded border border-slate-200 bg-slate-50 px-2 py-1 font-mono-tabular text-[11px] dark:border-slate-700 dark:bg-[#0B0F17]"
                >
                  <option value="LLVM=1 LLVM_IAS=1">Clang/LLVM</option>
                  <option value="CROSS_COMPILE=aarch64-linux-gnu-">GCC Cross</option>
                </select>
                <button
                  onClick={() =>
                    handleDownloadText(`build-boot-${device.codename}.sh`, compileAndRepackScript)
                  }
                  className="inline-flex items-center gap-1 rounded bg-sky-600 px-2.5 py-1 text-[11px] font-semibold text-white hover:bg-sky-700 dark:bg-sky-500 dark:text-slate-950"
                >
                  <Download className="h-3 w-3" />
                  .sh
                </button>
              </div>
            </div>
            <pre className="mt-2.5 max-h-60 overflow-auto rounded border border-slate-200 bg-slate-50 p-3 font-mono-tabular text-[11px] leading-relaxed text-slate-800 dark:border-slate-800 dark:bg-[#0B0F17] dark:text-slate-300">
              {compileAndRepackScript}
            </pre>
          </div>
        </div>
      </div>
    </div>
  );
}
