// Travel web – a trip on a world map (Leaflet + OpenStreetMap), like the
// app's Travel Map and the Follow website: flights as great circles, cruises
// along their ports (each cruise its own colour), dates beside each place,
// dashed = still to come.
//
// Places are found in your saved Destinations first (as the app does), then
// with Open-Meteo's place search; results are remembered in this browser.

import * as C from './core.js';

const CACHE_KEY = 'travel.geo.v1';
const cache = (() => { try { return JSON.parse(localStorage.getItem(CACHE_KEY) || '{}'); } catch { return {}; } })();
const saveCache = () => { try { localStorage.setItem(CACHE_KEY, JSON.stringify(cache)); } catch { /* ignore */ } };

const COLORS = { Flight: '#ff2d55', Hotel: '#32ade6', 'Car Hire': '#34c759', 'Public Transport': '#ff9f0a', Transfer: '#ff9f0a', Taxi: '#ff9f0a' };
const CRUISE_COLORS = ['#af52de', '#40d9d1', '#ffd60a', '#d99461', '#5e5ce6', '#f28cf2', '#99ccd9', '#b0b0b8'];
const JOURNEYS = new Set(['Flight', 'Public Transport', 'Transfer', 'Taxi', 'Car Hire', 'Cruise']);

const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

async function search(name) {
  const url = `https://geocoding-api.open-meteo.com/v1/search?count=1&language=en&format=json&name=${encodeURIComponent(name)}`;
  const r = await fetch(url);
  if (!r.ok) return null;
  const j = await r.json();
  const g = j.results?.[0];
  return g ? [Math.round(g.latitude * 1e4) / 1e4, Math.round(g.longitude * 1e4) / 1e4] : null;
}

/** [lat, lon] for a place name, or null. */
async function locate(place, destinations) {
  const name = String(place || '').trim();
  if (!name || C.isAtSea(name)) return null;
  const d = C.matchDestination(name, destinations);
  if (d && (Math.abs(+d.latitude) > 1e-4 || Math.abs(+d.longitude) > 1e-4)) return [+d.latitude, +d.longitude];
  const key = C.normalizedKey(name);
  if (key in cache) return cache[key];
  let found = null;
  try {
    found = await search(name);
    const first = name.split(',')[0].trim();
    if (!found && first && first !== name) found = await search(first);
  } catch { return null; } // offline: try again next time
  cache[key] = found;
  saveCache();
  return found;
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

/**
 * Draws `trip` into the element `el`. `destinations` are the saved
 * Destinations ({name, city, code, region, country, latitude, longitude}).
 * Returns the places that could not be found.
 */
export async function renderTripMap(el, trip, zone, destinations) {
  if (current) { current.remove(); current = null; }
  if (!window.L) { el.innerHTML = '<p class="muted">The map could not load. Check the internet connection.</p>'; return []; }
  const L = window.L;
  const now = Date.now();
  const items = [...(trip.items || [])].sort(C.itineraryOrder);
  const pins = new Map(); // "lat,lon" -> {at, color, icon, place, dates[]}
  const lines = [];
  const missing = new Set();
  let cruiseNo = 0;

  const status = i => (Date.parse(i.endDate) <= now ? 'done' : Date.parse(i.startDate) <= now ? 'now' : 'future');
  const pin = (at, color, icon, place, from, to) => {
    if (!at) return;
    const k = at.join(',');
    if (!pins.has(k)) pins.set(k, { at, color, icon, place, dates: [] });
    const label = dayRange(from, to);
    if (!pins.get(k).dates.includes(label)) pins.get(k).dates.push(label);
  };
  const find = async name => {
    const at = await locate(name, destinations);
    if (!at && name && !C.isAtSea(name)) missing.add(String(name).trim());
    return at;
  };

  for (const i of items) {
    const color = i.category === 'Cruise' ? CRUISE_COLORS[cruiseNo++ % CRUISE_COLORS.length] : (COLORS[i.category] || '#f2db94');
    const icon = C.categoryIcon(i.category);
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
    if (placed.length >= 2) {
      points = placed.map(p => p.at);
      for (const p of placed) pin(p.at, color, icon, p.stop.placeName, p.stop.arrival, p.stop.arrivalAllDay ? null : p.stop.departure);
    } else {
      const from = JOURNEYS.has(i.category) ? await find(i.departureLocation) : null;
      const to = JOURNEYS.has(i.category) ? await find(i.arrivalLocation) : null;
      if (from && to && from.join() !== to.join()) points = i.category === 'Flight' ? arc(from, to) : [from, to];
      pin(from, color, icon, i.departureLocation, s);
      pin(to, color, icon, i.arrivalLocation, e);
      pin(await find(i.location), color, icon, i.location, s, e);
    }
    if (points.length >= 2) {
      const st = status(i);
      lines.push(L.polyline(points, {
        color, weight: st === 'now' ? 5 : 3.5, opacity: st === 'done' ? 0.55 : 0.95,
        dashArray: st === 'future' ? '10 7' : null,
      }));
    }
  }

  const all = [...pins.values()].map(p => p.at);
  el.innerHTML = '';
  const width = el.clientWidth || 600;
  // Never zoom out past one world width (that would show the world twice).
  const minZoom = Math.max(1, Math.ceil(Math.log2(width / 256)));
  const map = L.map(el, {
    worldCopyJump: false, minZoom, maxBounds: [[-85, -200], [85, 200]], maxBoundsViscosity: 1, zoomSnap: 0.25,
  });
  current = map;
  L.tileLayer('https://tile.openstreetmap.org/{z}/{x}/{y}.png', {
    noWrap: true, maxZoom: 18, attribution: '&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a> contributors',
  }).addTo(map);
  for (const l of lines) l.addTo(map);
  for (const p of pins.values()) {
    const marker = L.marker(p.at, {
      icon: L.divIcon({ className: 'pin', html: `<span style="background:${p.color}">${p.icon}</span>`, iconSize: [28, 28], iconAnchor: [14, 14] }),
      title: p.place,
    }).addTo(map);
    const label = p.dates.length <= 2 ? p.dates.join(' / ') : `${p.dates.slice(0, 2).join(' / ')} +${p.dates.length - 2}`;
    marker.bindTooltip(esc(label), { permanent: true, direction: 'right', offset: [12, 0], className: 'pin-date' });
    marker.bindPopup(`<strong>${esc(p.place)}</strong><br>${esc(p.dates.join(' · '))}`);
  }
  if (all.length >= 2) map.fitBounds(L.latLngBounds(all), { padding: [40, 40], maxZoom: 10 });
  else if (all.length === 1) map.setView(all[0], 6);
  else map.setView([30, 0], minZoom);
  return [...missing];
}
