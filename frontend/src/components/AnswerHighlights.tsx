import { useEffect, useMemo, useRef, useState } from "react";

import type { AnswerHighlight } from "../lib/api";
import { highlightSegments } from "../lib/highlightSegments";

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
}: {
  text: string;
  highlights: AnswerHighlight[];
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

  function showMark(highlightIndex: number) {
    const mark = marks.current.get(highlightIndex);
    if (!mark) return;
    mark.scrollIntoView({ behavior: "smooth", block: "center" });
    mark.focus({ preventScroll: true });
    setEmphasised(highlightIndex);
    if (emphasisTimer.current) clearTimeout(emphasisTimer.current);
    emphasisTimer.current = setTimeout(() => setEmphasised(null), 1400);
  }

  return (
    <div className="min-w-0">
      <p className="whitespace-pre-wrap break-words text-[15px] leading-relaxed text-fg/85">
        {segments.map((segment, index) => {
          if (!segment.highlight) return <span key={index}>{segment.text}</span>;
          const style = kindStyles[segment.highlight.kind];
          return (
            <mark
              key={index}
              ref={(node) => {
                if (node) marks.current.set(segment.highlightIndex, node);
                else marks.current.delete(segment.highlightIndex);
              }}
              tabIndex={0}
              title={segment.highlight.note}
              aria-label={`${style.label}: ${segment.highlight.note}`}
              className={`box-decoration-clone border-l-2 px-0.5 transition-shadow ${style.mark} ${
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
          return (
            <li key={segment.highlightIndex}>
              <button
                type="button"
                onClick={() => showMark(segment.highlightIndex)}
                className={`w-full min-w-0 border-l-2 py-1 pl-3 text-left ${style.marker}`}
              >
                <span className="block text-[12px] font-semibold uppercase tracking-wide text-muted">{style.label}</span>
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
