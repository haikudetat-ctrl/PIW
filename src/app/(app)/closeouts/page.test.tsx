import { render, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, expect, test, vi } from "vitest";

const queue = vi.hoisted(() => ({ rows: [] as Record<string, unknown>[], pendingDrafts: [] as { closeout_id: string }[] }));

vi.mock("@/lib/supabase/server", () => ({
  createServerClient: vi.fn(async () => ({
    rpc: async (name: string) => {
      if (name !== "list_job_closeout_queue") throw new Error(`unexpected rpc ${name}`);
      return { data: queue.rows, error: null };
    },
    from: (table: string) => {
      if (table !== "job_closeout_content_drafts") throw new Error(`unexpected table ${table}`);
      return { select: () => ({ eq: async () => ({ data: queue.pendingDrafts, error: null }) }) };
    },
  })),
}));

const notFound = vi.hoisted(() =>
  vi.fn(() => {
    throw new Error("NEXT_NOT_FOUND");
  }),
);
vi.mock("next/navigation", () => ({ notFound }));

const { default: CloseoutsPage } = await import("./page");

beforeEach(() => {
  vi.stubEnv("JOB_CLOSEOUTS_ENABLED", "true");
});

afterEach(() => {
  vi.unstubAllEnvs();
});

test("is not found while closeouts are switched off", async () => {
  vi.stubEnv("JOB_CLOSEOUTS_ENABLED", "false");
  await expect(CloseoutsPage()).rejects.toThrow("NEXT_NOT_FOUND");
});

function row(overrides: Record<string, unknown>) {
  return {
    job_jnid: crypto.randomUUID(),
    job_number: "4512",
    status_name: "Signed Contract",
    status_stage: "sold",
    customer_name: "Dana Whitfield",
    city: "Linwood",
    sales_rep_name: "Pete Thomas",
    job_type: "Roof & RR",
    delivered_at: "2026-11-17T17:21:47Z",
    photo_count: 48,
    closeout_id: null,
    closeout_status: null,
    homeowner_signed: false,
    submitted_at: null,
    writeback_state: null,
    ...overrides,
  };
}

test("splits jobs into ready, in progress and submitted, and flags jobs JobNimbus never moved", async () => {
  queue.rows = [
    row({ customer_name: "Dana Whitfield" }),
    row({ customer_name: "Ray Ortiz", status_name: "Quoted", status_stage: "quoted" }),
    row({ customer_name: "Lena Park", closeout_id: crypto.randomUUID(), closeout_status: "draft", homeowner_signed: true }),
    row({
      customer_name: "Sam Cole",
      closeout_id: crypto.randomUUID(),
      closeout_status: "submitted",
      submitted_at: "2026-11-19T15:00:00Z",
      writeback_state: "failed",
    }),
  ];

  render(await CloseoutsPage());

  const ready = screen.getByRole("region", { name: "Ready to close out" });
  expect(within(ready).getByText("Dana Whitfield")).toBeInTheDocument();
  expect(within(ready).getByText("JobNimbus says Quoted")).toBeInTheDocument();
  expect(within(ready).getAllByText("48 photos since delivery")).toHaveLength(2);

  const inProgress = screen.getByRole("region", { name: "In progress" });
  expect(within(inProgress).getByText("Lena Park")).toBeInTheDocument();
  expect(within(inProgress).getByText("Homeowner signed")).toBeInTheDocument();

  const submitted = screen.getByRole("region", { name: "Submitted" });
  expect(within(submitted).getByText("Filing failed")).toBeInTheDocument();
  expect(within(submitted).getByRole("link", { name: /Sam Cole/ })).toHaveAttribute(
    "href",
    expect.stringMatching(/^\/closeouts\//),
  );
});

test("explains an empty queue", async () => {
  queue.rows = [];
  render(await CloseoutsPage());
  expect(screen.getByText(/New jobs show up here when their delivery receipt reaches JobNimbus/)).toBeInTheDocument();
});

test("lists submitted closeouts whose marketing drafts still need review, only when drafting is on", async () => {
  const closeoutId = crypto.randomUUID();
  queue.rows = [
    row({ customer_name: "Dana Whitfield", closeout_id: closeoutId, closeout_status: "submitted", submitted_at: "2026-12-02T15:00:00Z" }),
    row({ customer_name: "Sam Ortiz", closeout_id: crypto.randomUUID(), closeout_status: "submitted", submitted_at: "2026-12-01T15:00:00Z" }),
  ];
  queue.pendingDrafts = [{ closeout_id: closeoutId }, { closeout_id: closeoutId }];

  const { unmount } = render(await CloseoutsPage());
  expect(screen.queryByRole("region", { name: "Marketing drafts to review" })).toBeNull();
  unmount();

  vi.stubEnv("CLOSEOUT_CONTENT_ENABLED", "true");
  render(await CloseoutsPage());
  const review = screen.getByRole("region", { name: "Marketing drafts to review" });
  expect(within(review).getByText("Dana Whitfield")).toBeTruthy();
  expect(within(review).queryByText("Sam Ortiz")).toBeNull();
});
