import type { DeliverySummary, PresenceVisionIn, QuestionWithAnswer } from "./api";
import { FACE_VISIBLE_MIN, MIN_HEAD_MOVES_FOR_NOTE } from "../voice/presenceConstants";

// Below this pace, the answer is on the slow side.
const TOUCH_SLOW_WPM = 110;
// The easy-to-follow range starts here.
const EASY_MIN_WPM = 130;
// Above this pace, the answer is a touch fast.
const EASY_MAX_WPM = 160;
// Above this pace, the answer is fast.
const TOUCH_FAST_MAX_WPM = 180;
// A positive rate below one per minute gets its own wording so it never rounds to zero.
const FILLER_RATE_MIN = 1;
// "Most" means the top filler accounts for more than half of the observed fillers.
const FILLER_MAJORITY = 0.5;
// Comparing filler counts requires delivery data from at least two questions.
const MIN_QUESTIONS_FOR_SUMMARY = 2;

export function paceNote({ words, seconds, wpm }: DeliverySummary): string | null {
  if (words <= 0 || seconds <= 0) return null;
  const rounded = Math.round(wpm);
  const band =
    rounded < TOUCH_SLOW_WPM ? "on the slow side"
      : rounded < EASY_MIN_WPM ? "a touch slow"
        : rounded <= EASY_MAX_WPM ? "easy to follow"
          : rounded <= TOUCH_FAST_MAX_WPM ? "a touch fast"
            : "fast";
  const note = `Pace: ~${rounded} wpm, ${band}.`;
  return rounded >= EASY_MIN_WPM && rounded <= EASY_MAX_WPM
    ? note
    : `${note} ${EASY_MIN_WPM}–${EASY_MAX_WPM} is easy to follow.`;
}

export function fillerNote({ filler_total, filler_per_minute, seconds, top_filler, fillers }: DeliverySummary): string {
  if (filler_total === 0) return "Filler words: none detected.";

  const rate = filler_per_minute < FILLER_RATE_MIN
    ? "less than 1 per minute"
    : `about ${Math.round(filler_per_minute)} per minute`;
  const countNote = `Filler words: ${filler_total}${seconds > 0 ? ` (${rate})` : ""}.`;
  if (!top_filler || filler_total === 1) return countNote;
  const majority = fillers[top_filler] > filler_total * FILLER_MAJORITY;
  return `${countNote} ${majority ? "Most were" : "Most common:"} “${top_filler}”.`;
}

export function eyeContactNote({ eye_contact_ratio }: PresenceVisionIn): string | null {
  if (eye_contact_ratio === null) return null;
  return `Eye contact: you faced the camera about ${Math.round(eye_contact_ratio * 100)}% of the time we could estimate your gaze.`;
}

export function postureNote({ baseline_ok, slouch_ratio }: PresenceVisionIn): string | null {
  if (!baseline_ok || slouch_ratio === null) return null;
  if (slouch_ratio === 0) return "Posture: steady when measured.";
  return `Posture: you dipped below your starting position about ${Math.round(slouch_ratio * 100)}% of the time we could measure your posture.`;
}

export function headMovementNote({ head_movement_events }: PresenceVisionIn): string | null {
  if (head_movement_events < MIN_HEAD_MOVES_FOR_NOTE) return null;
  return `Head movement: your head changed position about ${head_movement_events} times.`;
}

export function formatPresenceMoment({ t, kind }: PresenceVisionIn["moments"][number]) {
  const seconds = Math.floor(t);
  return {
    time: `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, "0")}`,
    label: kind === "look_away" ? "Looked away" : "Posture dipped",
  };
}

export function questionVisionNotes(vision: PresenceVisionIn | null | undefined) {
  if (!vision || vision.face_visible_ratio < FACE_VISIBLE_MIN) return null;
  const notes = [eyeContactNote(vision), postureNote(vision), headMovementNote(vision)]
    .filter((note) => note !== null);
  const moments = vision.moments.filter(({ kind }) => kind === "look_away"
    ? vision.eye_contact_ratio !== null
    : vision.baseline_ok && vision.slouch_ratio !== null);
  return { notes, moments };
}

export function presenceSummary(questions: readonly QuestionWithAnswer[]): string | null {
  const measured = questions.flatMap(({ question_order, presence }) =>
    presence?.delivery ? [{ order: question_order, count: presence.delivery.filler_total }] : [],
  );
  if (measured.length < MIN_QUESTIONS_FOR_SUMMARY) return null;

  const most = Math.max(...measured.map(({ count }) => count));
  if (most === 0) return "No filler words were detected across your measured answers.";
  const leaders = measured.filter(({ count }) => count === most).map(({ order }) => `Q${order}`);
  const labels = new Intl.ListFormat("en", { type: "conjunction" }).format(leaders);
  return leaders.length === 1
    ? `${labels} had the most filler words.`
    : `${labels} tied for the most filler words.`;
}
