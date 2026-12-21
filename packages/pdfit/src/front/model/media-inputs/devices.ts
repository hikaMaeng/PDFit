import { accountScopedName } from '../browserAccount.js';
export type MediaInput = 'camera' | 'microphone';
export type MediaIssue = 'https' | 'unsupported' | 'denied' | 'unavailable' | 'failed';

export const mediaDeviceKind = { camera: 'videoinput', microphone: 'audioinput' } as const;
const preferenceKey = (input: MediaInput) => accountScopedName(`pdfit.media.${input}.device`);

export function selectedDevice(input: MediaInput): string | null {
  try { return localStorage.getItem(preferenceKey(input)); } catch { return null; }
}

export function saveDevice(input: MediaInput, deviceId: string): void {
  localStorage.setItem(preferenceKey(input), deviceId);
}

export function mediaIssue(): MediaIssue | undefined {
  if (!window.isSecureContext) return 'https';
  if (!navigator.mediaDevices?.getUserMedia) return 'unsupported';
}

export function captureIssue(error: unknown): MediaIssue {
  if (error instanceof DOMException) {
    if (error.name === 'NotAllowedError' || error.name === 'SecurityError') return 'denied';
    if (['NotFoundError', 'OverconstrainedError', 'NotReadableError'].includes(error.name)) return 'unavailable';
  }
  return 'failed';
}

export function openMediaInput(input: MediaInput, deviceId: string): Promise<MediaStream> {
  const device = deviceId ? { deviceId: { exact: deviceId } } : {};
  return navigator.mediaDevices.getUserMedia(input === 'camera'
    ? { video: { ...device, width: { ideal: 480 }, height: { ideal: 360 }, frameRate: { ideal: 30, max: 30 } }, audio: false }
    : { audio: device, video: false });
}
