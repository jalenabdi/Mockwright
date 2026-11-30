import { describe, expect, it } from "vitest";

import type { DeliverySummary } from "./api";
import { fillerNote } from "./presence";

const NORMS = {
  filler_typical_max_per_100_words: 3.636364,
  filler_high_min_per_100_words: 10.931818,
} as const;

function delivery(overrides: Partial<DeliverySummary> = {}): DeliverySummary {
  return {
    words: 100, seconds: 60, wpm: 100, seconds_source: "speech",
    filler_total: 0, filler_per_minute: 0, fillers: {}, top_filler: null,
    ...overrides,
  };
}

describe("fillerNote", () => {
  it("returns null when filler_level is missing", () => {
    expect(fillerNote(delivery({ filler_total: 3, top_filler: "um" }))).toBeNull();
  });

  it("returns null when filler_level is null", () => {
    expect(fillerNote(delivery({ filler_level: null, filler_total: 3 }))).toBeNull();
  });

  it("describes typical fillers", () => {
    expect(fillerNote(delivery({ filler_level: "typical", ...NORMS }))).toBe(
      "Filler words: in the normal range for natural speech.",
    );
  });

  it("describes above-typical fillers with the top term", () => {
    expect(fillerNote(delivery({
      filler_level: "above_typical",
      filler_total: 5,
      top_filler: "um",
      ...NORMS,
    }))).toBe(
      "Filler words: a few more than usual (5, mostly 'um'). A short silent pause works just as well.",
    );
  });

  it("omits the mostly phrase when there is no top_filler", () => {
    expect(fillerNote(delivery({
      filler_level: "above_typical",
      filler_total: 5,
      top_filler: null,
      ...NORMS,
    }))).toBe(
      "Filler words: a few more than usual (5). A short silent pause works just as well.",
    );
  });

  it("describes high fillers with the top term", () => {
    expect(fillerNote(delivery({
      filler_level: "high",
      filler_total: 14,
      top_filler: "like",
      ...NORMS,
    }))).toBe(
      "Filler words: noticeably frequent (14, mostly 'like'). Try pausing silently while you think.",
    );
  });
});