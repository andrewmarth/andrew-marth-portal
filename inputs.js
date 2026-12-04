// The portal's own inputs. No page uses the browser's dropdowns, date pickers, suggestion lists, checkboxes or radio buttons:
// with this file on a page (every page has it), they're all replaced on their own. Write a plain <select>,
// <input type="date">, <input list>, checkbox or radio; its value and events work as usual, and nothing else is needed.
//   Dropdowns and dates open a pop-up floating over whatever is open (on phones too), and a tap picks and closes.
//   <option>: option.choice = { main, sub, icon } shows more than its text. An empty choice ending in "..." isn't listed.
// A field built from a button opens the same pop-up with openChoices (it keeps its own value):
//   openChoices({ title, items: () => [{ value, main, sub, icon, on, disabled, tag }], onPick(value),
//     multiple (stays open, with Done), search (a search box even on a short list), note: () => text under the list, add: { text, onClick, first }, typed (text of its own is allowed) })
import { fitSheetToKeyboard } from '/keyboard-fit.js';

const svg = (d, w = 2.4) => '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="' + w + '" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">' + d + '</svg>';
const CHECK = svg('<path d="M20 6 9 17l-5-5"/>', 3);
const image = (d, color, w) => 'url("data:image/svg+xml,' + encodeURIComponent('<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="none" stroke="' + color + '" stroke-width="' + w + '" stroke-linecap="round" stroke-linejoin="round">' + d + '</svg>') + '")';
const CSS = `
:root { --ui-bg: #e6dfd5; --ui-hi: rgba(255, 251, 245, 0.92); --ui-lo: rgba(146, 125, 101, 0.42);
    --ui-in: inset 3px 3px 7px var(--ui-lo), inset -3px -3px 7px var(--ui-hi); --ui-out: 3px 3px 7px var(--ui-lo), -3px -3px 7px var(--ui-hi); }
/* Closed fields: an arrow or a calendar in place of the browser's */
select, input[type="date"] {
    -webkit-appearance: none; appearance: none; cursor: pointer; padding-right: 40px !important;
    background-image: ${image('<path d="m6 9 6 6 6-6"/>', '#4e513e', 2.5)} !important;
    background-repeat: no-repeat !important; background-position: right 14px center !important; background-size: 16px !important;
}
input[type="date"] { background-image: ${image('<rect x="3" y="4" width="18" height="18" rx="3"/><path d="M16 2v4M8 2v4M3 10h18"/>', '#4e513e', 2.2)} !important; background-size: 18px !important; }
input[type="date"]::-webkit-date-and-time-value { text-align: left; }
input::-webkit-calendar-picker-indicator, input[type="search"]::-webkit-search-cancel-button { display: none !important; }
/* (pages that don't have the new look yet: the fields do) */
body:not(.soft-ui) :is(select, input[type="date"], .picker-btn) { background-color: var(--ui-bg) !important; border: none !important; border-radius: 999px !important; box-shadow: var(--ui-in); }
body:not(.soft-ui) :is(select, input[type="date"]).is-invalid { box-shadow: var(--ui-in), 0 0 0 2px #9a5d40; }
/* Checkboxes and radio buttons: pressed in, then olive with a check (or a dot) */
input:is([type="checkbox"], [type="radio"]) {
    -webkit-appearance: none; appearance: none; width: 22px; height: 22px; min-height: 0; margin: 0; padding: 0 !important; flex: none; cursor: pointer;
    border: none !important; border-radius: 7px !important; background: var(--ui-bg) center / 74% no-repeat !important; box-shadow: var(--ui-in) !important;
}
input[type="radio"] { border-radius: 50% !important; }
input[type="checkbox"]:checked { background-color: #4e513e !important; background-image: ${image('<path d="M20 6 9 17l-5-5"/>', '#e9e2d8', 3.6)} !important; box-shadow: var(--ui-out) !important; }
input[type="radio"]:checked { background: radial-gradient(circle, #e9e2d8 0 32%, #4e513e 36%) !important; box-shadow: var(--ui-out) !important; }
input:is([type="checkbox"], [type="radio"]):focus-visible { outline: 3px solid #c09050; outline-offset: 2px; }
input:is([type="checkbox"], [type="radio"]):disabled { opacity: 0.5; cursor: default; }

/* The pop-up: floating in the middle of the screen (of what the keyboard leaves), over any other menu */
html:has(dialog.ui-pop[open]) { overflow: hidden; }
dialog.ui-pop.ui-pop {
    width: calc(100% - 40px); max-width: 400px; max-height: min(620px, calc(100dvh - 48px)); margin: auto; bottom: var(--kb-lift, 0px); padding: 0; overflow: hidden;
    border: none; border-radius: 28px; background: var(--ui-bg); color: #4f2d2c; font-size: 1rem; box-shadow: 0 24px 60px rgba(14, 42, 59, 0.45);
}
dialog.ui-pop.is-keyboard { max-height: calc(var(--kb-visible, 100dvh) - 24px) !important; }
dialog.ui-pop[open] { display: flex; flex-direction: column; animation: ui-pop 0.2s cubic-bezier(0.16, 1, 0.3, 1); }
dialog.ui-pop::backdrop { background: rgba(14, 42, 59, 0.45); }
@keyframes ui-pop { from { opacity: 0; transform: scale(0.94); } }
@media (prefers-reduced-motion: reduce) { dialog.ui-pop[open] { animation: none; } }
.ui-pop :is(button, input) { font: inherit; color: inherit; }
.ui-pop button { border: none; background: none; cursor: pointer; -webkit-tap-highlight-color: transparent; }
.ui-pop button:focus-visible { outline: 3px solid #c09050; outline-offset: -2px; }
.ui-pop [hidden] { display: none !important; }
.ui-head { display: flex; align-items: center; gap: 14px; padding: 18px 18px 14px 22px; }
.ui-head h2 { flex: 1; min-width: 0; margin: 0; font-family: 'Bricolage Grotesque', sans-serif; font-size: 1.25rem; line-height: 1.2; color: #0e2a3b; overflow-wrap: anywhere; }
.ui-head button { flex: none; display: grid; place-items: center; width: 40px; height: 40px; border-radius: 50%; box-shadow: var(--ui-out); }
.ui-pop svg { display: block; width: 18px; height: 18px; }
.ui-type { padding: 0 22px 14px 22px; }
.ui-type input { width: 100%; min-height: 48px; padding: 8px 18px; border: none; border-radius: 999px; background: var(--ui-bg); box-shadow: var(--ui-in); }
.ui-type input[aria-invalid="true"] { box-shadow: var(--ui-in), 0 0 0 2px #9a5d40 !important; }
.ui-type input:focus { outline: none; box-shadow: var(--ui-in), 0 0 0 3px rgba(192, 144, 80, 0.55); }
.ui-list { flex: 1; min-height: 0; padding: 4px 20px 20px 20px; overflow-y: auto; overscroll-behavior: contain; scrollbar-width: none; border-top: 1px solid rgba(146, 125, 101, 0.28); }
.ui-list::-webkit-scrollbar { display: none; }
.ui-item { display: flex; align-items: center; gap: 12px; width: 100%; min-height: 52px; margin-top: 12px; padding: 8px 16px; border-radius: 18px; box-shadow: var(--ui-out); text-align: left; line-height: 1.3; }
.ui-item > span:not([class]) { flex: 1; min-width: 0; overflow-wrap: anywhere; font-weight: bold; }
.ui-item small { display: block; font-size: 0.85rem; font-weight: normal; opacity: 0.75; }
.ui-icon { flex: none; color: #c09050; }
.ui-icon svg { width: 20px; height: 20px; }
.ui-tag { flex: none; padding: 3px 10px; border-radius: 999px; background: #4e513e; color: #e9e2d8; font-size: 0.75rem; font-weight: bold; }
.ui-mark { flex: none; color: #4e513e; visibility: hidden; }
.ui-item[aria-selected="true"] { box-shadow: var(--ui-in); }
.ui-item[aria-selected="true"] .ui-mark { visibility: visible; }
.ui-box { flex: none; display: grid; place-items: center; width: 22px; height: 22px; border-radius: 7px; box-shadow: var(--ui-in); color: transparent; }
.ui-box svg { width: 14px; height: 14px; }
.ui-item[aria-selected="true"] .ui-box { background: #4e513e; color: #e9e2d8; box-shadow: var(--ui-out); }
.ui-item:disabled { opacity: 0.45; cursor: default; }
.ui-item.is-add { color: #9a5d40; }
@media (hover: hover) { .ui-item:not(:disabled):hover { background: rgba(146, 125, 101, 0.14); } }
.ui-empty { margin: 14px 8px; opacity: 0.75; }
.ui-foot { display: flex; align-items: center; justify-content: space-between; gap: 12px; padding: 12px 22px 16px 22px; border-top: 1px solid rgba(146, 125, 101, 0.28); font-size: 0.92rem; }
.ui-foot button { min-height: 44px; padding: 8px 20px; border-radius: 999px; font-weight: bold; color: #4e513e; box-shadow: var(--ui-out); }
.ui-foot button.is-main { background: linear-gradient(145deg, #5d614b, #464939); color: #e9e2d8; }
/* The calendar */
.ui-cal { padding: 10px 18px 12px 18px; overflow-y: auto; border-top: 1px solid rgba(146, 125, 101, 0.28); }
.ui-month { display: flex; align-items: center; gap: 6px; margin-bottom: 8px; }
.ui-month button { display: grid; place-items: center; min-width: 40px; height: 40px; border-radius: 999px; box-shadow: var(--ui-out); }
.ui-month .ui-jump { flex: 1; display: flex; align-items: center; justify-content: center; gap: 4px; font-weight: bold; box-shadow: none; }
.ui-jump svg { width: 14px; height: 14px; }
.ui-month button:disabled { opacity: 0.35; cursor: default; }
.ui-days { display: grid; grid-template-columns: repeat(7, 1fr); gap: 3px; text-align: center; }
.ui-days span { padding: 4px 0; font-size: 0.75rem; font-weight: bold; opacity: 0.6; }
.ui-days button { justify-self: center; width: 40px; height: 40px; padding: 0; border-radius: 50%; }
.ui-jumps { display: grid; grid-template-columns: repeat(3, 1fr); gap: 8px; max-height: 290px; padding: 4px; overflow-y: auto; overscroll-behavior: contain; scrollbar-width: none; }
.ui-jumps button { min-height: 46px; border-radius: 16px; font-weight: bold; }
.ui-days .is-today { box-shadow: inset 0 0 0 2px #c09050; }
.ui-cal button[aria-pressed="true"] { background: #4e513e; color: #e9e2d8; font-weight: bold; box-shadow: none; }
.ui-days button:disabled { opacity: 0.3; cursor: default; }
@media (hover: hover) { .ui-days button:not(:disabled, [aria-pressed="true"]):hover, .ui-jumps button:not([aria-pressed="true"]):hover { background: rgba(146, 125, 101, 0.14); } }
`;
document.head.append(Object.assign(document.createElement('style'), { textContent: CSS }));

const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const canHover = matchMedia('(hover: hover)');
let pop = null;
// Opens the pop-up (one, used over and over) with this inside. from: the field, focused again when it closes.
function openPop(title, html, from) {
    if (!pop) {
        pop = document.createElement('dialog');
        pop.className = 'ui-pop';
        document.body.append(pop);
        pop.addEventListener('click', e => { e.stopPropagation(); if (e.target === pop || e.target.closest('[data-close]')) pop.close(); });
    }
    if (pop.open) pop.close();
    // (a text box being typed in isn't focused again afterwards: its keyboard would come back up)
    const now = document.activeElement;
    if (from && from !== now && canHover.matches) from.focus({ preventScroll: true });
    else if (now && now !== from && now.matches('input, textarea')) now.blur();
    pop.style.height = '';
    pop.setAttribute('aria-label', title);
    pop.innerHTML = '<div class="ui-head"><h2>' + esc(title) + '</h2><button type="button" data-close aria-label="Close">' + svg('<path d="M18 6 6 18"/><path d="m6 6 12 12"/>') + '</button></div>' + html;
    pop.showModal();
    fitSheetToKeyboard(pop, { sheet: pop, scroller: pop });
    return pop;
}

export function openChoices({ title, items, onPick, multiple, search: always, note, add, typed, from }) {
    const search = always || typed !== undefined || items().length > 8;
    const dialog = openPop(title, (search ? '<div class="ui-type"><input type="text" autocomplete="off" spellcheck="false" placeholder="' + (typed !== undefined ? 'Type or choose' : 'Search') + '" aria-label="' + (typed !== undefined ? esc(title) : 'Search') + '"></div>' : '')
        + '<div class="ui-list" role="listbox"' + (multiple ? ' aria-multiselectable="true"' : '') + '></div>'
        + (multiple ? '<div class="ui-foot"><span></span><button type="button" class="is-main" data-close>Done</button></div>' : ''), from);
    const list = dialog.querySelector('.ui-list'), box = dialog.querySelector('.ui-type input');
    if (typed) box.value = typed;
    let filter = '';
    const draw = () => {
        const q = filter.toLowerCase(), all = items();
        const shown = all.filter(x => (x.main + ' ' + (x.sub || '')).toLowerCase().includes(q));
        const addRow = add ? '<button type="button" class="ui-item is-add" data-add><span class="ui-icon">' + svg('<path d="M12 5v14"/><path d="M5 12h14"/>') + '</span><span>' + esc(add.text) + '</span></button>' : '';
        const own = typed !== undefined && filter && !all.some(x => x.main.toLowerCase() === q) ? '<button type="button" class="ui-item" data-own><span>Use “' + esc(filter) + '”</span></button>' : '';
        list.innerHTML = (add && add.first ? addRow : '') + own + shown.map(x => '<button type="button" class="ui-item" role="option" data-i="' + all.indexOf(x) + '" aria-selected="' + Boolean(x.on) + '"' + (x.disabled ? ' disabled' : '') + '>'
            + (multiple ? '<span class="ui-box">' + CHECK + '</span>' : x.icon ? '<span class="ui-icon">' + x.icon + '</span>' : '')
            + '<span>' + esc(x.main) + (x.sub ? '<small>' + esc(x.sub) + '</small>' : '') + '</span>' + (x.tag ? '<span class="ui-tag">' + esc(x.tag) + '</span>' : '') + (multiple ? '' : '<span class="ui-mark">' + CHECK + '</span>') + '</button>').join('')
            + (shown.length || own ? '' : '<p class="ui-empty">Nothing matches.</p>') + (add && !add.first ? addRow : '');
        if (multiple) dialog.querySelector('.ui-foot span').textContent = note ? note() : '';
    };
    const pick = value => { if (!multiple) dialog.close(); onPick(value); if (multiple) { const at = document.activeElement.dataset.i; draw(); const again = list.querySelector('[data-i="' + at + '"]'); if (again) again.focus({ preventScroll: true }); } };
    list.addEventListener('click', e => {
        const b = e.target.closest('button');
        if (!b) return;
        if ('add' in b.dataset) { dialog.close(); add.onClick(); } else pick('own' in b.dataset ? filter : items()[b.dataset.i].value);
    });
    if (box) {
        box.addEventListener('input', () => { filter = box.value.trim(); draw(); });
        box.addEventListener('keydown', e => { if (e.key === 'Enter') { e.preventDefault(); const first = list.querySelector('[data-own], [data-i]:not(:disabled)'); if (filter && first) first.click(); } });
    }
    // Up and down move through the list
    dialog.onkeydown = e => {
        const step = { ArrowDown: 1, ArrowUp: -1 }[e.key];
        if (!step) return;
        const all = [...list.querySelectorAll('button:not(:disabled)')];
        if (!all.length) return;
        e.preventDefault();
        all[(all.indexOf(document.activeElement) + step + all.length) % all.length].focus();
    };
    draw();
    // (it keeps its height while a search narrows the list)
    if (search) dialog.style.height = dialog.offsetHeight + 'px';
    const on = list.querySelector('[aria-selected="true"]');
    if (on) on.scrollIntoView({ block: 'center' });
    (box && canHover.matches ? box : on || list.querySelector('button') || dialog.querySelector('[data-close]')).focus({ preventScroll: true });
}

// --- Dates: a calendar, with a box to type one in. Dates are YYYY-MM-DD ('' for none), like the field's own value. ---
const MONTHS = Array.from({ length: 12 }, (_, m) => new Date(2026, m, 1).toLocaleDateString('en-US', { month: 'long' }));
const isoOf = (y, m, d) => y + '-' + String(m + 1).padStart(2, '0') + '-' + String(d).padStart(2, '0');
const shownDate = iso => (iso ? Number(iso.slice(5, 7)) + '/' + Number(iso.slice(8)) + '/' + iso.slice(0, 4) : '');
function typedDate(text) {
    const m = text.match(/^(\d{1,2})\/(\d{1,2})\/(\d{4})$/);
    const d = m && new Date(+m[3], m[1] - 1, +m[2]);
    return d && d.getMonth() === m[1] - 1 && +m[3] > 1799 ? isoOf(+m[3], m[1] - 1, +m[2]) : '';
}
export function openDate({ title, value, min, max, onPick, from }) {
    const now = new Date(), today = isoOf(now.getFullYear(), now.getMonth(), now.getDate());
    const allowed = iso => (!min || iso >= min) && (!max || iso <= max);
    const start = value || (allowed(today) ? today : min && today < min ? min : max);
    let year = +start.slice(0, 4), month = start.slice(5, 7) - 1, picked = value || '', view = 'days';
    const dialog = openPop(title, '<div class="ui-type"><input type="text" inputmode="numeric" maxlength="10" autocomplete="off" placeholder="mm/dd/yyyy" aria-label="Type the date" value="' + shownDate(value) + '"></div><div class="ui-cal"></div>'
        + '<div class="ui-foot"><button type="button" data-clear>Clear</button><button type="button" data-today' + (allowed(today) ? '' : ' hidden') + '>Today</button><button type="button" class="is-main" data-done hidden>Done</button></div>', from);
    const cal = dialog.querySelector('.ui-cal'), box = dialog.querySelector('input'), done = dialog.querySelector('[data-done]');
    const pick = iso => { dialog.close(); onPick(iso); };
    const arrow = (by, d, label) => { const edge = by < 0 ? isoOf(year, month, 1) : isoOf(year, month, 31); return '<button type="button" data-by="' + by + '" aria-label="' + label + '"' + ((by < 0 ? min && min >= edge : max && max <= edge) ? ' disabled' : '') + '>' + svg(d) + '</button>'; };
    const draw = () => {
        const jump = (to, text) => '<button type="button" class="ui-jump" data-view="' + (view === to ? 'days' : to) + '" aria-expanded="' + (view === to) + '">' + text + svg('<path d="m6 9 6 6 6-6"/>') + '</button>';
        const choice = (key, v, text, on) => '<button type="button" data-' + key + '="' + v + '" aria-pressed="' + on + '">' + text + '</button>';
        let body;
        if (view === 'months') body = '<div class="ui-jumps">' + MONTHS.map((m, i) => choice('m', i, m.slice(0, 3), i === month)).join('') + '</div>';
        else if (view === 'years') {
            const first = min ? +min.slice(0, 4) : Math.min(year, now.getFullYear() - 100), last = max ? +max.slice(0, 4) : Math.max(year, now.getFullYear() + 20);
            body = '<div class="ui-jumps">' + Array.from({ length: last - first + 1 }, (_, i) => choice('y', first + i, first + i, first + i === year)).join('') + '</div>';
        } else {
            body = '<div class="ui-days">' + ['Su', 'Mo', 'Tu', 'We', 'Th', 'Fr', 'Sa'].map(d => '<span>' + d + '</span>').join('')
                + Array.from({ length: new Date(year, month + 1, 0).getDate() }, (_, i) => { const iso = isoOf(year, month, i + 1); return '<button type="button" data-d="' + iso + '" aria-pressed="' + (iso === picked) + '"' + (iso === today ? ' class="is-today"' : '') + (allowed(iso) ? '' : ' disabled')
                    + (i ? '' : ' style="grid-column: ' + (new Date(year, month, 1).getDay() + 1) + '"') + '>' + (i + 1) + '</button>'; }).join('') + '</div>';
        }
        cal.innerHTML = '<div class="ui-month">' + arrow(-1, '<path d="m15 5-6 6 6 6"/>', 'Previous month') + jump('months', MONTHS[month]) + jump('years', year) + arrow(1, '<path d="m9 5 6 6-6 6"/>', 'Next month') + '</div>' + body;
        const on = view === 'years' && cal.querySelector('[aria-pressed="true"]');
        if (on) on.parentElement.scrollTop = on.offsetTop - on.parentElement.offsetTop - 120;
    };
    cal.addEventListener('click', e => {
        const b = e.target.closest('button');
        if (!b) return;
        const s = b.dataset;
        if (s.d) { pick(s.d); return; }
        if (s.by) { const d = new Date(year, month + Number(s.by), 1); year = d.getFullYear(); month = d.getMonth(); view = 'days'; }
        if (s.view) view = s.view;
        if (s.m) { month = Number(s.m); view = 'days'; }
        if (s.y) { year = Number(s.y); view = 'days'; }
        draw();
    });
    const read = () => { const iso = typedDate(box.value); return iso && allowed(iso) ? iso : ''; };
    box.addEventListener('input', e => {
        // (the slashes go in on their own)
        if (!/^delete/.test(e.inputType || '')) box.value = box.value.replace(/[^\d/]/g, '').replace(/^(\d{2}|[2-9])(?=\d|$)/, '$1/').replace(/^(\d{1,2}\/)(\d{2}|[4-9])(?=\d|$)/, '$1$2/').replace(/\/+/g, '/');
        const iso = read();
        done.hidden = !iso;
        box.setAttribute('aria-invalid', String(!iso && box.value.length > 7 && /d{4}$/.test(box.value)));
        if (iso) { picked = iso; year = +iso.slice(0, 4); month = iso.slice(5, 7) - 1; view = 'days'; draw(); }
    });
    box.addEventListener('keydown', e => { if (e.key === 'Enter') { e.preventDefault(); if (read()) pick(read()); } });
    done.addEventListener('click', () => pick(read()));
    dialog.querySelector('[data-clear]').addEventListener('click', () => pick(''));
    dialog.querySelector('[data-today]').addEventListener('click', () => pick(today));
    dialog.onkeydown = null;
    draw();
    (cal.querySelector('[aria-pressed="true"]') || cal.querySelector('.is-today:not(:disabled)') || dialog.querySelector('[data-close]')).focus({ preventScroll: true });
}

// --- The browser's own fields: tapped, clicked or opened with the keyboard, they open these instead ---
const nativeOf = el => { const f = el instanceof Element && el.closest('select, input[type="date"], input[list], input[data-list]'); return f && !f.disabled && !f.multiple ? f : null; };
function nameOf(f) {
    const label = f.labels && f.labels[0] && f.labels[0].cloneNode(true);
    if (label) label.querySelectorAll('select, input, button, small').forEach(x => x.remove());
    const by = document.getElementById(f.getAttribute('aria-labelledby'));
    const near = f.closest('.field, .reo-field, .ps-field');
    return (f.getAttribute('aria-label') || (label && label.textContent) || (by && by.textContent) || ((near && near.querySelector('label, .field-label, .ps-label')) || {}).textContent || (f.type === 'date' ? 'Choose A Date' : 'Choose One')).trim();
}
const set = (f, value) => {
    if (f.value === value) return;
    f.value = value;
    ['input', 'change'].forEach(type => f.dispatchEvent(new Event(type, { bubbles: true })));
};
export function openField(f, from = f) {
    const title = nameOf(f);
    if (f.type === 'date') { openDate({ title, value: f.value, min: f.min, max: f.max, from, onPick: v => set(f, v) }); return; }
    if (f.matches('input')) {
        const options = [...document.getElementById(f.dataset.list || f.getAttribute('list')).options].map(o => o.value);
        openChoices({ title, from, typed: f.value, items: () => options.map(v => ({ value: v, main: v, on: v === f.value })), onPick: v => set(f, v) });
        return;
    }
    const options = [...f.options].filter(o => !o.hidden && !(o.value === '' && /(\.\.\.|…)$/.test(o.text)));
    openChoices({ title, from, items: () => options.map(o => ({ value: o.value, main: o.text, disabled: o.disabled, on: o.selected, ...o.choice })), onPick: v => set(f, v) });
}
// A finger that scrolls the page doesn't open anything
let touch = null;
document.addEventListener('touchstart', e => { const t = e.touches[0]; touch = { x: t.clientX, y: t.clientY }; }, { capture: true, passive: true });
document.addEventListener('touchend', e => {
    const f = nativeOf(e.target), t = e.changedTouches[0];
    if (!f) return;
    if (e.cancelable) e.preventDefault();
    if (touch && Math.hypot(t.clientX - touch.x, t.clientY - touch.y) < 10) openField(f);
}, { capture: true, passive: false });
document.addEventListener('mousedown', e => { if (nativeOf(e.target)) e.preventDefault(); }, true);
document.addEventListener('click', e => {
    const label = e.target instanceof Element && e.target.closest('label');
    const f = nativeOf(e.target) || (label && !e.target.closest('button, a, input') && label.control && nativeOf(label.control));
    if (f) { e.preventDefault(); openField(f); }
}, true);
document.addEventListener('keydown', e => {
    const f = nativeOf(e.target);
    if (!f || e.ctrlKey || e.metaKey) return;
    const text = f.matches('input:not([type="date"])');
    if (text ? e.key === 'ArrowDown' : [' ', 'Enter', 'ArrowDown', 'ArrowUp', 'F4'].includes(e.key) || (f.type === 'date' && e.key.length === 1)) { e.preventDefault(); openField(f); }
}, true);
// (the browser's suggestion list would open under a box with one)
document.addEventListener('focusin', e => { if (e.target.matches && e.target.matches('input[list]')) { e.target.dataset.list = e.target.getAttribute('list'); e.target.removeAttribute('list'); } }, true);
// (on an iPhone, focusing one from a script can open the browser's own picker)
[HTMLInputElement, HTMLSelectElement].forEach(type => { type.prototype.focus = function (options) { if (canHover.matches || nativeOf(this) !== this) HTMLElement.prototype.focus.call(this, options); }; });
