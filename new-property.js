// "New Property" on the home page (and Start A Flip on the flip map): a client adding their own, or an admin adding one for a
// client. One question at a time, with no summary: the address and the price (not on a Buyer Breakdown: Redfin's list price or estimate), and a seller's own loan and
// HOA questions.
// Everything else comes from the client's preferences, the Default Values and the property lookup (createProperty_ in
// api/portal.js). Uses the income editor's pop-up styles: a card on wide screens, a swipe-up sheet on phones.
// Also here: the Google address search's pieces (loadPlaces and its styles), shared with Settings.
import { ensureDialogStyles, lockPageScroll } from '/income-editor.js';
import { keepInSheet } from '/keyboard-fit.js';
import { openMenu } from '/client-menu.js';
import { SELLER_QUESTIONS } from '/api/lib/page-setup.js';

// Same browser key as the main site's form (Google Places address suggestions)
const GOOGLE_MAPS_API_KEY = 'AIzaSyB_huoPCD9Jls7QigYuoJdW7ut9rOuQgwM';

// The address search's styles, for pop-ups with the property-dialog class
const ADDRESS_CSS = `
.property-dialog .addr-suggestions {
    display: none; margin-top: 8px; max-height: 260px; overflow-y: auto; padding: 6px;
    background: var(--white); border: 2px solid var(--navy); border-radius: 20px; box-shadow: 4px 4px 0 var(--navy);
}
.property-dialog .addr-suggestions.is-open { display: block; }
.property-dialog .addr-option {
    display: flex; align-items: center; gap: 12px; min-height: 48px; padding: 8px 12px; border-radius: 14px; cursor: pointer;
    -webkit-tap-highlight-color: transparent;
}
.property-dialog .addr-option-text { display: flex; flex-direction: column; min-width: 0; line-height: 1.3; }
.property-dialog .addr-main { font-weight: bold; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
.property-dialog .addr-secondary { font-size: 0.85rem; opacity: 0.7; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
.property-dialog .addr-option svg { width: 20px; height: 20px; flex-shrink: 0; color: var(--gold); }
.property-dialog .addr-option.is-active, .property-dialog .addr-option:active { background: #f4efe8; }
@media (hover: hover) { .property-dialog .addr-option:hover { background: #f4efe8; } }
.property-dialog .addr-credit { padding: 4px 12px 2px 12px; font-size: 0.7rem; opacity: 0.55; text-align: right; }
.property-dialog .addr-selected { display: flex; align-items: center; gap: 8px; margin: 10px 0 0 8px; font-weight: bold; color: var(--olive); }
.property-dialog .addr-selected[hidden] { display: none; }
.property-dialog .addr-selected svg { width: 18px; height: 18px; flex-shrink: 0; color: var(--tan); }
.property-dialog .addr-manual { display: grid; grid-template-columns: 1fr 1fr; gap: 14px 16px; margin-top: 4px; }
.property-dialog .addr-manual[hidden] { display: none; }
.property-dialog .addr-toggle {
    margin: 10px 0 0 6px; padding: 4px 0; border: none; background: none; cursor: pointer;
    font-family: inherit; font-size: 0.9rem; font-weight: bold; color: var(--rust); text-decoration: underline; text-underline-offset: 3px;
}
@media (max-width: 600px) {
    .property-dialog .addr-manual { grid-template-columns: 1fr; }
}
`;
const CSS = `
.snw-dialog .snw-progress { display: flex; align-items: center; gap: 12px; padding: 0 28px 14px 28px; }
.snw-dialog .snw-progress[hidden], .snw-dialog .dialog-foot[hidden] { display: none; }
.snw-dialog .snw-bar { flex: 1; height: 6px; border-radius: 999px; background: #efe9e1; overflow: hidden; }
.snw-dialog .snw-bar span { display: block; height: 100%; border-radius: inherit; background: var(--olive); transform-origin: left; transition: transform 0.35s var(--ease); }
.snw-dialog .snw-count { font-size: 0.8rem; font-weight: bold; opacity: 0.6; white-space: nowrap; }
.snw-dialog .dialog-scroll { padding-top: 22px; padding-bottom: 22px; min-height: 260px; }
.snw-dialog .snw-step { animation: snwIn 0.3s var(--ease); }
.snw-dialog .snw-step.is-back { animation-name: snwBack; }
@keyframes snwIn { from { opacity: 0; transform: translateX(18px); } to { opacity: 1; transform: none; } }
@keyframes snwBack { from { opacity: 0; transform: translateX(-18px); } to { opacity: 1; transform: none; } }
.snw-dialog .snw-question { font-family: 'Bricolage Grotesque', sans-serif; font-size: 1.45rem; line-height: 1.2; color: var(--navy); }
.snw-dialog .snw-help { margin: 8px 0 0 0; font-size: 0.92rem; opacity: 0.72; }
.snw-dialog .snw-unit { margin-top: 14px; max-width: 220px; }
.snw-dialog .snw-other { max-width: 260px; }
.snw-dialog .snw-other[hidden] { display: none; }
.snw-dialog .snw-body { margin-top: 18px; display: grid; gap: 14px; }
.snw-dialog .suffix-wrap { position: relative; }
.snw-dialog .suffix-wrap input { padding-right: 84px; }
.snw-dialog .suffix-wrap span { position: absolute; right: 20px; top: 50%; transform: translateY(-50%); font-weight: bold; color: var(--olive); pointer-events: none; }
.snw-dialog .type-picker.snw-choice { grid-template-columns: repeat(var(--n, 2), 1fr); margin: 0; border-radius: 22px; }
.snw-dialog .type-picker.snw-choice label { display: flex; align-items: center; justify-content: center; min-height: 48px; margin: 0; border-radius: 18px; text-align: center; font-size: 0.95rem; }
/* Other holdbacks: a card per holdback (its name, then its amount) */
.snw-dialog .snw-lines { display: grid; gap: 14px; }
.snw-dialog .snw-line { display: grid; gap: 12px; padding: 14px; border-radius: 16px; background: #fbf9f6; border: 1px solid rgba(78, 81, 62, 0.15); }
.snw-dialog .dialog-foot .form-actions { justify-content: space-between; }
.snw-dialog .dialog-foot .form-actions .btn[hidden] { display: none; }
@media (max-width: 600px) {
    .snw-dialog .snw-question { font-size: 1.25rem; }
    .snw-dialog .type-picker.snw-choice { grid-template-columns: 1fr 1fr; }
    .snw-dialog .snw-progress { padding: 0 20px 12px 20px; }
    .snw-dialog .dialog-scroll { min-height: 0; padding-top: 18px; padding-bottom: 18px; }
    /* Back and Next side by side, so the footer takes one row (more room above the keyboard) */
    .snw-dialog .dialog-foot .form-actions { flex-direction: row; gap: 10px; margin-top: 0; }
    .snw-dialog .dialog-foot .form-actions .btn { width: auto; flex: 1; min-height: 50px; padding-top: 10px; padding-bottom: 10px; }
    .snw-dialog .dialog-foot .form-actions .btn-secondary { flex: 0 0 auto; padding-left: 22px; padding-right: 22px; }
    /* (above the on-screen keyboard: /keyboard-fit.js) */
}
@media (prefers-reduced-motion: reduce) { .snw-dialog .snw-step { animation: none; } }
/* While the property APIs are asked */
.snw-dialog .snw-looking { display: grid; justify-items: center; gap: 4px; padding: 44px 0; text-align: center; }
.snw-dialog .snw-looking i { width: 40px; height: 40px; margin-bottom: 14px; border-radius: 50%; border: 4px solid rgba(78, 81, 62, 0.2); border-top-color: var(--olive); animation: spin 0.8s linear infinite; }
`;

const CLOSE_ICON = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" aria-hidden="true"><path d="M18 6 6 18"/><path d="m6 6 12 12"/></svg>';
const CHECK_ICON = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="3" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M20 6 9 17l-5-5"/></svg>';
const PIN_ICON = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M20 10c0 6-8 12-8 12s-8-6-8-12a8 8 0 0 1 16 0Z"/><circle cx="12" cy="10" r="3"/></svg>';
const PLUS_ICON = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 5v14"/><path d="M5 12h14"/></svg>';
const TRASH_ICON = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M3 6h18"/><path d="M8 6V4h8v2"/><path d="M19 6l-1 14H6L5 6"/></svg>';

const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const formatPhone = id => (id.length === 10 ? '(' + id.slice(0, 3) + ') ' + id.slice(3, 6) + '-' + id.slice(6) : id);
const nameOf = a => a.name || formatPhone(a.id);
const digits = v => String(v ?? '').replace(/\D/g, '');
const commas = n => (n === '' || n === null || n === undefined ? '' : Number(n).toLocaleString('en-US'));
// A loan's usual terms ([months, name]; Hard Money's are typed in months, the others in years)
const loanTerms = type => (type === 'Hard Money' ? [6, 9, 12, 18, 24].map(m => [String(m), m + ' Months'])
    : type === 'DSCR' ? [['360', '30 Years'], ['480', '40 Years']] : [['360', '30 Years'], ['180', '15 Years']]);
// This month and the five before it, each as its 1st ("11/1/2026")
const months = () => [0, 1, 2, 3, 4, 5].map(back => {
    const d = new Date(new Date().getFullYear(), new Date().getMonth() - back, 1);
    return [(d.getMonth() + 1) + '/1/' + d.getFullYear(), back === 0 ? 'This Month' : back === 1 ? 'Last Month' : d.toLocaleDateString('en-US', { month: 'long', year: 'numeric' })];
});

let placesPromise = null;
// Google Places, loaded once 
export function loadPlaces() {
    if (placesPromise) return placesPromise;
    placesPromise = new Promise((resolve, reject) => {
        if (window.google && google.maps && google.maps.importLibrary) { google.maps.importLibrary('places').then(resolve, reject); return; }
        window.__portalPlacesReady = () => google.maps.importLibrary('places').then(resolve, reject);
        const script = document.createElement('script');
        script.src = 'https://maps.googleapis.com/maps/api/js?key=' + encodeURIComponent(GOOGLE_MAPS_API_KEY) + '&loading=async&v=weekly&callback=__portalPlacesReady';
        script.async = true;
        script.onerror = reject;
        document.head.append(script);
    }).catch(err => { placesPromise = null; throw err; });
    return placesPromise;
}

// The address search's styles, for other pop-ups (their dialog needs the property-dialog class)
export function ensurePickerStyles() {
    ensureDialogStyles();
    if (document.getElementById('new-property-css')) return;
    const style = document.createElement('style');
    style.id = 'new-property-css';
    style.textContent = ADDRESS_CSS + CSS;
    document.head.append(style);
}

const NOT_READY = 'Property creation is not ready for your account yet. Please contact Andrew Marth for details.';
const notReadyText = (client, missing) => (client ? 'Property creation is not ready for ' + nameOf(client) + ' yet. Still needed in Settings (Edit Clients): ' + missing.join(', ') + '.' : NOT_READY);

/**
 * pageType: 'Buyer Breakdown', 'Seller Net' or 'Flip'; api(payload): the portal API. client: who it's for, when an admin adds
 * it ({ id, name }); clients: or who they can pick from. missing: the preferences still needed (only a message opens then).
 * prefill (the flip map): { address, price, facts }.
 */
let form = null;
export function openNewProperty(ctx) {
    if (ctx.missing) {
        openMenu('not-ready', 'Not Ready Yet', '<div class="dialog-scroll"><p class="delete-text">' + esc(notReadyText(ctx.client, ctx.missing)) + '</p></div>'
            + '<div class="dialog-foot"><div class="form-actions"><button type="button" class="btn" data-close>OK</button></div></div>');
        return;
    }
    (form = form || build()).open(ctx);
}

function build() {
    ensurePickerStyles();
    const dialog = document.createElement('dialog');
    dialog.className = 'income-dialog property-dialog snw-dialog';
    dialog.setAttribute('aria-labelledby', 'np-title');
    dialog.innerHTML = '<form class="income-form" novalidate>'
        + '<div class="dialog-head"><h2 id="np-title">New Property</h2><button type="button" class="close-btn" data-close aria-label="Close">' + CLOSE_ICON + '</button></div>'
        + '<div class="snw-progress"><div class="snw-bar"><span></span></div><span class="snw-count"></span></div>'
        + '<div class="dialog-scroll" aria-live="polite"></div>'
        + '<div class="dialog-foot"><p class="form-message" role="alert"></p><div class="form-actions">'
            + '<button type="button" class="btn btn-secondary" data-back>Back</button>'
            + '<button type="submit" class="btn" data-next><span class="btn-spinner" aria-hidden="true"></span><span data-next-text>Next</span></button>'
        + '</div></div></form>';
    document.body.append(dialog);
    const $ = sel => dialog.querySelector(sel);
    const form = $('form');
    const scroll = $('.dialog-scroll');
    const message = $('.form-message');
    const backBtn = $('[data-back]');
    const nextBtn = $('[data-next]');

    let ctx = null;
    let a = {};          // address, price, exists (they already have this address), and the seller's answers by column
    let at = 'address';  // the question shown (its key)
    let read = null;     // → what's wrong with its answer ('' when nothing is)
    let busy = false;

    // (until they're answered, for the number of questions)
    const LIKELY = { 'LOAN TYPE': 'Conventional', 'HAS HOA': 'Yes' };
    const isSeller = () => ctx.pageType === 'Seller Net';
    const isBuyer = () => ctx.pageType === 'Buyer Breakdown';
    const steps = () => [
        ctx.clients && { key: 'client', question: 'Who’s flipping it?', kind: 'client' },
        { key: 'address', question: 'What’s the property address?', hint: 'Add the unit number for a condo, townhome or apartment.', kind: 'address' },
        a.exists && { key: 'exists', question: ctx.client ? nameOf(ctx.client) + ' already has this property' : 'You already have this property', kind: 'note',
            hint: isBuyer() ? 'You can make a new version of it: everything stays the same.' : 'You can make a new version of it: everything stays the same, with a new price.' },
        !isBuyer() && { key: 'price', question: isSeller() ? 'What’s your preferred selling price?' : 'What’s the purchase price?', hint: '', kind: 'money', positive: true },
    ].concat(isSeller() && !a.exists ? SELLER_QUESTIONS.filter(q => !q.when || q.when(c => a[c] || LIKELY[c] || '')) : []).filter(Boolean);

    // --- Pieces ---
    // "Apt 4B", "#4b", "Unit 4B" -> "4B"
    const cleanUnit = v => String(v || '').trim().replace(/^(#|(unit|apt|apartment|ste|suite|no\.?|number)\b)\s*#?\s*/i, '').replace(/\s+/g, '').toUpperCase();
    const UNIT_AT_END = /^(.*?\S)\s*,?\s*((?:#|\b(?:unit|apt|apartment|ste|suite)\b\.?)\s*#?\s*(?:[\w-]*\d[\w-]*|[a-z]))$/i;
    const field = (label, inner, id) => '<div class="field">' + (label ? '<label' + (id ? ' for="' + id + '"' : '') + '>' + esc(label) + '</label>' : '') + inner + '</div>';
    // (enterkeyhint: the phone keyboard's Enter key says Next, and moves on: to the next box, or the next question)
    const input = (id, { format, placeholder = '', value = '', suffix } = {}) => {
        const mode = format === 'decimal' || format === 'percent' ? 'decimal' : format === 'text' ? 'text' : 'numeric';
        const box = '<input id="' + id + '" type="text" inputmode="' + mode + '" enterkeyhint="next" autocomplete="off" placeholder="' + esc(placeholder) + '" value="' + esc(value) + '"' + (format === 'money' ? ' class="money"' : '') + '>';
        if (format === 'money') return '<div class="money-wrap">' + box + '</div>';
        if (format === 'percent' || suffix) return '<div class="suffix-wrap">' + box + '<span>' + (format === 'percent' ? '%' : esc(suffix)) + '</span></div>';
        return box;
    };
    // Commas while typing money and big whole numbers; digits only for years; digits and one dot for the rest
    const liveFormat = (el, format, withCommas) => el.addEventListener('input', () => {
        if (format === 'money' || withCommas) { const d = digits(el.value).replace(/^0+(?=\d)/, ''); el.value = d ? Number(d).toLocaleString('en-US') : ''; }
        else if (format === 'int' || format === 'year') el.value = digits(el.value).slice(0, format === 'year' ? 4 : 9);
        else el.value = el.value.replace(/[^\d.]/g, '').replace(/(\..*)\./g, '$1');
    });
    const choice = (name, options, value, labels) => '<div class="type-picker snw-choice" style="--n:' + Math.min(options.length, 4) + '" role="radiogroup">'
        + options.map((o, i) => '<input type="radio" name="' + name + '" id="' + name + '-' + i + '" value="' + esc(o) + '"' + (o === value ? ' checked' : '') + '><label for="' + name + '-' + i + '">' + esc(labels ? labels[i] : o) + '</label>').join('') + '</div>';
    const picked = name => { const r = form.querySelector('input[name="' + name + '"]:checked'); return r ? r.value : ''; };
    const keepInView = (el, smooth) => keepInSheet(dialog, el, smooth);

    // --- Each kind of question: draws itself and returns read() ---
    // A box with a number in it. to(number) → the answer saved
    const number = (step, body, { format, suffix, placeholder, value, to = String, wrong }) => {
        body.innerHTML = field('', input('snw-in', { format, suffix, placeholder, value }));
        const el = body.querySelector('#snw-in');
        el.setAttribute('aria-label', step.question);
        liveFormat(el, format);
        return () => {
            const t = el.value.replace(/,/g, '').trim(), n = Number(t);
            if (t === '' || !isFinite(n) || (step.positive && !(n > 0)) || (format === 'percent' && n > 100)) { el.classList.add('is-invalid'); return wrong; }
            a[step.key] = to(n);
            return '';
        };
    };
    const tiles = (step, body, options) => {
        body.innerHTML = choice('snw-pick', options.map(o => o[0]), a[step.key], options.map(o => o[1]));
        const answer = () => {
            const v = picked('snw-pick');
            if (!v) return 'Please choose one.';
            // (Hard Money's terms are in months, the others' in years)
            if (step.key === 'LOAN TYPE' && a[step.key] !== v) delete a['LOAN TERM MONTHS'];
            a[step.key] = v;
            return '';
        };
        body.addEventListener('change', () => { answer(); progress(); });
        return answer;
    };
    const KINDS = {
        note: () => () => '',
        client(step, body) {
            body.innerHTML = choice('snw-pick', ctx.clients.map(c => c.id), ctx.client && ctx.client.id, ctx.clients.map(nameOf));
            return () => { ctx.client = ctx.clients.find(c => c.id === picked('snw-pick')) || null; return ctx.client ? '' : 'Please choose one.'; };
        },
        choice: (step, body) => tiles(step, body, step.options),
        month: (step, body) => tiles(step, body, months()),
        money: (step, body) => number(step, body, { format: 'money', placeholder: step.key === 'price' ? '450,000' : '0', value: commas(a[step.key]), wrong: 'Please enter the amount' + (step.positive ? '.' : ' (0 counts).') }),
        rate: (step, body) => number(step, body, { format: 'percent', placeholder: '0', value: a[step.key] ? String(Math.round(a[step.key] * 1e6) / 1e4) : '', to: n => String(Math.round(n * 1e4) / 1e6), wrong: 'Please enter a percent between 0 and 100.' }),
        years: (step, body) => number(step, body, { format: 'decimal', suffix: 'years', placeholder: '10', value: a[step.key] ? String(a[step.key] / 12) : '', to: n => String(Math.round(n * 12)), wrong: 'Please enter the number of years.' }),
        // The loan type's usual terms, or Other with a box
        term(step, body) {
            const type = a['LOAN TYPE'], inMonths = type === 'Hard Money', terms = loanTerms(type), v = a[step.key] || '';
            const usual = terms.some(([m]) => m === v) ? v : v ? 'other' : '';
            body.innerHTML = choice('snw-pick', terms.map(([m]) => m).concat('other'), usual, terms.map(([, n]) => n).concat('Other')) + '<div class="snw-other"></div>';
            const other = body.querySelector('.snw-other');
            const readOther = number(step, other, { format: inMonths ? 'int' : 'decimal', suffix: inMonths ? 'months' : 'years', placeholder: inMonths ? '12' : '20',
                value: usual === 'other' ? String(inMonths ? v : Math.round(v / 12 * 100) / 100) : '', to: n => String(Math.round(inMonths ? n : n * 12)), wrong: 'Please enter the loan term in ' + (inMonths ? 'months.' : 'years.') });
            other.hidden = usual !== 'other';
            body.querySelectorAll('input[name="snw-pick"]').forEach(r => r.addEventListener('change', () => { other.hidden = r.value !== 'other'; if (!other.hidden) other.querySelector('input').focus(); }));
            return () => {
                const v = picked('snw-pick');
                if (v === 'other') return readOther();
                if (v) a[step.key] = v;
                return v ? '' : 'Please choose the loan term.';
            };
        },
        // Names with amounts, a card each (saved as JSON [{ NAME, AMOUNT }])
        lines(step, body) {
            const rows = JSON.parse(a[step.key] || '[{"NAME":"","AMOUNT":""}]');
            const drawLines = focusAt => {
                body.innerHTML = '<div class="snw-lines">' + rows.map((r, i) => '<div class="snw-line"><div class="ie-entry-head"><span>Holdback ' + (i + 1) + '</span>'
                    + (rows.length > 1 ? '<button type="button" class="ie-remove" data-remove="' + i + '" aria-label="Remove holdback ' + (i + 1) + '">' + TRASH_ICON + 'Remove</button>' : '') + '</div>'
                    + field('Name', input('snw-name-' + i, { format: 'text', placeholder: 'Repairs', value: r.NAME }), 'snw-name-' + i)
                    + field('Amount', input('snw-amt-' + i, { format: 'money', placeholder: '0', value: commas(r.AMOUNT) }), 'snw-amt-' + i) + '</div>').join('')
                    + '<button type="button" class="ie-add-entry" data-add>' + PLUS_ICON + 'Add another holdback</button></div>';
                rows.forEach((r, i) => {
                    const name = body.querySelector('#snw-name-' + i), amount = body.querySelector('#snw-amt-' + i);
                    name.maxLength = 100;
                    name.addEventListener('input', () => { r.NAME = name.value; });
                    liveFormat(amount, 'money');
                    amount.addEventListener('input', () => { r.AMOUNT = digits(amount.value) === '' ? '' : Number(digits(amount.value)); });
                });
                body.querySelectorAll('[data-remove]').forEach(b => b.addEventListener('click', () => { rows.splice(Number(b.dataset.remove), 1); drawLines(); }));
                body.querySelector('[data-add]').addEventListener('click', () => { rows.push({ NAME: '', AMOUNT: '' }); drawLines(rows.length - 1); });
                if (focusAt !== undefined) { const el = body.querySelector('#snw-name-' + focusAt); el.focus({ preventScroll: true }); keepInView(el.closest('.snw-line')); }
            };
            drawLines();
            return () => {
                const i = rows.findIndex(r => !r.NAME.trim() || r.AMOUNT === '');
                if (i >= 0) { body.querySelector('#snw-' + (rows[i].NAME.trim() ? 'amt-' : 'name-') + i).classList.add('is-invalid'); return 'Please enter each holdback’s name and amount.'; }
                a[step.key] = JSON.stringify(rows);
                return '';
            };
        },
        address(step, body) {
            const ad = a.address || {};
            // ad.line1: the street without the unit (ad.street has both, "123 Main St #4")
            const line1 = ad.line1 ?? ad.street ?? '';
            body.innerHTML = '<div data-search>' + field('', '<input id="snw-address" type="text" placeholder="Start typing the address" autocomplete="off" autocapitalize="words" spellcheck="false" role="combobox" aria-autocomplete="list" aria-expanded="false" aria-controls="snw-address-list" aria-label="Property address" value="' + esc(line1) + '">')
                + '<div class="addr-suggestions" id="snw-address-list" role="listbox"></div>'
                + '<p class="addr-selected"' + (ad.city ? '' : ' hidden') + '>' + CHECK_ICON + '<span>' + esc([ad.city, ((ad.state || '') + ' ' + (ad.zip || '')).trim()].filter(Boolean).join(', ')) + '</span></p></div>'
                + '<div class="addr-manual" hidden>'
                    + '<div class="field span-2" style="grid-column: 1 / -1"><label for="snw-street">Street Address</label><input id="snw-street" type="text" enterkeyhint="next" autocomplete="off" placeholder="123 Main St"></div>'
                    + field('City', '<input id="snw-city" type="text" enterkeyhint="next" autocomplete="off" placeholder="Phoenix">', 'snw-city')
                    + field('State', '<input id="snw-state" type="text" enterkeyhint="next" autocomplete="off" maxlength="20" placeholder="AZ">', 'snw-state')
                    + field('Zip', '<input id="snw-zip" type="text" inputmode="numeric" enterkeyhint="next" autocomplete="off" maxlength="10" placeholder="85251">', 'snw-zip')
                + '</div>'
                + '<div class="snw-unit">' + field('Unit (optional)', '<input id="snw-unit" type="text" enterkeyhint="next" autocomplete="off" autocapitalize="characters" spellcheck="false" maxlength="12" placeholder="e.g. 204" value="' + esc(ad.unit || '') + '">', 'snw-unit') + '</div>'
                + '<button type="button" class="addr-toggle">Can’t find it? Enter the address manually</button>';
            const unitBox = body.querySelector('#snw-unit');
            const search = body.querySelector('#snw-address');
            const list = body.querySelector('.addr-suggestions');
            const selected = body.querySelector('.addr-selected');
            const manual = body.querySelector('.addr-manual');
            const searchWrap = body.querySelector('[data-search]');
            const toggle = body.querySelector('.addr-toggle');
            const parts = { street: body.querySelector('#snw-street'), city: body.querySelector('#snw-city'), state: body.querySelector('#snw-state'), zip: body.querySelector('#snw-zip') };
            let chosen = ad.city ? { ...ad, street: line1 } : null;
            let places = null, session = null, results = [], highlighted = -1, timer = null, req = 0;
            const showManual = on => {
                manual.hidden = !on;
                searchWrap.hidden = on;
                toggle.textContent = on ? 'Search for the address instead' : 'Can’t find it? Enter the address manually';
                if (on && chosen) Object.keys(parts).forEach(k => { parts[k].value = chosen[k] || ''; });
                (on ? parts.street : search).focus();
            };
            toggle.addEventListener('click', () => showManual(manual.hidden));
            const closeList = () => { list.classList.remove('is-open'); search.setAttribute('aria-expanded', 'false'); highlighted = -1; };
            const drawList = () => {
                if (!results.length) { closeList(); return; }
                list.innerHTML = results.map((s, i) => {
                    const p = s.placePrediction;
                    return '<div class="addr-option' + (i === highlighted ? ' is-active' : '') + '" role="option" data-i="' + i + '">' + PIN_ICON
                        + '<span class="addr-option-text"><span class="addr-main">' + esc(p.mainText ? p.mainText.text : p.text.text) + '</span>'
                        + '<span class="addr-secondary">' + esc(p.secondaryText ? p.secondaryText.text : '') + '</span></span></div>';
                }).join('') + '<div class="addr-credit">Google Maps</div>';
                list.querySelectorAll('.addr-option').forEach(o => {
                    o.addEventListener('pointerdown', e => e.preventDefault());
                    o.addEventListener('click', () => choose(Number(o.dataset.i)));
                });
                list.classList.add('is-open');
                search.setAttribute('aria-expanded', 'true');
                // (on a phone, the suggestions can open under the keyboard)
                keepInView(list);
            };
            const fetchList = async text => {
                const id = ++req;
                try {
                    places = places || await loadPlaces();
                    session = session || new places.AutocompleteSessionToken();
                    const { suggestions } = await places.AutocompleteSuggestion.fetchAutocompleteSuggestions({
                        input: text, sessionToken: session, includedRegionCodes: ['us'],
                        includedPrimaryTypes: ['street_address', 'premise', 'subpremise'],
                        locationBias: { center: { lat: 33.4484, lng: -112.074 }, radius: 50000 },
                    });
                    if (id !== req) return;
                    results = (suggestions || []).filter(s => s.placePrediction).slice(0, 4);
                    highlighted = -1;
                    drawList();
                } catch (err) {
                    console.error('Google address suggestions unavailable:', err);
                    closeList();
                    showManual(true);
                    parts.street.value = parts.street.value || search.value.trim();
                }
            };
            const choose = async i => {
                const s = results[i];
                if (!s) return;
                closeList();
                const p = s.placePrediction;
                search.value = p.mainText ? p.mainText.text : p.text.text;
                try {
                    const place = p.toPlace();
                    await place.fetchFields({ fields: ['addressComponents'] });
                    const get = (type, short) => { const c = (place.addressComponents || []).find(c => c.types.includes(type)); return c ? (short ? c.shortText : c.longText) : ''; };
                    const line1 = [get('street_number'), get('route', true)].filter(Boolean).join(' ');
                    // Google's unit (when the suggestion had one) goes in the Unit box
                    const unit = get('subpremise');
                    if (unit) unitBox.value = unit;
                    chosen = {
                        street: line1 || search.value,
                        city: get('locality') || get('postal_town') || get('sublocality') || get('administrative_area_level_3'),
                        state: get('administrative_area_level_1', true),
                        zip: get('postal_code'),
                        // (the API keeps it as the page's County, e.g. "Maricopa")
                        county: get('administrative_area_level_2'),
                    };
                    search.value = chosen.street;
                    selected.querySelector('span').textContent = [chosen.city, (chosen.state + ' ' + chosen.zip).trim()].filter(Boolean).join(', ');
                    selected.hidden = false;
                    search.classList.remove('is-invalid');
                } catch (err) {
                    console.error('Could not load address details:', err);
                    chosen = null;
                }
                session = null;
            };
            search.addEventListener('input', () => {
                clearTimeout(timer);
                if (chosen) { chosen = null; selected.hidden = true; }
                const text = search.value.trim();
                if (text.length < 3) { results = []; closeList(); return; }
                timer = setTimeout(() => fetchList(text), 220);
            });
            search.addEventListener('keydown', e => {
                if (!list.classList.contains('is-open')) return;
                if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
                    e.preventDefault();
                    highlighted = (highlighted + (e.key === 'ArrowDown' ? 1 : -1) + results.length) % results.length;
                    drawList();
                } else if (e.key === 'Enter') {
                    e.preventDefault();
                    e.stopPropagation();
                    choose(highlighted >= 0 ? highlighted : 0);
                } else if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); closeList(); }
            });
            search.addEventListener('blur', () => setTimeout(closeList, 150));
            return {
                read() {
                    const addr = manual.hidden ? chosen : Object.fromEntries(Object.entries(parts).map(([k, el]) => [k, el.value.trim()]));
                    if (!addr) { search.classList.add('is-invalid'); return 'Please choose the address from the suggestions, or enter it manually.'; }
                    const missing = ['street', 'city', 'state', 'zip'].find(k => !addr[k]);
                    if (missing) { (manual.hidden ? search : parts[missing]).classList.add('is-invalid'); return 'Please fill in the full address (street, city, state and zip).'; }
                    // A unit typed into the street ("123 Main St Apt 4") moves to the Unit box
                    let street = addr.street.replace(/\s+/g, ' ').trim();
                    let unit = cleanUnit(unitBox.value);
                    const inStreet = street.match(UNIT_AT_END);
                    if (inStreet) { street = inStreet[1].replace(/[\s,]+$/, ''); unit = unit || cleanUnit(inStreet[2]); }
                    // The page keeps the unit in the street address ("123 Main St #4"), like the property APIs expect
                    a.address = { ...addr, line1: street, unit, street: unit ? street + ' #' + unit : street };
                    return '';
                },
            };
        },
    };

    // --- Drawing a question ---
    // How far along it is, and what the button does (an answer can add or drop questions)
    function progress() {
        const list = steps();
        const i = Math.max(0, list.findIndex(s => s.key === at));
        $('.snw-bar span').style.transform = 'scaleX(' + ((i + 1) / list.length) + ')';
        $('.snw-count').textContent = 'Question ' + (i + 1) + ' of ' + list.length;
        $('[data-next-text]').textContent = list[i].kind === 'note' ? 'Make A New Version' : i === list.length - 1 ? (a.exists ? 'Make New Version' : 'Add Property') : 'Next';
        backBtn.hidden = i === 0;
        return list[i];
    }
    function draw(direction) {
        const step = progress();
        at = step.key;
        $('.snw-progress').hidden = false;
        $('.dialog-foot').hidden = false;
        message.textContent = '';
        scroll.innerHTML = '<div class="snw-step' + (direction < 0 ? ' is-back' : '') + '"><h3 class="snw-question">' + esc(step.question) + '</h3>'
            + (step.hint ? '<p class="snw-help">' + esc(step.hint) + '</p>' : '') + '<div class="snw-body"></div></div>';
        read = KINDS[step.kind](step, scroll.querySelector('.snw-body'));
        if (read.read) read = read.read;
        scroll.scrollTop = 0;
        // The one box a question asks for is ready to type in
        const first = scroll.querySelector('input:not([type="radio"])');
        if (first && first.offsetParent) setTimeout(() => first.focus({ preventScroll: true }), 30);
    }
    const move = by => { const list = steps(); at = list[Math.max(0, list.findIndex(s => s.key === at) + by)].key; draw(by); };
    const setBusy = on => {
        busy = on;
        nextBtn.disabled = backBtn.disabled = on;
        nextBtn.classList.toggle('is-loading', on);
    };
    const ERRORS = {
        closed: 'That property is already closed, so a new version of it can’t be made here. Please contact Andrew Marth.',
        missing_address: 'Please fill in the full address (street, city, state and zip).',
    };
    const asked = extra => ctx.api({ action: 'createProperty', pageType: ctx.pageType, ...(ctx.client ? { clientId: ctx.client.id } : {}), address: a.address, ...extra });
    const errorText = json => (json.error === 'not_ready' ? notReadyText(ctx.client, json.missing) : ERRORS[json.error] || 'Something went wrong. Please try again.');

    // The keyboard's Enter (Next) moves to the question's next box; from the last one, on to the next question
    form.addEventListener('keydown', e => {
        if (e.key !== 'Enter' || e.defaultPrevented || !e.target.matches('input[type="text"]')) return;
        const boxes = [...scroll.querySelectorAll('input[type="text"]')].filter(b => b.offsetParent);
        const i = boxes.indexOf(e.target);
        if (i >= 0 && i < boxes.length - 1) { e.preventDefault(); boxes[i + 1].focus({ preventScroll: true }); keepInView(boxes[i + 1]); }
    });
    form.addEventListener('input', e => { if (e.target.classList) e.target.classList.remove('is-invalid'); message.textContent = ''; });
    form.addEventListener('change', () => { message.textContent = ''; });
    backBtn.addEventListener('click', () => { if (!busy) move(-1); });
    form.addEventListener('submit', async e => {
        e.preventDefault();
        if (busy) return;
        const problem = read();
        if (problem) { message.textContent = problem; return; }
        // The address: whether they already have it
        if (at === 'address') {
            setBusy(true);
            const json = await asked({ check: true }).catch(() => ({}));
            setBusy(false);
            if (!json.ok) { message.textContent = errorText(json); return; }
            a.exists = json.exists;
        }
        if (at !== steps().at(-1).key) { move(1); return; }
        // Added: the property APIs are asked, then its page opens
        setBusy(true);
        $('.snw-progress').hidden = true;
        $('.dialog-foot').hidden = true;
        scroll.innerHTML = '<div class="snw-looking"><i aria-hidden="true"></i><h3 class="snw-question">' + (a.exists ? 'Making a new version…' : 'Looking up your home…') + '</h3><p class="snw-help">This can take a few seconds.</p></div>';
        const json = await asked({ price: a.price, newVersion: Boolean(a.exists), answers: a, facts: (ctx.prefill || {}).facts }).catch(() => ({}));
        if (json.ok) { location.href = '/pages?page=' + encodeURIComponent(json.pageId); return; }
        setBusy(false);
        if (json.error === 'exists') { a.exists = true; at = 'exists'; }
        draw(0);
        if (json.error !== 'exists') message.textContent = errorText(json);
    });

    const close = () => { if (!busy) dialog.close(); };
    dialog.querySelectorAll('[data-close]').forEach(b => b.addEventListener('click', close));
    dialog.addEventListener('click', e => { if (e.target === dialog) close(); });
    dialog.addEventListener('cancel', e => { if (busy) e.preventDefault(); });

    return {
        open(next) {
            ctx = next;
            const pre = ctx.prefill || {};
            a = { ...(pre.address ? { address: { ...pre.address, line1: pre.address.street } } : {}), ...(pre.price ? { price: String(pre.price) } : {}) };
            at = steps()[0].key;
            $('#np-title').textContent = 'New Property' + (ctx.client ? ' for ' + nameOf(ctx.client) : '');
            setBusy(false);
            draw(1);
            dialog.showModal();
            lockPageScroll(dialog);
        },
    };
}
