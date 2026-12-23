// Travel web – data helpers.
//
// Records are kept in exactly the format the Travel app (MyTravelApp_FL)
// writes to Firestore: each document holds the record as `json` text in the
// iOS-compatible backup format. These helpers only change the fields the
// website edits and leave every other field (cruise stops, documents,
// checklists, costs, sub-trips…) exactly as it was.
//
// Dates: like the app, itinerary times are "itinerary clock" wall times
// (normally Europe/Dublin) stored as real instants:
//   "2026-11-20T09:00:00Z"  <->  wall "2026-11-20T09:00" on Europe/Dublin.

export const DEFAULT_ZONE = 'Europe/Dublin';

export const STATUSES = ['Planned', 'Confirmed', 'Completed', 'Cancelled'];

export const CATEGORIES = [
  ['Flight', '✈️'], ['Hotel', '🏨'], ['Cruise', '🚢'], ['Car Hire', '🚗'], ['Drive', '🛣️'],
  ['Public Transport', '🚆'], ['Transfer', '🚐'], ['Taxi', '🚕'],
  ['Excursion', '🗺️'], ['Activity', '🚶'], ['Airport Lounge', '☕'],
  ['Restaurant', '🍽️'], ['Bar', '🍷'], ['Appointment', '📅'], ['Other', '📍'],
];
export const ROUTE_CATEGORIES = new Set(['Flight', 'Public Transport', 'Transfer', 'Taxi', 'Car Hire', 'Drive', 'Cruise']);
export const RATINGS = ['Not Rated', 'Bad', 'Fair', 'Good', 'Excellent'];
export const CURRENCIES = ['EUR', 'GBP', 'USD', 'CAD', 'AUD', 'CHF', 'JPY'];

export function categoryIcon(label) {
  return (CATEGORIES.find(c => c[0] === label) || CATEGORIES[CATEGORIES.length - 1])[1];
}

/** Upper-case UUID, like the app. */
export function newId() {
  if (globalThis.crypto?.randomUUID) return crypto.randomUUID().toUpperCase();
  const b = crypto.getRandomValues(new Uint8Array(16));
  b[6] = (b[6] & 0x0f) | 0x40; b[8] = (b[8] & 0x3f) | 0x80;
  const h = [...b].map(x => x.toString(16).padStart(2, '0')).join('');
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-${h.slice(12, 16)}-${h.slice(16, 20)}-${h.slice(20)}`.toUpperCase();
}

// ------------------------------------------------------------------ clock

const REFERENCE_MS = Date.UTC(2001, 0, 1); // Swift reference date
const pad = (n, w = 2) => String(n).padStart(w, '0');
const formatters = new Map();

function zoneFields(ms, zone) {
  let f = formatters.get(zone);
  if (!f) {
    f = new Intl.DateTimeFormat('en-GB', {
      timeZone: zone, hourCycle: 'h23', year: 'numeric', month: '2-digit', day: '2-digit',
      hour: '2-digit', minute: '2-digit', second: '2-digit',
    });
    formatters.set(zone, f);
  }
  const p = {};
  for (const part of f.formatToParts(new Date(ms))) p[part.type] = part.value;
  return { y: +p.year, mo: +p.month, d: +p.day, h: +p.hour % 24, mi: +p.minute, s: +p.second };
}

export function isValidZone(zone) {
  try { new Intl.DateTimeFormat('en', { timeZone: zone }); return true; } catch { return false; }
}

/** Stored value (ISO string or Swift reference seconds) -> wall "YYYY-MM-DDTHH:MM:SS". */
export function toWall(value, zone = DEFAULT_ZONE) {
  let ms;
  if (typeof value === 'number') ms = REFERENCE_MS + Math.round(value * 1000);
  else if (typeof value === 'string' && value) {
    ms = Date.parse(/[zZ]|[+-]\d\d:?\d\d$/.test(value) ? value : value + 'Z');
  }
  if (ms === undefined || Number.isNaN(ms)) return '';
  const f = zoneFields(ms, zone);
  return `${pad(f.y, 4)}-${pad(f.mo)}-${pad(f.d)}T${pad(f.h)}:${pad(f.mi)}:${pad(f.s)}`;
}

function wallMs(wall) {
  const m = /^(\d{4})-(\d\d)-(\d\d)(?:T(\d\d):(\d\d)(?::(\d\d))?)?/.exec(wall || '');
  if (!m) return NaN;
  return Date.UTC(+m[1], +m[2] - 1, +m[3], +(m[4] || 0), +(m[5] || 0), +(m[6] || 0));
}

/** Wall "YYYY-MM-DDTHH:MM[:SS]" on the itinerary clock -> "YYYY-MM-DDTHH:MM:SSZ". */
export function fromWall(wall, zone = DEFAULT_ZONE) {
  const target = wallMs(wall);
  if (Number.isNaN(target)) throw new Error(`Invalid date: ${wall}`);
  // Find the instant whose wall time in `zone` is `target`. Around a
  // daylight-saving change try both offsets; for a time that does not exist
  // (clocks go forward) the later instant is used.
  const offset = ms => { const f = zoneFields(ms, zone); return Date.UTC(f.y, f.mo - 1, f.d, f.h, f.mi, f.s) - ms; };
  const a = target - offset(target);
  const b = target - offset(a);
  const fits = ms => ms + offset(ms) === target;
  const guess = fits(a) && fits(b) ? Math.min(a, b) : fits(a) ? a : fits(b) ? b : Math.max(a, b);
  const u = new Date(guess);
  return `${pad(u.getUTCFullYear(), 4)}-${pad(u.getUTCMonth() + 1)}-${pad(u.getUTCDate())}` +
    `T${pad(u.getUTCHours())}:${pad(u.getUTCMinutes())}:${pad(u.getUTCSeconds())}Z`;
}

/** The browser's local time as a wall value (the app's TravelClock.now). */
export function nowWall(date = new Date()) {
  return `${pad(date.getFullYear(), 4)}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}` +
    `T${pad(date.getHours())}:${pad(date.getMinutes())}:${pad(date.getSeconds())}`;
}

/** Wall value for an <input type="datetime-local"> (minutes). */
export const inputValue = wall => (wall || '').slice(0, 16);

const dateFmt = new Intl.DateTimeFormat('en-IE', { timeZone: 'UTC', weekday: 'short', day: 'numeric', month: 'short', year: 'numeric' });
const shortFmt = new Intl.DateTimeFormat('en-IE', { timeZone: 'UTC', day: 'numeric', month: 'short' });
const dayFmt = new Intl.DateTimeFormat('en-IE', { timeZone: 'UTC', weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' });
export const fmtDate = wall => (wall ? dateFmt.format(wallMs(wall)) : '');
export const fmtShort = wall => (wall ? shortFmt.format(wallMs(wall)) : '');
export const fmtDay = wall => (wall ? dayFmt.format(wallMs(wall)) : '');
export const fmtTime = wall => (wall ? wall.slice(11, 16) : '');
export const wallDay = wall => (wall || '').slice(0, 10);

/** Calendar nights between two wall values. */
export function nights(startWall, endWall) {
  const a = wallMs(wallDay(startWall)), b = wallMs(wallDay(endWall));
  return Math.max(0, Math.round((b - a) / 86400000));
}

// ------------------------------------------------------------------ records

export function parseRecord(data) {
  if (!data || typeof data.json !== 'string') return null;
  try { return JSON.parse(data.json); } catch { return null; }
}

/** Cruise stops kept in an item's otherCostNotes (read only on the web). */
export function cruiseStops(item, zone = DEFAULT_ZONE) {
  if (item?.category === 'Drive') return []; // a drive's stops share this field
  const text = (item.otherCostNotes || '').trim();
  if (!text.startsWith('[')) return [];
  try {
    return JSON.parse(text).map(s => {
      const arrival = toWall(s.arrivalDate, zone);
      let departure = toWall(s.departureDate ?? s.arrivalDate, zone);
      // As in the app: an All Day departure never comes before arrival.
      if (s.departureAllDay && wallDay(departure) < wallDay(arrival)) departure = arrival;
      return {
        id: s.id || '',
        placeName: s.placeName || '',
        arrival,
        departure,
        arrivalAllDay: !!s.arrivalAllDay,
        departureAllDay: !!s.departureAllDay,
      };
    }).sort((a, b) => a.arrival.localeCompare(b.arrival) || normalizedKey(a.placeName).localeCompare(normalizedKey(b.placeName)));
  } catch { return []; }
}

/**
 * Sets a date field from a form value. If the form still shows the value the
 * record already had (to the minute), the stored value is kept unchanged so
 * seconds and the original encoding survive an edit.
 */
function setDate(rec, key, formWall, zone) {
  const before = rec[key] === undefined ? '' : inputValue(toWall(rec[key], zone));
  if (rec[key] !== undefined && before === inputValue(formWall)) return;
  rec[key] = fromWall(formWall, zone);
}

const str = v => (v ?? '').toString().trim();
const num = v => {
  const n = typeof v === 'number' ? v : parseFloat(String(v ?? '').replace(',', '.'));
  return Number.isFinite(n) ? n : 0;
};

/** A new trip with every field the app writes. */
export function newTrip(fields, zone = DEFAULT_ZONE, now = nowWall()) {
  const t = {
    id: newId(), title: '', destination: '', summary: '', notes: '', status: 'Planned',
    createdAt: fromWall(now, zone), updatedAt: fromWall(now, zone),
    plannedBudgetAmount: 0, plannedBudgetCurrencyCode: 'EUR',
    travellers: [], subTrips: [], items: [], activityPlaceIDs: [], otherCosts: [],
    checklistItems: [], documents: [],
  };
  return editTrip(t, fields, zone, now);
}

/** Returns a copy of `trip` with the website's trip fields changed. */
export function editTrip(trip, fields, zone = DEFAULT_ZONE, now = nowWall()) {
  const t = structuredClone(trip);
  if ('title' in fields) t.title = str(fields.title);
  if ('destination' in fields) t.destination = str(fields.destination);
  if ('summary' in fields) t.summary = str(fields.summary);
  if ('notes' in fields) t.notes = str(fields.notes);
  if ('status' in fields && STATUSES.includes(fields.status)) t.status = fields.status;
  if ('plannedBudgetAmount' in fields) t.plannedBudgetAmount = num(fields.plannedBudgetAmount);
  if ('plannedBudgetCurrencyCode' in fields) t.plannedBudgetCurrencyCode = str(fields.plannedBudgetCurrencyCode).toUpperCase() || 'EUR';
  if (fields.startDate) setDate(t, 'startDate', fields.startDate, zone);
  if (fields.endDate) setDate(t, 'endDate', fields.endDate, zone);
  if (Date.parse(t.endDate) < Date.parse(t.startDate)) t.endDate = t.startDate;
  if (!t.title) throw new Error('Please enter a trip name.');
  t.updatedAt = fromWall(now, zone);
  return t;
}

/** A blank itinerary item with every field the app writes. */
export function blankItem() {
  return {
    id: newId(), title: '', category: 'Flight', confirmationNumber: '', location: '',
    departureLocation: '', arrivalLocation: '', details: '', notes: '', isConfirmed: false,
    rating: 'Not Rated', costAmount: 0, otherCostAmount: 0, otherCostNotes: '',
    currencyCode: 'EUR', providerName: '', travellerIDs: [],
  };
}

/**
 * Returns a copy of `trip` with the item added or changed. Only the fields in
 * `fields` change; anything else on the item (cruise stops, other costs…) stays.
 */
export function upsertItem(trip, itemId, fields, zone = DEFAULT_ZONE, now = nowWall(), providers = []) {
  const t = structuredClone(trip);
  t.items = Array.isArray(t.items) ? t.items : [];
  let item = itemId ? t.items.find(i => (i.id || '').toUpperCase() === itemId.toUpperCase()) : null;
  const isNew = !item;
  if (isNew) item = blankItem();
  for (const k of ['title', 'confirmationNumber', 'location', 'departureLocation', 'arrivalLocation', 'details', 'notes']) {
    if (k in fields) item[k] = str(fields[k]);
  }
  if ('category' in fields && CATEGORIES.some(c => c[0] === fields.category)) {
    // Cruise ports and drive stops share one stored field (as in the app):
    // switching between them clears the stops of the other kind.
    const was = item.category, to = fields.category;
    if ((was === 'Drive') !== (to === 'Drive') && (was === 'Cruise' || was === 'Drive') &&
      str(item.otherCostNotes).startsWith('[')) item.otherCostNotes = '';
    item.category = to;
  }
  if ('rating' in fields && RATINGS.includes(fields.rating)) item.rating = fields.rating;
  if ('isConfirmed' in fields) item.isConfirmed = !!fields.isConfirmed;
  if ('costAmount' in fields) item.costAmount = num(fields.costAmount);
  if ('currencyCode' in fields) item.currencyCode = str(fields.currencyCode).toUpperCase() || 'EUR';
  if ('subTripID' in fields) {
    if (fields.subTripID) item.subTripID = fields.subTripID; else delete item.subTripID;
  }
  if ('providerID' in fields) {
    if (fields.providerID) {
      item.providerID = fields.providerID;
      const p = providers.find(p => p.id === fields.providerID);
      if (p) item.providerName = p.name || '';
    } else if (item.providerID) {
      delete item.providerID;
      item.providerName = '';
    }
  }
  if (fields.startDate) setDate(item, 'startDate', fields.startDate, zone);
  if (fields.endDate) setDate(item, 'endDate', fields.endDate, zone);
  if (!item.startDate) throw new Error('Please enter a start time.');
  if (!item.endDate || Date.parse(item.endDate) < Date.parse(item.startDate)) item.endDate = item.startDate;
  if (!item.title) item.title = item.category; // as the app does
  if (isNew) t.items.push(item);
  t.updatedAt = fromWall(now, zone);
  return { trip: t, itemId: item.id };
}

export function removeItem(trip, itemId, zone = DEFAULT_ZONE, now = nowWall()) {
  const t = structuredClone(trip);
  t.items = (t.items || []).filter(i => (i.id || '').toUpperCase() !== itemId.toUpperCase());
  // Documents attached to the deleted item stay with the trip, as in the app.
  t.updatedAt = fromWall(now, zone);
  return t;
}

/** Items sorted like the app: start time, then title. */
export function sortedItems(trip) {
  return [...(trip.items || [])].sort((a, b) =>
    (Date.parse(a.startDate) - Date.parse(b.startDate)) ||
    (a.title || '').toLowerCase().localeCompare((b.title || '').toLowerCase()));
}

export function sortedTrips(trips) {
  return [...trips].sort((a, b) =>
    (Date.parse(a.startDate) - Date.parse(b.startDate)) ||
    (Date.parse(a.endDate) - Date.parse(b.endDate)) ||
    (a.title || '').toLowerCase().localeCompare((b.title || '').toLowerCase()));
}

// ------------------------------------------------------------------ names

const ACCENTS = { à: 'a', á: 'a', â: 'a', ã: 'a', ä: 'a', å: 'a', ç: 'c', è: 'e', é: 'e', ê: 'e', ë: 'e', ì: 'i',
  í: 'i', î: 'i', ï: 'i', ñ: 'n', ò: 'o', ó: 'o', ô: 'o', õ: 'o', ö: 'o', ø: 'o', ù: 'u', ú: 'u', û: 'u', ü: 'u',
  ý: 'y', ÿ: 'y', ß: 'ss' };

/** The app's normalizedKey: lower case, accents removed, single spaces. */
export function normalizedKey(raw) {
  return [...String(raw || '').trim().toLowerCase()].map(ch => ACCENTS[ch] ?? ch).join('').replace(/\s+/g, ' ');
}

export const isAtSea = name => ['at sea', 'at-sea', 'sea day'].includes(normalizedKey(name));

/** The app's TravelStore.matchDestination: name, display name or city; an airport-style code; then the city part. */
export function matchDestination(place, destinations) {
  const target = normalizedKey(place);
  if (!target) return null;
  const display = d => [d.name, d.region, d.country].map(x => (x || '').trim()).filter(Boolean).join(', ');
  for (const d of destinations) if ([d.name, display(d), d.city].map(normalizedKey).includes(target)) return d;
  const code = String(place).trim().toUpperCase();
  if (code.length >= 3 && code.length <= 4 && !code.includes(' ')) {
    for (const d of destinations) if ((d.code || '').trim().toUpperCase() === code) return d;
  }
  const city = normalizedKey(String(place).split(',')[0]);
  if (!city || city === target) return null;
  for (const d of destinations) if ([d.name, d.city].map(normalizedKey).includes(city)) return d;
  return null;
}

// ------------------------------------------------------------------ summaries

const ms = v => Date.parse(v) || 0;

/** The app's itineraryOrder: start time, then title. */
export const itineraryOrder = (a, b) =>
  (ms(a.startDate) - ms(b.startDate)) || (a.title || '').toLowerCase().localeCompare((b.title || '').toLowerCase());

const NUMBERED = /^(\d+)([A-Za-z]?)(?:[.):\-]|\s)*/;

/** "12a. Dinner" -> {n: 12, suffix: 'a', title: 'Dinner'} (the app's SummaryEntry). */
export function parseNumberedTitle(title) {
  const t = String(title || '').trim();
  const m = NUMBERED.exec(t);
  if (!m || !m[0]) return { n: null, suffix: '', title: t };
  const rest = t.slice(m[0].length).trim();
  return { n: +m[1], suffix: m[2] || '', title: rest || t };
}

/** Items in the app's Trip Summary order: by day, then the number at the start of the title, then time. */
export function summaryOrder(trip, zone = DEFAULT_ZONE) {
  const day = i => wallDay(toWall(i.startDate, zone));
  return [...(trip.items || [])].sort((a, b) => {
    const d = day(a).localeCompare(day(b));
    if (d) return d;
    const pa = parseNumberedTitle(a.title), pb = parseNumberedTitle(b.title);
    if (pa.n !== null && pb.n !== null) {
      if (pa.n !== pb.n) return pa.n - pb.n;
      if (pa.suffix !== pb.suffix) return pa.suffix.localeCompare(pb.suffix);
    } else if (pa.n !== null) return -1;
    else if (pb.n !== null) return 1;
    return itineraryOrder(a, b);
  });
}

const CRUISE_ACTIVITY_TYPES = new Set(['Excursion', 'Activity', 'Restaurant', 'Bar', 'Appointment', 'Other']);

/** The app's cruiseActivities: activity-type items starting during the cruise. */
export function cruiseActivities(cruise, trip) {
  const start = ms(cruise.startDate);
  const end = Math.max(start, ms(cruise.endDate));
  return [...(trip.items || [])].sort(itineraryOrder).filter(i =>
    i.id !== cruise.id && CRUISE_ACTIVITY_TYPES.has(i.category) && ms(i.startDate) >= start && ms(i.startDate) <= end);
}

/** Hotel stays and cruises are priced per night. */
export const isNightlyStay = i => i.category === 'Hotel' || i.category === 'Cruise';

export function itemNights(i, zone = DEFAULT_ZONE) {
  return nights(toWall(i.startDate, zone), toWall(i.endDate, zone));
}

/** Average cost per night of one hotel stay or cruise, or null. */
export function costPerNight(i, zone = DEFAULT_ZONE) {
  const cost = Number(i.costAmount) || 0;
  const n = itemNights(i, zone);
  if (!isNightlyStay(i) || cost <= 0 || n <= 0) return null;
  return cost / n;
}

const currency = c => String(c || 'EUR').toUpperCase();

/** Costed hotel and cruise nights: {currency: cost per night}. */
export function stayAveragePerNight(items, zone = DEFAULT_ZONE) {
  const cost = {}, n = {};
  for (const i of items) {
    if (costPerNight(i, zone) === null) continue;
    const c = currency(i.currencyCode);
    cost[c] = (cost[c] || 0) + Number(i.costAmount);
    n[c] = (n[c] || 0) + itemNights(i, zone);
  }
  return Object.fromEntries(Object.keys(cost).map(c => [c, cost[c] / n[c]]));
}

/** All itinerary and other costs of the trip ÷ its nights: {currency: per night}. */
export function tripAveragePerNight(trip, zone = DEFAULT_ZONE) {
  const n = nights(toWall(trip.startDate, zone), toWall(trip.endDate, zone));
  if (n <= 0) return {};
  const totals = {};
  for (const i of trip.items || []) {
    const v = Number(i.costAmount) || 0;
    if (v > 0) totals[currency(i.currencyCode)] = (totals[currency(i.currencyCode)] || 0) + v;
  }
  for (const c of trip.otherCosts || []) {
    const v = Number(c.amount) || 0;
    if (v > 0) totals[currency(c.currencyCode)] = (totals[currency(c.currencyCode)] || 0) + v;
  }
  return Object.fromEntries(Object.keys(totals).map(c => [c, totals[c] / n]));
}

/**
 * The app's Expanded Trip Summary: no taxis, transfers or Other items; each
 * cruise followed by its ports, sea days and cruise activities.
 * Rows: {date (wall), time, type, title, item?, sub, confirmed?}.
 */
export function expandedRows(trip, zone = DEFAULT_ZONE) {
  const hidden = new Set(['Taxi', 'Transfer', 'Other']);
  const cruises = (trip.items || []).filter(i => i.category === 'Cruise');
  const activityIds = new Set(cruises.flatMap(c => cruiseActivities(c, trip).map(a => a.id)));
  const rows = [];
  for (const item of summaryOrder(trip, zone)) {
    if (hidden.has(item.category) || activityIds.has(item.id)) continue;
    const w = toWall(item.startDate, zone);
    rows.push({ date: w, time: fmtTime(w), type: item.category, title: parseNumberedTitle(item.title).title || item.category,
      item, sub: false, confirmed: !!item.isConfirmed });
    if (item.category !== 'Cruise') continue;
    const sub = [];
    for (const s of cruiseStops(item, zone)) {
      const sea = isAtSea(s.placeName);
      const arrival = s.arrivalAllDay ? 'All Day' : fmtTime(s.arrival);
      // A stay past midnight says so ("12:00 – 19:00 +1"), or it reads as the same day.
      const later = nights(s.arrival, s.departure);
      const departure = s.departureAllDay ? '' : ` – ${fmtTime(s.departure)}${later ? ` +${later}` : ''}`;
      sub.push({ date: s.arrival, time: sea ? '' : arrival + departure, type: sea ? 'At Sea' : 'Port',
        title: sea ? 'At Sea' : s.placeName, sub: true });
    }
    for (const a of cruiseActivities(item, trip)) {
      const aw = toWall(a.startDate, zone);
      sub.push({ date: aw, time: fmtTime(aw), type: a.category, title: a.title || a.category, item: a, sub: true,
        confirmed: !!a.isConfirmed });
    }
    sub.sort((a, b) => a.date.localeCompare(b.date));
    rows.push(...sub);
  }
  return rows;
}

// ------------------------------------------------------------------ trip check

const NEEDS_ROUTE = new Set(['Flight', 'Public Transport', 'Transfer', 'Taxi', 'Drive']);

/** The day `n` days after the wall day `day` ("YYYY-MM-DD"). */
const dayAfter = (day, n = 1) => new Date(wallMs(day) + n * 86400000).toISOString().slice(0, 10);

/** Days as short ranges: ["2027-03-03"] -> "3 Mar", three in a row -> "3 Mar – 5 Mar". */
function dayRuns(days) {
  const runs = [];
  for (const d of days) {
    const last = runs[runs.length - 1];
    if (last && dayAfter(last[1]) === d) last[1] = d; else runs.push([d, d]);
  }
  return runs.map(([a, b]) => (a === b ? fmtShort(a) : `${fmtShort(a)} – ${fmtShort(b)}`));
}

/**
 * Likely gaps in a trip, for you to look at: nights with nowhere booked,
 * journeys missing a place, items outside the trip dates and cruise days with
 * no port or sea day. Nothing is changed. Returns [{text, itemId?}].
 */
export function tripChecks(trip, zone = DEFAULT_ZONE) {
  const items = sortedItems(trip);
  const out = [];
  const span = i => [wallDay(toWall(i.startDate, zone)), wallDay(toWall(i.endDate ?? i.startDate, zone))];
  const [first, last] = span(trip);
  if (!first || !last) return out;

  // Nights: only for trips that have somewhere booked, as others may be at your own place.
  if (items.some(isNightlyStay)) {
    // A stay, or a journey through the night. Long activities (a spa pass) do not count.
    const covers = items.filter(i => isNightlyStay(i) || (NEEDS_ROUTE.has(i.category))).map(span);
    const free = [];
    for (let d = first; d < last && free.length < 400; d = dayAfter(d)) {
      if (!covers.some(([a, b]) => a <= d && d < b)) free.push(d);
    }
    for (const run of dayRuns(free)) {
      out.push({ text: `Nowhere to stay booked for ${run.includes('–') ? 'the nights of' : 'the night of'} ${run}.` });
    }
  }

  for (const i of items) {
    const name = i.title || i.category;
    const [a, b] = span(i);
    if (a < first || b > last) {
      out.push({ text: `${name} (${a === b ? fmtShort(a) : `${fmtShort(a)} – ${fmtShort(b)}`}) is outside the trip dates.`, itemId: i.id });
    }
    if (NEEDS_ROUTE.has(i.category)) {
      const from = str(i.departureLocation), to = str(i.arrivalLocation);
      if (!from || !to) out.push({ text: `${name} (${fmtShort(a)}) has no ${!from && !to ? 'From or To' : !from ? 'From' : 'To'} place.`, itemId: i.id });
    }
    if (i.category === 'Cruise') {
      const stops = cruiseStops(i, zone).filter(s => s.arrival);
      if (stops.length > 1) {
        const empty = [];
        const end = wallDay(stops[stops.length - 1].arrival);
        for (let d = wallDay(stops[0].arrival); d < end && empty.length < 400; d = dayAfter(d)) {
          if (!stops.some(s => wallDay(s.arrival) <= d && d <= wallDay(s.departure))) empty.push(d);
        }
        if (empty.length) out.push({ text: `${name}: no port or sea day for ${dayRuns(empty).join(', ')}.`, itemId: i.id });
      }
    }
  }
  return out;
}

// ------------------------------------------------------------------ drive stops

/**
 * A Drive item's stops between its From and To places, in driving order:
 * [{id, placeName, notes, cycling}]. Kept in otherCostNotes as JSON, as the
 * app does (Build 176+).
 */
export function driveStops(item) {
  if (item?.category !== 'Drive') return [];
  const text = (item.otherCostNotes || '').trim();
  if (!text.startsWith('[')) return [];
  try {
    const list = JSON.parse(text);
    return (Array.isArray(list) ? list : [])
      .filter(s => s && typeof s === 'object' && str(s.placeName))
      .map(s => ({ ...s, id: s.id || '', placeName: str(s.placeName), notes: s.notes || '', cycling: s.cycling === true }));
  } catch { return []; }
}

/** Every place a drive passes through, in order: From, the stops, To, each with whether it is a cycling viewing stop. */
export function driveRoute(item) {
  return [
    { place: str(item.departureLocation), cycling: false },
    ...driveStops(item).map(s => ({ place: s.placeName, cycling: s.cycling })),
    { place: str(item.arrivalLocation), cycling: false },
  ].filter(p => p.place);
}

/** "Dublin → Kilkenny 🚲 → Cork", marking cycling viewing stops. */
export function driveRouteText(item, arrow = ' → ', cyclingMark = ' 🚲') {
  return driveRoute(item).map(p => p.cycling ? p.place + cyclingMark : p.place).join(arrow);
}

/** Returns a copy of `trip` with the drive's stops replaced by `stops` ([{id, placeName, cycling}]). */
export function setDriveStops(trip, itemId, stops, zone = DEFAULT_ZONE, now = nowWall()) {
  const t = structuredClone(trip);
  const item = (t.items || []).find(i => (i.id || '').toUpperCase() === String(itemId).toUpperCase());
  if (!item) throw new Error('This drive has been deleted.');
  const before = new Map(driveStops(item).map(s => [String(s.id).toUpperCase(), s]));
  const kept = stops.filter(s => str(s.placeName)).map(s => {
    const old = before.get(String(s.id || '').toUpperCase()) || {};
    const out = { ...old, id: old.id || s.id || newId(), placeName: str(s.placeName), notes: old.notes || '' };
    if (s.cycling) out.cycling = true; else delete out.cycling;
    return out;
  });
  item.otherCostNotes = kept.length ? JSON.stringify(kept) : '';
  t.updatedAt = fromWall(now, zone);
  return t;
}

// ------------------------------------------------------------------ cruise stops (write)

/** Wall time -> Swift reference-date seconds (how the app stores cruise stops). */
export function toReferenceSeconds(wall, zone = DEFAULT_ZONE) {
  return (Date.parse(fromWall(wall, zone)) - REFERENCE_MS) / 1000;
}

/** The stops as stored, with ids and notes, for editing. */
export function rawCruiseStops(item) {
  const text = (item?.otherCostNotes || '').trim();
  if (!text.startsWith('[')) return [];
  try { return JSON.parse(text).filter(s => s && typeof s === 'object'); } catch { return []; }
}

/**
 * Returns a copy of `trip` with the cruise's stops replaced. `stops` are
 * {id?, placeName, arrival, departure (wall), arrivalAllDay, departureAllDay}.
 * Notes and unknown fields of existing stops are kept. Stored in the app's
 * format (reference-date seconds) and order (arrival, then name).
 */
export function setCruiseStops(trip, itemId, stops, zone = DEFAULT_ZONE, now = nowWall()) {
  const t = structuredClone(trip);
  const item = (t.items || []).find(i => (i.id || '').toUpperCase() === String(itemId).toUpperCase());
  if (!item) throw new Error('This cruise has been deleted.');
  const before = new Map(rawCruiseStops(item).map(s => [String(s.id || '').toUpperCase(), s]));
  const out = stops
    .filter(s => str(s.placeName))
    .map(s => {
      const old = before.get(String(s.id || '').toUpperCase()) || {};
      let departure = s.departure || s.arrival;
      if (departure < s.arrival) departure = s.arrival; // never leave before arriving
      return {
        ...old,
        id: old.id || s.id || newId(),
        placeName: str(s.placeName),
        arrivalDate: toReferenceSeconds(s.arrival, zone),
        departureDate: toReferenceSeconds(departure, zone),
        arrivalAllDay: !!s.arrivalAllDay,
        departureAllDay: !!s.departureAllDay,
        notes: old.notes || '',
      };
    })
    .sort((a, b) => (a.arrivalDate - b.arrivalDate) || normalizedKey(a.placeName).localeCompare(normalizedKey(b.placeName)));
  item.otherCostNotes = JSON.stringify(out);
  t.updatedAt = fromWall(now, zone);
  return t;
}
