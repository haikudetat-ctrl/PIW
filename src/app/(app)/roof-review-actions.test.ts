import { expect, test, vi } from "vitest";

vi.mock("@/lib/supabase/server", () => ({ createServerClient: vi.fn() }));
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));
vi.mock("next/navigation", () => ({ redirect: vi.fn() }));

const { acceptNoticeFor } = await import("./roof-review-actions");

test("names what happened when a lead is accepted", async () => {
  expect(await acceptNoticeFor(null, false)).toBe("accepted");
  expect(await acceptNoticeFor(null, true)).toBe("linked");
  expect(await acceptNoticeFor({ code: "22023" }, false)).toBe("missing_contact");
  expect(await acceptNoticeFor({ code: "23505" }, false)).toBe("duplicate_phone");
  expect(await acceptNoticeFor({ code: "42501" }, false)).toBe("failed");
});
