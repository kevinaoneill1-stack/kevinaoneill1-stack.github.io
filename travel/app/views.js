// Travel web – Trip Summary and Expanded Trip Summary, as in the app
// (summary_pages.dart). This is your private site, so costs and confirmation
// numbers are shown.

import * as C from './core.js';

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
    ${Object.keys(stay).length ? `<div><span class="muted">Avg hotel &amp; cruise</span> ${esc(perNightText(stay))}</div>` : ''}
    ${Object.keys(all).length ? `<div><span class="muted">Avg per night (all costs)</span> ${esc(perNightText(all))}</div>` : ''}
  </div>`;
}

/** The app's Trip Summary table: status, date, type, time, provider, title, confirmation, cost, per night. */
export function summaryHtml(trip, zone) {
  const items = C.summaryOrder(trip, zone);
  if (!items.length) return '<p class="muted">No itinerary items yet.</p>';
  const today = C.wallDay(C.nowWall());
  const rows = items.map(i => {
    const w = C.toWall(i.startDate, zone);
    const pn = C.costPerNight(i, zone);
    const cost = Number(i.costAmount) > 0 ? money(i.costAmount, i.currencyCode) : '';
    return `<tr class="${rowClass(i, zone, today)}" data-act="edit-item" data-id="${esc(i.id)}">
      <td>${dot(i.isConfirmed)}</td>
      <td class="nowrap">${esc(C.fmtDate(w))}</td>
      <td class="nowrap">${C.categoryIcon(i.category)} ${esc(i.category)}</td>
      <td class="num">${esc(C.fmtTime(w))}</td>
      <td>${esc(i.providerName || '')}</td>
      <td class="strong">${esc(C.parseNumberedTitle(i.title).title || i.category)}</td>
      <td>${esc(i.confirmationNumber || '')}</td>
      <td class="num">${esc(cost)}</td>
      <td class="num">${pn === null ? '' : esc(money(pn, i.currencyCode))}</td>
    </tr>`;
  }).join('');
  return `<div class="table-wrap"><table class="summary">
    <thead><tr><th></th><th>Date</th><th>Type</th><th>Time</th><th>Service Provider</th><th>Title</th>
      <th>Confirmation</th><th class="num">Cost</th><th class="num">Per Night</th></tr></thead>
    <tbody>${rows}</tbody></table></div>${averages(trip, zone)}
    <p class="muted small">Click a row to edit the item.</p>`;
}

/** The app's Expanded Trip Summary: no taxis, transfers or Other; cruises with their ports, sea days and activities. */
export function expandedHtml(trip, zone) {
  const rows = C.expandedRows(trip, zone);
  if (!rows.length) return '<p class="muted">Nothing to show – no itinerary items yet.</p>';
  const today = C.wallDay(C.nowWall());
  const html = rows.map(r => {
    const cls = r.sub ? (r.item ? 'x-sub x-activity' : 'x-sub') : rowClass(r.item, zone, today);
    const marker = r.sub ? '<span class="muted">↳</span>' : dot(r.confirmed);
    const pn = !r.sub && r.item ? C.costPerNight(r.item, zone) : null;
    const title = pn === null ? esc(r.title) : `${esc(r.title)} <span class="pn">(${esc(money(pn, r.item.currencyCode))} / night)</span>`;
    const clickable = r.item ? ` data-act="edit-item" data-id="${esc(r.item.id)}"` : '';
    return `<div class="x-row ${cls}"${clickable}>
      <span class="x-mark">${marker}</span>
      <span class="x-date">${esc(C.fmtDate(r.date))}</span>
      <span class="x-type">${esc(r.type)}</span>
      <span class="x-time">${esc(r.time)}</span>
      <span class="x-title">${title}</span>
    </div>`;
  }).join('');
  return `<div class="expanded">${html}</div>${averages(trip, zone)}`;
}
