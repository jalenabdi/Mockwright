import type { ReactNode } from "react";

import { Icon } from "./ui";
import type { QuestionWithAnswer } from "../lib/api";
import type { FillerRatingLabel } from "../lib/presence";
import { interviewOverview } from "../lib/presenceOverview";

function MetricTile({
  title,
  value,
  secondary,
  children,
}: {
  title: string;
  value: string;
  secondary?: boolean;
  children: ReactNode;
}) {
  return (
    <div className={`min-w-0 rounded-2xl border border-line bg-panel-2 p-4 sm:p-5${secondary ? " text-muted" : ""}`}>
      <h3 className="text-sm font-semibold text-muted">{title}</h3>
      <p className={`mt-2 font-bold tracking-tight tabular-nums ${secondary ? "text-base" : "text-2xl"}`}>{value}</p>
      <div className="mt-2 space-y-1 text-sm leading-relaxed text-muted">{children}</div>
    </div>
  );
}

const rateFormat = new Intl.NumberFormat("en", { maximumFractionDigits: 1 });

function rateLabel(rate: number): string {
  return rate > 0 && rateFormat.format(rate) === "0" ? "Less than 0.1" : rateFormat.format(rate);
}

const FILLER_RATING_CHIP: Record<FillerRatingLabel, string> = {
  Good: "border-emerald-400/40 bg-emerald-400/12 text-fg",
  Acceptable: "border-line-strong bg-panel text-fg",
  "Room to improve": "border-amber-400/40 bg-amber-400/12 text-fg",
};

function FillerRatingChip({ rating }: { rating: FillerRatingLabel }) {
  return (
    <span className={`inline-flex rounded-full border px-2.5 py-0.5 text-xs font-medium ${FILLER_RATING_CHIP[rating]}`}>
      {rating}
    </span>
  );
}

function fillersCellLabel({ count, rating }: { count: number; rating: FillerRatingLabel | null }): string {
  if (rating) return `${count} · ${rating}`;
  return String(count);
}

export function PresenceOverview({ questions }: { questions: readonly QuestionWithAnswer[] }) {
  const overview = interviewOverview(questions);
  if (!overview) return null;
  const { pace, fillers, rows } = overview;

  return (
    <section className="card mt-6 p-4 sm:p-6" aria-labelledby="presence-heading">
      <h2 id="presence-heading" className="text-xl font-bold tracking-tight">Presence</h2>
      <p className="mt-1 text-sm text-muted">Rough coaching notes from your interview</p>
      <div className="mt-4 grid gap-3 sm:grid-cols-2">
        {pace && (
          <MetricTile title="Pace" value={`~${Math.round(pace.wpm)} wpm`}>
            <p className="first-letter:uppercase">{pace.band} · {pace.duration}</p>
            {pace.range && <p>{pace.range}</p>}
            {pace.timingNote && <p>{pace.timingNote}</p>}
          </MetricTile>
        )}
        {fillers && (
          <MetricTile
            title="Filler words"
            value={fillers.total === 1 ? "1 detected" : `${fillers.total} detected`}
            secondary
          >
            <div className="flex flex-wrap items-center gap-2">
              {fillers.rating && <FillerRatingChip rating={fillers.rating} />}
              {fillers.perMinute !== null && fillers.total > 0 && (
                <span className="text-xs tabular-nums">{rateLabel(fillers.perMinute)} per minute</span>
              )}
            </div>
            {fillers.breakdown.length > 0 && (
              <ul aria-label="Most common filler words" className="flex flex-wrap gap-1.5 pt-1">
                {fillers.breakdown.map(({ term, count }) => (
                  <li key={term} className="rounded-full border border-line-strong bg-panel px-2.5 py-0.5 text-xs tabular-nums text-fg">
                    {term} ×{count}
                  </li>
                ))}
              </ul>
            )}
            {fillers.topQuestion && <p>{fillers.topQuestion}</p>}
          </MetricTile>
        )}
      </div>
      <table className="mt-5 w-full border-collapse text-left text-xs sm:text-sm">
        <caption className="pb-2 text-left text-sm font-semibold">By question</caption>
        <thead className="text-muted">
          <tr className="border-b border-line-strong">
            <th scope="col" className="py-2 pr-2 font-medium">Q#</th>
            <th scope="col" className="px-2 py-2 text-right font-medium">WPM</th>
            <th scope="col" className="px-2 py-2 text-right font-medium">Fillers</th>
          </tr>
        </thead>
        <tbody className="tabular-nums">
          {rows.map(({ id, order, wpm, fillers: fillerCell }) => (
            <tr key={id} className="border-b border-line">
              <th scope="row" className="py-2 pr-2 font-medium">Q{order}</th>
              <td className="px-2 py-2 text-right">{wpm === null ? "—" : Math.round(wpm)}</td>
              <td className="px-2 py-2 text-right">{fillerCell ? fillersCellLabel(fillerCell) : "—"}</td>
            </tr>
          ))}
        </tbody>
      </table>
      <details className="group mt-4 text-sm text-muted">
        <summary className="flex w-fit cursor-pointer list-none items-center gap-2 rounded-sm hover:text-fg [&::-webkit-details-marker]:hidden">
          <Icon.Chevron className="size-3.5 group-open:rotate-90" aria-hidden="true" />
          What is this?
        </summary>
        <p className="mt-2 leading-relaxed">
          These rough coaching notes are generated automatically and don’t affect your score.
        </p>
      </details>
    </section>
  );
}