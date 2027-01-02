import { API_BASE } from './config.js';
import { escapeHtml, setButtonLoading, showActionToast, showToast } from './utils.js';

const EMAIL_PATTERN = /^[^@\s<>]+@[^@\s<>]+\.[^@\s<>]{2,}$/;

export function saveAuthSession(data) {
    if (data.access_token) {
        localStorage.setItem('token', data.access_token);
    }
    if (data.user_id !== undefined) {
        localStorage.setItem('user_id', data.user_id);
    }
    localStorage.setItem('is_admin', Boolean(data.is_admin));
    localStorage.setItem('greeting_name', data.greeting_name || data.first_name || data.public_name || 'משתמש');
    localStorage.setItem('public_name', data.public_name || data.greeting_name || '');
    localStorage.setItem('username', data.greeting_name || data.public_name || data.username || '');
    localStorage.setItem('avatar_url', data.avatar_url || '');
    localStorage.setItem('needs_account_setup', Boolean(data.needs_account_setup));
}

function completeAuthRedirect(data) {
    saveAuthSession(data);
    const params = new URLSearchParams(window.location.search);
    const nextTarget = params.get('next');

    // Guide legacy accounts (e.g., 'איילת אשכנזי' or 'matan') that have no email yet to complete their profile
    if (data.needs_account_setup) {
        const afterSetup = (nextTarget && nextTarget.startsWith('/'))
            ? `&next=${encodeURIComponent(nextTarget)}`
            : '';
        window.location.href = `/views/profile.html?onboarding=1${afterSetup}`;
        return;
    }

    if (nextTarget && nextTarget.startsWith('/')) {
        window.location.href = nextTarget;
    } else {
        window.location.href = '/views/index.html';
    }
}

export function renderNavbarGreeting() {
    const greetingElement = document.querySelector('.user-greeting');
    if (!greetingElement) return;

    const token = localStorage.getItem('token');
    if (!token) {
        greetingElement.style.display = 'none';
        return;
    }
    greetingElement.style.display = '';

    const greetingName = localStorage.getItem('greeting_name') || localStorage.getItem('username') || 'משתמש';
    const avatarUrl = localStorage.getItem('avatar_url') || '';
    const isAdmin = localStorage.getItem('is_admin') === 'true';
    const needsSetup = localStorage.getItem('needs_account_setup') === 'true';

    const initial = (greetingName.trim()[0] || 'מ').toUpperCase();
    const avatarHtml = avatarUrl
        ? `<span class="user-avatar-chip"><img src="${escapeHtml(avatarUrl)}" alt="" referrerpolicy="no-referrer"></span>`
        : `<span class="user-avatar-chip">${escapeHtml(initial)}</span>`;

    const adminBadge = isAdmin
        ? ' <span class="material-symbols-outlined" style="font-size: 17px; vertical-align: middle; color: #f1c40f;">star</span>'
        : '';
    const setupDot = needsSetup
        ? ' <span class="setup-dot" title="השלם כתובת אימייל בפרופיל"></span>'
        : '';

    greetingElement.innerHTML = `
        <a href="/views/profile.html" class="user-profile-link" title="הפרופיל שלי">
            ${avatarHtml}
            <span>שלום, ${escapeHtml(greetingName)}</span>
            ${adminBadge}
            ${setupDot}
        </a>
    `;
}

export function setupAuth() {
    const token = localStorage.getItem('token');
    const isAdmin = localStorage.getItem('is_admin') === 'true';
    const path = window.location.pathname;
    const isLoginPage = path.includes('login.html');
    const isPublicBrowsePage = (
        path === '/'
        || path.endsWith('/')
        || path.includes('index.html')
        || path.includes('view-recipe.html')
        || path.includes('top10.html')
        || path.includes('recent.html')
    );
    const isPublicStaticPage = (
        path.includes('accessibility.html')
        || path.includes('privacy.html')
        || path.includes('terms.html')
        || path.includes('404.html')
        || document.body?.dataset?.page === '404'
        || Boolean(document.getElementById('not-found-page'))
    );

    if (!token && !isLoginPage && !isPublicStaticPage && !isPublicBrowsePage) {
        const nextUrl = encodeURIComponent(window.location.pathname + window.location.search);
        window.location.href = `/views/login.html?next=${nextUrl}`;
        return;
    }

    const guestBanner = document.getElementById('guest-welcome-banner');
    if (guestBanner) {
        guestBanner.style.display = token ? 'none' : 'flex';
    }

    const logoutBtn = document.querySelector('.logout-btn');

    if (token) {
        renderNavbarGreeting();

        if (isAdmin) {
            const desktopLinks = document.querySelector('.desktop-links');
            if (desktopLinks && !document.getElementById('nav-admin-link')) {
                const adminLink = document.createElement('a');
                adminLink.id = 'nav-admin-link';
                adminLink.href = '/views/admin.html';
                adminLink.innerText = 'ניהול מערכת';
                adminLink.style.color = 'var(--color-accent)';
                desktopLinks.appendChild(adminLink);
            }

            const mobileNav = document.querySelector('.mobile-bottom-nav');
            if (mobileNav && !document.getElementById('mobile-admin-link')) {
                const mobileLink = document.createElement('a');
                mobileLink.id = 'mobile-admin-link';
                mobileLink.href = '/views/admin.html';
                mobileLink.className = 'nav-item';
                mobileLink.innerHTML = `
                    <span class="material-symbols-outlined icon" style="color: var(--color-accent)">admin_panel_settings</span>
                    <span style="color: var(--color-accent)">ניהול</span>
                `;
                mobileNav.appendChild(mobileLink);
            }
        }

        if (logoutBtn) {
            logoutBtn.id = 'logout-btn';
            logoutBtn.innerText = 'התנתק';
            logoutBtn.addEventListener('click', (e) => {
                e.preventDefault();
                localStorage.clear();
                window.location.href = '/views/login.html';
            });
        }
    } else {
        const greetingElement = document.querySelector('.user-greeting');
        if (greetingElement) greetingElement.style.display = 'none';
        if (logoutBtn) {
            logoutBtn.innerText = 'התחברות';
            logoutBtn.href = '/views/login.html';
        }

        // Guard member-only nav links for guests with a bottom pill toast + Login CTA
        document.querySelectorAll('.top-nav a[href], .mobile-bottom-nav a[href]').forEach((link) => {
            const href = link.getAttribute('href') || '';
            const isUpload = href.includes('upload.html');
            const isMyRecipes = href.includes('my-recipes.html');
            if (!isUpload && !isMyRecipes) return;

            link.addEventListener('click', (e) => {
                e.preventDefault();
                const targetPath = isUpload ? '/views/upload.html' : '/views/my-recipes.html';
                const msg = isUpload
                    ? 'להעלאת מתכונים יש להתחבר לחשבון'
                    : 'לצפייה במתכונים שלך יש להתחבר לחשבון';
                showActionToast(msg, {
                    actionText: 'התחברות',
                    duration: 5000,
                    onAction: () => {
                        window.location.href = `/views/login.html?next=${encodeURIComponent(targetPath)}`;
                    }
                });
            });
        });
    }

    setupAuthForms();
}

function showAuthFeedback(message, type = 'error') {
    const banner = document.getElementById('auth-feedback-banner');
    if (!banner) {
        if (message) {
            showToast(message, type === 'error' ? 'error' : 'default');
        }
        return;
    }
    if (!message) {
        banner.className = 'auth-feedback-banner';
        banner.textContent = '';
        return;
    }
    banner.className = `auth-feedback-banner ${type}`;
    banner.textContent = message;
}

function setupPasswordToggles() {
    document.querySelectorAll('[data-toggle-pw]').forEach(btn => {
        btn.setAttribute('aria-pressed', 'false');
        btn.addEventListener('click', () => {
            const inputId = btn.getAttribute('data-toggle-pw');
            const input = document.getElementById(inputId);
            if (!input) return;
            const isHidden = input.type === 'password';
            input.type = isHidden ? 'text' : 'password';
            btn.setAttribute('aria-label', isHidden ? 'הסתר סיסמה' : 'הצג סיסמה');
            btn.setAttribute('aria-pressed', isHidden ? 'true' : 'false');
            const icon = btn.querySelector('.material-symbols-outlined');
            if (icon) icon.textContent = isHidden ? 'visibility_off' : 'visibility';
        });
    });
}

const GOOGLE_G_SVG = `
<svg viewBox="0 0 48 48" aria-hidden="true">
    <path fill="#EA4335" d="M24 9.5c3.54 0 6.71 1.22 9.21 3.6l6.85-6.85C35.9 2.38 30.47 0 24 0 14.62 0 6.51 5.38 2.56 13.22l7.98 6.19C12.43 13.72 17.74 9.5 24 9.5z"/>
    <path fill="#4285F4" d="M46.98 24.55c0-1.57-.15-3.09-.38-4.55H24v9.02h12.94c-.58 2.96-2.26 5.48-4.78 7.18l7.73 6c4.51-4.18 7.09-10.36 7.09-17.65z"/>
    <path fill="#FBBC05" d="M10.53 28.59c-.48-1.45-.76-2.99-.76-4.59s.27-3.14.76-4.59l-7.98-6.19C.92 16.46 0 20.12 0 24c0 3.88.92 7.54 2.56 10.78l7.97-6.19z"/>
    <path fill="#34A853" d="M24 48c6.48 0 11.93-2.13 15.89-5.81l-7.73-6c-2.15 1.45-4.92 2.3-8.16 2.3-6.26 0-11.57-4.22-13.47-9.91l-7.98 6.19C6.51 42.62 14.62 48 24 48z"/>
</svg>`;

async function initGoogleSignInOnLoginPage() {
    const section = document.getElementById('google-signin-section');
    const slot = document.getElementById('google-btn-slot');
    if (!section || !slot) return;

    try {
        const res = await fetch(`${API_BASE}/auth/config`);
        if (!res.ok) return;
        const cfg = await res.json();
        if (!cfg.google_client_id) return;

        const mountButton = () => {
            if (!window.google || !window.google.accounts || !window.google.accounts.oauth2) {
                return false;
            }
            const tokenClient = window.google.accounts.oauth2.initTokenClient({
                client_id: cfg.google_client_id,
                scope: 'openid email profile',
                callback: async (tokenResp) => {
                    if (!tokenResp || tokenResp.error || !tokenResp.access_token) {
                        return;
                    }
                    showAuthFeedback('');
                    try {
                        const authRes = await fetch(`${API_BASE}/auth/google`, {
                            method: 'POST',
                            headers: { 'Content-Type': 'application/json' },
                            body: JSON.stringify({ access_token: tokenResp.access_token })
                        });
                        const data = await authRes.json().catch(() => ({}));
                        if (authRes.ok) {
                            completeAuthRedirect(data);
                        } else {
                            showAuthFeedback(data.detail || 'שגיאה בהתחברות עם Google');
                        }
                    } catch (err) {
                        showAuthFeedback('שגיאת חיבור בשרת Google: ' + err.message);
                    }
                }
            });

            slot.innerHTML = `
                <button type="button" class="custom-google-btn" id="custom-google-login-btn">
                    ${GOOGLE_G_SVG}
                    <span>התחברות עם גוגל!</span>
                </button>
            `;
            slot.querySelector('#custom-google-login-btn')?.addEventListener('click', () => {
                showAuthFeedback('');
                tokenClient.requestAccessToken();
            });
            section.style.display = 'block';
            return true;
        };

        if (!mountButton()) {
            let attempts = 0;
            const timer = setInterval(() => {
                attempts += 1;
                if (mountButton() || attempts > 25) {
                    clearInterval(timer);
                }
            }, 200);
        }
    } catch (e) {
        console.error('Google Sign-In config check failed:', e);
    }
}

function setupAuthForms() {
    const loginForm = document.getElementById('login-form');
    const registerForm = document.getElementById('register-form');
    if (!loginForm && !registerForm) return;

    // Tab switching
    const tabButtons = document.querySelectorAll('[data-auth-tab]');
    const showAuthPanel = (panelId) => {
        document.querySelectorAll('.auth-panel').forEach(panel => {
            panel.classList.toggle('active', panel.id === panelId);
        });
        tabButtons.forEach(b => {
            const isTarget = b.getAttribute('data-auth-tab') === panelId;
            b.classList.toggle('active', isTarget);
            b.setAttribute('aria-selected', isTarget ? 'true' : 'false');
        });
        showAuthFeedback('');
    };

    tabButtons.forEach(btn => {
        btn.addEventListener('click', () => {
            showAuthPanel(btn.getAttribute('data-auth-tab'));
        });
    });

    setupPasswordToggles();
    initGoogleSignInOnLoginPage();

    // Forgot & Reset Password flows
    const showForgotBtn = document.getElementById('show-forgot-pw-btn');
    const backToLoginBtn = document.getElementById('back-to-login-btn');
    const forgotForm = document.getElementById('forgot-password-form');
    const resetForm = document.getElementById('reset-password-form');

    showForgotBtn?.addEventListener('click', () => showAuthPanel('forgot-password-panel'));
    backToLoginBtn?.addEventListener('click', () => showAuthPanel('login-panel'));

    const urlParams = new URLSearchParams(window.location.search);
    const resetTokenFromUrl = urlParams.get('reset_token');
    if (resetTokenFromUrl && resetForm) {
        showAuthPanel('reset-password-panel');
    }

    if (forgotForm) {
        forgotForm.addEventListener('submit', async (e) => {
            e.preventDefault();
            showAuthFeedback('');
            const email = document.getElementById('forgot-email').value.trim().toLowerCase();
            const submitBtn = document.getElementById('forgot-submit-btn');
            if (!EMAIL_PATTERN.test(email)) {
                return showAuthFeedback('נא להזין כתובת אימייל תקינה.');
            }
            try {
                if (submitBtn) setButtonLoading(submitBtn, true, 'שולח קישור...');
                const res = await fetch(`${API_BASE}/auth/forgot-password`, {
                    method: 'POST',
                    headers: { 'Content-Type': 'application/json' },
                    body: JSON.stringify({ email })
                });
                const data = await res.json().catch(() => ({}));
                if (res.ok) {
                    showAuthFeedback(data.message || 'אם כתובת האימייל רשומה, נשלח קישור לאיפוס סיסמה.', 'success');
                    forgotForm.reset();
                } else {
                    showAuthFeedback(data.detail || 'שגיאה בשליחת קישור האיפוס.');
                }
            } catch {
                showAuthFeedback('שגיאת תקשורת.');
            } finally {
                if (submitBtn) setButtonLoading(submitBtn, false);
            }
        });
    }

    if (resetForm) {
        resetForm.addEventListener('submit', async (e) => {
            e.preventDefault();
            showAuthFeedback('');
            const newPassword = document.getElementById('reset-new-password').value;
            const confirmPassword = document.getElementById('reset-confirm-password').value;
            const submitBtn = document.getElementById('reset-submit-btn');

            if (newPassword.length < 8) return showAuthFeedback('הסיסמה החדשה חייבת להכיל לפחות 8 תווים.');
            if (newPassword !== confirmPassword) return showAuthFeedback('הסיסמאות אינן תואמות.');

            try {
                if (submitBtn) setButtonLoading(submitBtn, true, 'מעדכן סיסמה...');
                const res = await fetch(`${API_BASE}/auth/reset-password`, {
                    method: 'POST',
                    headers: { 'Content-Type': 'application/json' },
                    body: JSON.stringify({ token: resetTokenFromUrl, new_password: newPassword })
                });
                const data = await res.json().catch(() => ({}));
                if (res.ok) {
                    window.history.replaceState({}, '', window.location.pathname);
                    showAuthPanel('login-panel');
                    showAuthFeedback(data.message || 'הסיסמה עודכנה בהצלחה! כעת ניתן להתחבר.', 'success');
                } else {
                    showAuthFeedback(data.detail || 'קישור איפוס הסיסמה פג תוקף או אינו תקין.');
                }
            } catch {
                showAuthFeedback('שגיאת תקשורת.');
            } finally {
                if (submitBtn) setButtonLoading(submitBtn, false);
            }
        });
    }

    if (registerForm) {
        registerForm.addEventListener('submit', async (e) => {
            e.preventDefault();
            showAuthFeedback('');

            const firstName = document.getElementById('register-first-name').value.trim();
            const lastName = document.getElementById('register-last-name').value.trim();
            const displayName = document.getElementById('register-display-name').value.trim();
            const email = document.getElementById('register-email').value.trim().toLowerCase();
            const password = document.getElementById('register-password').value;
            const confirmPassword = document.getElementById('register-confirm-password').value;
            const submitBtn = document.getElementById('register-submit-btn');

            if (firstName.length < 2) return showAuthFeedback('שם פרטי חייב להכיל לפחות 2 תווים.');
            if (lastName.length < 2) return showAuthFeedback('שם משפחה חייב להכיל לפחות 2 תווים.');
            if (displayName && displayName.length < 2) return showAuthFeedback('שם המטבח חייב להכיל לפחות 2 תווים (או להישאר ריק).');
            if (!EMAIL_PATTERN.test(email)) return showAuthFeedback('נא להזין כתובת אימייל תקינה.');
            if (password.length < 8) return showAuthFeedback('הסיסמה חייבת להכיל לפחות 8 תווים.');
            if (password !== confirmPassword) return showAuthFeedback('הסיסמאות אינן תואמות.');

            try {
                if (submitBtn) setButtonLoading(submitBtn, true, 'יוצר חשבון...');
                const response = await fetch(`${API_BASE}/register`, {
                    method: 'POST',
                    headers: { 'Content-Type': 'application/json' },
                    body: JSON.stringify({
                        first_name: firstName,
                        last_name: lastName,
                        display_name: displayName || null,
                        email,
                        password
                    })
                });
                const data = await response.json().catch(() => ({}));
                if (response.ok) {
                    completeAuthRedirect(data);
                } else {
                    showAuthFeedback(data.detail || 'שגיאה ביצירת החשבון.');
                    if (submitBtn) setButtonLoading(submitBtn, false);
                }
            } catch (error) {
                console.error('Error:', error);
                showAuthFeedback('שגיאת חיבור: ' + error.message);
                if (submitBtn) setButtonLoading(submitBtn, false);
            }
        });
    }

    if (loginForm) {
        loginForm.addEventListener('submit', async (e) => {
            e.preventDefault();
            showAuthFeedback('');

            const identifier = document.getElementById('login-identifier').value.trim();
            const password = document.getElementById('login-password').value;
            const submitBtn = document.getElementById('login-submit-btn');

            if (!identifier || !password) {
                return showAuthFeedback('נא להזין אימייל (או שם משתמש) וסיסמה.');
            }

            try {
                if (submitBtn) setButtonLoading(submitBtn, true, 'מתחבר...');
                const response = await fetch(`${API_BASE}/login`, {
                    method: 'POST',
                    headers: { 'Content-Type': 'application/json' },
                    body: JSON.stringify({ identifier, password })
                });
                const data = await response.json().catch(() => ({}));
                if (response.ok) {
                    completeAuthRedirect(data);
                } else {
                    showAuthFeedback(data.detail || 'אימייל או סיסמה שגויים.');
                    if (submitBtn) setButtonLoading(submitBtn, false);
                }
            } catch (error) {
                console.error('Error:', error);
                showAuthFeedback('שגיאת חיבור: ' + error.message);
                if (submitBtn) setButtonLoading(submitBtn, false);
            }
        });
    }
}
