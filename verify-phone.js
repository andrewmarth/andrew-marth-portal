// The phone check: a fresh text code to the signed-in account's own number. Asked each time a document opens for
// signing (sign.html) and each time the MarthSign Admin page opens. Resolves with a sign-in token from that code; the API
// takes its sign-in time as proof the check just passed.
// It's a plain overlay, not a <dialog>: Google's "are you human" check (reCAPTCHA) has to be able to show above it.
import { FIREBASE_SDK } from '/firebase-config.js';

const STYLE = `
.vp-overlay { position: fixed; inset: 0; z-index: 1000; display: flex; align-items: center; justify-content: center; padding: 20px;
    background: rgba(14, 42, 59, 0.55); backdrop-filter: blur(3px); -webkit-backdrop-filter: blur(3px); }
.vp-card { width: 100%; max-width: 440px; max-height: calc(100dvh - 40px); overflow-y: auto; padding: 28px 28px 24px 28px; border-radius: 30px;
    background: var(--nm-bg, #e6dfd5); color: var(--brown, #4f2d2c); box-shadow: 18px 18px 40px rgba(60, 45, 30, 0.35); }
.vp-card h2 { font-family: 'Bricolage Grotesque', sans-serif; font-size: 1.6rem; line-height: 1.15; color: var(--navy, #0e2a3b); margin: 0 0 8px 0; }
.vp-lead { margin: 0 0 18px 0; font-size: 0.98rem; opacity: 0.85; }
.vp-label { display: block; margin: 0 0 8px 6px; font-size: 0.9rem; font-weight: bold; }
.vp-code { width: 100%; min-height: 58px; padding: 10px 20px; border: none; border-radius: 999px; background: var(--nm-bg, #e6dfd5);
    box-shadow: var(--nm-inset-sm, inset 3px 3px 7px rgba(146, 125, 101, 0.42), inset -3px -3px 7px rgba(255, 251, 245, 0.92));
    font-family: inherit; font-size: 1.5rem; letter-spacing: 10px; text-align: center; color: var(--navy, #0e2a3b); }
.vp-code:focus { outline: none; box-shadow: var(--nm-inset-sm), 0 0 0 3px rgba(192, 144, 80, 0.55); }
.vp-actions { display: flex; justify-content: flex-end; flex-wrap: wrap; gap: 10px; margin-top: 18px; }
.vp-message { min-height: 1.4em; margin: 14px 4px 0 4px; font-size: 0.92rem; font-weight: bold; color: var(--rust, #9a5d40); }
.vp-message:empty { min-height: 0; margin: 0; }
.vp-message.is-info { color: var(--olive, #4e513e); }
@media (max-width: 600px) {
    .vp-overlay { align-items: flex-end; padding: 0; }
    .vp-card { max-width: none; border-radius: 30px 30px 0 0; padding: 24px 20px calc(env(safe-area-inset-bottom, 0px) + 20px) 20px; }
    .vp-actions { flex-direction: column-reverse; }
    .vp-actions .btn { width: 100%; }
}`;

const ERRORS = {
    'auth/too-many-requests': 'Too many attempts. Please wait a few minutes and try again.',
    'auth/quota-exceeded': 'We can’t send texts right now. Please try again later.',
    'auth/invalid-verification-code': 'That code isn’t right. Please check the text and try again.',
    'auth/code-expired': 'That code has expired. Tap Send A New Code for a new one.',
    'auth/captcha-check-failed': 'We couldn’t verify this browser. Please refresh and try again.',
    'auth/invalid-app-credential': 'We couldn’t verify this browser. Please refresh and try again.',
    'auth/network-request-failed': 'No connection. Please check your internet and try again.',
};
const friendlyError = err => ERRORS[(err && err.code) || ''] || 'Something went wrong. Please try again.';

// auth: the page's Firebase Auth (signed in). backHref: where Back goes.
export async function checkPhone(auth, { backHref = '/' } = {}) {
    const { RecaptchaVerifier, reauthenticateWithPhoneNumber } = await import(`${FIREBASE_SDK}/firebase-auth.js`);
    const user = auth.currentUser;
    const masked = '•••-•••-' + String(user.phoneNumber || '').slice(-4);

    if (!document.getElementById('vp-style')) {
        const style = document.createElement('style');
        style.id = 'vp-style';
        style.textContent = STYLE;
        document.head.append(style);
    }
    const overlay = document.createElement('div');
    overlay.className = 'vp-overlay';
    overlay.innerHTML = `
        <div class="vp-card" role="dialog" aria-modal="true" aria-labelledby="vp-title" aria-describedby="vp-lead">
            <h2 id="vp-title">Verify It’s You</h2>
            <p class="vp-lead" id="vp-lead"></p>
            <form class="vp-send" novalidate>
                <div class="vp-actions">
                    <a class="btn btn-secondary" href="">Back</a>
                    <button type="submit" class="btn"><span class="btn-spinner" aria-hidden="true"></span><span class="vp-label-text">Send Code</span></button>
                </div>
            </form>
            <form class="vp-verify" novalidate hidden>
                <label class="vp-label" for="vp-code">6-Digit Code</label>
                <input class="vp-code" id="vp-code" type="text" inputmode="numeric" autocomplete="one-time-code" maxlength="6" pattern="[0-9]*" enterkeyhint="done">
                <div class="vp-actions">
                    <button type="button" class="btn btn-secondary vp-resend">Send A New Code</button>
                    <button type="submit" class="btn"><span class="btn-spinner" aria-hidden="true"></span><span class="vp-label-text">Verify</span></button>
                </div>
            </form>
            <p class="vp-message" role="alert"></p>
            <div class="vp-recaptcha"></div>
        </div>`;
    const $ = sel => overlay.querySelector(sel);
    $('#vp-lead').textContent = `For your security, we’ll text a code to your phone (${masked}) before you continue.`;
    $('.vp-send a').href = backHref;
    // Everything behind it is out of reach while it's open (Google's check, added later, stays usable)
    const behind = [...document.body.children].filter(el => el.tagName !== 'SCRIPT' && !el.inert);
    behind.forEach(el => { el.inert = true; });
    document.body.append(overlay);
    $('.vp-send button').focus();

    const verifier = new RecaptchaVerifier(auth, $('.vp-recaptcha'), { size: 'invisible' });
    const resetVerifier = async () => {
        // (render first: it's what loads grecaptcha)
        try { const widget = await verifier.render(); window.grecaptcha.reset(widget); } catch (err) { console.error(err); }
    };
    const say = (text, info) => { $('.vp-message').textContent = text; $('.vp-message').classList.toggle('is-info', Boolean(info)); };
    const busy = (button, on) => { button.disabled = on; button.classList.toggle('is-loading', on); };
    let confirmation = null;
    let countdown = null;
    const resend = $('.vp-resend');
    const send = async () => {
        confirmation = await reauthenticateWithPhoneNumber(user, user.phoneNumber, verifier);
        $('#vp-lead').textContent = `Enter the 6-digit code we texted to ${masked}.`;
        let left = 30;
        resend.disabled = true;
        resend.textContent = `Send A New Code (${left}s)`;
        clearInterval(countdown);
        countdown = setInterval(() => {
            left -= 1;
            if (left > 0) { resend.textContent = `Send A New Code (${left}s)`; return; }
            clearInterval(countdown);
            resend.disabled = false;
            resend.textContent = 'Send A New Code';
        }, 1000);
    };

    return new Promise(resolve => {
        $('.vp-send').addEventListener('submit', async e => {
            e.preventDefault();
            const button = $('.vp-send button');
            busy(button, true);
            say('');
            try {
                await send();
                $('.vp-send').hidden = true;
                $('.vp-verify').hidden = false;
                $('#vp-code').focus();
            } catch (err) {
                console.error(err);
                say(friendlyError(err));
                resetVerifier();
            } finally {
                busy(button, false);
            }
        });
        $('.vp-verify').addEventListener('submit', async e => {
            e.preventDefault();
            const code = $('#vp-code').value.replace(/\D/g, '');
            if (code.length !== 6) { say('Please enter the 6-digit code from the text.'); $('#vp-code').focus(); return; }
            const button = $('.vp-verify button[type="submit"]');
            if (button.disabled) return;
            busy(button, true);
            try {
                await confirmation.confirm(code);
                const idToken = await user.getIdToken(true);
                clearInterval(countdown);
                verifier.clear();
                overlay.remove();
                behind.forEach(el => { el.inert = false; });
                resolve(idToken);
            } catch (err) {
                console.error(err);
                say(friendlyError(err));
                $('#vp-code').select();
                busy(button, false);
            }
        });
        resend.addEventListener('click', async () => {
            resend.disabled = true;
            try {
                await resetVerifier();
                await send();
                say('A new code is on its way.', true);
            } catch (err) {
                console.error(err);
                say(friendlyError(err));
                resend.disabled = false;
            }
        });
    });
}
