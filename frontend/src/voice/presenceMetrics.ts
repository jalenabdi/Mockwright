import type { PresenceVisionIn } from "../lib/api";
import {
  BASELINE_ANGLE_TOLERANCE, BASELINE_DISTANCE_TOLERANCE, BASELINE_MAX_GAP_SECONDS,
  BASELINE_MIN_SAMPLES, BASELINE_SECONDS, BASELINE_SHOULDER_TOLERANCE,
  EYE_CONTACT_ANGLE_LIMIT, EYE_LOOK_LIMIT, FACE_VISIBLE_MIN, HEAD_MOVE_DEBOUNCE_SECONDS,
  HEAD_MOVE_DEGREES, MAX_HEAD_MOVEMENTS, MAX_MOMENT_SECONDS, MAX_MOMENTS,
  MAX_SEGMENT_SECONDS, MOMENT_MIN_SECONDS, POSE_FRAME_STEP, SAMPLE_GAP_TOLERANCE,
  SLOUCH_DISTANCE_DROP, SLOUCH_SHOULDER_DROP,
} from "./presenceConstants";

export interface HeadAngles {
  yaw: number;
  pitch: number;
}

export interface FaceReading {
  angles: HeadAngles | null;
  gaze: number | null;
}

export interface PoseReading {
  shoulderY: number;
  headShoulderDistance: number;
}

export interface PresenceReading {
  face: FaceReading | null;
  // Undefined means pose didn't run on this frame. Null means it ran without a usable detection.
  pose?: PoseReading | null;
}

export interface PresenceSample extends PresenceReading {
  t: number;
  interval: number;
}

export interface AnswerSpan {
  samples: PresenceSample[];
  end: number;
}

export type Baseline = HeadAngles & PoseReading;
export type CalibrationSample = Baseline & { t: number };

type Moment = PresenceVisionIn["moments"][number];
type Observation<T> = { t: number; interval: number; value: T };
type TimedObservation<T> = Observation<T> & { end: number; continuous: boolean };

export function median(values: readonly number[]): number {
  const sorted = [...values].sort((a, b) => a - b);
  const middle = Math.floor(sorted.length / 2);
  return sorted.length % 2 ? sorted[middle] : (sorted[middle - 1] + sorted[middle]) / 2;
}

export function calibrate(samples: readonly CalibrationSample[]): Baseline | null {
  if (samples.length < BASELINE_MIN_SAMPLES || samples.at(-1)!.t - samples[0].t < BASELINE_SECONDS) return null;
  const baseline: Baseline = {
    yaw: median(samples.map((sample) => sample.yaw)),
    pitch: median(samples.map((sample) => sample.pitch)),
    shoulderY: median(samples.map((sample) => sample.shoulderY)),
    headShoulderDistance: median(samples.map((sample) => sample.headShoulderDistance)),
  };
  const stable = baseline.headShoulderDistance > 0 && samples.every((sample, i) =>
    (i === 0 || sample.t - samples[i - 1].t <= BASELINE_MAX_GAP_SECONDS) &&
    Math.abs(sample.yaw - baseline.yaw) <= BASELINE_ANGLE_TOLERANCE &&
    Math.abs(sample.pitch - baseline.pitch) <= BASELINE_ANGLE_TOLERANCE &&
    Math.abs(sample.shoulderY - baseline.shoulderY) <= BASELINE_SHOULDER_TOLERANCE &&
    Math.abs(sample.headShoulderDistance / baseline.headShoulderDistance - 1) <= BASELINE_DISTANCE_TOLERANCE,
  );
  return stable ? baseline : null;
}

function* timed<T>(observations: readonly Observation<T>[], spanEnd: number): Generator<TimedObservation<T>> {
  for (const [i, observation] of observations.entries()) {
    const { t, interval } = observation;
    const end = Math.min(t + interval, observations[i + 1]?.t ?? spanEnd, spanEnd, MAX_SEGMENT_SECONDS);
    const previous = observations[i - 1];
    if (end <= t) continue;
    // Each reading covers at most its scheduled interval, even after a long gap.
    yield { ...observation, end, continuous: i > 0 && t - previous.t <= previous.interval * (1 + SAMPLE_GAP_TOLERANCE) };
  }
}

function collectMoments(
  readings: readonly TimedObservation<boolean | null>[],
  kind: Moment["kind"],
): Moment[] {
  const moments: Moment[] = [];
  let start: number | null = null;
  let end = 0;
  function finish() {
    if (start !== null && end - start >= MOMENT_MIN_SECONDS) {
      moments.push({ t: start, kind, duration: Math.min(MAX_MOMENT_SECONDS, end - start) });
    }
    start = null;
  }
  for (const reading of readings) {
    if (!reading.continuous || !reading.value) finish();
    if (reading.value) {
      start ??= reading.t;
      end = reading.end;
    }
  }
  finish();
  return moments;
}

function countHeadMoves(readings: readonly TimedObservation<HeadAngles | null>[]): number {
  let anchor: HeadAngles | null = null;
  let movedAt: number | null = null;
  let count = 0;
  for (const { t, continuous, value } of readings) {
    if (!continuous || !value) {
      anchor = null;
      movedAt = null;
    }
    if (!value) continue;
    anchor ??= value;
    if (Math.hypot(value.yaw - anchor.yaw, value.pitch - anchor.pitch) < HEAD_MOVE_DEGREES) {
      movedAt = null;
      continue;
    }
    movedAt ??= t;
    if (t >= movedAt + HEAD_MOVE_DEBOUNCE_SECONDS) {
      count += 1;
      anchor = value;
      movedAt = null;
    }
  }
  return count;
}

export function summarizePresence(spans: readonly AnswerSpan[], baseline: Baseline | null): PresenceVisionIn | null {
  let sampled = 0;
  let faceSeconds = 0;
  let gazeSampled = 0;
  let eyeContact = 0;
  let postureSampled = 0;
  let slouched = 0;
  let headMoves = 0;
  const lookAwayMoments: Moment[] = [];
  const slouchMoments: Moment[] = [];

  for (const { samples, end } of spans) {
    const faces = Array.from(timed(samples.map(({ t, interval, face }) => ({ t, interval, value: face })), end));
    const gaze = faces.map((reading) => {
      const duration = reading.end - reading.t;
      sampled += duration;
      const face = reading.value;
      if (face) faceSeconds += duration;
      if (!face?.angles || face.gaze === null) return { ...reading, value: null };
      const looking = Math.abs(face.angles.yaw - (baseline?.yaw ?? 0)) <= EYE_CONTACT_ANGLE_LIMIT &&
        Math.abs(face.angles.pitch - (baseline?.pitch ?? 0)) <= EYE_CONTACT_ANGLE_LIMIT &&
        face.gaze <= EYE_LOOK_LIMIT;
      gazeSampled += duration;
      if (looking) eyeContact += duration;
      return { ...reading, value: !looking };
    });
    lookAwayMoments.push(...collectMoments(gaze, "look_away"));
    headMoves += countHeadMoves(faces.map((reading) => ({ ...reading, value: reading.value?.angles ?? null })));

    if (!baseline) continue;
    const poses = samples.flatMap(({ t, interval, pose }) =>
      pose === undefined ? [] : [{ t, interval: interval * POSE_FRAME_STEP, value: pose }],
    );
    const posture = Array.from(timed(poses, end), (reading) => {
      const pose = reading.value;
      if (!pose) return { ...reading, value: null };
      const slouch = pose.shoulderY - baseline.shoulderY >= SLOUCH_SHOULDER_DROP ||
        pose.headShoulderDistance <= baseline.headShoulderDistance * (1 - SLOUCH_DISTANCE_DROP);
      const duration = reading.end - reading.t;
      postureSampled += duration;
      if (slouch) slouched += duration;
      return { ...reading, value: slouch };
    });
    slouchMoments.push(...collectMoments(posture, "slouch"));
  }

  if (sampled === 0) return null;
  const faceVisibleRatio = faceSeconds / sampled;
  const reportGaze = faceVisibleRatio >= FACE_VISIBLE_MIN && gazeSampled > 0;
  const moments = [...slouchMoments, ...(reportGaze ? lookAwayMoments : [])]
    .sort((a, b) => b.duration - a.duration || a.t - b.t)
    .slice(0, MAX_MOMENTS)
    .sort((a, b) => a.t - b.t);
  return {
    version: 1,
    sampled_seconds: Math.min(sampled, MAX_SEGMENT_SECONDS),
    face_visible_ratio: faceVisibleRatio,
    eye_contact_ratio: reportGaze ? eyeContact / gazeSampled : null,
    slouch_ratio: postureSampled > 0 ? slouched / postureSampled : null,
    head_movement_events: Math.min(headMoves, MAX_HEAD_MOVEMENTS),
    baseline_ok: baseline !== null,
    moments,
  };
}
