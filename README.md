# Startup job board (NYC and remote)

Collects job posts from startup careers boards every 15 minutes and publishes a
page on GitHub Pages. It shows posts from the last 72 hours, marks the last
24 hours, labels each company's funding stage, and highlights business
operations, chief of staff and strategy roles.

## How it works

- `companies.json` is the list of startups to watch, with each one's careers
  board (Greenhouse, Lever or Ashby) and funding stage. This list is what makes
  the board "startups only"; funding stage comes from here, not from an API.
- `scripts/fetch.mjs` reads each board's public JSON API, keeps roles in New York
  or remote (US), drops anything older than 72 hours, tags highlighted roles, and
  writes `site/data/jobs.json`.
- `.github/workflows/update.yml` runs that script every 15 minutes and deploys
  `site/` to GitHub Pages. No commits are made per run; first-seen dates are kept
  in the Actions cache.
- `site/index.html` reloads the data every 15 minutes while open.

## Setup

1. Create a GitHub repository and push this folder to its `main` branch.
2. In the repo: Settings > Pages > Build and deployment > Source: **GitHub Actions**.
3. Actions tab > "Update job board" > **Run workflow** for the first run.
4. Open the Pages URL shown in the run summary.

## Maintaining the company list

Add an entry per startup:

    { "name": "Example", "ats": "ashby", "slug": "example", "stage": "Series A", "hq": "New York" }

Find the slug in the company's careers URL:

| Board      | Careers URL looks like                     | slug        |
|------------|--------------------------------------------|-------------|
| Greenhouse | boards.greenhouse.io/**example**           | `example`   |
| Lever      | jobs.lever.co/**example**                  | `example`   |
| Ashby      | jobs.ashbyhq.com/**example**               | `example`   |

Stage values sort in this order: Pre-seed, Seed, Series A, Series B, Series C,
Series D+, Unknown. Any other text also works.

Boards that fail to load are listed at the bottom of the page and in the
workflow log.

## Limits to know

- GitHub runs scheduled workflows on a best-effort basis; runs are often a few
  minutes late and are occasionally skipped at busy times.
- In a public repository, GitHub disables scheduled workflows after 60 days with
  no repository activity. Re-enable from the Actions tab, or push any commit.
- Pages sites on a private repository need a paid GitHub plan.
- Greenhouse boards that don't expose a publish date fall back to the earlier of
  last-updated and first-seen, so on the very first run a recently edited older
  post can show as new.
- Startups that post only on LinkedIn, Wellfound or their own site aren't covered.

## Run locally

    node scripts/fetch.mjs
    python3 -m http.server -d site 8000
