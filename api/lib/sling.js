// roadhouseservers.com's Sling page (MANAGER and ROADHOUSE ADMIN accounts; portal.js checks the roles): connects the
// theater's Sling schedule, then reads a show day's published shifts.
//
// Two ways to connect, both made by someone who has Sling access:
//   - A Sling App (OAuth2): its App ID, secret and approval page address come from Sling and are saved here once
//     (saveSlingApp). Connect Sling sends them to that page with a one-time state; Sling sends them back to REDIRECT with
//     a code, which slingFinish trades for a token. Their password is typed only on Sling's own site.
//   - A Sling sign-in (slingSignIn): email and password, sent to Sling once. Only the session token Sling gives back is
//     kept, never the password. Sling sessions end after 4 weeks, so each read renews one older than RENEW_AFTER.
//
// Saved on roadhouseSettings/sling (Firestore has no browser access; only this API reads it): CLIENT ID, CLIENT SECRET,
// AUTHORIZE URL, SCOPES, STATE + STATE AT (the pending Connect), MODE ('oauth' or 'signin'), AUTH (the Authorization
// header value), ORG ID, USER ID, CONNECTED AT, CONNECTED BY, RENEWED AT. The secret and AUTH never leave the API.
//
// shortcut: Sling's API docs don't describe the token reply, which calendar events are shifts, or a published flag, so
// these are read defensively (see shiftsOf_); check them against the first real connection.
import { db } from './store.js';
import { randomBytes } from 'node:crypto';

const API = 'https://api.getsling.com/v1';
export const SLING_REDIRECT = 'https://roadhouseservers.com/sling';
const STATE_MINUTES = 15;
const RENEW_AFTER = 7 * 864e5;
const ref_ = () => db.collection('roadhouseSettings').doc('sling');
const text_ = (v, max) => String(v === undefined || v === null ? '' : v).trim().slice(0, max);
const httpsUrl_ = v => { try { const u = new URL(v); return u.protocol === 'https:' ? u.toString() : null; } catch { return null; } };
const CLEARED = { MODE: '', AUTH: '', 'ORG ID': '', 'USER ID': '', 'CONNECTED AT': '', 'CONNECTED BY': '', 'RENEWED AT': '' };

async function settings_() {
  const snap = await ref_().get();
  return snap.exists ? snap.data() : {};
}

// One call to Sling: { status, json, auth (a renewed Authorization header, if any) }
async function sling_(path, { method = 'GET', auth, body } = {}) {
  const res = await fetch(API + path, {
    method,
    headers: { 'Content-Type': 'application/json', Accept: 'application/json', ...(auth ? { Authorization: auth } : {}) },
    body: body === undefined ? undefined : JSON.stringify(body),
    signal: AbortSignal.timeout(20000),
  });
  let json = null;
  try { json = await res.json(); } catch { /* (an empty or non-JSON reply) */ }
  return { status: res.status, json, auth: res.headers.get('authorization') };
}

// Who the connection is: the org and user IDs the calendar needs
async function whoAmI_(auth) {
  const r = await sling_('/account/session', { auth });
  const s = r.json || {};
  const user = s.user || {};
  const org = s.org || (user.orgs && user.orgs[0]) || {};
  return r.status === 200 && user.id && (org.id || s.orgId) ? { orgId: String(org.id || s.orgId), userId: String(user.id) } : null;
}

async function connect_(who, mode, auth) {
  const me = await whoAmI_(auth);
  if (!me) return { ok: false, error: 'sling_no_org' };
  const now = new Date().toISOString();
  await ref_().set({ MODE: mode, AUTH: auth, 'ORG ID': me.orgId, 'USER ID': me.userId, 'CONNECTED AT': now, 'CONNECTED BY': String(who),
    'RENEWED AT': now, STATE: '', 'STATE AT': '' }, { merge: true });
  return slingStatus();
}

// The page's view: { ok, redirectUri, app: { clientId, authorizeUrl, scopes } or null, connection: { mode, connectedAt,
// connectedBy } or null }
export async function slingStatus() {
  const d = await settings_();
  return {
    ok: true, redirectUri: SLING_REDIRECT,
    app: d['CLIENT ID'] ? { clientId: d['CLIENT ID'], authorizeUrl: d['AUTHORIZE URL'] || '', scopes: d.SCOPES || '' } : null,
    connection: d.AUTH ? { mode: d.MODE, connectedAt: d['CONNECTED AT'], connectedBy: d['CONNECTED BY'] } : null,
  };
}

// The Sling App's details from Sling: { clientId, clientSecret (blank: keep the saved one), authorizeUrl, scopes }
export async function saveSlingApp(who, body) {
  const d = await settings_();
  const clientId = text_(body.clientId, 200);
  const clientSecret = text_(body.clientSecret, 500) || d['CLIENT SECRET'] || '';
  const authorizeUrl = httpsUrl_(text_(body.authorizeUrl, 500));
  if (!clientId || !clientSecret) return { ok: false, error: 'sling_app_missing' };
  if (!authorizeUrl) return { ok: false, error: 'sling_bad_url' };
  await ref_().set({ 'CLIENT ID': clientId, 'CLIENT SECRET': clientSecret, 'AUTHORIZE URL': authorizeUrl,
    SCOPES: text_(body.scopes, 300), 'UPDATED BY': String(who) }, { merge: true });
  return slingStatus();
}

// Connect Sling: the approval page address to send the browser to ({ ok, url })
export async function slingStart() {
  const d = await settings_();
  if (!d['CLIENT ID'] || !d['AUTHORIZE URL']) return { ok: false, error: 'sling_app_missing' };
  const state = randomBytes(16).toString('hex');
  await ref_().set({ STATE: state, 'STATE AT': new Date().toISOString() }, { merge: true });
  const url = new URL(d['AUTHORIZE URL']);
  url.searchParams.set('client_id', d['CLIENT ID']);
  url.searchParams.set('redirect_uri', SLING_REDIRECT);
  url.searchParams.set('response_type', 'code');
  if (d.SCOPES) url.searchParams.set('scope', d.SCOPES);
  url.searchParams.set('state', state);
  return { ok: true, url: url.toString() };
}

// Back from Sling's approval page: { code, state } traded for a token
export async function slingFinish(who, body) {
  const d = await settings_();
  const fresh = d.STATE && Date.now() - Date.parse(d['STATE AT'] || 0) < STATE_MINUTES * 60000;
  if (!fresh || text_(body.state, 100) !== d.STATE) return { ok: false, error: 'sling_state' };
  await ref_().set({ STATE: '', 'STATE AT': '' }, { merge: true });
  const r = await sling_('/oauth2/token', { method: 'POST', body: { client_id: d['CLIENT ID'], client_secret: d['CLIENT SECRET'],
    redirect_uri: SLING_REDIRECT, grant_type: 'authorization_code', code: text_(body.code, 2000) } });
  const token = r.json && (r.json.access_token || r.json.accessToken || r.json.token);
  if (r.status !== 200 || !token) { console.error('Sling token reply', r.status); return { ok: false, error: 'sling_refused' }; }
  return connect_(who, 'oauth', 'Bearer ' + token);
}

// A Sling sign-in: { email, password }, sent to Sling once and not kept
export async function slingSignIn(who, body) {
  const email = text_(body.email, 200), password = String(body.password || '').slice(0, 200);
  if (!email || !password) return { ok: false, error: 'sling_login_missing' };
  const r = await sling_('/account/login', { method: 'POST', body: { email, password } });
  if (r.status === 409) return { ok: false, error: 'sling_wrong_login' };
  if (r.status !== 200 || !r.auth) {
    // Sling's reason, for working out a refused sign-in: never the password or email, even if Sling echoes them back
    const reason = JSON.stringify(r.json).split(password).join('[password]').split(email).join('[email]').slice(0, 1000);
    console.error('Sling sign-in reply', r.status, reason);
    return { ok: false, error: 'sling_refused' };
  }
  return connect_(who, 'signin', r.auth);
}

export async function slingDisconnect() {
  const d = await settings_();
  if (d.MODE === 'signin' && d.AUTH) await sling_('/account/session', { method: 'DELETE', auth: d.AUTH }).catch(err => console.error(err));
  await ref_().set(CLEARED, { merge: true });
  return slingStatus();
}

// The shifts in a calendar reply: events that are shifts (or have no type) with someone on them, and not planning ones
export function shiftsOf_(events) {
  const list = Array.isArray(events) ? events : (events && (events.events || events.data)) || [];
  return list.filter(e => e && e.dtstart && e.user && e.user.id && (!e.type || e.type === 'shift')
    && !['planning', 'unpublished'].includes(String(e.status || '').toLowerCase()));
}
const phone_ = v => { const n = String(v || '').replace(/\D/g, ''); return n.length === 11 && n.startsWith('1') ? n.slice(1) : n; };

// A show day's published shifts (day: "YYYY-MM-DD"; a show day runs 6 AM to 6 AM Arizona time): { ok, day, shifts:
// [{ name, start, end (ISO), account }] by start. accounts: [{ id }] (the site's SERVER accounts; an account ID is a phone
// number) sets account: true when the person's Sling phone number has one. Phone numbers aren't sent to the page.
export async function slingShifts(body, accounts = []) {
  const day = /^\d{4}-\d{2}-\d{2}$/.test(String(body.day || '')) ? String(body.day) : null;
  if (!day) return { ok: false, error: 'invalid_day' };
  const d = await settings_();
  if (!d.AUTH) return { ok: false, error: 'sling_not_connected' };
  let auth = d.AUTH;
  if (d.MODE === 'signin' && Date.now() - Date.parse(d['RENEWED AT'] || 0) > RENEW_AFTER) {
    const r = await sling_('/account/session', { method: 'POST', auth });
    if ((r.status === 200 || r.status === 201) && r.auth) {
      auth = r.auth;
      await ref_().set({ AUTH: auth, 'RENEWED AT': new Date().toISOString() }, { merge: true });
    }
  }
  const next = new Date(Date.parse(day + 'T12:00:00Z') + 864e5).toISOString().slice(0, 10);
  const dates = day + 'T06:00:00-07:00/' + next + 'T06:00:00-07:00';
  const [cal, users] = await Promise.all([
    sling_('/calendar/' + encodeURIComponent(d['ORG ID']) + '/users/' + encodeURIComponent(d['USER ID']) + '?dates=' + encodeURIComponent(dates), { auth }),
    sling_('/users', { auth }),
  ]);
  if (cal.status === 401) { await ref_().set(CLEARED, { merge: true }); return { ok: false, error: 'sling_expired' }; }
  if (cal.status === 405) return { ok: false, error: 'sling_no_access' };
  if (cal.status !== 200) { console.error('Sling calendar reply', cal.status); return { ok: false, error: 'sling_unavailable' }; }
  const people = new Map((Array.isArray(users.json) ? users.json : []).map(u => [String(u.id), u]));
  const have = new Set(accounts.map(a => String(a.id)));
  const shifts = shiftsOf_(cal.json).map(e => {
    const u = people.get(String(e.user.id)) || e.user;
    const phone = phone_(u.phone);
    const name = [u.preferredName || u.legalName || u.name, u.lastname].filter(Boolean).join(' ') || 'Someone in Sling';
    return { name, start: e.dtstart, end: e.dtend || '', account: !!phone && have.has(phone) };
  }).sort((a, b) => Date.parse(a.start) - Date.parse(b.start));
  return { ok: true, day, shifts };
}
