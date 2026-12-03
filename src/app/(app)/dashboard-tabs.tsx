import Link from "next/link";

export type DashboardTab = "today" | "lead-review";

export function parseDashboardTab(value: string | string[] | undefined): DashboardTab {
  return value === "lead-review" ? "lead-review" : "today";
}

// Tabs under the home page header. "Lead review" is the queue of ActiveProspect
// leads whose roofs were drawn automatically and that nobody has accepted yet.
export function DashboardTabs({ active, leadReviewCount }: { active: DashboardTab; leadReviewCount: number }) {
  const tabs: Array<{ id: DashboardTab; label: string; href: string; count?: number }> = [
    { id: "today", label: "Today", href: "/" },
    { id: "lead-review", label: "Lead review", href: "/?tab=lead-review", count: leadReviewCount },
  ];
  return (
    <nav aria-label="Dashboard" className="flex gap-1 border-b border-border">
      {tabs.map((tab) => {
        const current = tab.id === active;
        return (
          <Link
            key={tab.id}
            href={tab.href}
            aria-current={current ? "page" : undefined}
            className={`-mb-px inline-flex items-center gap-1.5 border-b-2 px-3 py-2 text-sm font-medium ${
              current ? "border-tint text-ink" : "border-transparent text-ink-subtle hover:text-ink"
            }`}
          >
            {tab.label}
            {tab.count ? " " : null}
            {tab.count ? (
              <span className="rounded-full bg-warning-bg px-1.5 text-xs font-semibold text-warning">
                {tab.count.toLocaleString()}
              </span>
            ) : null}
          </Link>
        );
      })}
    </nav>
  );
}
