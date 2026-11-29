import { useCallback, useEffect, useRef, useState } from "react";
import { useParams } from "react-router";

import { AppHeader } from "../components/AppHeader";
import { ScoreCard } from "../components/ScoreCard";
import { Button, Icon, LinkButton, Spinner } from "../components/ui";
import { api, ApiError, type DeliverySummary, type FeedbackReport, type FollowUp, type InterviewDetail, type PresenceVisionIn, type QuestionGrade } from "../lib/api";
import { FullPageSpinner } from "../lib/auth";
import { formatDate, levelLabel, usePageTitle } from "../lib/format";
import { fillerNote, formatPresenceMoment, paceNote, presenceSummary, questionVisionNotes } from "../lib/presence";

function ListCard({ title, items }: { title: string; items: string[] }) {
  return (
    <section className="card p-7 sm:p-8">
      <h2 className="text-[20px] font-bold tracking-tight">{title}</h2>
      <ul className="mt-5 flex list-disc flex-col gap-4 pl-5 text-[15px] leading-relaxed text-fg/90 marker:text-muted">
        {items.map((item) => (
          <li key={item}>{item}</li>
        ))}
      </ul>
    </section>
  );
}

const VIDEO_LOAD_ERROR = "Couldn’t load the video for this answer.";

type RecordingSeek = { seconds: number };

/** Loads an answer's video only when its row is opened. */
function AnswerVideo({ interviewId, questionId, seek }: {
  interviewId: number;
  questionId: number;
  seek: RecordingSeek | null;
}) {
  const [url, setUrl] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const videoRef = useRef<HTMLVideoElement>(null);

  useEffect(() => {
    let objectUrl: string | null = null;
    let cancelled = false;
    api
      .recordingUrl(interviewId, questionId)
      .then(async ({ url: signedUrl }) => {
        if (cancelled) return;
        if (signedUrl) {
          setUrl(signedUrl);
          return;
        }
        const video = await api.recording(interviewId, questionId);
        if (cancelled) return;
        objectUrl = URL.createObjectURL(video);
        setUrl(objectUrl);
      })
      .catch((caught) => {
        if (cancelled) return;
        setError(caught instanceof ApiError && caught.status === 404
          ? "This video is no longer available."
          : VIDEO_LOAD_ERROR);
      });
    return () => {
      cancelled = true;
      if (objectUrl) URL.revokeObjectURL(objectUrl);
    };
  }, [interviewId, questionId]);

  useEffect(() => {
    const video = videoRef.current;
    if (!video || !seek) return;

    function playMoment(player: HTMLVideoElement, { seconds }: RecordingSeek) {
      player.currentTime = Math.min(seconds, player.duration);
      // Native controls are available if the browser blocks automatic playback.
      void player.play().catch(() => {});
    }

    if (video.readyState >= HTMLMediaElement.HAVE_METADATA) {
      playMoment(video, seek);
      return;
    }
    const onMetadata = () => playMoment(video, seek);
    video.addEventListener("loadedmetadata", onMetadata, { once: true });
    return () => video.removeEventListener("loadedmetadata", onMetadata);
  }, [url, seek]);

  if (error) return <p className="mb-5 text-[14px] text-muted">{error}</p>;
  return (
    <div className="mb-5 aspect-[4/3] w-full max-w-[480px] overflow-hidden rounded-2xl border border-line bg-panel">
      {url ? (
        <video
          ref={videoRef}
          src={url}
          controls
          playsInline
          preload="metadata"
          onError={() => setError(VIDEO_LOAD_ERROR)}
          className="size-full object-cover"
          aria-label="Your recorded answer"
        />
      ) : (
        <div className="flex size-full items-center justify-center">
          <Spinner className="size-5" />
        </div>
      )}
    </div>
  );
}

function PresenceNotes({ delivery, vision, onSeek, recordingId }: {
  delivery: DeliverySummary | null | undefined;
  vision: PresenceVisionIn | null | undefined;
  onSeek: ((seconds: number) => void) | undefined;
  recordingId: string;
}) {
  const pace = delivery && paceNote(delivery);
  const visual = questionVisionNotes(vision);
  const moments = visual?.moments ?? [];
  if (!delivery && !visual?.notes.length && !moments.length) return null;

  return (
    <section className="mb-5 rounded-2xl border border-line bg-panel px-4 py-3">
      <h3 className="mb-1 text-[13px] font-semibold">Presence · Rough coaching notes</h3>
      <ul className="space-y-1 text-[14px] leading-relaxed text-muted">
        {pace && <li>{pace}</li>}
        {delivery && <li>{fillerNote(delivery)}</li>}
        {visual?.notes.map((note) => <li key={note}>{note}</li>)}
        {moments.map((moment, index) => {
          const { label, time } = formatPresenceMoment(moment);
          return (
            <li key={`${moment.kind}-${moment.t}-${index}`}>
              {label} around{" "}
              {onSeek ? (
                <button
                  type="button"
                  aria-label={`Play recording at ${time} · ${label}`}
                  aria-controls={recordingId}
                  className="rounded-sm text-fg underline underline-offset-2 focus-visible:outline-2"
                  onClick={() => onSeek(moment.t)}
                >
                  {time}
                </button>
              ) : time}
            </li>
          );
        })}
      </ul>
    </section>
  );
}

function AnswerRow({
  interviewId,
  questionId,
  order,
  question,
  answer,
  hasRecording,
  grade,
  delivery,
  vision,
  followUps,
}: {
  interviewId: number;
  questionId: number;
  order: number;
  question: string;
  answer: string | null;
  hasRecording: boolean;
  grade: QuestionGrade | undefined;
  delivery: DeliverySummary | null | undefined;
  vision: PresenceVisionIn | null | undefined;
  followUps: FollowUp[];
}) {
  const [open, setOpen] = useState(false);
  const [recordingOpen, setRecordingOpen] = useState(false);
  const [seek, setSeek] = useState<RecordingSeek | null>(null);
  const id = `answer-${order}`;
  const recordingId = `${id}-recording`;

  function toggleAnswer() {
    if (open) {
      setRecordingOpen(false);
      setSeek(null);
    }
    setOpen(!open);
  }

  function toggleRecording() {
    setSeek(null);
    setRecordingOpen(!recordingOpen);
  }

  function seekRecording(seconds: number) {
    setSeek({ seconds });
    setRecordingOpen(true);
  }

  return (
    <li className="border-t border-line">
      <button
        type="button"
        onClick={toggleAnswer}
        aria-expanded={open}
        aria-controls={id}
        className="flex w-full items-center gap-4 py-6 text-left"
      >
        <span className="w-4 shrink-0 text-[15px] tabular-nums text-muted">{order}</span>
        <span className="flex-1 text-[16px] font-semibold leading-snug">{question}</span>
        {hasRecording && (
          <span className="hidden shrink-0 rounded-full bg-panel-2 px-2.5 py-1 text-[12px] font-semibold text-muted sm:inline">Video</span>
        )}
        {grade && (
          <span className="shrink-0 text-[15px] font-bold tabular-nums" aria-label={`Score ${grade.score} out of 100`}>
            {grade.score}
            <span className="text-[12px] font-medium text-muted">/100</span>
          </span>
        )}
        <Icon.Chevron
          className={`size-4 shrink-0 text-muted transition-transform duration-200 ${open ? "rotate-90" : ""}`}
          aria-hidden="true"
        />
      </button>
      {open && (
        <div id={id} className="rise pb-6 pl-8 pr-8">
          {grade && (
            <div className="mb-5">
              <p className="mb-1.5 text-[12px] font-semibold uppercase tracking-wide text-faint">Why {grade.score}</p>
              <p className="text-[15px] leading-relaxed text-fg/90">{grade.comment}</p>
            </div>
          )}
          <PresenceNotes
            delivery={delivery}
            vision={vision}
            onSeek={hasRecording ? seekRecording : undefined}
            recordingId={recordingId}
          />
          {hasRecording && (
            <>
              <Button
                type="button"
                variant="secondary"
                size="sm"
                className="mb-3"
                aria-expanded={recordingOpen}
                aria-controls={recordingId}
                onClick={toggleRecording}
              >
                {recordingOpen ? "Hide recording" : "Watch recording"}
              </Button>
              <div id={recordingId} hidden={!recordingOpen}>
                {recordingOpen && <AnswerVideo interviewId={interviewId} questionId={questionId} seek={seek} />}
              </div>
            </>
          )}
          <p className="mb-1.5 text-[12px] font-semibold uppercase tracking-wide text-faint">Your answer</p>
          <p className="whitespace-pre-wrap text-[15px] leading-relaxed text-fg/85">{answer ?? "No answer saved."}</p>
          {followUps.map((f) => (
            <div key={f.id} className="mt-5 border-l-2 border-line pl-4">
              <p className="mb-1.5 text-[12px] font-semibold uppercase tracking-wide text-faint">Follow-up</p>
              <p className="text-[15px] font-semibold leading-snug">{f.question_text}</p>
              <p className="mt-2 whitespace-pre-wrap text-[15px] leading-relaxed text-fg/85">{f.answer_text ?? "No answer saved."}</p>
            </div>
          ))}
        </div>
      )}
    </li>
  );
}

type GenerationState = { kind: "idle" } | { kind: "generating" } | { kind: "error"; message: string };

export default function Feedback() {
  usePageTitle("Your Feedback");
  const interviewId = Number(useParams().interviewId);
  const [interview, setInterview] = useState<InterviewDetail | null>(null);
  const [report, setReport] = useState<FeedbackReport | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [generation, setGeneration] = useState<GenerationState>({ kind: "idle" });

  const inFlightRef = useRef(false);

  const generate = useCallback(async () => {
    if (inFlightRef.current) return; // one Gemini call at a time
    inFlightRef.current = true;
    setGeneration({ kind: "generating" });
    try {
      setReport(await api.createFeedback(interviewId));
      setGeneration({ kind: "idle" });
    } catch (caught) {
      setGeneration({
        kind: "error",
        message: caught instanceof Error ? caught.message : "Could not generate feedback right now.",
      });
    } finally {
      inFlightRef.current = false;
    }
  }, [interviewId]);

  useEffect(() => {
    let cancelled = false;
    api
      .getInterview(interviewId)
      .then((detail) => {
        if (cancelled) return;
        setInterview(detail);
        if (detail.feedback) setReport(detail.feedback);
        else if (detail.status === "completed") void generate();
      })
      .catch((caught) => {
        if (!cancelled) {
          setLoadError(caught instanceof ApiError && caught.status === 404 ? "That interview doesn’t exist." : "Could not load this interview.");
        }
      });
    return () => {
      cancelled = true;
    };
  }, [interviewId, generate]);

  if (loadError) {
    return (
      <div className="min-h-dvh">
        <AppHeader />
        <div className="flex flex-col items-center gap-6 px-4 pt-32 text-center">
          <p className="text-[18px] text-muted">{loadError}</p>
          <LinkButton to="/history" variant="secondary">Back to History</LinkButton>
        </div>
      </div>
    );
  }
  if (!interview) return <FullPageSpinner label="Loading feedback" />;

  const meta = `${interview.target_role} · ${levelLabel(interview.experience_level)} · ${formatDate(interview.created_at)}`;
  const hasDelivery = interview.questions.some((question) => question.presence?.delivery);
  const summary = presenceSummary(interview.questions);

  return (
    <div className="min-h-dvh">
      <AppHeader />
      <main className="mx-auto w-full max-w-[960px] px-4 pb-24 pt-12 sm:px-6 sm:pt-16">
        <header className="rise">
          <h1 className="headline text-[44px] sm:text-[56px]">Your feedback.</h1>
          <p className="mt-3 text-[17px] text-muted">{meta}</p>
        </header>

        {hasDelivery && (
          <section className="card mt-6 px-5 py-4" aria-labelledby="presence-heading">
            <h2 id="presence-heading" className="text-[15px] font-semibold">Presence</h2>
            {summary && <p className="mt-1 text-[14px] text-muted">{summary}</p>}
            <details className="mt-2 text-[13px] text-muted">
              <summary className="w-fit cursor-pointer hover:text-fg">What is this?</summary>
              <p className="mt-2 leading-relaxed">
                These are rough coaching notes generated automatically. They don’t affect your score.
                Video never leaves your device for this analysis.
              </p>
            </details>
          </section>
        )}

        {interview.status !== "completed" ? (
          <section className="card mt-10 flex flex-col items-start gap-5 p-8">
            <p className="text-[17px] text-fg/90">
              You’ve answered {interview.answered_count} of {interview.total_questions} questions. Finish the interview to get your
              score.
            </p>
            <LinkButton to={`/interviews/${interview.id}`}>Continue Interview</LinkButton>
          </section>
        ) : report ? (
          <div className="rise mt-10 flex flex-col gap-5">
            <ScoreCard report={report} />
            <div className="grid gap-5 md:grid-cols-2">
              <ListCard title="Strengths" items={report.strengths} />
              <ListCard title="Areas for Improvement" items={report.improvements} />
            </div>
            <section className="rounded-3xl bg-[#f4f4f6] p-7 text-ink sm:p-8">
              <p className="text-[14px] font-medium text-[#55555c]">Your Next Step</p>
              <p className="mt-2 text-[22px] font-semibold leading-snug tracking-tight sm:text-[26px]">{report.next_step}</p>
            </section>
          </div>
        ) : generation.kind === "error" ? (
          <section className="card mt-10 flex flex-col items-start gap-5 p-8" role="alert">
            <p className="text-[17px] leading-relaxed text-fg/90">{generation.message}</p>
            <Button onClick={generate}>Try again</Button>
          </section>
        ) : (
          <section className="card mt-10 flex flex-col items-center gap-4 px-8 py-16 text-center" role="status">
            <Spinner className="size-7" />
            <p className="text-[18px] font-semibold">Scoring your interview…</p>
            <p className="max-w-[380px] text-[15px] text-muted">
              Reading all five answers for relevance, structure, specifics, your own contribution and delivery.
            </p>
          </section>
        )}

        <section className="mt-16" aria-labelledby="answers-heading">
          <h2 id="answers-heading" className="headline mb-4 text-[28px] sm:text-[32px]">Your answers.</h2>
          <ol className="border-b border-line">
            {interview.questions.map((q) => (
              <AnswerRow
                key={q.id}
                interviewId={interview.id}
                questionId={q.id}
                order={q.question_order}
                question={q.question_text}
                answer={q.answer_text}
                hasRecording={q.has_recording}
                grade={report?.question_grades?.find((g) => g.question_number === q.question_order)}
                delivery={q.presence?.delivery}
                vision={q.presence?.vision}
                followUps={q.follow_ups ?? []}
              />
            ))}
          </ol>
        </section>

        <div className="mt-12 flex flex-wrap gap-3">
          <LinkButton to="/interviews/new" size="lg">Practice Again</LinkButton>
          <LinkButton to="/history" variant="secondary" size="lg">View History</LinkButton>
        </div>
      </main>
    </div>
  );
}
