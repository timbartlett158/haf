import { BootImageHeader, FlashPayloadItem, PartitionEntry } from './types';

function readAscii(view: DataView, offset: number, maxLen: number): string {
  const bytes: number[] = [];
  for (let i = 0; i < maxLen && offset + i < view.byteLength; i++) {
    const b = view.getUint8(offset + i);
    if (b === 0) break;
    if (b >= 32 && b <= 126) {
      bytes.push(b);
    }
  }
  return String.fromCharCode(...bytes).trim();
}

function toHex32(val: number): string {
  return '0x' + (val >>> 0).toString(16).padStart(8, '0');
}

function decodeOsVersion(packed: number): { osVersion: string; patchLevel: string } {
  if (!packed) {
    return { osVersion: 'Unset (0x00000000)', patchLevel: 'Unset' };
  }
  const versionPart = packed >>> 11;
  const patchPart = packed & 0x7ff;

  const major = (versionPart >>> 14) & 0x7f;
  const minor = (versionPart >>> 7) & 0x7f;
  const patch = versionPart & 0x7f;

  const year = 2000 + ((patchPart >>> 4) & 0x7f);
  const month = patchPart & 0x0f;
  const monthStr = month >= 1 && month <= 12 ? String(month).padStart(2, '0') : '01';

  return {
    osVersion: `${major}.${minor}.${patch}`,
    patchLevel: `${year}-${monthStr}-05`,
  };
}

export async function computeSha256Hex(buffer: ArrayBuffer): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-256', buffer);
  const arr = Array.from(new Uint8Array(digest));
  return arr.map((b) => b.toString(16).padStart(2, '0')).join('');
}

export async function parseBootImage(
  buffer: ArrayBuffer,
  filename: string,
  source: 'uploaded-binary' | 'bench-binary' = 'uploaded-binary'
): Promise<BootImageHeader> {
  const view = new DataView(buffer);
  const sha256 = await computeSha256Hex(buffer);

  if (buffer.byteLength < 1024) {
    throw new Error('File too small to contain an Android boot.img header (< 1024 bytes).');
  }

  const magic = readAscii(view, 0, 8);
  const magicValid = magic === 'ANDROID!';

  if (!magicValid) {
    throw new Error(
      `Invalid magic bytes "${magic || 'NON-ASCII'}". Expected "ANDROID!" (0x414E44524F494421) at offset 0x00.`
    );
  }

  const kernelSize = view.getUint32(8, true);
  const word12 = view.getUint32(12, true);
  const ramdiskSize = view.getUint32(16, true);
  const word20 = view.getUint32(20, true);
  const secondSize = view.getUint32(24, true);
  const word28 = view.getUint32(28, true);
  const word32 = view.getUint32(32, true);
  const word36 = view.getUint32(36, true);
  const word40 = view.getUint32(40, true);
  const osVersionRaw = view.getUint32(44, true);

  // Detect header version v3/v4 vs v0/v1/v2
  // In v3/v4, offset 40 is header_version (3 or 4), offset 20 is os_version, offset 24 is header_size.
  // In v0/v1/v2, offset 40 is header_version (0, 1, or 2), offset 36 is page_size.
  const isV3OrV4 = word40 === 3 || word40 === 4;

  let headerVersion = word40;
  let pageSize = 4096;
  let kernelAddr = '0x00008000';
  let ramdiskAddr = '0x01000000';
  let secondAddr = '0x00f00000';
  let tagsAddr = '0x00000100';
  let dtbSize = 0;
  let dtbAddr = '0x00000000';
  let boardName = '';
  let cmdline = '';
  let extraCmdline = '';
  let actualOsVersionRaw = osVersionRaw;

  if (isV3OrV4) {
    // v3/v4 layout:
    // 0: magic[8], 8: kernel_size, 12: ramdisk_size, 16: os_version, 20: header_size, 24..39: reserved, 40: header_version, 44: cmdline[1536]
    const v3RamdiskSize = word12;
    actualOsVersionRaw = ramdiskSize;
    headerVersion = word40;
    pageSize = 4096;
    kernelAddr = 'GKI v3/v4 (vendor_boot)';
    ramdiskAddr = 'GKI v3/v4 (vendor_boot)';
    secondAddr = 'N/A';
    tagsAddr = 'N/A';
    cmdline = readAscii(view, 44, 512);
    extraCmdline = readAscii(view, 556, 1024);
    const decoded = decodeOsVersion(actualOsVersionRaw);
    return {
      filename,
      fileSizeBytes: buffer.byteLength,
      sha256,
      magic,
      magicValid,
      headerVersion,
      kernelSize,
      kernelAddr,
      ramdiskSize: v3RamdiskSize,
      ramdiskAddr,
      secondSize: 0,
      secondAddr,
      tagsAddr,
      pageSize,
      dtbSize: 0,
      dtbAddr,
      osVersionRaw: actualOsVersionRaw,
      osVersionDecoded: decoded.osVersion,
      securityPatchDecoded: decoded.patchLevel,
      boardName: 'GKI Generic Boot',
      cmdline,
      extraCmdline,
      idDigestHex: sha256.slice(0, 64),
      source,
    };
  } else {
    headerVersion = word40 <= 2 ? word40 : 0;
    kernelAddr = toHex32(word12);
    ramdiskAddr = toHex32(word20);
    secondAddr = toHex32(word28);
    tagsAddr = toHex32(word32);
    pageSize = word36 >= 2048 && word36 <= 16384 ? word36 : 4096;
    boardName = readAscii(view, 48, 16);
    cmdline = readAscii(view, 64, 512);
    extraCmdline = buffer.byteLength >= 1660 ? readAscii(view, 608, 1024) : '';

    if (headerVersion >= 2 && buffer.byteLength >= 1660) {
      dtbSize = view.getUint32(1648, true);
      const dtbLow = view.getUint32(1652, true);
      dtbAddr = toHex32(dtbLow);
    }

    const idBytes: string[] = [];
    for (let i = 576; i < 608 && i < buffer.byteLength; i++) {
      idBytes.push(view.getUint8(i).toString(16).padStart(2, '0'));
    }

    const decoded = decodeOsVersion(actualOsVersionRaw);

    return {
      filename,
      fileSizeBytes: buffer.byteLength,
      sha256,
      magic,
      magicValid,
      headerVersion,
      kernelSize,
      kernelAddr,
      ramdiskSize,
      ramdiskAddr,
      secondSize,
      secondAddr,
      tagsAddr,
      pageSize,
      dtbSize,
      dtbAddr,
      osVersionRaw: actualOsVersionRaw,
      osVersionDecoded: decoded.osVersion,
      securityPatchDecoded: decoded.patchLevel,
      boardName: boardName || '(unspecified)',
      cmdline,
      extraCmdline,
      idDigestHex: idBytes.join(''),
      source,
    };
  }
}

export function parsePitBinary(buffer: ArrayBuffer): PartitionEntry[] {
  const view = new DataView(buffer);
  if (buffer.byteLength < 28) {
    throw new Error('File too small to be a Samsung PIT partition table.');
  }

  const magic = view.getUint32(0, true);
  if (magic !== 0x12349876) {
    throw new Error(
      `Invalid PIT magic ${toHex32(magic)}. Expected 0x12349876 (Samsung Loke PIT header).`
    );
  }

  const entryCount = view.getUint32(4, true);
  if (entryCount === 0 || entryCount > 256) {
    throw new Error(`Unexpected PIT entry count: ${entryCount}.`);
  }

  const headerSize = 28;
  const entryStride = 132;
  const entries: PartitionEntry[] = [];

  for (let i = 0; i < entryCount; i++) {
    const base = headerSize + i * entryStride;
    if (base + entryStride > buffer.byteLength) break;

    const binaryType = view.getUint32(base + 0, true);
    const deviceType = view.getUint32(base + 4, true);
    const identifier = view.getUint32(base + 8, true);
    const attributes = view.getUint32(base + 12, true);
    const updateAttributes = view.getUint32(base + 16, true);
    const blockSizeOrOffset = view.getUint32(base + 20, true);
    const blockCount = view.getUint32(base + 24, true);
    const partitionName = readAscii(view, base + 36, 32);
    const flashFilename = readAscii(view, base + 68, 32);

    const sectorSize = 512;
    const sizeBytes = blockCount * sectorSize;
    const alignmentOk = (blockSizeOrOffset * sectorSize) % 4096 === 0;
    const lowerName = partitionName.toLowerCase();

    let fs: PartitionEntry['filesystem'] = 'raw';
    if (lowerName.includes('system') || lowerName.includes('vendor') || lowerName.includes('product')) {
      fs = 'erofs';
    } else if (lowerName.includes('userdata')) {
      fs = 'f2fs';
    } else if (lowerName.includes('cache') || lowerName.includes('metadata')) {
      fs = 'ext4';
    } else if (lowerName.includes('efs') || lowerName.includes('modem')) {
      fs = 'ext4';
    }

    const flags: string[] = [];
    if (attributes & 1) flags.push('WRITE');
    if (attributes & 2) flags.push('STL');
    if (updateAttributes & 1) flags.push('FOTA');
    if (binaryType === 1) flags.push('MODEM_CP');

    entries.push({
      id: identifier || i + 1,
      name: partitionName || `part_${i}`,
      flashFilename: flashFilename || '-',
      pitBinaryType: binaryType,
      pitDeviceType: deviceType,
      lbaStart: blockSizeOrOffset,
      lbaCount: blockCount,
      sectorSize,
      sizeBytes,
      filesystem: fs,
      flags: flags.length > 0 ? flags : ['READ_ONLY'],
      alignmentOk,
      readOnly: (attributes & 1) === 0,
      slot: lowerName.endsWith('_a') ? 'a' : lowerName.endsWith('_b') ? 'b' : 'common',
    });
  }

  return entries;
}

export function parseGptText(text: string): PartitionEntry[] {
  const lines = text.split(/\r?\n/);
  const entries: PartitionEntry[] = [];
  const sectorSize = 4096;

  // Match sgdisk -p style rows: "  12          131072          262143   512.0 MiB   0700  boot_a"
  const rowRegex = /^\s*(\d+)\s+(\d+)\s+(\d+)\s+[\d.]+\s+\S+\s+[0-9A-Fa-f]{4}\s+(\S+)/;

  for (const line of lines) {
    const match = line.match(rowRegex);
    if (!match) continue;
    const id = parseInt(match[1], 10);
    const start = parseInt(match[2], 10);
    const end = parseInt(match[3], 10);
    const name = match[4];
    const lbaCount = Math.max(1, end - start + 1);
    const sizeBytes = lbaCount * sectorSize;
    const lower = name.toLowerCase();

    let fs: PartitionEntry['filesystem'] = 'raw';
    if (lower.includes('userdata')) fs = 'f2fs';
    else if (lower.includes('super') || lower.includes('metadata')) fs = 'ext4';

    entries.push({
      id,
      name,
      flashFilename: `${name}.img`,
      pitBinaryType: 0,
      pitDeviceType: 2,
      lbaStart: start,
      lbaCount,
      sectorSize,
      sizeBytes,
      filesystem: fs,
      flags: lower.includes('boot') || lower.includes('recovery') ? ['FLASHABLE', 'RAW'] : ['GPT'],
      alignmentOk: (start * sectorSize) % 4096 === 0,
      readOnly: lower.includes('xbl') || lower.includes('abl') || lower.includes('persist'),
      slot: lower.endsWith('_a') ? 'a' : lower.endsWith('_b') ? 'b' : 'common',
    });
  }

  if (entries.length === 0) {
    throw new Error(
      'No valid sgdisk partition rows matched. Paste output from `sgdisk -p /dev/block/sda`.'
    );
  }
  return entries;
}

export async function inspectPayloadFile(
  file: File,
  defaultTool: 'fastboot' | 'heimdall' | 'adb'
): Promise<FlashPayloadItem> {
  const buffer = await file.arrayBuffer();
  const sha256 = await computeSha256Hex(buffer);
  const view = new DataView(buffer);

  let format: FlashPayloadItem['format'] = 'unknown';
  let guessedPartition = file.name.replace(/\.(img|tar|md5|zip|bin)$/i, '');

  if (buffer.byteLength >= 8) {
    const magicStr = readAscii(view, 0, 8);
    const sparseMagic = view.getUint32(0, true);
    const zipMagic = view.getUint16(0, true);

    if (magicStr === 'ANDROID!') {
      format = 'raw-boot';
    } else if (sparseMagic === 0xed26ff3a) {
      format = 'android-sparse';
    } else if (file.name.endsWith('.tar') || file.name.endsWith('.tar.md5')) {
      format = 'tar-odin';
    } else if (zipMagic === 0x4b50 || file.name.endsWith('.zip')) {
      format = 'zip-ota';
    } else if (file.name.endsWith('.img')) {
      format = 'raw-ext4';
    }
  }

  const lower = guessedPartition.toLowerCase();
  if (lower.includes('twrp') || lower.includes('orangefox') || lower.includes('recovery')) {
    guessedPartition = 'recovery';
  } else if (lower.includes('init_boot')) {
    guessedPartition = 'init_boot';
  } else if (lower.includes('vendor_boot')) {
    guessedPartition = 'vendor_boot';
  } else if (lower.includes('boot')) {
    guessedPartition = 'boot';
  } else if (lower.includes('vbmeta')) {
    guessedPartition = 'vbmeta';
  } else if (lower.includes('super')) {
    guessedPartition = 'super';
  }

  return {
    id: `payload-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
    partition: guessedPartition,
    filename: file.name,
    sizeBytes: file.size,
    sha256,
    expectedSha256: sha256,
    format,
    slotTarget:
      format === 'zip-ota' || defaultTool === 'heimdall'
        ? 'none'
        : guessedPartition === 'super'
          ? 'none'
          : 'active',
    tool: format === 'zip-ota' ? 'adb' : defaultTool,
    flags: guessedPartition === 'vbmeta' ? ['--disable-verity', '--disable-verification'] : [],
    status: 'verified',
    progress: 0,
    isRealFile: true,
    fileObject: file,
  };
}

export function createSyntheticBootImgBuffer(opts: {
  boardName: string;
  cmdline: string;
  kernelSize: number;
  ramdiskSize: number;
  dtbSize: number;
  headerVersion: number;
  pageSize: number;
  osVersionRaw: number;
}): ArrayBuffer {
  const buf = new ArrayBuffer(4096);
  const view = new DataView(buf);
  const enc = new TextEncoder();

  const magicBytes = enc.encode('ANDROID!');
  magicBytes.forEach((b, idx) => view.setUint8(idx, b));

  if (opts.headerVersion >= 3) {
    view.setUint32(8, opts.kernelSize, true);
    view.setUint32(12, opts.ramdiskSize, true);
    view.setUint32(16, opts.osVersionRaw, true);
    view.setUint32(20, 1580, true);
    view.setUint32(40, opts.headerVersion, true);
    const cmdBytes = enc.encode(opts.cmdline.slice(0, 511));
    cmdBytes.forEach((b, idx) => view.setUint8(44 + idx, b));
  } else {
    view.setUint32(8, opts.kernelSize, true);
    view.setUint32(12, 0x00008000, true);
    view.setUint32(16, opts.ramdiskSize, true);
    view.setUint32(20, 0x01000000, true);
    view.setUint32(24, 0, true);
    view.setUint32(28, 0x00f00000, true);
    view.setUint32(32, 0x00000100, true);
    view.setUint32(36, opts.pageSize, true);
    view.setUint32(40, opts.headerVersion, true);
    view.setUint32(44, opts.osVersionRaw, true);

    const boardBytes = enc.encode(opts.boardName.slice(0, 15));
    boardBytes.forEach((b, idx) => view.setUint8(48 + idx, b));

    const cmdBytes = enc.encode(opts.cmdline.slice(0, 511));
    cmdBytes.forEach((b, idx) => view.setUint8(64 + idx, b));

    if (opts.headerVersion === 2) {
      view.setUint32(1648, opts.dtbSize, true);
      view.setUint32(1652, 0x01f00000, true);
    }
  }

  return buf;
}

export function createSyntheticPitBuffer(partitions: PartitionEntry[]): ArrayBuffer {
  const headerSize = 28;
  const entryStride = 132;
  const buf = new ArrayBuffer(headerSize + partitions.length * entryStride);
  const view = new DataView(buf);
  const enc = new TextEncoder();

  view.setUint32(0, 0x12349876, true);
  view.setUint32(4, partitions.length, true);

  partitions.forEach((p, idx) => {
    const base = headerSize + idx * entryStride;
    view.setUint32(base + 0, p.pitBinaryType, true);
    view.setUint32(base + 4, p.pitDeviceType, true);
    view.setUint32(base + 8, p.id, true);
    view.setUint32(base + 12, p.readOnly ? 0 : 1, true);
    view.setUint32(base + 16, p.flags.includes('FOTA') ? 1 : 0, true);
    view.setUint32(base + 20, p.lbaStart, true);
    view.setUint32(base + 24, p.lbaCount, true);

    const nameBytes = enc.encode(p.name.slice(0, 31));
    nameBytes.forEach((b, i) => view.setUint8(base + 36 + i, b));

    const fileBytes = enc.encode(p.flashFilename.slice(0, 31));
    fileBytes.forEach((b, i) => view.setUint8(base + 68 + i, b));
  });

  return buf;
}

export function formatBytes(bytes: number): string {
  if (bytes === 0) return '0 B';
  const units = ['B', 'KiB', 'MiB', 'GiB'];
  const exp = Math.min(Math.floor(Math.log(bytes) / Math.log(1024)), units.length - 1);
  const val = bytes / Math.pow(1024, exp);
  return `${val >= 100 ? val.toFixed(0) : val.toFixed(2)} ${units[exp]}`;
}
