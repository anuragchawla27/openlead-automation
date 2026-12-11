# OpenLead V1 Audit and Migration Plan (Gate G1)

Purpose: document what V1 contains, what it already covers from the V2 blueprint, what is missing, and how to move to V2 without losing anything. This is the first deliverable of the V1-to-V2 plan.

Scope chosen: V2-lite (database, claims and verification, three scores, review queue with audit, quota tracking, local email checks). Signals, the full dashboard and extra providers are deferred.

Status of this document: inventory comes from the exported workflow files. Items marked CHECK must be confirmed by opening the workflow or sheet.

## 1. Workflow inventory (71 nodes in 4 workflows)

| Workflow | Nodes | Role |
|---|---|---|
| openlead-master | 50 | Discovery, scraping, extraction, verification, scoring, routing and storage for the B2B and talent tracks |
| openlead-outreach | 7 | Drafts emails for Master leads; nothing is sent |
| openlead-dispatch | 11 | Approval gate, suppression check, Gmail send (test mode) |
| openlead-error-handler | 3 | Error Trigger, alert builder, Telegram message |

### openlead-master by stage

| Stage | Nodes |
|---|---|
| Entry | Intake Form, Daily Schedule, Scheduled Campaign |
| Parse and validate | Parse Prompt (Groq), Parameter Normalizer, Prompt Not Empty, Config Valid, Split Queries |
| Search | SerpAPI Request, Extract Hits, Is B2B?, Extract Reddit Hits |
| Scrape | Scrape Page, Clean Page Text, Add About URL, Scrape About, Merge About, Mark Unusable Pages, Has Context?, Mark No Context |
| Extract (B2B) | Build LLM Context, Groq Extract, Verify Extraction, Needs Retry?, Groq Extract (fallback), Verify Extraction (fallback), Merge Extractions |
| Validate, score, route | Validation Controller, Scoring Engine, Score Router, Dedup Check, Read Master Domains, Drop Existing Master, Prepare Rows |
| Store (B2B) | Write Raw, Write Master, Write Review, Write Quarantine |
| Talent track | Reddit Text From SERP, Scrape Reddit Post, Build Talent Context, Groq Talent Extract, Verify & Score Talent, Talent Not Rejected?, Write Talent, Write Talent Quarantine, Extract Web Talent Hits, Scrape Talent Page, Build Web Talent Context, Merge Talent Inputs |

## 2. Providers and storage in use

| Item | V1 | Note |
|---|---|---|
| Search | SerpAPI | Free tier quota; no usage tracking inside the workflow |
| LLM | Groq gpt-oss-120b, fallback gpt-oss-20b | Free tier; calls spaced 25 s |
| Storage | Google Sheets, 6 tabs | Raw, Review, Quarantine, Master, Suppression, Talent |
| Email | Gmail OAuth | TEST_MODE on by default |
| Alerts | Telegram bot | Error workflow only |
| Hosting | Local Docker, n8n on port 5678 | Data in a Docker volume |
| Version control | GitHub, feature branch to pull request | main at 4601aba at handover |

## 3. V1 safeguards that must be preserved

| Safeguard | Where |
|---|---|
| Quote, name and email kept only if on the page | Verify Extraction and its fallback |
| Score and route computed by code | Scoring Engine, Score Router |
| Exclusion keyword veto | Validation Controller |
| City must be proven to reach Master | Scoring Engine |
| Domain dedup against Master | Dedup Check, Drop Existing Master |
| Every rejection stores a reason | Write Quarantine |
| Human approval gate, suppression, 5 sends per run | Dispatch workflow |
| Draft rules and UNSUBSCRIBE footer added by code | Verify & Assemble Draft |
| Talent snippet-only cap, shared-quote and seeking-intent rules | Verify & Score Talent |
| Telegram alert on uncaught failure | Error handler |
| 10 test suites (547 checks), 24-case QA matrix | tests/ |

## 4. Gap analysis against the V2 blueprint

| Blueprint item | V1 status | V2-lite action |
|---|---|---|
| Relational database | Missing (Sheets only) | Supabase Postgres, Sheets kept running |
| Claim-level evidence with source and excerpt | Partial (one evidence quote per lead, stored as text) | claims and sources tables |
| Verification statuses (Supported, Contradicted, Unknown, Stale and so on) | Missing | Add status vocabulary |
| Field-level freshness | Missing (talent post age only) | Per-field refresh thresholds |
| Separate Fit, Evidence, Opportunity scores | Missing (single score) | Three scores, version string |
| Score versioning | Missing (weights in code) | SCORE_VERSION constant stored with each score |
| Company size supported, inferred or unknown | Missing (size scored, not enforced) | Size claim with status |
| Entity resolution | Partial (domain match only) | Normalised domain plus name match, conservative |
| Search cache and content hashing | Missing | Cache table, content_hash on sources |
| Provider quota tracking and stop | Missing | provider_usage table, hard daily limit |
| Retry with backoff | Partial (fixed 5 s, TC-03 PARTIAL) | Bounded retry, retry-after, pause provider |
| Review-to-Master promotion | Missing (manual copy) | review_queue with decision and audit_logs |
| Suppression enforced | Partial (checked at send, added by hand) | Registry table, check at draft and export |
| Email checks | Partial (syntax only) | Add DNS/MX, role, disposable-domain list |
| Signals | Missing | Deferred |
| Dashboard | Missing | Deferred; use Supabase table editor or Sheets |
| Workflow run tracking, quota alerts | Partial (error alert only; continue-on-fail nodes do not alert) | workflow_runs table, quota alert |
| Backup and restore | Not documented beyond git | Backup procedure in section 7 |
| Telemetry metrics | Partial (QA matrix metrics measured by hand) | Metrics queries on the database |

## 5. V1 to V2 workflow mapping

| V2 workflow | V1 equivalent |
|---|---|
| WF-01 Campaign Controller | Intake Form to Split Queries |
| WF-02 Search Provider Router | SerpAPI Request (no cache or quota) |
| WF-03 Result Normalizer | Extract Hits, Is B2B? |
| WF-04 Entity Resolver | Dedup Check (domain only) |
| WF-05 Research Scheduler | Missing |
| WF-06 Website Research | Scrape Page, Scrape About, Clean Page Text |
| WF-07 Evidence Extraction | Build LLM Context, Groq Extract, Verify Extraction |
| WF-08 Verification Engine | Verify Extraction, Validation Controller (partial) |
| WF-09 Signals Engine | Missing (deferred) |
| WF-10 Scoring Engine | Scoring Engine, Score Router |
| WF-11 Review and Outreach | openlead-outreach and openlead-dispatch |
| WF-12 Monitoring and Refresh | openlead-error-handler (alerts only) |

## 6. Known V1 issues to carry into V2 (from the handover and QA report)

1. Company size range is scored, not enforced; one 51-200 company reached Master.
2. Four Master leads have thin stored evidence even though the manual check found them correct.
3. Fixed 5 s retry delay (TC-03 PARTIAL).
4. No approval column on the Review sheet.
5. Re-runs can leave stale Review rows beside Quarantine rows.
6. Unsubscribe replies are not read automatically.
7. Continue-on-fail nodes do not raise Telegram alerts.
8. Mean lead time was never measured from n8n executions.
9. SENDER_ADDRESS is still a placeholder; Google OAuth tokens expire every 7 days in testing mode.
10. Lead volume: 8 Master and 11 talent records against a target of 20 each.

## 7. Backup and migration plan

Principles: additive and reversible. V1 keeps running unchanged while V2 is built beside it. Nothing is deleted. Sheets stay the source of truth until the database has been compared with them and agreed.

Backup steps (run once now, then before each migration step):

1. Tag the baseline: `git tag v1-baseline` then `git push origin v1-baseline` (run on main, after `git branch --show-current` shows main).
2. Workflow exports are already in `workflows/` and `handover/workflows/` in git.
3. Download each Google Sheet tab as CSV (File, Download, CSV) into a folder outside the repo. These files hold names and emails, so they must not be committed.
4. Back up the n8n data volume (find its name with `docker volume ls`). This contains credentials, so keep it private and outside the repo.
5. Record the date and file names in a private note.

Migration steps (later):

1. Create the Supabase schema; no workflow changes yet.
2. Import the CSV snapshots into the new tables as V1 records, marked `source = v1`.
3. Add dual write from the workflows: Sheets first, database second. A database failure must not stop a run.
4. Compare row counts and sample records between Sheets and the database.
5. Add new V2 logic (claims, statuses, scores) behind a campaign setting, so V1 behaviour can be restored.
6. Switch reads to the database only after the comparison passes. Keep the sheets as an export.

Rollback: turn the V2 setting off and run the `v1-baseline` workflows.

## 8. Decisions to confirm with Pranav (from blueprint section 17)

1. Is Groq acceptable as the AI provider instead of Gemini?
2. Is V2-lite acceptable as the scope for the first release?
3. Which free API terms apply for prototype use of SerpAPI, Groq and Supabase? (to verify on the official pricing and terms pages)
4. Per-campaign and per-provider daily limits to enforce.
5. Should Review-to-Master promotion stay in Sheets or move to the database?
6. Backup frequency and where backups are kept.

## 9. Gate G1 checklist

- [ ] v1-baseline tag pushed
- [ ] Sheet CSV snapshots saved outside the repo
- [ ] n8n volume backup saved outside the repo
- [ ] V1 metrics (547 checks, 24 cases, 8 Master leads) re-run and confirmed
- [ ] This audit reviewed; CHECK items resolved
- [ ] Decisions in section 8 answered
