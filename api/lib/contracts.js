// Contract templates (the Contract Templates page) and the contracts generated from them (a Buyer Breakdown's Offer
// Settings card). A template is a PDF in Drive and its boxes, placed on its pages like the send page's fields:
//
//   { key, kind, page, x, y, w, h, ... }   positions are percentages of the page (x / y from the top-left corner)
//
// kind FILL: a value pasted in when the contract is generated (value: one of FILL_VALUES; money: dollar, percent:
//   percent, true to show the sign; date: date, one of DATE_FORMATS)
// kind CHECK: an "X" pasted in when the box applies
// kind SIGNATURE, INITIALS, NAME, DATE, TEXT, CHECKBOX: signing fields for a signer (BUYER 1-4: the version's
//   purchasers in order; YOU: the admin who sends it), placed when it's sent (required: signatures, initials and
//   checkboxes the signer must fill, as on the send page)
//
// FILL and TEXT boxes can have several lines (the text runs from one to the next): each line is a box of its own with
// the same group (the first line's key) and its line number (1, 2, ...). Only the first line has the box's settings.
//
// deps: the IDs of other templates this box brings in when it applies (Dependent On): generated with the purchase
// contract and signed in its envelope; a brought-in template's own boxes can bring in more. Left out when none.
//
// when: the box applies if any group is true; a group is true when all its rules are: [[{ s, not, o }]] (s: one of
// CONDITIONS, o: one of its options; not: "is not"). No groups: always.

export const FILL_VALUES = {
  // FULL ADDRESS: "123 E Main St #5, Mesa, AZ 85201" (the unit is part of the street address)
  'FULL ADDRESS': 'text', 'STREET ADDRESS': 'text', 'CITY': 'text', 'ZIP': 'text', 'COUNTY': 'text', 'APN': 'text', 'LEGAL DESCRIPTION': 'text',
  'BUYER NAMES': 'text', 'SIGNER NAME 1': 'text', 'SIGNER NAME 2': 'text', 'SIGNER NAME 3': 'text', 'SIGNER NAME 4': 'text',
  'SELLER NAMES': 'text',
  'PURCHASE PRICE': 'money', 'LOAN LABEL': 'text', 'LOAN AMOUNT': 'money',
  'CONSTRUCTION HOLDBACK LABEL': 'text', 'CONSTRUCTION HOLDBACK': 'money', 'INTEREST RESERVE LABEL': 'text', 'INTEREST RESERVE': 'money',
  'DRAW FEE HOLDBACK LABEL': 'text', 'DRAW FEE HOLDBACK': 'money', 'DOWN PAYMENT': 'money', 'EARNEST MONEY': 'money', 'DOWN PAYMENT ASSISTANCE': 'money',
  'DOWN PAYMENT LABEL': 'text', 'CLOSE OF ESCROW DATE': 'date', 'POSSESSION DATE': 'date',
  // GENERATE DATE: the day Generate runs, Arizona time (the API sets it; the page's is ignored)
  'GENERATE DATE': 'date',
  // (only the one the Seller Paid Commission Type picks; the other is blank)
  'SELLER PAID COMMISSION %': 'percent', 'SELLER PAID COMMISSION $': 'money', 'SELLER CREDIT': 'percent',
  'INSPECTION PERIOD OVERRIDE': 'text',
  'TITLE COMPANY': 'text', 'TITLE COMPANY STREET': 'text', 'TITLE COMPANY CITY': 'text',
  'TITLE COMPANY STATE': 'text', 'TITLE COMPANY ZIP': 'text', 'TITLE COMPANY PHONE': 'text', 'TITLE COMPANY EMAIL': 'text',
  'EARNEST MONEY OTHER': 'text',
  'REFRIGERATOR': 'text', 'WASHER': 'text', 'DRYER': 'text', 'SPA': 'text', 'OTHER 1': 'text', 'OTHER 2': 'text',
  // (from the Brokerage & Commission settings and Andrew's profile, added by the API: see AGENT_VALUES)
  'BROKERAGE NAME': 'text', 'BROKERAGE MLS CODE': 'text', 'BROKERAGE STREET': 'text', 'BROKERAGE CITY': 'text',
  'BROKERAGE STATE': 'text', 'BROKERAGE ZIP': 'text', 'BROKERAGE LICENSE NUMBER': 'text',
  'AGENT NAME': 'text', 'AGENT MLS CODE': 'text', 'AGENT LICENSE NUMBER': 'text', 'AGENT PHONE': 'text', 'AGENT EMAIL': 'text',
};
// The values the API adds itself (the page doesn't send them)
export const AGENT_VALUES = Object.keys(FILL_VALUES).filter(k => /^(BROKERAGE|AGENT) /.test(k));
// Values that may be empty: a box with none pastes nothing and Generate doesn't list it (a $0 holdback and its label,
// the signers past the first, the inspection period when it's the default)
export const MAY_BE_EMPTY = ['CONSTRUCTION HOLDBACK', 'CONSTRUCTION HOLDBACK LABEL', 'INTEREST RESERVE', 'INTEREST RESERVE LABEL',
  'DRAW FEE HOLDBACK', 'DRAW FEE HOLDBACK LABEL', 'SIGNER NAME 2', 'SIGNER NAME 3', 'SIGNER NAME 4', 'INSPECTION PERIOD OVERRIDE'];
// How a date box shows its date
export const DATE_FORMATS = ['month', 'day', 'year2', 'year4', 'full'];
const YES_NO = ['True', 'False'];
export const CONDITIONS = {
  'LOAN TYPE': ['Cash', 'Conventional', 'FHA', 'VA', 'Hard Money', 'Jumbo', 'Non-Conforming'],
  'EARNEST MONEY FORM': ['Personal Check', 'Wire Transfer', 'Other'],
  'INCLUDE SELLER': YES_NO, 'WATER WELL': YES_NO, 'WATER WELL PAID BY': ['Buyer', 'Seller'], 'SOLAR': YES_NO, 'HOA': YES_NO, 'SELLER PAID COMMISSION': YES_NO, 'SELLER PAID COMMISSION TYPE': ['%', '$'], 'SHORT SALE': YES_NO, 'BUILT PRIOR TO 1978': YES_NO,
  'SEWER': ['Sewer', 'Septic', 'Alternate System'],
  'POSSESSION': ['Close Of Escrow', 'Other'],
  'REFRIGERATOR': YES_NO, 'WASHER': YES_NO, 'DRYER': YES_NO, 'SPA': YES_NO, 'OTHER 1': YES_NO, 'OTHER 2': YES_NO,
};
export const SIGNERS = ['BUYER 1', 'BUYER 2', 'BUYER 3', 'BUYER 4', 'YOU'];
export const SIGNING_KINDS = ['SIGNATURE', 'INITIALS', 'NAME', 'DATE', 'TEXT', 'CHECKBOX'];
const KINDS = ['FILL', 'CHECK'].concat(SIGNING_KINDS);
const LINED = ['FILL', 'TEXT'];
const CAN_BE_OPTIONAL = ['SIGNATURE', 'INITIALS', 'CHECKBOX'];
const MAX_BOXES = 1000;

const round = n => Math.round(n * 10000) / 10000;
const int = (v, min, max) => (Number.isInteger(v) && v >= min && v <= max ? v : null);

// A box's conditions, tidied (empty groups dropped). → [[{ s, not, o }]] or null when one is wrong
export function cleanWhen(raw) {
  if (raw === undefined || raw === null) return [];
  if (!Array.isArray(raw) || raw.length > 20) return null;
  const out = [];
  for (const group of raw) {
    if (!Array.isArray(group) || group.length > 20) return null;
    const rules = [];
    for (const r of group) {
      const options = r && CONDITIONS[r.s];
      if (!options || !options.includes(r.o)) return null;
      rules.push({ s: r.s, not: r.not === true, o: r.o });
    }
    if (rules.length) out.push(rules);
  }
  return out;
}

// Whether a box's conditions hold for these answers ({ 'LOAN TYPE': 'FHA', ... }); a rule on a blank answer is false
export function applies(when, answers) {
  if (!when || !when.length) return true;
  return when.some(group => group.every(r => {
    const answer = answers[r.s];
    if (answer === undefined || answer === '') return false;
    return (answer === r.o) !== r.not;
  }));
}

// A template's boxes, checked and tidied (pageCount: its PDF's pages; others: the other templates' IDs, for deps).
// → the boxes, or null when anything is wrong
export function cleanBoxes(raw, pageCount, others = []) {
  if (!Array.isArray(raw) || raw.length > MAX_BOXES) return null;
  const out = [];
  const keys = new Set();
  for (const b of raw) {
    if (!b || !KINDS.includes(b.kind)) return null;
    const key = int(b.key, 1, 1e9);
    const page = int(b.page, 1, pageCount);
    const [x, y, w, h] = [b.x, b.y, b.w, b.h].map(Number);
    if (key === null || keys.has(key) || page === null || ![x, y, w, h].every(isFinite)) return null;
    if (x < 0 || y < 0 || w <= 0 || h <= 0 || x + w > 100.5 || y + h > 100.5) return null;
    keys.add(key);
    const box = { key, kind: b.kind, page, x: round(x), y: round(y), w: round(w), h: round(h) };
    if (LINED.includes(b.kind)) {
      box.group = int(b.group, 1, 1e9);
      box.line = int(b.line, 1, 30);
      if (box.group === null || box.line === null) return null;
    }
    // (a signer's text box: every line belongs to the same signer)
    if (SIGNING_KINDS.includes(b.kind)) {
      if (!SIGNERS.includes(b.signer)) return null;
      box.signer = b.signer;
    }
    const head = !LINED.includes(b.kind) || box.line === 1;
    if (head) {
      if (b.kind === 'FILL') {
        const kind = FILL_VALUES[b.value];
        if (!kind) return null;
        box.value = b.value;
        if (kind === 'money') box.dollar = b.dollar === true;
        if (kind === 'percent') box.percent = b.percent === true;
        if (kind === 'date') {
          if (!DATE_FORMATS.includes(b.date)) return null;
          box.date = b.date;
        }
      }
      if (CAN_BE_OPTIONAL.includes(b.kind)) box.required = b.required !== false;
      const when = cleanWhen(b.when);
      if (when === null) return null;
      box.when = when;
      if (b.deps !== undefined && !(Array.isArray(b.deps) && b.deps.length === new Set(b.deps).size && b.deps.every(d => others.includes(d)))) return null;
      if (b.deps && b.deps.length) box.deps = b.deps.slice();
    }
    out.push(box);
  }
  // Each group of lines: one kind, one signer, numbered 1, 2, ... with line 1 the group's own key
  const groups = {};
  out.filter(b => LINED.includes(b.kind)).forEach(b => { (groups[b.group] = groups[b.group] || []).push(b); });
  for (const [group, lines] of Object.entries(groups)) {
    lines.sort((a, b) => a.line - b.line);
    if (lines[0].key !== Number(group) || lines.some((l, i) => l.line !== i + 1 || l.kind !== lines[0].kind || l.signer !== lines[0].signer)) return null;
  }
  return out;
}

// A box and its lines (just itself when it has none), in order
export const linesOf = (boxes, head) => (LINED.includes(head.kind)
  ? boxes.filter(b => b.kind === head.kind && b.group === head.group).sort((a, b) => a.line - b.line) : [head]);

// The heads: each box with its settings (the first line of each lined box)
export const headsOf = boxes => boxes.filter(b => !LINED.includes(b.kind) || b.line === 1);

// The names of the values that differ between two snapshots ({ NAME: text }), sorted
export function changedValues(before, now) {
  const names = new Set(Object.keys(before || {}).concat(Object.keys(now || {})));
  return [...names].filter(n => String((before || {})[n] ?? '') !== String((now || {})[n] ?? '')).sort();
}

// What the page calls each value and condition (the missing and changed lists)
const LABELS = {
  'ZIP': 'Zip Code', 'APN': 'APN', 'SELLER CREDIT': 'Seller Credit To Buyer %', 'EARNEST MONEY OTHER': 'Earnest Money Other Details',
  'SPA': 'Above Ground Spa', 'OTHER 1': 'Other Item 1', 'OTHER 2': 'Other Item 2', 'HOA': 'HOA',
  'BROKERAGE MLS CODE': 'Brokerage MLS Code', 'AGENT MLS CODE': 'Agent MLS Code', 'AGENT EMAIL': 'Agent Email',
  'SIGNER NAME 1': 'Signer Name 1 (Buyer)', 'SIGNER NAME 2': 'Signer Name 2 (Buyer)', 'SIGNER NAME 3': 'Signer Name 3 (Buyer)', 'SIGNER NAME 4': 'Signer Name 4 (Buyer)',
};
export const labelOf = key => LABELS[key] || key.toLowerCase().replace(/\b\w/g, c => c.toUpperCase());

// The page's numbers and settings, as the Offer Settings card sends them, checked:
//   values   { FILL_VALUES key: text, a number (money, percent: the percent itself, 3 for 3%) or 'YYYY-MM-DD' (date) }
//   answers  { CONDITIONS key: one of its options }
// A blank (or missing) one is left out. → { values, answers }, or null when one is wrong
export function cleanSnapshot(raw) {
  const values = {}, answers = {};
  for (const [k, v] of Object.entries((raw && raw.values) || {})) {
    const kind = FILL_VALUES[k];
    if (!kind) return null;
    if (v === null || v === undefined || v === '') continue;
    if (kind === 'money' || kind === 'percent') {
      if (typeof v !== 'number' || !isFinite(v) || Math.abs(v) > 1e9) return null;
      values[k] = Math.round(v * 10000) / 10000;
    } else if (kind === 'date') {
      if (!/^\d{4}-\d{2}-\d{2}$/.test(v) || isNaN(new Date(v + 'T12:00:00Z'))) return null;
      values[k] = v;
    } else {
      if (typeof v !== 'string' || v.length > 5000) return null;
      if (v.trim()) values[k] = v.trim();
    }
  }
  for (const [k, v] of Object.entries((raw && raw.answers) || {})) {
    if (!CONDITIONS[k]) return null;
    if (v === null || v === undefined || v === '') continue;
    if (!CONDITIONS[k].includes(v)) return null;
    answers[k] = v;
  }
  return { values, answers };
}

const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
// A value as a FILL box pastes it: money with commas (cents only when it has them; $ when the box says so), a percent as
// entered (% when the box says so), a date as "January", "15", "26", "2026" or "01/15/2026"
export function formatValue(box, v) {
  const kind = FILL_VALUES[box.value];
  if (kind === 'money') {
    const cents = Math.round(Math.abs(v) * 100) % 100 !== 0;
    const text = Math.abs(v).toLocaleString('en-US', { minimumFractionDigits: cents ? 2 : 0, maximumFractionDigits: 2 });
    return (v < 0 ? '-' : '') + (box.dollar ? '$' : '') + text;
  }
  if (kind === 'percent') return String(v) + (box.percent ? '%' : '');
  if (kind === 'date') {
    const [y, m, d] = v.split('-').map(Number);
    const two = n => String(n).padStart(2, '0');
    return { month: MONTHS[m - 1], day: String(d), year2: String(y).slice(-2), year4: String(y), full: two(m) + '/' + two(d) + '/' + y }[box.date] || '';
  }
  return v;
}

const rectOf = b => ({ page: b.page, x: b.x, y: b.y, w: b.w, h: b.h });

// Everything a template uses from a snapshot: every FILL box's value and every condition any box checks. Signing compares
// these with the ones the contract was generated from.
export function usedSnapshot(boxes, snap) {
  const out = { values: {}, answers: {} };
  headsOf(boxes).forEach(b => {
    if (b.kind === 'FILL' && b.value in snap.values) out.values[b.value] = snap.values[b.value];
    (b.when || []).flat().forEach(r => { if (r.s in snap.answers) out.answers[r.s] = snap.answers[r.s]; });
  });
  return out;
}

// The labels of what a template needs that a snapshot doesn't have: each value a FILL box that applies pastes, and each
// condition any box checks. Sorted, each once.
export function missingFor(boxes, snap) {
  const missing = new Set();
  headsOf(boxes).forEach(b => {
    (b.when || []).flat().forEach(r => { if (!(r.s in snap.answers)) missing.add(labelOf(r.s)); });
    if (b.kind === 'FILL' && applies(b.when, snap.answers) && !(b.value in snap.values) && !MAY_BE_EMPTY.includes(b.value)) missing.add(labelOf(b.value));
  });
  // (pasting Seller Names needs Include Seller picked: Yes or No)
  if (pastesSeller(boxes, snap.answers) && !('INCLUDE SELLER' in snap.answers)) missing.add(labelOf('INCLUDE SELLER'));
  return [...missing].sort();
}
// A box that applies pastes Seller Names (with Include Seller No, Generate stops: the template needs an Include Seller condition)
export const pastesSeller = (boxes, answers) => headsOf(boxes).some(b => b.kind === 'FILL' && b.value === 'SELLER NAMES' && applies(b.when, answers));

// What MarthSign pastes in for a snapshot (with nothing missing): [{ kind: 'text', text, lines }, { kind: 'check', lines }],
// lines being the box's rectangles ({ page, x, y, w, h })
export function stampFills(boxes, snap) {
  // (an empty value pastes nothing)
  return headsOf(boxes).filter(b => (b.kind === 'CHECK' || (b.kind === 'FILL' && b.value in snap.values)) && applies(b.when, snap.answers)).map(b => (b.kind === 'CHECK'
    ? { kind: 'check', lines: [rectOf(b)] }
    : { kind: 'text', text: formatValue(b, snap.values[b.value]), lines: linesOf(boxes, b).map(rectOf) }));
}

// The signing fields that apply, for the send: [{ signer, type, page, x, y, w, h, required?, chars?, lineGroup?, lineIndex? }]
// pageWidths: each page's width in points (a text line holds as many characters as its width fits, as on the send page)
export function signingFields(boxes, answers, pageWidths) {
  const out = [];
  headsOf(boxes).filter(b => SIGNING_KINDS.includes(b.kind) && applies(b.when, answers)).forEach(b => {
    linesOf(boxes, b).forEach(l => {
      const f = { signer: b.signer, type: b.kind, doc: 0, ...rectOf(l) };
      if (CAN_BE_OPTIONAL.includes(b.kind)) f.required = b.required;
      if (b.kind === 'TEXT') Object.assign(f, { chars: Math.max(1, Math.floor((l.w / 100 * pageWidths[l.page - 1] - 12) / 4.8)), lineGroup: 'g' + b.group, lineIndex: l.line });
      out.push(f);
    });
  });
  return out;
}

// The contracts made together (Generate): the purchase contract (start), then every template a box that applies brings
// in, and what those bring in, each once. boxesById: { templateId: its boxes }. → template IDs, the purchase contract first
export function contractSet(boxesById, start, answers) {
  const set = [start];
  for (let i = 0; i < set.length; i++) {
    headsOf(boxesById[set[i]] || []).forEach(b => {
      if (b.deps && applies(b.when, answers)) b.deps.forEach(d => { if (boxesById[d] && !set.includes(d)) set.push(d); });
    });
  }
  return set;
}

// The values and conditions a template's boxes use (each once)
export const usesOf = boxes => new Set(headsOf(boxes).flatMap(b => (b.value ? [b.value] : []).concat((b.when || []).flat().map(r => r.s))));

// The Buyer Breakdown's Offer Package settings (by their column) and the template values and conditions each supplies:
// a setting shows when a contract in the set uses one of them
const ITEMS = ['REFRIGERATOR', 'WASHER', 'DRYER', 'SPA', 'OTHER 1', 'OTHER 2'];
export const OFFER_SETTINGS = {
  'INCLUDE SELLER': ['SELLER NAMES', 'INCLUDE SELLER'], 'SELLER NAMES': ['SELLER NAMES'], 'OFFER SELLER TYPE': ['SELLER NAMES'],
  'EARNEST MONEY FORM': ['EARNEST MONEY FORM', 'EARNEST MONEY OTHER'], 'POSSESSION': ['POSSESSION', 'POSSESSION DATE'],
  'ADDITIONAL PROPERTY': ITEMS, 'SOLAR': ['SOLAR'],
  'TITLE OFFICE': ['TITLE COMPANY', 'TITLE COMPANY STREET', 'TITLE COMPANY CITY', 'TITLE COMPANY STATE', 'TITLE COMPANY ZIP', 'TITLE COMPANY PHONE', 'TITLE COMPANY EMAIL'],
  'INSPECTION PERIOD': ['INSPECTION PERIOD OVERRIDE'],
};
