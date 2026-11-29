import { describe, expect, it } from "vitest";

import type { DeliverySummary, PresenceVisionIn, QuestionWithAnswer } from "./api";
import { interviewOverview } from "./presenceOverview";

function delivery(overrides: Partial<DeliverySummary> = {}): DeliverySummary {
  return {
    words: 100, seconds: 60, wpm: 100, seconds_source: "speech",
    filler_total: 0, filler_per_minute: 0, fillers: {}, top_filler: null,
    ...overrides,
  };
}

function vision(overrides: Partial<PresenceVisionIn> = {}): PresenceVisionIn {
  return {
    version: 1, sampled_seconds: 60, face_visible_ratio: 0.9, eye_contact_ratio: 0.8,
    slouch_ratio: 0.1, baseline_ok: true, head_movement_events: 3, moments: [],
    ...overrides,
  };
}

function question(order: number, presence: QuestionWithAnswer["presence"] = null): QuestionWithAnswer {
  return {
    id: order, question_order: order, question_text: "What happened?",
    answer_text: "I shipped the feature.", has_recording: false, follow_ups: [], presence,
  };
}

describe("interviewOverview", () => {
  it("weights pace by duration and shows the band, duration, and question range", () => {
    const overview = interviewOverview([
      question(1, { delivery: delivery({ words: 40, seconds: 15, wpm: 160 }), vision: null }),
      question(2, { delivery: delivery({ words: 100, seconds: 45, wpm: 133.33 }), vision: null }),
    ]);

    expect(overview?.pace).toMatchObject({
      wpm: 140, band: "easy to follow", seconds: 60, duration: "1 min of speaking",
      range: "From ~133 wpm on Q2 to ~160 wpm on Q1.",
      timingNote: null,
    });
  });

  it("notes when some answers used the clock", () => {
    const overview = interviewOverview([
      question(1, { delivery: delivery(), vision: null }),
      question(2, { delivery: delivery({ seconds_source: "timer" }), vision: null }),
    ]);

    expect(overview?.pace?.timingNote).toMatch(/some answers were timed by the clock/);
  });

  it("totals fillers, weights their rate by time, and orders the top five with alphabetical ties", () => {
    const overview = interviewOverview([
      question(1, { delivery: delivery({
        seconds: 30, filler_total: 10, fillers: { um: 5, like: 2, uh: 2, so: 1 },
      }), vision: null }),
      question(2, { delivery: delivery({
        seconds: 90, filler_total: 7, fillers: { like: 2, um: 1, actually: 3, basically: 1 },
      }), vision: null }),
    ]);

    expect(overview?.fillers).toEqual({
      total: 17,
      perMinute: 8.5,
      breakdown: [
        { term: "um", count: 6 }, { term: "like", count: 4 }, { term: "actually", count: 3 },
        { term: "uh", count: 2 }, { term: "basically", count: 1 },
      ],
      comparison: "Q1 had the most filler words (10). Q2 had the fewest (7).",
    });
  });

  it("weights eye contact by sampled time and counts look-away moments separately", () => {
    const overview = interviewOverview([
      question(1, { delivery: null, vision: vision({
        sampled_seconds: 15, eye_contact_ratio: 0.4,
      }) }),
      question(2, { delivery: null, vision: vision({
        sampled_seconds: 45, eye_contact_ratio: 0.8,
        moments: [{ t: 5, kind: "look_away", duration: 2 }, { t: 15, kind: "slouch", duration: 3 }],
      }) }),
    ]);

    expect(overview?.eyeContact?.ratio).toBeCloseTo(0.7);
    expect(overview?.eyeContact?.steadiest).toBe("Eye contact was steadiest on Q2.");
    expect(overview?.eyeContact?.lookAway).toBe("Q2 had the most look-away moments (1).");
  });

  it("weights calibrated posture and head movement by sampled time", () => {
    const overview = interviewOverview([
      question(1, { delivery: null, vision: vision({
        sampled_seconds: 20, slouch_ratio: 0.1, head_movement_events: 2,
      }) }),
      question(2, { delivery: null, vision: vision({
        sampled_seconds: 80, slouch_ratio: 0.5, head_movement_events: 8,
      }) }),
      question(3, { delivery: null, vision: vision({ baseline_ok: false }) }),
    ]);

    expect(overview?.posture?.ratio).toBeCloseTo(0.42);
    expect(overview?.posture).toMatchObject({
      headMovements: 10, headMovementsPerMinute: 6, steadyQuestions: 1, measuredQuestions: 2,
    });
  });

  it("excludes low visibility and zero-length vision samples, and accepts visibility at the minimum", () => {
    const overview = interviewOverview([
      question(1, { delivery: null, vision: vision({
        face_visible_ratio: 0.59, eye_contact_ratio: 0, slouch_ratio: 1, head_movement_events: 99,
      }) }),
      question(2, { delivery: null, vision: vision({ face_visible_ratio: 0.6 }) }),
      question(3, { delivery: null, vision: vision({ sampled_seconds: 0 }) }),
    ]);

    expect(overview?.eyeContact?.ratio).toBeCloseTo(0.8);
    expect(overview?.posture?.ratio).toBeCloseTo(0.1);
    expect(overview?.posture?.headMovements).toBe(3);
  });

  it("returns null for typed-only answers", () => {
    expect(interviewOverview([question(1), question(2, { delivery: null, vision: null })])).toBeNull();
  });

  it("keeps delivery and a row per question when vision data is missing", () => {
    expect(interviewOverview([
      question(1, { delivery: delivery(), vision: null }), question(2),
    ])).toMatchObject({
      pace: { wpm: 100 },
      fillers: { total: 0, perMinute: 0, breakdown: [], comparison: null },
      eyeContact: null,
      posture: null,
      rows: [
        { order: 1, wpm: 100, fillers: 0, eyeContact: null, posture: null },
        { order: 2, wpm: null, fillers: null, eyeContact: null, posture: null },
      ],
    });
  });
});
