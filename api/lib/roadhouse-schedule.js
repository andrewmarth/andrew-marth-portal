// roadhouseservers.com: the theater's one shared show schedule, a document per show day. Managers (MANAGER accounts;
// portal.js checks the roles) enter the showings and last call (Showtime Dashboard); server leads (SERVER LEAD) assign
// each showing's rows to servers (SERVER accounts: each row to one server at most) and add restroom checks, one server
// each (Lead Dashboard). Both work on today and the next 4 days. Each server sees only their own rows and restroom checks
// for today (roadhouseAssignments) and marks their own steps done; one server's Drop doesn't change another's.
//
// Saved on roadhouseSchedule/<DAY> (YYYY-MM-DD, Arizona time; a day runs 6 AM to 6 AM, see roadhouse-shows.js): LAST CALL
// MODE ('30' or '60': that many minutes after the day's latest showing start, worked out as the showings change; 'manual':
// LAST CALL; a day without one is '60' on a Friday or Saturday and '30' the rest of the week, or 'manual' if it already has a LAST CALL
// from before), LAST CALL
// ("HH:MM", 24-hour; blank: none), SHOWS ([{ ID, AUDITORIUM, START, END, TITLE (the movie, or the event's name; blank on older showings), EVENT (true: not a movie, so its END is entered by hand), EARLY
// (minutes the movie gets out before END, from the movie list; it moves the Drop), WEB ID (the website's ticket page, for an
// imported showing: roadhouse-website.js keeps those, and they can't be edited), ASSIGNMENTS: [{ SERVER (account
// ID), ROWS: ['A', ...], OPEN DONE, DROP DONE, PICKUP DONE (ISO times, blank until done) }], LOG: the lead's floorplan
// changes, newest first, the last 20 ([{ AT, BY (the lead's name), ROWS: [{ ROW, FROM, TO (server names; blank: Unassigned) }] }]) }, or a restroom check
// { ID, KIND: 'restroom', TIME, SERVER, CHECK DONE }]), REMOVED WEB IDS (imported showings removed before removing kept them (REMOVED), so they
// aren't imported again), UPDATED AT and UPDATED BY (the account that last changed it; 'website' for the website's changes).
// Days are kept (a past day is just never shown again). A showing is the last of the night (last: true) when it's the latest
// start in its auditorium that day; it isn't saved (older days may still have a LAST SHOWING field, unused).
import { db } from './store.js';
import { createHash, randomBytes } from 'node:crypto';
import { ROADHOUSE_ROWS, showDay, showMoment } from './roadhouse-shows.js';

const ASSIGNMENT_STEPS = { open: 'OPEN DONE', drop: 'DROP DONE', pickup: 'PICKUP DONE' };
// A showing with no servers, cleared at a server station screen (the Section Dashboard): saved on the showing itself, and
// given to servers assigned to it later (Theater Open isn't cleared there any more; older ones still show)
const STATION_STEPS = { open: 'STATION OPEN DONE', drop: 'STATION DROP DONE', pickup: 'STATION PICKUP DONE' };
// A Drop or Pick Up marked completed at a station screen while the showing has servers: off the station screen, and each
// server who hasn't done it still has it, with a note
const STATION_MARKS = { drop: 'STATION DROP MARKED', pickup: 'STATION PICKUP MARKED' };
const MAX_ITEMS = 80;
const LOG_MAX = 20;   // a showing's floorplan changes kept
const DAYS_AHEAD = 4;
const ref_ = day => db.collection('roadhouseSchedule').doc(day);
// Live updates: a change to today's schedule also sets roadhouseLive/<day> (AT: when, nothing else), the one record
// browsers may read (firestore.rules); the Server and Section Dashboards listen to it and then fetch their view again
const bump_ = (tx, day, now) => { if (day === showDay(now)) tx.set(db.collection('roadhouseLive').doc(day), { AT: new Date(now).toISOString() }); };
const time_ = v => (/^([01]\d|2[0-3]):[0-5]\d$/.test(String(v || '')) ? String(v) : null);
const isRestroom_ = s => s.KIND === 'restroom';
// A showing that counts: not a restroom check and not removed (a removed one stays on the Showtime Dashboard, grayed out,
// until it's restored; everywhere else it's gone, with its servers kept)
const live_ = s => !isRestroom_(s) && !s.REMOVED;
const newId_ = taken => { let id; do { id = randomBytes(5).toString('hex'); } while (taken.has(id)); return id; };
// The IDs of the showings that start latest in their auditorium
function lastIds_(day, shows) {
  const latest = {};
  shows.filter(live_).forEach(s => {
    const was = latest[s.AUDITORIUM];
    if (!was || showMoment(day, s.START) > showMoment(day, was.START)) latest[s.AUDITORIUM] = s;
  });
  return new Set(Object.values(latest).map(s => s.ID));
}
const hhmmAt_ = ms => new Date(ms - 7 * 3600e3).toISOString().slice(11, 16);
const endOf_ = (day, start, length) => hhmmAt_(showMoment(day, start) + length * 60000);
// A showing's servers, keeping only the rows its auditorium has
const keepRows_ = (assignments, auditorium) => (assignments || []).map(a => ({ ...a, ROWS: (a.ROWS || []).filter(r => (ROADHOUSE_ROWS[auditorium] || '').includes(r)) })).filter(a => a.ROWS.length);
// The day's last call ("HH:MM"; blank: none) and how it's set
const LAST_CALL_MODES = ['30', '60', 'manual'];
const lastCallModeOf_ = (d, day) => (d && LAST_CALL_MODES.includes(d['LAST CALL MODE']) ? d['LAST CALL MODE'] : d && d['LAST CALL'] ? 'manual'
  : [5, 6].includes(new Date(day + 'T12:00:00Z').getUTCDay()) ? '60' : '30');
function lastCallOf_(day, d) {
  const mode = lastCallModeOf_(d, day);
  if (mode === 'manual') return (d && d['LAST CALL']) || '';
  const starts = ((d && d.SHOWS) || []).filter(live_).map(s => showMoment(day, s.START));
  return starts.length ? hhmmAt_(Math.max(...starts) + Number(mode) * 60000) : '';
}
const doneOf_ = (rec, fields) => Object.fromEntries(Object.entries(fields).map(([k, f]) => [k, rec[f] || '']));

// The show days that can be opened: today and the next DAYS_AHEAD ("YYYY-MM-DD")
export function scheduleDays(now = Date.now()) {
  const today = showDay(now);
  return Array.from({ length: DAYS_AHEAD + 1 }, (_, i) => new Date(Date.parse(today + 'T12:00:00Z') + i * 864e5).toISOString().slice(0, 10));
}
// body.day if it's one of those (blank: today), else null
const dayOf_ = (day, now) => { const days = scheduleDays(now); return !day ? days[0] : days.includes(String(day)) ? String(day) : null; };

// The whole day, for managers and leads: { ok, day, days, lastCall (worked out), lastCallMode, shows: [{ id, kind: 'show', auditorium, start, end,
// title, event, early, imported, last, assignments: [{ server, rows, done }] } or { id, kind: 'restroom', time, server, done: { check } }], servers }
function fullView_(day, d, servers, now) {
  const last = lastIds_(day, (d && d.SHOWS) || []);
  return {
    ok: true, day, days: scheduleDays(now), lastCall: lastCallOf_(day, d), lastCallMode: lastCallModeOf_(d, day), servers,
    shows: ((d && d.SHOWS) || []).map(s => (isRestroom_(s)
      ? { id: s.ID, kind: 'restroom', time: s.TIME, server: s.SERVER, done: { check: s['CHECK DONE'] || '' } }
      : { id: s.ID, kind: 'show', auditorium: s.AUDITORIUM, start: s.START, end: s.END, title: s.TITLE || '', event: !!s.EVENT, early: s.EARLY || 0,
        imported: !!s['WEB ID'], removed: !!s.REMOVED, last: last.has(s.ID),
        assignments: (s.ASSIGNMENTS || []).map(a => ({ server: a.SERVER, rows: a.ROWS || [], done: doneOf_(a, ASSIGNMENT_STEPS) })),
        log: (s.LOG || []).map(l => ({ at: l.AT, by: l.BY, rows: (l.ROWS || []).map(c => ({ row: c.ROW, from: c.FROM, to: c.TO })) })) })),
  };
}

// One server's part of the day, in the shape the Server Dashboard already uses: { ok, day, lastCall, shows: [{ id,
// kind: 'show', auditorium, start, end, title, early, rows (theirs), last, done (theirs) } or { id, kind: 'restroom', time, done }] }
// The start of the next showing in a showing's auditorium, whoever is on it ('' if none): its Pick Up is before that Theater Open
function nextStart_(day, all, s) {
  const at = showMoment(day, s.START);
  const next = all.filter(x => live_(x) && x.AUDITORIUM === s.AUDITORIUM && showMoment(day, x.START) > at)
    .sort((x, y) => showMoment(day, x.START) - showMoment(day, y.START))[0];
  return next ? next.START : '';
}
function serverView_(day, d, id) {
  const shows = [];
  const last = lastIds_(day, (d && d.SHOWS) || []);
  ((d && d.SHOWS) || []).forEach(s => {
    if (isRestroom_(s)) {
      if (s.SERVER === id) shows.push({ id: s.ID, kind: 'restroom', time: s.TIME, done: { check: s['CHECK DONE'] || '' } });
      return;
    }
    const a = !s.REMOVED && (s.ASSIGNMENTS || []).find(x => x.SERVER === id);
    if (a) shows.push({ id: s.ID, kind: 'show', auditorium: s.AUDITORIUM, start: s.START, end: s.END, title: s.TITLE || '', early: s.EARLY || 0, rows: a.ROWS || [],
      last: last.has(s.ID), nextStart: nextStart_(day, d.SHOWS, s), done: doneOf_(a, ASSIGNMENT_STEPS), marked: doneOf_(s, STATION_MARKS) });
  });
  return { ok: true, day, lastCall: lastCallOf_(day, d), shows };
}

// Managers and leads: a day's schedule (body.day: one of scheduleDays; blank: today) and the servers to assign
// (servers: [{ id, name }])
export async function roadhouseSchedule(body, servers, now = Date.now()) {
  const day = dayOf_(body.day, now);
  if (!day) return { ok: false, error: 'invalid_day' };
  const snap = await ref_(day).get();
  return fullView_(day, snap.exists ? snap.data() : null, servers, now);
}

// One change to a day's schedule, made in a transaction against the schedule as it is now (so two people saving different
// things don't undo each other). change(shows, d) edits the list (and d) in place, or returns an error code.
async function changeDay_(day, who, servers, now, change) {
  return db.runTransaction(async tx => {
    const snap = await tx.get(ref_(day));
    const d = snap.exists ? snap.data() : { DAY: day, 'LAST CALL': '', SHOWS: [] };
    const shows = (d.SHOWS || []).slice();
    const error = change(shows, d);
    if (error) return { ok: false, error };
    const saved = { ...d, DAY: day, 'LAST CALL': d['LAST CALL'] || '', SHOWS: shows, 'UPDATED AT': new Date(now).toISOString(), 'UPDATED BY': String(who) };
    tx.set(ref_(day), saved);
    bump_(tx, day, now);
    return fullView_(day, saved, servers, now);
  });
}
const showAt_ = (shows, id) => shows.findIndex(x => x.ID === String(id || '') && !isRestroom_(x));

// Managers and server leads: a showing or last call (Showtime Dashboard). body: { day } and one of
//   { lastCallMode: '30' | '60' | 'manual', lastCall: "HH:MM" (manual only) }
//   { item: { id (a saved one's; blank: new), auditorium, start ("HH:MM"), and title (a movie from movies: it ends at the
//     start plus the movie's length) or event: true, name, end ("HH:MM", after the start) } } (an imported showing can't be edited)
//   { removeId } or { restoreId } (the showing: removed, it's kept with its servers and grayed out on the Showtime Dashboard)
// A saved showing keeps its servers; one moved to another auditorium keeps only the rows that one has too.
// movies: the saved movie list ([{ title, length, early }]).
export async function saveRoadhouseShowtime(who, body, servers, now = Date.now(), movies = []) {
  const day = dayOf_(body.day, now);
  if (!day) return { ok: false, error: 'invalid_day' };
  if (body.item) {
    const s = body.item;
    const auditorium = Number(s.auditorium);
    const allowed = ROADHOUSE_ROWS[auditorium];
    if (!Number.isInteger(auditorium) || !allowed) return { ok: false, error: 'invalid_auditorium' };
    const start = time_(s.start);
    if (!start) return { ok: false, error: 'invalid_time' };
    let fields;
    if (s.event) {
      const name = String(s.name || '').replace(/\s+/g, ' ').trim().slice(0, 100), end = time_(s.end);
      if (!name) return { ok: false, error: 'invalid_event_name' };
      if (!end) return { ok: false, error: 'invalid_time' };
      if (showMoment(day, end) <= showMoment(day, start)) return { ok: false, error: 'end_before_start' };
      fields = { AUDITORIUM: auditorium, START: start, END: end, TITLE: name, EVENT: true, EARLY: 0 };
    } else {
      const movie = movies.find(m => m.title === String(s.title || ''));
      if (!movie) return { ok: false, error: 'invalid_movie' };
      fields = { AUDITORIUM: auditorium, START: start, END: endOf_(day, start, movie.length), TITLE: movie.title, EVENT: false, EARLY: movie.early || 0 };
    }
    return changeDay_(day, who, servers, now, shows => {
      if (!s.id) {
        if (shows.length >= MAX_ITEMS) return 'invalid_shows';
        shows.push({ ID: newId_(new Set(shows.map(x => x.ID))), ...fields, ASSIGNMENTS: [] });
        return null;
      }
      const at = showAt_(shows, s.id);
      if (at < 0) return 'not_found';
      if (shows[at]['WEB ID']) return 'imported';
      shows[at] = { ...shows[at], ...fields, ASSIGNMENTS: keepRows_(shows[at].ASSIGNMENTS, auditorium) };
      return null;
    });
  }
  if (body.removeId) {
    return changeDay_(day, who, servers, now, (shows, d) => {
      const at = showAt_(shows, body.removeId);
      if (at < 0) return 'not_found';
      shows[at] = { ...shows[at], REMOVED: true };
      return null;
    });
  }
  if (body.restoreId) {
    return changeDay_(day, who, servers, now, shows => {
      const at = showAt_(shows, body.restoreId);
      if (at < 0) return 'not_found';
      shows[at] = { ...shows[at], REMOVED: false };
      return null;
    });
  }
  if (body.lastCallMode !== undefined) {
    const mode = String(body.lastCallMode);
    if (!LAST_CALL_MODES.includes(mode)) return { ok: false, error: 'invalid_last_call' };
    const lastCall = mode === 'manual' ? time_(body.lastCall) : '';
    if (lastCall === null) return { ok: false, error: 'invalid_last_call' };
    return changeDay_(day, who, servers, now, (shows, d) => { d['LAST CALL MODE'] = mode; d['LAST CALL'] = lastCall; return null; });
  }
  return { ok: false, error: 'nothing_to_save' };
}

// Leads: a showing's servers, or a restroom check (Lead Dashboard). body: { day } and one of
//   { assign: { showId, assignments: [{ server, rows }] } } (servers from the list, each once; rows from the showing's
//     auditorium, each row to one server at most; a server who keeps their place keeps the steps they've done)
//   { item: { id (blank: new), kind: 'restroom', time, server } }
//   { removeId } (a restroom check)
export async function saveRoadhouseSchedule(who, body, servers, now = Date.now(), whoName = '') {
  const day = dayOf_(body.day, now);
  if (!day) return { ok: false, error: 'invalid_day' };
  const known = new Set(servers.map(s => s.id));
  if (body.assign) {
    const list = Array.isArray(body.assign.assignments) ? body.assign.assignments : [];
    return changeDay_(day, who, servers, now, shows => {
      const at = showAt_(shows, body.assign.showId);
      if (at < 0) return 'not_found';
      const allowed = ROADHOUSE_ROWS[shows[at].AUDITORIUM] || '';
      const used = new Set(), servedBy = new Set();
      const assignments = [];
      for (const a of list) {
        const server = String((a && a.server) || '');
        if (!known.has(server)) return 'invalid_server';
        if (servedBy.has(server)) return 'server_twice';
        servedBy.add(server);
        const rows = [...new Set((Array.isArray(a.rows) ? a.rows : []).map(r => String(r).trim().toUpperCase()))];
        if (!rows.length || rows.some(r => r.length !== 1 || !allowed.includes(r))) return 'invalid_rows';
        if (rows.some(r => used.has(r))) return 'row_taken';
        rows.forEach(r => used.add(r));
        rows.sort((x, y) => allowed.indexOf(x) - allowed.indexOf(y));
        const was = (shows[at].ASSIGNMENTS || []).find(x => x.SERVER === server);
        assignments.push({ SERVER: server, ROWS: rows, ...Object.fromEntries(Object.entries(ASSIGNMENT_STEPS).map(([k, f]) => [f, was ? was[f] || '' : shows[at][STATION_STEPS[k]] || ''])) });
      }
      // The change log: each row whose server changed (names as they are now), newest first, the last LOG_MAX kept
      const nameOf = id => (id ? (servers.find(s => s.id === id) || {}).name || 'Removed server' : '');
      const serverOf = (list, r) => (list.find(x => (x.ROWS || []).includes(r)) || {}).SERVER || '';
      const rowChanges = allowed.split('').map(r => ({ ROW: r, FROM: nameOf(serverOf(shows[at].ASSIGNMENTS || [], r)), TO: nameOf(serverOf(assignments, r)) }))
        .filter(c => c.FROM !== c.TO);
      const log = shows[at].LOG || [];
      shows[at] = { ...shows[at], ASSIGNMENTS: assignments,
        LOG: rowChanges.length ? [{ AT: new Date(now).toISOString(), BY: whoName || '', ROWS: rowChanges }].concat(log).slice(0, LOG_MAX) : log };
      return null;
    });
  }
  if (body.item) {
    const s = body.item;
    const time = time_(s.time);
    if (!time) return { ok: false, error: 'invalid_time' };
    if (!known.has(String(s.server || ''))) return { ok: false, error: 'invalid_server' };
    return changeDay_(day, who, servers, now, shows => {
      const at = s.id ? shows.findIndex(x => x.ID === String(s.id) && isRestroom_(x)) : -1;
      if (s.id && at < 0) return 'not_found';
      const prev = at >= 0 ? shows[at] : null;
      const item = { ID: prev ? prev.ID : newId_(new Set(shows.map(x => x.ID))), KIND: 'restroom', TIME: time, SERVER: String(s.server),
        'CHECK DONE': prev && prev.SERVER === String(s.server) ? prev['CHECK DONE'] || '' : '' };
      if (prev) shows[at] = item;
      else {
        if (shows.length >= MAX_ITEMS) return 'invalid_shows';
        shows.push(item);
      }
      return null;
    });
  }
  if (body.removeId) {
    return changeDay_(day, who, servers, now, shows => {
      const at = shows.findIndex(x => x.ID === String(body.removeId) && isRestroom_(x));
      if (at < 0) return 'not_found';
      shows.splice(at, 1);
      return null;
    });
  }
  return { ok: false, error: 'nothing_to_save' };
}

// Any account: their own rows and restroom checks today (an empty day when they have none)
export async function roadhouseAssignments(id, now = Date.now()) {
  const day = showDay(now);
  const snap = await ref_(day).get();
  return serverView_(day, snap.exists ? snap.data() : null, String(id));
}

// A server marks one of their own steps done (completeRoadhouseAssignment; done again keeps the first time) or not done
// (undoRoadhouseAssignment), today. body: { showId, step: 'open' | 'drop' | 'pickup' (a showing) or 'check' (a restroom
// check) }
export const completeRoadhouseAssignment = (id, body, now = Date.now()) => setAssignmentStep_(String(id), body, now, true);
export const undoRoadhouseAssignment = (id, body, now = Date.now()) => setAssignmentStep_(String(id), body, now, false);
async function setAssignmentStep_(id, body, now, done) {
  const day = showDay(now);
  return db.runTransaction(async tx => {
    const snap = await tx.get(ref_(day));
    const d = snap.exists ? snap.data() : null;
    if (!d) return { ok: false, error: 'shows_cleared' };
    const shows = d.SHOWS || [];
    const s = shows.find(x => x.ID === String(body.showId || ''));
    // (only the server it's assigned to)
    const rec = !s ? null : isRestroom_(s) ? (s.SERVER === id ? s : null) : (s.ASSIGNMENTS || []).find(a => a.SERVER === id);
    if (!rec) return { ok: false, error: 'not_found' };
    const field = isRestroom_(s) ? (body.step === 'check' ? 'CHECK DONE' : null) : ASSIGNMENT_STEPS[body.step];
    if (!field) return { ok: false, error: 'invalid_step' };
    const was = rec[field] || '';
    const next = done ? was || new Date(now).toISOString() : '';
    if (next !== was) {
      rec[field] = next;
      tx.update(ref_(day), { SHOWS: shows, 'UPDATED AT': new Date(now).toISOString() });
      bump_(tx, day, now);
    }
    return serverView_(day, d, id);
  });
}

// The website's showings for a day (roadhouse-website.js): booked: [{ webId, title, start, auditorium, length, early }] (the
// bookable ones whose auditorium and movie length are known), listed: Set of the ticket page IDs of every listed showing,
// and "TITLE@START" for those listed without one. Changes only showings that haven't started. Returns whether it changed
// anything.
export async function applyWebsiteDay(day, { booked, listed }, servers, now = Date.now()) {
  return db.runTransaction(async tx => {
    const snap = await tx.get(ref_(day));
    const d = snap.exists ? snap.data() : { DAY: day, 'LAST CALL': '', SHOWS: [] };
    const before = JSON.stringify(d.SHOWS || []);
    const removed = new Set(d['REMOVED WEB IDS'] || []);
    const byWeb = new Map(booked.map(w => [w.webId, w]));
    const upcoming = s => showMoment(day, s.START) > now;
    const fromWebsite = (s, w) => ({ ...s, TITLE: w.title, AUDITORIUM: w.auditorium, START: w.start, END: endOf_(day, w.start, w.length),
      EARLY: w.early, 'WEB ID': w.webId, ASSIGNMENTS: keepRows_(s.ASSIGNMENTS, w.auditorium) });
    // Gone from the website: removed, with their servers. Still there: brought up to date.
    let shows = (d.SHOWS || []).filter(s => isRestroom_(s) || !s['WEB ID'] || !upcoming(s) || listed.has(s['WEB ID']) || listed.has(s.TITLE + '@' + s.START))
      .map(s => (s['WEB ID'] && upcoming(s) && byWeb.has(s['WEB ID']) ? fromWebsite(s, byWeb.get(s['WEB ID'])) : s));
    for (const w of booked) {
      if (showMoment(day, w.start) <= now || removed.has(w.webId) || shows.some(s => s['WEB ID'] === w.webId)) continue;
      const hand = shows.findIndex(s => !isRestroom_(s) && !s['WEB ID'] && !s.EVENT && s.AUDITORIUM === w.auditorium && s.START === w.start);
      if (hand >= 0) shows[hand] = fromWebsite(shows[hand], w);
      else if (shows.length < MAX_ITEMS) shows.push(fromWebsite({ ID: newId_(new Set(shows.map(x => x.ID))), ASSIGNMENTS: [] }, w));
      else console.error('Roadhouse ' + day + ': no room to import ' + w.title + ' at ' + w.start);
    }
    if (JSON.stringify(shows) === before) return false;
    tx.set(ref_(day), { ...d, DAY: day, SHOWS: shows, 'UPDATED AT': new Date(now).toISOString(), 'UPDATED BY': 'website' });
    bump_(tx, day, now);
    return true;
  });
}

// A movie's length or early out changed (roadhouse-website.js): every showing of it that day ends at its start plus its
// LENGTH and drops early by its EARLY (events aren't movies, even with the same name)
export async function applyMovie(day, title, movie, servers, now = Date.now()) {
  return db.runTransaction(async tx => {
    const snap = await tx.get(ref_(day));
    if (!snap.exists) return false;
    const d = snap.data();
    const before = JSON.stringify(d.SHOWS || []);
    const shows = (d.SHOWS || []).map(s => (isRestroom_(s) || s.EVENT || s.TITLE !== title ? s
      : { ...s, EARLY: movie.EARLY || 0, END: endOf_(day, s.START, movie.LENGTH) }));
    if (JSON.stringify(shows) === before) return false;
    tx.set(ref_(day), { ...d, SHOWS: shows, 'UPDATED AT': new Date(now).toISOString() });
    bump_(tx, day, now);
    return true;
  });
}

// --- The Section Dashboard (station.html): a screen at a server station shows a section's cards for everyone on them ---
// A SERVER, SERVER LEAD or MANAGER signs in on the screen once a day; that sign-in is swapped for a station pass (and
// ended on the screen), so no one's account stays open there. A pass opens only today's schedule, with names and never
// phone numbers, until the next 6 AM. Saved on roadhouseStations/<sha256 of the pass> (so the saved IDs can't be used as
// passes): CREATED AT, CREATED BY (the account), EXPIRES (ISO).
// shortcut: expired passes are never deleted (one small document a day); clear them out if the collection ever matters.
const stationRef_ = pass => db.collection('roadhouseStations').doc(createHash('sha256').update(String(pass)).digest('hex'));

export async function openRoadhouseStation(who, now = Date.now()) {
  const pass = randomBytes(24).toString('hex');
  const expires = new Date(Date.parse(showDay(now) + 'T06:00:00-07:00') + 864e5).toISOString();
  await stationRef_(pass).set({ 'CREATED AT': new Date(now).toISOString(), 'CREATED BY': String(who), EXPIRES: expires });
  return { ok: true, pass, expires };
}

// A pass's saved record while it's good, else null
async function station_(pass, now) {
  if (!/^[0-9a-f]{48}$/.test(String(pass || ''))) return null;
  const snap = await stationRef_(pass).get();
  return snap.exists && Date.parse(snap.data().EXPIRES) > now ? snap.data() : null;
}

// body.pass → today's schedule for the screen: { ok, day, lastCall, expires, shows: [{ id, kind: 'show', auditorium,
// start, end, title, early, last, done: { open, drop, pickup } (cleared or marked at a station),
// assignments: [{ name, rows, done: { open, drop, pickup } }] } or { id, kind: 'restroom', time, name, done: { check } }] }.
// A missing or expired pass: { ok: false, error: 'station_expired' }.
export async function roadhouseStation(body, servers, now = Date.now()) {
  const pass = await station_(body.pass, now);
  if (!pass) return { ok: false, error: 'station_expired' };
  const day = showDay(now);
  const d = await ref_(day).get();
  const raw = new Map(((d.exists && d.data().SHOWS) || []).map(s => [s.ID, s]));
  const stationDone = s => Object.fromEntries(Object.entries(doneOf_(s, STATION_STEPS)).map(([k, v]) => [k, v || (s[STATION_MARKS[k]] || '')]));
  const v = fullView_(day, d.exists ? d.data() : null, servers, now);
  const nameOf = id => (servers.find(s => s.id === id) || {}).name || 'Removed server';
  return {
    ok: true, day, lastCall: v.lastCall, expires: pass.EXPIRES,
    shows: v.shows.filter(s => !s.removed).map(s => (s.kind === 'restroom' ? { id: s.id, kind: 'restroom', time: s.time, name: s.server ? nameOf(s.server) : '', done: s.done }
      : { id: s.id, kind: 'show', auditorium: s.auditorium, start: s.start, end: s.end, title: s.title, early: s.early, last: s.last,
        done: stationDone(raw.get(s.id) || {}), assignments: s.assignments.map(a => ({ name: nameOf(a.server), rows: a.rows, done: a.done })) })),
  };
}

// A station screen marks a showing's Drop or Pick Up completed (completeRoadhouseStation; done again keeps the first time)
// or undoes it (undoRoadhouseStation), today. body: { pass, showId, step: 'drop' | 'pickup' }. With no servers it's
// cleared (STATION_STEPS: servers assigned later have it done); with servers it's marked (STATION_MARKS: each who hasn't
// done it still has it, with a note). Undo takes off either.
export const completeRoadhouseStation = (body, servers, now = Date.now()) => setStationStep_(body, servers, now, true);
export const undoRoadhouseStation = (body, servers, now = Date.now()) => setStationStep_(body, servers, now, false);
async function setStationStep_(body, servers, now, done) {
  if (!(await station_(body.pass, now))) return { ok: false, error: 'station_expired' };
  if (!STATION_MARKS[body.step]) return { ok: false, error: 'invalid_step' };
  const day = showDay(now);
  const error = await db.runTransaction(async tx => {
    const snap = await tx.get(ref_(day));
    const shows = (snap.exists && snap.data().SHOWS) || [];
    const s = shows.find(x => x.ID === String(body.showId || '') && live_(x));
    if (!s) return 'not_found';
    const fields = [STATION_STEPS[body.step], STATION_MARKS[body.step]];
    const field = fields[(s.ASSIGNMENTS || []).length ? 1 : 0];
    const before = JSON.stringify(fields.map(f => s[f] || ''));
    if (done) s[field] = s[fields[0]] || s[fields[1]] || new Date(now).toISOString();
    else fields.forEach(f => { s[f] = ''; });
    if (JSON.stringify(fields.map(f => s[f] || '')) !== before) {
      tx.update(ref_(day), { SHOWS: shows, 'UPDATED AT': new Date(now).toISOString() });
      bump_(tx, day, now);
    }
    return '';
  });
  return error ? { ok: false, error } : roadhouseStation(body, servers, now);
}
