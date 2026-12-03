import Link from "next/link";
import { secondaryButtonClasses } from "@/components/ui/form";
import { createServerClient } from "@/lib/supabase/server";
import { formatWaiting } from "@/modules/dashboard/my-day";

const ROOF_REVIEW_LIMIT = 50;

export type RoofReviewRow = {
  id: string;
  address: string;
  squares: number | string;
  predominant_pitch_rise: number | null;
  review_flags: unknown;
  created_at: string;
};

type Supabase = Awaited<ReturnType<typeof createServerClient>>;

/** How many roofs drawn automatically are still waiting for someone to review them. */
export function countUnreviewedAutoDrafts(supabase: Supabase) {
  return supabase
    .from("roof_measurements")
    .select("id", { count: "exact", head: true })
    .eq("origin", "auto")
    .is("reviewed_at", null);
}

export async function loadRoofReview(supabase: Supabase): Promise<{ rows: RoofReviewRow[]; total: number }> {
  const [{ data, error }, { count, error: countError }] = await Promise.all([
    supabase
      .from("roof_measurements")
      .select("id, address, squares, predominant_pitch_rise, review_flags, created_at")
      .eq("origin", "auto")
      .is("reviewed_at", null)
      .order("created_at", { ascending: false })
      .limit(ROOF_REVIEW_LIMIT),
    countUnreviewedAutoDrafts(supabase),
  ]);
  if (error || countError) throw new Error("Failed to load roofs to review");
  return { rows: data ?? [], total: count ?? 0 };
}

function flagsOf(value: unknown): string[] {
  return Array.isArray(value) ? value.filter((flag): flag is string => typeof flag === "string") : [];
}

export function RoofReviewList({ rows, total, now }: { rows: RoofReviewRow[]; total: number; now: Date }) {
  return (
    <section aria-labelledby="roof-review" className="flex flex-col gap-2">
      <div className="flex items-baseline justify-between gap-3 px-1">
        <h2 id="roof-review" className="text-[17px] font-semibold tracking-tight text-ink">
          Roofs to review{" "}
          <span className="text-[13px] font-normal text-ink-subtle">
            {total > rows.length ? `newest ${rows.length} of ${total.toLocaleString()}` : `${total} waiting`}
          </span>
        </h2>
      </div>
      <p className="px-1 text-[13px] text-ink-subtle">
        Drawn automatically for ActiveProspect leads and not checked yet. Open one, fix it against the aerial and save to
        mark it reviewed.
      </p>
      <ul className="overflow-hidden rounded-2xl bg-surface shadow-card">
        {rows.map((row) => {
          const flags = flagsOf(row.review_flags);
          const pitch = row.predominant_pitch_rise === null ? null : `${row.predominant_pitch_rise}/12`;
          return (
            <li key={row.id} className="flex items-center gap-3 border-b border-border px-4 py-3 last:border-b-0">
              <div className="min-w-0 flex-1">
                <Link href={`/roof-measure?m=${row.id}`} className="text-sm font-medium text-ink hover:text-tint">
                  {row.address}
                </Link>
                <p className="truncate text-xs text-ink-subtle">
                  {Number(row.squares).toFixed(1)} sq{pitch ? ` · ${pitch}` : ""}
                  {flags.length > 0 ? ` · ${flags[0]}` : ""}
                </p>
              </div>
              {flags.length > 0 ? (
                <span className="hidden shrink-0 rounded-full bg-warning-bg px-2 py-0.5 text-xs font-medium text-warning sm:inline">
                  {flags.length} to check
                </span>
              ) : null}
              <span className="shrink-0 text-xs text-ink-subtle">{formatWaiting(row.created_at, now)}</span>
              <Link href={`/roof-measure?m=${row.id}`} className={`${secondaryButtonClasses} shrink-0`}>
                Review
              </Link>
            </li>
          );
        })}
        {rows.length === 0 ? (
          <li className="px-4 py-6 text-center text-[13px] text-ink-subtle">No roof drafts waiting for review.</li>
        ) : null}
      </ul>
    </section>
  );
}
