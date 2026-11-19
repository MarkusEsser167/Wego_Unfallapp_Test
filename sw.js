// Eigener Cache-Name: Test und Produktiv liegen auf derselben Origin
// (markusesser167.github.io) und teilen sich den Cache-Speicher.
const CACHE = 'wego-unfallapp-test-v10';
const CACHE_PREFIX = 'wego-unfallapp-test-';
const FILES = [
  './',
  './index.html',
  './manifest.json',
  './icon-192.png',
  './icon-512.png',
  './ndl.json',
  './stapler.json',
  // Ohne diese beiden Dateien laesst sich offline kein Bericht erzeugen:
  // jsPDF baut das PDF, JSZip das Word-Dokument.
  './lib/jspdf.umd.min.js',
  './lib/jszip.min.js'
];

self.addEventListener('install', e => {
  e.waitUntil(
    caches.open(CACHE).then(c => c.addAll(FILES)).then(() => self.skipWaiting())
  );
});

self.addEventListener('activate', e => {
  e.waitUntil(
    caches.keys().then(keys =>
      // Nur eigene Altbestaende loeschen - sonst nimmt diese App der
      // Produktivversion auf demselben Geraet die Offlinefaehigkeit.
      Promise.all(keys.filter(k => k.indexOf(CACHE_PREFIX) === 0 && k !== CACHE)
                      .map(k => caches.delete(k)))
    ).then(() => self.clients.claim())
  );
});

self.addEventListener('fetch', e => {
  // Stammdaten immer zuerst aus dem Netz holen, damit Aenderungen an
  // ndl.json und stapler.json ohne neue App-Version ankommen; offline
  // aus dem Cache.
  // In der TESTVERSION zusaetzlich die App selbst netzwerk-zuerst holen:
  // sonst liefert der Cache nach jeder Aenderung weiter den alten Stand
  // und man testet unbemerkt gegen eine veraltete Fassung. Offline
  // greift wie gehabt der Cache. In der Produktivfassung bleibt es bei
  // Cache-zuerst - dort zaehlt Startgeschwindigkeit und Offlinebetrieb.
  const netzZuerst =
        e.request.mode === 'navigate'
     || e.request.url.indexOf('index.html') !== -1
     || e.request.url.indexOf('ndl.json') !== -1
     || e.request.url.indexOf('stapler.json') !== -1;
  if (netzZuerst) {
    e.respondWith(
      fetch(e.request).then(r => {
        const copy = r.clone();
        caches.open(CACHE).then(c => c.put(e.request, copy));
        return r;
      }).catch(() => caches.match(e.request))
    );
    return;
  }
  e.respondWith(
    caches.match(e.request).then(r => r || fetch(e.request))
  );
});

// ═══════════════════════════════
// BACKGROUND SYNC (B4)
// Das ist der Teil, der die Zusage "Versand erfolgt automatisch" auch dann
// einloest, wenn der Fahrer die App laengst geschlossen hat: Das System weckt
// den Service Worker, sobald das Geraet wieder Netz hat.
// ═══════════════════════════════
const MAIL_URL = 'https://script.google.com/macros/s/AKfycbyD9ceTeu8s7P3-NYL4_Kt1eetxPiVuiO3L6ySOsjb3vJr0Kh7L5XRWyXQXK02Mhzxq/exec';
const WS_DB = 'wego-unfallapp', WS_STORE = 'warteschlange';

function wsDb() {
  return new Promise((ok, fehler) => {
    const r = indexedDB.open(WS_DB, 2);
    r.onupgradeneeded = () => {
      ['fahrzeuge', 'warteschlange', 'entwurf'].forEach(s => {
        if (!r.result.objectStoreNames.contains(s)) r.result.createObjectStore(s);
      });
    };
    r.onsuccess = () => ok(r.result);
    r.onerror   = () => fehler(r.error);
  });
}

async function wsSenden() {
  const db = await wsDb();
  const eintraege = await new Promise(ok => {
    const os = db.transaction(WS_STORE, 'readonly').objectStore(WS_STORE);
    const rk = os.getAllKeys(), rv = os.getAll();
    let k = null, v = null;
    const fertig = () => { if (k && v) ok(k.map((s, i) => ({ k: s, v: v[i] }))); };
    rk.onsuccess = () => { k = rk.result; fertig(); };
    rv.onsuccess = () => { v = rv.result; fertig(); };
    os.transaction.onerror = () => ok([]);
  });

  for (const e of eintraege) {
    const resp = await fetch(MAIL_URL, {
      method: 'POST', headers: { 'Content-Type': 'text/plain' },
      body: e.v.payload, redirect: 'follow'
    });
    // Wirft die Anfrage, bricht waitUntil ab und das System versucht es
    // spaeter erneut - genau das soll passieren.
    if (!resp.ok) throw new Error('Versand fehlgeschlagen');
    await new Promise(ok => {
      const r = db.transaction(WS_STORE, 'readwrite').objectStore(WS_STORE).delete(e.k);
      r.onsuccess = () => ok(); r.onerror = () => ok();
    });
  }
}

self.addEventListener('sync', e => {
  if (e.tag === 'unfallbericht') e.waitUntil(wsSenden());
});
