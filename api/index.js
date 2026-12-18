// HTTP entry point (Cloud Run function "portalApi"). The portal's pages POST JSON as text/plain (no CORS preflight);
// MarthSign's webhook (unused for now) could POST here with ?marthsignWebhook=<secret>.
// Cloud Scheduler POSTs ?rateCheck every 15 minutes on weekdays, 9 AM to midnight (job portal-rate-check, Eastern time) to pull
// Mortgage News Daily's rate; it's only run for a Google-signed token from the portal-api service account. The same check
// guards ?roadhouseSync, which Cloud Scheduler POSTs every hour, 6 AM to 11 PM Arizona time (job roadhouse-website-sync),
// to bring roadhouseservers.com's Showtime Dashboard up to date with the theater's website.
import functions from '@google-cloud/functions-framework';
import { OAuth2Client } from 'google-auth-library';
import { handle, checkTodayRate, listingImageFile, roadhouseWebsiteSync } from './portal.js';
import { inRequest } from './lib/store.js';

// The scheduled rate check's caller: an OIDC token Cloud Scheduler makes for this account, with this audience
const RATE_CHECK_ACCOUNT = process.env.RATE_CHECK_ACCOUNT || 'portal-api@bamboo-research-511821-j2.iam.gserviceaccount.com';
const RATE_CHECK_AUDIENCE = 'portal-api-rate-check';
const oidc = new OAuth2Client();
async function fromScheduler(req) {
  const m = String(req.get('authorization') || '').match(/^Bearer (.+)$/);
  if (!m) return false;
  try {
    const p = (await oidc.verifyIdToken({ idToken: m[1], audience: RATE_CHECK_AUDIENCE })).getPayload();
    return Boolean(p && p.email === RATE_CHECK_ACCOUNT && p.email_verified);
  } catch (err) {
    return false;
  }
}

// Pages that may call the API from a browser (anything else gets no CORS header, so browsers block the reply)
const ORIGINS = (process.env.ALLOWED_ORIGINS || 'https://portal.andrewmarth.com,https://roadhouseservers.com,https://az-ho.me,https://www.az-ho.me,http://127.0.0.1:5175,http://localhost:5175').split(',');

functions.http('portalApi', async (req, res) => {
  const origin = req.get('origin');
  if (origin && ORIGINS.includes(origin)) {
    res.set('Access-Control-Allow-Origin', origin);
    res.set('Vary', 'Origin');
  }
  if (req.method === 'OPTIONS') {
    res.set('Access-Control-Allow-Methods', 'POST');
    res.set('Access-Control-Allow-Headers', 'Content-Type');
    res.status(204).send('');
    return;
  }
  // A listed home's photo as a plain image (az-ho.me's <img> tags): GET ?listingImage&slug=&id=&w=. Browsers keep it a day.
  if (req.method === 'GET' && req.query && req.query.listingImage !== undefined) {
    const image = await inRequest(() => listingImageFile(req.query));
    if (!image) { res.set('Cache-Control', 'no-store'); res.status(404).send('Not found'); return; }
    res.set('Content-Type', image.type);
    res.set('Cache-Control', 'public, max-age=86400');
    res.set('X-Content-Type-Options', 'nosniff');
    res.status(200).send(image.bytes);
    return;
  }
  if (req.method !== 'POST') { res.status(405).json({ ok: false, error: 'method_not_allowed' }); return; }
  if (req.query && req.query.rateCheck !== undefined) {
    if (!(await fromScheduler(req))) { res.status(403).json({ ok: false, error: 'unauthorized' }); return; }
    res.status(200).json(await inRequest(() => checkTodayRate()));
    return;
  }
  if (req.query && req.query.roadhouseSync !== undefined) {
    if (!(await fromScheduler(req))) { res.status(403).json({ ok: false, error: 'unauthorized' }); return; }
    res.status(200).json(await inRequest(() => roadhouseWebsiteSync()));
    return;
  }
  let body = {};
  try {
    const text = req.rawBody ? req.rawBody.toString('utf8') : (typeof req.body === 'string' ? req.body : JSON.stringify(req.body || {}));
    body = text ? JSON.parse(text) : {};
  } catch (err) {
    // The webhook's body isn't needed (it only says "something finished"); a bad body from anyone else is just empty
    body = {};
  }
  // The device: its address as Cloud Run saw it (Cloud Run adds it last to X-Forwarded-For; anything before it came from the
  // device and can be made up) and its browser
  const forwarded = String(req.get('x-forwarded-for') || '').split(',');
  const meta = { ip: forwarded[forwarded.length - 1].trim(), userAgent: String(req.get('user-agent') || '') };
  const reply = await inRequest(() => handle(body || {}, req.query || {}, meta));
  res.status(200).json(reply);
});
