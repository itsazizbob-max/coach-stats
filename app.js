import { initializeApp } from "https://www.gstatic.com/firebasejs/13.4.0/firebase-app.js";
import {
  initializeAppCheck,
  ReCaptchaEnterpriseProvider,
} from "https://www.gstatic.com/firebasejs/13.4.0/firebase-app-check.js";
import {
  createUserWithEmailAndPassword,
  getAuth,
  onAuthStateChanged,
  sendPasswordResetEmail,
  signInWithEmailAndPassword,
  signOut,
} from "https://www.gstatic.com/firebasejs/13.4.0/firebase-auth.js";
import {
  getAI,
  getGenerativeModel,
  GoogleAIBackend,
  InferenceMode,
  InferenceSource,
} from "https://www.gstatic.com/firebasejs/13.4.0/firebase-ai.js";
import { firebaseConfig, appCheckSiteKey } from "./firebase-config.js";

const ON_DEVICE_ANALYSIS_TIMEOUT_MS = 300000;
const CLOUD_ANALYSIS_TIMEOUT_MS = 40000;
const MODEL_NAME = "gemini-flash-lite-latest";
const localResponseSchema = {
  type: "object",
  properties: {
    matchNarrative: { type: "string", maxLength: 200 },
    strengths: {
      type: "array",
      items: { type: "string", maxLength: 120 },
      maxItems: 3,
    },
    weaknesses: {
      type: "array",
      items: { type: "string", maxLength: 120 },
      maxItems: 2,
    },
    keyObservation: { type: "string", maxLength: 140 },
    tacticalAdvice: { type: "string", maxLength: 150 },
  },
  required: [
    "matchNarrative",
    "strengths",
    "weaknesses",
    "keyObservation",
    "tacticalAdvice",
  ],
  additionalProperties: false,
};
const teamColors = ["#4f8df9", "#f4627a"];
const teamColorPairs = [
  ["#6ea3ff", "#2563eb"],
  ["#fb7185", "#be123c"],
];
const statsBombBaseUrl =
  "https://raw.githubusercontent.com/statsbomb/open-data/master/data";
const BARCA_TEAM_NAME = "Barcelona";
const BARCA_SEASONS = [
  { competitionId: "11", seasonId: "90" },
  { competitionId: "11", seasonId: "42" },
  { competitionId: "11", seasonId: "4" },
  { competitionId: "16", seasonId: "26" },
  { competitionId: "16", seasonId: "22" },
  { competitionId: "16", seasonId: "41" },
];
const barcaMatchesStorageKey = "coach-stats-barca-matches-v1";
const matchDataStorageKey = "coach-stats-barca-data-v1";
const playerPhotoStorageKey = "coach-stats-player-photos-v1";
const playerPhotoRequests = new Map();
let playerPhotoCache = null;
const matchStats = {
  id: "barca-juventus-ucl-final-2015",
  loaded: true,
  statsBombId: 18242,
  possessionEstimated: false,
  homeTeam: { name: "Juventus", flag: "", initials: "JUV" },
  awayTeam: { name: "Barcelona", flag: "", initials: "FCB" },
  score: "1–3",
  date: "6 June 2015",
  competition: "Champions League · 2014/2015 · Final",
  source: "StatsBomb Open Data",
  stats: {
    Juventus: {
      goals: 1,
      shots: 14,
      shotsOnTarget: 6,
      expectedGoals: 1.32,
      passesAttempted: 365,
      passesCompleted: 290,
      passAccuracyPercent: 79.5,
      possessionPercent: 39,
    },
    Barcelona: {
      goals: 3,
      shots: 18,
      shotsOnTarget: 8,
      expectedGoals: 2.38,
      passesAttempted: 604,
      passesCompleted: 525,
      passAccuracyPercent: 86.9,
      possessionPercent: 61,
    },
  },
  players: {
    Juventus: [],
    Barcelona: [],
  },
  keyMoments: [],
};

let matches = [matchStats];
let selectedCompetition = "all";
let selectedPlayer = "";
let matchesLoading = false;
let matchesError = "";
let matchesLoadPromise = null;
let rostersLoading = false;
let rosterErrorCount = 0;
let currentAnalysis = null;
function createAnalysisStageState() {
  return {
    status: "idle",
    analysis: null,
    errorMessage: "",
    errorCode: "",
    inferenceSource: "",
    fallbackUsed: false,
    loadingNote: "",
    elapsedMs: null,
    startedAt: null,
    timerId: null,
    requestId: 0,
  };
}

function createAnalysisStages() {
  return {
    local: createAnalysisStageState(),
    cloud: createAnalysisStageState(),
  };
}

const root = document.querySelector("#page-root");
const logoutButton = document.querySelector("#logout-button");
const connectionIndicator = document.querySelector("#connection-indicator");
const connectionLabel = document.querySelector("#connection-label");
let auth;
let localAnalysisModel;
let quickCloudFallbackModel;
let cloudAnalysisModel;
let localModelWarmupPromise = null;
let localModelWarmupReady = false;
let localModelWarmupError = null;
let currentUser = null;
let authReady = false;
let currentPage = "welcome";
let authMode = "sign-in";
let selectedMatchId = matchStats.id;
let selectedMatchTab = "overview";
let analysisRequestId = 0;
let analysisMatchId = "";
let analysisStages = createAnalysisStages();
let networkReachable = navigator.onLine;
let charts = [];

try {
  if (["localhost", "127.0.0.1"].includes(location.hostname)) {
    self.FIREBASE_APPCHECK_DEBUG_TOKEN = true;
  } else {
    delete self.FIREBASE_APPCHECK_DEBUG_TOKEN;
  }
  const app = initializeApp(firebaseConfig);
  auth = getAuth(app);

  initializeAppCheck(app, {
    provider: new ReCaptchaEnterpriseProvider(appCheckSiteKey),
    isTokenAutoRefreshEnabled: true,
  });

  const ai = getAI(app, { backend: new GoogleAIBackend() });
  localAnalysisModel = getGenerativeModel(ai, {
    mode: InferenceMode.ONLY_ON_DEVICE,
    onDeviceParams: {
      createOptions: {
        expectedInputs: [{ type: "text", languages: ["en"] }],
        expectedOutputs: [{ type: "text", languages: ["en"] }],
        initialPrompts: [{
          role: "system",
          content: [{ type: "text", value: buildLocalAnalysisSystemPrompt() }],
        }],
      },
      promptOptions: { responseConstraint: localResponseSchema },
    },
  });
  cloudAnalysisModel = getGenerativeModel(ai, {
    mode: InferenceMode.ONLY_IN_CLOUD,
    inCloudParams: {
      model: MODEL_NAME,
      systemInstruction: buildCloudAnalysisSystemPrompt(),
    },
  });
  quickCloudFallbackModel = getGenerativeModel(ai, {
    mode: InferenceMode.ONLY_IN_CLOUD,
    inCloudParams: {
      model: MODEL_NAME,
      systemInstruction: buildLocalAnalysisSystemPrompt(),
    },
  });
} catch (error) {
  console.error("Application services could not initialize:", error);
}

if (auth) {
  onAuthStateChanged(
    auth,
    (user) => {
      currentUser = user;
      authReady = true;
      if (user && (currentPage === "welcome" || currentPage === "login")) {
        currentPage = "matches";
      } else if (!user) {
        currentPage = currentPage === "login" ? "login" : "welcome";
        selectedMatchId = matchStats.id;
      }
      if (user) {
        void loadBarcelonaMatches();
      }
      render();
    },
    (error) => {
      console.error("Sign-in state could not be checked:", error);
      authReady = true;
      render();
    },
  );
} else {
  authReady = true;
}

const countryFlags = {
  Argentina: "ar",
  Australia: "au",
  Belgium: "be",
  Brazil: "br",
  Croatia: "hr",
  Denmark: "dk",
  England: "gb",
  France: "fr",
  Germany: "de",
  Iceland: "is",
  Japan: "jp",
  Mexico: "mx",
  Morocco: "ma",
  Nigeria: "ng",
  Peru: "pe",
  Poland: "pl",
  Russia: "ru",
  Senegal: "sn",
  "South Korea": "kr",
  Spain: "es",
  Sweden: "se",
  Switzerland: "ch",
  Tunisia: "tn",
  Uruguay: "uy",
};

const clubBadgeColors = {
  Barcelona: "linear-gradient(135deg, #2563eb 50%, #be123c 50%)",
  "Real Madrid": "linear-gradient(135deg, #e2e8f0 70%, #fbbf24 100%)",
  "Atlético Madrid": "linear-gradient(135deg, #dc2626 50%, #f8fafc 50%)",
  Sevilla: "linear-gradient(135deg, #f8fafc 50%, #e11d48 50%)",
  Valencia: "linear-gradient(135deg, #f8fafc 55%, #f97316 100%)",
  Villarreal: "linear-gradient(135deg, #eab308 70%, #1d4ed8 100%)",
  Juventus: "linear-gradient(135deg, #0f172a 50%, #e2e8f0 50%)",
  "Bayern Munich": "linear-gradient(135deg, #dc2626 65%, #1d4ed8 100%)",
  "Manchester United": "linear-gradient(135deg, #dc2626 65%, #f59e0b 100%)",
  Arsenal: "linear-gradient(135deg, #dc2626 65%, #f8fafc 100%)",
};

const clubCrestIds = {
  barcelona: "81",
  fcbarcelona: "81",
  realmadrid: "86",
  atleticomadrid: "78",
  atleticodemadrid: "78",
  realbetis: "90",
  betis: "90",
  realbetisbalompie: "90",
  athleticclub: "77",
  athleticbilbao: "77",
  athleticclubdebilbao: "77",
  granada: "83",
  granadacf: "83",
  eibar: "278",
  realeibar: "278",
  sdeibar: "278",
  realvalladolid: "250",
  valladolid: "250",
  getafe: "82",
  getafecf: "82",
  alaves: "263",
  deportivoalaves: "263",
  cadiz: "264",
  cadizcf: "264",
  elche: "285",
  elchecf: "285",
  levante: "88",
  levanteud: "88",
  osasuna: "79",
  caosasuna: "79",
  celta: "558",
  celtavigo: "558",
  celtadevigo: "558",
  realsociedad: "92",
  espanyol: "80",
  rcdespanyol: "80",
  mallorca: "89",
  rcdmallorca: "89",
  girona: "298",
  gironafc: "298",
  leganes: "745",
  cdleganes: "745",
  rayovallecano: "87",
  laspalmas: "275",
  udlaspalmas: "275",
  deportivo: "560",
  malaga: "84",
  sportinggijon: "96",
  almeria: "93",
  udalmeria: "93",
  zaragoza: "85",
  realzaragoza: "85",
  sevilla: "559",
  sevillafc: "559",
  valencia: "95",
  valenciacf: "95",
  villarreal: "94",
  villarrealcf: "94",
  juventus: "109",
  bayernmunich: "5",
  bayern: "5",
  fcbayernmunich: "5",
  manchesterunited: "66",
  manchesterunitedfc: "66",
  arsenal: "57",
  liverpool: "64",
  chelsea: "61",
  manchestercity: "65",
  manchestercityfc: "65",
  parissaintgermain: "524",
  psg: "524",
  borussiadortmund: "4",
  dortmund: "4",
  roma: "100",
  asroma: "100",
  atalanta: "102",
  lazio: "110",
  fiorentina: "99",
  tottenham: "73",
  tottenhamhotspur: "73",
  everton: "62",
  astonvilla: "58",
  westham: "563",
  westhamunited: "563",
  leicester: "338",
  leicestercity: "338",
  newcastle: "67",
  newcastleunited: "67",
  benfica: "1903",
  slbenfica: "1903",
  sporting: "498",
  sportingcp: "498",
  atletico: "78",
  ajax: "678",
  inter: "108",
  intermilan: "108",
  acmilan: "98",
  napoli: "113",
  porto: "503",
  fcporto: "503",
  lyon: "523",
  olympiquelyon: "523",
  marseille: "516",
  olympiquemarseille: "516",
  monaco: "548",
  borussiamonchengladbach: "18",
  bayerleverkusen: "3",
  rbleipzig: "721",
  eintrachtfrankfurt: "19",
  wolfsburg: "11",
  werderbremen: "12",
  freiburg: "17",
  mainz: "15",
  mainz05: "15",
  augsburg: "16",
  hoffenheim: "2",
  schalke: "6",
  unionberlin: "28",
  paris: "524",
  lille: "521",
  rennais: "529",
  staderennais: "529",
  nice: "522",
  nantes: "543",
  lens: "546",
  psv: "674",
  psveindhoven: "674",
  celtic: "732",
};

function clubCrestUrl(name) {
  const normalizedName = name
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9]/g, "");
  const crestId = clubCrestIds[normalizedName];
  return crestId ? `https://crests.football-data.org/${crestId}.svg` : "";
}

function initialsForTeam(name) {
  if (name === "Barcelona") {
    return "FCB";
  }
  return name
    .split(/\s+/)
    .filter(Boolean)
    .slice(0, 3)
    .map((part) => part[0])
    .join("")
    .toUpperCase();
}

function escapeHTML(value) {
  return String(value ?? "").replace(/[&<>"']/g, (character) => ({
    "&": "&amp;",
    "<": "&lt;",
    ">": "&gt;",
    '"': "&quot;",
    "'": "&#39;",
  })[character]);
}

function storedJSON(key) {
  try {
    const value = localStorage.getItem(key);
    return value ? JSON.parse(value) : null;
  } catch (error) {
    console.warn("Saved match data could not be read:", error);
    return null;
  }
}

function saveJSON(key, value) {
  try {
    localStorage.setItem(key, JSON.stringify(value));
  } catch (error) {
    console.warn("Match data could not be saved for offline use:", error);
  }
}

function normalizeApiMatch(match) {
  const competitionName = match.competition?.competition_name || "La Liga";
  const season = match.season?.season_name || "";
  const stage = match.competition_stage?.name;
  const homeName = match.home_team.home_team_name;
  const awayName = match.away_team.away_team_name;
  const date = new Date(`${match.match_date}T12:00:00`).toLocaleDateString(
    "en-GB",
    { day: "numeric", month: "long", year: "numeric" },
  );
  const stageLabel = stage && stage !== "Regular Season" ? ` · ${stage}` : "";

  return {
    id: `statsbomb-${match.match_id}`,
    statsBombId: match.match_id,
    loaded: false,
    homeTeam: {
      name: homeName,
      flag: countryFlags[homeName] || "",
      initials: initialsForTeam(homeName),
    },
    awayTeam: {
      name: awayName,
      flag: countryFlags[awayName] || "",
      initials: initialsForTeam(awayName),
    },
    score: `${match.home_score}–${match.away_score}`,
    date,
    competition: `${competitionName}${season ? ` · ${season}` : ""}${stageLabel}`,
    source: "StatsBomb Open Data",
    possessionEstimated: true,
  };
}

function restoreCachedMatchData() {
  const cachedMatches = storedJSON(barcaMatchesStorageKey);
  const cachedDetails = storedJSON(matchDataStorageKey) || {};
  if (Array.isArray(cachedMatches) && cachedMatches.length) {
    matches = cachedMatches.map((match) => {
      const saved = cachedDetails[match.id] || {};
      return {
        ...match,
        ...saved,
        stats: saved.stats || match.stats ||
          (match.id === matchStats.id ? matchStats.stats : undefined),
        players: saved.players || match.players ||
          (match.id === matchStats.id ? matchStats.players : undefined),
        keyMoments: saved.keyMoments || match.keyMoments || [],
        keyMomentsLoaded: Boolean(saved.keyMomentsLoaded || Array.isArray(saved.keyMoments)),
        loaded: Boolean(saved.loaded || match.loaded || match.id === matchStats.id),
      };
    });
    return true;
  }
  return false;
}

async function loadBarcelonaMatches() {
  if (matchesLoadPromise) {
    return matchesLoadPromise;
  }

  if (!isOnline()) {
    const restored = restoreCachedMatchData();
    if (!restored) {
      matches = [matchStats];
    }
    matchesError = restored
      ? "Showing Barcelona match data saved on this device. Opened match stats are available offline."
      : "Offline match data has not been saved yet. Showing the saved Barcelona Champions League final.";
    if (currentUser && currentPage === "matches") {
      renderMatches();
    }
    return;
  }

  matchesLoading = true;
  matchesError = "";
  matchesLoadPromise = (async () => {
    try {
      const seasonResults = await Promise.allSettled(
        BARCA_SEASONS.map(({ competitionId, seasonId }) =>
          fetchStatsBombJSON(`matches/${competitionId}/${seasonId}.json`)),
      );
      const seasonLists = seasonResults
        .filter((result) => result.status === "fulfilled" && Array.isArray(result.value))
        .map((result) => result.value);
      const apiMatches = seasonLists
        .flat()
        .filter((match) =>
          match.home_team.home_team_name === BARCA_TEAM_NAME ||
          match.away_team.away_team_name === BARCA_TEAM_NAME)
        .sort((a, b) => b.match_date.localeCompare(a.match_date))
        .map(normalizeApiMatch);
      if (!apiMatches.length) {
        throw new Error("No FC Barcelona fixtures were found in the StatsBomb data.");
      }

      const cachedDetails = storedJSON(matchDataStorageKey) || {};
      const cachedRosters = new Map(
        (storedJSON(barcaMatchesStorageKey) || [])
          .filter((match) => match.roster)
          .map((match) => [match.id, match.roster]),
      );
      const currentMatches = new Map(matches.map((match) => [match.id, match]));
      matches = apiMatches.map((match) => {
        const current = currentMatches.get(match.id);
        return {
          ...match,
          roster: cachedRosters.get(match.id) || current?.roster,
          ...(current?.detailsLoaded
            ? {
                stats: current.stats,
                players: current.players,
                keyMoments: current.keyMoments,
                keyMomentsLoaded: current.keyMomentsLoaded,
                loaded: true,
                detailsLoaded: true,
              }
            : {}),
          ...(cachedDetails[match.id] || {}),
        };
      });
      saveJSON(barcaMatchesStorageKey, matches.map((match) => ({
        ...match,
        stats: match.id === matchStats.id ? matchStats.stats : undefined,
        players: undefined,
      })));
      void loadPlayerRosters();
      matchesError = "";
    } catch (error) {
      console.warn("FC Barcelona match data could not be refreshed:", error);
      if (!restoreCachedMatchData()) {
        matches = [matchStats];
      }
      matchesError = isOnline()
        ? "Match data could not be loaded. Check your connection and try again."
        : "The online match list is unavailable. Showing the saved Barcelona fixture.";
    } finally {
      matchesLoading = false;
      matchesLoadPromise = null;
      if (currentUser && currentPage === "matches") {
        renderMatches();
      }
    }
  })();
  return matchesLoadPromise;
}

async function loadPlayerRosters() {
  const pending = matches
    .filter((match) => !match.roster && match.statsBombId)
    .slice(0, 16);
  if (!pending.length || !isOnline()) {
    return;
  }
  rostersLoading = true;
  rosterErrorCount = 0;
  if (currentUser && currentPage === "matches") {
    renderMatches();
  }
  for (let index = 0; index < pending.length; index += 4) {
    const batch = pending.slice(index, index + 4);
    await Promise.all(batch.map(async (match) => {
      try {
        const lineups = await fetchStatsBombJSON(`lineups/${match.statsBombId}.json`);
        match.roster = lineups
          .filter((team) => team.team_name === BARCA_TEAM_NAME)
          .flatMap((team) =>
            (team.lineup || [])
              .filter((player) => player.positions?.length)
              .map((player) => ({
                name: player.player_nickname || player.player_name,
              })),
          );
      } catch (error) {
        rosterErrorCount += 1;
        console.warn(`Player list could not be loaded for ${match.id}:`, error);
      }
    }));
  }
  saveJSON(barcaMatchesStorageKey, matches.map((match) => ({
    ...match,
    stats: match.id === matchStats.id ? matchStats.stats : undefined,
    players: undefined,
  })));
  rostersLoading = false;
  if (currentUser && currentPage === "matches") {
    renderMatches();
  }
}

function isOnline() {
  return navigator.onLine && networkReachable;
}

function updateConnectionIndicator() {
  const online = isOnline();
  connectionIndicator.dataset.state = online ? "online" : "offline";
  connectionLabel.textContent = online ? "Online" : "Offline";
}

function handleConnectivityChange(wasOnline) {
  const online = isOnline();
  updateConnectionIndicator();

  if (!wasOnline && online && currentUser && currentPage === "matches" && matchesError) {
    void loadBarcelonaMatches();
  }

}

async function checkConnectivity() {
  const wasOnline = isOnline();
  if (!navigator.onLine) {
    networkReachable = false;
    handleConnectivityChange(wasOnline);
    return;
  }

  const controller = new AbortController();
  const timeout = window.setTimeout(() => controller.abort(), 3000);
  try {
    await fetch(`https://www.gstatic.com/generate_204?check=${Date.now()}`, {
      mode: "no-cors",
      cache: "no-store",
      signal: controller.signal,
    });
    networkReachable = true;
  } catch {
    networkReachable = false;
  } finally {
    window.clearTimeout(timeout);
  }
  handleConnectivityChange(wasOnline);
}

function destroyCharts() {
  for (const chart of charts) {
    chart.destroy();
  }
  charts = [];
}

function render() {
  destroyCharts();
  logoutButton.hidden = !currentUser;
  updateConnectionIndicator();

  if (!authReady) {
    root.innerHTML = `
      <section class="loading-screen" aria-live="polite">
        <span class="loading-mark">${coachStatsLogoMarkup()}</span>
        <p>Loading Coach Stats…</p>
      </section>
    `;
    return;
  }

  if (!currentUser) {
    if (currentPage === "login") {
      renderLogin();
    } else {
      currentPage = "welcome";
      renderWelcome();
    }
    return;
  }

  if (currentPage === "welcome" || currentPage === "login") {
    currentPage = "matches";
  }

  if (currentPage === "detail") {
    renderMatchDetail();
  } else {
    currentPage = "matches";
    renderMatches();
  }
}

function coachStatsLogoMarkup() {
  return `<img src="./assets/coach-stats-logo.svg" alt="" width="512" height="512">`;
}

function renderWelcome() {
  root.innerHTML = `
    <section class="welcome-page">
      <div class="welcome-copy">
        <p class="eyebrow">Football Match Analytics</p>
        <h1>Coach Stats</h1>
        <p class="welcome-lead">Explore team performance, player stats, and practical tactical insights with clear match analytics and on-device + Cloud AI.</p>
        <div class="welcome-highlights">
          <span class="welcome-pill"><span class="welcome-pill-dot" aria-hidden="true"></span>Team match data</span>
          <span class="welcome-pill"><span class="welcome-pill-dot is-emerald" aria-hidden="true"></span>On-Device + Cloud AI</span>
          <span class="welcome-pill"><span class="welcome-pill-dot is-amber" aria-hidden="true"></span>High-Clarity Charts &amp; PDF</span>
        </div>
        <div class="welcome-actions">
          <button class="button" type="button" data-action="sign-in">Sign in</button>
          <button class="button button-secondary" type="button" data-action="create-account">Create account</button>
        </div>
      </div>
      <div class="hero-visual">
        <figure class="welcome-photo welcome-photo-manager">
          <img
            src="./assets/mourinho-4k.jpg"
            alt="José Mourinho at Fenerbahçe’s 2024 welcome event"
            fetchpriority="high"
          >
          <figcaption class="welcome-photo-caption">
            <span>Sideline perspective</span>
            <strong>José Mourinho</strong>
          </figcaption>
        </figure>
        <figure class="welcome-photo welcome-photo-players">
          <img
            src="./assets/football-players-4k.jpg"
            alt="Algeria’s Yacine Brahimi challenges Armenia’s Taron Voskanyan during an international match"
            loading="lazy"
          >
          <figcaption class="welcome-photo-caption">
            <span>Every squad. Every match.</span>
          </figcaption>
        </figure>
      </div>
    </section>
  `;
}

function renderLogin() {
  const isCreate = authMode === "create";
  const isReset = authMode === "reset";
  const title = isReset ? "Reset your password" : isCreate ? "Create your account" : "Welcome back";
  const intro = isReset
    ? "Enter your email and we’ll send a reset link."
    : isCreate
      ? "Create an account to access your coaching workspace."
      : "Sign in to review your matches and analysis.";

  root.innerHTML = `
    <section class="login-wrap">
      <div class="login-card">
        <p class="eyebrow">Coach Stats</p>
        <h1>${title}</h1>
        <p class="login-intro">${intro}</p>
        <form id="auth-form" class="form-stack">
          <div class="form-field">
            <label for="auth-email">Email</label>
            <input id="auth-email" name="email" type="email" autocomplete="email" required>
          </div>
          ${isReset ? "" : `
            <div class="form-field">
              <label for="auth-password">Password</label>
              <input
                id="auth-password"
                name="password"
                type="password"
                autocomplete="${isCreate ? "new-password" : "current-password"}"
                minlength="6"
                required
              >
            </div>
          `}
          <p id="auth-feedback" class="form-feedback" role="status" aria-live="polite"></p>
          <button id="auth-submit" class="button" type="submit">
            ${isReset ? "Send reset link" : isCreate ? "Create account" : "Sign in"}
          </button>
        </form>
        <div class="form-links">
          <button class="text-button" type="button" data-action="back-home">Back to welcome</button>
          ${isReset ? "" : isCreate
            ? `<button class="text-button" type="button" data-action="sign-in">Already have an account? Sign in</button>`
            : `<button class="text-button" type="button" data-action="reset-password">Forgot password?</button>
               <button class="text-button" type="button" data-action="create-account">Create account</button>`}
        </div>
      </div>
    </section>
  `;
}

function clubCrestStyle(name) {
  if (clubBadgeColors[name]) {
    return `background:${clubBadgeColors[name]};color:${name === "Real Madrid" || name === "Sevilla" || name === "Valencia" ? "#0f172a" : "#ffffff"}`;
  }
  let hash = 0;
  for (let i = 0; i < name.length; i += 1) {
    hash = ((hash << 5) - hash + name.charCodeAt(i)) | 0;
  }
  const hue = Math.abs(hash) % 360;
  return `background:linear-gradient(135deg, hsl(${hue}, 62%, 40%), hsl(${(hue + 28) % 360}, 65%, 28%));color:#f8fafc`;
}

function teamMarkup(team) {
  const crestUrl = !team.flag && clubCrestUrl(team.name);
  const image = team.flag
    ? `<img src="https://flagcdn.com/w80/${team.flag}.png" alt="" loading="lazy">`
    : crestUrl
      ? `<img class="team-logo" src="${crestUrl}" alt="" loading="lazy" decoding="async">`
      : "";
  const hasImage = Boolean(team.flag || crestUrl);
  const crestStyle = hasImage ? "" : `style="${clubCrestStyle(team.name)}"`;
  const markClasses = ["team-mark"];
  if (team.name === BARCA_TEAM_NAME) {
    markClasses.push("is-barca");
  }
  if (crestUrl) {
    markClasses.push("has-club-logo");
  } else if (team.flag) {
    markClasses.push("has-flag");
  }
  return `
    <span class="${markClasses.join(" ")}">
      ${image}
      <span class="team-initials" ${hasImage ? "hidden" : ""} ${crestStyle}>${escapeHTML(team.initials)}</span>
    </span>
  `;
}

function teamLineMarkup(team) {
  return `<span class="team-line">${teamMarkup(team)}<span>${escapeHTML(team.name)}</span></span>`;
}

function matchCardMarkup(match) {
  const loadedLabel = match.loaded
    ? `<span class="loaded-pill">Stats available</span>`
    : `<span class="unloaded-pill">Stats not loaded</span>`;
  return `
    <button class="match-card" type="button" data-action="open-match" data-match-id="${match.id}">
      <span class="match-card-top">
        <span>${escapeHTML(match.date)}</span>
        ${loadedLabel}
      </span>
      <span class="match-team-row">
        <span class="match-sides">
          ${teamLineMarkup(match.homeTeam)}
          ${teamLineMarkup(match.awayTeam)}
        </span>
        <span class="match-score">
          <span>${escapeHTML(match.score.split("–")[0])}</span>
          <span>${escapeHTML(match.score.split("–")[1] || "—")}</span>
        </span>
      </span>
      <span class="match-meta">
        <span>${escapeHTML(match.competition)}</span>
        <span>${match.loaded ? "Review stats" : "Load match data"}</span>
      </span>
    </button>
  `;
}

function availablePlayers() {
  const players = new Set();
  for (const match of matches) {
    for (const player of match.roster || []) {
      if (player.name) {
        players.add(player.name);
      }
    }
    for (const player of match.players?.[BARCA_TEAM_NAME] || []) {
      if (player.name) {
        players.add(player.name);
      }
    }
  }
  return [...players].sort((a, b) => a.localeCompare(b));
}

function matchesForCurrentFilters() {
  const query = selectedPlayer.trim().toLowerCase();
  return matches.filter((match) => {
    const competitionMatches =
      selectedCompetition === "all" ||
      match.competition.startsWith(selectedCompetition);
    if (!competitionMatches) {
      return false;
    }
    if (!query) {
      return true;
    }
    const names = [
      ...(match.roster || []),
      ...(match.players?.[BARCA_TEAM_NAME] || []),
    ].map((player) => player.name?.toLowerCase() || "");
    return names.some((name) => name.includes(query));
  });
}

function renderMatchList() {
  const list = root.querySelector("#match-list");
  if (!list) {
    return;
  }
  const filteredMatches = matchesForCurrentFilters();
  list.innerHTML = filteredMatches.length
    ? filteredMatches.map(matchCardMarkup).join("")
    : `<p class="empty-list-note">No matches match those filters. Open a match first to add its players to the player filter.</p>`;
  attachFlagFallbacks();
  const count = root.querySelector("#match-count");
  if (count) {
    count.textContent = filteredMatches.length === matches.length
      ? `${matches.length} Barcelona matches`
      : `${filteredMatches.length} of ${matches.length} matches`;
  }
  const filteredKpi = root.querySelector("#kpi-showing");
  if (filteredKpi) {
    filteredKpi.textContent = String(filteredMatches.length);
  }
}

function renderMatches() {
  const competitions = [...new Set(
    matches.map((match) => match.competition.split(" · ")[0]),
  )].sort((a, b) => b.localeCompare(a));
  const players = availablePlayers();
  const loadedCount = matches.filter((match) => match.loaded).length;
  const filteredCount = matchesForCurrentFilters().length;
  const statusNote = matchesLoading
    ? `<p class="data-source-note" role="status">Loading FC Barcelona match data from StatsBomb Open Data…</p>`
    : matchesError
      ? `<div class="data-source-note" role="status"><p>${escapeHTML(matchesError)}</p><button class="text-button" type="button" data-action="refresh-matches">Retry match list</button></div>`
      : `<p class="data-source-note">FC Barcelona La Liga &amp; UEFA Champions League telemetry powered by StatsBomb Open Data.</p>`;
  root.innerHTML = `
    <section class="matches-page">
      <header class="match-centre-hero">
        <div class="page-heading">
          <div>
            <p class="eyebrow">FC Barcelona</p>
            <h1>Blaugrana Match Centre</h1>
            <p>Choose an FC Barcelona fixture to inspect match telemetry, player contributions, and AI tactical coaching plans.</p>
          </div>
        </div>
        <div class="centre-kpi-strip" aria-label="Fixture overview">
          <div class="centre-kpi"><span>Total fixtures</span><strong>${matches.length}</strong></div>
          <div class="centre-kpi"><span>Cached offline</span><strong>${loadedCount}</strong></div>
          <div class="centre-kpi"><span>Competitions</span><strong>${competitions.length}</strong></div>
          <div class="centre-kpi"><span>Showing</span><strong id="kpi-showing">${filteredCount}</strong></div>
        </div>
      </header>
      <div class="matches-layout">
        <aside class="match-sidebar surface-card" aria-label="Match filters">
          <section>
            <h2>Competitions</h2>
            <div class="sidebar-filter-list">
              <button class="sidebar-filter ${selectedCompetition === "all" ? "is-selected" : ""}" type="button" data-action="filter-competition" data-competition="all">All competitions</button>
              ${competitions.map((competition) => `
                <button class="sidebar-filter ${selectedCompetition === competition ? "is-selected" : ""}" type="button" data-action="filter-competition" data-competition="${escapeHTML(competition)}">${escapeHTML(competition)}</button>
              `).join("")}
            </div>
          </section>
          <section>
            <h2>Players</h2>
            <label class="player-search-label" for="player-search">Find a Barça player</label>
            <input id="player-search" class="player-search" type="search" value="${escapeHTML(selectedPlayer)}" placeholder="e.g. Messi, Pedri, Busquets">
            ${rostersLoading ? `<p class="sidebar-note">Loading player lists…</p>` : ""}
            ${rosterErrorCount ? `<p class="sidebar-note">${rosterErrorCount} player list${rosterErrorCount === 1 ? "" : "s"} could not be loaded.</p>` : ""}
            ${players.length
              ? `<div class="sidebar-filter-list player-filter-list">
                  <button class="sidebar-filter ${selectedPlayer ? "" : "is-selected"}" type="button" data-action="filter-player" data-player="">All players</button>
                  ${players.map((player) => `
                    <button class="sidebar-filter ${selectedPlayer === player ? "is-selected" : ""}" type="button" data-action="filter-player" data-player="${escapeHTML(player)}">${escapeHTML(player)}</button>
                  `).join("")}
                </div>`
              : rostersLoading
                ? ""
                : `<p class="sidebar-note">Player names are not available for these fixtures yet.</p>`}
          </section>
        </aside>
        <div class="match-list-column">
          <div class="match-list-heading">
            <h2>Barça fixtures</h2>
            <span id="match-count" class="loaded-pill">${matches.length} Barcelona matches</span>
          </div>
          ${statusNote}
          <div id="match-list" class="match-grid"></div>
        </div>
      </div>
    </section>
  `;
  renderMatchList();
  attachFlagFallbacks();
}

function attachFlagFallbacks() {
  for (const image of root.querySelectorAll(".team-mark img")) {
    image.addEventListener("error", () => {
      image.hidden = true;
      const initials = image.parentElement.querySelector(".team-initials");
      if (initials) {
        initials.hidden = false;
      }
    }, { once: true });
  }
}

function playerPhotoKey(name) {
  return String(name || "")
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9]/g, "");
}

function playerInitials(name) {
  return String(name || "")
    .trim()
    .split(/\s+/)
    .filter(Boolean)
    .slice(0, 2)
    .map((part) => part[0])
    .join("")
    .toUpperCase();
}

function playerPhotoMarkup(name) {
  const key = playerPhotoKey(name);
  return `
    <span class="player-avatar">
      <span class="player-avatar-fallback" aria-hidden="true">${escapeHTML(playerInitials(name))}</span>
      <a class="player-avatar-link" data-player-photo-key="${escapeHTML(key)}" hidden>
        <img src="" alt="" loading="lazy" decoding="async">
      </a>
    </span>
  `;
}

async function findPlayerPhoto(name) {
  const key = playerPhotoKey(name);
  if (!key) {
    return null;
  }
  if (!playerPhotoCache) {
    playerPhotoCache = storedJSON(playerPhotoStorageKey) || {};
  }
  if (Object.prototype.hasOwnProperty.call(playerPhotoCache, key)) {
    return playerPhotoCache[key];
  }
  if (playerPhotoRequests.has(key)) {
    return playerPhotoRequests.get(key);
  }

  const request = (async () => {
    const controller = new AbortController();
    const timeoutId = window.setTimeout(() => controller.abort(), 12000);
    try {
      const endpoint = new URL("https://commons.wikimedia.org/w/api.php");
      endpoint.search = new URLSearchParams({
        action: "query",
        generator: "search",
        gsrsearch: `"${name}" filetype:bitmap`,
        gsrnamespace: "6",
        gsrlimit: "5",
        prop: "imageinfo",
        iiprop: "url|extmetadata",
        iiurlwidth: "250",
        format: "json",
        origin: "*",
      });
      const response = await fetch(endpoint, { signal: controller.signal });
      if (!response.ok) {
        throw new Error(`Wikimedia Commons returned HTTP ${response.status}.`);
      }
      const data = await response.json();
      const pages = Object.values(data.query?.pages || {})
        .sort((a, b) => a.index - b.index);
      const page = pages.find((candidate) => {
        const info = candidate.imageinfo?.[0];
        const metadata = info?.extmetadata || {};
        const title = playerPhotoKey(candidate.title.replace(/^File:/i, ""));
        const categories = playerPhotoKey(metadata.Categories?.value || "");
        const description = playerPhotoKey(
          new DOMParser().parseFromString(
            metadata.ImageDescription?.value || "",
            "text/html",
          ).body.textContent || "",
        );
        return title.includes(key) || categories.includes(key) ||
          description.includes(key);
      });
      const info = page?.imageinfo?.[0];
      const thumbnailUrl = info?.thumburl;
      const sourceUrl = info?.descriptionurl;
      if (!thumbnailUrl || !sourceUrl) {
        playerPhotoCache[key] = null;
        saveJSON(playerPhotoStorageKey, playerPhotoCache);
        return null;
      }
      const thumbnail = new URL(thumbnailUrl);
      const source = new URL(sourceUrl);
      if (
        thumbnail.protocol !== "https:" ||
        !["upload.wikimedia.org", "thumb.wikimedia.org"].includes(thumbnail.hostname) ||
        source.origin !== "https://commons.wikimedia.org"
      ) {
        playerPhotoCache[key] = null;
        saveJSON(playerPhotoStorageKey, playerPhotoCache);
        return null;
      }
      const artist = new DOMParser().parseFromString(
        info.extmetadata?.Artist?.value || "Wikimedia Commons contributor",
        "text/html",
      ).body.textContent?.trim() || "Wikimedia Commons contributor";
      const photo = {
        thumbnailUrl,
        sourceUrl,
        artist,
        license: info.extmetadata?.LicenseShortName?.value || "Commons license",
      };
      playerPhotoCache[key] = photo;
      saveJSON(playerPhotoStorageKey, playerPhotoCache);
      return photo;
    } finally {
      window.clearTimeout(timeoutId);
    }
  })();
  playerPhotoRequests.set(key, request);
  try {
    return await request;
  } catch (error) {
    console.warn(`Player photo could not be loaded for ${name}:`, error);
    return null;
  } finally {
    playerPhotoRequests.delete(key);
  }
}

async function loadPlayerPhotos(match) {
  const playerNames = [...new Set(
    Object.values(match.players || {})
      .flat()
      .map((player) => player.name)
      .filter(Boolean),
  )];
  for (let index = 0; index < playerNames.length; index += 4) {
    await Promise.all(playerNames.slice(index, index + 4).map(async (name) => {
      const key = playerPhotoKey(name);
      const photo = await findPlayerPhoto(name);
      if (!photo) {
        return;
      }
      const links = [...root.querySelectorAll(".player-avatar-link")]
        .filter((link) => link.dataset.playerPhotoKey === key);
      for (const link of links) {
        const image = link.querySelector("img");
        const fallback = link.parentElement.querySelector(".player-avatar-fallback");
        link.href = photo.sourceUrl;
        link.target = "_blank";
        link.rel = "noopener noreferrer";
        link.title = `Photo by ${photo.artist} · ${photo.license} · Wikimedia Commons`;
        link.setAttribute(
          "aria-label",
          `View ${name}'s photo by ${photo.artist}, licensed ${photo.license}, on Wikimedia Commons`,
        );
        image.addEventListener("load", () => {
          link.hidden = false;
          fallback.hidden = true;
        }, { once: true });
        image.addEventListener("error", () => {
          link.hidden = true;
        }, { once: true });
        link.hidden = false;
        image.src = photo.thumbnailUrl;
      }
    }));
  }
}

function playerTeamMarkup(teamName, players = []) {
  const maxPasses = Math.max(1, ...players.map((player) => Number(player.passes) || 0));
  const maxShots = Math.max(1, ...players.map((player) => Number(player.shots) || 0));
  const rows = players.length
    ? players.map((player) => {
        const goals = Number(player.goals) || 0;
        const shots = Number(player.shots) || 0;
        const passes = Number(player.passes) || 0;
        const shotPct = Math.round((shots / maxShots) * 100);
        const passPct = Math.round((passes / maxPasses) * 100);
        const playerName = player.name || "—";
        return `
          <tr>
            <td>
              <span class="player-identity">
                ${playerPhotoMarkup(playerName)}
                <span>${escapeHTML(playerName)}</span>
              </span>
            </td>
            <td>${goals > 0 ? `<span class="goal-badge">${goals}</span>` : (player.goals ?? "—")}</td>
            <td>
              <div class="stat-bar-cell">
                <span>${player.shots ?? "—"}</span>
                ${shots > 0 ? `<span class="stat-mini-track" aria-hidden="true"><span class="stat-mini-fill" style="width:${shotPct}%"></span></span>` : ""}
              </div>
            </td>
            <td>
              <div class="stat-bar-cell">
                <span>${player.passes ?? "—"}</span>
                ${passes > 0 ? `<span class="stat-mini-track" aria-hidden="true"><span class="stat-mini-fill" style="width:${passPct}%"></span></span>` : ""}
              </div>
            </td>
          </tr>
        `;
      }).join("")
    : `<tr><td>—</td><td>—</td><td>—</td><td>—</td></tr>`;

  return `
    <article class="player-team surface-card">
      <div class="player-team-head">
        <h3>${escapeHTML(teamName)}</h3>
        <span class="player-count-pill">${players.length ? `${players.length} players` : "No data"}</span>
      </div>
      ${players.length ? "" : `<div class="player-empty"><p>Player data not loaded</p></div>`}
      <div class="player-table-wrap">
        <table class="player-table">
          <thead><tr><th>Player</th><th>Goals</th><th>Shots</th><th>Passes</th></tr></thead>
          <tbody>${rows}</tbody>
        </table>
      </div>
    </article>
  `;
}

function chartCardMarkup(id, title, label, explanation, badge = "Telemetry", featured = false) {
  return `
    <article class="chart-card surface-card${featured ? " chart-card-featured" : ""}">
      <div class="chart-card-head">
        <h3>${escapeHTML(title)}</h3>
        <span class="chart-tag">${escapeHTML(badge)}</span>
      </div>
      <div class="chart-container">
        <canvas id="${id}" role="img" aria-label="${escapeHTML(label)}"></canvas>
      </div>
      <p class="chart-explanation">${escapeHTML(explanation)}</p>
    </article>
  `;
}

function matchTabMarkup(match) {
  const tabs = [
    ["overview", "Match"],
    ["players", "Players"],
    ["cloud-news", "Analysis"],
  ];
  return `
    <nav class="match-navigation" aria-label="Match sections">
      <button class="button button-quiet button-small detail-back" type="button" data-action="back-matches">← Matches</button>
      <div class="match-tabs" role="tablist" aria-label="Match sections">
        ${tabs.map(([tab, label]) => `
          <button class="match-tab${selectedMatchTab === tab ? " is-active" : ""}"
            type="button" role="tab" aria-selected="${selectedMatchTab === tab}"
            data-action="match-tab" data-tab="${tab}">${label}</button>
        `).join("")}
      </div>
      ${match?.loaded
        ? `<button class="button button-quiet button-small" type="button" data-action="download-pdf">Download PDF</button>`
        : ""}
    </nav>
  `;
}

function matchChartGridMarkup(match, analysis = null) {
  const explanations = analysis?.chartExplanations || {};
  const explanationFor = (metric) => explanations[metric] || statExplanation(match, metric);
  const home = match.stats[match.homeTeam.name];
  const away = match.stats[match.awayTeam.name];
  const radarNote = `Multi-axis tactical profile comparing goals, xG, total shots, shots on target, pass accuracy, and possession between ${match.homeTeam.name} and ${match.awayTeam.name}.`;
  const efficiencyNote = `Attacking conversion breakdown: ${match.homeTeam.name} scored ${home.goals} from ${home.shots} shots (${home.shotsOnTarget ?? 0} on target); ${match.awayTeam.name} scored ${away.goals} from ${away.shots} shots (${away.shotsOnTarget ?? 0} on target).`;

  return `
    <div class="chart-grid">
      ${chartCardMarkup("chart-radar", "Tactical DNA profile", "Multi-axis tactical comparison radar", radarNote, "6-Axis Radar", true)}
      ${chartCardMarkup("chart-xg", "Expected goals (xG)", "Expected goals for both teams", explanationFor("expectedGoals"), "Chance Quality")}
      ${chartCardMarkup("chart-shots", "Shots", "Shots for both teams", explanationFor("shots"), "Shot Volume")}
      ${chartCardMarkup("chart-passes", "Passes attempted", "Passes attempted by both teams", explanationFor("passesAttempted"), "Ball Progression")}
      ${chartCardMarkup("chart-accuracy", "Pass accuracy", "Pass accuracy for both teams", explanationFor("passAccuracyPercent"), "Precision")}
      ${chartCardMarkup(
        "chart-possession",
        match.possessionEstimated ? "Possession estimate" : "Possession",
        match.possessionEstimated
          ? "Estimated share of possession for each team"
          : "Possession share for each team",
        explanationFor("possessionPercent"),
        "Ball Control",
      )}
      ${chartCardMarkup("chart-efficiency", "Attacking conversion", "Shots, shots on target, and goals comparison", efficiencyNote, "Finishing")}
    </div>
  `;
}

function headToHeadMarkup(match) {
  const homeName = match.homeTeam.name;
  const awayName = match.awayTeam.name;
  const home = match.stats[homeName];
  const away = match.stats[awayName];
  const rows = [
    ["Expected goals (xG)", home.expectedGoals, away.expectedGoals, (v) => v.toFixed(2)],
    ["Total shots", home.shots, away.shots, (v) => String(v)],
    ["Shots on target", home.shotsOnTarget ?? 0, away.shotsOnTarget ?? 0, (v) => String(v)],
    ["Passes attempted", home.passesAttempted, away.passesAttempted, (v) => String(v)],
    ["Pass accuracy", home.passAccuracyPercent, away.passAccuracyPercent, (v) => `${v.toFixed(1)}%`],
    [match.possessionEstimated ? "Possession (est.)" : "Possession", home.possessionPercent, away.possessionPercent, (v) => `${v.toFixed(1)}%`],
  ];

  return `
    <article class="h2h-panel surface-card" aria-label="Head-to-head comparison">
      <div class="h2h-header">
        <span class="h2h-team-pill"><span class="h2h-dot is-home"></span>${escapeHTML(homeName)}</span>
        <span class="chart-tag">Head-to-Head</span>
        <span class="h2h-team-pill">${escapeHTML(awayName)}<span class="h2h-dot is-away"></span></span>
      </div>
      <div class="h2h-rows">
        ${rows.map(([label, hv, av, fmt]) => {
          const total = (Number(hv) || 0) + (Number(av) || 0);
          const homePct = total > 0 ? Math.max(4, Math.min(96, (Number(hv) / total) * 100)) : 50;
          const awayPct = 100 - homePct;
          return `
            <div class="h2h-row">
              <div class="h2h-row-labels">
                <span class="h2h-val">${fmt(Number(hv) || 0)}</span>
                <span class="h2h-metric">${label}</span>
                <span class="h2h-val is-away">${fmt(Number(av) || 0)}</span>
              </div>
              <div class="h2h-bar-track" aria-hidden="true">
                <div class="h2h-bar-home" style="width:${homePct.toFixed(1)}%"></div>
                <div class="h2h-bar-away" style="width:${awayPct.toFixed(1)}%"></div>
              </div>
            </div>
          `;
        }).join("")}
      </div>
    </article>
  `;
}

function hasCloudDisplayValue(value) {
  if (value === null || value === undefined || value === 0) {
    return false;
  }
  const text = String(value).trim();
  if (!text || text === "-") {
    return false;
  }
  const numeric = Number(text);
  return text !== "0" && (!Number.isFinite(numeric) || numeric !== 0);
}

function cloudDisplayText(value) {
  if (!hasCloudDisplayValue(value)) {
    return "";
  }
  const text = String(value)
    .replace(/[{}\[\]"'“”‘’`‐‑‒–—−-]/g, " ")
    .replace(/\s+/g, " ")
    .trim();
  return text ? escapeHTML(text) : "";
}

function cloudTeamStatsSummary(match) {
  const facts = [match.homeTeam.name, match.awayTeam.name].map((teamName) => {
    const stats = match.stats[teamName] || {};
    const details = [];
    if (hasCloudDisplayValue(stats.shots)) {
      details.push(`${stats.shots} shots`);
    }
    if (hasCloudDisplayValue(stats.expectedGoals)) {
      details.push(`${Number(stats.expectedGoals).toFixed(2)} xG`);
    }
    if (hasCloudDisplayValue(stats.passesAttempted)) {
      details.push(`${stats.passesAttempted} passes`);
    }
    return details.length ? `${teamName} recorded ${details.join(" and ")}` : "";
  }).filter(Boolean);

  return facts.length
    ? `${facts.join("; ")}.`
    : "Team statistics are available for this fixture.";
}

function cloudStatChip(label, value) {
  const numeric = typeof value === "number"
    ? value
    : typeof value === "string" && value.trim() !== "" && value.trim() !== "-"
      ? Number(value)
      : Number.NaN;
  if (!Number.isFinite(numeric)) {
    return "";
  }
  return `<span class="coach-stat-chip"><span>${label}</span><strong>${numeric}</strong></span>`;
}

function cloudPlanCard(title, kind, content) {
  return content?.trim()
    ? `<article class="coach-plan-card" data-kind="${kind}"><h3>${title}</h3>${content}</article>`
    : "";
}

function pitchZoneSvg(zoneText = "") {
  const lower = String(zoneText).toLowerCase();
  const isLeft = /left|flank.*left|wing.*left/.test(lower);
  const isRight = /right|flank.*right|wing.*right/.test(lower);
  const isTransition = /transition|counter|break|space|behind|deep/.test(lower);
  const isBox = /box|area|central|middle|penalty|half/.test(lower);

  const zoneRect = isLeft
    ? `<rect x="175" y="18" width="120" height="58" rx="10" fill="rgba(16, 185, 129, 0.28)" stroke="#34d399" stroke-width="2" stroke-dasharray="5 4"/>`
    : isRight
      ? `<rect x="175" y="124" width="120" height="58" rx="10" fill="rgba(16, 185, 129, 0.28)" stroke="#34d399" stroke-width="2" stroke-dasharray="5 4"/>`
      : isTransition
        ? `<path d="M95 100 L265 48 M95 100 L272 100 M95 100 L265 152" stroke="#34d399" stroke-width="3" stroke-linecap="round" stroke-dasharray="6 5"/><circle cx="268" cy="100" r="24" fill="rgba(16, 185, 129, 0.24)" stroke="#34d399" stroke-width="2"/>`
        : `<rect x="210" y="54" width="84" height="92" rx="12" fill="rgba(16, 185, 129, 0.28)" stroke="#34d399" stroke-width="2" stroke-dasharray="5 4"/>`;

  const arrowPath = isLeft
    ? "M88 76 Q145 45 225 46"
    : isRight
      ? "M88 124 Q145 155 225 154"
      : isBox
        ? "M90 100 L236 100"
        : "M82 100 Q150 76 244 98";

  return `
    <svg class="tactical-pitch-svg" viewBox="0 0 320 200" aria-hidden="true" focusable="false">
      <defs>
        <linearGradient id="pitchGlow" x1="0%" y1="0%" x2="100%" y2="100%">
          <stop offset="0%" stop-color="rgba(16, 185, 129, 0.14)"/>
          <stop offset="100%" stop-color="rgba(59, 130, 246, 0.14)"/>
        </linearGradient>
        <marker id="attackArrow" markerWidth="8" markerHeight="8" refX="6" refY="4" orient="auto">
          <path d="M0,1 L7,4 L0,7 Z" fill="#34d399"/>
        </marker>
      </defs>
      <rect x="8" y="8" width="304" height="184" rx="14" fill="url(#pitchGlow)" stroke="rgba(148, 163, 184, 0.28)" stroke-width="1.5"/>
      <line x1="160" y1="8" x2="160" y2="192" stroke="rgba(148, 163, 184, 0.24)" stroke-width="1.5"/>
      <circle cx="160" cy="100" r="28" fill="none" stroke="rgba(148, 163, 184, 0.24)" stroke-width="1.5"/>
      <circle cx="160" cy="100" r="3" fill="rgba(148, 163, 184, 0.45)"/>
      <rect x="8" y="48" width="42" height="104" fill="none" stroke="rgba(148, 163, 184, 0.24)" stroke-width="1.5"/>
      <rect x="270" y="48" width="42" height="104" fill="none" stroke="rgba(148, 163, 184, 0.24)" stroke-width="1.5"/>
      <rect x="292" y="74" width="20" height="52" fill="none" stroke="rgba(148, 163, 184, 0.24)" stroke-width="1.5"/>
      ${zoneRect}
      <path d="${arrowPath}" fill="none" stroke="#34d399" stroke-width="3" stroke-linecap="round" marker-end="url(#attackArrow)"/>
      <circle cx="88" cy="100" r="6" fill="#60a5fa" stroke="#fff" stroke-width="2"/>
    </svg>
  `;
}

function cloudActionPlanMarkup(plan, match) {
  const players = (Array.isArray(plan.keyPlayers) ? plan.keyPlayers : [])
    .filter((player) => hasCloudDisplayValue(player.name));
  const keyPlayersContent = players.length
    ? `<div class="coach-key-player-list">${players.map((player, idx) => `
        <article class="coach-key-player-tile">
          <div class="coach-player-rank">#${idx + 1}</div>
          <div class="coach-player-copy">
            <strong>${cloudDisplayText(player.name)}</strong>
            ${hasCloudDisplayValue(player.team) ? `<span class="coach-player-team">${cloudDisplayText(player.team)}</span>` : ""}
            ${hasCloudDisplayValue(player.reason) ? `<p>${cloudDisplayText(player.reason)}</p>` : ""}
          </div>
          <div class="coach-stat-chips">
            ${cloudStatChip("Goals", player.goals)}
            ${cloudStatChip("Shots", player.shots)}
            ${cloudStatChip("Passes", player.passes)}
          </div>
        </article>
      `).join("")}</div>`
    : "";

  const playerToWatch = plan.playerToWatch || {};
  const watchDecision = playerToWatch.action === "replace" ? "replace" : "keep";
  const playerToWatchContent = hasCloudDisplayValue(playerToWatch.name)
    ? `
      <div class="watch-spotlight-body">
        <div class="watch-spotlight-top">
          <div>
            <p class="coach-player-feature">${cloudDisplayText(playerToWatch.name)}</p>
            ${hasCloudDisplayValue(playerToWatch.team) ? `<p class="coach-player-team">${cloudDisplayText(playerToWatch.team)}</p>` : ""}
          </div>
          <span class="coach-decision-badge coach-decision-badge-xl" data-decision="${watchDecision}">
            ${watchDecision === "replace" ? "Replace" : "Keep"}
          </span>
        </div>
        ${hasCloudDisplayValue(playerToWatch.reason) ? `<p class="watch-spotlight-reason">${cloudDisplayText(playerToWatch.reason)}</p>` : ""}
      </div>
    `
    : "";

  const moments = (Array.isArray(plan.keyMoments) ? plan.keyMoments : [])
    .filter((moment) => hasCloudDisplayValue(moment.event) || hasCloudDisplayValue(moment.whyItMattered));
  const momentsContent = moments.length
    ? `<ol class="coach-timeline coach-timeline-pro">${moments.map((moment) => {
        const isGoal = String(moment.event || "").toLowerCase().includes("goal");
        return `
          <li>
            ${hasCloudDisplayValue(moment.minute) ? `<strong class="coach-timeline-minute">${cloudDisplayText(moment.minute)}′</strong>` : ""}
            <div class="coach-timeline-body">
              <div class="coach-timeline-head">
                <span class="moment-type-pill ${isGoal ? "is-goal" : ""}">${isGoal ? "Goal" : "Key Shot"}</span>
                ${hasCloudDisplayValue(moment.event) ? `<span class="coach-timeline-event">${cloudDisplayText(moment.event)}</span>` : ""}
              </div>
              ${hasCloudDisplayValue(moment.whyItMattered) ? `<span class="coach-timeline-reason">${cloudDisplayText(moment.whyItMattered)}</span>` : ""}
            </div>
          </li>
        `;
      }).join("")}</ol>`
    : "";

  const whereToAttack = plan.whereToAttack || {};
  const whereContent = hasCloudDisplayValue(whereToAttack.zone)
    ? `
      <div class="attack-zone-layout">
        <div class="attack-zone-copy">
          <p class="coach-zone-name">${cloudDisplayText(whereToAttack.zone)}</p>
          ${hasCloudDisplayValue(whereToAttack.reason) ? `<p class="attack-zone-reason">${cloudDisplayText(whereToAttack.reason)}</p>` : ""}
          ${hasCloudDisplayValue(whereToAttack.evidence) ? `<p class="coach-evidence-pill">${cloudDisplayText(whereToAttack.evidence)}</p>` : ""}
        </div>
        <div class="attack-zone-visual">
          ${pitchZoneSvg(whereToAttack.zone)}
        </div>
      </div>
    `
    : "";

  const training = (Array.isArray(plan.trainingPlan) ? plan.trainingPlan : [])
    .filter((exercise) => hasCloudDisplayValue(exercise.exercise));
  const trainingContent = training.length
    ? `<ul class="coach-training-grid">${training.map((exercise) => `
        <li class="coach-training-item">
          <div class="coach-training-top">
            <strong>${cloudDisplayText(exercise.exercise)}</strong>
            ${hasCloudDisplayValue(exercise.durationMinutes) ? `<span class="coach-duration-badge">${cloudDisplayText(exercise.durationMinutes)} min</span>` : ""}
          </div>
          ${hasCloudDisplayValue(exercise.linkedToWeakness) ? `<span class="coach-weakness">${cloudDisplayText(exercise.linkedToWeakness)}</span>` : ""}
        </li>
      `).join("")}</ul>`
    : "";

  const changes = plan.nextMatchChanges || {};
  const changeBlock = (label, change, reason, icon) => {
    if (!hasCloudDisplayValue(change) && !hasCloudDisplayValue(reason)) {
      return "";
    }
    return `
      <div class="next-match-block">
        <span class="next-match-label">${icon} ${label}</span>
        ${hasCloudDisplayValue(change) ? `<strong class="next-match-title">${cloudDisplayText(change)}</strong>` : ""}
        ${hasCloudDisplayValue(reason) ? `<p>${cloudDisplayText(reason)}</p>` : ""}
      </div>
    `;
  };
  const changesContent = `
    <div class="next-match-grid">
      ${changeBlock("Formation Shift", changes.formationChange, changes.formationReason, "◆")}
      ${changeBlock("Substitution Plan", changes.substitution, changes.substitutionReason, "⇄")}
    </div>
  `;

  return `
    <div class="cloud-bento-grid">
      ${cloudPlanCard("Target Attack Zone", "attack", whereContent)}
      ${cloudPlanCard("Player to Watch", "watch", playerToWatchContent)}
      ${cloudPlanCard("Difference Makers", "players", keyPlayersContent)}
      ${cloudPlanCard("Match Turning Points", "moments", momentsContent)}
      ${cloudPlanCard("Training Blueprint", "training", trainingContent)}
      ${cloudPlanCard("Next-Match Blueprint", "changes", changesContent)}
    </div>
  `;
}

function cloudWarRoomBannerMarkup(analysis, match) {
  const homeName = match.homeTeam.name;
  const awayName = match.awayTeam.name;
  const home = match.stats[homeName];
  const away = match.stats[awayName];
  const homeXgDiff = (home.goals - home.expectedGoals).toFixed(2);
  const awayXgDiff = (away.goals - away.expectedGoals).toFixed(2);
  const homeConv = home.shots > 0 ? Math.round((home.goals / home.shots) * 100) : 0;
  const awayConv = away.shots > 0 ? Math.round((away.goals / away.shots) * 100) : 0;
  const plan = analysis?.coachActionPlan || {};
  const focusHeadline = hasCloudDisplayValue(plan.whereToAttack?.zone)
    ? `Attack Focus: ${cloudDisplayText(plan.whereToAttack.zone)}`
    : `${escapeHTML(homeName)} vs ${escapeHTML(awayName)} — Tactical War Room`;

  return `
    <div class="cloud-command-banner">
      <div class="cloud-command-copy">
        <span class="chart-tag">Kotch Cloud War Room</span>
        <h4>${focusHeadline}</h4>
        <p>${escapeHTML(homeName)} vs ${escapeHTML(awayName)} · ${escapeHTML(match.competition)}</p>
      </div>
      <div class="cloud-command-metrics">
        <div class="command-metric-box">
          <span>${escapeHTML(homeName)} Finishing vs xG</span>
          <strong>${Number(homeXgDiff) >= 0 ? `+${homeXgDiff}` : homeXgDiff}</strong>
        </div>
        <div class="command-metric-box">
          <span>${escapeHTML(awayName)} Finishing vs xG</span>
          <strong>${Number(awayXgDiff) >= 0 ? `+${awayXgDiff}` : awayXgDiff}</strong>
        </div>
        <div class="command-metric-box">
          <span>Shot Conversion</span>
          <strong>${homeConv}% · ${awayConv}%</strong>
        </div>
      </div>
    </div>
  `;
}

function localTopLeadersMarkup(match) {
  if (!match?.players) {
    return "";
  }
  const teamLeaders = [match.homeTeam.name, match.awayTeam.name].flatMap((teamName) => {
    const squad = match.players[teamName] || [];
    if (!squad.length) {
      return [];
    }
    const topShooter = [...squad].sort(
      (a, b) => (b.goals * 10 + b.shots) - (a.goals * 10 + a.shots),
    )[0];
    const topPasser = [...squad].sort((a, b) => (b.passes || 0) - (a.passes || 0))[0];
    return [{ teamName, topShooter, topPasser }];
  });

  if (!teamLeaders.length) {
    return "";
  }

  return `
    <article class="pulse-card pulse-card-leaders">
      <div class="pulse-card-head">
        <span class="pulse-badge is-leaders">On-Pitch Leaders</span>
      </div>
      <div class="pulse-leaders-grid">
        ${teamLeaders.map(({ teamName, topShooter, topPasser }) => `
          <div class="pulse-leader-team">
            <span class="pulse-leader-team-name">${escapeHTML(teamName)}</span>
            ${topShooter ? `
              <div class="pulse-leader-row">
                <span>Attack threat</span>
                <strong>${escapeHTML(topShooter.name)} (${topShooter.goals}G · ${topShooter.shots}S)</strong>
              </div>
            ` : ""}
            ${topPasser ? `
              <div class="pulse-leader-row">
                <span>Pass engine</span>
                <strong>${escapeHTML(topPasser.name)} (${topPasser.passes} passes)</strong>
              </div>
            ` : ""}
          </div>
        `).join("")}
      </div>
    </article>
  `;
}

function analysisSummaryMarkup(summary, match) {
  const narrative = analysisDisplayValue(summary.matchNarrative);
  const strengths = normalizeTextList(summary.strengths, 3);
  const weaknesses = normalizeTextList(summary.weaknesses, 2);
  const observation = analysisDisplayValue(summary.keyObservation);
  const advice = analysisDisplayValue(summary.tacticalAdvice);

  const homeName = match?.homeTeam?.name || "";
  const awayName = match?.awayTeam?.name || "";
  const home = match?.stats?.[homeName];
  const away = match?.stats?.[awayName];
  const telemetryStrip = home && away
    ? `
      <div class="pulse-telemetry-row">
        <div class="pulse-telemetry-pill">
          <span>xG / Shot</span>
          <strong>${home.shots ? (home.expectedGoals / home.shots).toFixed(2) : "—"} · ${away.shots ? (away.expectedGoals / away.shots).toFixed(2) : "—"}</strong>
        </div>
        <div class="pulse-telemetry-pill">
          <span>Shot Target %</span>
          <strong>${home.shots ? Math.round(((home.shotsOnTarget ?? 0) / home.shots) * 100) : 0}% · ${away.shots ? Math.round(((away.shotsOnTarget ?? 0) / away.shots) * 100) : 0}%</strong>
        </div>
        <div class="pulse-telemetry-pill">
          <span>Finishing Edge</span>
          <strong>${(home.goals - home.expectedGoals) >= 0 ? "+" : ""}${(home.goals - home.expectedGoals).toFixed(2)} · ${(away.goals - away.expectedGoals) >= 0 ? "+" : ""}${(away.goals - away.expectedGoals).toFixed(2)}</strong>
        </div>
      </div>
    `
    : "";

  return `
    <div class="pulse-bento-grid">
      ${(narrative || telemetryStrip) ? `
        <article class="pulse-card pulse-card-narrative">
          <div class="pulse-card-head">
            <span class="pulse-badge is-narrative">Tactical Storyline</span>
          </div>
          ${narrative ? `<p class="pulse-narrative-copy">${escapeHTML(narrative)}</p>` : ""}
          ${telemetryStrip}
        </article>
      ` : ""}
      ${strengths.length ? `
        <article class="pulse-card pulse-card-edge">
          <div class="pulse-card-head">
            <span class="pulse-badge is-edge">Edge &amp; Momentum</span>
          </div>
          <ul class="pulse-list">
            ${strengths.map((item) => `<li>${escapeHTML(item)}</li>`).join("")}
          </ul>
        </article>
      ` : ""}
      ${weaknesses.length ? `
        <article class="pulse-card pulse-card-gap">
          <div class="pulse-card-head">
            <span class="pulse-badge is-gap">Exposed Gaps</span>
          </div>
          <ul class="pulse-list">
            ${weaknesses.map((item) => `<li>${escapeHTML(item)}</li>`).join("")}
          </ul>
        </article>
      ` : ""}
      ${observation ? `
        <article class="pulse-card pulse-card-insight">
          <div class="pulse-card-head">
            <span class="pulse-badge is-insight">Key Match Insight</span>
          </div>
          <p class="pulse-insight-copy">${escapeHTML(observation)}</p>
        </article>
      ` : ""}
      ${advice ? `
        <article class="pulse-card pulse-card-directive">
          <div class="pulse-card-head">
            <span class="pulse-badge is-directive">Touchline Call</span>
          </div>
          <p class="pulse-directive-copy">${escapeHTML(advice)}</p>
        </article>
      ` : ""}
      ${localTopLeadersMarkup(match)}
    </div>
  `;
}

function cloudAnalysisMarkup(analysis, match) {
  return `
    <section class="analysis-full-plan" aria-label="Coach Action Plan">
      ${cloudWarRoomBannerMarkup(analysis, match)}
      ${cloudActionPlanMarkup(analysis.coachActionPlan, match)}
    </section>
  `;
}

function analysisStageMarkup(source, match) {
  const isLocal = source === "local";
  const result = analysisStages[source];
  const title = isLocal ? "Quick hybrid analysis" : "Full Cloud analysis";
  const isLocalCloudFallback = isLocal && result.inferenceSource === InferenceSource.IN_CLOUD;
  const badgeLabel = isLocal
    ? (isLocalCloudFallback ? "Cloud fallback" : "On your device")
    : "Cloud";
  const badgeSource = isLocal
    ? (isLocalCloudFallback ? "Cloud" : "On your device")
    : "Cloud";
  const hasResolvedSource = result.status === "success" && (
    isLocal
      ? [InferenceSource.ON_DEVICE, InferenceSource.IN_CLOUD].includes(result.inferenceSource)
      : result.inferenceSource === InferenceSource.IN_CLOUD
  );
  const action = isLocal ? "retry-analysis-local" : "run-analysis-cloud";
  const timer = result.status === "loading" && result.startedAt !== null
    ? (performance.now() - result.startedAt) / 1000
    : result.elapsedMs === null
      ? null
      : result.elapsedMs / 1000;
  let content = isLocal
    ? `<p class="analysis-stage-idle">Waiting for match data…</p>`
    : `
      <div class="analysis-stage-idle">
        <p>Run the full Cloud tactical war-room plan independently of the quick hybrid summary.</p>
        <button class="button button-secondary button-small" type="button" data-action="run-analysis-cloud">
          Get full analysis
        </button>
      </div>
    `;

  if (result.status === "loading") {
    const loadingText = isLocal
      ? (result.loadingNote || "Writing a quick analysis on your device…")
      : "Preparing the full analysis in Cloud…";
    content = `
      <div class="analysis-stage-loading" role="status">
        <span class="spinner" aria-hidden="true"></span>
        <p>${escapeHTML(loadingText)}</p>
      </div>
    `;
  } else if (result.status === "error") {
    const localUnavailable = isLocal &&
      ["LOCAL_MODEL_UNAVAILABLE", "MODEL_UNAVAILABLE"].includes(result.errorCode);
    content = `
      <div class="analysis-stage-error" role="alert">
        <p>${escapeHTML(result.errorMessage)}</p>
        ${localUnavailable
          ? `<p class="analysis-stage-error-note">On-device inference is unavailable and offline/cloud fallback could not run. Connect online or enable Chrome Gemini Nano, then retry.</p>`
          : ""}
        <button class="button button-secondary button-small" type="button" data-action="${action}">Retry</button>
      </div>
    `;
  } else if (result.status === "success") {
    const fallbackBanner = isLocal && result.fallbackUsed
      ? `<p class="hybrid-fallback-note">On-device analysis failed — this quick summary was automatically completed with Firebase AI Logic Cloud.</p>`
      : "";
    content = isLocal
      ? `${fallbackBanner}${analysisSummaryMarkup(result.analysis.localSummary, match)}`
      : cloudAnalysisMarkup(result.analysis, match);
  }

  return `
    <article class="analysis-stage" aria-labelledby="analysis-${source}-title">
      <header class="analysis-stage-header">
        <div>
          <h3 id="analysis-${source}-title">${title}</h3>
          ${hasResolvedSource
            ? `<span class="analysis-badge" data-source="${badgeSource}">${badgeLabel}</span>`
            : ""}
        </div>
        <span class="analysis-stage-timer" data-analysis-timer="${source}">
          ${timer === null ? "Not started" : `${timer.toFixed(1)} s`}
        </span>
      </header>
      <div class="analysis-stage-content">${content}</div>
    </article>
  `;
}

function analysisPipelineMarkup(match) {
  return `
    <section class="analysis-pipeline" aria-label="Sequential match analysis">
      <div class="analysis-pipeline-stages">
        ${analysisStageMarkup("local", match)}
        ${analysisStageMarkup("cloud", match)}
      </div>
    </section>
  `;
}

function renderMatchDetail() {
  const match = matches.find((item) => item.id === selectedMatchId);
  if (!match) {
    currentPage = "matches";
    renderMatches();
    return;
  }

  if (!match.loaded) {
    root.innerHTML = `
      <section class="detail-page">
        ${matchTabMarkup(match)}
        <div class="stats-empty surface-card">
          ${match.loading ? `<span class="spinner spinner-large" aria-hidden="true"></span>` : ""}
          <h2>${match.loadError ? "Stats not loaded" : "Loading match data…"}</h2>
          <p>${match.loadError
            ? `${escapeHTML(match.loadError)} Player and team stats were not saved for this match yet.`
            : `${teamLineMarkup(match.homeTeam)} ${escapeHTML(match.score)} ${teamLineMarkup(match.awayTeam)} · ${escapeHTML(match.date)}`}</p>
          ${match.loadError
            ? `<button class="button button-secondary" type="button" data-action="retry-match">Try again</button>`
            : ""}
        </div>
      </section>
    `;
    return;
  }

  const [homeScore, awayScore] = match.score.split("–");
  const matchAnalysis = currentAnalysis;
  let pageContent = "";
  let shouldRenderCharts = false;

  if (selectedMatchTab === "players") {
    pageContent = `
      <section class="section-block" aria-labelledby="players-title">
        <div class="section-title-row">
          <div><h2 id="players-title">Players</h2><p>Goals, shots, and pass attempts recorded for this fixture.</p></div>
        </div>
        ${match.loading
          ? `<p class="data-source-note" role="status">Loading player statistics…</p>`
          : match.loadError
            ? `<p class="data-source-note" role="status">${escapeHTML(match.loadError)}</p>`
            : ""}
        <div class="player-grid">
          ${playerTeamMarkup(match.homeTeam.name, match.players?.[match.homeTeam.name] || [])}
          ${playerTeamMarkup(match.awayTeam.name, match.players?.[match.awayTeam.name] || [])}
        </div>
      </section>
    `;
  } else if (selectedMatchTab === "cloud-news") {
    shouldRenderCharts = true;
    pageContent = `
      <section class="section-block" aria-labelledby="match-analysis-title">
        <div class="section-title-row">
          <div><h2 id="match-analysis-title">Match analysis</h2><p>Match-specific advice and the statistics behind it.</p></div>
        </div>
        ${analysisPipelineMarkup(match)}
        <section class="news-charts" aria-labelledby="chart-report-title">
          <div class="section-title-row"><div><h3 id="chart-report-title">The numbers behind the plan</h3><p>Charts use the selected match data.</p></div></div>
          ${matchChartGridMarkup(match, matchAnalysis)}
        </section>
      </section>
    `;
  } else {
    shouldRenderCharts = true;
    const homeStats = match.stats[match.homeTeam.name];
    const awayStats = match.stats[match.awayTeam.name];
    pageContent = `
      <section class="section-block" aria-labelledby="match-stats-title">
        <div class="section-title-row">
          <div><h2 id="match-stats-title">Match stats</h2><p>${escapeHTML(match.homeTeam.name)} compared with ${escapeHTML(match.awayTeam.name)}.</p></div>
        </div>
        <div class="quick-stats-grid">
          <article class="quick-stat surface-card"><span>Expected goals</span><strong>${homeStats.expectedGoals.toFixed(2)} <i>–</i> ${awayStats.expectedGoals.toFixed(2)}</strong></article>
          <article class="quick-stat surface-card"><span>Shots</span><strong>${homeStats.shots} <i>–</i> ${awayStats.shots}</strong></article>
          <article class="quick-stat surface-card"><span>Passes attempted</span><strong>${homeStats.passesAttempted} <i>–</i> ${awayStats.passesAttempted}</strong></article>
          <article class="quick-stat surface-card"><span>Possession${match.possessionEstimated ? " estimate" : ""}</span><strong>${homeStats.possessionPercent}% <i>–</i> ${awayStats.possessionPercent}%</strong></article>
        </div>
        ${headToHeadMarkup(match)}
        ${matchChartGridMarkup(match, matchAnalysis)}
      </section>
    `;
  }

  root.innerHTML = `
    <section class="detail-page">
      ${matchTabMarkup(match)}
      <header class="detail-hero">
        <div class="detail-hero-top">
          <p class="detail-hero-meta">${escapeHTML(match.date)}</p>
          <span class="detail-competition-pill">${escapeHTML(match.competition)}</span>
        </div>
        <div class="detail-teams">
          ${teamLineMarkup(match.homeTeam)}
          <div class="detail-score"><span>${homeScore}</span><span>–</span><span>${awayScore}</span></div>
          ${teamLineMarkup(match.awayTeam)}
        </div>
        <p class="detail-competition">Full-Time Broadcast Telemetry · ${escapeHTML(match.source || "StatsBomb Open Data")}</p>
      </header>
      ${pageContent}
      <footer class="detail-footer">Stats: ${escapeHTML(match.source || "StatsBomb Open Data")}</footer>
    </section>
  `;

  attachFlagFallbacks();
  if (selectedMatchTab === "players") {
    void loadPlayerPhotos(match);
  }
  if (shouldRenderCharts) {
    renderCharts(match.stats, match);
  }
}

function statExplanation(match, metric) {
  const home = match.stats[match.homeTeam.name];
  const away = match.stats[match.awayTeam.name];
  const labels = {
    expectedGoals: "xG estimates the quality of chances created.",
    shots: "Shot volume shows how often each side attempted to score.",
    passesAttempted: "Pass volume indicates how often each side moved the ball by passing.",
    passAccuracyPercent: "Accuracy is completed passes divided by attempted passes.",
    possessionPercent: match.possessionEstimated
      ? "This estimate weights event time by the team in possession; it is not an official broadcast possession feed."
      : "Possession is the share of match time controlled by each team.",
  };
  const format = (value) => {
    if (typeof value !== "number") {
      return "—";
    }
    return metric === "expectedGoals"
      ? value.toFixed(2)
      : metric === "passAccuracyPercent" || metric === "possessionPercent"
        ? `${value.toFixed(1)}%`
        : String(value);
  };
  return `${labels[metric]} ${match.homeTeam.name}: ${format(home[metric])}; ${match.awayTeam.name}: ${format(away[metric])}.`;
}

const CHART_DPR = Math.max(window.devicePixelRatio || 1, 2.5);

const chartTooltipTheme = {
  backgroundColor: "rgba(7, 13, 27, 0.94)",
  borderColor: "rgba(96, 165, 250, 0.35)",
  borderWidth: 1,
  titleColor: "#f8fafc",
  bodyColor: "#cbd5e1",
  padding: 12,
  cornerRadius: 10,
  displayColors: true,
};

const barValueLabelsPlugin = {
  id: "barValueLabels",
  afterDatasetsDraw(chart, _args, pluginOptions) {
    const { ctx } = chart;
    const isPercent = Boolean(pluginOptions?.percent);
    const decimals = Number.isFinite(pluginOptions?.decimals) ? pluginOptions.decimals : 0;
    ctx.save();
    ctx.font = '700 12px "JetBrains Mono", monospace';
    ctx.textAlign = "center";
    ctx.textBaseline = "bottom";
    ctx.fillStyle = "#f8fafc";

    chart.data.datasets.forEach((dataset, datasetIndex) => {
      const meta = chart.getDatasetMeta(datasetIndex);
      if (meta.hidden) {
        return;
      }
      meta.data.forEach((element, index) => {
        const raw = Number(dataset.data[index]);
        if (!Number.isFinite(raw)) {
          return;
        }
        const label = isPercent
          ? `${raw.toFixed(1)}%`
          : decimals > 0
            ? raw.toFixed(decimals)
            : String(raw);
        ctx.fillText(label, element.x, element.y - 6);
      });
    });
    ctx.restore();
  },
};

const doughnutCenterPlugin = {
  id: "doughnutCenter",
  afterDraw(chart, _args, pluginOptions) {
    const meta = chart.getDatasetMeta(0);
    if (!meta?.data?.length) {
      return;
    }
    const { ctx } = chart;
    const { x, y } = meta.data[0];
    const values = chart.data.datasets[0].data || [];
    const primary = Number(values[0]) || 0;
    const secondary = Number(values[1]) || 0;
    ctx.save();
    ctx.textAlign = "center";
    ctx.textBaseline = "middle";
    ctx.fillStyle = "#94a3b8";
    ctx.font = '700 10px "Plus Jakarta Sans", sans-serif';
    ctx.fillText(pluginOptions?.title || "SHARE", x, y - 12);
    ctx.fillStyle = "#f8fafc";
    ctx.font = '700 16px "JetBrains Mono", monospace';
    ctx.fillText(`${primary}% · ${secondary}%`, x, y + 8);
    ctx.restore();
  },
};

function makeBarGradient(context, index) {
  const { chart } = context;
  const { ctx, chartArea } = chart;
  const [topColor, bottomColor] = teamColorPairs[index % teamColorPairs.length];
  if (!chartArea) {
    return topColor;
  }
  const gradient = ctx.createLinearGradient(0, chartArea.top, 0, chartArea.bottom);
  gradient.addColorStop(0, topColor);
  gradient.addColorStop(1, bottomColor);
  return gradient;
}

function chartData(values, teamNames) {
  return {
    labels: teamNames,
    datasets: [{
      data: values,
      backgroundColor: (context) => makeBarGradient(context, context.dataIndex),
      borderColor: teamColors,
      borderWidth: 1,
      borderRadius: 12,
      borderSkipped: false,
      maxBarThickness: 62,
    }],
  };
}

function renderBarChart(id, values, teamNames, percent = false, decimals = 0) {
  const canvas = document.querySelector(`#${id}`);
  if (!canvas) {
    return;
  }
  if (!window.Chart) {
    canvas.parentElement.innerHTML = `<p class="chart-fallback">Charts are unavailable. Match stats remain saved on this device.</p>`;
    return;
  }

  charts.push(new window.Chart(canvas, {
    type: "bar",
    data: chartData(values, teamNames),
    plugins: [barValueLabelsPlugin],
    options: {
      devicePixelRatio: CHART_DPR,
      responsive: true,
      maintainAspectRatio: false,
      layout: { padding: { top: 24, right: 8, left: 4, bottom: 2 } },
      plugins: {
        legend: { display: false },
        tooltip: {
          ...chartTooltipTheme,
          callbacks: {
            label: (context) => {
              const val = Number(context.raw) || 0;
              return percent
                ? `${context.label}: ${val.toFixed(1)}%`
                : `${context.label}: ${decimals > 0 ? val.toFixed(decimals) : val}`;
            },
          },
        },
        barValueLabels: { percent, decimals },
      },
      scales: {
        x: {
          grid: { display: false },
          border: { color: "rgba(148, 163, 184, 0.16)" },
          ticks: { color: "#e2e8f0", font: { family: "Plus Jakarta Sans", weight: 700, size: 12 } },
        },
        y: {
          beginAtZero: true,
          suggestedMax: percent ? 100 : undefined,
          grid: { color: "rgba(148, 163, 184, 0.1)" },
          border: { display: false },
          ticks: {
            color: "#94a3b8",
            font: { family: "JetBrains Mono", size: 11 },
            callback: (value) => percent ? `${value}%` : value,
          },
        },
      },
    },
  }));
}

function renderPossessionChart(stats, teamNames) {
  const canvas = document.querySelector("#chart-possession");
  if (!canvas) {
    return;
  }
  if (!window.Chart) {
    canvas.parentElement.innerHTML = `<p class="chart-fallback">Charts are unavailable. Match stats remain saved on this device.</p>`;
    return;
  }

  charts.push(new window.Chart(canvas, {
    type: "doughnut",
    data: {
      labels: teamNames,
      datasets: [{
        data: teamNames.map((name) => stats[name].possessionPercent),
        backgroundColor: teamColors,
        hoverBackgroundColor: ["#60a5fa", "#fb7185"],
        borderColor: "rgba(9, 16, 32, 0.92)",
        borderWidth: 5,
        hoverOffset: 6,
      }],
    },
    plugins: [doughnutCenterPlugin],
    options: {
      devicePixelRatio: CHART_DPR,
      responsive: true,
      maintainAspectRatio: false,
      cutout: "66%",
      plugins: {
        doughnutCenter: { title: "POSSESSION" },
        legend: {
          position: "bottom",
          labels: {
            usePointStyle: true,
            pointStyle: "circle",
            color: "#e2e8f0",
            padding: 18,
            font: { family: "Plus Jakarta Sans", weight: 700, size: 12 },
          },
        },
        tooltip: {
          ...chartTooltipTheme,
          callbacks: { label: (context) => `${context.label}: ${context.raw}%` },
        },
      },
    },
  }));
}

function renderRadarChart(stats, teamNames) {
  const canvas = document.querySelector("#chart-radar");
  if (!canvas || !window.Chart) {
    return;
  }

  const [homeName, awayName] = teamNames;
  const home = stats[homeName];
  const away = stats[awayName];
  const normalizePair = (a, b, floor = 1) => {
    const peak = Math.max(floor, a, b);
    return [Math.round((a / peak) * 100), Math.round((b / peak) * 100)];
  };

  const goalsNorm = normalizePair(home.goals, away.goals, 1);
  const xgNorm = normalizePair(home.expectedGoals, away.expectedGoals, 0.5);
  const shotsNorm = normalizePair(home.shots, away.shots, 1);
  const targetNorm = normalizePair(home.shotsOnTarget ?? 0, away.shotsOnTarget ?? 0, 1);
  const accNorm = [Math.round(home.passAccuracyPercent), Math.round(away.passAccuracyPercent)];
  const possNorm = [Math.round(home.possessionPercent), Math.round(away.possessionPercent)];

  const rawPairs = [
    [home.goals, away.goals],
    [home.expectedGoals.toFixed(2), away.expectedGoals.toFixed(2)],
    [home.shots, away.shots],
    [home.shotsOnTarget ?? 0, away.shotsOnTarget ?? 0],
    [`${home.passAccuracyPercent}%`, `${away.passAccuracyPercent}%`],
    [`${home.possessionPercent}%`, `${away.possessionPercent}%`],
  ];

  charts.push(new window.Chart(canvas, {
    type: "radar",
    data: {
      labels: ["Goals", "xG", "Shots", "On Target", "Pass Acc.", "Possession"],
      datasets: [
        {
          label: homeName,
          data: [goalsNorm[0], xgNorm[0], shotsNorm[0], targetNorm[0], accNorm[0], possNorm[0]],
          backgroundColor: "rgba(59, 130, 246, 0.24)",
          borderColor: "#60a5fa",
          borderWidth: 2.5,
          pointBackgroundColor: "#60a5fa",
          pointBorderColor: "#0b1324",
          pointBorderWidth: 2,
          pointRadius: 4,
        },
        {
          label: awayName,
          data: [goalsNorm[1], xgNorm[1], shotsNorm[1], targetNorm[1], accNorm[1], possNorm[1]],
          backgroundColor: "rgba(244, 63, 94, 0.22)",
          borderColor: "#fb7185",
          borderWidth: 2.5,
          pointBackgroundColor: "#fb7185",
          pointBorderColor: "#0b1324",
          pointBorderWidth: 2,
          pointRadius: 4,
        },
      ],
    },
    options: {
      devicePixelRatio: CHART_DPR,
      responsive: true,
      maintainAspectRatio: false,
      plugins: {
        legend: {
          position: "top",
          labels: {
            usePointStyle: true,
            pointStyle: "circle",
            color: "#e2e8f0",
            padding: 16,
            font: { family: "Plus Jakarta Sans", weight: 700, size: 12 },
          },
        },
        tooltip: {
          ...chartTooltipTheme,
          callbacks: {
            label: (context) => {
              const rawVal = rawPairs[context.dataIndex]?.[context.datasetIndex] ?? context.raw;
              return `${context.dataset.label}: ${rawVal} (${context.raw}/100 index)`;
            },
          },
        },
      },
      scales: {
        r: {
          min: 0,
          max: 100,
          ticks: {
            display: false,
            stepSize: 25,
          },
          grid: { color: "rgba(148, 163, 184, 0.16)" },
          angleLines: { color: "rgba(148, 163, 184, 0.16)" },
          pointLabels: {
            color: "#e2e8f0",
            font: { family: "Plus Jakarta Sans", weight: 700, size: 12 },
          },
        },
      },
    },
  }));
}

function renderEfficiencyChart(stats, teamNames) {
  const canvas = document.querySelector("#chart-efficiency");
  if (!canvas || !window.Chart) {
    return;
  }

  const [homeName, awayName] = teamNames;
  const home = stats[homeName];
  const away = stats[awayName];

  charts.push(new window.Chart(canvas, {
    type: "bar",
    data: {
      labels: ["Total Shots", "On Target", "Goals"],
      datasets: [
        {
          label: homeName,
          data: [home.shots, home.shotsOnTarget ?? 0, home.goals],
          backgroundColor: "rgba(59, 130, 246, 0.85)",
          borderColor: "#60a5fa",
          borderWidth: 1,
          borderRadius: 8,
          maxBarThickness: 36,
        },
        {
          label: awayName,
          data: [away.shots, away.shotsOnTarget ?? 0, away.goals],
          backgroundColor: "rgba(244, 63, 94, 0.85)",
          borderColor: "#fb7185",
          borderWidth: 1,
          borderRadius: 8,
          maxBarThickness: 36,
        },
      ],
    },
    plugins: [barValueLabelsPlugin],
    options: {
      devicePixelRatio: CHART_DPR,
      responsive: true,
      maintainAspectRatio: false,
      layout: { padding: { top: 20 } },
      plugins: {
        legend: {
          position: "bottom",
          labels: {
            usePointStyle: true,
            pointStyle: "circle",
            color: "#e2e8f0",
            padding: 14,
            font: { family: "Plus Jakarta Sans", weight: 700, size: 11 },
          },
        },
        tooltip: chartTooltipTheme,
        barValueLabels: { percent: false, decimals: 0 },
      },
      scales: {
        x: {
          grid: { display: false },
          border: { color: "rgba(148, 163, 184, 0.16)" },
          ticks: { color: "#e2e8f0", font: { family: "Plus Jakarta Sans", weight: 700, size: 11 } },
        },
        y: {
          beginAtZero: true,
          grid: { color: "rgba(148, 163, 184, 0.1)" },
          border: { display: false },
          ticks: { color: "#94a3b8", font: { family: "JetBrains Mono", size: 11 } },
        },
      },
    },
  }));
}

function renderCharts(stats, match) {
  const teamNames = [match.homeTeam.name, match.awayTeam.name];
  renderRadarChart(stats, teamNames);
  renderBarChart("chart-xg", teamNames.map((name) => stats[name].expectedGoals), teamNames, false, 2);
  renderBarChart("chart-shots", teamNames.map((name) => stats[name].shots), teamNames);
  renderBarChart("chart-passes", teamNames.map((name) => stats[name].passesAttempted), teamNames);
  renderBarChart(
    "chart-accuracy",
    teamNames.map((name) => stats[name].passAccuracyPercent),
    teamNames,
    true,
  );
  renderPossessionChart(stats, teamNames);
  renderEfficiencyChart(stats, teamNames);
}

function timestampSeconds(timestamp) {
  if (typeof timestamp !== "string") {
    return Number.NaN;
  }
  const [hours = "0", minutes = "0", seconds = "0"] = timestamp.split(":");
  return Number(hours) * 3600 + Number(minutes) * 60 + Number(seconds);
}

function summarizeMatchEvents(events) {
  return events
    .filter((event) => event.type?.name === "Shot")
    .map((event) => {
      const outcome = event.shot?.outcome?.name || "-";
      const rawXG = event.shot?.statsbomb_xg;
      return {
        minute: Number.isFinite(event.minute) ? event.minute : "-",
        team: event.team?.name || "-",
        player: event.player?.player_nickname ||
          event.player?.name ||
          event.player?.player_name ||
          "-",
        event: outcome === "Goal" ? "Goal" : "Shot",
        outcome,
        xG: typeof rawXG === "number" && Number.isFinite(rawXG)
          ? Number(rawXG.toFixed(2))
          : "-",
      };
    })
    .slice(0, 60);
}

function aggregateMatchData(match, events, lineups) {
  const teamNames = [match.homeTeam.name, match.awayTeam.name];
  const stats = Object.fromEntries(teamNames.map((name, index) => [name, {
    goals: index === 0
      ? Number(match.score.split("–")[0])
      : Number(match.score.split("–")[1]),
    shots: 0,
    shotsOnTarget: 0,
    expectedGoals: 0,
    passesAttempted: 0,
    passesCompleted: 0,
    passAccuracyPercent: 0,
    possessionPercent: 0,
  }]));
  const playersByTeam = Object.fromEntries(teamNames.map((name) => [name, new Map()]));
  for (const teamLineup of lineups) {
    if (!playersByTeam[teamLineup.team_name]) {
      continue;
    }
    for (const player of teamLineup.lineup || []) {
      if (!player.positions?.length) {
        continue;
      }
      const name = player.player_nickname || player.player_name;
      const id = String(player.player_id);
      playersByTeam[teamLineup.team_name].set(id, {
        name,
        goals: 0,
        shots: 0,
        passes: 0,
      });
    }
  }

  const possessionSeconds = Object.fromEntries(teamNames.map((name) => [name, 0]));
  for (let index = 0; index < events.length; index += 1) {
    const event = events[index];
    const teamName = event.team?.name;
    const teamStats = stats[teamName];
    const nextEvent = events[index + 1];
    const possessionTeam = event.possession_team?.name;
    if (
      nextEvent &&
      event.period === nextEvent.period &&
      possessionSeconds[possessionTeam] !== undefined
    ) {
      const elapsed = timestampSeconds(nextEvent.timestamp) -
        timestampSeconds(event.timestamp);
      if (elapsed > 0 && elapsed <= 10) {
        possessionSeconds[possessionTeam] += elapsed;
      }
    }

    if (teamStats) {
      const playerId = event.player?.id == null ? "" : String(event.player.id);
      const player = playersByTeam[teamName].get(playerId);
      if (event.type?.name === "Shot") {
        const outcome = event.shot?.outcome?.name || "";
        teamStats.shots += 1;
        teamStats.expectedGoals += Number(event.shot?.statsbomb_xg || 0);
        if (outcome === "Goal" && player) {
          player.goals += 1;
        }
        if (["goal", "saved", "saved to post"].includes(outcome.toLowerCase())) {
          teamStats.shotsOnTarget += 1;
        }
        if (player) {
          player.shots += 1;
        }
      } else if (event.type?.name === "Pass") {
        teamStats.passesAttempted += 1;
        if (!event.pass?.outcome) {
          teamStats.passesCompleted += 1;
        }
        if (player) {
          player.passes += 1;
        }
      }
    }
  }

  const totalPossessionSeconds = Object.values(possessionSeconds).reduce(
    (total, seconds) => total + seconds,
    0,
  );
  for (const teamName of teamNames) {
    const teamStats = stats[teamName];
    teamStats.expectedGoals = Number(teamStats.expectedGoals.toFixed(2));
    teamStats.passAccuracyPercent = teamStats.passesAttempted
      ? Number((teamStats.passesCompleted / teamStats.passesAttempted * 100).toFixed(1))
      : 0;
    teamStats.possessionPercent = totalPossessionSeconds
      ? Number((possessionSeconds[teamName] / totalPossessionSeconds * 100).toFixed(1))
      : 0;
  }

  const players = Object.fromEntries(teamNames.map((teamName) => [
    teamName,
    [...playersByTeam[teamName].values()].sort((a, b) =>
      a.name.localeCompare(b.name)),
  ]));
  return { stats, players };
}

const matchLoadPromises = new Map();

async function fetchMatchJSON(path) {
  return fetchStatsBombJSON(path);
}

async function fetchStatsBombJSON(path) {
  const controller = new AbortController();
  const timeoutMilliseconds = path.startsWith("events/") ? 45000 : 15000;
  const timeout = window.setTimeout(() => controller.abort(), timeoutMilliseconds);
  try {
    const response = await fetch(`${statsBombBaseUrl}/${path}`, {
      signal: controller.signal,
    });
    if (!response.ok) {
      throw new Error(`StatsBomb data returned ${response.status}.`);
    }
    return response.json();
  } finally {
    window.clearTimeout(timeout);
  }
}

async function loadMatchDetails(match) {
  if (!match || !match.statsBombId ||
      (match.detailsLoaded && match.keyMomentsLoaded)) {
    return;
  }
  if (!isOnline()) {
    match.loadError = "This match's detailed stats are not cached yet.";
    if (currentPage === "detail" && match.id === selectedMatchId) {
      render();
    }
    return;
  }
  if (matchLoadPromises.has(match.id)) {
    return matchLoadPromises.get(match.id);
  }

  match.loadError = "";
  match.loading = true;
  if (currentPage === "detail" && match.id === selectedMatchId) {
    render();
  }
  const loadPromise = (async () => {
    try {
      const [events, lineups] = await Promise.all([
        fetchMatchJSON(`events/${match.statsBombId}.json`),
        fetchMatchJSON(`lineups/${match.statsBombId}.json`),
      ]);
      const details = aggregateMatchData(match, events, lineups);
      match.stats = match.id === matchStats.id ? matchStats.stats : details.stats;
      match.players = details.players;
      match.keyMoments = summarizeMatchEvents(events);
      match.keyMomentsLoaded = true;
      match.detailsLoaded = true;
      match.loaded = true;
      const cachedDetails = storedJSON(matchDataStorageKey) || {};
      cachedDetails[match.id] = {
        stats: match.stats,
        players: match.players,
        keyMoments: match.keyMoments,
        keyMomentsLoaded: true,
        detailsLoaded: true,
        loaded: true,
      };
      saveJSON(matchDataStorageKey, cachedDetails);
      match.loadError = "";
    } catch (error) {
      console.error("Selected match data could not be loaded:", error);
      match.loadError = isOnline()
        ? "Match statistics could not be loaded."
        : "This match has not been opened while online, so its stats are not cached yet.";
    } finally {
      match.loading = false;
      matchLoadPromises.delete(match.id);
      if (currentUser && currentPage === "detail" && match.id === selectedMatchId) {
        render();
      }
      if (currentUser && currentPage === "matches") {
        renderMatches();
      }
    }
  })();
  matchLoadPromises.set(match.id, loadPromise);
  return loadPromise;
}

function loadMatchAndAnalyze(match) {
  const requestId = ++analysisRequestId;
  if (match) {
    void warmUpLocalModel(true);
  }

  void Promise.resolve()
    .then(() => loadMatchDetails(match))
    .then(() => {
      if (requestId !== analysisRequestId) {
        return;
      }
      if (match?.loaded && currentUser && currentPage === "detail" && selectedMatchId === match.id) {
        startAnalysis(match);
      } else if (currentUser && currentPage === "detail" && selectedMatchId === match?.id) {
        render();
      }
    })
    .catch((error) => {
      if (requestId !== analysisRequestId) {
        return;
      }
      console.error("Match analysis could not start:", error);
      render();
    });
}

function fallbackChartExplanations(match) {
  return Object.fromEntries([
    "expectedGoals",
    "shots",
    "passesAttempted",
    "passAccuracyPercent",
    "possessionPercent",
  ].map((metric) => [metric, statExplanation(match, metric)]));
}

function parseCloudAnalysisJSON(rawText) {
  const text = String(rawText || "").trim();
  const candidates = [text];
  const firstBrace = text.indexOf("{");
  const lastBrace = text.lastIndexOf("}");
  if (firstBrace >= 0 && lastBrace > firstBrace) {
    candidates.push(text.slice(firstBrace, lastBrace + 1));
  }

  for (const candidate of candidates) {
    try {
      const parsed = JSON.parse(candidate);
      if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
        return parsed;
      }
    } catch {
      // Try the extracted object next, then show a safe summary if both fail.
    }
  }
  return null;
}

function planText(value) {
  return typeof value === "string" && value.trim() ? value.trim() : "-";
}

function planCount(value) {
  if (typeof value === "number" && Number.isFinite(value)) {
    return value;
  }
  if (typeof value === "string" && /^\d+(?:\.\d+)?$/.test(value.trim())) {
    return Number(value.trim());
  }
  return "-";
}

function normalizePlanPlayer(player, match) {
  const requestedName = planText(player?.name);
  const requestedTeam = planText(player?.team);
  const availablePlayers = Object.entries(match.players || {})
    .flatMap(([team, players]) => (players || []).map((loadedPlayer) => ({
      ...loadedPlayer,
      team,
    })));
  const loadedPlayer = availablePlayers.find((candidate) =>
    candidate.name?.toLocaleLowerCase() === requestedName.toLocaleLowerCase() &&
    (requestedTeam === "-" || candidate.team === requestedTeam));

  if (!loadedPlayer) {
    return {
      name: "-",
      team: "-",
      reason: availablePlayers.length
        ? "Player is not present in the loaded match data."
        : planText(player?.reason),
      goals: "-",
      shots: "-",
      passes: "-",
    };
  }
  return {
    name: loadedPlayer.name,
    team: loadedPlayer.team,
    reason: planText(player?.reason),
    goals: loadedPlayer.goals ?? "-",
    shots: loadedPlayer.shots ?? "-",
    passes: loadedPlayer.passes ?? "-",
  };
}

function normalizeKeyMoments(moments, match) {
  const availableEvents = match.keyMoments || [];
  const usedEvents = new Set();
  return moments.slice(0, 5).flatMap((moment) => {
    const minute = planCount(moment?.minute);
    const suggestedEvent = planText(moment?.event).toLocaleLowerCase();
    const candidates = availableEvents.filter((event) =>
      event.minute === minute && !usedEvents.has(event));
    const sourceEvent = candidates.find((event) =>
      suggestedEvent.includes("goal") ? event.event === "Goal" : true);
    if (!sourceEvent) {
      return [];
    }

    usedEvents.add(sourceEvent);
    const eventFacts = [
      sourceEvent.team,
      sourceEvent.event,
      sourceEvent.player !== "-" ? sourceEvent.player : "",
      sourceEvent.outcome !== "-" ? sourceEvent.outcome : "",
      typeof sourceEvent.xG === "number" ? `xG ${sourceEvent.xG.toFixed(2)}` : "",
    ].filter(Boolean);
    return [{
      minute: sourceEvent.minute,
      event: eventFacts.join(" · "),
      whyItMattered: planText(moment?.whyItMattered),
    }];
  });
}

function normalizeCoachActionPlan(parsed, match) {
  const keyPlayers = Array.isArray(parsed.keyPlayers) ? parsed.keyPlayers : [];
  const keyMoments = Array.isArray(parsed.keyMoments) ? parsed.keyMoments : [];
  const trainingPlan = Array.isArray(parsed.trainingPlan) ? parsed.trainingPlan : [];
  const playerToWatch = parsed.playerToWatch || {};
  const whereToAttack = parsed.whereToAttack || {};
  const nextMatchChanges = parsed.nextMatchChanges || {};

  return {
    keyPlayers: Array.from({ length: 3 }, (_, index) =>
      normalizePlanPlayer(keyPlayers[index], match)),
    playerToWatch: {
      ...normalizePlanPlayer(playerToWatch, match),
      action: playerToWatch.action === "replace" ? "replace" : "keep",
    },
    keyMoments: normalizeKeyMoments(keyMoments, match),
    whereToAttack: {
      zone: planText(whereToAttack.zone),
      reason: planText(whereToAttack.reason),
      evidence: planText(whereToAttack.evidence),
    },
    trainingPlan: Array.from({ length: 3 }, (_, index) => {
      const exercise = trainingPlan[index] || {};
      return {
        exercise: planText(exercise.exercise),
        durationMinutes: planCount(exercise.durationMinutes),
        linkedToWeakness: planText(exercise.linkedToWeakness),
      };
    }),
    nextMatchChanges: {
      formationChange: planText(nextMatchChanges.formationChange),
      formationReason: planText(nextMatchChanges.formationReason),
      substitution: planText(nextMatchChanges.substitution),
      substitutionReason: planText(nextMatchChanges.substitutionReason),
    },
  };
}

function analysisDisplayValue(value) {
  if (typeof value !== "string") {
    return "";
  }
  const text = value
    .trim()
    .replace(/[{}\[\]"'“”‘’`]/g, "")
    .replace(/\s+/g, " ")
    .trim();
  return /^[-‐‑‒–—−]+$/.test(text) ? "" : text;
}

function normalizeTextList(value, limit = 2) {
  return (Array.isArray(value) ? value : [])
    .map(analysisDisplayValue)
    .filter(Boolean)
    .slice(0, limit);
}

function normalizeAnalysis(rawText, match) {
  const parsed = parseCloudAnalysisJSON(rawText);
  if (!parsed) {
    const error = new Error("The analysis response was not valid JSON.");
    error.code = "INVALID_AI_RESPONSE";
    throw error;
  }
  return {
    chartExplanations: fallbackChartExplanations(match),
    strengths: normalizeTextList(parsed.strengths),
    weaknesses: normalizeTextList(parsed.weaknesses),
    tacticalAdvice: analysisDisplayValue(parsed.tacticalAdvice),
    coachActionPlan: normalizeCoachActionPlan(parsed, match),
  };
}

function normalizeLocalAnalysis(rawText, match) {
  const parsed = parseCloudAnalysisJSON(rawText);
  if (!parsed) {
    const error = new Error("The on-device analysis response was not valid JSON.");
    error.code = "INVALID_AI_RESPONSE";
    throw error;
  }
  const allowedFields = new Set([
    "matchNarrative",
    "strengths",
    "weaknesses",
    "keyObservation",
    "tacticalAdvice",
  ]);
  if (Object.keys(parsed).some((key) => !allowedFields.has(key))) {
    const error = new Error("The on-device response included unsupported fields.");
    error.code = "INVALID_AI_RESPONSE";
    throw error;
  }
  const summary = {
    matchNarrative: analysisDisplayValue(parsed.matchNarrative),
    strengths: normalizeTextList(parsed.strengths, 3),
    weaknesses: normalizeTextList(parsed.weaknesses, 2),
    keyObservation: analysisDisplayValue(parsed.keyObservation),
    tacticalAdvice: analysisDisplayValue(parsed.tacticalAdvice),
  };
  const wordCount = [
    summary.matchNarrative,
    ...summary.strengths,
    ...summary.weaknesses,
    summary.keyObservation,
    summary.tacticalAdvice,
  ].join(" ").match(/\S+/g)?.length || 0;
  if (wordCount > 170) {
    const error = new Error("The on-device response exceeded the 170-word limit.");
    error.code = "INVALID_AI_RESPONSE";
    throw error;
  }
  return {
    chartExplanations: fallbackChartExplanations(match),
    localSummary: summary,
  };
}

function analysisMatchData(match) {
  const teamStats = (teamName) => {
    const stats = match.stats[teamName] || {};
    const value = (key) => stats[key] ?? "-";
    return {
      team: teamName,
      goals: value("goals"),
      shots: value("shots"),
      shotsOnTarget: value("shotsOnTarget"),
      xG: value("expectedGoals"),
      passesAttempted: value("passesAttempted"),
      passesCompleted: value("passesCompleted"),
      passAccuracy: value("passAccuracyPercent"),
      possession: value("possessionPercent"),
    };
  };
  const players = Object.fromEntries(
    [match.homeTeam.name, match.awayTeam.name].map((teamName) => [
      teamName,
      match.players?.[teamName]?.length
        ? match.players[teamName].map((player) => ({
            name: player.name || "-",
            goals: player.goals ?? "-",
            shots: player.shots ?? "-",
            passes: player.passes ?? "-",
          }))
        : "-",
    ]),
  );
  return {
    home: teamStats(match.homeTeam.name),
    away: teamStats(match.awayTeam.name),
    players,
    events: match.keyMoments || [],
  };
}

function buildCloudAnalysisSystemPrompt() {
  const cloudShape = {
    strengths: ["", ""],
    weaknesses: ["", ""],
    tacticalAdvice: "",
    keyPlayers: Array.from({ length: 3 }, () => ({
      name: "",
      team: "",
      reason: "",
      goals: "-",
      shots: "-",
      passes: "-",
    })),
    playerToWatch: {
      name: "",
      team: "",
      reason: "",
      action: "keep",
    },
    keyMoments: [{ minute: "-", event: "", whyItMattered: "" }],
    whereToAttack: { zone: "", reason: "", evidence: "" },
    trainingPlan: Array.from({ length: 3 }, () => ({
      exercise: "",
      durationMinutes: 0,
      linkedToWeakness: "",
    })),
    nextMatchChanges: {
      formationChange: "",
      formationReason: "",
      substitution: "",
      substitutionReason: "",
    },
  };
  const instructions = [
    "You are a football coach assistant. Analyse the selected match and produce a specific Coach Action Plan.",
    "Include up to 2 evidence-based strengths, up to 2 weaknesses, and exactly 1 practical tactical advice.",
    "Use ONLY the match stats, player stats, and events in the user's JSON data. Do not invent goals, players, minutes, zones, or events. Use '-' for unavailable stats.",
    "Select the top 3 difference-making players only from the loaded player data. If player data is unavailable, use '-' for their names, teams, and individual numbers; use each reason for any relevant team-stat evidence without inventing players.",
    "Choose a player to keep or replace only when player data supports the decision; if no player data is available, use name '-' and action 'keep'.",
    "Include at most 5 real goals, big chances, or turning points from the supplied events. Use the event minute when present; otherwise set minute to '-'. If there is no event data, return an empty keyMoments array.",
    "Recommend an attack zone only when supported by the supplied shots and passes. Do not infer a left/right side from aggregate team stats; use a broad tactical zone such as transition only when the figures support it, otherwise use '-'. Include exact numeric evidence.",
    "Give exactly 3 concrete training exercises with durations in minutes, each linked to a demonstrated weakness.",
    "Give one formation change and one substitution idea, with reasons grounded in supplied numbers. Do not invent a player name for a substitution.",
    `Return JSON only with exactly this shape: ${JSON.stringify(cloudShape)}`,
  ];
  return instructions.join("\n");
}

function buildLocalAnalysisSystemPrompt() {
  const localShape = {
    matchNarrative: "",
    strengths: ["", "", ""],
    weaknesses: ["", ""],
    keyObservation: "",
    tacticalAdvice: "",
  };
  return [
    "Analyze this football match as a sharp, detailed tactical analyst.",
    "Use ONLY the supplied match stats, topPerformers, and goalMoments in the user's JSON; never invent players, minutes, or numbers.",
    "Write complete, insightful sentences referencing exact numbers (xG, shot conversion, pass accuracy, possession, or top performers).",
    "Include: 1 matchNarrative (2 sentences summarizing the tactical story), up to 3 strengths, up to 2 weaknesses, 1 keyObservation (about a standout performer or goal moment), and 1 specific tacticalAdvice.",
    "Return JSON only with exactly these fields and no extra fields:",
    JSON.stringify(localShape),
    "Keep total words across all fields at 160 words or fewer.",
  ].join("\n");
}

function buildLocalAnalysisPrompt(match) {
  const { home, away } = analysisMatchData(match);
  const topPerformers = Object.fromEntries(
    [match.homeTeam.name, match.awayTeam.name].map((teamName) => [
      teamName,
      [...(match.players?.[teamName] || [])]
        .sort((a, b) => (b.goals * 12 + b.shots * 3 + b.passes / 25) - (a.goals * 12 + a.shots * 3 + a.passes / 25))
        .slice(0, 3)
        .map((p) => ({ name: p.name, goals: p.goals, shots: p.shots, passes: p.passes })),
    ]),
  );
  const goalMoments = (match.keyMoments || [])
    .filter((event) => event.event === "Goal")
    .slice(0, 8)
    .map((event) => ({ minute: event.minute, team: event.team, player: event.player, xG: event.xG }));

  return JSON.stringify({
    homeTeam: match.homeTeam.name,
    awayTeam: match.awayTeam.name,
    score: match.score,
    competition: match.competition,
    stats: { home, away },
    topPerformers,
    goalMoments,
  });
}

function buildAnalysisPrompt(match) {
  const matchData = analysisMatchData(match);
  return JSON.stringify({
    homeTeam: match.homeTeam.name,
    awayTeam: match.awayTeam.name,
    score: match.score,
    date: match.date,
    competition: match.competition,
    ...matchData,
  });
}

function getAnalysisHttpStatus(error) {
  const knownStatus = Number(
    error?.customData?.httpStatus ?? error?.customData?.status ?? error?.status,
  );
  if (Number.isInteger(knownStatus) && knownStatus >= 100 && knownStatus <= 599) {
    return String(knownStatus);
  }
  const message = `${error?.message || ""} ${error?.customData?.serverResponse || ""}`;
  const match = message.match(/\[(\d{3})\s*\]|(?:HTTP(?: status)?|status)\s*[:=]?\s*(\d{3})/i);
  return match?.[1] || match?.[2] || "";
}

function logAnalysisFailure(source, error) {
  const firebaseCode = error?.code || error?.name || "UNKNOWN";
  const httpStatus = getAnalysisHttpStatus(error) || "none";
  console.error(
    `[Coach Stats] ${source} analysis failed (Firebase code: ${firebaseCode}; HTTP: ${httpStatus}).`,
    error,
  );
}

function getSafeAnalysisErrorDetail(error) {
  const serverResponse = error?.customData?.serverResponse;
  let detail = "";
  if (typeof serverResponse === "string") {
    try {
      const payload = JSON.parse(serverResponse);
      detail = payload?.error?.message || payload?.error?.status || "";
    } catch {
      const message = serverResponse.match(/"message"\s*:\s*"([^"]{1,240})"/i);
      detail = message?.[1] || "";
    }
  }
  if (!detail) {
    detail = String(error?.message || "");
  }
  return detail
    .replace(/AIza[0-9A-Za-z_-]{20,}/g, "[redacted key]")
    .replace(/6L[0-9A-Za-z_-]{20,}/g, "[redacted key]")
    .replace(/\b(access_token|id_token|token|key)\s*[=:]\s*[^&\s,;]+/gi, "$1=[redacted]")
    .replace(/\bBearer\s+\S+/gi, "Bearer [redacted]")
    .replace(/\beyJ[A-Za-z0-9_-]{20,}\.[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\b/g, "[redacted token]")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, 240);
}

function withAnalysisTimeout(promise, timeoutMs, source) {
  let timeoutId;
  const timeout = new Promise((_, reject) => {
    timeoutId = window.setTimeout(() => {
      const error = new Error(`${source} analysis timed out.`);
      error.name = "TimeoutError";
      error.code = "ANALYSIS_TIMEOUT";
      error.analysisSource = source;
      reject(error);
    }, Math.max(0, timeoutMs));
  });
  return Promise.race([Promise.resolve(promise), timeout])
    .finally(() => window.clearTimeout(timeoutId));
}

function analysisStageFailureMessage(error, source) {
  if (source === "local" &&
      ["LOCAL_MODEL_UNAVAILABLE", "MODEL_UNAVAILABLE"].includes(error?.code)) {
    return "Local model not available in this browser.";
  }
  if (error?.code === "ANALYSIS_TIMEOUT") {
    const timeout = source === "local"
      ? ON_DEVICE_ANALYSIS_TIMEOUT_MS
      : CLOUD_ANALYSIS_TIMEOUT_MS;
    return `${source === "local" ? "Local" : "Cloud"} analysis timed out after ${timeout / 1000} seconds.`;
  }
  if (error?.code === "NETWORK_UNAVAILABLE") {
    return "Cloud analysis is unavailable offline. The on-device summary is still available.";
  }
  if (error?.code === "INVALID_AI_RESPONSE") {
    return `${source === "local" ? "Local" : "Cloud"} analysis was not valid. Retry.`;
  }
  const httpStatus = getAnalysisHttpStatus(error);
  if (httpStatus) {
    const detail = getSafeAnalysisErrorDetail(error);
    const diagnosis = source === "cloud" && httpStatus === "401"
      ? " Verify APP_CHECK_SITE_KEY exactly matches the reCAPTCHA Enterprise site key registered for this Firebase Web app in the same project."
      : "";
    return `${source === "local" ? "Local" : "Cloud"} analysis failed (HTTP ${httpStatus}).${detail ? ` ${detail}` : ""}${diagnosis}`;
  }
  const firebaseCode = error?.code;
  return firebaseCode
    ? `${source === "local" ? "Local" : "Cloud"} analysis failed (${firebaseCode}).`
    : `${source === "local" ? "Local" : "Cloud"} analysis could not be completed.`;
}

function warmUpLocalModel(resetFailure = false) {
  if (localModelWarmupReady) {
    return Promise.resolve(true);
  }
  if (localModelWarmupPromise) {
    return localModelWarmupPromise;
  }
  if (resetFailure) {
    localModelWarmupError = null;
  }
  if (localModelWarmupError) {
    return Promise.resolve(false);
  }
  if (!localAnalysisModel) {
    localModelWarmupError = new Error("The Firebase AI Logic local model is unavailable.");
    localModelWarmupError.code = "LOCAL_MODEL_UNAVAILABLE";
    return Promise.resolve(false);
  }

  try {
    localModelWarmupPromise = Promise.resolve(
      withAnalysisTimeout(
        Promise.resolve().then(() => localAnalysisModel.initializeDeviceModel()),
        ON_DEVICE_ANALYSIS_TIMEOUT_MS,
        "local warm-up",
      ),
    )
      .then(() => {
        localModelWarmupReady = true;
        localModelWarmupError = null;
        return true;
      })
      .catch((error) => {
        localModelWarmupError = error;
        console.warn("Local model warm-up failed.", error);
        return false;
      })
      .finally(() => {
        if (!localModelWarmupReady) {
          localModelWarmupPromise = null;
        }
      });
  } catch (error) {
    localModelWarmupError = error;
    localModelWarmupPromise = null;
    return Promise.resolve(false);
  }
  return localModelWarmupPromise;
}

function syncCurrentAnalysis() {
  const { local, cloud } = analysisStages;
  if (cloud.status === "success" && cloud.analysis) {
    currentAnalysis = cloud.analysis;
  } else if (local.status === "success" && local.analysis) {
    currentAnalysis = local.analysis;
  } else {
    currentAnalysis = null;
  }
}

function startAnalysis(match) {
  for (const result of Object.values(analysisStages)) {
    if (result.timerId !== null) {
      window.clearInterval(result.timerId);
    }
  }
  const requestId = ++analysisRequestId;
  analysisMatchId = match.id;
  analysisStages = createAnalysisStages();
  currentAnalysis = null;
  render();
  void runAnalysisStage("local", match, requestId);
}

async function runAnalysisStage(source, match, sessionRequestId) {
  const result = analysisStages[source];
  const stageRequestId = ++result.requestId;
  const isCurrentRequest = () =>
    analysisMatchId === match.id &&
    analysisRequestId === sessionRequestId &&
    analysisStages[source] === result &&
    result.requestId === stageRequestId &&
    selectedMatchId === match.id;

  result.status = "loading";
  result.analysis = null;
  result.errorMessage = "";
  result.errorCode = "";
  result.inferenceSource = "";
  result.fallbackUsed = false;
  result.loadingNote = "";
  result.elapsedMs = null;
  result.startedAt = performance.now();
  render();
  result.timerId = window.setInterval(() => {
    if (!isCurrentRequest() || result.status !== "loading") {
      return;
    }
    const timer = document.querySelector(`[data-analysis-timer="${source}"]`);
    if (timer) {
      timer.textContent = `${((performance.now() - result.startedAt) / 1000).toFixed(1)} s`;
    }
  }, 250);

  let activeSource = source;
  try {
    let response;
    if (source === "local") {
      const localPrompt = buildLocalAnalysisPrompt(match);
      try {
        const modelReady = await warmUpLocalModel(true);
        if (!modelReady) {
          throw localModelWarmupError ||
            new Error("The on-device model could not be initialized.");
        }
        if (!isCurrentRequest() || result.status !== "loading") {
          return;
        }
        const localResult = await withAnalysisTimeout(
          localAnalysisModel.generateContent(localPrompt),
          ON_DEVICE_ANALYSIS_TIMEOUT_MS,
          "local",
        );
        if (!isCurrentRequest()) {
          return;
        }
        response = localResult.response;
        const responseText = response.text();
        if (!responseText.trim()) {
          throw new Error("The local analysis returned an empty response.");
        }
        result.analysis = normalizeLocalAnalysis(responseText, match);
        if (isCurrentRequest() && result.status === "loading") {
          result.inferenceSource = InferenceSource.ON_DEVICE;
          result.fallbackUsed = false;
          result.status = "success";
        }
      } catch (localError) {
        if (!isCurrentRequest() || result.status !== "loading") {
          return;
        }
        if (!isOnline() || !quickCloudFallbackModel) {
          throw localError;
        }
        console.warn(
              "On-device analysis failed; falling back to Firebase AI Logic Cloud.",
          localError,
        );
        activeSource = "cloud";
            result.loadingNote = "On-device analysis failed — falling back to Firebase AI Logic Cloud…";
        render();
        const fallbackResult = await withAnalysisTimeout(
          quickCloudFallbackModel.generateContent(localPrompt),
          CLOUD_ANALYSIS_TIMEOUT_MS,
          "cloud",
        );
        if (!isCurrentRequest()) {
          return;
        }
        const fallbackText = fallbackResult.response.text();
        if (!fallbackText.trim()) {
          throw new Error("The Cloud fallback model returned an empty response.");
        }
        result.analysis = normalizeLocalAnalysis(fallbackText, match);
        if (isCurrentRequest() && result.status === "loading") {
          result.inferenceSource = InferenceSource.IN_CLOUD;
          result.fallbackUsed = true;
          result.status = "success";
        }
      }
    } else {
      if (!isOnline()) {
        const error = new Error("Cloud analysis cannot run while offline.");
        error.code = "NETWORK_UNAVAILABLE";
        error.analysisSource = "cloud";
        throw error;
      }
      if (!cloudAnalysisModel) {
        const error = new Error("Firebase AI Logic Cloud model could not initialize.");
        error.code = "MODEL_UNAVAILABLE";
        throw error;
      }
      const cloudResult = await withAnalysisTimeout(
        cloudAnalysisModel.generateContent(buildAnalysisPrompt(match)),
        CLOUD_ANALYSIS_TIMEOUT_MS,
        "cloud",
      );
      if (!isCurrentRequest()) {
        return;
      }
      response = cloudResult.response;
      const responseText = response.text();
      if (!responseText.trim()) {
        throw new Error("The Cloud model returned an empty analysis.");
      }
      result.analysis = normalizeAnalysis(responseText, match);
      if (isCurrentRequest() && result.status === "loading") {
        result.inferenceSource = InferenceSource.IN_CLOUD;
        result.status = "success";
      }
    }
  } catch (error) {
    if (isCurrentRequest() && result.status === "loading") {
      result.status = "error";
      result.errorCode = error?.code || "";
      result.errorMessage = analysisStageFailureMessage(error, activeSource);
      logAnalysisFailure(activeSource, error);
    }
  } finally {
    if (result.timerId !== null) {
      window.clearInterval(result.timerId);
      result.timerId = null;
    }
    if (result.startedAt !== null) {
      result.elapsedMs = performance.now() - result.startedAt;
      result.startedAt = null;
    }
    if (isCurrentRequest()) {
      syncCurrentAnalysis();
    }
    if (isCurrentRequest() && currentPage === "detail" && selectedMatchId === match.id) {
      render();
    }
  }
}

function addPdfText(doc, text, y, width = 180, fontSize = 10) {
  doc.setFontSize(fontSize);
  const lines = doc.splitTextToSize(String(text), width);
  const lineHeight = fontSize * 0.48;
  if (y + lines.length * lineHeight > 280) {
    doc.addPage();
    y = 18;
  }
  doc.text(lines, 15, y);
  return y + lines.length * lineHeight + 3;
}

function downloadMatchPDF(match) {
  if (!window.jspdf?.jsPDF) {
    showToast("PDF export is unavailable. Check your connection and reload the app.");
    return;
  }
  const doc = new window.jspdf.jsPDF({ unit: "mm", format: "a4" });
  let y = 18;
  doc.setFont("helvetica", "bold");
  y = addPdfText(
    doc,
    `${match.homeTeam.name} ${match.score} ${match.awayTeam.name}`,
    y,
    180,
    19,
  );
  doc.setFont("helvetica", "normal");
  y = addPdfText(doc, `${match.date} · ${match.competition}`, y, 180, 10);
  y = addPdfText(doc, `Stats source: ${match.source || "StatsBomb Open Data"}`, y);
  y = addPdfText(doc, "Team statistics", y, 180, 13);
  for (const teamName of [match.homeTeam.name, match.awayTeam.name]) {
    const stats = match.stats[teamName];
    y = addPdfText(
      doc,
      `${teamName}: ${stats.goals} goals; ${stats.shots} shots; ${stats.expectedGoals.toFixed(2)} xG; ${stats.passesCompleted}/${stats.passesAttempted} completed passes (${stats.passAccuracyPercent}%); ${stats.possessionPercent}% possession.`,
      y,
    );
  }
  y = addPdfText(doc, "Player statistics (goals · shots · passes)", y, 180, 13);
  for (const teamName of [match.homeTeam.name, match.awayTeam.name]) {
    y = addPdfText(doc, teamName, y, 180, 11);
    for (const player of match.players?.[teamName] || []) {
      y = addPdfText(
        doc,
        `${player.name}: ${player.goals} · ${player.shots} · ${player.passes}`,
        y,
      );
    }
  }

  const chartIds = [
    "chart-radar",
    "chart-xg",
    "chart-shots",
    "chart-passes",
    "chart-accuracy",
    "chart-possession",
    "chart-efficiency",
  ];
  const chartDataUrlWithBackdrop = (sourceCanvas) => {
    const exportCanvas = document.createElement("canvas");
    exportCanvas.width = sourceCanvas.width || 800;
    exportCanvas.height = sourceCanvas.height || 500;
    const ctx = exportCanvas.getContext("2d");
    if (!ctx) {
      return sourceCanvas.toDataURL("image/png");
    }
    ctx.fillStyle = "#0b1324";
    ctx.fillRect(0, 0, exportCanvas.width, exportCanvas.height);
    ctx.drawImage(sourceCanvas, 0, 0);
    return exportCanvas.toDataURL("image/png");
  };
  doc.addPage();
  y = 18;
  doc.setFont("helvetica", "bold");
  y = addPdfText(doc, "Charts and explanations", y, 180, 16);
  doc.setFont("helvetica", "normal");
  for (let index = 0; index < chartIds.length; index += 1) {
    const canvas = document.querySelector(`#${chartIds[index]}`);
    const card = canvas?.closest(".chart-card");
    if (!canvas || !card) {
      continue;
    }
    if (y > 210) {
      doc.addPage();
      y = 18;
    }
    doc.setFont("helvetica", "bold");
    y = addPdfText(doc, card.querySelector("h3")?.textContent || "Match chart", y, 180, 12);
    doc.setFont("helvetica", "normal");
    doc.addImage(chartDataUrlWithBackdrop(canvas), "PNG", 15, y, 88, 52);
    const explanation = card.querySelector(".chart-explanation")?.textContent || "";
    doc.setFontSize(9);
    const explanationLines = doc.splitTextToSize(explanation, 82);
    doc.text(explanationLines, 110, y + 4);
    y += 59;
  }

  const stagesForMatch = analysisMatchId === match.id ? analysisStages : null;
  const quickSummary = stagesForMatch?.local.status === "success"
    ? stagesForMatch.local.analysis?.localSummary
    : null;
  const detailed = stagesForMatch?.cloud.status === "success"
    ? stagesForMatch.cloud.analysis
    : null;

  const addAnalysisSection = (title, lines) => {
    const filtered = lines
      .filter(([, value]) => hasCloudDisplayValue(value))
      .map(([label, value]) => `${label}: ${value}`);
    if (!filtered.length) {
      return;
    }
    doc.addPage();
    y = 18;
    doc.setFont("helvetica", "bold");
    y = addPdfText(doc, title, y, 180, 16);
    doc.setFont("helvetica", "normal");
    y = addPdfText(doc, filtered.join("\n"), y, 180, 9);
  };

  if (quickSummary) {
    const quickTitle = stagesForMatch?.local.fallbackUsed
      ? "Quick hybrid analysis · Cloud fallback"
      : "Quick hybrid analysis · On your device";
    addAnalysisSection(quickTitle, [
      ["Match storyline", quickSummary.matchNarrative],
      ["Strengths", (quickSummary.strengths || []).join("; ")],
      ["Weaknesses", (quickSummary.weaknesses || []).join("; ")],
      ["Key observation", quickSummary.keyObservation],
      ["Tactical advice", quickSummary.tacticalAdvice],
    ]);
  }

  if (detailed) {
    const plan = detailed.coachActionPlan || {};
    addAnalysisSection("Detailed analysis · Cloud", [
      ["Strengths", (detailed.strengths || []).join("; ")],
      ["Weaknesses", (detailed.weaknesses || []).join("; ")],
      ["Tactical advice", detailed.tacticalAdvice],
      ["Key players", (plan.keyPlayers || []).map((player) => player.name).filter(hasCloudDisplayValue).join(", ")],
      ["Player to watch", plan.playerToWatch?.name],
      ["Key moments", (plan.keyMoments || []).map((moment) => moment.event).filter(hasCloudDisplayValue).join("; ")],
      ["Where to attack", plan.whereToAttack?.zone],
      ["Training plan", (plan.trainingPlan || []).map((exercise) => exercise.exercise).filter(hasCloudDisplayValue).join("; ")],
      ["Next match changes", [
        plan.nextMatchChanges?.formationChange,
        plan.nextMatchChanges?.substitution,
      ].filter(hasCloudDisplayValue).join("; ")],
    ]);
  }

  const filename = `${match.homeTeam.name}-${match.awayTeam.name}-${match.date}`
    .replace(/[^a-z0-9-]+/gi, "-")
    .toLowerCase();
  doc.save(`${filename}-coach-stats.pdf`);
}

function authErrorMessage(error) {
  const messages = {
    "auth/invalid-email": "Enter a valid email address.",
    "auth/invalid-credential": "Email or password is incorrect.",
    "auth/user-disabled": "This account is currently disabled.",
    "auth/email-already-in-use": "An account already exists for this email.",
    "auth/weak-password": "Choose a stronger password with at least 6 characters.",
    "auth/operation-not-allowed": "Email and password sign-in is not enabled.",
    "auth/configuration-not-found": "Email and password sign-in isn't enabled yet.",
    "auth/too-many-requests": "Too many attempts. Please wait and try again.",
    "auth/network-request-failed": "Network unavailable. Check your connection and try again.",
    "auth/missing-email": "Enter your email address.",
    "auth/missing-password": "Enter your password.",
  };
  return messages[error?.code] || "We couldn't complete that request. Please try again.";
}

function setAuthFeedback(message, state = "error") {
  const feedback = document.querySelector("#auth-feedback");
  if (feedback) {
    feedback.textContent = message;
    feedback.dataset.state = state;
  }
}

async function handleAuthSubmit(form) {
  const formData = new FormData(form);
  const email = String(formData.get("email") || "").trim();
  const password = String(formData.get("password") || "");
  const submit = document.querySelector("#auth-submit");
  submit.disabled = true;
  setAuthFeedback("");

  try {
    if (!auth) {
      const error = new Error("Sign-in is unavailable.");
      error.code = "auth/unavailable";
      throw error;
    }
    if (authMode === "reset") {
      await sendPasswordResetEmail(auth, email);
      setAuthFeedback("If an account exists for this email, a reset link has been sent.", "success");
    } else if (authMode === "create") {
      await createUserWithEmailAndPassword(auth, email, password);
    } else {
      await signInWithEmailAndPassword(auth, email, password);
    }
  } catch (error) {
    console.error("Sign-in request failed:", error);
    setAuthFeedback(error.code === "auth/unavailable"
      ? "Sign-in is unavailable right now. Please try again later."
      : authErrorMessage(error));
  } finally {
    const currentSubmit = document.querySelector("#auth-submit");
    if (currentSubmit) {
      currentSubmit.disabled = false;
    }
  }
}

async function handleAction(action, target) {
  if (action === "home" || action === "back-home") {
    if (currentUser) {
      currentPage = "matches";
    } else {
      currentPage = "welcome";
    }
    render();
  } else if (action === "sign-in") {
    authMode = "sign-in";
    currentPage = "login";
    render();
  } else if (action === "create-account") {
    authMode = "create";
    currentPage = "login";
    render();
  } else if (action === "reset-password") {
    authMode = "reset";
    currentPage = "login";
    render();
  } else if (action === "logout") {
    if (auth) {
      try {
        await signOut(auth);
      } catch (error) {
        console.error("Sign-out failed:", error);
        showToast("We couldn't sign you out. Please try again.");
      }
    }
  } else if (action === "open-match" && currentUser) {
    selectedMatchId = target.dataset.matchId;
    currentPage = "detail";
    selectedMatchTab = "cloud-news";
    for (const result of Object.values(analysisStages)) {
      if (result.timerId !== null) {
        window.clearInterval(result.timerId);
      }
    }
    analysisMatchId = selectedMatchId;
    analysisStages = createAnalysisStages();
    currentAnalysis = null;
    render();
    loadMatchAndAnalyze(matches.find((item) => item.id === selectedMatchId));
  } else if (action === "back-matches" && currentUser) {
    analysisRequestId += 1;
    currentPage = "matches";
    render();
  } else if (action === "match-tab" && currentUser) {
    const validTabs = ["overview", "players", "cloud-news"];
    if (validTabs.includes(target.dataset.tab)) {
      selectedMatchTab = target.dataset.tab;
      render();
    }
  } else if (action === "filter-competition" && currentUser) {
    selectedCompetition = target.dataset.competition || "all";
    renderMatches();
  } else if (action === "filter-player" && currentUser) {
    selectedPlayer = target.dataset.player || "";
    renderMatches();
  } else if (action === "refresh-matches" && currentUser) {
    void loadBarcelonaMatches();
  } else if (
    (action === "retry-analysis-local" || action === "run-analysis-cloud") &&
    currentUser
  ) {
    const match = matches.find((item) => item.id === selectedMatchId);
    if (match?.loaded) {
      const source = action === "retry-analysis-local" ? "local" : "cloud";
      if (analysisMatchId !== match.id) {
        analysisRequestId += 1;
        analysisMatchId = match.id;
        analysisStages = createAnalysisStages();
      }
      const previousStage = analysisStages[source];
      if (previousStage.timerId !== null) {
        window.clearInterval(previousStage.timerId);
      }
      analysisStages[source] = createAnalysisStageState();
      render();
      void runAnalysisStage(source, match, analysisRequestId);
    }
  } else if (action === "retry-match" && currentUser) {
    const match = matches.find((item) => item.id === selectedMatchId);
    if (match) {
      match.loadError = "";
      loadMatchAndAnalyze(match);
    }
  } else if (action === "download-pdf" && currentUser) {
    const match = matches.find((item) => item.id === selectedMatchId);
    if (match?.loaded) {
      downloadMatchPDF(match);
    }
  }
}

function showToast(message) {
  let toast = document.querySelector(".toast");
  if (!toast) {
    toast = document.createElement("div");
    toast.className = "toast";
    toast.setAttribute("role", "alert");
    document.body.append(toast);
  }
  toast.textContent = message;
  window.setTimeout(() => toast?.remove(), 5000);
}

document.addEventListener("click", (event) => {
  const target = event.target.closest("[data-action]");
  if (!target) {
    return;
  }
  void handleAction(target.dataset.action, target);
});

root.addEventListener("submit", (event) => {
  if (event.target.id === "auth-form") {
    event.preventDefault();
    void handleAuthSubmit(event.target);
  }
});

root.addEventListener("input", (event) => {
  if (event.target.id === "player-search") {
    selectedPlayer = event.target.value;
    renderMatchList();
  }
});

window.addEventListener("online", () => void checkConnectivity());

window.addEventListener("offline", () => {
  const wasOnline = networkReachable;
  networkReachable = false;
  handleConnectivityChange(wasOnline);
});

window.setInterval(() => void checkConnectivity(), 5000);

if ("serviceWorker" in navigator) {
  navigator.serviceWorker.register("./service-worker.js").catch((error) => {
    console.warn("Offline app cache could not be registered:", error);
  });
}

render();
void checkConnectivity();