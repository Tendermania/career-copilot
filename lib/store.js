// Tiny JSON-file store. Everything lives in ./data so it stays on this machine.
import { SERVICES, keyList } from "./services.js";
import { COMPAT, fieldsFor } from "./providers.js";
import { APP_DIR, IS_SEA } from "./paths.js";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

// Where the data lives. The packaged app keeps it in the user's app-data folder (Windows: %APPDATA%\\CareerCopilot), so
// it survives moving or deleting the .exe. Running from source keeps ./data. A different folder can be chosen in
// Settings; that choice is remembered in data-location.json (kept in the app-data folder, not in the data that moves).
// CC_DATA_DIR overrides everything. CC_APPDATA_BASE forces the app-data layout (used for testing).
const APPDATA_MODE = IS_SEA || !!process.env.CC_APPDATA_BASE;
function appDataBase() {
  if (process.env.CC_APPDATA_BASE) return process.env.CC_APPDATA_BASE;
  if (process.platform === "win32") return path.join(process.env.APPDATA || path.join(os.homedir(), "AppData", "Roaming"), "CareerCopilot");
  if (process.platform === "darwin") return path.join(os.homedir(), "Library", "Application Support", "CareerCopilot");
  return path.join(process.env.XDG_CONFIG_HOME || path.join(os.homedir(), ".config"), "CareerCopilot");
}
const LEGACY_DIR = path.join(APP_DIR, "data"); // where earlier versions kept it: next to the app
const POINTER = path.join(APPDATA_MODE ? appDataBase() : APP_DIR, "data-location.json");
const DEFAULT_DIR = APPDATA_MODE ? appDataBase() : LEGACY_DIR;
const NOT_DATA = new Set(["data-location.json"]);
const dataFiles = (dir) => { try { return fs.readdirSync(dir).filter((f) => f.endsWith(".json") && !NOT_DATA.has(f) && fs.statSync(path.join(dir, f)).isFile()); } catch { return []; } };
function readPointer(file) {
  try { const d = JSON.parse(fs.readFileSync(file, "utf8")).dir; if (d && path.isAbsolute(d)) return d; } catch { /* none */ }
  return "";
}
function chosenDir() {
  if (process.env.CC_DATA_DIR) return process.env.CC_DATA_DIR;
  // A folder picked in Settings wins; so does one picked by an earlier version (pointer next to the app).
  return readPointer(POINTER) || (APPDATA_MODE && readPointer(path.join(APP_DIR, "data-location.json"))) || DEFAULT_DIR;
}
export let DATA_DIR = chosenDir();
try { fs.mkdirSync(DATA_DIR, { recursive: true }); } catch { DATA_DIR = LEGACY_DIR; fs.mkdirSync(DATA_DIR, { recursive: true }); } // a missing drive must not stop the app

// First launch of the app-data version: bring over data an earlier version kept next to the app. Copy and verify;
// the old files are left in place (nothing is deleted) so they can be removed by hand once the new copy looks right.
let migratedFrom = "";
if (APPDATA_MODE && !process.env.CC_DATA_DIR && path.resolve(DATA_DIR) === path.resolve(DEFAULT_DIR) && !dataFiles(DATA_DIR).length && dataFiles(LEGACY_DIR).length) {
  try {
    const files = dataFiles(LEGACY_DIR);
    for (const f of files) {
      fs.copyFileSync(path.join(LEGACY_DIR, f), path.join(DATA_DIR, f));
      if (!fs.readFileSync(path.join(LEGACY_DIR, f)).equals(fs.readFileSync(path.join(DATA_DIR, f)))) throw new Error(`${f} didn't copy cleanly`);
    }
    migratedFrom = LEGACY_DIR;
  } catch {
    for (const f of dataFiles(DATA_DIR)) { try { fs.unlinkSync(path.join(DATA_DIR, f)); } catch { /* ignore */ } }
    DATA_DIR = LEGACY_DIR; // couldn't copy: keep using the old place rather than lose anything
  }
}
export const dataLocation = () => ({ dir: DATA_DIR, isDefault: path.resolve(DATA_DIR) === path.resolve(DEFAULT_DIR), pinnedByEnv: !!process.env.CC_DATA_DIR, defaultDir: DEFAULT_DIR, migratedFrom });


/**
 * Move the data folder. mode "move" copies every file to the new folder, checks each copy, switches over, then removes
 * the originals. mode "use" just switches to a folder that already holds data (nothing is copied or deleted).
 */
export function moveDataDir(target, mode = "move") {
  if (process.env.CC_DATA_DIR) throw Object.assign(new Error("The data folder is fixed by the CC_DATA_DIR setting, so it can't be changed here."), { status: 400 });
  const next = path.resolve(String(target || "").trim());
  if (!String(target || "").trim() || !path.isAbsolute(String(target).trim())) throw Object.assign(new Error("Enter the full path of the folder, e.g. D:\\CareerCopilotData or /home/me/career-data."), { status: 400 });
  const cur = path.resolve(DATA_DIR);
  if (next === cur) throw Object.assign(new Error("That is already the data folder."), { status: 400 });
  if (next.startsWith(cur + path.sep)) throw Object.assign(new Error("Pick a folder outside the current data folder."), { status: 400 });
  try { fs.mkdirSync(next, { recursive: true }); fs.accessSync(next, fs.constants.W_OK); } catch (e) { throw Object.assign(new Error(`Can't write to that folder (${e.code || e.message}). Pick another.`), { status: 400 }); }
  const existing = dataFiles(next);
  if (mode === "move" && existing.length) throw Object.assign(new Error(`That folder already contains ${existing.length} data file${existing.length > 1 ? "s" : ""} (${existing.slice(0, 3).join(", ")}${existing.length > 3 ? "…" : ""}). Use the data that's already there, or pick an empty folder.`), { status: 409, code: "DIR_HAS_DATA" });
  let moved = 0;
  if (mode === "move") {
    const files = dataFiles(cur);
    for (const f of files) {
      fs.copyFileSync(path.join(cur, f), path.join(next, f));
      if (!fs.readFileSync(path.join(cur, f)).equals(fs.readFileSync(path.join(next, f)))) throw Object.assign(new Error(`Copying ${f} didn't check out, so nothing was changed.`), { status: 500 });
    }
    fs.writeFileSync(POINTER, JSON.stringify({ dir: next }, null, 2));
    DATA_DIR = next;
    for (const f of files) { try { fs.unlinkSync(path.join(cur, f)); } catch { /* leave it */ } }
    moved = files.length;
  } else {
    fs.writeFileSync(POINTER, JSON.stringify({ dir: next }, null, 2));
    DATA_DIR = next;
  }
  return { ...dataLocation(), moved, mode };
}

/** Go back to the folder that comes with the app (copies the data back first). */
export const resetDataDir = () => moveDataDir(DEFAULT_DIR, dataFiles(DEFAULT_DIR).length ? "use" : "move");

const ALLOWED = new Set(["profile", "resumes", "tracker", "saved-jobs", "settings", "companies", "documents", "leads", "connections", "target-companies", "answers"]);

export function isAllowedKey(key) {
  return ALLOWED.has(key);
}

export function read(key, fallback = null) {
  const file = path.join(DATA_DIR, `${key}.json`);
  try {
    return JSON.parse(fs.readFileSync(file, "utf8"));
  } catch {
    return fallback;
  }
}

export function remove(key) {
  try { fs.unlinkSync(path.join(DATA_DIR, `${key}.json`)); } catch { /* already gone */ }
}

export function write(key, value) {
  const file = path.join(DATA_DIR, `${key}.json`);
  const tmp = `${file}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(value, null, 2), "utf8");
  fs.renameSync(tmp, file);
  return value;
}

/**
 * Local AI is the default. Older versions saved "claude" into settings on any change to the Settings page, whether
 * or not it was chosen, so that value is dropped once. Picking Claude again afterwards sticks. Keys are untouched.
 */
export function migrateSettings() {
  const saved = read("settings", {}) || {};
  if (saved.aiDefault === "local") return false;
  const switched = saved.aiProvider === "claude";
  if (switched) delete saved.aiProvider;
  write("settings", { ...saved, aiDefault: "local" });
  return switched;
}

// Settings merge env vars underneath saved values so a .env works too.
export function settings() {
  const saved = read("settings", {}) || {};
  const compat = {};
  for (const [id, p] of Object.entries(COMPAT)) {
    const f = fieldsFor(id), ENV = id.toUpperCase();
    compat[f.key] = saved[f.key] || process.env[`${ENV}_API_KEY`] || "";
    compat[f.model] = saved[f.model] || process.env[`${ENV}_MODEL`] || p.model;
    compat[f.base] = saved[f.base] || process.env[`${ENV}_BASE_URL`] || p.base;
  }
  const out = {
    ...compat,
    aiProvider: saved.aiProvider || process.env.AI_PROVIDER || "local",
    anthropicApiKey: saved.anthropicApiKey || process.env.ANTHROPIC_API_KEY || "",
    model: saved.model || process.env.CLAUDE_MODEL || "claude-opus-5-5",
    apifyApiKey: saved.apifyApiKey || process.env.APIFY_API_TOKEN || "",
    apifyJobActor: saved.apifyJobActor || "",
    apifyCompanyActor: saved.apifyCompanyActor || "",
    prospeoApiKey: saved.prospeoApiKey || process.env.PROSPEO_API_KEY || "",
    joobleApiKey: saved.joobleApiKey || process.env.JOOBLE_API_KEY || "",
    findworkApiKey: saved.findworkApiKey || process.env.FINDWORK_API_KEY || "",
    rapidApiKey: saved.rapidApiKey || process.env.RAPIDAPI_KEY || "",
    // How many pages of ~10 results each JSearch search asks for (each page uses one request from the RapidAPI plan).
    jsearchPages: Math.min(5, Math.max(1, Number(saved.jsearchPages) || 1)),
    usajobsKey: saved.usajobsKey || process.env.USAJOBS_KEY || "",
    searchProvider: saved.searchProvider || process.env.SEARCH_PROVIDER || "",
    // Order to try web search providers in (null = automatic: every provider with a key, then DuckDuckGo).
    searchProviders: Array.isArray(saved.searchProviders) && saved.searchProviders.length ? saved.searchProviders : null,
    serperApiKey: saved.serperApiKey || process.env.SERPER_API_KEY || "",
    // Job sources switched off, and extra sites the web searches should look at first.
    disabledSources: Array.isArray(saved.disabledSources) ? saved.disabledSources : [],
    customSites: Array.isArray(saved.customSites) ? saved.customSites : [],
    braveApiKey: saved.braveApiKey || process.env.BRAVE_API_KEY || "",
    tavilyApiKey: saved.tavilyApiKey || process.env.TAVILY_API_KEY || "",
    usajobsEmail: saved.usajobsEmail || process.env.USAJOBS_EMAIL || "",
    greenhouseBoards: saved.greenhouseBoards ?? DEFAULT_BOARDS.greenhouse,
    leverBoards: saved.leverBoards ?? DEFAULT_BOARDS.lever,
    ashbyBoards: saved.ashbyBoards ?? DEFAULT_BOARDS.ashby,
    useFallbacks: saved.useFallbacks ?? true,
    followUpReminders: saved.followUpReminders ?? true,
    openScreen: saved.openScreen || "auto",
    autoQuit: saved.autoQuit ?? true,
    followUpDays: Number.isFinite(+saved.followUpDays) && +saved.followUpDays >= 1 ? Math.min(60, Math.round(+saved.followUpDays)) : 5,
    // More keys of the same kind (a second RapidAPI key, another Brave key…). The first is in its own field above.
    openwebninjaApiKey: "",
    tinyfishApiKey: "",
    extraKeys: saved.extraKeys && typeof saved.extraKeys === "object" ? { ...saved.extraKeys } : {},
  };
  // For each service, the key in use goes in its own field; switched-off keys are left out entirely.
  for (const { field } of SERVICES) {
    const on = keyList(saved, field).filter((k) => k.on).map((k) => k.key);
    out[field] = on[0] || "";
    if (on.length > 1) out.extraKeys[field] = on.slice(1);
    else delete out.extraKeys[field];
  }
  return out;
}

/** Every saved key for a field, main one first. When one runs out, the next is tried. */
export function keysFor(s, field) {
  return [...new Set([s?.[field], ...(((s?.extraKeys || {})[field]) || [])].map((x) => String(x || "").trim()).filter(Boolean))];
}

// Company career boards verified to answer on 2026-10-31. Edit in Settings.
export const DEFAULT_BOARDS = {
  greenhouse: ["duolingo", "discord", "airbnb", "pinterest", "reddit", "dropbox", "figma", "twitch", "riotgames", "epicgames", "squarespace", "robinhood", "lyft", "peloton", "roblox"],
  lever: ["matchgroup"],
  ashby: ["notion", "linear", "openai", "ramp", "runway", "perplexity", "elevenlabs", "pika"],
};

// Load a local .env (KEY=value lines) without a dependency.
export function loadDotEnv() {
  const file = path.join(APP_DIR, ".env");
  if (!fs.existsSync(file)) return;
  for (const line of fs.readFileSync(file, "utf8").split(/\r?\n/)) {
    const m = line.match(/^\s*([A-Z0-9_]+)\s*=\s*(.*)\s*$/);
    if (m && !process.env[m[1]]) process.env[m[1]] = m[2].replace(/^["']|["']$/g, "");
  }
}
