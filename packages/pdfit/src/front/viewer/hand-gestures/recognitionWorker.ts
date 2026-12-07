import { GestureRecognizer } from '@mediapipe/tasks-vision';
import wasmLoader from '@mediapipe/tasks-vision/vision_wasm_module_internal.js?url&no-inline';
import wasmBinary from '@mediapipe/tasks-vision/vision_wasm_module_internal.wasm?url&no-inline';
import { recognizePose, type Pose } from './recognizePose.js';

export type Delegate = 'GPU' | 'CPU';
export type WorkerInput = { delegate: Delegate } | { frame: ImageBitmap; timestampMs: number };
export type WorkerOutput = { ready: true } | { pose: Pose; timestampMs: number } | { failed: true };

const worker = self as unknown as {
  onmessage: ((event: MessageEvent<WorkerInput>) => void) | null;
  postMessage(message: WorkerOutput): void;
};
let recognizer: GestureRecognizer;

worker.onmessage = async ({ data }) => {
  if ('delegate' in data) {
    try {
      recognizer = await GestureRecognizer.createFromOptions({
        wasmLoaderPath: new URL(wasmLoader, self.location.href).href,
        wasmBinaryPath: new URL(wasmBinary, self.location.href).href,
      }, {
        baseOptions: {
          delegate: data.delegate,
          modelAssetPath: new URL('./assets/gesture_recognizer.task', import.meta.url).href,
        },
        canvas: new OffscreenCanvas(1, 1),
        runningMode: 'VIDEO',
        numHands: 1,
        minHandDetectionConfidence: 0.35,
        minHandPresenceConfidence: 0.4,
      });
      worker.postMessage({ ready: true });
    } catch (error) {
      console.warn('Gesture Recognizer could not start', data.delegate, error);
      worker.postMessage({ failed: true });
    }
    return;
  }

  const { frame, timestampMs } = data;
  try {
    const result = recognizer.recognizeForVideo(frame, timestampMs);
    worker.postMessage({ pose: recognizePose(result.worldLandmarks[0], result.gestures[0]?.[0]), timestampMs });
  } catch (error) {
    console.warn('Gesture Recognizer could not process a frame', error);
    worker.postMessage({ failed: true });
  } finally {
    frame.close();
  }
};
