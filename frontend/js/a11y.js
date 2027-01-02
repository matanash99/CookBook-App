import { ACCESSIBILITY_CONTACT } from './config.js';
import { escapeHtml } from './utils.js';

const A11Y_STORAGE_KEY = 'cookbook_a11y_prefs';
const THEME_STORAGE_KEY = 'cookbook_theme';

function loadTheme() {
    try {
        return localStorage.getItem(THEME_STORAGE_KEY) === 'dark' ? 'dark' : 'light';
    } catch {
        return 'light';
    }
}

function applyThemeToDocument(theme) {
    document.documentElement.classList.toggle('theme-dark', theme === 'dark');
}

let currentTheme = loadTheme();
applyThemeToDocument(currentTheme);

const DEFAULT_PREFS = {
    fontScale: 0,       // 0 = 100%, 1 = 115%, 2 = 130%
    readableFont: false,
    contrast: 'normal', // 'normal' | 'dark' | 'light'
    highlightLinks: false,
    reduceMotion: false
};

function loadPrefs() {
    try {
        const raw = localStorage.getItem(A11Y_STORAGE_KEY);
        if (!raw) return { ...DEFAULT_PREFS };
        const parsed = JSON.parse(raw);
        return {
            fontScale: [0, 1, 2].includes(parsed.fontScale) ? parsed.fontScale : 0,
            readableFont: Boolean(parsed.readableFont),
            contrast: ['normal', 'dark', 'light'].includes(parsed.contrast) ? parsed.contrast : 'normal',
            highlightLinks: Boolean(parsed.highlightLinks),
            reduceMotion: Boolean(parsed.reduceMotion)
        };
    } catch {
        return { ...DEFAULT_PREFS };
    }
}

function savePrefs(prefs) {
    try {
        localStorage.setItem(A11Y_STORAGE_KEY, JSON.stringify(prefs));
    } catch {
        // ignore storage errors
    }
}

function hasAnyActivePref(prefs) {
    return (
        prefs.fontScale !== 0
        || prefs.readableFont
        || prefs.contrast !== 'normal'
        || prefs.highlightLinks
        || prefs.reduceMotion
    );
}

function applyPrefsToDocument(prefs) {
    const root = document.documentElement;
    root.classList.toggle('a11y-font-lg', prefs.fontScale === 1);
    root.classList.toggle('a11y-font-xl', prefs.fontScale === 2);
    root.classList.toggle('a11y-readable-font', Boolean(prefs.readableFont));
    root.classList.toggle('a11y-contrast-dark', prefs.contrast === 'dark');
    root.classList.toggle('a11y-contrast-light', prefs.contrast === 'light');
    root.classList.toggle('a11y-highlight-links', Boolean(prefs.highlightLinks));
    root.classList.toggle('a11y-reduce-motion', Boolean(prefs.reduceMotion));
}

// Apply saved accessibility preferences immediately upon module import to prevent FOUC
let currentPrefs = loadPrefs();
applyPrefsToDocument(currentPrefs);

function silenceDecorativeIcons(root = document) {
    root.querySelectorAll?.('.material-symbols-outlined').forEach(icon => {
        if (!icon.hasAttribute('aria-label') && icon.getAttribute('role') !== 'img') {
            if (icon.getAttribute('aria-hidden') !== 'true') {
                icon.setAttribute('aria-hidden', 'true');
            }
        }
    });
}

function setupSkipLinkAndLandmarks() {
    const mainEl = document.querySelector('main');
    if (mainEl) {
        if (!mainEl.id) {
            mainEl.id = 'main-content';
        }
        if (!mainEl.hasAttribute('tabindex')) {
            mainEl.setAttribute('tabindex', '-1');
        }

        if (!document.querySelector('.skip-to-content-link')) {
            const skipLink = document.createElement('a');
            skipLink.href = `#${mainEl.id}`;
            skipLink.className = 'skip-to-content-link';
            skipLink.textContent = 'דלג לתוכן העיקרי';
            skipLink.addEventListener('click', (e) => {
                e.preventDefault();
                mainEl.focus({ preventScroll: false });
                mainEl.scrollIntoView({ block: 'start' });
            });
            document.body.prepend(skipLink);
        }
    }

    const topNav = document.querySelector('.top-nav');
    if (topNav && !topNav.hasAttribute('aria-label')) {
        topNav.setAttribute('aria-label', 'ניווט ראשי');
    }

    const bottomNav = document.querySelector('.mobile-bottom-nav');
    if (bottomNav && !bottomNav.hasAttribute('aria-label')) {
        bottomNav.setAttribute('aria-label', 'ניווט תחתון');
    }

    // Mark current active navigation link for screen readers
    const currentFile = (window.location.pathname.split('/').pop() || 'index.html').toLowerCase();
    document.querySelectorAll('.top-nav a[href], .mobile-bottom-nav a[href]').forEach(link => {
        const rawHref = (link.getAttribute('href') || '').split('?')[0];
        const href = (rawHref === '/' ? 'index.html' : rawHref.split('/').pop()).toLowerCase();
        if (href && href === currentFile) {
            link.setAttribute('aria-current', 'page');
            if (link.classList.contains('nav-item')) {
                link.classList.add('active');
            }
        }
    });

    // Inject subtle legal footer links (Accessibility, Privacy, Terms) on every page
    if (!document.querySelector('.site-a11y-footer')) {
        const footer = document.createElement('footer');
        footer.className = 'site-a11y-footer';
        footer.setAttribute('role', 'contentinfo');

        const footerLinks = [
            { file: 'accessibility.html', label: 'הצהרת נגישות' },
            { file: 'privacy.html', label: 'מדיניות פרטיות' },
            { file: 'terms.html', label: 'תנאי שימוש' }
        ];
        const linksHtml = footerLinks.map(item => {
            const currentAttr = currentFile === item.file ? ' aria-current="page"' : '';
            return `<a href="/views/${item.file}" class="site-a11y-footer-link"${currentAttr}>${item.label}</a>`;
        }).join('<span class="site-footer-sep" aria-hidden="true">·</span>');

        footer.innerHTML = linksHtml;

        if (bottomNav) {
            document.body.insertBefore(footer, bottomNav);
        } else {
            document.body.appendChild(footer);
        }
    }
}

function mountAccessibilityWidget() {
    if (document.getElementById('a11y-widget-root')) return;

    const wrapper = document.createElement('div');
    wrapper.id = 'a11y-widget-root';
    wrapper.className = 'a11y-widget-root';
    wrapper.innerHTML = `
        <button type="button" id="a11y-widget-toggle" class="a11y-widget-toggle"
                aria-label="תפריט נגישות (Alt+A)" aria-expanded="false" aria-controls="a11y-widget-panel"
                title="תפריט נגישות (Alt+A)">
            <span class="material-symbols-outlined" aria-hidden="true">accessible</span>
            <span class="a11y-active-dot" id="a11y-active-dot" aria-hidden="true"></span>
        </button>

        <div id="a11y-widget-panel" class="a11y-widget-panel" role="dialog" aria-modal="false"
             aria-labelledby="a11y-panel-title" hidden>
            <div class="a11y-panel-header">
                <h2 id="a11y-panel-title" class="a11y-panel-title">התאמות נגישות</h2>
                <button type="button" id="a11y-panel-close" class="a11y-panel-close" aria-label="סגור תפריט נגישות">✕</button>
            </div>

            <div class="a11y-panel-body">
                <div class="a11y-control-group" role="group" aria-labelledby="a11y-fontsize-label">
                    <span id="a11y-fontsize-label" class="a11y-group-label">גודל טקסט</span>
                    <div class="a11y-scale-row">
                        <button type="button" class="a11y-scale-btn" data-font-scale="0" aria-pressed="true">רגיל</button>
                        <button type="button" class="a11y-scale-btn" data-font-scale="1" aria-pressed="false">+15%</button>
                        <button type="button" class="a11y-scale-btn" data-font-scale="2" aria-pressed="false">+30%</button>
                    </div>
                </div>

                <button type="button" class="a11y-option-btn" data-a11y-toggle="readableFont" aria-pressed="false">
                    <span class="material-symbols-outlined" aria-hidden="true">font_download</span>
                    <span>גופן קריא (ללא כתב יד)</span>
                </button>

                <button type="button" class="a11y-option-btn" data-a11y-contrast="dark" aria-pressed="false">
                    <span class="material-symbols-outlined" aria-hidden="true">contrast</span>
                    <span>ניגודיות גבוהה — כהה</span>
                </button>

                <button type="button" class="a11y-option-btn" data-a11y-contrast="light" aria-pressed="false">
                    <span class="material-symbols-outlined" aria-hidden="true">light_mode</span>
                    <span>ניגודיות גבוהה — בהירה</span>
                </button>

                <button type="button" class="a11y-option-btn" data-a11y-toggle="highlightLinks" aria-pressed="false">
                    <span class="material-symbols-outlined" aria-hidden="true">link</span>
                    <span>הדגשת קישורים וכפתורים</span>
                </button>

                <button type="button" class="a11y-option-btn" data-a11y-toggle="reduceMotion" aria-pressed="false">
                    <span class="material-symbols-outlined" aria-hidden="true">motion_photos_off</span>
                    <span>עצירת אנימציות ותנועה</span>
                </button>
            </div>

            <div class="a11y-panel-footer">
                <button type="button" id="a11y-reset-btn" class="a11y-reset-btn">איפוס הגדרות</button>
                <a href="/views/accessibility.html" class="a11y-statement-link">הצהרת נגישות</a>
            </div>
        </div>
    `;

    document.body.appendChild(wrapper);

    const toggleBtn = document.getElementById('a11y-widget-toggle');
    const panel = document.getElementById('a11y-widget-panel');
    const closeBtn = document.getElementById('a11y-panel-close');
    const resetBtn = document.getElementById('a11y-reset-btn');
    const activeDot = document.getElementById('a11y-active-dot');

    function syncWidgetButtonsUI() {
        const isActive = hasAnyActivePref(currentPrefs);
        if (activeDot) activeDot.style.display = isActive ? 'block' : 'none';

        panel.querySelectorAll('[data-font-scale]').forEach(btn => {
            const val = Number(btn.getAttribute('data-font-scale'));
            const active = currentPrefs.fontScale === val;
            btn.classList.toggle('active', active);
            btn.setAttribute('aria-pressed', active ? 'true' : 'false');
        });

        panel.querySelectorAll('[data-a11y-toggle]').forEach(btn => {
            const key = btn.getAttribute('data-a11y-toggle');
            const active = Boolean(currentPrefs[key]);
            btn.classList.toggle('active', active);
            btn.setAttribute('aria-pressed', active ? 'true' : 'false');
        });

        panel.querySelectorAll('[data-a11y-contrast]').forEach(btn => {
            const mode = btn.getAttribute('data-a11y-contrast');
            const active = currentPrefs.contrast === mode;
            btn.classList.toggle('active', active);
            btn.setAttribute('aria-pressed', active ? 'true' : 'false');
        });
    }

    function updatePrefs(patch) {
        currentPrefs = { ...currentPrefs, ...patch };
        savePrefs(currentPrefs);
        applyPrefsToDocument(currentPrefs);
        syncWidgetButtonsUI();
    }

    function openPanel() {
        panel.hidden = false;
        toggleBtn.setAttribute('aria-expanded', 'true');
        syncWidgetButtonsUI();
        const firstBtn = panel.querySelector('button');
        firstBtn?.focus();
    }

    function closePanel(restoreFocus = false) {
        if (panel.hidden) return;
        panel.hidden = true;
        toggleBtn.setAttribute('aria-expanded', 'false');
        if (restoreFocus) {
            toggleBtn.focus();
        }
    }

    toggleBtn.addEventListener('click', () => {
        if (panel.hidden) {
            openPanel();
        } else {
            closePanel(true);
        }
    });

    closeBtn.addEventListener('click', () => closePanel(true));

    panel.querySelectorAll('[data-font-scale]').forEach(btn => {
        btn.addEventListener('click', () => {
            updatePrefs({ fontScale: Number(btn.getAttribute('data-font-scale')) || 0 });
        });
    });

    panel.querySelectorAll('[data-a11y-toggle]').forEach(btn => {
        btn.addEventListener('click', () => {
            const key = btn.getAttribute('data-a11y-toggle');
            updatePrefs({ [key]: !currentPrefs[key] });
        });
    });

    panel.querySelectorAll('[data-a11y-contrast]').forEach(btn => {
        btn.addEventListener('click', () => {
            const mode = btn.getAttribute('data-a11y-contrast');
            updatePrefs({ contrast: currentPrefs.contrast === mode ? 'normal' : mode });
        });
    });

    resetBtn.addEventListener('click', () => {
        currentPrefs = { ...DEFAULT_PREFS };
        savePrefs(currentPrefs);
        applyPrefsToDocument(currentPrefs);
        syncWidgetButtonsUI();
    });

    document.addEventListener('keydown', (e) => {
        // Alt + A (works regardless of Hebrew/English keyboard layout via e.code)
        if (e.altKey && e.code === 'KeyA') {
            e.preventDefault();
            if (panel.hidden) {
                openPanel();
            } else {
                closePanel(true);
            }
            return;
        }
        if (e.key === 'Escape' && !panel.hidden) {
            e.preventDefault();
            closePanel(true);
        }
    });

    document.addEventListener('pointerdown', (e) => {
        if (!panel.hidden && !wrapper.contains(e.target)) {
            closePanel(false);
        }
    });

    syncWidgetButtonsUI();
}

function populateAccessibilityStatementContact() {
    const contactBox = document.getElementById('a11y-contact-details');
    if (!contactBox) return;
    contactBox.innerHTML = `
        <p><strong>רכז/אחראי נגישות באתר:</strong> ${escapeHtml(ACCESSIBILITY_CONTACT.name)}</p>
        <p><strong>דוא"ל לפניות בנושא נגישות:</strong> ${escapeHtml(ACCESSIBILITY_CONTACT.email)}</p>
        <p><strong>תאריך עדכון ההצהרה:</strong> ${escapeHtml(ACCESSIBILITY_CONTACT.updatedDate)}</p>
    `;
}

function mountThemeToggleButton() {
    const controls = document.querySelector('.top-nav .user-controls');
    if (!controls || document.getElementById('theme-toggle-btn')) return;

    const btn = document.createElement('button');
    btn.type = 'button';
    btn.id = 'theme-toggle-btn';
    btn.className = 'theme-toggle-btn';

    const syncIcon = () => {
        const isDark = currentTheme === 'dark';
        btn.setAttribute('aria-label', isDark ? 'עבור למצב בהיר' : 'עבור למצב כהה');
        btn.setAttribute('aria-pressed', isDark ? 'true' : 'false');
        btn.title = isDark ? 'מצב בהיר' : 'מצב כהה';
        btn.innerHTML = `<span class="material-symbols-outlined" aria-hidden="true">${isDark ? 'light_mode' : 'dark_mode'}</span>`;
    };

    syncIcon();
    btn.addEventListener('click', () => {
        const nextTheme = currentTheme === 'dark' ? 'light' : 'dark';
        const doSwap = () => {
            currentTheme = nextTheme;
            try { localStorage.setItem(THEME_STORAGE_KEY, currentTheme); } catch {}
            applyThemeToDocument(currentTheme);
            syncIcon();
        };

        const reduceMotion = document.documentElement.classList.contains('a11y-reduce-motion')
            || window.matchMedia('(prefers-reduced-motion: reduce)').matches;

        if (!reduceMotion && typeof document.startViewTransition === 'function') {
            const rect = btn.getBoundingClientRect();
            const x = Math.round(rect.left + rect.width / 2);
            const y = Math.round(rect.top + rect.height / 2);
            const maxRadius = Math.hypot(
                Math.max(x, window.innerWidth - x),
                Math.max(y, window.innerHeight - y)
            );
            const transition = document.startViewTransition(doSwap);
            transition.ready.then(() => {
                document.documentElement.animate(
                    { clipPath: [`circle(0px at ${x}px ${y}px)`, `circle(${maxRadius}px at ${x}px ${y}px)`] },
                    { duration: 380, easing: 'ease-out', pseudoElement: '::view-transition-new(root)' }
                );
            }).catch(() => {});
        } else {
            doSwap();
        }
    });

    controls.prepend(btn);
}

let a11yInitialized = false;

export function setupAccessibility() {
    if (a11yInitialized) return;
    a11yInitialized = true;

    applyThemeToDocument(currentTheme);
    applyPrefsToDocument(currentPrefs);
    setupSkipLinkAndLandmarks();
    mountThemeToggleButton();
    mountAccessibilityWidget();
    populateAccessibilityStatementContact();
    silenceDecorativeIcons(document);

    const observer = new MutationObserver((mutations) => {
        for (const m of mutations) {
            for (const node of m.addedNodes) {
                if (node instanceof Element) {
                    if (node.classList.contains('material-symbols-outlined')) {
                        if (!node.hasAttribute('aria-label') && node.getAttribute('role') !== 'img') {
                            node.setAttribute('aria-hidden', 'true');
                        }
                    } else {
                        silenceDecorativeIcons(node);
                    }
                }
            }
        }
    });

    if (document.body) {
        observer.observe(document.body, { childList: true, subtree: true });
    }
}
