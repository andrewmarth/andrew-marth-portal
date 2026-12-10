// Settings' boxes for what new properties start with (api/lib/page-setup.js): a client's preferences in Edit Clients, and the
// Default Values card. mountSetupFields draws them in root and shows each one only while the answers so far call for it.
//   required: every answer is needed (a client's preferences); otherwise any can be left blank
// → { check() → { values, errors }, showErrors(errors) }
import { limitOf, optionsOf, checkFields, eitherType } from '/api/lib/page-setup.js';
import { openChoices } from '/inputs.js';
import { formatPhone } from '/client-menu.js';

const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const percentOf = v => (v === '' ? '' : String(Math.round(Number(v) * 1e6) / 1e4));
// "2.5" (typed) → "0.025"; anything else goes through as typed, for checkFields to turn away
const decimalOf = t => (t === '' || !isFinite(Number(t)) ? t : String(Math.round(Number(t) * 1e4) / 1e6));
const box = (part, value, { before = '', after = '', label }) => '<div class="mi-input">' + (before ? '<span class="split-dollar">' + before + '</span>' : '')
    + '<input class="cf-input" data-part="' + part + '" type="text" inputmode="decimal" autocomplete="off" aria-label="' + esc(label) + '" value="' + esc(value) + '">' + (after ? '<span class="mi-unit">' + esc(after) + '</span>' : '') + '</div>';

export function mountSetupFields(root, fields, saved, lists, required) {
    const savedOf = c => String((saved || {})[c] ?? '');
    const radios = (i, part, options, value) => '<div class="yn ps-yn" role="radiogroup">' + options.map(([v, l], n) => '<input type="radio" name="ps-' + i + part + '" id="ps-' + i + part + n + '" data-part="' + part + '" value="' + esc(v) + '"'
        + (v === value && (required ? v !== '' : true) ? ' checked' : '') + '><label for="ps-' + i + part + n + '">' + esc(l) + '</label>').join('') + '</div>';
    const line = (x, f) => '<div class="ps-line"><input class="cf-input" data-line="name" type="text" maxlength="100" placeholder="Fee name" aria-label="Fee name" value="' + esc(x.NAME) + '">'
        + '<div class="mi-input"><span class="split-dollar">$</span><input class="cf-input" data-line="amount" type="text" inputmode="numeric" placeholder="0" aria-label="Fee amount" value="' + esc(x.AMOUNT) + '"></div>'
        + (f.payers ? '<select class="cf-input" data-line="payer" aria-label="Who pays it">' + ['Buyer', 'Seller'].map(p => '<option value="' + p + '"' + (x.PAYER === p ? ' selected' : '') + '>' + p + ' Pays</option>').join('') + '</select>' : '')
        + '<button type="button" class="ps-remove" data-remove>Remove</button></div>';
    // Co-buyers, collaborators: a box with their names, which opens everyone (None and people don't go together)
    const peopleOf = f => [{ value: 'None', label: 'None' }].concat((lists.people || []).filter(p => p.value !== lists.self && (!f.role || p.roles.includes(f.role))));
    const idsOf = v => v.split('|').map(x => x.trim()).filter(Boolean);
    const peopleText = (f, v) => peopleOf(f).filter(p => idsOf(v).includes(p.value)).map(p => p.label).join(', ') || 'Choose...';
    const pickPeople = (f, button) => {
        const input = button.nextElementSibling;
        openChoices({ title: f.label, from: button, multiple: true, search: true,
            items: () => peopleOf(f).map(p => ({ value: p.value, main: p.label, sub: p.value === 'None' ? '' : formatPhone(p.value), on: idsOf(input.value).includes(p.value) })),
            onPick: v => {
                const now = idsOf(input.value).filter(x => x !== v && (v === 'None' ? false : x !== 'None'));
                input.value = (idsOf(input.value).includes(v) ? now : now.concat(v)).join(' | ');
                button.textContent = peopleText(f, input.value);
                button.classList.toggle('is-placeholder', !input.value);
                input.dispatchEvent(new Event('input', { bubbles: true }));
            } });
    };
    const control = (f, i) => {
        const value = savedOf(f.key);
        if (f.kind === 'both') return '<div class="ps-pair">' + box('%', percentOf(savedOf(f.key + ' %')), { after: '%', label: f.label + ' percent' }) + box('$', savedOf(f.key + ' $'), { before: '$', label: f.label + ' dollars' }) + '</div>';
        // (a percent or a dollar amount: its type and one box)
        if (f.kind === 'either') { const t = eitherType(savedOf, f.key) || '%'; return '<div class="ps-pair">' + radios(i, 'unit', [['%', 'Percent'], ['$', 'Dollars']], t) + box('n', t === '%' ? percentOf(savedOf(f.key + ' %')) : savedOf(f.key + ' $'), { label: f.label }) + '</div>'; }
        if (f.kind === 'amount') return '<div class="ps-pair">' + radios(i, 'unit', [['%', 'Percent'], ['$', 'Dollars']], value && !value.endsWith('%') ? '$' : '%') + box('n', value.replace('%', ''), { label: f.label }) + '</div>';
        if (f.kind === 'people') return '<button type="button" class="client-picker-btn' + (value ? '' : ' is-placeholder') + '" data-people aria-haspopup="dialog">' + esc(peopleText(f, value)) + '</button><input type="hidden" data-part="v" value="' + esc(value) + '">';
        if (f.kind === 'lines') { let list = []; try { list = JSON.parse(value || '[]'); } catch (e) { /* none */ } return '<div data-lines>' + list.map(x => line(x, f)).join('') + '</div><button type="button" class="slot-add" data-add>+ Add Fee</button>'; }
        if (f.kind === 'choice' || f.kind === 'entity') {
            const options = (required ? [] : [['', 'Leave Blank']]).concat(optionsOf(f, lists));
            if (f.options && options.length <= 3) return radios(i, 'v', optionsOf(f, lists).concat(required ? [] : [['', 'Blank']]), value);
            return '<select class="cf-input" data-part="v" aria-label="' + esc(f.label) + '">' + (required ? '<option value="">Choose...</option>' : '') + options.map(([v, l]) => '<option value="' + esc(v) + '"' + (v === value ? ' selected' : '') + '>' + esc(l) + '</option>').join('') + '</select>';
        }
        return box('n', f.kind === 'rate' ? percentOf(value) : value, { before: f.kind === 'money' ? '$' : '', after: f.kind === 'rate' ? '%' : f.kind === 'days' ? 'days from today' : f.suffix || '', label: f.label });
    };
    root.innerHTML = (required ? '' : '<p class="split-row-note">An empty box is left blank on new pages.</p>')
        + fields.map((f, i) => '<div class="ps-field" data-i="' + i + '"><span class="ps-label">' + esc(f.label) + '</span>' + control(f, i) + '<p class="ps-limit"></p><p class="ps-error" role="alert"></p></div>').join('');
    const blocks = [...root.querySelectorAll('.ps-field')];
    const typed = el => (el ? el.value.replace(/[,\s]/g, '') : '');
    const answerOf = (f, el) => {
        const part = p => [...el.querySelectorAll('[data-part="' + p + '"]')].find(x => x.type !== 'radio' || x.checked);
        if (f.kind === 'both') return { [f.key + ' %']: decimalOf(typed(part('%'))), [f.key + ' $']: typed(part('$')) };
        if (f.kind === 'either') { const t = part('unit') ? part('unit').value : '%', n = typed(part('n')); return { [f.key + ' TYPE']: t, [f.key + ' %']: t === '%' ? decimalOf(n) : '', [f.key + ' $']: t === '$' ? n : '' }; }
        if (f.kind === 'amount') { const n = typed(part('n')); return { [f.key]: n && part('unit') && part('unit').value === '%' ? n + '%' : n }; }
        if (f.kind === 'lines') return { [f.key]: JSON.stringify([...el.querySelectorAll('.ps-line')].map(l => { const at = k => (l.querySelector('[data-line="' + k + '"]') || {}).value; return { NAME: at('name'), AMOUNT: String(at('amount')).replace(/[$,\s]/g, '') || 0, PAYER: at('payer') }; })) };
        if (['choice', 'entity', 'people'].includes(f.kind)) return { [f.key]: (part('v') || {}).value || '' };
        return { [f.key]: f.kind === 'rate' ? decimalOf(typed(part('n'))) : typed(part('n')) };
    };
    const answers = () => Object.assign({}, ...fields.map((f, i) => answerOf(f, blocks[i])));
    // Which are asked, and what the loan picked allows (marked as soon as an answer is past it)
    const sync = () => {
        const all = { ...lists.saved, ...answers() }, get = c => all[c] || '';
        fields.forEach((f, i) => {
            blocks[i].hidden = Boolean(f.when) && !f.when(get, lists);
            const limit = limitOf(f, get, lists), p = blocks[i].querySelector('.ps-limit');
            p.textContent = limit ? limit.text : '';
            p.classList.toggle('is-over', Boolean(limit) && limit.broken(get(f.key)));
        });
    };
    root.addEventListener('input', e => { const block = e.target.closest('.ps-field'); if (block) block.querySelector('.ps-error').textContent = ''; sync(); });
    root.addEventListener('change', sync);
    root.addEventListener('click', e => {
        const block = e.target.closest('.ps-field');
        const people = e.target.closest('[data-people]');
        if (people) pickPeople(fields[block.dataset.i], people);
        if (e.target.closest('[data-remove]')) e.target.closest('.ps-line').remove();
        if (e.target.closest('[data-add]')) {
            block.querySelector('[data-lines]').insertAdjacentHTML('beforeend', line({ NAME: '', AMOUNT: '', PAYER: 'Buyer' }, fields[block.dataset.i]));
            block.querySelector('.ps-line:last-child input').focus();
        }
    });
    sync();
    return {
        check: () => checkFields(fields, answers(), lists, required),
        showErrors(errors) {
            fields.forEach((f, i) => { const limit = blocks[i].querySelector('.ps-limit').textContent; blocks[i].querySelector('.ps-error').textContent = errors[f.key] === limit ? '' : errors[f.key] || ''; });
            const first = blocks.find((b, i) => errors[fields[i].key]);
            if (first) { first.scrollIntoView({ block: 'center', behavior: 'smooth' }); const input = first.querySelector('input:not([type="hidden"]), select, button'); if (input) input.focus({ preventScroll: true }); }
        },
    };
}
