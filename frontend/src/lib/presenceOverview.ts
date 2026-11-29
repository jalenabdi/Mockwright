import type { DeliverySummary, QuestionWithAnswer } from "./api";
import { paceBand } from "./presence";

interface MeasuredDelivery {
  order: number;
  delivery: DeliverySummary;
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

export function interviewOverview(questions: readonly QuestionWithAnswer[]): PresenceOverview | null {
  const measured = questions.flatMap(({ question_order, presence }) =>
    presence?.delivery ? [{ order: question_order, delivery: presence.delivery }] : [],
  );
  if (!measured.length) return null;
  const seconds = measured.reduce((sum, { delivery }) => sum + delivery.seconds, 0);
  return { pace: paceOverview(measured, seconds) };
}
