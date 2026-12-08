import { render, screen } from "@testing-library/react";
import { expect, test, vi } from "vitest";

vi.mock("./leadmaster-upload-actions", () => ({ uploadLeadMasterExport: vi.fn() }));

const { LeadMasterUploadPanel } = await import("./leadmaster-upload-panel");

test("the LeadMaster panel says when records last arrived", () => {
  const { rerender } = render(<LeadMasterUploadPanel lastSync={{ finishedAt: "2026-12-04T16:05:00.000Z", written: 2340 }} />);
  expect(screen.getByTestId("leadmaster-last-sync")).toHaveTextContent("Last synced Dec 4, 11:05 AM ET, 2,340 records.");
  rerender(<LeadMasterUploadPanel lastSync={null} />);
  expect(screen.getByTestId("leadmaster-last-sync")).toHaveTextContent("Not synced yet.");
});
