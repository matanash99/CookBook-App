import { API_BASE } from './config.js';
import { saveAuthSession, renderNavbarGreeting } from './auth.js';
import { flashToast, setButtonLoading, showConfirmToast, showErrorToast, showToast } from './utils.js';

const EMAIL_PATTERN = /^[^@\s<>]+@[^@\s<>]+\.[^@\s<>]{2,}$/;

function showProfileBanner(message, type = 'error') {
    const banner = document.getElementById('profile-feedback-banner');
    if (!banner) return;
    if (!message) {
        banner.className = 'auth-feedback-banner';
        banner.textContent = '';
        return;
    }
    banner.className = `auth-feedback-banner ${type}`;
    banner.textContent = message;
}

function updateLiveAttributionPreview() {
    const first = (document.getElementById('profile-first-name')?.value || '').trim();
    const last = (document.getElementById('profile-last-name')?.value || '').trim();
    const kitchen = (document.getElementById('profile-display-name')?.value || '').trim();
    const previewEl = document.getElementById('attribution-preview-name');
    if (!previewEl) return;

    const chosen = kitchen || `${first} ${last}`.trim() || 'בשלן';
    previewEl.textContent = `מאת ${chosen}`;
}

const GOOGLE_G_SVG = `
<svg viewBox="0 0 48 48" aria-hidden="true">
    <path fill="#EA4335" d="M24 9.5c3.54 0 6.71 1.22 9.21 3.6l6.85-6.85C35.9 2.38 30.47 0 24 0 14.62 0 6.51 5.38 2.56 13.22l7.98 6.19C12.43 13.72 17.74 9.5 24 9.5z"/>
    <path fill="#4285F4" d="M46.98 24.55c0-1.57-.15-3.09-.38-4.55H24v9.02h12.94c-.58 2.96-2.26 5.48-4.78 7.18l7.73 6c4.51-4.18 7.09-10.36 7.09-17.65z"/>
    <path fill="#FBBC05" d="M10.53 28.59c-.48-1.45-.76-2.99-.76-4.59s.27-3.14.76-4.59l-7.98-6.19C.92 16.46 0 20.12 0 24c0 3.88.92 7.54 2.56 10.78l7.97-6.19z"/>
    <path fill="#34A853" d="M24 48c6.48 0 11.93-2.13 15.89-5.81l-7.73-6c-2.15 1.45-4.92 2.3-8.16 2.3-6.26 0-11.57-4.22-13.47-9.91l-7.98 6.19C6.51 42.62 14.62 48 24 48z"/>
</svg>`;

async function setupGoogleAccountLinking(profile, token) {
    const box = document.getElementById('profile-google-box');
    const statusEl = document.getElementById('profile-google-status');
    const slot = document.getElementById('profile-google-btn-slot');
    if (!box || !statusEl || !slot) return;

    if (profile.has_google) {
        box.style.display = 'block';
        statusEl.innerHTML = '✅ <strong>חשבון Google מחובר</strong> — ניתן להתחבר בלחיצה אחת עם גוגל.';
        slot.innerHTML = '';
        return;
    }

    try {
        const cfgRes = await fetch(`${API_BASE}/auth/config`);
        if (!cfgRes.ok) return;
        const cfg = await cfgRes.json();
        if (!cfg.google_client_id) return;

        box.style.display = 'block';
        statusEl.innerHTML = 'ניתן לחבר את החשבון שלך ל-<strong>Google</strong> כדי להתחבר בלחיצה אחת (כל המתכונים הקיימים שלך יישמרו):';

        const mountLinkBtn = () => {
            if (!window.google || !window.google.accounts || !window.google.accounts.oauth2) return false;
            const tokenClient = window.google.accounts.oauth2.initTokenClient({
                client_id: cfg.google_client_id,
                scope: 'openid email profile',
                callback: async (tokenResp) => {
                    if (!tokenResp || tokenResp.error || !tokenResp.access_token) return;
                    showProfileBanner('');
                    try {
                        const res = await fetch(`${API_BASE}/users/me/link-google`, {
                            method: 'POST',
                            headers: {
                                'Content-Type': 'application/json',
                                'Authorization': `Bearer ${token}`
                            },
                            body: JSON.stringify({ access_token: tokenResp.access_token })
                        });
                        const data = await res.json().catch(() => ({}));
                        if (res.ok) {
                            saveAuthSession(data);
                            renderNavbarGreeting();
                            showToast('חשבון Google חובר בהצלחה!');
                            loadProfilePage();
                        } else {
                            showProfileBanner(data.detail || 'שגיאה בחיבור חשבון Google.');
                        }
                    } catch (err) {
                        showProfileBanner('שגיאת תקשורת בחיבור Google: ' + err.message);
                    }
                }
            });
            slot.innerHTML = `
                <button type="button" class="custom-google-btn" id="custom-google-link-btn" style="width: auto;">
                    ${GOOGLE_G_SVG}
                    <span>חיבור חשבון גוגל!</span>
                </button>
            `;
            slot.querySelector('#custom-google-link-btn')?.addEventListener('click', () => {
                showProfileBanner('');
                tokenClient.requestAccessToken();
            });
            return true;
        };

        if (!mountLinkBtn()) {
            let tries = 0;
            const timer = setInterval(() => {
                tries += 1;
                if (mountLinkBtn() || tries > 25) clearInterval(timer);
            }, 200);
        }
    } catch (e) {
        console.error('Google link setup failed:', e);
    }
}

export async function loadProfilePage() {
    const token = localStorage.getItem('token');
    if (!token) {
        window.location.href = '/views/login.html';
        return;
    }

    const params = new URLSearchParams(window.location.search);
    const isOnboarding = params.get('onboarding') === '1';
    const nextTarget = params.get('next');
    const skipLink = document.getElementById('skip-onboarding-link');
    if (skipLink && nextTarget && nextTarget.startsWith('/')) {
        skipLink.href = nextTarget;
    }

    const firstInput = document.getElementById('profile-first-name');
    const lastInput = document.getElementById('profile-last-name');
    const displayInput = document.getElementById('profile-display-name');
    const emailInput = document.getElementById('profile-email');
    const currentPwGroup = document.getElementById('current-password-group');
    const pwSummary = document.getElementById('password-section-summary');
    const onboardingBanner = document.getElementById('profile-onboarding-banner');

    let currentProfile = null;

    try {
        const res = await fetch(`${API_BASE}/users/me`, {
            headers: { 'Authorization': `Bearer ${token}` }
        });
        if (res.status === 401) {
            localStorage.clear();
            window.location.href = '/views/login.html';
            return;
        }
        if (!res.ok) throw new Error('Failed to load profile');

        currentProfile = await res.json();
        saveAuthSession(currentProfile);
        renderNavbarGreeting();

        firstInput.value = currentProfile.first_name || '';
        lastInput.value = currentProfile.last_name || '';
        displayInput.value = currentProfile.display_name || '';
        emailInput.value = currentProfile.email || '';

        if (onboardingBanner) {
            onboardingBanner.style.display = (isOnboarding || currentProfile.needs_account_setup) ? 'block' : 'none';
        }

        if (!currentProfile.has_password) {
            if (currentPwGroup) currentPwGroup.style.display = 'none';
            if (pwSummary) pwSummary.textContent = 'הגדרת סיסמה להתחברות גם עם אימייל (אופציונלי)';
        } else {
            if (currentPwGroup) currentPwGroup.style.display = 'block';
            if (pwSummary) pwSummary.textContent = 'שינוי סיסמה (אופציונלי)';
        }

        updateLiveAttributionPreview();
        setupGoogleAccountLinking(currentProfile, token);
        setupAccountDeletion(currentProfile, token);
    } catch (err) {
        console.error(err);
        showProfileBanner('שגיאה בטעינת פרטי הפרופיל.');
    }

    [firstInput, lastInput, displayInput].forEach(inp => {
        inp?.addEventListener('input', updateLiveAttributionPreview);
    });

    const form = document.getElementById('profile-form');
    if (form && !form.dataset.bound) {
        form.dataset.bound = '1';
        form.addEventListener('submit', async (e) => {
            e.preventDefault();
            showProfileBanner('');

            const firstName = firstInput.value.trim();
            const lastName = lastInput.value.trim();
            const displayName = displayInput.value.trim();
            const email = emailInput.value.trim().toLowerCase();
            const currentPassword = document.getElementById('profile-current-password').value;
            const newPassword = document.getElementById('profile-new-password').value;
            const confirmPassword = document.getElementById('profile-confirm-password').value;
            const saveBtn = document.getElementById('save-profile-btn');

            if (firstName.length < 2) return showProfileBanner('שם פרטי חייב להכיל לפחות 2 תווים.');
            if (lastName.length < 2) return showProfileBanner('שם משפחה חייב להכיל לפחות 2 תווים.');
            if (displayName && displayName.length < 2) return showProfileBanner('שם המטבח חייב להכיל לפחות 2 תווים (או להישאר ריק).');
            if (!EMAIL_PATTERN.test(email)) return showProfileBanner('נא להזין כתובת אימייל תקינה.');

            if (newPassword || confirmPassword) {
                if (newPassword.length < 8) return showProfileBanner('הסיסמה החדשה חייבת להכיל לפחות 8 תווים.');
                if (newPassword !== confirmPassword) return showProfileBanner('אימות הסיסמה החדשה אינו תואם.');
            }

            try {
                setButtonLoading(saveBtn, true, 'שומר פרופיל...');

                const payload = {
                    first_name: firstName,
                    last_name: lastName,
                    display_name: displayName || null,
                    email
                };
                if (newPassword) {
                    payload.current_password = currentPassword || null;
                    payload.new_password = newPassword;
                }

                const updateRes = await fetch(`${API_BASE}/users/me`, {
                    method: 'PUT',
                    headers: {
                        'Content-Type': 'application/json',
                        'Authorization': `Bearer ${token}`
                    },
                    body: JSON.stringify(payload)
                });
                const updated = await updateRes.json().catch(() => ({}));

                if (updateRes.ok) {
                    saveAuthSession(updated);
                    renderNavbarGreeting();
                    document.getElementById('profile-current-password').value = '';
                    document.getElementById('profile-new-password').value = '';
                    document.getElementById('profile-confirm-password').value = '';
                    if (onboardingBanner) onboardingBanner.style.display = 'none';

                    showProfileBanner('הפרופיל עודכן בהצלחה!', 'success');
                    showToast('הפרופיל עודכן בהצלחה');

                    if (isOnboarding) {
                        setTimeout(() => {
                            window.location.href = (nextTarget && nextTarget.startsWith('/'))
                                ? nextTarget
                                : '/views/index.html';
                        }, 900);
                    }
                } else {
                    showProfileBanner(updated.detail || 'שגיאה בעדכון הפרופיל.');
                }
            } catch (err) {
                showProfileBanner('שגיאת תקשורת: ' + err.message);
            } finally {
                setButtonLoading(saveBtn, false);
            }
        });
    }
}

function setupAccountDeletion(profile, token) {
    const section = document.getElementById('delete-account-section');
    const pwWrap = document.getElementById('delete-account-password-wrap');
    const pwInput = document.getElementById('delete-account-password');
    const deleteBtn = document.getElementById('delete-account-btn');
    if (!section || !deleteBtn) return;

    if (profile.is_admin) {
        section.style.display = 'none';
        return;
    }

    section.style.display = 'block';
    if (pwWrap) {
        pwWrap.style.display = profile.has_password ? 'block' : 'none';
    }

    if (deleteBtn.dataset.bound) return;
    deleteBtn.dataset.bound = '1';

    deleteBtn.addEventListener('click', async () => {
        const password = (pwInput?.value || '');
        if (profile.has_password && !password) {
            showErrorToast('נא להזין את הסיסמה הנוכחית כדי לאשר מחיקת חשבון.');
            pwInput?.focus();
            return;
        }

        const confirmed = await showConfirmToast(
            'למחוק את החשבון וכל המתכונים שלך לצמיתות? פעולה זו בלתי הפיכה.',
            { confirmText: 'מחק לצמיתות', variant: 'danger' }
        );
        if (!confirmed) return;

        setButtonLoading(deleteBtn, true, 'מוחק חשבון...');
        try {
            const res = await fetch(`${API_BASE}/users/me`, {
                method: 'DELETE',
                headers: {
                    'Content-Type': 'application/json',
                    'Authorization': `Bearer ${token}`
                },
                body: JSON.stringify({
                    confirm_delete: true,
                    password: profile.has_password ? password : null
                })
            });
            const data = await res.json().catch(() => ({}));
            if (res.ok) {
                localStorage.clear();
                flashToast('החשבון והנתונים שלך נמחקו לצמיתות.');
                window.location.href = '/views/login.html';
            } else {
                showErrorToast(data.detail || 'שגיאה במחיקת החשבון.');
                setButtonLoading(deleteBtn, false);
            }
        } catch {
            showErrorToast('שגיאת תקשורת.');
            setButtonLoading(deleteBtn, false);
        }
    });
}
