// The only cache managed here is this project's explicit offline installation.
const prefix='rendezvous-shell:'
const name=prefix+'/*REV*/'
const files=/*FILES*/
const scope=self.registration.scope
const paths=new Set(files.map(file=>new URL(file,scope).href))
self.addEventListener('install',e=>e.waitUntil((async()=>{
 const cache=await caches.open(name)
 await cache.addAll([...paths].map(url=>new Request(url,{cache:'reload'})))
 await self.skipWaiting()
})()))
self.addEventListener('activate',e=>e.waitUntil((async()=>{
 for(const key of await caches.keys())if(key.startsWith(prefix)&&key!==name)await caches.delete(key)
 await self.clients.claim()
})()))
self.addEventListener('fetch',event=>{
 if(event.request.method!=='GET')return
 const url=new URL(event.request.url)
 url.hash=''
 const key=url.href===scope?scope+'index.html':url.href
 if(paths.has(key))event.respondWith(caches.match(key,{cacheName:name}).then(hit=>hit||fetch(event.request)))
})
