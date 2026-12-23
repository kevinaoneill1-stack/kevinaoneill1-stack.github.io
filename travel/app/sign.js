// Travel web – the yellow sign at the top of a trip: its name, the countdown
// and the trip line (the whole trip drawn to scale), and the pieces of the
// itinerary tickets that need working out.

import * as C from './core.js?v=17';
import { icon } from './icons.js?v=17';

const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const DAY = 86400000;
const ms = w => Date.UTC(+w.slice(0, 4), +w.slice(5, 7) - 1, +w.slice(8, 10), +(w.slice(11, 13) || 0), +(w.slice(14, 16) || 0));
const plural = (n, word) => `${n} ${word}${n === 1 ? '' : 's'}`;

/** Journeys marked above the line; taxis and transfers would only crowd it. */
const MARKED = new Set(['Flight', 'Public Transport', 'Drive', 'Car Hire']);
const MARK_GAP = 3.4; // % of the line: closer than this and icons would overlap

/** "28 days to go", "Day 4 of 8", or nothing for a trip that is over. */
function countdown(first, last, today, status) {
  if (status === 'Cancelled') return '';
  const tiles = n => `<span class="flaps" aria-hidden="true">${[...String(n)].map(d => `<i>${d}</i>`).join('')}</span>`;
  if (today < first) {
    const n = Math.round((ms(first) - ms(today)) / DAY);
    return `<p class="count"><span class="sr">${plural(n, 'day')} to go</span>${tiles(n)}<span aria-hidden="true">${n === 1 ? 'day' : 'days'} to go</span></p>`;
  }
  if (today <= last) {
    const n = C.nights(first, today) + 1, of = C.nights(first, last) + 1;
    return `<p class="count"><span class="sr">Day ${n} of ${of}</span><span aria-hidden="true">Day</span>${tiles(n)}<span aria-hidden="true">of ${of}</span></p>`;
  }
  return '';
}

/**
 * The trip line: stays and cruises as bars, journeys as icons above them, to
 * scale from the first day to the last. Hatching shows between the bars
 * where there is no stay. Each piece goes to its item.
 */
function tripLine(trip, zone, today) {
  const first = C.wallDay(C.toWall(trip.startDate, zone)), last = C.wallDay(C.toWall(trip.endDate, zone));
  if (!first || !last || last < first) return '';
  const days = Math.round((ms(last) - ms(first)) / DAY) + 1;
  const start = ms(first), total = days * DAY;
  const at = w => Math.min(100, Math.max(0, (ms(w) - start) / total * 100));
  const items = C.sortedItems(trip);
  if (!items.length) return '';
  const go = i => `data-act="goto-item" data-trip="${esc(trip.id)}" data-id="${esc(i.id)}"`;

  let bars = '', order = 0;
  const lanes = []; // where each lane is free from, in %
  for (const i of items) {
    if (!C.isNightlyStay(i)) continue;
    const a = at(C.toWall(i.startDate, zone)), b = at(C.toWall(i.endDate, zone));
    if (b <= a) continue;
    let lane = lanes.findIndex(end => end <= a + 0.5);
    if (lane < 0) lane = lanes.push(0) - 1;
    lanes[lane] = b;
    const n = C.itemNights(i, zone);
    const name = `${i.title || i.category}, ${plural(n, 'night')} from ${C.fmtShort(C.toWall(i.startDate, zone))}`;
    bars += `<button type="button" class="tl-bar" data-cat="${esc(i.category)}" ${go(i)} title="${esc(name)}" aria-label="${esc(name)}"
      style="left:${a.toFixed(2)}%;width:${(b - a).toFixed(2)}%;--lane:${lane};--n:${order++}">${icon(i.category)}<span>${esc(i.title || i.category)}</span></button>`;
  }

  let marks = '', lastAt = -100;
  for (const i of items) {
    if (bars ? !MARKED.has(i.category) : C.isNightlyStay(i)) continue; // with no stays, everything is marked
    const w = C.toWall(i.startDate, zone);
    const x = at(w);
    if (x - lastAt < MARK_GAP) continue; // its neighbour already marks this day
    lastAt = x;
    const name = `${i.title || i.category}, ${C.fmtShort(w)} ${C.fmtTime(w)}`;
    marks += `<button type="button" class="tl-mark" data-cat="${esc(i.category)}" ${go(i)} title="${esc(name)}" aria-label="${esc(name)}" style="left:${x.toFixed(2)}%">${icon(i.category)}</button>`;
  }

  // Dates under the line: every day of a short trip, else evenly spaced.
  const step = Math.ceil(days / 12);
  let ticks = '', month = '';
  for (let d = 0; d < days; d += step) {
    const day = new Date(start + d * DAY).toISOString().slice(0, 10);
    const [n, m] = C.fmtShort(day).split(' ');
    ticks += `<span style="left:${(d / days * 100).toFixed(2)}%"><b>${esc(n)}</b>${m !== month ? `<small>${esc(m)}</small>` : ''}</span>`;
    month = m;
  }
  const now = today >= first && today <= last ? `<span class="tl-now" style="left:${at(C.nowWall()).toFixed(2)}%"></span>` : '';
  return `<div class="trip-line" style="--lanes:${Math.max(1, lanes.length)}">
    ${marks ? `<div class="tl-marks">${marks}</div>` : ''}
    <div class="tl-bars${bars ? '' : ' bare'}">${bars}${now}</div>
    <div class="tl-days" aria-hidden="true">${ticks}</div>
  </div>`;
}

/** The sign. `foot` is what goes in its black strip (tabs, or a link to the trip); `brief` leaves out the line and summary on a phone. */
export function signHtml(trip, zone, { foot = '', budget = '', heading = 'h1', brief = false } = {}) {
  const s = C.toWall(trip.startDate, zone), e = C.toWall(trip.endDate, zone);
  const first = C.wallDay(s), last = C.wallDay(e), today = C.wallDay(C.nowWall());
  const status = trip.status || 'Planned';
  return `<section class="sign${brief ? ' brief' : ''}" data-trip="${esc(trip.id)}">
    <div class="sign-top">
      <div class="sign-name">
        <${heading}>${esc(trip.title || 'Untitled trip')}</${heading}>
        <p class="meta"><span>${esc(C.fmtDate(s))} – ${esc(C.fmtDate(e))}</span><span>${plural(C.nights(s, e), 'night')}</span>
          ${trip.destination ? `<span>${esc(trip.destination)}</span>` : ''}
          <span class="sign-status st-${esc(status)}">${esc(status)}</span>${budget ? `<span class="cost">${esc(budget)}</span>` : ''}</p>
        ${trip.summary ? `<p class="text-block">${esc(trip.summary)}</p>` : ''}
      </div>
      ${countdown(first, last, today, trip.status)}
    </div>
    ${tripLine(trip, zone, today)}
    ${foot}
  </section>`;
}

/** "DUB - MAD (IB1884)" -> {from: 'DUB', to: 'MAD', rest: 'IB1884'}, or null when the title has no two airport codes. */
export function flightCodes(title) {
  const m = /^\s*(?:\d+[a-z]?[.):\s]\s*)?([A-Z]{3})\s*(?:-|–|—|→|>|to)\s*([A-Z]{3})\b\s*(.*)$/.exec(String(title || ''));
  return m ? { from: m[1], to: m[2], rest: m[3].trim().replace(/^\((.*)\)$/, '$1').trim() } : null;
}

/** A cruise's ports in order, with days at sea between them as one wave each run. */
export function portsHtml(item, zone) {
  const stops = C.cruiseStops(item, zone);
  if (!stops.some(s => !C.isAtSea(s.placeName))) return '';
  let html = '', sea = 0;
  const flush = () => {
    if (sea) html += `<span class="port sea">${icon('At Sea')}<span>${plural(sea, 'day')} at sea</span></span>`;
    sea = 0;
  };
  for (const s of stops) {
    if (C.isAtSea(s.placeName)) { sea++; continue; }
    flush();
    html += `<span class="port"><b>${esc(C.fmtShort(s.arrival))}</b><span>${esc(s.placeName)}</span></span>`;
  }
  flush();
  return `<span class="ports">${html}</span>`;
}
