import type { AnswerTimeline } from "../lib/api";

export function buildAnswerTimeline(
  recordingStartedAt: number | null,
  firstAudioFrameSentAt: number | null,
  words: AnswerTimeline["words"],
): AnswerTimeline | undefined {
  if (recordingStartedAt === null || firstAudioFrameSentAt === null || !words.length) return;

  const video_offset_seconds = (firstAudioFrameSentAt - recordingStartedAt) / 1000;
  // Omit timing data that would prevent an otherwise valid answer from saving.
  if (!(video_offset_seconds >= 0 && video_offset_seconds <= 1800) || words.length > 3000) return;
  if (words.some(([word, start, end]) =>
    typeof word !== "string" || Array.from(word).length > 64
      || !Number.isFinite(start) || start < 0 || start > 900
      || !Number.isFinite(end) || end < 0 || end > 900
  )) return;

  return { video_offset_seconds, words };
}
