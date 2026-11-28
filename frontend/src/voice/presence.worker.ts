// A classic worker lets the MediaPipe WASM loader use importScripts. Keep
// runtime imports dynamic so the same entry also runs unbundled in Vite dev.
{
  type FaceLandmarker = import("@mediapipe/tasks-vision").FaceLandmarker;
  type PoseLandmarker = import("@mediapipe/tasks-vision").PoseLandmarker;
  type FaceLandmarkerResult = import("@mediapipe/tasks-vision").FaceLandmarkerResult;
  type NormalizedLandmark = import("@mediapipe/tasks-vision").NormalizedLandmark;
  type FaceReading = import("./presenceMetrics").FaceReading;
  type PoseReading = import("./presenceMetrics").PoseReading;
  type PresenceWorkerRequest = import("./presenceProtocol").PresenceWorkerRequest;
  type PresenceWorkerReply = import("./presenceProtocol").PresenceWorkerReply;

  const worker = self as unknown as {
    onmessage: (event: MessageEvent<PresenceWorkerRequest>) => void;
    postMessage: (message: PresenceWorkerReply) => void;
  };
  let face: FaceLandmarker;
  let pose: PoseLandmarker;
  let constants: typeof import("./presenceConstants");
  let frame = 0;

  const eyeLookBlendshapes = new Set([
    "eyeLookDownLeft", "eyeLookDownRight", "eyeLookInLeft", "eyeLookInRight",
    "eyeLookOutLeft", "eyeLookOutRight", "eyeLookUpLeft", "eyeLookUpRight",
  ]);

  async function initialize(assetBase: string) {
    const { FaceLandmarker, FilesetResolver, PoseLandmarker } = await import("@mediapipe/tasks-vision");
    constants = await import("./presenceConstants");
    const wasm = await FilesetResolver.forVisionTasks(new URL("mediapipe/wasm", assetBase).href);
    face = await FaceLandmarker.createFromOptions(wasm, {
      baseOptions: { delegate: "CPU", modelAssetPath: new URL("models/face_landmarker.task", assetBase).href },
      canvas: new OffscreenCanvas(1, 1),
      runningMode: "VIDEO",
      outputFaceBlendshapes: true,
      outputFacialTransformationMatrixes: true,
    });
    pose = await PoseLandmarker.createFromOptions(wasm, {
      baseOptions: { delegate: "CPU", modelAssetPath: new URL("models/pose_landmarker_lite.task", assetBase).href },
      canvas: new OffscreenCanvas(1, 1),
      runningMode: "VIDEO",
    });
    worker.postMessage({ type: "ready" });
  }

  function faceReading(result: FaceLandmarkerResult): FaceReading | null {
    if (!result.faceLandmarks.length) return null;
    const matrix = result.facialTransformationMatrixes[0];
    // The third column of MediaPipe's column-major matrix is the head's forward axis.
    const forward = matrix?.data.slice(8, 11);
    const angles = forward?.length === 3 && forward.every(Number.isFinite) ? {
      yaw: Math.atan2(forward[0], forward[2]) * 180 / Math.PI,
      pitch: Math.atan2(-forward[1], Math.hypot(forward[0], forward[2])) * 180 / Math.PI,
    } : null;
    const scores = result.faceBlendshapes[0]?.categories
      .filter(({ categoryName, score }) => eyeLookBlendshapes.has(categoryName) && Number.isFinite(score))
      .map(({ score }) => score);
    return { angles, gaze: scores?.length === eyeLookBlendshapes.size ? Math.max(...scores) : null };
  }

  function poseReading(landmarks: NormalizedLandmark[] | undefined, aspectRatio: number): PoseReading | null {
    if (!landmarks) return null;
    // BlazePose indices 0, 11 and 12 are the nose and the two shoulders.
    const [nose, left, right] = [landmarks[0], landmarks[11], landmarks[12]];
    if (![nose, left, right].every((point) =>
      point && point.visibility >= constants.POSE_MIN_VISIBILITY && Number.isFinite(point.x) && Number.isFinite(point.y),
    )) return null;
    const shoulderX = (left.x + right.x) / 2;
    const shoulderY = (left.y + right.y) / 2;
    return {
      shoulderY,
      headShoulderDistance: Math.hypot((nose.x - shoulderX) * aspectRatio, nose.y - shoulderY),
    };
  }

  worker.onmessage = ({ data }) => {
    if (data.type === "init") {
      void initialize(data.assetBase).catch(() => worker.postMessage({ type: "unavailable" }));
      return;
    }

    const { bitmap, timestamp } = data;
    try {
      const startedAt = performance.now();
      const reading: import("./presenceMetrics").PresenceReading = {
        face: faceReading(face.detectForVideo(bitmap, timestamp)),
      };
      if (frame++ % constants.POSE_FRAME_STEP === 0) {
        pose.detectForVideo(bitmap, timestamp, (result) => {
          reading.pose = poseReading(result.landmarks[0], bitmap.width / bitmap.height);
        });
      }
      worker.postMessage({ type: "sample", reading, inferenceMs: performance.now() - startedAt });
    } catch {
      worker.postMessage({ type: "unavailable" });
    } finally {
      bitmap.close();
    }
  };
}
