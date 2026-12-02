import { describe, expect, it } from "vitest";

import type { AnswerTimeline } from "../lib/api";
import { buildAnswerTimeline } from "./answerTimeline";

describe("buildAnswerTimeline", () => {
  const words: AnswerTimeline["words"] = [["We", 0.43, 0.51], ["shipped.", 0.52, 0.96]];

  it("uses one video start and a separate first audio frame for each answer", () => {
    const recordingStartedAt = 1000;
    expect(buildAnswerTimeline(recordingStartedAt, 3320, words)).toEqual({ video_offset_seconds: 2.32, words });
    expect(buildAnswerTimeline(recordingStartedAt, 43160, words)).toEqual({ video_offset_seconds: 42.16, words });
  });

  it("omits the timeline without a recording, initial frame, or final words", () => {
    expect(buildAnswerTimeline(null, 3320, words)).toBeUndefined();
    expect(buildAnswerTimeline(1000, null, words)).toBeUndefined();
    expect(buildAnswerTimeline(1000, 3320, [])).toBeUndefined();
  });

  it("omits out-of-range times so they cannot block the answer save", () => {
    expect(buildAnswerTimeline(1000, 999, words)).toBeUndefined();
    expect(buildAnswerTimeline(1000, 1801001, words)).toBeUndefined();
    expect(buildAnswerTimeline(1000, 3320, [["word", 900, 901]])).toBeUndefined();
  });
});
