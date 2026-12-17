// Service worker do módulo docente (D112): guarda a página, o Python e as bibliotecas para
// funcionar sem internet depois da primeira visita. Só registrado em https (GitHub Pages).
"use strict";

const CACHE = "fadconta-docente-docente-v1.3.2";
const PAGINA = ["./", "index.html", "app.js", "estilo.css", "py.zip", "regras.json", "versao.json", "manifest.webmanifest", "icone.svg", "ajuda.html", "logo-ufv-crp.png", "sobre.html", "resolucao.json", "resolucao-consu-03-2023.pdf"];
// Endereços com versão fixa: não mudam dentro de uma versão do site, então servem do cache
// primeiro. O Pyodide vem da pasta pyodide/ do próprio site, ou do CDN num build de teste.
const FIXOS = [new URL("pyodide/", self.location).href, "https://cdn.jsdelivr.net/pyodide/"];

self.addEventListener("install", (ev) => {
  ev.waitUntil(caches.open(CACHE).then((c) => c.addAll(PAGINA)).then(() => self.skipWaiting()));
});

self.addEventListener("activate", (ev) => {
  ev.waitUntil(
    caches
      .keys()
      .then((nomes) => Promise.all(nomes.filter((n) => n.startsWith("fadconta-docente-") && n !== CACHE).map((n) => caches.delete(n))))
      .then(() => self.clients.claim())
  );
});

self.addEventListener("fetch", (ev) => {
  const req = ev.request;
  if (req.method !== "GET") return;
  const fixo = FIXOS.some((p) => req.url.startsWith(p));
  if (fixo) {
    ev.respondWith(
      caches.match(req).then(
        (r) =>
          r ||
          fetch(req).then((resp) => {
            if (resp.ok) caches.open(CACHE).then((c) => c.put(req, resp.clone()));
            return resp;
          })
      )
    );
  } else if (new URL(req.url).origin === self.location.origin) {
    // A página: da rede, para pegar a versão nova; sem rede, do cache.
    ev.respondWith(
      fetch(req)
        .then((resp) => {
          if (resp.ok) caches.open(CACHE).then((c) => c.put(req, resp.clone()));
          return resp;
        })
        .catch(() => caches.match(req))
    );
  }
});
