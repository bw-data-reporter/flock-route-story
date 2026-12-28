/* Scroll-driven route story. Plain JavaScript + Leaflet; all route/camera matching is precomputed
   by scripts/build_routes.py and stored in data/routes.js. */
(function () {
  'use strict';

  var S = window.ROUTE_STORY, DOTS = window.FLOCK_DOTS;
  if (!S || !DOTS) { document.body.insertAdjacentHTML('afterbegin', '<p style="padding:2rem">Data failed to load (data/routes.js, data/cameras.js).</p>'); return; }

  // =============================================================== EDITABLE COPY
  // Link to your explorer map (e.g. 'https://yourname.github.io/flock-map/'). Leave '' to hide the link.
  var EXPLORER_URL = '';

  // Text for each route. Anything in [square brackets] is shown to readers as-is, so replace it before publishing.
  var COPY = {
    commute: {
      kicker: 'Route 1 \u00B7 A local commute',
      title: 'Sterling Heights to downtown Detroit',
      intro: 'Picture a weekday drive from Macomb County into the city. Keep scrolling to follow the route and count the Flock cameras it passes.',
      reporting: 'Once you enter Detroit on I-75, a Flock camera appears about once every mile.' 
    },
    airport: {
      kicker: 'Route 2 \u00B7 Heading to the airport',
      title: 'Novi to DTW Airport',
      intro: 'Maybe you live in Oakland County and you need to catch a flight.',
      reporting: 'Notice how the cameras were clustered on the Oakland County/Wayne County border and by the airport.'
    }
    // suburban: {
    //   kicker: 'Route 2 \u00B7 Across county lines',
    //   title: 'Novi to St. Clair Shores',
    //   intro: 'This trip crosses Oakland and Macomb counties and passes through jurisdictions with different police agencies.',
    //   reporting: '[Add reporting: how agencies in these jurisdictions share or contract for cameras.]'
    // },
    // outstate: {
    //   kicker: 'Route 3 \u00B7 A long drive north',
    //   title: 'Detroit to Traverse City',
    //   intro: 'Out on the highway, the picture changes. Watch how the counter slows down once the route leaves Southeast Michigan.',
    //   reporting: '[Add reporting: what the gaps do and don\u2019t mean for rural and northern communities.]'
    // }
  };
  // =================================================================================

  var KM_PER_MI = 1.609344, HEAD = S.headline, B = S.buffers;
  var reduce = window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches;

  function $(s, r) { return (r || document).querySelector(s); }
  function esc(s) { return String(s).replace(/[&<>"']/g, function (c) { return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]; }); }
  function mi(km) { return km / KM_PER_MI; }
  function num(n) { return n.toLocaleString('en-US'); }
  function dec(n, d) { return n.toLocaleString('en-US', { minimumFractionDigits: d, maximumFractionDigits: d }); }
  function plural(n, a, b) { return n === 1 ? a : (b || a + 's'); }
  function clamp(x, a, b) { return Math.max(a, Math.min(b, x)); }

  // ------------------------------------------------------------------ prep route data
  S.routes.forEach(function (r) {
    var c = r.coords, cum = [0];
    for (var i = 1; i < c.length; i++) {
      var dy = (c[i][0] - c[i - 1][0]) * 110574;
      var dx = (c[i][1] - c[i - 1][1]) * 111320 * Math.cos((c[i][0] + c[i - 1][0]) * Math.PI / 360);
      cum.push(cum[i - 1] + Math.hypot(dx, dy) / 1000);
    }
    var k = cum[cum.length - 1] > 0 ? r.distance_km / cum[cum.length - 1] : 1;
    r.cum = cum.map(function (v) { return v * k; });
    r.latlngs = c.map(function (p) { return L.latLng(p[0], p[1]); });
    r.near = r.hits.filter(function (h) { return h.d <= HEAD; });
    r.far = r.hits.filter(function (h) { return h.d > HEAD; });
    r.copy = COPY[r.id] || { kicker: '', title: r.from.name + ' to ' + r.to.name, intro: '', reporting: '' };
  });

  function indexAt(cum, km) {                       // first index with cum[i] >= km
    var lo = 0, hi = cum.length - 1;
    while (lo < hi) { var m = (lo + hi) >> 1; if (cum[m] < km) lo = m + 1; else hi = m; }
    return lo;
  }
  function pointAt(r, km) {
    var i = indexAt(r.cum, km);
    if (i === 0) return { i: 0, ll: r.latlngs[0] };
    var t = (km - r.cum[i - 1]) / ((r.cum[i] - r.cum[i - 1]) || 1), a = r.latlngs[i - 1], b = r.latlngs[i];
    return { i: i, ll: L.latLng(a.lat + (b.lat - a.lat) * t, a.lng + (b.lng - a.lng) * t) };
  }

  // ------------------------------------------------------------------ build sections
  var storyEl = $('#story'), closingEl = $('#closing');
  var secs = [];
  Array.prototype.forEach.call(storyEl.querySelectorAll('.step'), function (el) { secs.push({ el: el, kind: el.getAttribute('data-kind') || 'overview' }); });

  function routeStats(r) {
    var s = r.stats;
    return { miles: mi(r.distance_km), n: s.n50, n25: s.n25, n100: s.n100 };
  }

  function introHtml(r) {
    var m = mi(r.distance_km), dur = r.duration_min ? ' \u00B7 about ' + Math.round(r.duration_min) + ' minutes' : '';
    return '<div class="card"><p class="kicker">' + esc(r.copy.kicker) + '</p><h2>' + esc(r.copy.title) + '</h2>' +
      '<p>' + esc(r.copy.intro) + '</p><p class="meta">' + dec(m, 1) + ' miles' + dur + '</p></div>';
  }
  function driveHtml(r) {
    return '<div class="drive-sticky"><div class="card hud"><p class="kicker">' + esc(r.copy.title) + '</p>' +
      '<div class="hud-num" data-hud="count">0</div>' +
      '<div class="hud-label">known ' + plural(2, 'camera') + ' passed (within ' + HEAD + ' m)</div>' +
      '<div class="bar"><span data-hud="bar"></span></div>' +
      '<p class="hud-line">Mile <b data-hud="mile">0.0</b> of <b>' + dec(mi(r.distance_km), 1) + '</b></p>' +
      '<p class="hud-line">Agencies so far: <b data-hud="agencies">0</b></p>' +
      '<p class="hud-line hud-latest" data-hud="latest">Keep scrolling to start the drive.</p></div></div>';
  }
  function resultHtml(r) {
    var s = r.stats, m = mi(r.distance_km), n = s.n50, total = r.distance_km;
    var ticks = r.near.map(function (h) { return '<i style="left:' + (h.at / total * 100).toFixed(3) + '%"></i>'; }).join('');
    var gap = '<div class="gap" style="left:' + (s.longest_gap_from_km / total * 100).toFixed(3) + '%;width:' +
      ((s.longest_gap_to_km - s.longest_gap_from_km) / total * 100).toFixed(3) + '%"></div>';
    var gapMi = mi(s.longest_gap_km), gapMin = r.duration_min ? Math.round(r.duration_min * s.longest_gap_km / total) : null;
    var top = s.agencies.slice(0, 5), more = s.agencies.length - top.length;
    var ag = top.map(function (a) {
      return '<li><span>' + esc(a.n) + (a.op !== a.n ? '<span class="op">operated by ' + esc(a.op) + '</span>' : '') + '</span><span class="n">' + a.count + '</span></li>';
    }).join('');
    var opCount = r.near.filter(function (h) { return h.op !== h.agency; }).length;
    var opNote = opCount ? '<p class="fine">' + opCount + ' of the ' + num(n) + ' ' + plural(n, 'camera is', 'cameras are') + ' listed under a local department but operated by another agency, such as a county sheriff.</p>' : '';
    return '<div class="card"><p class="kicker">' + esc(r.copy.title) + '</p>' +
      (n ? '<p class="strip-label">At least</p>' : '') + '<div class="big">' + num(n) + '</div><p class="big-label">known ' + plural(n, 'camera') +
      ' within ' + HEAD + ' meters of a ' + dec(m, 1) + '-mile drive</p>' +
      '<p class="strip-label">Where along the route</p><div class="strip" role="img" aria-label="Positions of cameras along the route">' + gap + ticks + '</div>' +
      '<div class="strip-axis"><span>Start</span><span>' + dec(m, 0) + ' mi</span></div>' +
      (s.agencies.length ? '<p class="strip-label">' + s.agency_count + ' ' + plural(s.agency_count, 'agency', 'agencies') + '</p><ul class="agency-list">' + ag + '</ul>' + (more > 0 ? '<p class="fine">+ ' + more + ' more</p>' : '') : '') +
      opNote + (r.copy.reporting ? '<p class="todo">' + esc(r.copy.reporting) + '</p>' : '') + '</div>';
  }

  S.routes.forEach(function (r) {
    var intro = document.createElement('section'); intro.className = 'step'; intro.innerHTML = introHtml(r);
    var drive = document.createElement('section'); drive.className = 'drive';
    drive.style.height = (220 + Math.min(200, r.distance_km * 0.6)) + 'vh'; drive.innerHTML = driveHtml(r);
    var res = document.createElement('section'); res.className = 'step'; res.innerHTML = resultHtml(r);
    [intro, drive, res].forEach(function (el) { storyEl.insertBefore(el, closingEl); });
    var hud = {};
    Array.prototype.forEach.call(drive.querySelectorAll('[data-hud]'), function (e) { hud[e.getAttribute('data-hud')] = e; });
    secs.push({ el: intro, kind: 'intro', route: r }, { el: drive, kind: 'drive', route: r, hud: hud }, { el: res, kind: 'result', route: r });
  });
  // sections must be in document order
  secs.sort(function (a, b) { return a.el.compareDocumentPosition(b.el) & 4 ? -1 : 1; });

  // static bits
  document.querySelectorAll('[data-bind="total"]').forEach(function (e) { e.textContent = num(DOTS.length); });
  function bannerH() { return S.draft ? $('#draftBanner').offsetHeight : 0; }
  function syncBanner() { document.documentElement.style.setProperty('--banner-h', bannerH() + 'px'); }
  if (S.draft) { $('#draftBanner').hidden = false; syncBanner(); window.addEventListener('load', syncBanner); if (document.fonts && document.fonts.ready) document.fonts.ready.then(syncBanner); }
  if (EXPLORER_URL && $('#explorerLink')) { $('#explorerLink').href = EXPLORER_URL; $('#explorerLine').hidden = false; }

  // comparison table
  (function () {
    var rows = S.routes.map(function (r) {
      var s = r.stats;
      return '<tr><td>' + esc(r.copy.title) + '</td><td>' + dec(mi(r.distance_km), 1) + '</td><td class="hl">' + num(s.n50) + '</td><td>' + dec(s.per_10_miles, 1) +
        '</td><td>' + s.agency_count + '</td><td>' + dec(mi(s.longest_gap_km), 1) + '</td></tr>';
    }).join('');
    $('#compareTable').innerHTML = '<thead><tr><th>Trip</th><th>Miles</th><th>Cameras (\u2264' + HEAD + ' m)</th><th>Per 10 mi</th><th>Agencies</th><th>Longest gap (mi)</th></tr></thead><tbody>' + rows + '</tbody>';
  })();


// ------------------------------------------------------------------ map
  // The map starts non-interactive so scrolling is never trapped; explorer.js turns interaction on at the end.
  var map = L.map('map', {
    zoomControl: false, attributionControl: false, dragging: false, scrollWheelZoom: false, doubleClickZoom: false,
    boxZoom: false, keyboard: false, touchZoom: false, tap: false, zoomSnap: 0.25, minZoom: 5
  });
  L.control.attribution({ position: 'bottomleft', prefix: false }).addTo(map);

  // Keyless basemap (Esri Light Gray + labels). Check Esri's terms for your traffic level.
  var ESRI = 'https://server.arcgisonline.com/ArcGIS/rest/services/';
  L.tileLayer(ESRI + 'Canvas/World_Light_Gray_Base/MapServer/tile/{z}/{y}/{x}', {
    maxNativeZoom: 16, maxZoom: 19, attribution: 'Tiles &copy; Esri &mdash; Esri, HERE, Garmin, &copy; OpenStreetMap contributors'
  }).addTo(map);
  L.tileLayer(ESRI + 'Canvas/World_Light_Gray_Reference/MapServer/tile/{z}/{y}/{x}', { maxNativeZoom: 16, maxZoom: 19, pane: 'shadowPane' }).addTo(map);

  map.createPane('dots'); map.getPane('dots').style.zIndex = 350; map.getPane('dots').classList.add('leaflet-dots-pane');
  map.createPane('hits'); map.getPane('hits').style.zIndex = 450;
  var dotRenderer = L.canvas({ pane: 'dots', padding: 0.3 });
  L.layerGroup(DOTS.map(function (d) {
    return L.circleMarker([d[0], d[1]], { renderer: dotRenderer, radius: 2.8, stroke: false, fillColor: '#7b1e26', fillOpacity: .75, interactive: false });
  })).addTo(map);

  var allBounds = L.latLngBounds(DOTS.map(function (d) { return [d[0], d[1]]; }));

  function fitPadding() {
    var w = window.innerWidth, h = window.innerHeight, top = 70 + bannerH();
    if (w <= 800) return { paddingTopLeft: [16, top], paddingBottomRight: [16, Math.round(h * 0.55)] };
    return { paddingTopLeft: [Math.min(470, w * 0.42) + 30, top], paddingBottomRight: [30, 60] };
  }
  function fit(bounds) { map.fitBounds(bounds, Object.assign({ animate: !reduce, duration: 1.1, maxZoom: 14 }, fitPadding())); }

  // ------------------------------------------------------------------ explorer (end of story)
  var explorer = window.FlockExplorer ? window.FlockExplorer({
    map: map, routes: S.routes, allBounds: allBounds, panel: $('#explorerPanel'), stage: $('#mapStage'),
    bannerH: bannerH, reduce: reduce
  }) : null;
  if (!explorer) {
    var exSec = $('#explorer'); if (exSec) exSec.hidden = true;
    secs = secs.filter(function (s) { return s.kind !== 'explorer'; });
    if (window.console) console.warn('Explorer data missing (data/explorer.js). Run scripts/build_routes.py to generate it.');
  }


  // ------------------------------------------------------------------ per-route layers
  var NEAR = { radius: 6.5, color: '#fff', weight: 2, fillColor: '#7b1e26', fillOpacity: 1, pane: 'hits' };
  var FAR = { radius: 5.5, color: '#7b1e26', weight: 1.8, fillColor: '#fff', fillOpacity: .85, pane: 'hits' };

  function layersFor(r) {
    if (r._L) return r._L;
    var g = L.layerGroup();
    var L_ = { group: g };
    L_.ghost = L.polyline(r.latlngs, { color: '#7a7a80', weight: 4, opacity: .55, dashArray: '2 9', lineCap: 'round' }).addTo(g);
    L_.line = L.polyline([], { color: '#7b1e26', weight: 5.5, opacity: .95, lineCap: 'round', lineJoin: 'round' }).addTo(g);
    L_.near = r.near.map(function (h) { return L.circleMarker([h.lat, h.lng], NEAR); });
    L_.far = r.far.map(function (h) { return L.circleMarker([h.lat, h.lng], FAR); });
    L_.car = L.circleMarker(r.latlngs[0], { radius: 8, color: '#fff', weight: 3, fillColor: '#2b2b2e', fillOpacity: 1, pane: 'hits' });
    L_.a = L.circleMarker(r.latlngs[0], { radius: 6, color: '#2b2b2e', weight: 2.5, fillColor: '#fff', fillOpacity: 1, pane: 'hits' })
      .bindTooltip(esc(r.from.name), { permanent: true, direction: 'top', offset: [0, -6], className: 'end-label' });
    L_.b = L.circleMarker(r.latlngs[r.latlngs.length - 1], { radius: 6, color: '#2b2b2e', weight: 2.5, fillColor: '#2b2b2e', fillOpacity: 1, pane: 'hits' })
      .bindTooltip(esc(r.to.name), { permanent: true, direction: 'top', offset: [0, -6], className: 'end-label' });
    L_.nearOn = 0; L_.farOn = false; L_.carOn = false;
    r._L = L_; return L_;
  }
  function setNear(r, n) {
    var l = layersFor(r);
    l.near.forEach(function (m, i) { var want = i < n, has = l.group.hasLayer(m); if (want && !has) l.group.addLayer(m); else if (!want && has) l.group.removeLayer(m); });
  }
  function setFar(r, on) {
    var l = layersFor(r);
    l.far.forEach(function (m) { var has = l.group.hasLayer(m); if (on && !has) l.group.addLayer(m); else if (!on && has) l.group.removeLayer(m); });
  }
  function setCar(r, on) {
    var l = layersFor(r), has = l.group.hasLayer(l.car);
    if (on && !has) l.group.addLayer(l.car); else if (!on && has) l.group.removeLayer(l.car);
  }
  function setEnds(r, on) {
    var l = layersFor(r);
    [l.a, l.b].forEach(function (m) { var has = l.group.hasLayer(m); if (on && !has) { l.group.addLayer(m); m.openTooltip(); } else if (!on && has) l.group.removeLayer(m); });
  }

  // ------------------------------------------------------------------ rendering
  var currentKey = null, lastSig = '';
  function enterView(key, r) {
    S.routes.forEach(function (x) { if (x._L && x !== r && map.hasLayer(x._L.group)) map.removeLayer(x._L.group); });
    if (explorer) { if (key === 'explorer') explorer.enter(); else explorer.exit(); }
    if (key === 'explorer') return;                         // explorer.js positions the map itself
    if (!r) {
      map.getPane('dots').style.opacity = 1; fit(allBounds);
    } else {
      layersFor(r).group.addTo(map);
      map.getPane('dots').style.opacity = 0.22;
      fit(L.latLngBounds(r.latlngs));
    }
  }

  function render(i, p) {
    var s = secs[i], r = s.route || null, key = r ? r.id : (s.kind === 'explorer' ? 'explorer' : 'overview');
    if (key !== currentKey) { enterView(key, r); currentKey = key; lastSig = ''; }
    if (!r) return;
    var sig = i + ':' + Math.round(p * 2000);
    if (sig === lastSig) return; lastSig = sig;
    var l = layersFor(r), total = r.distance_km;

    if (s.kind === 'intro') {
      l.line.setLatLngs([]); setNear(r, 0); setFar(r, false); setCar(r, false); setEnds(r, true);
    } else if (s.kind === 'drive') {
      var km = p * total, pt = pointAt(r, km);
      l.line.setLatLngs(r.latlngs.slice(0, pt.i).concat([pt.ll]));
      l.car.setLatLng(pt.ll); setCar(r, true); setEnds(r, true); setFar(r, false);
      var n = 0; while (n < r.near.length && r.near[n].at <= km) n++;
      setNear(r, n);
      var ag = {}; for (var k = 0; k < n; k++) ag[r.near[k].agency] = 1;
      s.hud.count.textContent = num(n);
      s.hud.bar.style.width = (p * 100).toFixed(1) + '%';
      s.hud.mile.textContent = dec(mi(km), 1);
      s.hud.agencies.textContent = Object.keys(ag).length;
      s.hud.latest.textContent = n ? 'Latest: ' + r.near[n - 1].agency + (r.near[n - 1].op !== r.near[n - 1].agency ? ' (operated by ' + r.near[n - 1].op + ')' : '') : (p > 0 ? 'No known cameras yet\u2026' : 'Keep scrolling to start the drive.');
    } else { // result
      l.line.setLatLngs(r.latlngs); setCar(r, false); setEnds(r, true); setNear(r, r.near.length); setFar(r, true);
    }
  }

  function onScroll() {
    var vh = window.innerHeight, idx = 0, p = 0;
    for (var i = 0; i < secs.length; i++) { if (secs[i].el.getBoundingClientRect().top <= vh * 0.5) idx = i; else break; }
    var s = secs[idx];
    if (s.kind === 'drive') {
      var rect = s.el.getBoundingClientRect();
      p = clamp(-rect.top / Math.max(1, rect.height - vh), 0, 1);
    }
    render(idx, p);
    var doc = document.documentElement, max = doc.scrollHeight - vh;
    $('#progressFill').style.width = (max > 0 ? clamp(window.scrollY / max, 0, 1) * 100 : 0) + '%';
  }
  var ticking = false;
  function req() { if (!ticking) { ticking = true; requestAnimationFrame(function () { ticking = false; onScroll(); }); } }
  window.addEventListener('scroll', req, { passive: true });
  window.addEventListener('resize', function () {
    syncBanner(); map.invalidateSize();
    if (currentKey === 'explorer') { if (explorer) explorer.refit(); req(); return; }
    var r = secs.length ? (currentKey === 'overview' ? null : S.routes.filter(function (x) { return x.id === currentKey; })[0]) : null;
    fit(r ? L.latLngBounds(r.latlngs) : allBounds); req();
  });

  map.fitBounds(allBounds, Object.assign({ animate: false }, fitPadding()));
  onScroll();
})();
