# Career Copilot

A local-first job search assistant. It runs on your own computer: a small Node server plus a
browser UI. Built for motion designers first, and works for any field.

- **Resumes**: upload PDF/DOCX/TXT or paste, keep versions, preview in four templates
  (your original format, Classic, Modern, Compact), print to PDF, export DOCX or plain text.
- **ATS check**: parsing risks (tables, images, columns, text boxes), headings, contact and
  portfolio links, keyword match against a job, years of experience, writing quality, and
  generic or AI-sounding phrases. Instant, no AI needed.
- **Evaluate & tailor**: an honest fit evaluation, then a tailored resume that keeps your
  format. Titles, companies, dates and section order are locked to your original. You
  accept or reject every change.
- **Jobs**: currently open postings from Remotive, Himalayas, Jobicy, RemoteOK, The Muse,
  Arbeitnow and company boards (Greenhouse, Lever, Ashby). Optional keyed sources: Adzuna,
  JSearch (LinkedIn/Indeed/Glassdoor via Google for Jobs) and USAJOBS. An optional AI web search
  covers studio sites and niche boards (Motionographer, School of Motion, ProductionHUB…).
  Expired and old postings are dropped and duplicates merged. Each job shows its type
  (full-time, contract, freelance…), whether it's **in the US or abroad** (rates differ), who posted it
  (direct employer, agency/studio, or staffing firm), pay, fit score and red flags. **Include agencies & short-term
  gigs** also searches "freelance …" and "contract …" variants; filter results by *Where* and *Posted by*, and use
  *Target agencies & staffing firms* for quick searches on creative staffing agencies. A "Verify still open"
  check is built in.
- **Hidden opportunities** (Jobs → Hidden opportunities): the openings job boards never show you. Reads public
  hiring posts on Hacker News "Who is hiring?" and "Seeking freelancer?" threads, and Mastodon
  hashtags, ranks them against your active focus, flags unpaid or exposure-only asks, and lets you track or
  write outreach for them like any other job. An optional **AI web hunt** (Claude API key) searches the open web
  for obscure postings (forums, social posts, studio "freelancers wanted" pages, niche newsletters).
- **Company check**: ratings with links, contractor experience, pay, interview process,
  news and red flags (cached for 14 days).
- **Networking**: referral plan (who to reach, LinkedIn and Google X-ray searches,
  communities, timeline) and outreach drafts with character counters.
- **Cover letters and interview prep**, written from your profile and voice samples.
- **Tracker**: saved → applied → interviewing → offer, with follow-up reminders.

Every AI output is editable, and nothing is ever sent for you. The AI has honesty rules: it
won't invent experience. Where a number would help, it leaves a placeholder like
`[# videos/month]` for you to fill in.

## Interests, voice and the Library

- **Interests & Voice** (sidebar): add what you're into, paste your own posts and writing, and let Claude analyze how you write and what you value. The resulting voice guide is editable and is used in every draft. Pick a job and "Find angles" turns your interests into honest resume lines, cover-letter hooks, talking points and unconventional ways to apply. The cover letter page has a "Creative pitch" format and can weave selected interests in.
- **Cover letter revisions**: on the Cover Letters page, tell Claude exactly what to change (quick critique chips plus your own words) and give it true details to work in. It keeps everything you did not criticize, lists what changed, asks questions that would make the letter more personal (your answers feed the next revision), and keeps every earlier version for undo or restore.
- **Library** (sidebar): evaluations, tailored resumes, cover letters, interview prep, networking plans, outreach, company checks and interest angles are saved automatically to `data/documents.json`. Search, reopen, download or delete one or many. Nothing is removed unless you delete it.

## Single-file Windows app
Run `scripts/build-exe.sh` to build `dist/CareerCopilot.exe`: one file with the app, its pages and every
library inside. Double-click it; your browser opens. Your data is saved in a `data` folder next to the `.exe`.

## Setup

You need [Node.js](https://nodejs.org) 20 or newer.

```bash
git clone https://github.com/Tendermania/career-copilot.git
```

```bash
cd career-copilot
```

```bash
npm install
```

```bash
npm start
```

Then open http://localhost:5317. To use another port: `PORT=8080 npm start`.

Start in **Profile** (who you are, plus a few voice samples), then add your resume in
**Resumes**. The default job focus is *Motion graphics* (Motion Designer, Motion Graphics
Designer, Animator, 2D/3D Motion Designer, Video Editor; After Effects, Cinema 4D, Rive,
Lottie, Illustrator, Photoshop, Premiere Pro). Edit it or add more focuses for other fields,
then switch focus from the top bar.

## Keys

Without any keys you get the ATS checker, all free job sources, saved jobs and the tracker.
Add keys in **Settings** (or in a `.env` file, see below).

| Key | What it turns on | Where to get it |
| --- | --- | --- |
| Anthropic API key (Claude) | Evaluation, tailoring, resume structuring, cover letters, outreach, referral plans, interview prep, company research, AI web job search | [console.anthropic.com](https://console.anthropic.com/settings/keys) → API keys (add billing credit) |
| DeepSeek API key (alternative to Claude) | The same AI features, including company research and AI web job search, which use the web search below | [platform.deepseek.com](https://platform.deepseek.com/api_keys) → API keys (top up your balance) |
| Brave Search or Tavily key (optional) | Steadier web search for DeepSeek and other non-Claude AIs. Without one, the app uses DuckDuckGo (no key, best effort) | [brave.com/search/api](https://brave.com/search/api/) or [tavily.com](https://tavily.com) |
| Adzuna app ID + key | Adzuna (large job aggregator) | [developer.adzuna.com](https://developer.adzuna.com/) → register → create an app |
| RapidAPI key | JSearch: LinkedIn, Indeed, Glassdoor, ZipRecruiter via Google for Jobs | [rapidapi.com](https://rapidapi.com/letscrape-6bRBa3QguO5/api/jsearch) → subscribe to JSearch (free plan) → copy `X-RapidAPI-Key` |
| USAJOBS key + email | US federal jobs | [developer.usajobs.gov](https://developer.usajobs.gov/apirequest/) → request an API key (use the same email in Settings) |

Optional `.env` in the project folder (values saved in Settings take priority):

```
AI_PROVIDER=claude            # or deepseek
ANTHROPIC_API_KEY=sk-ant-...
CLAUDE_MODEL=claude-opus-5-5
DEEPSEEK_API_KEY=sk-...
DEEPSEEK_MODEL=deepseek-v4-flash
ADZUNA_APP_ID=...
ADZUNA_APP_KEY=...
RAPIDAPI_KEY=...
USAJOBS_KEY=...
USAJOBS_EMAIL=you@example.com
```

**AI provider.** Pick Claude (default) or DeepSeek in Settings → AI provider. With DeepSeek,
the app uses its JSON mode, checks every answer against the expected format and asks once for a
fix if something doesn't match. Company check, the AI web search job source and the AI web hunt need web
results: Claude searches on its own; with any other AI the app runs the search itself (Settings → Web search
for DeepSeek and other AIs) and your AI reads the results. The DeepSeek model defaults to `deepseek-v4-flash`; if DeepSeek
renames its models, change the name in Settings. Per DeepSeek's privacy policy, what you send
(resume, job text) is processed and stored on servers in China.

**Model.** The default Claude model is `claude-opus-5-5`. You can switch to a cheaper, faster model
(for example `claude-sonnet-5-5`) in Settings.

**Server-side fallbacks** are **on by default**. If the model declines a request, Anthropic
retries it on a fallback model, so you still get an answer. Turn this off in Settings if you
want only the model you picked. The app automatically retries without fallbacks if a model
doesn't support them.

**Company boards.** Settings lists the Greenhouse, Lever and Ashby boards that get searched.
Add studios you'd like to work at; the board name is the last part of their careers URL
(for example `boards.greenhouse.io/figma` → `figma`).

## Privacy

- Everything you enter is saved as JSON in the `data/` folder: profile, resumes, letters,
  tracker, settings and API keys. `data/` and `.env` are in `.gitignore`.
- **This repository is public. Never commit a resume, `data/`, `.env` or any key.** Check
  `git status` before you commit.
- The server only listens on `127.0.0.1`, so other devices on your network can't reach it.
  It rejects requests from other websites.
- API keys are never sent back to the browser, only a masked version (`sk-a••••7890`).
- Text goes to your chosen AI provider (Anthropic or DeepSeek) only when you press an AI button. Job searches call the job boards
  directly from your computer.

## Cost

- Everything without AI is free.
- AI features bill your account with the provider you picked, by tokens; see
  [anthropic.com/pricing](https://www.anthropic.com/pricing) or DeepSeek's pricing page. DeepSeek is
  usually much cheaper per token.
  Tailoring and evaluation are the largest calls (whole resume + job + detailed output).
  Short tasks like outreach or the About helper are small.
- Company research and AI web job search also run web searches, billed per search on top of
  tokens. Company results are cached for 14 days. The AI web job search source is
  unchecked by default.
- To spend less, switch the model to Sonnet in Settings and use the free sources for
  everyday searching.
- AI calls usually take 30–90 seconds. You can switch tabs while one runs.

## Troubleshooting

- **"No Claude/DeepSeek API key yet"**: add one in Settings. Everything else works without it.
- **A job source shows "failed"**: usually temporary (site down or rate-limited). Other sources
  still return results.
- **Behind a corporate proxy**: Node's `fetch` ignores `HTTPS_PROXY` unless you start with
  `NODE_USE_ENV_PROXY=1 npm start` (Node 22.21+).
- **Old `.doc` files** can't be read; save as DOCX or PDF first.
- **Designed PDFs** (Illustrator/InDesign with outlined text) may yield almost no text. The ATS
  check will tell you; keep a plain DOCX version for applications.

## Project layout

```
server.js        local HTTP server + JSON API (no framework)
lib/store.js     JSON file store in data/, settings, .env loader
lib/files.js     PDF/DOCX/TXT parsing, DOCX export
lib/ats.js       deterministic ATS analyzer
lib/text.js      skill vocabulary, keyword matching, AI-tell detector
lib/jobs.js      job board adapters, type classification, flags, fit, verify
lib/ai.js        AI tasks: Claude (structured outputs, web search) or DeepSeek (JSON mode)
public/          the UI (index.html, styles.css, app.js); no build step
```

API (all JSON, localhost only): `GET /api/status`, `GET /api/sources`,
`GET|PUT /api/state/:key`, `POST /api/parse`, `POST /api/ats`, `POST /api/ai/:task`,
`POST /api/jobs/search`, `POST /api/jobs/verify`, `POST /api/export/docx`.

## Jobs: open postings, pay and fit

- **Still open.** After a search the best matches are opened one by one (the listing and, when it is on another site, the employer's apply page) and anything closed is dropped: removed pages, "position filled" notices, a passed closing date in the page's job data, or a redirect to the general careers page. Results kept from an earlier visit are re-checked when you come back, and saved jobs are re-checked once a day (closed ones stay saved but are badged). Sites that block automated checks show "Couldn't confirm it's open".
- **Pay.** Every job says how it pays (salaried, hourly, day rate, monthly, per project) and the figure the posting states, taken from the listing's pay field or found in the description, with a full-time yearly equivalent for hourly and day rates. When no figure is given it says so and marks the pay type as "likely". Figures are never invented.
- **Fit.** The score is the sum of seven parts: role match (30), skills and tools (25, required counts more than nice-to-have), level and years (15), work setup and location (10), job type (8), pay against your minimum (7) and industry (5), minus penalties for avoided words and scam or unpaid-work wording. A posting whose title is a different job is capped at 40. Each card shows the parts under "How this score was worked out". It uses your active focus, Preferences, profile location and the dates on your active resume.
