import { onPdfitBrowserAccountConfigured } from '../browserAccount.js';
import { Emitter } from '../page-translation/Emitter.js';
import { captureIssue, mediaDeviceKind, mediaIssue, openMediaInput, saveDevice, selectedDevice, type MediaInput, type MediaIssue } from './devices.js';

export class MediaInputSettings extends Emitter {
  deviceId: string;
  devices: MediaDeviceInfo[] = [];
  status?: MediaIssue | 'ready' | 'checking';
  private refreshVersion = 0;

  constructor(readonly input: MediaInput) {
    super();
    this.deviceId = selectedDevice(input) ?? '';
  }

  select(deviceId: string): void {
    this.deviceId = deviceId;
    this.status = undefined;
    this.emit();
  }

  refresh = async (): Promise<void> => {
    if (mediaIssue()) return;
    const version = ++this.refreshVersion;
    try {
      const devices = await navigator.mediaDevices.enumerateDevices();
      if (version !== this.refreshVersion) return;
      this.devices = devices.filter((device) => device.kind === mediaDeviceKind[this.input] && device.label
        && device.deviceId && device.deviceId !== 'default' && device.deviceId !== 'communications');
      this.emit();
    } catch {
      // The browser may only expose devices after a permission request.
    }
  };

  async verify(): Promise<void> {
    if (this.status === 'checking' || mediaIssue()) return;
    this.status = 'checking';
    this.emit();
    let stream: MediaStream | undefined;
    try {
      stream = await openMediaInput(this.input, this.deviceId);
      saveDevice(this.input, this.deviceId);
      await this.refresh();
      this.status = 'ready';
    } catch (error) {
      this.status = captureIssue(error);
    } finally {
      stream?.getTracks().forEach((track) => track.stop());
      this.emit();
    }
  }
}

export const mediaInputSettings = {
  camera: new MediaInputSettings('camera'),
  microphone: new MediaInputSettings('microphone'),
};

onPdfitBrowserAccountConfigured(() => {
  for (const input of Object.values(mediaInputSettings)) input.select(selectedDevice(input.input) ?? '');
});
