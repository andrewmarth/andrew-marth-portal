// Beds, baths, sqft, yearly taxes, property type, year built, the HOA, pool, sewer, county and APN for an address, from Redfin.com Data
// (RapidAPI, ntd119/redfin-com-data), the property API the wholesale deal extractor uses too (wholesale-extractor/index.js).
// For the home page's New Property form.
//
// Every request is counted on its wholesaleStatus document (the admin Usage card), the same way the extractor counts its
// own: REQUESTS THIS MONTH goes up, and when RapidAPI reports the requests left, USAGE / CAP / USAGE AS OF / RESETS AT are
// set from it. While it's paused (PAUSED UNTIL) or at its cap, no request is sent.
//
// Its plan allows 3 requests a second, shared by the portal and the extractor: every request takes a turn (takeTurn_).
//
// Environment: RAPIDAPI_KEY (from Secret Manager). Without it, lookups find nothing.
import { randomUUID } from 'node:crypto';
import { db } from './store.js';
import { FieldValue } from 'firebase-admin/firestore';

const REDFIN_HOST = 'redfin-com-data.p.rapidapi.com';

export class OutOfRequestsError extends Error {}

/**
 * { beds, baths, sqft, taxes, propertyType, yearBuilt, hasHoa (Yes / No), hoaDues, hoaInterval, hasMaster (Yes / No), masterDues,
 * masterInterval, pool (true / false), sewer (Sewer / Septic / Alternate System), waterWell (Yes / No: a private or shared well), county ("Maricopa": no " County"), apn (as Redfin
 * gives it: formatApn adds Maricopa's dashes), listPrice (while it's listed: For Sale, Coming Soon, Pending, Contingent), estimate (the Redfin Estimate, in dollars and
 * cents) }: '' for anything not found.
 * address: { street, city, state, zip } (a unit may be in street as "#12"). Never throws for a lookup problem.
 */
export async function lookupPropertyFacts(address) {
  const a = parseAddress_(address);
  const empty = { beds: '', baths: '', sqft: '', taxes: '', propertyType: '', yearBuilt: '', hasHoa: '', hoaDues: '', hoaInterval: '', hasMaster: '', masterDues: '', masterInterval: '', pool: '', sewer: '', waterWell: '', county: '', apn: '', listPrice: '', estimate: '' };
  if (!process.env.RAPIDAPI_KEY || !a.street || !a.zip) return empty;

  let found = null;
  try {
    let status = null;
    try { status = (await db.collection('wholesaleStatus').doc('REDFIN.COM DATA').get()).data(); } catch (e) { /* the lookup still runs */ }
    if (!skip_(status)) found = await redfinLookup(a);
  } catch (e) {
    console.log(`Property facts: Redfin.com Data failed for ${a.street}: ${e.message}`);
  }
  const facts = { ...empty, ...(found || {}) };
  facts.propertyType = portalPropertyType_(facts.propertyType);
  return facts;
}

// The HOA, pool and sewer from the home's listing details on Redfin (its amenity entries: a referenceName and its values,
// such as ASSOCIATION_FEE2_FREQUENCY: ['Semi-Annually']). A home that isn't for sale has its last listing's, if any.
function listingFacts_(entries) {
  const said = {};
  entries.forEach(e => { said[String(e.referenceName || '').toUpperCase().replace(/[^A-Z0-9]/g, '')] = (e.amenityValues || []).map(v => String(v).trim()).join(', '); });
  const fee = v => { const n = toNumber_(String(v || '').replace(/[$,]/g, '')); return n === '' ? '' : Math.round(n * 100) / 100; };
  const often = v => (/month/i.test(v) ? 'Monthly' : /quarter/i.test(v) ? 'Quarterly' : /semi|bi-?ann|twice/i.test(v) ? 'Bi-Annually' : /ann|year/i.test(v) ? 'Annually' : '');
  const dues = fee(said.ASSOCIATIONFEE), master = fee(said.ASSOCIATIONFEE2);
  const yn = said.ASSOCIATIONYN || '';
  const pool = said.POOLPRIVATEYN || '';
  // (a listing with no HOA says its fee includes "No Fees"; it's never alongside a fee)
  const noHoa = /^no/i.test(yn) || (dues === '' && master === '' && /\bno fees\b/i.test(said.ASSOCIATIONFEEINCLUDES || ''));
  return {
    pool: /^(yes|private|has)/i.test(pool) ? true : /^no/i.test(pool) ? false : '',
    hasHoa: dues !== '' || master !== '' || /^(yes|has)/i.test(yn) ? 'Yes' : noHoa ? 'No' : '',
    // (a fee with no frequency could be for any stretch, so it's left out)
    hoaDues: often(said.ASSOCIATIONFEEFREQUENCY) ? dues : '', hoaInterval: often(said.ASSOCIATIONFEEFREQUENCY),
    // The second association's fee is the master association's; an HOA fee with no second one: no master association
    hasMaster: master !== '' ? 'Yes' : dues !== '' ? 'No' : '',
    masterDues: often(said.ASSOCIATIONFEE2FREQUENCY) ? master : '', masterInterval: often(said.ASSOCIATIONFEE2FREQUENCY),
    sewer: sewerSystem_(said.SEWER || ''),
    // (a private or shared well: Yes; any other water source the listing names, City Water say: No; '' when it doesn't say)
    waterWell: /\bwell\b/i.test(said.WATERSOURCE || '') ? 'Yes' : said.WATERSOURCE ? 'No' : '',
  };
}

// The listing's sewer ("Septic in & Cnctd, Septic Tank", "Public Sewer", ...) as the page's choice: any septic is Septic; a
// public or private sewer is Sewer; only "Other" or "See Remarks" is an Alternate System. '' when the listing doesn't say.
const sewerSystem_ = v => (/septic/i.test(v) ? 'Septic' : /sewer/i.test(v) ? 'Sewer' : /other|remarks/i.test(v) ? 'Alternate System' : '');

// Paused for being out of requests, or used up (by RapidAPI's count, or by our own count for an API with a known
// billing period) and not yet reset
function skip_(s) {
  if (!s) return false;
  const now = phoenixStamp_(new Date());
  if (s['PAUSED UNTIL'] && String(s['PAUSED UNTIL']) > now) return true;
  const resetPassed = s['RESETS AT'] && String(s['RESETS AT']) <= now;
  const tracked = s['USAGE SOURCE'] === 'RapidAPI' || (s['USAGE SOURCE'] === 'Counted' && s['RESETS AT']);
  return tracked && Number(s.CAP) > 0 && Number(s.USAGE) >= Number(s.CAP) && !resetPassed;
}

// The page's options: Single Family, Townhome, Condo, Manufactured ('' when it's something else, or unknown)
function portalPropertyType_(v) {
  const t = String(v ?? '').replace(/_/g, ' ').toLowerCase();
  if (/mobile|manufactured/.test(t)) return 'Manufactured';
  if (/town ?(home|house)/.test(t)) return 'Townhome';
  if (/condo|co-?op/.test(t)) return 'Condo';
  if (/multi|duplex|triplex|fourplex|apartment|\bland\b|\blots?\b/.test(t)) return '';
  if (/single[- ]?family|\bhouse\b|\bhome\b|residence|residential/.test(t)) return 'Single Family';
  return '';
}

const toNumber_ = v => { const n = Number(v); return v === null || v === undefined || v === '' || !Number.isFinite(n) || n <= 0 ? '' : n; };

// { street, unit, city, state, zip } from { street (a unit may be in it as "#12"), city, state, zip }
function parseAddress_(address) {
  const clean = s => String(s || '').replace(/\s+/g, ' ').trim();
  const m = clean(address.street).match(/^(.*?)[\s,]*(?:#|\b(?:unit|apt|apartment|ste|suite)\b\.?)\s*#?\s*([\w-]*\d[\w-]*|[a-z])$/i);
  return { street: m ? clean(m[1]) : clean(address.street), unit: m ? m[2] : '', city: clean(address.city), state: clean(address.state), zip: clean(address.zip).slice(0, 5) };
}

// --- Redfin.com Data: auto-complete (address -> home URL), then details ---
// The home's Redfin URL (/AZ/Phoenix/...), or '' when auto-complete finds no match
async function redfinHomeUrl_(a) {
  const ac = await rapidApiGet_('/properties/auto-complete', { query: `${a.street}${a.unit ? ' #' + a.unit : ''}, ${a.city}, ${a.state} ${a.zip}`, limit: 10 });
  const houseNumber = (a.street.match(/^\d+/) || [''])[0];
  const homes = (Array.isArray(ac.data) ? ac.data : []).flatMap(g => g.rows || [])
    .filter(r => r.propertyId && r.url && r.url.includes(`/${houseNumber}-`) && r.url.includes(`-${a.zip}/`));
  const unitSlug = a.unit && `/unit-${String(a.unit).toLowerCase()}/`;
  const home = a.unit ? homes.find(r => r.url.toLowerCase().includes(unitSlug)) : homes.find(r => !/\/unit-/i.test(r.url)) || homes[0];
  return home ? home.url : '';
}
async function redfinLookup(a) {
  const url = await redfinHomeUrl_(a);
  if (!url) return null;
  const d = (await rapidApiGet_('/properties/details', { url })).data || {};
  const records = (d.belowTheFold && d.belowTheFold.publicRecordsInfo) || {};
  const facts = redfinFacts_((d.aboveTheFold && d.aboveTheFold.addressSectionInfo) || {}, records, d.statsInfo || {});
  facts.county = countyName(records.countyName);
  facts.apn = String((records.basicInfo || {}).apn || '').trim().slice(0, 40);
  // (Redfin's price is the list price while it's listed; off the market it's the Redfin Estimate)
  const info = (d.aboveTheFold && d.aboveTheFold.addressSectionInfo) || {}, price = info.priceInfo || {};
  const listed = listingKind(String((info.status && info.status.displayValue) || info.homeStatusLabel || '')) !== 'off' && !/estimate/i.test(String(price.label || ''));
  facts.listPrice = listed ? toNumber_(price.amount) : '';
  facts.estimate = toNumber_((info.avmInfo || {}).predictedValue ?? (d.avm || {}).predictedValue);
  const amenities = (((d.belowTheFold && d.belowTheFold.amenitiesInfo) || {}).superGroups || []).flatMap(s => s.amenityGroups || []).flatMap(g => g.amenityEntries || []);
  const listing = listingFacts_(amenities);
  return { ...facts, ...listing, pool: listing.pool === '' ? facts.pool : listing.pool };
}

// The home's listing on Redfin, for the pages' status pill and a Buyer page's photos: { url, status (its listing status, as
// Redfin words it: Active, Pending, Closed...), kind (active, soon, pending or off), photos: [{ id, url, thumb }] in Redfin's
// order, or null when they weren't asked for or the home isn't for sale or pending }. url: the home's Redfin URL from an
// earlier call (saves the auto-complete). null when it can't be looked up (no key, out of requests, not found, a failure).
export async function redfinListing(address, { url = '', photos = false } = {}) {
  const a = parseAddress_(address);
  if (!process.env.RAPIDAPI_KEY || !a.street || !a.zip) return null;
  try {
    const status = (await db.collection('wholesaleStatus').doc('REDFIN.COM DATA').get().catch(() => null))?.data();
    if (skip_(status)) return null;
    const home = url || await redfinHomeUrl_(a);
    if (!home) return null;
    const info = (((await rapidApiGet_('/properties/details', { url: home })).data || {}).aboveTheFold || {}).addressSectionInfo || {};
    const word = String((info.status && info.status.displayValue) || info.homeStatusLabel || '').replace(/\s+/g, ' ').trim().slice(0, 40);
    const kind = listingKind(word);
    let list = null;
    if (photos && kind !== 'off') {
      const got = (await rapidApiGet_('/property/detail-photos', { url: home })).data;
      // (only Redfin's own image links: the pages show them as they are)
      const cdn = v => (/^https:\/\/ssl\.cdn-redfin\.com\/[^\s"'<>]+$/.test(String(v || '')) ? String(v) : '');
      list = (Array.isArray(got) ? got : []).map(p => ({ id: String(p.photoId || '').slice(0, 40), url: cdn((p.photoUrls || {}).fullScreenPhotoUrl), thumb: cdn((p.photoUrls || {}).nonFullScreenPhotoUrl) }))
        .filter(p => p.id && p.url).slice(0, 100);
    }
    return { url: home, status: word, kind, photos: list };
  } catch (e) {
    console.log(`Redfin listing: failed for ${a.street}: ${e.message}`);
    return null;
  }
}
// A listing status's pill: active (green), soon (Coming Soon: purple), pending (Pending, Contingent, under contract: yellow) or
// off (anything else, off the market: gray). Every kind but off is a listing whose photos are pulled.
export const listingKind = word => (/coming soon/i.test(word) ? 'soon' : /pending|contingent|under contract/i.test(word) ? 'pending' : /^active/i.test(word) ? 'active' : 'off');

// "Maricopa County" -> "Maricopa" (Google's and Redfin's county names, as the pages keep them)
export const countyName = v => String(v || '').replace(/\s+/g, ' ').trim().replace(/\s+county$/i, '').slice(0, 60);

// A Maricopa County APN with its dashes, as the county writes it: 10286210 -> 102-86-210, 10286210A -> 102-86-210A. Any other
// county's (or any other shape) is kept as given.
export function formatApn(apn, county) {
  const raw = String(apn || '').trim();
  const m = /^maricopa$/i.test(countyName(county)) && raw.replace(/[\s-]/g, '').match(/^(\d{3})(\d{2})(\d{3})([a-z]?)$/i);
  return m ? `${m[1]}-${m[2]}-${m[3]}${m[4].toUpperCase()}` : raw;
}

const REDFIN_TYPE_CODES = { 3: 'Condo', 4: 'Multi-Family', 6: 'Single Family Residential', 13: 'Townhouse' };
function redfinFacts_(info, records, stats) {
  const basic = records.basicInfo || {};
  const listing = records.latestListingInfo || {};
  const latestTax = (records.allTaxInfo || []).filter(t => Number(t.taxesDue) > 0).sort((x, y) => (y.rollYear || 0) - (x.rollYear || 0))[0];
  const sqft = info.sqFt && typeof info.sqFt === 'object' ? info.sqFt.value : info.sqFt;
  // (county records can still say "Vacant Land" for a new build that its listing calls a single family home: a home type wins)
  const types = [basic.propertyTypeName, listing.propertyTypeName, stats.propertyTypeDisplay].filter(v => typeof v === 'string' && /[a-z]/i.test(v))
    .concat(REDFIN_TYPE_CODES[info.propertyType] || []);
  const propertyType = types.find(v => portalPropertyType_(v)) || types[0] || '';
  const year = info.yearBuilt && typeof info.yearBuilt === 'object' ? info.yearBuilt.value : info.yearBuilt;
  return {
    beds: toNumber_(info.beds ?? basic.beds),
    baths: toNumber_(info.baths ?? basic.baths),
    sqft: toNumber_(sqft ?? basic.totalSqFt ?? basic.sqFtFinished),
    taxes: latestTax ? Math.round(Number(latestTax.taxesDue)) : '',
    propertyType,
    yearBuilt: toNumber_(year ?? basic.yearBuilt),
    // (given for a home that's for sale; costOfHomeOwnershipDetails has one for every home, but it says no for any off the market)
    pool: ((records.mortgageCalculatorInfo || {}).homeInsuranceData || {}).hasPrivatePool ?? '',
  };
}

// --- RapidAPI requests, counted on the API's wholesaleStatus document ---
function rapidApiGet_(path, params) {
  return rapidApiRequest(db.collection('wholesaleStatus').doc('REDFIN.COM DATA'), REDFIN_HOST, path, params);
}

// A GET to a RapidAPI API, counted on its status document (ref): wholesaleStatus/REDFIN.COM DATA for Redfin.com Data, or
// apiStatus/ZILLOW for Zillow (lib/zillow.js). A request that times out, or that RapidAPI or the API turns away for a
// moment (a per-second limit, an outage), is tried twice more, a few seconds apart. Throws OutOfRequestsError when
// RapidAPI turns it away for its quota.
const REQUEST_TIMEOUT_MS = 20000;
export async function rapidApiRequest(ref, host, path, params) {
  const status = ref.id;
  const url = `https://${host}${path}?${new URLSearchParams(params)}`;
  for (let attempt = 0; ; attempt++) {
    if (attempt) await sleep_(2000 * attempt);
    const turn = host === REDFIN_HOST && await takeTurn_();
    let res, body;
    try {
      res = await fetch(url, { headers: { 'x-rapidapi-key': process.env.RAPIDAPI_KEY, 'x-rapidapi-host': host }, signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS) });
      body = await res.text();
    } catch (e) {
      if (attempt < 2) { console.log(`${status} request failed (${e.message}); trying again.`); continue; }
      throw e;
    } finally {
      if (turn) await giveBackTurn_(turn);
    }
    // 429 / 403 are turned away before the API: no request spent. A 429 is the plan's quota (it says so: "...exceeded the
    // MONTHLY quota...") or a per-second limit (tried again)
    const spent = res.status !== 429 && res.status !== 403;
    const quota = res.status === 429 && /quota/i.test(body);
    await recordRequest_(ref, spent, quota ? '0' : res.headers.get('x-ratelimit-requests-remaining'), res.headers.get('x-ratelimit-requests-limit'), res.headers.get('x-ratelimit-requests-reset'))
      .catch(e => console.log(`Could not count a ${status} request: ${e.message}`));
    if (res.ok) return JSON.parse(body);
    if (res.status === 403 || quota) throw new OutOfRequestsError(`HTTP ${res.status}`);
    if ((res.status === 429 || res.status >= 500) && attempt < 2) { console.log(`${status} answered HTTP ${res.status}; trying again.`); continue; }
    throw new Error(`HTTP ${res.status}: ${body.slice(0, 200)}`);
  }
}

// --- Taking turns: Redfin.com Data allows 3 requests a second, across the portal API's instances and the extractor ---
// One request at a time, through the document apiStatus/REDFIN TURN (HOLDER: who has the turn, '' when it's free). A turn
// is given back only once the answer is in, and the next one starts TURN_GAP_MS after that, timed by Firestore's own clock
// (a read's time minus the document's update time), so no two machines' clocks are compared. RapidAPI receives a request
// before it answers it, so any two requests reach it more than TURN_GAP_MS apart: never more than 3 in a second. A turn
// that isn't given back (a crash) lapses after TURN_LEASE_MS, longer than any request can take. The extractor
// (wholesale-extractor/index.js) takes turns on the same document the same way.
const TURN_GAP_MS = 400, TURN_LEASE_MS = 45000, TURN_WAIT_MS = 60000;
const sleep_ = ms => new Promise(r => setTimeout(r, ms));
const turnRef_ = () => db.collection('apiStatus').doc('REDFIN TURN');

async function takeTurn_() {
  const ref = turnRef_(), me = randomUUID(), giveUp = Date.now() + TURN_WAIT_MS;
  for (;;) {
    const wait = await db.runTransaction(async tx => {
      const snap = await tx.get(ref);
      if (!snap.exists) { tx.create(ref, { HOLDER: me }); return 0; }
      const since = snap.readTime.toMillis() - snap.updateTime.toMillis();
      const wait = Math.max(0, (snap.get('HOLDER') ? TURN_LEASE_MS : TURN_GAP_MS) - since);
      if (!wait) tx.set(ref, { HOLDER: me });
      return wait;
    });
    if (!wait) return me;
    // (a turn being used is looked at again every quarter second: it's usually given back within a few)
    const nap = Math.min(wait, 250);
    if (Date.now() + nap > giveUp) throw new Error('Redfin.com Data stayed busy for a minute');
    await sleep_(nap);
  }
}

async function giveBackTurn_(me) {
  const ref = turnRef_();
  await db.runTransaction(async tx => {
    // (one that lapsed may be someone else's by now)
    if ((await tx.get(ref)).get('HOLDER') === me) tx.set(ref, { HOLDER: '' });
  }).catch(e => console.log(`Could not give back the Redfin.com Data turn (it lapses on its own): ${e.message}`));
}

async function recordRequest_(ref, spent, remaining, limit, reset) {
  const now = new Date();
  const stamp = phoenixStamp_(now);
  const month = stamp.slice(0, 7);
  await db.runTransaction(async tx => {
    const old = (await tx.get(ref)).data() || {};
    const sameMonth = old['COUNT MONTH'] === month;
    const values = {};
    if (spent) {
      values['REQUESTS THIS MONTH'] = sameMonth ? FieldValue.increment(1) : 1;
      if (!sameMonth) { values['COUNT MONTH'] = month; values['COUNTED SINCE'] = old['COUNT MONTH'] ? month + '-01 00:00:00' : stamp; }
      values['LAST REQUEST'] = stamp;
    }
    const left = remaining === null || remaining === '' ? NaN : Number(remaining);
    const cap = limit !== null && limit !== '' && Number(limit) > 0 ? Number(limit) : Number(old.CAP);
    if (Number.isFinite(left) && cap > 0) {
      values.USAGE = Math.max(0, Math.round(cap - left));
      values.CAP = Math.round(cap);
      values['USAGE SOURCE'] = 'RapidAPI';
      values['USAGE AS OF'] = stamp;
      const seconds = reset === null || reset === '' ? NaN : Number(reset);
      if (Number.isFinite(seconds) && seconds >= 0) values['RESETS AT'] = phoenixStamp_(new Date(now.getTime() + seconds * 1000));
    } else if (spent && old['USAGE SOURCE'] !== 'RapidAPI') {
      // An API that doesn't report usage: USAGE is the count. With a known billing period (RESETS AT) it counts up
      // until that ends, then starts over; without one, it starts over each calendar month
      const cycleEnd = old['USAGE SOURCE'] === 'Counted' ? String(old['RESETS AT'] || '') : '';
      if (cycleEnd && cycleEnd <= stamp) { values.USAGE = 1; values['RESETS AT'] = nextCycle_(cycleEnd, stamp); }
      else values.USAGE = cycleEnd || sameMonth ? FieldValue.increment(1) : 1;
      values['USAGE SOURCE'] = 'Counted';
      values['USAGE AS OF'] = stamp;
    }
    if (Object.keys(values).length) tx.set(ref, values, { merge: true });
  });
}


// A counted API's billing period (RESETS AT, set from RapidAPI's dashboard) that has ended: the next one starts a month
// later on the same day ("2026-11-27 00:00:00" -> "2026-12-27 00:00:00"), moved on until it's after now
function nextCycle_(end, now) {
  const [day, time] = String(end).split(' ');
  let [y, m] = day.split('-').map(Number);
  const d = Number(day.split('-')[2]);
  const pad = n => String(n).padStart(2, '0');
  let out = String(end);
  while (out <= now) {
    m += 1;
    if (m > 12) { m = 1; y += 1; }
    const last = new Date(Date.UTC(y, m, 0)).getUTCDate();
    out = `${y}-${pad(m)}-${pad(Math.min(d, last))} ${time || '00:00:00'}`;
  }
  return out;
}

// (for lib/zillow.js and the admin Usage card)
export { skip_ as rapidApiSkip, phoenixStamp_ as phoenixStamp };

// "2026-11-08 12:21:51", Phoenix time (how the portal and the extractor store times)
function phoenixStamp_(date) {
  const p = {};
  new Intl.DateTimeFormat('en-US', { timeZone: 'America/Phoenix', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23' })
    .formatToParts(date).forEach(x => { p[x.type] = x.value; });
  return `${p.year}-${p.month}-${p.day} ${p.hour}:${p.minute}:${p.second}`;
}
