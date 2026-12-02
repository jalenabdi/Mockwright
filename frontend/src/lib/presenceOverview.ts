import type { DeliverySummary, QuestionWithAnswer } from "./api";
import {
  FILLER_TILE_BREAKDOWN_LIMIT,
  MIN_QUESTIONS_FOR_SUMMARY,
  fillerRating,
  paceBand,
  type FillerRatingLabel,
} from "./presence";

interface MeasuredDelivery {
  order: number;
  delivery: DeliverySummary;
}

interface QuestionFillersCell {
  count: number;
  rating: FillerRatingLabel | null;
}

interface QuestionRow {
  id: number;
  order: number;
  wpm: number | null;
  fillers: QuestionFillersCell | null;
}

export type FillerBand = "typical" | "above_typical" | "high";

export interface PresenceOverview {
  pace: {
    wpm: number;
    band: string;
    seconds: number;
    duration: string;
    range: string | null;
    timingNote: string | null;
  } | null;
  fillers: {
    total: number;
    level: FillerBand | null;
    rating: FillerRatingLabel | null;
    perMinute: number | null;
    breakdown: { term: string; count: number }[];
    topQuestion: string | null;
  } | null;
  rows: QuestionRow[];
}

const questionList = new Intl.ListFormat("en", { type: "conjunction" });
const MIN_WORDS_FOR_FILLER_BAND = 60;

function questionsLabel(orders: number[]): string {
  return questionList.format(orders.map((order) => `Q${order}`));
}

function formatDuration(seconds: number): string {
  const rounded = Math.round(seconds);
  const minutes = Math.floor(rounded / 60);
  const remainder = rounded % 60;
  if (rounded === 0) return "Less than 1 s of speaking";
  const parts = [minutes ? `${minutes} min` : "", remainder ? `${remainder} s` : ""];
  return `${parts.filter(Boolean).join(" ")} of speaking`;
}

function paceOverview(measured: MeasuredDelivery[], seconds: number): PresenceOverview["pace"] {
  const words = measured.reduce((sum, { delivery }) => sum + delivery.words, 0);
  if (words <= 0 || seconds <= 0) return null;

  const wpm = (words * 60) / seconds;
  const ranked = measured.filter(({ delivery }) => delivery.words > 0 && delivery.seconds > 0)
    .sort((a, b) => a.delivery.wpm - b.delivery.wpm || a.order - b.order);
  const slowest = ranked[0];
  const fastest = ranked.at(-1);
  const label = ({ order, delivery }: MeasuredDelivery) => `~${Math.round(delivery.wpm)} wpm on Q${order}`;
  return {
    wpm,
    band: paceBand(wpm),
    seconds,
    duration: formatDuration(seconds),
    range: slowest && fastest && slowest !== fastest
      ? `From ${label(slowest)} to ${label(fastest)}.`
      : null,
    timingNote: measured.some(({ delivery }) => delivery.seconds_source === "timer")
      ? "Roughly measured because some answers were timed by the clock."
      : null,
  };
}

function fillerBand(
  totalFillers: number,
  totalWords: number,
  typicalMax: number | undefined,
  highMin: number | undefined,
): FillerBand | null {
  if (totalWords < MIN_WORDS_FOR_FILLER_BAND || typicalMax === undefined || highMin === undefined) {
    return null;
  }
  const per100 = (totalFillers / totalWords) * 100;
  if (per100 <= typicalMax) return "typical";
  if (per100 >= highMin) return "high";
  return "above_typical";
}

function fillerOverview(measured: MeasuredDelivery[], seconds: number): PresenceOverview["fillers"] {
  if (!measured.length) return null;
  const counts = new Map<string, number>();
  const byQuestion = measured.map(({ order, delivery }) => {
    for (const [term, count] of Object.entries(delivery.fillers)) {
      counts.set(term, (counts.get(term) ?? 0) + count);
    }
    return { order, count: delivery.filler_total };
  });
  const totalWords = measured.reduce((sum, { delivery }) => sum + delivery.words, 0);
  const total = byQuestion.reduce((sum, { count }) => sum + count, 0);
  const thresholdSource = measured.find(({ delivery }) =>
    delivery.filler_typical_max_per_100_words !== undefined
    && delivery.filler_high_min_per_100_words !== undefined,
  )?.delivery;
  const level = fillerBand(
    total,
    totalWords,
    thresholdSource?.filler_typical_max_per_100_words,
    thresholdSource?.filler_high_min_per_100_words,
  );
  const breakdown = total > 0
    ? [...counts]
        .filter(([, count]) => count > 0)
        .sort(([a, aCount], [b, bCount]) => bCount - aCount || a.localeCompare(b, "en"))
        .slice(0, FILLER_TILE_BREAKDOWN_LIMIT)
        .map(([term, count]) => ({ term, count }))
    : [];
  const rating = level === "typical" ? "Good"
    : level === "above_typical" ? "Acceptable"
      : level === "high" ? "Room to improve"
        : null;
  let topQuestion = null;
  if (level !== "typical" && level !== null && byQuestion.length >= MIN_QUESTIONS_FOR_SUMMARY) {
    const most = Math.max(...byQuestion.map(({ count }) => count));
    topQuestion = `${questionsLabel(
      byQuestion.filter(({ count }) => count === most).map(({ order }) => order),
    )} had the most filler words (${most}).`;
  }
  return {
    total, level, rating, perMinute: seconds > 0 ? (total * 60) / seconds : null, breakdown, topQuestion,
  };
}

function questionRow({ id, question_order, presence }: QuestionWithAnswer): QuestionRow {
  const delivery = presence?.delivery;
  if (!delivery) {
    return { id, order: question_order, wpm: null, fillers: null };
  }
  return {
    id,
    order: question_order,
    wpm: delivery.words > 0 && delivery.seconds > 0 ? delivery.wpm : null,
    fillers: { count: delivery.filler_total, rating: fillerRating(delivery) },
  };
}

export function interviewOverview(questions: readonly QuestionWithAnswer[]): PresenceOverview | null {
  const measured = questions.flatMap(({ question_order, presence }) =>
    presence?.delivery ? [{ order: question_order, delivery: presence.delivery }] : [],
  );
  if (!measured.length) return null;
  const seconds = measured.reduce((sum, { delivery }) => sum + delivery.seconds, 0);
  return {
    pace: paceOverview(measured, seconds),
    fillers: fillerOverview(measured, seconds),
    rows: questions.map(questionRow),
  };
}