import { FaceLandmarker, GestureRecognizer } from '@mediapipe/tasks-vision';
import wasmLoader from '@mediapipe/tasks-vision/vision_wasm_module_internal.js?url&no-inline';
import wasmBinary from '@mediapipe/tasks-vision/vision_wasm_module_internal.wasm?url&no-inline';
import { recognizeFingers, recognizeHandSurface, recognizePose } from './recognizePose.js';
import { FaceSignalsTracker } from './recognizeFace.js';
import type { GestureFrame, HandSignals, recognitionPlan } from './matchGestureRules.js';

export type Delegate = 'GPU' | 'CPU';
export type WorkerInput = { delegate: Delegate; plan: ReturnType<typeof recognitionPlan> } | { frame: ImageBitmap; timestampMs: number };
export type WorkerOutput = { ready: true } | { signals: GestureFrame; timestampMs: number } | { failed: true };

const worker = self as unknown as {
  onmessage: ((event: MessageEvent<WorkerInput>) => void) | null;
  postMessage(message: WorkerOutput): void;
};
let recognizer: GestureRecognizer | undefined;
let faceLandmarker: FaceLandmarker | undefined;
const face = new FaceSignalsTracker();

function fileset(task: string) {
  const loader = new URL(wasmLoader, self.location.href);
  // Each Tasks instance needs a fresh ES module invocation to populate ModuleFactory.
  loader.searchParams.set('task', task);
  return { wasmLoaderPath: loader.href, wasmBinaryPath: new URL(wasmBinary, self.location.href).href };
}

worker.onmessage = async ({ data }) => {
  if ('delegate' in data) {
    try {
      if (data.plan.hands) recognizer = await GestureRecognizer.createFromOptions(fileset('hand'), {
        baseOptions: {
          delegate: data.delegate,
          modelAssetPath: new URL('./assets/gesture_recognizer.task', import.meta.url).href,
        },
        canvas: new OffscreenCanvas(1, 1),
        runningMode: 'VIDEO',
        numHands: data.plan.hands,
        minHandDetectionConfidence: 0.35,
        minHandPresenceConfidence: 0.4,
      });
      if (data.plan.face) faceLandmarker = await FaceLandmarker.createFromOptions(fileset('face'), {
        baseOptions: {
          delegate: data.delegate,
          modelAssetPath: new URL('./assets/face_landmarker.task', import.meta.url).href,
        },
        canvas: new OffscreenCanvas(1, 1),
        runningMode: 'VIDEO',
        numFaces: 1,
        outputFaceBlendshapes: true,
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
    const aspect = frame.width / frame.height;
    const result = recognizer?.recognizeForVideo(frame, timestampMs);
    const hands = result?.worldLandmarks.map((points, index): HandSignals => {
      const handedness = result.handedness[index]?.[0];
      const side = handedness && handedness.score >= 0.7
        ? handedness.categoryName === 'Left' ? 'left' : handedness.categoryName === 'Right' ? 'right' : undefined
        : undefined;
      const fingers = recognizeFingers(points, result.landmarks[index], aspect);
      return {
        side,
        fingers,
        pose: recognizePose(points, result.gestures[index]?.[0], fingers),
        surface: side && recognizeHandSurface(result.landmarks[index], side, aspect),
      };
    }) ?? [];
    const detectedFace = faceLandmarker?.detectForVideo(frame, timestampMs);
    worker.postMessage({ signals: {
      hands,
      face: face.read(detectedFace?.faceLandmarks[0], detectedFace?.faceBlendshapes[0]?.categories, aspect, timestampMs),
    }, timestampMs });
  } catch (error) {
    console.warn('Gesture Recognizer could not process a frame', error);
    worker.postMessage({ failed: true });
  } finally {
    frame.close();
  }
};
