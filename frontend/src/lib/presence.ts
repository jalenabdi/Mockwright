import type { DeliverySummary } from "./api";

// Below this pace, the answer is on the slow side.
const TOUCH_SLOW_WPM = 110;
// The easy-to-follow range starts here.
const EASY_MIN_WPM = 130;
// Above this pace, the answer is a touch fast.
const EASY_MAX_WPM = 160;
// Above this pace, the answer is fast.
const TOUCH_FAST_MAX_WPM = 180;
// Comparing filler counts requires delivery data from at least two questions.
export const MIN_QUESTIONS_FOR_SUMMARY = 2;
// Show the five most frequent filler terms in the interview overview.
export const FILLER_BREAKDOWN_LIMIT = 5;
// Show the top three filler terms on the overview tile when fillers stand out.
export const FILLER_TILE_BREAKDOWN_LIMIT = 3;

export type FillerRatingLabel = "Good" | "Acceptable" | "Room to improve";

export function paceBand(wpm: number): string {
  const rounded = Math.round(wpm);
  return rounded < TOUCH_SLOW_WPM ? "on the slow side"
      : rounded < EASY_MIN_WPM ? "a touch slow"
        : rounded <= EASY_MAX_WPM ? "easy to follow"
          : rounded <= TOUCH_FAST_MAX_WPM ? "a touch fast"
            : "fast";
}

export function paceNote({ words, seconds, wpm }: DeliverySummary): string | null {
  if (words <= 0 || seconds <= 0) return null;
  const rounded = Math.round(wpm);
  const note = `Pace: ~${rounded} wpm, ${paceBand(wpm)}.`;
  return rounded >= EASY_MIN_WPM && rounded <= EASY_MAX_WPM
    ? note
    : `${note} ${EASY_MIN_WPM}–${EASY_MAX_WPM} is easy to follow.`;
}

export function fillerRating({ filler_level }: DeliverySummary): FillerRatingLabel | null {
  if (filler_level == null) return null;
  if (filler_level === "typical") return "Good";
  if (filler_level === "above_typical") return "Acceptable";
  return "Room to improve";
}

function wordsLabel(count: number): string {
  return count === 1 ? "word" : "words";
}

function mostlyPhrase(filler_total: number, top_filler: string | null): string {
  if (!top_filler || filler_total === 0) return "";
  return ` (mostly '${top_filler}')`;
}

function countInWordsPhrase(filler_total: number, words: number): string {
  return `${filler_total} in ${words} ${wordsLabel(words)}`;
}

export function fillerNote(delivery: DeliverySummary | null | undefined): string | null {
  if (delivery == null) return null;
  const { filler_total, filler_level, top_filler, words } = delivery;
  if (words <= 0) return null;
  if (filler_level == null) {
    return `Filler words: ${countInWordsPhrase(filler_total, words)}. Too short to rate.`;
  }
  const inWords = countInWordsPhrase(filler_total, words);
  const mostly = mostlyPhrase(filler_total, top_filler);
  if (filler_level === "typical") {
    return `Filler words: Good. ${inWords}, within the normal range for natural speech.`;
  }
  if (filler_level === "above_typical") {
    return `Filler words: Acceptable. ${inWords}${mostly}, a little above typical. A short silent pause works just as well.`;
  }
  return `Filler words: Room to improve. ${inWords}${mostly}. Try pausing silently while you think.`;
}

export function questionPresenceNotes(delivery: DeliverySummary): string[] {
  return [paceNote(delivery), fillerNote(delivery)]
    .filter((note): note is string => note !== null && note !== "");
}