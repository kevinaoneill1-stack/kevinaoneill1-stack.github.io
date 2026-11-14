// Travel web – view and edit your Travel app trips in a browser.
//
// Signs in to the same Firebase project as the app (Cloud Sync) and reads and
// writes the same Firestore documents (`trips/{tripId}`, where `members`
// includes you), so changes appear in the app within seconds and vice versa.

import { initializeApp } from 'firebase/app';
import {
  getAuth, onAuthStateChanged, signInWithEmailAndPassword, sendPasswordResetEmail, signOut,
} from 'firebase/auth';
import {
  getFirestore, collection, query, where, onSnapshot, doc, runTransaction, deleteDoc,
  serverTimestamp, arrayUnion,
} from 'firebase/firestore';
import * as C from './core.js';

// The app's own web configuration (lib/firebase_options.dart). These values
// identify the project; access to data is protected by sign-in and the
// Firestore security rules.
const firebaseConfig = {
  apiKey: 'AIzaSyDMLJ_QfWBmXvsVIqmDsmvDCNW4NR54TUQ',
  appId: '1:870100409633:web:3b535cb02ff7e0b4b27260',
  messagingSenderId: '870100409633',
  projectId: 'mytravelapp-1614d',
  authDomain: 'mytravelapp-1614d.firebaseapp.com',
  storageBucket: 'mytravelapp-1614d.firebasestorage.app',
};

const fb = initializeApp(firebaseConfig);
const auth = getAuth(fb);
const db = getFirestore(fb);

// ------------------------------------------------------------------ state

const state = {
  user: null,
  trips: new Map(),       // id -> parsed trip JSON
  providers: [],          // [{id, name, type}]
  loaded: false,
  search: '',
  zone: loadZone(),
  unsub: [],
};

function loadZone() {
  try {
    const z = localStorage.getItem('travel.zone');
    if (z && C.isValidZone(z)) return z;
  } catch { /* storage unavailable */ }
  return C.DEFAULT_ZONE;
}

const $ = id => document.getElementById(id);
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const wall = v => C.toWall(v, state.zone);

function toast(msg, ms = 3200) {
  const t = $('toast');
  t.textContent = msg;
  t.hidden = false;
  clearTimeout(toast.timer);
  toast.timer = setTimeout(() => { t.hidden = true; }, ms);
}

function show(screen) {
  for (const id of ['loading', 'signin', 'app']) $(id).hidden = id !== screen;
  const signedIn = screen === 'app';
  $('signOutBtn').hidden = !signedIn;
  $('settingsBtn').hidden = !signedIn;
  $('sync').hidden = !signedIn;
}

function setSync(text, offline = false) {
  const s = $('sync');
  s.textContent = text;
  s.classList.toggle('offline', offline);
}

// ------------------------------------------------------------------ auth

onAuthStateChanged(auth, user => {
  stopListening();
  state.user = user;
  state.trips.clear();
  state.providers = [];
  state.loaded = false;
  if (!user) {
    $('who').textContent = '';
    show('signin');
    return;
  }
  $('who').textContent = user.email || '';
  show('app');
  render();
  startListening(user.uid);
});

$('signinForm').addEventListener('submit', async e => {
  e.preventDefault();
  const f = e.currentTarget;
  const btn = f.querySelector('button[type=submit]');
  $('signinError').hidden = true;
  $('signinNote').hidden = true;
  btn.disabled = true;
  try {
    await signInWithEmailAndPassword(auth, f.email.value.trim(), f.password.value);
    f.password.value = '';
  } catch (err) {
    $('signinError').textContent = authMessage(err);
    $('signinError').hidden = false;
  } finally {
    btn.disabled = false;
  }
});

$('resetBtn').addEventListener('click', async () => {
  const email = $('signinForm').email.value.trim();
  $('signinError').hidden = true;
  $('signinNote').hidden = true;
  if (!email) {
    $('signinError').textContent = 'Enter your email address first.';
    $('signinError').hidden = false;
    return;
  }
  try {
    await sendPasswordResetEmail(auth, email);
    $('signinNote').textContent = `If ${email} has an account, a reset link is on its way.`;
    $('signinNote').hidden = false;
  } catch (err) {
    $('signinError').textContent = authMessage(err);
    $('signinError').hidden = false;
  }
});

$('signOutBtn').addEventListener('click', () => signOut(auth));

function authMessage(err) {
  const code = err?.code || '';
  if (/invalid-credential|wrong-password|user-not-found|invalid-login/.test(code)) return 'Email or password is not right.';
  if (code.includes('too-many-requests')) return 'Too many attempts. Wait a few minutes and try again.';
  if (code.includes('network')) return 'No connection to the internet.';
  if (code.includes('invalid-email')) return 'That email address is not valid.';
  return err?.message || String(err);
}

// ------------------------------------------------------------------ live data

function startListening(uid) {
  const tripsQuery = query(collection(db, 'trips'), where('members', 'array-contains', uid));
  state.unsub.push(onSnapshot(tripsQuery, { includeMetadataChanges: true }, snap => {
    for (const change of snap.docChanges()) {
      if (change.type === 'removed') {
        state.trips.delete(change.doc.id);
      } else {
        const t = C.parseRecord(change.doc.data());
        if (t) state.trips.set(change.doc.id, t);
      }
    }
    state.loaded = true;
    setSync(snap.metadata.fromCache ? 'Offline – showing saved copy' : 'Live', snap.metadata.fromCache);
    render();
  }, err => {
    setSync('Not syncing', true);
    toast(`Could not load trips: ${err.message}`, 8000);
  }));

  state.unsub.push(onSnapshot(collection(db, 'users', uid, 'providers'), snap => {
    state.providers = snap.docs.map(d => C.parseRecord(d.data())).filter(Boolean)
      .map(p => ({ id: (p.id || '').toUpperCase(), name: p.name || '', type: p.type || '' }))
      .sort((a, b) => a.name.localeCompare(b.name));
  }, () => { /* providers are optional */ }));
}

function stopListening() {
  for (const u of state.unsub) u();
  state.unsub = [];
}

// ------------------------------------------------------------------ writes

/**
 * Reads the latest copy of a trip, applies `mutate` and writes it back in the
 * app's format, all in one transaction so a change made in the app at the same
 * moment is not lost.
 */
async function writeTrip(tripId, mutate) {
  const uid = state.user.uid;
  const ref = doc(db, 'trips', tripId);
  return runTransaction(db, async tx => {
    const snap = await tx.get(ref);
    const current = snap.exists() ? C.parseRecord(snap.data()) : null;
    if (snap.exists() && !current) throw new Error('This trip could not be read.');
    const next = mutate(current);
    const payload = {
      json: JSON.stringify(next),
      modified: serverTimestamp(),
      modifiedBy: uid,
      members: arrayUnion(uid),
      title: next.title || '',
    };
    if (!snap.exists()) payload.owner = uid;
    tx.set(ref, payload, { merge: true });
    return next;
  });
}

function friendly(err) {
  const code = err?.code || '';
  if (code.includes('permission-denied')) return 'You do not have permission to change this trip.';
  if (code.includes('unavailable') || code.includes('failed-precondition')) return 'No connection – your change was not saved. Try again when you are online.';
  return err?.message || String(err);
}

// ------------------------------------------------------------------ routing

function currentTripId() {
  const m = /^#\/trip\/([^/]+)/.exec(location.hash);
  return m ? decodeURIComponent(m[1]) : null;
}
window.addEventListener('hashchange', () => render());

// ------------------------------------------------------------------ rendering

function render() {
  if (!state.user) return;
  renderList();
  renderDetail();
}

function tripMatches(t, q) {
  if (!q) return true;
  const hay = [t.title, t.destination, t.summary, t.notes,
    ...(t.items || []).flatMap(i => [i.title, i.location, i.departureLocation, i.arrivalLocation, i.confirmationNumber, i.providerName])]
    .join(' ').toLowerCase();
  return q.toLowerCase().split(/\s+/).every(w => hay.includes(w));
}

function renderList() {
  const el = $('tripList');
  if (!state.loaded) { el.innerHTML = '<p class="empty">Loading your trips…</p>'; return; }
  const trips = C.sortedTrips([...state.trips.values()].filter(t => tripMatches(t, state.search)));
  if (!trips.length) {
    el.innerHTML = `<p class="empty">${state.search ? 'No trips match your search.' :
      'No trips yet. Add one here or in the app (make sure Cloud Sync is on in the app).'}</p>`;
    return;
  }
  // Newest year first, trips in date order within each year (as in the app).
  const byYear = new Map();
  for (const t of trips) {
    const y = wall(t.startDate).slice(0, 4) || '—';
    if (!byYear.has(y)) byYear.set(y, []);
    byYear.get(y).push(t);
  }
  const selected = currentTripId();
  let html = '';
  for (const y of [...byYear.keys()].sort().reverse()) {
    html += `<div class="year">${esc(y)}</div>`;
    for (const t of byYear.get(y)) {
      const s = wall(t.startDate), e = wall(t.endDate);
      html += `<a class="trip-row ${t.id === selected ? 'selected' : ''}" href="#/trip/${encodeURIComponent(t.id)}">
        <div class="t">${esc(t.title || 'Untitled trip')}</div>
        <div class="s">${esc(C.fmtShort(s))} – ${esc(C.fmtDate(e))}${t.destination ? ' · ' + esc(t.destination) : ''}
          · <span class="st-${esc(t.status)}">${esc(t.status || 'Planned')}</span></div>
      </a>`;
    }
  }
  el.innerHTML = html;
}

function renderDetail() {
  const pane = $('detailPane');
  const id = currentTripId();
  $('app').classList.toggle('show-detail', !!id);
  if (!id) {
    pane.innerHTML = `<p class="empty">${state.loaded && state.trips.size ? 'Choose a trip to see its itinerary.' : ''}</p>`;
    return;
  }
  const t = state.trips.get(id);
  if (!t) {
    pane.innerHTML = state.loaded
      ? '<p class="empty">This trip is not available. It may have been deleted. <a href="#/">Back to trips</a></p>'
      : '<p class="empty">Loading…</p>';
    return;
  }
  const s = wall(t.startDate), e = wall(t.endDate);
  const n = C.nights(s, e);
  const budget = Number(t.plannedBudgetAmount) > 0 ? `Budget ${money(t.plannedBudgetAmount, t.plannedBudgetCurrencyCode)}` : '';

  let html = `
    <button class="ghost back" onclick="location.hash='#/'">‹ Trips</button>
    <h1>${esc(t.title || 'Untitled trip')}</h1>
    <div class="meta">
      <span>${esc(C.fmtDate(s))} – ${esc(C.fmtDate(e))}</span>
      <span>${n} night${n === 1 ? '' : 's'}</span>
      ${t.destination ? `<span>${esc(t.destination)}</span>` : ''}
      <span class="pill st-${esc(t.status)}">${esc(t.status || 'Planned')}</span>
      ${budget ? `<span>${esc(budget)}</span>` : ''}
    </div>
    ${t.summary ? `<p class="text-block">${esc(t.summary)}</p>` : ''}
    <div class="toolbar">
      <button class="primary" data-act="add-item">Add itinerary item</button>
      <button data-act="edit-trip">Edit trip</button>
    </div>`;

  html += `<h2 class="section">Itinerary <span class="badge">${(t.items || []).length} item${(t.items || []).length === 1 ? '' : 's'}</span></h2>`;
  const items = C.sortedItems(t);
  if (!items.length) html += '<p class="muted">No itinerary items yet.</p>';
  let lastDay = '';
  for (const it of items) {
    const is = wall(it.startDate), ie = wall(it.endDate);
    const day = C.wallDay(is);
    if (day !== lastDay) { html += `<div class="day">${esc(C.fmtDay(is))}</div>`; lastDay = day; }
    const route = C.ROUTE_CATEGORIES.has(it.category) && (it.departureLocation || it.arrivalLocation)
      ? `${it.departureLocation || '?'} → ${it.arrivalLocation || '?'}` : it.location;
    const until = C.wallDay(ie) !== day ? `until ${C.fmtShort(ie)} ${C.fmtTime(ie)}` : (ie !== is ? `until ${C.fmtTime(ie)}` : '');
    const sub = t.subTrips?.find(st => st.id === it.subTripID);
    const bits = [route, until, it.providerName, sub ? (sub.number ? `${sub.number} ${sub.title}` : sub.title) : ''].filter(Boolean);
    const stops = it.category === 'Cruise' ? C.cruiseStops(it, state.zone).length : 0;
    html += `<button class="item" data-act="edit-item" data-id="${esc(it.id)}">
      <span class="time">${esc(C.fmtTime(is))}</span>
      <span class="icon" aria-hidden="true">${C.categoryIcon(it.category)}</span>
      <span><span class="title">${esc(it.title || it.category)}</span>
        <span class="sub"><br>${esc(bits.join(' · '))}${stops ? ` · ${stops} port${stops === 1 ? '' : 's'}` : ''}</span></span>
      <span class="flags">${it.isConfirmed ? '<span class="flag-ok">Confirmed</span>' : '<span class="flag-no">Not confirmed</span>'}
        ${it.confirmationNumber ? `<br><span class="muted">${esc(it.confirmationNumber)}</span>` : ''}
        ${Number(it.costAmount) > 0 ? `<br><span class="muted">${esc(money(it.costAmount, it.currencyCode))}</span>` : ''}</span>
    </button>`;
  }

  if (t.notes) html += `<h2 class="section">Notes</h2><p class="text-block">${esc(t.notes)}</p>`;
  html += readOnlySections(t);
  pane.innerHTML = html;
}

function readOnlySections(t) {
  const parts = [];
  const list = (arr, fn) => `<ul>${arr.map(x => `<li>${fn(x)}</li>`).join('')}</ul>`;
  if (t.travellers?.length) parts.push(`<p><strong>Travellers</strong></p>${list(t.travellers, x => esc(x.name))}`);
  if (t.subTrips?.length) {
    parts.push(`<p><strong>Sub-trips</strong></p>${list([...t.subTrips].sort((a, b) => Date.parse(a.startDate) - Date.parse(b.startDate)),
      x => `${esc([x.number, x.title].filter(Boolean).join(' – ') || 'Sub-trip')} <span class="muted">${esc(C.fmtShort(wall(x.startDate)))} – ${esc(C.fmtShort(wall(x.endDate)))}</span>`)}`);
  }
  if (t.checklistItems?.length) {
    const done = t.checklistItems.filter(c => c.isCompleted).length;
    parts.push(`<p><strong>Checklist:</strong> ${done} of ${t.checklistItems.length} done</p>`);
  }
  if (t.otherCosts?.length) parts.push(`<p><strong>Other costs:</strong> ${t.otherCosts.length}</p>`);
  if (t.documents?.length) parts.push(`<p><strong>Documents &amp; photos:</strong> ${t.documents.length}</p>`);
  if (!parts.length) return '';
  return `<h2 class="section">More in this trip <span class="badge">view only – change these in the app</span></h2><div class="ro">${parts.join('')}</div>`;
}

function money(amount, code) {
  const n = Number(amount) || 0;
  try { return new Intl.NumberFormat('en-IE', { style: 'currency', currency: code || 'EUR' }).format(n); } catch { return `${n.toFixed(2)} ${code || ''}`; }
}

$('detailPane').addEventListener('click', e => {
  const b = e.target.closest('[data-act]');
  if (!b) return;
  const id = currentTripId();
  if (b.dataset.act === 'edit-trip') openTrip(id);
  if (b.dataset.act === 'add-item') openItem(id, null);
  if (b.dataset.act === 'edit-item') openItem(id, b.dataset.id);
});

$('search').addEventListener('input', e => { state.search = e.target.value.trim(); renderList(); });
$('newTripBtn').addEventListener('click', () => openTrip(null));

// ------------------------------------------------------------------ editors

function fillSelect(sel, options, value) {
  sel.innerHTML = options.map(([v, label]) => `<option value="${esc(v)}">${esc(label)}</option>`).join('');
  sel.value = value ?? '';
}

function formValues(form) {
  const out = {};
  for (const el of form.elements) {
    if (!el.name) continue;
    out[el.name] = el.type === 'checkbox' ? el.checked : el.value;
  }
  return out;
}

/** Only the fields the user actually changed, so other edits are not undone. */
function changedFields(initial, current) {
  const out = {};
  for (const k of Object.keys(current)) if (current[k] !== initial[k]) out[k] = current[k];
  return out;
}

function wireDialog(dialog) {
  dialog.querySelector('[data-cancel]').addEventListener('click', () => dialog.close());
}
for (const d of ['tripDialog', 'itemDialog', 'settingsDialog']) wireDialog($(d));

function showError(form, msg) {
  const p = form.querySelector('[data-error]');
  p.textContent = msg || '';
  p.hidden = !msg;
}

// Trip editor ----------------------------------------------------------

let tripEdit = null; // { id, initial }

function openTrip(id) {
  const form = $('tripForm');
  const t = id ? state.trips.get(id) : null;
  if (id && !t) return;
  $('tripDialogTitle').textContent = t ? 'Edit trip' : 'New trip';
  fillSelect(form.status, C.STATUSES.map(s => [s, s]), t?.status || 'Planned');
  const start = t ? wall(t.startDate) : defaultTripStart();
  const end = t ? wall(t.endDate) : addDays(start, 7);
  form.title.value = t?.title || '';
  form.destination.value = t?.destination || '';
  form.startDate.value = C.inputValue(start);
  form.endDate.value = C.inputValue(end);
  form.plannedBudgetAmount.value = t && Number(t.plannedBudgetAmount) ? String(t.plannedBudgetAmount) : '';
  form.plannedBudgetCurrencyCode.value = t?.plannedBudgetCurrencyCode || 'EUR';
  form.summary.value = t?.summary || '';
  form.notes.value = t?.notes || '';
  form.querySelector('[data-delete]').hidden = !t;
  showError(form, '');
  tripEdit = { id, initial: formValues(form) };
  $('tripDialog').showModal();
  form.title.focus();
}

function defaultTripStart() {
  const now = C.nowWall();
  return `${now.slice(0, 10)}T09:00:00`;
}
function addDays(w, days) {
  const d = new Date(Date.UTC(+w.slice(0, 4), +w.slice(5, 7) - 1, +w.slice(8, 10) + days));
  return `${d.toISOString().slice(0, 10)}${w.slice(10)}`;
}

$('tripForm').addEventListener('submit', async e => {
  e.preventDefault();
  const form = e.currentTarget;
  const values = formValues(form);
  const btn = form.querySelector('button[type=submit]');
  btn.disabled = true;
  showError(form, '');
  try {
    if (!tripEdit.id) {
      const trip = C.newTrip(values, state.zone);
      await writeTrip(trip.id, current => {
        if (current) throw new Error('A trip with this id already exists.');
        return trip;
      });
      $('tripDialog').close();
      location.hash = `#/trip/${encodeURIComponent(trip.id)}`;
      toast('Trip added');
    } else {
      const fields = changedFields(tripEdit.initial, values);
      if (Object.keys(fields).length) {
        await writeTrip(tripEdit.id, current => {
          if (!current) throw new Error('This trip has been deleted.');
          return C.editTrip(current, fields, state.zone);
        });
        toast('Trip saved');
      }
      $('tripDialog').close();
    }
  } catch (err) {
    showError(form, friendly(err));
  } finally {
    btn.disabled = false;
  }
});

$('tripForm').querySelector('[data-delete]').addEventListener('click', async () => {
  const t = state.trips.get(tripEdit?.id);
  if (!t) return;
  const docs = t.documents?.length || 0;
  const extra = docs ? `\n\nIt has ${docs} document${docs === 1 ? '' : 's'} or photo${docs === 1 ? '' : 's'}. To remove the files as well, delete the trip in the app instead.` : '';
  if (!confirm(`Delete "${t.title}" and its whole itinerary from all your devices?${extra}`)) return;
  try {
    await deleteDoc(doc(db, 'trips', t.id));
    $('tripDialog').close();
    location.hash = '#/';
    toast('Trip deleted');
  } catch (err) {
    showError($('tripForm'), friendly(err));
  }
});

// Itinerary item editor -------------------------------------------------

let itemEdit = null; // { tripId, itemId, initial }

function openItem(tripId, itemId) {
  const t = state.trips.get(tripId);
  if (!t) return;
  const it = itemId ? (t.items || []).find(i => i.id === itemId) : null;
  if (itemId && !it) return;
  const form = $('itemForm');
  $('itemDialogTitle').textContent = it ? 'Edit itinerary item' : 'New itinerary item';
  fillSelect(form.category, C.CATEGORIES.map(([c, icon]) => [c, `${icon}  ${c}`]), it?.category || 'Flight');
  fillSelect(form.rating, C.RATINGS.map(r => [r, r]), it?.rating || 'Not Rated');

  const providers = [...state.providers];
  if (it?.providerID && !providers.some(p => p.id === it.providerID)) providers.unshift({ id: it.providerID, name: it.providerName || 'Provider' });
  fillSelect(form.providerID, [['', 'None'], ...providers.map(p => [p.id, p.name])], it?.providerID || '');

  const subs = t.subTrips || [];
  fillSelect(form.subTripID, [['', 'None'], ...subs.map(s => [s.id, [s.number, s.title].filter(Boolean).join(' – ') || 'Sub-trip'])], it?.subTripID || '');
  form.querySelector('.subtrip').hidden = !subs.length;

  const start = it ? wall(it.startDate) : defaultItemStart(t);
  const end = it ? wall(it.endDate) : addHours(start, 2);
  form.title.value = it?.title || '';
  form.startDate.value = C.inputValue(start);
  form.endDate.value = C.inputValue(end);
  form.departureLocation.value = it?.departureLocation || '';
  form.arrivalLocation.value = it?.arrivalLocation || '';
  form.location.value = it?.location || '';
  form.confirmationNumber.value = it?.confirmationNumber || '';
  form.costAmount.value = it && Number(it.costAmount) ? String(it.costAmount) : '';
  form.currencyCode.value = it?.currencyCode || 'EUR';
  form.isConfirmed.checked = !!it?.isConfirmed;
  form.details.value = it?.details || '';
  form.notes.value = it?.notes || '';
  form.querySelector('[data-delete]').hidden = !it;

  const cruise = form.querySelector('[data-cruise]');
  const stops = it ? C.cruiseStops(it, state.zone) : [];
  cruise.hidden = !stops.length;
  cruise.innerHTML = stops.length ? `<strong>Cruise ports</strong> <span class="muted">(change these in the app)</span>
    <table>${stops.map(s => `<tr><td>${esc(s.placeName)}</td><td class="muted">${esc(C.fmtShort(s.arrival))}${s.arrivalAllDay ? '' : ' ' + esc(C.fmtTime(s.arrival))}${
      C.wallDay(s.departure) !== C.wallDay(s.arrival) ? ' – ' + esc(C.fmtShort(s.departure)) : ''}${s.departureAllDay ? '' : '–' + esc(C.fmtTime(s.departure))}</td></tr>`).join('')}</table>` : '';

  updateItemFields();
  showError(form, '');
  itemEdit = { tripId, itemId: it?.id || null, initial: formValues(form) };
  $('itemDialog').showModal();
  form.title.focus();
}

function updateItemFields() {
  const form = $('itemForm');
  const route = C.ROUTE_CATEGORIES.has(form.category.value);
  form.querySelector('.route').hidden = !route;
  form.querySelector('.place').hidden = route && !form.location.value;
}
$('itemForm').category.addEventListener('change', updateItemFields);

function defaultItemStart(t) {
  const now = C.nowWall();
  const tripStart = wall(t.startDate);
  if (now < tripStart) return tripStart;
  const n = new Date();
  n.setMinutes(0, 0, 0);
  n.setHours(n.getHours() + 1);
  return C.nowWall(n);
}
function addHours(w, h) {
  const ms = Date.UTC(+w.slice(0, 4), +w.slice(5, 7) - 1, +w.slice(8, 10), +w.slice(11, 13) + h, +w.slice(14, 16));
  return new Date(ms).toISOString().slice(0, 19);
}

$('itemForm').addEventListener('submit', async e => {
  e.preventDefault();
  const form = e.currentTarget;
  const values = formValues(form);
  const fields = itemEdit.itemId ? changedFields(itemEdit.initial, values) : values;
  const btn = form.querySelector('button[type=submit]');
  btn.disabled = true;
  showError(form, '');
  try {
    if (Object.keys(fields).length) {
      // Keep times consistent even if only one of them was changed.
      if (fields.startDate || fields.endDate) { fields.startDate = values.startDate; fields.endDate = values.endDate; }
      await writeTrip(itemEdit.tripId, current => {
        if (!current) throw new Error('This trip has been deleted.');
        if (itemEdit.itemId && !(current.items || []).some(i => i.id === itemEdit.itemId)) {
          throw new Error('This item has been deleted in the app.');
        }
        return C.upsertItem(current, itemEdit.itemId, fields, state.zone, C.nowWall(), state.providers).trip;
      });
      toast(itemEdit.itemId ? 'Item saved' : 'Item added');
    }
    $('itemDialog').close();
  } catch (err) {
    showError(form, friendly(err));
  } finally {
    btn.disabled = false;
  }
});

$('itemForm').querySelector('[data-delete]').addEventListener('click', async () => {
  const { tripId, itemId } = itemEdit || {};
  const t = state.trips.get(tripId);
  const it = t?.items?.find(i => i.id === itemId);
  if (!it) return;
  if (!confirm(`Delete "${it.title || it.category}" from this trip?`)) return;
  try {
    await writeTrip(tripId, current => {
      if (!current) throw new Error('This trip has been deleted.');
      return C.removeItem(current, itemId, state.zone);
    });
    $('itemDialog').close();
    toast('Item deleted');
  } catch (err) {
    showError($('itemForm'), friendly(err));
  }
});

// Settings --------------------------------------------------------------

$('settingsBtn').addEventListener('click', () => {
  const form = $('settingsForm');
  form.zone.value = state.zone;
  showError(form, '');
  const zones = $('zones');
  if (!zones.childElementCount && Intl.supportedValuesOf) {
    zones.innerHTML = Intl.supportedValuesOf('timeZone').map(z => `<option value="${esc(z)}">`).join('');
  }
  $('settingsDialog').showModal();
});

$('settingsForm').addEventListener('submit', e => {
  e.preventDefault();
  const form = e.currentTarget;
  const z = form.zone.value.trim() || C.DEFAULT_ZONE;
  if (!C.isValidZone(z)) { showError(form, 'That time zone is not known. Use a name like Europe/Dublin.'); return; }
  state.zone = z;
  try { localStorage.setItem('travel.zone', z); } catch { /* ignore */ }
  $('settingsDialog').close();
  render();
});

$('currencies').innerHTML = C.CURRENCIES.map(c => `<option value="${c}">`).join('');
