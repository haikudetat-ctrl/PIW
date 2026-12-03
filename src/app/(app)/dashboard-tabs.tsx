import Link from "next/link";

export type DashboardTab = "today" | "roof-review";

export function parseDashboardTab(value: string | string[] | undefined): DashboardTab {
  return value === "roof-review" ? "roof-review" : "today";
}

// Tabs under the home page header. "Roof review" is the queue of roofs drawn
// automatically for ActiveProspect leads that nobody has checked yet.
export function DashboardTabs({ active, roofReviewCount }: { active: DashboardTab; roofReviewCount: number }) {
  const tabs: Array<{ id: DashboardTab; label: string; href: string; count?: number }> = [
    { id: "today", label: "Today", href: "/" },
    { id: "roof-review", label: "Roof review", href: "/?tab=roof-review", count: roofReviewCount },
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
