export type WorkspaceModule =
  | 'flasher'
  | 'partitions'
  | 'kernel'
  | 'logs'
  | 'commands';

export type TransportMode = 'webusb' | 'bridge' | 'bench';

export type DeviceProtocolMode =
  | 'adb'
  | 'fastboot'
  | 'heimdall'
  | 'recovery'
  | 'disconnected';

export type RiskLevel = 'SAFE' | 'ELEVATED' | 'DESTRUCTIVE';

export type CheckStatus = 'PASS' | 'WARN' | 'FAIL' | 'PENDING';

export interface DeviceState {
  id: string;
  label: string;
  codename: string;
  manufacturer: string;
  soc: string;
  protocolMode: DeviceProtocolMode;
  serial: string;
  vidPid: string;
  usbBusPort: string;
  bootloaderUnlocked: boolean;
  activeSlot: 'a' | 'b' | 'none';
  antiRollbackIndex: number;
  maxDownloadSizeBytes: number;
  batteryPercent: number;
  androidVersion: string;
  kernelRelease: string;
  transport: TransportMode;
}

export interface FlashPayloadItem {
  id: string;
  partition: string;
  filename: string;
  sizeBytes: number;
  sha256: string;
  expectedSha256: string;
  format: 'raw-boot' | 'android-sparse' | 'tar-odin' | 'zip-ota' | 'raw-ext4' | 'unknown';
  slotTarget: 'active' | 'a' | 'b' | 'both' | 'none';
  tool: 'fastboot' | 'heimdall' | 'adb';
  flags: string[];
  status: 'queued' | 'verified' | 'flashing' | 'completed' | 'failed';
  progress: number;
  isRealFile: boolean;
  fileObject?: File;
}

export interface PreFlightCheck {
  id: string;
  name: string;
  detail: string;
  status: CheckStatus;
  blocking: boolean;
}

export interface PartitionEntry {
  id: number;
  name: string;
  flashFilename: string;
  pitBinaryType: number;
  pitDeviceType: number;
  lbaStart: number;
  lbaCount: number;
  sectorSize: number;
  sizeBytes: number;
  filesystem: 'ext4' | 'f2fs' | 'erofs' | 'vfat' | 'raw' | 'swap' | 'unknown';
  flags: string[];
  alignmentOk: boolean;
  readOnly: boolean;
  slot?: 'a' | 'b' | 'common';
}

export interface BootImageHeader {
  filename: string;
  fileSizeBytes: number;
  sha256: string;
  magic: string;
  magicValid: boolean;
  headerVersion: number;
  kernelSize: number;
  kernelAddr: string;
  ramdiskSize: number;
  ramdiskAddr: string;
  secondSize: number;
  secondAddr: string;
  tagsAddr: string;
  pageSize: number;
  dtbSize: number;
  dtbAddr: string;
  osVersionRaw: number;
  osVersionDecoded: string;
  securityPatchDecoded: string;
  boardName: string;
  cmdline: string;
  extraCmdline: string;
  idDigestHex: string;
  source: 'uploaded-binary' | 'bench-binary';
}

export type KconfigValue = 'y' | 'm' | 'n';

export interface KernelSymbol {
  symbol: string;
  category: 'Core' | 'Filesystem' | 'Networking' | 'Security' | 'Debugging' | 'USB/Gadget';
  currentValue: KconfigValue;
  targetValue: KconfigValue;
  description: string;
  dependencies?: string[];
}

export type LogSource = 'adb' | 'fastboot' | 'heimdall' | 'dmesg' | 'bridge';
export type LogLevel = 'INFO' | 'WARN' | 'ERR' | 'USB';

export interface LogEntry {
  id: string;
  timestamp: string;
  monotonicSec: number;
  source: LogSource;
  level: LogLevel;
  rawLine: string;
  bookmarked: boolean;
  diagnosisId?: string;
}

export interface DiagnosticResult {
  id: string;
  createdAt: string;
  triggerLine: string;
  summary: string;
  rootCause: string;
  subsystem: string;
  severity: 'LOW' | 'MEDIUM' | 'HIGH' | 'CRITICAL';
  remediationSteps: string[];
  suggestedCommands: Array<{
    command: string;
    purpose: string;
    risk: RiskLevel;
  }>;
  safetyWarning: string;
}

export interface CommandReferenceEntry {
  id: string;
  tool: 'heimdall' | 'adb' | 'fastboot' | 'mkbootimg' | 'udev';
  command: string;
  summary: string;
  risk: RiskLevel;
  protocolModes: DeviceProtocolMode[];
  flags: Array<{
    flag: string;
    description: string;
    caution?: string;
  }>;
  commonErrors: string[];
}

export interface AdvisorMessage {
  id: string;
  role: 'user' | 'assistant';
  content: string;
  commands?: Array<{
    command: string;
    description: string;
    risk: RiskLevel;
  }>;
  timestamp: string;
}
