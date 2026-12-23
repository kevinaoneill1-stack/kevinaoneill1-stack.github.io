// Travel web – a trip on a world map (Leaflet + OpenStreetMap), like the
// app's Travel Map and the Follow website: flights as great circles, cruises
// along their ports (each cruise its own colour), dates beside each place,
// drives along the roads through their stops (deep magenta, as in the app),
// dashed = still to come.
//
// Places are found in your saved Destinations first (as the app does), then
// with Open-Meteo's place search; results are remembered in this browser.

import * as C from './core.js?v=17';
import { icon } from './icons.js?v=17';

const CACHE_KEY = 'travel.geo.v2'; // v2: smarter address lookups
try { localStorage.removeItem('travel.geo.v1'); } catch { /* ignore */ }
const cache = (() => { try { return JSON.parse(localStorage.getItem(CACHE_KEY) || '{}'); } catch { return {}; } })();
const saveCache = () => { try { localStorage.setItem(CACHE_KEY, JSON.stringify(cache)); } catch { /* ignore */ } };

/** Places looked up and remembered in this browser. */
export const placeCacheSize = () => Object.keys(cache).length;

/** Forgets every remembered place (they are looked up again). */
export function clearPlaceCache() {
  for (const k of Object.keys(cache)) delete cache[k];
  try { localStorage.removeItem(CACHE_KEY); } catch { /* ignore */ }
}

const COLORS = { Flight: '#ff2d55', Hotel: '#32ade6', 'Car Hire': '#34c759', 'Public Transport': '#ff9f0a', Transfer: '#ff9f0a', Taxi: '#ff9f0a' };
const CRUISE_COLORS = ['#af52de', '#40d9d1', '#ffd60a', '#d99461', '#5e5ce6', '#f28cf2', '#99ccd9', '#b0b0b8'];
const DRIVE_COLOR = '#d5007f'; // the app's Travel Map drive colour (Build 177)
const JOURNEYS = new Set(['Flight', 'Public Transport', 'Transfer', 'Taxi', 'Car Hire', 'Cruise']);

const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

async function search(name, country) {
  const url = `https://geocoding-api.open-meteo.com/v1/search?count=10&language=en&format=json&name=${encodeURIComponent(name)}`;
  const r = await fetch(url);
  if (!r.ok) return null;
  const j = await r.json();
  const results = j.results || [];
  // With a country at the end of the address, only accept a place in it.
  const want = C.normalizedKey(country || '');
  const g = want ? results.find(x => [x.country, x.country_code].map(C.normalizedKey).includes(want) ||
    C.normalizedKey(x.country || '').includes(want) || want.includes(C.normalizedKey(x.country || '-'))) : results[0];
  return g ? [Math.round(g.latitude * 1e4) / 1e4, Math.round(g.longitude * 1e4) / 1e4] : null;
}

/** Words that are not part of a town's name ("Madrid Airport (MAD)" -> "Madrid"). */
const NOISE = /\(([^)]*)\)|\b(international\s+)?airport\b|\bcruise\s+(port|terminal)\b|\bport\b|\bterminal\b|\bharbou?r\b|\bdowntown\b|\bcity\s+centre\b|\bcity\s+center\b|\bautonomous\s+city\s+of\b|\bcity\s+of\b|\bco\.\s*/gi;
const clean = s => s.replace(NOISE, ' ').replace(/\s+/g, ' ').trim();

/** Names to try for an address, best first, and the country it names (if any). */
function candidates(name) {
  const parts = name.split(',').map(p => p.trim()).filter(Boolean);
  const country = parts.length > 1 ? parts[parts.length - 1] : '';
  const body = parts.length > 1 ? parts.slice(0, -1) : parts;
  const out = [];
  for (const p of body) for (const c of [p, clean(p)]) if (c && c.length > 1 && !out.includes(c)) out.push(c);
  if (!body.length && name) out.push(name);
  return { list: out, country };
}

/** [lat, lon] for a place name, or null. */
async function locate(place, destinations) {
  const name = String(place || '').trim();
  if (!name || C.isAtSea(name)) return null;
  const d = C.matchDestination(name, destinations);
  if (d && (Math.abs(+d.latitude) > 1e-4 || Math.abs(+d.longitude) > 1e-4)) return [+d.latitude, +d.longitude];
  const key = C.normalizedKey(name);
  if (key in cache) return cache[key];
  const { list, country } = candidates(name);
  let found = null;
  try {
    for (const c of list) {
      // A saved Destination may match one part of the address.
      const part = C.matchDestination(c, destinations);
      if (part && (Math.abs(+part.latitude) > 1e-4 || Math.abs(+part.longitude) > 1e-4)) { found = [+part.latitude, +part.longitude]; break; }
      found = await search(c, country);
      if (found) break;
    }
  } catch { return null; } // offline: try again next time
  cache[key] = found;
  saveCache();
  return found;
}

const ROUTE_KEY = 'travel.roads.v1';
const roads = (() => { try { return JSON.parse(localStorage.getItem(ROUTE_KEY) || '{}'); } catch { return {}; } })();

/**
 * The driving route through `points` ([lat, lon], in order) from OSRM, as the
 * app does, remembered in this browser; null when there is no road route
 * (offline, across the sea, or a place more than 5 km from a road).
 */
async function roadRoute(points) {
  if (points.length < 2) return null;
  const coords = points.map(([la, lo]) => `${lo.toFixed(5)},${la.toFixed(5)}`).join(';');
  if (roads[coords]) return roads[coords];
  try {
    const r = await fetch(`https://router.project-osrm.org/route/v1/driving/${coords}?overview=simplified&geometries=geojson`);
    if (!r.ok) return null;
    const j = await r.json();
    if (j.code !== 'Ok' || !j.routes?.length) return null;
    // OSRM moves a place it cannot reach by road to the nearest road, however far away.
    if ((j.waypoints || []).some(w => (w.distance || 0) > 5000)) return null;
    const line = (j.routes[0].geometry?.coordinates || []).filter(p => p.length >= 2).map(p => [p[1], p[0]]);
    if (line.length < 2) return null;
    roads[coords] = line;
    try { localStorage.setItem(ROUTE_KEY, JSON.stringify(roads)); } catch { /* storage full: still drawn */ }
    return line;
  } catch { return null; }
}

/** Points along the great circle from a to b (continuous across the date line). */
function arc(a, b, steps = 48) {
  const rad = x => x * Math.PI / 180, deg = x => x * 180 / Math.PI;
  const [la1, lo1, la2, lo2] = [rad(a[0]), rad(a[1]), rad(b[0]), rad(b[1])];
  const d = 2 * Math.asin(Math.min(1, Math.sqrt(Math.sin((la1 - la2) / 2) ** 2 + Math.cos(la1) * Math.cos(la2) * Math.sin((lo1 - lo2) / 2) ** 2)));
  if (d < 1e-9) return [a, b];
  const out = [];
  let prev = null;
  for (let i = 0; i <= steps; i++) {
    const f = i / steps;
    const A = Math.sin((1 - f) * d) / Math.sin(d), B = Math.sin(f * d) / Math.sin(d);
    const x = A * Math.cos(la1) * Math.cos(lo1) + B * Math.cos(la2) * Math.cos(lo2);
    const y = A * Math.cos(la1) * Math.sin(lo1) + B * Math.cos(la2) * Math.sin(lo2);
    const z = A * Math.sin(la1) + B * Math.sin(la2);
    let lon = deg(Math.atan2(y, x));
    if (prev !== null) { while (lon - prev > 180) lon -= 360; while (lon - prev < -180) lon += 360; }
    prev = lon;
    out.push([deg(Math.atan2(z, Math.sqrt(x * x + y * y))), lon]);
  }
  return out;
}

/** "24 Jan", "24–26 Jan", "31 Jan–2 Feb". */
function dayRange(a, b) {
  const da = C.wallDay(a), db = C.wallDay(b || a);
  if (db <= da) return C.fmtShort(a);
  if (da.slice(0, 7) === db.slice(0, 7)) return `${+da.slice(8, 10)}–${C.fmtShort(b)}`;
  return `${C.fmtShort(a)}–${C.fmtShort(b)}`;
}

let current = null; // the Leaflet map on screen
let drawing = 0;     // a newer drawing replaces one still finding places

/**
 * Draws `trip` into the element `el`. `destinations` are the saved
 * Destinations ({name, city, code, region, country, latitude, longitude}).
 * Returns the places that could not be found.
 */
export async function renderTripMap(el, trip, zone, destinations, listEl = null) {
  const mine = ++drawing;
  if (current) { current.remove(); current = null; }
  if (!window.L) { el.innerHTML = '<p class="muted">The map could not load. Check the internet connection.</p>'; return []; }
  const L = window.L;
  const now = Date.now();
  const items = [...(trip.items || [])].sort(C.itineraryOrder);
  const pins = new Map(); // "lat,lon" -> {at, color, icon, place, dates[]}
  const lines = [];
  const missing = new Set();
  let cruiseNo = 0, drives = 0, cycling = false;

  const status = i => (Date.parse(i.endDate) <= now ? 'done' : Date.parse(i.startDate) <= now ? 'now' : 'future');
  const pin = (at, color, pic, place, from, to) => {
    if (!at) return;
    const k = at.join(',');
    if (!pins.has(k)) pins.set(k, { at, color, icon: pic, place: String(place || '').trim(), dates: [], first: from });
    const label = dayRange(from, to);
    if (!pins.get(k).dates.includes(label)) pins.get(k).dates.push(label);
  };
  const find = async name => {
    const at = await locate(name, destinations);
    if (!at && name && !C.isAtSea(name)) missing.add(String(name).trim());
    return at;
  };

  for (const i of items) {
    const color = i.category === 'Cruise' ? CRUISE_COLORS[cruiseNo++ % CRUISE_COLORS.length]
      : i.category === 'Drive' ? DRIVE_COLOR : (COLORS[i.category] || '#f2db94');
    const pic = icon(i.category);
    const s = C.toWall(i.startDate, zone), e = C.toWall(i.endDate, zone);
    let points = [];
    const ports = [];
    if (i.category === 'Cruise') {
      for (const stop of C.cruiseStops(i, zone)) {
        if (C.isAtSea(stop.placeName) || !stop.placeName.trim()) continue;
        if (ports.length && C.normalizedKey(ports[ports.length - 1].stop.placeName) === C.normalizedKey(stop.placeName)) continue;
        ports.push({ stop, at: await find(stop.placeName) });
      }
    }
    const placed = ports.filter(p => p.at);
    if (i.category === 'Drive') {
      // Start, the stops in order, Finish – along the roads.
      const route = C.driveRoute(i);
      if (route.length) drives++;
      for (const [n, p] of route.entries()) {
        const at = await find(p.place);
        if (!at) continue;
        if (p.cycling) cycling = true;
        pin(at, color, p.cycling ? icon('Cycling') : pic, p.place, n === route.length - 1 ? e : s);
        if (p.cycling) pins.get(at.join(',')).icon = icon('Cycling');
        if (!points.length || points[points.length - 1].join() !== at.join()) points.push(at);
      }
      if (points.length >= 2) points = (await roadRoute(points)) || points;
    } else if (placed.length >= 2) {
      points = placed.map(p => p.at);
      for (const p of placed) pin(p.at, color, pic, p.stop.placeName, p.stop.arrival, p.stop.arrivalAllDay ? null : p.stop.departure);
    } else {
      const from = JOURNEYS.has(i.category) ? await find(i.departureLocation) : null;
      const to = JOURNEYS.has(i.category) ? await find(i.arrivalLocation) : null;
      if (from && to && from.join() !== to.join()) points = i.category === 'Flight' ? arc(from, to) : [from, to];
      pin(from, color, pic, i.departureLocation, s);
      pin(to, color, pic, i.arrivalLocation, e);
      // A journey's Location is a detail such as "DUB T2": only used when it has no From or To.
      if (!String(i.departureLocation || '').trim() && !String(i.arrivalLocation || '').trim() || !JOURNEYS.has(i.category)) {
        pin(await find(i.location), color, pic, i.location, s, e);
      }
    }
    if (points.length >= 2) {
      const st = status(i);
      // Drives have a white outline so they stand out on the map (as in the app).
      if (i.category === 'Drive') lines.push(L.polyline(points, { color: '#fff', weight: (st === 'now' ? 5 : 3.5) + 4, opacity: st === 'done' ? 0.5 : 0.9 }));
      lines.push(L.polyline(points, {
        color, weight: st === 'now' ? 5 : 3.5, opacity: st === 'done' ? 0.55 : 0.95,
        dashArray: st === 'future' ? '10 7' : null,
      }));
    }
  }

  if (mine !== drawing || !el.isConnected) return []; // replaced by a newer drawing
  const all = [...pins.values()].map(p => p.at);
  el.innerHTML = '';
  const width = el.clientWidth || 600;
  // Normally no further out than one world width; fitAll goes further for a trip too tall for that.
  const minZoom = Math.max(1, Math.ceil(Math.log2(width / 256)));
  const map = L.map(el, {
    worldCopyJump: false, minZoom, maxBounds: [[-85, -200], [85, 200]], maxBoundsViscosity: 1, zoomSnap: 0.25,
  });
  current = map;
  L.tileLayer('https://tile.openstreetmap.org/{z}/{x}/{y}.png', {
    noWrap: true, maxZoom: 18, attribution: '&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a> contributors',
  }).addTo(map);
  for (const l of lines) l.addTo(map);

  const markers = [];
  for (const p of pins.values()) {
    const marker = L.marker(p.at, {
      icon: L.divIcon({ className: 'pin', html: `<span style="background:${p.color}">${p.icon}</span>`, iconSize: [26, 26], iconAnchor: [13, 13] }),
      title: p.place,
      riseOnHover: true,
    }).addTo(map);
    const label = p.dates.length <= 2 ? p.dates.join(' / ') : `${p.dates.slice(0, 2).join(' / ')} +${p.dates.length - 2}`;
    marker.bindTooltip(esc(label), { permanent: true, direction: 'right', offset: [11, 0], className: 'pin-date' });
    marker.bindPopup(`<strong>${esc(p.place)}</strong><br>${esc(p.dates.join(', '))}`);
    markers.push({ marker, p });
  }

  let keyEl = null;
  const fitAll = () => {
    // Keep the trip clear of the key (bottom left) and the button (top right).
    const keyH = keyEl ? keyEl.offsetHeight + 24 : 40;
    if (all.length >= 2) {
      const bounds = L.latLngBounds(all);
      map.setMinZoom(0);
      const fits = map.getBoundsZoom(bounds, false, L.point(36 + 70, 48 + keyH));
      map.setMinZoom(Math.min(minZoom, fits));
      map.fitBounds(bounds, { paddingTopLeft: [36, 48], paddingBottomRight: [70, keyH], maxZoom: 10 });
    }
    else if (all.length === 1) map.setView(all[0], 6);
    else map.setView([30, 0], minZoom);
  };

  // Labels that would overlap an earlier one are hidden until you zoom in.
  const declutter = () => {
    const kept = [];
    for (const { marker } of markers) {
      const tip = marker.getTooltip()?.getElement();
      if (!tip) continue;
      tip.classList.remove('hidden');
      const r = tip.getBoundingClientRect();
      const clash = kept.some(k => r.left < k.right + 2 && r.right > k.left - 2 && r.top < k.bottom + 1 && r.bottom > k.top - 1);
      if (clash) tip.classList.add('hidden'); else kept.push(r);
    }
  };
  map.on('zoomend moveend', declutter);

  // Whole-trip button and the key, inside the map.
  const Btn = L.Control.extend({
    onAdd() {
      const b = L.DomUtil.create('button', 'map-btn');
      b.type = 'button';
      b.textContent = 'Whole trip';
      L.DomEvent.disableClickPropagation(b);
      b.addEventListener('click', fitAll);
      return b;
    },
  });
  new Btn({ position: 'topright' }).addTo(map);
  const cruises = cruiseNo;
  const Key = L.Control.extend({
    onAdd() {
      const d = L.DomUtil.create('div', 'map-key');
      keyEl = d;
      const cruiseSwatch = cruises > 1
        ? `<i style="background:linear-gradient(90deg,${CRUISE_COLORS.slice(0, Math.min(cruises, 3)).join(',')})"></i>Cruises (each its own colour)`
        : `<i style="background:${CRUISE_COLORS[0]}"></i>Cruise`;
      d.innerHTML = `<span><i style="background:${COLORS.Flight}"></i>Flights</span>
        <span><i style="background:${COLORS.Hotel}"></i>Hotels</span>
        ${cruises ? `<span>${cruiseSwatch}</span>` : ''}
        <span><i style="background:${COLORS['Public Transport']}"></i>Transport</span>
        ${drives ? `<span><i style="background:${DRIVE_COLOR}"></i>Drives</span>` : ''}
        ${cycling ? `<span>${icon('Cycling')} Cycling viewing stop</span>` : ''}
        <span class="faint">Dashed = still to come</span>`;
      return d;
    },
  });
  new Key({ position: 'bottomleft' }).addTo(map);

  fitAll();
  setTimeout(declutter, 50);

  // Places in the order they are visited, with their dates; click to zoom in.
  if (listEl) {
    const places = [...markers].sort((a, b) => String(a.p.first).localeCompare(String(b.p.first)));
    listEl.innerHTML = places.length ? `<ol class="places">${places.map(({ p }, n) =>
      `<li><button type="button" data-place="${n}"><span class="dot-c" style="background:${p.color}">${p.icon}</span>
        <span class="pl">${esc(p.place || 'Place')}</span><span class="pd">${esc(p.dates.join(', '))}</span></button></li>`).join('')}</ol>` : '';
    listEl.onclick = e => {
      const b = e.target.closest('[data-place]');
      if (!b) return;
      const { marker, p } = places[+b.dataset.place];
      map.flyTo(p.at, Math.max(map.getZoom(), 7), { duration: 0.8 });
      setTimeout(() => marker.openPopup(), 850);
      el.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
    };
  }
  return [...missing];
}
