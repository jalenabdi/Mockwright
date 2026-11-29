// Sample a new camera frame at roughly 5 fps, or 2 fps on slower devices.
export const FRAME_INTERVAL_MS = 200;
export const SLOW_FRAME_INTERVAL_MS = 500;
// Pose uses every second inference frame.
export const POSE_FRAME_STEP = 2;
// Judge inference speed across fresh 10-second windows at each sampling rate.
export const PERFORMANCE_WINDOW_MS = 10_000;
export const SLOW_INFERENCE_MS = 150;
// Release a worker that stalls during initialization or while processing a frame.
export const WORKER_TIMEOUT_MS = 20_000;
export const FRAME_TIMEOUT_MS = 3_000;

// Calibrate from about three continuous seconds of usable face and pose data.
export const BASELINE_SECONDS = 3;
// Allow a short settling period for missing or unstable samples.
export const CALIBRATION_LIMIT_SECONDS = 15;
// Require at least four face/pose pairs without gaps larger than 1.5 seconds.
export const BASELINE_MIN_SAMPLES = 4;
export const BASELINE_MAX_GAP_SECONDS = 1.5;
// Keep the calibration window only when every reading is close to its median.
export const BASELINE_ANGLE_TOLERANCE = 8;
export const BASELINE_SHOULDER_TOLERANCE = 0.035;
export const BASELINE_DISTANCE_TOLERANCE = 0.15;
// Ignore posture measurements if the nose or either shoulder is occluded.
export const POSE_MIN_VISIBILITY = 0.6;

// Count camera-facing posture within ±15° of the baseline on both axes.
export const EYE_CONTACT_ANGLE_LIMIT = 15;
// Larger directional eye-look blendshapes indicate a glance away.
export const EYE_LOOK_LIMIT = 0.45;
// Suppress vision coaching if the face appears in under 60% of sampled time.
export const FACE_VISIBLE_MIN = 0.6;
// A slouch lowers the shoulders by 4% of frame height or shortens the head-to-shoulder distance by 20%.
export const SLOUCH_SHOULDER_DROP = 0.04;
export const SLOUCH_DISTANCE_DROP = 0.2;
// Call posture steady when leaning is detected in under 20% of sampled posture time.
export const STEADY_SLOUCH_RATIO_MAX = 0.2;
// Count a head movement once a 12° change holds for at least 400 ms.
export const HEAD_MOVE_DEGREES = 12;
export const HEAD_MOVE_DEBOUNCE_SECONDS = 0.4;
// Mention head movement after at least five sustained changes in an answer.
export const MIN_HEAD_MOVES_FOR_NOTE = 5;
// Tolerate half a sampling interval of scheduling jitter across adjacent readings.
export const SAMPLE_GAP_TOLERANCE = 0.5;
// Keep the five longest continuous look-away or slouch moments of at least two seconds.
export const MOMENT_MIN_SECONDS = 2;
export const MAX_MOMENTS = 5;
// API bounds for clip-relative time, moment duration, and the integer head movement count.
export const MAX_SEGMENT_SECONDS = 3600;
export const MAX_MOMENT_SECONDS = 600;
export const MAX_HEAD_MOVEMENTS = 500;
