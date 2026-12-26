// Hält die App-Hülle auf dem Handy bereit, damit sie auch ohne oder mit schlechtem Netz startet.
// Die Daten selbst kommen live aus Firebase und werden dort zwischengespeichert.
// Bei jeder neuen Version der App den Cache-Namen hochzählen.
const CACHE='frahm-v29';
const PAGE='index.html';
const VENDOR=['firebase-app-compat-10.12.2.js','firebase-firestore-compat-10.12.2.js',
  'inter-400-latin.woff2','inter-500-latin.woff2','inter-600-latin.woff2','inter-700-latin.woff2',
  'fraunces-400-latin.woff2','fraunces-500-latin.woff2','fraunces-600-latin.woff2'].map(f=>'vendor/'+f);
const SHELL=[PAGE,'manifest.json','icon-192.png','icon-512.png'];
const PAGE_WAIT=2500; // so lange auf die neueste Seite warten, dann die gespeicherte zeigen

self.addEventListener('install',e=>{
  // cache:'reload' umgeht den Browser-Zwischenspeicher, damit nie eine alte Seite unter neuem Namen landet
  e.waitUntil(caches.open(CACHE).then(c=>Promise.all([
    c.addAll(SHELL.map(u=>new Request(u,{cache:'reload'}))),
    c.addAll(VENDOR)
  ])).then(()=>self.skipWaiting()));
});
self.addEventListener('activate',e=>{
  e.waitUntil(caches.keys().then(ks=>Promise.all(ks.filter(k=>k!==CACHE).map(k=>caches.delete(k)))).then(()=>self.clients.claim()));
});

// Nur gute Antworten aufheben: eine Fehlerseite darf die gespeicherte App nie ersetzen
async function keep(key,res){if(res.ok&&res.type==='basic'){const copy=res.clone();const c=await caches.open(CACHE);await c.put(key,copy)}return res}
async function saved(key){return (await caches.open(CACHE)).match(key)}

// Seite: neueste Fassung aus dem Netz, bei Funkloch oder Fehler die gespeicherte
async function page(event){
  const net=fetch(event.request.url,{cache:'no-cache',credentials:'same-origin'}).then(r=>keep(PAGE,r));
  event.waitUntil(net.catch(()=>{}));
  const old=await saved(PAGE);
  if(!old)return net;
  if(self.navigator.onLine===false){net.catch(()=>{});return old}
  const wait=new Promise(r=>setTimeout(()=>r(old),PAGE_WAIT));
  return Promise.race([net.then(r=>r.ok?r:old).catch(()=>old),wait]);
}
// Fremddateien tragen ihre Version im Namen und ändern sich nie: erst der Speicher, dann das Netz
async function fixed(req){return (await saved(req))||keep(req,await fetch(req))}
// Alles andere: Netz zuerst, sonst Speicher
async function fresh(req){try{return await keep(req,await fetch(req))}catch(err){const c=await saved(req);if(c)return c;throw err}}

self.addEventListener('fetch',e=>{
  const u=new URL(e.request.url);
  if(e.request.method!=='GET'||u.origin!==location.origin)return;
  if(e.request.mode==='navigate'&&/\/(index\.html)?$/.test(u.pathname))e.respondWith(page(e));
  else if(u.pathname.includes('/vendor/'))e.respondWith(fixed(e.request));
  else e.respondWith(fresh(e.request));
});

// Push-Nachrichten vom GitHub-Dienst (.github/push/send.mjs)
self.addEventListener('push',e=>{
  let d={};try{d=e.data?e.data.json():{}}catch(x){d={body:e.data&&e.data.text()}}
  e.waitUntil(self.registration.showNotification(d.title||'Frahm',{body:d.body||'',tag:d.tag,icon:'icon-192.png',badge:'icon-192.png',data:{url:d.url||'./'}}));
});
self.addEventListener('notificationclick',e=>{
  e.notification.close();
  const url=new URL((e.notification.data&&e.notification.data.url)||'./',self.registration.scope).href;
  e.waitUntil(self.clients.matchAll({type:'window',includeUncontrolled:true}).then(cs=>{
    const c=cs.find(x=>x.url.startsWith(self.registration.scope));
    if(c){c.navigate&&c.url!==url&&c.navigate(url);return c.focus()}
    return self.clients.openWindow(url);
  }));
});
