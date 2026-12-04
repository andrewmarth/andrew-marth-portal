// The client menu (a searchable list, with Add New Client for admins) and the New Client form: the home page's My Clients, My
// Buyers and Trash, and Settings' Edit Clients. Styles are in soft-ui.css.
import { ensureDialogStyles, lockPageScroll } from '/income-editor.js';

const escapeHtml = s => String(s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
export const formatPhone = id => id.length === 10 ? '(' + id.slice(0, 3) + ') ' + id.slice(3, 6) + '-' + id.slice(6) : id;
const digitsOnly = v => String(v || '').replace(/\D/g, '');
const PERSON_ICON = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="12" cy="8" r="4"/><path d="M4 21a8 8 0 0 1 16 0"/></svg>';
const CHECK_ICON = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="3" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M20 6 9 17l-5-5"/></svg>';
const CLOSE_ICON = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M18 6 6 18"/><path d="m6 6 12 12"/></svg>';

// A field that opens a menu of clients. onPick(client or null) runs on every change, and once at the start.
// onAdd(): the menu's Add New Client button (admins).
export function mountClientPicker(mount, clients, { title, placeholder, selectedId, onPick, onAdd }) {
    let chosen = clients.find(c => c.id === selectedId) || null;
    mount.innerHTML = '<button type="button" class="client-picker-btn" aria-haspopup="dialog"></button>';
    const button = mount.firstElementChild;
    const show = () => {
        button.textContent = chosen ? chosen.name || formatPhone(chosen.id) : placeholder;
        button.classList.toggle('is-placeholder', !chosen);
        onPick(chosen);
    };
    button.addEventListener('click', () => openClientMenu({ title, clients, chosen, onAdd, pick: c => { chosen = c; show(); } }));
    show();
}
export function openMenu(className, title, html) {
    ensureDialogStyles();
    const dialog = document.createElement('dialog');
    dialog.className = 'income-dialog ' + className;
    dialog.setAttribute('aria-labelledby', className + '-title');
    dialog.innerHTML = '<form class="income-form" novalidate><div class="dialog-head"><h2 id="' + className + '-title">' + escapeHtml(title) + '</h2>'
        + '<button type="button" class="close-btn" data-close aria-label="Close">' + CLOSE_ICON + '</button></div>' + html + '</form>';
    document.body.append(dialog);
    dialog.querySelectorAll('[data-close]').forEach(b => b.addEventListener('click', () => dialog.close()));
    dialog.addEventListener('click', e => { if (e.target === dialog && !dialog.dataset.busy) dialog.close(); });
    dialog.addEventListener('cancel', e => { if (dialog.dataset.busy) e.preventDefault(); });
    dialog.addEventListener('close', () => dialog.remove());
    dialog.showModal();
    lockPageScroll(dialog);
    return dialog;
}
function openClientMenu({ title, clients, chosen, pick, onAdd }) {
    const dialog = openMenu('client-menu', title, '<div class="cm-search field"><input type="search" placeholder="Search name or phone" aria-label="Search name or phone" autocomplete="off"></div>'
        + '<div class="dialog-scroll"><div class="cm-list">' + clients.map((c, i) => '<button type="button" class="cm-option" data-i="' + i + '" aria-current="' + (chosen === c) + '">' + PERSON_ICON
            + '<span><b>' + escapeHtml(c.name || formatPhone(c.id)) + '</b>' + (c.name ? '<small>' + escapeHtml(formatPhone(c.id)) + '</small>' : '') + '</span>' + (chosen === c ? CHECK_ICON : '') + '</button>').join('')
        + '<p class="cm-empty" hidden>No one matches.</p></div></div>'
        + (onAdd ? '<div class="dialog-foot"><div class="form-actions"><button type="button" class="btn" data-add>Add New Client</button></div></div>' : ''));
    // (floating, like every dropdown: /inputs.js)
    dialog.classList.add('float-dialog');
    const search = dialog.querySelector('input');
    const options = [...dialog.querySelectorAll('.cm-option')];
    const filter = () => {
        const q = search.value.trim().toLowerCase();
        const typed = digitsOnly(q);
        options.forEach((o, i) => { o.hidden = !((clients[i].name || '').toLowerCase().includes(q) || (typed && clients[i].id.includes(typed))); });
        dialog.querySelector('.cm-empty').hidden = options.some(o => !o.hidden);
    };
    // (the menu keeps its height while the list narrows)
    const list = dialog.querySelector('.cm-list');
    list.style.minHeight = Math.min(list.offsetHeight, list.parentElement.clientHeight - 40) + 'px';
    search.addEventListener('input', filter);
    // (Enter picks the first match)
    dialog.querySelector('form').addEventListener('submit', e => {
        e.preventDefault();
        const first = options.find(o => !o.hidden);
        if (search.value.trim() && first) first.click();
    });
    options.forEach((o, i) => o.addEventListener('click', () => { dialog.close(); pick(clients[i]); }));
    if (onAdd) dialog.querySelector('[data-add]').addEventListener('click', () => onAdd(dialog));
    // (a phone's keyboard stays down until it's asked for)
    if (matchMedia('(hover: hover)').matches) search.focus(); else dialog.querySelector('.close-btn').focus();
}

// --- New Client (admins): last name is optional; the rest of their details are added in Settings' Edit Clients ---
const NC_ROLES = [
    { key: 'buyer', label: 'Buyer', col: 'BUYER' },
    { key: 'seller', label: 'Seller', col: 'SELLER' },
    { key: 'landlord', label: 'Landlord', col: 'LANDLORD' },
    { key: 'flipper', label: 'Flipper', col: 'FLIPPER' },
    { key: 'lender', label: 'Lender', col: 'LENDER' },
    { key: 'wholesaler', label: 'Wholesaler', col: 'WHOLESALER' },
    { key: 'preflipper', label: 'Preflipper', col: 'PREFLIPPER' },
];
const TILE_ICON = d => '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">' + d + '</svg>';
const ROLE_ICONS = {
    'buyer': TILE_ICON('<path d="M3 10.5 12 3l9 7.5"/><path d="M5 9.5V21h14V9.5"/><path d="M10 21v-6h4v6"/>'),
    'seller': TILE_ICON('<path d="M20.6 13.4 13.4 20.6a2 2 0 0 1-2.8 0L3 13V3h10l7.6 7.6a2 2 0 0 1 0 2.8Z"/><circle cx="7.5" cy="7.5" r="1.5"/>'),
    'landlord': TILE_ICON('<circle cx="7.5" cy="15.5" r="4.5"/><path d="m10.7 12.3 9.3-9.3"/><path d="m16 7 3 3"/><path d="m14 9 2 2"/>'),
    'flipper': TILE_ICON('<path d="m15 12-8.5 8.5a2.1 2.1 0 0 1-3-3L12 9"/><path d="M17.6 15 22 10.6"/><path d="m20.9 11.7-1.3-1.3a2.4 2.4 0 0 1-.7-1.7V7.5l-2.2-2.3A6 6 0 0 0 12.6 3.6l-1 .1 1.5 1.5a2.4 2.4 0 0 1 .7 1.7v1.4l2.3 2.3h1.3a2.4 2.4 0 0 1 1.7.7l1.2 1.1"/>'),
    'lender': TILE_ICON('<path d="m3 10 9-6 9 6"/><path d="M5 10v9"/><path d="M19 10v9"/><path d="M9 10v9"/><path d="M15 10v9"/><path d="M3 21h18"/>'),
    'wholesaler': TILE_ICON('<rect x="3" y="7" width="18" height="13" rx="2"/><path d="M8 7V5a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2"/><path d="M3 13h18"/>'),
    'preflipper': TILE_ICON('<path d="M12 3v3"/><path d="M18.4 5.6 16.3 7.7"/><path d="M21 12h-3"/><path d="M6 12H3"/><path d="M7.7 7.7 5.6 5.6"/><circle cx="12" cy="14" r="4"/><path d="M12 18v3"/>'),
};
const formatTyped = d => !d ? '' : d.length < 4 ? '(' + d : d.length < 7 ? '(' + d.slice(0, 3) + ') ' + d.slice(3) : '(' + d.slice(0, 3) + ') ' + d.slice(3, 6) + '-' + d.slice(6, 10);

// create(phone, values): saves them, resolving to the API's answer. onAdded(client) runs once they're saved, with the pop-up
// closed.
export function openNewClient(create, onAdded) {
    const box = (col, label, more = '') => '<input type="text" data-new-col="' + col + '" aria-label="' + escapeHtml(label) + '" autocomplete="off" ' + more + '>';
    const dialog = openMenu('nc-dialog', 'New Client', '<div class="dialog-scroll">'
        + '<div class="field"><span class="field-label">Legal Name</span><div class="nc-names">' + box('FIRST NAME', 'Legal first name', 'maxlength="50" placeholder="First"') + box('LAST NAME', 'Legal last name (optional)', 'maxlength="50" placeholder="Last (optional)"') + '</div></div>'
        + '<div class="field"><label class="field-label" for="nc-phone">Phone</label><input id="nc-phone" type="tel" inputmode="tel" autocomplete="off" placeholder="(480) 555-0123"></div>'
        + '<fieldset class="field" style="border: none"><legend class="field-label">Roles (select all that apply)</legend><div class="nc-tiles">' + NC_ROLES.map(x => '<div class="nc-tile"><input type="checkbox" id="nc-' + x.key + '" data-col="' + x.col + '">'
            + '<label for="nc-' + x.key + '"><span class="nc-tile-icon">' + (ROLE_ICONS[x.key] || '') + '</span>' + escapeHtml(x.label) + '</label></div>').join('') + '</div></fieldset>'
        + '<div class="field" data-bank hidden><span class="field-label">Lender Bank</span>' + box('LENDER BANK', 'Lender Bank', 'maxlength="100"') + '</div></div>'
        + '<div class="dialog-foot"><p class="form-message" role="alert"></p><div class="form-actions"><button type="button" class="btn btn-secondary" data-close>Cancel</button>'
        + '<button type="submit" class="btn" data-save><span class="btn-spinner" aria-hidden="true"></span>Create Client</button></div></div>');
    const $ = sel => dialog.querySelector(sel);
    const phone = $('#nc-phone'), msg = $('.form-message'), bank = $('[data-bank]');
    phone.addEventListener('input', () => {
        let d = digitsOnly(phone.value);
        if (d.length === 11 && d.startsWith('1')) d = d.slice(1);
        phone.value = formatTyped(d.slice(0, 10));
    });
    // (LLCs are added afterwards, in Settings' Edit Clients)
    $('#nc-lender').addEventListener('change', e => { bank.hidden = !e.target.checked; });
    dialog.addEventListener('input', e => { e.target.classList.remove('is-invalid'); msg.textContent = ''; });
    $('form').addEventListener('submit', async e => {
        e.preventDefault();
        if (dialog.dataset.busy) return;
        const fail = (el, text) => { el.classList.add('is-invalid'); el.focus(); msg.textContent = text; };
        if (!$('[data-new-col="FIRST NAME"]').value.trim()) return fail($('[data-new-col="FIRST NAME"]'), 'Please fill in their first name.');
        if (digitsOnly(phone.value).length !== 10) return fail(phone, 'Please enter their 10-digit phone number.');
        if (!bank.hidden && !bank.querySelector('input').value.trim()) return fail(bank.querySelector('input'), 'Please fill in Lender Bank.');
        const values = {};
        dialog.querySelectorAll('[data-new-col]').forEach(input => { values[input.dataset.newCol] = input.value.trim(); });
        dialog.querySelectorAll('.nc-tile input').forEach(x => { values[x.dataset.col] = x.checked; });
        const setBusy = on => {
            if (on) dialog.dataset.busy = '1'; else delete dialog.dataset.busy;
            dialog.querySelectorAll('input, button').forEach(el => { el.disabled = on; });
            $('[data-save]').classList.toggle('is-loading', on);
        };
        setBusy(true);
        try {
            const data = await create(digitsOnly(phone.value), values);
            if (!data.ok) throw new Error(data.error);
            dialog.close();
            onAdded(data.client);
        } catch (err) {
            console.error(err);
            setBusy(false);
            const known = { exists: 'That phone number already has an account.', invalid_phone: 'Please enter their 10-digit phone number.' };
            msg.textContent = known[err.message] || (String(err.message).startsWith('missing_') ? 'Please answer every question.' : 'We couldn’t add the client. Please try again.');
        }
    });
}
