# Coach Stats

Coach Stats is a plain HTML, CSS, and JavaScript football analytics dashboard. It provides email/password sign-in, an FC Barcelona Match Centre powered by StatsBomb Open Data, HiDPI Chart.js telemetry, player statistics with portraits, and hybrid on-device + Cloud tactical AI coaching plans.

The welcome page pairs football analytics highlights with photographs of José Mourinho and on-pitch match action, and the Coach Stats emblem is a custom 4K-sized SVG shield (`assets/coach-stats-logo.svg`) that stays sharp at any display resolution.

## UI/UX & Visual Assets

- **Eye-Friendly Broadcast Theme (`style.css`)**: Deep slate-obsidian frosted surfaces (`rgba(14, 23, 42, 0.92)`), warm-white primary typography (`#f3f6fc`), lifted muted labels (`#b0bfd4`), and vivid cobalt (`#4f8df9`), crimson (`#f45b78`), emerald (`#34d399`), amber (`#fbbf24`), and violet (`#b69eff`) accents.
- **Responsive Layout**: Adapts smoothly from `320px` mobile screens to `1440px+` widescreen/4K monitors, including a 1–3 column fixture grid, sticky filter sidebar, scrollable match tabs, and a 12-column Bento Cloud War Room.
- **Background & Editorial Imagery (`assets/`)**:
  - `assets/tactical-backdrop.jpg` — global obsidian stadium and geometric pitch backdrop.
  - `assets/blaugrana-stadium.jpg` — cobalt and garnet floodlit stadium hero for the Welcome and Match Centre headers.
  - `assets/analytics-tunnel.jpg` — stadium tunnel analytics backdrop for the Sign-in stage and Cloud War Room banner.
  - `assets/match-arena.jpg` — VIP match-night stadium backdrop for the Match Detail scoreboard.
  - `assets/stadium-hero.jpg`, `assets/mourinho-4k.jpg`, and `assets/football-players-4k.jpg` — additional stadium and welcome-page visuals.
  - `assets/coach-stats-logo.svg` — 4K-scalable vector shield crest.

## Firebase Setup

The app loads Firebase client configuration from `firebase-config.js`. This file is ignored by Git. For local setup, copy `firebase-config.example.js` to `firebase-config.js` and fill it with the web app configuration from Firebase Console. The app uses email/password authentication and Firebase AI Logic with `GoogleAIBackend` and `gemini-flash-lite-latest`.

For GitHub Pages, add these repository Actions secrets so the deployment workflow can generate `firebase-config.js` without committing the values:
`FIREBASE_API_KEY`, `FIREBASE_AUTH_DOMAIN`, `FIREBASE_PROJECT_ID`, `FIREBASE_STORAGE_BUCKET`, `FIREBASE_MESSAGING_SENDER_ID`, `FIREBASE_APP_ID`, `FIREBASE_MEASUREMENT_ID`, and `APP_CHECK_SITE_KEY`.

These are public Firebase/reCAPTCHA client identifiers, not server secrets. A static site must send them to the browser, so they will be visible in the published app even though they are not stored in the repository. Do not put private service-account keys or a direct Gemini API key in this app. Restrict the Firebase API key to the required APIs and web referrers. Enable email/password sign-in and add `itsazizbob-max.github.io` to Firebase Auth's authorized domains and the reCAPTCHA/App Check allowed domains.

App Check debug mode is enabled only on `localhost` and `127.0.0.1`. Register the browser-generated debug token in Firebase Console for local testing only; never store that token in the repository.

For Cloud HTTP errors, the app displays the Firebase server reason when available, with API keys and bearer/JWT tokens redacted. For `Firebase App Check token is invalid` (HTTP 401), confirm `APP_CHECK_SITE_KEY` exactly matches the reCAPTCHA Enterprise site key registered for the same Firebase Web app and project. Updating the GitHub Actions secret requires rerunning the Pages deployment. Do not copy or share request headers or App Check tokens.

## Run Locally

From this directory, start a static server:

```sh
Copy-Item firebase-config.example.js firebase-config.js
# Fill firebase-config.js with your Firebase web app and App Check site values.
python -m http.server 8000 --bind 127.0.0.1
```

Open `http://127.0.0.1:8000` in a supported desktop Chrome browser. The service worker caches the app shell, local stadium and logo assets, Firebase SDK modules, Chart.js, jsPDF, team flags, and the FC Barcelona and Juventus crests. Other mapped club crests are cached after they load. Reload once after the service worker's first install (`Ctrl + Shift + R`).

Club crests are loaded from `football-data.org`'s public crest CDN for mapped Spanish league clubs and major European sides; flags remain in use for national teams. Unknown or unavailable crests fall back to styled club initials.

## Welcome Page Photos

The welcome-page José Mourinho photo is the 4096 × 2731 public-domain image “Fenerbahce manager Jose Mourinho and Ali Koç, June 2024” by Hilmi Hacaloğlu, from [Wikimedia Commons](https://commons.wikimedia.org/wiki/File:Fenerbahce_manager_Jose_Mourinho_and_Ali_Ko%C3%A7,_June_2024.jpg) ([source credit](https://www.voaturkce.com/a/7639748.html)).
The players photo is “Algérie - Arménie - 20140531 - Yacine Brahimi (Alg) face à Taron Voskanyan (Arm)” by Clément Bucco-Lechat, used under [CC BY-SA 4.0](https://creativecommons.org/licenses/by-sa/4.0/) ([Wikimedia Commons file](https://commons.wikimedia.org/wiki/File:Alg%C3%A9rie_-_Arm%C3%A9nie_-_20140531_-_Yacine_Brahimi_(Alg)_face_%C3%A0_Taron_Voskanyan_(Arm).jpg)).

Player portraits are looked up by name through the Wikimedia Commons API when the **Players** tab opens. Results must include the player's name in the file title or Commons metadata; photos link to their Commons file page, with creator and license information available on hover. Initials remain visible when no matching photo is found. Successful and empty lookups are cached in local storage, and loaded thumbnails are cached by the service worker.

## Match Data, Charts & Hybrid Analysis

The app loads FC Barcelona fixtures from StatsBomb Open Data across La Liga (`competition_id: 11`, seasons `2018/2019`, `2019/2020`, `2020/2021`) and UEFA Champions League (`competition_id: 16`, seasons `2008/2009`, `2010/2011`, `2014/2015`), with the 2015 Champions League Final (`Juventus 1–3 Barcelona`) included as an offline fallback. Fixture lists are cached in local storage (`coach-stats-barca-matches-v1`). When a match is opened, its StatsBomb event and lineup files are used to calculate goals, shots, shots on target, xG, pass totals, pass accuracy, possession estimates (derived from event timestamps), and player totals.

Competition filters and the FC Barcelona player search filter are in the sidebar. Match lists, initial Barça rosters, opened match statistics, and player totals are cached locally for offline review. A match's detailed event data must be loaded at least once while online before its stats can be available offline.

The **Match** tab displays Quick Stats, Head-to-Head dominance bars, and 7 HiDPI Chart.js charts (6-Axis Tactical DNA Radar, xG, Shots, Passes Attempted, Pass Accuracy, Possession Doughnut, and Attacking Conversion).

Opening a fixture automatically opens its **Analysis** page after match data is ready:
- **Quick hybrid analysis**: Tries Gemini Nano on-device first, allowing up to 400 seconds each for local model warm-up and generation. Its instruction prompt is under 50 words, and overlong responses are trimmed to a 50-word limit. If local initialization or generation fails, it automatically requests the same short summary from Firebase AI Logic Cloud when online; offline, it reports the local failure. The summary (`matchNarrative`, `strengths`, `weaknesses`, `keyObservation`, `tacticalAdvice`) appears in a Tactical Pulse Bento grid alongside computed efficiency metrics and On-Pitch Leaders.
- **Full Cloud analysis**: Triggered independently via **Get full analysis** using `gemini-flash-lite-latest`. It renders the **Kotch Cloud War Room** banner and 12-column Bento grid with an interactive SVG Attack Zone pitch diagram, Player to Watch spotlight, Difference Makers, Match Turning Points timeline, Training Blueprint, and Next-Match Blueprint.
- **Download PDF**: Exports match stats, player stats, dark-backed HiDPI chart images and explanations, and any completed local and Cloud analysis.
