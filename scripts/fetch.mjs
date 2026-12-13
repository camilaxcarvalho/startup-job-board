#!/usr/bin/env node
// Collects job posts from the public Greenhouse, Lever and Ashby boards of the
// companies in companies.json, keeps NYC and remote roles posted in the last
// 72 hours, and writes site/data/jobs.json for the front end.
import { readFile, writeFile, mkdir } from 'node:fs/promises';
import { dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = fileURLToPath(new URL('..', import.meta.url));
const COMPANIES = ROOT + 'companies.json';
const STATE = ROOT + '.state/seen.json';
const OUT = ROOT + 'site/data/jobs.json';

const HOUR = 3600e3;
const WINDOW_MS = 72 * HOUR;
const KEEP_SEEN_MS = 30 * 24 * HOUR;
const CONCURRENCY = 6;

const NYC_RE = /new york|\bnyc\b|brooklyn|manhattan/i;
const REMOTE_RE = /\bremote\b|\banywhere\b|\bdistributed\b/i;
const NON_US_RE = /europe|emea|\buk\b|united kingdom|london|berlin|germany|india|apac|asia|canada|toronto|latam|brazil|australia/i;
const US_RE = /\bus\b|\busa\b|united states|north america|americas/i;

const ROLE_RULES = [
  ['Chief of staff', /\bchief of staff\b/i],
  ['Business operations', /\bbiz\s?ops\b|\bbusiness operations\b|\bstrategy\s*(?:&|and)\s*operations\b|\bstrat\s?ops\b/i],
  ['Strategy', /\bstrateg(?:y|ic)\b/i],
];
const ROLE_EXCLUDE = /account executive|sales development|account manager|customer success/i;

async function getJSON(url) {
  const res = await fetch(url, {
    headers: { 'user-agent': 'startup-job-board (GitHub Actions)', accept: 'application/json' },
    signal: AbortSignal.timeout(20000),
  });
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  return res.json();
}

const iso = (v) => (v == null ? null : new Date(v).toISOString());

const FETCHERS = {
  async greenhouse(slug) {
    const d = await getJSON(`https://boards-api.greenhouse.io/v1/boards/${slug}/jobs`);
    return (d.jobs || []).map((j) => ({
      id: `gh:${slug}:${j.id}`,
      title: j.title,
      url: j.absolute_url,
      locations: [j.location?.name],
      remoteFlag: false,
      department: j.departments?.[0]?.name ?? null,
      postedAt: iso(j.first_published),
      updatedAt: iso(j.updated_at),
    }));
  },
  async lever(slug) {
    const d = await getJSON(`https://api.lever.co/v0/postings/${slug}?mode=json`);
    return (Array.isArray(d) ? d : []).map((j) => ({
      id: `lv:${slug}:${j.id}`,
      title: j.text,
      url: j.hostedUrl,
      locations: [j.categories?.location, ...(j.categories?.allLocations || [])],
      remoteFlag: j.workplaceType === 'remote',
      department: j.categories?.team ?? null,
      postedAt: iso(j.createdAt),
      updatedAt: null,
    }));
  },
  async ashby(slug) {
    const d = await getJSON(`https://api.ashbyhq.com/posting-api/job-board/${slug}`);
    return (d.jobs || []).filter((j) => j.isListed !== false).map((j) => ({
      id: `ab:${slug}:${j.id}`,
      title: j.title,
      url: j.jobUrl,
      locations: [j.location, ...(j.secondaryLocations || []).map((s) => s.location)],
      remoteFlag: Boolean(j.isRemote) || /remote/i.test(j.workplaceType || ''),
      department: j.department ?? null,
      postedAt: iso(j.publishedAt),
      updatedAt: null,
    }));
  },
};

function roleFor(title) {
  if (ROLE_EXCLUDE.test(title)) return null;
  for (const [label, re] of ROLE_RULES) if (re.test(title)) return label;
  return null;
}

async function mapLimit(items, limit, fn) {
  const out = new Array(items.length);
  let i = 0;
  await Promise.all(Array.from({ length: limit }, async () => {
    while (i < items.length) { const k = i++; out[k] = await fn(items[k]); }
  }));
  return out;
}

async function main() {
  const { companies } = JSON.parse(await readFile(COMPANIES, 'utf8'));
  let seen = {};
  try { seen = JSON.parse(await readFile(STATE, 'utf8')); } catch { /* first run */ }

  const now = Date.now();
  const nowIso = new Date(now).toISOString();
  const live = new Set();
  const failed = [];
  const jobs = [];

  await mapLimit(companies, CONCURRENCY, async (c) => {
    const fetcher = FETCHERS[c.ats];
    if (!fetcher) { failed.push({ name: c.name, error: `unknown ats "${c.ats}"` }); return; }
    let posts;
    try { posts = await fetcher(c.slug); }
    catch (e) { failed.push({ name: c.name, error: String(e.message || e) }); return; }

    for (const p of posts) {
      if (!p.title || !p.url) continue;
      live.add(p.id);
      seen[p.id] ??= nowIso;
      const firstSeen = Date.parse(seen[p.id]);
      // Prefer the board's own publish date. Without one, the earlier of the
      // last-updated date and when this collector first saw the post.
      const posted = p.postedAt
        ? Date.parse(p.postedAt)
        : Math.min(p.updatedAt ? Date.parse(p.updatedAt) : Infinity, firstSeen);
      if (now - posted > WINDOW_MS) continue;

      const locText = [...new Set(p.locations.filter(Boolean))].join(' / ');
      const nyc = NYC_RE.test(locText);
      const remoteAny = p.remoteFlag || REMOTE_RE.test(locText);
      const remote = remoteAny && (!NON_US_RE.test(locText) || US_RE.test(locText) || nyc);
      if (!nyc && !remote) continue;

      jobs.push({
        id: p.id,
        title: p.title.trim(),
        url: p.url,
        company: c.name,
        stage: c.stage || 'Unknown',
        location: locText || (remote ? 'Remote' : ''),
        nyc,
        remote,
        role: roleFor(p.title),
        department: p.department,
        postedAt: new Date(posted).toISOString(),
      });
    }
  });

  for (const [id, first] of Object.entries(seen)) {
    if (!live.has(id) && now - Date.parse(first) > KEEP_SEEN_MS) delete seen[id];
  }

  jobs.sort((a, b) => Date.parse(b.postedAt) - Date.parse(a.postedAt));

  await mkdir(dirname(OUT), { recursive: true });
  await mkdir(dirname(STATE), { recursive: true });
  await writeFile(OUT, JSON.stringify({
    generatedAt: nowIso,
    windowHours: 72,
    companiesChecked: companies.length,
    companiesFailed: failed,
    jobs,
  }, null, 2));
  await writeFile(STATE, JSON.stringify(seen));

  console.log(`${jobs.length} jobs from ${companies.length - failed.length}/${companies.length} companies`);
  for (const f of failed) console.warn(`  failed: ${f.name} (${f.error})`);
  if (failed.length === companies.length) {
    console.error('Every board failed; not publishing.');
    process.exit(1);
  }
}

main().catch((e) => { console.error(e); process.exit(1); });
