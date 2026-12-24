// Andrew Marth Client Portal - private data API (Cloud Run function).
//
// The data lives in Firestore (see firestore/LAYOUT.md). Rows come from lib/store.js as { COLUMN: text }.
import { rows, row as getRow, columns, update, add, remove, withLock, forgetRows } from './lib/store.js';
import { verifyPhone, folderFiles, driveImage, createDriveFile, updateDriveFile, driveFileBytes, geocode } from './lib/google.js';
import { FILL_VALUES, CONDITIONS, SIDES, AGENT_VALUES, OFFER_SETTINGS, LISTING_SETTINGS, pastes, pastesSeller, labelOf, cleanBoxes, cleanSnapshot, missingFor, stampFills, usedSnapshot, changedValues, signingFields, headsOf, linksOf, contractSet, monthsEnd, pendingTerms, BOX_SIDES, changeTerms, changeKeys, cleanChangeWords, addendumChanges, cleanChangeAddenda, OFFER_SIDES, TERM_SIDES } from './lib/contracts.js';
import { db } from './lib/store.js';
import { putGithubFile } from './lib/github.js';
import { lookupPropertyFacts, phoenixStamp, countyName, formatApn, redfinListing } from './lib/property-facts.js';
import { censusDesignation, TRACT_LIST_YEAR } from './lib/census.js';
import { PREFERENCES, PREFERENCE_COLUMN, MOVED_FROM, PAGE_DEFAULTS, SELLER_QUESTIONS, genericFields, defaultFields, withStarts, columnsOf, checkFields, blankFields, limitOf, eitherType } from './lib/page-setup.js';
import { firebaseUsage, neonUsage } from './lib/usage.js';
import { roadhouseShows, saveRoadhouseShows, completeRoadhouseStep, undoRoadhouseStep } from './lib/roadhouse-shows.js';
import { roadhouseSchedule, saveRoadhouseShowtime, saveRoadhouseSchedule, roadhouseAssignments, completeRoadhouseAssignment, undoRoadhouseAssignment, openRoadhouseStation, roadhouseStation, completeRoadhouseStation, undoRoadhouseStation } from './lib/roadhouse-schedule.js';
import { roadhouseMovies, saveRoadhouseMovie, syncRoadhouseWebsite } from './lib/roadhouse-website.js';
import { slingStatus, slingRequestSent, saveSlingApp, slingStart, slingFinish, slingDisconnect, slingShifts } from './lib/sling.js';
import { FieldValue } from 'firebase-admin/firestore';
import { createHmac, timingSafeEqual, randomUUID } from 'node:crypto';
import { isIP } from 'node:net';
import { fetchMndIndex, easternDate, rateCheckStep, rateSchedule, easternTextToDate, MND_MAIN_PRODUCT, MND_INDEX_URL, RATE_BASES, rateBaseOfType, historyKey } from './lib/mnd-rate.js';

// The only people who may view a page. The first six are clients (PRIMARY is the buyer); the last is the lender.
const PAGE_PEOPLE_COLUMNS = ['PRIMARY ACCOUNT ID', 'ALT ACCOUNT ID 1', 'ALT ACCOUNT ID 2', 'ALT ACCOUNT ID 3',
  'ALT ACCOUNT ID 4', 'ALT ACCOUNT ID 5'];
const PAGE_LENDER_COLUMN = 'LENDER ACCOUNT ID';
const PAGE_ACCESS_COLUMNS = PAGE_PEOPLE_COLUMNS.concat([PAGE_LENDER_COLUMN]);
// Whether each of those six people is a "Purchaser" or a "Collaborator" (blank counts as Purchaser)
const PAGE_ROLE_COLUMNS = ['PRIMARY ACCOUNT TYPE', 'ALT ACCOUNT TYPE 1', 'ALT ACCOUNT TYPE 2', 'ALT ACCOUNT TYPE 3',
  'ALT ACCOUNT TYPE 4', 'ALT ACCOUNT TYPE 5'];
// Seller Net: each of those six people's title when they sign for an LLC or trust (blank for collaborators)
const PAGE_SIGNER_COLUMNS = ['PRIMARY SIGNER TITLE', 'ALT SIGNER TITLE 1', 'ALT SIGNER TITLE 2', 'ALT SIGNER TITLE 3',
  'ALT SIGNER TITLE 4', 'ALT SIGNER TITLE 5'];
// Buyer Breakdown and Seller Net: the buyers (or sellers) come first, in order (Buyer 1 in PRIMARY, Buyer 2 in ALT 1...),
// at most MAX_BUYERS; then the collaborators, as many as there are. Collaborators past the six columns are in MORE
// COLLABORATORS (a JSON list of account IDs).
const MAX_BUYERS = 4;
const PAGE_MORE_COLLABORATORS = 'MORE COLLABORATORS';
function moreCollaborators_(page) {
  let list;
  try { list = JSON.parse(String(page[PAGE_MORE_COLLABORATORS] || '').trim() || '[]'); } catch (e) { list = []; }
  return Array.isArray(list) ? [...new Set(list.map(phoneToId_).filter(Boolean))] : [];
}
// Buyer Breakdown: who's buying. BUYER ENTITY TYPE 'Individual(s)' (or blank), or 'LLC' / 'Trust' with BUYER ENTITY
// NAME: one every buyer has in their own LLCs or Trusts.
const BUYER_ENTITY_TYPES = ['Individual(s)', 'LLC', 'Trust'];
// The names in an account's LLCS or TRUSTS (JSON [{ NAME, TITLE }]); LLCs before the list was saved: the old FLIPPER LLC
function holdingNames_(raw, legacy) {
  return holdings_(raw, legacy).map(h => h.name);
}
// The same as [{ name, title }] (the account's title in that LLC or trust; the old FLIPPER TITLE for the old FLIPPER LLC)
function holdings_(raw, legacy, legacyTitle) {
  let list;
  try { list = JSON.parse(String(raw || '').trim() || 'null'); } catch (e) { list = null; }
  if (!Array.isArray(list)) list = legacy ? [{ NAME: legacy, TITLE: legacyTitle }] : [];
  return list.map(x => ({ name: String((x && x.NAME) || '').trim(), title: String((x && x.TITLE) || '').trim() })).filter(h => h.name);
}
// Seller Net: who's selling. SELLER TYPE 'Individual(s)' (or blank), or 'LLC' with LLC NAME / 'Trust' with TRUST NAME:
// one every seller has in their own LLCs or Trusts.
const SELLER_ENTITY_NAME_COLUMN = { LLC: 'LLC NAME', Trust: 'TRUST NAME' };
// TRUE when the buyer is paying cash (no loan)
const PAGE_CASH_COLUMN = 'CASH PURCHASE';

// How often HOA dues are paid (HOA PRIMARY / MASTER DUES INTERVAL)
const HOA_DUES_INTERVALS = ['Monthly', 'Quarterly', 'Bi-Annually', 'Annually'];
// PAGES columns admins can edit from the page's Settings card, and the kind of value each one takes:
//   money / int: whole numbers (no commas)   rate: a decimal like 0.03 for 3%   bool: TRUE / FALSE
//   date: m/d/yyyy   payer: Buyer or Seller   text: any short text   [list]: one of those values
//   cents: a number that may have up to 2 decimals (like 2.5 baths)
const PAGE_SETTING_FIELDS = {
  'PURCHASE PRICE': 'money', 'LIST PRICE': 'money', 'LIST DATE': 'date', 'REHAB FINISHED DATE': 'date', 'LISTING DESCRIPTION': 'paragraphs', 'SELLER CREDIT': 'rate', 'PROPERTY TYPE': ['Single Family', 'Townhome', 'Condo', 'Manufactured'],
  'SQFT': 'int', 'BEDS': 'int', 'BATHS': 'cents', 'YEAR BUILT': 'int', 'HAS POOL': 'bool', 'YEARLY TAXES': 'money',
  'CENSUS DESIGNATION': ['Low', 'Moderate', 'Middle', 'Upper'], 'OFFER ACCEPTANCE DATE': 'date', 'ESCROW DURATION': 'int',
  'EARNEST MONEY DEPOSIT': 'money', 'GIFT FUNDS': 'money',
  'RETAIL LTV': 'rate', 'LENDER POINTS PURCHASED': 'rate', 'PREPAID MI APPLIED': 'bool',
  // A conventional loan's mortgage insurance paid once at closing (an estimate from the annual premium) instead of monthly
  'MI PAID UPFRONT': 'bool',
  'ESCROW FEE RATE': 'rate', 'OWNERS TITLE RATE': 'rate', 'ALTA TITLE RATE': 'rate', 'HOMEOWNERS INSURANCE RATE': 'rate',
  // Title & Escrow: the title company (a titleCompanies document ID; blank uses the three rates above) and this sale's details
  'TITLE COMPANY': 'id', 'SALE TYPE': ['Standard', 'Short Sale', 'REO'],
  // The property's last owner's title policy: when it was issued and which title company insured it (a titleCompanies
  // document ID), for the companies' Prior Policy discounts (they apply on their own; see /title-fees.js)
  'PRIOR POLICY DATE': 'date', 'PRIOR POLICY INSURER': 'id',
  // Seller Net: what the title company's other fees follow (their WHEN; see /title-fees.js feeApplies). FOREIGN SELLER
  // and HAS SEPTIC are Global Settings; HOLDBACK AMOUNT is dollars held back in escrow (0: none)
  // SEWER SYSTEM (a Global Setting) replaces HAS SEPTIC, still read on a page without it: anything but Sewer gets the septic fee
  'SEWER SYSTEM': ['Sewer', 'Septic', 'Alternate System'],
  // WATER WELL (a Global Setting, from Redfin's water source when it says): with Yes, each version's WELL TRANSFER FEE,
  // its STATUS and who pays it (a Flip's sale: SALE WELL TRANSFER FEE ...)
  'WATER WELL': ['Yes', 'No'], 'WELL TRANSFER FEE': 'money', 'WELL TRANSFER FEE STATUS': ['Estimated', 'Final'], 'WHO PAYS WELL TRANSFER FEE': 'payer',
  'FOREIGN SELLER': 'bool', 'HAS SEPTIC': 'bool', '1031 EXCHANGE': 'bool', 'HOLDBACK AMOUNT': 'money', 'ELECTRONIC SERVICE': 'bool',
  // Seller Net: what the sellers also qualify as, for the title company's discounts (they replace CLIENT QUALIFIES AS
  // there, still read while they're blank): SELLER NON PROFIT (a Global Setting) and CORPORATE RELOCATION
  'SELLER NON PROFIT': 'bool', 'CORPORATE RELOCATION': 'bool',
  // Both page types: the clients certify they're investors (for a title company's Investor discount with the certify rule)
  'SELF CERTIFIED INVESTOR': 'bool',
  // Seller Net: Cash when the buyer pays cash (the Buyer Inputs' Loan Product picker); otherwise blank, and the buyer's
  // loan product decides the loan type. Older pages can still have one of the others.
  'BUYER FINANCING': ['Fixed Rate Loan', 'Adjustable Rate Loan', 'VA Loan', 'Cash'], 'SECOND LOAN AMOUNT': 'money',
  // Buyer Breakdown: the down payment assistance loan (a Down Payment Assistance product, by name) and its amount as a
  // share of the price (a product the client can't adjust always uses its own)
  'SECOND LOAN PRODUCT': 'text', 'SECOND LOAN LTV': 'rate',
  // (a product that's a flat dollar amount the client can adjust: the amount they're using, up to the product's)
  'SECOND LOAN DOLLAR AMOUNT': 'money',
  // Lender fee amounts typed in for this page instead of the loan product's (see the feeOverrides kind)
  'LENDER FEE OVERRIDES': 'feeOverrides',
  'WHO PAYS OWNERS POLICY': 'payer', 'OWNERS TITLE DISCOUNT': 'text', 'SELLER ESCROW DISCOUNT': 'text', 'BUYER ESCROW DISCOUNT': 'text',
  'FINCEN REPORT': 'bool', 'EXTRA TITLE FEES': 'list',
  // Seller Net's Buyer Inputs (the buyer's side of the escrow breakdown): the loan product by name and the buyer's credit
  // score; the rest are the Buyer Breakdown's own columns (RETAIL LTV, EARNEST MONEY DEPOSIT, ...)
  'BUYER LOAN PRODUCT': 'text', 'BUYER CREDIT SCORE': 'int',
  // A Hard Money loan (Buyer Breakdown, or Seller Net's buyer; see /hard-money.js and FLIP-SPEC.md): the rehab budget and
  // after repair value; the as-is value (blank: the price), the loan amount (blank: the largest the limits allow), the
  // reserve's months (blank: the product's term), whether the reserve is figured on the full loan (blank: yes), how many
  // draws to hold the draw fees back for, and the buyer's liquidity (blank: $0)
  'HM REHAB BUDGET': 'money', 'HM AFTER REPAIR VALUE': 'money', 'HM AS IS VALUE': 'money', 'HM LOAN AMOUNT': 'money',
  'HM RESERVE MONTHS': 'int', 'HM RESERVE ON FULL LOAN': 'bool', 'HM EXPECTED DRAWS': 'int', 'HM LIQUIDITY': 'money',
  // What the client sees: the seller's side only (the buyer's side is an admin-only card), or both sides (blank)
  'CLIENT VIEW': ['Seller Only', 'Both Sides'],
  // Title company discounts: what the page's client (the buyer on a Buyer Breakdown, the seller on a Seller Net) also
  // qualifies as (Church / Non-Profit, Corporate Relocation; their professions, groups and real estate owned count on
  // their own). Seller Net: the expected buyer's Professions & Groups (BUYER PROFESSION GROUPS) and what they also
  // qualify as (BUYER ALSO QUALIFIES AS), from the Buyer Inputs; BUYER QUALIFIES AS is the old single setting they
  // replace (still read on a page with neither, and cleared when they're saved)
  'CLIENT QUALIFIES AS': 'list', 'BUYER QUALIFIES AS': 'list', 'BUYER PROFESSION GROUPS': 'list', 'BUYER ALSO QUALIFIES AS': 'list',
  // Buyer Breakdown: Buyer Type (checked against the buyers' own LLCs and trusts when saved)
  'BUYER ENTITY TYPE': BUYER_ENTITY_TYPES, 'BUYER ENTITY NAME': 'text',
  // The purchase's loan product, and (Buyer Breakdown, once it's under contract) its frozen interest rate
  'RETAIL LOAN PRODUCT NAME': 'text', 'RETAIL LOAN PRODUCT ID': 'text', 'LOCKED INTEREST RATE': 'rate',
  // Flip: the Draws card's original draw items (JSON [{ ID, NAME, AMOUNT }], saved from the Draws card: saveFlip_) and the
  // lender's fee per draw (blank: the loan product's; a Purchase Setting). Both part of the purchase.
  'FLIP DRAW ITEMS': 'drawItems', 'FLIP DRAW FEE': 'money',
  // Flip: the escrow lines saved once the purchase went through (ESCROW LINES) and, at Closed, the sale's (SALE ESCROW LINES;
  // a Seller Net's and a Buyer Breakdown's are their ESCROW LINES),
  // in place of the ones the page works out (saveFlipLines_ saves the first copy; admins edit them in the settings)
  'ESCROW LINES': 'escrowLines',
  'HOA TRANSFER FEE': 'money', 'WHO PAYS TRANSFER FEE': 'payer', 'HOA CAP FEE': 'money', 'WHO PAYS CAP FEE': 'payer',
  'HOA DISCLOSURE FEE': 'money', 'HOA OTHER FEE': 'money', 'WHO PAYS OTHER FEE': 'payer',
  // HOA Other Fees: Yes / No, then each fee's name, amount and who pays it (replacing the single HOA OTHER FEE above,
  // which is still read on a page without a list)
  'HAS HOA OTHER FEES': ['Yes', 'No'], 'HOA OTHER FEES': 'feeLines',
  // Seller Net: the seller's Other Fees (Miscellaneous): Yes / No, then each fee's name and amount (the seller pays them)
  'HAS SELLER OTHER FEES': ['Yes', 'No'], 'SELLER OTHER FEES': 'feeLines',
  'HOA PRIMARY MONTHLY DUES': 'money', 'HOA MASTER MONTHLY DUES': 'money',
  // HOA dues: how often each is paid (its amount is per payment; blank: Monthly), and the months of dues the HOA collects
  // ahead at closing (at both associations' dues) and who pays them
  'HOA PRIMARY DUES INTERVAL': HOA_DUES_INTERVALS, 'HOA MASTER DUES INTERVAL': HOA_DUES_INTERVALS,
  'HOA PREPAID DUES MONTHS': 'int', 'WHO PAYS PREPAID DUES': 'payer',
  // (since December 2026, in Global Settings' HOA Primary and HOA Master Settings: each association's fees, every amount
  // required, 0 for none. HOA OTHER FEE is one amount again; HOA OTHER FEES, HOA PREPAID DUES MONTHS and WHO PAYS PREPAID
  // DUES are no longer used. Prepaid dues are always paid by the buyer: months of that association's dues, or dollars.)
  ...Object.fromEntries(['HOA MASTER TRANSFER FEE', 'HOA MASTER CAP FEE', 'HOA MASTER DISCLOSURE FEE', 'HOA MASTER OTHER FEE',
    'HOA PRIMARY PREPAID DUES $', 'HOA MASTER PREPAID DUES $'].map(c => [c, 'money'])),
  ...Object.fromEntries(['HOA OTHER FEE', 'HOA MASTER TRANSFER FEE', 'HOA MASTER CAP FEE', 'HOA MASTER DISCLOSURE FEE', 'HOA MASTER OTHER FEE',
    'HOA PRIMARY PREPAID DUES', 'HOA MASTER PREPAID DUES'].map(c => [c + ' STATUS', ['Estimated', 'Final']])),
  'HAS HOA MASTER OTHER FEES': ['Yes', 'No'],
  'HOA PRIMARY PREPAID DUES TYPE': ['Months', '$'], 'HOA MASTER PREPAID DUES TYPE': ['Months', '$'],
  'HOA PRIMARY PREPAID DUES MONTHS': 'int', 'HOA MASTER PREPAID DUES MONTHS': 'int',
  // (each association's name and phone, and its management company's when it has one; phones: 10 digits)
  ...Object.fromEntries(['', 'MASTER '].flatMap(m => [['HOA ' + m + 'NAME', 'text'], ['HOA ' + m + 'PHONE', 'phone'], ['HAS HOA ' + m + 'MANAGEMENT COMPANY', ['Yes', 'No']],
    ['HOA ' + m + 'MANAGEMENT COMPANY NAME', 'text'], ['HOA ' + m + 'MANAGEMENT COMPANY PHONE', 'phone']])),
  'BUYERS AGENT COMMISSION %': 'rate', 'BUYERS AGENT COMMISSION $': 'money',
  // (a percent or a dollar amount, never both: SELLER PAID BUYER COMMISSION TYPE says which)
  'SELLER PAID BUYER COMMISSION TYPE': ['%', '$'], 'SELLER PAID BUYER COMMISSION %': 'rate', 'SELLER PAID BUYER COMMISSION $': 'money',
  'HOME INSPECTOR': 'text', 'HOME INSPECTOR POOL': 'bool', 'HOME INSPECTOR SEWER': 'bool', 'HOME INSPECTOR TERMITE': 'bool',
  'SEWER INSPECTOR': 'text', 'TERMITE INSPECTOR': 'text',
  // Seller Net pages: the seller's loan payoff and the listing agent's commission
  'ORIGINAL LOAN AMOUNT': 'money', 'ORIGINAL LOAN DATE': 'date', 'LOAN INTEREST RATE': 'rate', 'LOAN TERM MONTHS': 'int',
  // The agent's guess at the rate, used until the seller enters LOAN INTEREST RATE
  'ESTIMATED INTEREST RATE': 'rate',
  'LOAN PRINCIPAL BALANCE': 'money', 'PRINCIPAL LOAN BALANCE DATE': 'date',
  'LOAN TYPE': ['Conventional', 'FHA', 'VA', 'DSCR', 'Hard Money', 'Jumbo', 'Other', 'No Loan'],
  'ORIGINAL PREPAID MORTGAGE INSURANCE': 'money',
  'PREPAYMENT PENALTY': ['Yes', 'No', 'Unknown'],
  'PREPAYMENT PENALTY TYPE': ['Percent Of Loan Amount', 'Flat Dollar Amount', 'Both', 'Unknown'],
  'OUTSTANDING CONSTRUCTION HOLDBACK': 'money', 'OUTSTANDING INTEREST RESERVE': 'money', 'OUTSTANDING DRAW FEE HOLDBACK': 'money',
  'DRAW FEE HOLDBACK': 'money', 'OTHER HOLDBACK': 'money',
  // Hard Money: the lender's other holdbacks, Yes / No and then each one's name and amount (replacing DRAW FEE HOLDBACK and
  // OTHER HOLDBACK above, still read on a page without a list)
  'HAS OTHER HOLDBACKS': ['Yes', 'No'], 'OTHER HOLDBACKS': 'feeLines',
  // DSCR: an interest only period; whether the loan comes due when it ends; if not, how long it lasts (in months)
  'INTEREST ONLY PERIOD': ['Yes', 'No'], 'DUE AFTER INTEREST ONLY': ['Yes', 'No'], 'INTEREST ONLY MONTHS': 'int',
  // Seller Net: the days a year's interest is split into for a day's interest (Remaining Interest); blank: by the loan type
  // (360 for DSCR and Hard Money, 365 for the rest)
  'DAILY INTEREST BASIS': ['365', '360'],
  // Seller Net: the questions the seller has answered that the agent also asks (CLIENT_LOCK_FIELDS: the agent's copy is
  // locked to the seller's answer), joined by " | "
  'CLIENT ANSWERED': 'list',
  // Seller Net: whether each fee is an estimate or the final amount, and whether there's an HOA / master association
  'RECORDING FEE STATUS': ['Estimated', 'Final'], 'PAYOFF STATEMENT FEE STATUS': ['Estimated', 'Final'],
  'OTHER LOAN PAYOFF FEES STATUS': ['Estimated', 'Final'], 'HOA TRANSFER FEE STATUS': ['Estimated', 'Final'],
  'HOA CAP FEE STATUS': ['Estimated', 'Final'], 'HOA DISCLOSURE FEE STATUS': ['Estimated', 'Final'],
  'HOA PRIMARY MONTHLY DUES STATUS': ['Estimated', 'Final'], 'HOA MASTER MONTHLY DUES STATUS': ['Estimated', 'Final'],
  'HAS HOA': ['Yes', 'No'], 'HAS MASTER ASSOCIATION': ['Yes', 'No'],
  'RECORDING FEE': 'money', 'PAYOFF STATEMENT FEE': 'money',
  'PREPAYMENT PENALTY %': 'rate', 'PREPAYMENT PENALTY $': 'money',
  'OTHER LOAN PAYOFF FEES %': 'rate', 'OTHER LOAN PAYOFF FEES $': 'money',
  // Seller Net: Other Loan Payoff Fees as lines (each name, amount and Estimated / Final), replacing the % and $ above (still
  // read on a page without a list)
  'HAS OTHER LOAN PAYOFF FEES': ['Yes', 'No'], 'OTHER LOAN PAYOFF FEES': 'feeLines',
  // (a percent or a dollar amount, never both: the TYPE says which; saved before there was one, the amount says)
  'LISTING AGENT COMMISSION TYPE': ['%', '$'], 'LISTING AGENT COMMISSION %': 'rate', 'LISTING AGENT COMMISSION $': 'money',
  // Added to the listing commission when the expected buyer is unrepresented (BUYER UNREPRESENTED Yes: no buyer's agent
  // commission then), a percent or a dollar amount
  'UNREPRESENTED BUYER COMMISSION ADDON TYPE': ['%', '$'], 'UNREPRESENTED BUYER COMMISSION ADDON %': 'rate', 'UNREPRESENTED BUYER COMMISSION ADDON $': 'money',
  'BUYER UNREPRESENTED': ['Yes', 'No'],
  // Commission Credit To Client, credited to the client out of the agent's split (a Seller Net's listing commission, a
  // Buyer Breakdown's or a Flip purchase's buyer's agent commission): a percent of that split (%: 1 credits all of it) or a
  // dollar amount ($)
  'COMMISSION CREDIT TYPE': ['%', '$'], 'COMMISSION CREDIT %': 'rate', 'COMMISSION CREDIT $': 'money',
  // Flip bought with a mortgage: its monthly payments (the Financing card) are the full payment (blank too), or just the
  // principal, interest and mortgage insurance. Like the rest of the purchase: each version's own until it's bought.
  'MONTHLY PAYMENT TYPE': ['Full Payment', 'Principal, Interest & MI'],
  'LISTING STATUS': [...new Set(['Nurturing', 'Searching', 'Under Contract For Purchase', 'Building', 'Prelisting', 'Listed', 'Under Contract', 'Closed'])],
  // Seller Net: who is selling (each seller's signer title comes from their own profile)
  'SELLER TYPE': ['Individual(s)', 'LLC', 'Trust'], 'LLC NAME': 'text', 'TRUST NAME': 'text',
  // The property's legal description, APN and county (Global Settings, every page type; COUNTY and APN are looked up when
  // the page is made)
  'LEGAL DESCRIPTION': 'paragraphs', 'APN': 'text', 'COUNTY': 'text',
  // Buyer Breakdown's Offer Settings (for the contracts made from templates): the sellers' names (JSON list); how the earnest
  // money is paid (Other: its details); possession (Other: the date); the Additional Property the buyer gets (see the
  // propertyItems kind); solar; the title company's office and escrow officer (their IDs in the TITLE COMPANY's OFFICES);
  // the seller type (LLC or Trust: its name, pasted as the Seller Names); the inspection period (Other: its days)
  // (OFFER SELLER TYPE: not Seller Net's own SELLER TYPE, which is its sellers' LLC or trust from their profiles)
  // the seller is on the contracts (INCLUDE SELLER; No: no seller names or type, and a template pasting them can't be generated)
  'INCLUDE SELLER': ['Yes', 'No'], 'SELLER NAMES': 'names', 'OFFER SELLER TYPE': ['Individual(s)', 'LLC', 'Trust'], 'OFFER SELLER ENTITY NAME': 'text',
  'INSPECTION PERIOD': ['Default', 'Other'], 'INSPECTION DAYS': 'days',
  'EARNEST MONEY FORM': ['Personal Check', 'Wire Transfer', 'Other'], 'EARNEST MONEY OTHER': 'text',
  'POSSESSION': ['Close Of Escrow', 'Other'], 'POSSESSION DATE': 'date', 'ADDITIONAL PROPERTY': 'propertyItems', 'SOLAR': ['Yes', 'No'],
  // (with HOA: the seller's HOA Addendum has come in; its copy is a document, HOA RECEIVED, uploaded with Purchase Settings)
  'RECEIVED HOA ADDENDUM': ['Yes', 'No'],
  'TITLE OFFICE': 'id', 'ESCROW OFFICER': 'id',
  // Seller Net's and a Flip sale's Listing Package (for the listing agreement made from templates; a Flip's are SALE ...):
  // when the listing goes live (Future Date: the page's LIST DATE; LIVE DATE FUTURE is no longer used); whether the broker may represent buyers too; a retainer (its
  // amount, and whether it's credited against the commission); consent to communicate compensation; the Additional Property
  // and SOLAR (Yes: SOLAR OWNERSHIP) as on the Offer Package; LEASED ITEMS (the ones checked, " | ") and LEASED ITEMS OTHER
  // (JSON list, up to 10); FIXTURES NOT INCLUDED (JSON list, up to 20); and what the seller allows
  'LIVE DATE': ['Today', 'TBD', 'Future Date'], 'LIVE DATE FUTURE': 'date', 'BROKER MAY REPRESENT BUYERS': ['Yes', 'No'],
  'RETAINER': ['Yes', 'No'], 'RETAINER AMOUNT': 'money', 'RETAINER CREDITED': ['Yes', 'No'], 'CONSENT TO COMMUNICATE COMPENSATION': ['Yes', 'No'],
  'SOLAR OWNERSHIP': ['Leased', 'Owned'], 'LEASED ITEMS': 'list', 'LEASED ITEMS OTHER': 'names', 'FIXTURES NOT INCLUDED': 'names20',
  'SIGNS ALLOWED': ['Yes', 'No'], 'PHOTOS ALLOWED': ['Yes', 'No'], 'LOCKBOX ALLOWED': ['Yes', 'No'], 'DISCLOSE OFFERS': ['Yes', 'No'], 'BACKUP OFFERS': ['Yes', 'No'],
  'ALLOWED TO WITHHOLD VERBAL OFFERS': ['Yes', 'No'],
  // The values and conditions changed from Executed Settings, in the order they were changed (" | "; a Flip's sale: SALE ...)
  'CHANGE ORDER': 'list',
  // when the listing agreement expires (3 to 12 months from the day it's made, at that month's end; Other: LISTING
  // EXPIRATION DATE)
  'LISTING EXPIRATION': ['3 Months', '6 Months', '9 Months', '12 Months', 'Other'], 'LISTING EXPIRATION DATE': 'date',
  // Every side's custom Additional Terms (JSON list, up to 20 of 500 characters; a Flip's sale: SALE ADDITIONAL TERMS)
  'ADDITIONAL TERMS': 'terms',
  // Offer Received (each version's: a Seller Net's, a Flip's sale's SALE ...): its own custom Additional Terms, and its
  // CHANGE ORDER
  'OFFER ADDITIONAL TERMS': 'terms', 'OFFER CHANGE ORDER': 'list',
};

// Each page type's own LISTING STATUS list (a Flip page: looking to buy, buying, rehabbing, then selling). A Buyer Breakdown's
// is its purchase's (blank: Shopping).
const LISTING_STATUS_LISTS = {
  'buyer breakdown': ['Shopping', 'Under Contract', 'Closed'],
  'seller net': ['Nurturing', 'Prelisting', 'Listed', 'Under Contract', 'Closed'],
  'flip': ['Searching', 'Under Contract For Purchase', 'Building', 'Prelisting', 'Listed', 'Under Contract', 'Closed'],
};
const pageTypeOf_ = p => String(p['PAGE TYPE'] || '').trim().toLowerCase();
// Every type's versions share Global Settings (versionKey_); Seller Net and Flip pages have a listing too (Listing Settings)
const hasListing_ = p => ['seller net', 'flip'].includes(pageTypeOf_(p));

const PROPERTY_ITEMS = ['REFRIGERATOR', 'WASHER', 'DRYER', 'SPA', 'OTHER 1', 'OTHER 2'];

// Checks one submitted setting. Returns the value to write, or null if it isn't allowed. Blank is always allowed.
export function cleanSetting_(kind, value) {
  const raw = String(value === null || value === undefined ? '' : value).trim();
  if (raw === '') return '';
  if (Array.isArray(kind)) return kind.filter(k => k.toLowerCase() === raw.toLowerCase())[0] || null;
  if (kind === 'bool') return /^true$/i.test(raw) ? true : /^false$/i.test(raw) ? false : null;
  if (kind === 'payer') return /^buyer$/i.test(raw) ? 'Buyer' : /^seller$/i.test(raw) ? 'Seller' : null;
  if (kind === 'text') return cleanText_(raw, 100);
  // A phone number: its 10 digits
  if (kind === 'phone') { const d = raw.replace(/\D/g, '').replace(/^1(?=\d{10}$)/, ''); return d.length === 10 ? d : null; }
  // A long text with line breaks (the Listing Description): each line tidied, at most one blank line in a row
  if (kind === 'paragraphs') {
    return raw.replace(/\r\n?/g, '\n').split('\n').map(l => l.replace(/\s+/g, ' ').trim()).join('\n')
      .replace(/\n{3,}/g, '\n\n').replace(/^[=+\-@]+/, '').trim().slice(0, 5000);
  }
  // A document ID, or a list of names joined by " | "
  if (kind === 'id') return /^[A-Za-z0-9_-]{1,64}$/.test(raw) ? raw : null;
  if (kind === 'list') return cleanText_(raw, 1000);
  // Additional Terms: JSON [terms] (up to 20, each at most 500 characters, none blank)
  if (kind === 'terms') {
    const list = parseJson_(raw, null);
    if (!Array.isArray(list) || list.length > 20 || list.some(t => typeof t !== 'string' || t.length > 500)) return null;
    const out = list.map(t => t.replace(/\s+/g, ' ').trim());
    return out.every(Boolean) ? JSON.stringify(out) : null;
  }
  // Names: JSON [names] (up to 10, names20: 20, none blank)
  if (kind === 'names' || kind === 'names20') {
    const list = parseJson_(raw, null);
    if (!Array.isArray(list) || list.length > (kind === 'names' ? 10 : 20)) return null;
    const out = list.map(n => cleanText_(n, 100));
    return out.every(Boolean) ? JSON.stringify(out) : null;
  }
  // Offer Settings' Additional Property: JSON [{ ITEM, NAME (the Other items only), DESCRIPTION }], the checked items in
  // PROPERTY_ITEMS' order, each at most once, every one described
  if (kind === 'propertyItems') {
    const list = parseJson_(raw, null);
    if (!Array.isArray(list)) return null;
    const out = [];
    for (const item of PROPERTY_ITEMS) {
      const found = list.filter(x => x && x.ITEM === item);
      if (found.length > 1) return null;
      if (!found.length) continue;
      const description = cleanText_(found[0].DESCRIPTION, 300);
      const name = item.startsWith('OTHER') ? cleanText_(found[0].NAME, 100) : '';
      if (!description || (item.startsWith('OTHER') && !name)) return null;
      out.push({ ITEM: item, ...(name ? { NAME: name } : {}), DESCRIPTION: description });
    }
    return out.length === list.length ? JSON.stringify(out) : null;
  }
  // A loan product's added lender fees: JSON [{ NAME, AMOUNT }] (up to 30, each named, $0 to $100,000,000)
  if (kind === 'fees') {
    let list;
    try { list = JSON.parse(raw); } catch (e) { return null; }
    if (!Array.isArray(list) || list.length > 30) return null;
    const out = [];
    for (const f of list) {
      const name = cleanText_(f && f.NAME, 100);
      const amount = Number(f && f.AMOUNT);
      if (!name || !isFinite(amount) || amount < 0 || amount > 100000000) return null;
      out.push({ NAME: name, AMOUNT: Math.round(amount * 100) / 100 });
    }
    return JSON.stringify(out);
  }
  // A page's fee lines (HOA other fees, the seller's other fees, other loan payoff fees): JSON [{ NAME, AMOUNT, PAYER,
  // STATUS }] (up to 30, each named, $0 to $100,000,000, paid by the Buyer, the Seller or blank, Estimated, Final or blank)
  // Flip: the original draw items, [{ ID, NAME, AMOUNT }] (up to 50, each named, $0 to $100,000,000)
  if (kind === 'drawItems') {
    let list;
    try { list = JSON.parse(raw); } catch (e) { return null; }
    if (!Array.isArray(list) || list.length > 50) return null;
    const out = [];
    for (const f of list) {
      const id = cleanSetting_('id', f && f.ID);
      const name = cleanText_(f && f.NAME, 100);
      const amount = Number(f && f.AMOUNT);
      if (!id || !name || !isFinite(amount) || amount < 0 || amount > 100000000 || out.some(x => x.ID === id)) return null;
      out.push({ ID: id, NAME: name, AMOUNT: Math.round(amount * 100) / 100 });
    }
    return JSON.stringify(out);
  }
  // A Flip's saved escrow lines: JSON [{ SECTION, LABEL, AMOUNT (signed, as the breakdown shows it), NOTE?, KIND? }] (up to
  // 100, each in one of the breakdown's sections and named, -$100,000,000 to $100,000,000; KIND: dpa or financed)
  if (kind === 'escrowLines') {
    let list;
    try { list = JSON.parse(raw); } catch (e) { return null; }
    if (!Array.isArray(list) || list.length > 100) return null;
    const out = [];
    for (const l of list) {
      const section = ['Financial', 'Prorations', 'Loan', 'Payoffs', 'Title', 'Miscellaneous'].find(x => x === (l && l.SECTION));
      const label = cleanText_(l && l.LABEL, 100);
      const amount = Number(l && l.AMOUNT);
      const note = cleanText_((l && l.NOTE) || '', 300);
      const k = (l && l.KIND) || '';
      if (!section || !label || !isFinite(amount) || Math.abs(amount) > 100000000 || (k && !['dpa', 'financed'].includes(k))) return null;
      out.push({ SECTION: section, LABEL: label, AMOUNT: Math.round(amount * 100) / 100, ...(note ? { NOTE: note } : {}), ...(k ? { KIND: k } : {}) });
    }
    return JSON.stringify(out);
  }
  if (kind === 'feeLines') {
    let list;
    try { list = JSON.parse(raw); } catch (e) { return null; }
    if (!Array.isArray(list) || list.length > 30) return null;
    const out = [];
    for (const f of list) {
      const name = cleanText_(f && f.NAME, 100);
      const amount = Number(f && f.AMOUNT);
      const payer = cleanSetting_('payer', f && f.PAYER);
      const status = cleanSetting_(['Estimated', 'Final'], f && f.STATUS);
      if (!name || !isFinite(amount) || amount < 0 || amount > 100000000 || payer === null || status === null) return null;
      out.push({ NAME: name, AMOUNT: Math.round(amount * 100) / 100, ...(payer ? { PAYER: payer } : {}), ...(status ? { STATUS: status } : {}) });
    }
    return JSON.stringify(out);
  }
  // A loan product's 27 quoted rates: JSON { QUOTES: [27 decimals, each over 0 and at most 100%] }. TODAY (today's interest
  // rate when they were quoted) is set by stampRateQuotes_, not taken from the form.
  if (kind === 'quotes') {
    let v;
    try { v = JSON.parse(raw); } catch (e) { return null; }
    if (!v || !Array.isArray(v.QUOTES) || v.QUOTES.length !== 27) return null;
    const quotes = v.QUOTES.map(Number);
    if (quotes.some(q => !isFinite(q) || q <= 0 || q > 1)) return null;
    return JSON.stringify({ QUOTES: quotes.map(q => Math.round(q * 1e6) / 1e6) });
  }
  // A loan product's rate buydown quotes: JSON { QUOTES: [the rate with 1%, 2%, 3% and 4% of the loan in points, each over
  // 0 and at most 100%] }. More points can't make the rate higher.
  if (kind === 'buydown') {
    let v;
    try { v = JSON.parse(raw); } catch (e) { return null; }
    if (!v || !Array.isArray(v.QUOTES) || v.QUOTES.length !== 4) return null;
    const quotes = v.QUOTES.map(q => Math.round(Number(q) * 1e6) / 1e6);
    if (quotes.some((q, i) => !isFinite(q) || q <= 0 || q > 1 || (i > 0 && q > quotes[i - 1]))) return null;
    return JSON.stringify({ QUOTES: quotes });
  }
  // A loan product's 27 annual mortgage insurance premiums: JSON { QUOTES: [27 decimals, each 0 to 10%] } (see
  // /mortgage-insurance.js)
  if (kind === 'miQuotes') {
    let v;
    try { v = JSON.parse(raw); } catch (e) { return null; }
    if (!v || !Array.isArray(v.QUOTES) || v.QUOTES.length !== 27) return null;
    const quotes = v.QUOTES.map(q => Math.round(Number(q) * 1e6) / 1e6);
    if (quotes.some(q => !isFinite(q) || q < 0 || q > 0.1)) return null;
    return JSON.stringify({ QUOTES: quotes });
  }
  // A Down Payment Assistance product's professions / groups: JSON [names from DPA_GROUPS] (at least one), saved in
  // DPA_GROUPS' order
  if (kind === 'groups') {
    let list;
    try { list = JSON.parse(raw); } catch (e) { return null; }
    if (!Array.isArray(list) || !list.length || list.some(g => !DPA_GROUPS.includes(g))) return null;
    return JSON.stringify(DPA_GROUPS.filter(g => list.includes(g)));
  }
  // A Down Payment Assistance product's qualifications: JSON [{ TYPE, VALUE }] ("[]" for none), each of
  // DPA_QUALIFICATION_TYPES at most once: an income limit or home price maximum (dollars over 0), census designations
  // (a list from DPA_CENSUS), a minimum credit score (300-850), first-time homebuyer (whole years without a home, 1-99)
  // or a homebuyer education class (no VALUE). Saved in DPA_QUALIFICATION_TYPES' order.
  if (kind === 'dpaQuals') {
    let list;
    try { list = JSON.parse(raw); } catch (e) { return null; }
    const order = Object.keys(DPA_QUALIFICATION_TYPES);
    if (!Array.isArray(list) || list.length > order.length) return null;
    const out = [];
    for (const q of list) {
      const type = String((q && q.TYPE) || '').trim();
      const input = DPA_QUALIFICATION_TYPES[type];
      if (!input || out.some(o => o.TYPE === type)) return null;
      if (input === 'none') { out.push({ TYPE: type }); continue; }
      if (input === 'census') {
        const v = q.VALUE;
        if (!Array.isArray(v) || !v.length || v.some(d => !DPA_CENSUS.includes(d))) return null;
        out.push({ TYPE: type, VALUE: DPA_CENSUS.filter(d => v.includes(d)) });
        continue;
      }
      const n = Number(q.VALUE);
      const ok = input === 'score' ? Number.isInteger(n) && n >= 300 && n <= 850
        : input === 'years' ? Number.isInteger(n) && n >= 1 && n <= 99 : n > 0 && n <= 100000000;
      if (!ok) return null;
      out.push({ TYPE: type, VALUE: input === 'money' ? Math.round(n) : n });
    }
    return JSON.stringify(out.sort((a, b) => order.indexOf(a.TYPE) - order.indexOf(b.TYPE)));
  }
  // A page's lender fee amounts used instead of its loan product's: JSON { fee: amount } (the fee: a loan product fee
  // column such as "APPRAISAL DEPOSIT", or "OTHER: " + one of the product's added fees' names; up to 40, each $0 to
  // $100,000,000 with cents). None left: blank.
  if (kind === 'feeOverrides') {
    let o;
    try { o = JSON.parse(raw); } catch (e) { return null; }
    if (!o || typeof o !== 'object' || Array.isArray(o) || Object.keys(o).length > 40) return null;
    const out = {};
    for (const k of Object.keys(o)) {
      const key = cleanText_(k, 110);
      const n = Number(o[k]);
      if (!key || o[k] === '' || o[k] === null || !isFinite(n) || n < 0 || n > 100000000) return null;
      out[key] = Math.round(n * 100) / 100;
    }
    return Object.keys(out).length ? JSON.stringify(out) : '';
  }
  // A loan product's lender credits: JSON [{ NAME, WHEN, VALUE, TYPE, AMOUNT }] ("[]" for none; up to 20). Each is named;
  // WHEN is one of CREDIT_CONDITIONS, with the VALUE it needs (census designations or professions / groups: a list, at
  // least one; an income or price limit: dollars over 0; a credit score: 300-850; years without a home: 1-99; else none);
  // TYPE is one of CREDIT_TYPES, and AMOUNT is over 0 (a percent: a decimal up to 1; a flat amount: dollars with cents).
  if (kind === 'credits') {
    let list;
    try { list = JSON.parse(raw); } catch (e) { return null; }
    if (!Array.isArray(list) || list.length > 20) return null;
    const out = [];
    for (const c of list) {
      const name = cleanText_(c && c.NAME, 100);
      const when = String((c && c.WHEN) || '').trim();
      const input = CREDIT_CONDITIONS[when];
      const type = String((c && c.TYPE) || '').trim();
      const amount = Number(c && c.AMOUNT);
      if (!name || !input || !CREDIT_TYPES.includes(type) || !(amount > 0)) return null;
      if (type === 'Flat Dollar Amount' ? amount > 100000000 : amount > 1) return null;
      const credit = { NAME: name, WHEN: when };
      if (input === 'census' || input === 'groups') {
        const known = input === 'census' ? DPA_CENSUS : DPA_GROUPS;
        const v = c.VALUE;
        if (!Array.isArray(v) || !v.length || v.some(x => !known.includes(x))) return null;
        credit.VALUE = known.filter(x => v.includes(x));
      } else if (input !== 'none') {
        const n = Number(c.VALUE);
        const ok = input === 'score' ? Number.isInteger(n) && n >= 300 && n <= 850
          : input === 'years' ? Number.isInteger(n) && n >= 1 && n <= 99 : n > 0 && n <= 100000000;
        if (!ok) return null;
        credit.VALUE = input === 'money' ? Math.round(n) : n;
      }
      credit.TYPE = type;
      credit.AMOUNT = type === 'Flat Dollar Amount' ? Math.round(amount * 100) / 100 : Math.round(amount * 1e6) / 1e6;
      out.push(credit);
    }
    return JSON.stringify(out);
  }
  // A rate that may be negative (a second mortgage's markup from the first loan's rate: -100% to 100%)
  if (kind === 'signedRate') {
    const s = Number(raw.replace(/[%\s]/g, ''));
    return isFinite(s) && s >= -1 && s <= 1 ? Math.round(s * 1e6) / 1e6 : null;
  }
  // A number of days: a whole number from 1 to 365
  if (kind === 'days') return /^\d{1,3}$/.test(raw) && +raw >= 1 && +raw <= 365 ? +raw : null;
  // A credit score: a whole number from 300 to 850 (the lowest and highest possible)
  if (kind === 'score') return /^\d{3}$/.test(raw) && +raw >= 300 && +raw <= 850 ? +raw : null;
  // A loan product's max DTI tiers: JSON [{ SCORE, DTI, HOUSING }] (1 to 20, each credit score listed once, 300 to 850;
  // the max total and housing-only DTI each over 0 and at most 100%), saved lowest score first. Each tier applies from its
  // credit score up to the next tier's; the lowest also covers any score below it.
  if (kind === 'dtiTiers') {
    let list;
    try { list = JSON.parse(raw); } catch (e) { return null; }
    if (!Array.isArray(list) || !list.length || list.length > 20) return null;
    const out = [];
    for (const t of list) {
      const score = Number(t && t.SCORE), dti = Number(t && t.DTI);
      const housing = t && t.HOUSING !== undefined && t.HOUSING !== null && t.HOUSING !== '' ? Number(t.HOUSING) : dti;
      if (!Number.isInteger(score) || score < 300 || score > 850 || out.some(o => o.SCORE === score)) return null;
      if (!(dti > 0 && dti <= 1) || !(housing > 0 && housing <= 1)) return null;
      out.push({ SCORE: score, DTI: Math.round(dti * 1e6) / 1e6, HOUSING: Math.round(housing * 1e6) / 1e6 });
    }
    return JSON.stringify(out.sort((a, b) => a.SCORE - b.SCORE));
  }
  if (kind === 'date') {
    const m = raw.match(/^(\d{1,2})\/(\d{1,2})\/(\d{4})$/);
    return m && +m[1] >= 1 && +m[1] <= 12 && +m[2] >= 1 && +m[2] <= 31 ? (+m[1]) + '/' + (+m[2]) + '/' + m[3] : null;
  }
  const n = Number(raw.replace(/[$,\s]/g, ''));
  if (!isFinite(n) || n < 0) return null;
  if (kind === 'rate') return n <= 1 ? Math.round(n * 1e6) / 1e6 : null;
  if (kind === 'cents') return n <= 100000000 ? Math.round(n * 100) / 100 : null;
  // A match ratio (an Individual Development Account's "4 to 1"): over 0, up to 100, 2 decimals
  if (kind === 'ratio') return n > 0 && n <= 100 ? Math.round(n * 100) / 100 : null;
  return n <= 100000000 ? Math.round(n) : null;
}

// LOAN_PRODUCTS columns a lender fills in from the home page's My Loan Products card, in the form's order and sections.
// Kinds as for PAGE_SETTING_FIELDS (rate: a decimal like 0.03 for 3%; a list: one of those choices), plus cents: dollars
// that may have cents.
// ACCOUNT ID is always the lender's own and LENDER NAME is set from the lender (never asked); any other column that isn't
// listed here is asked as text under "Other".
// The form (loan-products.js) lays these out with its own yes/no questions and fills in every column before saving.
const LOAN_PRODUCT_TYPES = ['Conventional', 'FHA', 'VA', 'Jumbo', 'Non-Conforming', 'Down Payment Assistance', 'Hard Money Loan'];
// A Hard Money Loan (flips; see FLIP-SPEC.md and /hard-money.js) is asked only LOAN_HM_FIELDS and the questions its
// answers call for (hmAsked_), plus Property Types, Origination & Lender Credits, Lender Fees and MIN CREDIT SCORE; every
// other column is left blank. Any other product's HM_ONLY_FIELDS are blank.
const LOAN_HM = 'Hard Money Loan';
const LOAN_ROUNDINGS = ['No Rounding', 'Round Down', 'Round To Nearest', 'Round Up'];
const LIQUIDITY_TYPES = ['Dollar Amount', '% Of Cash To Close'];
const HM_ONLY_FIELDS = ['LOAN TERM MONTHS', 'MAX LTAIV', 'MAX LTC', 'MAX REHAB %', 'MAX LTARV', 'INTEREST RATE', 'DUTCH INTEREST',
  'INTEREST RESERVE ALLOWED', 'RESERVE DAILY BASIS', 'DRAW FEE', 'DRAW FEE HOLDBACK ALLOWED', 'LOAN ROUNDING', 'ROUND TO',
  'MIN EXPERIENCE', 'MIN EXPERIENCE YEARS', 'MIN LIQUIDITY TYPE', 'MIN LIQUIDITY $', 'MIN LIQUIDITY %'];
// (blank is allowed: only flips sold within this many years count toward MIN EXPERIENCE; blank: any time)
const HM_OPTIONAL_FIELDS = ['MIN EXPERIENCE YEARS'];
const LOAN_HM_FIELDS = ['LOAN PRODUCT NAME', 'PRODUCT TYPE', 'LOAN TERM MONTHS', 'MAX LTAIV', 'MAX LTC', 'MAX REHAB %', 'MAX LTARV',
  'MIN LOAN AMOUNT', 'MAX LOAN AMOUNT', 'MAX SELLER CREDIT %', 'INTEREST RATE', 'DUTCH INTEREST', 'INTEREST RESERVE ALLOWED',
  'DRAW FEE', 'DRAW FEE HOLDBACK ALLOWED', 'LOAN ROUNDING', 'MIN CREDIT SCORE', 'MIN EXPERIENCE', 'MIN EXPERIENCE YEARS', 'MIN LIQUIDITY TYPE',
  'ALLOW SINGLE FAMILY', 'ALLOW TOWNHOME', 'ALLOW CONDO', 'ALLOW MOBILE', 'ALLOW LAND',
  'ORIGINATION FEE %', 'ORIGINATION FEE $', 'LENDER CREDITS',
  'APPRAISAL FEE AT CLOSING', 'APPRAISAL DEPOSIT', 'APPRASIAL MANAGEMENT FEE', 'CREDIT REPORT FEE', 'FLOOD CERT FEE', 'TAX CERT FEE',
  'ATTORNEY REVIEW FEE', 'OTHER LENDER FEES'];
// The Hard Money questions its answers call for (get(column) → its submitted answer): the reserve's daily basis when an
// interest reserve is allowed, what the loan rounds to when it rounds, and the minimum liquidity in the form picked
function hmAsked_(get) {
  const is = (c, v) => String(get(c) || '').trim().toLowerCase() === v.toLowerCase();
  const asked = [];
  if (/^true$/i.test(String(get('INTEREST RESERVE ALLOWED') || '').trim())) asked.push('RESERVE DAILY BASIS');
  if (String(get('LOAN ROUNDING') || '').trim() && !is('LOAN ROUNDING', 'No Rounding')) asked.push('ROUND TO');
  asked.push(is('MIN LIQUIDITY TYPE', '% Of Cash To Close') ? 'MIN LIQUIDITY %' : 'MIN LIQUIDITY $');
  return asked;
}
// A Down Payment Assistance product is a second loan (or a grant) toward the down payment: it's asked only
// LOAN_DPA_FIELDS and the DPA_ONLY_FIELDS its answers call for (dpaAsked_); the rest are left blank. Any other product's
// SECOND LOAN ADJUSTABLE BY CLIENT and SECOND LOAN LTV MAX are FALSE / 0, and its DPA_ONLY_FIELDS blank.
const LOAN_DPA = 'Down Payment Assistance';
const LOAN_DPA_FIELDS = ['LOAN PRODUCT NAME', 'PRODUCT TYPE', 'SECOND LOAN ADJUSTABLE BY CLIENT', 'SILENT SECOND'];
// The lists the DPA questions choose from (the same as /dpa.js)
const DPA_LOAN_TYPES = ['Deferred Silent Second', 'Forgivable Silent Second', 'Second Mortgage', 'Grant'];
const DPA_GRANT_TYPES = ['Arizona Department of Housing', 'Individual Development Accounts', 'Profession/Group-Specific'];
const DPA_AMOUNT_TYPES = ['Percentage', 'Flat Dollar Amount'];
const DPA_GROUPS = ['Teacher', 'Firefighter', 'Law Enforcement', 'EMTs',
  'Healthcare Worker (Anyone employed by a healthcare provider)', 'Healthcare Worker (Any clinical role)',
  'Healthcare Professional (Qualified physician)', 'Active Military', 'Veteran (With benefits)', 'Veteran (Without benefits)',
  'Legally Disabled', 'Native American', 'Real Estate Agent', 'Senior (60+)'];
const DPA_CENSUS = ['Low', 'Moderate', 'Middle', 'Upper'];
// A lender credit's conditions (WHEN) and what each needs as its VALUE, and its types (the same as /lender-credits.js)
const CREDIT_CONDITIONS = { 'Always': 'none', 'Census Designation': 'census', 'Below Certain Income': 'money', 'Minimum Credit Score': 'score',
  'First Time Homebuyer': 'years', 'Homebuyer Education Class': 'none', 'Home Price Below Certain Amount': 'money', 'Profession/Group Specific': 'groups' };
const CREDIT_TYPES = ['Percent Of Loan Amount', 'Percent Of Purchase Price', 'Flat Dollar Amount'];
const DPA_QUALIFICATION_TYPES = { 'Income Limit': 'money', 'Census Designation': 'census', 'Minimum Credit Score': 'score',
  'First Time Homebuyer': 'years', 'Homebuyer Education Class': 'none', 'Home Price Maximum': 'money' };
// (GROUP SPECIFIC and ELIGIBLE GROUPS are asked of every product: see cleanLoanProduct_)
const DPA_ONLY_FIELDS = ['DPA LOAN TYPE', 'FORGIVEN AFTER YEARS', 'SECOND LOAN TERM', 'SAME RATE AS FIRST LOAN', 'SECOND LOAN RATE MARKUP',
  'GRANT TYPE', 'IDA MATCH RATIO', 'SECOND LOAN AMOUNT TYPE', 'SECOND LOAN FLAT AMOUNT',
  'COMBINED LOANS CAN EXCEED PRICE', 'EXCESS REFUNDED TO BUYER', 'AFFECTS FIRST LOAN RATE', 'FIRST LOAN RATE MARKUP', 'DPA QUALIFICATIONS'];
// (these can't be 0 on a DPA product)
const DPA_OVER_ZERO = ['FORGIVEN AFTER YEARS', 'SECOND LOAN TERM', 'SECOND LOAN LTV MAX', 'SECOND LOAN FLAT AMOUNT'];
// The DPA questions a DPA product's answers call for (get(column) → its submitted answer), besides LOAN_DPA_FIELDS:
// its Loan Type (DPA LOAN TYPE) and that type's questions (a forgivable silent second: the years until it's forgiven; a
// silent second: whether it's for certain professions / groups, and which; a second mortgage: its term and its rate as
// the first loan's or a markup from it; a grant: its type, and an Individual Development Account's match ratio or a
// profession / group grant's groups), the amount (a percentage of the price or a flat amount), whether the two loans can
// go past the price (and if so, whether what's left over can be refunded), whether it changes the first loan's rate
// (and by how much), and its qualifications
function dpaAsked_(get) {
  const is = (c, v) => String(get(c) || '').trim().toLowerCase() === v.toLowerCase();
  const yes = c => /^true$/i.test(String(get(c) || '').trim());
  const asked = ['DPA LOAN TYPE', 'SECOND LOAN AMOUNT TYPE', 'COMBINED LOANS CAN EXCEED PRICE', 'AFFECTS FIRST LOAN RATE', 'DPA QUALIFICATIONS'];
  asked.push(is('SECOND LOAN AMOUNT TYPE', 'Flat Dollar Amount') ? 'SECOND LOAN FLAT AMOUNT' : 'SECOND LOAN LTV MAX');
  if (yes('COMBINED LOANS CAN EXCEED PRICE')) asked.push('EXCESS REFUNDED TO BUYER');
  if (yes('AFFECTS FIRST LOAN RATE')) asked.push('FIRST LOAN RATE MARKUP');
  if (is('DPA LOAN TYPE', 'Forgivable Silent Second')) asked.push('FORGIVEN AFTER YEARS');
  if (is('DPA LOAN TYPE', 'Deferred Silent Second') || is('DPA LOAN TYPE', 'Forgivable Silent Second')) {
    asked.push('GROUP SPECIFIC');
    if (yes('GROUP SPECIFIC')) asked.push('ELIGIBLE GROUPS');
  }
  if (is('DPA LOAN TYPE', 'Second Mortgage')) {
    asked.push('SECOND LOAN TERM', 'SAME RATE AS FIRST LOAN');
    if (!yes('SAME RATE AS FIRST LOAN')) asked.push('SECOND LOAN RATE MARKUP');
  }
  if (is('DPA LOAN TYPE', 'Grant')) {
    asked.push('GRANT TYPE');
    if (is('GRANT TYPE', 'Individual Development Accounts')) asked.push('IDA MATCH RATIO');
    if (is('GRANT TYPE', 'Profession/Group-Specific')) asked.push('ELIGIBLE GROUPS');
  }
  return asked;
}
const LOAN_RATE_TYPES = ['Fixed Rate', 'Adjustable Rate'];
const LOAN_PRODUCT_FIELDS = (function () {
  const sections = [
    ['Product', [['LOAN PRODUCT NAME', 'text'], ['PRODUCT TYPE', LOAN_PRODUCT_TYPES], ['RATE TYPE', LOAN_RATE_TYPES], ['LOAN TERM', 'int']]],
    // (INCOME LIMIT is no longer asked: a Down Payment Assistance product's qualifications can have one)
    ['Loan Limits', [['MAX LTV', 'rate'], ['MIN LOAN AMOUNT', 'money'], ['MAX LOAN AMOUNT', 'money'], ['MAX SELLER CREDIT %', 'rate'],
      ['SILENT SECOND', 'bool']]],
    // (Down Payment Assistance products only; see dpaAsked_ and /dpa.js)
    ['Down Payment Assistance', [['DPA LOAN TYPE', DPA_LOAN_TYPES], ['FORGIVEN AFTER YEARS', 'int'], ['SECOND LOAN TERM', 'int'],
      ['SAME RATE AS FIRST LOAN', 'bool'], ['SECOND LOAN RATE MARKUP', 'signedRate'], ['GRANT TYPE', DPA_GRANT_TYPES], ['IDA MATCH RATIO', 'ratio'],
      ['GROUP SPECIFIC', 'bool'], ['ELIGIBLE GROUPS', 'groups'],
      ['SECOND LOAN ADJUSTABLE BY CLIENT', 'bool'], ['SECOND LOAN AMOUNT TYPE', DPA_AMOUNT_TYPES], ['SECOND LOAN LTV MAX', 'rate'],
      ['SECOND LOAN FLAT AMOUNT', 'money'], ['COMBINED LOANS CAN EXCEED PRICE', 'bool'], ['EXCESS REFUNDED TO BUYER', 'bool'],
      ['AFFECTS FIRST LOAN RATE', 'bool'], ['FIRST LOAN RATE MARKUP', 'rate'], ['DPA QUALIFICATIONS', 'dpaQuals']]],
    ['Property Types', [['ALLOW SINGLE FAMILY', 'bool'], ['ALLOW TOWNHOME', 'bool'], ['ALLOW CONDO', 'bool'], ['ALLOW MOBILE', 'bool'], ['ALLOW LAND', 'bool']]],
    // LENDER CREDITS: the product's credits (JSON [{ NAME, WHEN, VALUE, TYPE, AMOUNT }]; "[]" for none; see the credits
    // kind and /lender-credits.js). It replaces LENDER CREDIT % OF PURCHASE PRICE, % OF LOAN AMOUNT and FLAT $, ADDITIONAL
    // LENDER CREDIT and the census credits (CENSUS CREDIT <designation> and CENSUS CREDIT % <designation>), which are no
    // longer asked (pages read them as credits for a product saved before).
    ['Origination & Lender Credits', [['ORIGINATION FEE %', 'rate'], ['ORIGINATION FEE $', 'cents'], ['LENDER CREDITS', 'credits']]],
    // The standard fees, then any others (OTHER LENDER FEES: JSON [{ NAME, AMOUNT }]; "[]" for none)
    ['Lender Fees', [['APPRAISAL FEE AT CLOSING', 'cents'], ['APPRAISAL DEPOSIT', 'cents'], ['APPRASIAL MANAGEMENT FEE', 'cents'],
      ['CREDIT REPORT FEE', 'cents'], ['FLOOD CERT FEE', 'cents'], ['TAX CERT FEE', 'cents'], ['ATTORNEY REVIEW FEE', 'cents'], ['OTHER LENDER FEES', 'fees']]],
    // By product type (see /mortgage-insurance.js and cleanLoanProduct_): FHA's UFMIP and VA's funding fee are fixed (not
    // asked); Conventional asks the 27 annual premiums (MI QUOTES); Jumbo and Non-Conforming ask whether the product has
    // mortgage insurance guidelines (NO MI GUIDELINES) and, when it does, the 27 premiums. The old PREPAID MORTGAGE
    // INSURANCE RATE ... DOWN, PMI LTV THRESHOLD and LOAN PRODUCT PMI RATE columns are no longer asked (pages still use
    // them for a product saved before).
    ['Mortgage Insurance', [['MI QUOTES', 'miQuotes'], ['NO MI GUIDELINES', 'bool']]],
    // RATE QUOTES: the lender's 27 quoted rates (JSON { QUOTES, TODAY }); BUYDOWN QUOTES: the rate with 1%-4% in points
    // for one scenario (JSON { QUOTES }); see /rate-markups.js. The old PAR RATE CREDIT SCORE columns and POINT RATE
    // BUYDOWN AMOUNT are no longer asked (pages still use them for a product without quotes).
    ['Rates', [['RATE QUOTES', 'quotes'], ['BUYDOWN QUOTES', 'buydown']]],
    // MIN CREDIT SCORE: below it an applicant is denied (300, the lowest possible: no minimum). MAX DTI TIERS: the max total
    // and housing-only DTI from each credit score the lender lists (JSON [{ SCORE, DTI, HOUSING }]). The old MAX DTI
    // CREDIT SCORE ... and MAX DTI HOUSING ONLY CREDIT SCORE ... columns (set tiers) are no longer asked (pages still use
    // them for a product without tiers).
    ['Max DTI', [['MIN CREDIT SCORE', 'score'], ['MAX DTI TIERS', 'dtiTiers']]],
    ['Income Qualifying', [['SALARY QUALIFYING %', 'rate'], ['HOURLY QUALIFYING %', 'rate'], ['1099 QUALIFYING %', 'rate'],
      ['TIP QUALIFYING %', 'rate'], ['COMMISSION QUALIFYING %', 'rate'], ['BONUS QUALIFYING %', 'rate']]],
    ['Escrow', [['MONTHS COLLECTED FOR TAXES', 'int'], ['MONTHS COLLECTED FOR INSURANCE', 'int']]],
    // Hard Money Loan products only (see LOAN_HM_FIELDS): the term in months, the limits (LTAIV, LTC, the share of the rehab
    // financed, LTARV), one interest rate (Dutch: on the full loan; non-Dutch: on what's been released), the interest
    // reserve (allowed, and its daily basis for the days from closing to month end), the flat fee per draw and whether
    // draw fees can be held back, how the loan amount rounds (and to what), and the borrower minimums (experience: sold
    // flips; liquidity: a dollar amount or a share of the cash to close)
    ['Hard Money', [['LOAN TERM MONTHS', 'int'], ['MAX LTAIV', 'rate'], ['MAX LTC', 'rate'], ['MAX REHAB %', 'rate'], ['MAX LTARV', 'rate'],
      ['INTEREST RATE', 'rate'], ['DUTCH INTEREST', 'bool'], ['INTEREST RESERVE ALLOWED', 'bool'], ['RESERVE DAILY BASIS', ['360', '365']],
      ['DRAW FEE', 'cents'], ['DRAW FEE HOLDBACK ALLOWED', 'bool'], ['LOAN ROUNDING', LOAN_ROUNDINGS], ['ROUND TO', 'money'],
      ['MIN EXPERIENCE', 'int'], ['MIN EXPERIENCE YEARS', 'int'], ['MIN LIQUIDITY TYPE', LIQUIDITY_TYPES], ['MIN LIQUIDITY $', 'money'], ['MIN LIQUIDITY %', 'rate']]],
  ];
  const out = [];
  sections.forEach(s => { s[1].forEach(f => { out.push({ section: s[0], col: f[0], kind: f[1] }); }); });
  return out;
})();

// Allowed values for the commission and bonus interval columns
const INTERVALS = ['Weekly', 'Monthly', 'Quarterly', 'Annually', 'Bi-Annually'];

// One request (body: the parsed JSON; query: the URL's parameters). Returns the reply object.
// meta: the device the request came from ({ ip, userAgent }, from index.js)
// Cloud Scheduler, every hour from 6 AM (index.js checks the caller): the Showtime Dashboard brought up to date with the
// theater's website
export async function roadhouseWebsiteSync() {
  return syncRoadhouseWebsite(await roadhouseServers_());
}

export async function handle(body, query, meta = {}) {
  try {
    // MarthSign's webhook (a document has been completed); its URL carries the secret
    if (query && query.marthsignWebhook) return await marthsignWebhook_(String(query.marthsignWebhook));
    // Website sign-up form: whether a phone number already has an account, asked before a code is texted (yes/no only)
    if (body.action === 'accountExists') {
      const checkId = phoneToId_(body.phone);
      if (checkId.length !== 10) return { ok: false, error: 'invalid_phone' };
      return { ok: true, exists: Boolean(await findAccount_(checkId)) };
    }
    // az-ho.me listing pages (public, no sign-in): a listed home's details and photos
    if (body.action === 'listing') return await publicListing_(body);
    if (body.action === 'listingImage') return await publicListingImage_(body);
    // roadhouseservers.com's Section Dashboard (a server station screen): today's schedule, with a station pass in place of a sign-in
    if (body.action === 'roadhouseStation') return await roadhouseStation(body, await roadhouseServers_());
    if (body.action === 'completeRoadhouseStation') return await completeRoadhouseStation(body, await roadhouseServers_());
    if (body.action === 'undoRoadhouseStation') return await undoRoadhouseStation(body, await roadhouseServers_());
    const phone = await verifyPhone(body.idToken);
    if (!phone) return { ok: false, error: 'unauthorized' };

    const id = phoneToId_(phone);
    const found = await findAccount_(id);
    // signup.html: a new phone number adds its own row (before the "must have an account" check below)
    if (body.action === 'signup') return await signup_(id, found, body);
    if (!found) return { ok: false, error: 'not_found' };
    const account = found.row;

    // Settings page: save a new first and last name to this client's own row
    if (body.action === 'updateName') {
      const firstName = cleanText_(body.firstName, 50);
      const lastName = cleanText_(body.lastName, 50);
      if (!firstName || !lastName) return { ok: false, error: 'invalid_name' };
      await update('accounts', found.docId, { 'FIRST NAME': firstName, 'LAST NAME': lastName });
      return { ok: true, id, row: (await findAccount_(id)).row };
    }

    // Settings page: the name they go by (blank clears it, and the portal uses their first name)
    if (body.action === 'updatePreferredName') {
      const preferred = cleanText_(body.preferredName, 50);
      await update('accounts', found.docId, { 'PREFERRED NAME': preferred });
      return { ok: true, id, row: (await findAccount_(id)).row };
    }

    // Settings page: their email (must look like an email)
    if (body.action === 'updateEmail') {
      const email = String(body.email || '').trim().toLowerCase().slice(0, 120);
      if (!/^[^\s@=+]+@[^\s@]+\.[a-z]{2,}$/i.test(email)) return { ok: false, error: 'invalid_email' };
      await update('accounts', found.docId, { 'EMAIL': email });
      return { ok: true, id, row: (await findAccount_(id)).row };
    }

    // Settings page (admins): every client's details, and saving one client's details
    if (body.action === 'adminClients') return await adminClients_(account);
    if (body.action === 'adminUpdateClient') return await adminUpdateClient_(account, body);
    // Settings page (admins): run the daily Mortgage News Daily rate check now (it also runs on its own: see index.js)
    if (body.action === 'adminCheckRate') return isAdmin_(account) ? await checkTodayRate() : { ok: false, error: 'not_admin' };
    // Settings page (admins): the Today's Interest Rate card (read only)
    if (body.action === 'adminRateStatus') return isAdmin_(account) ? await rateStatus_() : { ok: false, error: 'not_admin' };
    // Settings page (admins): save a client's income and debt (the same checks as a client's own)
    if (body.action === 'adminUpdateIncome') return await adminUpdateIncome_(account, body);
    if (body.action === 'adminCreateClient') return await adminCreateClient_(account, body);
    // E-signatures: admins send documents; clients see and sign their own
    if (body.action === 'adminSendForSignature') return await adminSendForSignature_(account, body);
    if (body.action === 'myTasks') { if (isAdmin_(account)) await censusReminder_(id); return await myTasks_(id); }
    if (body.action === 'completeTask') return await completeTask_(id, body);
    if (body.action === 'adminCreateTask') return await adminCreateTask_(account, body);
    if (body.action === 'adminOpenTasks') return await adminOpenTasks_(account);
    if (body.action === 'signingTask') return await signingTask_(id, body);
    // Signing page: the phone check before signing passed, and the electronic signature consent
    if (body.action === 'signingVerified') return await signingVerified_(id, body, meta);
    if (body.action === 'signingConsent') return await signingConsent_(id, body, meta);
    // MarthSign Admin page (admins): its pass after the phone check, then each of its calls
    if (body.action === 'marthsignAdminPass') return await marthsignAdminPass_(id, account, body);
    if (body.action === 'marthsignAdmin') return await marthsignAdmin_(id, account, body);
    if (body.action === 'fileSigned') return await fileSigned_(id, body);
    // contract-templates.html (admins): the contract templates and their boxes
    if (body.action === 'contractTemplates') return await contractTemplates_(account);
    if (body.action === 'contractTemplate') return await contractTemplate_(account, body);
    if (body.action === 'uploadContractTemplate') return await uploadContractTemplate_(account, body);
    if (body.action === 'saveContractTemplate') return await saveContractTemplate_(account, body);
    if (body.action === 'changeTerms') return await changeTermsOut_(account);
    if (body.action === 'saveChangeTerms') return await saveChangeTerms_(account, body);
    if (body.action === 'deleteContractTemplate') return await deleteContractTemplate_(account, body);
    // pages.html, a Buyer Breakdown's Offer Settings card (admins): contracts made from those templates
    if (body.action === 'generatedContracts') return await generatedContracts_(account, body);
    if (body.action === 'generateContract') return await generateContract_(account, body);
    if (body.action === 'viewGeneratedContract') return await viewGeneratedContract_(account, body);
    if (body.action === 'deleteGeneratedContract') return await deleteGeneratedContract_(account, body);
    if (body.action === 'signGeneratedContract') return await signGeneratedContract_(id, account, body);
    if (body.action === 'voidGeneratedContract') return await voidGeneratedContract_(account, body);
    // (the other side's documents, and their executed copies; an uploaded Other document's Send page)
    if (body.action === 'uploadContract') return await uploadContract_(account, body);
    if (body.action === 'uploadExecutedContract') return await uploadExecutedContract_(account, body);
    if (body.action === 'contractForSend') return await contractForSend_(id, account, body);

    // pages.html: one PAGES row (its PAGE TYPE decides what the page shows) plus what that type needs
    if (body.action === 'page') return await pageData_(id, account, body.pageId);
    // Home page: the Buyer Breakdown pages this account is listed on (and, for admins, every buyer's)
    if (body.action === 'myPages') return await myPagesData_(id, account);
    if (body.action === 'saveLoanProduct') return await saveLoanProduct_(id, account, body);
    // cum.html: this account's cash flow (CUM accounts only)
    if (body.action === 'cashFlow') return await cashFlow_(id, account);
    if (body.action === 'updateTransaction') return await changeTransaction_(id, account, body, false);
    if (body.action === 'deleteTransaction') return await changeTransaction_(id, account, body, true);
    if (body.action === 'addTransaction') return await addTransaction_(id, account, body);
    if (body.action === 'saveRentSplit') return await saveRentSplit_(id, account, body);
    if (body.action === 'saveSplitPayments') return await saveSplitPayments_(id, account, body);
    if (body.action === 'saveRoadhousePaycheck') return await saveRoadhousePaycheck_(id, account, body);
    if (body.action === 'saveRoadhouseSettings') return await saveRoadhouseSettings_(id, account, body);
    if (body.action === 'saveSavingsAllocation') return await saveSavingsAllocation_(id, account, body);
    if (body.action === 'markTransactionPaid') return await settleTransaction_(id, account, body, true);
    if (body.action === 'moveTransaction') return await settleTransaction_(id, account, body, false);
    if (body.action === 'updateBalance') return await updateBalance_(id, account, body);
    // roadhouse.html and roadhouseservers.com: today's show times and their steps (any account, each its own list;
    // erased at 6 AM Arizona time)
    if (body.action === 'roadhouseShows') return await roadhouseShows(id);
    if (body.action === 'saveRoadhouseShows') return await saveRoadhouseShows(id, body);
    if (body.action === 'completeRoadhouseStep') return await completeRoadhouseStep(id, body);
    if (body.action === 'undoRoadhouseStep') return await undoRoadhouseStep(id, body);
    // roadhouseservers.com's Admin page (ROADHOUSE ADMIN accounts): the ROADHOUSE accounts and their roles
    if (body.action === 'roadhouseUsers') return await roadhouseUsers_(account);
    if (body.action === 'saveRoadhouseRoles') return await saveRoadhouseRoles_(account, body);
    if (body.action === 'addRoadhouseUser') return await addRoadhouseUser_(account, body);
    // roadhouseservers.com: the theater's shared schedule. Managers enter the showtimes (Showtime Dashboard), server leads
    // assign the rows and restroom checks (Lead Dashboard); every account sees and checks off only its own rows and
    // restroom checks today (Server Dashboard)
    if (body.action === 'roadhouseSchedule' && !hasRole_(account, 'MANAGER') && !hasRole_(account, 'SERVER LEAD')) return { ok: false, error: 'not_allowed' };
    // (a server station screen: any SERVER, SERVER LEAD or MANAGER swaps their sign-in there for a station pass)
    if (body.action === 'openRoadhouseStation') return ROADHOUSE_ROLES.some(r => hasRole_(account, r)) ? await openRoadhouseStation(id) : { ok: false, error: 'not_allowed' };
    if (body.action === 'saveRoadhouseShowtime' && !hasRole_(account, 'MANAGER') && !hasRole_(account, 'SERVER LEAD')) return { ok: false, error: 'not_allowed' };
    if (body.action === 'saveRoadhouseSchedule' && !hasRole_(account, 'SERVER LEAD')) return { ok: false, error: 'not_allowed' };
    if (body.action === 'roadhouseSchedule') return await roadhouseSchedule(body, await roadhouseServers_());
    if (body.action === 'saveRoadhouseShowtime') return await saveRoadhouseShowtime(id, body, await roadhouseServers_(), Date.now(), (await roadhouseMovies()).movies);
    // (the Showtime Dashboard's movie list: each movie's length and early out; server leads only pick from it)
    if (body.action === 'roadhouseMovies' && !hasRole_(account, 'MANAGER') && !hasRole_(account, 'SERVER LEAD')) return { ok: false, error: 'not_allowed' };
    if (body.action === 'saveRoadhouseMovie' && !hasRole_(account, 'MANAGER')) return { ok: false, error: 'not_allowed' };
    if (body.action === 'roadhouseMovies') return { ...(await roadhouseMovies()), canEdit: hasRole_(account, 'MANAGER') };
    if (body.action === 'saveRoadhouseMovie') return await saveRoadhouseMovie(id, body, await roadhouseServers_());
    // (the Sling page: connecting the theater's Sling schedule, then reading a day's shifts)
    const SLING_ACTIONS = { slingStatus, slingRequestSent, saveSlingApp, slingStart, slingFinish, slingDisconnect };
    if ((SLING_ACTIONS[body.action] || body.action === 'slingShifts') && !hasRole_(account, 'MANAGER') && !hasRole_(account, 'ROADHOUSE ADMIN')) return { ok: false, error: 'not_allowed' };
    if (body.action === 'slingShifts') return await slingShifts(body, await roadhouseServers_());
    if (SLING_ACTIONS[body.action]) return await SLING_ACTIONS[body.action](id, body);
    if (body.action === 'saveRoadhouseSchedule') return await saveRoadhouseSchedule(id, body, await roadhouseServers_(), Date.now(),
      [String(account['PREFERRED NAME'] || account['FIRST NAME'] || '').trim(), String(account['LAST NAME'] || '').trim()].filter(Boolean).join(' '));
    // (the Server Dashboard is for SERVER accounts)
    if (['roadhouseAssignments', 'completeRoadhouseAssignment', 'undoRoadhouseAssignment'].includes(body.action) && !hasRole_(account, 'SERVER')) return { ok: false, error: 'not_allowed' };
    if (body.action === 'roadhouseAssignments') return await roadhouseAssignments(id);
    if (body.action === 'completeRoadhouseAssignment') return await completeRoadhouseAssignment(id, body);
    if (body.action === 'undoRoadhouseAssignment') return await undoRoadhouseAssignment(id, body);
    // flip-portal.html: wholesale properties with map positions (admins and FLIPPER accounts)
    if (body.action === 'wholesaleProperties') return await wholesaleProperties_(account);
    if (body.action === 'wholesalePhotos') return await wholesalePhotos_(account, body);
    if (body.action === 'wholesalePhoto') return await wholesalePhoto_(account, body);
    if (body.action === 'wholesaleCover') return await wholesaleCover_(account, body);
    if (body.action === 'wholesaleCovers') return await wholesaleCovers_(account, body);
    // settings.html: the admin Usage card
    if (body.action === 'adminUsage') return await adminUsage_(account);
    if (body.action === 'resumeGemini') return await resumeGemini_(account);
    // pages.html: a Seller Net's admin Listing Photos card (photos in Drive, linked to the home's address)
    if (body.action === 'listingPhotos') return await listingPhotos_(account, body);
    if (body.action === 'uploadListingPhoto') return await uploadListingPhoto_(account, body);
    if (body.action === 'saveListingPhotos') return await saveListingPhotos_(account, body);
    if (body.action === 'listingPhotoImage') return await listingPhotoImage_(account, body);
    // pages.html: the home card's status pill and photos (anyone who can open the page)
    if (body.action === 'homeListing') return await homeListing_(id, account, body);
    if (body.action === 'copyHomePhotos') return await copyHomePhotos_(id, account, body);
    if (body.action === 'homePhotoImage') return await homePhotoImage_(id, account, body);
    if (body.action === 'homeListingsBackfill') return await homeListingsBackfill_(account);
    // pages.html: the Listing Settings card's Create Listing Pages button (the home's two az-ho.me pages)
    if (body.action === 'createListingPages') return await createListingPages_(account, body);
    // settings.html: the admin Title Companies card (each company's filed escrow and title fees)
    if (body.action === 'titleCompanies') return await titleCompanies_(account);
    // settings.html: the admin Lenders card (each lender, its linked lender accounts and its loan products)
    if (body.action === 'lenders') return await lenders_(account);
    if (body.action === 'saveLender') return await saveLender_(account, body);
    if (body.action === 'deleteLender') return await deleteLender_(account, body);
    if (body.action === 'saveLenderProduct') return await saveLenderProduct_(account, body);
    if (body.action === 'saveMiSettings') return await saveMiSettings_(account, body);
    // settings.html's Commission Split card (admins)
    if (body.action === 'commissionSplit') return await commissionSplit_(account);
    if (body.action === 'saveCommissionSplit') return await saveCommissionSplit_(account, body);
    if (body.action === 'saveTitleCompany') return await saveTitleCompany_(account, body);
    if (body.action === 'deleteTitleCompany') return await deleteTitleCompany_(account, body);
    // Home page: a client's new property (or, for an admin, any client's), and Settings' Default Values for it (admins)
    if (body.action === 'createProperty') return await createProperty_(account, body);
    if (body.action === 'savePageDefaults') return await savePageDefaults_(account, body);
    // pages.html (admins): copy the page into a new version
    if (body.action === 'createVersion') return await createVersion_(id, account, body);
    // pages.html (admins): change who can see the page
    if (body.action === 'updatePageAccess') return await updatePageAccess_(id, account, body);
    // pages.html (admins): move the page (or all its versions) to the trash; index.html's Trash card: bring it back
    if (body.action === 'trashPage') return await trashPage_(account, body);
    if (body.action === 'restorePage') return await restorePage_(account, body);
    if (body.action === 'saveClientInput') return await saveClientInput_(id, account, body);
    // pages.html, Flip pages: the Transactions, Draws and Financing cards (the flippers, collaborators and admins)
    if (body.action === 'saveFlip') return await saveFlip_(id, account, body);
    // pages.html, Flip pages (admins): a version's frozen Original Projections (or, with allVersions and blank, re-syncing every version's)
    if (body.action === 'saveOriginals') return await saveOriginals_(account, body);
    if (body.action === 'saveFlipLines') return await saveFlipLines_(account, body);

    // Settings page: a client's own details (professions / groups, VA loan used, last owned a home, homebuyer education,
    // LLCs) and credit score
    if (body.action === 'updateMyDetails') return await updateMyDetails_(id, found, body.values);

    // Settings page: save this client's income and debt (adds their row if they don't have one yet)
    if (body.action === 'updateIncome') {
      const error = await saveIncome_(id, body.income || {});
      if (error) return { ok: false, error };
    }

    // Income is extra: if it can't be read, still return the account details
    let income = null;
    try {
      income = await findIncome_(id);
    } catch (incomeErr) {
      console.error(incomeErr);
    }
    return { ok: true, id, row: account, income };
  } catch (err) {
    console.error(err);
    return { ok: false, error: 'server_error' };
  }
}

// The account with this ID: { row, docId } or null (ACCOUNT ID is the document ID)
async function findAccount_(id) {
  if (!id) return null;
  const r = (await rows('accounts')).find(a => phoneToId_(a['ACCOUNT ID'] || a._id) === id);
  return r ? { row: r, docId: r._id } : null;
}

// roadhouseservers.com's Admin page: the roles a ROADHOUSE ADMIN gives the ROADHOUSE accounts there
const ROADHOUSE_ROLES = ['SERVER', 'SERVER LEAD', 'MANAGER'];
// → { ok, users: [{ id, name, firstName, lastName, preferred, roles: { SERVER, SERVER LEAD, MANAGER: true / false } }] }, by name
async function roadhouseUsers_(account) {
  if (!hasRole_(account, 'ROADHOUSE ADMIN')) return { ok: false, error: 'not_allowed' };
  const users = (await rows('accounts'))
    .filter(r => hasRole_(r, 'ROADHOUSE') && phoneToId_(r['ACCOUNT ID'] || r._id).length === 10)
    .map(r => ({ id: phoneToId_(r['ACCOUNT ID'] || r._id), name: fullName_(r), preferred: String(r['PREFERRED NAME'] || '').trim(),
      firstName: String(r['FIRST NAME'] || '').trim(), lastName: String(r['LAST NAME'] || '').trim(),
      roles: Object.fromEntries(ROADHOUSE_ROLES.map(c => [c, hasRole_(r, c)])) }))
    .sort((a, b) => a.name.localeCompare(b.name));
  return { ok: true, users };
}
// The servers a server lead can assign rows to (SERVER accounts): [{ id, name }], by name. Leads see only the name (the
// name they go by, then their last name); the ID is what an assignment saves.
async function roadhouseServers_() {
  return (await rows('accounts'))
    .filter(r => hasRole_(r, 'SERVER') && phoneToId_(r['ACCOUNT ID'] || r._id).length === 10)
    .map(r => ({ id: phoneToId_(r['ACCOUNT ID'] || r._id),
      name: [String(r['PREFERRED NAME'] || r['FIRST NAME'] || '').trim(), String(r['LAST NAME'] || '').trim()].filter(Boolean).join(' ') || 'No name' }))
    .sort((a, b) => a.name.localeCompare(b.name));
}
// body: { userId (a ROADHOUSE account), firstName, lastName (both required), preferredName (blank: none), roles: { SERVER,
// SERVER LEAD, MANAGER: true / false } (all three) } → the list again
async function saveRoadhouseRoles_(account, body) {
  if (!hasRole_(account, 'ROADHOUSE ADMIN')) return { ok: false, error: 'not_allowed' };
  const found = await findAccount_(phoneToId_(body.userId));
  if (!found || !hasRole_(found.row, 'ROADHOUSE')) return { ok: false, error: 'not_found' };
  const { values, error } = roadhouseUserValues_(body);
  if (error) return { ok: false, error };
  await update('accounts', found.docId, values);
  return roadhouseUsers_(account);
}
// The Admin page's names and roles for one user: { values } (account fields) or { error }
function roadhouseUserValues_(body) {
  const firstName = cleanText_(body.firstName, 50);
  const lastName = cleanText_(body.lastName, 50);
  if (!firstName || !lastName) return { error: 'invalid_name' };
  const roles = body.roles || {};
  const values = { 'FIRST NAME': firstName, 'LAST NAME': lastName, 'PREFERRED NAME': cleanText_(body.preferredName, 50) };
  for (const c of ROADHOUSE_ROLES) {
    if (typeof roles[c] !== 'boolean') return { error: 'invalid_roles' };
    values[c] = roles[c];
  }
  return { values };
}
// The Admin page's Add New User: body: { phone (their mobile number, how they'll sign in), firstName, lastName,
// preferredName, roles (as above) } → a new ROADHOUSE account (every other role off), then the list again. A number that
// already has an account (a portal client, say) is refused rather than changed.
async function addRoadhouseUser_(account, body) {
  if (!hasRole_(account, 'ROADHOUSE ADMIN')) return { ok: false, error: 'not_allowed' };
  const id = phoneToId_(body.phone);
  if (id.length !== 10) return { ok: false, error: 'invalid_phone' };
  const { values, error } = roadhouseUserValues_(body);
  if (error) return { ok: false, error };
  if (await findAccount_(id)) return { ok: false, error: 'exists' };
  const roleOff = ['BUYER', 'SELLER', 'PREFLIPPER', 'FLIPPER', 'LANDLORD', 'LENDER', 'WHOLESALER', 'ADMIN', 'CUM', 'ROADHOUSE ADMIN'];
  try {
    // (the document ID is the phone number, so a double tap can't add two accounts)
    await add('accounts', { 'ACCOUNT ID': id, ...values, ...Object.fromEntries(roleOff.map(r => [r, false])), 'ROADHOUSE': true }, id);
  } catch (err) {
    if (err.code === 6) return { ok: false, error: 'exists' }; // ALREADY_EXISTS
    throw err;
  }
  return roadhouseUsers_(account);
}

// This account's INCOME row, or null
async function findIncome_(id) {
  return (await rows('income')).find(r => phoneToId_(r['ACCOUNT ID'] || r['ID'] || r._id) === id) || null;
}

// Income levels and the columns each one has in INCOME ("PRIMARY JOB TITLE", "QUINARY BONUS AMOUNT"...)
const INCOME_LEVELS = ['PRIMARY', 'SECONDARY', 'TERTIARY', 'QUATERNARY', 'QUINARY'];
const INCOME_LEVEL_FIELDS = ['JOB TITLE', 'WEEKLY SALARY', 'HOURLY RATE', 'WEEKLY HOURS', 'WEEKLY TIPS', 'COMMISSION INTERVAL',
  'COMMISSION AMOUNT', 'BONUS INTERVAL', 'BONUS AMOUNT', '1099 YEARLY INCOME', '1099 INCOME DESCRIPTION'];
// Monthly debts and, beside each, its Yes/No answer (TRUE / FALSE)
const DEBT_AMOUNT_COLUMNS = ['CAR LOAN PAYMENT', 'MORTGAGE PAYMENT', 'CREDIT CARD PAYMENT', 'OTHER PAYMENT'];
const DEBT_FLAG_COLUMNS = ['HAS CAR LOAN', 'HAS MORTGAGE', 'HAS CREDIT CARDS', 'HAS OTHER PAYMENTS'];
// How many of each debt (same order), and the text columns beside each payment. Entry n adds " n" to each name.
const DEBT_MAX = [5, 5, 5, 10];
const DEBT_TEXT_COLUMNS = [['CAR LOAN MAKE', 'CAR LOAN MODEL'], [], ['CREDIT CARD NAME'], ['OTHER PAYMENT NAME']];
const debtCol_ = (base, n) => (n === 1 ? base : base + ' ' + n);
// Every debt payment and name column (type, then entry)
function debtEntryColumns_() {
  const out = [];
  DEBT_AMOUNT_COLUMNS.forEach((amount, d) => {
    for (let n = 1; n <= DEBT_MAX[d]; n++) {
      DEBT_TEXT_COLUMNS[d].forEach(t => { out.push(debtCol_(t, n)); });
      out.push(debtCol_(amount, n));
    }
  });
  return out;
}
// Every column the income form may save
function incomeColumns_() {
  const out = ['CREDIT SCORE'];
  INCOME_LEVELS.forEach(L => INCOME_LEVEL_FIELDS.forEach(f => out.push(L + ' ' + f)));
  return out.concat(DEBT_FLAG_COLUMNS, debtEntryColumns_());
}

// Writes the submitted income values to the client's income document. Returns an error code, or '' when saved.
async function saveIncome_(id, submitted) {
  const known = {};
  incomeColumns_().concat(await columns('income')).forEach(c => { known[c.toUpperCase()] = true; });
  delete known['ACCOUNT ID'];
  delete known['ID'];

  // Every debt must be answered: FALSE, or TRUE with an amount over $0
  const sentValue = name => {
    const k = Object.keys(submitted || {}).filter(x => String(x).trim().toUpperCase() === name)[0];
    return k === undefined ? '' : String(submitted[k]).trim();
  };
  for (let d = 0; d < DEBT_FLAG_COLUMNS.length; d++) {
    const flag = sentValue(DEBT_FLAG_COLUMNS[d]).toUpperCase();
    if (flag !== 'TRUE' && flag !== 'FALSE') return 'invalid_debts';
    if (flag === 'TRUE' && !(Number(sentValue(DEBT_AMOUNT_COLUMNS[d]).replace(/[$,\s]/g, '')) > 0)) return 'invalid_debts';
    // Car loans: every payment needs its make and model
    if (flag === 'TRUE' && d === 0) {
      for (let n = 1; n <= DEBT_MAX[d]; n++) {
        if (!(Number(sentValue(debtCol_(DEBT_AMOUNT_COLUMNS[d], n)).replace(/[$,\s]/g, '')) > 0)) continue;
        if (!sentValue(debtCol_('CAR LOAN MAKE', n)) || !sentValue(debtCol_('CAR LOAN MODEL', n))) return 'invalid_debts';
      }
    }
  }

  // A credit score is required with every save
  const scoreKey = Object.keys(submitted || {}).filter(k => String(k).trim().toUpperCase() === 'CREDIT SCORE')[0];
  const score = scoreKey === undefined ? NaN : Number(String(submitted[scoreKey]).trim());
  if (!(Math.floor(score) === score && score >= 300 && score <= 850)) return 'invalid_credit_score';

  // Clean every submitted value; only real income columns are accepted
  const updates = {};
  for (const key in submitted) {
    const header = String(key).trim().toUpperCase();
    if (!known[header]) return 'invalid_field';
    const value = cleanIncomeValue_(header, submitted[key]);
    if (value === null) return 'invalid_value';
    updates[header] = value;
  }

  const existing = await findIncome_(id);
  if (existing) await update('income', existing._id, updates);
  else await add('income', Object.assign({ 'ACCOUNT ID': id }, updates), id);
  return '';
}

// Finds a PAGES document by PAGE ID. Returns { row, docId } or null.
async function findPage_(pageId) {
  const wanted = String(pageId || '').trim().toUpperCase();
  if (!wanted) return null;
  const r = (await rows('pages')).find(p => String(p['PAGE ID']).trim().toUpperCase() === wanted);
  return r ? { row: r, docId: r._id } : null;
}

// Whether an account is listed in one of the page's access columns (or its MORE COLLABORATORS)
function isOnPage_(page, id) {
  return PAGE_ACCESS_COLUMNS.some(col => page[col] && phoneToId_(page[col]) === id) || moreCollaborators_(page).includes(id);
}

// Who may open a page: the accounts listed on it, and admins (always)
function canSeePage_(page, id, account) {
  return isAdmin_(account) || isOnPage_(page, id);
}

// Roles are TRUE/FALSE columns in ACCOUNT LIST (BUYER, SELLER, LANDLORD, FLIPPER, ADMIN, LENDER).
// Someone can have several at once.
function hasRole_(account, role) {
  return String(account[role] || '').trim().toUpperCase() === 'TRUE';
}

function isAdmin_(account) {
  return hasRole_(account, 'ADMIN');
}

const fullName_ = r => [r['FIRST NAME'], r['LAST NAME']].map(s => String(s || '').trim()).filter(String).join(' ');

// Everyone in ACCOUNT LIST, for the admin's access pickers (with the names of their LLCs and trusts, for a Buyer
// Breakdown's Buyer Type)
async function accountChoices_() {
  return (await rows('accounts')).map(r => ({
    id: phoneToId_(r['ACCOUNT ID']),
    name: fullName_(r),
    isLender: hasRole_(r, 'LENDER'),
    bank: String(r['LENDER BANK'] || '').trim(),
    llcs: holdingNames_(r['LLCS'], r['FLIPPER LLC']),
    trusts: holdingNames_(r['TRUSTS']),
    // Seller Net: each seller's title in those LLCs and trusts ({ name: title }), to fill in their signer title
    llcTitles: Object.fromEntries(holdings_(r['LLCS'], r['FLIPPER LLC'], r['FLIPPER TITLE']).map(h => [h.name, h.title])),
    trustTitles: Object.fromEntries(holdings_(r['TRUSTS']).map(h => [h.name, h.title])),
  })).filter(a => a.id);
}

// Admins only: saves the purchasers (first one goes in PRIMARY), then the collaborators, into the six
// account columns with their type beside them (Buyer Breakdown: more collaborators in MORE COLLABORATORS), plus one
// lender (or none)
async function updatePageAccess_(id, account, body) {
  const found = await findPage_(body.pageId);
  if (!found || !canSeePage_(found.row, id, account)) return { ok: false, error: 'page_not_found' };
  if (!isAdmin_(account)) return { ok: false, error: 'not_allowed' };

  const known = {};
  (await accountChoices_()).forEach(a => { known[a.id] = a; });

  // Seller Net pages list Sellers instead of Purchasers, and have no cash / loan choice or lender
  const isSellerNet = String(found.row['PAGE TYPE'] || '').trim().toLowerCase() === 'seller net';
  // Real accounts only, nobody listed twice, at least one purchaser (or seller) and six people at most
  const people = [];
  const addAll = (list, type) => {
    (Array.isArray(list) ? list : []).forEach(p => {
      const pid = phoneToId_(p);
      if (pid && known[pid] && !people.some(x => x.id === pid)) people.push({ id: pid, type });
    });
  };
  addAll(body.purchasers, isSellerNet ? 'Seller' : 'Purchaser');
  addAll(body.collaborators, 'Collaborator');
  const buyers = people.filter(p => p.type !== 'Collaborator');
  if (!buyers.length) return { ok: false, error: 'need_one_purchaser' };
  // Up to four buyers (or sellers), and any number of collaborators
  if (buyers.length > MAX_BUYERS) return { ok: false, error: isSellerNet ? 'too_many_sellers' : 'too_many_buyers' };

  // Lender: blank for "None", otherwise an account marked LENDER = TRUE.
  // Cash purchase comes from the "Cash" choice in the Loan Product picker.
  const cash = body.cash === true;
  const lender = phoneToId_(body.lender);
  if (lender && !(known[lender] && known[lender].isLender)) return { ok: false, error: 'invalid_lender' };

  // Other settings: only known columns, each in the right format. The seller always pays the HOA disclosure fee.
  const fields = {};
  const submitted = body.fields || {};
  for (const key in submitted) {
    const column = String(key).trim().toUpperCase();
    // (a Flip page's sale: SALE + a setting's column, checked as that setting)
    const kindOf = Object.prototype.hasOwnProperty.call(PAGE_SETTING_FIELDS, column) ? PAGE_SETTING_FIELDS[column]
      : pageTypeOf_(found.row) === 'flip' && column.startsWith('SALE ') && Object.prototype.hasOwnProperty.call(PAGE_SETTING_FIELDS, column.slice(5)) ? PAGE_SETTING_FIELDS[column.slice(5)] : undefined;
    if (kindOf === undefined) return { ok: false, error: 'invalid_field' };
    const value = cleanSetting_(kindOf, submitted[key]);
    if (value === null) return { ok: false, error: 'invalid_value', field: column };
    fields[column] = value;
  }
  if (['HOA DISCLOSURE FEE', 'HOA MASTER DISCLOSURE FEE'].some(c => Object.prototype.hasOwnProperty.call(fields, c))) fields['WHO PAYS DISCLOSURE FEE'] = 'Seller';
  // (a Flip page is bought with an LLC or as individuals, never a trust)
  if (pageTypeOf_(found.row) === 'flip' && fields['BUYER ENTITY TYPE'] === 'Trust') return { ok: false, error: 'invalid_value', field: 'BUYER ENTITY TYPE' };
  // (a status from the page's own list)
  if (fields['LISTING STATUS'] && !(LISTING_STATUS_LISTS[pageTypeOf_(found.row)] || []).includes(fields['LISTING STATUS'])) return { ok: false, error: 'invalid_value', field: 'LISTING STATUS' };

  // The Buyer Type (Seller Net: Seller Type): an LLC or trust has to be on every buyer's (or seller's) own list (checked
  // when it, or the buyers, change). Individual(s) has no name.
  {
    const has = c => Object.prototype.hasOwnProperty.call(fields, c);
    const typeColumn = isSellerNet ? 'SELLER TYPE' : 'BUYER ENTITY TYPE';
    const type = has(typeColumn) ? fields[typeColumn] : String(found.row[typeColumn] || '').trim();
    const nameColumn = isSellerNet ? SELLER_ENTITY_NAME_COLUMN[type] : 'BUYER ENTITY NAME';
    const name = !nameColumn ? '' : has(nameColumn) ? fields[nameColumn] : String(found.row[nameColumn] || '').trim();
    const before = PAGE_PEOPLE_COLUMNS.map((c, i) => String(found.row[PAGE_ROLE_COLUMNS[i]] || '').trim().toLowerCase() === 'collaborator' ? '' : phoneToId_(found.row[c])).filter(Boolean);
    const buyersChanged = before.join(',') !== buyers.map(b => b.id).join(',');
    const missing = isSellerNet ? 'missing_seller_entity' : 'missing_buyer_entity';
    const notShared = isSellerNet ? 'seller_entity_not_shared' : 'buyer_entity_not_shared';
    if (type === 'LLC' || type === 'Trust') {
      if (has(typeColumn) || (nameColumn && has(nameColumn)) || buyersChanged) {
        if (!name) return { ok: false, error: missing };
        const listOf = b => (type === 'LLC' ? known[b.id].llcs : known[b.id].trusts).map(n => n.toLowerCase());
        if (!buyers.every(b => listOf(b).includes(name.toLowerCase()))) return { ok: false, error: notShared };
      }
      // Seller Net: only the picked kind keeps a name
      if (isSellerNet && has(typeColumn)) fields[SELLER_ENTITY_NAME_COLUMN[type === 'LLC' ? 'Trust' : 'LLC']] = '';
    } else if (has(typeColumn)) {
      if (isSellerNet) { fields['LLC NAME'] = ''; fields['TRUST NAME'] = ''; } else fields['BUYER ENTITY NAME'] = '';
    }
    // Seller Net: each seller's signer title is their title in that LLC or trust, from their own profile (a page saved
    // before, whose seller has no title in their profile, keeps the one it has). Individual(s): none.
    if (isSellerNet) {
      const saved = {};
      PAGE_PEOPLE_COLUMNS.forEach((c, i) => { const pid = phoneToId_(found.row[c]); if (pid) saved[pid] = String(found.row[PAGE_SIGNER_COLUMNS[i]] || '').trim(); });
      const entity = (type === 'LLC' || type === 'Trust') && name;
      buyers.forEach(b => {
        if (!entity) { b.title = ''; return; }
        const titles = (type === 'LLC' ? known[b.id].llcTitles : known[b.id].trustTitles) || {};
        const key = Object.keys(titles).find(n => n.toLowerCase() === name.toLowerCase());
        b.title = cleanText_((key && titles[key]) || saved[b.id] || '', 60);
      });
    }
  }

  // The other versions (found before saving, while they still have the same buyers or sellers as this one)
  const siblings = pageTypeOf_(found.row) in LISTING_STATUS_LISTS ? await otherVersions_(found) : [];
  // The collaborators are the same on every version. Versions from before can differ: when this one's list
  // changes, whoever was only on another version joins it (and someone taken off here comes off every version).
  let shareCollaborators = pageTypeOf_(found.row) === 'flip';
  if (!shareCollaborators && siblings.length) {
    const before = collaboratorsOf_(found.row);
    const now = people.filter(p => p.type === 'Collaborator').map(p => p.id);
    shareCollaborators = before.length !== now.length || before.some(cid => !now.includes(cid));
    if (shareCollaborators) {
      siblings.filter(p => !isTrashed_(p)).flatMap(collaboratorsOf_).filter(cid => known[cid] && !before.includes(cid))
        .forEach(cid => { if (!people.some(p => p.id === cid)) people.push({ id: cid, type: 'Collaborator' }); });
    }
  }

  if (!isSellerNet) fields[PAGE_CASH_COLUMN] = cash;
  fields[PAGE_MORE_COLLABORATORS] = people.length > PAGE_PEOPLE_COLUMNS.length ? JSON.stringify(people.slice(PAGE_PEOPLE_COLUMNS.length).map(p => p.id)) : '';
  PAGE_PEOPLE_COLUMNS.forEach((col, i) => {
    const person = people[i];
    fields[col] = person ? person.id : '';
    fields[PAGE_ROLE_COLUMNS[i]] = person ? person.type : '';
    if (isSellerNet) fields[PAGE_SIGNER_COLUMNS[i]] = person && person.type === 'Seller' ? person.title : '';
  });
  if (!isSellerNet) fields[PAGE_LENDER_COLUMN] = lender || '';
  // Flip: once the status is past Under Contract For Purchase, the purchase is shared. Moving it there with other versions
  // needs body.purchaseFrom: the version (this one or another) whose purchase every version gets.
  const isFlip = pageTypeOf_(found.row) === 'flip';
  const statusBefore = String(found.row['LISTING STATUS'] || '').trim();
  const statusAfter = 'LISTING STATUS' in fields ? fields['LISTING STATUS'] : statusBefore;
  const purchaseShared = isFlip && !FLIP_BEFORE_PURCHASE.includes(statusAfter);
  let purchaseFrom = null;
  if (purchaseShared && FLIP_BEFORE_PURCHASE.includes(statusBefore) && siblings.length) {
    const from = String(body.purchaseFrom || '').trim().toUpperCase();
    purchaseFrom = [found.row].concat(siblings).find(p => String(p['PAGE ID']).trim().toUpperCase() === from);
    if (!purchaseFrom) return { ok: false, error: 'pick_purchase_version' };
  }
  await update('pages', found.docId, fields);
  // (with purchaseFrom, only the shared settings go out first: the purchase comes from that version)
  if (siblings.length) await shareGlobalSettings_(siblings, fields, shareCollaborators ? people : buyers, purchaseShared && !purchaseFrom, shareCollaborators);
  if (purchaseFrom) await copyFlipPurchase_(purchaseFrom._id, [found.docId].concat(siblings.map(p => p._id)));
  if (['HAS HOA', 'RECEIVED HOA ADDENDUM'].some(k => k in fields)) await hoaReceivedCleanup_([found.row].concat(siblings).map(p => String(p['PAGE ID'])));
  return { ok: true, page: (await findPage_(body.pageId)).row };
}

// Flip, as its status moves past Under Contract For Purchase: every version gets one version's purchase (each column but
// the shared ones and flipVersionOnly_'s, where either side has a value)
async function copyFlipPurchase_(fromDocId, docIds) {
  const raw = async id => (await db.collection('pages').doc(id).get()).data() || {};
  const source = await raw(fromDocId);
  const purchaseColumn = c => (c in PAGE_SETTING_FIELDS || c === PAGE_CASH_COLUMN) && !FLIP_GLOBAL_FIELDS.includes(c) && !flipVersionOnly_(c);
  for (const id of docIds.filter(d => d !== fromDocId)) {
    const target = await raw(id);
    const own = {};
    new Set(Object.keys(source).concat(Object.keys(target))).forEach(c => {
      if (!purchaseColumn(c)) return;
      const v = c in source ? source[c] : '';
      if (String(v ?? '') !== String(target[c] ?? '')) own[c] = v;
    });
    if (Object.keys(own).length) await update('pages', id, own);
  }
}

// --- Seller Net versions ---
// Versions of a Seller Net page are the pages with the same PAGE TYPE, the same home (addressKey_) and the same
// sellers. Global Settings (the home, the seller's loan and HOA, and the sellers) are kept the same on all of them;
// everything else (Version Settings) belongs to one version.
// A Flip page's: the people (the flippers and their LLC, and the collaborators; the lender is each version's own), the
// status and listing, and the property's details with its HOA's facts (who pays each HOA fee is the purchase's: HOA OTHER
// FEES keep each version's own PAYER). The sale's Additions (SALE BEDS, ...) are each version's own.
// The purchase is each version's own while Searching or Under Contract For Purchase; from Building on, it's shared too.
const FLIP_GLOBAL_FIELDS = ['BUYER ENTITY TYPE', 'BUYER ENTITY NAME', 'LISTING STATUS', 'LIST PRICE', 'LIST DATE', 'REHAB FINISHED DATE', 'LISTING DESCRIPTION',
  'PROPERTY TYPE', 'YEAR BUILT', 'BEDS', 'BATHS', 'SQFT', 'YEARLY TAXES', 'HAS POOL', 'SEWER SYSTEM', 'WATER WELL', 'CENSUS DESIGNATION',
  'COUNTY', 'APN', 'LEGAL DESCRIPTION'];
// The HOA's facts (Global Settings on every page type: HOA, then HOA Primary Settings and HOA Master Settings; who pays each
// kind of fee is each version's own, a Flip's sale its SALE ... copy)
const HOA_GLOBAL_FIELDS = ['HAS HOA', 'HAS MASTER ASSOCIATION'].concat(['', 'MASTER '].flatMap(m => [
  'HOA ' + m + 'TRANSFER FEE', 'HOA ' + m + 'CAP FEE', 'HOA ' + m + 'DISCLOSURE FEE', 'HOA ' + m + 'OTHER FEE'].flatMap(c => [c, c + ' STATUS'])
  .concat('HAS HOA ' + m + 'OTHER FEES', 'HOA ' + m + 'NAME', 'HOA ' + m + 'PHONE', 'HAS HOA ' + m + 'MANAGEMENT COMPANY', 'HOA ' + m + 'MANAGEMENT COMPANY NAME', 'HOA ' + m + 'MANAGEMENT COMPANY PHONE')),
  ['PRIMARY', 'MASTER'].flatMap(a => ['MONTHLY DUES', 'MONTHLY DUES STATUS', 'DUES INTERVAL', 'PREPAID DUES TYPE', 'PREPAID DUES MONTHS', 'PREPAID DUES $', 'PREPAID DUES STATUS']
    .map(c => 'HOA ' + a + ' ' + c)));
FLIP_GLOBAL_FIELDS.push(...HOA_GLOBAL_FIELDS);
const FLIP_BEFORE_PURCHASE = ['Searching', 'Under Contract For Purchase'];
// The sale's Additions: what the rehab changes (SALE + one of these; blank: Unchanged). The listing pages show them.
const FLIP_ADDITIONS = ['PROPERTY TYPE', 'BEDS', 'BATHS', 'SQFT', 'SEWER SYSTEM', 'YEARLY TAXES', 'YEAR BUILT', 'HAS POOL', 'CENSUS DESIGNATION'];
// What's never part of a Flip page's shared purchase: its version's name and date, its people (shared on their own), and
// the sale (SALE ..., step 4c: each version's own)
const flipVersionOnly_ = c => ['VERSION TITLE', 'VERSION DATE', PAGE_MORE_COLLABORATORS, PAGE_LENDER_COLUMN, 'ORIGINAL PROJECTIONS', 'REHAB PROJECTIONS', 'FINANCING PROJECTIONS'].includes(c) || c.startsWith('SALE ')
  || PAGE_PEOPLE_COLUMNS.includes(c) || PAGE_ROLE_COLUMNS.includes(c) || PAGE_SIGNER_COLUMNS.includes(c);
// The listing's (shared by every version of a home: its Listing Package, Listing Agent Commission and Unrepresented Buyer
// Commission Addon; a Flip's are SALE ...)
const LISTING_GLOBAL_FIELDS = ['LIVE DATE', 'LISTING EXPIRATION', 'LISTING EXPIRATION DATE', 'BROKER MAY REPRESENT BUYERS', 'RETAINER', 'RETAINER AMOUNT', 'RETAINER CREDITED',
  'CONSENT TO COMMUNICATE COMPENSATION', 'ADDITIONAL PROPERTY', 'SOLAR', 'SOLAR OWNERSHIP', 'LEASED ITEMS', 'LEASED ITEMS OTHER', 'FIXTURES NOT INCLUDED',
  'SIGNS ALLOWED', 'PHOTOS ALLOWED', 'LOCKBOX ALLOWED', 'DISCLOSE OFFERS', 'BACKUP OFFERS', 'ALLOWED TO WITHHOLD VERBAL OFFERS', 'ADDITIONAL TERMS', 'CHANGE ORDER',
  'LISTING AGENT COMMISSION TYPE', 'LISTING AGENT COMMISSION %', 'LISTING AGENT COMMISSION $',
  'UNREPRESENTED BUYER COMMISSION ADDON TYPE', 'UNREPRESENTED BUYER COMMISSION ADDON %', 'UNREPRESENTED BUYER COMMISSION ADDON $'];
FLIP_GLOBAL_FIELDS.push(...LISTING_GLOBAL_FIELDS.map(c => 'SALE ' + c));
const SELLER_NET_GLOBAL_FIELDS = () => ['SELLER TYPE', 'LLC NAME', 'TRUST NAME', 'FOREIGN SELLER', 'SELLER NON PROFIT', 'HAS SEPTIC', 'SEWER SYSTEM', 'WATER WELL', 'LISTING STATUS', 'LIST PRICE', 'LISTING DESCRIPTION', 'PROPERTY TYPE', 'YEAR BUILT', 'BEDS', 'BATHS', 'SQFT', 'YEARLY TAXES', 'HAS POOL', 'LIST DATE',
  'COUNTY', 'APN', 'LEGAL DESCRIPTION', 'ORIGINAL LOAN AMOUNT', 'ORIGINAL LOAN DATE', 'LOAN TERM MONTHS', 'LOAN TYPE', 'DAILY INTEREST BASIS', 'CLIENT ANSWERED'].concat(CLIENT_INPUT_FIELDS, LISTING_GLOBAL_FIELDS, HOA_GLOBAL_FIELDS);

// The page's sellers (everyone on it who isn't a collaborator), sorted, as one string
function sellerKey_(page) {
  const ids = PAGE_PEOPLE_COLUMNS.map((col, i) => String(page[PAGE_ROLE_COLUMNS[i]] || '').trim().toLowerCase() === 'collaborator' ? '' : phoneToId_(page[col]))
    .filter(Boolean);
  return [...new Set(ids)].sort().join(',');
}
function versionKey_(page) {
  return [String(page['PAGE TYPE'] || '').trim().toLowerCase(), addressKey_(page), sellerKey_(page)].join('#');
}
// Every version of this page, itself included
async function sellerNetVersions_(page) {
  const key = versionKey_(page);
  return (await rows('pages')).filter(p => String(p['PAGE ID'] || '').trim() && versionKey_(p) === key);
}
async function otherVersions_(found) {
  return (await sellerNetVersions_(found.row)).filter(p => p._id !== found.docId);
}

// The page's collaborators (past the six columns: MORE COLLABORATORS)
function collaboratorsOf_(page) {
  return [...new Set(PAGE_PEOPLE_COLUMNS.map((col, i) => String(page[PAGE_ROLE_COLUMNS[i]] || '').trim().toLowerCase() === 'collaborator' ? phoneToId_(page[col]) : '')
    .concat(moreCollaborators_(page)))].filter(Boolean);
}
// Copies the Global Settings in fields to the other versions. sellers (when given): the new sellers, who replace
// each version's own; its collaborators stay (minus anyone who is now a seller), past the six columns in MORE
// COLLABORATORS. everyone: sellers is everyone on the saved page, collaborators too, so they replace each version's.
// purchase (Flip, from Building on): every other saved column is shared too, but the ones flipVersionOnly_ keeps apart.
async function shareGlobalSettings_(siblings, fields, sellers, purchase, everyone) {
  const shared = {};
  if (purchase) Object.keys(fields).forEach(c => { if (!flipVersionOnly_(c)) shared[c] = fields[c]; });
  (siblings.length && pageTypeOf_(siblings[0]) === 'seller net' ? SELLER_NET_GLOBAL_FIELDS() : FLIP_GLOBAL_FIELDS).forEach(c => { if (Object.prototype.hasOwnProperty.call(fields, c)) shared[c] = fields[c]; });
  for (const p of siblings) {
    const own = Object.assign({}, shared);
    if (sellers) {
      const sellerIds = sellers.map(s => s.id);
      const people = everyone ? sellers : sellers.concat(collaboratorsOf_(p).filter(cid => !sellerIds.includes(cid)).map(cid => ({ id: cid, type: 'Collaborator' })));
      own[PAGE_MORE_COLLABORATORS] = people.length > PAGE_PEOPLE_COLUMNS.length ? JSON.stringify(people.slice(PAGE_PEOPLE_COLUMNS.length).map(x => x.id)) : '';
      PAGE_PEOPLE_COLUMNS.forEach((col, i) => {
        own[col] = people[i] ? people[i].id : '';
        own[PAGE_ROLE_COLUMNS[i]] = people[i] ? people[i].type : '';
        if (pageTypeOf_(p) === 'seller net') own[PAGE_SIGNER_COLUMNS[i]] = people[i] && people[i].type === 'Seller' ? people[i].title || '' : '';
      });
    }
    if (Object.keys(own).length) await update('pages', p._id, own);
  }
}

// Seller Net "Client Input": what the seller fills in themselves (their loan and HOA). Anyone on the page (or an admin)
// can save these, and only these. body: { pageId, fields: { COLUMN: value } } (each checked as in PAGE_SETTING_FIELDS)
const CLIENT_INPUT_FIELDS = ['LOAN TYPE', 'LOAN PRINCIPAL BALANCE', 'PRINCIPAL LOAN BALANCE DATE', 'LOAN INTEREST RATE',
  'LOAN TERM MONTHS', 'INTEREST ONLY PERIOD', 'DUE AFTER INTEREST ONLY', 'INTEREST ONLY MONTHS',
  'ORIGINAL PREPAID MORTGAGE INSURANCE', 'PREPAYMENT PENALTY', 'PREPAYMENT PENALTY TYPE',
  'PREPAYMENT PENALTY %', 'PREPAYMENT PENALTY $', 'OUTSTANDING CONSTRUCTION HOLDBACK', 'OUTSTANDING INTEREST RESERVE',
  'OUTSTANDING DRAW FEE HOLDBACK', 'HAS OTHER HOLDBACKS', 'OTHER HOLDBACKS', 'DRAW FEE HOLDBACK', 'OTHER HOLDBACK',
  'HAS HOA', 'HOA PRIMARY MONTHLY DUES', 'HOA PRIMARY MONTHLY DUES STATUS', 'HOA PRIMARY DUES INTERVAL',
  'HAS MASTER ASSOCIATION', 'HOA MASTER MONTHLY DUES', 'HOA MASTER MONTHLY DUES STATUS', 'HOA MASTER DUES INTERVAL'];
// The seller's answers that lock the agent's copy (Agent Loan Input's Loan Term and DSCR and Hard Money questions, the HOA
// section's HOA yes / no and dues): each one the seller saves (not blank) is added to CLIENT ANSWERED
const CLIENT_LOCK_FIELDS = ['LOAN TYPE', 'LOAN TERM MONTHS', 'INTEREST ONLY PERIOD', 'DUE AFTER INTEREST ONLY', 'INTEREST ONLY MONTHS', 'OUTSTANDING CONSTRUCTION HOLDBACK',
  'OUTSTANDING INTEREST RESERVE', 'OUTSTANDING DRAW FEE HOLDBACK', 'HAS OTHER HOLDBACKS', 'HAS HOA', 'HOA PRIMARY MONTHLY DUES', 'HOA MASTER MONTHLY DUES'];
async function saveClientInput_(id, account, body) {
  const found = await findPage_(body.pageId);
  if (!found || !canSeePage_(found.row, id, account)) return { ok: false, error: 'page_not_found' };
  if (String(found.row['PAGE TYPE'] || '').trim().toLowerCase() !== 'seller net') return { ok: false, error: 'not_allowed' };
  const fields = {};
  const submitted = body.fields || {};
  for (const key in submitted) {
    const column = String(key).trim().toUpperCase();
    if (!CLIENT_INPUT_FIELDS.includes(column)) return { ok: false, error: 'invalid_field' };
    const value = cleanSetting_(PAGE_SETTING_FIELDS[column], submitted[key]);
    if (value === null) return { ok: false, error: 'invalid_value', field: column };
    fields[column] = value;
  }
  const answered = String(found.row['CLIENT ANSWERED'] || '').split('|').map(s => s.trim()).filter(Boolean);
  CLIENT_LOCK_FIELDS.forEach(c => { if (c in fields && fields[c] !== '' && !answered.includes(c)) answered.push(c); });
  if (answered.join(' | ') !== String(found.row['CLIENT ANSWERED'] || '').trim()) fields['CLIENT ANSWERED'] = answered.join(' | ');
  if (Object.keys(fields).length) {
    // These are Global Settings, so every version of the page gets them
    const siblings = await otherVersions_(found);
    await update('pages', found.docId, fields);
    if (siblings.length) await shareGlobalSettings_(siblings, fields, null);
  }
  return { ok: true, page: (await findPage_(body.pageId)).row };
}

// --- Flip: Transactions, Draws and Financing ---
// Each is a list on the page (JSON). Completed ones are shared by every version (the version saving has the whole shared
// list); projected ones are each version's own, and one completed on any version leaves the others' projections.
//   FLIP TRANSACTIONS [{ ID, DESCRIPTION, DATE (YYYY-MM-DD), AMOUNT, CATEGORY, STATUS }]
//   FLIP DRAWS        [{ ID, DATE, STATUS, LINES: { draw item ID: amount }, CHANGES: { draw item ID: + or − amount } }]: the
//                     rehab's phases (first by date: Phase 1), each with its draw request and its change orders, which move
//                     money between the draw items (none without a hard money loan; no CHANGES without change orders)
//   FLIP REHAB        [{ ID, DESCRIPTION, AMOUNT, PHASE (its phase's number), ITEM (a draw item's ID, or blank), STATUS }]
//   FLIP PAYMENTS     [{ DATE (a payment's 1st), AMOUNT, STATUS }]: completed payments, and projected ones whose amount was overwritten
// Transactions and draws: completed must be dated today or earlier, projected today or later (Arizona time). A rehab line has
// its phase's date; a payment can be completed any time.
// The original draw items (FLIP DRAW ITEMS) and the draws expected (HM EXPECTED DRAWS) are the purchase's: each version's own
// before Building, shared from Building on. Flippers and collaborators can change the draw items only while Searching or
// Under Contract For Purchase; after that, only add new ones at $0 (from a rehab line). Admins any time. (The draw fee is a
// Purchase Setting.)
const FLIP_CATEGORIES = ['Buying Cost', 'Holding Cost', 'Selling Cost'];
const FLIP_STATUSES = ['Completed', 'Projected'];
const FLIP_LISTS = { transactions: 'FLIP TRANSACTIONS', draws: 'FLIP DRAWS', rehab: 'FLIP REHAB', payments: 'FLIP PAYMENTS' };
const flipList_ = (page, column) => { try { const x = JSON.parse(String(page[column] || '').trim() || '[]'); return Array.isArray(x) ? x : []; } catch (e) { return []; } };
const flipItemKey_ = (column, item) => (column === 'FLIP PAYMENTS' ? item.DATE : item.ID);

// A Flip page from before the Rehab card: its Rehab Cost transactions (on every version that has any) move into the Rehab
// card (FLIP REHAB) in Phase 1, keeping their status, with no draw-sheet line yet; a version with no phases gets a projected
// Phase 1 dated today.
async function moveRehabCosts_(page) {
  const versions = (await sellerNetVersions_(page)).filter(p => flipList_(p, 'FLIP TRANSACTIONS').some(t => t && t.CATEGORY === 'Rehab Cost'));
  for (const p of versions) {
    const tx = flipList_(p, 'FLIP TRANSACTIONS');
    const rehab = flipList_(p, 'FLIP REHAB');
    const moving = tx.filter(t => t && t.CATEGORY === 'Rehab Cost' && !rehab.some(r => r.ID === t.ID));
    const keep = tx.filter(t => !(t && t.CATEGORY === 'Rehab Cost'));
    const fields = {
      'FLIP TRANSACTIONS': keep.length ? JSON.stringify(keep) : '',
      'FLIP REHAB': JSON.stringify(rehab.concat(moving.map(t => ({ ID: t.ID, DESCRIPTION: t.DESCRIPTION, AMOUNT: t.AMOUNT, PHASE: 1, ITEM: '', STATUS: t.STATUS })))),
    };
    if (!flipList_(p, 'FLIP DRAWS').length) fields['FLIP DRAWS'] = JSON.stringify([{ ID: 'phase1', DATE: phoenixToday_(), STATUS: 'Projected', LINES: {} }]);
    await update('pages', p._id, fields);
  }
}

async function saveFlip_(id, account, body) {
  const found = await findPage_(body.pageId);
  if (!found || !canSeePage_(found.row, id, account) || isTrashed_(found.row)) return { ok: false, error: 'page_not_found' };
  if (pageTypeOf_(found.row) !== 'flip') return { ok: false, error: 'not_allowed' };
  // (the lender can only look)
  const page = found.row;
  const isAdmin = isAdmin_(account);
  const onPage = PAGE_PEOPLE_COLUMNS.some(c => phoneToId_(page[c]) === id) || moreCollaborators_(page).includes(id);
  if (!isAdmin && !onPage) return { ok: false, error: 'not_allowed' };
  const today = phoenixToday_();
  const day = v => (/^\d{4}-\d{2}-\d{2}$/.test(String(v || '')) && !isNaN(new Date(v + 'T12:00:00')) ? String(v) : null);
  const money = v => { const n = Number(v); return isFinite(n) && n >= 0 && n <= 100000000 ? Math.round(n * 100) / 100 : null; };
  const status = v => FLIP_STATUSES.find(x => x === v) || null;
  const datedOk = (st, date) => (st === 'Completed' ? date <= today : date >= today);
  const fields = {};

  // The purchase's: the original draw items, and the draws expected
  const status_ = String(page['LISTING STATUS'] || '').trim();
  const beforePurchase = FLIP_BEFORE_PURCHASE.includes(status_);
  if ('drawItems' in body) {
    const v = cleanSetting_('drawItems', JSON.stringify(body.drawItems || []));
    if (v === null) return { ok: false, error: 'invalid_draw_items' };
    // (after the purchase, a flipper or collaborator only adds new lines at $0, from a rehab line)
    if (!isAdmin && !beforePurchase) {
      const was = flipList_(page, 'FLIP DRAW ITEMS');
      const next = flipList_({ x: v }, 'x');
      const same = was.every(w => next.some(n => n.ID === w.ID && n.NAME === w.NAME && Number(n.AMOUNT) === Number(w.AMOUNT)));
      if (!same || next.some(n => !was.some(w => w.ID === n.ID) && Number(n.AMOUNT) !== 0)) return { ok: false, error: 'draw_items_locked' };
    }
    fields['FLIP DRAW ITEMS'] = v === '[]' ? '' : v;
  }
  // The Timeline: the Rehab Finished Date (every version's; from Listed on, only admins change it, in Global Settings), and
  // this version's sale's Offer Acceptance Date (the page works it out from the Days On Market and the List Date it shows).
  // m/d/yyyy, or blank.
  const flipStatuses = LISTING_STATUS_LISTS.flip;
  if ('rehabFinished' in body && !isAdmin && flipStatuses.indexOf(status_) >= flipStatuses.indexOf('Listed')) return { ok: false, error: 'rehab_locked' };
  for (const [key, column] of [['rehabFinished', 'REHAB FINISHED DATE'], ['saleOfferAcceptance', 'SALE OFFER ACCEPTANCE DATE']]) {
    if (!(key in body)) continue;
    const v = cleanSetting_('date', body[key]);
    if (v === null) return { ok: false, error: 'invalid_date' };
    fields[column] = v;
  }
  if ('expectedDraws' in body) {
    const v = cleanSetting_('int', body.expectedDraws);
    if (v === null || (v !== '' && v > 100)) return { ok: false, error: 'invalid_expected_draws' };
    fields['HM EXPECTED DRAWS'] = v;
  }

  // The lists
  const lists = {};
  if ('transactions' in body) {
    const out = [];
    for (const t of Array.isArray(body.transactions) ? body.transactions : [null]) {
      const item = { ID: cleanSetting_('id', t && t.ID), DESCRIPTION: cleanText_(t && t.DESCRIPTION, 120), DATE: day(t && t.DATE),
        AMOUNT: money(t && t.AMOUNT), CATEGORY: FLIP_CATEGORIES.find(c => c === (t && t.CATEGORY)) || null, STATUS: status(t && t.STATUS) };
      if (Object.values(item).some(v => v === null || v === '') || out.some(x => x.ID === item.ID)) return { ok: false, error: 'invalid_transaction' };
      if (!datedOk(item.STATUS, item.DATE)) return { ok: false, error: 'bad_date', id: item.ID };
      out.push(item);
    }
    if (out.length > 300) return { ok: false, error: 'too_many' };
    lists['FLIP TRANSACTIONS'] = out;
  }
  if ('draws' in body) {
    const items = flipList_({ x: 'drawItems' in body ? fields['FLIP DRAW ITEMS'] : page['FLIP DRAW ITEMS'] }, 'x');
    const out = [];
    for (const d of Array.isArray(body.draws) ? body.draws : [null]) {
      const item = { ID: cleanSetting_('id', d && d.ID), DATE: day(d && d.DATE), STATUS: status(d && d.STATUS), LINES: {} };
      if (!item.ID || !item.DATE || !item.STATUS || out.some(x => x.ID === item.ID)) return { ok: false, error: 'invalid_draw' };
      for (const [line, amount] of Object.entries((d && d.LINES) || {})) {
        const a = money(amount);
        if (a === null || !items.some(x => x.ID === line)) return { ok: false, error: 'invalid_draw' };
        if (a > 0) item.LINES[line] = a;
      }
      const changes = {};
      for (const [line, amount] of Object.entries((d && d.CHANGES) || {})) {
        const a = money(Math.abs(Number(amount)));
        if (a === null || !items.some(x => x.ID === line)) return { ok: false, error: 'invalid_draw' };
        if (a > 0) changes[line] = Number(amount) < 0 ? -a : a;
      }
      if (Math.abs(Object.values(changes).reduce((t, a) => t + a, 0)) > 0.005) return { ok: false, error: 'unbalanced_changes' };
      if (Object.keys(changes).length) item.CHANGES = changes;
      if (!datedOk(item.STATUS, item.DATE)) return { ok: false, error: 'bad_date', id: item.ID };
      out.push(item);
    }
    if (out.length > 100) return { ok: false, error: 'too_many' };
    // Each line's draws, in date order, can't add up to more than the line's original amount and the change orders by then
    // shortcut: the cap at the construction holdback (a share of the items when Max Rehab % is under 100%) is the page's check
    const left = Object.fromEntries(items.map(x => [x.ID, Number(x.AMOUNT)]));
    for (const x of out.slice().sort((a, b) => a.DATE.localeCompare(b.DATE))) {
      Object.entries(x.CHANGES || {}).forEach(([l, a]) => { left[l] += a; });
      Object.entries(x.LINES).forEach(([l, a]) => { left[l] -= a; });
      if (Object.values(left).some(v => v < -0.005)) return { ok: false, error: 'over_draw_line' };
    }
    lists['FLIP DRAWS'] = out;
  }
  if ('rehab' in body) {
    const items = flipList_({ x: 'drawItems' in body ? fields['FLIP DRAW ITEMS'] : page['FLIP DRAW ITEMS'] }, 'x');
    const out = [];
    for (const r of Array.isArray(body.rehab) ? body.rehab : [null]) {
      const phase = Number(r && r.PHASE);
      const item = { ID: cleanSetting_('id', r && r.ID), DESCRIPTION: cleanText_(r && r.DESCRIPTION, 120), AMOUNT: money(r && r.AMOUNT),
        PHASE: Number.isInteger(phase) && phase >= 1 && phase <= 100 ? phase : null, ITEM: String((r && r.ITEM) || ''), STATUS: status(r && r.STATUS) };
      if (!item.ID || !item.DESCRIPTION || item.AMOUNT === null || item.PHASE === null || !item.STATUS || out.some(x => x.ID === item.ID)
        || (item.ITEM && !items.some(x => x.ID === item.ITEM))) return { ok: false, error: 'invalid_rehab' };
      out.push(item);
    }
    if (out.length > 300) return { ok: false, error: 'too_many' };
    lists['FLIP REHAB'] = out;
  }
  if ('payments' in body) {
    const out = [];
    for (const p of Array.isArray(body.payments) ? body.payments : [null]) {
      const item = { DATE: day(p && p.DATE), AMOUNT: money(p && p.AMOUNT), STATUS: status(p && p.STATUS) };
      if (Object.values(item).some(v => v === null) || !item.DATE.endsWith('-01') || out.some(x => x.DATE === item.DATE)) return { ok: false, error: 'invalid_payment' };
      // (a payment's date is set by the schedule; it can be completed early)
      out.push(item);
    }
    if (out.length > 120) return { ok: false, error: 'too_many' };
    lists['FLIP PAYMENTS'] = out;
  }
  Object.entries(lists).forEach(([c, list]) => { fields[c] = list.length ? JSON.stringify(list) : ''; });
  if (!Object.keys(fields).length) return { ok: false, error: 'nothing_to_save' };

  // Every other version: the completed lists (and, from Building on, the purchase's) are theirs too
  const siblings = await otherVersions_(found);
  await update('pages', found.docId, fields);
  const purchaseKeys = ['FLIP DRAW ITEMS', 'HM EXPECTED DRAWS'].filter(c => c in fields);
  for (const p of siblings) {
    const own = {};
    Object.entries(lists).forEach(([c, list]) => {
      const done = list.filter(x => x.STATUS === 'Completed');
      const doneKeys = new Set(done.map(x => flipItemKey_(c, x)));
      const mine = flipList_(p, c).filter(x => x && x.STATUS !== 'Completed' && !doneKeys.has(flipItemKey_(c, x)));
      const next = done.concat(mine);
      own[c] = next.length ? JSON.stringify(next) : '';
    });
    if (!beforePurchase) purchaseKeys.forEach(c => { own[c] = fields[c]; });
    if ('REHAB FINISHED DATE' in fields) own['REHAB FINISHED DATE'] = fields['REHAB FINISHED DATE'];
    if (Object.keys(own).length) await update('pages', p._id, own);
  }
  return { ok: true, page: (await findPage_(body.pageId)).row };
}

// Admins: a Flip version's Original Projections, frozen (JSON, as the page works them out; see pages.html), or blank to follow
// their sources again. body: { pageId, originals (an object, or '' to re-sync), allVersions (with '': every version) }
async function saveOriginals_(account, body) {
  if (!isAdmin_(account)) return { ok: false, error: 'not_admin' };
  const found = await findPage_(body.pageId);
  if (!found || isTrashed_(found.row) || pageTypeOf_(found.row) !== 'flip') return { ok: false, error: 'page_not_found' };
  let value = '';
  if (body.originals !== '' && body.originals != null) {
    if (typeof body.originals !== 'object' || Array.isArray(body.originals)) return { ok: false, error: 'invalid_originals' };
    value = JSON.stringify(body.originals);
    if (value.length > 30000) return { ok: false, error: 'invalid_originals' };
  }
  const targets = value === '' && body.allVersions === true ? (await sellerNetVersions_(found.row)).filter(p => !isTrashed_(p)) : [found.row];
  for (const p of targets) await update('pages', p._id, { 'ORIGINAL PROJECTIONS': value });
  return { ok: true, page: (await findPage_(body.pageId)).row };
}

// Admins: what's saved as the deal moves along (see pages.html). side: 'purchase' (Flip: ESCROW LINES, on every version: the
// purchase is shared once it's saved), 'sale' (this version's closing: a Flip's SALE ESCROW LINES, the others' ESCROW LINES)
// or 'rate' (a Buyer Breakdown's, or a Flip mortgage's, LOCKED INTEREST RATE: this version's). lines: a list (or the rate), or '' to drop it (with
// allVersions, on every version).
async function saveFlipLines_(account, body) {
  if (!isAdmin_(account)) return { ok: false, error: 'not_admin' };
  const found = await findPage_(body.pageId);
  const type = found ? pageTypeOf_(found.row) : '';
  if (!(type in LISTING_STATUS_LISTS) || isTrashed_(found.row)) return { ok: false, error: 'page_not_found' };
  const column = { flip: { purchase: 'ESCROW LINES', sale: 'SALE ESCROW LINES', rate: 'LOCKED INTEREST RATE' }, 'seller net': { sale: 'ESCROW LINES' },
    'buyer breakdown': { sale: 'ESCROW LINES', rate: 'LOCKED INTEREST RATE' } }[type][body.side];
  if (!column) return { ok: false, error: 'invalid_side' };
  const value = body.lines === '' ? '' : body.side === 'rate' ? cleanSetting_('rate', body.lines) || null
    : Array.isArray(body.lines) ? cleanSetting_('escrowLines', JSON.stringify(body.lines)) : null;
  if (value === null) return { ok: false, error: 'invalid_lines' };
  const every = body.side === 'purchase' || (value === '' && body.allVersions === true);
  const targets = every ? (await sellerNetVersions_(found.row)).filter(p => !isTrashed_(p)) : [found.row];
  for (const p of targets) await update('pages', p._id, { [column]: value });
  return { ok: true, page: (await findPage_(body.pageId)).row };
}

// --- Trash ---
// A trashed page (TRASHED true, with the day in TRASHED DATE) isn't deleted: it's left out of every page list and version
// dropdown and can't be opened (by anyone, admins included) until an admin restores it from the home page's Trash card.
const isTrashed_ = p => p['TRASHED'] === true || /^true$/i.test(String(p['TRASHED'] ?? '').trim());
// Every version of a page, itself included (trashed ones too): a Seller Net's are the same home and sellers
// (sellerNetVersions_), a Buyer Breakdown's the same address, as its version dropdown lists them
async function pageVersions_(page) {
  const type = String(page['PAGE TYPE'] || '').trim().toLowerCase();
  if (hasListing_(page)) return sellerNetVersions_(page);
  const key = addressKey_(page);
  return (await rows('pages')).filter(p => String(p['PAGE ID'] || '').trim() && String(p['PAGE TYPE'] || '').trim().toLowerCase() === type && addressKey_(p) === key);
}

// Admins only: moves a page to the trash. body: { pageId, confirmPageId (the same page ID again, so a call meant for
// another page can't trash this one), allVersions (every version of it, not just this one) }. → { ok, count }
async function trashPage_(account, body) {
  if (!isAdmin_(account)) return { ok: false, error: 'not_admin' };
  const found = await findPage_(body.pageId);
  if (!found || isTrashed_(found.row)) return { ok: false, error: 'page_not_found' };
  if (String(body.confirmPageId || '').trim().toUpperCase() !== String(found.row['PAGE ID']).trim().toUpperCase()) return { ok: false, error: 'not_confirmed' };
  const targets = body.allVersions === true ? (await pageVersions_(found.row)).filter(p => !isTrashed_(p)) : [found.row];
  const today = new Date();
  for (const p of targets) await update('pages', p._id, { 'TRASHED': true, 'TRASHED DATE': new Date(today.getFullYear(), today.getMonth(), today.getDate()) });
  return { ok: true, count: targets.length };
}

// Admins only: takes a page out of the trash (with allVersions, every trashed version of it), so it lists and opens again
// for everyone on it. body: { pageId, allVersions }. → { ok, count }
async function restorePage_(account, body) {
  if (!isAdmin_(account)) return { ok: false, error: 'not_admin' };
  const found = await findPage_(body.pageId);
  if (!found || !isTrashed_(found.row)) return { ok: false, error: 'page_not_found' };
  const targets = body.allVersions === true ? (await pageVersions_(found.row)).filter(isTrashed_) : [found.row];
  for (const p of targets) await update('pages', p._id, { 'TRASHED': false, 'TRASHED DATE': '' });
  return { ok: true, count: targets.length };
}

// Admins only: a new PAGES document copied from this page, with the next free PAGE ID,
// the given VERSION TITLE and today's VERSION DATE
async function createVersion_(id, account, body) {
  if (!isAdmin_(account)) return { ok: false, error: 'not_admin' };
  const title = cleanText_(body.title, 80);
  if (!title) return { ok: false, error: 'missing_title' };
  const found = await findPage_(body.pageId);
  if (!found || !canSeePage_(found.row, id, account)) return { ok: false, error: 'page_not_found' };
  return { ok: true, pageId: await copyPage_(found.docId, { 'VERSION TITLE': title }) };
}
// A copy of a page as a new version dated today, with these changes. → its PAGE ID
async function copyPage_(docId, changes) {
  const source = (await db.collection('pages').doc(docId).get()).data();
  return withLock('pages', async () => {
    const next = String(await nextPageId_());
    const copy = Object.assign({}, source, changes);
    delete copy._order;
    const today = new Date();
    copy['PAGE ID'] = next;
    copy['VERSION DATE'] = new Date(today.getFullYear(), today.getMonth(), today.getDate());
    await add('pages', copy, next);
    return next;
  });
}

// This account's latest bank balance (the newest Date) and every one of its transactions.
// Column names are matched without regard to case ("Date", "DATE").
async function cashFlow_(id, account) {
  if (!hasRole_(account, 'CUM')) return { ok: false, error: 'not_allowed' };
  await rollSpendingBudgets_(id);
  const savingsAllocation = await savingsAllocation_(id);
  const get = (r, name) => {
    const key = Object.keys(r).filter(k => k.toUpperCase() === name)[0];
    return key === undefined ? '' : String(r[key]).trim();
  };
  const mine = r => phoneToId_(get(r, 'ACCOUNT ID')) === id;
  const time = text => { const t = new Date(text).getTime(); return isNaN(t) ? -Infinity : t; };
  let balance = null;
  (await rows('cumBalances')).filter(mine).forEach(r => {
    const next = { date: get(r, 'DATE'), amount: get(r, 'BALANCE') };
    // The newest date wins; on the same date, the later entry wins
    if (!balance || time(next.date) >= time(balance.date)) balance = next;
  });
  // Split invoices name the other person (preferred or first name from the ACCOUNT LIST)
  const names = {};
  // ...and the edit menu's "Split with" choices: everyone else with CUM = TRUE
  const splitPeople = [];
  (await rows('accounts')).forEach(r => {
    const rid = phoneToId_(r['ACCOUNT ID']);
    names[rid] = String(r['PREFERRED NAME'] || r['FIRST NAME'] || '').trim();
    if (rid.length === 10 && rid !== id && hasRole_(r, 'CUM')) splitPeople.push({ id: rid, name: fullName_(r) || rid });
  });
  splitPeople.sort((a, b) => a.name.localeCompare(b.name));
  const roadhouse = await roadhouseSettings_(id);
  const now = new Date();
  const today = new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime();
  const dayTime = text => { const d = String(text).match(/^(\d{1,2})\/(\d{1,2})\/(\d{4})$/); return d ? new Date(Number(d[3]), Number(d[1]) - 1, Number(d[2])).getTime() : NaN; };
  const transactions = cumEntries_((await cumTransactionRows_()).rows, id)
    // A Spending Budget comes off the list on its Monday (no catch-up question)
    .filter(e => !(e.part === 'main' && isSavings_(e) && dayTime(e.date) <= today))
    .map(e => {
    // A Roadhouse Paycheck: its shifts (for the edit menu) and how the amount is worked out (listed under it)
    if (e.shifts) {
      const pay = roadhousePay_(e.shifts, roadhouse || {});
      e.lines = roadhouseLines_(pay);
    }
    if (e.part === 'split') e.note = 'Owed to ' + (names[e.ownerId] || 'the account holder');
    if (e.part === 'receive') e.note = 'From ' + (names[e.person] || 'split');
    if (e.paymentLabel) e.note += ' · ' + e.paymentLabel;
    if (e.part === 'receive') e.personName = names[e.person] || '';
    delete e.ownerId;
    delete e.paymentLabel;
    return e;
  });
  return { ok: true, balance, transactions, splitPeople, roadhouse, savingsAllocation };
}

// --- Savings Allocation ---
// Money in the bank account that's set aside for savings (cumSettings SAVINGS ALLOCATION). It comes off the running
// balance right away. Each Spending Budget can set more aside (its SAVINGS ALLOCATION, going out with it); on the
// budget's Monday that amount is added to the account's Savings Allocation.
const CUM_ALLOCATION = 'SAVINGS ALLOCATION';
const cumToday_ = () => { const now = new Date(); return new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime(); };
const cumDayTime_ = text => { const d = String(text).match(/^(\d{1,2})\/(\d{1,2})\/(\d{4})$/); return d ? new Date(Number(d[3]), Number(d[1]) - 1, Number(d[2])).getTime() : NaN; };
async function savingsAllocation_(id) {
  const r = await getRow('cumSettings', id);
  return cumRound_(cumNumber_(r ? r[CUM_ALLOCATION] : 0));
}
// Spending Budgets whose Monday has come: each is checked off and its savings allocation added to the account's, in one
// write so it's only counted once
async function rollSpendingBudgets_(id) {
  const today = cumToday_();
  const due = list => list.filter(t => t.accountId === id && !t.paid && isSavings_(t) && cumDayTime_(t.date) <= today);
  if (!due((await cumTransactionRows_()).rows).length) return;
  await withLock('cumTransactions', async () => {
    forgetRows('cumTransactions');
    const data = await cumTransactionRows_();
    const list = due(data.rows);
    if (!list.length) return;
    const batch = db.batch();
    list.forEach(t => batch.update(db.collection('cumTransactions').doc(String(t.docId)), { [data.col.paid || 'PAID']: true }));
    const total = cumRound_(list.reduce((s, t) => s + t.allocation, 0));
    if (total) batch.set(db.collection('cumSettings').doc(id), { 'ACCOUNT ID': id, [CUM_ALLOCATION]: FieldValue.increment(total) }, { merge: true });
    await batch.commit();
  });
  forgetRows('cumTransactions');
  forgetRows('cumSettings');
}
// A savings allocation as typed: blank is 0; otherwise $0 to $100,000,000 (NaN when it isn't)
function cumAllocation_(value) {
  const t = String(value == null ? '' : value).trim().replace(/[$,\s]/g, '');
  if (t === '') return 0;
  const n = Number(t);
  return isFinite(n) && n >= 0 && n <= 100000000 ? cumRound_(n) : NaN;
}
// The account's Savings Allocation, as the person sets it. body: { amount }
async function saveSavingsAllocation_(id, account, body) {
  if (!hasRole_(account, 'CUM')) return { ok: false, error: 'not_allowed' };
  if (String(body.amount == null ? '' : body.amount).trim() === '') return { ok: false, error: 'invalid_allocation' };
  const amount = cumAllocation_(body.amount);
  if (isNaN(amount)) return { ok: false, error: 'invalid_allocation' };
  await db.collection('cumSettings').doc(id).set({ 'ACCOUNT ID': id, [CUM_ALLOCATION]: amount }, { merge: true });
  forgetRows('cumSettings');
  return { ok: true };
}

// --- Roadhouse Paycheck ---
// A paycheck worked out from shifts (HOURS, SALES, TIP %) and the account's Roadhouse Paycheck Settings (one cumSettings
// document per account, by ACCOUNT ID). Percents are stored as decimals (0.03 for 3%).
const ROADHOUSE_TYPE = 'Roadhouse Paycheck';
const ROADHOUSE_SHIFTS = 'ROADHOUSE SHIFTS';
const ROADHOUSE_MAX_SHIFTS = 14;
const ROADHOUSE_FIELDS = {
  payout: 'TIP POOL PAYOUT %', received: 'TIP POOL RECEIVED %', rate: 'HOURLY RATE',
  az: 'AZ TAX %', fitw: 'FITW TAX %', med: 'MED TAX %', ss: 'SS TAX %',
};
const ROADHOUSE_TAXES = [['az', 'AZ Tax'], ['fitw', 'FITW Tax'], ['med', 'MED Tax'], ['ss', 'SS Tax']];
const isRoadhouse_ = t => String(t.type || '').trim().toLowerCase() === ROADHOUSE_TYPE.toLowerCase();

// This account's settings as numbers ({ payout, received, rate, az, fitw, med, ss }), or null before they're saved
async function roadhouseSettings_(id) {
  const r = await getRow('cumSettings', id);
  if (!r) return null;
  const out = {};
  Object.keys(ROADHOUSE_FIELDS).forEach(k => { out[k] = cumNumber_(r[ROADHOUSE_FIELDS[k]]); });
  return out;
}

// The shifts saved on a transaction: [{ hours, sales, tipPercent (0-100) }]
function roadhouseShifts_(text) {
  try {
    const list = JSON.parse(String(text || '[]'));
    return Array.isArray(list) ? list.map(s => ({ hours: Number(s.hours) || 0, sales: Number(s.sales) || 0, tipPercent: Number(s.tipPercent) || 0 })) : [];
  } catch (e) { return []; }
}

// The paycheck: wages (hourly rate x hours, no overtime) plus tips (each shift's sales x its tip %, less the tip pool
// payout (sales x payout %), plus the tip pool received (that payout x received %)) is the earned income; each tax is a
// percent of the earned income, and the paycheck is what's left
function roadhousePay_(shifts, s) {
  const hours = shifts.reduce((t, x) => t + x.hours, 0);
  const sales = shifts.reduce((t, x) => t + x.sales, 0);
  const wages = cumRound_(hours * (s.rate || 0));
  const tips = cumRound_(shifts.reduce((t, x) => t + x.sales * x.tipPercent / 100, 0));
  const payout = cumRound_(sales * (s.payout || 0));
  const received = cumRound_(sales * (s.payout || 0) * (s.received || 0));
  const earned = cumRound_(wages + tips - payout + received);
  const taxes = {};
  ROADHOUSE_TAXES.forEach(([k]) => { taxes[k] = cumRound_(earned * (s[k] || 0)); });
  const net = cumRound_(earned - ROADHOUSE_TAXES.reduce((t, [k]) => t + taxes[k], 0));
  return { hours: cumRound_(hours), wages, tips, payout, received, earned, taxes, net };
}
function roadhouseLines_(pay) {
  return [
    { description: 'Wages (' + pay.hours + ' hours)', amount: pay.wages },
    { description: 'Tips', amount: pay.tips },
    { description: 'Tip Pool Payout', amount: -pay.payout },
    { description: 'Tip Pool Received', amount: pay.received },
  ].concat(ROADHOUSE_TAXES.map(([k, label]) => ({ description: label, amount: -pay.taxes[k] })))
    .filter(l => l.amount !== 0);
}

// Add (no body.row) or edit (body.row + body.original { date, description }) a Roadhouse Paycheck.
// body: { date (YYYY-MM-DD), shifts: [{ hours, sales, tipPercent (0-100) }] (1 to 14) }
async function saveRoadhousePaycheck_(id, account, body) {
  if (!hasRole_(account, 'CUM')) return { ok: false, error: 'not_allowed' };
  const m = String(body.date || '').match(/^(\d{4})-(\d{2})-(\d{2})$/);
  if (!m) return { ok: false, error: 'invalid_date' };
  const date = new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3]));
  const list = Array.isArray(body.shifts) ? body.shifts : [];
  if (!list.length || list.length > ROADHOUSE_MAX_SHIFTS) return { ok: false, error: 'invalid_shifts' };
  const num = v => (String(v == null ? '' : v).trim() === '' ? NaN : Number(String(v).replace(/[$,%\s]/g, '')));
  const shifts = [];
  for (const sh of list) {
    const hours = num((sh || {}).hours), sales = num(sh.sales), tipPercent = num(sh.tipPercent);
    if (!isFinite(hours) || hours <= 0 || hours > 24) return { ok: false, error: 'invalid_shift_hours' };
    if (!isFinite(sales) || sales < 0 || sales > 1000000) return { ok: false, error: 'invalid_shift_sales' };
    if (!isFinite(tipPercent) || tipPercent < 0 || tipPercent > 100) return { ok: false, error: 'invalid_shift_tip' };
    shifts.push({ hours: cumRound_(hours), sales: cumRound_(sales), tipPercent: Math.round(tipPercent * 1000) / 1000 });
  }
  const settings = await roadhouseSettings_(id);
  if (!settings) return { ok: false, error: 'roadhouse_settings_missing' };
  const amount = roadhousePay_(shifts, settings).net;
  return withLock('cumTransactions', async () => {
    const data = await cumTransactionRows_();
    const col = data.col;
    if (!col.type) throw new Error('Transactions are missing a TYPE column');
    const fields = { [col.date]: date, [col.description]: ROADHOUSE_TYPE, [col.amount]: amount, [col.shifts || ROADHOUSE_SHIFTS]: JSON.stringify(shifts) };
    if (body.row) {
      const target = data.rows.filter(t => t.rowNumber === Number(body.row))[0];
      if (!target || target.accountId !== id || !isRoadhouse_(target)) return { ok: false, error: 'not_found' };
      const original = body.original || {};
      if (String(original.date).trim() !== target.date || String(original.description).trim() !== target.description) return { ok: false, error: 'changed' };
      await update('cumTransactions', target.docId, fields);
      return { ok: true, row: target.rowNumber };
    }
    fields[col.id] = id;
    fields[col.type] = ROADHOUSE_TYPE;
    if (col.paid) fields[col.paid] = false;
    const made = await add('cumTransactions', fields);
    return { ok: true, row: made.order };
  });
}

// The account's Roadhouse Paycheck Settings. body: { payout, received, az, fitw, med, ss } as percents (0-100) and
// rate (dollars and cents). Paychecks not yet checked off are worked out again with the new settings.
async function saveRoadhouseSettings_(id, account, body) {
  if (!hasRole_(account, 'CUM')) return { ok: false, error: 'not_allowed' };
  const fields = { 'ACCOUNT ID': id };
  const settings = {};
  for (const k of Object.keys(ROADHOUSE_FIELDS)) {
    const t = String(body[k] == null ? '' : body[k]).trim().replace(/[$,%\s]/g, '');
    const n = Number(t);
    if (t === '' || !isFinite(n) || n < 0 || (k === 'rate' ? n > 1000 : n > 100)) return { ok: false, error: 'invalid_' + k };
    settings[k] = k === 'rate' ? cumRound_(n) : Math.round(n * 1e4) / 1e6;
    fields[ROADHOUSE_FIELDS[k]] = settings[k];
  }
  // Every value is saved (0 included)
  const ref = db.collection('cumSettings').doc(id);
  const data = {};
  Object.keys(fields).forEach(k => { data[k] = fields[k]; });
  await ref.set(data, { merge: true });
  await withLock('cumTransactions', async () => {
    const tx = await cumTransactionRows_();
    for (const t of tx.rows) {
      if (t.accountId !== id || t.paid || !isRoadhouse_(t)) continue;
      const net = roadhousePay_(t.shifts, settings).net;
      if (cumNumber_(t.amount) !== net) await update('cumTransactions', t.docId, { [tx.col.amount]: net });
    }
  });
  return { ok: true };
}

const CUM_LINE_ITEMS = 20;
// A split person's share can be paid in up to this many set amounts (SPLIT PAYMENT n ...) plus "the rest"
const CUM_SPLIT_PAYMENTS = 10;

// Every transaction with its row number (its _order). Rows can carry up to 20 line
// items (RENT ITEM n ...): each has an amount (positive charges, negative credits), can be split with another account
// (SPLIT ID gets invoiced AMOUNT x SPLIT PERCENT) and can be paid on its own date instead of with the main charge.
// col holds each part's column name ('' when there's no such column).
async function cumTransactionRows_() {
  const all = await rows('cumTransactions');
  const headers = await columns('cumTransactions');
  const upper = headers.map(h => String(h).trim().toUpperCase().replace(/\s+/g, ' '));
  // "SEPERATE" and "SEPARATE" both work
  const find = name => {
    let i = upper.indexOf(name);
    if (i < 0) i = upper.indexOf(name.replace(/SEPERATE/g, 'SEPARATE'));
    return i >= 0 ? headers[i] : '';
  };
  const col = {
    id: find('ACCOUNT ID'), date: find('DATE'), description: find('DESCRIPTION'), amount: find('AMOUNT'), type: find('TYPE'),
    paid: find('PAID'), shifts: find(ROADHOUSE_SHIFTS), allocation: find(CUM_ALLOCATION), splitDate: find('SPLIT PERSON DATE'), splitPaid: find('SPLIT PERSON PAID'), receivePaid: find('RECEIVING PERSON PAID'),
    items: [], payments: [],
  };
  for (let n = 1; n <= CUM_SPLIT_PAYMENTS; n++) {
    const p = 'SPLIT PAYMENT ' + n + ' ';
    col.payments.push({ n, date: find(p + 'DATE'), amount: find(p + 'AMOUNT'), received: find(p + 'RECEIVED'), paid: find(p + 'PAID') });
  }
  if (!col.id || !col.date || !col.description || !col.amount) throw new Error('Transactions are missing a column');
  for (let n = 1; n <= CUM_LINE_ITEMS; n++) {
    const p = 'RENT ITEM ' + n + ' ';
    col.items.push({
      n, description: find(p + 'DESCRIPTION'), amount: find(p + 'AMOUNT'), splitId: find(p + 'SPLIT ID'), percent: find(p + 'SPLIT PERCENT'),
      separate: find(p + 'PAID SEPERATE'), separateDate: find(p + 'SEPERATE DATE'), separatePaid: find(p + 'SEPERATE PAID'),
    });
  }
  const out = all.filter(line => Object.keys(line).some(k => String(line[k]).trim() !== '')).map(line => {
    const text = c => (!c ? '' : String(line[c]).trim());
    const yes = c => text(c).toUpperCase() === 'TRUE';
    const items = [];
    col.items.forEach(c => {
      if (!c.amount || (text(c.amount) === '' && text(c.description) === '')) return;
      const pct = text(c.percent);
      items.push({
        n: c.n,
        description: text(c.description),
        amount: cumNumber_(text(c.amount)),
        splitId: phoneToId_(text(c.splitId)),
        percent: cumNumber_(pct) / (/%/.test(pct) ? 100 : 1),
        separate: yes(c.separate),
        separateDate: text(c.separateDate),
        separatePaid: yes(c.separatePaid),
      });
    });
    const payments = col.payments.filter(c => c.amount && text(c.amount) !== '').map(c => ({
      n: c.n, date: text(c.date), amount: cumNumber_(text(c.amount)), received: yes(c.received), paid: yes(c.paid),
    }));
    return {
      rowNumber: line._order,
      docId: line._id,
      accountId: phoneToId_(line[col.id]),
      date: text(col.date),
      description: text(col.description),
      amount: text(col.amount),
      type: text(col.type),
      paid: yes(col.paid),
      shifts: roadhouseShifts_(text(col.shifts)),
      allocation: cumNumber_(text(col.allocation)),
      items,
      splitDate: text(col.splitDate),
      splitPaid: yes(col.splitPaid),
      receivePaid: yes(col.receivePaid),
      payments,
    };
  });
  return { col, rows: out };
}

// "1,707", "$56.70" or "(25)" as a number (blank is 0)
function cumNumber_(text) {
  const t = String(text).trim();
  const n = Number(t.replace(/[$,%\s()]/g, ''));
  if (!isFinite(n)) return 0;
  return /^\(.*\)$/.test(t) ? -Math.abs(n) : n;
}
const cumRound_ = n => Math.round(n * 100) / 100;

// What one account sees from the transactions. Each entry is one row on its page, with a key that names the part
// of the transaction it comes from:
//   main     the transaction itself (its account; hidden once PAID). With line items, the charge is the sum of the
//            items that aren't paid separately, listed under it.
//   item     a line item paid separately, on its own SEPERATE DATE (its account; hidden once SEPERATE PAID)
//   split    what a SPLIT ID person owes: each of their items x its percent, on SPLIT PERSON DATE (hidden once
//            SPLIT PERSON PAID)
//   receive  the same split, coming in to the transaction's account (hidden once RECEIVING PERSON PAID)
// A split can also come in as several payments (only when one person is split with): SPLIT PAYMENT n has its own date,
// amount and checkboxes (RECEIVED for the account holder, PAID for the person paying), and "the rest" of the share is the
// split above (SPLIT PERSON DATE and its checkboxes). Each shows and is checked off on its own (key ...:pN).

// The payments of one person's share, in order, the rest last: [{ n ('rest' for the rest), date, amount, locked }]
// (locked: already checked off by either person)
function cumSplitSchedule_(t, total) {
  const parts = t.payments.map(p => ({ n: p.n, date: p.date, amount: cumRound_(p.amount), locked: p.received || p.paid }));
  return parts.concat([{ n: 'rest', date: t.splitDate || t.date, amount: cumRound_(total - t.payments.reduce((s, p) => s + p.amount, 0)), locked: t.receivePaid || t.splitPaid }]);
}

function cumEntries_(list, id) {
  const out = [];
  list.forEach(t => {
    const mine = t.accountId === id;
    const entry = (part, extra) => {
      const e = { key: t.rowNumber + ':' + part, row: t.rowNumber, part, date: t.date, description: t.description, type: t.type, lines: [], itemized: t.items.length > 0 };
      Object.keys(extra).forEach(k => { e[k] = extra[k]; });
      return e;
    };
    if (mine && !t.paid) {
      if (!t.items.length) {
        out.push(entry('main', isRoadhouse_(t) ? { amount: t.amount, shifts: t.shifts, roadhouse: true }
          // A Spending Budget's savings allocation goes out with it (amount is the spending budget alone)
          : isSavings_(t) ? { amount: t.amount, allocation: t.allocation } : { amount: t.amount }));
      }
      else {
        const inline = t.items.filter(i => !i.separate);
        if (inline.length) {
          out.push(entry('main', {
            amount: String(cumRound_(-inline.reduce((s, i) => s + i.amount, 0))),
            lines: inline.map(i => ({ description: i.description || 'Item ' + i.n, amount: cumRound_(-i.amount) })),
            // Every line item as it's saved, for the edit menu (split percent as 0-100)
            items: t.items.map(i => ({ n: i.n, description: i.description, amount: i.amount, splitId: i.splitId, percent: i.splitId ? cumRound_(i.percent * 100) : '', separate: i.separate, separateDate: i.separateDate, separatePaid: i.separatePaid })),
            // Blank: their share comes in on the rent's date
            splitDate: t.splitDate,
          }));
        }
      }
    }
    if (mine) {
      t.items.forEach(i => {
        if (!i.separate || i.separatePaid) return;
        const e = entry('item', { item: i.n, date: i.separateDate || t.date, description: i.description || t.description, amount: String(cumRound_(-i.amount)), note: t.description });
        e.key += ':' + i.n;
        out.push(e);
      });
    }
    // Splits, one per person, from every line item that names them (paid separately or not)
    const people = {};
    t.items.forEach(i => {
      if (!i.splitId || i.splitId === t.accountId || !i.percent) return;
      (people[i.splitId] = people[i.splitId] || []).push(i);
    });
    const single = Object.keys(people).length === 1;
    Object.keys(people).forEach(person => {
      const items = people[person];
      const total = cumRound_(items.reduce((s, i) => s + i.amount * i.percent, 0));
      const lines = sign => items.map(i => ({ description: (i.description || 'Item ' + i.n) + ' (' + cumRound_(i.percent * 100) + '%)', amount: cumRound_(sign * i.amount * i.percent) }));
      // Paid in several payments: each one on its own, then the rest (the line breakdown only when it's one payment)
      const schedule = single ? cumSplitSchedule_(t, total) : null;
      const split = schedule && schedule.length > 1;
      const label = k => (split ? 'Payment ' + (k + 1) + ' of ' + schedule.length : '');
      if (mine) {
        // For the edit menu: the whole share and every payment of it
        const extra = { person, total, payments: schedule || [] };
        if (split) {
          t.payments.forEach((p, k) => {
            if (p.received) return;
            const e = entry('receive', Object.assign({ date: p.date, amount: String(cumRound_(p.amount)), payment: p.n, paymentLabel: label(k) }, extra));
            e.key += ':' + person + ':p' + p.n;
            out.push(e);
          });
        }
        if (!t.receivePaid && !(split && schedule[schedule.length - 1].amount === 0)) {
          const rest = split ? schedule[schedule.length - 1].amount : total;
          const e = entry('receive', Object.assign({ date: t.splitDate || t.date, amount: String(rest), lines: split ? [] : lines(1), paymentLabel: label(schedule ? schedule.length - 1 : 0) }, extra));
          e.key += ':' + person;
          out.push(e);
        }
      }
      if (person === id) {
        if (split) {
          t.payments.forEach((p, k) => {
            if (p.paid) return;
            const e = entry('split', { date: p.date, amount: String(cumRound_(-p.amount)), payment: p.n, paymentLabel: label(k), ownerId: t.accountId });
            e.key += ':p' + p.n;
            out.push(e);
          });
        }
        if (!t.splitPaid && !(split && schedule[schedule.length - 1].amount === 0)) {
          const rest = split ? schedule[schedule.length - 1].amount : total;
          out.push(entry('split', { date: t.splitDate || t.date, amount: String(-rest), lines: split ? [] : lines(-1), paymentLabel: label(schedule ? schedule.length - 1 : 0), ownerId: t.accountId }));
        }
      }
    });
  });
  return out;
}

// The columns behind one entry: its date and its paid checkbox
function cumCells_(col, entry) {
  if (entry.part === 'main') return { date: col.date, paid: col.paid };
  if (entry.part === 'item') { const c = col.items[entry.item - 1]; return { date: c.separateDate, paid: c.separatePaid }; }
  if (entry.payment) { const c = col.payments[entry.payment - 1]; return { date: c.date, paid: entry.part === 'split' ? c.paid : c.received }; }
  return { date: col.splitDate, paid: entry.part === 'split' ? col.splitPaid : col.receivePaid };
}

// Catch up on one entry: it happened (its paid checkbox goes TRUE) or it moves to a new date (body.date, YYYY-MM-DD).
// The entry must still show the date and description the person was looking at.
async function settleTransaction_(id, account, body, paid) {
  if (!hasRole_(account, 'CUM')) return { ok: false, error: 'not_allowed' };
  let date = null;
  if (!paid) {
    const m = String(body.date || '').match(/^(\d{4})-(\d{2})-(\d{2})$/);
    if (!m) return { ok: false, error: 'invalid_date' };
    date = new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3]));
  }
  return withLock('cumTransactions', async () => {
    const data = await cumTransactionRows_();
    const entry = cumEntries_(data.rows, id).filter(e => e.key === String(body.key))[0];
    if (!entry) return { ok: false, error: 'not_found' };
    const original = body.original || {};
    if (String(original.date).trim() !== entry.date || String(original.description).trim() !== entry.description) return { ok: false, error: 'changed' };
    const cells = cumCells_(data.col, entry);
    const c = paid ? cells.paid : cells.date;
    if (!c) throw new Error('Transactions are missing a ' + (paid ? 'paid' : 'date') + ' column');
    const target = data.rows.find(t => t.rowNumber === entry.row);
    const fields = { [c]: paid ? true : date };
    // Moving the payment itself: the splits and separately paid items that were following its date (their own date
    // is blank) stay on the old date, so they keep their own catch-up question instead of moving along with it
    if (!paid && entry.part === 'main') {
      const d = String(target.date).match(/^(\d{1,2})\/(\d{1,2})\/(\d{4})$/);
      const old = d ? new Date(Number(d[3]), Number(d[1]) - 1, Number(d[2])) : null;
      if (old) {
        const hasSplits = target.items.some(i => i.splitId && i.splitId !== target.accountId && i.percent);
        if (hasSplits && data.col.splitDate && !target.splitDate) fields[data.col.splitDate] = old;
        target.items.forEach(i => {
          const ic = data.col.items[i.n - 1];
          if (i.separate && !i.separateDate && ic && ic.separateDate) fields[ic.separateDate] = old;
        });
      }
    }
    await update('cumTransactions', target.docId, fields);
    return { ok: true };
  });
}

// Edit (date, description, amount) or delete one of this account's transactions
async function changeTransaction_(id, account, body, removeIt) {
  if (!hasRole_(account, 'CUM')) return { ok: false, error: 'not_allowed' };
  const data = await cumTransactionRows_();
  const target = data.rows.filter(t => t.rowNumber === Number(body.row))[0];
  if (!target || target.accountId !== id) return { ok: false, error: 'not_found' };
  // The transaction must still say what the person was looking at (otherwise it changed underneath them)
  // (One with line items has its total worked out from them, so only the date and description are checked and saved)
  const itemized = target.items.length > 0;
  const original = body.original || {};
  if (String(original.date).trim() !== target.date || String(original.description).trim() !== target.description || (!itemized && String(original.amount).trim() !== target.amount)) {
    return { ok: false, error: 'changed' };
  }
  if (removeIt) {
    await remove('cumTransactions', target.docId);
    return { ok: true };
  }
  const m = String(body.date || '').match(/^(\d{4})-(\d{2})-(\d{2})$/);
  if (!m) return { ok: false, error: 'invalid_date' };
  const description = cleanText_(body.description, 100);
  if (!description) return { ok: false, error: 'invalid_description' };
  const fields = {};
  fields[data.col.date] = new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3]));
  fields[data.col.description] = isSavings_(target) ? CUM_SAVINGS : description;
  if (isSavings_(target) && fields[data.col.date].getDay() !== 1) return { ok: false, error: 'not_monday' };
  if (itemized) {
    // Line item changes: [{ n, description, amount (negative for a credit), splitId (10 digits or blank), percent (0-100) }]
    const list = Array.isArray(body.items) ? body.items : [];
    for (let k = 0; k < list.length; k++) {
      const it = list[k] || {};
      const c = data.col.items[Number(it.n) - 1];
      if (!c || !c.amount || !target.items.some(i => i.n === Number(it.n))) return { ok: false, error: 'not_found' };
      const itemDescription = cleanText_(it.description, 100);
      if (!itemDescription) return { ok: false, error: 'invalid_item_description' };
      const itemAmount = Number(String(it.amount).replace(/[$,\s]/g, ''));
      if (String(it.amount).trim() === '' || !isFinite(itemAmount) || Math.abs(itemAmount) > 100000000) return { ok: false, error: 'invalid_item_amount' };
      const splitId = String(it.splitId || '').trim() === '' ? '' : phoneToId_(it.splitId);
      if (splitId !== '' && splitId.length !== 10) return { ok: false, error: 'invalid_split_id' };
      const percent = Number(it.percent);
      if (splitId && (String(it.percent).trim() === '' || !isFinite(percent) || percent <= 0 || percent > 100)) return { ok: false, error: 'invalid_split_percent' };
      if (!c.splitId || !c.percent) return { ok: false, error: 'not_found' };
      // Paid separately needs its own date (YYYY-MM-DD)
      const separate = it.separate === true;
      let separateDate = '';
      if (separate) {
        const sd = String(it.separateDate || '').match(/^(\d{4})-(\d{2})-(\d{2})$/);
        if (!sd) return { ok: false, error: 'invalid_separate_date' };
        if (!c.separate || !c.separateDate) return { ok: false, error: 'not_found' };
        separateDate = new Date(Number(sd[1]), Number(sd[2]) - 1, Number(sd[3]));
      }
      if (c.description) fields[c.description] = itemDescription;
      fields[c.amount] = Math.round(itemAmount * 100) / 100;
      fields[c.splitId] = splitId;
      fields[c.percent] = splitId ? percent / 100 : '';
      if (c.separate) fields[c.separate] = separate;
      if (c.separateDate) fields[c.separateDate] = separateDate;
    }
    await update('cumTransactions', target.docId, fields);
    return { ok: true };
  }
  // A positive amount; Expense rows are saved negative, Income rows positive (anything else keeps the old sign)
  const size = Number(String(body.amount).replace(/[$,\s]/g, ''));
  if (!isFinite(size) || size <= 0 || size > 100000000) return { ok: false, error: 'invalid_amount' };
  const type = target.type.toLowerCase();
  const negative = type === 'expense' || isSavings_(target) || (type !== 'income' && Number(target.amount.replace(/[$,\s]/g, '')) < 0);
  fields[data.col.amount] = Math.round((negative ? -size : size) * 100) / 100;
  if (isSavings_(target)) {
    const allocation = cumAllocation_(body.allocation);
    if (isNaN(allocation)) return { ok: false, error: 'invalid_allocation' };
    fields[data.col.allocation || CUM_ALLOCATION] = allocation;
  }
  await update('cumTransactions', target.docId, fields);
  return { ok: true };
}

// A new Income, Expense or Spending Budget transaction for this account, after the others (Expense and Spending Budget
// amounts are saved negative: a spending budget is money set aside, so it comes out of the balance)
const CUM_TYPES = { income: 'Income', expense: 'Expense', savings: 'Spending Budget' };
// A Spending Budget is always called "Spending Budget" and is on a Monday ("Savings Budget" was its first name)
const CUM_SAVINGS = 'Spending Budget';
const isSavings_ = t => /^(spending|savings) budget$/i.test(String(t.type || '').trim());
async function addTransaction_(id, account, body) {
  if (!hasRole_(account, 'CUM')) return { ok: false, error: 'not_allowed' };
  const kind = String(body.type || '').trim().toLowerCase();
  if (!CUM_TYPES[kind]) return { ok: false, error: 'invalid_type' };
  const m = String(body.date || '').match(/^(\d{4})-(\d{2})-(\d{2})$/);
  if (!m) return { ok: false, error: 'invalid_date' };
  if (kind === 'savings' && new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3])).getDay() !== 1) return { ok: false, error: 'not_monday' };
  const description = kind === 'savings' ? CUM_SAVINGS : cleanText_(body.description, 100);
  const allocation = kind === 'savings' ? cumAllocation_(body.allocation) : 0;
  if (isNaN(allocation)) return { ok: false, error: 'invalid_allocation' };
  if (!description) return { ok: false, error: 'invalid_description' };
  const size = Number(String(body.amount).replace(/[$,\s]/g, ''));
  if (!isFinite(size) || size <= 0 || size > 100000000) return { ok: false, error: 'invalid_amount' };
  return withLock('cumTransactions', async () => {
    const data = await cumTransactionRows_();
    const col = data.col;
    if (!col.type) throw new Error('Transactions are missing a TYPE column');
    // TYPE spelled the way it's already spelled ("Income" / "Expense" / "Spending Budget")
    const typeText = (data.rows.filter(t => t.type.toLowerCase() === CUM_TYPES[kind].toLowerCase())[0] || {}).type || CUM_TYPES[kind];
    const fields = {};
    fields[col.id] = id;
    fields[col.date] = new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3]));
    fields[col.description] = description;
    fields[col.amount] = Math.round((kind === 'income' ? size : -size) * 100) / 100;
    if (kind === 'savings') fields[col.allocation || CUM_ALLOCATION] = allocation;
    fields[col.type] = typeText;
    const made = await add('cumTransactions', fields);
    return { ok: true, row: made.order };
  });
}

// Add (no body.row) or edit (body.row + body.original { date, description }) one of this account's rent splits: a "Rent"
// transaction made of line items, each split with another account by a percent and paid with the rent or on its own day.
// body: { description, date (YYYY-MM-DD), splitDate (YYYY-MM-DD, or '' for the rent's date),
//         items: [{ n (its number when editing, else blank), description, amount (negative for a credit),
//                   splitId (10 digits or ''), percent (0-100), separate (true/false), separateDate (YYYY-MM-DD) }] }
// The items are saved as RENT ITEM 1..n in the order given; columns past the last item are cleared. Paid checkboxes stay.
async function saveRentSplit_(id, account, body) {
  if (!hasRole_(account, 'CUM')) return { ok: false, error: 'not_allowed' };
  const day = v => { const m = String(v || '').match(/^(\d{4})-(\d{2})-(\d{2})$/); return m ? new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3])) : null; };
  const date = day(body.date);
  if (!date) return { ok: false, error: 'invalid_date' };
  const splitDate = String(body.splitDate || '').trim() === '' ? '' : day(body.splitDate);
  if (splitDate === null) return { ok: false, error: 'invalid_date' };
  const description = cleanText_(body.description, 100);
  if (!description) return { ok: false, error: 'invalid_description' };
  const list = Array.isArray(body.items) ? body.items : [];
  if (!list.length || list.length > CUM_LINE_ITEMS) return { ok: false, error: 'invalid_items' };
  const items = [];
  for (const it of list) {
    const d = cleanText_((it || {}).description, 100);
    if (!d) return { ok: false, error: 'invalid_item_description' };
    const amount = Number(String(it.amount).replace(/[$,\s]/g, ''));
    if (String(it.amount).trim() === '' || !isFinite(amount) || amount === 0 || Math.abs(amount) > 100000000) return { ok: false, error: 'invalid_item_amount' };
    const percent = it.percent == null || String(it.percent).trim() === '' ? 0 : Number(it.percent);
    if (!isFinite(percent) || percent < 0 || percent > 100) return { ok: false, error: 'invalid_split_percent' };
    const splitId = percent > 0 ? phoneToId_(it.splitId || '') : '';
    if (percent > 0 && (splitId.length !== 10 || splitId === id)) return { ok: false, error: 'invalid_split_id' };
    const separate = it.separate === true;
    const separateDate = separate ? day(it.separateDate) : '';
    if (separateDate === null) return { ok: false, error: 'invalid_separate_date' };
    items.push({ n: Number(it.n) || 0, description: d, amount: Math.round(amount * 100) / 100, splitId, percent: percent / 100, separate, separateDate });
  }
  return withLock('cumTransactions', async () => {
    const data = await cumTransactionRows_();
    const col = data.col;
    if (!col.type || !col.splitDate || col.items.some(c => !c.description || !c.amount || !c.splitId || !c.percent || !c.separate || !c.separateDate || !c.separatePaid)) {
      throw new Error('Transactions are missing a rent split column');
    }
    let target = null;
    if (body.row) {
      target = data.rows.filter(t => t.rowNumber === Number(body.row))[0];
      if (!target || target.accountId !== id || !target.items.length) return { ok: false, error: 'not_found' };
      const original = body.original || {};
      if (String(original.date).trim() !== target.date || String(original.description).trim() !== target.description) return { ok: false, error: 'changed' };
    }
    const fields = {};
    fields[col.date] = date;
    fields[col.description] = description;
    fields[col.splitDate] = splitDate;
    col.items.forEach((c, k) => {
      const it = items[k];
      // A separately paid item that was already paid stays paid (when it's still the same item, paid separately)
      const before = it && target ? target.items.filter(i => i.n === it.n)[0] : null;
      fields[c.description] = it ? it.description : '';
      fields[c.amount] = it ? it.amount : '';
      fields[c.splitId] = it ? it.splitId : '';
      fields[c.percent] = it && it.splitId ? it.percent : '';
      fields[c.separate] = it ? it.separate : '';
      fields[c.separateDate] = it ? it.separateDate : '';
      fields[c.separatePaid] = it ? (it.separate ? !!(before && before.separate && before.separatePaid) : false) : '';
    });
    if (target) {
      await update('cumTransactions', target.docId, fields);
      return { ok: true, row: target.rowNumber };
    }
    fields[col.id] = id;
    fields[col.amount] = '';
    fields[col.type] = (data.rows.filter(t => t.type.toLowerCase() === 'rent')[0] || {}).type || 'Rent';
    if (col.paid) fields[col.paid] = false;
    const made = await add('cumTransactions', fields);
    return { ok: true, row: made.order };
  });
}

// The account holder splits one person's share of a transaction into payments, each on its own day and checked off on
// its own. body: { row, person (10 digits), original (the payments as the edit menu got them, JSON),
//   payments: [{ date (YYYY-MM-DD), amount }] (set amounts), restDate (YYYY-MM-DD: the day the rest comes in) }
// Payments already checked off by either person stay as they are; the others are replaced. The rest is whatever the
// share comes to beyond the set amounts, so it follows the line items if they change later.
async function saveSplitPayments_(id, account, body) {
  if (!hasRole_(account, 'CUM')) return { ok: false, error: 'not_allowed' };
  const day = v => { const m = String(v || '').match(/^(\d{4})-(\d{2})-(\d{2})$/); return m ? new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3])) : null; };
  const restDate = day(body.restDate);
  if (!restDate) return { ok: false, error: 'invalid_date' };
  const list = Array.isArray(body.payments) ? body.payments : [];
  const payments = [];
  for (const p of list) {
    const date = day((p || {}).date);
    if (!date) return { ok: false, error: 'invalid_date' };
    const amount = Math.round(Number(String(p.amount).replace(/[$,\s]/g, '')) * 100) / 100;
    if (!isFinite(amount) || amount <= 0) return { ok: false, error: 'invalid_payment_amount' };
    payments.push({ date, amount });
  }
  const person = phoneToId_(body.person || '');
  return withLock('cumTransactions', async () => {
    const data = await cumTransactionRows_();
    const col = data.col;
    if (!col.splitDate || col.payments.some(c => !c.date || !c.amount || !c.received || !c.paid)) throw new Error('Transactions are missing a split payment column');
    const target = data.rows.filter(r => r.rowNumber === Number(body.row))[0];
    if (!target || target.accountId !== id) return { ok: false, error: 'not_found' };
    // The share as it is now must be what the edit menu showed
    const entry = cumEntries_([target], id).filter(e => e.part === 'receive' && e.person === person)[0];
    if (!entry) return { ok: false, error: 'not_found' };
    if (JSON.stringify(entry.payments) !== String(body.original)) return { ok: false, error: 'changed' };
    const restBefore = entry.payments[entry.payments.length - 1];
    if (restBefore.locked) return { ok: false, error: 'rest_locked' };
    const kept = target.payments.filter(p => p.received || p.paid);
    const free = col.payments.filter(c => !kept.some(p => p.n === c.n));
    if (payments.length > free.length) return { ok: false, error: 'too_many_payments' };
    const rest = cumRound_(entry.total - kept.reduce((s, p) => s + p.amount, 0) - payments.reduce((s, p) => s + p.amount, 0));
    if (rest <= 0) return { ok: false, error: 'payments_too_big' };
    const fields = { [col.splitDate]: restDate };
    free.forEach((c, k) => {
      const p = payments[k];
      fields[c.date] = p ? p.date : '';
      fields[c.amount] = p ? p.amount : '';
      fields[c.received] = p ? false : '';
      fields[c.paid] = p ? false : '';
    });
    await update('cumTransactions', target.docId, fields);
    return { ok: true };
  });
}

// Today's bank balance for this account, added after the others.
// The date is the person's own "today" (YYYY-MM-DD), which must be within a day or two of the server's.
async function updateBalance_(id, account, body) {
  if (!hasRole_(account, 'CUM')) return { ok: false, error: 'not_allowed' };
  const m = String(body.date || '').match(/^(\d{4})-(\d{2})-(\d{2})$/);
  if (!m) return { ok: false, error: 'invalid_date' };
  const date = new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3]));
  if (Math.abs(date.getTime() - Date.now()) > 2 * 86400000) return { ok: false, error: 'invalid_date' };
  const amount = Number(String(body.amount).replace(/[$,\s]/g, ''));
  if (String(body.amount).trim() === '' || !isFinite(amount) || Math.abs(amount) > 100000000) return { ok: false, error: 'invalid_amount' };
  const headers = await columns('cumBalances');
  const name = wanted => headers.find(h => h.toUpperCase() === wanted) || wanted;
  await add('cumBalances', { [name('ACCOUNT ID')]: id, [name('DATE')]: date, [name('BALANCE')]: Math.round(amount * 100) / 100 });
  return { ok: true };
}

// Remembered for a while by this copy of the API
const memo = new Map();
function memoGet(key) {
  const hit = memo.get(key);
  if (!hit || hit.until < Date.now()) { memo.delete(key); return null; }
  return hit.value;
}
function memoPut(key, value, seconds) {
  if (memo.size > 2000) memo.clear();
  memo.set(key, { value, until: Date.now() + seconds * 1000 });
}

// The WHOLESALE PROPERTIES deals as map pins: only ones with PRODUCTION READY = TRUE and an address. Column names are
// matched without regard to case. The same property listed more than once shows once, with its newest DATE SENT and
// its lowest price (the newest listing's other details, filled in from the older ones where it's blank).
// Positions come from Google's geocoder and are remembered in the geocodes collection, so each address is only
// looked up once (new ones are looked up a batch at a time; the rest arrive on the next load).
async function wholesaleProperties_(account) {
  if (!canSeeWholesale_(account)) return { ok: false, error: 'not_allowed' };
  const known = {};
  (await db.collection('geocodes').get()).docs.forEach(d => { known[d.data().key] = d.data().spot; });
  const learned = {};
  let lookups = 0;
  let geoError = '';
  const admin = isAdmin_(account);
  const properties = [];
  for (const listings of await wholesaleGroups_()) {
    const newest = listings[0];
    const pick = field => {
      for (let i = 0; i < listings.length; i++) if (listings[i][field]) return listings[i][field];
      return '';
    };
    const prices = listings.map(l => l.price).filter(p => p !== null);
    const unit = newest.unit;
    const line1 = newest.street + (unit ? ' ' + (/^(#|unit|apt|ste|suite)/i.test(unit) ? unit : '#' + unit) : '');
    const place = [newest.city, [newest.state, newest.zip].filter(String).join(' ')].filter(String);
    const address = [line1].concat(place).join(', ');
    // The position is found from the street address (units share one spot)
    const geoAddress = [newest.street].concat(place).join(', ');
    const geoKey = 'GEO|' + geoAddress.toUpperCase().replace(/\s+/g, ' ');
    let spot = known[geoKey] || learned[geoKey];
    if (!spot && !geoError && lookups < 60) {
      // Paced, since the geocoder refuses bursts; after an error the rest wait for the next load
      if (lookups++) await new Promise(r => setTimeout(r, 120));
      try {
        const res = await geocode(geoAddress);
        if (res.status === 'OK') spot = JSON.stringify([res.lat, res.lng]);
        else if (res.status === 'ZERO_RESULTS') spot = 'none';
        else geoError = String(res.status);
      } catch (err) {
        geoError = String((err && err.message) || err);
      }
      if (spot) learned[geoKey] = spot;
    }
    const position = spot && spot !== 'none' ? JSON.parse(spot) : null;
    const property = {
      row: newest.row,
      address,
      // (its parts, for Start A Flip)
      parts: { street: line1, city: newest.city, state: newest.state, zip: newest.zip },
      date: newest.date,
      price: prices.length ? Math.min.apply(null, prices) : null,
      bed: pick('bed'),
      bath: pick('bath'),
      sqft: pick('sqft'),
      type: pick('type'),
      // Whether any of its listings links a Google Drive folder of pictures (the folders themselves stay on the server)
      photos: wholesaleFolders_(listings).length > 0,
      lat: position ? position[0] : null,
      lng: position ? position[1] : null,
      located: !!spot,
    };
    // Admins only: every time the property was sent, newest first (the wholesaler's price, before markup)
    if (admin) property.sends = listings.map(l => ({ company: l.company, individual: l.individual, price: l.sentPrice, date: l.date }));
    properties.push(property);
  }
  if (Object.keys(learned).length) {
    const batch = db.batch();
    const { createHash } = await import('node:crypto');
    Object.keys(learned).forEach(key => {
      batch.set(db.collection('geocodes').doc(createHash('sha1').update(key).digest('hex')), { key, spot: learned[key] });
    });
    await batch.commit();
  }
  const result = { ok: true, properties };
  if (geoError && isAdmin_(account)) result.geoError = geoError;
  return result;
}

// The admin Usage card. propertyApis: the wholesaleStatus document of the property API the wholesale deal extractor and
// the New Property form use (Redfin.com Data; documents left from the APIs used before are left out). zillow: the Zillow
// API's apiStatus/ZILLOW (counted with every request, lib/zillow.js), or null before its first request. Values are as
// stored; times are text "YYYY-MM-DD HH:MM:SS", Phoenix time. firebase, neon: lib/usage.js, or { error: true }.
async function adminUsage_(account) {
  if (!isAdmin_(account)) return { ok: false, error: 'not_admin' };
  const redfin = await db.collection('wholesaleStatus').doc('REDFIN.COM DATA').get();
  const num = v => (v === undefined || v === null || v === '' || !Number.isFinite(Number(v)) ? null : Number(v));
  const str = v => (v === undefined || v === null ? '' : String(v));
  const usageOf = (name, f) => ({
    name, usage: num(f['USAGE']), cap: num(f['CAP']), source: str(f['USAGE SOURCE']), usageAsOf: str(f['USAGE AS OF']),
    requestsThisMonth: num(f['REQUESTS THIS MONTH']), countMonth: str(f['COUNT MONTH']), countedSince: str(f['COUNTED SINCE']),
    lastRequest: str(f['LAST REQUEST']), pausedUntil: str(f['PAUSED UNTIL']), checkedAt: str(f['CHECKED AT']),
    resetsAt: str(f['RESETS AT']),
  });
  const propertyApis = redfin.exists ? [usageOf(redfin.id, redfin.data())] : [];
  // Zillow's numbers are RapidAPI's as of its last request. Once the period they're for has reset, none of the new one
  // is used yet (startedOver: when it reset), and its own reset comes with the next request.
  const z = (await db.collection('apiStatus').doc('ZILLOW').get()).data();
  const zillow = z ? usageOf('ZILLOW', z) : null;
  if (zillow && zillow.source === 'RapidAPI' && zillow.resetsAt && zillow.resetsAt <= phoenixStamp(new Date())) {
    Object.assign(zillow, { usage: 0, startedOver: zillow.resetsAt, resetsAt: '' });
  }
  // The extractor's Gemini usage and out-of-credits pause (apiStatus/GEMINI, written at the end of every run)
  const g = (await db.collection('apiStatus').doc('GEMINI').get()).data() || null;
  const gemini = g && {
    status: str(g['STATUS']), pausedUntil: str(g['PAUSED UNTIL']), outOfCreditsSince: str(g['OUT OF CREDITS SINCE']),
    requestsThisMonth: num(g['REQUESTS THIS MONTH']), inputTokensThisMonth: num(g['INPUT TOKENS THIS MONTH']),
    outputTokensThisMonth: num(g['OUTPUT TOKENS THIS MONTH']), countMonth: str(g['COUNT MONTH']),
    lastRequest: str(g['LAST REQUEST']), lastError: str(g['LAST ERROR']), lastErrorAt: str(g['LAST ERROR AT']),
    model: str(g['MODEL']), checkedAt: str(g['CHECKED AT']), retryRequestedAt: str(g['RETRY REQUESTED AT']),
  };
  // (one that can't be read leaves the others)
  const [firebase, neon] = await Promise.all([firebaseUsage, neonUsage].map(read => read().catch(err => { console.error(err); return { error: true }; })));
  return { ok: true, propertyApis, zillow, gemini, firebase, neon };
}

// Settings > Gemini API > Try Again Now (after adding credits): ends the out-of-credits pause, so the extractor's
// next run (within 5 minutes) tries Gemini again. If the credits are still used up, it pauses again.
async function resumeGemini_(account) {
  if (!isAdmin_(account)) return { ok: false, error: 'not_admin' };
  const p = {};
  new Intl.DateTimeFormat('en-US', { timeZone: 'America/Phoenix', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23' })
    .formatToParts(new Date()).forEach(x => { p[x.type] = x.value; });
  await db.collection('apiStatus').doc('GEMINI').set({
    'PAUSED UNTIL': FieldValue.delete(),
    'RETRY REQUESTED AT': `${p.year}-${p.month}-${p.day} ${p.hour}:${p.minute}:${p.second}`,
  }, { merge: true });
  return { ok: true };
}

// --- Title Companies (settings.html, admins) ---
// One titleCompanies document per title / escrow company: its fees as filed with the state (Arizona: the company's
// "Manual of Escrow and Settlement Services" and its title insurance rate manual). Tables are lists of
// { 'UP TO': price, 'FEE': dollars }, lowest first; a price above the last row adds OVER TABLE FEE per OVER TABLE PER
// (or fraction). Shares are decimals (0.5 = half). Written straight to Firestore (the tables are lists of maps).
// Title insurance: OWNERS TITLE TABLE is the title rate manual's Basic Rate Table. The owner's policy is OWNERS POLICY
// PERCENT of it (on the price); a buyer's loan policy is LOAN POLICY PERCENT of it (on the loan amount), times
// SIMULTANEOUS LOAN PERCENT when issued with the owner's policy (at least SIMULTANEOUS LOAN MINIMUM), plus the lender's
// endorsements: LOAN ENDORSEMENT LIST [{ NAME, AMOUNT, WHEN }], WHEN saying which loans need it (every loan, a condo, a home in
// an HOA, an adjustable rate, a manufactured home). VA SELLER PAYS BUYER FEES: on a VA loan the seller pays the buyer's share
// of the escrow and recording fees. FINCEN FEE (+ FINCEN EXTRA ENTITY FEE): a FinCEN report for an entity or trust buying with
// cash. EXTRA LOAN ESCROW FEE / EXTRA LOAN POLICY FEE: per loan over one on a sale. CASH NO PAYOFF ADD ON: a cash sale's
// add-on when the seller has no loan to pay off (blank: the cash sale add-on). SHORT SALE / REO ESCROW TABLE (+ OVER FEE,
// OVER PER, SELLER SHARE): those sales' escrow fees, in place of the table and add-on (blank: the standard rate).
// The pages' TITLE COMPANY setting is a company's document ID; the fee math is in /title-fees.js.
// Refinance: a flat REFINANCE ESCROW FEE and REFINANCE RECORDING FEE, and the loan policy from REFINANCE TITLE TABLE (its own
// table, on the loan amount) times REFINANCE POLICY PERCENT, plus REFINANCE ENDORSEMENTS.
// Higher up, a table's "add $X per $Y" can change: ESCROW / OWNERS TITLE / SHORT SALE / REO / REFINANCE TITLE OVER TIERS are
// lists of { 'ABOVE', 'FEE', 'PER' } (above that amount, add FEE per PER or fraction instead).
const TITLE_MONEY_MAX = 100000000;
const TITLE_TIER_COLUMNS = { escrowOverTiers: 'ESCROW OVER TIERS', titleOverTiers: 'OWNERS TITLE OVER TIERS', shortSaleOverTiers: 'SHORT SALE OVER TIERS',
  reoOverTiers: 'REO OVER TIERS', refiOverTiers: 'REFINANCE TITLE OVER TIERS' };
// Above-the-table tiers: [{ 'ABOVE', 'FEE', 'PER' }] sorted by amount, or an error code
function titleTiers_(list) {
  if (!Array.isArray(list)) return [];
  const out = [];
  for (const r of list.slice(0, 20)) {
    const above = titleMoney_(r && r.above), fee = titleMoney_(r && r.fee), per = titleMoney_(r && r.per);
    if (above === null && fee === null && per === null) continue;
    if (!(above > 0) || fee === null || Number.isNaN(fee) || !(per > 0)) return 'invalid_over_tier';
    out.push({ 'ABOVE': above, 'FEE': fee, 'PER': per });
  }
  out.sort((a, b) => a['ABOVE'] - b['ABOVE']);
  if (out.some((r, i) => i && r['ABOVE'] === out[i - 1]['ABOVE'])) return 'invalid_over_tier';
  return out;
}
function titleMoney_(v) {
  const s = String(v === null || v === undefined ? '' : v).replace(/[$,\s]/g, '');
  if (s === '') return null;
  const n = Number(s);
  return isFinite(n) && n >= 0 && n <= TITLE_MONEY_MAX ? Math.round(n * 100) / 100 : NaN;
}
function titleShare_(v, max = 1) {
  const s = String(v === null || v === undefined ? '' : v).trim();
  if (s === '') return null;
  const n = Number(s);
  return isFinite(n) && n >= 0 && n <= max ? Math.round(n * 1e6) / 1e6 : NaN;
}
// A rate table: [{ 'UP TO', 'FEE' }] sorted by price, or an error code
function titleTable_(list, name) {
  if (!Array.isArray(list)) return [];
  const out = [];
  for (const r of list.slice(0, 100)) {
    const upTo = titleMoney_(r && r.upTo);
    const fee = titleMoney_(r && r.fee);
    if (upTo === null && fee === null) continue;
    if (!(upTo > 0) || fee === null || isNaN(fee)) return 'invalid_' + name;
    out.push({ 'UP TO': upTo, 'FEE': fee });
  }
  out.sort((a, b) => a['UP TO'] - b['UP TO']);
  if (out.some((r, i) => i && r['UP TO'] === out[i - 1]['UP TO'])) return 'invalid_' + name;
  return out;
}
// The rates a company can't be saved without (the Title Companies card's TITLE_REQUIRED, in /title-fees.js)
const TITLE_REQUIRED_COLUMNS = ['RATE MANUAL DATE', 'ESCROW RATE TABLE', 'ESCROW OVER TABLE FEE', 'ESCROW OVER TABLE PER', 'CASH SALE ADD ON',
  'LOAN SALE ADD ON', 'CASH NO PAYOFF ADD ON', 'SELLER SHARE OF ESCROW FEE', 'RECORDING SERVICE FEE', 'SELLER SHARE OF RECORDING FEE',
  'TITLE MANUAL DATE', 'OWNERS TITLE TABLE', 'OWNERS TITLE OVER TABLE FEE', 'OWNERS TITLE OVER TABLE PER', 'OWNERS POLICY PERCENT',
  'SELLER SHARE OF OWNERS POLICY', 'LOAN POLICY PERCENT', 'SIMULTANEOUS LOAN PERCENT', 'SIMULTANEOUS LOAN MINIMUM',
  'EXTRA LOAN ESCROW FEE', 'EXTRA LOAN POLICY FEE', 'FINCEN FEE', 'FINCEN EXTRA ENTITY FEE', 'SHORT SALE ESCROW TABLE', 'SHORT SALE OVER FEE',
  'SHORT SALE OVER PER', 'SHORT SALE SELLER SHARE', 'REO ESCROW TABLE', 'REO OVER FEE', 'REO OVER PER', 'REO SELLER SHARE',
  'REFINANCE ESCROW FEE', 'REFINANCE RECORDING FEE', 'REFINANCE TITLE TABLE', 'REFINANCE TITLE OVER FEE', 'REFINANCE TITLE OVER PER',
  'REFINANCE POLICY PERCENT', 'REFINANCE ENDORSEMENTS'];
// Who qualifies for a title company's escrow or title discount (QUALIFIES, any of; the same lists as /title-fees.js): a
// profession or group a client can tick (DPA_GROUPS), Investor (someone who has owned INVESTOR PROPERTIES properties in
// the last INVESTOR YEARS years, by their real estate owned), Church / Non-Profit or Corporate Relocation (set on the
// page), Prior Policy (the property's prior policy, picked on the page) or Other (picked on the page). APPLIES: whose
// share it comes off.
const DISCOUNT_QUALIFIERS = DPA_GROUPS.concat(['Investor', 'Church / Non-Profit', 'Corporate Relocation', 'Prior Policy', 'Other']);
// A discount saved before had one CATEGORY (a page's old Buyer Type): the groups it covers
const LEGACY_DISCOUNT_CATEGORY = {
  'Senior': ['Senior (60+)'], 'Real Estate Agent': ['Real Estate Agent'],
  'Military / First Responder': ['Firefighter', 'Law Enforcement', 'EMTs', 'Active Military', 'Veteran (With benefits)', 'Veteran (Without benefits)'],
  'Public Servant': ['Teacher', 'Firefighter', 'Law Enforcement', 'EMTs'],
};
const TITLE_DISCOUNT_APPLIES = ['buyer', 'buyerPays', 'sellerPays', 'eitherPays', 'property'];
const titleNum_ = v => (typeof v === 'number' ? v : v === undefined || v === null || v === '' ? null : Number(v));
// A saved discount for the pages (applies: what one saved before applied to; escrow discounts came off each person's share)
function titleDiscountOut_(d, applies) {
  const listed = Array.isArray(d['QUALIFIES']) ? d['QUALIFIES'].filter(q => DISCOUNT_QUALIFIERS.includes(q)) : [];
  const category = String(d['CATEGORY'] || '');
  const qualifies = listed.length ? listed : LEGACY_DISCOUNT_CATEGORY[category] || (DISCOUNT_QUALIFIERS.includes(category) ? [category] : ['Other']);
  return { name: String(d['NAME'] || ''), percent: titleNum_(d['PERCENT']), qualifies,
    applies: TITLE_DISCOUNT_APPLIES.includes(d['APPLIES']) ? d['APPLIES'] : applies,
    investorProperties: titleNum_(d['INVESTOR PROPERTIES']), investorYears: titleNum_(d['INVESTOR YEARS']),
    // (saved before the rule: 'owned' with a number of properties, otherwise 'certify')
    investorRule: INVESTOR_RULES.includes(d['INVESTOR RULE']) ? d['INVESTOR RULE'] : titleNum_(d['INVESTOR PROPERTIES']) > 0 ? 'owned' : 'certify',
    // Prior Policy: PRIOR POLICY COMPANY 'same' (only when this company issued it) or 'any' (also when blank), and PRIOR
    // POLICY YEARS (issued within that many years; blank: any age)
    priorCompany: PRIOR_POLICY_COMPANY.includes(d['PRIOR POLICY COMPANY']) ? d['PRIOR POLICY COMPANY'] : 'any',
    priorYears: titleNum_(d['PRIOR POLICY YEARS']) };
}
const PRIOR_POLICY_COMPANY = ['same', 'any'];
const INVESTOR_RULES = ['owned', 'current', 'certify'];
// The card's discounts, checked: the list to save, or an error code. An investor discount needs its rule (1-1000
// properties in the last 1-100 years).
function cleanTitleDiscounts_(list, applies, error) {
  const out = [];
  for (const d of (Array.isArray(list) ? list : []).slice(0, 30)) {
    const name = cleanText_(d && d.name, 100);
    const pct = titleShare_(d && d.percent);
    if (!name && pct === null) continue;
    if (!name || pct === null || Number.isNaN(pct)) return error;
    const qualifies = DISCOUNT_QUALIFIERS.filter(q => Array.isArray(d.qualifies) && d.qualifies.includes(q));
    const row = { 'NAME': name, 'PERCENT': pct, 'QUALIFIES': qualifies.length ? qualifies : ['Other'],
      'APPLIES': TITLE_DISCOUNT_APPLIES.includes(d.applies) ? d.applies : applies };
    // An investor's rule: 'owned' (INVESTOR PROPERTIES in the last INVESTOR YEARS years), 'current' (owns INVESTOR
    // PROPERTIES now) or 'certify' (certifies they're one, on the page)
    if (row['QUALIFIES'].includes('Investor')) {
      const rule = INVESTOR_RULES.includes(d.investorRule) ? d.investorRule : 'owned';
      const n = Number(d.investorProperties), y = Number(d.investorYears);
      const okN = Number.isInteger(n) && n >= 1 && n <= 1000, okY = Number.isInteger(y) && y >= 1 && y <= 100;
      if ((rule === 'owned' && !(okN && okY)) || (rule === 'current' && !okN)) return 'invalid_investor_rule';
      row['INVESTOR RULE'] = rule;
      row['INVESTOR PROPERTIES'] = rule === 'certify' ? null : n;
      row['INVESTOR YEARS'] = rule === 'owned' ? y : null;
    }
    // A Prior Policy discount: which company's policy counts, and how recent it has to be (1-100 years, or blank)
    if (row['QUALIFIES'].includes('Prior Policy')) {
      row['PRIOR POLICY COMPANY'] = PRIOR_POLICY_COMPANY.includes(d.priorCompany) ? d.priorCompany : 'any';
      const y = d.priorYears === null || d.priorYears === undefined || d.priorYears === '' ? null : Number(d.priorYears);
      if (y !== null && !(Number.isInteger(y) && y >= 1 && y <= 100)) return 'invalid_prior_policy_rule';
      row['PRIOR POLICY YEARS'] = y;
    }
    out.push(row);
  }
  return out;
}
// (the same list as /title-fees.js FEE_WHEN: Foreign Seller ... Electronic Service follow a Seller Net's settings)
// Accelerated Escrow follows either page's Escrow Duration: MAX ESCROW DAYS or fewer
const TITLE_FEE_WHEN = ['Every Sale', 'With a Loan', 'Manufactured Home', 'Foreign Seller', 'Septic', '1031 Exchange', 'Holdback',
  'Electronic Service', 'Accelerated Escrow', 'Refinance', 'Sometimes'];
const TITLE_ENDORSEMENT_WHEN = ['Every Loan', 'Condo', 'HOA (PUD)', 'Adjustable Rate', 'Manufactured Home'];

function titleCompanyOut_(doc) {
  const f = doc.data();
  const num = v => (typeof v === 'number' ? v : v === undefined || v === null || v === '' ? null : Number(v));
  const table = t => (Array.isArray(t) ? t.map(r => ({ upTo: num(r['UP TO']), fee: num(r['FEE']) })) : []);
  const tiers = Object.fromEntries(Object.entries(TITLE_TIER_COLUMNS).map(([k, col]) => [k,
    Array.isArray(f[col]) ? f[col].map(r => ({ above: num(r['ABOVE']), fee: num(r['FEE']), per: num(r['PER']) })) : []]));
  return {
    ...tiers,
    id: doc.id,
    name: String(f['NAME'] || ''),
    manualDate: String(f['RATE MANUAL DATE'] || ''),
    notes: String(f['NOTES'] || ''),
    escrowTable: table(f['ESCROW RATE TABLE']),
    escrowOverFee: num(f['ESCROW OVER TABLE FEE']),
    escrowOverPer: num(f['ESCROW OVER TABLE PER']),
    cashSaleAddOn: num(f['CASH SALE ADD ON']),
    loanSaleAddOn: num(f['LOAN SALE ADD ON']),
    sellerEscrowShare: num(f['SELLER SHARE OF ESCROW FEE']),
    recordingFee: num(f['RECORDING SERVICE FEE']),
    sellerRecordingShare: num(f['SELLER SHARE OF RECORDING FEE']),
    // Who qualifies for each discount and whose share it comes off (see titleDiscountOut_ and /title-fees.js)
    discounts: Array.isArray(f['DISCOUNTS']) ? f['DISCOUNTS'].map(d => titleDiscountOut_(d, 'eitherPays')) : [],
    titleManualDate: String(f['TITLE MANUAL DATE'] || ''),
    ownerPolicyPercent: num(f['OWNERS POLICY PERCENT']),
    sellerOwnerShare: num(f['SELLER SHARE OF OWNERS POLICY']),
    loanPolicyPercent: num(f['LOAN POLICY PERCENT']),
    simultaneousPercent: num(f['SIMULTANEOUS LOAN PERCENT']),
    simultaneousMinimum: num(f['SIMULTANEOUS LOAN MINIMUM']),
    // (pages saved before the list had one flat LOAN ENDORSEMENTS amount, for every loan)
    loanEndorsementList: Array.isArray(f['LOAN ENDORSEMENT LIST'])
      ? f['LOAN ENDORSEMENT LIST'].map(d => ({ name: String(d['NAME'] || ''), amount: num(d['AMOUNT']), when: String(d['WHEN'] || '') }))
      : num(f['LOAN ENDORSEMENTS']) ? [{ name: 'Lender’s endorsements', amount: num(f['LOAN ENDORSEMENTS']), when: 'Every Loan' }] : [],
    vaSellerPays: f['VA SELLER PAYS BUYER FEES'] === true,
    fincenFee: num(f['FINCEN FEE']), fincenExtraFee: num(f['FINCEN EXTRA ENTITY FEE']),
    extraLoanEscrowFee: num(f['EXTRA LOAN ESCROW FEE']), extraLoanPolicyFee: num(f['EXTRA LOAN POLICY FEE']),
    cashNoPayoffAddOn: num(f['CASH NO PAYOFF ADD ON']),
    shortSaleTable: table(f['SHORT SALE ESCROW TABLE']), shortSaleOverFee: num(f['SHORT SALE OVER FEE']),
    shortSaleOverPer: num(f['SHORT SALE OVER PER']), shortSaleSellerShare: num(f['SHORT SALE SELLER SHARE']),
    reoTable: table(f['REO ESCROW TABLE']), reoOverFee: num(f['REO OVER FEE']), reoOverPer: num(f['REO OVER PER']),
    reoSellerShare: num(f['REO SELLER SHARE']),
    shortSaleNoRate: f['SHORT SALE NO SEPARATE RATE'] === true, reoNoRate: f['REO NO SEPARATE RATE'] === true,
    // Above the last row: 'per' (add OVER FEE per OVER PER), 'standardPlus' (the standard escrow fee + OVER FEE) or, for a
    // refinance, 'basicRate' (REFINANCE OVER PERCENT of the basic rate on the loan amount)
    shortSaleOverMode: String(f['SHORT SALE OVER MODE'] || 'per'), reoOverMode: String(f['REO OVER MODE'] || 'per'),
    refiOverMode: String(f['REFINANCE OVER MODE'] || 'per'), refiOverPercent: num(f['REFINANCE OVER PERCENT']),
    refiEscrowFee: num(f['REFINANCE ESCROW FEE']),
    refiRecordingFee: num(f['REFINANCE RECORDING FEE']),
    refiTable: table(f['REFINANCE TITLE TABLE']),
    refiOverFee: num(f['REFINANCE TITLE OVER FEE']),
    refiOverPer: num(f['REFINANCE TITLE OVER PER']),
    refiPolicyPercent: num(f['REFINANCE POLICY PERCENT']),
    refiEndorsements: num(f['REFINANCE ENDORSEMENTS']),
    titleDiscounts: Array.isArray(f['TITLE DISCOUNTS']) ? f['TITLE DISCOUNTS'].map(d => titleDiscountOut_(d, 'property')) : [],
    otherFees: Array.isArray(f['OTHER FEES']) ? f['OTHER FEES'].map(d => ({ name: String(d['NAME'] || ''), amount: num(d['AMOUNT']), sellerShare: num(d['SELLER SHARE']), when: String(d['WHEN'] || ''), maxDays: num(d['MAX ESCROW DAYS']), dayType: d['DAY TYPE'] === 'business' ? 'business' : 'calendar',
      ranges: Array.isArray(d['RANGES']) ? d['RANGES'].map(r => ({ upTo: num(r['UP TO']), fee: num(r['FEE']) })) : [] })) : [],
    titleTable: table(f['OWNERS TITLE TABLE']),
    titleOverFee: num(f['OWNERS TITLE OVER TABLE FEE']),
    titleOverPer: num(f['OWNERS TITLE OVER TABLE PER']),
    // Its offices, each with its escrow officers (a page's Offer Settings picks one of each; only admins get these)
    offices: (Array.isArray(f['OFFICES']) ? f['OFFICES'] : []).map(o => ({ id: String(o['ID'] || ''), street: String(o['STREET'] || ''), suite: String(o['SUITE'] || ''),
      city: String(o['CITY'] || ''), state: String(o['STATE'] || ''), zip: String(o['ZIP'] || ''),
      officers: (Array.isArray(o['OFFICERS']) ? o['OFFICERS'] : []).map(x => ({ id: String(x['ID'] || ''), name: String(x['NAME'] || ''), phone: String(x['PHONE'] || ''), email: String(x['EMAIL'] || '') })) })),
    order: Number(f._order) || 0,
  };
}

// A title company's offices from its Settings form: [{ id (kept; a new one gets one), street, suite, city, state, zip,
// officers: [{ id, name, phone, email }] }]. Each office needs its address (Suite may be blank) and at least one escrow
// officer with a name, phone and email (the contract's title company phone and email are the officer's). Returns the
// OFFICES to save, or an error.
const CONTACT_EMAIL_RE = /^[^\s@=+]+@[^\s@]+\.[a-z]{2,}$/i;
function contactPhone_(v) {
  const d = String(v || '').replace(/\D/g, '').replace(/^1(?=\d{10}$)/, '');
  return d.length === 10 ? d : '';
}
const keptId_ = v => (/^[A-Za-z0-9_-]{1,64}$/.test(String(v || '')) ? String(v) : randomUUID());
function cleanOffices_(list) {
  if (!Array.isArray(list)) return 'invalid_office';
  const out = [];
  for (const o of list.slice(0, 30)) {
    const office = { 'ID': keptId_(o && o.id), 'STREET': cleanText_(o && o.street, 120), 'SUITE': cleanText_(o && o.suite, 40), 'CITY': cleanText_(o && o.city, 80),
      'STATE': cleanText_(o && o.state, 20), 'ZIP': cleanText_(o && o.zip, 10) };
    if (!office['STREET'] || !office['CITY'] || !office['STATE'] || !office['ZIP']) return 'invalid_office';
    const officers = [];
    for (const x of (Array.isArray(o.officers) ? o.officers : []).slice(0, 30)) {
      const officer = { 'ID': keptId_(x && x.id), 'NAME': cleanText_(x && x.name, 100), 'PHONE': contactPhone_(x && x.phone), 'EMAIL': String((x && x.email) || '').trim().toLowerCase().slice(0, 120) };
      if (!officer['NAME'] || !officer['PHONE'] || !CONTACT_EMAIL_RE.test(officer['EMAIL'])) return 'invalid_officer';
      officers.push(officer);
    }
    if (!officers.length) return 'missing_officer';
    office['OFFICERS'] = officers;
    out.push(office);
  }
  return out;
}
async function titleCompanyList_() {
  const snap = await db.collection('titleCompanies').get();
  return snap.docs.map(titleCompanyOut_).sort((a, b) => a.order - b.order || a.name.localeCompare(b.name));
}

async function titleCompanies_(account) {
  if (!isAdmin_(account)) return { ok: false, error: 'not_admin' };
  return { ok: true, companies: await titleCompanyList_() };
}

// Adds a company (no id) or replaces one's fees. body.company: the card's form, as titleCompanyOut_ gives it.
async function saveTitleCompany_(account, body) {
  if (!isAdmin_(account)) return { ok: false, error: 'not_admin' };
  const c = body.company || {};
  const name = cleanText_(c.name, 100);
  if (!name) return { ok: false, error: 'missing_name' };
  const manualDate = String(c.manualDate || '').trim();
  if (manualDate && !/^\d{4}-\d{2}-\d{2}$/.test(manualDate)) return { ok: false, error: 'invalid_manual_date' };
  const escrowTable = titleTable_(c.escrowTable, 'escrow_table');
  if (typeof escrowTable === 'string') return { ok: false, error: escrowTable };
  if (!escrowTable.length) return { ok: false, error: 'missing_escrow_table' };
  const titleTable = titleTable_(c.titleTable, 'title_table');
  if (typeof titleTable === 'string') return { ok: false, error: titleTable };
  const refiTable = titleTable_(c.refiTable, 'refi_table');
  if (typeof refiTable === 'string') return { ok: false, error: refiTable };
  const shortSaleTable = titleTable_(c.shortSaleTable, 'short_sale_table');
  if (typeof shortSaleTable === 'string') return { ok: false, error: shortSaleTable };
  const reoTable = titleTable_(c.reoTable, 'reo_table');
  if (typeof reoTable === 'string') return { ok: false, error: reoTable };
  const fields = { 'NAME': name, 'ESCROW RATE TABLE': escrowTable, 'OWNERS TITLE TABLE': titleTable, 'REFINANCE TITLE TABLE': refiTable,
    'SHORT SALE ESCROW TABLE': shortSaleTable, 'REO ESCROW TABLE': reoTable };
  for (const [k, col] of Object.entries(TITLE_TIER_COLUMNS)) {
    const tiers = titleTiers_(c[k]);
    if (typeof tiers === 'string') return { ok: false, error: tiers };
    fields[col] = tiers;
  }
  const moneyFields = { escrowOverFee: 'ESCROW OVER TABLE FEE', escrowOverPer: 'ESCROW OVER TABLE PER', cashSaleAddOn: 'CASH SALE ADD ON',
    loanSaleAddOn: 'LOAN SALE ADD ON', recordingFee: 'RECORDING SERVICE FEE', titleOverFee: 'OWNERS TITLE OVER TABLE FEE',
    titleOverPer: 'OWNERS TITLE OVER TABLE PER', simultaneousMinimum: 'SIMULTANEOUS LOAN MINIMUM',
    refiEscrowFee: 'REFINANCE ESCROW FEE', refiRecordingFee: 'REFINANCE RECORDING FEE', refiOverFee: 'REFINANCE TITLE OVER FEE',
    refiOverPer: 'REFINANCE TITLE OVER PER', refiEndorsements: 'REFINANCE ENDORSEMENTS',
    fincenFee: 'FINCEN FEE', fincenExtraFee: 'FINCEN EXTRA ENTITY FEE', extraLoanEscrowFee: 'EXTRA LOAN ESCROW FEE',
    extraLoanPolicyFee: 'EXTRA LOAN POLICY FEE', cashNoPayoffAddOn: 'CASH NO PAYOFF ADD ON',
    shortSaleOverFee: 'SHORT SALE OVER FEE', shortSaleOverPer: 'SHORT SALE OVER PER', reoOverFee: 'REO OVER FEE', reoOverPer: 'REO OVER PER' };
  for (const [k, col] of Object.entries(moneyFields)) {
    const v = titleMoney_(c[k]);
    if (Number.isNaN(v)) return { ok: false, error: 'invalid_' + k };
    fields[col] = v === null ? FieldValue.delete() : v;
  }
  // How each table charges above its last row (see titleCompanyOut_)
  const modes = {
    shortSale: c.shortSaleOverMode === 'standardPlus' ? 'standardPlus' : 'per',
    reo: c.reoOverMode === 'standardPlus' ? 'standardPlus' : 'per',
    refi: c.refiOverMode === 'basicRate' ? 'basicRate' : 'per',
  };
  const modeOf_ = col => (/^SHORT SALE/.test(col) ? modes.shortSale : /^REO/.test(col) ? modes.reo : /^REFINANCE/.test(col) ? modes.refi : 'per');
  if (modes.refi === 'basicRate' && (c.refiOverPercent === null || c.refiOverPercent === undefined || c.refiOverPercent === '')) return { ok: false, error: 'missing_rates', missing: ['REFINANCE OVER PERCENT'] };
  // Shares are 0-100%; the policy percents of the basic rate can be more than 100% (110% for a homeowner's policy)
  const shareFields = { sellerEscrowShare: ['SELLER SHARE OF ESCROW FEE', 1], sellerRecordingShare: ['SELLER SHARE OF RECORDING FEE', 1],
    sellerOwnerShare: ['SELLER SHARE OF OWNERS POLICY', 1], ownerPolicyPercent: ['OWNERS POLICY PERCENT', 3],
    loanPolicyPercent: ['LOAN POLICY PERCENT', 3], simultaneousPercent: ['SIMULTANEOUS LOAN PERCENT', 1],
    refiPolicyPercent: ['REFINANCE POLICY PERCENT', 3], shortSaleSellerShare: ['SHORT SALE SELLER SHARE', 1], reoSellerShare: ['REO SELLER SHARE', 1] };
  for (const [k, [col, max]] of Object.entries(shareFields)) {
    const v = titleShare_(c[k], max);
    if (Number.isNaN(v)) return { ok: false, error: 'invalid_' + k };
    fields[col] = v === null ? FieldValue.delete() : v;
  }
  // "Add $20 per $20,000" needs both numbers (or neither)
  for (const [fee, per] of [['ESCROW OVER TABLE FEE', 'ESCROW OVER TABLE PER'], ['OWNERS TITLE OVER TABLE FEE', 'OWNERS TITLE OVER TABLE PER'],
    ['REFINANCE TITLE OVER FEE', 'REFINANCE TITLE OVER PER'], ['SHORT SALE OVER FEE', 'SHORT SALE OVER PER'], ['REO OVER FEE', 'REO OVER PER']]) {
    const hasFee = typeof fields[fee] === 'number', hasPer = typeof fields[per] === 'number';
    // ($0 per $0 means no extra charge above the table; the other "above the last row" choices don't use $ per $)
    if (modeOf_(fee) !== 'per') continue;
    if (hasFee !== hasPer || (hasPer && !(fields[per] > 0) && fields[fee] !== 0)) return { ok: false, error: 'invalid_' + fee.toLowerCase().replace(/ /g, '_') };
  }
  fields['RATE MANUAL DATE'] = manualDate || FieldValue.delete();
  const titleManualDate = String(c.titleManualDate || '').trim();
  if (titleManualDate && !/^\d{4}-\d{2}-\d{2}$/.test(titleManualDate)) return { ok: false, error: 'invalid_manual_date' };
  fields['TITLE MANUAL DATE'] = titleManualDate || FieldValue.delete();
  const notes = String(c.notes || '').replace(/\r\n?/g, '\n').trim().replace(/^[=+\-@]+/, '').slice(0, 2000);
  fields['NOTES'] = notes || FieldValue.delete();
  const discounts = cleanTitleDiscounts_(c.discounts, 'eitherPays', 'invalid_discount');
  if (typeof discounts === 'string') return { ok: false, error: discounts };
  fields['DISCOUNTS'] = discounts;
  const titleDiscounts = cleanTitleDiscounts_(c.titleDiscounts, 'property', 'invalid_title_discount');
  if (typeof titleDiscounts === 'string') return { ok: false, error: titleDiscounts };
  fields['TITLE DISCOUNTS'] = titleDiscounts;
  const otherFees = [];
  for (const d of (Array.isArray(c.otherFees) ? c.otherFees : []).slice(0, 50)) {
    const dn = cleanText_(d && d.name, 100);
    const amount = titleMoney_(d && d.amount);
    const share = titleShare_(d && d.sellerShare);
    const when = TITLE_FEE_WHEN.includes(d && d.when) ? d.when : 'Sometimes';
    // A Holdback fee's amount ranges: up to 20 of { UP TO (blank: any amount above), FEE }, sorted; with them, the fee's
    // own amount can be blank
    const ranges = [];
    if (when === 'Holdback') {
      for (const r of (Array.isArray(d && d.ranges) ? d.ranges : []).slice(0, 20)) {
        const upTo = titleMoney_(r && r.upTo), rf = titleMoney_(r && r.fee);
        if (upTo === null && rf === null) continue;
        if (rf === null || Number.isNaN(rf) || Number.isNaN(upTo)) return { ok: false, error: 'invalid_holdback_range' };
        ranges.push({ 'UP TO': upTo, 'FEE': rf });
      }
      if (ranges.filter(r => r['UP TO'] === null).length > 1) return { ok: false, error: 'invalid_holdback_range' };
      ranges.sort((a, b) => (a['UP TO'] ?? Infinity) - (b['UP TO'] ?? Infinity));
    }
    if (!dn && amount === null && !ranges.length) continue;
    if (!dn || (amount === null && !ranges.length) || Number.isNaN(amount) || share === null || Number.isNaN(share)) return { ok: false, error: 'invalid_other_fee' };
    const fee = { 'NAME': dn, 'AMOUNT': amount === null ? 0 : amount, 'SELLER SHARE': share, 'WHEN': when };
    if (ranges.length) fee['RANGES'] = ranges;
    // Accelerated Escrow: how short the escrow has to be (1-365 days)
    if (when === 'Accelerated Escrow') {
      const days = Number(d.maxDays);
      if (!(Number.isInteger(days) && days >= 1 && days <= 365)) return { ok: false, error: 'invalid_accelerated_escrow' };
      fee['MAX ESCROW DAYS'] = days;
      // ...counted in calendar days or business days
      fee['DAY TYPE'] = d.dayType === 'business' ? 'business' : 'calendar';
    }
    otherFees.push(fee);
  }
  fields['OTHER FEES'] = otherFees;
  const endorsements = [];
  for (const d of (Array.isArray(c.loanEndorsementList) ? c.loanEndorsementList : []).slice(0, 30)) {
    const dn = cleanText_(d && d.name, 100);
    const amount = titleMoney_(d && d.amount);
    if (!dn) { if (amount === null) continue; return { ok: false, error: 'invalid_endorsement' }; }
    // (no price: the standard endorsement shows, counted as $0)
    if (Number.isNaN(amount) || !TITLE_ENDORSEMENT_WHEN.includes(d.when)) return { ok: false, error: 'invalid_endorsement' };
    endorsements.push({ 'NAME': dn, 'AMOUNT': amount, 'WHEN': d.when });
  }
  fields['LOAN ENDORSEMENT LIST'] = endorsements;
  fields['LOAN ENDORSEMENTS'] = FieldValue.delete();
  fields['VA SELLER PAYS BUYER FEES'] = c.vaSellerPays === true;
  // (a form without the offices, as before they existed, leaves them as they are)
  if (c.offices !== undefined) {
    const offices = cleanOffices_(c.offices);
    if (typeof offices === 'string') return { ok: false, error: offices };
    fields['OFFICES'] = offices;
  }

  // The "above the last row" choices
  fields['SHORT SALE OVER MODE'] = modes.shortSale;
  fields['REO OVER MODE'] = modes.reo;
  fields['REFINANCE OVER MODE'] = modes.refi;
  const refiOverPercent = titleShare_(c.refiOverPercent);
  if (Number.isNaN(refiOverPercent)) return { ok: false, error: 'invalid_refiOverPercent' };
  fields['REFINANCE OVER PERCENT'] = refiOverPercent === null ? FieldValue.delete() : refiOverPercent;
  // A short sale or REO with no separate rate uses the standard escrow fee (its table and share aren't needed)
  fields['SHORT SALE NO SEPARATE RATE'] = c.shortSaleNoRate === true;
  fields['REO NO SEPARATE RATE'] = c.reoNoRate === true;
  // Every rate is required (0 counts: none)
  const missing = TITLE_REQUIRED_COLUMNS.filter(col => {
    if ((c.shortSaleNoRate === true && /^SHORT SALE /.test(col)) || (c.reoNoRate === true && /^REO /.test(col))) return false;
    // "Standard fee plus $X" needs no "per"; "% of the basic rate" needs only its percent
    if (/ OVER (TABLE )?PER$/.test(col) && modeOf_(col) === 'standardPlus') return false;
    if (/^REFINANCE TITLE OVER /.test(col) && modes.refi === 'basicRate') return false;
    const v = fields[col];
    return Array.isArray(v) ? !v.length : v === undefined || v === null || v instanceof FieldValue;
  });
  if (missing.length) return { ok: false, error: 'missing_rates', missing };

  let id = String(c.id || '');
  if (id) {
    const ref = db.collection('titleCompanies').doc(id);
    if (!(await ref.get()).exists) return { ok: false, error: 'not_found' };
    await ref.update(fields);
  } else {
    const ref = db.collection('titleCompanies').doc();
    const data = {};
    Object.entries(fields).forEach(([k, v]) => { if (!(v instanceof FieldValue)) data[k] = v; });
    data._order = Date.now() * 1000;
    await ref.create(data);
    id = ref.id;
  }
  return { ok: true, id, companies: await titleCompanyList_() };
}

async function deleteTitleCompany_(account, body) {
  if (!isAdmin_(account)) return { ok: false, error: 'not_admin' };
  const ref = db.collection('titleCompanies').doc(String(body.id || 'x'));
  if (!body.id || !(await ref.get()).exists) return { ok: false, error: 'not_found' };
  await ref.delete();
  return { ok: true, companies: await titleCompanyList_() };
}

// --- Listing Photos (pages.html, a Seller Net's admin card) ---
// One listingPhotos document per photo, linked to the home by its ADDRESS KEY (addressKey_: street, city and zip), so
// every version of a net sheet shows the same photos. The photo is in the Listing Photos Drive folder, named
// "[2026.11.24] Listing Photo (Front).jpg": the day it was uploaded (Arizona; UPLOAD DATE, kept as "2026.11.24") and its
// PHOTO NAME. ORDER is its place, 1 first.
const LISTING_PHOTOS_FOLDER_ID = process.env.LISTING_PHOTOS_FOLDER_ID || '1Z4PRK8FDbLXMJNUQ-Iyf056X0hJjL-UX';
// (as base64 in the request, 20 MB stays under Cloud Run's 32 MB limit)
const LISTING_PHOTO_MAX = 20 * 1024 * 1024;
const LISTING_PHOTO_TYPES = { 'image/jpeg': 'jpg', 'image/png': 'png', 'image/webp': 'webp', 'image/gif': 'gif', 'image/heic': 'heic', 'image/heif': 'heif' };

const listingPhotoFileName_ = (date, name, ext) => '[' + date + '] Listing Photo (' + name + ').' + ext;
// A photo's name, without characters Drive or the file name's brackets would trip on
const listingPhotoName_ = value => cleanText_(value, 60).replace(/[\\/:*?"<>|()[\]]+/g, '').replace(/\s+/g, ' ').trim();

// The Seller Net page an admin's call is about and its address key ({ error } if it isn't one or has no address)
async function listingPhotosPage_(account, body) {
  if (!isAdmin_(account)) return { error: 'not_admin' };
  const found = await findPage_(body.pageId);
  if (!found || !hasListing_(found.row)) return { error: 'page_not_found' };
  const key = addressKey_(found.row);
  if (!key.replace(/\|/g, '')) return { error: 'missing_address' };
  return { page: found.row, key };
}
async function listingPhotoRows_(key) {
  return (await rows('listingPhotos')).filter(r => r['ADDRESS KEY'] === key)
    .sort((a, b) => (Number(a['ORDER']) || 0) - (Number(b['ORDER']) || 0) || a._order - b._order);
}
const listingPhotoOut_ = r => ({ id: r._id, name: r['PHOTO NAME'], fileName: r['FILE NAME'], uploaded: r['UPLOAD DATE'] });

// → { ok, photos: [{ id, name, fileName, uploaded }] } in order
async function listingPhotos_(account, body) {
  const at = await listingPhotosPage_(account, body);
  if (at.error) return { ok: false, error: at.error };
  return { ok: true, photos: (await listingPhotoRows_(at.key)).map(listingPhotoOut_) };
}

// One new photo, after the others. body: { pageId, name, image: { type, data (base64) } } → { ok, photo }
async function uploadListingPhoto_(account, body) {
  const at = await listingPhotosPage_(account, body);
  if (at.error) return { ok: false, error: at.error };
  const name = listingPhotoName_(body.name);
  if (!name) return { ok: false, error: 'missing_name' };
  const image = body.image || {};
  const type = String(image.type || '').toLowerCase();
  const ext = LISTING_PHOTO_TYPES[type];
  if (!ext) return { ok: false, error: 'invalid_image' };
  const bytes = Buffer.from(String(image.data || ''), 'base64');
  if (!bytes.length || bytes.length > LISTING_PHOTO_MAX) return { ok: false, error: 'image_too_big' };
  const date = new Date().toLocaleDateString('en-CA', { timeZone: 'America/Phoenix' }).replace(/-/g, '.');
  const fileName = listingPhotoFileName_(date, name, ext);
  const file = await createDriveFile(LISTING_PHOTOS_FOLDER_ID, fileName, type, bytes);
  const last = (await listingPhotoRows_(at.key)).reduce((max, r) => Math.max(max, Number(r['ORDER']) || 0), 0);
  const fields = {
    'ADDRESS KEY': at.key, 'STREET ADDRESS': at.page['STREET ADDRESS'], 'CITY': at.page['CITY'], 'ZIP': at.page['ZIP'],
    'PHOTO NAME': name, 'FILE NAME': fileName, 'DRIVE FILE ID': file.id, 'ORDER': last + 1, 'UPLOAD DATE': date,
  };
  const id = (await add('listingPhotos', fields)).id;
  return { ok: true, photo: listingPhotoOut_(Object.defineProperty(fields, '_id', { value: id })) };
}

// Renames, reorders and removes. body: { pageId, photos: [{ id, name }] in their new order, remove: [ids] }. Every photo
// of the home must be in one list or the other (so a card that's out of date can't drop a photo it never saw). A removed
// photo goes to the Drive user's trash. → { ok, photos }
async function saveListingPhotos_(account, body) {
  const at = await listingPhotosPage_(account, body);
  if (at.error) return { ok: false, error: at.error };
  const current = await listingPhotoRows_(at.key);
  const byId = new Map(current.map(r => [r._id, r]));
  const photos = Array.isArray(body.photos) ? body.photos : [];
  const ids = photos.map(p => String((p && p.id) || ''));
  const removeIds = (Array.isArray(body.remove) ? body.remove : []).map(String);
  const all = ids.concat(removeIds);
  if (new Set(all).size !== all.length || all.length !== current.length || !all.every(id => byId.has(id))) return { ok: false, error: 'photos_changed' };
  const names = photos.map(p => listingPhotoName_(p.name));
  if (names.some(n => !n)) return { ok: false, error: 'missing_name' };

  for (const id of removeIds) {
    // (a file already gone from Drive is just dropped from the list)
    await updateDriveFile(byId.get(id)['DRIVE FILE ID'], { trashed: true }).catch(err => { if (!/-> 404/.test(err.message)) throw err; });
    await remove('listingPhotos', id);
  }
  for (let i = 0; i < ids.length; i++) {
    const r = byId.get(ids[i]);
    const fields = {};
    if (Number(r['ORDER']) !== i + 1) fields['ORDER'] = i + 1;
    if (names[i] !== r['PHOTO NAME']) {
      const fileName = listingPhotoFileName_(r['UPLOAD DATE'], names[i], String(r['FILE NAME']).split('.').pop());
      await updateDriveFile(r['DRIVE FILE ID'], { name: fileName });
      Object.assign(fields, { 'PHOTO NAME': names[i], 'FILE NAME': fileName });
    }
    if (Object.keys(fields).length) await update('listingPhotos', r._id, fields);
  }
  return { ok: true, photos: (await listingPhotoRows_(at.key)).map(listingPhotoOut_) };
}

// One of the home's photos, resized to width. body: { pageId, id, width }
async function listingPhotoImage_(account, body) {
  const at = await listingPhotosPage_(account, body);
  if (at.error) return { ok: false, error: at.error };
  const photo = (await listingPhotoRows_(at.key)).find(r => r._id === String(body.id || ''));
  if (!photo) return { ok: false, error: 'not_found' };
  return wholesaleImage_(photo['DRIVE FILE ID'], Math.min(1600, Math.max(200, Number(body.width) || 1200)));
}

// --- A home's Redfin listing (pages.html, the home card): its status pill, a Buyer page's photos (and a Flip's, until its
// Listing Photos are uploaded), and its Street View when there are no photos ---
// One redfinListings document per home, by ADDRESS KEY (addressKey_), shared by every page at that address: REDFIN URL
// (found once), STATUS (Redfin's listing status, in its words: Active, Pending, Closed...), KIND (listingKind: active, soon,
// pending or off), CHECKED AT and PHOTOS AT (ms: the last status check and the last photos check; a page's check runs when
// someone opens it, at most once an hour, a Buyer page's checking both, as does a Flip's while it's being bought: Searching or
// Under Contract For Purchase) and PHOTOS (JSON, for Buyer pages and Flips: [{ id (Redfin's
// photo ID), n (its number, never reused), url, thumb (Redfin's links), file and name (its copy in the Listing Photos
// folder, once made: "[2026.12.24] 3615 Ludlow Dr (Photo 1).jpg", the day it was copied), old (true: Redfin no longer has
// it) }], Redfin's order, then the old ones). Photos are pulled only while the home is Active, Coming Soon, Contingent or
// Pending; an off-market home keeps the ones it has. The page shows Redfin's links until every photo Redfin has is copied
// (copyHomePhotos, which the page calls in the background), then only the copies; an old photo never copied is dropped.
// A Flip shows them until its own Listing Photos are uploaded, then only those. With no photos to show, the home's Google
// Street View: Google's terms allow keeping only its panorama ID (STREET VIEW, found once with Google's free lookup; 'none'
// when there's none, looked for again an hour after STREET VIEW AT), so the photo is loaded from Google on every view, facing
// the house (STREET VIEW HEADING: degrees from the panorama to the house's geocoded spot, worked out with the lookup; 'none'
// when the house couldn't be geocoded, Google's own direction then).
const HOME_CHECK_MS = 60 * 60 * 1000;
const HOME_COPY_AT_ONCE = 3;
const FLIP_BUYING = ['', 'Searching', 'Under Contract For Purchase'];
const homeListingRow_ = async key => (await rows('redfinListings')).find(r => r['ADDRESS KEY'] === key) || null;
const homePhotos_ = r => (r ? parseJson_(r['PHOTOS'], []) : []);

// The page a viewer's call is about: { page, key, buyer, flip, pulls (its checks pull Redfin's photos) }, or { error } when
// they can't open it or it has no address
async function homePage_(id, account, body) {
  const found = await findPage_(body.pageId);
  if (!found || !canSeePage_(found.row, id, account) || isTrashed_(found.row)) return { error: 'page_not_found' };
  const key = addressKey_(found.row);
  if (!key.replace(/\|/g, '')) return { error: 'missing_address' };
  const type = pageTypeOf_(found.row);
  const buyer = type === 'buyer breakdown', flip = type === 'flip';
  return { page: found.row, key, buyer, flip, pulls: buyer || (flip && FLIP_BUYING.includes(String(found.row['LISTING STATUS'] || ''))) };
}

// Redfin's photos into the saved ones: Redfin's, in its order (one it didn't have before numbered after every number
// used), then the saved ones it no longer has that were copied (old)
export function mergeHomePhotos_(saved, redfin) {
  const byId = new Map(saved.map(p => [p.id, p]));
  let last = saved.reduce((max, p) => Math.max(max, Number(p.n) || 0), 0);
  const now = redfin.map(p => {
    const had = byId.get(p.id);
    if (!had) return { id: p.id, n: ++last, url: p.url, thumb: p.thumb, file: '', name: '' };
    const { old, ...kept } = had;
    return { ...kept, url: p.url, thumb: p.thumb };
  });
  const ids = new Set(redfin.map(p => p.id));
  return now.concat(saved.filter(p => !ids.has(p.id) && p.file).map(p => ({ ...p, old: true })));
}

// The home's listing, checked with Redfin first when it's due. → its redfinListings row (null: never checked)
async function checkHomeListing_(at) {
  const checked = await withLock('redfinListing ' + at.key, async () => {
    forgetRows('redfinListings');
    const r = await homeListingRow_(at.key);
    const due = c => !r || Date.now() - (Number(r[c]) || 0) >= HOME_CHECK_MS;
    if (!due('CHECKED AT') && !(at.pulls && due('PHOTOS AT'))) return r;
    const now = Date.now();
    const fields = { 'ADDRESS KEY': at.key, 'STREET ADDRESS': at.page['STREET ADDRESS'], 'CITY': at.page['CITY'], 'ZIP': at.page['ZIP'], 'CHECKED AT': now };
    if (at.pulls) fields['PHOTOS AT'] = now;
    const got = await redfinListing({ street: at.page['STREET ADDRESS'], city: at.page['CITY'], state: at.page['STATE'], zip: at.page['ZIP'] },
      { url: r ? String(r['REDFIN URL'] || '') : '', photos: at.pulls });
    if (got) {
      Object.assign(fields, { 'REDFIN URL': got.url, 'STATUS': got.status, 'KIND': got.kind });
      if (got.photos) fields['PHOTOS'] = JSON.stringify(mergeHomePhotos_(homePhotos_(r), got.photos));
    }
    if (r) await update('redfinListings', r._id, fields);
    else await add('redfinListings', fields);
    forgetRows('redfinListings');
    return homeListingRow_(at.key);
  }, { wait: 0, tryOnly: true });
  // (another check is running: what's saved)
  return checked === false ? homeListingRow_(at.key) : checked;
}

// Copies the next few of a home's Redfin photos not yet in Drive. → how many are left (null: another copy is running)
async function copyHomeListingPhotos_(at) {
  const left = await withLock('redfinListing ' + at.key, async () => {
    forgetRows('redfinListings');
    const r = await homeListingRow_(at.key);
    const photos = homePhotos_(r);
    const date = new Date().toLocaleDateString('en-CA', { timeZone: 'America/Phoenix' }).replace(/-/g, '.');
    for (const p of photos.filter(x => !x.old && !x.file).slice(0, HOME_COPY_AT_ONCE)) {
      // (a photo that can't be fetched is left for the next try)
      const res = await fetch(p.url, { signal: AbortSignal.timeout(20000) }).catch(() => null);
      const type = res && res.ok ? String(res.headers.get('content-type') || '').split(';')[0].trim().toLowerCase() : '';
      const ext = LISTING_PHOTO_TYPES[type];
      if (!ext) continue;
      const bytes = Buffer.from(await res.arrayBuffer());
      if (!bytes.length || bytes.length > LISTING_PHOTO_MAX) continue;
      const name = '[' + date + '] ' + listingPhotoName_(at.page['STREET ADDRESS']) + ' (Photo ' + p.n + ').' + ext;
      const file = await createDriveFile(LISTING_PHOTOS_FOLDER_ID, name, type, bytes);
      Object.assign(p, { file: file.id, name });
      // (saved after each one, so a later failure keeps the copies made)
      await update('redfinListings', r._id, { 'PHOTOS': JSON.stringify(photos) });
    }
    return photos.filter(x => !x.old && !x.file).length;
  }, { wait: 0, tryOnly: true });
  return left === false ? null : left;
}

// What the home card shows. → { ok, status, kind, photos: [{ id, src, old, streetView }], copy } (src: Redfin's link; '' for
// a Drive copy or the Street View, which homePhotoImage gives). A Seller Net's photos are its uploaded Listing Photos; a
// Flip's too once it has any.
async function homeListingOut_(at, r) {
  const out = { ok: true, status: r ? String(r['STATUS'] || '') : '', kind: r ? String(r['KIND'] || '') : '', copy: 0 };
  const uploaded = at.buyer ? [] : await listingPhotoRows_(at.key);
  let photos = uploaded.map(p => ({ id: p._id, src: '', old: false }));
  if (!uploaded.length && (at.buyer || at.flip)) {
    const saved = homePhotos_(r);
    const current = saved.filter(p => !p.old);
    const copied = current.every(p => p.file);
    out.copy = current.filter(p => !p.file).length;
    photos = saved.map(p => ({ id: 'r' + p.n, src: p.old || copied ? '' : p.url, old: Boolean(p.old) }));
  }
  if (!photos.length && await streetViewPano_(at, r)) photos = [{ id: 'sv', src: '', old: false, streetView: true }];
  return { ...out, photos };
}

// The home's Street View panorama ID, looked up with Google's free metadata request (outdoor photos only) the first time
// it's needed (or found before its heading was kept), or an hour after none was found. → the ID, or '' (none, or Google
// couldn't be asked)
async function streetViewPano_(at, r) {
  const key = process.env.MAPS_API_KEY;
  const saved = r ? String(r['STREET VIEW'] || '') : '';
  if (!r || !key || (saved === 'none' && Date.now() - (Number(r['STREET VIEW AT']) || 0) < HOME_CHECK_MS)) return '';
  if (saved && saved !== 'none' && String(r['STREET VIEW HEADING'] || '')) return saved;
  const address = [at.page['STREET ADDRESS'], at.page['CITY'], [at.page['STATE'], at.page['ZIP']].filter(Boolean).join(' ')].filter(Boolean).join(', ');
  const json = await fetch('https://maps.googleapis.com/maps/api/streetview/metadata?source=outdoor&location=' + encodeURIComponent(address) + '&key=' + encodeURIComponent(key),
    { signal: AbortSignal.timeout(10000) }).then(res => res.json()).catch(() => null);
  if (!json || !json.status) return '';
  if (json.status !== 'OK' && json.status !== 'ZERO_RESULTS') console.log(`Street View: ${json.status} for ${at.page['STREET ADDRESS']}`);
  const pano = json.status === 'OK' && /^[\w-]{10,200}$/.test(String(json.pano_id || '')) ? json.pano_id : '';
  const heading = pano ? await streetViewHeading_(json.location, address) : '';
  await update('redfinListings', r._id, { 'STREET VIEW': pano || 'none', 'STREET VIEW AT': Date.now(), 'STREET VIEW HEADING': String(heading) });
  return pano;
}

// Degrees (0 north, clockwise, whole) from a panorama's spot ({ lat, lng }) to the house's geocoded spot, or 'none'
export async function streetViewHeading_(from, address) {
  const to = await geocode(address).catch(() => null);
  if (!from || !to || to.status !== 'OK' || !Number.isFinite(from.lat) || !Number.isFinite(from.lng)) return 'none';
  const rad = d => d * Math.PI / 180, f1 = rad(from.lat), f2 = rad(to.lat), dl = rad(to.lng - from.lng);
  const deg = Math.atan2(Math.sin(dl) * Math.cos(f2), Math.cos(f1) * Math.sin(f2) - Math.sin(f1) * Math.cos(f2) * Math.cos(dl)) * 180 / Math.PI;
  return Math.round((deg + 360) % 360) % 360;
}

// body: { pageId } → homeListingOut_, after a check if one is due
async function homeListing_(id, account, body) {
  const at = await homePage_(id, account, body);
  if (at.error) return { ok: false, error: at.error };
  return homeListingOut_(at, await checkHomeListing_(at));
}

// A Buyer page's (or a Flip's) next Redfin photos copied to Drive. body: { pageId } → { ok, left } (left: null while another copy runs)
async function copyHomePhotos_(id, account, body) {
  const at = await homePage_(id, account, body);
  if (at.error) return { ok: false, error: at.error };
  if (!at.buyer && !at.flip) return { ok: false, error: 'not_buyer' };
  return { ok: true, left: await copyHomeListingPhotos_(at) };
}

// One of the home card's photos from Drive, resized to width, or its Street View from Google (never kept). body: { pageId,
// id, width }
async function homePhotoImage_(id, account, body) {
  const at = await homePage_(id, account, body);
  if (at.error) return { ok: false, error: at.error };
  const want = String(body.id || '');
  if (want === 'sv') {
    const pano = String(((await homeListingRow_(at.key)) || {})['STREET VIEW'] || '');
    if (!pano || pano === 'none' || !process.env.MAPS_API_KEY) return { ok: false, error: 'not_found' };
    const heading = String(((await homeListingRow_(at.key)) || {})['STREET VIEW HEADING'] || '');
    const res = await fetch('https://maps.googleapis.com/maps/api/streetview?size=640x427&return_error_code=true&pano=' + encodeURIComponent(pano)
      + (/^\d{1,3}$/.test(heading) ? '&heading=' + heading : '') + '&key=' + encodeURIComponent(process.env.MAPS_API_KEY), { signal: AbortSignal.timeout(15000) }).catch(() => null);
    const type = res && res.ok ? String(res.headers.get('content-type') || '').split(';')[0].trim() : '';
    if (!/^image\//.test(type)) return { ok: false, error: 'not_found' };
    return { ok: true, type, data: Buffer.from(await res.arrayBuffer()).toString('base64') };
  }
  const fileId = /^r\d+$/.test(want) && (at.buyer || at.flip) ? (homePhotos_(await homeListingRow_(at.key)).find(p => 'r' + p.n === want) || {}).file
    : ((await listingPhotoRows_(at.key)).find(r => r._id === want) || {})['DRIVE FILE ID'];
  if (!fileId) return { ok: false, error: 'not_found' };
  return wholesaleImage_(fileId, Math.min(1600, Math.max(200, Number(body.width) || 1200)));
}

// Admins, once: every Buyer page's home checked and its photos copied, one step a call (a check, or a few copies).
// → { ok, left: homes still to do }
async function homeListingsBackfill_(account) {
  if (!isAdmin_(account)) return { ok: false, error: 'not_admin' };
  const seen = new Set(), todo = [];
  for (const page of await rows('pages')) {
    const key = addressKey_(page);
    if (pageTypeOf_(page) !== 'buyer breakdown' || isTrashed_(page) || !key.replace(/\|/g, '') || seen.has(key)) continue;
    seen.add(key);
    const r = await homeListingRow_(key);
    if (!r || !r['PHOTOS AT'] || homePhotos_(r).some(p => !p.old && !p.file)) todo.push({ page, key, buyer: true, pulls: true, r });
  }
  const next = todo[0];
  if (next) {
    if (!next.r || !next.r['PHOTOS AT']) await checkHomeListing_(next);
    else if (await copyHomeListingPhotos_(next) === 0) todo.shift();
  }
  return { ok: true, left: todo.length };
}

// --- az-ho.me listing pages ---
// A Seller Net home gets two pages on az-ho.me (GitHub Pages, from the LISTING_REPO repo): /123MAIN5, branded with
// Andrew as the listing agent, and /123main5, unbranded. Each is a small stub marked with its seller page that loads the
// site's listing.js, which asks publicListing_ for the home's Global Settings and Listing Settings (never a version's
// own settings) and photos. The slug is saved on every version of the home as LISTING SLUG.
const LISTING_SITE = 'https://az-ho.me';
const LISTING_REPO = process.env.LISTING_REPO || 'andrewmarth/az-ho.me';
const LISTING_STATUSES = ['Prelisting', 'Listed', 'Under Contract'];
// A branded page's fonts (andrewmarth.com's), linked in its <head> so they load with the page
const LISTING_FONTS = `    <link rel="preconnect" href="https://fonts.googleapis.com">
    <link rel="preconnect" href="https://fonts.gstatic.com" crossorigin>
    <link rel="stylesheet" href="https://fonts.googleapis.com/css2?family=Bricolage+Grotesque:opsz,wght@12..96,400..800&family=Familjen+Grotesk:wght@400..700&display=swap">
`;
const STREET_SUFFIXES = new Set(('st street rd road ave av avenue dr drive ln lane way blvd boulevard ct court pl place cir circle pkwy parkway ' +
  'ter terrace trl trail loop hwy highway sq square pt point xing crossing aly alley walk cv cove pike plz plaza expy fwy freeway').split(' '));
const STREET_DIRECTIONS = new Set('n s e w ne nw se sw north south east west northeast northwest southeast southwest'.split(' '));

// "123 N Main St #5" → "123main5": the street number, the street name without its direction or suffix, and the unit
// (after #, Unit, Apt or Suite). '' when there's no number or name.
export function listingSlug_(street) {
  let s = String(street || '').toLowerCase();
  let unit = '';
  const u = s.match(/\s*(?:#|\b(?:unit|apt|apartment|ste|suite)\b\.?)\s*#?\s*([a-z0-9-]+)\s*$/);
  if (u) { unit = u[1].replace(/[^a-z0-9]/g, ''); s = s.slice(0, u.index); }
  const words = s.replace(/[^a-z0-9 ]+/g, ' ').trim().split(/\s+/).filter(Boolean);
  const number = /^\d+[a-z]?$/.test(words[0] || '') ? words.shift() : '';
  while (words.length > 1 && (STREET_SUFFIXES.has(words[words.length - 1]) || STREET_DIRECTIONS.has(words[words.length - 1]))) words.pop();
  while (words.length > 1 && STREET_DIRECTIONS.has(words[0])) words.shift();
  return number && words.length ? number + words.join('') + unit : '';
}
const listingSlugOf_ = p => String(p['LISTING SLUG'] || '').trim().toLowerCase();

const escHtml_ = s => String(s).replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]);
function listingStub_(page, slug, branded) {
  const address = [page['STREET ADDRESS'], page['CITY']].map(v => String(v || '').trim()).filter(Boolean).join(', ') + ', AZ ' + String(page['ZIP'] || '').trim();
  return `<!doctype html>
<!-- az-ho.me listing page, made by the portal's Create Listing Pages button. Linked to seller page ${escHtml_(page['PAGE ID'])}:
     listing.js fills it in from that home's Global Settings and Listing Settings. -->
<html lang="en" data-slug="${slug}" data-brand="${branded ? 'branded' : 'unbranded'}" data-seller-page="${escHtml_(page['PAGE ID'])}">
<head>
    <meta charset="utf-8">
    <meta name="viewport" content="width=device-width, initial-scale=1">
    <meta name="seller-page" content="${escHtml_(page['PAGE ID'])}">
    <title>${escHtml_(address)}</title>
    <meta property="og:title" content="${escHtml_(address)}">
    <link rel="icon" type="image/png" sizes="32x32" href="/icons/${branded ? 'brand' : 'home'}-32.png">
    <link rel="apple-touch-icon" href="/icons/${branded ? 'brand' : 'home'}-180.png">
${branded ? LISTING_FONTS : ''}    <link rel="stylesheet" href="/listing.css">
    <script src="/listing.js" defer></script>
</head>
<body></body>
</html>
`;
}

// Admins, while the home is Prelisting: writes its two pages to the repo and saves the slug. body: { pageId }
// → { ok, slug, links: [branded URL, unbranded URL] }
async function createListingPages_(account, body) {
  const at = await listingPhotosPage_(account, body);
  if (at.error) return { ok: false, error: at.error };
  if (String(at.page['LISTING STATUS'] || '').trim() !== 'Prelisting') return { ok: false, error: 'not_prelisting' };
  const slug = listingSlug_(at.page['STREET ADDRESS']);
  if (!slug) return { ok: false, error: 'missing_address' };
  const pages = (await rows('pages')).filter(hasListing_);
  // shortcut: two homes with the same slug (123 Main St in Mesa and in Phoenix) can't both have pages; add the city if it happens
  if (pages.some(p => listingSlugOf_(p) === slug && addressKey_(p) !== at.key && !isTrashed_(p))) return { ok: false, error: 'slug_taken' };
  if (!process.env.GITHUB_TOKEN) return { ok: false, error: 'github_not_set_up' };
  const street = String(at.page['STREET ADDRESS'] || '').trim();
  await putGithubFile(LISTING_REPO, slug.toUpperCase() + '.html', listingStub_(at.page, slug, true), 'Branded listing page: ' + street);
  await putGithubFile(LISTING_REPO, slug + '.html', listingStub_(at.page, slug, false), 'Unbranded listing page: ' + street);
  for (const p of pages.filter(p => addressKey_(p) === at.key && listingSlugOf_(p) !== slug)) await update('pages', p._id, { 'LISTING SLUG': slug });
  return { ok: true, slug, links: [LISTING_SITE + '/' + slug.toUpperCase(), LISTING_SITE + '/' + slug] };
}

// The home a listing page is for: a Seller Net version with that slug, while it's Prelisting, Listed or Under Contract
async function listingPage_(slug) {
  const wanted = String(slug || '').toLowerCase().replace(/[^a-z0-9]/g, '').slice(0, 60);
  if (!wanted) return null;
  // shortcut: reads every page per view, fine for a few listings' traffic; index LISTING SLUG if views grow
  return (await rows('pages')).find(p => hasListing_(p) && !isTrashed_(p) && listingSlugOf_(p) === wanted
    && LISTING_STATUSES.includes(String(p['LISTING STATUS'] || '').trim())) || null;
}

// body: { slug } → { ok, listing: { status, street, city, zip, price, propertyType, beds, baths, sqft, yearBuilt,
// yearlyTaxes, sewer, hoa: [{ name, dues, interval }], photos: [{ id, name }] } }. Only what a listing shows: never the
// sellers, their loan, or anything from a version's own settings.
async function publicListing_(body) {
  const page = await listingPage_(body.slug);
  if (!page) return { ok: false, error: 'not_found' };
  const raw = c => String(page[c] ?? '').trim();
  // (a Flip page: the home after its rehab, from the sale's Additions where they're set)
  const v = c => (pageTypeOf_(page) === 'flip' && FLIP_ADDITIONS.includes(c) && raw('SALE ' + c)) || raw(c);
  const hoa = [];
  if (/^true$/i.test(v('HAS HOA'))) {
    if (v('HOA PRIMARY MONTHLY DUES')) hoa.push({ name: 'HOA', dues: v('HOA PRIMARY MONTHLY DUES'), interval: v('HOA PRIMARY DUES INTERVAL') || 'Monthly' });
    if (/^true$/i.test(v('HAS MASTER ASSOCIATION')) && v('HOA MASTER MONTHLY DUES')) hoa.push({ name: 'Master Association', dues: v('HOA MASTER MONTHLY DUES'), interval: v('HOA MASTER DUES INTERVAL') || 'Monthly' });
  }
  return { ok: true, listing: {
    status: v('LISTING STATUS'), street: v('STREET ADDRESS'), city: v('CITY'), zip: v('ZIP'), price: v('LIST PRICE'), description: v('LISTING DESCRIPTION'),
    propertyType: v('PROPERTY TYPE'), beds: v('BEDS'), baths: v('BATHS'), sqft: v('SQFT'), yearBuilt: v('YEAR BUILT'),
    yearlyTaxes: v('YEARLY TAXES'), sewer: v('SEWER SYSTEM') || (/^true$/i.test(v('HAS SEPTIC')) ? 'Septic' : ''), hoa,
    photos: (await listingPhotoRows_(addressKey_(page))).map(r => ({ id: r._id, name: r['PHOTO NAME'] })),
  } };
}

// One of a listed home's photos, resized. body: { slug, id, width }
async function publicListingImage_(body) {
  const page = await listingPage_(body.slug);
  if (!page) return { ok: false, error: 'not_found' };
  const photo = (await listingPhotoRows_(addressKey_(page))).find(r => r._id === String(body.id || ''));
  if (!photo) return { ok: false, error: 'not_found' };
  return wholesaleImage_(photo['DRIVE FILE ID'], Math.min(1600, Math.max(200, Number(body.width) || 1200)));
}

// The same photo as a plain image for az-ho.me's <img> tags (index.js serves it to GET ?listingImage&slug=&id=&w=, which
// browsers can load side by side and keep): { type, bytes }, or null when the home isn't listed or the photo isn't its.
// shortcut: each listed home's photo files are remembered for 5 minutes by each copy of the API, so a page's thumbnails
// read the pages about once instead of once each; a photo removed or a home taken off the market can still load for up
// to 5 minutes (and from a viewer's browser for a day, by the Cache-Control index.js sends)
export async function listingImageFile(query) {
  const slug = String(query.slug || '').toLowerCase().replace(/[^a-z0-9]/g, '').slice(0, 60);
  const id = String(query.id || '');
  if (!slug || !id) return null;
  const key = photoId => 'LISTING_FILE|' + slug + '|' + photoId;
  let fileId = memoGet(key(id));
  if (fileId === null) {
    const page = await listingPage_(slug);
    const photos = page ? await listingPhotoRows_(addressKey_(page)) : [];
    photos.forEach(r => memoPut(key(r._id), String(r['DRIVE FILE ID'] || ''), 300));
    fileId = String((photos.find(r => r._id === id) || {})['DRIVE FILE ID'] || '');
    if (!fileId) memoPut(key(id), '', 60);
  }
  if (!fileId) return null;
  const image = await wholesaleImage_(fileId, Math.min(1600, Math.max(200, Number(query.w) || 1200)));
  if (!image.ok) return null;
  return { type: /^image\//.test(image.type) ? image.type : 'image/jpeg', bytes: Buffer.from(image.data, 'base64') };
}

function canSeeWholesale_(account) {
  return isAdmin_(account) || hasRole_(account, 'FLIPPER');
}

// The ready deals, one list per property (same street, unit, city, state and zip, however they're spelled), each list
// newest first (on the same date, the one added later is newer). Each listing's row is its _order.
async function wholesaleGroups_() {
  const all = await rows('wholesaleDeals');
  const headers = await columns('wholesaleDeals');
  const upper = headers.map(h => String(h).trim().toUpperCase().replace(/\s+/g, ' '));
  const col = names => {
    for (let i = 0; i < names.length; i++) { const c = upper.indexOf(names[i]); if (c >= 0) return headers[c]; }
    return '';
  };
  const c = {
    street: col(['STREET ADDRESS', 'STREET']), unit: col(['UNIT NUMBER', 'UNIT']), city: col(['CITY']), state: col(['STATE']),
    zip: col(['ZIP', 'ZIP CODE']), price: col(['PRICE']), markup: col(['MARKUP']),
    bed: col(['BED', 'BEDS', 'BEDROOMS']), bath: col(['BATH', 'BATHS', 'BATHROOMS']),
    sqft: col(['SQFT', 'SQ FT', 'SQUARE FEET']), type: col(['PROPERTY TYPE', 'TYPE']), date: col(['DATE SENT', 'DATE']),
    ready: col(['PRODUCTION READY']), pictures: col(['PICTURES LINK', 'PICTURES']),
    company: col(['COMPANY']), individual: col(['INDIVIDUAL']),
  };
  if (!c.street) throw new Error('Wholesale deals have no STREET ADDRESS column');
  if (!c.ready) throw new Error('Wholesale deals have no PRODUCTION READY column');
  const text = (r, name) => (!name ? '' : String(r[name]).trim());
  const number = value => {
    const t = String(value || '').replace(/[$,\s]/g, '');
    const n = Number(t);
    return t !== '' && isFinite(n) ? n : null;
  };
  const time = value => {
    const m = String(value || '').match(/^(\d{1,2})\/(\d{1,2})\/(\d{2,4})/);
    if (m) return new Date(m[3].length === 2 ? 2000 + Number(m[3]) : Number(m[3]), Number(m[1]) - 1, Number(m[2])).getTime();
    const t = new Date(value).getTime();
    return isNaN(t) ? -Infinity : t;
  };
  const groups = {};
  const order = [];
  all.forEach(r => {
    if (text(r, c.ready).toUpperCase() !== 'TRUE') return;
    const street = text(r, c.street);
    if (!street) return;
    const price = number(text(r, c.price));
    const markup = number(text(r, c.markup));
    const listing = {
      row: r._order,
      street,
      unit: text(r, c.unit),
      city: text(r, c.city),
      state: text(r, c.state),
      zip: text(r, c.zip),
      date: text(r, c.date),
      when: time(text(r, c.date)),
      bed: text(r, c.bed),
      bath: text(r, c.bath),
      sqft: text(r, c.sqft),
      type: text(r, c.type),
      pictures: text(r, c.pictures),
      company: text(r, c.company),
      individual: text(r, c.individual),
      sentPrice: price,
      price: price === null ? null : price + (markup || 0),
    };
    const key = wholesaleKey_(listing);
    if (!groups[key]) { groups[key] = []; order.push(key); }
    groups[key].push(listing);
  });
  return order.map(key => groups[key].sort((a, b) => (b.when - a.when) || (b.row - a.row)));
}

// Matching key for one property: "123 North Main Street, Unit 4" and "123 N Main St #4" are the same place
function wholesaleKey_(l) {
  const WORDS = { NORTH: 'N', SOUTH: 'S', EAST: 'E', WEST: 'W', NORTHEAST: 'NE', NORTHWEST: 'NW', SOUTHEAST: 'SE', SOUTHWEST: 'SW',
    STREET: 'ST', AVENUE: 'AVE', AV: 'AVE', ROAD: 'RD', DRIVE: 'DR', LANE: 'LN', PLACE: 'PL', COURT: 'CT', BOULEVARD: 'BLVD',
    CIRCLE: 'CIR', TRAIL: 'TRL', PARKWAY: 'PKWY', TERRACE: 'TER', HIGHWAY: 'HWY', WAY: 'WAY', LOOP: 'LOOP' };
  const clean = s => String(s || '').toUpperCase().replace(/[.,#]/g, ' ').split(/\s+/).filter(String).map(w => WORDS[w] || w).join(' ');
  const unit = clean(l.unit).replace(/^(UNIT|APT|APARTMENT|STE|SUITE|NO)\s+/, '');
  return [clean(l.street), unit, clean(l.city), clean(l.state), String(l.zip || '').replace(/\D/g, '').slice(0, 5)].join('|');
}

// The unique Google Drive folder IDs in a property's PICTURES LINK cells (other kinds of links are left alone)
function wholesaleFolders_(listings) {
  const ids = [];
  listings.forEach(l => {
    const m = String(l.pictures || '').match(/drive\.google\.com\/drive\/(?:u\/\d+\/)?folders\/([\w-]{10,})/);
    if (m && ids.indexOf(m[1]) < 0) ids.push(m[1]);
  });
  return ids;
}

// The property whose newest listing is this row, if it's still on the map
async function wholesaleGroupFor_(row) {
  return (await wholesaleGroups_()).filter(listings => listings[0].row === Number(row))[0] || null;
}

// The pictures in a property's Drive folders: [{ id, name }], newest listing's folder first, by name within a folder.
// Remembered for 6 hours so paging through them doesn't list the folders again.
async function wholesalePhotoList_(listings) {
  const folders = wholesaleFolders_(listings);
  const cacheKey = 'PHOTOS|' + folders.join('|');
  const hit = folders.length && memoGet(cacheKey);
  if (hit) return hit;
  const photos = [];
  const seen = {};
  for (const folderId of folders) {
    const files = await folderFiles(folderId);
    if (!files) continue; // not shared with the Drive user, or gone
    const inFolder = [];
    for (const file of files) {
      if (inFolder.length >= 80) break;
      if (String(file.mimeType).indexOf('image/') !== 0 || seen[file.id]) continue;
      seen[file.id] = true;
      inFolder.push({ id: file.id, name: file.name });
    }
    inFolder.sort((a, b) => a.name.localeCompare(b.name, undefined, { numeric: true }));
    photos.push(...inFolder);
  }
  if (folders.length) memoPut(cacheKey, photos, 21600);
  return photos;
}

// flip-portal.html: the list of a property's pictures
async function wholesalePhotos_(account, body) {
  if (!canSeeWholesale_(account)) return { ok: false, error: 'not_allowed' };
  const listings = await wholesaleGroupFor_(body.row);
  if (!listings) return { ok: false, error: 'not_found' };
  return { ok: true, photos: (await wholesalePhotoList_(listings)).map(p => ({ id: p.id })) };
}

// flip-portal.html: one picture (only one from that property's own folders), as a web-sized image
async function wholesalePhoto_(account, body) {
  if (!canSeeWholesale_(account)) return { ok: false, error: 'not_allowed' };
  const listings = await wholesaleGroupFor_(body.row);
  if (!listings) return { ok: false, error: 'not_found' };
  const photoId = String(body.id || '');
  if (!(await wholesalePhotoList_(listings)).some(p => p.id === photoId)) return { ok: false, error: 'not_found' };
  return wholesaleImage_(photoId, 1280);
}

// flip-portal.html list: a small copy of a property's first picture ({ ok, none: true } when it has none)
async function wholesaleCover_(account, body) {
  if (!canSeeWholesale_(account)) return { ok: false, error: 'not_allowed' };
  const listings = await wholesaleGroupFor_(body.row);
  if (!listings) return { ok: false, error: 'not_found' };
  const photos = wholesaleFolders_(listings).length ? await wholesalePhotoList_(listings) : [];
  if (!photos.length) return { ok: true, none: true };
  return wholesaleImage_(photos[0].id, 320);
}

// flip-portal.html list: covers for up to 8 properties at once ({ covers: { row: { none } or { type, data } or { error } } })
async function wholesaleCovers_(account, body) {
  if (!canSeeWholesale_(account)) return { ok: false, error: 'not_allowed' };
  const wanted = (Array.isArray(body.rows) ? body.rows : []).slice(0, 8).map(Number);
  const byRow = {};
  (await wholesaleGroups_()).forEach(listings => { byRow[listings[0].row] = listings; });
  const covers = {};
  await Promise.all(wanted.map(async r => {
    const listings = byRow[r];
    if (!listings) { covers[r] = { error: 'not_found' }; return; }
    try {
      const photos = wholesaleFolders_(listings).length ? await wholesalePhotoList_(listings) : [];
      if (!photos.length) { covers[r] = { none: true }; return; }
      const image = await wholesaleImage_(photos[0].id, 320);
      covers[r] = image.ok ? { type: image.type, data: image.data } : { error: image.error };
    } catch (err) {
      covers[r] = { error: 'failed' };
    }
  }));
  return { ok: true, covers };
}

// One Drive picture, resized to the given width by Google, as base64. Small results are remembered for 6 hours.
async function wholesaleImage_(photoId, width) {
  const cacheKey = 'PHOTO|' + width + '|' + photoId;
  const cached = memoGet(cacheKey);
  if (cached) return cached;
  const image = await driveImage(photoId, width);
  if (!image) return { ok: false, error: 'no_photo' };
  const result = { ok: true, type: image.type || 'image/jpeg', data: image.bytes.toString('base64') };
  if (result.data.length < 95000) memoPut(cacheKey, result, 21600);
  return result;
}

// A new ACCOUNT LIST document for the signed-in phone number. Role columns are TRUE/FALSE from the answers; ADMIN and CUM
// are always FALSE. Thinking of selling adds a "Seller Net" page for their home (price left blank).
const SIGNUP_GOALS = ['buy', 'sell', 'invest', 'other'];
const SIGNUP_ROLES = { mortgage: 'LENDER', wholesaler: 'WHOLESALER', other: '' };
async function signup_(id, found, body) {
  if (found) return { ok: false, error: 'exists' };
  const firstName = cleanText_(body.firstName, 50);
  const lastName = cleanText_(body.lastName, 50);
  if (!firstName || !lastName) return { ok: false, error: 'invalid_name' };
  // roadhouseservers.com's sign-up (nameOnly): just the name, so no email or goals and every role off
  const nameOnly = body.nameOnly === true;
  const email = nameOnly ? '' : String(body.email || '').trim().toLowerCase().slice(0, 120);
  if (!nameOnly && !/^[^\s@=+]+@[^\s@]+\.[a-z]{2,}$/i.test(email)) return { ok: false, error: 'invalid_email' };
  const goals = nameOnly ? [] : (Array.isArray(body.goals) ? body.goals : []).filter(g => SIGNUP_GOALS.indexOf(g) >= 0);
  if (!nameOnly && !goals.length) return { ok: false, error: 'invalid_goals' };
  const has = g => goals.indexOf(g) >= 0;
  // Roles only count when "Other" was chosen (that's the only time the question is asked)
  const roles = has('other') ? (Array.isArray(body.roles) ? body.roles : []).filter(r => r in SIGNUP_ROLES) : [];
  if (has('other') && !roles.length) return { ok: false, error: 'invalid_roles' };
  let address = null;
  if (has('sell')) {
    const a = body.address || {};
    address = { street: cleanText_(a.street, 120), city: cleanText_(a.city, 80), state: cleanText_(a.state, 20), zip: cleanText_(a.zip, 10),
      county: countyName(cleanText_(a.county, 60)) };
    if (!address.street || !address.city || !address.state || !address.zip) return { ok: false, error: 'missing_address' };
  }

  const values = {
    'ACCOUNT ID': id,
    'FIRST NAME': firstName,
    'LAST NAME': lastName,
    'EMAIL': email,
    'BUYER': has('buy'),
    'SELLER': has('sell'),
    // Investors start as PREFLIPPER; the flipper and landlord roles stay off for now
    'PREFLIPPER': has('invest'),
    'FLIPPER': false,
    'LANDLORD': false,
    'LENDER': roles.indexOf('mortgage') >= 0,
    'WHOLESALER': roles.indexOf('wholesaler') >= 0,
    'ADMIN': false,
    'CUM': false,
    // roadhouseservers.com: its sign-ups are ROADHOUSE; SERVER, SERVER LEAD and MANAGER come from its Admin page
    'ROADHOUSE': nameOnly,
    'SERVER': false,
    'SERVER LEAD': false,
    'MANAGER': false,
  };

  // The document ID is the phone number, so a double tap can't add two accounts
  try {
    await add('accounts', values, id);
  } catch (err) {
    if (err.code === 6) return { ok: false, error: 'exists' }; // ALREADY_EXISTS
    throw err;
  }
  if (address) {
    const today = new Date();
    const page = {
      'PAGE TYPE': 'Seller Net',
      'STREET ADDRESS': address.street, 'CITY': address.city, 'STATE': address.state, 'ZIP': address.zip,
      // (looked up like New Property's; a failed lookup leaves them blank)
      ...placeOf_(address.county, await lookupPropertyFacts(address)),
      'VERSION TITLE': 'Initial Version',
      'VERSION DATE': new Date(today.getFullYear(), today.getMonth(), today.getDate()),
    };
    page[PAGE_PEOPLE_COLUMNS[0]] = id;
    page[PAGE_ROLE_COLUMNS[0]] = 'Seller';
    await withLock('pages', async () => {
      const next = await nextPageId_();
      page['PAGE ID'] = String(next);
      await add('pages', page, String(next));
    });
  }
  return { ok: true };
}

// The ACCOUNT LIST columns admins can edit on the Settings page (yes/no columns are TRUE/FALSE)
const CLIENT_FIELDS = [
  { col: 'FIRST NAME', type: 'text', required: true }, { col: 'LAST NAME', type: 'text', required: true },
  { col: 'PREFERRED NAME', type: 'text' }, { col: 'EMAIL', type: 'email' },
  // Whether they show in the home page's My Clients (their own portal is the same either way). Blank is Yes; new clients
  // start as Yes.
  { col: 'ACTIVE', type: 'bool', optional: true, blankYes: true },
  { col: 'BUYER', type: 'bool' }, { col: 'SELLER', type: 'bool' }, { col: 'LANDLORD', type: 'bool' },
  { col: 'FLIPPER', type: 'bool' },
  { col: 'LENDER', type: 'bool' }, { col: 'LENDER BANK', type: 'text' }, { col: 'WHOLESALER', type: 'bool' },
  { col: 'PREFLIPPER', type: 'bool' },
  // The LLCs and trusts a buyer, flipper buyer, flipper seller or landlord buys or holds property through (JSON
  // [{ NAME, TITLE }], their title in each; [] when they have none; blank when not answered yet). LLCS replaced FLIPPER
  // LLC / FLIPPER TITLE, which still show as one LLC until the list is first saved (saving clears them). Not asked when
  // a client is added.
  { col: 'LLCS', type: 'llcs', optional: true }, { col: 'TRUSTS', type: 'trusts', optional: true },
  // Other: whether a veteran with benefits (Veteran (With benefits) in their PROFESSION GROUPS) has used a VA loan before
  // (a VA loan's funding fee follows them; see /mortgage-insurance.js). Not asked when a client is added (they start as No).
  { col: 'VA LOAN USED', type: 'bool', optional: true },
  // The details a Down Payment Assistance program can ask about (see /dpa.js): the professions / groups they're in
  // (JSON [names from DPA_GROUPS]) and whether they've taken a homebuyer education class. Their credit score is kept
  // with their income (CLIENT_CREDIT).
  { col: 'PROFESSION GROUPS', type: 'groups', optional: true },
  { col: 'HOMEBUYER EDUCATION', type: 'bool', optional: true },
  // The real estate they've owned (see cleanReo_; [] when they've never owned any; blank when not answered yet). When
  // they last owned a home for first-time homebuyer programs and whether they're an investor for title discounts come
  // from it. It replaced LAST OWNED HOME ('Never', or a year), still used until it's answered (saving it clears it).
  { col: 'REAL ESTATE OWNED', type: 'reo', optional: true },
  // What each role's new properties start with (see lib/page-setup.js). Asked when the role is turned on, not when a client
  // is added.
  ...Object.keys(PREFERENCES).map(role => ({ col: PREFERENCE_COLUMN(role), type: 'preferences', optional: true, role })),
];
// A client's credit score: their income document's CREDIT SCORE (Edit Clients shows and saves it with the rest)
const CLIENT_CREDIT = 'CREDIT SCORE';
// The details a client can answer for themselves on the Settings page (updateMyDetails), besides their credit score
// (their LLCs and trusts only with one of LLC_ROLES; their real estate owned only with one of REO_ROLES)
const MY_DETAIL_FIELDS = ['VA LOAN USED', 'PROFESSION GROUPS', 'REAL ESTATE OWNED', 'HOMEBUYER EDUCATION', 'LLCS', 'TRUSTS'];
// Professions & groups: answered with none of them
const NO_GROUPS = 'None Of These';
// Veterans: a client's PROFESSION GROUPS say whether they're a veteran with benefits (who can use a VA loan) or without.
// The old separate yes/no (VETERAN) counts as Veteran (With benefits) until their groups are saved again, which clears it.
const VA_GROUP = 'Veteran (With benefits)';
const VETERAN_GROUPS = ['Veteran (With benefits)', 'Veteran (Without benefits)'];
function clientGroups_(groupsRaw, veteranRaw) {
  let list = [];
  try { list = JSON.parse(String(groupsRaw || '').trim() || '[]'); } catch (e) { list = []; }
  if (!Array.isArray(list)) list = [];
  if (String(veteranRaw || '').trim().toUpperCase() === 'TRUE' && !list.some(g => VETERAN_GROUPS.includes(g))) list = list.concat(VA_GROUP);
  return DPA_GROUPS.filter(g => list.includes(g));
}
// Saving a client's groups: the old Veteran answer is cleared, and someone who isn't a veteran with benefits hasn't used
// a VA loan
function groupsSaved_(next) {
  if (!('PROFESSION GROUPS' in next)) return;
  next['VETERAN'] = '';
  if (!clientGroups_(next['PROFESSION GROUPS'], '').includes(VA_GROUP)) next['VA LOAN USED'] = false;
}
const LLC_ROLES = ['BUYER', 'FLIPPER', 'LANDLORD'];
const MAX_LLCS = 20;
// Saving the LLCs list replaces the old single LLC
const OLD_LLC_CLEARED = { 'FLIPPER LLC': '', 'FLIPPER TITLE': '' };

// --- Real estate owned ---
// Each property a client has owned: STREET, CITY, STATE, ZIP; OWNERSHIP ('Personal', 'LLC' or 'Trust', with OWNER: the
// LLC's or trust's name); PURCHASED and SOLD (YYYY-MM-DD; SOLD blank while they still own it); USE ('Primary Residence',
// 'Secondary Residence' or 'Investment'); INVESTMENT (an investment's kind, else blank). Buyers, sellers, flipper buyers,
// flipper sellers and landlords answer it.
const REO_ROLES = ['BUYER', 'SELLER', 'FLIPPER', 'LANDLORD'];
const REO_USES = ['Primary Residence', 'Secondary Residence', 'Investment'];
const REO_INVESTMENTS = ['Fix & Flip', 'Fix & Rent', 'Turn-Key Rental'];
const REO_OWNERSHIP = ['Personal', 'LLC', 'Trust'];
const MAX_REO = 50;
const phoenixToday_ = () => new Date().toLocaleDateString('en-CA', { timeZone: 'America/Phoenix' });
const isoDay_ = v => /^\d{4}-\d{2}-\d{2}$/.test(v) && !isNaN(Date.parse(v + 'T00:00:00Z')) && new Date(v + 'T00:00:00Z').toISOString().slice(0, 10) === v;
// 'NONE' (they've never owned any: saved as []) or a list of properties (each checked; dates not in the future, sold on
// or after purchase), saved as JSON; an empty list is blank (not answered). null when something isn't allowed.
function cleanReo_(raw) {
  if (raw === 'NONE') return '[]';
  let list = raw;
  if (!Array.isArray(list)) {
    const s = String(raw === null || raw === undefined ? '' : raw).trim();
    try { list = s ? JSON.parse(s) : []; } catch (e) { return null; }
  }
  if (!Array.isArray(list) || list.length > MAX_REO) return null;
  const today = phoenixToday_();
  const out = [];
  for (const p of list) {
    if (!p || typeof p !== 'object') return null;
    const street = cleanText_(p.STREET, 120), city = cleanText_(p.CITY, 80), state = cleanText_(p.STATE, 20), zip = cleanText_(p.ZIP, 10);
    if (!street || !city || !state || !zip) return null;
    const ownership = REO_OWNERSHIP.includes(p.OWNERSHIP) ? p.OWNERSHIP : null;
    const owner = ownership === 'Personal' ? '' : cleanText_(p.OWNER, 100);
    if (!ownership || (ownership !== 'Personal' && !owner)) return null;
    const purchased = String(p.PURCHASED || '').trim(), sold = String(p.SOLD || '').trim();
    if (!isoDay_(purchased) || purchased > today) return null;
    if (sold && (!isoDay_(sold) || sold > today || sold < purchased)) return null;
    const use = REO_USES.includes(p.USE) ? p.USE : null;
    if (!use) return null;
    const investment = use === 'Investment' ? (REO_INVESTMENTS.includes(p.INVESTMENT) ? p.INVESTMENT : null) : '';
    if (investment === null) return null;
    out.push({ STREET: street, CITY: city, STATE: state, ZIP: zip, OWNERSHIP: ownership, OWNER: owner, PURCHASED: purchased, SOLD: sold, USE: use, INVESTMENT: investment });
  }
  return out.length ? JSON.stringify(out) : '';
}
// A client's real estate owned: the list ([] when they've never owned any), or null when they haven't answered (the old
// LAST OWNED HOME 'Never' counts as never)
function clientReo_(reoRaw, lastOwnedRaw) {
  const s = String(reoRaw || '').trim();
  if (s) { try { const list = JSON.parse(s); if (Array.isArray(list)) return list; } catch (e) { /* not answered */ } }
  return /^never$/i.test(String(lastOwnedRaw || '').trim()) ? [] : null;
}
// When they last owned a home, for first-time homebuyer programs: 'Never', or the year they last owned a primary
// residence (this year while they still own one). Only a primary residence counts (an investment or second home doesn't
// make someone not a first-time homebuyer). Unanswered: the old LAST OWNED HOME.
function clientLastOwned_(reoRaw, lastOwnedRaw) {
  const list = clientReo_(reoRaw, lastOwnedRaw);
  if (!list) return String(lastOwnedRaw === undefined || lastOwnedRaw === null ? '' : lastOwnedRaw).trim();
  const homes = list.filter(p => p && p.USE === 'Primary Residence');
  if (!homes.length) return 'Never';
  if (homes.some(p => !p.SOLD)) return phoenixToday_().slice(0, 4);
  return String(Math.max(...homes.map(p => Number(String(p.SOLD).slice(0, 4)) || 0)));
}

// One client detail of a groups, llcs, trusts or reo kind, checked: the value to save, or null when it isn't allowed.
//   groups: a list (or its JSON) of DPA_GROUPS names (none is fine), saved as JSON in DPA_GROUPS' order; NO_GROUPS
//     alone says none of them apply (it's dropped when any is ticked)
//   llcs / trusts: 'NONE' (they have none: saved as []), or a list (or its JSON) of { NAME, TITLE }, each with both
//     (up to MAX_LLCS), saved as JSON; an empty list is blank (not answered)
//   reo: see cleanReo_
function cleanClientDetail_(type, raw) {
  if (type === 'reo') return cleanReo_(raw);
  if (type === 'llcs' || type === 'trusts') {
    if (raw === 'NONE') return '[]';
    let list = raw;
    if (!Array.isArray(list)) {
      const s = String(raw === null || raw === undefined ? '' : raw).trim();
      try { list = s ? JSON.parse(s) : []; } catch (e) { return null; }
    }
    if (!Array.isArray(list) || list.length > MAX_LLCS) return null;
    const out = [];
    for (const l of list) {
      if (!l || typeof l !== 'object') return null;
      const name = cleanText_(l.NAME, 100);
      const title = cleanText_(l.TITLE, 100);
      if (!name || !title) return null;
      out.push({ NAME: name, TITLE: title });
    }
    return out.length ? JSON.stringify(out) : '';
  }
  if (type === 'groups') {
    let list = raw;
    if (!Array.isArray(list)) {
      const s = String(raw === null || raw === undefined ? '' : raw).trim();
      try { list = s ? JSON.parse(s) : []; } catch (e) { return null; }
    }
    if (!Array.isArray(list) || list.some(g => !DPA_GROUPS.includes(g) && g !== NO_GROUPS)) return null;
    const picked = DPA_GROUPS.filter(g => list.includes(g));
    return JSON.stringify(picked.length || !list.includes(NO_GROUPS) ? picked : [NO_GROUPS]);
  }
  return null;
}
// Saves a client's credit score (300-850, or blank to clear it) to their income document, adding one if they have none.
// Returns an error code, or '' when saved.
async function saveCreditScore_(id, raw) {
  const v = String(raw === null || raw === undefined ? '' : raw).trim();
  if (v !== '' && !(/^\d{3}$/.test(v) && +v >= 300 && +v <= 850)) return 'invalid_credit_score';
  const existing = await findIncome_(id);
  if (existing) await update('income', existing._id, { [CLIENT_CREDIT]: v === '' ? '' : +v });
  else if (v !== '') await add('income', { 'ACCOUNT ID': id, [CLIENT_CREDIT]: +v }, id);
  return '';
}
// Settings page: a client's own answers to MY_DETAIL_FIELDS and their credit score (only what's given is saved; see
// groupsSaved_). Returns their account and income again.
async function updateMyDetails_(id, found, given) {
  given = given || {};
  const next = {};
  for (const col of MY_DETAIL_FIELDS) {
    if (!(col in given)) continue;
    const f = CLIENT_FIELDS.find(x => x.col === col);
    if (f.type === 'bool') next[col] = given[col] === true || /^true$/i.test(String(given[col]));
    else {
      const v = cleanClientDetail_(f.type, given[col]);
      if (v === null) return { ok: false, error: 'invalid_value' };
      next[col] = v;
    }
  }
  groupsSaved_(next);
  if (('LLCS' in next || 'TRUSTS' in next) && !LLC_ROLES.some(role => hasRole_(found.row, role))) return { ok: false, error: 'not_allowed' };
  if ('REAL ESTATE OWNED' in next && !REO_ROLES.some(role => hasRole_(found.row, role))) return { ok: false, error: 'not_allowed' };
  if ('LLCS' in next) Object.assign(next, OLD_LLC_CLEARED);
  // (the real estate owned replaces the old when-did-you-last-own-a-home answer)
  if ('REAL ESTATE OWNED' in next) next['LAST OWNED HOME'] = '';
  if (CLIENT_CREDIT in given) {
    const err = await saveCreditScore_(id, given[CLIENT_CREDIT]);
    if (err) return { ok: false, error: err };
  }
  if (Object.keys(next).length) await update('accounts', found.docId, next);
  return { ok: true, id, row: (await findAccount_(id)).row, income: await findIncome_(id) };
}

// One account's editable details, by column name
function clientValues_(r) {
  const get = name => {
    const key = Object.keys(r).filter(k => k.trim().toUpperCase() === name)[0];
    return key === undefined ? '' : String(r[key]).trim();
  };
  const values = {};
  CLIENT_FIELDS.forEach(f => { values[f.col] = f.blankYes ? get(f.col).toUpperCase() !== 'FALSE' : f.type === 'bool' ? get(f.col).toUpperCase() === 'TRUE' : get(f.col); });
  // Before the LLCs list was first saved: the old Flipper LLC / Flipper Title, as one LLC
  if (!values['LLCS'] && get('FLIPPER LLC')) values['LLCS'] = JSON.stringify([{ NAME: get('FLIPPER LLC'), TITLE: get('FLIPPER TITLE') }]);
  // Before the groups were saved again: the old Veteran answer, as Veteran (With benefits)
  if (get('VETERAN').toUpperCase() === 'TRUE') values['PROFESSION GROUPS'] = JSON.stringify(clientGroups_(values['PROFESSION GROUPS'], 'TRUE'));
  // Before the real estate owned was answered: the old "never owned a home" answer, as never owned any
  if (!values['REAL ESTATE OWNED'] && clientReo_('', get('LAST OWNED HOME'))) values['REAL ESTATE OWNED'] = '[]';
  return values;
}
// ...plus their credit score, from their income document (blank without one)
function clientDetails_(r, income) {
  const values = clientValues_(r);
  const score = income ? String(income[CLIENT_CREDIT] === undefined || income[CLIENT_CREDIT] === null ? '' : income[CLIENT_CREDIT]).trim() : '';
  values[CLIENT_CREDIT] = score;
  return values;
}

async function adminClients_(account) {
  if (!isAdmin_(account)) return { ok: false, error: 'not_admin' };
  const incomes = {};
  (await rows('income')).forEach(r => {
    const rid = phoneToId_(r['ACCOUNT ID'] || r['ID'] || r._id);
    if (rid && !incomes[rid]) incomes[rid] = r;
  });
  const clients = (await rows('accounts'))
    .map(r => {
      const values = clientDetails_(r, incomes[phoneToId_(r['ACCOUNT ID'])]);
      // (their income document too, for Edit Clients' Income & Debt; null without one)
      return { id: phoneToId_(r['ACCOUNT ID']), name: [values['FIRST NAME'], values['LAST NAME']].filter(String).join(' '), values,
        income: incomes[phoneToId_(r['ACCOUNT ID'])] || null };
    })
    .filter(c => c.id)
    .sort((a, b) => (a.name || a.id).localeCompare(b.name || b.id));
  // (and what their preferences and the Default Values card choose from)
  return { ok: true, clients, setupLists: await setupLists_(), pageDefaults: await pageDefaultsRow_() };
}

// Saves the given fields for one account (only the CLIENT_FIELDS columns; anything else is ignored)
async function adminUpdateClient_(account, body) {
  if (!isAdmin_(account)) return { ok: false, error: 'not_admin' };
  const clientId = phoneToId_(body.clientId);
  const found = clientId && await findAccount_(clientId);
  if (!found) return { ok: false, error: 'not_found' };
  const given = body.values || {};
  const next = {};
  for (let i = 0; i < CLIENT_FIELDS.length; i++) {
    const f = CLIENT_FIELDS[i];
    if (!(f.col in given)) continue;
    const raw = given[f.col];
    if (f.type === 'bool') {
      next[f.col] = raw === true || String(raw).toUpperCase() === 'TRUE';
    } else if (f.type === 'email') {
      const email = String(raw || '').trim().toLowerCase().slice(0, 120);
      if (email && !/^[^\s@=+]+@[^\s@]+\.[a-z]{2,}$/i.test(email)) return { ok: false, error: 'invalid_email' };
      next[f.col] = email;
    } else if (f.type === 'groups') {
      const v = cleanClientDetail_(f.type, raw);
      if (v === null) return { ok: false, error: 'invalid_value' };
      next[f.col] = v;
    } else if (f.type === 'llcs' || f.type === 'trusts' || f.type === 'reo') {
      const v = cleanClientDetail_(f.type, raw);
      if (v === null) return { ok: false, error: 'invalid_' + f.type };
      next[f.col] = v;
      if (f.type === 'llcs') Object.assign(next, OLD_LLC_CLEARED);
      // (the real estate owned replaces the old when-did-you-last-own-a-home answer)
      if (f.type === 'reo') next['LAST OWNED HOME'] = '';
    } else if (f.type === 'preferences') {
      const checked = await checkPreferences_(f.role, found.row, raw);
      if (checked.errors) return { ok: false, error: 'invalid_preferences', errors: checked.errors };
      next[f.col] = JSON.stringify(checked.values);
    } else {
      const text = cleanText_(raw, 100);
      if (f.required && !text) return { ok: false, error: 'missing_' + f.col.toLowerCase().replace(/ /g, '_') };
      next[f.col] = text;
    }
  }
  // A role turned on needs its preferences
  for (const role of Object.keys(PREFERENCES)) {
    const column = PREFERENCE_COLUMN(role);
    if (next[role] === true && !hasRole_(found.row, role) && !(column in next) && !savedJson_(found.row[column])) return { ok: false, error: 'missing_preferences' };
  }
  groupsSaved_(next);
  // (their credit score is kept with their income)
  if (CLIENT_CREDIT in given) {
    const err = await saveCreditScore_(clientId, given[CLIENT_CREDIT]);
    if (err) return { ok: false, error: err };
  }
  if (Object.keys(next).length) await update('accounts', found.docId, next);
  const income = await findIncome_(clientId);
  return { ok: true, client: { id: clientId, values: clientDetails_((await findAccount_(clientId)).row, income), income } };
}

// Admins: saves a client's income and debt (body.clientId, body.income: the income form's values, checked like a
// client's own save, which adds their income document if they don't have one). Returns the client again.
async function adminUpdateIncome_(account, body) {
  if (!isAdmin_(account)) return { ok: false, error: 'not_admin' };
  const clientId = phoneToId_(body.clientId);
  const found = clientId && await findAccount_(clientId);
  if (!found) return { ok: false, error: 'not_found' };
  const error = await saveIncome_(clientId, body.income || {});
  if (error) return { ok: false, error };
  const income = await findIncome_(clientId);
  return { ok: true, client: { id: clientId, values: clientDetails_(found.row, income), income } };
}

// Admins: a new ACCOUNT LIST document from the Settings page's New Client form. Every shown answer is required except
// email; Lender Bank only when Lender is yes (LLCs are added afterwards, from Edit Clients).
// ADMIN and CUM are always FALSE.
async function adminCreateClient_(account, body) {
  if (!isAdmin_(account)) return { ok: false, error: 'not_admin' };
  const id = phoneToId_(body.phone);
  if (!/^\d{10}$/.test(id)) return { ok: false, error: 'invalid_phone' };
  const given = body.values || {};
  const values = {};
  for (let i = 0; i < CLIENT_FIELDS.length; i++) {
    const f = CLIENT_FIELDS[i];
    const raw = given[f.col];
    if (f.type === 'bool') {
      if (raw !== true && raw !== false && f.optional) { values[f.col] = Boolean(f.blankYes); continue; }
      if (raw !== true && raw !== false) return { ok: false, error: 'missing_' + f.col.toLowerCase().replace(/ /g, '_') };
      values[f.col] = raw;
    } else if (f.type === 'email') {
      const email = String(raw || '').trim().toLowerCase().slice(0, 120);
      if (email && !/^[^\s@=+]+@[^\s@]+\.[a-z]{2,}$/i.test(email)) return { ok: false, error: 'invalid_email' };
      values[f.col] = email;
    } else if (['groups', 'llcs', 'trusts', 'reo', 'preferences'].includes(f.type)) {
      // (not asked when a client is added)
      values[f.col] = f.type === 'groups' ? '[]' : '';
    } else {
      values[f.col] = cleanText_(raw, 100);
    }
  }
  // Text answers that are only asked sometimes
  const asked = { 'LENDER BANK': values['LENDER'] };
  // Last and preferred names can wait (the home page's quick add asks only for a first name)
  const textCols = ['FIRST NAME', 'LENDER BANK'];
  for (let j = 0; j < textCols.length; j++) {
    const c = textCols[j];
    if (c in asked && !asked[c]) { values[c] = ''; continue; }
    if (!values[c]) return { ok: false, error: 'missing_' + c.toLowerCase().replace(/ /g, '_') };
  }
  values['ACCOUNT ID'] = id;
  values['ADMIN'] = false;
  values['CUM'] = false;

  try {
    await add('accounts', values, id);
  } catch (err) {
    if (err.code === 6) return { ok: false, error: 'exists' }; // ALREADY_EXISTS
    throw err;
  }
  const saved = clientValues_((await findAccount_(id)).row);
  return { ok: true, client: { id, name: [saved['FIRST NAME'], saved['LAST NAME']].filter(String).join(' '), values: saved } };
}

// --- E-signatures (MarthSign at sign.andrewmarth.com) ---
// The API key is MARTHSIGN_API_TOKEN (from Secret Manager). Documents are sent with MarthSign's emails off: each signer
// gets a Signature task (see addTasks_) and signs inside the portal. Each signer of each document is one document in
// the signatures collection. Once everyone has signed, each signed PDF and the certificate are saved to the
// SIGNED_FOLDER_ID Drive folder and each PDF gets a document in the documents collection (its CATEGORY says which log).
// That happens the moment the last signer finishes: MarthSign's DOCUMENT_COMPLETED webhook calls this API.
const MARTHSIGN_URL = 'https://sign.andrewmarth.com';
const SIGNED_FOLDER_ID = '1KdVqHpueNlMt2lOjl-tNLc2UvpwOsctw';
const SIGNATURE_FIELD_TYPES = ['SIGNATURE', 'INITIALS', 'NAME', 'DATE', 'TEXT', 'CHECKBOX'];

// One call to MarthSign's API. body: an object (sent as JSON) or, with isForm, a { name: string | Blob | [Blob, ...] }
// form for uploads. asFile: return the response's bytes (downloads) instead of parsed JSON.
async function marthsign_(method, path, body, isForm, asFile) {
  const token = process.env.MARTHSIGN_API_TOKEN;
  if (!token) throw new Error('MARTHSIGN_API_TOKEN is not set');
  const options = { method: method.toUpperCase(), headers: { Authorization: token } };
  if (body !== undefined) {
    if (isForm) {
      const form = new FormData();
      Object.keys(body).forEach(name => {
        [].concat(body[name]).forEach(value => {
          if (typeof value === 'string') form.append(name, value);
          else form.append(name, value.blob, value.name);
        });
      });
      options.body = form;
    } else {
      options.headers['Content-Type'] = 'application/json';
      options.body = JSON.stringify(body);
    }
  }
  const res = await fetch(MARTHSIGN_URL + '/api/v2' + path, options);
  if (!res.ok) throw new Error('MarthSign ' + method + ' ' + path + ' failed (' + res.status + '): ' + (await res.text()).slice(0, 300));
  if (asFile) return Buffer.from(await res.arrayBuffer());
  const text = await res.text();
  return text ? JSON.parse(text) : {};
}

// The categories a document can be sent under. Property documents carry a property address; General ones don't.
const SIGNATURE_CATEGORIES = ['Property', 'General'];

// Every signer, as { COLUMN: text } with docId (column names upper-cased)
async function signatureRows_() {
  return (await rows('signatures')).map(r => {
    const out = { docId: r._id };
    Object.keys(r).forEach(k => { out[k.trim().toUpperCase()] = String(r[k]).trim(); });
    return out;
  });
}

// A field's settings in MarthSign, from the send page:
// - signatures, initials and checkboxes are required unless the sender made them optional (required: false)
// - a checkbox is one box, unchecked to start
// - a text field holds as many characters as its width fits (the send page works it out); the lines of one text
//   box (its + button) share a group and are numbered from 1, so the signer's text runs from line to line; a contract
//   template's line has its alignment (textAlign; the send page's: left, MarthSign's default)
function signatureFieldMeta_(type, f) {
  const required = f.required !== false;
  if (type === 'SIGNATURE') return { fieldMeta: { type: 'signature', required } };
  if (type === 'INITIALS') return { fieldMeta: { type: 'initials', required } };
  if (type === 'CHECKBOX') return { fieldMeta: { type: 'checkbox', required, values: [{ id: 1, checked: false, value: '' }], direction: 'vertical' } };
  if (type !== 'TEXT') return {};
  const meta = { type: 'text' };
  const chars = Math.round(Number(f.chars));
  if (chars >= 1 && chars <= 500) meta.characterLimit = chars;
  const group = String(f.lineGroup || '').replace(/[^A-Za-z0-9_-]/g, '').slice(0, 40);
  const index = Math.round(Number(f.lineIndex));
  if (group && index >= 1) Object.assign(meta, { lineGroup: group, lineIndex: index });
  if (['left', 'center', 'right'].includes(f.textAlign)) meta.textAlign = f.textAlign;
  return { fieldMeta: meta };
}

// Admins: send PDFs for signature, all in one envelope. body: { title, category, street, city, state, zip (Property only),
//   pdfs: [{ name, data (base64) }], signers: [{ accountId, fields: [{ type, doc, page, x, y, w, h }] }], contractId (an
//   uploaded Other document it's for: see contractForSend_) }
// doc is the field's PDF (its place in pdfs); positions are percentages of the page (x/y from the top-left corner).
const MAX_SIGNATURE_PDFS = 5;
async function adminSendForSignature_(account, body) {
  if (!isAdmin_(account)) return { ok: false, error: 'not_admin' };
  const title = cleanText_(body.title, 200);
  if (!title) return { ok: false, error: 'missing_title' };
  const category = SIGNATURE_CATEGORIES.filter(c => c === String(body.category || ''))[0];
  if (!category) return { ok: false, error: 'bad_category' };
  let address = { street: '', city: '', state: '', zip: '' };
  if (category === 'Property') {
    address = { street: cleanText_(body.street, 200), city: cleanText_(body.city, 100), state: cleanText_(body.state, 30), zip: cleanText_(body.zip, 10) };
    if (!address.street || !address.city || !address.state || !/^\d{5}$/.test(address.zip)) return { ok: false, error: 'bad_address' };
  }
  const pdfList = Array.isArray(body.pdfs) ? body.pdfs : [];
  if (!pdfList.length || pdfList.some(p => !p || !String(p.data || ''))) return { ok: false, error: 'missing_pdf' };
  if (pdfList.length > MAX_SIGNATURE_PDFS) return { ok: false, error: 'too_many_pdfs' };
  let totalBytes = 0;
  const files = pdfList.map((p, i) => {
    const bytes = Buffer.from(String(p.data), 'base64');
    totalBytes += bytes.length;
    const name = (cleanText_(p.name, 150) || title).replace(/[^\w .()&,-]+/g, '').trim() || 'Document ' + (i + 1);
    return { name: name + '.pdf', blob: new Blob([bytes], { type: 'application/pdf' }) };
  });
  if (totalBytes > 25 * 1024 * 1024) return { ok: false, error: 'pdf_too_large' };
  const signers = Array.isArray(body.signers) ? body.signers : [];
  if (!signers.length || signers.length > 10) return { ok: false, error: 'bad_signers' };
  // (opened from a page's uploaded Other document: it's tracked on that document)
  if (body.contractId) {
    const problem = await sendableContract_(account, String(body.contractId));
    if (problem) return { ok: false, error: problem };
  }

  const byId = {};
  (await rows('accounts')).forEach(r => { const aid = phoneToId_(r['ACCOUNT ID']); if (aid) byId[aid] = r; });
  const num = (v, min, max) => { const n = Number(v); return isFinite(n) ? Math.min(max, Math.max(min, n)) : null; };
  const recipients = [];
  const seen = {};
  for (let i = 0; i < signers.length; i++) {
    const accountId = phoneToId_(signers[i].accountId);
    const r = byId[accountId];
    if (!r || seen[accountId]) return { ok: false, error: 'bad_signers' };
    seen[accountId] = true;
    const name = fullName_(r) || accountId;
    // MarthSign knows each signer by their phone (it has no email at all)
    const phone = '+1' + accountId;
    const fields = (Array.isArray(signers[i].fields) ? signers[i].fields : []).map(f => {
      const type = String(f.type || '').toUpperCase();
      if (SIGNATURE_FIELD_TYPES.indexOf(type) < 0) return null;
      const doc = Math.round(Number(f.doc || 0));
      const page = Math.round(Number(f.page));
      const x = num(f.x, 0, 100), y = num(f.y, 0, 100), w = num(f.w, 1, 100), h = num(f.h, 1, 100);
      if (!(doc >= 0 && doc < files.length) || !(page >= 1) || x === null || y === null || w === null || h === null) return null;
      return envelopeField_({ ...f, type, doc, page, x, y, w, h });
    });
    if (!fields.length || fields.some(f => !f)) return { ok: false, error: 'bad_fields' };
    if (!fields.some(f => f.type === 'SIGNATURE' || f.type === 'INITIALS')) return { ok: false, error: 'needs_signature' };
    recipients.push({ accountId, name, phone, fields });
  }
  const envelopeId = await sendEnvelope_(account, { title, category, address, files, recipients });
  if (body.contractId) await update('generatedContracts', String(body.contractId), { 'ENVELOPE ID': envelopeId });
  return { ok: true, envelopeId };
}

// A signer's field as MarthSign takes it (f: { type, doc, page, x, y, w, h, ... } as the send page gives it, checked)
const envelopeField_ = f =>
  ({ type: f.type, identifier: f.doc, page: f.page, positionX: f.x, positionY: f.y, width: f.w, height: f.h, ...signatureFieldMeta_(f.type, f) });

// Sends one envelope (files: [{ name, blob }]; recipients: [{ accountId, name, phone, fields }] in MarthSign's form) with
// MarthSign's emails off, adds each signer's signatures entry and Signature task. → the envelope's ID
async function sendEnvelope_(account, { title, category, address, files, recipients }) {
  const meta = {
    distributionMethod: 'NONE',
    timezone: 'America/Phoenix',
    dateFormat: 'MM/dd/yyyy', // Date fields show just the date signed (MarthSign's default adds the time)
    typedSignatureEnabled: true, drawSignatureEnabled: true, uploadSignatureEnabled: false,
  };
  const created = await marthsign_('post', '/envelope/create', {
    payload: JSON.stringify({
      type: 'DOCUMENT',
      title,
      recipients: recipients.map(r => ({ name: r.name, phone: r.phone, role: 'SIGNER', fields: r.fields })),
      meta,
    }),
    files,
  }, true);
  const sent = await marthsign_('post', '/envelope/distribute', { envelopeId: created.id, meta: { distributionMethod: 'NONE' } });

  const sentBy = fullName_(account);
  const now = new Date();
  for (const r of recipients) {
    // (MarthSign keeps the phone in the column it calls "email")
    const rec = (sent.recipients || []).filter(x => String(x.email) === r.phone)[0] || {};
    await add('signatures', {
      'ENVELOPE ID': created.id, 'TITLE': title, 'SENT DATE': now, 'SENT BY': sentBy, 'ACCOUNT ID': r.accountId,
      'NAME': r.name, 'RECIPIENT ID': rec.id || '', 'RECIPIENT TOKEN': rec.token || '',
      'SIGNING STATUS': 'NOT_SIGNED', 'DOCUMENT STATUS': 'PENDING', 'CATEGORY': category,
      'STREET ADDRESS': address.street, 'CITY': address.city, 'STATE': address.state, 'ZIP': address.zip,
    });
  }
  await addTasks_(recipients.map(r => ({
    'ASSIGNED': r.accountId, 'SECTION': 'Signature', 'TYPE': 'Signature', 'TITLE': 'Signature Request',
    'DESCRIPTION': 'You have been requested to sign ' + title, 'LINK': SIGN_PAGE_URL + encodeURIComponent(created.id),
  })));
  return created.id;
}

const dayOf_ = d => new Date(d.getFullYear(), d.getMonth(), d.getDate());

// Brings one envelope's signers up to date with MarthSign (who has signed, and whether it's finished).
// skipFiling: leave a finished document for MarthSign's webhook to file (so the signing page isn't kept waiting).
async function refreshEnvelope_(data, envelopeId, skipFiling) {
  const env = await marthsign_('get', '/envelope/' + encodeURIComponent(envelopeId));
  const byToken = {};
  (env.recipients || []).forEach(r => { byToken[r.token] = r; });
  for (const r of data.filter(x => x['ENVELOPE ID'] === envelopeId)) {
    const rec = byToken[r['RECIPIENT TOKEN']];
    const changes = {};
    const set = (col, value, shown) => {
      if (String(r[col] || '') !== String(shown === undefined ? value : shown)) { changes[col] = value; r[col] = String(shown === undefined ? value : shown); }
    };
    if (rec) {
      set('SIGNING STATUS', rec.signingStatus || r['SIGNING STATUS']);
      if (rec.signedAt && !r['SIGNED DATE']) { const d = dayOf_(new Date(rec.signedAt)); set('SIGNED DATE', d, (d.getMonth() + 1) + '/' + d.getDate() + '/' + d.getFullYear()); }
    }
    set('DOCUMENT STATUS', env.status || r['DOCUMENT STATUS']);
    if (Object.keys(changes).length) await update('signatures', r.docId, changes);
  }
  // Signers who are done (or whose document is no longer waiting) lose their Signature task
  const done = data.filter(r => r['ENVELOPE ID'] === envelopeId && (r['SIGNING STATUS'] === 'SIGNED' || r['SIGNING STATUS'] === 'REJECTED'
    || (r['DOCUMENT STATUS'] !== 'PENDING' && r['DOCUMENT STATUS'] !== ''))).map(r => r['ACCOUNT ID']);
  if (done.length) await completeSignatureTasks_(envelopeId, done);
  const unlogged = data.some(r => r['ENVELOPE ID'] === envelopeId && !r['LOGGED']);
  if (env.status === 'COMPLETED' && unlogged && !skipFiling) await logSignedEnvelope_(env);
  return env;
}

// A finished document: its signed PDFs and certificate go to the Drive folder, and it gets a documents entry.
// Claimed first (a filingClaims document only one request can create): MarthSign gives up on a webhook call after
// ~12 seconds and retries while the first one is still filing.
async function logSignedEnvelope_(env) {
  const fresh = await signatureRows_();
  const signers = fresh.filter(r => r['ENVELOPE ID'] === env.id);
  if (!signers.length || signers.some(r => r['LOGGED'])) return;
  const claim = db.collection('filingClaims').doc(env.id);
  try {
    await claim.create({ at: Date.now() });
  } catch (err) {
    if (err.code === 6) return; // ALREADY_EXISTS: another request is filing it (or did)
    throw err;
  }
  try {
    await fileSignedEnvelope_(env, signers);
  } catch (err) {
    await claim.delete();
    throw err;
  }
}

// Saves each signed PDF and the certificate to Drive, adds a documents entry per PDF and marks the signers LOGGED
async function fileSignedEnvelope_(env, signers) {
  const first = signers[0];
  const title = first['TITLE'] || env.title || 'Document';
  const items = (env.envelopeItems || []).slice().sort((a, b) => a.order - b.order);
  // Named "[2026.11.23] Title": the day it was finished, in Arizona
  const prefix = '[' + new Date(env.completedAt || Date.now()).toLocaleDateString('en-CA', { timeZone: 'America/Phoenix' }).replace(/-/g, '.') + '] ';
  const docFiles = [];
  for (const item of items) {
    const pdf = await marthsign_('get', '/envelope/item/' + encodeURIComponent(item.id) + '/download?version=signed', undefined, false, true);
    const name = items.length > 1 ? title + ' - ' + String(item.title || '').replace(/\.pdf$/i, '') : title;
    docFiles.push(await createDriveFile(SIGNED_FOLDER_ID, prefix + name + '.pdf', 'application/pdf', pdf));
  }
  let certFile = null;
  try {
    const cert = await marthsign_('get', '/envelope/' + encodeURIComponent(env.id) + '/certificate/download', undefined, false, true);
    certFile = await createDriveFile(SIGNED_FOLDER_ID, prefix + title + ' - Signing Certificate.pdf', 'application/pdf', cert);
  } catch (err) { console.error(err); }
  // Where each signer signed from, in signer order (MarthSign's log has their phone in its "email")
  const ipByPhone = {};
  try {
    ((await marthsign_('get', '/envelope/' + encodeURIComponent(env.id) + '/audit-log?perPage=100')).data || []).forEach(e => {
      if (e.type === 'DOCUMENT_RECIPIENT_COMPLETED' && e.email && e.ipAddress) ipByPhone[String(e.email)] = e.ipAddress;
    });
  } catch (err) { console.error(err); }
  const download = file => 'https://drive.google.com/uc?export=download&id=' + file.id;
  const values = {
    'DATE SIGNED': dayOf_(env.completedAt ? new Date(env.completedAt) : new Date()), 'CATEGORY': first['CATEGORY'],
    'STREET ADDRESS': first['STREET ADDRESS'], 'CITY': first['CITY'], 'STATE': first['STATE'], 'ZIP': first['ZIP'],
    'EXECUTED': true,
    'IP ADDRESS': signers.map(r => ipByPhone['+1' + phoneToId_(r['ACCOUNT ID'])] || '').filter(String).join(', '),
    'MARTHSIGN FILE ID': env.id,
    'CERTIFICATE DRIVE FILE ID': certFile ? certFile.id : '', 'CERTIFICATE VIEW LINK': certFile ? certFile.url : '',
    'CERTIFICATE DOWNLOAD LINK': certFile ? download(certFile) : '',
  };
  signers.slice(0, 10).forEach((r, i) => { values['SIGNER ACCOUNT ID ' + (i + 1)] = r['ACCOUNT ID']; });
  // One entry per PDF; the envelope's PDFs share its certificate
  for (const docFile of docFiles) {
    await add('documents', Object.assign({}, values, {
      'DOCUMENT DRIVE FILE ID': docFile.id, 'DOCUMENT VIEW LINK': docFile.url, 'DOCUMENT DOWNLOAD LINK': download(docFile),
    }));
  }
  for (const r of signers) await update('signatures', r.docId, { 'LOGGED': docFiles.length ? docFiles[0].id : 'no files', 'LOGGED FILES': JSON.stringify(docFiles.map(f => f.id)) });
}

// MarthSign says a document is finished: bring every open document up to date, filing the finished ones
async function marthsignWebhook_(secret) {
  const expected = process.env.MARTHSIGN_WEBHOOK_SECRET;
  if (!expected || secret !== expected) return { ok: false, error: 'unauthorized' };
  await checkSignatures();
  return { ok: true };
}

// Brings unfinished documents up to date, filing any that have just been completed
export async function checkSignatures() {
  const data = await signatureRows_();
  const open = {};
  data.forEach(r => {
    if (r['DOCUMENT STATUS'] === 'PENDING' || r['DOCUMENT STATUS'] === '' || (r['DOCUMENT STATUS'] === 'COMPLETED' && !r['LOGGED'])) open[r['ENVELOPE ID']] = true;
  });
  for (const envelopeId of Object.keys(open)) {
    try { await refreshEnvelope_(data, envelopeId); } catch (err) { console.error(err); }
  }
}

// The signing session for one of the signed-in client's own documents
async function signingTask_(id, body) {
  const envelopeId = String(body.envelopeId || '');
  const data = await signatureRows_();
  const r = data.filter(x => x['ENVELOPE ID'] === envelopeId && phoneToId_(x['ACCOUNT ID']) === id)[0];
  if (!r) return { ok: false, error: 'not_found' };
  try { await refreshEnvelope_(data, envelopeId, true); } catch (err) { console.error(err); }
  return {
    ok: true,
    title: r['TITLE'],
    token: r['RECIPIENT TOKEN'],
    signingStatus: r['SIGNING STATUS'],
    documentStatus: r['DOCUMENT STATUS'],
    signUrl: MARTHSIGN_URL + '/embed/sign/' + encodeURIComponent(r['RECIPIENT TOKEN']),
  };
}

// The signing page, the moment a signer finishes: if that was the last signature, the document is filed right away
// (signed PDFs and certificate to Drive, plus its documents entry). MarthSign can take a few seconds after the last
// signature to finish the document, so while every signer is done but it isn't COMPLETED yet, this waits (~25s at most).
// Signing only happens in the portal, so this files every document as soon as it's finished.
async function fileSigned_(id, body) {
  const envelopeId = String(body.envelopeId || '');
  const mine = (await signatureRows_()).some(r => r['ENVELOPE ID'] === envelopeId && phoneToId_(r['ACCOUNT ID']) === id);
  if (!mine) return { ok: false, error: 'not_found' };
  for (let attempt = 0; attempt < 10; attempt++) {
    const env = await refreshEnvelope_(await signatureRows_(), envelopeId);
    if (env.status === 'COMPLETED') return { ok: true, filed: true };
    if (env.status !== 'PENDING') return { ok: true, filed: false };
    // Someone still has to sign: their signature will file it instead
    if ((env.recipients || []).some(r => r.role === 'SIGNER' && r.signingStatus !== 'SIGNED' && r.signingStatus !== 'REJECTED')) {
      return { ok: true, filed: false, waiting: true };
    }
    await new Promise(r => setTimeout(r, 2500));
  }
  return { ok: true, filed: false };
}

// MarthSign's server-only calls (the patch's /api/marthsign): they carry MARTHSIGN_ADMIN_KEY, which only this API has.
// → { status, body }
async function marthsignServer_(path, body) {
  const key = process.env.MARTHSIGN_ADMIN_KEY;
  if (!key) throw new Error('MARTHSIGN_ADMIN_KEY is not set');
  const res = await fetch(MARTHSIGN_URL + '/api/marthsign' + path, {
    method: 'POST', headers: { 'Content-Type': 'application/json', 'x-marthsign-key': key }, body: JSON.stringify(body),
  });
  const text = await res.text();
  let out = null;
  try { out = text ? JSON.parse(text) : {}; } catch (err) { out = null; }
  if (!out || (!res.ok && !out.error)) throw new Error('MarthSign ' + path + ' failed (' + res.status + '): ' + text.slice(0, 300));
  return { status: res.status, body: out };
}

// The device a request came from, as MarthSign records it: its IP address (when it is one) and its browser
const deviceOf_ = meta => ({
  ...(isIP(String(meta.ip || '')) ? { ipAddress: String(meta.ip) } : {}),
  ...(meta.userAgent ? { userAgent: String(meta.userAgent).slice(0, 1000) } : {}),
});

// Whether a sign-in token comes from a code entered in the last 5 minutes (the phone check before signing, and the
// MarthSign Admin page's): its auth_time. Only for the token handle() has already verified.
const FRESH_SIGN_IN_SECONDS = 5 * 60;
function freshSignIn_(idToken) {
  try {
    const claims = JSON.parse(Buffer.from(String(idToken).split('.')[1], 'base64url').toString('utf8'));
    return Date.now() / 1000 - Number(claims.auth_time) <= FRESH_SIGN_IN_SECONDS;
  } catch (err) {
    return false;
  }
}

// The signed-in client's own signer entry for a document
async function mySigner_(id, envelopeId) {
  return (await signatureRows_()).filter(x => x['ENVELOPE ID'] === String(envelopeId || '') && phoneToId_(x['ACCOUNT ID']) === id)[0] || null;
}

// Signing page: the signer just passed the phone check. MarthSign records it (time, their phone and name, this device's
// IP and browser) and answers with the signing pass its signing screen opens with. Only while it's waiting for them.
async function signingVerified_(id, body, meta) {
  if (!freshSignIn_(body.idToken)) return { ok: false, error: 'stale_sign_in' };
  const r = await mySigner_(id, body.envelopeId);
  if (!r) return { ok: false, error: 'not_found' };
  const { status, body: out } = await marthsignServer_('/verified', { recipientToken: r['RECIPIENT TOKEN'], ...deviceOf_(meta) });
  if (status !== 200 || !out.pass) return { ok: false, error: 'not_waiting' };
  return { ok: true, pass: out.pass };
}

// Signing page: the signer agreed to the electronic signature consent (under the pass from their phone check)
async function signingConsent_(id, body, meta) {
  const r = await mySigner_(id, body.envelopeId);
  if (!r) return { ok: false, error: 'not_found' };
  const { status, body: out } = await marthsignServer_('/consented', {
    recipientToken: r['RECIPIENT TOKEN'], pass: String(body.pass || '').slice(0, 500), ...deviceOf_(meta),
  });
  if (status === 403) return { ok: false, error: 'pass_ended', message: out.error };
  if (status !== 200) return { ok: false, error: 'not_waiting' };
  return { ok: true };
}

// MarthSign Admin page: once its phone check passes, a pass kept only by that open page (12 hours), which every one of its
// calls needs. Signed with the MarthSign key, so only this API can make one.
const ADMIN_PASS_HOURS = 12;
const adminPassSignature_ = (id, issuedAt) =>
  createHmac('sha256', process.env.MARTHSIGN_ADMIN_KEY || '').update('marthsign-admin.' + id + '.' + issuedAt).digest('base64url');
async function marthsignAdminPass_(id, account, body) {
  if (!isAdmin_(account)) return { ok: false, error: 'not_admin' };
  if (!process.env.MARTHSIGN_ADMIN_KEY) throw new Error('MARTHSIGN_ADMIN_KEY is not set');
  if (!freshSignIn_(body.idToken)) return { ok: false, error: 'stale_sign_in' };
  const issuedAt = Date.now();
  return { ok: true, adminPass: id + '.' + issuedAt + '.' + adminPassSignature_(id, issuedAt) };
}
function adminPassOk_(id, pass) {
  const [passId, issuedAt, signature] = String(pass || '').split('.');
  if (passId !== id || !signature || !process.env.MARTHSIGN_ADMIN_KEY || !(Date.now() - Number(issuedAt) <= ADMIN_PASS_HOURS * 3600e3)) return false;
  const expected = Buffer.from(adminPassSignature_(id, issuedAt));
  const given = Buffer.from(signature);
  return given.length === expected.length && timingSafeEqual(given, expected);
}

// MarthSign Admin page: one of MarthSign's admin calls (MarthSign keeps the list of what may be called)
async function marthsignAdmin_(id, account, body) {
  if (!isAdmin_(account)) return { ok: false, error: 'not_admin' };
  if (!adminPassOk_(id, body.adminPass)) return { ok: false, error: 'admin_pass' };
  const { status, body: out } = await marthsignServer_('/admin', { call: String(body.call || '').slice(0, 100), input: body.input });
  if (status !== 200) return { ok: false, error: 'marthsign', message: String(out.error || 'MarthSign answered ' + status) };
  // No email address leaves for the browser (MarthSign's own users and owners still have them; signers' are phones)
  return { ok: true, result: JSON.parse(JSON.stringify(out.result ?? null).replace(EMAIL_IN_JSON, '')) };
}
// An email address inside a JSON string (it can't run past a quote or a backslash, so the JSON stays whole)
const EMAIL_IN_JSON = /[^\s"\\@,;:<>()[\]]+@[^\s"\\@,;:<>()[\]]+\.[a-z]{2,}/gi;

// --- Contract templates (contract-templates.html) and generated contracts (pages.html's Offer Settings card), admins ---
// A template is a contract PDF and its boxes (lib/contracts.js). contractTemplates documents: NAME, FILE ID (the PDF, unlocked,
// in the CONTRACT_TEMPLATES_FOLDER_ID Drive folder), PAGE WIDTHS (JSON: each page's width in points), a box set (JSON) per
// box set (lib/contracts.js BOX_SIDES: BOXES for Buyer pages and a Flip's purchase, SELLER BOXES for Seller Nets and a Flip's
// sale, SELLER RECEIVED BOXES and BUYER RECEIVED BOXES for documents uploaded on those, with SELLER / BUYER RECEIVED
// VERSIONS (JSON, when one has 2 or more Versions: each one's name, and boxes after the first; Sign asks which); FLIP PURCHASE BOXES and FLIP SALE
// BOXES are no longer used), LAYOUTS (JSON list of BOX_SIDES: the sets it has, the pages it's offered on; blank: the sets
// with boxes), UPDATED (when its
// boxes were last saved, in ms), PURCHASE CONTRACT and LISTING AGREEMENT (each TRUE on one template at most: what Generate
// makes on a purchase side and on a listing side, with the templates that side's boxes bring in) and ADDENDUM (TRUE: it can
// be used more than once in a transaction, and its boxes can paste its Addendum Number: a Numbered Addendum). At most one
// of the three on a template. CONTRACT TYPE: General Addendum, SPDS Package, Disclosures or Other (blank with any of the three, or none:
// Uncategorized), the templates page's Type for the rest.
// generatedContracts documents (a version's Documents), one per contract made or document uploaded: SIDE (blank: buyer; a
// Flip's flipPurchase / flipSale, a Seller Net's seller: the listing's, shared by every version of the home; sellerOffer /
// flipSaleOffer: a version's Offer Received), PAGE ID, TEMPLATE ID (an uploaded Other document: blank),
// TEMPLATE NAME (an Other document's: the name typed), FILE ID (the PDF made or uploaded, in SIGNED_FOLDER_ID), CREATED,
// ADDENDUM NUMBER (an Addendum template's), TERMS (JSON: the Additional Terms it pastes; once it's Executed they're not
// pasted again on that version's side), CHANGES (JSON { values, answers, needs }: the new values its change terms carry, a
// General Addendum's with needs, the General Addenda each waits for; once it's Executed they're what that side's contracts say) and, once it's sent for signature, ENVELOPE ID; EXECUTED FILE ID (the
// executed copy uploaded, once the other side signed ours).
// A made one: TEMPLATE UPDATED (the template's UPDATED it was made from), SNAPSHOT (JSON: what it was made from that the
// template uses: lib/contracts.js usedSnapshot, and day: the day it was made). A contract it brought in has PART OF (its
// generatedContracts ID) and PART ORDER (1, 2, ...: its place in the set and the envelope); it's signed, voided and
// deleted with it.
// An uploaded one: SOURCE uploaded, UPLOAD STATUS (Unsigned, Other Signed: only the other side, or Executed), PAGE WIDTHS,
// and a template type's SNAPSHOT once it's Executed (what the admin said it says when uploading it, or the page's when
// we signed it).
// settings/changeTerms: BUYER and SELLER (JSON { key: words }: lib/contracts.js changeKeys), Andrew's change terms.
// Its status (contractStatus_) comes from those and its envelope's signatures entries; once signed, their LOGGED is the
// signed PDF's Drive file (LOGGED FILES: JSON, every file's, in the envelope's order).
const CONTRACT_TEMPLATES_FOLDER_ID = '1DfQLHEqmxnnEN730vQop6l9HSYl_5NzW';
const CONTRACT_TEMPLATE_MAX_BYTES = 20 * 1024 * 1024; // (as base64 in the request, 20 MB stays under Cloud Run's 32 MB limit)
const parseJson_ = (s, fallback) => { try { return JSON.parse(String(s || '')) ?? fallback; } catch (e) { return fallback; } };

// MarthSign fills a PDF in, in the signing page's style (the patch's /api/marthsign/stamp; no fills: just unlocks it).
// → the PDF's bytes, or null when it isn't a PDF MarthSign can open
async function marthsignStamp_(pdf, fills) {
  const key = process.env.MARTHSIGN_ADMIN_KEY;
  if (!key) throw new Error('MARTHSIGN_ADMIN_KEY is not set');
  const res = await fetch(MARTHSIGN_URL + '/api/marthsign/stamp', {
    method: 'POST', headers: { 'Content-Type': 'application/json', 'x-marthsign-key': key },
    body: JSON.stringify({ pdf: pdf.toString('base64'), fills }),
  });
  if (res.ok) return Buffer.from(await res.arrayBuffer());
  const text = await res.text();
  if (res.status === 400 && text.includes('bad_pdf')) return null;
  throw new Error('MarthSign /stamp failed (' + res.status + '): ' + text.slice(0, 300));
}

const MAX_VERSIONS_ = 10;
const isMain_ = (r, side) => /^true$/i.test(String(r[SIDES[side].main] || ''));
const boxesOf_ = (r, side) => parseJson_(r[SIDES[side].column], []);
const isAddendum_ = r => /^true$/i.test(String(r['ADDENDUM'] || ''));
// (a template's Type: the three switches, or CONTRACT TYPE's)
const OTHER_TYPES_ = { general: 'General Addendum', hoa: 'HOA Addendum', spds: 'SPDS Package', disclosures: 'Disclosures', other: 'Other' };
const TEMPLATE_TYPES_ = ['purchase', 'listing', 'numbered'].concat(Object.keys(OTHER_TYPES_));
const typeOf_ = r => (isMain_(r, 'buyer') ? 'purchase' : isMain_(r, 'seller') ? 'listing' : isAddendum_(r) ? 'numbered'
  : Object.keys(OTHER_TYPES_).find(k => OTHER_TYPES_[k] === r['CONTRACT TYPE']) || '');
// A set's Versions → [{ name, boxes }]: one, unnamed, unless a Received set has 2 or more (its VERSIONS column: [{ name },
// { name, boxes }, …]; the first one's boxes stay in the set's column)
function versionsOf_(r, side) {
  const first = boxesOf_(r, side), list = SIDES[side].versions ? parseJson_(r[SIDES[side].versions], []) : [];
  return Array.isArray(list) && list.length > 1 ? list.map((v, i) => ({ name: String(v.name || ''), boxes: i ? v.boxes || [] : first })) : [{ name: '', boxes: first }];
}
const versionsColumn_ = list => (list.length > 1 ? JSON.stringify(list.map((v, i) => (i ? { name: v.name, boxes: v.boxes } : { name: v.name }))) : '');
// (every Version's boxes together: what the set uses)
const allBoxesOf_ = (r, side) => versionsOf_(r, side).flatMap(v => v.boxes);
// (its Layouts: the box sets it has; one with boxes stays)
const layoutsOf_ = r => { const l = parseJson_(r['LAYOUTS'], null); return Array.isArray(l) ? BOX_SIDES.filter(k => l.includes(k)) : BOX_SIDES.filter(k => allBoxesOf_(r, k).length); };
// (a document uploaded on a page side: its Received set's boxes, every Version's)
const receivedBoxes_ = (r, side) => allBoxesOf_(r, SIDES[side].received);
// (a Received set's Version names, when it has 2 or more: Sign asks which)
const versionNames_ = r => Object.fromEntries(BOX_SIDES.filter(k => SIDES[k].versions).map(k => [k, versionsOf_(r, k).map(v => v.name)]).filter(([, n]) => n.length > 1));
const templateOut_ = r => ({ id: r._id, name: r['NAME'], pages: parseJson_(r['PAGE WIDTHS'], []).length, updated: Number(r['UPDATED']) || 0,
  purchase: isMain_(r, 'buyer'), listing: isMain_(r, 'seller'), addendum: isAddendum_(r), type: typeOf_(r), layouts: layoutsOf_(r), versions: versionNames_(r) });
async function templateList_() {
  return (await rows('contractTemplates')).map(templateOut_).sort((a, b) => a.name.localeCompare(b.name));
}

// The templates, and what a box can paste and check (for the templates page's menus)
async function contractTemplates_(account) {
  if (!isAdmin_(account)) return { ok: false, error: 'not_admin' };
  return {
    ok: true, templates: await templateList_(),
    values: Object.entries(FILL_VALUES).map(([key, kind]) => ({ key, kind, label: labelOf(key) })),
    conditions: Object.entries(CONDITIONS).map(([key, options]) => ({ key, label: labelOf(key), options })),
    // (each side's set: what its boxes can paste, check and who signs)
    sides: Object.fromEntries(BOX_SIDES.map(k => [k, { label: SIDES[k].label, values: SIDES[k].values, conditions: SIDES[k].conditions, signers: SIDES[k].signers }])),
    // (for the pages' Packages: each side's templates' boxes' values, conditions and Dependent On, and the template values
    // each Package setting supplies)
    links: Object.fromEntries(await Promise.all(Object.keys(SIDES).map(async side => [side, Object.fromEntries((await rows('contractTemplates')).map(r => [r._id,
      linksOf(allBoxesOf_(r, side))]))]))),
    offerSettings: OFFER_SETTINGS, listingSettings: LISTING_SETTINGS, hoaAddendum: await hoaAddendumId_(),
  };
}

// The HOA Addendum: the template whose Type is HOA Addendum (one at most), whose copy from the seller Purchase Settings
// uploads (Received HOA Addendum) and Generate uses in place of the blank one ('': none)
const hoaAddendumId_ = async () => ((await rows('contractTemplates')).find(r => r['CONTRACT TYPE'] === OTHER_TYPES_.hoa) || {})._id || '';
// The seller's HOA Addendum (HOA RECEIVED) isn't kept once a version's HOA or Received HOA Addendum isn't Yes: one not sent
// is deleted (its PDF to the Drive trash); one sent stays, as an ordinary document
async function dropHoaReceived_(r) {
  if (r['ENVELOPE ID']) { await update('generatedContracts', r._id, { 'HOA RECEIVED': '' }); return; }
  try { await updateDriveFile(r['FILE ID'], { trashed: true }); } catch (err) { console.error(err); }
  await remove('generatedContracts', r._id);
}
async function hoaReceivedCleanup_(pageIds) {
  const pages = (await rows('pages')).filter(p => pageIds.includes(String(p['PAGE ID'])));
  const keep = id => { const p = pages.find(x => String(x['PAGE ID']) === id); return !!p && String(p['HAS HOA'] || '') === 'Yes' && String(p['RECEIVED HOA ADDENDUM'] || '') === 'Yes'; };
  for (const r of (await rows('generatedContracts')).filter(r => r['HOA RECEIVED'] === 'TRUE' && pageIds.includes(String(r['PAGE ID'])) && !keep(String(r['PAGE ID'])))) await dropHoaReceived_(r);
}
const HOA_SIDES_ = ['buyer', 'flipPurchase'];

// One template with each side's boxes (sets), its page widths and PDF (base64)
async function contractTemplate_(account, body) {
  if (!isAdmin_(account)) return { ok: false, error: 'not_admin' };
  const r = await getRow('contractTemplates', String(body.id || ''));
  if (!r) return { ok: false, error: 'not_found' };
  return {
    ok: true, template: { ...templateOut_(r), sets: Object.fromEntries(BOX_SIDES.map(side => [side, boxesOf_(r, side)])),
      setVersions: Object.fromEntries(BOX_SIDES.filter(k => SIDES[k].versions).map(k => [k, versionsOf_(r, k)])), pageWidths: parseJson_(r['PAGE WIDTHS'], []) },
    pdf: (await driveFileBytes(r['FILE ID'])).toString('base64'),
  };
}

// Add Contract. body: { name, pdf (base64), pageWidths (each page's width in points, from the browser's PDF reader) }
async function uploadContractTemplate_(account, body) {
  if (!isAdmin_(account)) return { ok: false, error: 'not_admin' };
  if (!CONTRACT_TEMPLATES_FOLDER_ID) throw new Error('CONTRACT_TEMPLATES_FOLDER_ID is not set');
  const name = cleanText_(body.name, 100);
  if (!name) return { ok: false, error: 'missing_name' };
  const widths = Array.isArray(body.pageWidths) ? body.pageWidths.map(Number) : [];
  if (!widths.length || widths.length > 200 || widths.some(w => !(w >= 50 && w <= 5000))) return { ok: false, error: 'bad_pdf' };
  const bytes = Buffer.from(String(body.pdf || ''), 'base64');
  if (!bytes.length) return { ok: false, error: 'bad_pdf' };
  if (bytes.length > CONTRACT_TEMPLATE_MAX_BYTES) return { ok: false, error: 'pdf_too_large' };
  const unlocked = await marthsignStamp_(bytes, []);
  if (!unlocked) return { ok: false, error: 'bad_pdf' };
  const file = await createDriveFile(CONTRACT_TEMPLATES_FOLDER_ID, name.replace(/[\\/]+/g, '-') + '.pdf', 'application/pdf', unlocked);
  const { id } = await add('contractTemplates', { 'NAME': name, 'FILE ID': file.id, 'PAGE WIDTHS': JSON.stringify(widths.map(w => Math.round(w * 100) / 100)), 'BOXES': '[]', 'UPDATED': Date.now() });
  return { ok: true, id, templates: await templateList_() };
}

// Save Template (body.boxes: the set for body.side, Buyer when not given), renaming (body.name) and the Purchase Contract,
// Listing Agreement and Addendum switches (body.purchase / body.listing / body.addendum: true / false; Purchase Contract
// and Listing Agreement on turn it off on every other template; any one on turns the other two off on this one) or its Type
// (body.type: TEMPLATE_TYPES_, the switches' and CONTRACT TYPE's together); any of them
async function saveContractTemplate_(account, body) {
  if (!isAdmin_(account)) return { ok: false, error: 'not_admin' };
  const r = await getRow('contractTemplates', String(body.id || ''));
  if (!r) return { ok: false, error: 'not_found' };
  const changes = {};
  if (body.type !== undefined) {
    if (!TEMPLATE_TYPES_.includes(body.type)) return { ok: false, error: 'bad_type' };
    body = { ...body, purchase: body.type === 'purchase', listing: body.type === 'listing', addendum: body.type === 'numbered' };
    changes['CONTRACT TYPE'] = OTHER_TYPES_[body.type] || '';
  }
  // (HOA Addendum: one template at most; the one before goes back to General Addendum)
  if (body.type === 'hoa') for (const x of (await rows('contractTemplates')).filter(x => x._id !== r._id && x['CONTRACT TYPE'] === OTHER_TYPES_.hoa)) await update('contractTemplates', x._id, { 'CONTRACT TYPE': OTHER_TYPES_.general });
  // (a switch turned on: no longer one of the other types)
  if (body.purchase === true || body.listing === true || body.addendum === true) changes['CONTRACT TYPE'] = '';
  if (body.name !== undefined) {
    changes['NAME'] = cleanText_(body.name, 100);
    if (!changes['NAME']) return { ok: false, error: 'missing_name' };
  }
  const all = await rows('contractTemplates');
  // Layouts (body.layouts: BOX_SIDES keys): one with boxes can't come off
  let layouts = layoutsOf_(r);
  if (body.layouts !== undefined) {
    if (!Array.isArray(body.layouts) || body.layouts.some(k => !BOX_SIDES.includes(k)) || new Set(body.layouts).size !== body.layouts.length) return { ok: false, error: 'bad_layouts' };
    if (layouts.some(k => !body.layouts.includes(k) && allBoxesOf_(r, k).length)) return { ok: false, error: 'layout_has_boxes' };
    layouts = BOX_SIDES.filter(k => body.layouts.includes(k));
    changes['LAYOUTS'] = JSON.stringify(layouts);
  }
  if (body.boxes !== undefined) {
    const side = body.side === undefined ? 'buyer' : body.side;
    if (!BOX_SIDES.includes(side)) return { ok: false, error: 'bad_boxes' };
    if (!layouts.includes(side) && (!Array.isArray(body.boxes) || body.boxes.length)) return { ok: false, error: 'layout_off' };
    const boxes = cleanBoxes(body.boxes, parseJson_(r['PAGE WIDTHS'], []).length, all.map(x => x._id).filter(x => x !== r._id), SIDES[side], isAddendum_(r));
    if (!boxes) return { ok: false, error: 'bad_boxes' };
    // (body.version: which of the set's Versions, from 0)
    const list = versionsOf_(r, side), at = body.version === undefined ? 0 : body.version;
    if (!Number.isInteger(at) || !list[at]) return { ok: false, error: 'bad_version' };
    list[at].boxes = boxes;
    Object.assign(changes, { [SIDES[side].column]: JSON.stringify(list[0].boxes), 'UPDATED': Date.now() }, at ? { [SIDES[side].versions]: versionsColumn_(list) } : {});
  }
  // A Received set's Versions (body.versionEdit: { side, and add: name (with first: the existing one's name, when it's the
  // only one; the new one starts as a copy of the first), or rename: index and name, or remove: index }). Names: 1-60
  // characters, each its own; one left goes back to unnamed
  let edited = null;
  if (body.versionEdit !== undefined) {
    const e = body.versionEdit || {}, side = e.side;
    if (body.boxes !== undefined || !SIDES[side] || !SIDES[side].versions || !layouts.includes(side)) return { ok: false, error: 'bad_version' };
    const list = versionsOf_(r, side), named = x => cleanText_(x, 60);
    if (e.add !== undefined) {
      if (list.length >= MAX_VERSIONS_) return { ok: false, error: 'too_many_versions' };
      if (list.length === 1) list[0].name = named(e.first);
      list.push({ name: named(e.add), boxes: list[0].boxes });
    } else if (e.rename !== undefined && Number.isInteger(e.rename) && list[e.rename] && list.length > 1) list[e.rename].name = named(e.name);
    else if (e.remove !== undefined && Number.isInteger(e.remove) && list[e.remove] && list.length > 1) list.splice(e.remove, 1);
    else return { ok: false, error: 'bad_version' };
    if (list.length > 1 && (list.some(v => !v.name) || new Set(list.map(v => v.name.toLowerCase())).size !== list.length)) return { ok: false, error: 'bad_version_name' };
    Object.assign(changes, { [SIDES[side].column]: JSON.stringify(list[0].boxes), [SIDES[side].versions]: versionsColumn_(list), 'UPDATED': Date.now() });
    edited = list.length > 1 ? list : [{ name: '', boxes: list[0].boxes }];
  }
  // (a box pasting the Addendum Number needs the template to stay an Addendum)
  if (isAddendum_(r) && (body.addendum === false || body.purchase === true || body.listing === true)
    && BOX_SIDES.some(side => headsOf(allBoxesOf_(r, side)).some(b => b.value === 'ADDENDUM NUMBER'))) return { ok: false, error: 'addendum_in_use' };
  // (Purchase Contract and Listing Agreement: one template each; Addendum: any number. One switch on turns this
  // template's other two off.)
  const flags = { purchase: SIDES.buyer.main, listing: SIDES.seller.main, addendum: 'ADDENDUM' };
  for (const [flag, column] of Object.entries(flags)) {
    if (body[flag] === undefined) continue;
    changes[column] = body[flag] === true;
    if (body[flag] !== true) continue;
    Object.entries(flags).forEach(([f, c]) => { if (f !== flag) changes[c] = false; });
    if (flag !== 'addendum') for (const x of all.filter(x => x._id !== r._id && /^true$/i.test(String(x[column] || '')))) await update('contractTemplates', x._id, { [column]: false });
  }

  if (Object.keys(changes).length) await update('contractTemplates', r._id, changes);
  // (a Versions edit: the set's Versions now)
  return { ok: true, templates: await templateList_(), ...(edited ? { versions: edited } : {}) };
}

// Deletes a template (its PDF goes to the Drive trash). Contracts already made from it stay. Not while another template's
// box brings it in (Dependent On): error in_use, with those templates' names.
async function deleteContractTemplate_(account, body) {
  if (!isAdmin_(account)) return { ok: false, error: 'not_admin' };
  const r = await getRow('contractTemplates', String(body.id || ''));
  if (!r) return { ok: false, error: 'not_found' };
  const users = (await rows('contractTemplates')).filter(x => x._id !== r._id && BOX_SIDES.some(side => headsOf(allBoxesOf_(x, side)).some(b => (b.deps || []).includes(r._id))));
  if (users.length) return { ok: false, error: 'in_use', names: users.map(x => x['NAME']) };
  await updateDriveFile(r['FILE ID'], { trashed: true });
  await remove('contractTemplates', r._id);
  return { ok: true, templates: await templateList_() };
}

// Whose signatures the version's envelopes get: the Buyer's on a purchase side, the Seller's on a listing side
const OUR_SIDE_ = { buyer: 'Buyer', flipPurchase: 'Buyer', seller: 'Seller', flipSale: 'Seller', sellerOffer: 'Seller', flipSaleOffer: 'Seller' };
// A document's envelope: '' (not sent), waiting, declined (a signer declined) or signed (everyone in it signed)
function envelopeOf_(rec, sigRows) {
  if (!rec['ENVELOPE ID']) return '';
  const status = (sigRows.find(r => r['ENVELOPE ID'] === rec['ENVELOPE ID']) || {})['DOCUMENT STATUS'];
  return status === 'COMPLETED' ? 'signed' : status === 'REJECTED' ? 'declined' : 'waiting';
}
// A document's status: Unsigned (until our side has all signed, so while it's out or declined too), Only Buyer Signed or
// Only Seller Signed, or Executed (an executed copy uploaded, or uploaded as one, or the other side's signed copy signed
// by ours). An uploaded one starts at its UPLOAD STATUS.
function contractStatus_(rec, sigRows) {
  const ours = OUR_SIDE_[sideOf_(rec)], theirs = ours === 'Buyer' ? 'Seller' : 'Buyer';
  const env = envelopeOf_(rec, sigRows), up = rec['UPLOAD STATUS'] || '';
  if (rec['EXECUTED FILE ID'] || up === 'Executed' || (env === 'signed' && up === 'Other Signed')) return 'Executed';
  if (env === 'signed') return 'Only ' + ours + ' Signed';
  return up === 'Other Signed' ? 'Only ' + theirs + ' Signed' : 'Unsigned';
}

// A document's date: its latest step's day (Phoenix, YYYY-MM-DD) and what it was (dated). Generated or Uploaded: the day it
// was made; Signed (one side): the day that side's last signer signed, or the day an upload says it was signed (DATE SIGNED);
// Executed: the day the executed copy was uploaded (EXECUTED AT), ours signed the other side's copy, or the upload says
const phoenixDay_ = ms => (ms ? new Date(ms).toLocaleDateString('en-CA', { timeZone: 'America/Phoenix' }) : '');
function contractDate_(rec, sigRows) {
  const status = contractStatus_(rec, sigRows), made = phoenixDay_(createdMs_(rec));
  // (days are read back as M/D/YYYY; a signer's SIGNED DATE is the day itself)
  const signed = envelopeOf_(rec, sigRows) === 'signed'
    ? sigRows.filter(r => r['ENVELOPE ID'] === rec['ENVELOPE ID']).map(r => isoDate_(r['SIGNED DATE'])).filter(isoDay_).sort().pop() || '' : '';
  const executed = rec['EXECUTED AT'] ? phoenixDay_(new Date(rec['EXECUTED AT']).getTime()) : '', said = isoDate_(rec['DATE SIGNED']);
  if (status === 'Executed') return { dated: 'Executed', day: executed || signed || said || made };
  if (status.startsWith('Only ')) return { dated: 'Signed', day: signed || said || made };
  return { dated: rec['SOURCE'] === 'uploaded' ? 'Uploaded' : 'Generated', day: made };
}

// A version the admin can make contracts for on that side (buyer: a Buyer Breakdown; seller: a Seller Net; flipPurchase,
// flipSale: a Flip) → its row, or null
const SIDE_PAGE_TYPES = { buyer: 'buyer breakdown', seller: 'seller net', flipPurchase: 'flip', flipSale: 'flip', sellerOffer: 'seller net', flipSaleOffer: 'flip' };
const sideOf_ = rec => rec['SIDE'] || 'buyer';
async function contractPage_(pageId, side) {
  const found = await findPage_(pageId);
  return found && SIDE_PAGE_TYPES[side] && pageTypeOf_(found.row) === SIDE_PAGE_TYPES[side] && !isTrashed_(found.row) ? found.row : null;
}
// A side's documents: the listing's (seller, flipSale) are the home's, every version's together; the rest are the version's
const SHARED_SIDES_ = ['seller', 'flipSale'];
async function docsOf_(pageId, side) {
  let ids = [String(pageId)];
  if (SHARED_SIDES_.includes(side)) { const found = await findPage_(pageId); if (found) ids = (await sellerNetVersions_(found.row)).map(p => String(p['PAGE ID'])); }
  return (await rows('generatedContracts')).filter(r => ids.includes(String(r['PAGE ID'])) && sideOf_(r) === side);
}
// General Addenda: made once. The General Addendum templates Executed in these documents (a version's; the listing's: the home's)
// (an HOA Addendum is a General Addendum too)
const isGeneral_ = r => [OTHER_TYPES_.general, OTHER_TYPES_.hoa].includes(r['CONTRACT TYPE']);
const usedGas_ = (recs, sigRows, templates) => [...new Set(recs.filter(r => contractStatus_(r, sigRows) === 'Executed').map(r => r['TEMPLATE ID'])
  .filter(id => id && templates.some(t => t._id === id && isGeneral_(t))))];
// Andrew's General Addenda for a side's change terms ({ key: [template IDs] })
async function changeAddenda_(terms) {
  const r = (await rows('settings')).find(x => x._id === 'changeTerms') || {};
  return parseJson_(r[terms.toUpperCase() + ' GA'], {});
}
const createdMs_ = r => new Date(r['CREATED']).getTime() || 0;
// The Additional Terms already in an Executed document of these (matched by their text)
const usedTerms_ = (recs, sigRows) => [...new Set(recs.filter(r => contractStatus_(r, sigRows) === 'Executed').flatMap(r => parseJson_(r['TERMS'], [])))];

// What a version's Executed documents on one side say (their SNAPSHOT, then the CHANGES their change terms carried), the
// newest winning: { values, answers }
function baseline_(recs, sigRows) {
  const base = { values: {}, answers: {} };
  const done = recs.filter(r => contractStatus_(r, sigRows) === 'Executed').sort((a, b) => createdMs_(a) - createdMs_(b));
  const says = (r, kind, k, v) => { const c = parseJson_(r['CHANGES'], {}); return !!c[kind] && k in c[kind] && String(c[kind][k]) === String(v); };
  done.forEach(r => {
    const snap = parseJson_(r['SNAPSHOT'], {}), c = parseJson_(r['CHANGES'], {}), needs = c.needs || {};
    Object.assign(base.values, snap.values || {});
    Object.assign(base.answers, snap.answers || {});
    // (a change a General Addendum carries: once every General Addendum it waited for is Executed with it)
    ['values', 'answers'].forEach(kind => Object.entries(c[kind] || {}).forEach(([k, v]) => {
      const need = needs[kind + ':' + k];
      if (need && !need.every(id => done.some(x => x['TEMPLATE ID'] === id && says(x, kind, k, v)))) return;
      base[kind][k] = v;
    }));
  });
  return base;
}
// Andrew's change terms for one side (buyer or seller: SIDES[side].terms) → { key: words }
async function changeWords_(terms) {
  const r = (await rows('settings')).find(x => x._id === 'changeTerms') || {};
  return parseJson_(r[terms.toUpperCase()], {});
}

// The next number of an Addendum template: one past the highest of its Executed ones (made or uploaded) on that side,
// across every version of the property
async function nextAddendum_(page, side, templateId, sigRows) {
  const ids = (await sellerNetVersions_(page)).map(p => String(p['PAGE ID']));
  const numbers = (await rows('generatedContracts')).filter(r => ids.includes(String(r['PAGE ID'])) && sideOf_(r) === side && r['TEMPLATE ID'] === templateId
    && contractStatus_(r, sigRows) === 'Executed').map(r => Number(r['ADDENDUM NUMBER']) || 0);
  return Math.max(0, ...numbers) + 1;
}

// Whether a signature package is out on this version, on either side (sent, and its signers haven't all signed nor
// declined); those still waiting are brought up to date first
async function packageOut_(pageId, sigRows, also = []) {
  for (const r of (await rows('generatedContracts')).filter(r => String(r['PAGE ID']) === String(pageId) || also.some(x => x._id === r._id)).filter(r => envelopeOf_(r, sigRows) === 'waiting')) {
    try { await refreshEnvelope_(sigRows, r['ENVELOPE ID'], true); } catch (err) { console.error(err); }
    if (envelopeOf_(r, sigRows) === 'waiting') return true;
  }
  return false;
}

// A version's documents on one side, each contract followed by the ones it brought in, oldest first (waiting ones brought
// up to date first): { contracts: [{ id, templateId, name, created, status, envelope, partOf, uploaded, addendum,
// executedCopy, values (an upload whose values have been given) }], usedTerms, nextAddendum: { templateId: number } (each
// Addendum template's next), baseline (what this side's Executed documents say: baseline_), globalKeys (the values, 'v:'
// and the name, and conditions, 'a:', an Executed document says on any version of the property, either side), changeWords
// (this side's change terms) }
async function contractList_(pageId, side) {
  const mine = await docsOf_(pageId, side);
  const sigRows = await signatureRows_();
  for (const rec of mine) {
    if (envelopeOf_(rec, sigRows) !== 'waiting') continue;
    try { await refreshEnvelope_(sigRows, rec['ENVELOPE ID'], true); } catch (err) { console.error(err); }
  }
  // (newest first by each document's date; one day: the newest made first)
  const dates = Object.fromEntries(mine.map(r => [r._id, contractDate_(r, sigRows)]));
  const listed = [...mine].sort((a, b) => (dates[a._id].day < dates[b._id].day ? 1 : dates[a._id].day > dates[b._id].day ? -1 : createdMs_(b) - createdMs_(a)));
  const page = await contractPage_(pageId, side);
  const nextAddendum = {};
  for (const t of (await rows('contractTemplates')).filter(isAddendum_)) nextAddendum[t._id] = await nextAddendum_(page, side, t._id, sigRows);
  const ids = (await sellerNetVersions_(page)).map(p => String(p['PAGE ID']));
  const everywhere = (await rows('generatedContracts')).filter(r => ids.includes(String(r['PAGE ID'])));
  const sides = [...new Set(everywhere.map(r => r['PAGE ID'] + '|' + sideOf_(r)))];
  const globalKeys = new Set();
  sides.forEach(k => { const b = baseline_(everywhere.filter(r => r['PAGE ID'] + '|' + sideOf_(r) === k), sigRows); Object.keys(b.values).map(x => 'v:' + x).concat(Object.keys(b.answers).map(x => 'a:' + x)).forEach(x => globalKeys.add(x)); });
  return {
    contracts: listed.map(rec => ({ id: rec._id, templateId: rec['TEMPLATE ID'] || '', name: rec['TEMPLATE NAME'], created: rec['CREATED'], ...dates[rec._id], status: contractStatus_(rec, sigRows),
      envelope: envelopeOf_(rec, sigRows), partOf: rec['PART OF'] || '', uploaded: rec['SOURCE'] === 'uploaded', addendum: rec['ADDENDUM NUMBER'] || '', executedCopy: !!rec['EXECUTED FILE ID'],
      values: rec['SOURCE'] === 'uploaded' && !!rec['SNAPSHOT'], hoaReceived: rec['HOA RECEIVED'] === 'TRUE' })),
    usedTerms: usedTerms_(mine, sigRows), nextAddendum, baseline: baseline_(mine, sigRows), globalKeys: [...globalKeys].sort(),
    changeWords: await changeWords_(SIDES[side].terms), changeAddenda: await changeAddenda_(SIDES[side].terms),
    usedAddenda: usedGas_(mine, sigRows, await rows('contractTemplates')),
  };
}

async function generatedContracts_(account, body) {
  if (!isAdmin_(account)) return { ok: false, error: 'not_admin' };
  const side = body.side || 'buyer';
  const page = await contractPage_(body.pageId, side);
  if (!page) return { ok: false, error: 'page_not_found' };
  return { ok: true, ...(await contractList_(page['PAGE ID'], side)) };
}

// Andrew's change terms (the Contract Templates page): each side's words and what they can be written for (changeKeys)
async function changeTermsOut_(account) {
  if (!isAdmin_(account)) return { ok: false, error: 'not_admin' };
  const out = {};
  for (const side of TERM_SIDES) out[side] = { keys: changeKeys(side), words: await changeWords_(SIDES[side].terms), addenda: await changeAddenda_(SIDES[side].terms) };
  return { ok: true, changeTerms: out };
}
// Save some of one side's words and General Addenda. body: { side (buyer or seller), words: { key: text } (blank:
// removed), addenda: { key: [template IDs] } (the General Addendum templates it uses first; empty: none) }, either or both.
// A value's words must say where its new value goes ([New Value]): bad_words otherwise; an addendum that isn't a General
// Addendum: bad_addenda.
async function saveChangeTerms_(account, body) {
  if (!isAdmin_(account)) return { ok: false, error: 'not_admin' };
  if (!TERM_SIDES.includes(body.side) || (body.words === undefined && body.addenda === undefined)) return { ok: false, error: 'bad_words' };
  const changes = {};
  if (body.words !== undefined) {
    const words = cleanChangeWords(body.words, body.side);
    if (!words) return { ok: false, error: 'bad_words' };
    const all = { ...(await changeWords_(body.side)) };
    Object.keys(body.words).forEach(k => { delete all[k]; });
    changes[body.side.toUpperCase()] = JSON.stringify(Object.assign(all, words));
  }
  if (body.addenda !== undefined) {
    const ids = (await rows('contractTemplates')).filter(isGeneral_).map(t => t._id);
    const addenda = cleanChangeAddenda(body.addenda, body.side, ids);
    if (!addenda) return { ok: false, error: 'bad_addenda' };
    const all = { ...(await changeAddenda_(body.side)) };
    Object.keys(body.addenda).forEach(k => { delete all[k]; });
    changes[body.side.toUpperCase() + ' GA'] = JSON.stringify(Object.assign(all, addenda));
  }
  if ((await rows('settings')).some(x => x._id === 'changeTerms')) await update('settings', 'changeTerms', changes);
  else await add('settings', changes, 'changeTerms');
  return changeTermsOut_(account);
}

// The page's snapshot as Generate and Sign use it (lib/contracts.js cleanSnapshot): the agent's values, Generate Date (day:
// the day it's made), the Listing Expiration Date its months give (body.listingExpiration: 3 Months, ... 12 Months: the
// end of that month, counted from day; the page sends the date when it has one: Other, or months changed after an
// Executed document said one, and an Executed document's date stays until then), and the Additional Terms: the change
// terms (what this side's Executed documents of recs said that's different now, in the side's words, in body.changeOrder's
// order) first, then the page's not yet in an Executed document (numbered). → { snap, terms (the terms pasted), changes
// (the new values the change terms carry), missing (labels of changes with no words) } or null when the page's values
// are wrong
async function contractSnapshot_(body, day, recs, sigRows, side, templates) {
  const snap = await withAgentValues_(cleanSnapshot(body));
  if (!snap) return null;
  snap.values['GENERATE DATE'] = day;
  const base = baseline_(recs, sigRows);
  const months = { '3 Months': 3, '6 Months': 6, '9 Months': 9, '12 Months': 12 }[body.listingExpiration];
  if (months && !snap.values['LISTING EXPIRATION DATE']) snap.values['LISTING EXPIRATION DATE'] = base.values['LISTING EXPIRATION DATE'] || monthsEnd(day, months);
  const order = Array.isArray(body.changeOrder) ? body.changeOrder.map(String) : [];
  const used = usedGas_(recs, sigRows, templates || await rows('contractTemplates'));
  const ch = changeTerms(base, snap, await changeWords_(SIDES[side].terms), order, await changeAddenda_(SIDES[side].terms), used);
  return { snap, terms: pendingTerms(snap, usedTerms_(recs, sigRows), ch.terms), changes: ch.changes, missing: ch.missing, waiting: ch.waiting, used };
}
// Whether a template's boxes paste the Additional Terms (where change terms go)
const takesTerms_ = boxes => headsOf(boxes).some(b => b.value === 'ADDITIONAL TERMS');
const changesJson_ = c => (c && (Object.keys(c.values).length || Object.keys(c.answers).length) ? JSON.stringify(c) : '');
// What a record carries: the changes its Additional Terms paste (takes), and a General Addendum's waiting changes
function recordChanges_(made, t, takes) {
  const own = takes ? made.changes : null, ga = isGeneral_(t) ? addendumChanges(made.waiting, t._id) : null;
  if (!ga) return changesJson_(own);
  return JSON.stringify({ values: { ...(own ? own.values : {}), ...ga.values }, answers: { ...(own ? own.answers : {}), ...ga.answers }, needs: ga.needs });
}
// The snapshot one template uses: with its Addendum Number when it's an Addendum template
const withNumber_ = (snap, number) => (number ? { values: { ...snap.values, 'ADDENDUM NUMBER': String(number) }, answers: snap.answers } : snap);

// Generate (and Generate Other). body: { pageId, side (Buyer when not given), templateId (Generate Other: any template with
// boxes for this side; else the side's main contract: the Purchase Contract or Listing Agreement), values, answers,
// listingExpiration }. Makes it and every template its boxes bring in (contractSet), each from that side's boxes. Stops
// with the list of what's missing (a brought-in contract's as "Name: Value"); otherwise MarthSign fills each in and it's
// saved to Drive. It replaces that contract's latest one (and what it brought in) while that's Unsigned and not sent (the
// old PDFs to the Drive trash; one no longer brought in is removed); otherwise it's a new row and the old ones stay. Not
// (seller_box, with their names) when Include Seller is No and a template still pastes Seller Names.
async function generateContract_(account, body) {
  if (!isAdmin_(account)) return { ok: false, error: 'not_admin' };
  const side = body.side || 'buyer';
  const page = await contractPage_(body.pageId, side);
  if (!page) return { ok: false, error: 'page_not_found' };
  const all = await rows('contractTemplates');
  // (Offer Received: no main contract, only Generate Other)
  if (!body.templateId && OFFER_SIDES.includes(side)) return { ok: false, error: 'template_not_found' };
  const start = body.templateId ? all.find(r => r._id === String(body.templateId)) : all.find(r => isMain_(r, side));
  if (!start) return { ok: false, error: body.templateId ? 'template_not_found' : SIDES[side].main === 'LISTING AGREEMENT' ? 'no_listing_agreement' : 'no_purchase_contract' };
  if (!headsOf(boxesOf_(start, side)).length) return { ok: false, error: 'no_boxes' };
  const pageId = page['PAGE ID'];
  const mine = await docsOf_(pageId, side);
  const sigRows = await signatureRows_();
  const day = phoenixToday_();
  const made = await contractSnapshot_(body, day, mine, sigRows, side, all);
  if (!made) return { ok: false, error: 'bad_values' };
  const { snap, terms } = made;
  const boxesOf = Object.fromEntries(all.map(r => [r._id, boxesOf_(r, side)]));
  const set = contractSet(boxesOf, start._id, snap.answers).map(id => all.find(r => r._id === id));
  // (a General Addendum is made once: not again once one is Executed here)
  const usedUp = set.filter(t => made.used.includes(t._id)).map(t => t['NAME']);
  if (usedUp.length) return { ok: false, error: 'addendum_used', names: usedUp };
  const hoaId_ = await hoaAddendumId_();
  const numbers = {};
  for (const t of set.filter(isAddendum_)) numbers[t._id] = await nextAddendum_(page, side, t._id, sigRows);
  const snapOf = t => withNumber_(snap, numbers[t._id]);
  // (Include Seller No, but a template still pastes Seller Names: its box needs an Include Seller condition)
  const pasting = snap.answers['INCLUDE SELLER'] === 'False' ? set.filter(t => pastesSeller(boxesOf[t._id], snap.answers)).map(t => t['NAME']) : [];
  if (pasting.length) return { ok: false, error: 'seller_box', names: pasting };
  // (Received HOA Addendum: the seller's copy, uploaded with Purchase Settings and not sent yet, is joined in place of the
  // blank HOA Addendum; its Buyer (Received from seller) boxes go on at Sign)
  const hoaId = HOA_SIDES_.includes(side) && snap.answers['RECEIVED HOA ADDENDUM'] === 'True' && set.some(t => t._id !== start._id && t._id === hoaId_) ? hoaId_ : '';
  const received = hoaId ? mine.find(r => r['HOA RECEIVED'] === 'TRUE' && !r['ENVELOPE ID']) : null;
  const missing = hoaId && !received ? ['HOA Addendum Upload'] : [];
  set.forEach((t, i) => (t._id === hoaId ? [] : missingFor(boxesOf[t._id], snapOf(t), SIDES[side])).forEach(m => { const label = i ? t['NAME'] + ': ' + m : m; if (!missing.includes(label)) missing.push(label); }));
  if (missing.length) return { ok: false, error: 'missing', missing };
  // (a change with no words, when a contract here pastes the Additional Terms)
  if (made.missing.length && set.some(t => takesTerms_(boxesOf[t._id]))) return { ok: false, error: 'term_missing', missing: made.missing };

  // (this contract's latest, and what it brought in, while it's still Unsigned and not sent)
  const latest = mine.filter(r => r['SOURCE'] !== 'uploaded' && !r['PART OF'] && r['TEMPLATE ID'] === start._id).sort((a, b) => createdMs_(a) - createdMs_(b)).pop();
  const oldAll = latest && !latest['ENVELOPE ID'] && contractStatus_(latest, sigRows) === 'Unsigned' ? mine.filter(r => r._id === latest._id || r['PART OF'] === latest._id) : [];
  // (an uploaded one joined to it isn't replaced: it's joined again, or back on its own)
  const old = oldAll.filter(r => r['SOURCE'] !== 'uploaded');
  let mainId = old.length ? latest._id : '';
  const street = String(page['STREET ADDRESS'] || '').trim() || 'Page ' + pageId;
  for (const [i, t] of set.entries()) {
    if (t._id === hoaId) { await update('generatedContracts', received._id, { 'PART OF': mainId, 'PART ORDER': i }); continue; }
    const s = snapOf(t);
    const pdf = await marthsignStamp_(await driveFileBytes(t['FILE ID']), stampFills(boxesOf[t._id], s));
    if (!pdf) throw new Error('MarthSign could not open template ' + t._id);
    const file = await createDriveFile(SIGNED_FOLDER_ID, (street + ' - ' + t['NAME'] + ' (Unsigned).pdf').replace(/[\\/]+/g, '-'), 'application/pdf', pdf);
    const fields = { 'FILE ID': file.id, 'TEMPLATE NAME': t['NAME'], 'CREATED': new Date(), 'TEMPLATE UPDATED': Number(t['UPDATED']) || 0,
      'SNAPSHOT': JSON.stringify({ ...usedSnapshot(boxesOf[t._id], s), day }), 'PART OF': i ? mainId : '', 'PART ORDER': i,
      'TERMS': pastes(boxesOf[t._id], 'ADDITIONAL TERMS', s.answers) && terms.length ? JSON.stringify(terms) : '', 'ADDENDUM NUMBER': numbers[t._id] || '',
      'CHANGES': recordChanges_(made, t, pastes(boxesOf[t._id], 'ADDITIONAL TERMS', s.answers)) };
    const before = old.find(r => r['TEMPLATE ID'] === t._id);
    if (before) {
      await update('generatedContracts', before._id, fields);
      try { await updateDriveFile(before['FILE ID'], { trashed: true }); } catch (err) { console.error(err); }
    } else {
      const { id } = await add('generatedContracts', { 'PAGE ID': pageId, 'TEMPLATE ID': t._id, ...(side === 'buyer' ? {} : { 'SIDE': side }), ...fields });
      if (!i) mainId = id;
    }
  }
  for (const r of old.filter(r => !set.some(t => t._id === r['TEMPLATE ID']) || r['TEMPLATE ID'] === hoaId)) {
    try { await updateDriveFile(r['FILE ID'], { trashed: true }); } catch (err) { console.error(err); }
    await remove('generatedContracts', r._id);
  }
  for (const r of oldAll.filter(r => r['SOURCE'] === 'uploaded' && r._id !== (received || {})._id)) await update('generatedContracts', r._id, { 'PART OF': '', 'PART ORDER': '' });
  return { ok: true, ...(await contractList_(pageId, side)) };
}

// A contract's set: itself, then the contracts it brought in, in order
async function contractSetRecords_(rec) {
  const parts = (await rows('generatedContracts')).filter(r => r['PART OF'] === rec._id).sort((a, b) => Number(a['PART ORDER']) - Number(b['PART ORDER']));
  return [rec].concat(parts);
}

// A document the admin may act on, with its version's row and status → { rec, page, status } or { error }
async function generatedContract_(account, body) {
  if (!isAdmin_(account)) return { error: 'not_admin' };
  const rec = await getRow('generatedContracts', String(body.id || ''));
  const page = rec && await contractPage_(rec['PAGE ID'], sideOf_(rec));
  if (!rec || !page) return { error: 'not_found' };
  return { rec, page, status: contractStatus_(rec, await signatureRows_()) };
}

// View. body.copy: file (the PDF made or uploaded), ours (the copy our side signed, once it has) or executed (the executed
// copy uploaded); not given: the latest of those it has. → the PDF (base64)
async function viewGeneratedContract_(account, body) {
  const { rec, error } = await generatedContract_(account, body);
  if (error) return { ok: false, error };
  let ours = '';
  if (envelopeOf_(rec, await signatureRows_()) === 'signed') {
    // (its own file in the envelope: a brought-in contract's place is its PART ORDER)
    const logged = (await signatureRows_()).find(r => r['ENVELOPE ID'] === rec['ENVELOPE ID'] && r['LOGGED'] && r['LOGGED'] !== 'no files') || {};
    const n = Number(rec['PART ORDER']) || 0;
    ours = parseJson_(logged['LOGGED FILES'], [])[n] || (n ? '' : logged['LOGGED']) || 'not_filed';
  }
  const copies = { file: rec['FILE ID'], ours, executed: rec['EXECUTED FILE ID'] || '' };
  const fileId = body.copy ? copies[body.copy] : copies.executed || ours || copies.file;
  if (fileId === 'not_filed') return { ok: false, error: 'not_filed' };
  if (!fileId) return { ok: false, error: 'not_found' };
  return { ok: true, pdf: (await driveFileBytes(fileId)).toString('base64') };
}

// Delete (only before it's sent): its PDFs go to the Drive trash (a made contract's with the ones it brought in)
async function deleteGeneratedContract_(account, body) {
  const { rec, error } = await generatedContract_(account, body);
  if (error) return { ok: false, error };
  if (rec['PART OF']) return { ok: false, error: 'part_of' };
  if (rec['ENVELOPE ID']) return { ok: false, error: 'locked' };
  for (const r of await contractSetRecords_(rec)) {
    // (the seller's HOA Addendum joined to it: back on its own)
    if (r !== rec && r['SOURCE'] === 'uploaded') { await update('generatedContracts', r._id, { 'PART OF': '', 'PART ORDER': '' }); continue; }
    for (const f of [r['FILE ID'], r['EXECUTED FILE ID']].filter(Boolean)) await updateDriveFile(f, { trashed: true });
    await remove('generatedContracts', r._id);
  }
  return { ok: true, ...(await contractList_(rec['PAGE ID'], sideOf_(rec))) };
}

// The version's people who sign (a Buyer Breakdown's purchasers, a Seller Net's sellers, a Flip's flippers), in order
const signersOf_ = page => PAGE_PEOPLE_COLUMNS.filter((c, i) => String(page[PAGE_ROLE_COLUMNS[i]] || '').trim().toLowerCase() !== 'collaborator')
  .map(c => phoneToId_(page[c])).filter(Boolean).slice(0, MAX_BUYERS);

// A PDF from the page (base64, at most CONTRACT_TEMPLATE_MAX_BYTES), unlocked by MarthSign → its bytes, or { error }
async function uploadedPdf_(data) {
  const bytes = Buffer.from(String(data || ''), 'base64');
  if (!bytes.length) return { error: 'bad_pdf' };
  if (bytes.length > CONTRACT_TEMPLATE_MAX_BYTES) return { error: 'pdf_too_large' };
  return (await marthsignStamp_(bytes, [])) || { error: 'bad_pdf' };
}

// Upload (a document from the other side). body: { pageId, side (Buyer when not given), pdf (base64), pageWidths (each
// page's width in points, from the browser's PDF reader), templateId (its type: one of the templates) or name (Other),
// status (Unsigned, Other Signed: only the other side signed, or Executed), addendumNumber (an Addendum template's: 1 to
// 999), values and answers (a template's type uploaded Executed: what it says, for what that template's boxes on this side
// use; see uploadedSnapshot_), hoaReceived (Purchase Settings' upload of the seller's HOA Addendum: the HOA Addendum
// template's type, Only Seller Signed, the same number of pages as the template; it takes the place of the one before,
// joined where that one was, and that one is deleted, or kept as an ordinary document once it's been sent) }. Saved like a
// made one (SOURCE uploaded, its own row).
const UPLOAD_STATUSES = ['Unsigned', 'Other Signed', 'Executed'];
async function uploadContract_(account, body) {
  if (!isAdmin_(account)) return { ok: false, error: 'not_admin' };
  const side = body.side || 'buyer';
  const page = await contractPage_(body.pageId, side);
  if (!page) return { ok: false, error: 'page_not_found' };
  const widths = Array.isArray(body.pageWidths) ? body.pageWidths.map(Number) : [];
  if (!widths.length || widths.length > 200 || widths.some(w => !(w >= 50 && w <= 5000))) return { ok: false, error: 'bad_pdf' };
  let t = null, name;
  if (body.templateId) {
    t = await getRow('contractTemplates', String(body.templateId));
    if (!t) return { ok: false, error: 'template_not_found' };
    name = t['NAME'];
  } else {
    name = cleanText_(body.name, 100);
    if (!name) return { ok: false, error: 'missing_name' };
  }
  if (!UPLOAD_STATUSES.includes(body.status)) return { ok: false, error: 'bad_status' };
  const hoa = body.hoaReceived === true;
  if (hoa && (!HOA_SIDES_.includes(side) || !t || t._id !== await hoaAddendumId_())) return { ok: false, error: 'not_hoa_addendum' };
  if (hoa && body.status !== 'Other Signed') return { ok: false, error: 'bad_status' };
  if (hoa && widths.length !== parseJson_(t['PAGE WIDTHS'], []).length) return { ok: false, error: 'pages_differ' };
  // (signed by anyone: the day it was, asked; not in the future)
  const dateSigned = body.status === 'Unsigned' ? '' : String(body.dateSigned || '');
  if (body.status !== 'Unsigned' && !(isoDay_(dateSigned) && dateSigned <= phoenixToday_())) return { ok: false, error: 'bad_date' };
  // (a General Addendum is made once; one uploaded carries the changes waiting for it, from the page: body.page)
  let gaChanges = '';
  if (t && isGeneral_(t)) {
    const recs = await docsOf_(page['PAGE ID'], side), sigRows = await signatureRows_();
    if (usedGas_(recs, sigRows, [t]).length) return { ok: false, error: 'addendum_used', names: [t['NAME']] };
    const made = body.page && await contractSnapshot_(body.page, phoenixToday_(), recs, sigRows, side);
    if (body.page && !made) return { ok: false, error: 'bad_values' };
    gaChanges = made ? recordChanges_(made, t, false) : '';
  }
  const number = t && isAddendum_(t) ? Number(body.addendumNumber) : '';
  if (number !== '' && !(Number.isInteger(number) && number >= 1 && number <= 999)) return { ok: false, error: 'bad_number' };
  const said = t && body.status === 'Executed' ? uploadedSnapshot_(t, side, body) : '';
  if (said && said.error) return { ok: false, error: said.error };
  const pdf = await uploadedPdf_(body.pdf);
  if (pdf.error) return { ok: false, error: pdf.error };
  const street = String(page['STREET ADDRESS'] || '').trim() || 'Page ' + page['PAGE ID'];
  const file = await createDriveFile(SIGNED_FOLDER_ID, (street + ' - ' + name + ' (Uploaded).pdf').replace(/[\\/]+/g, '-'), 'application/pdf', pdf);
  const before = hoa ? (await docsOf_(page['PAGE ID'], side)).filter(r => r['HOA RECEIVED'] === 'TRUE') : [];
  const joined = before.find(r => !r['ENVELOPE ID'] && r['PART OF']);
  await add('generatedContracts', { ...(hoa ? { 'HOA RECEIVED': 'TRUE', ...(joined ? { 'PART OF': joined['PART OF'], 'PART ORDER': joined['PART ORDER'] } : {}) } : {}), 'PAGE ID': page['PAGE ID'], ...(side === 'buyer' ? {} : { 'SIDE': side }), 'SOURCE': 'uploaded', 'TEMPLATE ID': t ? t._id : '',
    'TEMPLATE NAME': name, 'UPLOAD STATUS': body.status, 'ADDENDUM NUMBER': number, 'FILE ID': file.id, 'PAGE WIDTHS': JSON.stringify(widths.map(w => Math.round(w * 100) / 100)),
    'CREATED': new Date(), ...(dateSigned ? { 'DATE SIGNED': dateSigned } : {}), ...(said ? { 'SNAPSHOT': said } : {}), ...(gaChanges ? { 'CHANGES': gaChanges } : {}) });
  for (const r of before) await dropHoaReceived_(r);
  return { ok: true, ...(await contractList_(page['PAGE ID'], side)) };
}

// What an uploaded Executed document of a template's type says (body.values / answers, as the page checked them with the
// admin), for what that template's boxes on this side use (one left blank: it says none) → its SNAPSHOT (JSON), or { error }
function uploadedSnapshot_(t, side, body) {
  const snap = cleanSnapshot(body);
  if (!snap) return { error: 'bad_values' };
  return JSON.stringify({ ...usedSnapshot(receivedBoxes_(t, side), snap), day: phoenixToday_() });
}

// Upload Executed (on an Only Buyer Signed / Only Seller Signed document): the executed copy. body: { id, pdf (base64),
// values and answers (an uploaded one of a template's type with none saved yet: what it says, as in Upload) }
async function uploadExecutedContract_(account, body) {
  const { rec, page, status, error } = await generatedContract_(account, body);
  if (error) return { ok: false, error };
  if (!status.startsWith('Only ')) return { ok: false, error: 'not_half_signed' };
  let said = '';
  if (rec['SOURCE'] === 'uploaded' && rec['TEMPLATE ID'] && !rec['SNAPSHOT']) {
    const t = await getRow('contractTemplates', rec['TEMPLATE ID']);
    if (!t) return { ok: false, error: 'template_not_found' };
    said = uploadedSnapshot_(t, sideOf_(rec), body);
    if (said.error) return { ok: false, error: said.error };
  }
  const pdf = await uploadedPdf_(body.pdf);
  if (pdf.error) return { ok: false, error: pdf.error };
  const street = String(page['STREET ADDRESS'] || '').trim() || 'Page ' + page['PAGE ID'];
  const file = await createDriveFile(SIGNED_FOLDER_ID, (street + ' - ' + rec['TEMPLATE NAME'] + ' (Executed).pdf').replace(/[\\/]+/g, '-'), 'application/pdf', pdf);
  await update('generatedContracts', rec._id, { 'EXECUTED FILE ID': file.id, 'EXECUTED AT': new Date(), ...(said ? { 'SNAPSHOT': said } : {}) });
  return { ok: true, ...(await contractList_(rec['PAGE ID'], sideOf_(rec))) };
}

// An uploaded document of a template's type in Sign (on its own, or the seller's HOA Addendum joined to a made one): its
// template's Received boxes filled in from the page (body) and placed on the uploaded PDF → { item } (Sign's set) or { fail }
async function uploadedPart_(rec, side, body, mine, sigRows) {
  if (typeof body.othersFilled !== 'boolean') return { fail: { ok: false, error: 'missing_names_answer' } };
  const t = await getRow('contractTemplates', rec['TEMPLATE ID']);
  if (!t) return { fail: { ok: false, error: 'template_not_found' } };
  const widths = parseJson_(rec['PAGE WIDTHS'], []);
  if (widths.length !== parseJson_(t['PAGE WIDTHS'], []).length) return { fail: { ok: false, error: 'pages_differ' } };
  const made = await contractSnapshot_(body, phoenixToday_(), mine, sigRows, side);
  if (!made) return { fail: { ok: false, error: 'bad_values' } };
  if (made.used.includes(t._id)) return { fail: { ok: false, error: 'addendum_used', names: [t['NAME']] } };
  if (made.missing.length && takesTerms_(receivedBoxes_(t, side))) return { fail: { ok: false, error: 'term_missing', missing: made.missing } };
  const s = withNumber_(made.snap, isAddendum_(t) && rec['ADDENDUM NUMBER']);
  if (body.othersFilled) (OUR_SIDE_[side] === 'Seller' ? ['SELLER NAMES'] : ['BUYER NAMES', 'SIGNER NAME 1', 'SIGNER NAME 2', 'SIGNER NAME 3', 'SIGNER NAME 4']).forEach(k => { s.values[k] = ''; });
  // (a Received set with Versions: body.version, the one the admin picked: which lines the other side signed)
  const versions = versionsOf_(t, SIDES[side].received);
  if (versions.length > 1 && !(Number.isInteger(body.version) && versions[body.version])) return { fail: { ok: false, error: 'pick_version', versions: versions.map(v => v.name) } };
  const boxes = versions[versions.length > 1 ? body.version : 0].boxes;
  const missing = missingFor(boxes, s, SIDES[side]);
  if (missing.length) return { fail: { ok: false, error: 'missing', missing } };
  const takes = pastes(boxes, 'ADDITIONAL TERMS', s.answers);
  // (once it's Executed, what it says: the page's values as signed, and the changes its terms carry)
  return { item: { r: rec, t, boxes, answers: s.answers, widths, stamp: stampFills(boxes, s), terms: takes ? made.terms : [],
    saved: { 'SNAPSHOT': JSON.stringify({ ...usedSnapshot(boxes, s), day: phoenixToday_() }), 'CHANGES': recordChanges_(made, t, takes) } } };
}

// Sign: sends a made contract and the contracts it brought in for signature in one envelope (a file each), with each
// template's signing fields that apply, all signers at once. Buyer N or Seller N is the version's Nth person (signersOf_;
// fields for one it doesn't have are left out); You is the admin sending it. Not while another package is out on this
// version (package_out).
// body: { id, values, answers, listingExpiration, check }: the page as it is now, which has to match what every contract
// was made from.
// An uploaded document of a template's type: that template's boxes for this side are filled in from the page and placed
// on the uploaded PDF (the same number of pages), then it's sent the same way. body.othersFilled: whether the other side
// already filled in our side's names (true: the Seller Names, or Buyer Names and Signer Names, are left empty). An
// uploaded Other document is sent from the Send page instead (contractForSend).
async function signGeneratedContract_(id, account, body) {
  const { rec, page, status, error } = await generatedContract_(account, body);
  if (error) return { ok: false, error };
  if (rec['PART OF']) return { ok: false, error: 'part_of' };
  if (rec['ENVELOPE ID']) return { ok: false, error: 'locked' };
  if (status === 'Executed') return { ok: false, error: 'executed' };
  const side = sideOf_(rec), uploaded = rec['SOURCE'] === 'uploaded';
  if (uploaded && !rec['TEMPLATE ID']) return { ok: false, error: 'use_send_page' };
  const sigRows = await signatureRows_();
  const mine = await docsOf_(rec['PAGE ID'], side);
  const set = [];
  if (uploaded) {
    const part = await uploadedPart_(rec, side, body, mine, sigRows);
    if (part.fail) return part.fail;
    set.push(part.item);
  } else {
    const changed = new Set();
    for (const r of await contractSetRecords_(rec)) {
      // (the seller's HOA Addendum joined to it: as an uploaded one)
      if (r['SOURCE'] === 'uploaded') {
        const part = await uploadedPart_(r, side, body, mine, sigRows);
        if (part.fail) return part.fail;
        set.push(part.item);
        continue;
      }
      const t = await getRow('contractTemplates', r['TEMPLATE ID']);
      if (!t) return { ok: false, error: 'template_not_found' };
      if (Number(t['UPDATED']) !== Number(r['TEMPLATE UPDATED'])) return { ok: false, error: 'template_changed' };
      const boxes = boxesOf_(t, side);
      const was = parseJson_(r['SNAPSHOT'], { values: {}, answers: {} });
      // (made on was.day: its Generate Date and Listing Expiration months count from then)
      const made = await contractSnapshot_(body, was.day || phoenixToday_(), mine, sigRows, side);
      if (!made) return { ok: false, error: 'bad_values' };
      const now = usedSnapshot(boxes, withNumber_(made.snap, isAddendum_(t) && await nextAddendum_(page, side, t._id, sigRows)));
      changedValues(was.values, now.values).filter(k => k !== 'GENERATE DATE').concat(changedValues(was.answers, now.answers)).forEach(k => changed.add(labelOf(k)));
      set.push({ r, t, boxes, answers: was.answers, widths: parseJson_(t['PAGE WIDTHS'], []) });
    }
    // (the HOA Addendum: brought in or not, and the seller's copy or the blank one, as the page says now; HOA itself is
    // checked above)
    const hoaTpl = HOA_SIDES_.includes(side) && !changed.has(labelOf('HOA')) ? await hoaAddendumId_() : '';
    const now = hoaTpl && await contractSnapshot_(body, phoenixToday_(), mine, sigRows, side);
    if (now) {
      const want = contractSet(Object.fromEntries((await rows('contractTemplates')).map(t => [t._id, boxesOf_(t, side)])), rec['TEMPLATE ID'], now.snap.answers).includes(hoaTpl);
      const part = set.find(x => x.r !== rec && x.t._id === hoaTpl);
      if (want !== Boolean(part) || (part && (part.r['SOURCE'] === 'uploaded') !== (now.snap.answers['RECEIVED HOA ADDENDUM'] === 'True'))) changed.add(labelOf('RECEIVED HOA ADDENDUM'));
    }
    if (changed.size) return { ok: false, error: 'changed', changed: [...changed].sort() };
  }
  if (await packageOut_(rec['PAGE ID'], sigRows, SHARED_SIDES_.includes(side) ? mine : [])) return { ok: false, error: 'package_out' };

  const people = signersOf_(page);
  const accountOf = signer => (signer === 'YOU' ? id : people[Number(signer.slice(-1)) - 1]);
  const byId = {};
  (await rows('accounts')).forEach(r => { const aid = phoneToId_(r['ACCOUNT ID']); if (aid) byId[aid] = r; });
  const recipients = [];
  set.forEach(({ boxes, answers, widths }, doc) => signingFields(boxes, answers, widths).forEach(f => {
    const accountId = accountOf(f.signer);
    if (!accountId || !byId[accountId]) return;
    let r = recipients.find(x => x.accountId === accountId);
    if (!r) recipients.push(r = { accountId, name: fullName_(byId[accountId]) || accountId, phone: '+1' + accountId, fields: [] });
    r.fields.push(envelopeField_({ ...f, doc }));
  }));
  if (!recipients.length) return { ok: false, error: 'no_signers' };
  const unsigned = recipients.filter(r => !r.fields.some(f => f.type === 'SIGNATURE' || f.type === 'INITIALS')).map(r => r.name);
  if (unsigned.length) return { ok: false, error: 'needs_signature', names: unsigned };
  // (body.check: only the checks, and who it would go to, for the page's confirmation)
  if (body.check) return { ok: true, signers: recipients.map(r => r.name) };

  const street = String(page['STREET ADDRESS'] || '').trim();
  const title = (street || 'Page ' + page['PAGE ID']) + ' - ' + rec['TEMPLATE NAME'];
  const files = [];
  for (const { r, stamp } of set) {
    let pdf = await driveFileBytes(r['FILE ID']);
    if (stamp) pdf = await marthsignStamp_(pdf, stamp);
    if (!pdf) return { ok: false, error: 'bad_pdf' };
    files.push({ name: r['TEMPLATE NAME'].replace(/[^\w .()&,-]+/g, '').trim() + '.pdf', blob: new Blob([pdf], { type: 'application/pdf' }) });
  }
  // (one file: named for the address too, as before)
  if (files.length === 1) files[0].name = title.replace(/[^\w .()&,-]+/g, '').trim() + '.pdf';
  const envelopeId = await sendEnvelope_(account, {
    title, category: 'Property',
    address: { street, city: String(page['CITY'] || '').trim(), state: String(page['STATE'] || '').trim() || 'AZ', zip: String(page['ZIP'] || '').trim() },
    files, recipients,
  });
  for (const { r, terms, saved } of set) await update('generatedContracts', r._id, { 'ENVELOPE ID': envelopeId, ...(terms ? { 'TERMS': terms.length ? JSON.stringify(terms) : '' } : {}), ...(saved || {}) });
  return { ok: true, ...(await contractList_(rec['PAGE ID'], side)) };
}

// The Send page, opened from an uploaded Other document's Sign (send.html?contract=ID): its PDF (base64), name, the
// property's address, and who signs (the version's people, then You)
async function contractForSend_(id, account, body) {
  const { rec, page, status, error } = await generatedContract_(account, body);
  if (error) return { ok: false, error };
  if (rec['SOURCE'] !== 'uploaded' || rec['TEMPLATE ID']) return { ok: false, error: 'not_other' };
  if (rec['ENVELOPE ID']) return { ok: false, error: 'locked' };
  if (status === 'Executed') return { ok: false, error: 'executed' };
  return {
    ok: true, name: rec['TEMPLATE NAME'], pdf: (await driveFileBytes(rec['FILE ID'])).toString('base64'),
    address: { street: String(page['STREET ADDRESS'] || '').trim(), city: String(page['CITY'] || '').trim(), state: String(page['STATE'] || '').trim() || 'AZ', zip: String(page['ZIP'] || '').trim() },
    signers: [...new Set(signersOf_(page).concat(id))],
  };
}
// The Send page's check before it sends an uploaded Other document (body.contractId) → '' or the error
async function sendableContract_(account, contractId) {
  const { rec, status, error } = await generatedContract_(account, { id: contractId });
  if (error) return error;
  if (rec['SOURCE'] !== 'uploaded' || rec['TEMPLATE ID']) return 'not_other';
  if (rec['ENVELOPE ID']) return 'locked';
  if (status === 'Executed') return 'executed';
  return (await packageOut_(rec['PAGE ID'], await signatureRows_())) ? 'package_out' : '';
}

// Void (while it's waiting, or after a signer declined): MarthSign deletes the document, its signatures entries and
// Signature tasks go, and the document is back to not sent. One our side has all signed can't be voided.
async function voidGeneratedContract_(account, body) {
  const { rec, error } = await generatedContract_(account, body);
  if (error) return { ok: false, error };
  if (rec['PART OF']) return { ok: false, error: 'part_of' };
  const envelopeId = rec['ENVELOPE ID'];
  if (!envelopeId) return { ok: false, error: 'not_sent' };
  let env = null;
  try { env = await marthsign_('get', '/envelope/' + encodeURIComponent(envelopeId)); } catch (err) { if (!/\(404\)/.test(err.message)) throw err; }
  if (env && env.status === 'COMPLETED') return { ok: false, error: 'already_signed' };
  if (env) await marthsign_('post', '/envelope/delete', { envelopeId });
  for (const r of (await signatureRows_()).filter(x => x['ENVELOPE ID'] === envelopeId)) await remove('signatures', r.docId);
  const link = SIGN_PAGE_URL + encodeURIComponent(envelopeId);
  for (const r of (await taskRows_()).filter(x => String(x['TYPE']).toUpperCase() === 'SIGNATURE' && x['LINK'] === link)) await remove('tasks', r.docId);
  for (const r of await contractSetRecords_(rec)) await update('generatedContracts', r._id, { 'ENVELOPE ID': '' });
  return { ok: true, ...(await contractList_(rec['PAGE ID'], sideOf_(rec))) };
}

// --- Tasks (the home page's Current Tasks card) ---
// One document per task (its document ID is its TASK ID). ASSIGNED is the account the task belongs to;
// it shows on their home page, grouped by SECTION, until COMPLETED is TRUE.
const SIGN_PAGE_URL = 'https://portal.andrewmarth.com/sign?id=';
const TEXT_LINE_COUNT = 15;

// Every task, as { COLUMN: text } with docId (column names upper-cased)
async function taskRows_() {
  return (await rows('tasks')).map(r => {
    const out = { docId: r._id };
    Object.keys(r).forEach(k => { out[k.trim().toUpperCase()] = String(r[k]).trim(); });
    return out;
  });
}

// Adds one task per entry (each entry is { COLUMN: value }), numbered on from the highest TASK ID and dated today.
// The lock keeps two requests from handing out the same TASK ID.
async function addTasks_(tasks) {
  await withLock('tasks', async () => {
    let highest = 0;
    (await taskRows_()).forEach(r => {
      const n = Number(String(r['TASK ID']).replace(/,/g, ''));
      if (isFinite(n) && n > highest) highest = n;
    });
    const today = dayOf_(new Date());
    for (let i = 0; i < tasks.length; i++) {
      const taskId = String(highest + 1 + i);
      await add('tasks', Object.assign({ 'TASK ID': taskId, 'COMPLETED': false, 'DATE': today }, tasks[i]), taskId);
    }
  }, { wait: 30000 });
}

// When a task is due: its DATE ("11/7/2026" or "11/7/2026 15:30:00", Phoenix time), or null when it has none
function taskWhen_(r, column) {
  const m = String(r[column || 'DATE'] || '').match(/^(\d{1,2})\/(\d{1,2})\/(\d{4})(?: (\d{1,2}):(\d{2})(?::(\d{2}))?)?$/);
  if (!m) return null;
  return new Date(+m[3], +m[1] - 1, +m[2], +(m[4] || 0), +(m[5] || 0), +(m[6] || 0));
}
const isoLocal_ = d => d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0') + '-' + String(d.getDate()).padStart(2, '0')
  + 'T' + String(d.getHours()).padStart(2, '0') + ':' + String(d.getMinutes()).padStart(2, '0');

// What a contingent task is waiting on: the open task its CONTINGENT names (that task, or null once it's completed
// or gone). Tasks can wait on tasks that are themselves waiting, so a chain shows one task at a time.
function waitingOn_(r, byId) {
  const before = byId[String(r['CONTINGENT'] || '').trim()];
  return before && String(before['COMPLETED']).toUpperCase() !== 'TRUE' ? before : null;
}

// Every July 15 after the census tract list's year (lib/census.js), an admin gets a task to update it (once a year: it isn't
// added again after it's cleared)
async function censusReminder_(id) {
  const year = TRACT_LIST_YEAR + 1;
  if (phoenixToday_() < year + '-07-15') return;
  const title = 'Update the census tract list (' + year + ')';
  if ((await taskRows_()).some(r => phoneToId_(r['ASSIGNED']) === id && r['TITLE'] === title)) return;
  await addTasks_([{ 'ASSIGNED': id, 'SECTION': 'General', 'TYPE': 'General', 'TITLE': title, 'LINK': 'https://www.ffiec.gov/data/census/tract-list',
    'DESCRIPTION': 'New properties get their census designation from FFIEC’s ' + TRACT_LIST_YEAR + ' tract list. Ask Claude to load the ' + year + ' list once FFIEC posts it.' }]);
}

// The signed-in account's tasks:
//   tasks      open ones that are due (their date and time have passed, and any task they wait on is completed),
//              oldest first: the Current Tasks card
//   upcoming   open ones that aren't due yet, soonest first (waitingOn says which task a contingent one waits for)
//   completed  the 25 most recently completed, newest first
// Each has its title, description, type and when it's due ("YYYY-MM-DDTHH:MM", Phoenix time), plus what its buttons
// need: who to text (textTo) and the message, or who to call (callTo), each with their name when they have an account.
const COMPLETED_SHOWN = 25;
async function myTasks_(id) {
  const data = await taskRows_();
  const byId = {};
  data.forEach(r => { byId[r['TASK ID']] = r; });
  const names = {};
  (await rows('accounts')).forEach(a => { names[phoneToId_(a['ACCOUNT ID'])] = fullName_(a); });
  const person = phone => ({ phone, name: names[phone] || '' });
  const now = Date.now();
  const shape = r => {
    // The text message: MESSAGE as typed (line breaks kept), or for older tasks one line per TEXT LINE column
    // (blank ones kept as empty lines, stopping at the last filled one)
    let message = r['MESSAGE'] || '';
    if (!message) {
      const lines = [];
      for (let n = 1; n <= TEXT_LINE_COUNT; n++) lines.push(r['TEXT LINE ' + n] || '');
      while (lines.length && !lines[lines.length - 1]) lines.pop();
      message = lines.join('\n');
    }
    const when = taskWhen_(r);
    const completed = taskWhen_(r, 'COMPLETED DATE');
    const type = String(r['TYPE'] || '').toLowerCase();
    const textTo = String(r['TEXT TO'] || '').split(',').map(phoneToId_).filter(String);
    const phone = phoneToId_(r['PHONE NUMBER']);
    return {
      taskId: r['TASK ID'], section: r['SECTION'], type: r['TYPE'], title: r['TITLE'],
      description: r['DESCRIPTION'], date: r['DATE'], when: when ? isoLocal_(when) : '', link: r['LINK'], phone: r['PHONE NUMBER'],
      message,
      textTo: textTo.length ? textTo.map(person) : (type === 'text' && phone ? [person(phone)] : []),
      callTo: type === 'call' && phone ? person(phone) : null,
      completedAt: completed ? isoLocal_(completed) : '',
      waitingOn: (w => (w ? { taskId: w['TASK ID'], title: w['TITLE'] } : null))(waitingOn_(r, byId)),
    };
  };
  const mine = data.filter(r => phoneToId_(r['ASSIGNED']) === id);
  const open = mine.filter(r => String(r['COMPLETED']).toUpperCase() !== 'TRUE');
  const time = r => { const w = taskWhen_(r); return w ? w.getTime() : 0; };
  const due = r => time(r) <= now && !waitingOn_(r, byId);
  const doneTime = r => { const w = taskWhen_(r, 'COMPLETED DATE'); return w ? w.getTime() : time(r); };
  return {
    ok: true,
    tasks: open.filter(due).map(shape),
    upcoming: open.filter(r => !due(r)).sort((a, b) => time(a) - time(b)).map(shape),
    completed: mine.filter(r => String(r['COMPLETED']).toUpperCase() === 'TRUE')
      .sort((a, b) => doneTime(b) - doneTime(a)).slice(0, COMPLETED_SHOWN).map(shape),
  };
}

// Admins: a new task from the home page's New Task form. body: { type, assignedTo (10 digits), title, description,
// textTo ([10 digits], Send Text), message (Send Text), callTo (10 digits, Call), date (YYYY-MM-DD), time (HH:MM, 24h),
// contingentOn (a TASK ID, optional) }. It shows on the assigned account's Current Tasks once its date and time
// (Phoenix) have passed and, if it's contingent, once that task is completed.
const TASK_TYPES = ['General', 'Send Text', 'Call', 'Errand'];
async function adminCreateTask_(account, body) {
  if (!isAdmin_(account)) return { ok: false, error: 'not_admin' };
  const type = TASK_TYPES.filter(t => t === String(body.type || ''))[0];
  if (!type) return { ok: false, error: 'bad_type' };
  const assigned = phoneToId_(body.assignedTo);
  if (!(await findAccount_(assigned))) return { ok: false, error: 'bad_assigned' };
  const title = cleanText_(body.title, 100);
  if (!title) return { ok: false, error: 'missing_title' };
  const description = cleanText_(body.description, 300);
  const d = String(body.date || '').match(/^(\d{4})-(\d{2})-(\d{2})$/);
  const t = String(body.time || '').match(/^(\d{2}):(\d{2})$/);
  if (!d || !t || +t[1] > 23 || +t[2] > 59) return { ok: false, error: 'bad_when' };
  const when = new Date(+d[1], +d[2] - 1, +d[3], +t[1], +t[2]);
  if (isNaN(when) || when.getMonth() !== +d[2] - 1) return { ok: false, error: 'bad_when' };
  const task = { 'ASSIGNED': assigned, 'SECTION': type, 'TYPE': type, 'TITLE': title, 'DESCRIPTION': description, 'DATE': when };
  if (body.contingentOn) {
    const before = (await taskRows_()).filter(r => r['TASK ID'] === String(body.contingentOn))[0];
    if (!before || String(before['COMPLETED']).toUpperCase() === 'TRUE') return { ok: false, error: 'bad_contingent' };
    task['CONTINGENT'] = before['TASK ID'];
  }
  if (type === 'Send Text') {
    const phones = [];
    (Array.isArray(body.textTo) ? body.textTo : []).forEach(p => { const n = phoneToId_(p); if (phones.indexOf(n) < 0) phones.push(n); });
    if (!phones.length || phones.length > 10 || phones.some(n => n.length !== 10)) return { ok: false, error: 'bad_text_to' };
    // The message keeps its line breaks (blank lines too); only the very start and end are trimmed
    const message = String(body.message || '').replace(/\r\n?/g, '\n').replace(/^\s+|\s+$/g, '').slice(0, 2000);
    if (!message) return { ok: false, error: 'missing_message' };
    task['TEXT TO'] = phones.join(', ');
    task['MESSAGE'] = message;
  }
  if (type === 'Call') {
    const phone = phoneToId_(body.callTo);
    if (phone.length !== 10) return { ok: false, error: 'bad_call_to' };
    task['PHONE NUMBER'] = phone;
  }
  await addTasks_([task]);
  return { ok: true };
}

// Admins: every task that isn't completed yet (anyone's), for the New Task form's "Contingent" question:
// [{ taskId, title, description, assignedTo, assignedName, when, waitingOn }], soonest first
async function adminOpenTasks_(account) {
  if (!isAdmin_(account)) return { ok: false, error: 'not_admin' };
  const data = await taskRows_();
  const byId = {};
  data.forEach(r => { byId[r['TASK ID']] = r; });
  const names = {};
  (await rows('accounts')).forEach(a => { names[phoneToId_(a['ACCOUNT ID'])] = fullName_(a); });
  const time = r => { const w = taskWhen_(r); return w ? w.getTime() : 0; };
  return {
    ok: true,
    tasks: data.filter(r => String(r['COMPLETED']).toUpperCase() !== 'TRUE').sort((a, b) => time(a) - time(b)).map(r => {
      const w = taskWhen_(r);
      const waiting = waitingOn_(r, byId);
      const assigned = phoneToId_(r['ASSIGNED']);
      return {
        taskId: r['TASK ID'], title: r['TITLE'], description: r['DESCRIPTION'], assignedTo: assigned, assignedName: names[assigned] || '',
        when: w ? isoLocal_(w) : '', waitingOn: waiting ? { taskId: waiting['TASK ID'], title: waiting['TITLE'] } : null,
      };
    }),
  };
}

// "Clear this task": marks one of the signed-in account's own tasks COMPLETED. Signature tasks close themselves
// once the document is signed, so they can't be cleared here.
async function completeTask_(id, body) {
  const data = await taskRows_();
  const r = data.filter(x => x['TASK ID'] === String(body.taskId || '') && phoneToId_(x['ASSIGNED']) === id)[0];
  if (!r) return { ok: false, error: 'not_found' };
  if (String(r['TYPE']).toUpperCase() === 'SIGNATURE') return { ok: false, error: 'signature_task' };
  await update('tasks', r.docId, { 'COMPLETED': true, 'COMPLETED DATE': new Date() });
  return { ok: true };
}

// Marks these accounts' Signature tasks for one document COMPLETED
async function completeSignatureTasks_(envelopeId, accountIds) {
  const link = SIGN_PAGE_URL + encodeURIComponent(envelopeId);
  const ids = accountIds.map(phoneToId_);
  for (const r of await taskRows_()) {
    if (String(r['TYPE']).toUpperCase() !== 'SIGNATURE' || r['LINK'] !== link) continue;
    if (ids.indexOf(phoneToId_(r['ASSIGNED'])) < 0 || String(r['COMPLETED']).toUpperCase() === 'TRUE') continue;
    await update('tasks', r.docId, { 'COMPLETED': true, 'COMPLETED DATE': new Date() });
  }
}

// New PAGE ID: the highest PAGE ID plus 1 (call inside the "pages" lock)
async function nextPageId_() {
  let highest = 0;
  (await rows('pages')).forEach(p => {
    const raw = String(p['PAGE ID']).replace(/,/g, '').trim();
    const n = Number(raw);
    if (raw !== '' && isFinite(n)) highest = Math.max(highest, n);
  });
  return Math.floor(highest) + 1;
}

// --- New properties: the home page's New Property form, from a client's preferences and the Default Values (see
// lib/page-setup.js) ---
const PAGE_URL = 'https://portal.andrewmarth.com/pages?page=';
const NEW_PAGE_TYPES = { BUYER: 'Buyer Breakdown', SELLER: 'Seller Net', FLIPPER: 'Flip' };
const savedJson_ = raw => { try { return JSON.parse(String(raw || '').trim() || 'null'); } catch (e) { return null; } };
async function pageDefaultsRow_() {
  return (await rows('settings')).find(r => r._id === 'pageDefaults') || {};
}
// What the preferences and Default Values choose from. conventional: an expected buyer's loan product to start with (a
// Conventional one, else the first; pages.html falls back the same way when the product saved on a page is later deleted)
async function setupLists_() {
  const text = v => String(v === undefined || v === null ? '' : v).trim();
  const most = v => (text(v) === '' ? undefined : Number(v));
  const products = (await rows('loanProducts')).filter(p => text(p['LOAN PRODUCT NAME']));
  const isDpa = p => text(p['PRODUCT TYPE']).toLowerCase() === 'down payment assistance';
  const choice = p => ({ value: text(p['LOAN PRODUCT NAME']), label: [text(p['LOAN PRODUCT NAME']), text(p['LENDER NAME'])].filter(Boolean).join(' · '), type: text(p['PRODUCT TYPE']) });
  // (priced with mortgage insurance quotes, as /mortgage-insurance.js productMiKind's 'quotes': Conventional, or Jumbo / Non-Conforming with mortgage insurance)
  const quotedMi = p => !['fha', 'va', 'down payment assistance', 'hard money loan'].includes(text(p['PRODUCT TYPE']).toLowerCase()) && text(p['MI QUOTES']) !== ''
    && !(['jumbo', 'non-conforming'].includes(text(p['PRODUCT TYPE']).toLowerCase()) && text(p['NO MI GUIDELINES']).toUpperCase() === 'TRUE');
  const firsts = products.filter(p => !isDpa(p)).map(p => ({ ...choice(p), maxLtv: most(p['MAX LTV']), maxCredit: most(p['MAX SELLER CREDIT %']), mi: quotedMi(p),
    // (300, the lowest score there is: no minimum)
    minScore: Number(p['MIN CREDIT SCORE']) > 300 ? Number(p['MIN CREDIT SCORE']) : undefined }));
  const names = async (collection, column) => (await rows(collection)).map(r => text(r[column])).filter(Boolean).map(v => ({ value: v, label: v }));
  const accounts = (await rows('accounts')).filter(r => phoneToId_(r['ACCOUNT ID']));
  return {
    products: firsts,
    conventional: ((firsts.find(p => p.type.toLowerCase() === 'conventional') || firsts[0]) || {}).value || '',
    dpa: products.filter(isDpa).map(p => {
      const flat = text(p['SECOND LOAN AMOUNT TYPE']) === 'Flat Dollar Amount';
      return { ...choice(p), flat, adjustable: text(p['SECOND LOAN ADJUSTABLE BY CLIENT']).toUpperCase() === 'TRUE', max: Number(p[flat ? 'SECOND LOAN FLAT AMOUNT' : 'SECOND LOAN LTV MAX']) || 0 };
    }),
    titleCompanies: (await titleCompanyList_()).map(c => ({ value: c.id, label: c.name })),
    homeInspectors: await names('homeInspectors', 'HOME INSPECTOR'),
    sewerInspectors: await names('sewerInspectors', 'SEWER INSPECTOR'),
    termiteInspectors: await names('termiteInspectors', 'TERMITE INSPECTOR'),
    lenders: accounts.filter(r => hasRole_(r, 'LENDER')).map(r => ({ value: phoneToId_(r['ACCOUNT ID']), label: [fullName_(r), text(r['LENDER BANK'])].filter(Boolean).join(' · ') })),
    people: accounts.map(r => ({ value: phoneToId_(r['ACCOUNT ID']), label: fullName_(r) || phoneToId_(r['ACCOUNT ID']), roles: Object.keys(PREFERENCES).filter(role => hasRole_(r, role)) })),
  };
}
const entitiesOf_ = r => ({ LLC: holdingNames_(r['LLCS'], r['FLIPPER LLC']), Trust: holdingNames_(r['TRUSTS']) });
// 'LLC: Sunrise Holdings' → ['LLC', 'Sunrise Holdings']; anything else: individuals
const entityOf_ = v => { const m = /^(LLC|Trust): (.+)$/.exec(v || ''); return m ? [m[1], m[2]] : ['Individual(s)', '']; };
const idsOf_ = v => String(v || '').split('|').map(phoneToId_).filter(Boolean);

// A client's preferences from Edit Clients, checked: { values } or { errors: { key: message } }. All of them are required;
// the LLC or trust has to be on every co-buyer's own list.
async function checkPreferences_(role, client, given) {
  const { values, errors } = checkFields(PREFERENCES[role], given || {}, { ...await setupLists_(), entities: entitiesOf_(client) }, true);
  const id = phoneToId_(client['ACCOUNT ID']), co = idsOf_(values['CO-BUYERS']);
  if (co.includes(id)) errors['CO-BUYERS'] = 'They can’t be their own co-buyer.';
  else if (co.length >= MAX_BUYERS) errors['CO-BUYERS'] = 'Up to ' + (MAX_BUYERS - 1) + ' co-buyers.';
  if (idsOf_(values['COLLABORATORS']).some(x => x === id || co.includes(x))) errors['COLLABORATORS'] = 'A collaborator can’t also be a buyer.';
  const [type, name] = entityOf_(values['BUYER ENTITY']);
  if (name && !errors['BUYER ENTITY']) {
    const without = (await rows('accounts')).filter(r => co.includes(phoneToId_(r['ACCOUNT ID'])) && !entitiesOf_(r)[type].some(n => n.toLowerCase() === name.toLowerCase()));
    if (without.length) errors['BUYER ENTITY'] = name + ' isn’t on ' + without.map(fullName_).join(' or ') + '’s own list.';
  }
  return Object.keys(errors).length ? { errors } : { values };
}
// What a client's new pages start with: their own preferences, with the generic ones (Default Values) for any they don't
// have. → { values }, or { missing: [names] } when neither has them
function preferencesOf_(role, client, defaults, lists) {
  const fields = PREFERENCES[role], own = { ...lists, entities: entitiesOf_(client) };
  const { values } = checkFields(fields, savedJson_(client[PREFERENCE_COLUMN(role)]), own);
  const missing = blankFields(fields, values);
  if (!missing.length) return { values };
  const generic = savedJson_(defaults[PREFERENCE_COLUMN(role)]);
  if (!generic) return { missing: missing.map(f => f.label) };
  missing.forEach(f => columnsOf(f).forEach(c => { delete values[c]; }));
  return { values: checkFields(fields, { ...savedJson_(defaults[MOVED_FROM[role]]), ...generic, ...values }, own).values };
}
// The roles these accounts have that can't add a property yet: { account ID: { role: [the preferences missing] } }
async function notReady_(accounts) {
  accounts = accounts.filter(r => Object.keys(PREFERENCES).some(role => hasRole_(r, role)));
  if (!accounts.length) return {};
  const lists = await setupLists_(), defaults = await pageDefaultsRow_(), out = {};
  accounts.forEach(r => Object.keys(PREFERENCES).filter(role => hasRole_(r, role)).forEach(role => {
    const { missing } = preferencesOf_(role, r, defaults, lists);
    if (missing) (out[phoneToId_(r['ACCOUNT ID'])] ||= {})[role] = missing;
  }));
  return out;
}
// Admins: saves some of the Default Values. body: { group: a page type (BUYER, SELLER, FLIP) or a role's generic preferences
// (BUYER PREFERENCES, ...), values: { column: text } } (only what's sent changes; blank is allowed)
async function savePageDefaults_(account, body) {
  if (!isAdmin_(account)) return { ok: false, error: 'not_admin' };
  const role = Object.keys(PREFERENCES).find(r => PREFERENCE_COLUMN(r) === body.group);
  if (!role && !Object.hasOwn(PAGE_DEFAULTS, String(body.group))) return { ok: false, error: 'bad_group' };
  const given = body.values || {};
  const fields = (role ? genericFields(role) : defaultFields(body.group)).filter(f => columnsOf(f).some(c => c in given));
  const saved = await pageDefaultsRow_(), lists = await setupLists_();
  const all = role ? [] : defaultFields(body.group);
  const { values, errors } = checkFields(fields, given, { ...lists, group: all, saved: withStarts(all, savedJson_(saved[body.group]), lists) });
  if (Object.keys(errors).length) return { ok: false, error: 'invalid_value', errors };
  const next = { [body.group]: JSON.stringify({ ...savedJson_(saved[body.group]), ...Object.fromEntries(fields.flatMap(columnsOf).map(c => [c, values[c] || ''])) }) };
  if (saved._id) await update('settings', 'pageDefaults', next); else await add('settings', next, 'pageDefaults');
  return { ok: true, defaults: await pageDefaultsRow_() };
}

// A new page for a property: the client's own (a buyer's Buyer Breakdown, a seller's Seller Net or a flipper's Flip), or,
// for an admin, any client's. body: { pageType, clientId (admins), address: { street, city, state, zip }, price,
// answers (Seller Net: SELLER_QUESTIONS), newVersion (they already have it: a copy at this price), check (only whether they
// already have it), facts ({ beds, baths, sqft } from the flip map, for what the lookup doesn't find) }
// A new page's COUNTY (Google's, given with the address; otherwise the property API's) and APN (the property API's, with
// Maricopa's dashes)
function placeOf_(givenCounty, facts) {
  const county = countyName(givenCounty || facts.county);
  return { 'COUNTY': county, 'APN': formatApn(facts.apn, county) };
}

async function createProperty_(account, body) {
  const role = Object.keys(NEW_PAGE_TYPES).find(r => NEW_PAGE_TYPES[r].toLowerCase() === String(body.pageType || '').trim().toLowerCase());
  const isAdmin = isAdmin_(account);
  const accounts = await rows('accounts');
  const clientId = phoneToId_((isAdmin && body.clientId) || account['ACCOUNT ID']);
  const client = accounts.find(r => phoneToId_(r['ACCOUNT ID']) === clientId);
  if (!role || !client || !hasRole_(client, role)) return { ok: false, error: 'bad_client' };
  const lists = await setupLists_(), saved = await pageDefaultsRow_();
  const preferences = preferencesOf_(role, client, saved, lists);
  if (preferences.missing) return { ok: false, error: 'not_ready', missing: preferences.missing };

  const given = body.address || {};
  const address = { street: cleanText_(given.street, 120), city: cleanText_(given.city, 120), state: cleanText_(given.state, 20), zip: cleanText_(given.zip, 10) };
  if (!address.street || !address.city || !address.state || !address.zip) return { ok: false, error: 'missing_address' };
  // (the county Google gave with the address, if it was picked from Google's suggestions)
  const givenCounty = countyName(cleanText_(given.county, 60));
  const where = { 'STREET ADDRESS': address.street, 'CITY': address.city, 'STATE': address.state, 'ZIP': address.zip };
  const type = NEW_PAGE_TYPES[role];
  const existing = (await rows('pages')).filter(p => String(p['PAGE ID'] || '').trim() && pageTypeOf_(p) === type.toLowerCase() && !isTrashed_(p)
    && addressKey_(p) === addressKey_(where) && sellerKey_(p).split(',').includes(clientId)).pop();
  if (body.check) return { ok: true, exists: Boolean(existing) };
  // (a Buyer Breakdown isn't asked: its price is Redfin's, below, or a new version's copy of the old one)
  let price = role === 'BUYER' ? '' : cleanSetting_('money', body.price);
  if (role !== 'BUYER' && !(price > 0)) return { ok: false, error: 'missing_price' };
  // ('1%' of the price, to the nearest $100, or dollars)
  const dollars = (v, of) => (String(v).endsWith('%') ? (of ? Math.round(of * parseFloat(v) / 1e4) * 100 : '') : v);
  const tellAdmins = async (pageId, what) => {
    if (isAdmin) return;
    try {
      await addTasks_(accounts.filter(isAdmin_).map(a => ({ 'ASSIGNED': phoneToId_(a['ACCOUNT ID']), 'SECTION': 'General', 'TYPE': 'General', 'TITLE': address.street,
        'DESCRIPTION': fullName_(client) + ' ' + what, 'LINK': PAGE_URL + pageId })));
    } catch (err) { console.error(err); }
  };

  if (existing) {
    if (body.newVersion !== true) return { ok: false, error: 'exists' };
    // (once it's closed, or a flip has been bought, every version shares the final numbers)
    const status = String(existing['LISTING STATUS'] || '').trim();
    if (status === 'Closed' || (role === 'FLIPPER' && !FLIP_BEFORE_PURCHASE.includes(status))) return { ok: false, error: 'closed' };
    address.street = String(existing['STREET ADDRESS']);
    const earnest = preferences.values['EARNEST MONEY DEPOSIT'];
    // (a Buyer Breakdown's copy keeps the old version's price, and so its earnest money)
    const pageId = await copyPage_(existing._id, { 'VERSION TITLE': 'Version ' + ((await sellerNetVersions_(existing)).length + 1),
      ...(role === 'BUYER' ? {} : { 'PURCHASE PRICE': price, ...(earnest ? { 'EARNEST MONEY DEPOSIT': Number(dollars(earnest, price)) } : {}) }) });
    await tellAdmins(pageId, 'made a new version of their ' + type + ' page.');
    return { ok: true, pageId };
  }

  // The seller's own answers about their loan and HOA: every one that's asked
  const answered = {};
  if (role === 'SELLER') {
    for (const q of SELLER_QUESTIONS) {
      if (q.when && !q.when(c => String(answered[c] ?? ''))) continue;
      const v = cleanSetting_(PAGE_SETTING_FIELDS[q.key], (body.answers || {})[q.key]);
      if (v === null || v === '' || (q.positive && !(v > 0)) || v === '[]') return { ok: false, error: 'missing_answer', field: q.key };
      answered[q.key] = v;
    }
  }

  // (the census designation, looked up at the same time)
  const [facts, census] = await Promise.all([lookupPropertyFacts(address), censusDesignation(address)]);
  const known = body.facts || {};
  ['beds', 'sqft'].forEach(k => { if (facts[k] === '') facts[k] = cleanSetting_('int', known[k]) || ''; });
  // A Buyer Breakdown's price: the list price while it's listed, otherwise the Redfin Estimate to the nearest $1,000; blank without either
  if (role === 'BUYER') price = Math.round(Number(facts.listPrice) || Math.round(Number(facts.estimate) / 1000) * 1000) || '';
  if (facts.baths === '') facts.baths = cleanSetting_('cents', known.baths) || '';
  const home = {
    'CENSUS DESIGNATION': census, 'PROPERTY TYPE': facts.propertyType, 'SQFT': facts.sqft, 'YEAR BUILT': facts.yearBuilt, 'YEARLY TAXES': facts.taxes,
    'BEDS': facts.beds, 'BATHS': facts.baths, 'SEWER SYSTEM': facts.sewer,
    // (Redfin's water source when it says; otherwise the Default Values' Water Well)
    ...(facts.waterWell ? { 'WATER WELL': facts.waterWell } : {}),
    'HAS POOL': facts.pool ?? '', ...placeOf_(givenCounty, facts),
    // (Redfin's HOA facts where it found them; the Default Values fill in the rest)
    ...(role === 'SELLER' ? answered : Object.fromEntries(Object.entries({ 'HAS HOA': facts.hasHoa, ...(facts.hasHoa === 'Yes' ? { 'HOA PRIMARY MONTHLY DUES': facts.hoaDues, 'HOA PRIMARY DUES INTERVAL': facts.hoaInterval,
      'HAS MASTER ASSOCIATION': facts.hasMaster, 'HOA MASTER MONTHLY DUES': facts.masterDues, 'HOA MASTER DUES INTERVAL': facts.masterInterval } : {}) }).filter(([, v]) => v !== '' && v != null))),
  };
  // (no HOA, or no master association: its dues are $0)
  if (home['HAS HOA'] === 'No') Object.assign(home, { 'HAS MASTER ASSOCIATION': 'No', 'HOA PRIMARY MONTHLY DUES': 0 });
  if (home['HAS MASTER ASSOCIATION'] === 'No') home['HOA MASTER MONTHLY DUES'] = 0;
  // (Buyer Breakdown and Flip: Redfin's dues are estimates; the rest have the Default Values' Estimated / Final)
  if (role !== 'SELLER') ['HOA PRIMARY MONTHLY DUES', 'HOA MASTER MONTHLY DUES'].forEach(c => { if (c in home && home[c] !== 0) home[c + ' STATUS'] = 'Estimated'; });
  if (role === 'SELLER') {
    Object.assign(home, { 'HOA PRIMARY MONTHLY DUES STATUS': 'Final', 'HOA MASTER MONTHLY DUES STATUS': 'Final',
      'CLIENT ANSWERED': CLIENT_LOCK_FIELDS.filter(c => c in home).join(' | ') });
  }

  // Everything else: the Default Values, then the preferences
  const group = role === 'FLIPPER' ? 'FLIP' : role;
  // (no HOA: none of its settings; no master association: none of the master's)
  const noMaster = home['HAS HOA'] === 'No' || home['HAS MASTER ASSOCIATION'] === 'No';
  const fields = defaultFields(group).concat(PREFERENCES[role]).filter(f => (home['HAS HOA'] !== 'No' || !/^(HAS )?HOA |^HAS MASTER ASSOCIATION$/.test(f.key))
    && (!noMaster || !/^(HAS )?HOA MASTER /.test(f.key)));
  const answers = { ...withStarts(defaultFields(group), savedJson_(saved[group]), lists), ...preferences.values };
  const today = new Date();
  const on = days => new Date(today.getFullYear(), today.getMonth(), today.getDate() + days);
  const values = {};
  fields.forEach(f => columnsOf(f).forEach(c => {
    const kind = PAGE_SETTING_FIELDS[c] || PAGE_SETTING_FIELDS[c.replace(/^SALE /, '')];
    if (!kind) return;
    let v = ['None', 'Usual'].includes(answers[c]) ? '' : answers[c] ?? '';
    // (one of a percent and a dollar amount: the other is 0)
    if (f.kind === 'both' && v === '' && columnsOf(f).some(x => answers[x])) v = '0';
    // (a percent or a dollar amount: only the type's)
    if (f.kind === 'either') { const type = eitherType(x => answers[x], f.key); v = c.endsWith(' TYPE') ? type : c.endsWith(' ' + type) ? v : ''; }
    // (a Flip has no sale price yet)
    if (f.kind === 'amount') v = dollars(v, c.startsWith('SALE ') ? 0 : price);
    values[c] = f.kind === 'days' && v !== '' ? on(Number(v)) : cleanSetting_(kind, v) ?? '';
  }));
  // A Seller Net's sale: its Offer Acceptance Date is the Days On Market after the List Date (blank without both)
  if (role === 'SELLER') {
    const list = values['LIST DATE'], dom = String(answers['DAYS ON MARKET'] ?? '').trim();
    values['OFFER ACCEPTANCE DATE'] = list instanceof Date && dom !== '' ? new Date(list.getFullYear(), list.getMonth(), list.getDate() + Number(dom)) : '';
  }
  ['', 'SALE '].forEach(side => {
    if (values[side + 'BUYER LOAN PRODUCT'] === 'Cash') Object.assign(values, { [side + 'BUYER LOAN PRODUCT']: '', [side + 'BUYER FINANCING']: 'Cash' });
  });
  if (role !== 'SELLER') {
    const product = (await rows('loanProducts')).find(p => String(p['LOAN PRODUCT NAME'] || '').trim() === values['RETAIL LOAN PRODUCT NAME']);
    const [entityType, entityName] = entityOf_(answers['BUYER ENTITY']);
    Object.assign(values, { 'CASH PURCHASE': values['RETAIL LOAN PRODUCT NAME'] === 'Cash', 'RETAIL LOAN PRODUCT NAME': product ? values['RETAIL LOAN PRODUCT NAME'] : '',
      'RETAIL LOAN PRODUCT ID': product ? String(product['ACCOUNT ID'] || '').trim() : '', 'BUYER ENTITY TYPE': entityType, 'BUYER ENTITY NAME': entityName,
      [PAGE_LENDER_COLUMN]: answers[PAGE_LENDER_COLUMN] === 'None' ? '' : answers[PAGE_LENDER_COLUMN] || '' });
    if (home['HAS POOL'] === false) values['HOME INSPECTOR POOL'] = false;
  }
  // (no title company: the old rates)
  if (!values['TITLE COMPANY']) Object.assign(values, { 'ESCROW FEE RATE': 0.002, 'OWNERS TITLE RATE': 0, 'ALTA TITLE RATE': 0.004 });
  if (role === 'FLIPPER') values['SALE TITLE COMPANY'] = values['TITLE COMPANY'];
  Object.assign(values, where, home, { 'PAGE TYPE': type, 'PURCHASE PRICE': price, 'WHO PAYS DISCLOSURE FEE': 'Seller', 'VERSION TITLE': 'Initial Version', 'VERSION DATE': on(0),
    ...(role === 'BUYER' ? {} : { 'LISTING STATUS': role === 'SELLER' ? 'Nurturing' : 'Searching' }) });

  // The people: the client and their co-buyers, then the collaborators
  const main = role === 'SELLER' ? 'Seller' : 'Purchaser';
  const co = idsOf_(answers['CO-BUYERS']).filter(x => x !== clientId);
  const people = [clientId, ...co].map(id => ({ id, type: main })).concat(idsOf_(answers['COLLABORATORS']).filter(x => x !== clientId && !co.includes(x)).map(id => ({ id, type: 'Collaborator' })));
  people.slice(0, PAGE_PEOPLE_COLUMNS.length).forEach((p, i) => { values[PAGE_PEOPLE_COLUMNS[i]] = p.id; values[PAGE_ROLE_COLUMNS[i]] = p.type; });
  if (people.length > PAGE_PEOPLE_COLUMNS.length) values[PAGE_MORE_COLLABORATORS] = JSON.stringify(people.slice(PAGE_PEOPLE_COLUMNS.length).map(p => p.id));

  const pageId = await withLock('pages', async () => {
    const next = String(await nextPageId_());
    values['PAGE ID'] = next;
    await add('pages', values, next);
    return next;
  });
  if (!isAdmin) {
    const blank = [['PROPERTY TYPE', 'Property Type'], ['BEDS', 'Beds'], ['BATHS', 'Baths'], ['SQFT', 'Sqft'], ['YEAR BUILT', 'Year Built'], ['YEARLY TAXES', 'Yearly Taxes'], ['HAS HOA', 'HOA'],
      ['HOA PRIMARY MONTHLY DUES', 'HOA Primary Dues'], ['HOA MASTER MONTHLY DUES', 'HOA Master Dues'], ['HAS POOL', 'Pool'], ['SEWER SYSTEM', 'Sewer'], ['CENSUS DESIGNATION', 'Census Designation']].filter(([c]) => home[c] === '').map(([, label]) => label)
      .concat(role === 'SELLER' && answered['LOAN TYPE'] !== 'No Loan' ? ['Original Loan Amount', 'Original Loan Date'] : [], role === 'FLIPPER' ? ['Sale Price'] : [], role === 'BUYER' && !price ? ['Purchase Price'] : [],
        blankFields(fields.filter(f => !f.optional && !f.personal && !(f.key in home)), checkFields(fields, answers, lists).values).map(f => (f.key.startsWith('SALE ') && f.key !== 'SALE TYPE' ? 'Sale: ' : '') + f.label));
    // (a default or generic preference the client's own loan doesn't allow)
    const limits = fields.map(f => [f, limitOf(f, c => answers[c] || '', lists)]).filter(([f, limit]) => limit && limit.broken(answers[f.key] || '')).map(([f, limit]) => f.label + ': ' + limit.text);
    await tellAdmins(pageId, 'added a ' + type + ' page. ' + limits.map(x => x + ' ').join('') + (blank.length ? 'Still blank: ' + [...new Set(blank)].join(', ') + '.' : 'Nothing is blank.'));
  }
  return { ok: true, pageId };
}

// A PAGES row for pages.html. Only people listed on the page get it; anyone else is told it doesn't exist.
// The PAGE TYPE column decides what else is sent along.
async function pageData_(id, account, pageId) {
  if (!String(pageId || '').trim()) return { ok: false, error: 'missing_page' };
  const found = await findPage_(pageId);
  // (a trashed page can't be opened, by anyone, until it's restored)
  if (!found || !canSeePage_(found.row, id, account) || isTrashed_(found.row)) return { ok: false, error: 'page_not_found' };
  if (pageTypeOf_(found.row) === 'flip' && flipList_(found.row, 'FLIP TRANSACTIONS').some(t => t && t.CATEGORY === 'Rehab Cost')) {
    await moveRehabCosts_(found.row);
    found.row = (await findPage_(pageId)).row;
  }
  const page = found.row;
  const isAdmin = isAdmin_(account);

  const result = {
    ok: true,
    page,
    pageType: String(page['PAGE TYPE'] || '').trim(),
    isAdmin,
    viewerId: id,
    // Admins get the account list for the access pickers
    accounts: isAdmin ? await accountChoices_() : null,
  };
  if (['buyer breakdown', 'flip'].includes(result.pageType.toLowerCase())) await addBuyerBreakdownData_(result, page);
  // Seller Net: each seller's Professions & Groups and when they owned property (dates only), for a title company's
  // escrow and owner's policy discounts. Kept apart from "clients" so the buyer's side never counts the sellers.
  if (result.pageType.toLowerCase() === 'seller net') {
    result.sellers = (await pageClients_(page)).filter(p => p.type !== 'Collaborator').map(({ id, groups, owned }) => ({ id, groups, owned }));
  }
  // Buyer Breakdown and Seller Net: every title company's filed rates (they're public filings)
  if (['buyer breakdown', 'seller net', 'flip'].includes(result.pageType.toLowerCase())) {
    try {
      // (the offices and their escrow officers' contacts: admins only, for Offer Settings)
      result.titleCompanies = (await titleCompanyList_()).map(({ notes, order, offices, ...c }) => (result.isAdmin ? { ...c, offices } : c));
    } catch (err) {
      console.error(err);
      result.titleCompanies = [];
    }
  }
  // Seller Net: every version the viewer can see (this one included), for the version dropdown
  if (result.pageType.toLowerCase() === 'seller net') {
    // The buyer's side of the escrow breakdown: the loan products and today's rate, like a Buyer Breakdown
    result.loanProducts = await rebaseProducts_(await rows('loanProducts'));
    result.interestRate = (await rows('settings')).find(r => r._id === 'interestRate') || null;
    result.miSettings = await miSettingsRow_();
    result.versions = (await sellerNetVersions_(page)).filter(p => !isTrashed_(p) && (isAdmin || isOnPage_(p, id))).map(p => ({ page: p }));
  }
  // The Commission Split card's agent split and brokerage flat fee (a Commission Credit To Client, on any page, is at most the
  // agent's split less the fee, and its % is a share of that), null when not set. Everyone on the page gets them: their
  // credit is figured from them.
  const split = (await commissionSplitRow_()) || {};
  const known = v => (v === undefined || v === '' || v === null ? null : Number(v));
  result.agentSplit = known(split['AGENT SPLIT']);
  result.brokerageFlatFee = known(split['BROKERAGE FLAT FEE']);
  return result;
}

// Home page lists. Everyone: the Buyer Breakdown pages with this account in one of its ACCOUNT ID columns.
// Admins also get every BUYER account and every Buyer Breakdown page (with who is on it) for the "My Clients" card.
// Newest pages come first.
async function myPagesData_(id, account) {
  const allPages = await rows('pages');
  // Newest first (trashed pages aren't listed: admins see them in the Trash card)
  const pagesOfType = type => allPages
    .filter(p => String(p['PAGE ID'] || '').trim() && String(p['PAGE TYPE'] || '').trim().toLowerCase() === type && !isTrashed_(p))
    .slice().reverse();
  const pages = pagesOfType('buyer breakdown');
  const summary = p => ({
    id: String(p['PAGE ID']).trim(),
    street: String(p['STREET ADDRESS'] || '').trim(),
    city: String(p['CITY'] || '').trim(),
    state: String(p['STATE'] || '').trim(),
    zip: String(p['ZIP'] || '').trim(),
    versionDate: String(p['VERSION DATE'] || '').trim(),
  });
  const accounts = await rows('accounts');
  const result = { ok: true, pages: pages.filter(p => isOnPage_(p, id)).map(summary) };
  // The Flips card: this account's "Flip" pages (the card itself is only shown to FLIPPER accounts)
  result.flipPages = pagesOfType('flip').filter(p => isOnPage_(p, id)).map(summary);
  // The Seller Net Sheets card: this account's "Seller Net" pages (the card itself is only shown to SELLER accounts)
  result.sellerNetPages = pagesOfType('seller net').filter(p => isOnPage_(p, id)).map(summary);
  // Lenders' "My Buyers": the BUYER accounts on the Buyer Breakdowns this lender is on, and those pages
  if (hasRole_(account, 'LENDER')) {
    const lenderPages = pages.filter(p => isOnPage_(p, id));
    const onLenderPages = {};
    lenderPages.forEach(p => {
      PAGE_PEOPLE_COLUMNS.map(c => phoneToId_(p[c])).concat(moreCollaborators_(p)).forEach(pid => { if (pid && pid !== id) onLenderPages[pid] = true; });
    });
    result.lenderBuyers = accounts
      .filter(r => hasRole_(r, 'BUYER') && onLenderPages[phoneToId_(r['ACCOUNT ID'])])
      .map(r => ({ id: phoneToId_(r['ACCOUNT ID']), name: fullName_(r) }))
      .sort((a, b) => (a.name || a.id).localeCompare(b.name || b.id));
    result.lenderBuyerPages = lenderPages.map(p => {
      const page = summary(p);
      page.people = PAGE_PEOPLE_COLUMNS.map(c => phoneToId_(p[c])).concat(moreCollaborators_(p)).filter(String);
      return page;
    });
    // "My Loan Products": this lender's LOAN_PRODUCTS rows and the questions the form asks
    result.myLoanProducts = await rebaseLenderProducts_(await lenderLoanProducts_(id));
    result.loanProductFields = loanProductFields_(await columns('loanProducts'), await todayRates_(), await miSettingsRow_());
  }
  // (for the flip map's Start A Flip)
  result.me = { id, flipper: hasRole_(account, 'FLIPPER') };
  // New Property: whose preferences it's still waiting on (an admin: every client's)
  result.notReady = await notReady_(isAdmin_(account) ? accounts : [account]);
  if (isAdmin_(account)) {
    // (for the New Task form)
    result.accounts = (await accountChoices_()).map(a => ({ id: a.id, name: a.name }));
    // Every account with a role, by name
    const withRole = role => accounts
      .filter(r => hasRole_(r, role))
      .map(r => ({ id: phoneToId_(r['ACCOUNT ID']), name: fullName_(r) }))
      .filter(b => b.id)
      .sort((a, b) => (a.name || a.id).localeCompare(b.name || b.id));
    // Pages with who is on them
    const withPeople = p => {
      const page = summary(p);
      page.people = PAGE_ACCESS_COLUMNS.map(c => phoneToId_(p[c])).filter(String);
      return page;
    };
    result.buyers = withRole('BUYER');
    result.buyerPages = pages.map(withPeople);
    // My Clients: every SELLER account and every Seller Net page
    result.sellers = withRole('SELLER');
    result.sellerPages = pagesOfType('seller net').map(withPeople);
    // My Clients: every FLIPPER account and every Flip page
    result.flippers = withRole('FLIPPER');
    result.flipperPages = pagesOfType('flip').map(withPeople);
    result.landlords = withRole('LANDLORD');
    // (left out of the My Clients menu, not of the forms)
    result.inactive = accounts.filter(r => !clientValues_(r)['ACTIVE']).map(r => phoneToId_(r['ACCOUNT ID']));
    // The Trash card: every trashed page (newest trash first), with who is on it, its type and version, when it was
    // trashed, and its versions' group (pages trashed together restore together)
    const dayText = v => (v instanceof Date ? (v.getMonth() + 1) + '/' + v.getDate() + '/' + v.getFullYear() : String(v || '').trim());
    result.trashedPages = allPages.filter(p => String(p['PAGE ID'] || '').trim() && isTrashed_(p)).map(p => Object.assign(withPeople(p), {
      type: String(p['PAGE TYPE'] || '').trim(),
      versionTitle: String(p['VERSION TITLE'] || '').trim(),
      trashedDate: dayText(p['TRASHED DATE']),
      group: hasListing_(p) ? versionKey_(p) : String(p['PAGE TYPE'] || '').trim().toLowerCase() + '#' + addressKey_(p),
    })).reverse();
    // (anyone on a trashed page, by name, for the Trash card's dropdown)
    const onTrash = new Set(result.trashedPages.flatMap(p => p.people));
    result.trashPeople = accounts.map(r => ({ id: phoneToId_(r['ACCOUNT ID']), name: fullName_(r) })).filter(a => a.id && onTrash.has(a.id))
      .sort((a, b) => (a.name || a.id).localeCompare(b.name || b.id));
    // Links are extra: if they can't be read, the page lists still load
    try {
      result.links = await adminLinks_();
    } catch (linksErr) {
      console.error(linksErr);
      result.links = null;
    }
  }
  return result;
}

// A loan product's answers, checked: { clean } or { error, field }. Every answer is required (the extra text columns
// aren't), except that a Down Payment Assistance product needs only LOAN_DPA_FIELDS and the questions its answers call for
// (dpaAsked_; the rest are saved blank), and any other product's DPA_ONLY_FIELDS are blank. Any other product is also asked
// whether it's for certain professions / groups (GROUP SPECIFIC) and, if so, which (ELIGIBLE GROUPS; else blank).
// Mortgage insurance follows the product type: MI QUOTES only for a Conventional product, or a Jumbo or Non-Conforming one
// with guidelines (NO MI GUIDELINES FALSE), else blank; NO MI GUIDELINES is asked only of Jumbo and Non-Conforming (else
// FALSE).
function cleanLoanProduct_(fields, submitted) {
  const type = String(submitted['PRODUCT TYPE'] || '').trim().toLowerCase();
  // A Hard Money Loan: only its own questions (the rest blank; GROUP SPECIFIC and SILENT SECOND no)
  if (type === LOAN_HM.toLowerCase()) {
    const asked = LOAN_HM_FIELDS.concat(hmAsked_(c => submitted[c]));
    const clean = {};
    for (const f of fields) {
      if (f.col === 'GROUP SPECIFIC' || f.col === 'SILENT SECOND') { clean[f.col] = false; continue; }
      if (!asked.includes(f.col)) { clean[f.col] = ''; continue; }
      const value = cleanSetting_(f.kind, submitted[f.col]);
      if (value === null || (value === '' && f.section !== 'Other' && !HM_OPTIONAL_FIELDS.includes(f.col))) return { error: 'invalid_value', field: f.col };
      // (a term, the rate, a round-to amount and the LTC / LTAIV / LTARV limits can't be 0)
      if (['LOAN TERM MONTHS', 'INTEREST RATE', 'ROUND TO', 'MAX LTAIV', 'MAX LTC', 'MAX LTARV'].includes(f.col) && !(Number(value) > 0)) {
        return { error: 'invalid_value', field: f.col };
      }
      clean[f.col] = value;
    }
    return { clean };
  }
  const dpa = type === LOAN_DPA.toLowerCase();
  const jumboLike = type === 'jumbo' || type === 'non-conforming';
  const noGuidelines = jumboLike && /^true$/i.test(String(submitted['NO MI GUIDELINES'] || '').trim());
  const miAsked = { 'MI QUOTES': type === 'conventional' || (jumboLike && !noGuidelines), 'NO MI GUIDELINES': jumboLike };
  const dpaAsked = dpa ? LOAN_DPA_FIELDS.concat(dpaAsked_(c => submitted[c])) : null;
  const clean = {};
  for (const f of fields) {
    if (HM_ONLY_FIELDS.includes(f.col)) { clean[f.col] = ''; continue; }
    if (!dpa && f.col in miAsked && !miAsked[f.col]) { clean[f.col] = f.col === 'NO MI GUIDELINES' ? false : ''; continue; }
    if (!dpa && DPA_ONLY_FIELDS.includes(f.col)) { clean[f.col] = ''; continue; }
    if (!dpa && f.col === 'ELIGIBLE GROUPS' && !/^true$/i.test(String(submitted['GROUP SPECIFIC'] || '').trim())) { clean[f.col] = ''; continue; }
    const asked = !dpa || dpaAsked.includes(f.col);
    const value = asked ? cleanSetting_(f.kind, submitted[f.col]) : '';
    if (value === null || (value === '' && asked && f.section !== 'Other')) return { error: 'invalid_value', field: f.col };
    if (dpa && asked && DPA_OVER_ZERO.includes(f.col) && !(Number(value) > 0)) return { error: 'invalid_value', field: f.col };
    clean[f.col] = value;
  }
  return { clean };
}

// --- Today's interest rate, from Mortgage News Daily ---
// Cloud Scheduler calls checkTodayRate every 15 minutes on weekdays, 9 AM to midnight Eastern (see index.js), and an admin
// can run it from the API (adminCheckRate). Once today's rates are saved it does nothing more that day. Otherwise it
// reads MND's index table (lib/mnd-rate.js) and, when its newest row is today's (Eastern), saves that day's 30 year
// rates (settings interestRate): each RATE_BASES column (TODAY INTEREST RATE: the 30 year fixed, for Conventional;
// TODAY FHA RATE, TODAY VA RATE, TODAY JUMBO RATE) and the one before it (PREVIOUS ...), with RATE DATE (the MND day,
// YYYY-MM-DD), RATE SOURCE and RATE UPDATED AT, and every product's rate that day in rateHistory (document ID: the
// date). A flat day (the same rate as yesterday) still counts: the row's date says it's been updated. A day saved
// before the FHA / VA / Jumbo rates were (one of them blank) is read again to fill them in.
const isoDate_ = v => { const s = String(v || '').trim(); const m = s.match(/^(\d{1,2})\/(\d{1,2})\/(\d{4})$/); return m ? m[3] + '-' + m[1].padStart(2, '0') + '-' + m[2].padStart(2, '0') : s; };
const positive_ = v => { const n = Number(v); return isFinite(n) && n > 0 ? n : null; };
export async function checkTodayRate(now = new Date()) {
  const today = easternDate(now);
  const setting = (await rows('settings')).find(r => r._id === 'interestRate') || null;
  const storedDate = setting ? isoDate_(setting['RATE DATE']) : '';
  const complete = setting && RATE_BASES.every(b => positive_(setting[b.column]) !== null);
  if (storedDate === today && complete) return { ok: true, status: 'done', date: today, rate: Number(setting['TODAY INTEREST RATE']) };
  let index = null;
  try { index = await fetchMndIndex(); } catch (err) { console.error('MND rate check', err); }
  // (filling in today's missing rates: as if nothing were saved today)
  const step = rateCheckStep(complete ? storedDate : '', index, today);
  if (step !== 'save') return { ok: true, status: step, today, newest: index ? index.date : null };
  const rate = index.rates[MND_MAIN_PRODUCT];
  // MND's table has about a month of days: any rateHistory doesn't have yet are added (old quote sheets are measured
  // against their own type's rate from it; see rebaseQuotes_)
  const pastDays = await rows('rateHistory');
  const have = new Set(pastDays.map(r => r._id));
  for (const d of index.days || []) {
    if (d.date >= today || have.has(d.date)) continue;
    const doc = { DATE: d.date };
    Object.keys(d.rates).forEach(k => { doc[historyKey(k)] = d.rates[k]; });
    try { await add('rateHistory', doc, d.date); pastDays.push(Object.assign({ _id: d.date }, doc)); } catch (err) { console.error('rateHistory backfill', d.date, err); }
  }
  // Each rate before today's: the saved one (from an earlier day), else the newest earlier day in rateHistory
  const earlier = pastDays.filter(r => /^\d{4}-\d{2}-\d{2}$/.test(r._id) && r._id < today).sort((a, b) => b._id.localeCompare(a._id))[0] || null;
  const fields = {
    'RATE DATE': today, 'RATE SOURCE': 'Mortgage News Daily', 'RATE UPDATED AT': now.toLocaleString('en-US', { timeZone: 'America/New_York' }) + ' ET',
    // (the same moment, for showing in any time zone)
    'RATE UPDATED ISO': now.toISOString(),
  };
  RATE_BASES.forEach(b => {
    const value = positive_(index.rates[b.product]);
    // (a product missing from the table keeps its saved rate)
    if (value === null) return;
    const before = storedDate !== today && setting ? positive_(setting[b.column]) : null;
    const previous = before !== null ? before : storedDate === today && setting && positive_(setting[b.previous]) !== null ? positive_(setting[b.previous])
      : earlier ? positive_(earlier[historyKey(b.product)]) : null;
    fields[b.column] = value;
    fields[b.previous] = previous !== null ? previous : '';
  });
  if (setting) await update('settings', 'interestRate', fields); else await add('settings', fields, 'interestRate');
  // (field names without dots: "30 Yr. Fixed" is saved as "30 YR FIXED")
  const history = { DATE: today };
  Object.keys(index.rates).forEach(k => { history[historyKey(k)] = index.rates[k]; });
  // (a day already saved, filling in its other rates, is updated: an update can't name a field with a "/", like
  // "7/6 SOFR ARM", so that one stays as it was saved)
  const updatable = Object.fromEntries(Object.entries(history).filter(([k]) => !/[~*/[\]]/.test(k)));
  if (have.has(today)) await update('rateHistory', today, updatable);
  else { try { await add('rateHistory', history, today); } catch (err) { await update('rateHistory', today, updatable); } }
  return { ok: true, status: 'saved', date: today, rate, previous: fields['PREVIOUS INTEREST RATE'] || null,
    rates: Object.fromEntries(RATE_BASES.map(b => [b.base, fields[b.column] || null])) };
}

// The Settings page's Today's Interest Rate card: the saved rate (and the one before it), the MND day it's for, when it
// was saved, where the scheduled checks stand (see rateSchedule in lib/mnd-rate.js) and the last 5 days' rates
async function rateStatus_(now = new Date()) {
  const setting = (await rows('settings')).find(r => r._id === 'interestRate') || null;
  const get = c => (setting ? setting[c] : '');
  const n = c => { const v = Number(get(c)); return isFinite(v) && v > 0 ? v : null; };
  const date = isoDate_(get('RATE DATE'));
  const iso = String(get('RATE UPDATED ISO') || '').trim();
  const updated = iso ? new Date(iso) : easternTextToDate(get('RATE UPDATED AT'));
  const s = rateSchedule(now, date);
  // (each day: every kind of loan's rate that day)
  const recent = (await rows('rateHistory')).filter(r => /^\d{4}-\d{2}-\d{2}$/.test(r._id) && positive_(r['30 YR FIXED']) !== null)
    .sort((a, b) => b._id.localeCompare(a._id)).slice(0, 5)
    .map(r => ({ date: r._id, rate: Number(r['30 YR FIXED']), rates: Object.fromEntries(RATE_BASES.map(b => [b.base, positive_(r[historyKey(b.product)])])) }));
  return { ok: true, rate: n('TODAY INTEREST RATE'), previous: n('PREVIOUS INTEREST RATE'), date, source: get('RATE SOURCE') || '',
    // Every kind of loan's rate: [{ base ('Conventional', 'FHA'...), product (MND's name), rate, previous }]
    rates: RATE_BASES.map(b => ({ base: b.base, product: b.product, rate: n(b.column), previous: n(b.previous) })),
    sourceUrl: MND_INDEX_URL, updatedAt: updated && !isNaN(updated) ? updated.toISOString() : null,
    state: s.state, today: s.today, nextCheck: s.nextCheck.toISOString(), windowStart: s.windowStart.toISOString(), windowEnd: s.windowEnd.toISOString(), recent };
}

// Today's rate for each kind of loan (settings interestRate): { Conventional: 0.0746, FHA: 0.0704, ... }, each null when
// it isn't saved (Conventional's is TODAY INTEREST RATE)
async function todayRates_() {
  const r = (await rows('settings')).find(s => s._id === 'interestRate') || {};
  return Object.fromEntries(RATE_BASES.map(b => [b.base, positive_(r[b.column])]));
}
// Today's interest rate (Conventional's: TODAY INTEREST RATE, a decimal), or null
async function todayInterestRate_() {
  return (await todayRates_()).Conventional;
}
// Adds TODAY, BASE and DATE to a cleaned product's RATE QUOTES: the saved ones when the quotes haven't changed (old: the
// saved RATE QUOTES), else today's rate for the product's type (type: its PRODUCT TYPE; see RATE_BASES: FHA, VA and
// Jumbo have their own, any other type Conventional's, as does a type whose rate isn't saved yet), which one that is
// (BASE) and today's date (Arizona, YYYY-MM-DD), so each quote's markup is measured against that rate on the day it was
// quoted, and the pages price it from the same kind of rate. old null: always today's (a quote sheet submitted today).
// A sheet from before BASE was saved was measured against Conventional's.
async function stampRateQuotes_(clean, old, type) {
  if (!clean['RATE QUOTES']) return null;
  const v = JSON.parse(clean['RATE QUOTES']);
  let before = null;
  try { before = old ? JSON.parse(old) : null; } catch (e) { before = null; }
  const same = before && Array.isArray(before.QUOTES) && before.QUOTES.length === 27 && isFinite(Number(before.TODAY)) && Number(before.TODAY) > 0
    && before.QUOTES.every((q, i) => Math.abs(Number(q) - v.QUOTES[i]) < 1e-9);
  let today, base;
  if (same) { today = Number(before.TODAY); base = before.BASE || ''; }
  else {
    const rates = await todayRates_();
    base = rateBaseOfType(type);
    if (!rates[base]) base = 'Conventional';
    today = rates[base];
  }
  if (!today) return 'no_today_rate';
  const date = same ? String(before.DATE || '') : new Date().toLocaleDateString('en-CA', { timeZone: 'America/Phoenix' });
  clean['RATE QUOTES'] = JSON.stringify(Object.assign({ QUOTES: v.QUOTES, TODAY: today }, base ? { BASE: base } : {}, date ? { DATE: date } : {}));
  return null;
}
// For showing products: a quote sheet from before BASE (measured against Conventional's rate) for an FHA, VA or Jumbo
// product, measured against that type's own rate instead, so it's priced from it. Its TODAY moves by how far that type's
// rate was from the 30 year fixed the day it was quoted (from rateHistory: the day whose 30 year fixed was its TODAY, or
// without one, the newest day on or before its DATE, within a week; so a TODAY that was MND's rate becomes exactly that
// type's rate that day, and one entered by hand moves by that day's difference). A sheet with no such day (quoted
// before the history), or a type whose rate isn't saved yet, stays on Conventional's. Nothing is saved.
// ctx: rateBaseContext_(). → the product's values (a copy when changed)
async function rateBaseContext_() {
  const history = (await rows('rateHistory')).filter(r => /^\d{4}-\d{2}-\d{2}$/.test(r._id)).sort((a, b) => b._id.localeCompare(a._id));
  return { rates: await todayRates_(), history };
}
function rebaseQuotes_(values, ctx) {
  const raw = values && values['RATE QUOTES'];
  if (!raw) return values;
  let v;
  try { v = typeof raw === 'string' ? JSON.parse(raw) : raw; } catch (e) { return values; }
  if (!v || v.BASE || !(Number(v.TODAY) > 0)) return values;
  const base = rateBaseOfType(values['PRODUCT TYPE']);
  const b = RATE_BASES.find(x => x.base === base);
  if (base === 'Conventional' || !ctx.rates[base]) return values;
  const date = /^\d{4}-\d{2}-\d{2}$/.test(String(v.DATE || '')) ? v.DATE : '';
  if (!date) return values;
  const weekBefore = new Date(new Date(date + 'T12:00:00Z').getTime() - 7 * 864e5).toISOString().slice(0, 10);
  const days = ctx.history.filter(r => r._id <= date && r._id >= weekBefore && positive_(r['30 YR FIXED']) !== null && positive_(r[historyKey(b.product)]) !== null);
  const day = days.find(r => Math.abs(Number(r['30 YR FIXED']) - Number(v.TODAY)) < 1e-6) || days[0];
  if (!day) return values;
  const today = Number(v.TODAY) + Number(day[historyKey(b.product)]) - Number(day['30 YR FIXED']);
  const converted = Object.assign({}, v, { TODAY: Math.round(today * 1e6) / 1e6, BASE: base });
  return Object.assign({}, values, { 'RATE QUOTES': JSON.stringify(converted) });
}
async function rebaseProducts_(list) {
  const ctx = await rateBaseContext_();
  return list.map(p => rebaseQuotes_(p, ctx));
}
// (a lender's products: [{ row, values, docId }])
async function rebaseLenderProducts_(list) {
  const ctx = await rateBaseContext_();
  return list.map(p => Object.assign({}, p, { values: rebaseQuotes_(p.values, ctx) }));
}

// The quote sheet: a product's 27 quotes (RATE QUOTES), 4 buydown quotes (BUYDOWN QUOTES) and, for a product type with
// mortgage insurance quotes, its 27 annual premiums (MI QUOTES). It's submitted all at once (a save with body.quotesOnly)
// and then locked: a product's normal save keeps the saved sheet (premiums included), and only a new sheet (a requote,
// again with quotesOnly) replaces it.
const quoteSheetLocked_ = values => !!(values && cleanSetting_('quotes', values['RATE QUOTES']) && cleanSetting_('buydown', values['BUYDOWN QUOTES']));
function keepQuoteSheet_(submitted, old) {
  if (!quoteSheetLocked_(old)) return;
  submitted['RATE QUOTES'] = old['RATE QUOTES'];
  submitted['BUYDOWN QUOTES'] = old['BUYDOWN QUOTES'];
  // (a product whose type has no premiums has its MI QUOTES blanked by cleanLoanProduct_)
  submitted['MI QUOTES'] = old['MI QUOTES'];
}
// A submitted sheet for a saved product (old: its values): the rates and buydown rates (both required) and the premiums
// (when sent: blank for a type without them), checked; the rates stamped with today's rate and date
async function quoteSheet_(submitted, old) {
  if (!old) return { error: 'not_found' };
  const clean = {};
  for (const [col, kind] of [['RATE QUOTES', 'quotes'], ['BUYDOWN QUOTES', 'buydown']]) {
    const v = cleanSetting_(kind, submitted && submitted[col]);
    if (!v) return { error: 'invalid_value' };
    clean[col] = v;
  }
  // (a sheet sent without the premiums, by a page from before they were part of it, leaves the saved ones alone)
  if (submitted && 'MI QUOTES' in submitted) {
    const mi = cleanSetting_('miQuotes', submitted['MI QUOTES']);
    if (mi === null) return { error: 'invalid_value' };
    clean['MI QUOTES'] = mi;
  }
  const stampError = await stampRateQuotes_(clean, null, old['PRODUCT TYPE']);
  return stampError ? { error: stampError } : { clean };
}

// The questions for a LOAN_PRODUCTS row: LOAN_PRODUCT_FIELDS, then any other column as text (not ACCOUNT ID or LENDER NAME)
// (RATE QUOTES also carries todays: today's rate for each kind of loan, { Conventional, FHA, VA, Jumbo } (see
// todayRates_), and today: Conventional's, for the form's markup tables; MI QUOTES carries mi: the
// mortgage insurance settings, for its upfront premium tables)
function loanProductFields_(headers, todays, mi) {
  const today = todays ? todays.Conventional : undefined;
  const known = { 'LENDER NAME': true, 'OTHER FEE': true, 'POINT RATE BUYDOWN AMOUNT': true, 'PMI LTV THRESHOLD': true, 'LOAN PRODUCT PMI RATE': true, 'INCOME LIMIT': true,
    // (the old lender credit and census credit columns: LENDER CREDITS replaced them)
    'LENDER CREDIT % OF PURCHASE PRICE': true, 'LENDER CREDIT % OF LOAN AMOUNT': true, 'LENDER CREDIT FLAT $': true, 'ADDITIONAL LENDER CREDIT': true };
  ['LOW', 'MODERATE', 'MIDDLE', 'UPPER'].forEach(d => { known['CENSUS CREDIT ' + d] = true; known['CENSUS CREDIT % ' + d] = true; });
  ['0%-5%', '5%-10%', '10%-20%', '20%+'].forEach(d => { known['PREPAID MORTGAGE INSURANCE RATE ' + d + ' DOWN'] = true; });
  LOAN_PRODUCT_FIELDS.forEach(f => { known[f.col] = true; });
  ['<600', '600-620', '620-640', '640-660', '660-680', '680-700', '700-720', '720-740', '740-760', '760-780', '780-800', '800+']
    .forEach(s => { ['PAR RATE CREDIT SCORE ', 'MAX DTI CREDIT SCORE ', 'MAX DTI HOUSING ONLY CREDIT SCORE '].forEach(p => { known[p + s] = true; }); });
  return LOAN_PRODUCT_FIELDS.map(f => (f.col === 'RATE QUOTES' ? Object.assign({ today, todays: todays || null }, f) : f.col === 'MI QUOTES' ? Object.assign({ mi: mi || null }, f) : f)).concat(headers
    .map(h => String(h).trim().toUpperCase())
    .filter(h => h && h !== 'ACCOUNT ID' && !known[h])
    .map(h => ({ section: 'Other', col: h, kind: 'text' })));
}

// This lender's LOAN_PRODUCTS rows (ACCOUNT ID is theirs, or LENDER NAME is their LENDER BANK): each one's row number
// (_order) and its values as text
async function lenderLoanProducts_(id) {
  const me = (await rows('accounts')).find(r => phoneToId_(r['ACCOUNT ID']) === id);
  const bank = lenderKey_(me ? me['LENDER BANK'] : '');
  return (await rows('loanProducts')).filter(r => phoneToId_(r['ACCOUNT ID']) === id || (bank && lenderKey_(r['LENDER NAME']) === bank)).map(r => {
    const product = {};
    Object.keys(r).forEach(h => { const key = h.trim().toUpperCase(); if (key && key !== 'ACCOUNT ID') product[key] = r[h]; });
    return { row: r._order, values: product, docId: r._id };
  });
}

// Lenders only: saves one of their own LOAN_PRODUCTS rows (body.row, its row number), or adds a new one (no row).
// body.values: { column: value } for every question; each is checked like a Settings value and none may be blank
// (except the extra text columns). A new product's LENDER NAME is the lender's bank on file (an existing one keeps its
// own), and SILENT SECOND is always TRUE. Returns the lender's products again.
async function saveLoanProduct_(id, account, body) {
  if (!hasRole_(account, 'LENDER')) return { ok: false, error: 'not_allowed' };
  const rowNumber = body.row ? Number(body.row) : 0;
  const submitted = Object.assign({}, body.values || {}, { 'SILENT SECOND': 'TRUE' });
  const bank = String(account['LENDER BANK'] || '').trim();
  if (!rowNumber && !bank) return { ok: false, error: 'no_lender_bank' };
  return withLock('loanProducts', async () => {
    const mine = await lenderLoanProducts_(id);
    const target = rowNumber ? mine.find(p => p.row === rowNumber) : null;
    if (rowNumber && !target) return { ok: false, error: 'not_found' };
    const products = async () => (await rebaseLenderProducts_(await lenderLoanProducts_(id))).map(p => ({ row: p.row, values: p.values }));
    if (body.quotesOnly) {
      const sheet = await quoteSheet_(body.values, target && target.values);
      if (sheet.error) return { ok: false, error: sheet.error };
      await update('loanProducts', target.docId, sheet.clean);
      return { ok: true, products: await products() };
    }
    keepQuoteSheet_(submitted, target && target.values);
    const checked = cleanLoanProduct_(loanProductFields_(await columns('loanProducts')), submitted);
    if (checked.error) return { ok: false, error: checked.error, field: checked.field };
    const clean = checked.clean;
    const stampError = await stampRateQuotes_(clean, target ? target.values['RATE QUOTES'] : null, clean['PRODUCT TYPE']);
    if (stampError) return { ok: false, error: stampError };
    // Pages pick a product by name, so one lender can't have two with the same name
    const name = String(clean['LOAN PRODUCT NAME']).toLowerCase();
    if (mine.some(p => p.row !== rowNumber && String(p.values['LOAN PRODUCT NAME'] || '').trim().toLowerCase() === name)) {
      return { ok: false, error: 'duplicate_name' };
    }
    if (target) await update('loanProducts', target.docId, clean);
    else await add('loanProducts', Object.assign({ 'ACCOUNT ID': id, 'LENDER NAME': bank }, clean));
    return { ok: true, products: await products() };
  });
}

// --- Lenders (settings.html, admins) ---
// A lender is a name (a lenders document: NAME). Its loan products are the loanProducts rows whose LENDER NAME is that
// name, and its linked lender accounts are the accounts whose LENDER BANK is that name (their My Loan Products card shows
// the lender's products). Names match without regard to case or extra spaces. A name used on a product or an account
// that has no lenders document still shows as a lender (saving it adds the document).
const lenderKey_ = v => String(v || '').trim().replace(/\s+/g, ' ').toLowerCase();
async function lenderList_() {
  const docs = await rows('lenders');
  const products = await rows('loanProducts');
  const accounts = (await rows('accounts')).filter(r => phoneToId_(r['ACCOUNT ID']));
  // (old quote sheets measured against their own type's rate: see rebaseQuotes_)
  const rateCtx = await rateBaseContext_();
  const byKey = new Map();
  const touch = (name, id) => {
    const key = lenderKey_(name);
    if (!key) return null;
    if (!byKey.has(key)) byKey.set(key, { id: '', name: String(name).trim().replace(/\s+/g, ' '), accounts: [], products: [] });
    const l = byKey.get(key);
    if (id && !l.id) { l.id = id; l.name = String(name).trim(); }
    return l;
  };
  docs.forEach(d => touch(d['NAME'], d._id));
  products.forEach(p => {
    const l = touch(p['LENDER NAME']);
    if (!l) return;
    const values = {};
    Object.keys(p).forEach(h => { const key = h.trim().toUpperCase(); if (key && key !== 'ACCOUNT ID') values[key] = p[h]; });
    l.products.push({ row: p._order, values: rebaseQuotes_(values, rateCtx) });
  });
  accounts.filter(a => hasRole_(a, 'LENDER')).forEach(a => {
    const l = touch(a['LENDER BANK']);
    if (l) l.accounts.push(phoneToId_(a['ACCOUNT ID']));
  });
  return [...byKey.values()].sort((a, b) => a.name.localeCompare(b.name));
}
async function lenders_(account) {
  if (!isAdmin_(account)) return { ok: false, error: 'not_admin' };
  const lenderAccounts = (await rows('accounts')).filter(r => hasRole_(r, 'LENDER') && phoneToId_(r['ACCOUNT ID']))
    .map(r => ({ id: phoneToId_(r['ACCOUNT ID']), name: fullName_(r) || phoneToId_(r['ACCOUNT ID']), bank: String(r['LENDER BANK'] || '').trim() }))
    .sort((a, b) => a.name.localeCompare(b.name));
  return { ok: true, lenders: await lenderList_(), lenderAccounts, miSettings: await miSettingsRow_(),
    loanProductFields: loanProductFields_(await columns('loanProducts'), await todayRates_(), await miSettingsRow_()) };
}
// The upfront mortgage insurance estimate's settings (settings mortgageInsurance; see MI_SETTINGS in
// /mortgage-insurance.js, which fills in a blank one with its default), or null
const MI_SETTING_LIMITS = { 'MI REMOVAL LTV': [0.5, 0.95], 'HOME APPRECIATION': [0, 0.2], 'MI MIN YEARS': [0, 30], 'MI DISCOUNT RATE': [0, 0.3] };
async function miSettingsRow_() {
  return (await rows('settings')).find(r => r._id === 'mortgageInsurance') || null;
}
// Admins (the Lenders card): saves those settings. body.values: { column: number } (decimals for the percents, whole
// years for MI MIN YEARS)
async function saveMiSettings_(account, body) {
  if (!isAdmin_(account)) return { ok: false, error: 'not_admin' };
  const given = body.values || {};
  const clean = {};
  for (const col of Object.keys(MI_SETTING_LIMITS)) {
    const raw = String(given[col] === undefined || given[col] === null ? '' : given[col]).trim();
    const n = Number(raw);
    const [lo, hi] = MI_SETTING_LIMITS[col];
    if (raw === '' || !isFinite(n) || n < lo || n > hi || (col === 'MI MIN YEARS' && !Number.isInteger(n))) return { ok: false, error: 'invalid_value', field: col };
    clean[col] = Math.round(n * 1e6) / 1e6;
  }
  if (await miSettingsRow_()) await update('settings', 'mortgageInsurance', clean);
  else await add('settings', clean, 'mortgageInsurance');
  return { ok: true, miSettings: await miSettingsRow_() };
}
// Andrew's account: the agent on every contract (its legal name, phone and email)
const AGENT_ACCOUNT_ID = '4806521330';
// The Brokerage & Commission card's brokerage and agent details for the contracts: { 'BROKERAGE NAME': ..., 'AGENT
// PHONE': '(480) 652-1330', ... } (blank ones left out). The street includes the suite.
async function agentValues_() {
  const s = (await commissionSplitRow_()) || {};
  const a = ((await findAccount_(AGENT_ACCOUNT_ID)) || {}).row || {};
  const t = v => String(v ?? '').trim();
  const d = AGENT_ACCOUNT_ID;
  const out = {
    'BROKERAGE NAME': t(s['BROKERAGE NAME']), 'BROKERAGE MLS CODE': t(s['BROKERAGE MLS CODE']),
    'BROKERAGE STREET': [t(s['BROKERAGE STREET']), t(s['BROKERAGE SUITE'])].filter(Boolean).join(' '),
    'BROKERAGE CITY': t(s['BROKERAGE CITY']), 'BROKERAGE STATE': t(s['BROKERAGE STATE']), 'BROKERAGE ZIP': t(s['BROKERAGE ZIP']),
    'BROKERAGE LICENSE NUMBER': t(s['BROKERAGE LICENSE NUMBER']),
    'AGENT NAME': fullName_(a), 'AGENT MLS CODE': t(s['AGENT MLS CODE']), 'AGENT LICENSE NUMBER': t(s['AGENT LICENSE NUMBER']),
    'AGENT PHONE': '(' + d.slice(0, 3) + ') ' + d.slice(3, 6) + '-' + d.slice(6), 'AGENT EMAIL': t(a['EMAIL']),
  };
  return Object.fromEntries(Object.entries(out).filter(([k, v]) => AGENT_VALUES.includes(k) && v));
}
// A checked snapshot with the brokerage and agent values in place of any the page sent (null stays null)
async function withAgentValues_(snap) {
  if (!snap) return null;
  AGENT_VALUES.forEach(k => { delete snap.values[k]; });
  Object.assign(snap.values, await agentValues_());
  return snap;
}

// The commission split between the agent and the brokerage (settings commissionSplit): AGENT SPLIT and BROKERAGE SPLIT
// (decimals that add up to 1: 0.8 is 80%), BROKERAGE FLAT FEE (dollars the brokerage also charges per transaction),
// COMMISSION CAP (the most the brokerage takes from its split in a year, in dollars) and PAST TRANSACTIONS (JSON
// [{ STREET, CITY, STATE, ZIP, GCI, DATE: YYYY-MM-DD }], newest first). null until it's saved. For use elsewhere later.
async function commissionSplitRow_() {
  return (await rows('settings')).find(r => r._id === 'commissionSplit') || null;
}
async function commissionSplit_(account) {
  if (!isAdmin_(account)) return { ok: false, error: 'not_admin' };
  // (the agent's name, phone and email, shown locked: they come from Andrew's profile)
  const a = ((await findAccount_(AGENT_ACCOUNT_ID)) || {}).row || {};
  return { ok: true, commissionSplit: await commissionSplitRow_(), agent: { name: fullName_(a), phone: AGENT_ACCOUNT_ID, email: String(a['EMAIL'] || '').trim() } };
}
// The Brokerage & Commission card's brokerage and agent details (text; blank clears one), and each one's longest
const BROKERAGE_DETAILS = { 'BROKERAGE NAME': 100, 'BROKERAGE MLS CODE': 40, 'BROKERAGE STREET': 120, 'BROKERAGE SUITE': 40,
  'BROKERAGE CITY': 80, 'BROKERAGE STATE': 20, 'BROKERAGE ZIP': 10, 'BROKERAGE LICENSE NUMBER': 40, 'AGENT MLS CODE': 40, 'AGENT LICENSE NUMBER': 40 };
// Admins: saves any of it; what isn't sent keeps what's saved (each setting and the transaction list save on their own).
// body.values: { 'AGENT SPLIT': 0 to 1 (BROKERAGE SPLIT is the rest), 'BROKERAGE FLAT FEE': 0 to 1,000,000,
// 'COMMISSION CAP': 0 to 10,000,000, BROKERAGE_DETAILS (text), 'PAST TRANSACTIONS': [{ STREET, CITY, STATE, ZIP, GCI (0 to 100,000,000), DATE
// (YYYY-MM-DD, not in the future) }] (up to 500; the whole list) }
async function saveCommissionSplit_(account, body) {
  if (!isAdmin_(account)) return { ok: false, error: 'not_admin' };
  const given = body.values || {};
  const has = col => Object.prototype.hasOwnProperty.call(given, col);
  const num = col => { const raw = String(given[col] ?? '').trim(); const n = Number(raw); return raw === '' || !isFinite(n) ? null : n; };
  const clean = {};
  if (has('AGENT SPLIT')) {
    const agent = num('AGENT SPLIT');
    if (agent === null || agent < 0 || agent > 1) return { ok: false, error: 'invalid_value', field: 'AGENT SPLIT' };
    clean['AGENT SPLIT'] = Math.round(agent * 1e6) / 1e6;
    clean['BROKERAGE SPLIT'] = Math.round((1 - clean['AGENT SPLIT']) * 1e6) / 1e6;
  }
  for (const [col, max] of [['BROKERAGE FLAT FEE', 1000000], ['COMMISSION CAP', 10000000]]) {
    if (!has(col)) continue;
    const n = num(col);
    if (n === null || n < 0 || n > max) return { ok: false, error: 'invalid_value', field: col };
    clean[col] = Math.round(n * 100) / 100;
  }
  for (const [col, max] of Object.entries(BROKERAGE_DETAILS)) {
    if (!has(col)) continue;
    const v = String(given[col] ?? '').replace(/\s+/g, ' ').trim().replace(/^[=+\-@]+/, '');
    if (v.length > max) return { ok: false, error: 'invalid_value', field: col };
    clean[col] = v;
  }
  if (has('PAST TRANSACTIONS')) {
    const list = Array.isArray(given['PAST TRANSACTIONS']) ? given['PAST TRANSACTIONS'] : null;
    if (!list || list.length > 500) return { ok: false, error: 'invalid_value', field: 'PAST TRANSACTIONS' };
    const today = new Date();
    const todayIso = today.getFullYear() + '-' + String(today.getMonth() + 1).padStart(2, '0') + '-' + String(today.getDate()).padStart(2, '0');
    const transactions = [];
    for (const t of list) {
      const street = cleanText_(t && t.STREET, 120), city = cleanText_(t && t.CITY, 120), state = cleanText_(t && t.STATE, 20), zip = cleanText_(t && t.ZIP, 10);
      const gci = Number(t && t.GCI);
      const date = String((t && t.DATE) || '').trim();
      const day = /^\d{4}-\d{2}-\d{2}$/.test(date) ? new Date(date + 'T12:00:00') : null;
      if (!street || !city || !state || !zip || !isFinite(gci) || gci < 0 || gci > 100000000 || !day || isNaN(day) || date > todayIso) {
        return { ok: false, error: 'invalid_value', field: 'PAST TRANSACTIONS' };
      }
      transactions.push({ STREET: street, CITY: city, STATE: state, ZIP: zip, GCI: Math.round(gci * 100) / 100, DATE: date });
    }
    transactions.sort((a, b) => (a.DATE < b.DATE ? 1 : a.DATE > b.DATE ? -1 : 0));
    clean['PAST TRANSACTIONS'] = JSON.stringify(transactions);
  }
  if (!Object.keys(clean).length) return { ok: false, error: 'nothing_to_save' };
  if (await commissionSplitRow_()) await update('settings', 'commissionSplit', clean);
  else await add('settings', clean, 'commissionSplit');
  return { ok: true, commissionSplit: await commissionSplitRow_() };
}

// Adds a lender or renames one, and sets which lender accounts are linked to it. body: { id, oldName, name, accounts: [id] }.
// A rename moves its loan products (LENDER NAME) and linked accounts (LENDER BANK) to the new name. An account linked
// here leaves any other lender; one unlinked here has no lender until it's linked again.
async function saveLender_(account, body) {
  if (!isAdmin_(account)) return { ok: false, error: 'not_admin' };
  const name = cleanText_(body.name, 100).replace(/\s+/g, ' ');
  if (!name) return { ok: false, error: 'missing_name' };
  const linked = new Set((Array.isArray(body.accounts) ? body.accounts : []).map(phoneToId_).filter(String));
  return withLock('lenders', async () => {
    const list = await lenderList_();
    const oldKey = lenderKey_(body.oldName || '');
    const current = body.id ? list.find(l => l.id === String(body.id)) : oldKey ? list.find(l => lenderKey_(l.name) === oldKey) : null;
    if ((body.id || oldKey) && !current) return { ok: false, error: 'not_found' };
    if (list.some(l => l !== current && lenderKey_(l.name) === lenderKey_(name))) return { ok: false, error: 'duplicate_lender' };
    const key = current ? lenderKey_(current.name) : '';
    if (current && current.id) await update('lenders', current.id, { 'NAME': name });
    else await add('lenders', { 'NAME': name });
    // Its loan products follow a rename
    if (current && current.name !== name) {
      for (const p of (await rows('loanProducts')).filter(r => lenderKey_(r['LENDER NAME']) === key)) await update('loanProducts', p._id, { 'LENDER NAME': name });
    }
    // Linked lender accounts: LENDER BANK is this lender's name (or blank when unlinked here)
    for (const a of (await rows('accounts')).filter(r => hasRole_(r, 'LENDER'))) {
      const aid = phoneToId_(a['ACCOUNT ID']);
      const bank = String(a['LENDER BANK'] || '').trim();
      const want = linked.has(aid) ? name : (key && lenderKey_(bank) === key) ? '' : bank;
      if (want !== bank) await update('accounts', a._id, { 'LENDER BANK': want });
    }
    return { ok: true, lenders: await lenderList_() };
  });
}
// Deletes a lender that has no loan products; its linked accounts are unlinked. body: { id, name }
async function deleteLender_(account, body) {
  if (!isAdmin_(account)) return { ok: false, error: 'not_admin' };
  return withLock('lenders', async () => {
    const key = lenderKey_(body.name);
    const current = (await lenderList_()).find(l => (body.id && l.id === String(body.id)) || (!body.id && key && lenderKey_(l.name) === key));
    if (!current) return { ok: false, error: 'not_found' };
    if (current.products.length) return { ok: false, error: 'has_products' };
    for (const a of (await rows('accounts')).filter(r => hasRole_(r, 'LENDER') && lenderKey_(r['LENDER BANK']) === lenderKey_(current.name))) {
      await update('accounts', a._id, { 'LENDER BANK': '' });
    }
    if (current.id) await remove('lenders', current.id);
    return { ok: true, lenders: await lenderList_() };
  });
}
// Admins: saves a lender's loan product (body.row, its row number) or adds one (no row) under body.lender. body.values
// as for saveLoanProduct_; LENDER NAME is always that lender's name.
async function saveLenderProduct_(account, body) {
  if (!isAdmin_(account)) return { ok: false, error: 'not_admin' };
  const lenderName = cleanText_(body.lender, 100).replace(/\s+/g, ' ');
  if (!lenderName) return { ok: false, error: 'missing_name' };
  const rowNumber = body.row ? Number(body.row) : 0;
  const submitted = Object.assign({}, body.values || {}, { 'SILENT SECOND': 'TRUE' });
  return withLock('loanProducts', async () => {
    const all = await rows('loanProducts');
    const target = rowNumber ? all.find(r => r._order === rowNumber) : null;
    if (rowNumber && !target) return { ok: false, error: 'not_found' };
    if (body.quotesOnly) {
      const sheet = await quoteSheet_(body.values, target);
      if (sheet.error) return { ok: false, error: sheet.error };
      await update('loanProducts', target._id, sheet.clean);
      return { ok: true, lenders: await lenderList_() };
    }
    keepQuoteSheet_(submitted, target);
    const checked = cleanLoanProduct_(loanProductFields_(await columns('loanProducts')), submitted);
    if (checked.error) return { ok: false, error: checked.error, field: checked.field };
    const clean = checked.clean;
    clean['LENDER NAME'] = lenderName;
    const stampError = await stampRateQuotes_(clean, target ? target['RATE QUOTES'] : null, clean['PRODUCT TYPE']);
    if (stampError) return { ok: false, error: stampError };
    // Pages pick a product by name, so one lender can't have two with the same name
    const lender = lenderKey_(clean['LENDER NAME']), name = lenderKey_(clean['LOAN PRODUCT NAME']);
    if (all.some(r => r !== target && lenderKey_(r['LENDER NAME']) === lender && lenderKey_(r['LOAN PRODUCT NAME']) === name)) {
      return { ok: false, error: 'duplicate_name' };
    }
    if (target) await update('loanProducts', target._id, clean);
    else {
      // A new product belongs to the lender's first linked account (if it has one)
      const owner = (await rows('accounts')).find(r => hasRole_(r, 'LENDER') && lenderKey_(r['LENDER BANK']) === lender);
      await add('loanProducts', Object.assign({ 'ACCOUNT ID': owner ? phoneToId_(owner['ACCOUNT ID']) : '' }, clean));
    }
    return { ok: true, lenders: await lenderList_() };
  });
}

// Each LINKS entry that has a web address, in order
async function adminLinks_() {
  return (await rows('links'))
    .map(r => ({
      title: String(r['TITLE'] || '').trim(),
      description: String(r['DESCRIPTION'] || '').trim(),
      section: String(r['SECTION'] || '').trim(),
      link: String(r['LINK'] || '').trim(),
    }))
    .filter(l => /^https?:\/\//i.test(l.link));
}

// Buyer Breakdown pages: every loan product, today's rate and the buyer's credit score
async function addBuyerBreakdownData_(result, page) {
  const own = await versionData_(page);
  result.loanProducts = await rebaseProducts_(await rows('loanProducts'));
  result.interestRate = (await rows('settings')).find(r => r._id === 'interestRate') || null;
  // The upfront mortgage insurance estimate's settings (see /mortgage-insurance.js)
  result.miSettings = await miSettingsRow_();
  result.creditScore = own.creditScore;
  result.clients = own.clients;
  result.inspectors = own.inspectors;
  // Every version the viewer can see (this one included), for the version dropdown
  const versions = (await pageVersions_(page)).filter(p => !isTrashed_(p) && (result.isAdmin || isOnPage_(p, result.viewerId)));
  result.versions = [];
  for (const p of versions) result.versions.push(await versionData_(p));
  // Admins get every inspector's price list, for the Settings dropdowns and to preview a new pick
  if (result.isAdmin) {
    result.inspectorRows = {
      home: await rows('homeInspectors'),
      sewer: await rows('sewerInspectors'),
      termite: await rows('termiteInspectors'),
    };
  }
}

// What one version of a Buyer Breakdown page needs besides its own row
async function versionData_(page) {
  // Credit score belongs to the page's buyer, not whoever is viewing (e.g. the lender)
  let creditScore = null;
  const buyerId = phoneToId_(page['PRIMARY ACCOUNT ID']);
  if (buyerId) {
    const income = await findIncome_(buyerId);
    if (income) creditScore = income['CREDIT SCORE'] || null;
  }
  return {
    page,
    creditScore,
    clients: await pageClients_(page),
    // The purchasers' flip experience, for a Hard Money loan's minimum (counted here: the page only gets the totals)
    flipExperience: await flipExperience_(page),
    // The price-list row for each inspector chosen on the page (null when none is chosen or it isn't found)
    inspectors: {
      home: await inspectorRow_('homeInspectors', 'HOME INSPECTOR', page['HOME INSPECTOR']),
      sewer: await inspectorRow_('sewerInspectors', 'SEWER INSPECTOR', page['SEWER INSPECTOR']),
      termite: await inspectorRow_('termiteInspectors', 'TERMITE INSPECTOR', page['TERMITE INSPECTOR']),
    },
  };
}

// Pages for the same home share a street, city and zip (case, spacing and punctuation ignored)
function addressKey_(page) {
  return ['STREET ADDRESS', 'CITY', 'ZIP'].map(c => String(page[c] || '').toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim()).join('|');
}

// Finds an inspector by name in a price list
async function inspectorRow_(collection, nameColumn, name) {
  const wanted = String(name || '').trim().toLowerCase();
  if (!wanted) return null;
  return (await rows(collection)).filter(r => {
    const key = Object.keys(r).filter(h => h.toUpperCase() === nameColumn)[0];
    return key && String(r[key]).trim().toLowerCase() === wanted;
  })[0] || null;
}

// Each person on the page (PRIMARY, then ALT 1-5) with their name, Purchaser/Collaborator type and INCOME row
// (null if they have none; it also holds their CREDIT SCORE), for the rate and approval estimate, whether they're a
// veteran with benefits and have used a VA loan before (for a VA loan's funding fee), and the details a Down Payment
// Assistance program can ask about (groups: their PROFESSION GROUPS names, with the old Veteran answer folded in;
// lastOwned: from their real estate owned, see clientLastOwned_; education: HOMEBUYER EDUCATION). owned: when they owned
// each property ([{ purchased, sold }], for a title company's investor discount; null when not answered). Only dates are
// sent: not the addresses.
// Experience for a Hard Money loan (the same rule as /hard-money.js flipExperience): the page's purchasers' (not
// collaborators') Real Estate Owned, counting Investment properties typed Fix & Flip or Fix & Rent; sold ones are the
// experience, ones still owned are noted. One property on two purchasers' lists (the same address, bought within a month
// of each other) counts once. → { sold, owned, soldDates (each sold one's date, YYYY-MM-DD, so the page can count only
// recent flips for a product that asks; the addresses never leave the API) }
export function flipExperienceOf_(lists) {
  const key = p => [p.STREET, p.CITY, p.ZIP].map(v => String(v || '').trim().toLowerCase().replace(/[^a-z0-9]/g, '')).join('|');
  const day = v => { const s = String(v || '').trim(); const d = /^\d{4}-\d{2}-\d{2}$/.test(s) ? new Date(s + 'T12:00:00Z') : null; return d && !isNaN(d) ? d : null; };
  const within = (a, b) => {
    const x = day(a), y = day(b);
    if (!x || !y) return !x && !y;
    const later = x > y ? x : y, earlier = x > y ? y : x;
    const bound = new Date(earlier); bound.setUTCMonth(bound.getUTCMonth() + 1);
    return later <= bound;
  };
  const seen = [];
  (lists || []).forEach(list => (Array.isArray(list) ? list : []).forEach(p => {
    if (!p || String(p.USE || '').trim() !== 'Investment' || !['Fix & Flip', 'Fix & Rent'].includes(String(p.INVESTMENT || '').trim())) return;
    if (seen.some(s => key(s) === key(p) && within(s.PURCHASED, p.PURCHASED))) return;
    seen.push(p);
  }));
  const sold = seen.filter(p => String(p.SOLD || '').trim());
  return { sold: sold.length, owned: seen.length - sold.length, soldDates: sold.map(p => String(p.SOLD).trim()) };
}
async function flipExperience_(page) {
  const buyers = PAGE_PEOPLE_COLUMNS.map((c, i) => (String(page[PAGE_ROLE_COLUMNS[i]] || '').trim().toLowerCase() === 'collaborator' ? '' : phoneToId_(page[c]))).filter(Boolean);
  const accounts = await rows('accounts');
  return flipExperienceOf_(buyers.map(id => {
    const r = accounts.find(a => phoneToId_(a['ACCOUNT ID']) === id);
    return r ? clientReo_(r['REAL ESTATE OWNED'], r['LAST OWNED HOME']) || [] : [];
  }));
}

async function pageClients_(page) {
  const names = {}, va = {};
  (await rows('accounts')).forEach(r => {
    const rid = phoneToId_(r['ACCOUNT ID']);
    names[rid] = fullName_(r);
    const groups = clientGroups_(r['PROFESSION GROUPS'], r['VETERAN']);
    const reo = clientReo_(r['REAL ESTATE OWNED'], r['LAST OWNED HOME']);
    va[rid] = { veteran: groups.includes(VA_GROUP), vaUsed: hasRole_(r, 'VA LOAN USED'),
      groups,
      lastOwned: clientLastOwned_(r['REAL ESTATE OWNED'], r['LAST OWNED HOME']),
      owned: reo ? reo.map(p => ({ purchased: String((p && p.PURCHASED) || ''), sold: String((p && p.SOLD) || '') })) : null,
      education: hasRole_(r, 'HOMEBUYER EDUCATION') };
  });
  const incomes = {};
  (await rows('income')).forEach(r => {
    const rid = phoneToId_(r['ACCOUNT ID'] || r['ID'] || r._id);
    if (rid && !incomes[rid]) incomes[rid] = r;
  });
  const seen = {};
  return PAGE_PEOPLE_COLUMNS.map((col, i) => {
    const type = String(page[PAGE_ROLE_COLUMNS[i]] || '').trim().toLowerCase() === 'collaborator' ? 'Collaborator' : 'Purchaser';
    return { id: phoneToId_(page[col]), type };
  }).concat(moreCollaborators_(page).map(id => ({ id, type: 'Collaborator' })))
    .filter(p => { if (!p.id || seen[p.id]) return false; seen[p.id] = true; return true; })
    .map(p => ({ id: p.id, type: p.type, name: names[p.id] || '', income: incomes[p.id] || null,
      veteran: va[p.id] ? va[p.id].veteran : false, vaUsed: va[p.id] ? va[p.id].vaUsed : false,
      groups: va[p.id] ? va[p.id].groups : [], lastOwned: va[p.id] ? va[p.id].lastOwned : '', owned: va[p.id] ? va[p.id].owned : null,
      education: va[p.id] ? va[p.id].education : false }));
}

// Interval columns must be one of INTERVALS, job titles/descriptions are short text,
// everything else is a dollar amount or number. Returns null when the value isn't allowed.
function cleanIncomeValue_(header, value) {
  const raw = String(value === null || value === undefined ? '' : value).trim();
  if (!raw) return '';
  if (/INTERVAL$/.test(header)) return INTERVALS.filter(i => i.toLowerCase() === raw.toLowerCase())[0] || null;
  if (/(JOB TITLE|DESCRIPTION)$/.test(header)) return cleanText_(raw, 100);
  // Car make / model, card names and other debt names are short text
  if (/^(CAR LOAN MAKE|CAR LOAN MODEL|CREDIT CARD NAME|OTHER PAYMENT NAME)( \d+)?$/.test(header)) return cleanText_(raw, 100);
  // Yes/No answers are saved as TRUE / FALSE
  if (DEBT_FLAG_COLUMNS.indexOf(header) >= 0) {
    if (raw.toUpperCase() === 'TRUE') return true;
    if (raw.toUpperCase() === 'FALSE') return false;
    return null;
  }
  const num = Number(raw.replace(/[$,\s]/g, ''));
  if (!isFinite(num) || num < 0 || num > 100000000) return null;
  return Math.round(num * 100) / 100;
}

// Phone number without the country code, symbols or spaces (e.g. +14805550123 -> 4805550123)
function phoneToId_(value) {
  const digits = String(value || '').replace(/\D/g, '');
  return digits.length === 11 && digits.charAt(0) === '1' ? digits.slice(1) : digits;
}

// Trims submitted text, drops characters that could start a formula (if exported to a spreadsheet), and caps the length
function cleanText_(value, maxLength) {
  return String(value || '').replace(/\s+/g, ' ').trim().replace(/^[=+\-@]+/, '').trim().slice(0, maxLength);
}
