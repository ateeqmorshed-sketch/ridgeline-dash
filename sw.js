/* Ridgeline Dash service worker. V is stamped by assemble.py from the app version and build time (source: sw.src.js), so every build
   gets fresh caches. A new worker waits until the page says {skip:true} (the driver tapped "Update ready"), so the dash never changes under a drive.
   What it keeps: the app page (so the dash starts with no internet), the CDN libraries and fonts,
   and map tiles the driver has already looked at (never prefetched: OpenStreetMap tile policy).
   What it never touches: POSTs (Claude), weather, Overpass and routing requests. */
var V='v3.6.0-202612272343',SHELL='rd3-shell-'+V,LIBS='rd3-libs-'+V,TILES='rd3-tiles',MAX_TILES=1500,WEEK=7*24*3600*1000;
var LIB_HOSTS={'cdnjs.cloudflare.com':1,'cdn.jsdelivr.net':1,'unpkg.com':1};
/* the theme fonts: our own files beside the page (fonts/*.woff2), saved with the page so every theme has its type with no internet */
var FONTS=["fonts/barlow-condensed-latin-600-normal.woff2", "fonts/barlow-condensed-latin-700-italic.woff2", "fonts/barlow-condensed-latin-700-normal.woff2", "fonts/inter-latin-wght-normal.woff2", "fonts/kanit-latin-600-italic.woff2", "fonts/kanit-latin-800-italic.woff2", "fonts/nunito-latin-wght-normal.woff2", "fonts/orbitron-latin-wght-normal.woff2", "fonts/rajdhani-latin-500-normal.woff2", "fonts/rajdhani-latin-600-normal.woff2", "fonts/rajdhani-latin-700-normal.woff2", "fonts/roboto-mono-latin-wght-normal.woff2", "fonts/roboto-slab-latin-wght-normal.woff2", "fonts/rye-latin-400-normal.woff2"];
var PRECACHE_LIBS=[
  'https://cdnjs.cloudflare.com/ajax/libs/leaflet/1.9.4/leaflet.min.js',
  'https://cdnjs.cloudflare.com/ajax/libs/leaflet/1.9.4/leaflet.min.css'
];
/* libraries the modules load only when first used (3D map, offline map reader, QR code): fetched once in the background after
   install so they are there on a drive with no hotspot, without delaying or failing the install itself */
var LAZY_LIBS=[
  'https://unpkg.com/maplibre-gl@5.24.2/dist/maplibre-gl.js',
  'https://unpkg.com/maplibre-gl@5.24.2/dist/maplibre-gl.css',
  'https://unpkg.com/pmtiles@4.5.0/dist/pmtiles.js',
  'https://cdnjs.cloudflare.com/ajax/libs/qrcodejs/1.0.0/qrcode.min.js'
];
function keepLazy(){
  return caches.open(LIBS).then(function(c){
    return LAZY_LIBS.reduce(function(p,u){return p.then(function(){return keepLib(c,u);});},Promise.resolve());
  }).catch(function(){});
}
function keepLib(c,url){
  return c.match(url).then(function(hit){
    if(hit)return null;
    return fetch(url,{mode:'cors',credentials:'omit'}).then(function(res){if(res&&res.ok)return c.put(url,res);}).catch(function(){});
  });
}
self.addEventListener('install',function(e){
  e.waitUntil(Promise.all([
    caches.open(SHELL).then(function(c){
      /* one by one, so a missing icon cannot stop the page itself from being saved */
      return Promise.all(['./','manifest.webmanifest','icon-192.png','icon-512.png'].concat(FONTS).map(function(u){return c.add(u).catch(function(){});}));
    }),
    caches.open(LIBS).then(function(c){return Promise.all(PRECACHE_LIBS.map(function(u){return keepLib(c,u);}));})
  ]).catch(function(){}));
});
self.addEventListener('activate',function(e){
  e.waitUntil(caches.keys().then(function(ks){
    return Promise.all(ks.map(function(k){return k!==SHELL&&k!==LIBS&&k!==TILES&&(k.indexOf('rd3-')===0||k.indexOf('rd2-')===0)?caches.delete(k):null;}));
  }).then(function(){return self.clients.claim();}).then(function(){keepLazy();}));       /* not waited for */
});
/* the page tells us which library files it actually loaded (also ones added by later builds), so they are kept too */
self.addEventListener('message',function(e){
  var list=e.data&&e.data.cache;
  if(e.data&&e.data.skip){self.skipWaiting();return;}
  if(e.data&&e.data.lazy){var lz=keepLazy();if(e.waitUntil)e.waitUntil(lz);}
  if(!Array.isArray(list))return;
  var job=caches.open(LIBS).then(function(c){
    return Promise.all(list.slice(0,40).map(function(u){
      try{var h=new URL(u).hostname;if(!LIB_HOSTS[h])return null;}catch(x){return null;}
      return keepLib(c,u);
    }));
  }).catch(function(){});
  if(e.waitUntil)e.waitUntil(job);
});
function offline(){return new Response('Ridgeline Dash is not saved on this stereo yet. Connect the hotspot and reload once.',{status:503,headers:{'Content-Type':'text/plain; charset=utf-8'}});}
/* the app page: try the network for 4 s (so updates arrive), otherwise start from the saved copy */
function netFirst(req){
  return new Promise(function(resolve){
    var done=false;
    function fromCache(final){
      caches.match(req,{ignoreSearch:true}).then(function(r){return r||(req.mode==='navigate'?caches.match('./'):null);}).then(function(r){
        if(done)return;
        if(r){done=true;resolve(r);}else if(final){done=true;resolve(offline());}
      }).catch(function(){if(!done&&final){done=true;resolve(offline());}});
    }
    var timer=setTimeout(function(){fromCache(false);},4000);
    fetch(req).then(function(res){
      clearTimeout(timer);
      if(res&&res.ok){var cp=res.clone();caches.open(SHELL).then(function(c){return c.put(req,cp);}).catch(function(){});}
      if(!done){done=true;resolve(res);}
    }).catch(function(){clearTimeout(timer);fromCache(true);});
  });
}
/* libraries and fonts: answer from the saved copy at once, refresh it in the background */
function staleFirst(req,name){
  return caches.open(name).then(function(c){
    return c.match(req.url).then(function(hit){
      var net=fetch(req).then(function(res){if(res&&(res.ok||res.type==='opaque'))c.put(req.url,res.clone()).catch(function(){});return res;});
      if(hit){net.catch(function(){});return hit;}
      return net;
    });
  });
}
/* map tiles: keep only tiles the driver has actually looked at, newest 1500, refreshed after a week */
function tile(req){
  return caches.open(TILES).then(function(c){
    return c.match(req.url).then(function(hit){
      /* our own time stamp: the Date header of a cross-origin tile cannot be read, which made every saved tile look expired */
      var at=hit?+(hit.headers.get('x-rd-at')||0):0,age=hit?Date.now()-at:0;
      if(hit&&at>0&&age>=0&&age<WEEK)return hit;
      return fetch(req).then(function(res){
        if(res&&res.ok){
          var cp=res.clone();
          cp.blob().then(function(b){
            var h=new Headers();h.set('content-type',cp.headers.get('content-type')||'image/png');h.set('x-rd-at',String(Date.now()));
            return c.put(req.url,new Response(b,{status:200,headers:h}));
          }).then(function(){return c.keys();}).then(function(ks){
            for(var i=0;i<ks.length-MAX_TILES;i++)c.delete(ks[i]);
          }).catch(function(){});
        }
        return res;
      }).catch(function(){if(hit)return hit;throw new Error('offline');});
    });
  });
}
self.addEventListener('fetch',function(e){
  var req=e.request;
  if(req.method!=='GET')return;                       /* Claude API posts go straight to the network */
  var u;try{u=new URL(req.url);}catch(x){return;}
  if(u.hostname==='tile.openstreetmap.org'){e.respondWith(tile(req));return;}
  if(u.hostname==='tiles.maps.eox.at'){e.respondWith(tile(req));return;}
  if(LIB_HOSTS[u.hostname]){e.respondWith(staleFirst(req,LIBS));return;}
  if(u.origin===self.location.origin&&/\/fonts\/[^\/]+\.woff2$/.test(u.pathname)){e.respondWith(staleFirst(req,SHELL));return;}   /* a font file never changes under its name: saved copy first */
  if(u.origin===self.location.origin){e.respondWith(netFirst(req));return;}
  /* open-meteo, overpass, anthropic and anything else: not touched, always live */
});
