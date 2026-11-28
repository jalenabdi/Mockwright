import { useCallback, useEffect, useRef, useState } from "react";

import type { PresenceVisionIn } from "../lib/api";
import {
  BASELINE_SECONDS, CALIBRATION_LIMIT_SECONDS, FRAME_INTERVAL_MS, FRAME_TIMEOUT_MS,
  PERFORMANCE_WINDOW_MS, SLOW_FRAME_INTERVAL_MS, SLOW_INFERENCE_MS, WORKER_TIMEOUT_MS,
} from "./presenceConstants";
import {
  calibrate, median, summarizePresence, type AnswerSpan, type Baseline, type CalibrationSample,
  type PresenceReading,
} from "./presenceMetrics";
import type { PresenceWorkerReply, PresenceWorkerRequest } from "./presenceProtocol";

type PresenceStatus = "off" | "loading" | "calibrating" | "on" | "unavailable";

export interface PresenceSegment {
  questionId: number;
  metrics: PresenceVisionIn;
}

interface Segment {
  questionId: number;
  startedAt: number;
  spans: AnswerSpan[];
}

interface PendingFrame {
  timestamp: number;
  interval: number;
  segment: Segment | null;
  span: AnswerSpan | null;
}

interface Runtime {
  baseline: Baseline | null;
  release: () => void;
}

export function usePresence() {
  const [status, setStatus] = useState<PresenceStatus>("off");
  const runtimeRef = useRef<Runtime | null>(null);
  const segmentRef = useRef<Segment | null>(null);
  const spanRef = useRef<AnswerSpan | null>(null);
  const answeringRef = useRef(false);

  const endSpan = useCallback(() => {
    const segment = segmentRef.current;
    const span = spanRef.current;
    if (segment && span) span.end = (performance.now() - segment.startedAt) / 1000;
    spanRef.current = null;
  }, []);

  const release = useCallback(() => {
    runtimeRef.current?.release();
    runtimeRef.current = null;
    segmentRef.current = null;
    spanRef.current = null;
  }, []);

  const stop = useCallback(() => {
    release();
    setStatus("off");
  }, [release]);

  useEffect(() => release, [release]);

  const setAnswering = useCallback((answering: boolean) => {
    answeringRef.current = answering;
    if (!answering) endSpan();
  }, [endSpan]);

  const beginSegment = useCallback((questionId: number, startedAt = performance.now()) => {
    if (segmentRef.current?.questionId === questionId) return;
    endSpan();
    segmentRef.current = { questionId, startedAt, spans: [] };
  }, [endSpan]);

  const endSegment = useCallback((): PresenceSegment | null => {
    endSpan();
    const segment = segmentRef.current;
    segmentRef.current = null;
    if (!segment || !runtimeRef.current) return null;
    const metrics = summarizePresence(segment.spans, runtimeRef.current.baseline);
    return metrics ? { questionId: segment.questionId, metrics } : null;
  }, [endSpan]);

  const start = useCallback((stream: MediaStream) => {
    if (runtimeRef.current) return;
    if (typeof Worker === "undefined" || typeof createImageBitmap !== "function") {
      setStatus("unavailable");
      return;
    }

    const video = document.createElement("video");
    video.muted = true;
    video.playsInline = true;
    let worker: Worker;
    try {
      worker = new Worker(new URL("./presence.worker.ts", import.meta.url));
    } catch {
      setStatus("unavailable");
      return;
    }

    let ready = false;
    let calibrating = true;
    let calibrationStartedAt: number | undefined;
    let calibrationSamples: CalibrationSample[] = [];
    let timeout: number | undefined;
    let cancelFrame: (() => void) | undefined;
    let pending: PendingFrame | null = null;
    let interval = FRAME_INTERVAL_MS;
    let nextFrameAt = 0;
    let lastMediaTime = -1;
    let lastHiddenAt = -Infinity;
    let windowStartedAt: number | undefined;
    let inferenceTimes: number[] = [];
    let droppedFrames = 0;
    const debug = new URLSearchParams(window.location.search).get("presenceDebug") === "1";

    const runtime: Runtime = {
      baseline: null,
      release() {
        clearTimeout(timeout);
        cancelFrame?.();
        document.removeEventListener("visibilitychange", onVisibilityChange);
        video.pause();
        video.srcObject = null;
        worker.terminate();
      },
    };
    runtimeRef.current = runtime;
    setStatus("loading");

    function unavailable() {
      if (runtimeRef.current !== runtime) return;
      release();
      setStatus("unavailable");
    }

    function scheduleFrame() {
      if (runtimeRef.current !== runtime || !ready || document.hidden || cancelFrame) return;
      if (typeof video.requestVideoFrameCallback === "function") {
        const id = video.requestVideoFrameCallback(onFrame);
        cancelFrame = () => video.cancelVideoFrameCallback(id);
      } else {
        const id = window.setTimeout(onFrame, Math.max(0, nextFrameAt - performance.now()));
        cancelFrame = () => clearTimeout(id);
      }
    }

    function onFrame() {
      cancelFrame = undefined;
      if (runtimeRef.current !== runtime || document.hidden) return;
      const timestamp = performance.now();
      if (timestamp >= nextFrameAt) {
        // Keep the cadence anchored when the camera delivers a frame a little late.
        nextFrameAt = timestamp - nextFrameAt < interval ? nextFrameAt + interval : timestamp + interval;
        if (!pending && video.readyState >= HTMLMediaElement.HAVE_CURRENT_DATA && video.currentTime !== lastMediaTime) {
          lastMediaTime = video.currentTime;
          const segment = answeringRef.current ? segmentRef.current : null;
          if (segment && !spanRef.current) {
            spanRef.current = { samples: [], end: Infinity };
            segment.spans.push(spanRef.current);
          }
          pending = { timestamp, interval, segment, span: segment && spanRef.current };
          timeout = window.setTimeout(unavailable, FRAME_TIMEOUT_MS);
          void transferFrame(timestamp);
        } else if (pending) {
          droppedFrames += 1;
        }
      }
      scheduleFrame();
    }

    async function transferFrame(timestamp: number) {
      let bitmap: ImageBitmap | undefined;
      try {
        bitmap = await createImageBitmap(video);
        if (runtimeRef.current !== runtime) return;
        if (document.hidden || timestamp < lastHiddenAt) {
          pending = null;
          clearTimeout(timeout);
          return;
        }
        const message: PresenceWorkerRequest = { type: "frame", bitmap, timestamp };
        worker.postMessage(message, [bitmap]);
        bitmap = undefined; // the worker owns it now
      } catch {
        unavailable();
      } finally {
        bitmap?.close();
      }
    }

    function onVisibilityChange() {
      if (!document.hidden) {
        scheduleFrame();
        return;
      }
      cancelFrame?.();
      cancelFrame = undefined;
      lastHiddenAt = performance.now();
      endSpan();
      calibrationStartedAt = undefined;
      calibrationSamples = [];
      windowStartedAt = undefined;
      inferenceTimes = [];
      droppedFrames = 0;
    }

    function updateCalibration({ face, pose }: PresenceReading, timestamp: number) {
      if (!calibrating) return;
      const t = timestamp / 1000;
      calibrationStartedAt ??= t;
      if (!face?.angles || pose === null) {
        calibrationSamples = [];
      } else if (pose) {
        calibrationSamples.push({ ...face.angles, ...pose, t });
        while (calibrationSamples.length > 1 && t - calibrationSamples[1].t >= BASELINE_SECONDS) {
          calibrationSamples.shift();
        }
        runtime.baseline = calibrate(calibrationSamples);
      }
      if (runtime.baseline || t - calibrationStartedAt >= CALIBRATION_LIMIT_SECONDS) {
        calibrating = false;
        calibrationSamples = [];
        setStatus("on");
      }
    }

    worker.onmessage = ({ data }: MessageEvent<PresenceWorkerReply>) => {
      if (runtimeRef.current !== runtime) return;
      clearTimeout(timeout);
      if (data.type === "unavailable") {
        unavailable();
        return;
      }
      if (data.type === "ready") {
        ready = true;
        setStatus("calibrating");
        scheduleFrame();
        return;
      }
      const frame = pending;
      pending = null;
      if (!frame) return;
      const { timestamp, segment, span } = frame;
      if (segment && segment === segmentRef.current && span) {
        span.samples.push({
          ...data.reading, t: (timestamp - segment.startedAt) / 1000, interval: frame.interval / 1000,
        });
      }
      if (document.hidden || timestamp < lastHiddenAt) return;
      updateCalibration(data.reading, timestamp);
      windowStartedAt ??= timestamp;
      inferenceTimes.push(data.inferenceMs);
      const elapsed = timestamp - windowStartedAt;
      if (elapsed < PERFORMANCE_WINDOW_MS) return;
      const medianInferenceMs = median(inferenceTimes);
      if (debug) {
        console.debug("[Presence]", {
          fps: Number(((inferenceTimes.length - 1) * 1000 / elapsed).toFixed(2)),
          medianInferenceMs: Number(medianInferenceMs.toFixed(1)),
          droppedFrames,
        });
      }
      windowStartedAt = undefined;
      inferenceTimes = [];
      droppedFrames = 0;
      if (medianInferenceMs <= SLOW_INFERENCE_MS) return;
      if (interval === SLOW_FRAME_INTERVAL_MS) unavailable();
      else {
        interval = SLOW_FRAME_INTERVAL_MS;
        nextFrameAt = timestamp + interval;
      }
    };
    worker.onerror = (event) => {
      event.preventDefault();
      unavailable();
    };
    worker.onmessageerror = unavailable;
    document.addEventListener("visibilitychange", onVisibilityChange);

    try {
      video.srcObject = stream;
      void video.play().catch(unavailable);
      const assetBase = new URL(import.meta.env.BASE_URL, window.location.href).href;
      const message: PresenceWorkerRequest = { type: "init", assetBase };
      timeout = window.setTimeout(unavailable, WORKER_TIMEOUT_MS);
      worker.postMessage(message);
    } catch {
      unavailable();
    }
  }, [endSpan, release]);

  return { start, setAnswering, beginSegment, endSegment, stop, status };
}
