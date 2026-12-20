// roadhouseservers.com: the showings from the theater's own website, kept on the Showtime Dashboard by themselves, and the
// saved movie list (MANAGER accounts edit it; portal.js checks the role).
//
// The theater's page (?d=M/D/YYYY for a date) lists each movie (title, runtime in minutes: from the listed start, trailers
// included, to the end) and its showtimes. A showtime that can still be booked links to its ticket page, and that page names
// the auditorium ("Aud: 10", or "Screening Room 14": screening rooms A, B and C are auditoriums 12, 13 and 14). One that
// can't (past, so far) is listed without a link.
//
// Cloud Scheduler runs syncRoadhouseWebsite every hour from 6 AM (index.js). For each schedule day it reads the website
// and, for the showings that haven't started yet:
//   - one new on the website is added unassigned, or takes over a hand-added showing in the same auditorium at the same
//     start (keeping its servers). A manager can remove an imported showing; it isn't added back (REMOVED WEB IDS).
//   - one gone from the website is removed, with its servers (one still listed without a link is kept).
//   - one whose start time changed moves. Its end is always its start plus its movie's length.
// A showing that has started is never changed. A day whose page lists no movies (the website down or turning us away)
// is left as it is.
//
// Saved on roadhouseSettings/movies: MOVIES ({ <TITLE>: { LENGTH: minutes from the listed start to the end, EARLY: minutes
// the movie gets out before that (0: none; it moves the Drop, not the Pick Up), CHECKED (a manager saved it; false: its LENGTH is still the website's runtime, usually wrong; missing: true unless
// LENGTH is RUNTIME), RUNTIME: the website's (blank: added by
// hand) } }), UPDATED AT, UPDATED BY. A movie the website shows is added with its runtime as its length, and keeps it.
// roadhouseWebsite/<DAY>: AUDITORIUMS ({ <ticket page ID>: auditorium }), so each ticket page is read once.
//
// shortcut: a ticket page's auditorium is read once a day, so a showing the theater moves to another auditorium under the
// same ticket page stays where it was; read the pages again each run if that starts happening.
import { db } from './store.js';
import { ROADHOUSE_ROWS, showMoment } from './roadhouse-shows.js';
import { scheduleDays, applyWebsiteDay, applyMovie } from './roadhouse-schedule.js';

const SITE = 'https://www.roadhousecinemas.com';
const LISTING = SITE + '/movie-theater/scottsdale';
const SCREENING_ROOMS = { A: 12, B: 13, C: 14 };
const PAGES_AT_ONCE = 6;
const PAGES_PER_RUN = 90;   // ticket pages read in one run (the website turns away many in a row); the rest next hour
const moviesRef_ = () => db.collection('roadhouseSettings').doc('movies');
const seenRef_ = day => db.collection('roadhouseWebsite').doc(day);
const pageId_ = link => link.split('/').pop();
const minutes_ = (v, lo, hi) => (Number.isInteger(v) && v >= lo && v <= hi ? v : null);

const decode_ = s => String(s).replace(/&amp;/g, '&').replace(/&#39;|&#x27;/g, "'").replace(/&quot;/g, '"').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/\s+/g, ' ').trim();
// "9:35 PM" -> "21:35"
function hhmm_(text) {
  const m = String(text).match(/^(\d{1,2}):(\d{2})\s*([AP])M$/i);
  if (!m) return null;
  const h = (Number(m[1]) % 12) + (m[3].toUpperCase() === 'P' ? 12 : 0);
  return String(h).padStart(2, '0') + ':' + m[2];
}

// The theater page's movies and their showtimes: [{ title, runtime (minutes or null), showings: [{ start, link (null: can't be
// booked) }] }]
export function parseListing(html) {
  return String(html).split('<div class="nowPlaying__item').slice(1).map(item => {
    const title = decode_((item.match(/class="nowPlaying__movieTitle"[^>]*title="([^"]*)"/) || [])[1] || '');
    const runtime = Number((item.match(/movieInfo__text--runtime">\s*(\d+)/) || [])[1]) || null;
    const showings = [];
    for (const perf of item.split('<div class="performance__item">').slice(1)) {
      const link = (perf.match(/window\.location='(\/movies\/[^']+)'/) || [])[1] || null;
      const start = hhmm_((perf.match(/<span>\s*([^<]+?)\s*<\/span>/) || [])[1] || '');
      if (start) showings.push({ start, link });
    }
    return { title, runtime, showings };
  }).filter(m => m.title && m.showings.length);
}

// A ticket page's auditorium (1-14), or null. The page says "Aud: 10", or "Screening Room 14 (8 seats)" (or A, B, C)
export function parseAuditorium(html) {
  const v = (String(html).match(/(?:Aud:|Screening Room)\s*(\d{1,2}|[A-C])\b/i) || [])[1];
  if (!v) return null;
  const n = SCREENING_ROOMS[v.toUpperCase()] || Number(v);
  return ROADHOUSE_ROWS[n] ? n : null;
}

async function get_(url) {
  const res = await fetch(url, { headers: { 'User-Agent': 'Mozilla/5.0 (compatible; RoadhouseServers/1.0)' }, signal: AbortSignal.timeout(20000) });
  if (!res.ok) throw new Error('HTTP ' + res.status + ' for ' + url);
  return res.text();
}

// The saved movies: { <TITLE>: { LENGTH, EARLY, RUNTIME } }. (The first time, from the lengths the old Import Showtimes page saved.)
async function movies_() {
  const snap = await moviesRef_().get();
  if (snap.exists) return snap.data().MOVIES || {};
  const old = await db.collection('roadhouseSettings').doc('movieLengths').get();
  return Object.fromEntries(Object.entries((old.exists && old.data().LENGTHS) || {}).map(([t, n]) => [t, { LENGTH: n, EARLY: 0, RUNTIME: '' }]));
}
const checked_ = m => (m.CHECKED !== undefined ? !!m.CHECKED : !(m.RUNTIME && m.LENGTH === m.RUNTIME));
const movieList_ = movies => Object.entries(movies).map(([title, m]) => ({ title, length: m.LENGTH, early: m.EARLY || 0, runtime: m.RUNTIME || null, checked: checked_(m) }))
  .sort((a, b) => a.title.localeCompare(b.title));

// Managers: the saved movies ({ ok, movies: [{ title, length, early, runtime, checked }] } by title)
export async function roadhouseMovies() {
  return { ok: true, movies: movieList_(await movies_()) };
}

// Managers: a movie's length and early out, new or saved ({ title, length: 30-400 minutes, early: 0-60 minutes }). The
// schedule days follow it: its showings end at their start plus the length and drop early. Saving it marks it checked.
export async function saveRoadhouseMovie(who, body, servers, now = Date.now()) {
  const title = String(body.title || '').replace(/\s+/g, ' ').trim().slice(0, 150);
  if (!title) return { ok: false, error: 'invalid_title' };
  const length = minutes_(body.length, 30, 400);
  if (length === null) return { ok: false, error: 'invalid_minutes' };
  const early = minutes_(body.early === undefined || body.early === '' ? 0 : body.early, 0, 60);
  if (early === null) return { ok: false, error: 'invalid_early' };
  const movies = await movies_();
  const was = movies[title];
  movies[title] = { LENGTH: length, EARLY: early, RUNTIME: was ? was.RUNTIME || '' : '', CHECKED: true };
  await moviesRef_().set({ MOVIES: movies, 'UPDATED AT': new Date(now).toISOString(), 'UPDATED BY': String(who) });
  for (const day of scheduleDays(now)) await applyMovie(day, title, movies[title], servers, now);
  return { ok: true, movies: movieList_(movies) };
}

// Cloud Scheduler (index.js), every hour from 6 AM: every schedule day brought up to date with the website.
// Returns { ok, days: { <DAY>: 'changed' | 'same' | 'skipped' } }
export async function syncRoadhouseWebsite(servers, now = Date.now()) {
  const movies = await movies_();
  let moviesChanged = false, pagesLeft = PAGES_PER_RUN;
  const days = {};
  for (const day of scheduleDays(now)) {
    const [y, mo, d] = day.split('-').map(Number);
    let listing;
    try { listing = parseListing(await get_(LISTING + '?d=' + mo + '/' + d + '/' + y)); } catch (err) { console.error(err); listing = []; }
    if (!listing.length) { days[day] = 'skipped'; continue; }
    for (const m of listing) {
      if (!movies[m.title] && m.runtime) { movies[m.title] = { LENGTH: m.runtime, EARLY: 0, RUNTIME: m.runtime, CHECKED: false }; moviesChanged = true; }
    }
    // Each bookable showing's ticket page not read yet, a few at a time
    const seenSnap = await seenRef_(day).get();
    const seen = (seenSnap.exists && seenSnap.data().AUDITORIUMS) || {};
    const toRead = listing.flatMap(m => m.showings).filter(s => s.link && showMoment(day, s.start) > now && !seen[pageId_(s.link)]).slice(0, pagesLeft);
    pagesLeft -= toRead.length;
    let next = 0;
    await Promise.all(Array.from({ length: Math.min(PAGES_AT_ONCE, toRead.length) }, async () => {
      while (next < toRead.length) {
        const s = toRead[next++];
        try { const aud = parseAuditorium(await get_(SITE + s.link)); if (aud) seen[pageId_(s.link)] = aud; } catch (err) { console.error(err); }
      }
    }));
    if (toRead.length) await seenRef_(day).set({ DAY: day, AUDITORIUMS: seen });
    // What the website says for the day: showings with a ticket page (auditorium known, movie with a length), and the
    // ones listed without one
    const website = listing.flatMap(m => m.showings.map(s => ({ title: m.title, start: s.start, webId: s.link ? pageId_(s.link) : null })));
    const booked = website.filter(s => s.webId && seen[s.webId] && movies[s.title])
      .map(s => ({ ...s, auditorium: seen[s.webId], length: movies[s.title].LENGTH, early: movies[s.title].EARLY || 0 }));
    // (a bookable showing whose auditorium isn't known yet isn't added, and isn't taken for gone)
    const listed = new Set(website.map(s => s.webId || s.title + '@' + s.start));
    days[day] = (await applyWebsiteDay(day, { booked, listed }, servers, now)) ? 'changed' : 'same';
  }
  if (moviesChanged) await moviesRef_().set({ MOVIES: movies, 'UPDATED AT': new Date(now).toISOString(), 'UPDATED BY': 'website' }, { merge: true });
  return { ok: true, days };
}
