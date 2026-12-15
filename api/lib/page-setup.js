// What a new property's page starts with, for the home page's New Property form: the client's own preferences (Edit Clients;
// BUYER / SELLER / FLIPPER PREFERENCES on their account, JSON) and everything else from Settings' Default Values card
// (settings/pageDefaults). Used by the API (api/portal.js) and, for its menus, by /settings.html and the home page's form.
//
// A field: { key: the page column it fills, label, kind, ... }
//   rate: a decimal (0.8 for 80%)   money / int (suffix): whole numbers   days: days from today, saved as a date
//   amount: '1%' of the price, or '5000' dollars   both: a percent and a dollar amount (columns key + ' %' and key + ' $')
//   choice: one of options ([value, label]), or of the API's lists (from; none: None is a choice, cash: Cash is)
//   entity: Individual(s), or 'LLC: name' / 'Trust: name' from the client's own   people: account IDs joined by ' | ', or None
//   lines: fees, JSON [{ NAME, AMOUNT, PAYER? }] (payers: who pays each)
//   when(get, lists): whether it's asked at all   optional: the page works with it blank   personal: only a client has it
//   limit: the loan product's (maxLtv, maxCredit, minScore) or down payment assistance program's (dpa) limit on it
//   start: what it is until it's saved in the Default Values card (nothing: blank; a function of the lists for one that depends)
const YES_NO = [['TRUE', 'Yes'], ['FALSE', 'No']];
const ANSWER = [['Yes', 'Yes'], ['No', 'No']];
const PAYER = [['Buyer', 'Buyer'], ['Seller', 'Seller']];
const STATUS = [['Estimated', 'Estimated'], ['Final', 'Final']];
const same = list => list.map(v => [v, v]);
const field = (key, label, kind, more = {}) => ({ key, label, kind, ...more });
const pick = (key, label, options, more = {}) => field(key, label, 'choice', { options, ...more });

// The loan product picked (column): Cash, a hard money loan, or a mortgage (also while it's blank)
const productOf = (get, lists, column) => (lists.products || []).find(p => p.value === get(column));
const isHardMoney = column => (get, lists) => ((productOf(get, lists, column) || {}).type || '').toLowerCase() === 'hard money loan';
const isMortgage = column => (get, lists) => get(column) !== 'Cash' && !isHardMoney(column)(get, lists);
const dpaOf = (get, lists) => (lists.dpa || []).find(p => p.value === get('SECOND LOAN PRODUCT')) || {};
const PRODUCT = 'RETAIL LOAN PRODUCT NAME', SALE_PRODUCT = 'BUYER LOAN PRODUCT';
const mortgage = isMortgage(PRODUCT), hardMoney = isHardMoney(PRODUCT);
const inspected = get => !['', 'None'].includes(get('HOME INSPECTOR'));

const LOAN_AMOUNT = field('RETAIL LTV', 'Loan Amount (LTV)', 'rate', { when: mortgage, start: '0.8', limit: 'maxLtv' });
const POINTS = field('LENDER POINTS PURCHASED', 'Points Purchased', 'rate', { when: mortgage, start: '0' });
const EARNEST = field('EARNEST MONEY DEPOSIT', 'Earnest Money Deposit', 'amount', { start: '1%' });
const TITLE = label => field('TITLE COMPANY', label, 'choice', { from: 'titleCompanies', start: lists => ((lists.titleCompanies || [])[0] || {}).value });
const LOAN = field(PRODUCT, 'Loan Product', 'choice', { from: 'products', cash: true });
const DRAWS = field('HM EXPECTED DRAWS', 'Draws Expected', 'int', { when: hardMoney });
const LIQUIDITY = field('HM LIQUIDITY', 'Liquidity', 'money', { when: hardMoney });
const INSPECTORS = [
  field('HOME INSPECTOR', 'Home Inspector', 'choice', { from: 'homeInspectors', none: true, start: '22 Home Inspect' }),
  pick('HOME INSPECTOR POOL', 'Home Inspector Add-On: Pool', YES_NO, { when: inspected, start: 'FALSE' }),
  pick('HOME INSPECTOR SEWER', 'Home Inspector Add-On: Sewer', YES_NO, { when: inspected, start: 'FALSE' }),
  pick('HOME INSPECTOR TERMITE', 'Home Inspector Add-On: Termite', YES_NO, { when: inspected, start: 'TRUE' }),
  field('SEWER INSPECTOR', 'Sewer Inspector', 'choice', { from: 'sewerInspectors', none: true, start: 'AZ Rooter' }),
  field('TERMITE INSPECTOR', 'Termite Inspector', 'choice', { from: 'termiteInspectors', none: true, start: 'None' }),
];
const ESCROW = field('ESCROW DURATION', 'Escrow Duration', 'int', { suffix: 'days', start: '30' });
const GIFT = field('GIFT FUNDS', 'Gift Funds', 'money', { start: '0' });
// (a loan priced with mortgage insurance quotes: Conventional, or a Jumbo or Non-Conforming loan with mortgage insurance)
const quotedMi = (get, lists) => Boolean((productOf(get, lists, PRODUCT) || {}).mi);
const COLLABORATORS = field('COLLABORATORS', 'Collaborators', 'people', { personal: true });
const coBuyers = role => field('CO-BUYERS', 'Co-Buyers', 'people', { personal: true, role });
// The lender, who can view the page (None: no lender)
const LENDER = field('LENDER ACCOUNT ID', 'Lender', 'choice', { from: 'lenders', none: true });
// The Commission Credit To Client (None: no credit): a Seller's out of the listing commission, a Buyer's or a Flip
// purchase's out of the buyer's agent commission. (purchase: it starts at None in the Default Values, as there was none before)
const commissionCredit = (start = {}) => [
  pick('COMMISSION CREDIT TYPE', 'Commission Credit To Client', [['None', 'None'], ['%', '% Of Agent Split'], ['$', 'Dollar Amount']], start),
  field('COMMISSION CREDIT %', 'Commission Credit', 'rate', { when: get => get('COMMISSION CREDIT TYPE') === '%' }),
  field('COMMISSION CREDIT $', 'Commission Credit', 'money', { when: get => get('COMMISSION CREDIT TYPE') === '$' }),
];
// A Flip’s sale: the same settings on its SALE ... columns
const sale = list => list.map(f => ({ ...f, key: 'SALE ' + f.key, loan: f.loan && 'SALE ' + f.loan, when: f.when && ((get, lists) => f.when(c => get('SALE ' + c), lists)) }));

// Each role's preferences, all required for a client with that role
export const PREFERENCES = {
  BUYER: [
    LOAN, DRAWS, LIQUIDITY,
    field('SECOND LOAN PRODUCT', 'Down Payment Assistance', 'choice', { from: 'dpa', none: true, when: mortgage, start: 'None' }),
    field('SECOND LOAN LTV', 'Down Payment Assistance Amount', 'rate', { when: (g, l) => mortgage(g, l) && dpaOf(g, l).adjustable && !dpaOf(g, l).flat, limit: 'dpa' }),
    field('SECOND LOAN DOLLAR AMOUNT', 'Down Payment Assistance Amount', 'money', { when: (g, l) => mortgage(g, l) && dpaOf(g, l).adjustable && dpaOf(g, l).flat, limit: 'dpa' }),
    LOAN_AMOUNT,
    field('SELLER CREDIT', 'Seller Credit', 'rate', { start: '0', limit: 'maxCredit' }),
    POINTS,
    pick('MI PAID UPFRONT', 'Conventional Mortgage Insurance', [['FALSE', 'Monthly'], ['TRUE', 'Upfront']], { when: quotedMi, start: 'FALSE' }),
    EARNEST, GIFT, field('BUYER ENTITY', 'Buyer Type', 'entity', { personal: true, trusts: true }), coBuyers('BUYER'), COLLABORATORS, LENDER,
    TITLE('Title Company'),
    // (Usual: the title company's own split, the seller in Arizona)
    pick('WHO PAYS OWNERS POLICY', 'Owner’s Policy Paid By', [['Buyer', 'Buyer'], ['Seller', 'Seller'], ['Usual', 'Title Company’s Usual']], { start: 'Usual' }),
    field('BUYERS AGENT COMMISSION', 'Buyer Paid Commission', 'both', { start: ['0', '0'] }),
    field('SELLER PAID BUYER COMMISSION', 'Seller Paid Commission', 'either', { start: ['%', '0.03', ''] }),
    ...commissionCredit({ start: 'None' }),
    pick('WHO PAYS TRANSFER FEE', 'HOA Transfer Fee Paid By', PAYER, { start: 'Buyer' }),
    pick('WHO PAYS CAP FEE', 'HOA Cap Fee Paid By', PAYER, { start: 'Buyer' }),
    pick('WHO PAYS OTHER FEE', 'HOA Other Fees Paid By', PAYER, { start: 'Buyer' }),
    ...INSPECTORS,
  ],
  SELLER: [
    TITLE('Title Company'),
    field('LISTING AGENT COMMISSION', 'Listing Agent Commission', 'either', { start: ['%', '0.025', ''] }),
    ...commissionCredit(),
  ],
  FLIPPER: [
    field('BUYER ENTITY', 'LLC', 'entity', { personal: true }),
    coBuyers('FLIPPER'), COLLABORATORS, LENDER,
    LOAN, DRAWS, LIQUIDITY, { ...POINTS, label: 'Points Purchased (Purchase)' },
    field('SELLER CREDIT', 'Seller Credit To Buyer (Purchase)', 'rate', { start: '0', limit: 'maxCredit' }),
    { ...ESCROW, label: 'Escrow Duration (Purchase)' }, { ...GIFT, label: 'Gift Funds (Purchase)' },
    TITLE('Title Company (Purchase And Sale)'),
    pick('SALE 1031 EXCHANGE', '1031 Exchange', YES_NO, { start: 'FALSE' }),
    field('BUYERS AGENT COMMISSION', 'Buyer Paid Commission (Purchase)', 'both', { start: ['0', '0'] }),
    field('SELLER PAID BUYER COMMISSION', 'Seller Paid Commission (Purchase)', 'either', { start: ['%', '0.03', ''] }),
    ...commissionCredit({ start: 'None' }).map(f => ({ ...f, label: f.label + ' (Purchase)' })),
    field('SALE LISTING AGENT COMMISSION', 'Listing Agent Commission (Sale)', 'either', { start: ['%', '0.01', ''] }),
    ...sale(commissionCredit()).map(f => ({ ...f, label: f.label + ' (Sale)' })),
  ],
};
export const PREFERENCE_COLUMN = role => role + ' PREFERENCES';
// The generic ones (Default Values): for a client with none of their own
export const genericFields = role => PREFERENCES[role].filter(f => !f.personal);
// (the page type whose default values some of them used to be: until they're saved, those values are theirs)
export const MOVED_FROM = { BUYER: 'BUYER', SELLER: 'SELLER', FLIPPER: 'FLIP' };

// --- The Default Values card: everything else, by page type and section ---
const offer = days => field('OFFER ACCEPTANCE DATE', 'Offer Acceptance Date', 'days', { start: String(days) });
// A Seller Net's sale date: the List Date (days from today), and its Offer Acceptance Date the Days On Market after that
const LIST_DATE = field('LIST DATE', 'List Date', 'days', { start: '30' });
const DAYS_ON_MARKET = field('DAYS ON MARKET', 'Days On Market', 'int', { suffix: 'days', start: '60' });
const SALE_TYPE = pick('SALE TYPE', 'Sale Type', same(['Standard', 'Short Sale', 'REO']), { start: 'Standard' });
const INSURANCE = field('HOMEOWNERS INSURANCE RATE', 'Homeowners Insurance', 'rate', { start: '0.0035' });
const MORTGAGE_INSURANCE = [
  pick('MI PAID UPFRONT', 'Conventional Mortgage Insurance', [['FALSE', 'Monthly'], ['TRUE', 'Upfront']], { optional: true }),
  pick('PREPAID MI APPLIED', 'Upfront Mortgage Insurance', [['TRUE', 'Financed'], ['FALSE', 'Paid At Closing']], { start: 'TRUE' }),
];
// Water Well (a Global Setting: Redfin's water source when it says, otherwise this) and the Well Transfer Fee, which is
// filled in on every new page, well or not, in case Water Well is switched to Yes
const WATER_WELL = pick('WATER WELL', 'Water Well', ANSWER, { start: 'No' });
const WELL_FEE = [field('WELL TRANSFER FEE', 'Well Transfer Fee', 'money', { start: '30' }),
  pick('WELL TRANSFER FEE STATUS', 'Well Transfer Fee Is', STATUS, { start: 'Estimated' }),
  pick('WHO PAYS WELL TRANSFER FEE', 'Well Transfer Fee Paid By', PAYER, { start: 'Seller' })];
const OWNERS_POLICY = pick('WHO PAYS OWNERS POLICY', 'Owner’s Policy Paid By', PAYER, { optional: true });
// A fee, with whether it's Estimated or Final once there's an amount
const fee = (key, label, start) => [field(key, label, 'money', { start }),
  pick(key + ' STATUS', label + ' Is', STATUS, { when: get => get(key) !== '', start: 'Estimated' })];
// A Yes / No, then with Yes its lines
const lines = (answer, key, label, more = {}) => [pick(answer, label, ANSWER, { start: more.start, optional: more.optional }),
  field(key, label + ' List', 'lines', { when: get => get(answer) === 'Yes', payers: more.payers })];
// The HOA's fees, dues and prepaid dues, for the primary association and the master association (Global Settings' HOA
// Primary Settings and HOA Master Settings; every amount required, 0 for none), and who pays each kind of fee (a version's
// own; the disclosure fees are always the seller's, prepaid dues always the buyer's). The dues are Redfin's when it has
// them, these otherwise; Master Association is these when Redfin doesn't say.
const payers = who => [
  pick('WHO PAYS TRANSFER FEE', 'Transfer Fees Paid By', PAYER, { start: who }),
  pick('WHO PAYS CAP FEE', 'Cap Fees Paid By', PAYER, { start: who }),
  pick('WHO PAYS OTHER FEE', 'Other Fees Paid By', PAYER, { start: who }),
];
const DUES_INTERVALS = same(['Monthly', 'Quarterly', 'Bi-Annually', 'Annually']);
const association = which => {
  const name = which === 'PRIMARY' ? 'HOA Primary' : 'HOA Master', m = which === 'PRIMARY' ? '' : 'MASTER ';
  return [
    ...fee('HOA ' + m + 'TRANSFER FEE', name + ' Transfer Fee', ''),
    ...fee('HOA ' + m + 'CAP FEE', name + ' Cap Fee', ''),
    ...fee('HOA ' + m + 'DISCLOSURE FEE', which === 'PRIMARY' ? 'HOA Disclosure Fee' : 'HOA Master Disclosure Fee', ''),
    pick('HAS HOA ' + m + 'OTHER FEES', (which === 'PRIMARY' ? 'HOA' : 'HOA Master') + ' Other Fees Present', ANSWER),
    pick('HAS HOA ' + m + 'MANAGEMENT COMPANY', (which === 'PRIMARY' ? 'HOA' : 'HOA Master') + ' Management Company', ANSWER),
    ...fee('HOA ' + m + 'OTHER FEE', (which === 'PRIMARY' ? 'HOA' : 'HOA Master') + ' Other Fees', ''),
    ...fee('HOA ' + which + ' MONTHLY DUES', name + ' Dues', ''),
    pick('HOA ' + which + ' DUES INTERVAL', name + ' Dues Paid', DUES_INTERVALS),
    pick('HOA ' + which + ' PREPAID DUES TYPE', name + ' Prepaid Dues', [['Months', 'Months'], ['$', 'Dollar Amount']]),
    // (both have a default; a page needs only the one its type says, so neither is listed as blank)
    field('HOA ' + which + ' PREPAID DUES MONTHS', name + ' Prepaid Dues (Months)', 'int', { suffix: 'months', optional: true }),
    field('HOA ' + which + ' PREPAID DUES $', name + ' Prepaid Dues (Dollar Amount)', 'money', { optional: true }),
    pick('HOA ' + which + ' PREPAID DUES STATUS', name + ' Prepaid Dues Is', STATUS, { start: 'Estimated' }),
  ];
};
const hoa = (who, payersToo = true) => [
  ...association('PRIMARY'),
  pick('HAS MASTER ASSOCIATION', 'HOA Master Association', ANSWER),
  ...association('MASTER'),
  ...(payersToo ? payers(who) : []),
];
// A sale's own costs (a Seller Net's, or a Flip's sale)
const SALE_COSTS = [
  ...fee('RECORDING FEE', 'Recording Fee', '0'), ...fee('PAYOFF STATEMENT FEE', 'Payoff Statement Fee', '0'),
  ...lines('HAS OTHER LOAN PAYOFF FEES', 'OTHER LOAN PAYOFF FEES', 'Other Loan Payoff Fees', { start: 'No' }),
  field('SELLER PAID BUYER COMMISSION', 'Buyers Agent Commission', 'either', { start: ['%', '0.025', ''] }),
  OWNERS_POLICY,
  pick('CORPORATE RELOCATION', 'Corporate Relocation', YES_NO, { start: 'FALSE' }),
  field('HOLDBACK AMOUNT', 'Holdback', 'money', { start: '0' }),
  pick('ELECTRONIC SERVICE', 'Title Company Electronic Service', YES_NO, { start: 'TRUE' }),
  ...lines('HAS SELLER OTHER FEES', 'SELLER OTHER FEES', 'Other Fees', { start: 'No' }),
];
const saleHm = isHardMoney(SALE_PRODUCT), saleMortgage = isMortgage(SALE_PRODUCT);
const EXPECTED_BUYER = [
  field(SALE_PRODUCT, 'Loan Product', 'choice', { from: 'products', cash: true, start: lists => lists.conventional }),
  field('RETAIL LTV', 'Loan Amount (LTV)', 'rate', { when: saleMortgage, start: '0.8', limit: 'maxLtv', loan: SALE_PRODUCT }),
  field('LENDER POINTS PURCHASED', 'Points Purchased', 'rate', { when: saleMortgage, start: '0' }),
  field('HM REHAB BUDGET', 'Rehab Budget', 'money', { when: saleHm }),
  field('HM AFTER REPAIR VALUE', 'After Repair Value', 'money', { when: saleHm }),
  field('HM EXPECTED DRAWS', 'Draws Expected', 'int', { when: saleHm }),
  ...MORTGAGE_INSURANCE.map(f => ({ ...f, when: saleMortgage, optional: true, start: undefined })),
  field('BUYER CREDIT SCORE', 'Credit Score', 'int', { start: '700', limit: 'minScore', loan: SALE_PRODUCT }),
  INSURANCE, EARNEST, GIFT,
  field('BUYERS AGENT COMMISSION', 'Buyer Paid Commission', 'both', { start: ['0', '0'] }),
];
const SALE_CREDIT = field('SELLER CREDIT', 'Seller Credit To Buyer', 'rate', { start: '0', limit: 'maxCredit', loan: SALE_PRODUCT });
// A sale's Listing Package (for the listing agreement). Its Additional Property, Leased Items and Fixtures Not Included start
// with none (blank); a retainer's amount and an Other expiration date are asked on each page (a future live date is the
// page's List Date).
const LISTING_PACKAGE = [
  pick('LIVE DATE', 'Live Date', same(['Today', 'TBD', 'Future Date']), { start: 'TBD' }),
  pick('LISTING EXPIRATION', 'Expiration Date', same(['3 Months', '6 Months', '9 Months', '12 Months', 'Other']), { start: '12 Months' }),
  pick('BROKER MAY REPRESENT BUYERS', 'Broker May Represent Buyers', ANSWER, { start: 'Yes' }),
  pick('RETAINER', 'Retainer', ANSWER, { start: 'No' }),
  pick('CONSENT TO COMMUNICATE COMPENSATION', 'Consent To Communicate Compensation', ANSWER, { start: 'Yes' }),
  pick('SOLAR', 'Solar', ANSWER, { start: 'No' }),
  ...[['SIGNS ALLOWED', 'Signs Allowed'], ['PHOTOS ALLOWED', 'Photos Allowed'], ['LOCKBOX ALLOWED', 'Lockbox Allowed'],
    ['DISCLOSE OFFERS', 'Allowed To Disclose Offers To Others'], ['BACKUP OFFERS', 'Allowed To Accept Backup Offers'],
    ['ALLOWED TO WITHHOLD VERBAL OFFERS', 'Allowed To Withhold Verbal Offers']].map(([key, label]) => pick(key, label, ANSWER, { start: 'Yes' })),
];
// Added to the listing commission when the expected buyer is unrepresented
const ADDON = field('UNREPRESENTED BUYER COMMISSION ADDON', 'Unrepresented Buyer Commission Addon', 'either', { start: ['%', '0.01', ''] });
const UNREPRESENTED = pick('BUYER UNREPRESENTED', 'Buyer Is Unrepresented', ANSWER, { start: 'No' });

export const PAGE_DEFAULTS = {
  BUYER: [
    { name: 'Purchase', fields: [offer(1), ESCROW, SALE_TYPE, INSURANCE, MORTGAGE_INSURANCE[1], WATER_WELL, ...WELL_FEE] },
    { name: 'HOA', fields: hoa('Buyer', false) },
  ],
  SELLER: [
    { name: 'Sale', fields: [SALE_CREDIT, LIST_DATE, DAYS_ON_MARKET, ESCROW, SALE_TYPE, ...SALE_COSTS, ADDON, pick('1031 EXCHANGE', '1031 Exchange', YES_NO, { start: 'FALSE' }), WATER_WELL, ...WELL_FEE] },
    { name: 'HOA', fields: hoa('Seller') },
    { name: 'Expected Buyer', fields: [UNREPRESENTED, ...EXPECTED_BUYER] },
    { name: 'Listing Package', fields: LISTING_PACKAGE },
  ],
  FLIP: [
    // (the loan amount and points: for a loan that isn't hard money)
    { name: 'Purchase', fields: [offer(1), EARNEST, SALE_TYPE, INSURANCE, LOAN_AMOUNT, ...MORTGAGE_INSURANCE,
      pick('MONTHLY PAYMENT TYPE', 'Monthly Payments', [['Full Payment', 'Full Payment'], ['Principal, Interest & MI', 'Principal, Interest & MI Only']], { when: mortgage, start: 'Full Payment' }),
      OWNERS_POLICY, ...INSPECTORS, WATER_WELL, ...WELL_FEE] },
    { name: 'HOA', fields: hoa('Buyer') },
    { name: 'Sale', fields: sale([SALE_CREDIT, offer(60), ESCROW, SALE_TYPE, ...SALE_COSTS, ADDON, ...payers('Seller'), ...WELL_FEE]) },
    { name: 'Expected Buyer', fields: sale([UNREPRESENTED, ...EXPECTED_BUYER]) },
    { name: 'Listing Package', fields: sale(LISTING_PACKAGE) },
  ],
};
export const defaultFields = type => PAGE_DEFAULTS[type].flatMap(s => s.fields);

// --- Reading and checking them ---
// 'both': a percent and a dollar amount, either or both. 'either': a percent or a dollar amount, never both (KEY TYPE % or $,
// and only that one's amount)
export const columnsOf = f => (f.kind === 'both' ? [f.key + ' %', f.key + ' $'] : f.kind === 'either' ? [f.key + ' TYPE', f.key + ' %', f.key + ' $'] : [f.key]);
// An 'either' field's type: its KEY TYPE, or (saved before there was one) the amount it has; '' when there's neither
export function eitherType(get, key) {
  const t = String(get(key + ' TYPE') ?? '').trim(), p = String(get(key + ' %') ?? '').trim(), d = String(get(key + ' $') ?? '').trim();
  if (t === '%' || t === '$') return t;
  return Number(d) > 0 && !(Number(p) > 0) ? '$' : p !== '' ? '%' : d !== '' ? '$' : '';
}
const starts = (f, lists) => [].concat(typeof f.start === 'function' ? f.start(lists) : f.start);
// The saved values ({ column: text }), with each field's start where nothing has been saved
export function withStarts(fields, saved, lists) {
  const out = {};
  fields.forEach(f => columnsOf(f).forEach((c, i) => { out[c] = saved && c in saved ? String(saved[c]) : starts(f, lists)[i] || ''; }));
  // (an 'either' saved before it had a type: the amount saved says which, not the start)
  fields.filter(f => f.kind === 'either' && saved && !(f.key + ' TYPE' in saved) && [' %', ' $'].some(x => f.key + x in saved))
    .forEach(f => { out[f.key + ' TYPE'] = eitherType(c => saved[c], f.key); });
  return out;
}
// The fields asked (their columns are in values) that have no answer
export const blankFields = (fields, values) => fields.filter(f => columnsOf(f).some(c => c in values) && columnsOf(f).every(c => !values[c]));
// A choice's options, [value, label]
export function optionsOf(f, lists) {
  if (f.options) return f.options;
  if (f.kind === 'entity') return [['Individual(s)', 'Individual(s)']].concat(['LLC', ...(f.trusts ? ['Trust'] : [])].flatMap(t => ((lists.entities || {})[t] || []).map(n => [t + ': ' + n, n])));
  return [].concat(f.none ? [['None', 'None']] : [], f.cash ? [['Cash', 'Cash (No Loan)']] : [], (lists[f.from] || []).map(x => [x.value, x.label]));
}
const rate = raw => { const n = Number(raw); return /^\d*\.?\d+$/.test(raw) && n <= 1 ? String(Math.round(n * 1e6) / 1e6) : null; };
const whole = raw => (/^\d{1,9}$/.test(raw) ? String(Number(raw)) : null);
// One answer, checked: the text to save, or null when it isn't allowed ('' is blank)
function clean(f, column, value, lists) {
  const raw = String(value === undefined || value === null ? '' : value).trim();
  if (raw === '') return '';
  if (f.kind === 'both') return column.endsWith('%') ? rate(raw) : whole(raw);
  if (f.kind === 'either') return column.endsWith('TYPE') ? (['%', '$'].includes(raw) ? raw : null) : column.endsWith('%') ? rate(raw) : whole(raw);
  if (f.kind === 'rate') return rate(raw);
  if (f.kind === 'amount') return raw.endsWith('%') ? (/^\d*\.?\d+%$/.test(raw) && parseFloat(raw) <= 100 ? parseFloat(raw) + '%' : null) : whole(raw);
  if (f.kind === 'people') {
    if (raw === 'None') return raw;
    const ids = [...new Set(raw.split('|').map(x => x.trim()).filter(Boolean))];
    return ids.length && ids.every(x => (lists.people || []).some(p => p.value === x && (!f.role || p.roles.includes(f.role)))) ? ids.join(' | ') : null;
  }
  if (f.kind === 'lines') {
    let list;
    try { list = JSON.parse(raw); } catch (e) { return null; }
    if (!Array.isArray(list) || list.length > 30) return null;
    const out = list.map(x => ({ NAME: String((x && x.NAME) || '').trim().slice(0, 100), AMOUNT: Number(x && x.AMOUNT), ...(f.payers ? { PAYER: (x && x.PAYER) === 'Seller' ? 'Seller' : 'Buyer' } : {}) }));
    return out.every(x => x.NAME && isFinite(x.AMOUNT) && x.AMOUNT >= 0) ? (out.length ? JSON.stringify(out) : '') : null;
  }
  if (f.kind === 'choice' || f.kind === 'entity') return optionsOf(f, lists).some(([v]) => v === raw) ? raw : null;
  return whole(raw);
}
const percent = n => Math.round(n * 1e4) / 100 + '%';
// What the loan (f.loan: its column) or down payment assistance picked allows for this answer: { text, broken(value) }, or null
export function limitOf(f, get, lists) {
  const from = f.limit === 'dpa' ? dpaOf(get, lists) : productOf(get, lists, f.loan || PRODUCT) || {};
  const at = f.limit && from[f.limit === 'dpa' ? 'max' : f.limit];
  if (at === undefined || at === '') return null;
  const least = f.limit === 'minScore';
  return {
    text: from.value + (least ? ' needs a score of at least ' + at : ' allows up to ' + (f.kind === 'rate' ? percent(at) : '$' + at.toLocaleString('en-US'))) + '.',
    broken: v => v !== '' && (least ? Number(v) < at : Number(v) > at + 1e-9),
  };
}
// given: { column: value }. → { values: the ones asked (and allowed), errors: { key: message } }. required: none can be blank.
// For one section of the Default Values: lists.group (all of that page's fields) and lists.saved (their values), as a limit can
// come from another section.
export function checkFields(fields, given, lists, required) {
  const values = {}, errors = {};
  const mine = new Set(fields.flatMap(columnsOf));
  const get = c => (mine.has(c) ? values[c] : (lists.saved || {})[c]) || '';
  // (an answer can depend on one that's asked after it: read them all first)
  fields.forEach(f => columnsOf(f).forEach(c => { values[c] = String((given || {})[c] ?? '').trim(); }));
  fields.forEach(f => {
    const columns = columnsOf(f);
    if (f.when && !f.when(get, lists)) { columns.forEach(c => { delete values[c]; }); return; }
    const read = columns.map(c => clean(f, c, values[c], lists));
    // (either: the type picked, and only its amount)
    if (f.kind === 'either' && !read.includes(null)) {
      read[0] = eitherType(c => read[columns.indexOf(c)], f.key);
      if (read[0] === '%') read[2] = ''; else if (read[0] === '$') read[1] = '';
      if (required && read[0] && read[read[0] === '%' ? 1 : 2] === '') { errors[f.key] = 'Please answer this one.'; columns.forEach((c, i) => { values[c] = read[i]; }); return; }
    }
    if (read.includes(null)) errors[f.key] = f.kind === 'lines' ? 'Please name each fee and enter its amount.' : 'Please check this one.';
    else if (required && read.every(v => v === '')) errors[f.key] = 'Please answer this one.';
    else { const limit = limitOf(f, get, lists); if (limit && limit.broken(read[0])) errors[f.key] = limit.text; }
    columns.forEach((c, i) => { values[c] = read[i] === null ? '' : read[i]; });
  });
  // (a new loan product that another section's answer is over)
  (lists.group || []).filter(f => f.limit && f.loan && mine.has(f.loan) && !mine.has(f.key)).forEach(f => {
    const limit = limitOf(f, get, lists);
    if (limit && limit.broken(get(f.key))) errors[f.loan] = limit.text + ' ' + f.label + ' is set to ' + percent(Number(get(f.key))) + '.';
  });
  return { values, errors };
}

// --- The New Property form: a seller's own questions about their loan and HOA, every one required (the same answers as the
// page's Client Loan Input and Client HOA Input) ---
const loan = (...types) => get => (types.length ? types : ['Conventional', 'FHA', 'VA', 'DSCR', 'Hard Money', 'Jumbo', 'Other']).includes(get('LOAN TYPE'));
const is = (column, ...answers) => get => answers.includes(get(column));
const DUES = same(['Monthly', 'Quarterly', 'Bi-Annually', 'Annually']);
const HOLDBACK = 'Enter 0 if there isn’t one.';
const ask = (key, question, hint, kind, more) => ({ key, question, hint, kind, ...more });
export const SELLER_QUESTIONS = [
  ask('LOAN TYPE', 'What kind of loan do you have?', 'It’s on your mortgage statement or closing papers.', 'choice', { options: same(['Conventional', 'FHA', 'VA', 'DSCR', 'Hard Money', 'Jumbo', 'Other', 'No Loan']) }),
  ask('LOAN PRINCIPAL BALANCE', 'What’s your current principal balance?', 'From your most recent mortgage statement.', 'money', { when: loan(), positive: true }),
  ask('PRINCIPAL LOAN BALANCE DATE', 'What month is that balance from?', 'The month of that statement.', 'month', { when: loan() }),
  ask('LOAN INTEREST RATE', 'What’s your interest rate?', '', 'rate', { when: loan() }),
  ask('LOAN TERM MONTHS', 'How long is your loan?', '', 'term', { when: loan(), positive: true }),
  ask('INTEREST ONLY PERIOD', 'Is there an interest only period?', 'A stretch at the start of the loan when you only pay the interest.', 'choice', { when: loan('DSCR'), options: ANSWER }),
  ask('DUE AFTER INTEREST ONLY', 'Does the loan become due after the interest only period?', 'Some loans have to be paid off in full when it ends.', 'choice', { when: get => loan('DSCR')(get) && is('INTEREST ONLY PERIOD', 'Yes')(get), options: ANSWER }),
  ask('INTEREST ONLY MONTHS', 'How long is the interest only period?', 'In years, like 10.', 'years', { when: get => loan('DSCR')(get) && is('INTEREST ONLY PERIOD', 'Yes')(get) && is('DUE AFTER INTEREST ONLY', 'No')(get), positive: true }),
  ask('ORIGINAL PREPAID MORTGAGE INSURANCE', 'How much upfront mortgage insurance did you pay?', 'The prepaid mortgage insurance (or VA funding fee) from when you got the loan. ' + HOLDBACK, 'money', { when: loan('FHA', 'VA', 'Other') }),
  ask('PREPAYMENT PENALTY', 'Does your loan have a prepayment penalty?', 'A fee for paying the loan off early.', 'choice', { when: loan(), options: same(['Yes', 'No', 'Unknown']) }),
  ask('PREPAYMENT PENALTY TYPE', 'How is the prepayment penalty figured?', '', 'choice', { when: get => loan()(get) && is('PREPAYMENT PENALTY', 'Yes')(get), options: same(['Percent Of Loan Amount', 'Flat Dollar Amount', 'Both', 'Unknown']) }),
  ask('PREPAYMENT PENALTY %', 'What percent of the loan is the penalty?', '', 'rate', { when: get => loan()(get) && is('PREPAYMENT PENALTY', 'Yes')(get) && is('PREPAYMENT PENALTY TYPE', 'Percent Of Loan Amount', 'Both')(get) }),
  ask('PREPAYMENT PENALTY $', 'How much is the penalty?', '', 'money', { when: get => loan()(get) && is('PREPAYMENT PENALTY', 'Yes')(get) && is('PREPAYMENT PENALTY TYPE', 'Flat Dollar Amount', 'Both')(get) }),
  ask('OUTSTANDING CONSTRUCTION HOLDBACK', 'How much is the lender holding back for construction?', 'What’s left of the construction holdback. ' + HOLDBACK, 'money', { when: loan('Hard Money') }),
  ask('OUTSTANDING INTEREST RESERVE', 'How much is the lender holding back for interest payments?', 'What’s left of the interest reserve. ' + HOLDBACK, 'money', { when: loan('Hard Money') }),
  ask('OUTSTANDING DRAW FEE HOLDBACK', 'How much is the lender holding back for draw fees?', 'What’s left of the draw fee holdback. ' + HOLDBACK, 'money', { when: loan('Hard Money') }),
  ask('HAS OTHER HOLDBACKS', 'Is the lender holding back money for anything else?', 'Anything besides construction, interest and draw fees.', 'choice', { when: loan('Hard Money'), options: ANSWER }),
  ask('OTHER HOLDBACKS', 'What else is the lender holding back?', 'Add each one with its amount.', 'lines', { when: get => loan('Hard Money')(get) && is('HAS OTHER HOLDBACKS', 'Yes')(get) }),
  ask('HAS HOA', 'Is the home in an HOA?', '', 'choice', { options: ANSWER }),
  ask('HOA PRIMARY DUES INTERVAL', 'How often do you pay the HOA dues?', '', 'choice', { when: is('HAS HOA', 'Yes'), options: DUES }),
  ask('HOA PRIMARY MONTHLY DUES', 'How much is each HOA dues payment?', '', 'money', { when: is('HAS HOA', 'Yes') }),
  ask('HAS MASTER ASSOCIATION', 'Is there a master association too?', 'Some communities have a second, larger association.', 'choice', { when: is('HAS HOA', 'Yes'), options: ANSWER }),
  ask('HOA MASTER DUES INTERVAL', 'How often do you pay the master association dues?', '', 'choice', { when: get => is('HAS HOA', 'Yes')(get) && is('HAS MASTER ASSOCIATION', 'Yes')(get), options: DUES }),
  ask('HOA MASTER MONTHLY DUES', 'How much is each master association dues payment?', '', 'money', { when: get => is('HAS HOA', 'Yes')(get) && is('HAS MASTER ASSOCIATION', 'Yes')(get) }),
];
