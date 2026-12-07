import { Emitter } from '../../model/page-translation/Emitter.js';
import { captureIssue, mediaIssue, openMediaInput, selectedDevice, type MediaIssue } from '../../model/media-inputs/devices.js';
import { gestureBindings, type GestureCommand } from '../../model/media-inputs/gestureBindings.js';
import { GestureRuleMatcher, recognitionPlan, type GestureFrame } from './matchGestureRules.js';
import type { Delegate, WorkerInput, WorkerOutput } from './recognitionWorker.js';

export type GestureCameraStatus = 'off' | 'starting' | 'GPU' | 'CPU' | 'setup' | 'noRules' | 'recognitionFailed' | MediaIssue;
type ReadFrame = (frame: GestureFrame, timestamp: number) => void;

export class GestureCameraSession extends Emitter {
  status: GestureCameraStatus = 'off';
  private release?: () => void;

  get active(): boolean {
    return ['starting', 'GPU', 'CPU'].includes(this.status);
  }

  stop = (status: GestureCameraStatus = 'off'): void => {
    this.release?.();
    this.release = undefined;
    if (this.status === status) return;
    this.status = status;
    this.emit();
  };

  async start(plan: ReturnType<typeof recognitionPlan>, onFrame: ReadFrame, watchRules?: () => () => void): Promise<void> {
    this.release?.();
    this.release = undefined;
    if (!plan.hands && !plan.face) return this.stop('noRules');
    const issue = mediaIssue();
    if (issue) return this.stop(issue);
    if (typeof OffscreenCanvas === 'undefined' || typeof HTMLVideoElement.prototype.requestVideoFrameCallback !== 'function') {
      return this.stop('unsupported');
    }

    const camera = selectedDevice('camera');
    if (camera === null) return this.stop('setup');

    const video = document.createElement('video');
    video.muted = true;
    video.playsInline = true;
    let stream: MediaStream | undefined;
    let worker: Worker | undefined;
    let videoFrame = 0;
    let timeout = 0;
    const onHidden = () => { if (document.hidden) this.stop(); };
    const onPageHide = () => this.stop();
    const unsubscribe = watchRules?.();
    const release = () => {
      document.removeEventListener('visibilitychange', onHidden);
      window.removeEventListener('pagehide', onPageHide);
      unsubscribe?.();
      clearTimeout(timeout);
      video.cancelVideoFrameCallback(videoFrame);
      worker?.terminate();
      stream?.getTracks().forEach((track) => track.stop());
      video.srcObject = null;
    };
    this.release = release;
    this.status = 'starting';
    this.emit();
    document.addEventListener('visibilitychange', onHidden);
    window.addEventListener('pagehide', onPageHide);

    const scheduleFrame = (receiver: Worker) => {
      videoFrame = video.requestVideoFrameCallback(async (now) => {
        let frame: ImageBitmap | undefined;
        try {
          frame = await createImageBitmap(video);
          if (this.release !== release || worker !== receiver) return;
          receiver.postMessage({ frame, timestampMs: now } satisfies WorkerInput, [frame]);
          frame = undefined;
        } catch {
          if (this.release === release && worker === receiver) this.stop('recognitionFailed');
        } finally {
          frame?.close();
        }
      });
    };

    const startWorker = (delegate: Delegate) => {
      const fallback = () => {
        clearTimeout(timeout);
        if (delegate === 'CPU') return this.stop('recognitionFailed');
        worker?.terminate();
        this.status = 'starting';
        this.emit();
        startWorker('CPU');
      };
      try {
        const receiver = new Worker(new URL('./recognitionWorker.js', import.meta.url), { type: 'module' });
        worker = receiver;
        const fail = () => { if (this.release === release && worker === receiver) fallback(); };
        timeout = window.setTimeout(fail, 20_000);
        receiver.onerror = fail;
        receiver.onmessage = ({ data }: MessageEvent<WorkerOutput>) => {
          if (this.release !== release || worker !== receiver) return;
          if ('failed' in data) return fail();
          if ('ready' in data) {
            clearTimeout(timeout);
            this.status = delegate;
            this.emit();
          } else {
            onFrame(data.signals, data.timestampMs);
          }
          if (this.release === release && worker === receiver) scheduleFrame(receiver);
        };
        receiver.postMessage({ delegate, plan } satisfies WorkerInput);
      } catch {
        fallback();
      }
    };

    try {
      stream = await openMediaInput('camera', camera);
      if (this.release !== release) {
        stream.getTracks().forEach((track) => track.stop());
        return;
      }
      for (const track of stream.getVideoTracks()) track.addEventListener('ended', () => {
        if (this.release === release) this.stop('unavailable');
      }, { once: true });
      video.srcObject = stream;
      await video.play();
      if (this.release === release) startWorker('GPU');
    } catch (error) {
      if (this.release === release) this.stop(captureIssue(error));
    }
  }
}

export class HandGestureSession extends GestureCameraSession {
  async toggle(runCommand: (command: Exclude<GestureCommand, 'none'>) => void): Promise<void> {
    if (this.active) return this.stop();
    const rules = gestureBindings.rules;
    const assigned = rules.filter(({ command }) => command !== 'none');
    const gate = new GestureRuleMatcher(assigned);
    let repeatTimer = 0;
    const scheduleRepeat = () => {
      clearTimeout(repeatTimer);
      const next = gate.nextRepeatAt();
      if (!this.active || !Number.isFinite(next)) return;
      repeatTimer = window.setTimeout(() => {
        for (const command of gate.repeat(performance.now())) runCommand(command);
        scheduleRepeat();
      }, Math.max(0, Math.ceil(next - performance.now())));
    };
    await this.start(recognitionPlan(assigned), (frame) => {
      for (const command of gate.accept(frame, performance.now()).commands) runCommand(command);
      scheduleRepeat();
    }, () => {
      const unsubscribe = gestureBindings.subscribe(() => {
        if (gestureBindings.rules !== rules) this.stop();
      });
      return () => {
        clearTimeout(repeatTimer);
        unsubscribe();
      };
    });
  }
}
