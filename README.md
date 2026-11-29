# Coach Stats

Coach Stats is a plain HTML, CSS, and JavaScript coaching dashboard. It provides
email/password sign-in, a match list, match details with charts, and hybrid
cloud/on-device analysis.
The welcome page presents football analytics for teams and players, with
photographs of José Mourinho and a football match.
The Coach Stats emblem is a custom 4K-sized SVG vector, so it remains sharp at
any display resolution.

## Firebase setup

The app loads Firebase client configuration from `firebase-config.js`. This file
is ignored by Git. For local setup, copy `firebase-config.example.js` to
`firebase-config.js` and fill it with the web app configuration from Firebase
Console. The app uses email/password authentication and Firebase AI Logic with
`GoogleAIBackend` and `gemini-flash-lite-latest`.

For GitHub Pages, add these repository Actions secrets so the deployment
workflow can generate `firebase-config.js` without committing the values:
`FIREBASE_API_KEY`, `FIREBASE_AUTH_DOMAIN`, `FIREBASE_PROJECT_ID`,
`FIREBASE_STORAGE_BUCKET`, `FIREBASE_MESSAGING_SENDER_ID`, `FIREBASE_APP_ID`,
`FIREBASE_MEASUREMENT_ID`, and `APP_CHECK_SITE_KEY`.

These are public Firebase/reCAPTCHA client identifiers, not server secrets. A
static site must send them to the browser, so they will be visible in the
published app even though they are not stored in the repository. Do not put
private service-account keys or a direct Gemini API key in this app. Restrict
the Firebase API key to the required APIs and web referrers. Enable
email/password sign-in and add `itsazizbob-max.github.io` to Firebase Auth's
authorized domains and the reCAPTCHA/App Check allowed domains.

App Check debug mode is enabled only on `localhost` and `127.0.0.1`. Register
the browser-generated debug token in Firebase Console for local testing only;
never store that token in the repository.

For Cloud HTTP errors, the app displays the Firebase server reason when
available, with API keys and bearer/JWT tokens redacted. For HTTP 401, use that
message to check the production App Check provider/site key and Firebase API
key restrictions. Do not copy or share request headers or App Check tokens.

## Run locally

From this directory, start a static server:

```sh
Copy-Item firebase-config.example.js firebase-config.js
# Fill firebase-config.js with your Firebase web app and App Check site values.
python -m http.server 8000 --bind 127.0.0.1
```

Open `http://127.0.0.1:8000` in a supported desktop Chrome browser. The service
worker caches the app shell, Firebase SDK modules, Chart.js, jsPDF, team flags,
and the FC Barcelona and Juventus crests. Other mapped club crests are cached
after they load. Reload once after the service worker's first install.

Club crests are loaded from football-data.org's public crest CDN for mapped
Spanish league clubs and major European sides; flags remain in use for national
teams. Unknown or unavailable crests fall back to the team's initials.

## Welcome page photos

The welcome-page José Mourinho photo is the 4096 × 2731 public-domain image
“Fenerbahce manager Jose Mourinho and Ali Koç, June 2024” by Hilmi Hacaloğlu,
from [Wikimedia Commons](https://commons.wikimedia.org/wiki/File:Fenerbahce_manager_Jose_Mourinho_and_Ali_Ko%C3%A7,_June_2024.jpg)
([source credit](https://www.voaturkce.com/a/7639748.html)).
The players photo is “Algérie - Arménie - 20140531 - Yacine Brahimi (Alg) face à
Taron Voskanyan (Arm)” by Clément Bucco-Lechat, used under
[CC BY-SA 4.0](https://creativecommons.org/licenses/by-sa/4.0/)
([Wikimedia Commons file](https://commons.wikimedia.org/wiki/File:Alg%C3%A9rie_-_Arm%C3%A9nie_-_20140531_-_Yacine_Brahimi_(Alg)_face_%C3%A0_Taron_Voskanyan_(Arm).jpg)).

Player portraits are looked up by name through the Wikimedia Commons API when
the **Players** tab opens. Results must include the player's name in the file
title or Commons metadata; photos link to their Commons file page, with creator
and license information available on hover. Initials remain visible when no
matching photo is found. Successful and empty lookups are cached in local
storage, and loaded thumbnails are cached by the service worker.

## Match data and analysis

The app loads France fixtures from the 2018 and 2022 FIFA World Cup datasets
hosted by StatsBomb Open Data. Fixture lists are cached in local storage. When a
match is opened, its StatsBomb event and lineup files are used to calculate
shots, xG, pass totals, pass accuracy, and player goals/shots/passes. The
France–Croatia 2018 final retains the supplied verified team totals
(4–2, xG 1.10–1.48, shots 8–15, passes 292–554, accuracy 69.2%–80.9%,
possession 39%–61%). For other matches, possession is an explicitly labelled
estimate derived from event timestamps, not an official broadcast stat.

Competition filters and the France player list are in the sidebar. Match lists,
France rosters, opened match statistics, and player totals are cached locally
for offline review. A match's detailed event data must be loaded at least once
while online before its stats can be available offline.

Opening a fixture automatically opens its **Analysis** page after the match
data is ready. The app warms the on-device model while match data loads and
generates a short local report with strengths, weaknesses, and one tactical
recommendation. It requests JSON grounded only in the supplied match numbers,
limited to 50 words with a 300-second timeout. English expected inputs and
outputs are configured for local inference. A separate **Get full analysis**
button starts the independent Cloud Coach Action Plan using
`gemini-flash-lite-latest`; it uses the match data
directly and does not depend on the local report. The Cloud plan adds key
players, a player to watch, key moments, where to attack, a training plan, and
changes for the next match. Each stage reports its own error and offers Retry.

The full Cloud response includes strengths, weaknesses, tactical advice, key
players, a player to watch, key moments, where to attack, a training plan, and
changes for the next match. JSON is parsed before display; only populated
fields are rendered in designed cards. Key-stat chips use numeric match data,
not model-generated prose. Source badges reflect the strict on-device and
Cloud inference modes; unavailable routes report an error rather than silently
switching models. No direct Gemini API or direct browser `LanguageModel` calls
are used.

The Analysis page runs the on-device report automatically and lets users
request the full Cloud plan independently. The match navigation also includes
**Match** and **Players**.
**Download PDF** exports match stats, available player stats, chart images and
explanations, and any completed local and Cloud analysis.
