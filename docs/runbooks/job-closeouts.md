# Job closeouts

Operator guide for the production closeout package: what the production
manager sees, how PIW fills it in, what the homeowner signs, and how the
package gets back to JobNimbus.

Filing to JobNimbus ships switched off. Closeouts, photos, the homeowner
sign-off and the PDF all work without it; writes to JobNimbus wait until the
per-company setting below is turned on.

## How it fits together

```
JobNimbus (hourly warehouse sync → jn_jobs, jn_files, jobnimbus_records)
  │  supplier delivery receipt on the job ("SRS Distribution Proof of Delivery")
  ▼
/closeouts queue: jobs delivered in the last 60 days, open closeouts, recent submissions
  │  Start closeout → start_job_closeout()
  │   • prefill: job fields, delivery date, supplier paperwork, Roofr report
  │   • install days: days with 5+ crew photos taken on or after delivery
  ▼
job-closeout-worker (Inngest, event + every 10 min)
  │  copies install-window photos from JobNimbus, one paced client
  │  sharp: upright, 480px WebP thumbnail + 1400px JPEG print copy, EXIF dropped
  │  → private storage bucket job-closeouts
  ▼
/closeouts/[jnid]: dates, crew, squares, checklist, up to 12 photos, open items
  │  "Save and hand to homeowner" → /signoff/[closeoutId] (no app navigation)
  │   homeowner confirms completion, photo release yes/no, review link yes/no, signs
  ▼
Submit → submit_job_closeout() queues two writes
  │  attach_package: render PDF → keep a copy in storage → JobNimbus presigned upload
  │  set_completed_status: only after the package is attached
  ▼
JobNimbus job: closeout PDF attached, status moved to the completed status
```

## Switching closeouts on

Closeouts ship switched off. With `JOB_CLOSEOUTS_ENABLED` unset or not
`true`, the sidebar link and the "Close out job" button are hidden, the
closeout, sign-off and PDF routes answer 404, the server actions refuse, and
the worker is not served. The code is safe to deploy before the migration.

1. Apply `supabase/migrations/20261208150000_job_closeouts.sql` and confirm
   it appears in migration history.
2. Set `JOB_CLOSEOUTS_ENABLED=true` in PIW Production and redeploy so Inngest
   registers `job-closeout-worker`.
3. Open `/closeouts` as a manager and start one closeout on a finished job.
   Check the photos copy and the PDF preview before handing a phone to a
   homeowner.

To switch off again, set the variable to `false` and redeploy. Closeouts and
signatures already saved stay in the database.

## Marketing drafts

When a closeout is submitted and the homeowner allowed photos, the worker
drafts three pieces: a website project post, a Facebook post and a Google
Business Profile post. They show on the closeout page under "Marketing
drafts" and in the "Marketing drafts to review" list on `/closeouts`. A
manager edits, approves or sets each one aside and copies the text to post
it. PIW publishes nothing.

What a draft is built from, in order of importance:

1. **The story**, from two questions on the closeout form: why the homeowner
   replaced the roof, and what the crew found once the old roof was off.
   Plus the one-line feature note, layers removed and decking replaced.
2. **Details**, in a homeowner's words: the month, the shingle line, the
   size in square feet, whether the roof is steep, days on site.
3. **Company facts** from `job_closeout_settings.content_company_facts`: one
   per line, things true of every job that a draft may state (credentials,
   years in business, financing, service area, license number).

A closeout with no story gets a Facebook post and a Google Business post but
no website post, and the closeout page says why. The story can be added on a
submitted closeout under "The story of this job"; saving it replaces the
drafts with new ones.

The website post is written around the phrase "roof replacement in <town>,
<state>" and comes with a search description, a page address and suggested
photo alt text. The writing instructions live in `writingGuide()` in
`src/modules/closeouts/content.ts`; that is the place to change how drafts
read.

What a draft never says: the homeowner's name, the street address, the sales
rep, prices, or the production notes. The drafting input does not include
those, and each draft is checked for them before it is kept. Any of the
manager's answers that names the homeowner or the street is left out. A
model draft is also rejected for roofing jargon ("squares", a pitch ratio).

Switching it on:

1. Apply `supabase/migrations/20261208160000_job_closeout_content.sql` and
   `20261208170000_job_closeout_content_seo.sql`.
2. Set `CLOSEOUT_CONTENT_ENABLED=true` in PIW Production (it also needs
   `JOB_CLOSEOUTS_ENABLED=true`) and redeploy.
3. Optional: set `ANTHROPIC_API_KEY` so a model writes the drafts from the
   job's facts. Without it, or when a model's draft fails a check, the
   built-in wording is used and the draft is labeled "Built-in wording".
   `CLOSEOUT_CONTENT_MODEL` overrides the default model.
   `CLOSEOUT_CONTENT_EFFORT` (`low`, `medium` or `high`) sets how much the
   model thinks before writing. Thinking is billed as output and counts
   toward the request's token limit, so a draft costs a few cents rather
   than a fraction of one; `low` or `medium` brings that down.
4. Optional: set the company's voice, closing line and link:

   ```sql
   insert into public.job_closeout_settings
     (company_id, content_voice, content_call_to_action, content_link, content_company_facts)
   values ('<company id>', '<how the company sounds>', '<closing line>', 'https://<estimate page>',
     E'<fact one>\n<fact two>')
   on conflict (company_id) do update set
     content_voice = excluded.content_voice,
     content_call_to_action = excluded.content_call_to_action,
     content_link = excluded.content_link,
     content_company_facts = excluded.content_company_facts,
     updated_at = now();
   ```

Only closeouts submitted after the migration is applied, or still without
drafts, are picked up: three attempts, ten minutes apart. The reason for a
failure or a fallback is shown on the closeout page.

Before publishing project posts on a website, group them by town rather than
giving every job a thin page of its own, and skip jobs with nothing
distinctive to say. Near-identical pages per job or per town are what
Google's spam policies call doorway pages.

## Who can use it

Managers and above (the same access as the pipeline). The production
manager needs a manager login in Rake. The homeowner signs on the manager's
signed-in phone; the sign-off page shows no prices, notes or other jobs.

## Turning on JobNimbus filing

1. Confirm the company's JobNimbus API key can edit jobs and upload files.
   The warehouse sync only reads, so a read-only key works for the sync and
   fails here with a 401 or 403 the closeout page explains.
2. Add the settings row:

   ```sql
   insert into public.job_closeout_settings (company_id, jobnimbus_writeback_enabled)
   values ('<company id>', true)
   on conflict (company_id) do update set jobnimbus_writeback_enabled = true, updated_at = now();
   ```

3. Closeouts submitted while filing was off go out on the next sweep.

Other settings on the same row:

| Column | Default | Meaning |
|---|---|---|
| `completed_status_name` | `Job Completed` | JobNimbus status a closed job moves to |
| `delivery_receipt_pattern` | `proof of delivery` | File names (regex, case-insensitive) that mark materials delivered |
| `package_document_pattern` | `proof of delivery\|distribution invoice\|material order` | Supplier paperwork listed in the package |

The worker runs only where `JOB_CLOSEOUTS_ENABLED=true` and
`INTEGRATIONS_JOBNIMBUS_SYNC_ENABLED=true`.

## Safety rules built in

- **Package before status.** The status write is claimable only after the
  package write succeeded, so a completed job always carries its package.
- **No double uploads.** Creating a JobNimbus upload is not retried except on
  a 429. If an attempt recorded an upload ticket, the next attempt first
  checks whether the hourly sync has seen that file and stops if so. A crash
  between the ticket and the upload can still leave an empty placeholder
  file in JobNimbus; it would show in the job's files.
- **No status regressions.** A job JobNimbus already treats as completed
  (for example "Pending Payments") is left alone. A job marked lost is not
  moved; the write fails with an explanation and can be retried after the
  job is checked.
- **Signed means locked.** Once the homeowner signs, the finish date and open
  items can't change until the manager clears the sign-off. The open items
  are part of the sentence the homeowner signs.
- **Wording is versioned.** `HOMEOWNER_TERMS_VERSION` in
  `src/domain/closeouts.ts` is stored with each signature. Change it whenever
  the homeowner-facing wording changes.

## When something goes wrong

| Symptom | Where to look |
|---|---|
| Job missing from the queue | Its delivery receipt name doesn't match `delivery_receipt_pattern`, or the hourly sync hasn't run. Any sold job can still be closed from its job page ("Close out job"). |
| Photos stuck on "Copying" | `job_closeouts.photos_status`, `photos_error`. Failed preparation is retried twice, ten minutes apart; after that the package goes without photos. |
| iPhone photos not shown | HEIC can't be decoded here. They stay in JobNimbus and are counted under the photo grid. |
| "Filing failed" | The write's `outcome_detail` on the closeout page. Retry from there once the cause is fixed. |
| Install days look wrong | They come from photo timestamps (`date_file_created`). The manager's dates win once saved. |

Retries back off 2, 4, 8, 16 minutes and give up after five attempts.
