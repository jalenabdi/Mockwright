import type { DeliverySummary, PresenceVisionIn, QuestionWithAnswer } from "./api";
import { FACE_VISIBLE_MIN, STEADY_SLOUCH_RATIO_MAX } from "../voice/presenceConstants";
import { FILLER_BREAKDOWN_LIMIT, MIN_QUESTIONS_FOR_SUMMARY, paceBand } from "./presence";

interface MeasuredDelivery {
  order: number;
  delivery: DeliverySummary;
}

interface MeasuredVision {
  order: number;
  vision: PresenceVisionIn;
}

interface QuestionRow {
  id: number;
  order: number;
  wpm: number | null;
  fillers: number | null;
  eyeContact: number | null;
  posture: "steady" | "leaned in or back" | null;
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
  eyeContact: {
    ratio: number;
    steadiest: string;
    lookAway: string;
  } | null;
  posture: {
    ratio: number;
    headMovements: number;
    headMovementsPerMinute: number;
    steadyQuestions: number;
    measuredQuestions: number;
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

function eyeContactOverview(measured: MeasuredVision[]): PresenceOverview["eyeContact"] {
  const samples = measured.flatMap(({ order, vision }) => vision.eye_contact_ratio === null ? [] : [{
    order,
    ratio: vision.eye_contact_ratio,
    seconds: vision.sampled_seconds,
    lookAways: vision.moments.filter(({ kind }) => kind === "look_away").length,
  }]);
  if (!samples.length) return null;
  const seconds = samples.reduce((sum, sample) => sum + sample.seconds, 0);
  const ratio = samples.reduce((sum, sample) => sum + sample.ratio * sample.seconds, 0) / seconds;
  const highest = Math.max(...samples.map((sample) => sample.ratio));
  const steadiest = questionsLabel(samples.filter((sample) => sample.ratio === highest).map(({ order }) => order));
  const most = Math.max(...samples.map((sample) => sample.lookAways));
  const lookAway = questionsLabel(samples.filter((sample) => sample.lookAways === most).map(({ order }) => order));
  return {
    ratio,
    steadiest: `Eye contact was steadiest on ${steadiest}.`,
    lookAway: most ? `${lookAway} had the most look-away moments (${most}).` : "No look-away moments were detected.",
  };
}

function eligibleVision(vision: PresenceVisionIn | null | undefined): vision is PresenceVisionIn {
  return !!vision && vision.sampled_seconds > 0 && vision.face_visible_ratio >= FACE_VISIBLE_MIN;
}

function postureRatio(vision: PresenceVisionIn): number | null {
  return vision.baseline_ok ? vision.slouch_ratio : null;
}

function postureOverview(measured: MeasuredVision[]): PresenceOverview["posture"] {
  const samples = measured.flatMap(({ vision }) => {
    const ratio = postureRatio(vision);
    return ratio === null ? [] : [{ ratio, seconds: vision.sampled_seconds, moves: vision.head_movement_events }];
  });
  if (!samples.length) return null;
  const seconds = samples.reduce((sum, sample) => sum + sample.seconds, 0);
  const headMovements = samples.reduce((sum, sample) => sum + sample.moves, 0);
  return {
    ratio: samples.reduce((sum, sample) => sum + sample.ratio * sample.seconds, 0) / seconds,
    headMovements,
    headMovementsPerMinute: (headMovements * 60) / seconds,
    steadyQuestions: samples.filter(({ ratio }) => ratio < STEADY_SLOUCH_RATIO_MAX).length,
    measuredQuestions: samples.length,
  };
}

function questionRow({ id, question_order, presence }: QuestionWithAnswer): QuestionRow {
  const delivery = presence?.delivery;
  const vision = eligibleVision(presence?.vision) ? presence.vision : null;
  const slouch = vision ? postureRatio(vision) : null;
  return {
    id,
    order: question_order,
    wpm: delivery && delivery.words > 0 && delivery.seconds > 0 ? delivery.wpm : null,
    fillers: delivery?.filler_total ?? null,
    eyeContact: vision?.eye_contact_ratio ?? null,
    posture: slouch === null ? null : slouch < STEADY_SLOUCH_RATIO_MAX ? "steady" : "leaned in or back",
  };
}

export function interviewOverview(questions: readonly QuestionWithAnswer[]): PresenceOverview | null {
  const measured = questions.flatMap(({ question_order, presence }) =>
    presence?.delivery ? [{ order: question_order, delivery: presence.delivery }] : [],
  );
  const vision = questions.flatMap(({ question_order, presence }) =>
    eligibleVision(presence?.vision) ? [{ order: question_order, vision: presence.vision }] : [],
  );
  const eyeContact = eyeContactOverview(vision);
  const posture = postureOverview(vision);
  if (!measured.length && !eyeContact && !posture) return null;
  const seconds = measured.reduce((sum, { delivery }) => sum + delivery.seconds, 0);
  return {
    pace: paceOverview(measured, seconds),
    fillers: fillerOverview(measured, seconds),
    eyeContact,
    posture,
    rows: questions.map(questionRow),
  };
}
