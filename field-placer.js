// Placing boxes on a PDF's pages: the send page's signing fields and the Contract Templates page's boxes. A box is
// { key, doc, page, x, y, w, h, ... } with its position in percentages of the page (x / y from the top-left corner).
// The page keeps its own boxes and decides how each looks and what its menu holds; this draws the pages and does the
// rest: dropping a box where a page is tapped, dragging it, pulling its right edge for width, its menu, and the next line
// under a box whose text runs over (lined boxes share a group; line is 1, 2, ...).
//   renderPdfPages(section, doc, docKey, onPage)   each page of a pdf.js document, into section (onPage(): one more is placed)
//   pageOf(box)                            a box's page element
//   dropPoint(page, event, w, h)           where a tap drops a w x h box → { x, y }
//   boxElement(box, { cls, style, html })  a box's element on its page (the page's own look), or null
//   dragBox(event, el, box, { onTap, onResize })   from a pointerdown on a box: move it, or resize it from its .field-grow
//   openBoxMenu(box, html) / closeBoxMenu()  the menu under a box (one at a time; a press outside it closes it)
//   lineBelow(last, key)                   a new line under a box's last line, or null when there's no room on the page
// Previews are sized in PDF points: each page's --pt is one point at its shown size.

const CSS = `
.page { position: relative; container-type: inline-size; width: 100%; max-width: 820px; box-shadow: 0 2px 10px rgba(14, 42, 59, 0.18); background: var(--white); cursor: crosshair; user-select: none; }
.page canvas { display: block; width: 100%; height: auto; }
.page-num { position: absolute; top: 6px; right: 8px; padding: 2px 8px; border-radius: 999px; background: rgba(14, 42, 59, 0.6); color: var(--white); font-size: 0.75rem; font-weight: bold; pointer-events: none; }
/* (boxes are DocuSign-small, so the label shrinks with the page to fit inside them) */
.field { position: absolute; display: flex; align-items: center; justify-content: center; border: 2px solid; border-radius: 6px; font-size: min(0.78rem, 1.45cqw); line-height: 1; font-weight: bold; cursor: move; touch-action: none; }
.field.is-selected { z-index: 2; box-shadow: 0 0 0 2px var(--white), 0 2px 8px rgba(14, 42, 59, 0.35); }
/* Each box shows what it'll look like in the PDF, inside its colored box */
.fp { position: absolute; inset: 0; display: flex; align-items: center; pointer-events: none; color: #00208e; }
.fp-text { min-width: 0; padding: 0 calc(6 * var(--pt)); font: italic bold calc(8 * var(--pt)) / 1 Arial, sans-serif; white-space: nowrap; overflow: hidden; }
/* Signatures and initials: the frame is the box (as in the PDF), and the signer's color an outline around it */
.field.is-framed { border-color: transparent !important; background: transparent !important; outline: 2px solid var(--signer); outline-offset: calc(4 * var(--pt)); }
.fp-frame { position: absolute; inset: -2px; display: flex; align-items: center; justify-content: center; border: 1px solid var(--olive); border-radius: calc(4 * var(--pt)); background: var(--white); }
.fp-label { position: absolute; left: calc(5 * var(--pt)); padding: 0 calc(1.5 * var(--pt)); background: var(--white); color: var(--olive); font: calc(5 * var(--pt)) / 1 Inter, Arial, sans-serif; white-space: nowrap; }
.fp-top { top: 0; transform: translateY(-50%); }
.fp-id { bottom: 0; transform: translateY(50%); }
.fp-sign { margin-top: calc(-1 * var(--pt)); font: calc(15 * var(--pt)) / 1 Caveat, cursive; }
.fp-ini { font: calc(14 * var(--pt)) / 1 Caveat, cursive; }
.fp-check { margin: auto; font: italic bold calc(9 * var(--pt)) / 1 Arial, sans-serif; }
.field.is-initials .fp-label { left: calc(2.5 * var(--pt)); font-size: calc(4 * var(--pt)); }
/* Optional (not required) boxes: a dashed outline */
.field.is-optional { border-style: dashed; outline-style: dashed; }
/* A box's lines, numbered once it has more than one */
.field-num { position: absolute; top: 50%; left: -22px; transform: translateY(-50%); font-size: 12px; font-weight: bold; line-height: 1; color: var(--signer); pointer-events: none; }
/* The menu a box opens when it's tapped */
.field-menu { position: absolute; z-index: 5; width: max-content; max-width: 240px; padding: 10px 14px; border: 2px solid var(--navy); border-radius: 14px; background: var(--white); box-shadow: 3px 3px 0 var(--navy); color: var(--brown); font-size: 0.9rem; cursor: default; }
.field-menu label { display: flex; align-items: center; gap: 8px; font-weight: bold; cursor: pointer; }
.field-menu input { width: 18px; height: 18px; margin: 0; accent-color: var(--olive); cursor: pointer; }
.field-menu .fm-note { display: block; margin-top: 4px; font-size: 0.8rem; opacity: 0.75; }
.field-menu .fm-actions { display: flex; flex-wrap: wrap; gap: 8px; }
.field-menu .fm-note + .fm-actions { margin-top: 10px; }
.field-menu .fm-btn { min-height: 32px; padding: 4px 14px; border: 2px solid var(--navy); border-radius: 999px; background: var(--white); color: var(--navy); font-family: inherit; font-size: 0.85rem; font-weight: bold; cursor: pointer; }
.field-menu .fm-remove { border-color: #a33a2a; color: #a33a2a; }
body.soft-ui .field-menu { border: none; background: var(--nm-bg); box-shadow: var(--nm-raise-sm); }
body.soft-ui .field-menu .fm-btn { border: none; background: var(--nm-bg); box-shadow: var(--nm-raise-xs); }
/* Lined boxes: drag the right edge to resize (width only) */
.field-grow { position: absolute; top: -2px; bottom: -2px; right: -7px; z-index: 1; width: 12px; display: none; cursor: ew-resize; touch-action: none; }
.field-grow::after { content: ''; position: absolute; top: 50%; left: 50%; width: 4px; height: max(10px, 70%); transform: translate(-50%, -50%); border-radius: 2px; background: var(--navy); }
.field.is-selected .field-grow { display: inline-flex; }
@media (hover: hover) { .field:hover .field-grow { display: inline-flex; } }
`;
document.head.insertAdjacentHTML('beforeend', '<style>' + CSS + '</style>');

export async function renderPdfPages(section, doc, docKey, onPage) {
    for (let n = 1; n <= doc.numPages; n++) {
        const page = await doc.getPage(n);
        const viewport = page.getViewport({ scale: 1.6 });
        const wrap = document.createElement('div');
        wrap.className = 'page';
        wrap.dataset.doc = docKey;
        wrap.dataset.page = n;
        // The page's width in PDF points, and --pt, one point at the page's shown size
        wrap.dataset.pt = viewport.width / 1.6;
        wrap.style.setProperty('--pt', (100 / (viewport.width / 1.6)) + 'cqw');
        wrap.style.setProperty('--page-h', (100 * viewport.height / viewport.width) + 'cqw');
        const canvas = document.createElement('canvas');
        canvas.width = viewport.width;
        canvas.height = viewport.height;
        wrap.append(canvas);
        wrap.insertAdjacentHTML('beforeend', '<span class="page-num">Page ' + n + ' of ' + doc.numPages + '</span>');
        section.append(wrap);
        if (onPage) onPage();
        await page.render({ canvasContext: canvas.getContext('2d'), viewport }).promise;
    }
}

export const pageOf = f => document.querySelector('.page[data-doc="' + f.doc + '"][data-page="' + f.page + '"]');

export function dropPoint(page, e, w, h) {
    const r = page.getBoundingClientRect();
    return {
        x: Math.min(100 - w, Math.max(0, (e.clientX - r.left) / r.width * 100 - w / 2)),
        y: Math.min(100 - h, Math.max(0, (e.clientY - r.top) / r.height * 100 - h / 2)),
    };
}

export function boxElement(f, { cls, style, html }) {
    const page = pageOf(f);
    if (!page) return null;
    const el = document.createElement('div');
    el.className = 'field' + (cls || '');
    el.dataset.key = f.key;
    // (corners a quarter of the box's height, so small boxes aren't pills)
    el.style.cssText = 'left:' + f.x + '%;top:' + f.y + '%;width:' + f.w + '%;height:' + f.h + '%;' + style
        + ';border-radius:calc(var(--page-h) * ' + (f.h / 400) + ')';
    el.innerHTML = html;
    page.append(el);
    return el;
}

export function dragBox(e, el, f, { onTap, onResize }) {
    const resizing = Boolean(e.target.closest('.field-grow'));
    e.preventDefault();
    const page = el.parentElement.getBoundingClientRect();
    const start = { x: e.clientX, y: e.clientY, fx: f.x, fy: f.y, fw: f.w };
    el.setPointerCapture(e.pointerId);
    const move = ev => {
        const dx = (ev.clientX - start.x) / page.width * 100;
        const dy = (ev.clientY - start.y) / page.height * 100;
        if (resizing) {
            f.w = Math.min(100 - f.x, Math.max(5, start.fw + dx));
            el.style.width = f.w + '%';
            if (onResize) onResize();
            return;
        }
        f.x = Math.min(100 - f.w, Math.max(0, start.fx + dx));
        f.y = Math.min(100 - f.h, Math.max(0, start.fy + dy));
        el.style.left = f.x + '%'; el.style.top = f.y + '%';
    };
    const up = ev => {
        el.removeEventListener('pointermove', move); el.removeEventListener('pointerup', up); el.removeEventListener('pointercancel', up);
        const tapped = ev.type === 'pointerup' && Math.abs(ev.clientX - start.x) < 4 && Math.abs(ev.clientY - start.y) < 4;
        if (tapped && !resizing) onTap();
    };
    el.addEventListener('pointermove', move);
    el.addEventListener('pointerup', up);
    el.addEventListener('pointercancel', up);
}

export function openBoxMenu(f, html) {
    closeBoxMenu();
    const page = pageOf(f);
    if (!page) return null;
    const menu = document.createElement('div');
    menu.className = 'field-menu';
    menu.style.left = f.x + '%';
    menu.style.top = 'calc(' + (f.y + f.h) + '% + 10px)';
    menu.innerHTML = html;
    page.append(menu);
    // (a box near the page's right edge: the menu moves left to stay on the page)
    const over = menu.getBoundingClientRect().right - page.getBoundingClientRect().right;
    if (over > 0) menu.style.left = Math.max(0, menu.offsetLeft - over) + 'px';
    return menu;
}
export const closeBoxMenu = () => document.querySelectorAll('.field-menu').forEach(m => m.remove());
// (a press inside a pop-up from /inputs.js, opened from the menu, keeps it open)
document.addEventListener('pointerdown', e => { if (!e.target.closest('.field-menu, dialog.ui-pop')) closeBoxMenu(); });

export const lineBelow = (last, key) => (last.y + 2 * last.h > 100 ? null : { ...last, key, line: last.line + 1, y: last.y + last.h });
