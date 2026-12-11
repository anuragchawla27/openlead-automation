#!/usr/bin/env node
/*
 * Builds one SQL file that imports the V1 Google Sheet CSV exports into the
 * V2-lite Supabase schema. Run it locally; it needs no keys and no network.
 *
 *   node tools/v1-to-sql.js "<folder with the CSVs>" "<output .sql path>"
 *
 * The output holds names and emails. Keep it OUTSIDE the repo and OneDrive.
 * Imported: Master, Review and Quarantine (B2B) and the Suppression list.
 * Not imported: Talent_Leads (private individuals; the V2-lite schema is
 * company-focused) and Raw research.
 */
'use strict';
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const [, , inDir, outFile] = process.argv;
if (!inDir || !outFile) {
  console.error('Usage: node tools/v1-to-sql.js "<csv folder>" "<output.sql>"');
  process.exit(1);
}

// ---------- CSV ----------
function parseCsv(text) {
  text = text.replace(/^﻿/, '');
  const rows = [];
  let row = [], field = '', inQ = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (inQ) {
      if (c === '"') { if (text[i + 1] === '"') { field += '"'; i++; } else inQ = false; }
      else field += c;
    } else if (c === '"') inQ = true;
    else if (c === ',') { row.push(field); field = ''; }
    else if (c === '\n' || c === '\r') {
      if (c === '\r' && text[i + 1] === '\n') i++;
      row.push(field); field = '';
      if (row.some(v => v !== '')) rows.push(row);
      row = [];
    } else field += c;
  }
  row.push(field);
  if (row.some(v => v !== '')) rows.push(row);
  if (!rows.length) return [];
  const head = rows[0].map(h => h.trim());
  return rows.slice(1).map(r => Object.fromEntries(head.map((h, i) => [h, (r[i] ?? '').trim()])));
}

function loadTab(fragment) {
  const f = fs.readdirSync(inDir).find(n => n.toLowerCase().endsWith('.csv') && n.includes(fragment));
  if (!f) { console.error(`WARNING: no CSV containing "${fragment}" in ${inDir}`); return []; }
  return parseCsv(fs.readFileSync(path.join(inDir, f), 'utf8'));
}

// ---------- SQL helpers ----------
const q = v => (v === null || v === undefined || v === '') ? 'null'
  : `'${String(v).replace(/\u0000/g, '').replace(/'/g, "''")}'`;
const num = v => { const n = parseInt(v, 10); return Number.isFinite(n) ? Math.max(0, Math.min(100, n)) : 'null'; };
const uuid = () => crypto.randomUUID();
const dom = v => String(v || '').trim().toLowerCase().replace(/^https?:\/\//, '').replace(/^www\./, '').replace(/\/.*$/, '');
const cid = code => `(select id from campaigns where campaign_code = ${q(code)})`;
const cmp = domain => `(select id from companies where normalized_domain = ${q(domain)})`;
function ts(v) {
  const m = /(\d{4}-\d{2}-\d{2})[ T](\d{2}:\d{2}:\d{2})/.exec(v || '');
  return m ? `${m[1]}T${m[2]}+05:30` : null;           // V1 timestamps are IST
}
const tsq = v => { const t = ts(v); return t ? `'${t}'` : 'now()'; };
const has = (hay, needle) => needle && hay.toLowerCase().includes(needle.toLowerCase());

const ALLOWED_EMAIL = new Set(['VALID', 'SYNTAX_VALID', 'INVALID_SYNTAX', 'NO_MX', 'DISPOSABLE', 'GENERIC_INBOX', 'UNAVAILABLE']);

// ---------- Load ----------
const master = loadTab('Master_Approved');
const review = loadTab('Review_Queue');
const quarantineAll = loadTab('Quarantine');
const suppression = loadTab('Suppression_List');

// The V1 Quarantine tab also holds talent-track rejections (private individuals' pages).
// Those are not company records, so skip them by reason code and by personal-site host.
const TALENT_REASON = /^(NOT_A_JOB_SEEKER|NO_SEEKING_INTENT|SHARED_QUOTE|STALE|NOT_PERSONAL|TALENT)|^role=\d/i;
const PERSONAL_HOST = /(^|\.)(github\.io|netlify\.app|vercel\.app|pages\.dev|reddit\.com|medium\.com|linkedin\.com|wixsite\.com|notion\.site)$/;
const skipped = new Map();
const keptReasons = new Map();
const bump = (m, k) => m.set(k, (m.get(k) || 0) + 1);
const quarantine = quarantineAll.filter(r => {
  const reason = (r.reason || '').trim(), d = dom(r.normalized_domain);
  const label = (reason.split(/[\s:|=]/)[0] || '(none)');
  if (TALENT_REASON.test(reason) || PERSONAL_HOST.test(d)) { bump(skipped, label); return false; }
  bump(keptReasons, label); return true;
});

const out = [];
const warn = [];
const push = s => out.push(s);

// ---------- Collect ----------
const campaigns = new Map();       // code -> type
for (const r of [...master, ...review, ...quarantine]) if (r.campaign_id) campaigns.set(r.campaign_id, 'b2b');

const companies = new Map();       // domain -> {name, loc}
const addCompany = (d, name, loc) => {
  if (!d) return;
  const c = companies.get(d) || { name: null, loc: null };
  if (!c.name && name) c.name = name;
  if (!c.loc && loc) c.loc = loc;
  companies.set(d, c);
};
master.forEach(r => addCompany(dom(r.normalized_domain), r.company_name, r.headquarters_location));
review.forEach(r => addCompany(dom(r.normalized_domain), r.company_name, null));
quarantine.forEach(r => addCompany(dom(r.normalized_domain), null, null));

// ---------- SQL ----------
push('-- OpenLead V1 -> V2-lite import. Generated ' + new Date().toISOString());
push('-- Contains personal data. Do not commit. Run once in the Supabase SQL Editor.');
push('begin;');
push(`do $$ begin
  if exists (select 1 from campaigns where source = 'v1') then
    raise exception 'V1 import already done; stop to avoid duplicates';
  end if;
end $$;`);
push(`alter table people drop constraint if exists people_email_status_check;
alter table people add constraint people_email_status_check check (email_status in
  ('VALID','SYNTAX_VALID','INVALID_SYNTAX','NO_MX','DISPOSABLE','GENERIC_INBOX','UNAVAILABLE'));`);

for (const [code, type] of campaigns)
  push(`insert into campaigns (campaign_code, campaign_type, status, source) values (${q(code)}, ${q(type)}, 'done', 'v1') on conflict (campaign_code) do nothing;`);

for (const [d, c] of companies)
  push(`insert into companies (normalized_domain, company_name, headquarters_city, website_url, source) values (${q(d)}, ${q(c.name)}, ${q(c.loc)}, ${q('https://' + d)}, 'v1') on conflict (normalized_domain) do nothing;`);

// Master: people, sources, claims, scores, review_queue
const seenMaster = new Set();
const personByEmail = new Map();
let nPeople = 0, nClaims = 0, nSupported = 0;
for (const r of master) {
  const d = dom(r.normalized_domain);
  if (!d || seenMaster.has(d)) continue;
  seenMaster.add(d);
  const observed = tsq(r.created_at);
  const evidence = r.evidence || '';

  // Source: V1 did not store the exact page URL, so the source is recorded at domain level.
  const sid = uuid();
  push(`insert into sources (id, company_id, url, source_type, evidence_class, retrieved_at) values (${q(sid)}, ${cmp(d)}, ${q('https://' + d)}, 'official_site', 'primary', ${observed});`);

  // Person
  let pid = null;
  const email = (r.verified_email || '').toLowerCase();
  if (r.contact_name || email) {
    if (email && personByEmail.has(email)) pid = personByEmail.get(email);
    else {
      pid = uuid();
      if (email) personByEmail.set(email, pid);
      let st = (r.email_status || '').toUpperCase();
      if (st && !ALLOWED_EMAIL.has(st)) { warn.push(`unknown email_status "${st}" for ${d}; stored as null`); st = ''; }
      push(`insert into people (id, full_name, email, email_status) values (${q(pid)}, ${q(r.contact_name)}, ${q(email)}, ${q(st)});`);
      nPeople++;
    }
  }

  // Leadership claim: supported only if the stored quote contains the person's full name.
  if (r.contact_name) {
    const ok = has(evidence, r.contact_name);
    push(`insert into claims (company_id, person_id, campaign_id, claim_type, claim_value, source_id, evidence_excerpt, observed_at, verification_status) values (${cmp(d)}, ${q(pid)}, ${cid(r.campaign_id)}, 'leadership', ${q([r.contact_name, r.designation].filter(Boolean).join(', '))}, ${ok ? q(sid) : 'null'}, ${ok ? q(evidence) : 'null'}, ${observed}, ${ok ? "'supported'" : "'unresolved'"});`);
    nClaims++; if (ok) nSupported++;
  }
  // Location claim: supported only if the stored quote contains the city.
  if (r.headquarters_location) {
    const city = r.headquarters_location.split(',')[0].trim();
    const ok = has(evidence, city);
    push(`insert into claims (company_id, campaign_id, claim_type, claim_value, source_id, evidence_excerpt, observed_at, verification_status) values (${cmp(d)}, ${cid(r.campaign_id)}, 'location', ${q(r.headquarters_location)}, ${ok ? q(sid) : 'null'}, ${ok ? q(evidence) : 'null'}, ${observed}, ${ok ? "'supported'" : "'unresolved'"});`);
    nClaims++; if (ok) nSupported++;
  }
  // Email claim: V1 checked it was on the page but did not store an excerpt, so it stays unresolved.
  if (email) {
    push(`insert into claims (company_id, person_id, campaign_id, claim_type, claim_value, observed_at, verification_status) values (${cmp(d)}, ${q(pid)}, ${cid(r.campaign_id)}, 'email', ${q(email)}, ${observed}, 'unresolved');`);
    nClaims++;
  }
  if (pid) push(`insert into company_people (company_id, person_id, role_title, source_id, status) values (${cmp(d)}, ${q(pid)}, ${q(r.designation)}, ${q(sid)}, ${has(evidence, r.contact_name) ? "'supported'" : "'unverified'"}) on conflict do nothing;`);

  push(`insert into scores (company_id, campaign_id, score_version, fit_score, components, computed_at) values (${cmp(d)}, ${cid(r.campaign_id)}, 'v1', ${num(r.lead_score)}, '{}'::jsonb, ${observed}) on conflict do nothing;`);
  push(`insert into review_queue (company_id, campaign_id, state, decision_note, decided_by, decided_at) values (${cmp(d)}, ${cid(r.campaign_id)}, 'accepted', 'V1 auto-routed to Master (score 80 or more)', 'v1-system', ${observed}) on conflict do nothing;`);
}

// Review
for (const r of review) {
  const d = dom(r.normalized_domain);
  if (!d || !r.campaign_id) continue;
  let comp = '{}';
  try { comp = JSON.stringify(JSON.parse(r.sub_scores || '{}')); } catch { warn.push(`unparseable sub_scores for ${d}`); }
  push(`insert into scores (company_id, campaign_id, score_version, fit_score, components, computed_at) values (${cmp(d)}, ${cid(r.campaign_id)}, 'v1', ${num(r.lead_score)}, ${q(comp)}::jsonb, ${tsq(r.validated_at)}) on conflict do nothing;`);
  push(`insert into review_queue (company_id, campaign_id, state, decision_note, created_at) values (${cmp(d)}, ${cid(r.campaign_id)}, 'pending', ${q(r.verification_flags ? 'V1 flags: ' + r.verification_flags : 'V1 review queue')}, ${tsq(r.validated_at)}) on conflict do nothing;`);
}

// Quarantine (first row per company and campaign wins; Master and Review rows already inserted take precedence)
for (const r of quarantine) {
  const d = dom(r.normalized_domain);
  if (!d || !r.campaign_id) continue;
  push(`insert into review_queue (company_id, campaign_id, state, decision_note, decided_by, decided_at) values (${cmp(d)}, ${cid(r.campaign_id)}, 'quarantined', ${q('V1 reason: ' + (r.reason || 'unknown'))}, 'v1-system', ${tsq(r.quarantined_at)}) on conflict do nothing;`);
}

// Suppression
const col = (r, n) => { const k = Object.keys(r).find(x => x.toLowerCase().replace(/[^a-z]/g, '') === n); return k ? r[k] : ''; };
let nSupp = 0;
for (const r of suppression) {
  const email = col(r, 'email').toLowerCase(), domain = dom(col(r, 'domain') || col(r, 'normalizeddomain'));
  if (!email && !domain) continue;
  push(`insert into suppression (email, domain, reason) values (${q(email)}, ${q(domain)}, ${q(col(r, 'reason') || 'imported from V1')}) on conflict do nothing;`);
  nSupp++;
}
if (suppression.length && !nSupp) warn.push('Suppression CSV had rows but no email/domain columns were recognised');

push(`insert into audit_logs (entity_type, action, actor, after_data) values ('import', 'v1_import', 'import-script', ${q(JSON.stringify({
  master: master.length, review: review.length, quarantine_imported: quarantine.length, quarantine_skipped: quarantineAll.length - quarantine.length, suppression: suppression.length,
  companies: companies.size, note: 'Talent_Leads and Raw research not imported'
}))}::jsonb);`);
push('commit;');

fs.writeFileSync(outFile, out.join('\n') + '\n', 'utf8');

console.log('CSV rows read   : master ' + master.length + ', review ' + review.length + ', quarantine ' + quarantineAll.length + ', suppression ' + suppression.length);
console.log('Quarantine kept : ' + quarantine.length + ' ' + JSON.stringify(Object.fromEntries(keptReasons)));
console.log('Quarantine skipped (talent track / personal sites): ' + (quarantineAll.length - quarantine.length) + ' ' + JSON.stringify(Object.fromEntries(skipped)));
console.log('Will create     : campaigns ' + campaigns.size + ', companies ' + companies.size + ', people ' + nPeople + ', claims ' + nClaims + ' (' + nSupported + ' supported)');
warn.forEach(w => console.log('WARNING: ' + w));
console.log('Wrote ' + outFile);