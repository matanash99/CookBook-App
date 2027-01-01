import { API_BASE } from './config.js';

export function escapeHtml(str) {
    return String(str ?? '')
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;')
        .replace(/'/g, '&#39;');
}

export function goToRecipe(id, shareToken = null) {
    const shareSuffix = shareToken ? `&share=${encodeURIComponent(shareToken)}` : '';
    window.location.href = `/views/view-recipe.html?id=${id}${shareSuffix}`;
}

export function getVisibilityBadgeHTML(visibility, publicRequestStatus = 'none') {
    if (visibility === 'public') {
        return `<span class="vis-badge vis-public"><span class="material-symbols-outlined" style="font-size:14px;">public</span>ציבורי</span>`;
    }
    const baseBadge = visibility === 'unlisted'
        ? `<span class="vis-badge vis-unlisted"><span class="material-symbols-outlined" style="font-size:14px;">link</span>קישור למשפחה</span>`
        : `<span class="vis-badge vis-private"><span class="material-symbols-outlined" style="font-size:14px;">lock</span>אישי</span>`;

    if (publicRequestStatus === 'pending') {
        return `${baseBadge} <span class="vis-badge vis-pending"><span class="material-symbols-outlined" style="font-size:14px;">hourglass_top</span>ממתין לאישור פרסום</span>`;
    }
    if (publicRequestStatus === 'rejected') {
        return `${baseBadge} <span class="vis-badge vis-rejected"><span class="material-symbols-outlined" style="font-size:14px;">error</span>בקשת פרסום נדחתה</span>`;
    }
    return baseBadge;
}

export async function toggleRecipePublicRequest({ recipeId, currentStatus, token }) {
    const isPending = currentStatus === 'pending';
    const method = isPending ? 'DELETE' : 'POST';
    const res = await fetch(`${API_BASE}/recipes/${recipeId}/public-request`, {
        method,
        headers: { 'Authorization': `Bearer ${token}` }
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) {
        alert(data.detail || 'שגיאה בעדכון בקשת הפרסום.');
        return null;
    }
    showToast(isPending
        ? 'בקשת הפרסום הציבורי בוטלה'
        : 'הבקשה לפרסום נשלחה לאישור מנהל! ⏳');
    return data;
}

export function showToast(message) {
    let toast = document.getElementById('global-toast-notice');
    if (!toast) {
        toast = document.createElement('div');
        toast.id = 'global-toast-notice';
        toast.className = 'toast-notice';
        document.body.appendChild(toast);
    }
    toast.textContent = message;
    toast.classList.add('visible');
    clearTimeout(toast._hideTimer);
    toast._hideTimer = setTimeout(() => {
        toast.classList.remove('visible');
    }, 2800);
}

export async function shareOrCopyRecipeLink({ recipeId, title, visibility, shareToken, token }) {
    let activeShareToken = shareToken;
    let activeVisibility = visibility;

    // If currently private, upgrade to unlisted so family members can open the link
    if (activeVisibility === 'private') {
        const confirmShare = confirm('המתכון מוגדר כרגע כ"אישי". להפעיל עבורו קישור פרטי לשיתוף עם המשפחה (עדיין יישאר מוסתר מהמאגר הציבורי)?');
        if (!confirmShare) return null;

        const res = await fetch(`${API_BASE}/recipes/${recipeId}/visibility`, {
            method: 'PATCH',
            headers: {
                'Content-Type': 'application/json',
                'Authorization': `Bearer ${token}`
            },
            body: JSON.stringify({ visibility: 'unlisted' })
        });
        if (!res.ok) {
            alert('שגיאה ביצירת קישור שיתוף.');
            return null;
        }
        const updated = await res.json();
        activeVisibility = updated.visibility;
        activeShareToken = updated.share_token;
    }

    const url = new URL(`${window.location.origin}/views/view-recipe.html`);
    url.searchParams.set('id', recipeId);
    if (activeVisibility === 'unlisted' && activeShareToken) {
        url.searchParams.set('share', activeShareToken);
    }
    const shareUrl = url.toString();

    if (navigator.share) {
        try {
            await navigator.share({
                title: `מתכון: ${title}`,
                text: `שיתפתי איתך מתכון ל"${title}"`,
                url: shareUrl
            });
            return { visibility: activeVisibility, shareToken: activeShareToken, url: shareUrl };
        } catch (err) {
            if (err && err.name === 'AbortError') {
                return { visibility: activeVisibility, shareToken: activeShareToken, url: shareUrl };
            }
        }
    }

    try {
        await navigator.clipboard.writeText(shareUrl);
        showToast('הקישור למתכון הועתק! ניתן להדביק בוואטסאפ 🔗');
    } catch {
        prompt('העתק את הקישור לשיתוף:', shareUrl);
    }

    return { visibility: activeVisibility, shareToken: activeShareToken, url: shareUrl };
}

/**
 * Wires a "Request Public Publication" checkbox card + debounced public duplicate warning banner.
 */
export function setupPublicRequestCheckbox({
    checkboxId,
    cardId,
    titleInputId,
    warningBoxId,
    excludeId = null,
    initialChecked = false
}) {
    const checkbox = document.getElementById(checkboxId);
    const card = document.getElementById(cardId);
    const titleInput = document.getElementById(titleInputId);
    const warningBox = document.getElementById(warningBoxId);

    if (!checkbox) {
        return {
            isRequested: () => initialChecked,
            setRequested: () => {}
        };
    }

    let debounceTimer = null;

    function syncCardUI() {
        if (card) {
            card.classList.toggle('selected', checkbox.checked);
        }
    }

    async function checkDuplicatesIfRequested() {
        if (!warningBox || !titleInput) return;
        const title = titleInput.value.trim();

        if (!checkbox.checked || title.length < 2) {
            warningBox.style.display = 'none';
            warningBox.innerHTML = '';
            return;
        }

        try {
            let url = `${API_BASE}/recipes/check-similar?title=${encodeURIComponent(title)}`;
            if (excludeId) url += `&exclude_id=${encodeURIComponent(excludeId)}`;
            const res = await fetch(url);
            if (!res.ok) return;
            const data = await res.json();
            if (!data.similar || data.similar.length === 0 || !checkbox.checked) {
                warningBox.style.display = 'none';
                warningBox.innerHTML = '';
                return;
            }

            const itemsHtml = data.similar
                .map(r => {
                    const author = r.owner_username ? ` (מאת ${escapeHtml(r.owner_username)})` : '';
                    return `<li><a href="/views/view-recipe.html?id=${r.id}" target="_blank" rel="noopener">${escapeHtml(r.title)}</a>${author}</li>`;
                })
                .join('');

            warningBox.innerHTML = `
                <strong>שים לב:</strong> כבר קיימים במאגר הציבורי מתכונים עם שם דומה:
                <ul>${itemsHtml}</ul>
                <div>אם זו גרסה משפחתית או אישית, מומלץ להשאיר את המתכון כ<strong>אישי</strong> או לתת שם ייחודי (למשל: <em>"${escapeHtml(title)} של סבתא רחל"</em>).</div>
            `;
            warningBox.style.display = 'block';
        } catch (err) {
            console.error('Duplicate check failed:', err);
        }
    }

    function scheduleDuplicateCheck() {
        clearTimeout(debounceTimer);
        debounceTimer = setTimeout(checkDuplicatesIfRequested, 320);
    }

    function setRequested(val) {
        checkbox.checked = Boolean(val);
        syncCardUI();
        scheduleDuplicateCheck();
    }

    checkbox.addEventListener('change', () => {
        syncCardUI();
        scheduleDuplicateCheck();
    });

    if (titleInput) {
        titleInput.addEventListener('input', scheduleDuplicateCheck);
    }

    setRequested(initialChecked);

    return {
        isRequested: () => Boolean(checkbox.checked),
        setRequested
    };
}

export function createRecipeCard(recipe, currentUserId) {
    const isMine = recipe.owner_id === currentUserId;
    const myBadgeHTML = isMine
        ? `<div class="my-recipe-badge"><span class="material-symbols-outlined" style="font-size: 14px;">person</span>שלי</div>`
        : '';

    const forksHint = recipe.variations_count > 0
        ? `<p style="margin: 4px 0 0 0; font-size: 0.8rem; color: #6a1b9a;">✨ ${recipe.variations_count} גרסאות אישיות</p>`
        : '';

    const card = document.createElement('div');
    card.className = 'recipe-card';
    card.onclick = () => goToRecipe(recipe.id);
    card.style.cursor = 'pointer';
    card.innerHTML = `
        ${myBadgeHTML}
        <div style="padding-right: 5px;">
            <h3 style="margin: 0 0 6px 0; font-size: 1.2rem;">${escapeHtml(recipe.title)}</h3>
            <p style="margin: 0; font-size: 0.9rem; opacity: 0.8;">קטגוריה: ${escapeHtml(recipe.category)}</p>
            ${forksHint}
        </div>
    `;
    return card;
}

export function appendIngredientRow(container, item = '', amount = '') {
    const row = document.createElement('div');
    row.className = 'ingredient-row';

    const itemInput = document.createElement('input');
    itemInput.type = 'text';
    itemInput.className = 'ing-item';
    itemInput.required = true;
    itemInput.placeholder = 'מצרך';
    itemInput.value = item;

    const amountInput = document.createElement('input');
    amountInput.type = 'text';
    amountInput.className = 'ing-amount';
    amountInput.required = true;
    amountInput.placeholder = 'כמות';
    amountInput.value = amount;

    const removeBtn = document.createElement('button');
    removeBtn.type = 'button';
    removeBtn.className = 'remove-btn';
    removeBtn.textContent = 'X';
    removeBtn.onclick = () => row.remove();

    row.append(itemInput, amountInput, removeBtn);
    container.appendChild(row);
}

export function appendInstructionRow(container, text = '') {
    const row = document.createElement('div');
    row.className = 'instruction-row';

    const textarea = document.createElement('textarea');
    textarea.className = 'inst-text';
    textarea.required = true;
    textarea.placeholder = 'תאר את שלב ההכנה...';
    textarea.value = text;

    const removeBtn = document.createElement('button');
    removeBtn.type = 'button';
    removeBtn.className = 'remove-btn';
    removeBtn.textContent = 'מחק שלב';
    removeBtn.onclick = () => row.remove();

    row.append(textarea, removeBtn);
    container.appendChild(row);
}

const NON_KEYBOARD_INPUT_TYPES = new Set([
    'button', 'checkbox', 'color', 'file', 'hidden',
    'image', 'radio', 'range', 'reset', 'submit'
]);

function isTextEntryElement(el) {
    if (!el || !(el instanceof HTMLElement)) return false;
    if (el.isContentEditable) return true;
    const tag = el.tagName;
    if (tag === 'TEXTAREA') return true;
    if (tag === 'INPUT') {
        const type = (el.getAttribute('type') || 'text').toLowerCase();
        return !NON_KEYBOARD_INPUT_TYPES.has(type) && !el.readOnly && !el.disabled;
    }
    return false;
}

function isKeyboardOrPickerControl(el) {
    if (isTextEntryElement(el)) return true;
    return Boolean(el instanceof HTMLElement && el.tagName === 'SELECT' && !el.disabled);
}

function keepsKeyboardOpen(target) {
    if (!(target instanceof Element)) return false;

    const directField = target.closest('input, textarea, select, [contenteditable="true"]');
    if (directField) {
        return isKeyboardOrPickerControl(directField);
    }

    const label = target.closest('label');
    if (label && label.control && isKeyboardOrPickerControl(label.control)) {
        return true;
    }

    // Keep keyboard open when toggling password visibility
    if (target.closest('[data-toggle-pw], .pw-toggle-btn')) {
        return true;
    }

    return false;
}

let mobileKeyboardUXInitialized = false;

/**
 * 1. Closes the virtual keyboard on iOS & Android when tapping outside text inputs
 *    without interfering with scrolling or shifting interactive click targets.
 * 2. Keeps `.mobile-bottom-nav` anchored right above the virtual keyboard when open.
 */
export function setupMobileKeyboardUX() {
    if (mobileKeyboardUXInitialized) return;
    mobileKeyboardUXInitialized = true;

    let touchStartX = 0;
    let touchStartY = 0;
    let touchMoved = false;

    document.addEventListener('touchstart', (e) => {
        if (e.touches.length !== 1) {
            touchMoved = true;
            return;
        }
        touchStartX = e.touches[0].clientX;
        touchStartY = e.touches[0].clientY;
        touchMoved = false;
    }, { passive: true });

    document.addEventListener('touchmove', (e) => {
        if (touchMoved || e.touches.length !== 1) return;
        const dx = e.touches[0].clientX - touchStartX;
        const dy = e.touches[0].clientY - touchStartY;
        if (Math.hypot(dx, dy) > 10) {
            touchMoved = true;
        }
    }, { passive: true });

    document.addEventListener('touchend', (e) => {
        if (touchMoved) return;
        const active = document.activeElement;
        if (!isKeyboardOrPickerControl(active)) return;

        const target = e.target;
        if (keepsKeyboardOpen(target)) return;

        // Defer blurring for interactive elements until 'click' so layout shifts
        // (such as the raised navbar dropping) never cause WebKit's synthesized click to miss.
        if (target instanceof Element && target.closest('button, a, label, summary, [role="button"], .toc-item, .recipe-card, .book-slot')) {
            return;
        }

        active.blur();
    }, { passive: true });

    document.addEventListener('click', (e) => {
        const active = document.activeElement;
        if (!isKeyboardOrPickerControl(active)) return;
        if (keepsKeyboardOpen(e.target)) return;
        active.blur();
    });

    const nav = document.querySelector('.mobile-bottom-nav');
    if (!nav || !window.visualViewport) return;

    const vv = window.visualViewport;
    let rafId = 0;
    let keyboardActive = false;

    const syncNavbarWithViewport = () => {
        rafId = 0;
        if (window.innerWidth > 768) {
            if (keyboardActive) {
                keyboardActive = false;
                nav.style.transform = '';
                nav.style.webkitTransform = '';
                nav.classList.remove('keyboard-open');
                document.documentElement.style.setProperty('--keyboard-offset', '0px');
            }
            return;
        }

        // Untransformed layout-viewport bottom of `position: fixed; bottom: 0`
        const layoutHeight = nav.offsetTop + nav.offsetHeight;
        const visualKeyboardHeight = Math.max(0, Math.round(layoutHeight - vv.height));
        const navTranslateUp = Math.max(0, Math.round(layoutHeight - (vv.offsetTop + vv.height)));

        const screenDelta = window.screen?.height ? (window.screen.height - vv.height) : 0;
        const hasFocusedInput = isKeyboardOrPickerControl(document.activeElement);

        // Visual-viewport keyboard mode (iOS Safari/PWA & browsers that don't shrink layout viewport)
        const isVisualKeyboardOpen = (hasFocusedInput && visualKeyboardHeight > 80)
            || (keyboardActive && visualKeyboardHeight > 80);

        // Layout-viewport keyboard mode (Android with interactive-widget=resizes-content)
        const isLayoutKeyboardOpen = hasFocusedInput && visualKeyboardHeight <= 80 && screenDelta > 220;

        if (isVisualKeyboardOpen) {
            keyboardActive = true;
            const transformValue = `translate3d(0, -${navTranslateUp}px, 0)`;
            nav.style.webkitTransform = transformValue;
            nav.style.transform = transformValue;
            nav.classList.add('keyboard-open');
            document.documentElement.style.setProperty('--keyboard-offset', `${visualKeyboardHeight}px`);
        } else {
            keyboardActive = false;
            nav.style.webkitTransform = 'translateZ(0)';
            nav.style.transform = 'translateZ(0)';
            nav.classList.toggle('keyboard-open', isLayoutKeyboardOpen);
            document.documentElement.style.setProperty('--keyboard-offset', '0px');
        }
    };

    const scheduleSync = () => {
        if (!rafId) {
            rafId = requestAnimationFrame(syncNavbarWithViewport);
        }
    };

    vv.addEventListener('resize', scheduleSync);
    vv.addEventListener('scroll', scheduleSync);
    window.addEventListener('resize', scheduleSync, { passive: true });
    window.addEventListener('scroll', scheduleSync, { passive: true });

    document.addEventListener('focusin', () => {
        scheduleSync();
        setTimeout(scheduleSync, 100);
        setTimeout(scheduleSync, 300);
    });

    document.addEventListener('focusout', () => {
        scheduleSync();
        setTimeout(scheduleSync, 100);
        setTimeout(scheduleSync, 320);
    });
}
