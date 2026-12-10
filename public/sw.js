const BUILD_HASH = "__BUILD_HASH__";
const SHELL_CACHE = `migan-shell-${BUILD_HASH}`;
const SHELL_ASSETS = /* __PRECACHE_MANIFEST__ */ ["./", "./index.html", "./manifest.webmanifest"];

self.addEventListener("install", (event) => {
  event.waitUntil(
    caches.open(SHELL_CACHE).then((cache) => cache.addAll(SHELL_ASSETS)).then(() => self.skipWaiting())
  );
});

self.addEventListener("activate", (event) => {
  event.waitUntil(
    caches.keys().then((keys) =>
      Promise.all(keys.filter((k) => k.startsWith("migan-shell-") && k !== SHELL_CACHE).map((k) => caches.delete(k)))
    ).then(() => self.clients.claim())
  );
});

self.addEventListener("fetch", (event) => {
  const { request } = event;
  if (request.method !== "GET") return;
  const url = new URL(request.url);
  if (url.origin !== self.location.origin) return;
  if (url.pathname.endsWith(".onnx")) return;

  event.respondWith(
    caches.match(request).then((cached) => {
      if (cached) return cached;
      return fetch(request)
        .then((res) => {
          const ctype = res.headers.get("content-type") || "";
          const isAssetOrOrt =
            url.pathname.includes("/assets/") ||
            url.pathname.includes("/ort/") ||
            url.pathname.includes("/icons/") ||
            url.pathname.includes("/samples/");
          const validAsset = isAssetOrOrt && !ctype.includes("text/html");
          const validHtml = (url.pathname.endsWith(".html") || url.pathname.endsWith("/")) && ctype.includes("text/html");
          if (res.ok && (validAsset || validHtml)) {
            const clone = res.clone();
            caches.open(SHELL_CACHE).then((cache) => cache.put(request, clone)).catch(() => {});
          }
          return res;
        })
        .catch(() => {
          if (request.mode === "navigate") {
            return caches.match("./index.html").then(
              (fallback) => fallback || new Response("Offline and not cached", { status: 503, statusText: "Service Unavailable" })
            );
          }
          return new Response("Offline and not cached", { status: 503, statusText: "Service Unavailable" });
        });
    })
  );
});
