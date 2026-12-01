# Swish - Basketball Analytics Platform

Swish combines KenPom metrics visualization with machine-learning March Madness predictions. Built by Tyson.

- **Live site**: https://ttuboat.github.io/kenpom-metrics-viewer/
- **Backend API**: https://kenpom-metrics-viewer.onrender.com

## Pages

All pages live in `public/` (the root `index.html` redirects there).

| Page | What it does | Data source |
|---|---|---|
| `index.html` | Season trends for one team (AdjO, AdjD, Net Rating, raw or ranks) | Backend → KenPom |
| `compare.html` | Two-team season comparison, three charts | Backend → KenPom |
| `matchup.html` | Hypothetical matchup between any two teams/seasons, shareable URLs | Backend → KenPom |
| `conference.html` | Conference-level ratings view | Backend → KenPom |
| `bracket.html` | Tournament bracket with model predictions | `public/data/` |
| `predictor.html` | Pick any two teams, see model win probability | `public/data/` |

## Project Structure

```
kenpom-metrics-viewer/
├── index.html                     # Redirects to public/
├── public/
│   ├── *.html                     # Site pages (see above)
│   └── data/
│       ├── predictions_{SEASON}.json              # Model predictions (from Kaggle)
│       ├── teams_{SEASON}.json                    # Kaggle team IDs/names
│       ├── projected_seeds_{SEASON}.csv/.json     # Bracket Matrix scrape
│       ├── teams_{SEASON}_with_seeds.csv          # Bracket teams for bracket.html
│       └── predictions_{SEASON}_all_matchups.csv  # Predictions keyed to bracket IDs
├── server.js                      # Backend API (Render)
├── test/server.test.js            # Backend smoke tests (npm test)
├── scrape_bracket_matrix.py       # Bracket Matrix seed scraper
├── requirements.txt               # Scraper dependencies
└── .github/workflows/
    ├── Bracket Matrix Scraper.yml      # Scrape seeds, rebuild bracket CSVs
    └── pull-kaggle-predictions.yml     # Pull predictions dataset from Kaggle
```

## Backend (`server.js`)

Node + Express proxy that keeps `KENPOM_API_KEY` off the client. Hosted on Render (free tier; sleeps after 15 min, first request takes 30–60s).

- **CORS**: allows `https://ttuboat.github.io` and `localhost:3000/5000` only.
- **Caching**: in-memory. Archive snapshots for past dates are cached 24h; current ratings and today's archive 15 min. Concurrent identical requests share one upstream call. The cache resets when Render sleeps.
- **Rate limit**: 120 requests/minute per client IP on `/api/*`.
- **Timeouts**: upstream calls time out after 10s (returns 504).
- **Startup**: refuses to start if `KENPOM_API_KEY` is missing.
- Team-name matching is case-insensitive on every route.

### Endpoints

```
GET /                                                   Health check
GET /api/archive?d=YYYY-MM-DD&y=YEAR[&team=NAME]        Ratings as of a date
GET /api/ratings/current?y=YEAR[&team=NAME]             Current ratings
GET /api/team/:teamName?date=YYYY-MM-DD&year=YEAR       One team as of a date (used by index/compare)
```

### Render settings

- Build: `npm install` · Start: `npm start` · Node ≥ 20
- Environment: `KENPOM_API_KEY=<secret>`

## Data Pipeline

Both workflows are manual (`workflow_dispatch`); the scraper's daily schedule is commented out for the offseason.

1. **Pull Predictions from Kaggle** downloads `predictions_{SEASON}.json` and `teams_{SEASON}.json` from the Kaggle dataset into `public/data/`.
2. **Bracket Matrix Scraper** scrapes projected seeds into `public/data/`, builds `teams_{SEASON}_with_seeds.csv`, and remaps predictions to bracket IDs in `predictions_{SEASON}_all_matchups.csv` (using the `bm_to_kaggle` name map).

Run the scraper locally:

```bash
pip install -r requirements.txt
python scrape_bracket_matrix.py --season 2027 --out-dir public/data --debug
```

`--debug` always writes the fetched page to `debug_page.html` (it is also written automatically when no teams can be extracted).

### Changing seasons

The season year (KenPom convention: 2026–27 season = `2027`) is set in four places:

- `env.SEASON` in both workflow files
- `const SEASON` in `public/bracket.html` and `public/predictor.html`

The KenPom pages (`index`, `compare`, `matchup`, `conference`) work out the current season from today's date.

## Machine Learning

Ensemble of a seed baseline, XGBoost, and LightGBM, trained on 2003–2025 tournament data in Kaggle notebooks (men's and women's models kept separate). Kaggle submissions are scored on Brier score; predictions are clipped to [0.025, 0.975]. The combined submission notebook also writes the men's `predictions_{SEASON}.json` used by the site.

## Development

```bash
npm install
npm test          # backend smoke tests (KenPom is stubbed)
npm start         # http://localhost:10000 (needs KENPOM_API_KEY in .env)
```

Frontend changes deploy to GitHub Pages on push to `main`; backend changes auto-deploy on Render (2–3 min).

### Things to remember

- KenPom uses the ending year (`y=2026` = 2025–26 season) and updates overnight, so "current" means through yesterday.
- The archive endpoint takes `d`, not `archivedD`.
- Name mismatches between Bracket Matrix and Kaggle are the usual cause of 50/50 predictions; extend `bm_to_kaggle` in the scraper workflow when the "UNMATCHED bracket teams" warning appears.
