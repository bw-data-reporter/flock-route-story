/* Interactive explorer for the end of the story.
   story.js owns the Leaflet map and calls FlockExplorer(ctx) once. The returned object has:
     enter()  -> turn the background map into a fully interactive map with filters
     exit()   -> put the map back into its non-interactive "story" state
     refit()  -> re-fit after a resize (only if the reader hasn't moved the map)
   Data comes from data/explorer.js (window.FLOCK_EXPLORER), written by scripts/build_routes.py. */
(function () {
  'use strict';

  window.FlockExplorer = function (ctx) {
    var D = window.FLOCK_EXPLORER;
    if (!D) return null;

    var map = ctx.map, panel = ctx.panel;
    var cams = D.cameras, agencies = D.agencies, counties = D.counties, N = cams.length;

    var ROLE_LABEL = ['Municipal police', 'Sheriff', 'Tribal police'];
    var ROLE_ID = ['municipal', 'sheriff', 'tribal'];
    var ROLE_COLOR = ['#8c1d2b', '#5d6770', '#c99a2e'];
    var TIER_ID = ['a_confirmed', 'b_arcgis_or_leak', 'c_osm_only'];
    var TIER_LABEL = ['Confirmed (visually verified)', 'ArcGIS / leak list (not visually confirmed)', 'OpenStreetMap only'];
    var TIER_SHORT = ['Confirmed', 'ArcGIS / leak list', 'OSM only'];
    var TIER_COLOR = ['#8c1d2b', '#9a9aa0', '#ffffff'];
    var TIER_STROKE = ['#ffffff', '#ffffff', '#55555a'];
    var METRO = [[41.98, -83.78], [42.95, -82.72]];

    function $(id) { return document.getElementById(id); }
    function esc(s) { return String(s).replace(/[&<>"']/g, function (c) { return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]; }); }
    function fmt(n) { return n.toLocaleString('en-US'); }

    var el = {
      count: $('exCount'), total: $('exTotal'), search: $('exSearch'), county: $('exCounty'),
      roles: $('exRoles'), tiers: $('exTiers'), color: $('exColor'), legend: $('exLegend'),
      routes: $('exRoutes'), filters: $('exFilters')
    };
    el.total.textContent = fmt(N);

    // ------------------------------------------------------------ state
    var state = { q: '', county: -1, roles: new Set([0, 1, 2]), tiers: new Set([0, 1, 2]), colorBy: 'role' };
    var included = [];
    var active = false, moved = false;

    var hay = new Array(N);
    for (var i = 0; i < N; i++) {
      var c = cams[i], a = agencies[c[3]];
      hay[i] = (c[0] + ' ' + a.n + ' ' + a.op + ' ' + counties[c[4]] + ' county').toLowerCase();
    }

    // ------------------------------------------------------------ map layers
    map.createPane('explorer'); map.getPane('explorer').style.zIndex = 460;
    var renderer = L.canvas({ pane: 'explorer', padding: 0.3 });
    var markers = new Array(N);
    function styleFor(i) {
      var c = cams[i];
      if (state.colorBy === 'tier') return { fillColor: TIER_COLOR[c[5]], color: TIER_STROKE[c[5]], weight: c[5] === 2 ? 1.6 : 1.2, fillOpacity: 0.92, opacity: 1 };
      return { fillColor: ROLE_COLOR[agencies[c[3]].role], color: '#ffffff', weight: 1.2, fillOpacity: 0.92, opacity: 1 };
    }
    function radiusFor(z) { return z <= 7 ? 3.6 : z <= 9 ? 4.6 : z <= 11 ? 5.6 : 7; }
    for (var m = 0; m < N; m++) {
      var mk = L.circleMarker([cams[m][1], cams[m][2]], Object.assign({ renderer: renderer, radius: 4 }, styleFor(m)));
      mk._i = m; markers[m] = mk;
    }
    var group = L.featureGroup();
    var popup = L.popup({ maxWidth: 320, className: 'ex-popup' });
    group.on('click', function (e) {
      popup.setLatLng(e.latlng).setContent(popupHtml(e.layer._i)).openOn(map);
    });
    // faint hypothetical routes
    var routeLines = L.layerGroup(ctx.routes.map(function (r) {
      return L.polyline(r.latlngs, { color: '#7b1e26', weight: 3.5, opacity: 0.55, dashArray: '7 7', interactive: false, pane: 'overlayPane' });
    }));

    function popupHtml(i) {
      var c = cams[i], a = agencies[c[3]], f = c[6];
      var chip = function (on, label) { return '<span class="chip' + (on ? ' on' : '') + '">' + label + '</span>'; };
      var gm = 'https://www.google.com/maps/search/?api=1&query=' + c[1] + ',' + c[2];
      var h = '<div class="pop"><h3>' + esc(a.n) + '</h3><p class="sub">' + ROLE_LABEL[a.role] + ' &middot; ' + esc(counties[c[4]]) + ' County</p><dl>' +
        '<dt>Camera ID</dt><dd>' + esc(c[0]) + '</dd><dt>Source tier</dt><dd>' + TIER_LABEL[c[5]] + '</dd>';
      if (a.op !== a.n) h += '<dt>Operated by</dt><dd>' + esc(a.op) + '</dd>';
      h += '<dt>ORI</dt><dd>' + esc(a.ori) + '</dd><dt>Coordinates</dt><dd>' + c[1].toFixed(5) + ', ' + c[2].toFixed(5) + '</dd></dl>' +
        '<div class="chips">' + chip(f & 1, 'Visually confirmed') + chip(f & 4, 'ArcGIS') + chip(f & 8, 'OSM') + chip(f & 16, 'Leak list') + chip(f & 2, 'In analysis') + '</div>' +
        '<a href="' + gm + '" target="_blank" rel="noopener">Open in Google Maps &rarr;</a></div>';
      return h;
    }

    // ------------------------------------------------------------ controls
    (function build() {
      var order = counties.map(function (n, i) { return i; }).sort(function (a, b) { return counties[a].localeCompare(counties[b]); });
      el.county.innerHTML = '<option value="-1">All counties</option>' + order.map(function (i) { return '<option value="' + i + '">' + esc(counties[i]) + '</option>'; }).join('');
      el.roles.innerHTML = ROLE_LABEL.map(function (l, i) {
        return '<label class="check"><input type="checkbox" data-role="' + i + '" checked><span class="sw" style="background:' + ROLE_COLOR[i] + '"></span><span>' + l + '</span><span class="count" id="exRoleN' + i + '"></span></label>';
      }).join('');
      el.tiers.innerHTML = TIER_SHORT.map(function (l, i) {
        return '<label class="check"><input type="checkbox" data-tier="' + i + '" checked><span class="sw" style="background:' + TIER_COLOR[i] + ';box-shadow:0 0 0 1px ' + (i === 2 ? '#55555a' : '#d4d4d8') + '"></span><span>' + l + '</span><span class="count" id="exTierN' + i + '"></span></label>';
      }).join('');
    })();

    function renderLegend() {
      var items = state.colorBy === 'tier'
        ? TIER_SHORT.map(function (l, i) { return [l, TIER_COLOR[i], i === 2 ? '#55555a' : '#d4d4d8']; })
        : ['Municipal', 'Sheriff', 'Tribal'].map(function (l, i) { return [l, ROLE_COLOR[i], '#d4d4d8']; });
      el.legend.innerHTML = items.map(function (x) { return '<li><span class="sw" style="background:' + x[1] + ';box-shadow:0 0 0 1px ' + x[2] + '"></span>' + x[0] + '</li>'; }).join('');
    }

    // ------------------------------------------------------------ filtering
    function compute() {
      var q = state.q.trim().toLowerCase(), roleN = [0, 0, 0], tierN = [0, 0, 0];
      included = [];
      for (var i = 0; i < N; i++) {
        var c = cams[i], role = agencies[c[3]].role;
        var okQ = !q || hay[i].indexOf(q) !== -1, okC = state.county < 0 || c[4] === state.county;
        var okR = state.roles.has(role), okT = state.tiers.has(c[5]);
        if (okQ && okC && okT) roleN[role]++;       // counts shown beside each checkbox ignore that checkbox's own group
        if (okQ && okC && okR) tierN[c[5]]++;
        if (okQ && okC && okR && okT) included.push(i);
      }
      for (var r = 0; r < 3; r++) $('exRoleN' + r).textContent = fmt(roleN[r]);
      for (var t = 0; t < 3; t++) $('exTierN' + t).textContent = fmt(tierN[t]);
    }

    function drawLayer() {
      group.clearLayers();
      var z = radiusFor(map.getZoom());
      for (var k = 0; k < included.length; k++) { markers[included[k]].setRadius(z); group.addLayer(markers[included[k]]); }
    }

    function fitPad() {
      var w = window.innerWidth, h = window.innerHeight, r = panel.getBoundingClientRect(), top = 64 + ctx.bannerH();
      if (w <= 800) return { paddingTopLeft: [20, top + 8], paddingBottomRight: [20, Math.min(h * 0.6, r.height + 72)] };
      return { paddingTopLeft: [Math.max(0, r.right) + 24, top + 8], paddingBottomRight: [64, 70] };
    }
    function fitTo(bounds, maxZoom) {
      moved = false;
      map.fitBounds(bounds, Object.assign({ animate: !ctx.reduce, duration: 0.9, maxZoom: maxZoom || 13 }, fitPad()));
    }
    function fitIncluded() {
      if (!included.length) return;
      fitTo(L.latLngBounds(included.map(function (i) { return [cams[i][1], cams[i][2]]; })), 13);
    }

    function apply(opts) {
      compute();
      el.count.textContent = fmt(included.length);
      popup.remove();
      if (active) { drawLayer(); if (!(opts && opts.noFit)) fitIncluded(); }
    }

    // ------------------------------------------------------------ events
    var qT;
    el.search.addEventListener('input', function () { clearTimeout(qT); qT = setTimeout(function () { state.q = el.search.value; apply(); }, 220); });
    el.county.addEventListener('change', function () { state.county = +el.county.value; apply(); });
    el.roles.addEventListener('change', function (e) { var r = e.target.getAttribute('data-role'); if (r === null) return; e.target.checked ? state.roles.add(+r) : state.roles.delete(+r); apply(); });
    el.tiers.addEventListener('change', function (e) { var t = e.target.getAttribute('data-tier'); if (t === null) return; e.target.checked ? state.tiers.add(+t) : state.tiers.delete(+t); apply(); });
    el.color.addEventListener('change', function () {
      state.colorBy = el.color.value;
      for (var i = 0; i < N; i++) markers[i].setStyle(styleFor(i));
      renderLegend();
    });
    el.routes.addEventListener('change', function () { if (active) { el.routes.checked ? routeLines.addTo(map) : map.removeLayer(routeLines); } });
    $('exStatewide').addEventListener('click', function () { fitTo(ctx.allBounds, 13); });
    $('exMetro').addEventListener('click', function () { fitTo(L.latLngBounds(METRO), 13); });
    $('exReset').addEventListener('click', function () {
      state = { q: '', county: -1, roles: new Set([0, 1, 2]), tiers: new Set([0, 1, 2]), colorBy: state.colorBy };
      el.search.value = ''; el.county.value = '-1';
      panel.querySelectorAll('[data-role],[data-tier]').forEach(function (cb) { cb.checked = true; });
      apply({ noFit: true }); fitTo(ctx.allBounds, 13);
    });
    $('exBack').addEventListener('click', function (e) {
      e.preventDefault();
      var hero = document.getElementById('hero');
      window.scrollTo({ top: hero ? hero.offsetTop : 0, behavior: ctx.reduce ? 'auto' : 'smooth' });
    });
    $('exDownload').addEventListener('click', function () {
      var q = function (v) { v = String(v); return /[",\n]/.test(v) ? '"' + v.replace(/"/g, '""') + '"' : v; };
      var rows = ['camera_id,latitude,longitude,agency_name,operated_by_name,agency_type,county,source_tier,visually_confirmed,in_arcgis,in_osm,in_leak'];
      included.forEach(function (i) {
        var c = cams[i], a = agencies[c[3]], f = c[6];
        rows.push([c[0], c[1], c[2], a.n, a.op, ROLE_ID[a.role], counties[c[4]], TIER_ID[c[5]], !!(f & 1), !!(f & 4), !!(f & 8), !!(f & 16)].map(q).join(','));
      });
      var url = URL.createObjectURL(new Blob([rows.join('\n') + '\n'], { type: 'text/csv;charset=utf-8' })), a2 = document.createElement('a');
      a2.href = url; a2.download = 'flock_cameras_michigan_filtered.csv'; document.body.appendChild(a2); a2.click(); a2.remove();
      setTimeout(function () { URL.revokeObjectURL(url); }, 1000);
    });

    // Resize dots with zoom
    map.on('zoomend', function () {
      if (!active) return;
      var z = radiusFor(map.getZoom());
      for (var k = 0; k < included.length; k++) markers[included[k]].setRadius(z);
    });
    map.on('movestart', function () { if (active) moved = true; });

    // Ctrl/Cmd + wheel zooms the map (Leaflet's own wheel handler, enabled while the explorer is active).
    // A plain wheel is stopped before it reaches that handler, so the page keeps scrolling and readers are never trapped.
    var hintT, hint = document.createElement('div');
    hint.className = 'wheel-hint'; hint.textContent = 'Use Ctrl + scroll (\u2318 + scroll on Mac) to zoom the map'; hint.hidden = true;
    ctx.stage.appendChild(hint);
    ctx.stage.addEventListener('wheel', function (e) {
      if (!active || e.ctrlKey || e.metaKey) return;
      var t = e.target;
      if (t && t.closest && t.closest('.leaflet-control, .leaflet-popup')) return;
      e.stopPropagation();
      hint.hidden = false; clearTimeout(hintT); hintT = setTimeout(function () { hint.hidden = true; }, 1400);
    }, true);

    // ------------------------------------------------------------ enter / exit
    var zoomCtl = L.control.zoom({ position: 'topright' });
    var handlers = ['dragging', 'touchZoom', 'doubleClickZoom', 'boxZoom', 'keyboard'];

    function enter() {
      if (active) return;
      active = true; moved = false;
      handlers.forEach(function (h) { map[h].enable(); });
      map.scrollWheelZoom.enable();
      zoomCtl.addTo(map);
      ctx.stage.setAttribute('aria-hidden', 'false');
      ctx.stage.classList.add('is-interactive');
      map.getPane('dots').style.display = 'none';
      group.addTo(map);
      if (el.routes.checked) routeLines.addTo(map);
      renderLegend();
      if (window.matchMedia('(max-width: 800px)').matches) el.filters.open = false;
      compute(); el.count.textContent = fmt(included.length);
      drawLayer();
      fitTo(ctx.allBounds, 13);
    }
    function exit() {
      if (!active) return;
      active = false; hint.hidden = true; popup.remove();
      handlers.forEach(function (h) { map[h].disable(); });
      map.scrollWheelZoom.disable();
      map.removeControl(zoomCtl);
      ctx.stage.setAttribute('aria-hidden', 'true');
      ctx.stage.classList.remove('is-interactive');
      map.removeLayer(group); map.removeLayer(routeLines);
      map.getPane('dots').style.display = '';
    }
    function refit() { if (active && !moved) fitIncluded(); }

    // start in non-interactive state
    handlers.forEach(function (h) { map[h].disable(); });
    map.scrollWheelZoom.disable();
    compute(); el.count.textContent = fmt(included.length);
    if (window.matchMedia('(min-width: 801px)').matches) el.filters.open = true;

    return { enter: enter, exit: exit, refit: refit, isActive: function () { return active; } };
  };
})();
