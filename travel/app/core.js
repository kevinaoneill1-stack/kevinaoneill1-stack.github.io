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
  ['Flight', '✈️'], ['Hotel', '🏨'], ['Cruise', '🚢'], ['Car Hire', '🚗'],
  ['Public Transport', '🚆'], ['Transfer', '🚐'], ['Taxi', '🚕'],
  ['Excursion', '🗺️'], ['Activity', '🚶'], ['Airport Lounge', '☕'],
  ['Restaurant', '🍽️'], ['Bar', '🍷'], ['Appointment', '📅'], ['Other', '📍'],
];
export const ROUTE_CATEGORIES = new Set(['Flight', 'Public Transport', 'Transfer', 'Taxi', 'Car Hire', 'Cruise']);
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
  const text = (item.otherCostNotes || '').trim();
  if (!text.startsWith('[')) return [];
  try {
    return JSON.parse(text).map(s => ({
      placeName: s.placeName || '',
      arrival: toWall(s.arrivalDate, zone),
      departure: toWall(s.departureDate ?? s.arrivalDate, zone),
      arrivalAllDay: !!s.arrivalAllDay,
      departureAllDay: !!s.departureAllDay,
    }));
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
  if ('category' in fields && CATEGORIES.some(c => c[0] === fields.category)) item.category = fields.category;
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
