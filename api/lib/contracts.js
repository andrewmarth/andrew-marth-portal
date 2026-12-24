// Contract templates (the Contract Templates page) and the contracts generated from them (the pages' Contracts cards). A
// template is a PDF in Drive and a set of boxes for each page side (SIDES), placed on its pages like the send page's fields:
//
//   { key, kind, page, x, y, w, h, ... }   positions are percentages of the page (x / y from the top-left corner)
//
// kind FILL: a value pasted in when the contract is generated (value: one of FILL_VALUES; money: dollar, percent:
//   percent, true to show the sign; date: date, one of DATE_FORMATS)
// kind CHECK: an "X" pasted in when the box applies
// kind SIGNATURE, INITIALS, NAME, DATE, TEXT, CHECKBOX: signing fields for a signer (BUYER 1-4 or SELLER 1-4: the
//   version's people in order; YOU: the admin who sends it), placed when it's sent (required: signatures, initials and
//   checkboxes the signer must fill, as on the send page)
//
// FILL and TEXT boxes can have several lines, up to 100 (the text runs from one to the next): each line is a box of its own with
// the same group (the first line's key) and its line number (1, 2, ...). Only the first line has the box's settings, except
// align: each line's own (left or right; left out: centered), how its text sits in it.
//
// deps: the IDs of other templates this box brings in when it applies (Dependent On): generated with the purchase
// contract and signed in its envelope; a brought-in template's own boxes can bring in more. Left out when none.
//
// Additional Terms: the version's terms not yet in an Executed contract, numbered "1) ... 2) ..." (each new contract starts
// at 1). Addendum Number: only on Addendum templates (the API works it out).
//
// The box sets (BOX_SIDES), each a template Layout: Seller, Buyer, Seller (Received from buyer) and Buyer (Received from
// seller). A Flip's purchase uses the Buyer ones and a Flip's sale the Seller ones. Generate uses the plain set; a document
// uploaded (received from the other side) uses the Received set (received), the same values, conditions and signers.
//
// Change terms: after a contract is Executed, a value or condition it used that's different now goes first in the next
// contract's Additional Terms, in Andrew's words for that value (Contract Templates page, Change Terms): see changeTerms.
//
// when: the box applies if any group is true; a group is true when all its rules are: [[{ s, not, o }]] (s: one of
// CONDITIONS, o: one of its options; not: "is not"). No groups: always.

// The HOA's on Seller sides, for each association (HOA PRIMARY ..., HOA MASTER ...): its fees, dues (each payment, as
// entered, and how often: Monthly...), prepaid dues (always dollars: months of dues worked out), its name and phone, and its
// management company's. With no HOA (the master: no master association) they're blank and not missing.
const HOA_VALUE_NAMES = [['TRANSFER FEE', 'money'], ['CAP FEE', 'money'], ['DISCLOSURE FEE', 'money'], ['OTHER FEES', 'money'], ['DUES', 'money'],
  ['DUES PAID', 'text'], ['PREPAID DUES', 'money'], ['NAME', 'text'], ['PHONE NUMBER', 'text'], ['MANAGEMENT COMPANY NAME', 'text'], ['MANAGEMENT COMPANY PHONE', 'text']];
const HOA_VALUES = ['PRIMARY', 'MASTER'].flatMap(a => HOA_VALUE_NAMES.map(([n]) => 'HOA ' + a + ' ' + n));
// Their conditions: True when an amount is above $0, or a name or phone is there; and whether it has a management company.
// Each follows HOA (the master's: HOA Master Association; a management company's name and phone: its Management Company).
const HOA_AMOUNT_NAMES = ['TRANSFER FEE', 'CAP FEE', 'DISCLOSURE FEE', 'OTHER FEES', 'DUES', 'PREPAID DUES'];
const HOA_PRESENT_NAMES = ['NAME', 'PHONE NUMBER', 'MANAGEMENT COMPANY NAME', 'MANAGEMENT COMPANY PHONE'];
const HOA_DETAIL_CONDITIONS = ['PRIMARY', 'MASTER'].flatMap(a => HOA_AMOUNT_NAMES.map(n => 'HOA ' + a + ' ' + n + ' ABOVE 0')
  .concat(HOA_PRESENT_NAMES.map(n => 'HOA ' + a + ' ' + n + ' PRESENT'), 'HOA ' + a + ' MANAGEMENT COMPANY'));
export const FILL_VALUES = {
  // FULL ADDRESS: "123 E Main St #5, Mesa, AZ 85201" (the unit is part of the street address)
  'FULL ADDRESS': 'text', 'STREET ADDRESS': 'text', 'CITY': 'text', 'ZIP': 'text', 'COUNTY': 'text', 'APN': 'text', 'LEGAL DESCRIPTION': 'text',
  'BUYER NAMES': 'text', 'SIGNER NAME 1': 'text', 'SIGNER NAME 2': 'text', 'SIGNER NAME 3': 'text', 'SIGNER NAME 4': 'text',
  'SELLER NAMES': 'text',
  // (Seller sides: each seller who signs, "Name, Title" with their title in the LLC or trust)
  'SELLER SIGNER NAME 1': 'text', 'SELLER SIGNER NAME 2': 'text', 'SELLER SIGNER NAME 3': 'text', 'SELLER SIGNER NAME 4': 'text',
  // LOAN BREAKDOWN: a block of LOAN_ROWS rows, each an amount and its label (worked out from the values below: loanRows)
  'PURCHASE PRICE': 'money', 'LOAN BREAKDOWN': 'rows', 'LOAN AMOUNT': 'money', 'CONSTRUCTION HOLDBACK': 'money', 'INTEREST RESERVE': 'money',
  'DRAW FEE HOLDBACK': 'money', 'DOWN PAYMENT': 'money', 'EARNEST MONEY': 'money', 'DOWN PAYMENT ASSISTANCE': 'money',
  // (Second Loan or Grant: only for the Loan Breakdown's label, so no box can paste it)
  'DOWN PAYMENT ASSISTANCE TYPE': 'text',
  'CLOSE OF ESCROW DATE': 'date', 'POSSESSION DATE': 'date',
  // GENERATE DATE: the day Generate runs, Arizona time (the API sets it; the page's is ignored)
  'GENERATE DATE': 'date',
  // (only the one the Seller Paid Commission Type picks; the other is blank)
  'SELLER PAID COMMISSION %': 'percent', 'SELLER PAID COMMISSION $': 'money', 'SELLER CREDIT': 'percent',
  'INSPECTION PERIOD OVERRIDE': 'text',
  'TITLE COMPANY': 'text', 'TITLE COMPANY STREET': 'text', 'TITLE COMPANY CITY': 'text',
  'TITLE COMPANY STATE': 'text', 'TITLE COMPANY ZIP': 'text', 'TITLE COMPANY PHONE': 'text', 'TITLE COMPANY EMAIL': 'text',
  'EARNEST MONEY OTHER': 'text',
  'REFRIGERATOR': 'text', 'WASHER': 'text', 'DRYER': 'text', 'SPA': 'text', 'OTHER 1': 'text', 'OTHER 2': 'text',
  // (the Listing Package: Seller and Flip Sale boxes. Listing Commission and the Addon: only the one their type picks)
  'LIST PRICE': 'money', 'FUTURE LISTING DATE': 'date', 'RETAINER AMOUNT': 'money',
  'LISTING COMMISSION %': 'percent', 'LISTING COMMISSION $': 'money',
  'UNREPRESENTED BUYER COMMISSION ADDON %': 'percent', 'UNREPRESENTED BUYER COMMISSION ADDON $': 'money',
  // (comma separated)
  'LEASED ITEMS OTHER': 'text', 'FIXTURES NOT INCLUDED': 'text',
  // (the Listing Package's Expiration Date: 3, 6, 9 or 12 months from the Generate day, at that month's end, or a date)
  'LISTING EXPIRATION DATE': 'date',
  // (every side; the API numbers the terms and works out the addendum number)
  'ADDITIONAL TERMS': 'text', 'ADDENDUM NUMBER': 'text',
  // (from the Brokerage & Commission settings and Andrew's profile, added by the API: see AGENT_VALUES)
  'BROKERAGE NAME': 'text', 'BROKERAGE MLS CODE': 'text', 'BROKERAGE STREET': 'text', 'BROKERAGE CITY': 'text',
  'BROKERAGE STATE': 'text', 'BROKERAGE ZIP': 'text', 'BROKERAGE LICENSE NUMBER': 'text',
  'AGENT NAME': 'text', 'AGENT MLS CODE': 'text', 'AGENT LICENSE NUMBER': 'text', 'AGENT PHONE': 'text', 'AGENT EMAIL': 'text',
  // (Seller sides: each association's, see HOA_VALUES)
  ...Object.fromEntries(['PRIMARY', 'MASTER'].flatMap(a => HOA_VALUE_NAMES.map(([n, type]) => ['HOA ' + a + ' ' + n, type]))),
};
// The Loan Breakdown's rows, and the values and condition they're worked out from (what a contract with one is compared by)
export const LOAN_ROWS = 6;
const LOAN_PARTS = ['LOAN AMOUNT', 'CONSTRUCTION HOLDBACK', 'INTEREST RESERVE', 'DRAW FEE HOLDBACK', 'DOWN PAYMENT ASSISTANCE', 'DOWN PAYMENT ASSISTANCE TYPE', 'DOWN PAYMENT'];
// Values no longer used (December 2026: the Loan Breakdown has the labels). A contract made before may have them saved, and
// a page still open from before sends them: both ignored.
const RETIRED = ['LOAN LABEL', 'CONSTRUCTION HOLDBACK LABEL', 'INTEREST RESERVE LABEL', 'DRAW FEE HOLDBACK LABEL', 'DOWN PAYMENT LABEL'];
// The values the API adds itself (the page doesn't send them)
export const AGENT_VALUES = Object.keys(FILL_VALUES).filter(k => /^(BROKERAGE|AGENT) /.test(k));
// Values that may be empty: a box with none pastes nothing and Generate doesn't list it (a $0 holdback,
// the signers past the first, the inspection period when it's the default)
export const MAY_BE_EMPTY = ['CONSTRUCTION HOLDBACK', 'INTEREST RESERVE', 'DRAW FEE HOLDBACK', 'SIGNER NAME 2', 'SIGNER NAME 3', 'SIGNER NAME 4', 'INSPECTION PERIOD OVERRIDE', 'ADDITIONAL TERMS',
  'SELLER SIGNER NAME 2', 'SELLER SIGNER NAME 3', 'SELLER SIGNER NAME 4'];
// How a date box shows its date (term: the Future Listing Date's "Listing will be entered into the MLS and published live
// on January 1, 2026", that value only)
export const DATE_FORMATS = ['month', 'day', 'year2', 'year4', 'full', 'term'];
const YES_NO = ['True', 'False'];
export const CONDITIONS = {
  'LOAN TYPE': ['Cash', 'Conventional', 'FHA', 'VA', 'Hard Money', 'Jumbo', 'Non-Conforming'],
  'EARNEST MONEY FORM': ['Personal Check', 'Wire Transfer', 'Other'],
  'INCLUDE SELLER': YES_NO, 'WATER WELL': YES_NO, 'WATER WELL PAID BY': ['Buyer', 'Seller'], 'SOLAR': YES_NO, 'HOA': YES_NO, 'SELLER PAID COMMISSION': YES_NO, 'SELLER PAID COMMISSION TYPE': ['%', '$'], 'SHORT SALE': YES_NO, 'BUILT PRIOR TO 1978': YES_NO,
  'SEWER': ['Sewer', 'Septic', 'Alternate System'],
  'POSSESSION': ['Close Of Escrow', 'Other'],
  'REFRIGERATOR': YES_NO, 'WASHER': YES_NO, 'DRYER': YES_NO, 'SPA': YES_NO, 'OTHER 1': YES_NO, 'OTHER 2': YES_NO,
  // (the Listing Package; Broker Represents Seller is always True)
  'LIVE DATE': ['Today', 'TBD', 'Future Date'], 'BROKER MAY REPRESENT BUYERS': YES_NO, 'BROKER REPRESENTS SELLER': YES_NO,
  'RETAINER': YES_NO, 'RETAINER CREDITED AGAINST COMMISSION': YES_NO, 'CONSENT TO COMMUNICATE COMPENSATION': YES_NO,
  'LISTING COMMISSION TYPE': ['%', '$'], 'UNREPRESENTED BUYER COMMISSION ADDON TYPE': ['%', '$'],
  'SOLAR LEASED OR OWNED': ['Leased', 'Owned'],
  'LEASED ALARM SYSTEM': YES_NO, 'LEASED PROPANE TANK': YES_NO, 'LEASED WATER SOFTENER': YES_NO, 'LEASED OTHER': YES_NO,
  'FIXTURES NOT INCLUDED': YES_NO, 'SIGNS ALLOWED': YES_NO, 'PHOTOS ALLOWED': YES_NO, 'LOCKBOX ALLOWED': YES_NO,
  'ALLOWED TO DISCLOSE OFFERS TO OTHERS': YES_NO, 'ALLOWED TO ACCEPT BACKUP OFFERS': YES_NO, 'ALLOWED TO WITHHOLD VERBAL OFFERS': YES_NO,
  // (True: the Unrepresented Buyer Commission Addon, % or $ as its type says, is above 0)
  'UNREPRESENTED BUYER COMMISSION ADDON': YES_NO,
  // (every side; the API sets it: True when the contract pastes at least one Additional Term)
  'ADDITIONAL TERMS': YES_NO,
  // (every side, with HOA: who pays each kind of HOA fee, for both associations, and whether there's a master association)
  'WHO PAYS TRANSFER FEES': ['Buyer', 'Seller'], 'WHO PAYS CAP FEES': ['Buyer', 'Seller'], 'WHO PAYS OTHER FEES': ['Buyer', 'Seller'], 'HOA MASTER ASSOCIATION': YES_NO,
  // (Buyer sides, with HOA: the seller's HOA Addendum has come in, so Generate uses that copy, with the Buyer (Received from
  // seller) boxes, in place of the blank one)
  'RECEIVED HOA ADDENDUM': YES_NO,
  // (Seller sides: see HOA_DETAIL_CONDITIONS)
  ...Object.fromEntries(HOA_DETAIL_CONDITIONS.map(k => [k, YES_NO])),
};
// (the HOA's, on every side)
const HOA_CONDITIONS = ['HOA', 'WHO PAYS TRANSFER FEES', 'WHO PAYS CAP FEES', 'WHO PAYS OTHER FEES', 'HOA MASTER ASSOCIATION'];
// Follow-up conditions answered only after a Yes (True) to their own: with any other answer they aren't sent, a rule on one
// is false, and Generate doesn't list it as missing
export const FOLLOW_UPS = { 'SOLAR LEASED OR OWNED': 'SOLAR', 'RETAINER CREDITED AGAINST COMMISSION': 'RETAINER', 'RECEIVED HOA ADDENDUM': 'HOA',
  ...Object.fromEntries(HOA_CONDITIONS.slice(1).map(k => [k, 'HOA'])),
  ...Object.fromEntries(HOA_DETAIL_CONDITIONS.map(k => [k, / MANAGEMENT COMPANY (NAME|PHONE) PRESENT$/.test(k) ? k.replace(/ (NAME|PHONE) PRESENT$/, '') : / MASTER /.test(k) ? 'HOA MASTER ASSOCIATION' : 'HOA'])) };
const BUYER_SIGNERS = ['BUYER 1', 'BUYER 2', 'BUYER 3', 'BUYER 4', 'YOU'];
const SELLER_SIGNERS = ['SELLER 1', 'SELLER 2', 'SELLER 3', 'SELLER 4', 'YOU'];
export const SIGNERS = [...new Set(BUYER_SIGNERS.concat(SELLER_SIGNERS))];
const ITEMS = ['REFRIGERATOR', 'WASHER', 'DRYER', 'SPA', 'OTHER 1', 'OTHER 2'];
const LISTING_VALUES = ['LIST PRICE', 'FUTURE LISTING DATE', 'RETAINER AMOUNT', 'LISTING COMMISSION %', 'LISTING COMMISSION $',
  'UNREPRESENTED BUYER COMMISSION ADDON %', 'UNREPRESENTED BUYER COMMISSION ADDON $', 'LEASED ITEMS OTHER', 'FIXTURES NOT INCLUDED', 'LISTING EXPIRATION DATE',
  'SELLER SIGNER NAME 1', 'SELLER SIGNER NAME 2', 'SELLER SIGNER NAME 3', 'SELLER SIGNER NAME 4'].concat(HOA_VALUES);
const LISTING_CONDITIONS = ['LIVE DATE', 'BROKER MAY REPRESENT BUYERS', 'BROKER REPRESENTS SELLER', 'RETAINER', 'RETAINER CREDITED AGAINST COMMISSION',
  'CONSENT TO COMMUNICATE COMPENSATION', 'LISTING COMMISSION TYPE', 'UNREPRESENTED BUYER COMMISSION ADDON TYPE', 'SOLAR', 'SOLAR LEASED OR OWNED',
  'LEASED ALARM SYSTEM', 'LEASED PROPANE TANK', 'LEASED WATER SOFTENER', 'LEASED OTHER', 'FIXTURES NOT INCLUDED',
  'SIGNS ALLOWED', 'PHOTOS ALLOWED', 'LOCKBOX ALLOWED', 'ALLOWED TO DISCLOSE OFFERS TO OTHERS', 'ALLOWED TO ACCEPT BACKUP OFFERS',
  'ALLOWED TO WITHHOLD VERBAL OFFERS', 'UNREPRESENTED BUYER COMMISSION ADDON', 'ADDITIONAL TERMS'].concat(ITEMS, HOA_CONDITIONS, HOA_DETAIL_CONDITIONS);
// What a purchase's boxes can paste and check (everything before the Listing Package), and a listing's
const BUYER_VALUES = Object.keys(FILL_VALUES).filter(k => !LISTING_VALUES.includes(k) && k !== 'DOWN PAYMENT ASSISTANCE TYPE');
const BUYER_CONDITIONS = Object.keys(CONDITIONS).filter(k => !LISTING_CONDITIONS.includes(k) || ['SOLAR', 'ADDITIONAL TERMS'].includes(k) || ITEMS.includes(k) || HOA_CONDITIONS.includes(k));
const SELLER_VALUES = ['FULL ADDRESS', 'STREET ADDRESS', 'CITY', 'ZIP', 'COUNTY', 'APN', 'LEGAL DESCRIPTION', 'SELLER NAMES', 'GENERATE DATE', 'ADDITIONAL TERMS', 'ADDENDUM NUMBER']
  .concat(ITEMS, LISTING_VALUES, Object.keys(FILL_VALUES).filter(k => /^(BROKERAGE|AGENT) /.test(k)));
// The page sides: the box set each uses (column; a Flip's follow the Buyer and Seller sets), the template it starts from
// (its switch: Purchase Contract or Listing Agreement), its signers and what its boxes can paste and check. terms: whose
// change terms it uses; received: its Received set.
const purchaseSide = { label: 'Buyer', column: 'BOXES', terms: 'buyer', main: 'PURCHASE CONTRACT', signers: BUYER_SIGNERS, values: BUYER_VALUES, conditions: BUYER_CONDITIONS, received: 'buyerReceived' };
const listingSide = { label: 'Seller', column: 'SELLER BOXES', terms: 'seller', main: 'LISTING AGREEMENT', signers: SELLER_SIGNERS, values: SELLER_VALUES, conditions: LISTING_CONDITIONS, received: 'sellerReceived' };
// (sellerOffer / flipSaleOffer: a Seller Net version's, or a Flip version's sale's, Offer Received documents: the Seller
// boxes and words, with no main contract)
export const SIDES = { buyer: purchaseSide, seller: listingSide, flipPurchase: purchaseSide, flipSale: listingSide, sellerOffer: listingSide, flipSaleOffer: listingSide };
export const OFFER_SIDES = ['sellerOffer', 'flipSaleOffer'];
// (a Received set can have Versions: the other side may sign any of the lines, so ours go on the others. versions: the
// column with their names and boxes)
SIDES.sellerReceived = { ...listingSide, label: 'Seller (Received from buyer)', column: 'SELLER RECEIVED BOXES', versions: 'SELLER RECEIVED VERSIONS' };
SIDES.buyerReceived = { ...purchaseSide, label: 'Buyer (Received from seller)', column: 'BUYER RECEIVED BOXES', versions: 'BUYER RECEIVED VERSIONS' };
// The box sets a template can have (its Layouts, the Contract Templates page's Boxes For buttons), and the change terms' sides
export const BOX_SIDES = ['seller', 'buyer', 'sellerReceived', 'buyerReceived'];
export const TERM_SIDES = ['buyer', 'seller'];
export const SIGNING_KINDS = ['SIGNATURE', 'INITIALS', 'NAME', 'DATE', 'TEXT', 'CHECKBOX'];
const KINDS = ['FILL', 'CHECK'].concat(SIGNING_KINDS);
const LINED = ['FILL', 'TEXT'];
const ALIGNS = ['left', 'center', 'right'];
const CAN_BE_OPTIONAL = ['SIGNATURE', 'INITIALS', 'CHECKBOX'];
const MAX_BOXES = 1000;

const round = n => Math.round(n * 10000) / 10000;
const int = (v, min, max) => (Number.isInteger(v) && v >= min && v <= max ? v : null);

// A box's conditions, tidied (empty groups dropped; only the side's conditions). → [[{ s, not, o }]] or null when one is wrong
export function cleanWhen(raw, side = SIDES.buyer) {
  if (raw === undefined || raw === null) return [];
  if (!Array.isArray(raw) || raw.length > 20) return null;
  const out = [];
  for (const group of raw) {
    if (!Array.isArray(group) || group.length > 20) return null;
    const rules = [];
    for (const r of group) {
      const options = r && side.conditions.includes(r.s) && CONDITIONS[r.s];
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

// A template's boxes for one side (SIDES), checked and tidied (pageCount: its PDF's pages; others: the other templates' IDs,
// for deps; addendum: it's an Addendum template, the only kind that can paste Addendum Number). → the boxes, or null when
// anything is wrong
export function cleanBoxes(raw, pageCount, others = [], side = SIDES.buyer, addendum = false) {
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
      box.line = int(b.line, 1, 100);
      if (box.group === null || box.line === null || (b.align !== undefined && !ALIGNS.includes(b.align))) return null;
      if (b.align === 'left' || b.align === 'right') box.align = b.align;
    }
    // (a signer's text box: every line belongs to the same signer)
    if (SIGNING_KINDS.includes(b.kind)) {
      if (!side.signers.includes(b.signer)) return null;
      box.signer = b.signer;
    }
    const head = !LINED.includes(b.kind) || box.line === 1;
    if (head) {
      if (b.kind === 'FILL') {
        const kind = side.values.includes(b.value) && FILL_VALUES[b.value];
        if (!kind || (b.value === 'ADDENDUM NUMBER' && !addendum)) return null;
        box.value = b.value;
        if (kind === 'money') box.dollar = b.dollar === true;
        if (kind === 'percent') box.percent = b.percent === true;
        if (kind === 'date') {
          if (!DATE_FORMATS.includes(b.date) || (b.date === 'term' && b.value !== 'FUTURE LISTING DATE')) return null;
          box.date = b.date;
        }
      }
      if (CAN_BE_OPTIONAL.includes(b.kind)) box.required = b.required !== false;
      const when = cleanWhen(b.when, side);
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
    // (a Loan Breakdown: exactly its rows, each an amount line then its label line; each amount has its own Show $, since a
    // form can have $ printed on some of its lines)
    if (lines[0].value === 'LOAN BREAKDOWN') {
      if (lines.length !== LOAN_ROWS * 2) return null;
      lines.filter(l => l.line % 2).forEach(l => { l.dollar = raw.find(b => b.key === l.key).dollar === true; });
    }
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
  'RECEIVED HOA ADDENDUM': 'Received HOA Addendum',
  'ZIP': 'Zip Code', 'APN': 'APN', 'SELLER CREDIT': 'Seller Credit To Buyer %', 'EARNEST MONEY OTHER': 'Earnest Money Other Details',
  'SPA': 'Above Ground Spa', 'OTHER 1': 'Other Item 1', 'OTHER 2': 'Other Item 2', 'HOA': 'HOA',
  'BROKERAGE MLS CODE': 'Brokerage MLS Code', 'AGENT MLS CODE': 'Agent MLS Code', 'AGENT EMAIL': 'Agent Email',
  'SIGNER NAME 1': 'Signer Name 1 (Buyer)', 'SIGNER NAME 2': 'Signer Name 2 (Buyer)', 'SIGNER NAME 3': 'Signer Name 3 (Buyer)', 'SIGNER NAME 4': 'Signer Name 4 (Buyer)',
  'UNREPRESENTED BUYER COMMISSION ADDON': 'Unrepresented Buyer Commission Addon Above 0',
};
export const labelOf = key => LABELS[key] || key.toLowerCase().replace(/\b\w/g, c => c.toUpperCase()).replace(/^Hoa\b/, 'HOA');

// The page's numbers and settings, as the Offer Settings card sends them, checked:
//   values   { FILL_VALUES key: text, a number (money, percent: the percent itself, 3 for 3%) or 'YYYY-MM-DD' (date) }
//   answers  { CONDITIONS key: one of its options }
// A blank (or missing) one is left out. → { values, answers }, or null when one is wrong
export function cleanSnapshot(raw) {
  const values = {}, answers = {};
  for (const [k, v] of Object.entries((raw && raw.values) || {})) {
    if (RETIRED.includes(k)) continue;
    const kind = FILL_VALUES[k];
    if (!kind) return null;
    // (Additional Terms: a list, the automatic terms first; pendingTerms numbers the ones not yet executed)
    if (k === 'ADDITIONAL TERMS') {
      if (!Array.isArray(v) || v.length > 30 || v.some(t => typeof t !== 'string' || t.length > 500)) return null;
      const list = v.map(t => t.trim()).filter(Boolean);
      if (list.length) values[k] = list;
      continue;
    }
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
// A day ('YYYY-MM-DD') as "January 15, 2026"
const plainDay = v => { const [y, m, d] = v.split('-').map(Number); return MONTHS[m - 1] + ' ' + d + ', ' + y; };
// The Future Date term (and the Full Term date format): "Listing will be entered into the MLS and published live on January
// 15, 2027"
export const futureTerm = day => 'Listing will be entered into the MLS and published live on ' + plainDay(day);
// Additional Terms as a contract pastes them: "1) First 2) Second"
export const numberTerms = terms => terms.map((t, i) => (i + 1) + ') ' + t).join(' ');
// A snapshot's Additional Terms: the change terms first, then its own without the ones already in an Executed contract
// (used), numbered in its place (none: left out), and the Additional Terms condition (True when there are any). → the
// terms, as a list
export function pendingTerms(snap, used, changes = []) {
  const list = changes.concat((snap.values['ADDITIONAL TERMS'] || []).filter(t => !used.includes(t)));
  if (list.length) snap.values['ADDITIONAL TERMS'] = numberTerms(list); else delete snap.values['ADDITIONAL TERMS'];
  snap.answers['ADDITIONAL TERMS'] = list.length ? 'True' : 'False';
  return list;
}

// Change terms. What isn't the page's to change (so never a change): the day it's generated, the addendum number, the
// terms themselves, and the brokerage and agent values
// (the Loan Breakdown: its amounts and Loan Type are what change)
export const NOT_CHANGES = ['GENERATE DATE', 'ADDENDUM NUMBER', 'ADDITIONAL TERMS', 'LOAN BREAKDOWN', 'DOWN PAYMENT ASSISTANCE TYPE'].concat(RETIRED, AGENT_VALUES);
// The change terms a side's words can be written for: each value it can paste ('KEY') and each option of each condition
// it can check ('KEY=Option'). → [{ key, label }]
export function changeKeys(side) {
  const s = SIDES[side];
  return s.values.filter(k => !NOT_CHANGES.includes(k)).map(k => ({ key: k, label: labelOf(k), value: true }))
    .concat(s.conditions.filter(k => !NOT_CHANGES.includes(k)).flatMap(k => CONDITIONS[k].map(o => ({ key: k + '=' + o, label: labelOf(k) + ': ' + o }))));
}
// A side's words, checked: { key: text } (a value's must say where the new value goes, [New Value]; blank ones dropped).
// → the words, or null when one is wrong
export const NEW_VALUE = '[New Value]';
export function cleanChangeWords(raw, side) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const keys = new Map(changeKeys(side).map(k => [k.key, k]));
  const out = {};
  for (const [k, v] of Object.entries(raw)) {
    if (!keys.has(k) || typeof v !== 'string' || v.length > 500) return null;
    const text = v.replace(/\s+/g, ' ').trim();
    if (!text) continue;
    if (keys.get(k).value && !text.includes(NEW_VALUE)) return null;
    out[k] = text;
  }
  return out;
}
// A side's General Addenda for its change terms, checked: { key: [template IDs] } (ids: the General Addendum templates;
// an empty list drops the key). → the addenda, or null when one is wrong
export function cleanChangeAddenda(raw, side, ids) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const keys = new Set(changeKeys(side).map(k => k.key));
  const out = {};
  for (const [k, v] of Object.entries(raw)) {
    if (!keys.has(k) || !Array.isArray(v) || v.length > 10 || v.some(id => !ids.includes(id)) || new Set(v).size !== v.length) return null;
    if (v.length) out[k] = v.slice();
  }
  return out;
}
// A value as a change term shows it: money "$440,000", a percent "2.5%", a day "January 15, 2027"; nothing: "None"
function changeText(k, v) {
  if (v === undefined || v === '') return 'None';
  const kind = FILL_VALUES[k];
  if (kind === 'money') return formatValue({ value: k, dollar: true }, v);
  if (kind === 'percent') return formatValue({ value: k, percent: true }, v);
  if (kind === 'date') return plainDay(v);
  return String(v);
}
// The change terms between what Executed contracts said (base: { values, answers }) and the page now (now), in one side's
// words, the keys in order first (the order they were changed). A follow-up (Solar Leased Or Owned) after its own is no
// longer Yes isn't a change. gas: { key: [template IDs] }, the General Addenda a change term uses before its words (the
// same keys as words); used: the ones already Executed here (each is made once). A change with a General Addendum not used
// yet waits for it instead of being a term. → { terms, changes: { values, answers } (the new ones the terms carry),
// missing: labels with no words (waiting ones too: the words are always needed), waiting: [{ k, kind, v, label, templates }]
// (templates: the unused General Addenda it waits for) }
export function changeTerms(base, now, words, order = [], gas = {}, used = []) {
  const found = [];
  for (const [k, v] of Object.entries(base.values || {})) {
    if (NOT_CHANGES.includes(k) || String(now.values[k] ?? '') === String(v ?? '')) continue;
    found.push({ k, kind: 'values', v: now.values[k] ?? '', word: words[k], ga: gas[k], label: labelOf(k) });
  }
  for (const [k, v] of Object.entries(base.answers || {})) {
    if (NOT_CHANGES.includes(k) || (now.answers[k] ?? '') === v) continue;
    if (FOLLOW_UPS[k] && now.answers[FOLLOW_UPS[k]] !== 'True') continue;
    const o = now.answers[k] ?? '';
    found.push({ k, kind: 'answers', v: o, word: words[k + '=' + o], ga: gas[k + '=' + o], label: labelOf(k) + ': ' + (o || 'None') });
  }
  const at = k => { const i = order.indexOf(k); return i < 0 ? order.length : i; };
  found.sort((a, b) => at(a.k) - at(b.k));
  found.forEach(f => { f.templates = (Array.isArray(f.ga) ? f.ga : []).filter(id => !used.includes(id)); });
  const now_ = found.filter(f => !f.templates.length);
  const changes = { values: {}, answers: {} };
  now_.forEach(f => { changes[f.kind][f.k] = f.v; });
  return {
    terms: now_.filter(f => f.word).map(f => (f.kind === 'values' ? f.word.split(NEW_VALUE).join(changeText(f.k, f.v)) : f.word)),
    changes, missing: found.filter(f => !f.word).map(f => f.label),
    waiting: found.filter(f => f.templates.length).map(({ k, kind, v, label, templates }) => ({ k, kind, v, label, templates })),
  };
}
// What a General Addendum made now carries (its record's CHANGES): the waiting changes (changeTerms' waiting) that wait
// for it, each with needs: the General Addenda it waits for (it's settled once every one of them is Executed with it).
// → { values, answers, needs: { 'values:KEY' or 'answers:KEY': [template IDs] } }, or null when none wait for it
export function addendumChanges(waiting, templateId) {
  const mine = waiting.filter(w => w.templates.includes(templateId));
  if (!mine.length) return null;
  const out = { values: {}, answers: {}, needs: {} };
  mine.forEach(w => { out[w.kind][w.k] = w.v; out.needs[w.kind + ':' + w.k] = w.templates.slice(); });
  return out;
}
// The last day of the month n months after a day ('YYYY-MM-DD'): 2026-12-12 and 3 → 2027-03-31
export function monthsEnd(day, n) {
  const [y, m] = day.split('-').map(Number);
  const end = new Date(Date.UTC(y, m - 1 + n + 1, 0));
  return end.toISOString().slice(0, 10);
}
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
    return { month: MONTHS[m - 1], day: String(d), year2: String(y).slice(-2), year4: String(y), full: two(m) + '/' + two(d) + '/' + y,
      term: futureTerm(v) }[box.date] || '';
  }
  return v;
}

// The Loan Breakdown's rows for a snapshot: [[amount, label]], only the ones the loan has, in this order. The Down Payment
// is always there ($0 too; below $0 it's a refund); a Cash purchase has only that.
export function loanRows(snap) {
  const n = k => Number(snap.values[k]) || 0;
  const cash = snap.answers['LOAN TYPE'] === 'Cash', down = n('DOWN PAYMENT');
  const rows = cash ? [] : [
    [n('LOAN AMOUNT'), snap.answers['LOAN TYPE'] + ' Loan'], [n('CONSTRUCTION HOLDBACK'), 'Construction Holdback'], [n('INTEREST RESERVE'), 'Interest Reserve'],
    [n('DRAW FEE HOLDBACK'), 'Draw Fee Holdback'], [n('DOWN PAYMENT ASSISTANCE'), snap.values['DOWN PAYMENT ASSISTANCE TYPE'] === 'Grant' ? 'Down Payment Assistance Grant' : 'Second Loan'],
  ].filter(([amount]) => amount > 0);
  return rows.concat([[down, down < 0 ? 'Refund To Buyer' : cash ? 'Cash At Closing' : 'Down Payment']]);
}

const rectOf = b => ({ page: b.page, x: b.x, y: b.y, w: b.w, h: b.h });
// (a text line's: with how its text sits in it)
const textRectOf = b => ({ ...rectOf(b), align: b.align || 'center' });

// Everything a template uses from a snapshot: every FILL box's value and every condition any box checks. Signing compares
// these with the ones the contract was generated from.
export function usedSnapshot(boxes, snap) {
  const out = { values: {}, answers: {} };
  // (one it uses that the snapshot doesn't have: blank, so a value it gets later is a change)
  headsOf(boxes).forEach(b => {
    const loan = b.value === 'LOAN BREAKDOWN';
    if (b.kind === 'FILL') (loan ? LOAN_PARTS : [b.value]).forEach(k => { out.values[k] = k in snap.values ? snap.values[k] : out.values[k] ?? ''; });
    if (loan) out.answers['LOAN TYPE'] = snap.answers['LOAN TYPE'] ?? '';
    (b.when || []).flat().forEach(r => { out.answers[r.s] = r.s in snap.answers ? snap.answers[r.s] : out.answers[r.s] ?? ''; });
  });
  return out;
}

// The labels of what a template needs that a snapshot doesn't have: each value a FILL box that applies pastes, and each
// condition any box checks (a purchase side's: Include Seller too, while Seller Names is pasted). Sorted, each once.
export function missingFor(boxes, snap, side = SIDES.buyer) {
  const missing = new Set();
  headsOf(boxes).forEach(b => {
    (b.when || []).flat().forEach(r => { if (!(r.s in snap.answers) && !(FOLLOW_UPS[r.s] && snap.answers[FOLLOW_UPS[r.s]] !== 'True')) missing.add(labelOf(r.s)); });
    if (b.value === 'LOAN BREAKDOWN') {
      if (!applies(b.when, snap.answers)) return;
      if (!('LOAN TYPE' in snap.answers)) missing.add(labelOf('LOAN TYPE'));
      ['LOAN AMOUNT', 'DOWN PAYMENT'].concat(snap.values['DOWN PAYMENT ASSISTANCE'] > 0 ? 'DOWN PAYMENT ASSISTANCE TYPE' : [])
        .filter(k => !(k in snap.values)).forEach(k => missing.add(labelOf(k)));
      return;
    }
    if (b.kind === 'FILL' && applies(b.when, snap.answers) && !(b.value in snap.values) && !MAY_BE_EMPTY.includes(b.value)) missing.add(labelOf(b.value));
  });
  // (pasting Seller Names needs Include Seller picked: Yes or No)
  if (side.main === 'PURCHASE CONTRACT' && pastesSeller(boxes, snap.answers) && !('INCLUDE SELLER' in snap.answers)) missing.add(labelOf('INCLUDE SELLER'));
  return [...missing].sort();
}
// A box that applies pastes Seller Names (with Include Seller No, Generate stops: the template needs an Include Seller condition)
export const pastes = (boxes, value, answers) => headsOf(boxes).some(b => b.kind === 'FILL' && b.value === value && applies(b.when, answers));
export const pastesSeller = (boxes, answers) => pastes(boxes, 'SELLER NAMES', answers);

// What MarthSign pastes in for a snapshot (with nothing missing): [{ kind: 'text', text, lines }, { kind: 'check', lines }],
// lines being the box's rectangles ({ page, x, y, w, h }, a text one's with align: left, center or right)
export function stampFills(boxes, snap) {
  // (an empty value pastes nothing; '' is one the other side already filled in)
  return headsOf(boxes).filter(b => (b.kind === 'CHECK' || b.value === 'LOAN BREAKDOWN' || (b.kind === 'FILL' && b.value in snap.values && snap.values[b.value] !== '')) && applies(b.when, snap.answers)).flatMap(b => (b.kind === 'CHECK'
    ? { kind: 'check', lines: [rectOf(b)] }
    // (a Loan Breakdown: each amount and label in its own box, from the first row down with no gaps)
    : b.value === 'LOAN BREAKDOWN' ? loanRows(snap).flatMap(([amount, label], i) => linesOf(boxes, b).slice(i * 2, i * 2 + 2)
      .map((l, j) => ({ kind: 'text', text: j ? label : formatValue({ value: 'LOAN AMOUNT', dollar: l.dollar }, amount), lines: [textRectOf(l)] })))
    : { kind: 'text', text: formatValue(b, snap.values[b.value]), lines: linesOf(boxes, b).map(textRectOf) }));
}

// The signing fields that apply, for the send: [{ signer, type, page, x, y, w, h, required?, chars?, lineGroup?, lineIndex?,
// textAlign? }]
// pageWidths: each page's width in points (a text line holds as many characters as its width fits, as on the send page)
export function signingFields(boxes, answers, pageWidths) {
  const out = [];
  headsOf(boxes).filter(b => SIGNING_KINDS.includes(b.kind) && applies(b.when, answers)).forEach(b => {
    linesOf(boxes, b).forEach(l => {
      const f = { signer: b.signer, type: b.kind, doc: 0, ...rectOf(l) };
      if (CAN_BE_OPTIONAL.includes(b.kind)) f.required = b.required;
      if (b.kind === 'TEXT') Object.assign(f, { chars: Math.max(1, Math.floor((l.w / 100 * pageWidths[l.page - 1] - 12) / 4.8)), lineGroup: 'g' + b.group, lineIndex: l.line, textAlign: l.align || 'center' });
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

// Each box as the pages read it: its value, conditions and Dependent On. A Loan Breakdown is the amounts it's worked out
// from, and a rule on Loan Type (true for any).
export const linksOf = boxes => headsOf(boxes).flatMap(b => {
  const link = { ...(b.value ? { value: b.value } : {}), when: b.when || [], ...(b.deps ? { deps: b.deps } : {}) };
  return b.value !== 'LOAN BREAKDOWN' ? link : [link, { when: [[{ s: 'LOAN TYPE', not: false, o: 'Cash' }], [{ s: 'LOAN TYPE', not: true, o: 'Cash' }]] }]
    .concat(LOAN_PARTS.filter(k => !NOT_CHANGES.includes(k)).map(value => ({ value, when: b.when || [] })));
});

// The Offer Package settings (by their column) and the template values and conditions each supplies: a setting shows when
// a contract in the set uses one of them
export const OFFER_SETTINGS = {
  'ADDITIONAL TERMS': ['ADDITIONAL TERMS'],
  'INCLUDE SELLER': ['SELLER NAMES', 'INCLUDE SELLER'], 'SELLER NAMES': ['SELLER NAMES'], 'OFFER SELLER TYPE': ['SELLER NAMES'],
  'EARNEST MONEY FORM': ['EARNEST MONEY FORM', 'EARNEST MONEY OTHER'], 'POSSESSION': ['POSSESSION', 'POSSESSION DATE'],
  'ADDITIONAL PROPERTY': ITEMS, 'SOLAR': ['SOLAR'],
  'TITLE OFFICE': ['TITLE COMPANY', 'TITLE COMPANY STREET', 'TITLE COMPANY CITY', 'TITLE COMPANY STATE', 'TITLE COMPANY ZIP', 'TITLE COMPANY PHONE', 'TITLE COMPANY EMAIL'],
  'INSPECTION PERIOD': ['INSPECTION PERIOD OVERRIDE'],
  // (with HOA: whether the seller's HOA Addendum has come in, and that copy; they also show where the HOA Addendum (Contract
  // Templates' choice) is brought in)
  'RECEIVED HOA ADDENDUM': ['RECEIVED HOA ADDENDUM'], 'HOA ADDENDUM UPLOAD': ['RECEIVED HOA ADDENDUM'],
};
// The Listing Package's (Seller page and Flip sale), likewise
export const LISTING_SETTINGS = {
  // (the List Date row: Live Date's Future Date)
  'LIVE DATE': ['LIVE DATE', 'FUTURE LISTING DATE'], 'LIST DATE': ['FUTURE LISTING DATE'], 'AGENCY': ['BROKER MAY REPRESENT BUYERS', 'BROKER REPRESENTS SELLER'],
  'RETAINER': ['RETAINER', 'RETAINER AMOUNT', 'RETAINER CREDITED AGAINST COMMISSION'],
  'CONSENT TO COMMUNICATE COMPENSATION': ['CONSENT TO COMMUNICATE COMPENSATION'],
  'ADDITIONAL PROPERTY': ITEMS, 'SOLAR': ['SOLAR', 'SOLAR LEASED OR OWNED'],
  'LEASED ITEMS': ['LEASED ALARM SYSTEM', 'LEASED PROPANE TANK', 'LEASED WATER SOFTENER', 'LEASED OTHER', 'LEASED ITEMS OTHER'],
  'FIXTURES NOT INCLUDED': ['FIXTURES NOT INCLUDED'], 'SIGNS ALLOWED': ['SIGNS ALLOWED'], 'PHOTOS ALLOWED': ['PHOTOS ALLOWED'],
  'LOCKBOX ALLOWED': ['LOCKBOX ALLOWED'], 'ALLOWED TO DISCLOSE OFFERS TO OTHERS': ['ALLOWED TO DISCLOSE OFFERS TO OTHERS'],
  'ALLOWED TO ACCEPT BACKUP OFFERS': ['ALLOWED TO ACCEPT BACKUP OFFERS'], 'ALLOWED TO WITHHOLD VERBAL OFFERS': ['ALLOWED TO WITHHOLD VERBAL OFFERS'],
  'LISTING EXPIRATION': ['LISTING EXPIRATION DATE'], 'ADDITIONAL TERMS': ['ADDITIONAL TERMS'],
};
