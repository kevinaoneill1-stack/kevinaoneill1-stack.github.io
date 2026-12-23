// Travel web – Trip Summary and Expanded Trip Summary, as in the app
// (summary_pages.dart). This is your private site, so costs and confirmation
// numbers are shown.

import * as C from './core.js?v=16';

const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

export function money(amount, code) {
  const n = Number(amount) || 0;
  try { return new Intl.NumberFormat('en-IE', { style: 'currency', currency: code || 'EUR' }).format(n); } catch { return `${n.toFixed(2)} ${code || ''}`; }
}

/** "€142.50 / night" (several currencies joined with " + "), or "—". */
function perNightText(averages) {
  const keys = Object.keys(averages).sort();
  if (!keys.length) return '—';
  return `${keys.map(k => money(averages[k], k)).join(' + ')} / night`;
}

/** Row colour class as in the app: today grey, flights pink, hotels cyan, cruises purple. */
function rowClass(item, zone, today) {
  if (C.wallDay(C.toWall(item.startDate, zone)) === today) return 'r-today';
  return { Flight: 'r-flight', Hotel: 'r-hotel', Cruise: 'r-cruise' }[item.category] || '';
}

const dot = confirmed => `<span class="dot ${confirmed ? 'ok' : 'no'}" title="${confirmed ? 'Confirmed' : 'Not confirmed'}"></span>`;

function averages(trip, zone) {
  const stay = C.stayAveragePerNight(trip.items || [], zone);
  const all = C.tripAveragePerNight(trip, zone);
  if (!Object.keys(stay).length && !Object.keys(all).length) return '';
  return `<div class="averages">
    ${Object.keys(stay).length ? `<div><span class="muted">Average hotel &amp; cruise</span><strong>${esc(perNightText(stay))}</strong></div>` : ''}
    ${Object.keys(all).length ? `<div><span class="muted">Average per night, all costs</span><strong>${esc(perNightText(all))}</strong></div>` : ''}
  </div>`;
}

const dayFmt = new Intl.DateTimeFormat('en-IE', { timeZone: 'UTC', weekday: 'short', day: 'numeric', month: 'short' });
/** "Wed 20 Jan" (the year is in the trip heading). */
const shortDay = w => dayFmt.format(Date.UTC(+w.slice(0, 4), +w.slice(5, 7) - 1, +w.slice(8, 10)));

/** The app's Trip Summary table: status, date, type, time, provider, title, confirmation, cost, per night. */
export function summaryHtml(trip, zone) {
  const items = C.summaryOrder(trip, zone);
  if (!items.length) return '<p class="muted">No itinerary items yet.</p>';
  const today = C.wallDay(C.nowWall());
  let lastDay = '';
  const rows = items.map(i => {
    const w = C.toWall(i.startDate, zone);
    const day = C.wallDay(w);
    const first = day !== lastDay;
    lastDay = day;
    const pn = C.costPerNight(i, zone);
    const cost = Number(i.costAmount) > 0 ? money(i.costAmount, i.currencyCode) : '';
    return `<tr class="${rowClass(i, zone, today)}${first ? ' first' : ''}" data-cat="${esc(i.category)}" data-act="edit-item" data-id="${esc(i.id)}">
      <td class="c-dot">${dot(i.isConfirmed)}</td>
      <td class="c-date">${first ? esc(shortDay(w)) : ''}</td>
      <td class="c-time num">${esc(C.fmtTime(w))}</td>
      <td class="c-type"><span aria-hidden="true">${C.categoryIcon(i.category)}</span> ${esc(i.category)}</td>
      <td class="c-title"><button type="button" class="row-open">${esc(C.parseNumberedTitle(i.title).title || i.category)}</button></td>
      <td class="c-prov">${esc(i.providerName || '')}</td>
      <td class="c-conf">${esc(i.confirmationNumber || '')}</td>
      <td class="c-money num">${esc(cost)}</td>
      <td class="c-money num">${pn === null ? '' : esc(money(pn, i.currencyCode))}</td>
    </tr>`;
  }).join('');
  return `<div class="table-wrap"><table class="summary">
    <thead><tr><th></th><th>Date</th><th>Time</th><th>Type</th><th>Title</th><th>Provider</th>
      <th>Confirmation</th><th class="num c-money">Cost</th><th class="num c-money">Per night</th></tr></thead>
    <tbody>${rows}</tbody></table></div>${averages(trip, zone)}
    <p class="muted small">Click a row to edit the item.</p>`;
}

/** The app's Expanded Trip Summary: no taxis, transfers or Other; cruises with their ports, sea days and activities. */
export function expandedHtml(trip, zone) {
  const rows = C.expandedRows(trip, zone);
  if (!rows.length) return '<p class="muted">Nothing to show – no itinerary items yet.</p>';
  const today = C.wallDay(C.nowWall());
  let lastDay = '';
  let inCruise = false; // rows under a cruise share its colour strip
  const html = rows.map(r => {
    const day = C.wallDay(r.date);
    const first = day !== lastDay;
    lastDay = day;
    if (!r.sub) inCruise = r.item?.category === 'Cruise';
    const kind = r.sub ? (r.item ? 'x-activity' : (r.type === 'At Sea' ? 'x-sea' : 'x-port')) : '';
    const cls = ['x-row', r.sub ? 'x-sub' : rowClass(r.item, zone, today), kind, r.sub && inCruise ? 'x-in-cruise' : '', first ? 'first' : '']
      .filter(Boolean).join(' ');
    const marker = r.sub ? '<span class="x-arrow">↳</span>' : dot(r.confirmed);
    const pn = !r.sub && r.item ? C.costPerNight(r.item, zone) : null;
    const icon = r.item ? C.categoryIcon(r.item.category) : (r.type === 'At Sea' ? '🌊' : '⚓');
    const clickable = r.item ? ` data-act="edit-item" data-id="${esc(r.item.id)}"` : '';
    return `<div class="${cls}"${clickable}>
      <span class="x-mark">${marker}</span>
      <span class="x-date">${first ? esc(shortDay(r.date)) : ''}</span>
      <span class="x-time">${esc(r.time)}</span>
      <span class="x-type"><span aria-hidden="true">${icon}</span> ${esc(r.type)}</span>
      <span class="x-title">${r.item ? `<button type="button" class="row-open">${esc(r.title)}</button>` : esc(r.title)}</span>
      <span class="x-pn">${pn === null ? '' : `${esc(money(pn, r.item.currencyCode))}<small> / night</small>`}</span>
    </div>`;
  }).join('');
  return `<div class="expanded">
    <div class="x-row x-head"><span></span><span>Date</span><span>Time</span><span>Type</span><span>Title</span><span class="x-pn">Per night</span></div>
    ${html}</div>${averages(trip, zone)}
    <p class="muted small">Click an item to edit it. Ports and sea days are changed in the cruise.</p>`;
}
