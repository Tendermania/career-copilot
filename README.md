# Career Copilot

A local-first job search assistant. It runs on your own computer: a small Node server plus a
browser UI. Built for motion designers first, and works for any field.

- **Resumes**: upload PDF/DOCX/TXT or paste, keep versions, preview in four templates
  (your original format, Classic, Modern, Compact), print to PDF, export DOCX or plain text.
- **ATS check**: parsing risks (tables, images, columns, text boxes), headings, contact and
  portfolio links, keyword match against a job, years of experience, writing quality, and
  generic or AI-sounding phrases. Instant, no AI needed.
- **Tailor to a job** (Resumes → Tailor to a job, or "Tailor resume" on any job): an honest fit evaluation that is checked against your resume text
  (it can't say you lack something your resume states; see "How evaluation is checked"),
  then a tailored resume that keeps your format. Titles, companies, dates and section order are locked to your original. You
  accept or reject every change.
- **Jobs**: currently open postings from Remotive, Himalayas, Jobicy, RemoteOK,
  Arbeitnow and company boards (Greenhouse, Lever, Ashby). Optional keyed sources: Jooble, Findwork,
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
  write outreach for them like any other job. An optional **AI web hunt** (needs an AI) searches the open web
  for obscure postings (forums, social posts, studio "freelancers wanted" pages, niche newsletters).
- **Company check**: ratings with links, contractor experience, pay, interview process,
  news and red flags (cached for 14 days).
- **Networking & leads**: a lead tracker with a quality score, your own Good / Maybe / Not a
  fit rating, status, contact log and next-action reminders. Import your LinkedIn
  connections to find people at the companies you're pursuing. A company map shows your
  jobs, leads and unused connections side by side with a suggested next move. AI can assess
  a lead and plan the approach, re-rank your connections, and build a plan across all your
  leads. **Get a referral** takes one job and finds who could refer you: your LinkedIn
  connections and leads at that company, people in your field elsewhere who may know someone
  there, and (with Claude) people in your field who work there, found on public pages. Tick
  the ones you want and it drafts every message at once, each different and in your voice. You
  copy and send each yourself, press "I sent this", and a follow-up reminder is set. It never
  logs in to LinkedIn or sends anything for you. Plus the per-job referral plan and outreach
  drafts with character counters.
- **Cover letters and interview prep**, written from your profile and voice samples.
- **Tracker**: every job you applied to, as a simple list filtered by stage (saved, applied, in progress,
  interview, offer, closed), with notes, a "Did you hear back?" prompt, follow-up reminders and bulk
  archive or delete. Switch to a board view if you prefer columns. Company logos are saved into your data the
  first time they load, so they stay put. "I applied" on any job records it in one click.
- **LinkedIn** (through your Apify key): search jobs, people, a company's employees, company pages,
  posts and profiles, without signing in to your account.
- **Email inbox**: connect your mailbox (read-only IMAP with an app password) to collect openings from the
  job alerts you subscribe to and replies about your applications. Nothing is sent, moved or marked, and
  the tracker changes only when you press the button.
- **Interests & voice**: facts about yourself, what you're into and samples of your writing, plus application
  questions drafted in your voice and saved. The same facts feed your cover letters.
- **Settings**: your AI, job and search keys (several per service, with usage and automatic switching when one
  runs out), app options and your data.
- **Search everything** (Ctrl+K): applications, resumes, contacts, documents and saved answers.

Every AI output is editable, and nothing is ever sent for you. The AI has honesty rules: it
won't invent experience. Where a number would help, it leaves a placeholder like
`[# videos/month]` for you to fill in.

## Interests, voice and the Library

- **Interests & voice** (sidebar): add what you're into, paste your own posts and writing, and let Claude analyze how you write and what you value. The resulting voice guide is editable and is used in every draft. Pick a job and "Find angles" turns your interests into honest resume lines, cover-letter hooks, talking points and unconventional ways to apply. The cover letter page has a "Creative pitch" format and can weave selected interests in.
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

## One-file Windows app

`scripts/build-exe.sh` builds `dist/CareerCopilot.exe`: a single file with the app, its UI and
its own Node runtime inside. Double-click it and the browser opens. Your data is saved in a
`data` folder next to the .exe, so keep the .exe in its own folder (for example on your
Desktop in a folder called Career Copilot). The older `scripts/package-windows.sh` builds a
zip with a folder instead. Windows will say "Windows protected your PC" the first time
because the file isn't signed: click More info, then Run anyway.

## Window, monitor and closing

Settings → Program chooses which monitor the app opens on (Windows; the second monitor by default) and
whether the app quits when you close its tab. Settings save as you change them.

## Keys

Without any keys you get the ATS checker, all free job sources, saved jobs and the tracker.
Add keys in **Settings** (or in a `.env` file, see below).

| Key | What it turns on | Where to get it |
| --- | --- | --- |
| Local AI (no key, the default) | The same AI features, including company research and AI web job search, which use the web search below. Runs on your own computer, free, and nothing you write leaves it | Install [Ollama](https://ollama.com) or [LM Studio](https://lmstudio.ai), download a model, turn on its local server, then pick **Local AI** in Settings |
| Anthropic API key (Claude, optional) | Evaluation, tailoring, resume structuring, cover letters, outreach, referral plans, interview prep, company research, AI web job search | [console.anthropic.com](https://console.anthropic.com/settings/keys) → API keys (add billing credit) |
| DeepSeek API key (optional cloud alternative) | The same AI features, including company research and AI web job search, which use the web search below | [platform.deepseek.com](https://platform.deepseek.com/api_keys) → API keys (top up your balance) |
| Search keys: Brave, Tavily, Serper (optional, any number) | Steadier web search for non-Claude AIs. Add several: the app tries them in the order you set and switches to the next one when one is out of requests, rate limited or blocked. Without any, it uses DuckDuckGo (no key, often blocked). Check each provider's current pricing before signing up | [brave.com/search/api](https://brave.com/search/api/), [tavily.com](https://tavily.com), [serper.dev](https://serper.dev) |
| Jooble API key | Jooble (international aggregator) | [jooble.org/api/about](https://jooble.org/api/about) → request a free key |
| Findwork API key | Findwork (tech, design, remote roles) | [findwork.dev/developers](https://findwork.dev/developers/) → free key |
| RapidAPI key | JSearch: LinkedIn, Indeed, Glassdoor, ZipRecruiter via Google for Jobs | [rapidapi.com](https://rapidapi.com/letscrape-6bRBa3QguO5/api/jsearch) → subscribe to JSearch (free plan) → copy `X-RapidAPI-Key` |
| USAJOBS key + email | US federal jobs | [developer.usajobs.gov](https://developer.usajobs.gov/apirequest/) → request an API key (use the same email in Settings) |

Optional `.env` in the project folder (values saved in Settings take priority):

```
AI_PROVIDER=local             # or claude, deepseek
ANTHROPIC_API_KEY=sk-ant-...
CLAUDE_MODEL=claude-opus-5-5
DEEPSEEK_API_KEY=sk-...
DEEPSEEK_MODEL=deepseek-v4-flash
JOOBLE_API_KEY=...
FINDWORK_API_KEY=...
RAPIDAPI_KEY=...
USAJOBS_KEY=...
USAJOBS_EMAIL=you@example.com
```

**AI provider.** The default is your **local AI** (Ollama or LM Studio, below); if you haven't chosen a model, the app
picks an installed one. Claude, DeepSeek and others are optional: pick one in Settings → AI & data. With DeepSeek,
the app uses its JSON mode, checks every answer against the expected format and asks once for a
fix if something doesn't match. Company check, the AI web search job source and the AI web hunt need web
results: Claude searches on its own; with any other AI the app runs the search itself (Settings → Web search
for your AI) and your AI reads the results. The DeepSeek model defaults to `deepseek-v4-flash`; if DeepSeek
renames its models, change the name in Settings. Per DeepSeek's privacy policy, what you send
(resume, job text) is processed and stored on servers in China.

**Local AI.** Programs like Ollama and LM Studio run a model on your computer and offer a small
local server that speaks the same "OpenAI-compatible" protocol many cloud AIs use. So it is
still an API, just one running on your machine, with no key and no per-use cost. In Settings
choose **Local AI**, press Ollama (`http://localhost:11434/v1`) or LM Studio
(`http://localhost:1234/v1`), then **Test connection & find models** and save. Use a 7B+
model. With Ollama the app uses Ollama's own API, which forces the model to follow the exact
answer format and lets the app set a context window big enough for a resume; with LM Studio and
others, raise the model's context length to 16k or more yourself. Small local models are slower and less careful than Claude, and company check and the
AI web job search use the app's own search step (see below), then your local model reads the results.

**Model.** The default Claude model is `claude-opus-5-5`. You can switch to a cheaper, faster model
(for example `claude-sonnet-5-5`) in Settings.

**Server-side fallbacks** are **on by default**. If the model declines a request, Anthropic
retries it on a fallback model, so you still get an answer. Turn this off in Settings if you
want only the model you picked. The app automatically retries without fallbacks if a model
doesn't support them.

**Company boards.** Settings lists the Greenhouse, Lever and Ashby boards that get searched.
Add studios you'd like to work at; the board name is the last part of their careers URL
(for example `boards.greenhouse.io/figma` → `figma`).

## Choosing the search, extra keys and company websites

- **Pick the search per task.** When your AI isn't Claude, Company check, cover letter research, finding people and the web hunt each show a "Search with" row. It lists only the providers that are ready (a key saved, or DuckDuckGo). Tick one to use only it, or several: if the first fails or runs out, the next is tried. Your choice is remembered.
- **RapidAPI Web Search.** A RapidAPI key also works as a search provider (Google results). Subscribe to the "Real-Time Web Search" API on RapidAPI first; the same key is used.
- **More than one key of a kind.** Under **Settings → AI & data → Connected APIs**, add as many keys as you like per service, pick which one is in use, or turn one off. When one runs out the next takes over. Services include Apify, OpenWeb Ninja and RapidAPI (JSearch), TinyFish, Brave, Tavily, Serper, Prospeo and the AI providers.
- **Company website.** On Cover letters and Company check, paste the company's address. The app reads its home page and its About / Values / Culture pages itself, uses them alongside the web research, and falls back to them alone if search fails. "Use only this website" skips web search entirely.

## Networking

**Importing LinkedIn connections.** On LinkedIn go to Me → Settings & Privacy → Data privacy →
Get a copy of your data, tick **Connections** and request the archive. LinkedIn emails a link,
usually within 10 minutes. Unzip it and choose `Connections.csv` in Networking → LinkedIn
connections. Career Copilot never logs in to LinkedIn or scrapes it; that breaks LinkedIn's
terms and gets accounts restricted. The export only has each person's name, company, title
and the date you connected, so that is what the matching uses.

**How connections are ranked** (no AI needed): they work at a company where you applied,
saved a job, or that is on your target list; their title is in your field (from your active
focus and your resume's skills); they look like a hiring manager or a recruiter; they work at
one of your past employers. The optional AI second opinion sends only first name, title and
company.

**Lead quality (0–100)** adds up relationship warmth, whether they're at a company you're
pursuing, how much say they have in hiring, and whether the conversation is moving. Your
rating adjusts it, and "Not a fit" caps it. The reasons are shown on every lead.

## Job sources, search pages and links

- **Job sources:** Settings → Job sources lists every source with a tick box. Untick one and it is left out of
  every search. Sources that need a key say "needs setup" until you add it.
- **Extra sites to search:** add job boards, studio or agency pages (one per line). The AI web search and the AI
  web hunt search those first, using your queries.
- **Search keys and failover:** Settings → Web search lists Brave, Tavily, Serper and DuckDuckGo. Tick the ones you
  use and order them with the arrows. If one hits a rate or monthly limit, rejects its key or gets blocked, the
  app moves to the next and skips the paused one for a while (shown as "paused" in Settings).
- **Resume links:** the ATS check reads the address behind a clickable "LinkedIn" or "Portfolio" in a PDF or DOCX.
  Upload the original file (not just pasted text) so the links can be read; a hyperlink counts as found, with a
  tip to print the address as text too.

## How evaluation is checked

The AI is never the only judge of what your resume contains. `lib/evidence.js` searches the resume text itself:

1. Before the AI sees anything, every skill the posting asks for is searched for in the resume: the exact
   words, a tool that means it (Premiere Pro means video editing), or the same words in another form or order
   ("social media marketer" for "social media marketing"). The result goes to the AI as ground truth, and the
   AI also gets the full original resume text.
2. After the AI answers, any "gap" the resume actually covers is removed or downgraded, the quoted line is
   shown, and the fit score is adjusted, so a false "no qualifications" can't stand.

The ATS check uses the same matching, and its keyword card says whether each term was found, how often the
posting uses it, and which line of your resume matched.

## Privacy

- Everything you enter is saved as JSON: profile, resumes, letters, tracker, leads, imported LinkedIn
  connections, settings and API keys. The packaged .exe keeps it in `%APPDATA%\CareerCopilot` (data from an
  older version next to the .exe is copied there on first launch); running from source uses `data/`. Settings
  can move it anywhere. `data/` and `.env` are in `.gitignore`.
- **This repository is public. Never commit a resume, `data/`, `.env` or any key.** Check
  `git status` before you commit.
- The server only listens on `127.0.0.1`, so other devices on your network can't reach it.
  It rejects requests from other websites.
- API keys are never sent back to the browser, only a masked version (`sk-a••••7890`).
- Your email password is stored in the data folder like your API keys. The Inbox keeps only the job
  openings and replies it finds, not your messages.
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

- **"No API key yet"** or the local AI isn't reachable: start Ollama, or add a key in Settings. Everything else works without it.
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
lib/store.js     JSON file store (app-data folder, or data/ from source), settings, .env loader
lib/files.js     PDF/DOCX/TXT parsing, DOCX export
lib/ats.js       deterministic ATS analyzer
lib/text.js      skill vocabulary, keyword and evidence matching, AI-tell detector
lib/jobs.js      job board adapters, type classification, flags, fit, verify
lib/ai.js        AI tasks: Claude (structured outputs, web search) or any OpenAI-compatible AI, cloud or local (Ollama, LM Studio…)
lib/providers.js the one list of AI providers and their settings keys
lib/network.js   LinkedIn CSV import, connection ranking, lead quality, company map, referral finder
public/          the UI (index.html, styles.css, app.js); no build step
test/            `npm test` (node:test) for matching, evaluation audit and networking logic
```

API (all JSON, localhost only): `GET /api/status`, `GET /api/sources`,
`GET|PUT /api/state/:key`, `POST /api/parse`, `POST /api/ats`, `POST /api/ai/:task`,
`POST /api/jobs/search`, `POST /api/jobs/verify`, `POST /api/export/docx`,
`POST /api/network/import`, `POST /api/network/overview`, `POST /api/network/referral-candidates`,
`POST /api/local/models`.

## Jobs: open postings, pay and fit

- **Still open.** After a search the best matches are opened one by one (the listing and, when it is on another site, the employer's apply page) and anything closed is dropped: removed pages, "position filled" notices, a passed closing date in the page's job data, or a redirect to the general careers page. Results kept from an earlier visit are re-checked when you come back, and saved jobs are re-checked once a day (closed ones stay saved but are badged). Sites that block automated checks show "Couldn't confirm it's open".
- **Pay.** Every job says how it pays (salaried, hourly, day rate, monthly, per project) and the figure the posting states, taken from the listing's pay field or found in the description, with a full-time yearly equivalent for hourly and day rates. When no figure is given it says so and marks the pay type as "likely". Figures are never invented.
- **Fit.** The score is the sum of seven parts: role match (30), skills and tools (25, required counts more than nice-to-have), level and years (15), work setup and location (10), job type (8), pay against your minimum (7) and industry (5), minus penalties for avoided words and scam or unpaid-work wording. A posting whose title is a different job is capped at 40. Each card shows the parts under "How this score was worked out". It uses your active focus, Preferences, profile location and the dates on your active resume.
