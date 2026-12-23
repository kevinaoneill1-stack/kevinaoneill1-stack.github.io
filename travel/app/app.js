// Travel web – view and edit your Travel app trips in a browser.
//
// Signs in to the same Firebase project as the app (Cloud Sync) and reads and
// writes the same Firestore documents (`trips/{tripId}`, where `members`
// includes you), so changes appear in the app within seconds and vice versa.

import { initializeApp } from 'firebase/app';
import {
  getAuth, onAuthStateChanged, signInWithEmailAndPassword, sendPasswordResetEmail, signOut,
  EmailAuthProvider, reauthenticateWithCredential,
} from 'firebase/auth';
import {
  getFirestore, collection, query, where, onSnapshot, doc, runTransaction, deleteDoc, setDoc,
  serverTimestamp, arrayUnion, deleteField,
} from 'firebase/firestore';
import * as C from './core.js?v=17';
import { summaryHtml, expandedHtml } from './views.js?v=17';
import { icon } from './icons.js?v=17';
import { signHtml, flightCodes, portsHtml } from './sign.js?v=17';
import { renderTripMap, placeCacheSize, clearPlaceCache } from './map.js?v=17';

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
  destinations: [],       // saved Destinations (for the map)
  follow: null,           // Family & Friends link {code, enabled, title}
  loaded: false,
  search: '',
  zone: loadZone(),
  hideCosts: loadHideCosts(),
  costsPasscodeHash: null, // salted SHA-256 of the costs passcode, kept in your account
  checkOpen: false,       // the trip check list is unfolded
  unsub: [],
};

function loadZone() {
  try {
    const z = localStorage.getItem('travel.zone');
    if (z && C.isValidZone(z)) return z;
  } catch { /* storage unavailable */ }
  return C.DEFAULT_ZONE;
}

/** Hide Costs: remembered in this browser only. */
function loadHideCosts() {
  try { return localStorage.getItem('travel.hideCosts') === '1'; } catch { return false; }
}

function applyHideCosts() {
  document.body.classList.toggle('hide-costs', state.hideCosts);
  for (const b of document.querySelectorAll('[data-act="toggle-costs"]')) {
    b.textContent = state.hideCosts ? 'Show costs' : 'Hide costs';
    b.setAttribute('aria-pressed', String(state.hideCosts));
  }
  const change = document.getElementById('setCostsPass');
  if (change) change.hidden = state.hideCosts || !state.costsPasscodeHash;
}

function setHideCosts(on) {
  state.hideCosts = on;
  try { localStorage.setItem('travel.hideCosts', on ? '1' : '0'); } catch { /* ignore */ }
  applyHideCosts();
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
  state.destinations = [];
  state.destinationsLoaded = false;
  state.follow = null;
  state.costsPasscodeHash = null;
  state.costsPassLoaded = false;
  state.loaded = false;
  if (!user) {
    $('who').textContent = '';
    // Leave nothing of your trips on the page after signing out.
    for (const d of document.querySelectorAll('dialog[open]')) d.close();
    $('tripList').innerHTML = '';
    setPane('');
    document.title = 'Travel – Sign in';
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

  state.unsub.push(onSnapshot(collection(db, 'users', uid, 'destinations'), snap => {
    state.destinations = snap.docs.map(d => C.parseRecord(d.data())).filter(Boolean);
    state.destinationsLoaded = true;
    if (currentTab() === 'map') renderDetail(); // place points from your Destinations first
  }, () => { state.destinationsLoaded = true; /* destinations are optional */ }));

  // Costs passcode (web page only), so it is the same in every browser you sign in to.
  state.unsub.push(onSnapshot(webSettingsRef(uid), snap => {
    state.costsPasscodeHash = (snap.data() || {}).costsPasscodeHash || null;
    state.costsPassLoaded = true;
    applyHideCosts();
  }, () => { state.costsPassLoaded = true; }));

  state.unsub.push(onSnapshot(followLinkRef(uid), snap => {
    const m = snap.data() || {};
    state.follow = { code: (m.code || '').trim() || null, enabled: m.enabled === true, title: m.title || '' };
    if (currentTab() === 'sharing') renderDetail();
  }, () => { state.follow = { code: null, enabled: false, title: '' }; }));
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

const TABS = [['itinerary', 'Itinerary'], ['summary', 'Summary'], ['expanded', 'Expanded'], ['map', 'Map'], ['sharing', 'Family & Friends']];

/** The Not confirmed page: #/unconfirmed (current and future trips) or #/unconfirmed/all (past trips too). */
function unconfirmedRoute() {
  const m = /^#\/unconfirmed(\/all)?\/?$/.exec(location.hash);
  return m ? { all: !!m[1] } : null;
}

/** Trips with items not marked Confirmed, soonest trip first, items in date order. Skips cancelled trips. */
function unconfirmedGroups(includePast) {
  const today = C.wallDay(C.nowWall());
  const groups = [];
  for (const t of C.sortedTrips([...state.trips.values()])) {
    if (t.status === 'Cancelled') continue;
    const past = C.wallDay(wall(t.endDate)) < today;
    if (past && !includePast) continue;
    const items = C.sortedItems(t).filter(i => !i.isConfirmed);
    if (items.length) groups.push({ trip: t, items, past });
  }
  return groups;
}

function currentTab() {
  const m = /^#\/trip\/[^/]+\/(\w+)/.exec(location.hash);
  return m && TABS.some(t => t[0] === m[1]) ? m[1] : 'itinerary';
}

/** The page on screen: the trips list, a trip (any of its tabs) or Not confirmed. */
const pageKey = () => currentTripId() || (unconfirmedRoute() ? 'unconfirmed' : 'list');
let page = pageKey();
let listScroll = 0; // on a phone the list is its own page: go back to where you were
if ('scrollRestoration' in history) history.scrollRestoration = 'manual';
window.addEventListener('hashchange', () => {
  const next = pageKey();
  if (page === 'list') listScroll = window.scrollY;
  render();
  if (next !== page) window.scrollTo(0, next === 'list' ? listScroll : 0);
  page = next;
  if (gotoId) showItem(gotoId);
  gotoId = null;
});

/** Scrolls to an item on the Itinerary tab and marks it for a moment. */
let gotoId = null;
function gotoItem(tripId, itemId) {
  if (currentTripId() === tripId && currentTab() === 'itinerary') { showItem(itemId); return; }
  gotoId = itemId;
  location.hash = `#/trip/${encodeURIComponent(tripId)}`;
}
function showItem(itemId) {
  const row = $('detailPane').querySelector(`.item[data-id="${CSS.escape(itemId)}"]`);
  if (!row) return;
  const calm = matchMedia('(prefers-reduced-motion: reduce)').matches;
  row.scrollIntoView({ behavior: calm ? 'auto' : 'smooth', block: 'center' });
  row.focus({ preventScroll: true });
  row.classList.add('found');
  setTimeout(() => row.classList.remove('found'), 1800);
}

// ------------------------------------------------------------------ rendering

function render() {
  if (!state.user) return;
  renderList();
  renderDetail();
  // The trip line draws itself once when a trip is opened, not on every update.
  const sign = $('detailPane').querySelector('.sign');
  if (sign && sign.dataset.trip !== arrived) sign.classList.add('arrive');
  arrived = sign ? sign.dataset.trip : null;
}
let arrived = null;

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
  const open = unconfirmedGroups(false).reduce((n, g) => n + g.items.length, 0);
  let html = `<a class="list-link ${unconfirmedRoute() ? 'selected' : ''}" href="#/unconfirmed">
    <span class="t">Not confirmed</span><span class="tag ${open ? 'warn' : 'ok'}">${open}</span></a>`;
  // Newest year first, trips in date order within each year (as in the app).
  const byYear = new Map();
  for (const t of trips) {
    const y = wall(t.startDate).slice(0, 4) || '—';
    if (!byYear.has(y)) byYear.set(y, []);
    byYear.get(y).push(t);
  }
  const selected = currentTripId();
  const today = C.wallDay(C.nowWall());
  const dayMs = w => Date.UTC(+w.slice(0, 4), +w.slice(5, 7) - 1, +w.slice(8, 10));
  for (const y of [...byYear.keys()].sort().reverse()) {
    const list = byYear.get(y);
    html += `<div class="year"><span>${esc(y)}</span><span class="count">${list.length} trip${list.length === 1 ? '' : 's'}</span></div>`;
    for (const t of list) {
      const s = wall(t.startDate), e = wall(t.endDate);
      const sd = C.wallDay(s), ed = C.wallDay(e);
      const n = C.nights(s, e);
      const phase = today < sd ? 'future' : today > ed ? 'past' : 'now';
      const days = Math.round((dayMs(sd) - dayMs(today)) / 86400000);
      const when = phase === 'now' ? '<span class="tag now">Now</span>'
        : phase === 'future' ? `<span class="soon">${days === 1 ? 'tomorrow' : `in ${days} days`}</span>` : '';
      const range = sd.slice(0, 4) === ed.slice(0, 4)
        ? `${C.fmtShort(s)} – ${C.fmtShort(e)} ${ed.slice(0, 4)}` : `${C.fmtShort(s)} ${sd.slice(0, 4)} – ${C.fmtShort(e)} ${ed.slice(0, 4)}`;
      const items = (t.items || []).length;
      html += `<a class="trip-row ${t.id === selected ? 'selected' : ''} ${phase}" href="#/trip/${encodeURIComponent(t.id)}">
        <div class="tr-top"><span class="t">${esc(t.title || 'Untitled trip')}</span>
          <span class="tag st st-${esc(t.status || 'Planned')}">${esc(t.status || 'Planned')}</span></div>
        <div class="s">${esc(range)}, ${n} night${n === 1 ? '' : 's'}${items ? `, ${items} item${items === 1 ? '' : 's'}` : ''}</div>
        ${t.destination || when ? `<div class="s2">${t.destination ? `<span class="dest">${esc(t.destination)}</span>` : ''}${when}</div>` : ''}
      </a>`;
    }
  }
  el.innerHTML = html;
}

/**
 * Shows `html` in the detail pane. Nothing is touched when it is already
 * showing, and keyboard focus stays on the same button when it changes.
 */
let paneHtml = null;
function setPane(html, force = false) {
  const pane = $('detailPane');
  delete pane.dataset.map;
  if (html === paneHtml && !force) return;
  const at = pane.contains(document.activeElement) ? document.activeElement : null;
  const key = at && focusKey(at);
  paneHtml = html;
  pane.innerHTML = html;
  if (key) pane.querySelector(key)?.focus({ preventScroll: true });
  // On a phone the tabs scroll sideways: keep the open one in view.
  const on = pane.querySelector('.tabs .on');
  if (on) on.parentElement.scrollLeft = on.offsetLeft - on.parentElement.offsetLeft - 60;
}

/** A selector that finds the same control again after a redraw, or null. */
function focusKey(el) {
  const q = v => CSS.escape(v);
  if (el.dataset.shareItem) return `[data-share-item="${q(el.dataset.shareItem)}"]`;
  if (el.dataset.share) return `[data-share="${q(el.dataset.share)}"]`;
  if (el.matches('.row-open')) return `[data-id="${q(el.closest('[data-id]').dataset.id)}"] .row-open`;
  if (el.dataset.id) return `[data-act="${q(el.dataset.act)}"][data-id="${q(el.dataset.id)}"]`;
  if (el.dataset.act) return `[data-act="${q(el.dataset.act)}"]`;
  if (el.getAttribute('href')) return `a[href="${q(el.getAttribute('href'))}"]`;
  return null;
}

function renderDetail(force = false) {
  const pane = $('detailPane');
  const id = currentTripId();
  const unconfirmed = unconfirmedRoute();
  $('app').classList.toggle('show-detail', !!id || !!unconfirmed);
  const t = id ? state.trips.get(id) : null;
  document.title = `${unconfirmed ? 'Not confirmed' : t ? t.title || 'Untitled trip' : 'My Trips'} – Travel`;
  if (unconfirmed) { setPane(unconfirmedHtml(unconfirmed.all)); return; }
  if (!id) { setPane(homeHtml()); return; }
  if (!t) {
    setPane(state.loaded
      ? '<p class="empty">This trip is not available. It may have been deleted. <a href="#/">Back to trips</a></p>'
      : '<p class="empty">Loading…</p>');
    return;
  }
  const s = wall(t.startDate), e = wall(t.endDate);
  const budget = Number(t.plannedBudgetAmount) > 0 ? `Budget ${money(t.plannedBudgetAmount, t.plannedBudgetCurrencyCode)}` : '';
  const tab = currentTab();
  const enc = encodeURIComponent(t.id);
  const tabs = `<nav class="tabs">${TABS.map(([k, label]) =>
    `<a href="#/trip/${enc}/${k}" ${k === tab ? 'class="on" aria-current="page"' : ''}>${label}</a>`).join('')}</nav>`;
  let html = `<button class="ghost back" onclick="location.hash='#/'">‹ Trips</button>
    ${signHtml(t, state.zone, { foot: tabs, budget, brief: tab !== 'itinerary' })}
    <div class="toolbar">
      <button class="primary" data-act="add-item">Add itinerary item</button>
      <button data-act="edit-trip">Edit trip</button>
      <button class="ghost" data-act="toggle-costs" aria-pressed="${state.hideCosts}">${state.hideCosts ? 'Show costs' : 'Hide costs'}</button>
      <button class="ghost print-btn" data-act="print" title="Print this page or save it as a PDF">Print</button>
    </div>`;

  if (tab === 'summary') { setPane(html + summaryHtml(t, state.zone)); return; }
  if (tab === 'expanded') { setPane(html + expandedHtml(t, state.zone)); return; }
  if (tab === 'sharing') { setPane(html + sharingHtml(t), force); return; }
  if (tab === 'map') {
    // Redraw only when the trip changed, so the map does not jump while you look at it.
    const key = `${t.id}|${t.updatedAt}|${(t.items || []).length}|${state.zone}|${state.destinations.length}|${!!state.destinationsLoaded}`;
    if (pane.dataset.map === key && $('tripMap')) return;
    // Wait for your saved Destinations, so places are not looked up by name first.
    if (!state.destinationsLoaded) {
      setPane(html + '<p class="muted">Loading the map…</p>');
      return;
    }
    setPane(html + `<div id="tripMap" class="trip-map"></div>
      <div class="map-missing" id="mapNote" hidden></div>
      <h2 class="section">Places <span class="badge">click one to zoom in</span></h2>
      <div id="mapPlaces"><p class="muted small">Finding places…</p></div>`, true);
    pane.dataset.map = key;
    renderTripMap($('tripMap'), t, state.zone, state.destinations, $('mapPlaces')).then(missing => {
      const note = $('mapNote');
      if (note && missing.length) {
        note.innerHTML = `<strong>Not on the map:</strong> ${missing.map(esc).join(', ')}.
          <span class="muted">Add these as Destinations (with a location) in the app to place them.</span>`;
        note.hidden = false;
      }
    });
    return;
  }

  const items = C.sortedItems(t);
  const today = C.wallDay(C.nowWall());
  const first = C.wallDay(s), last = C.wallDay(e);
  const onTrip = first <= today && today <= last;
  // Where "Go to today" goes: today, or the next day with something on it.
  const next = onTrip ? items.map(i => C.wallDay(wall(i.startDate))).find(d => d >= today) : null;
  html += tripCheckHtml(t, today);
  html += `<h2 class="section first">Itinerary <span class="badge">${items.length} item${items.length === 1 ? '' : 's'}</span>
    ${next ? '<button class="ghost go-today" data-act="go-today">Go to today</button>' : ''}</h2>`;
  if (!items.length) html += '<p class="muted">No itinerary items yet.</p>';
  let lastDay = '';
  for (const it of items) {
    const is = wall(it.startDate);
    const day = C.wallDay(is);
    if (day !== lastDay) {
      if (lastDay) html += '</div></section>';
      const no = day >= first && day <= last ? `<span class="day-no">Day ${C.nights(first, day) + 1}</span>` : '';
      const [wd, dn, mon] = C.fmtDate(is).replace(',', '').split(' ');
      html += `<section class="day-group${onTrip && day < today ? ' past' : ''}"><div class="day"${day === next ? ' id="today"' : ''}>
        <h3 class="day-sign"><span class="sr">${esc(C.fmtDay(is))}</span><span aria-hidden="true">${esc(wd)}</span><b aria-hidden="true">${esc(dn)}</b><span aria-hidden="true">${esc(mon)}</span></h3>
        <p class="day-info">${no}${day === today ? '<span class="tag now">Today</span>' : ''}</p></div><div class="day-items">`;
      lastDay = day;
    }
    html += itemRowHtml(t, it);
  }
  if (lastDay) html += '</div></section>';

  if (t.notes) html += `<h2 class="section">Notes</h2><p class="text-block">${esc(t.notes)}</p>`;
  html += readOnlySections(t);
  setPane(html);
}

/** With no trip chosen: the signs of the trip under way and the next one. */
function homeHtml() {
  if (!state.loaded || !state.trips.size) return '<p class="empty"></p>';
  const today = C.wallDay(C.nowWall());
  const coming = C.sortedTrips([...state.trips.values()])
    .filter(t => t.status !== 'Cancelled' && C.wallDay(wall(t.endDate)) >= today);
  if (!coming.length) return '<p class="empty">Choose a trip to see its itinerary.</p>';
  const sign = (t, heading) => `<h1 class="home-title">${heading}</h1>${signHtml(t, state.zone, {
    foot: `<nav class="tabs"><a href="#/trip/${encodeURIComponent(t.id)}">Open this trip</a></nav>`, heading: 'h2' })}`;
  const under = C.wallDay(wall(coming[0].startDate)) <= today;
  return sign(coming[0], under ? 'Under way now' : 'Your next trip') + (under && coming[1] ? sign(coming[1], 'Next trip') : '');
}

/** "Trip check": likely gaps in a trip still to come or under way. Folded until you open it. */
function tripCheckHtml(t, today) {
  if (t.status === 'Cancelled' || t.status === 'Completed' || C.wallDay(wall(t.endDate)) < today) return '';
  const checks = C.tripChecks(t, state.zone);
  if (!checks.length) return '';
  return `<details class="check-box" id="tripCheck"${state.checkOpen ? ' open' : ''}>
    <summary>Trip check <span class="tag warn">${checks.length} to look at</span></summary>
    <ul>${checks.map(c => `<li>${esc(c.text)}${c.itemId
      ? ` <button class="link" data-act="edit-item" data-id="${esc(c.itemId)}">Edit<span class="sr"> ${esc(c.text)}</span></button>` : ''}</li>`).join('')}</ul>
  </details>`;
}

/** One itinerary row, as on the Itinerary tab. `opts.tripId` makes it open that trip's item; `opts.showDay` puts the day in the time column. */
function itemRowHtml(t, it, opts = {}) {
  const is = wall(it.startDate), ie = wall(it.endDate);
  const day = C.wallDay(is);
  const driveRoute = it.category === 'Drive' ? C.driveRoute(it) : [];
  const where = driveRoute.length
    ? driveRoute.map(p => esc(p.place) + (p.cycling ? ` <span title="Cycling viewing stop">${icon('Cycling')}</span>` : '')).join(' <span class="arrow">→</span> ')
    : C.ROUTE_CATEGORIES.has(it.category) && (it.departureLocation || it.arrivalLocation)
    ? `${esc(it.departureLocation || '?')} <span class="arrow">→</span> ${esc(it.arrivalLocation || '?')}` : esc(it.location || '');
  // End: a time on the same day, else the day and time it ends.
  const end = ie === is ? '' : C.wallDay(ie) !== day ? `${C.fmtShort(ie)} ${C.fmtTime(ie)}` : C.fmtTime(ie);
  const sub = t.subTrips?.find(st => st.id === it.subTripID);
  const stops = it.category === 'Cruise' ? C.cruiseStops(it, state.zone).filter(s => !C.isAtSea(s.placeName)).length : 0;
  const driveStopCount = it.category === 'Drive' ? C.driveStops(it).length : 0;
  const nights = C.isNightlyStay(it) ? C.itemNights(it, state.zone) : 0;
  const extra = [it.providerName, nights ? `${nights} night${nights === 1 ? '' : 's'}` : '', stops ? `${stops} port${stops === 1 ? '' : 's'}` : '',
    driveStopCount ? `${driveStopCount} stop${driveStopCount === 1 ? '' : 's'}` : ''].filter(Boolean).map(esc);
  const subTrip = sub ? `<span class="tag">${esc(sub.number ? `${sub.number} ${sub.title}` : sub.title)}</span>` : '';
  const trip = opts.tripId ? ` data-trip="${esc(opts.tripId)}"` : '';
  const codes = it.category === 'Flight' ? flightCodes(it.title) : null;
  const title = codes ? `<span class="title pass"><b>${codes.from}</b><span class="path"><span class="sr"> to </span>${icon('Flight')}</span><b>${codes.to}</b>${
    codes.rest ? `<span class="flight-no">${esc(codes.rest)}</span>` : ''}</span>` : `<span class="title">${esc(it.title || it.category)}</span>`;
  return `<button class="item" data-cat="${esc(it.category)}" data-act="edit-item" data-id="${esc(it.id)}"${trip}>
      <span class="when">${opts.showDay ? `<span class="on">${esc(C.fmtShort(is))}</span>` : ''}<span class="start">${esc(C.fmtTime(is))}</span>${end ? `<span class="end">to ${esc(end)}</span>` : ''}</span>
      <span class="icon" title="${esc(it.category)}">${icon(it.category)}</span>
      <span class="body">
        ${title}
        ${where ? `<span class="where">${where}</span>` : ''}
        ${extra.length || subTrip ? `<span class="extra">${extra.length ? `<span>${extra.join(', ')}</span>` : ''}${subTrip}</span>` : ''}
        ${it.category === 'Cruise' && !opts.showDay ? portsHtml(it, state.zone) : ''}
      </span>
      <span class="flags">
        <span class="state ${it.isConfirmed ? 'ok' : 'no'}">${it.isConfirmed ? 'Confirmed' : 'Not confirmed'}</span>
        ${it.confirmationNumber ? `<span class="conf">${esc(it.confirmationNumber)}</span>` : ''}
        ${Number(it.costAmount) > 0 ? `<span class="cost">${esc(money(it.costAmount, it.currencyCode))}</span>` : ''}
      </span>
    </button>`;
}

/** Every item not marked Confirmed, grouped by trip. Click an item to edit it (tick Confirmed there). */
function unconfirmedHtml(all) {
  let html = `<button class="ghost back" onclick="location.hash='#/'">‹ Trips</button>
    <h1>Not confirmed</h1>
    <p class="meta">Itinerary items not yet marked Confirmed, by trip. Cancelled trips are left out.</p>
    <nav class="tabs">
      <a href="#/unconfirmed" class="${all ? '' : 'on'}">Current &amp; upcoming trips</a>
      <a href="#/unconfirmed/all" class="${all ? 'on' : ''}">All trips</a>
    </nav>`;
  if (!state.loaded) return html + '<p class="muted">Loading…</p>';
  const groups = unconfirmedGroups(all);
  if (!groups.length) {
    return html + `<p class="empty">Everything is confirmed${all ? '' : ' for your current and upcoming trips'}.</p>`;
  }
  const total = groups.reduce((n, g) => n + g.items.length, 0);
  html += `<p class="muted small">${total} item${total === 1 ? '' : 's'} in ${groups.length} trip${groups.length === 1 ? '' : 's'}.
    Click an item to edit it and tick Confirmed.</p>`;
  for (const { trip: t, items, past } of groups) {
    const s = wall(t.startDate), e = wall(t.endDate);
    const enc = encodeURIComponent(t.id);
    html += `<h2 class="section uc-trip${past ? ' past' : ''}">
      <a href="#/trip/${enc}">${esc(t.title || 'Untitled trip')}</a>
      <span class="badge">${esc(C.fmtShort(s))} – ${esc(C.fmtShort(e))} ${esc(C.wallDay(e).slice(0, 4))}, ${items.length} not confirmed</span>
      <a class="uc-open" href="#/trip/${enc}">Open trip ›</a></h2>`;
    html += items.map(it => itemRowHtml(t, it, { tripId: t.id, showDay: true })).join('');
  }
  return html;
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
  if (t.otherCosts?.length) parts.push(`<p class="cost"><strong>Other costs:</strong> ${t.otherCosts.length}</p>`);
  if (t.documents?.length) parts.push(`<p><strong>Documents &amp; photos:</strong> ${t.documents.length}</p>`);
  if (!parts.length) return '';
  // Only other costs here: the whole section hides with the costs.
  const wrap = parts.length === 1 && t.otherCosts?.length ? ' class="cost"' : '';
  return `<div${wrap}><h2 class="section">More in this trip <span class="badge">view only – change these in the app</span></h2><div class="ro">${parts.join('')}</div></div>`;
}

// ------------------------------------------------------------------ Family & Friends

const FOLLOW_SITE = 'https://mytravelapp-follow.web.app/';

function followLinkRef(uid) {
  return doc(db, 'users', uid, 'follow', 'link');
}

function newFollowCode() {
  const chars = 'ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz23456789';
  return [...crypto.getRandomValues(new Uint8Array(24))].map(b => chars[b % chars.length]).join('');
}

const isShared = (t, i) => (typeof i.followShared === 'boolean' ? i.followShared : t.followNewItems !== false);

function sharingHtml(t) {
  const shared = t.followShared === true;
  const items = C.sortedItems(t);
  const f = state.follow;
  const link = f?.code ? `${FOLLOW_SITE}?k=${f.code}` : '';
  const on = !!(f?.enabled && f?.code);

  // Website link (for all shared trips)
  let html = `<section class="ff-card">
    <div class="ff-head"><h3>Main link <span class="muted small">for all shared trips</span></h3>
      ${f ? `<span class="ff-badge ${on ? 'on' : 'off'}">${on ? 'On' : 'Off'}</span>` : ''}</div>`;
  if (!f) {
    html += '<p class="muted">Loading…</p>';
  } else if (!on) {
    html += `<p class="muted">Nobody can see your trips. Switch the link on, then send it to family and friends.</p>
      <div class="ff-actions"><button class="primary" data-act="link-on">Switch the link on</button></div>`;
  } else {
    html += `<div class="ff-link"><a href="${esc(link)}" target="_blank" rel="noopener">${esc(link)}</a>
        <button data-act="link-copy">Copy</button>
        <a class="button-like" href="${esc(link)}" target="_blank" rel="noopener">Open</a></div>
      <div class="ff-actions quiet">
        <button class="ghost" data-act="link-title">Title: ${f.title ? esc(f.title) : '<span class="muted">not set</span>'}</button>
        <button class="ghost" data-act="link-new">Make a new link</button>
        <button class="ghost danger" data-act="link-off">Switch off</button>
      </div>`;
  }
  html += `<p class="ff-note">Read only. Costs, confirmation numbers, documents and notes are never shared. The Follow website
    is updated by the Travel app within seconds while it is open on any of your devices.</p></section>`;

  // This trip
  const n = items.filter(i => isShared(t, i)).length;
  const own = t.followLinkOn === true && !!t.followCode;
  const anywhere = shared || own;
  html += `<section class="ff-card">
    <div class="ff-head"><h3>This trip</h3>
      <span class="ff-badge ${anywhere ? 'on' : 'off'}">${anywhere ? `Shared, ${n} of ${items.length}` : 'Not shared'}</span></div>
    <label class="switch"><input type="checkbox" data-share="trip" ${shared ? 'checked' : ''}><span class="track"></span>
      <span><strong>Share on the main link</strong><br><span class="muted small">Together with your other shared trips.</span></span></label>
    <label class="switch ${anywhere ? '' : 'dim'}"><input type="checkbox" data-share="new" ${t.followNewItems !== false ? 'checked' : ''} ${anywhere ? '' : 'disabled'}><span class="track"></span>
      <span><strong>Share new items automatically</strong><br><span class="muted small">Items added later are shared unless you untick them.</span></span></label>
  </section>`;

  // This trip's own link
  const tripLink = t.followCode ? `${FOLLOW_SITE}?k=${t.followCode}` : '';
  html += `<section class="ff-card">
    <div class="ff-head"><h3>Trip link</h3><span class="ff-badge ${own ? 'on' : 'off'}">${own ? 'On' : 'Off'}</span></div>
    <label class="switch"><input type="checkbox" data-share="triplink" ${own ? 'checked' : ''}><span class="track"></span>
      <span><strong>This trip's own link</strong><br><span class="muted small">A separate link that shows only this trip – for the people on it.</span></span></label>
    ${own ? `<div class="ff-link"><a href="${esc(tripLink)}" target="_blank" rel="noopener">${esc(tripLink)}</a>
        <button data-act="trip-link-copy">Copy</button>
        <a class="button-like" href="${esc(tripLink)}" target="_blank" rel="noopener">Open</a></div>
      <div class="ff-actions quiet"><button class="ghost" data-act="trip-link-new">Make a new trip link</button></div>` : ''}
  </section>`;

  // Items
  if (anywhere) {
    html += `<section class="ff-card ff-items">
      <div class="ff-head"><h3>Itinerary items</h3><span class="muted small">${n} of ${items.length} shared</span>
        <span class="ff-btns"><button class="ghost" data-act="share-all">All</button><button class="ghost" data-act="share-none">None</button></span></div>`;
    if (!items.length) html += '<p class="muted">No itinerary items yet.</p>';
    let lastDay = '';
    for (const i of items) {
      const w = wall(i.startDate);
      const day = C.wallDay(w);
      if (day !== lastDay) { html += `<div class="ff-day">${esc(C.fmtDay(w))}</div>`; lastDay = day; }
      const yes = isShared(t, i);
      html += `<label class="ff-item ${yes ? '' : 'off'}" data-cat="${esc(i.category)}">
        <input type="checkbox" data-share-item="${esc(i.id)}" ${yes ? 'checked' : ''}>
        <span class="ff-time">${esc(C.fmtTime(w))}</span>
        <span class="ff-icon" aria-hidden="true">${icon(i.category)}</span>
        <span class="ff-title">${esc(i.title || i.category)}<span class="muted small ff-type">${esc(i.category)}</span></span>
      </label>`;
    }
    html += '</section>';
  }
  return html;
}

async function setItemsShared(tripId, value) {
  await writeTrip(tripId, current => {
    if (!current) throw new Error('This trip has been deleted.');
    const t = structuredClone(current);
    for (const i of t.items || []) i.followShared = value;
    t.updatedAt = C.fromWall(C.nowWall(), state.zone);
    return t;
  });
}

async function shareChange(input) {
  const tripId = currentTripId();
  try {
    await writeTrip(tripId, current => {
      if (!current) throw new Error('This trip has been deleted.');
      const t = structuredClone(current);
      if (input.dataset.share === 'trip') t.followShared = input.checked;
      if (input.dataset.share === 'triplink') {
        if (input.checked && !t.followCode) t.followCode = newFollowCode();
        t.followLinkOn = input.checked;
      }
      if (input.dataset.share === 'new') t.followNewItems = input.checked;
      if (input.dataset.shareItem) {
        const it = (t.items || []).find(i => i.id === input.dataset.shareItem);
        if (it) it.followShared = input.checked;
      }
      t.updatedAt = C.fromWall(C.nowWall(), state.zone);
      return t;
    });
    if (input.dataset.share === 'triplink') {
      const t = state.trips.get(tripId);
      if (!input.checked && t?.followCode) await deleteDoc(doc(db, 'follow', t.followCode)); // gone at once
      toast(input.checked ? 'Trip link on. It goes live when the Travel app next runs.' : 'Trip link off. Nobody can see this trip with it.', 6000);
    }
  } catch (err) {
    toast(friendly(err), 6000);
    renderDetail(true); // put the switch back
  }
}

async function tripLinkAction(act) {
  const tripId = currentTripId();
  const t = state.trips.get(tripId);
  if (!t) return;
  try {
    if (act === 'trip-link-copy') {
      await navigator.clipboard.writeText(`${FOLLOW_SITE}?k=${t.followCode}`);
      toast('Trip link copied');
    } else if (act === 'trip-link-new') {
      if (!confirm(`Anyone using the current link for "${t.title}" will no longer see it. Make a new trip link?`)) return;
      const old = t.followCode;
      await writeTrip(tripId, current => {
        if (!current) throw new Error('This trip has been deleted.');
        const next = structuredClone(current);
        next.followCode = newFollowCode();
        next.followLinkOn = true;
        next.updatedAt = C.fromWall(C.nowWall(), state.zone);
        return next;
      });
      if (old) await deleteDoc(doc(db, 'follow', old));
      toast('New trip link made. It goes live when the Travel app next runs.', 6000);
    }
  } catch (err) {
    toast(friendly(err), 6000);
  }
}

async function linkAction(act) {
  const uid = state.user.uid;
  const f = state.follow || { code: null, enabled: false, title: '' };
  try {
    if (act === 'link-on') {
      await setDoc(followLinkRef(uid), { code: f.code || newFollowCode(), enabled: true, title: f.title || '' });
      toast('Link switched on. It goes live when the Travel app next runs.', 6000);
    } else if (act === 'link-off') {
      await setDoc(followLinkRef(uid), { code: f.code, enabled: false, title: f.title || '' });
      if (f.code) await deleteDoc(doc(db, 'follow', f.code));
      toast('Link switched off. Nobody can see your trips.');
    } else if (act === 'link-new') {
      if (!confirm('Anyone using the current link will no longer see your trips. Make a new link?')) return;
      const old = f.code;
      await setDoc(followLinkRef(uid), { code: newFollowCode(), enabled: true, title: f.title || '' });
      if (old) await deleteDoc(doc(db, 'follow', old));
      toast('New link made. It goes live when the Travel app next runs.', 6000);
    } else if (act === 'link-copy') {
      await navigator.clipboard.writeText(`${FOLLOW_SITE}?k=${f.code}`);
      toast('Link copied');
    } else if (act === 'link-title') {
      const title = prompt('Title shown at the top of the Follow website', f.title || '');
      if (title === null) return;
      await setDoc(followLinkRef(uid), { code: f.code, enabled: f.enabled, title: title.trim() });
      toast('Title saved');
    }
  } catch (err) {
    toast(friendly(err), 6000);
  }
}

function money(amount, code) {
  const n = Number(amount) || 0;
  try { return new Intl.NumberFormat('en-IE', { style: 'currency', currency: code || 'EUR' }).format(n); } catch { return `${n.toFixed(2)} ${code || ''}`; }
}

$('detailPane').addEventListener('click', e => {
  const b = e.target.closest('[data-act]');
  if (!b) return;
  const id = currentTripId();
  const act = b.dataset.act;
  if (act === 'edit-trip') openTrip(id);
  if (act === 'toggle-costs') {
    if (!state.costsPassLoaded) toast('Still loading – try again in a moment.');
    else if (!state.hideCosts) {
      // Hiding needs a passcode to show them again: set one the first time.
      if (state.costsPasscodeHash) setHideCosts(true);
      else openCostsPass('set', () => setHideCosts(true));
    } else {
      openCostsPass('enter', () => setHideCosts(false));
    }
  }
  if (act === 'print') window.print();
  if (act === 'go-today') $('today')?.scrollIntoView({ behavior: 'smooth', block: 'start' });
  if (act === 'add-item') openItem(id, null);
  if (act === 'goto-item') gotoItem(b.dataset.trip, b.dataset.id);
  if (act === 'edit-item') openItem(b.dataset.trip || id, b.dataset.id);
  if (act === 'share-all' || act === 'share-none') setItemsShared(id, act === 'share-all').catch(err => toast(friendly(err), 6000));
  if (act.startsWith('link-')) linkAction(act);
  if (act.startsWith('trip-link-')) tripLinkAction(act);
});

$('detailPane').addEventListener('toggle', e => {
  if (e.target.id === 'tripCheck') state.checkOpen = e.target.open;
}, true);

$('detailPane').addEventListener('change', e => {
  const input = e.target.closest('[data-share], [data-share-item]');
  if (input) shareChange(input);
});

$('search').addEventListener('input', e => { state.search = e.target.value.trim(); renderList(); });
$('newTripBtn').addEventListener('click', () => openTrip(null));

// ------------------------------------------------------------------ editors

function fillSelect(sel, options, value) {
  // A value this page does not know (e.g. a type added in a newer app) stays
  // selected rather than the box opening blank and losing it on save.
  if (value && !options.some(([v]) => v === value)) options = [...options, [value, value]];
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
  for (const b of dialog.querySelectorAll('[data-cancel]')) b.addEventListener('click', () => { if (mayClose(dialog)) dialog.close(); });
  dialog.addEventListener('cancel', e => { if (e.target === dialog && !mayClose(dialog)) e.preventDefault(); }); // Escape
}

/** Whether an editor is open with changes that are not saved yet. */
function unsaved(dialog) {
  if (!dialog.open) return false;
  if (dialog.id === 'tripDialog') return !!tripEdit && Object.keys(changedFields(tripEdit.initial, formValues($('tripForm')))).length > 0;
  if (dialog.id !== 'itemDialog' || !itemEdit) return false;
  return Object.keys(changedFields(itemEdit.initial, formValues($('itemForm')))).length > 0 ||
    JSON.stringify(readStops()) !== itemEdit.stops || JSON.stringify(readDriveStops()) !== itemEdit.driveStops;
}
const mayClose = dialog => !unsaved(dialog) || confirm('Discard your changes?');
window.addEventListener('beforeunload', e => { if (unsaved($('tripDialog')) || unsaved($('itemDialog'))) e.preventDefault(); });

/**
 * Keeps the end after the start as the start changes. A new trip or item keeps
 * its length; on an existing one the end only moves when it would be before
 * the start. Worked out from the values when you began, so half-typed dates do no harm.
 */
function linkDates(form, isNew) {
  let base = null;
  const ms = v => Date.parse(`${v}:00Z`);
  const begin = () => { base = { start: form.startDate.value, end: form.endDate.value }; };
  form.startDate.addEventListener('focus', begin);
  form.startDate.addEventListener('input', () => {
    const start = form.startDate.value;
    if (!base?.start || !base.end || !start || start < '1900') return;
    const length = Math.max(0, ms(base.end) - ms(base.start));
    form.endDate.value = isNew() || base.end < start ? new Date(ms(start) + length).toISOString().slice(0, 16) : base.end;
  });
}
for (const d of ['tripDialog', 'itemDialog', 'settingsDialog', 'costsPassDialog']) wireDialog($(d));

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
  updateTripNights();
  tripEdit = { id, initial: formValues(form) };
  $('tripDialog').showModal();
  form.title.focus();
}

/** "8 nights, Wed 20 Jan – Thu 28 Jan 2027" under the dates. */
function updateTripNights() {
  const f = $('tripForm');
  const a = f.startDate.value, b = f.endDate.value;
  const el = $('tripNights');
  if (!a || !b) { el.textContent = ''; return; }
  if (b < a) { el.textContent = 'The end is before the start.'; return; }
  const n = C.nights(a, b);
  el.textContent = `${n} night${n === 1 ? '' : 's'}, ${C.fmtDate(a)} – ${C.fmtDate(b)}`;
}
linkDates($('tripForm'), () => !tripEdit?.id);
linkDates($('itemForm'), () => !itemEdit?.itemId);
$('tripForm').startDate.addEventListener('input', updateTripNights);
$('tripForm').endDate.addEventListener('input', updateTripNights);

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
  if (values.endDate < values.startDate) { showError(form, 'The end is before the start.'); return; }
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
    // The trip's own Family & Friends link must stop working too.
    if (t.followCode) {
      await deleteDoc(doc(db, 'follow', t.followCode)).catch(() => {
        if (t.followLinkOn) toast('Trip deleted, but its Family & Friends link could not be removed. Open the Travel app to update it.', 9000);
      });
    }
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

  buildCruiseEditor(t, it);
  buildDriveEditor(it);

  updateItemFields();
  showError(form, '');
  itemEdit = { tripId, itemId: it?.id || null, initial: formValues(form), stops: JSON.stringify(readStops()),
    driveStops: JSON.stringify(readDriveStops()) };
  $('itemDialog').showModal();
  form.title.focus();
}

function updateItemFields() {
  const form = $('itemForm');
  const route = C.ROUTE_CATEGORIES.has(form.category.value);
  form.querySelector('.route').hidden = !route;
  form.querySelector('.place').hidden = route && !form.location.value;
  form.querySelector('[data-cruise]').hidden = form.category.value !== 'Cruise';
  const drive = form.category.value === 'Drive';
  form.querySelector('[data-drive]').hidden = !drive;
  form.querySelector('[data-from-label]').textContent = drive ? 'Start (driving from)' : 'From';
  form.querySelector('[data-to-label]').textContent = drive ? 'Finish (driving to)' : 'To';
}

// Drive stops -------------------------------------------------------------

function driveStopRowHtml(s) {
  return `<div class="dstop" data-id="${esc(s.id || '')}">
    <span class="dnum" aria-hidden="true"></span>
    <input class="d-place" value="${esc(s.placeName || '')}" placeholder="Place" aria-label="Stop">
    <label class="check small" title="A stop made to watch cycling (shown with a bike on the map)">
      <input type="checkbox" class="d-cycling" ${s.cycling ? 'checked' : ''}> ${icon('Cycling')} Cycling</label>
    <button type="button" class="ghost" data-dstop-up title="Move up">↑</button>
    <button type="button" class="ghost" data-dstop-remove title="Remove this stop">✕</button>
  </div>`;
}

function buildDriveEditor(item) {
  const box = $('itemForm').querySelector('[data-drive]');
  const stops = item ? C.driveStops(item) : [];
  box.innerHTML = `<div class="stops-head"><span class="legend-like">Stops along the way</span><span class="spacer"></span>
      <button type="button" data-dstop-add>+ Stop</button></div>
    <div id="driveRows">${stops.map(driveStopRowHtml).join('')}</div>
    <p class="muted small" id="noDriveStops" ${stops.length ? 'hidden' : ''}>No stops. The drive goes straight from Start to Finish.</p>`;
}

/** The drive stops as shown in the editor, in order (rows without a place are ignored). */
function readDriveStops() {
  return [...document.querySelectorAll('#driveRows .dstop')].map(row => ({
    id: row.dataset.id || '',
    placeName: row.querySelector('.d-place').value.trim(),
    cycling: row.querySelector('.d-cycling').checked,
  })).filter(s => s.placeName);
}

$('itemForm').querySelector('[data-drive]').addEventListener('click', e => {
  const rows = $('driveRows');
  if (e.target.closest('[data-dstop-add]')) {
    rows.insertAdjacentHTML('beforeend', driveStopRowHtml({}));
    rows.lastElementChild.querySelector('.d-place').focus();
  }
  const up = e.target.closest('[data-dstop-up]');
  if (up) {
    const row = up.closest('.dstop');
    if (row.previousElementSibling) rows.insertBefore(row, row.previousElementSibling);
  }
  const remove = e.target.closest('[data-dstop-remove]');
  if (remove) remove.closest('.dstop').remove();
  $('noDriveStops').hidden = !!rows.querySelector('.dstop');
});

// Cruise stops -----------------------------------------------------------

function stopRowHtml(s) {
  const sea = C.isAtSea(s.placeName);
  const day = w => C.wallDay(w || ''), time = w => C.fmtTime(w || '');
  return `<div class="stop ${sea ? 'sea' : ''}" data-id="${esc(s.id || '')}">
    <input class="s-place" value="${esc(s.placeName)}" list="stopNames" placeholder="Port" aria-label="Port">
    <div class="s-when"><span class="s-lab">Arrive</span>
      <input type="date" class="s-ad" value="${esc(day(s.arrival))}" aria-label="Arrival date">
      <input type="time" class="s-at" value="${esc(time(s.arrival))}" ${s.arrivalAllDay ? 'disabled' : ''} aria-label="Arrival time">
      <label class="check small"><input type="checkbox" class="s-aall" ${s.arrivalAllDay ? 'checked' : ''}> All day</label></div>
    <div class="s-when"><span class="s-lab">Depart</span>
      <input type="date" class="s-dd" value="${esc(day(s.departure))}" aria-label="Departure date">
      <input type="time" class="s-dt" value="${esc(time(s.departure))}" ${s.departureAllDay ? 'disabled' : ''} aria-label="Departure time">
      <label class="check small"><input type="checkbox" class="s-dall" ${s.departureAllDay ? 'checked' : ''}> All day</label></div>
    <button type="button" class="ghost s-remove" data-stop-remove title="Remove this stop">✕</button>
  </div>`;
}

function buildCruiseEditor(trip, item) {
  const box = $('itemForm').querySelector('[data-cruise]');
  const stops = item ? C.cruiseStops(item, state.zone) : [];
  const activities = item && item.category === 'Cruise' ? C.cruiseActivities(item, trip) : [];
  box.innerHTML = `<div class="stops-head"><span class="legend-like">Cruise stops</span><span class="spacer"></span>
      <button type="button" data-stop-add="port">+ Port</button>
      <button type="button" data-stop-add="sea">+ Sea day</button></div>
    <div class="stop stop-cols" aria-hidden="true"><span>Port</span><span>Arrive</span><span>Depart</span><span></span></div>
    <div id="stopRows">${stops.map(stopRowHtml).join('')}</div>
    <p class="muted small" id="noStops" ${stops.length ? 'hidden' : ''}>No ports yet. Times are local times at each port.</p>
    ${activities.length ? `<div class="activities"><span class="legend-like">Cruise activities</span>
      ${activities.map(a => {
        const w = wall(a.startDate);
        return `<button type="button" class="ghost act" data-open-item="${esc(a.id)}">${icon(a.category)} ${esc(a.title || a.category)}
          <span class="muted small">${esc(C.fmtShort(w))} ${esc(C.fmtTime(w))}</span></button>`;
      }).join('')}</div>` : ''}`;
}

/** The stops as shown in the editor (rows without a port name are ignored). */
function readStops() {
  return [...document.querySelectorAll('#stopRows .stop')].map(row => {
    const q = c => row.querySelector(c);
    const aAll = q('.s-aall').checked, dAll = q('.s-dall').checked;
    const ad = q('.s-ad').value, dd = q('.s-dd').value || ad;
    return {
      id: row.dataset.id || '',
      placeName: q('.s-place').value.trim(),
      arrival: ad ? `${ad}T${aAll ? '00:00' : (q('.s-at').value || '00:00')}:00` : '',
      departure: dd ? `${dd}T${dAll ? '00:00' : (q('.s-dt').value || '00:00')}:00` : '',
      arrivalAllDay: aAll,
      departureAllDay: dAll,
    };
  }).filter(s => s.placeName);
}

$('itemForm').querySelector('[data-cruise]').addEventListener('click', e => {
  const add = e.target.closest('[data-stop-add]');
  const remove = e.target.closest('[data-stop-remove]');
  const open = e.target.closest('[data-open-item]');
  if (add) {
    const rows = document.querySelectorAll('#stopRows .stop');
    const last = rows.length ? rows[rows.length - 1] : null;
    // The day after the last stop, or the cruise's first day.
    const base = last?.querySelector('.s-dd').value || last?.querySelector('.s-ad').value || $('itemForm').startDate.value.slice(0, 10);
    const day = base ? (rows.length ? addDays(`${base}T00:00:00`, 1).slice(0, 10) : base) : '';
    const sea = add.dataset.stopAdd === 'sea';
    $('stopRows').insertAdjacentHTML('beforeend', stopRowHtml({
      placeName: sea ? 'At Sea' : '', arrival: day ? `${day}T08:00:00` : '', departure: day ? `${day}T17:00:00` : '',
      arrivalAllDay: sea, departureAllDay: sea,
    }));
    $('noStops').hidden = true;
    if (!sea) $('stopRows').lastElementChild.querySelector('.s-place').focus();
  }
  if (remove) {
    remove.closest('.stop').remove();
    $('noStops').hidden = !!document.querySelector('#stopRows .stop');
  }
  if (open && mayClose($('itemDialog'))) {
    const { tripId } = itemEdit;
    $('itemDialog').close();
    openItem(tripId, open.dataset.openItem);
  }
});

$('itemForm').querySelector('[data-cruise]').addEventListener('change', e => {
  const box = e.target.closest('.s-when');
  if (box && e.target.matches('.s-aall, .s-dall')) box.querySelector('input[type=time]').disabled = e.target.checked;
  if (e.target.matches('.s-place')) e.target.closest('.stop').classList.toggle('sea', C.isAtSea(e.target.value));
});
$('itemForm').category.addEventListener('change', updateItemFields);

function defaultItemStart(t) {
  const now = C.nowWall();
  const tripStart = wall(t.startDate);
  if (now < tripStart || C.wallDay(now) > C.wallDay(wall(t.endDate))) return tripStart; // not under way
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
  const stops = values.category === 'Cruise' ? readStops() : null;
  const stopsChanged = stops !== null && JSON.stringify(stops) !== itemEdit.stops;
  const drive = values.category === 'Drive' ? readDriveStops() : null;
  const driveChanged = drive !== null && JSON.stringify(drive) !== itemEdit.driveStops;
  if (values.endDate < values.startDate) { showError(form, 'The end is before the start.'); return; }
  if (stops && stops.some(s => !s.arrival)) { showError(form, 'Every cruise stop needs an arrival date.'); return; }
  const btn = form.querySelector('button[type=submit]');
  btn.disabled = true;
  showError(form, '');
  try {
    if (Object.keys(fields).length || stopsChanged || driveChanged) {
      // Keep times consistent even if only one of them was changed.
      if (fields.startDate || fields.endDate) { fields.startDate = values.startDate; fields.endDate = values.endDate; }
      await writeTrip(itemEdit.tripId, current => {
        if (!current) throw new Error('This trip has been deleted.');
        if (itemEdit.itemId && !(current.items || []).some(i => i.id === itemEdit.itemId)) {
          throw new Error('This item has been deleted in the app.');
        }
        const r = C.upsertItem(current, itemEdit.itemId, fields, state.zone, C.nowWall(), state.providers);
        if (stopsChanged) return C.setCruiseStops(r.trip, r.itemId, stops, state.zone);
        if (driveChanged) return C.setDriveStops(r.trip, r.itemId, drive, state.zone);
        return r.trip;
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

// The list may have been redrawn while the editor was open: go back to the same item.
$('itemDialog').addEventListener('close', () => {
  if (document.activeElement && document.activeElement !== document.body) return;
  const row = itemEdit?.itemId && $('detailPane').querySelector(`[data-id="${CSS.escape(itemEdit.itemId)}"]`);
  (row?.querySelector('.row-open') || row)?.focus({ preventScroll: true });
});

// Settings --------------------------------------------------------------

const deviceZone = () => { try { return Intl.DateTimeFormat().resolvedOptions().timeZone || C.DEFAULT_ZONE; } catch { return C.DEFAULT_ZONE; } };

const geoCount = placeCacheSize;

/** "Now on this clock: Mon 30 Nov 2026, 14:32" under the zone box. */
function updateZoneNow() {
  const z = $('settingsForm').zone.value.trim() || C.DEFAULT_ZONE;
  const el = $('zoneNow');
  if (!C.isValidZone(z)) { el.textContent = 'Not a known time zone yet – use a name like Europe/Dublin.'; el.classList.add('warn'); return; }
  el.classList.remove('warn');
  const w = C.toWall(new Date().toISOString(), z);
  el.textContent = `Now on this clock: ${C.fmtDate(w)}, ${C.fmtTime(w)}`;
}

function updateGeoCount() {
  const n = geoCount();
  $('geoCount').textContent = n ? `${n} place${n === 1 ? '' : 's'} saved in this browser` : 'No places saved in this browser';
  $('geoClear').disabled = !n;
}

// ------------------------------------------------------------------ costs passcode

function webSettingsRef(uid) {
  return doc(db, 'users', uid, 'web', 'settings');
}

const passDigits = v => String(v || '').replace(/[^0-9]/g, '');

async function costsPassHash(code) {
  const data = new TextEncoder().encode(`travel-costs:${state.user.uid}:${passDigits(code)}`);
  const buf = await crypto.subtle.digest('SHA-256', data);
  return [...new Uint8Array(buf)].map(b => b.toString(16).padStart(2, '0')).join('');
}

let costsPass = null; // { mode: 'set' | 'enter' | 'forgot', done }

const COSTS_PASS_TEXT = {
  set: ['Set a costs passcode', 'Costs will need this passcode to show again. It is kept in your account, so it works in every browser you sign in to.', 'Save and hide costs'],
  change: ['Change costs passcode', 'Enter the new passcode twice.', 'Save'],
  enter: ['Show costs', 'Enter your costs passcode.', 'Show costs'],
  forgot: ['Forgot costs passcode', 'Enter your Travel account password. Costs show again and the passcode is removed; you set a new one the next time you hide costs.', 'Show costs'],
};

function openCostsPass(mode, done) {
  costsPass = { mode, done };
  const form = $('costsPassForm');
  const [title, msg, ok] = COSTS_PASS_TEXT[mode];
  $('costsPassTitle').textContent = title;
  $('costsPassMsg').textContent = msg;
  form.querySelector('button[type=submit]').textContent = ok;
  const forgot = mode === 'forgot';
  form.code.type = 'password';
  form.code.inputMode = forgot ? 'text' : 'numeric';
  form.code.autocomplete = forgot ? 'current-password' : 'off';
  $('costsPassCodeLabel').firstChild.textContent = forgot ? 'Account password ' : 'Passcode ';
  $('costsPassConfirm').hidden = !(mode === 'set' || mode === 'change');
  $('costsPassForgot').hidden = mode !== 'enter';
  form.code.value = '';
  form.confirm.value = '';
  showError(form, '');
  $('costsPassDialog').showModal();
  form.code.focus();
}

$('costsPassForgot').addEventListener('click', () => {
  const done = costsPass?.done;
  openCostsPass('forgot', done);
});

$('costsPassForm').addEventListener('submit', async e => {
  e.preventDefault();
  const form = e.currentTarget;
  if (!costsPass || !state.user) return;
  const { mode, done } = costsPass;
  const btn = form.querySelector('button[type=submit]');
  btn.disabled = true;
  try {
    if (mode === 'set' || mode === 'change') {
      const code = passDigits(form.code.value);
      if (code.length < 4 || code.length > 8) { showError(form, 'Use 4 to 8 digits.'); return; }
      if (code !== passDigits(form.confirm.value)) { showError(form, 'The two passcodes are not the same.'); return; }
      const hash = await costsPassHash(code);
      await setDoc(webSettingsRef(state.user.uid), { costsPasscodeHash: hash, updatedAt: serverTimestamp() }, { merge: true });
      state.costsPasscodeHash = hash;
    } else if (mode === 'enter') {
      if (!state.costsPasscodeHash) { /* no passcode any more */ }
      else if (await costsPassHash(form.code.value) !== state.costsPasscodeHash) {
        showError(form, 'That passcode is not right.');
        form.code.select();
        return;
      }
    } else if (mode === 'forgot') {
      const user = auth.currentUser;
      try {
        await reauthenticateWithCredential(user, EmailAuthProvider.credential(user.email, form.code.value));
      } catch (err) {
        showError(form, authMessage(err));
        return;
      }
      await setDoc(webSettingsRef(state.user.uid), { costsPasscodeHash: deleteField(), updatedAt: serverTimestamp() }, { merge: true });
      state.costsPasscodeHash = null;
    }
    $('costsPassDialog').close();
    costsPass = null;
    done?.();
    applyHideCosts();
    if (mode === 'change') toast('Costs passcode changed.');
  } catch (err) {
    showError(form, friendly(err));
  } finally {
    btn.disabled = false;
  }
});

$('setCostsPass').addEventListener('click', () => {
  $('settingsDialog').close();
  openCostsPass('change', null);
});

$('settingsBtn').addEventListener('click', () => {
  const form = $('settingsForm');
  form.zone.value = state.zone;
  showError(form, '');
  const zones = $('zones');
  if (!zones.childElementCount && Intl.supportedValuesOf) {
    zones.innerHTML = Intl.supportedValuesOf('timeZone').map(z => `<option value="${esc(z)}">`).join('');
  }
  $('zoneDevice').textContent = `This computer (${deviceZone()})`;
  $('setEmail').textContent = state.user?.email || '';
  updateZoneNow();
  updateGeoCount();
  applyHideCosts();
  $('settingsDialog').showModal();
});

$('settingsForm').zone.addEventListener('input', updateZoneNow);
$('settingsForm').addEventListener('click', e => {
  const b = e.target.closest('[data-zone]');
  if (!b) return;
  $('settingsForm').zone.value = b.dataset.zone === 'device' ? deviceZone() : b.dataset.zone;
  updateZoneNow();
});
$('setSignOut').addEventListener('click', () => { $('settingsDialog').close(); signOut(auth); });
$('geoClear').addEventListener('click', () => {
  clearPlaceCache();
  updateGeoCount();
  if (currentTab() === 'map') { delete $('detailPane').dataset.map; renderDetail(); }
  toast(currentTab() === 'map' ? 'Saved places cleared – looking them up again now.' : 'Saved places cleared. They are looked up again when a map opens.', 5000);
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

applyHideCosts();
$('currencies').innerHTML = C.CURRENCIES.map(c => `<option value="${c}">`).join('');
