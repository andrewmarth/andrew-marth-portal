// Checks for /hard-money.js. Run: node --test hard-money.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { hardMoneyTerms, sizeHardMoney, roundLoan, stubDays, monthlyInterest, flipExperience, experienceCount, borrowerChecks, isHardMoney } from './hard-money.js';

// Genesis Capital's product, as saved
const genesis = {
    'PRODUCT TYPE': 'Hard Money Loan', 'LOAN TERM MONTHS': '9', 'INTEREST RATE': '0.0975', 'DUTCH INTEREST': 'FALSE',
    'MAX LTAIV': '0.85', 'MAX LTC': '0.85', 'MAX REHAB %': '1', 'MAX LTARV': '0.7', 'MIN LOAN AMOUNT': '100000', 'MAX LOAN AMOUNT': '3000000',
    'INTEREST RESERVE ALLOWED': 'TRUE', 'RESERVE DAILY BASIS': '360', 'DRAW FEE': '500', 'DRAW FEE HOLDBACK ALLOWED': 'TRUE',
    'LOAN ROUNDING': 'Round Down', 'ROUND TO': '100', 'MIN CREDIT SCORE': '660', 'MIN EXPERIENCE': '0', 'MIN LIQUIDITY TYPE': 'Dollar Amount', 'MIN LIQUIDITY $': '0',
};
const terms = hardMoneyTerms(c => genesis[c]);
const deal = { price: 557500, rehab: 295000, arv: 1400000 };
const pct = x => Math.round(x * 10000) / 100;

test('Genesis term sheet: loan, LTC, LTAIV, LTARV', () => {
    assert.equal(isHardMoney(c => genesis[c]), true);
    const s = sizeHardMoney(terms, deal);
    assert.equal(s.loan, 772600);
    assert.equal(s.maxLoan, 772600);
    assert.equal(s.holdback, 295000);
    assert.equal(pct(s.ltc), 84.99);
    assert.equal(pct(s.ltaiv), 75.53);
    assert.equal(pct(s.ltarv), 55.19);
    assert.equal(s.reserveMonthsOnly, 56496.38);
    assert.deepEqual(s.over, []);
});

test('the reserve held adds the days from closing to month end (counting the closing day)', () => {
    assert.equal(stubDays('2026-12-16'), 16);
    assert.equal(stubDays('2026-02-28'), 1);
    assert.equal(stubDays(''), 0);
    const s = sizeHardMoney(terms, { ...deal, closingDate: '2026-12-16' });
    // 9 months + 16 days at 9.75% / 360 on $772,600
    assert.equal(s.reserve, Math.round((772600 * 0.0975 * 9 / 12 + 16 * 772600 * 0.0975 / 360) * 100) / 100);
    // (the limits still use whole months, so the loan doesn't change)
    assert.equal(s.loan, 772600);
    assert.equal(s.initialAdvance, 772600 - 295000 - s.reserve);
});

test('a typed loan above the limits is kept, and says which', () => {
    const s = sizeHardMoney(terms, { ...deal, loan: 800000 });
    assert.equal(s.loan, 800000);
    assert.equal(s.maxLoan, 772600);
    assert.deepEqual(s.over, ['ltc']);
    assert.deepEqual(sizeHardMoney(terms, { ...deal, loan: 700000 }).over, []);
});

test('reserve months, no reserve, released-balance reserve, draw fee holdback, AIV', () => {
    assert.equal(sizeHardMoney(terms, { ...deal, reserveMonths: 0 }).reserve, 0);
    assert.equal(sizeHardMoney({ ...terms, reserveAllowed: false }, deal).reserve, 0);
    // On the released balance: r = k (L - H) / (1 + k)
    const s = sizeHardMoney(terms, { ...deal, loan: 772600, reserveOnFullLoan: false });
    const k = 0.0975 / 12 * 9;
    assert.ok(Math.abs(s.reserve - (772600 - 295000) * k / (1 + k)) < 0.01);
    // 3 draws × $500, and none when the product doesn't allow it
    assert.equal(sizeHardMoney(terms, { ...deal, draws: 3 }).drawFeeHoldback, 1500);
    assert.equal(sizeHardMoney({ ...terms, drawFeeHoldbackAllowed: false }, { ...deal, draws: 3 }).drawFeeHoldback, 0);
    // A lower as-is value can make LTAIV the limit
    const low = sizeHardMoney(terms, { ...deal, aiv: 300000 });
    assert.ok(low.loan < 772600 && pct(low.ltaiv) <= 85);
});

test('rounding', () => {
    assert.equal(roundLoan(772650.4, 'Round Down', 100), 772600);
    assert.equal(roundLoan(772650.4, 'Round To Nearest', 100), 772700);
    assert.equal(roundLoan(772601, 'Round Up', 100), 772700);
    assert.equal(roundLoan(772600, 'Round Up', 100), 772600);
    assert.equal(roundLoan(772650.456, 'No Rounding', 100), 772650.46);
    // Rounding up past a limit steps back down
    const up = sizeHardMoney({ ...terms, rounding: 'Round Up' }, deal);
    assert.equal(up.loan, 772600);
});

test('monthly interest: Dutch on the full loan, non-Dutch on what was released', () => {
    const s = sizeHardMoney(terms, { ...deal, loan: 772600, reserveMonths: 0 });
    assert.equal(monthlyInterest(terms, s), (772600 - 295000) * 0.0975 / 12);
    assert.equal(monthlyInterest({ ...terms, dutch: true }, s), 772600 * 0.0975 / 12);
});

test('experience: sold flips (and rentals), each property once', () => {
    const a = [
        { STREET: '1 Main St', CITY: 'Mesa', ZIP: '85201', PURCHASED: '2024-01-10', SOLD: '2024-06-01', USE: 'Investment', INVESTMENT: 'Fix & Flip' },
        { STREET: '2 Oak Ave', CITY: 'Mesa', ZIP: '85201', PURCHASED: '2025-03-01', SOLD: '', USE: 'Investment', INVESTMENT: 'Fix & Rent' },
        { STREET: '3 Elm St', CITY: 'Mesa', ZIP: '85201', PURCHASED: '2023-01-01', SOLD: '2023-05-01', USE: 'Investment', INVESTMENT: 'Turn-Key Rental' },
        { STREET: '4 Home Ln', CITY: 'Mesa', ZIP: '85201', PURCHASED: '2020-01-01', SOLD: '2022-01-01', USE: 'Primary Residence' },
    ];
    // The other flipper bought 1 Main St with them (3 weeks apart: the same one) and flipped 5 Pine Rd
    const b = [
        { STREET: '1 MAIN ST.', CITY: 'mesa', ZIP: '85201', PURCHASED: '2024-01-31', SOLD: '2024-06-01', USE: 'Investment', INVESTMENT: 'Fix & Flip' },
        { STREET: '5 Pine Rd', CITY: 'Mesa', ZIP: '85201', PURCHASED: '2024-08-01', SOLD: '2025-01-01', USE: 'Investment', INVESTMENT: 'Fix & Flip' },
        // (1 Main St again, bought years later: a different flip)
        { STREET: '1 Main St', CITY: 'Mesa', ZIP: '85201', PURCHASED: '2026-01-01', SOLD: '2026-05-01', USE: 'Investment', INVESTMENT: 'Fix & Flip' },
    ];
    assert.deepEqual(flipExperience([a, b]), { sold: 3, owned: 1, soldDates: ['2024-06-01', '2025-01-01', '2026-05-01'] });
});

test('experience within the last N years (by sold date)', () => {
    const exp = { sold: 4, owned: 0, soldDates: ['2022-11-29', '2023-12-01', '2025-01-01', '2026-05-01'] };
    const today = new Date(2026, 10, 30);
    assert.equal(experienceCount({ experienceYears: 0 }, exp, today), 4);
    // 3 years back from November 30, 2026 is November 30, 2023
    assert.equal(experienceCount({ experienceYears: 3 }, exp, today), 3);
    assert.equal(experienceCount({ experienceYears: 1 }, exp, today), 1);
    // (an older reply without the dates: all of them)
    assert.equal(experienceCount({ experienceYears: 3 }, { sold: 2, owned: 0 }, today), 2);
    assert.equal(experienceCount({ experienceYears: 3 }, null, today), 0);
});

test('borrower minimums', () => {
    const t = { ...terms, minScore: 680, minExperience: 2, minLiquidity: 50000 };
    const keys = list => list.filter(c => !c.ok).map(c => c.key);
    assert.deepEqual(keys(borrowerChecks(t, { score: 700, experience: 3, liquidity: 60000 })), []);
    assert.deepEqual(keys(borrowerChecks(t, { score: 650, experience: 1, liquidity: 0 })), ['score', 'experience', 'liquidity']);
    const pctTerms = { ...terms, liquidityType: '% Of Cash To Close', minLiquidityPct: 1 };
    assert.deepEqual(keys(borrowerChecks(pctTerms, { score: 800, experience: 0, liquidity: 148711, cashToClose: 148711 })), []);
    assert.deepEqual(keys(borrowerChecks(pctTerms, { score: 800, experience: 0, liquidity: 100000, cashToClose: 148711 })), ['liquidity']);
});
