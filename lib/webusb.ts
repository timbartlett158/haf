// Real WebUSB Fastboot & Android USB enumeration client
// Supports Fastboot protocol (class 0xFF, subclass 0x42, protocol 0x03),
// ADB detection (0x01), and Samsung Download/Odin detection (VID 0x04E8).

export interface USBEndpoint {
  endpointNumber: number;
  direction: 'in' | 'out';
  type: 'bulk' | 'interrupt' | 'isochronous';
}

export interface USBAlternateInterface {
  interfaceClass: number;
  interfaceSubclass: number;
  interfaceProtocol: number;
  endpoints: USBEndpoint[];
}

export interface USBInterface {
  interfaceNumber: number;
  alternates: USBAlternateInterface[];
}

export interface USBConfiguration {
  configurationValue: number;
  interfaces: USBInterface[];
}

export interface USBInTransferResult {
  data?: DataView;
  status: string;
}

export interface USBDevice {
  vendorId: number;
  productId: number;
  serialNumber?: string;
  productName?: string;
  manufacturerName?: string;
  configuration: USBConfiguration | null;
  configurations: USBConfiguration[];
  open(): Promise<void>;
  selectConfiguration(configurationValue: number): Promise<void>;
  claimInterface(interfaceNumber: number): Promise<void>;
  transferIn(endpointNumber: number, length: number): Promise<USBInTransferResult>;
  transferOut(endpointNumber: number, data: BufferSource): Promise<{ bytesWritten: number; status: string }>;
}

export interface USBDeviceFilter {
  vendorId?: number;
  productId?: number;
  classCode?: number;
  subclassCode?: number;
  protocolCode?: number;
}

interface NavigatorWithUsb extends Navigator {
  usb?: {
    requestDevice(options: { filters: USBDeviceFilter[] }): Promise<USBDevice>;
  };
}

export interface WebUsbDeviceHandle {
  device: USBDevice;
  interfaceNumber: number;
  endpointIn: number;
  endpointOut: number;
  mode: 'fastboot' | 'adb' | 'heimdall' | 'unknown';
  vidPid: string;
  serial: string;
  productName: string;
  manufacturerName: string;
}

const ANDROID_USB_FILTERS: USBDeviceFilter[] = [
  { classCode: 0xff, subclassCode: 0x42, protocolCode: 0x03 }, // Fastboot
  { classCode: 0xff, subclassCode: 0x42, protocolCode: 0x01 }, // ADB
  { vendorId: 0x04e8, productId: 0x685d }, // Samsung Odin / Heimdall Download
  { vendorId: 0x04e8, productId: 0x68c3 }, // Samsung Composite Download
  { vendorId: 0x18d1 }, // Google
  { vendorId: 0x2a70 }, // OnePlus
  { vendorId: 0x2717 }, // Xiaomi
];

export function isWebUsbSupported(): boolean {
  return typeof navigator !== 'undefined' && 'usb' in navigator;
}

export async function requestAndroidWebUsbDevice(): Promise<WebUsbDeviceHandle> {
  const nav = typeof navigator !== 'undefined' ? (navigator as NavigatorWithUsb) : undefined;
  if (!nav?.usb) {
    throw new Error(
      'WebUSB is not available in this browser context. Use Chrome/Chromium on Linux or connect via the Local Linux Bridge.'
    );
  }

  const device = await nav.usb.requestDevice({ filters: ANDROID_USB_FILTERS });
  await device.open();

  if (device.configuration === null && device.configurations.length > 0) {
    await device.selectConfiguration(device.configurations[0].configurationValue);
  }

  let matchedMode: WebUsbDeviceHandle['mode'] = 'unknown';
  let matchedIface = -1;
  let epIn = -1;
  let epOut = -1;

  const config = device.configuration;
  if (config) {
    for (const iface of config.interfaces) {
      for (const alt of iface.alternates) {
        const isFastboot =
          alt.interfaceClass === 0xff && alt.interfaceSubclass === 0x42 && alt.interfaceProtocol === 0x03;
        const isAdb =
          alt.interfaceClass === 0xff && alt.interfaceSubclass === 0x42 && alt.interfaceProtocol === 0x01;
        const isSamsung = device.vendorId === 0x04e8 && alt.interfaceClass === 0x0a;

        if (isFastboot || isAdb || isSamsung) {
          matchedMode = isFastboot ? 'fastboot' : isAdb ? 'adb' : 'heimdall';
          matchedIface = iface.interfaceNumber;
          for (const ep of alt.endpoints) {
            if (ep.direction === 'in' && ep.type === 'bulk') epIn = ep.endpointNumber;
            if (ep.direction === 'out' && ep.type === 'bulk') epOut = ep.endpointNumber;
          }
          break;
        }
      }
      if (matchedIface !== -1) break;
    }
  }

  if (matchedIface !== -1 && matchedMode === 'fastboot') {
    await device.claimInterface(matchedIface);
  }

  const vid = device.vendorId.toString(16).padStart(4, '0');
  const pid = device.productId.toString(16).padStart(4, '0');

  return {
    device,
    interfaceNumber: matchedIface,
    endpointIn: epIn,
    endpointOut: epOut,
    mode: matchedMode,
    vidPid: `${vid}:${pid}`,
    serial: device.serialNumber || 'USB_SERIAL_UNKNOWN',
    productName: device.productName || 'Android USB Device',
    manufacturerName: device.manufacturerName || 'OEM Hardware',
  };
}

export interface FastbootResponse {
  status: 'OKAY' | 'FAIL' | 'DATA' | 'INFO';
  payload: string;
  infoLines: string[];
}

const USB_TRANSFER_TIMEOUT_MS = 5000;

function withTimeout<T>(p: Promise<T>, ms: number, label: string): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(
      () => reject(new Error(`${label} timed out after ${ms}ms — device not responding.`)),
      ms
    );
    p.then(
      (value) => {
        clearTimeout(timer);
        resolve(value);
      },
      (err) => {
        clearTimeout(timer);
        reject(err);
      }
    );
  });
}

async function readFastbootReply(handle: WebUsbDeviceHandle): Promise<FastbootResponse> {
  const decoder = new TextDecoder();
  const infoLines: string[] = [];

  while (true) {
    const res = await withTimeout(
      handle.device.transferIn(handle.endpointIn, 256),
      USB_TRANSFER_TIMEOUT_MS,
      'Fastboot USB IN transfer'
    );
    if (!res.data) {
      throw new Error('Fastboot USB IN transfer returned empty payload.');
    }
    const text = decoder.decode(res.data);
    const prefix = text.slice(0, 4);
    const body = text.slice(4);

    if (prefix === 'INFO') {
      infoLines.push(body);
      continue;
    }
    if (prefix === 'OKAY' || prefix === 'FAIL' || prefix === 'DATA') {
      return {
        status: prefix,
        payload: body,
        infoLines,
      };
    }
    throw new Error(`Unexpected Fastboot USB response prefix: "${prefix}"`);
  }
}

export async function sendFastbootCommand(
  handle: WebUsbDeviceHandle,
  command: string
): Promise<FastbootResponse> {
  if (handle.mode !== 'fastboot' || handle.endpointOut === -1 || handle.endpointIn === -1) {
    throw new Error('Device handle is not claimed in Fastboot bulk transfer mode.');
  }

  const encoder = new TextEncoder();
  await withTimeout(
    handle.device.transferOut(handle.endpointOut, encoder.encode(command)),
    USB_TRANSFER_TIMEOUT_MS,
    'Fastboot USB OUT transfer'
  );
  return readFastbootReply(handle);
}

export async function fastbootFlashBuffer(
  handle: WebUsbDeviceHandle,
  partition: string,
  buffer: ArrayBuffer,
  onProgress?: (pct: number) => void
): Promise<void> {
  const sizeHex = buffer.byteLength.toString(16).padStart(8, '0');
  const downloadInit = await sendFastbootCommand(handle, `download:${sizeHex}`);
  if (downloadInit.status !== 'DATA') {
    throw new Error(`Fastboot download handshake failed: ${downloadInit.status} ${downloadInit.payload}`);
  }

  const chunkSize = 1024 * 512; // 512 KiB chunks
  let offset = 0;
  while (offset < buffer.byteLength) {
    const slice = buffer.slice(offset, Math.min(offset + chunkSize, buffer.byteLength));
    await withTimeout(
      handle.device.transferOut(handle.endpointOut, slice),
      USB_TRANSFER_TIMEOUT_MS * 12,
      'Fastboot payload transfer'
    );
    offset += slice.byteLength;
    onProgress?.(Math.round((offset / buffer.byteLength) * 85));
  }

  const downloadAck = await readFastbootReply(handle);
  if (downloadAck.status !== 'OKAY') {
    throw new Error(`Fastboot payload transfer rejected: ${downloadAck.payload}`);
  }

  const flashAck = await sendFastbootCommand(handle, `flash:${partition}`);
  if (flashAck.status !== 'OKAY') {
    throw new Error(`Fastboot flash:${partition} failed: ${flashAck.payload}`);
  }
  onProgress?.(100);
}
