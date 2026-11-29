const CACHE_NAME = "coach-stats-v57";
const FIREBASE_SDK_URLS = [
  "https://www.gstatic.com/firebasejs/13.4.0/firebase-app.js",
  "https://www.gstatic.com/firebasejs/13.4.0/firebase-app-check.js",
  "https://www.gstatic.com/firebasejs/13.4.0/firebase-auth.js",
  "https://www.gstatic.com/firebasejs/13.4.0/firebase-ai.js",
];
const SUPPORT_FILES = [
  "https://cdn.jsdelivr.net/npm/chart.js@4.4.7/dist/chart.umd.min.js",
  "https://cdn.jsdelivr.net/npm/jspdf@2.5.2/dist/jspdf.umd.min.js",
  "https://flagcdn.com/w80/ar.png",
  "https://flagcdn.com/w80/au.png",
  "https://flagcdn.com/w80/be.png",
  "https://flagcdn.com/w80/br.png",
  "https://flagcdn.com/w80/ch.png",
  "https://flagcdn.com/w80/de.png",
  "https://flagcdn.com/w80/dk.png",
  "https://flagcdn.com/w80/gb.png",
  "https://flagcdn.com/w80/fr.png",
  "https://flagcdn.com/w80/hr.png",
  "https://flagcdn.com/w80/is.png",
  "https://flagcdn.com/w80/jp.png",
  "https://flagcdn.com/w80/kr.png",
  "https://flagcdn.com/w80/ma.png",
  "https://flagcdn.com/w80/mx.png",
  "https://flagcdn.com/w80/ng.png",
  "https://flagcdn.com/w80/pe.png",
  "https://flagcdn.com/w80/pl.png",
  "https://flagcdn.com/w80/ru.png",
  "https://flagcdn.com/w80/se.png",
  "https://flagcdn.com/w80/sn.png",
  "https://flagcdn.com/w80/tn.png",
  "https://flagcdn.com/w80/uy.png",
  "https://crests.football-data.org/81.svg",
  "https://crests.football-data.org/109.svg",
];
const APP_FILES = [
  "./",
  "./index.html",
  "./style.css?v=28",
  "./app.js?v=54",
  "./firebase-config.js",
  "./assets/coach-stats-logo.svg",
  "./assets/stadium-hero.jpg",
  "./assets/tactical-backdrop.jpg",
  "./assets/match-arena.jpg",
  "./assets/blaugrana-stadium.jpg",
  "./assets/analytics-tunnel.jpg",
  "./assets/mourinho-4k.jpg",
  "./assets/football-players-4k.jpg",
];
const EXTERNAL_ORIGINS = new Set([
  "https://www.gstatic.com",
  "https://cdn.jsdelivr.net",
  "https://flagcdn.com",
  "https://crests.football-data.org",
  "https://commons.wikimedia.org",
  "https://thumb.wikimedia.org",
  "https://upload.wikimedia.org",
]);

self.addEventListener("install", (event) => {
  event.waitUntil(
    caches
      .open(CACHE_NAME)
      .then(async (cache) => {
        await cache.addAll(APP_FILES);
        await Promise.all(
          [...FIREBASE_SDK_URLS, ...SUPPORT_FILES].map((url) =>
            cache.add(url).catch((error) => {
              console.warn("Could not cache offline support file:", url, error);
            }),
          ),
        );
      })
      .then(() => self.skipWaiting()),
  );
});

self.addEventListener("activate", (event) => {
  event.waitUntil(
    caches
      .keys()
      .then((cacheNames) =>
        Promise.all(
          cacheNames
            .filter(
              (name) =>
                name.startsWith("coach-stats-") && name !== CACHE_NAME,
            )
            .map((name) => caches.delete(name)),
        ),
      )
      .then(() => self.clients.claim()),
  );
});

self.addEventListener("fetch", (event) => {
  const request = event.request;
  const requestUrl = new URL(request.url);
  if (
    request.method !== "GET" ||
    (requestUrl.origin !== self.location.origin &&
      !EXTERNAL_ORIGINS.has(requestUrl.origin))
  ) {
    return;
  }

  if (
    requestUrl.origin === "https://www.gstatic.com" &&
    requestUrl.pathname === "/generate_204"
  ) {
    return;
  }

  if (requestUrl.origin === self.location.origin) {
    event.respondWith(
      fetch(request)
        .then((response) => {
          if (response.ok) {
            const responseCopy = response.clone();
            caches.open(CACHE_NAME).then((cache) =>
              cache.put(request, responseCopy),
            );
          }
          return response;
        })
        .catch(() => caches.match(request)),
    );
    return;
  }

  event.respondWith(
    caches.match(request).then((cachedResponse) => {
      if (cachedResponse) {
        return cachedResponse;
      }

      return fetch(request).then((response) => {
        if (response.ok) {
          const responseCopy = response.clone();
          caches.open(CACHE_NAME).then((cache) =>
            cache.put(request, responseCopy),
          );
        }
        return response;
      });
    }),
  );
});