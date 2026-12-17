// roadhouseservers.com's Import Showtimes page (MANAGER accounts; portal.js checks the role): today's showings that haven't
// started yet, read from the theater's own website, and each movie's length, saved for every day.
//
// The theater's page lists each movie (title, runtime in minutes: from the listed start, trailers included, to the end)
// and its showtimes. Each showtime that can still be
// booked links to its ticket page, and that page names the auditorium ("Aud: 10", or "Screening Room 14": screening
// rooms A, B and C are auditoriums 12, 13 and 14). A showing without that link (past, or not bookable) is left out.
//
// Saved on roadhouseSettings/movieLengths: LENGTHS ({ <TITLE>: minutes from the listed start to the end }: a movie's own
// length, when a manager set one; otherwise it's the website's runtime), UPDATED AT, UPDATED BY. roadhouseWebsite/<DAY>: AUDITORIUMS ({ <ticket page ID>: auditorium }), so
// pulling again reads only the ticket pages it hasn't seen (the website turns away many requests in a row).
import { db } from './store.js';
import { ROADHOUSE_ROWS, showDay, showMoment } from './roadhouse-shows.js';

const SITE = 'https://www.roadhousecinemas.com';
const LISTING = SITE + '/movie-theater/scottsdale';
const SCREENING_ROOMS = { A: 12, B: 13, C: 14 };
const PAGES_AT_ONCE = 6;
const lengthsRef_ = () => db.collection('roadhouseSettings').doc('movieLengths');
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

// The theater page's movies and their bookable showtimes: [{ title, runtime (minutes or null), showings: [{ start, link }] }]
export function parseListing(html) {
  return String(html).split('<div class="nowPlaying__item').slice(1).map(item => {
    const title = decode_((item.match(/class="nowPlaying__movieTitle"[^>]*title="([^"]*)"/) || [])[1] || '');
    const runtime = Number((item.match(/movieInfo__text--runtime">\s*(\d+)/) || [])[1]) || null;
    const showings = [];
    for (const perf of item.split('<div class="performance__item">').slice(1)) {
      const link = (perf.match(/window\.location='(\/movies\/[^']+)'/) || [])[1];
      const start = hhmm_((perf.match(/<span>\s*([^<]+?)\s*<\/span>/) || [])[1] || '');
      if (link && start) showings.push({ start, link });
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

async function lengths_() {
  const snap = await lengthsRef_().get();
  const d = snap.exists ? snap.data() : {};
  return { lengths: d.LENGTHS || {} };
}

// Managers: the movie lengths set by hand ({ ok, lengths })
export async function roadhouseMovieLengths() {
  return { ok: true, ...(await lengths_()) };
}

// Managers: one movie's length ({ title, minutes: minutes, or null to go back to the website's runtime })
export async function saveRoadhouseMovieLength(who, body, now = Date.now()) {
  const update = { 'UPDATED AT': new Date(now).toISOString(), 'UPDATED BY': String(who) };
  const title = String(body.title || '').trim().slice(0, 150);
  if (!title) return { ok: false, error: 'invalid_title' };
  const m = body.minutes === null ? null : minutes_(body.minutes, 30, 400);
  if (m === null && body.minutes !== null) return { ok: false, error: 'invalid_minutes' };
  const { lengths } = await lengths_();
  if (m === null) delete lengths[title]; else lengths[title] = m;
  update.LENGTHS = lengths;
  await lengthsRef_().set(update, { merge: true });
  return roadhouseMovieLengths();
}

// Managers: today's showings that haven't started yet, from the theater's website: { ok, day, movies: [{ title, runtime }],
// showings: [{ title, start, auditorium (null: not found) }] by auditorium then start, lengths }. Between midnight and
// 6 AM the website already shows the next date, so nothing is read then.
export async function roadhouseWebsiteShowtimes(now = Date.now()) {
  const day = showDay(now);
  if (new Date(now - 7 * 3600e3).toISOString().slice(0, 10) !== day) return { ok: false, error: 'after_midnight' };
  let movies;
  try { movies = parseListing(await get_(LISTING)); } catch (err) { console.error(err); return { ok: false, error: 'website_unavailable' }; }
  const left = movies.flatMap(m => m.showings.filter(s => showMoment(day, s.start) > now).map(s => ({ title: m.title, ...s })));
  // Each showing's ticket page not read yet today, a few at a time
  const seenSnap = await seenRef_(day).get();
  const seen = (seenSnap.exists && seenSnap.data().AUDITORIUMS) || {};
  const toRead = left.filter(s => !seen[pageId_(s.link)]);
  let next = 0;
  await Promise.all(Array.from({ length: Math.min(PAGES_AT_ONCE, toRead.length) }, async () => {
    while (next < toRead.length) {
      const s = toRead[next++];
      try { const aud = parseAuditorium(await get_(SITE + s.link)); if (aud) seen[pageId_(s.link)] = aud; } catch (err) { console.error(err); }
    }
  }));
  if (toRead.length) await seenRef_(day).set({ DAY: day, AUDITORIUMS: seen });
  const showings = left.map(s => ({ title: s.title, start: s.start, auditorium: seen[pageId_(s.link)] || null }));
  // By auditorium (unknown last), then start time
  showings.sort((a, b) => (a.auditorium || 99) - (b.auditorium || 99) || showMoment(day, a.start) - showMoment(day, b.start));
  return { ok: true, day, movies: movies.filter(m => left.some(s => s.title === m.title)).map(m => ({ title: m.title, runtime: m.runtime })),
    showings, ...(await lengths_()) };
}
