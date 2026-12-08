# Production job costing: discovery, gap analysis and design

Status: Stage 1 (discovery) complete, Stage 2 (architecture) drafted, implementation started with the deterministic core. Branch `claude/production-job-costing`. Nothing is merged, deployed or migrated.

## What was inspected

The PIW repository at `0194830`, the PIW production database (read-only aggregate queries, no customer rows exported), project notes, Drive, Slack and Fathom. No meeting or message discusses job costing, the labor schedule or SRS paperwork, so every business rule below comes from the mandate or from the data.

Not inspected: the contents of any real SRS or Roofr PDF. PIW keeps file metadata only, the JobNimbus key lives in the Vercel environment, and this workspace has neither. See "Blocked".

## What the data says

All figures are AllSeason production, 2026-12-08.

| Fact | Number |
|---|---|
| JobNimbus files mirrored in `jn_files` | 37,868 (6,893 PDFs) |
| `SRS Distribution-Invoice.pdf` | 209 files on 115 jobs, first 2026-04-03 |
| `SRS Distribution-Proof of Delivery-0.pdf` | 97 files |
| `<Customer>-Material-Order-#NNNN.pdf` (JobNimbus Material Order) | 145, created by Micah |
| `<Customer>-Work-Order-#NNNN-Roofing.pdf` (JobNimbus Work Order) | 141, created by Micah |
| Jobs with an ingested Roofr report | 315 |
| Signed Contract jobs (177) with an invoice / a Roofr report / both | 78 / 102 / 69 |
| Job Completed jobs (85) with an invoice | 1 |

Findings that change the design:

1. **SRS paperwork is machine-delivered.** Invoices and proofs of delivery are attached by `suppliers@jobnimbus.com`, the JobNimbus supplier integration, under two fixed file names. Classification by name and uploader is reliable; no guessing by content is needed. Invoices are 1 to 4 pages and 22 KB to 900 KB, which suggests text PDFs, not scans. Unverified until a real file is read.
2. **Duplicates are the norm, not the exception.** Jobs average 1.83 invoice files, one has 12, and that job's 12 files have only 3 distinct byte sizes. The integration re-attaches the same invoice. Dedupe must key on a content hash and on the supplier's invoice number, never on the JobNimbus file id.
3. **Micah already writes a Material Order and a Work Order in JobNimbus for most sold jobs.** These are structured JobNimbus records, not just PDFs. The work order is very likely where subcontractor scope and pay are stated. If the JobNimbus API returns their line items, they are a better source for ordered quantities and actual labor than any PDF. Confidence that the API exposes them: moderate, unverified. The warehouse sync does not pull them today.
4. **Job status cannot drive eligibility.** 78 of the 115 invoiced jobs still read "Signed Contract" and 117 Signed Contract jobs are older than 90 days. "Job Completed" is barely used before the closeout package (5 closeouts exist). A job becomes eligible for costing when supplier paperwork, a material order, a work order or a closeout exists on it, whatever its status says.
5. **The existing Roofr parser does not read the real pitch table.** All 315 ingested reports carry exactly one pitch row, always equal to the predominant pitch, and for about 215 of them its area is far from the roof total (a 27.63 square roof records 271 sqft at 8/12). No job in production shows mixed pitch. The test fixture is a 304 character synthetic text, so the tests pass while real reports do not parse. Total area, predominant pitch, facets and edge lengths look sound. Per-pitch labor is therefore not computable from stored data today.
6. **Source PDFs are not kept.** The Roofr path downloads, parses and discards. The only storage bucket is `job-closeouts`. "Inspect the source behind every number" needs a private bucket and a stored copy.
7. **The owner may have no login.** There are five profiles (Chris, Joe, Yuna, Micah and a test setter) across three company admins, one manager and one employee. Whether the "Chris" profile is 2Stack's Chris or AllSeason's owner was not confirmed. A handoff screen for the owner needs an account, or the handoff is an export.

## Gap analysis

| Capability | Exists | Change | Build |
|---|---|---|---|
| Job and file mirror, hourly, idempotent | `jobnimbus` module, `jn_jobs`, `jn_files` | Add material orders and work orders as record types if the API serves them | |
| File download with pacing and backoff | `JobNimbusClient.downloadFile` | | |
| PDF text extraction with size, page and time limits | `unpdf` in `roofr-reports.ts` | Lift into a shared reader | |
| Roofr totals, predominant pitch, edges | `jobnimbus_roofr_reports` | Fix the pitch table against real reports, backfill 320 files, add facets and waste | |
| SRS invoice and delivery parsing | | | Parser, document ledger, line items |
| Original document retention | | | Private bucket, content hash |
| Tenancy, roles, RLS helpers | `company_memberships`, `has_company_role` | Add an owner-facing read of approved costs | |
| Optimistic versioning, RPC-owned writes | `job_closeouts` pattern | Reuse | |
| Audit log | `audit_log` | Reuse for every correction and approval | |
| Installed squares, layers removed, decking sheets | `job_closeouts` | Read as labor adjustment quantities | |
| Labor rates, cost assembly, review states | | | `src/domain/job-costing.ts` (done, tested) |
| Review queue, job workspace, handoff | | | Stage 3 and 4 |
| Flagging | `JOB_CLOSEOUTS_ENABLED` pattern | | `JOB_COSTING_ENABLED` |

`cost_*` tables are 2Stack's own infrastructure cost tracking and are unrelated. `roof_pricing_*` is sales pricing. Neither is reused.

## Architecture

Three layers, each replaceable without touching the others.

**Evidence.** `job_cost_documents`: one row per distinct document on a job, keyed by `(company_id, sha256)`, with kind (`supplier_invoice`, `supplier_delivery`, `supplier_credit`, `material_order`, `work_order`, `measurement_report`), supplier, supplier document number, the JobNimbus file ids that carried it, storage path, parser name and version, outcome, and `superseded_by`. A second file with the same hash adds its file id to the existing row. Two different files with the same supplier invoice number raise a revision exception instead of adding cost twice. `job_cost_document_lines`: normalized lines with the raw text they came from, page number, SKU, description, quantity, unit, unit cents, extended cents and category. Freight, tax, discounts and credits are lines with their own kind so they are counted once at invoice level.

**Facts.** `job_cost_items`: what the job costs, one row per countable thing, each with category, amount state (`known`, `unknown`, `not_applicable`), cents, basis (`estimated`, `invoiced`, `verified`), origin (`document`, `calculation`, `manual`) and a pointer to its document or calculation. A manual correction is a new row that overrides the automated one and names its reason; sync never updates a row a person wrote. `labor_rate_schedules` and tiers: effective-dated, versioned, per company, with the calculation method on the schedule. `job_labor_estimates` stores each estimate's inputs and lines.

**Decisions.** `job_costings`: one per job, status, version for optimistic concurrency, current revision. `job_cost_approvals`: immutable snapshot rows (full JSON of items, labor lines, documents, schedule version, totals, completeness, approver, timestamp, calculation version). Updates and deletes are revoked for every role and blocked by trigger. New evidence after approval sets the job to `reopened` and the next approval writes revision n+1; revision n is never touched. `job_cost_handoff` is a view over the latest approved snapshot per job and is the data contract for ownership reporting.

Writes go through security definer RPCs that check `has_company_role('manager')`, bump the version and write `audit_log`, as closeouts do. The worker is one bounded Inngest function after the warehouse sync: classify new files, download, hash, store, parse, recompute.

AllSeason-specific pieces are data, not code: the labor schedule rows, the supplier file-name patterns (already in `job_closeout_settings`), and the status rules. SRS and Roofr parsing are separate modules behind a common `parse(bytes) -> lines | failure` shape.

### Calculation rules (implemented in `src/domain/job-costing.ts`)

- Money is integer cents; area is whole square feet. Labor per pitch is `area x rate / 100`, half cents rounded up, summed per line.
- A tier covers pitches up to and including its ceiling, so 8/12 is standard and 8.5/12 is steep.
- Method is on the schedule: `proportional_by_pitch` (default, per the mandate) or `whole_job_at_steepest`. Every estimate records the method and carries `method_unconfirmed` until the schedule is confirmed.
- Labor uses measured area only, never the waste ladder or ordered quantities.
- Flags: pitch table not within 2% of the roof total, any area at 2/12 or flatter, unconfirmed method.
- Totals sum known amounts only. One unknown item makes the job `incomplete`. Zero, unknown and not applicable are distinct.

### Extraction strategy

Deterministic text parsing first, because the documents are machine-generated by one supplier system and a parser that fails loudly is better for a ledger than a model that guesses. Every parsed invoice must reconcile: lines plus freight plus tax equals the stated total to the cent, or the document is an exception and contributes nothing. A model is considered only as a fallback for scans, and its output would go through the same reconciliation. This choice is provisional until real invoices are read.

## Unresolved business rules

Each needs an answer from AllSeason before any number reaches ownership reporting.

1. Steep premium: per pitch area, or whole job once any qualifying pitch is present?
2. Is the $120 / $145 schedule what crews are actually paid, and since when? Does it include tear-off of one layer?
3. Do work orders state the agreed subcontractor amount? If so, that is actual labor and the schedule is only the estimate.
4. Billable squares: Roofr measured area, squares on the work order, or squares installed from the closeout?
5. Are SRS invoices the final price, and do credits and returns arrive as separate documents through the same integration?
6. Is sales tax on materials part of job cost?
7. Who pays for and records dumpsters, permits and decking, and is there paperwork for any of them? Decking and extra layers have quantities in the closeout but no rate.
8. Low-slope sections (2/12 and under): same schedule or separate?
9. Which jobs count: roof replacements only, or repairs, R&R and solar-and-roof too?
10. Does the owner want a login, a weekly export, or both?

## Blocked

- **SRS parser and Roofr pitch fix:** need real files. Ten SRS invoices (including one multi-page and one job with a supplement or return), three proofs of delivery, three material orders, three work orders and ten Roofr reports (at least three with more than one pitch).
- **Material and work order sync:** needs one authenticated read of the JobNimbus API to confirm the endpoints and fields.

## Not blocked, next

Migrations for the three layers with RLS and pgTAP tests, labor schedule seed for AllSeason (unconfirmed), document ledger and dedupe, review queue and job workspace against Roofr totals and manual entry, immutable approval snapshots and the handoff view. The SRS parser slots in when samples arrive.

## Test record

`src/domain/job-costing.test.ts`: 14 tests covering single pitch, mixed pitch, all steep, exactly 8/12, whole-job method, rounding, schedule effective dates, credits, zero versus unknown versus not applicable, duplicate items, automatic status and reopen after approval. Extraction accuracy: not measured, no real document has been read.
