// What Firebase and Neon have used, for Settings' Usage card: read from each when it's asked for.
import { GoogleAuth } from 'google-auth-library';
import { PROJECT_ID } from './store.js';

const auth = new GoogleAuth({ scopes: ['https://www.googleapis.com/auth/cloud-platform'] });
const TIMEOUT = 8000;

// Firestore's counts start over at midnight Pacific (its free amounts are per day)
function secondsToday(now) {
  const p = Object.fromEntries(new Intl.DateTimeFormat('en-US', { timeZone: 'America/Los_Angeles', day: 'numeric', hour: 'numeric', minute: 'numeric', second: 'numeric', hourCycle: 'h23' })
    .formatToParts(now).map(x => [x.type, Number(x.value)]));
  return { day: p.day, seconds: p.hour * 3600 + p.minute * 60 + p.second };
}

// → { reads, writes, deletes (today), storageBytes, texts (sign-in codes sent this month) }
export async function firebaseUsage(now = new Date()) {
  const token = await auth.getAccessToken();
  const { day, seconds } = secondsToday(now);
  // One number for a metric over the last `span` seconds
  const read = async (metric, span, aligner) => {
    const period = Math.max(60, Math.round(span));
    const url = 'https://monitoring.googleapis.com/v3/projects/' + PROJECT_ID + '/timeSeries?' + new URLSearchParams({
      filter: 'metric.type="' + metric + '"',
      'interval.startTime': new Date(now - period * 1000).toISOString(), 'interval.endTime': now.toISOString(),
      'aggregation.alignmentPeriod': period + 's', 'aggregation.perSeriesAligner': aligner, 'aggregation.crossSeriesReducer': 'REDUCE_SUM',
    });
    const res = await fetch(url, { headers: { Authorization: 'Bearer ' + token }, signal: AbortSignal.timeout(TIMEOUT) });
    const json = await res.json();
    if (!res.ok) throw new Error('Monitoring: ' + ((json.error || {}).message || res.status));
    return (json.timeSeries || []).flatMap(t => t.points).reduce((sum, p) => sum + Number(p.value.int64Value ?? p.value.doubleValue ?? 0), 0);
  };
  const [reads, writes, deletes, storageBytes, texts] = await Promise.all([
    read('firestore.googleapis.com/document/read_ops_count', seconds, 'ALIGN_SUM'),
    read('firestore.googleapis.com/document/write_ops_count', seconds, 'ALIGN_SUM'),
    read('firestore.googleapis.com/document/delete_ops_count', seconds, 'ALIGN_SUM'),
    read('firestore.googleapis.com/storage/data_and_index_storage_bytes', 86400, 'ALIGN_MEAN'),
    read('identitytoolkit.googleapis.com/usage/sent_sms_count', (day - 1) * 86400 + seconds, 'ALIGN_SUM'),
  ]);
  return { reads, writes, deletes, storageBytes, texts };
}

// The signing site's database. The Free plan's monthly limits (neon.com/docs/introduction/plans); null on a paid plan.
const NEON_PROJECT = 'dawn-term-39391791';
const NEON_FREE = { computeHours: 100, transferBytes: 5e9 };
// → { plan, computeHours, storageBytes, transferBytes, limits: { the same }, resetsAt (ISO) }, or null without its key
export async function neonUsage() {
  const key = String(process.env.NEON_API_KEY || '').trim();
  if (!key) return null;
  const get = async path => {
    const res = await fetch('https://console.neon.tech/api/v2/projects/' + NEON_PROJECT + path, { headers: { Authorization: 'Bearer ' + key }, signal: AbortSignal.timeout(TIMEOUT) });
    if (!res.ok) throw new Error('Neon: ' + res.status);
    return res.json();
  };
  const [{ project }, { branches }] = await Promise.all([get(''), get('/branches')]);
  const free = /^free/i.test((project.owner || {}).subscription_type || '');
  return {
    plan: free ? 'Free' : 'Paid',
    computeHours: project.compute_time_seconds / 3600,
    storageBytes: branches.reduce((sum, b) => sum + (b.logical_size || 0), 0),
    transferBytes: project.data_transfer_bytes,
    limits: free ? { ...NEON_FREE, storageBytes: project.branch_logical_size_limit_bytes } : null,
    resetsAt: project.consumption_period_end,
  };
}
