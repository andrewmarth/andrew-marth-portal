// Hard Money Loans (flips): reading a product's answers, sizing the loan, its holdbacks and interest reserve, its ratios,
// the monthly interest, and the checks behind approval. Pure functions (no page), used by Buyer Breakdown and Seller Net
// (pages.html) and, later, Flip pages. The rules are Andrew's, in FLIP-SPEC.md; the API keeps its own copy of the
// product's columns (api/portal.js: HM_ONLY_FIELDS / LOAN_HM_FIELDS).
//
// A hard money loan pays the purchase and, held back by the lender: the rehab (the construction holdback), the interest
// for a number of months (the interest reserve) and the draw fees (the draw fee holdback). What's left of the loan (the
// initial advance) goes toward the purchase at closing.
//
// Genesis Capital's term sheet checks out against these rules: purchase $557,500, rehab $295,000, ARV $1,400,000, 9.75%,
// 85% LTC, 9 months: the loan is $772,600 (85% of purchase + rehab + 9 months' interest, rounded down to $100), LTC
// 84.99%, LTAIV 75.53%, LTARV 55.19%. The limits are measured with the reserve's whole months only; the reserve held also
// has the days from closing to month end (their $59,690 = 9 months + about 15 days). See hard-money.test.mjs.

export const HM_TYPE = 'Hard Money Loan';
const text = v => String(v == null ? '' : v).trim();
const num = v => { const n = Number(text(v).replace(/[$,%\s]/g, '')); return isFinite(n) ? n : 0; };
const isTrue = v => text(v).toUpperCase() === 'TRUE';

// Whether a product (get(column) → its value) is a Hard Money Loan
export const isHardMoney = get => text(get('PRODUCT TYPE')).toLowerCase() === HM_TYPE.toLowerCase();

// A Hard Money product's terms (get(column) → its saved value)
export function hardMoneyTerms(get) {
    return {
        termMonths: num(get('LOAN TERM MONTHS')),
        rate: num(get('INTEREST RATE')),
        dutch: isTrue(get('DUTCH INTEREST')),
        maxLtaiv: num(get('MAX LTAIV')), maxLtc: num(get('MAX LTC')), maxRehab: num(get('MAX REHAB %')), maxLtarv: num(get('MAX LTARV')),
        minLoan: num(get('MIN LOAN AMOUNT')), maxLoan: num(get('MAX LOAN AMOUNT')),
        reserveAllowed: isTrue(get('INTEREST RESERVE ALLOWED')),
        dailyBasis: num(get('RESERVE DAILY BASIS')) || 360,
        drawFee: num(get('DRAW FEE')),
        drawFeeHoldbackAllowed: isTrue(get('DRAW FEE HOLDBACK ALLOWED')),
        rounding: text(get('LOAN ROUNDING')) || 'No Rounding', roundTo: num(get('ROUND TO')),
        minScore: num(get('MIN CREDIT SCORE')), minExperience: num(get('MIN EXPERIENCE')),
        // (only flips sold within this many years count; 0 / blank: any time)
        experienceYears: num(get('MIN EXPERIENCE YEARS')),
        liquidityType: text(get('MIN LIQUIDITY TYPE')) || 'Dollar Amount',
        minLiquidity: num(get('MIN LIQUIDITY $')), minLiquidityPct: num(get('MIN LIQUIDITY %')),
    };
}

// A loan amount rounded the lender's way (Round Down / Round To Nearest / Round Up to the nearest roundTo dollars)
export function roundLoan(amount, rounding, roundTo) {
    if (!(roundTo > 0) || rounding === 'No Rounding' || !rounding) return Math.round(amount * 100) / 100;
    const f = rounding === 'Round Down' ? Math.floor : rounding === 'Round Up' ? Math.ceil : Math.round;
    // (a hair of slack, so 772,600.0000001 doesn't round up to 772,700)
    return f(amount / roundTo + (rounding === 'Round Up' ? -1e-9 : rounding === 'Round Down' ? 1e-9 : 0)) * roundTo;
}

// Days from the closing date to the end of its month, counting the closing day (closing on the 16th of a 31-day month:
// 16). date: a Date, or YYYY-MM-DD. No date: 0.
export function stubDays(date) {
    const d = typeof date === 'string' ? (/^\d{4}-\d{2}-\d{2}$/.test(date) ? new Date(date + 'T12:00:00') : null) : date;
    if (!d || isNaN(d)) return 0;
    const last = new Date(d.getFullYear(), d.getMonth() + 1, 0).getDate();
    return last - d.getDate() + 1;
}

/**
 * The loan and what it holds back.
 * terms: hardMoneyTerms(). deal: {
 *   price, rehab, arv,
 *   aiv: the as-is value (blank / null: the price),
 *   loan: a typed loan amount (blank / null: the largest the limits allow),
 *   reserveMonths: whole months of interest held back (blank / null: the product's term; 0 or no reserve allowed: none),
 *   reserveOnFullLoan: the reserve is figured on the full loan (default) or on the released balance,
 *   closingDate: for the reserve's days from closing to month end,
 *   draws: how many draws to hold the draw fees back for (0 / blank: none; only when the product allows it),
 * }
 * → { loan, maxLoan, holdback, reserve, reserveMonthsOnly, drawFeeHoldback, initialAdvance, ltc, ltaiv, ltarv, over: [limits the loan is over] }
 */
export function sizeHardMoney(terms, deal) {
    const price = num(deal.price), rehab = num(deal.rehab), arv = num(deal.arv);
    const aiv = deal.aiv === '' || deal.aiv == null ? price : num(deal.aiv);
    const holdback = rehab * (terms.maxRehab || 0);
    const months = !terms.reserveAllowed ? 0 : deal.reserveMonths === '' || deal.reserveMonths == null ? terms.termMonths : num(deal.reserveMonths);
    const onFull = deal.reserveOnFullLoan !== false;
    const monthly = terms.rate / 12;
    const daily = terms.rate / (terms.dailyBasis || 360);
    const stub = months > 0 ? stubDays(deal.closingDate) : 0;
    const drawFeeHoldback = terms.drawFeeHoldbackAllowed ? terms.drawFee * Math.max(0, Math.round(num(deal.draws))) : 0;
    // The interest reserve for a loan: whole months (and the stub days) of interest on the full loan, or on what's
    // released at closing (the loan less the holdbacks and the reserve itself: r = k (L - H - D - r) → r = k (L - H - D) / (1 + k))
    const reserveFor = (loan, k) => (onFull ? loan * k : Math.max(0, loan - holdback - drawFeeHoldback) * k / (1 + k));
    const kMonths = months * monthly;
    const kHeld = kMonths + stub * daily;
    const ratios = loan => {
        const r = reserveFor(loan, kMonths);
        const cost = price + rehab + r;
        return {
            ltc: cost > 0 ? loan / cost : 0,
            ltaiv: aiv > 0 ? (loan - holdback - r - drawFeeHoldback) / aiv : 0,
            ltarv: arv > 0 ? loan / arv : 0,
        };
    };
    const fits = loan => {
        const r = ratios(loan);
        return (!terms.maxLtc || r.ltc <= terms.maxLtc + 1e-12) && (!terms.maxLtaiv || !aiv || r.ltaiv <= terms.maxLtaiv + 1e-12)
            && (!terms.maxLtarv || !arv || r.ltarv <= terms.maxLtarv + 1e-12) && (!terms.maxLoan || loan <= terms.maxLoan);
    };
    // The largest loan every limit allows (each ratio only grows with the loan, so a search finds it), rounded the
    // lender's way (rounding up past a limit steps back down)
    let lo = 0, hi = Math.max(1, (price + rehab) * 3, arv * 2);
    for (let i = 0; i < 100; i++) { const mid = (lo + hi) / 2; if (fits(mid)) lo = mid; else hi = mid; }
    let maxLoan = roundLoan(lo, terms.rounding, terms.roundTo);
    if (maxLoan > lo + 0.005 && terms.roundTo > 0) maxLoan -= terms.roundTo;
    const typed = deal.loan === '' || deal.loan == null ? null : num(deal.loan);
    const loan = typed === null ? maxLoan : typed;
    const r = ratios(loan);
    const reserve = Math.round(reserveFor(loan, kHeld) * 100) / 100;
    const over = [];
    if (terms.maxLtc && r.ltc > terms.maxLtc + 1e-9) over.push('ltc');
    if (terms.maxLtaiv && aiv && r.ltaiv > terms.maxLtaiv + 1e-9) over.push('ltaiv');
    if (terms.maxLtarv && arv && r.ltarv > terms.maxLtarv + 1e-9) over.push('ltarv');
    if (terms.maxLoan && loan > terms.maxLoan) over.push('maxLoan');
    if (terms.minLoan && loan < terms.minLoan) over.push('minLoan');
    return {
        loan, maxLoan, holdback, reserve, reserveMonths: months, reserveMonthsOnly: Math.round(reserveFor(loan, kMonths) * 100) / 100, stubDays: stub,
        drawFeeHoldback, initialAdvance: loan - holdback - reserve - drawFeeHoldback, aiv,
        ltc: r.ltc, ltaiv: r.ltaiv, ltarv: r.ltarv, over,
    };
}

// The month's interest. Dutch: on the full loan. Non-Dutch: on what's been released (the loan less the construction
// holdback not yet drawn, the reserve left and the draw fee holdback left; at closing, the initial advance).
export function monthlyInterest(terms, sized, released) {
    const base = terms.dutch ? sized.loan : (released == null ? sized.initialAdvance : released);
    return Math.max(0, base) * terms.rate / 12;
}

/**
 * A Flip's loan from the purchase closing to the sale closing: the interest payments, the draws' fees and the payoff.
 * Interest is day by day: each day's balance × the rate ÷ the daily basis. Dutch: the balance is the full loan. Non-Dutch:
 * the loan less the construction holdback not yet drawn, the interest reserve left and the draw fee holdback left (a draw
 * counts from its date; the reserve and the draw fee holdback go down when they pay).
 * Payments are on the 1st, each for the month before: the first on the 1st of the second month after the purchase closes
 * (the closing month's interest is prepaid at closing), the last on the sale's closing day or the 1st before it. The rest
 * (the 1st of the sale's month through its closing day) is in the payoff.
 * The reserve pays each payment until it runs out (one it only partly covers is split: the flippers pay the rest). Draw
 * fees come out of the draw fee holdback until it runs out (then the flippers pay them).
 *
 * terms: hardMoneyTerms(). loan: { amount, holdback, reserve, drawFeeHoldback }. purchaseClose, saleClose: Dates.
 * draws: [{ date: Date, amount, fee }]. set: { 'YYYY-MM-DD': amount } for payments whose amount is saved (overwritten or
 * completed); later payments and the reserve follow it.
 * → { payments: [{ date, key, amount, reserve, flippers }], fees: [{ date, fee, holdback, flippers }],
 *     payoff: { principal, interest, interestDays, holdbackLeft, reserveLeft, drawFeeHoldbackLeft, total } }
 */
export function financingSchedule(terms, loan, purchaseClose, saleClose, draws = [], set = {}) {
    const cents = n => Math.round(n * 100) / 100;
    const dayOf = d => new Date(d.getFullYear(), d.getMonth(), d.getDate());
    const keyOf = d => d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0') + '-' + String(d.getDate()).padStart(2, '0');
    const daily = terms.rate / (terms.dailyBasis || 360);
    let holdbackLeft = num(loan.holdback), reserveLeft = num(loan.reserve), feeLeft = num(loan.drawFeeHoldback);
    const amount = num(loan.amount);
    const payments = [], fees = [];
    const queue = draws.filter(d => d && d.date && !isNaN(d.date)).map(d => ({ ...d, date: dayOf(d.date) })).sort((a, b) => a.date - b.date);
    const takeDraw = d => {
        holdbackLeft = Math.max(0, holdbackLeft - num(d.amount));
        const fee = num(d.fee);
        const fromHoldback = Math.min(feeLeft, fee);
        feeLeft = cents(feeLeft - fromHoldback);
        fees.push({ date: d.date, fee, holdback: cents(fromHoldback), flippers: cents(fee - fromHoldback) });
    };
    const empty = { payments, fees, payoff: { principal: amount, interest: 0, interestDays: 0, holdbackLeft, reserveLeft, drawFeeHoldbackLeft: feeLeft, total: amount - holdbackLeft - reserveLeft - feeLeft } };
    if (!purchaseClose || !saleClose || isNaN(purchaseClose) || isNaN(saleClose)) return empty;
    const start = new Date(purchaseClose.getFullYear(), purchaseClose.getMonth() + 1, 1);
    const end = dayOf(saleClose);
    // (draws before interest starts: in the closing month)
    while (queue.length && queue[0].date < start) takeDraw(queue.shift());
    // (lo / hi: the loan outstanding while each payment builds up)
    let accrued = 0, days = 0, lo = Infinity, hi = -Infinity;
    for (let d = new Date(start); d <= end; d.setDate(d.getDate() + 1)) {
        if (d.getDate() === 1 && d > start) {
            const key = keyOf(d);
            const due = key in set ? num(set[key]) : cents(accrued);
            const fromReserve = cents(Math.min(reserveLeft, due));
            reserveLeft = cents(reserveLeft - fromReserve);
            payments.push({ date: new Date(d), key, amount: due, reserve: fromReserve, flippers: cents(due - fromReserve), balanceLow: cents(lo), balanceHigh: cents(hi) });
            accrued = 0;
            lo = Infinity;
            hi = -Infinity;
            days = 0;
        }
        while (queue.length && queue[0].date <= d) takeDraw(queue.shift());
        const balance = terms.dutch ? amount : amount - holdbackLeft - reserveLeft - feeLeft;
        accrued += Math.max(0, balance) * daily;
        lo = Math.min(lo, Math.max(0, balance));
        hi = Math.max(hi, Math.max(0, balance));
        days++;
    }
    while (queue.length) takeDraw(queue.shift());
    const interest = cents(accrued);
    return { payments, fees, payoff: { principal: amount, interest, interestDays: days, holdbackLeft: cents(holdbackLeft), reserveLeft, drawFeeHoldbackLeft: feeLeft,
        total: cents(amount + interest - holdbackLeft - reserveLeft - feeLeft) } };
}

// Experience: each flipper's Real Estate Owned (lists of { STREET, CITY, ZIP, PURCHASED, SOLD, USE, INVESTMENT }), counting
// Investment properties typed Fix & Flip or Fix & Rent. Sold ones are the experience; ones still owned are noted. The same
// property on two flippers' lists (the same address, bought within a month of each other) counts once.
// → { sold, owned, soldDates (each sold one's SOLD, YYYY-MM-DD, for a product that only counts recent flips) }
export function flipExperience(lists) {
    const key = p => [p.STREET, p.CITY, p.ZIP].map(v => text(v).toLowerCase().replace(/[^a-z0-9]/g, '')).join('|');
    const day = v => { const d = /^\d{4}-\d{2}-\d{2}$/.test(text(v)) ? new Date(text(v) + 'T12:00:00') : null; return d && !isNaN(d) ? d : null; };
    const within = (a, b) => {
        const x = day(a), y = day(b);
        if (!x || !y) return !x && !y;
        const later = x > y ? x : y, earlier = x > y ? y : x;
        const bound = new Date(earlier); bound.setMonth(bound.getMonth() + 1);
        return later <= bound;
    };
    const seen = [];
    (lists || []).forEach(list => (Array.isArray(list) ? list : []).forEach(p => {
        if (text(p.USE) !== 'Investment' || !['Fix & Flip', 'Fix & Rent'].includes(text(p.INVESTMENT))) return;
        if (seen.some(s => key(s) === key(p) && within(s.PURCHASED, p.PURCHASED))) return;
        seen.push(p);
    }));
    const sold = seen.filter(p => text(p.SOLD));
    return { sold: sold.length, owned: seen.length - sold.length, soldDates: sold.map(p => text(p.SOLD)) };
}

// The sold flips that count for a product: all of them, or (terms.experienceYears) only those sold within that many years
// of today. exp: flipExperience() (or the API's copy). → a count
export function experienceCount(terms, exp, today = new Date()) {
    if (!exp) return 0;
    if (!(terms.experienceYears > 0) || !Array.isArray(exp.soldDates)) return num(exp.sold);
    const from = new Date(today.getFullYear() - terms.experienceYears, today.getMonth(), today.getDate());
    return exp.soldDates.filter(d => { const x = /^\d{4}-\d{2}-\d{2}$/.test(d) ? new Date(d + 'T12:00:00') : null; return x && x >= from; }).length;
}

// The borrower checks: { score (average of the borrowers', or null), experience (sold), liquidity, cashToClose } against
// the product's minimums. → [{ key, ok, need, have }] for score, experience and liquidity (a minimum of 0 always passes)
export function borrowerChecks(terms, b) {
    const needLiquidity = terms.liquidityType === '% Of Cash To Close' ? terms.minLiquidityPct * Math.max(0, num(b.cashToClose)) : terms.minLiquidity;
    return [
        { key: 'score', need: terms.minScore, have: b.score, ok: !(terms.minScore > 300) || (b.score != null && b.score >= terms.minScore) },
        { key: 'experience', need: terms.minExperience, have: num(b.experience), ok: num(b.experience) >= terms.minExperience },
        { key: 'liquidity', need: needLiquidity, have: num(b.liquidity), ok: num(b.liquidity) >= needLiquidity - 0.005 },
    ];
}
