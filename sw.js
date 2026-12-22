const CACHE_NAME = "ai-team-5-v48";
const APP_FILES = ["./", "./index.html", "./manifest.json", "./icon.svg"];

self.addEventListener("install", event => {
  event.waitUntil(
    caches.open(CACHE_NAME).then(cache => cache.addAll(APP_FILES))
  );
  self.skipWaiting();
});

self.addEventListener("activate", event => {
  event.waitUntil((async () => {
    const keys = await caches.keys();
    await Promise.all(keys.filter(key => key !== CACHE_NAME).map(key => caches.delete(key)));
    await self.clients.claim();
  })());
});

self.addEventListener("fetch", event => {
  const request = event.request;

  // Receive text and links shared from other Android apps through the installed PWA.
  if (request.method === "POST" && new URL(request.url).origin === self.location.origin &&
      new URL(request.url).pathname.endsWith("/share-target/")) {
    event.respondWith((async () => {
      try {
        const formData = await request.formData();
        const target = new URL("./", self.registration.scope);
        for (const key of ["sharedTitle", "sharedText", "sharedUrl"]) {
          const value = formData.get(key);
          if (typeof value === "string" && value.trim()) target.searchParams.set(key, value.trim().slice(0, 12000));
        }
        return Response.redirect(target.toString(), 303);
      } catch (error) {
        const target = new URL("./", self.registration.scope);
        target.searchParams.set("shareError", "1");
        return Response.redirect(target.toString(), 303);
      }
    })());
    return;
  }
  if (request.method !== "GET" || new URL(request.url).origin !== self.location.origin) return;

  // Always check the network first for page navigation so GitHub Pages updates
  // appear promptly. Keep the last cached page as an offline fallback.
  if (request.mode === "navigate") {
    event.respondWith((async () => {
      try {
        const response = await fetch(request, { cache: "no-store" });
        if (response.ok) {
          const cache = await caches.open(CACHE_NAME);
          await cache.put("./index.html", response.clone());
        }
        return response;
      } catch (error) {
        return (await caches.match(request)) || (await caches.match("./index.html"));
      }
    })());
    return;
  }

  // Static app assets can use the cache, with network fallback.
  event.respondWith((async () => {
    const cached = await caches.match(request);
    if (cached) return cached;
    try {
      const response = await fetch(request);
      if (response.ok) {
        const cache = await caches.open(CACHE_NAME);
        await cache.put(request, response.clone());
      }
      return response;
    } catch (error) {
      return caches.match("./index.html");
    }
  })());
});
