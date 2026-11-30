import type { DeliverySummary, QuestionWithAnswer } from "./api";
import { FILLER_BREAKDOWN_LIMIT, MIN_QUESTIONS_FOR_SUMMARY, paceBand } from "./presence";

interface MeasuredDelivery {
  order: number;
  delivery: DeliverySummary;
}

interface QuestionRow {
  id: number;
  order: number;
  wpm: number | null;
  fillers: number | null;
}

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
    perMinute: number | null;
    breakdown: { term: string; count: number }[];
    comparison: string | null;
  } | null;
  rows: QuestionRow[];
}

const questionList = new Intl.ListFormat("en", { type: "conjunction" });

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

function fillerOverview(measured: MeasuredDelivery[], seconds: number): PresenceOverview["fillers"] {
  if (!measured.length) return null;
  const counts = new Map<string, number>();
  const byQuestion = measured.map(({ order, delivery }) => {
    for (const [term, count] of Object.entries(delivery.fillers)) {
      counts.set(term, (counts.get(term) ?? 0) + count);
    }
    return { order, count: delivery.filler_total };
  });
  const total = byQuestion.reduce((sum, { count }) => sum + count, 0);
  const breakdown = [...counts]
    .filter(([, count]) => count > 0)
    .sort(([a, aCount], [b, bCount]) => bCount - aCount || a.localeCompare(b, "en"))
    .slice(0, FILLER_BREAKDOWN_LIMIT)
    .map(([term, count]) => ({ term, count }));
  let comparison = null;
  if (byQuestion.length >= MIN_QUESTIONS_FOR_SUMMARY) {
    const most = Math.max(...byQuestion.map(({ count }) => count));
    const fewest = Math.min(...byQuestion.map(({ count }) => count));
    const labelsFor = (target: number) => questionsLabel(
      byQuestion.filter(({ count }) => count === target).map(({ order }) => order),
    );
    comparison = most === fewest
      ? `${labelsFor(most)} each had ${most} detected.`
      : `${labelsFor(most)} had the most filler words (${most}). ${labelsFor(fewest)} had the fewest (${fewest}).`;
  }
  return { total, perMinute: seconds > 0 ? (total * 60) / seconds : null, breakdown, comparison };
}

function questionRow({ id, question_order, presence }: QuestionWithAnswer): QuestionRow {
  const delivery = presence?.delivery;
  return {
    id,
    order: question_order,
    wpm: delivery && delivery.words > 0 && delivery.seconds > 0 ? delivery.wpm : null,
    fillers: delivery?.filler_total ?? null,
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
