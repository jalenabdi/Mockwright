import { useEffect, useMemo, useRef, useState } from "react";

import type { AnswerHighlight } from "../lib/api";
import { highlightSegments } from "../lib/highlightSegments";
import { formatTimestamp } from "../lib/recordingSeek";

const kindStyles: Record<AnswerHighlight["kind"], {
  label: string;
  mark: string;
  marker: string;
}> = {
  strength: {
    label: "Strong part",
    mark: "border-emerald-400 bg-emerald-400/15 text-fg",
    marker: "border-emerald-400",
  },
  fix: {
    label: "Could be sharper",
    mark: "border-sky-400 bg-sky-400/15 text-fg",
    marker: "border-sky-400",
  },
  deduction: {
    label: "Cost you points",
    mark: "border-amber-400 bg-amber-400/15 text-fg",
    marker: "border-amber-400",
  },
};

function shortenQuote(quote: string): string {
  return quote.length <= 80 ? quote : `${quote.slice(0, 77)}…`;
}

export function AnswerHighlights({
  text,
  highlights,
  onSeek,
}: {
  text: string;
  highlights: AnswerHighlight[];
  onSeek?: (startSeconds: number) => void;
}) {
  const segments = useMemo(() => highlightSegments(text, highlights), [text, highlights]);
  const matched = segments.filter((segment) => segment.highlight !== undefined);
  const marks = useRef(new Map<number, HTMLElement>());
  const emphasisTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const [emphasised, setEmphasised] = useState<number | null>(null);

  useEffect(() => () => {
    if (emphasisTimer.current) clearTimeout(emphasisTimer.current);
  }, []);

  if (!matched.length) {
    return <p className="whitespace-pre-wrap text-[15px] leading-relaxed text-fg/85">{text}</p>;
  }

  function emphasiseMark(highlightIndex: number) {
    setEmphasised(highlightIndex);
    if (emphasisTimer.current) clearTimeout(emphasisTimer.current);
    emphasisTimer.current = setTimeout(() => setEmphasised(null), 1400);
  }

  function showMark(highlightIndex: number) {
    const mark = marks.current.get(highlightIndex);
    if (!mark) return;
    mark.scrollIntoView({ behavior: "smooth", block: "center" });
    mark.focus({ preventScroll: true });
    emphasiseMark(highlightIndex);
  }

  function timedStart(highlight: AnswerHighlight): number | null {
    return onSeek && typeof highlight.start_seconds === "number" && Number.isFinite(highlight.start_seconds)
      ? highlight.start_seconds
      : null;
  }

  function activateHighlight(highlight: AnswerHighlight, highlightIndex: number) {
    const startSeconds = timedStart(highlight);
    if (startSeconds === null) {
      showMark(highlightIndex);
      return;
    }
    emphasiseMark(highlightIndex);
    onSeek?.(startSeconds);
  }

  return (
    <div className="min-w-0">
      <p className="whitespace-pre-wrap break-words text-[15px] leading-relaxed text-fg/85">
        {segments.map((segment, index) => {
          if (!segment.highlight) return <span key={index}>{segment.text}</span>;
          const style = kindStyles[segment.highlight.kind];
          const startSeconds = timedStart(segment.highlight);
          const timestamp = startSeconds === null ? null : formatTimestamp(startSeconds);
          return (
            <mark
              key={index}
              ref={(node) => {
                if (node) marks.current.set(segment.highlightIndex, node);
                else marks.current.delete(segment.highlightIndex);
              }}
              tabIndex={0}
              role={timestamp ? "button" : undefined}
              title={segment.highlight.note}
              aria-label={timestamp
                ? `Jump to ${timestamp} in the recording: ${segment.highlight.note}`
                : `${style.label}: ${segment.highlight.note}`}
              onClick={timestamp ? () => activateHighlight(segment.highlight, segment.highlightIndex) : undefined}
              onKeyDown={timestamp ? (event) => {
                if (event.key !== "Enter" && event.key !== " ") return;
                event.preventDefault();
                activateHighlight(segment.highlight, segment.highlightIndex);
              } : undefined}
              className={`box-decoration-clone border-l-2 px-0.5 transition-shadow ${style.mark} ${
                timestamp ? "cursor-pointer" : ""
              } ${
                emphasised === segment.highlightIndex ? "ring-2 ring-white/70 ring-offset-2 ring-offset-ink" : ""
              }`}
            >
              {segment.text}
            </mark>
          );
        })}
      </p>
      <ul className="mt-3 space-y-2">
        {matched.map((segment) => {
          const highlight = segment.highlight;
          const style = kindStyles[highlight.kind];
          const startSeconds = timedStart(highlight);
          const timestamp = startSeconds === null ? null : formatTimestamp(startSeconds);
          return (
            <li key={segment.highlightIndex}>
              <button
                type="button"
                onClick={() => activateHighlight(highlight, segment.highlightIndex)}
                className={`w-full min-w-0 border-l-2 py-1 pl-3 text-left ${style.marker}`}
              >
                <span className="flex flex-wrap items-center gap-x-2 gap-y-1 text-[12px] font-semibold uppercase tracking-wide text-muted">
                  <span>{style.label}</span>
                  {timestamp && (
                    <span className="rounded-full bg-panel-2 px-2 py-0.5 text-[11px] normal-case tracking-normal text-fg/85">
                      ▶ {timestamp}
                    </span>
                  )}
                </span>
                <span className="mt-0.5 block break-words text-[13px] text-faint">“{shortenQuote(highlight.quote)}”</span>
                <span className="mt-1 block break-words text-[14px] leading-relaxed text-fg/85">{highlight.note}</span>
              </button>
            </li>
          );
        })}
      </ul>
    </div>
  );
}
