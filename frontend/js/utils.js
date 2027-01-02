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

const FLASH_TOAST_STORAGE_KEY = 'cookbook_flash_toast';

const activeToastState = {
    timer: null,
    cancelPendingConfirm: null
};

function clearActiveToastState(resolveConfirmWith = false) {
    if (activeToastState.timer) {
        clearTimeout(activeToastState.timer);
        activeToastState.timer = null;
    }
    if (activeToastState.cancelPendingConfirm) {
        const cancelFn = activeToastState.cancelPendingConfirm;
        activeToastState.cancelPendingConfirm = null;
        cancelFn(resolveConfirmWith);
    }
}

function getOrCreateToastElement() {
    let toast = document.getElementById('global-toast-notice');
    if (!toast) {
        toast = document.createElement('div');
        toast.id = 'global-toast-notice';
        toast.className = 'toast-notice';
        toast.setAttribute('role', 'status');
        toast.setAttribute('aria-live', 'polite');
        toast.addEventListener('click', () => {
            if (!toast.classList.contains('toast-confirm')) {
                clearActiveToastState(false);
                toast.classList.remove('visible');
            }
        });
        document.body.appendChild(toast);
    }
    return toast;
}

export function showToast(message, typeOrOptions = 'default') {
    const opts = typeof typeOrOptions === 'string'
        ? { type: typeOrOptions }
        : (typeOrOptions || {});
    const type = opts.type || 'default';
    const duration = opts.duration ?? (type === 'error' ? 3800 : 2800);

    clearActiveToastState(false);
    const toast = getOrCreateToastElement();

    toast.className = 'toast-notice';
    toast.removeAttribute('aria-label');
    if (type === 'error') {
        toast.setAttribute('role', 'alert');
        toast.setAttribute('aria-live', 'assertive');
        toast.classList.add('toast-error');
        toast.innerHTML = `<span class="material-symbols-outlined toast-icon" aria-hidden="true">error</span><span>${escapeHtml(message)}</span>`;
    } else {
        toast.setAttribute('role', 'status');
        toast.setAttribute('aria-live', 'polite');
        toast.innerHTML = `<span>${escapeHtml(message)}</span>`;
    }

    toast.classList.add('visible');
    activeToastState.timer = setTimeout(() => {
        activeToastState.timer = null;
        toast.classList.remove('visible');
    }, duration);
}

export function showErrorToast(message, duration = 3800) {
    showToast(message, { type: 'error', duration });
}

export function showUndoToast(message, { undoText = 'בטל', duration = 5000, onUndo } = {}) {
    return showActionToast(message, { actionText: undoText, duration, onAction: onUndo });
}

export function showActionToast(message, { actionText = 'אישור', duration = 5000, onAction } = {}) {
    clearActiveToastState(false);
    const toast = getOrCreateToastElement();

    toast.className = 'toast-notice toast-confirm';
    toast.setAttribute('role', 'status');
    toast.setAttribute('aria-live', 'polite');
    toast.removeAttribute('aria-label');

    toast.innerHTML = `
        <span class="toast-confirm-msg">${escapeHtml(message)}</span>
        <span class="toast-confirm-actions">
            <button type="button" class="toast-confirm-btn is-primary" data-toast-action="primary">${escapeHtml(actionText)}</button>
        </span>
    `;
    toast.classList.add('visible');

    let done = false;
    toast.querySelector('[data-toast-action="primary"]')?.addEventListener('click', (e) => {
        e.stopPropagation();
        if (done) return;
        done = true;
        clearActiveToastState(false);
        toast.classList.remove('visible');
        if (typeof onAction === 'function') {
            onAction();
        }
    });

    activeToastState.timer = setTimeout(() => {
        if (done) return;
        done = true;
        activeToastState.timer = null;
        toast.classList.remove('visible');
    }, duration);
}

/**
 * Compresses a dish photo client-side (WebP when supported, else JPEG) before upload.
 */
export function compressDishImage(file, { maxWidth = 1200, quality = 0.78 } = {}) {
    return new Promise((resolve, reject) => {
        const reader = new FileReader();
        reader.onerror = () => reject(new Error('שגיאה בקריאת התמונה'));
        reader.onload = (event) => {
            const rawDataUrl = event.target.result;
            const img = new Image();
            img.onerror = () => resolve(rawDataUrl);
            img.onload = () => {
                try {
                    const scale = img.width > maxWidth ? (maxWidth / img.width) : 1;
                    const canvas = document.createElement('canvas');
                    canvas.width = Math.max(1, Math.round(img.width * scale));
                    canvas.height = Math.max(1, Math.round(img.height * scale));
                    const ctx = canvas.getContext('2d');
                    ctx.drawImage(img, 0, 0, canvas.width, canvas.height);

                    const webpUrl = canvas.toDataURL('image/webp', quality);
                    if (webpUrl && webpUrl.startsWith('data:image/webp')) {
                        resolve(webpUrl);
                    } else {
                        resolve(canvas.toDataURL('image/jpeg', quality));
                    }
                } catch {
                    resolve(rawDataUrl);
                }
            };
            img.src = rawDataUrl;
        };
        reader.readAsDataURL(file);
    });
}

export function showConfirmToast(message, {
    confirmText = 'אישור',
    cancelText = 'ביטול',
    variant = 'default',
    timeoutMs = 10000
} = {}) {
    const previousFocusedEl = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    clearActiveToastState(false);
    const toast = getOrCreateToastElement();

    toast.className = 'toast-notice toast-confirm';
    toast.setAttribute('role', 'alertdialog');
    toast.setAttribute('aria-live', 'assertive');
    toast.setAttribute('aria-label', message);
    if (variant === 'danger') {
        toast.classList.add('toast-confirm-danger');
    }

    const confirmBtnClass = variant === 'danger' ? 'is-danger' : 'is-primary';
    toast.innerHTML = `
        <span class="toast-confirm-msg">${escapeHtml(message)}</span>
        <span class="toast-confirm-actions">
            <button type="button" class="toast-confirm-btn ${confirmBtnClass}" data-toast-action="confirm">${escapeHtml(confirmText)}</button>
            <button type="button" class="toast-confirm-btn is-cancel" data-toast-action="cancel">${escapeHtml(cancelText)}</button>
        </span>
    `;
    toast.classList.add('visible');

    const confirmBtnEl = toast.querySelector('[data-toast-action="confirm"]');
    confirmBtnEl?.focus({ preventScroll: true });

    return new Promise((resolve) => {
        let settled = false;
        let attachGuardsTimer = null;

        const onOutsidePointerDown = (e) => {
            if (!toast.contains(e.target)) {
                finish(false, true);
            }
        };

        const onKeyDown = (e) => {
            if (e.key === 'Escape') {
                finish(false, true);
            }
        };

        const cleanupListeners = () => {
            clearTimeout(attachGuardsTimer);
            document.removeEventListener('pointerdown', onOutsidePointerDown, true);
            document.removeEventListener('keydown', onKeyDown);
        };

        const finish = (result, hidePill = false) => {
            if (settled) return;
            settled = true;
            cleanupListeners();
            if (activeToastState.timer) {
                clearTimeout(activeToastState.timer);
                activeToastState.timer = null;
            }
            if (activeToastState.cancelPendingConfirm === preemptCancel) {
                activeToastState.cancelPendingConfirm = null;
            }
            if (hidePill) {
                toast.classList.remove('visible');
                if (previousFocusedEl && document.contains(previousFocusedEl)) {
                    previousFocusedEl.focus({ preventScroll: true });
                }
            }
            resolve(Boolean(result));
        };

        const preemptCancel = (val = false) => finish(val, false);
        activeToastState.cancelPendingConfirm = preemptCancel;

        toast.querySelector('[data-toast-action="confirm"]')?.addEventListener('click', (e) => {
            e.stopPropagation();
            finish(true, true);
        });

        toast.querySelector('[data-toast-action="cancel"]')?.addEventListener('click', (e) => {
            e.stopPropagation();
            finish(false, true);
        });

        attachGuardsTimer = setTimeout(() => {
            if (settled) return;
            document.addEventListener('pointerdown', onOutsidePointerDown, true);
            document.addEventListener('keydown', onKeyDown);
        }, 0);

        activeToastState.timer = setTimeout(() => {
            finish(false, true);
        }, timeoutMs);
    });
}

export function flashToast(message, type = 'default') {
    try {
        sessionStorage.setItem(FLASH_TOAST_STORAGE_KEY, JSON.stringify({ message, type }));
    } catch {
        // ignore storage quota errors
    }
}

export function consumeFlashToast() {
    try {
        const raw = sessionStorage.getItem(FLASH_TOAST_STORAGE_KEY);
        if (!raw) return;
        sessionStorage.removeItem(FLASH_TOAST_STORAGE_KEY);
        const parsed = JSON.parse(raw);
        if (parsed && parsed.message) {
            showToast(parsed.message, parsed.type || 'default');
        }
    } catch {
        sessionStorage.removeItem(FLASH_TOAST_STORAGE_KEY);
    }
}

async function copyTextToClipboard(text) {
    if (navigator.clipboard && window.isSecureContext) {
        try {
            await navigator.clipboard.writeText(text);
            return true;
        } catch {
            // fall through to textarea fallback
        }
    }

    try {
        const ta = document.createElement('textarea');
        ta.value = text;
        ta.setAttribute('readonly', '');
        ta.style.cssText = 'position:fixed; top:-9999px; left:-9999px; opacity:0;';
        document.body.appendChild(ta);
        ta.select();
        ta.setSelectionRange(0, text.length);
        const copied = document.execCommand('copy');
        ta.remove();
        return Boolean(copied);
    } catch {
        return false;
    }
}

export async function toggleRecipePublicRequest({ recipeId, currentStatus, token }) {
    const isPending = currentStatus === 'pending';
    const confirmed = await showConfirmToast(
        isPending
            ? 'לבטל את בקשת הפרסום במאגר הציבורי?'
            : 'לשלוח בקשה לפרסום המתכון במאגר הציבורי (באישור מנהל)?',
        { confirmText: isPending ? 'בטל בקשה' : 'שלח בקשה' }
    );
    if (!confirmed) return null;

    const method = isPending ? 'DELETE' : 'POST';
    try {
        const res = await fetch(`${API_BASE}/recipes/${recipeId}/public-request`, {
            method,
            headers: { 'Authorization': `Bearer ${token}` }
        });
        const data = await res.json().catch(() => ({}));
        if (!res.ok) {
            showErrorToast(data.detail || 'שגיאה בעדכון בקשת הפרסום.');
            return null;
        }
        showToast(isPending
            ? 'בקשת הפרסום הציבורי בוטלה'
            : 'הבקשה לפרסום נשלחה לאישור מנהל!');
        return data;
    } catch {
        showErrorToast('שגיאת תקשורת.');
        return null;
    }
}

export async function shareOrCopyRecipeLink({ recipeId, title, visibility, shareToken, token }) {
    let activeShareToken = shareToken;
    let activeVisibility = visibility;

    // If currently private, upgrade to unlisted so family members can open the link
    if (activeVisibility === 'private') {
        const confirmShare = await showConfirmToast(
            'להפעיל קישור פרטי לשיתוף עם המשפחה? (יישאר מוסתר מהמאגר הציבורי)',
            { confirmText: 'הפעל ושתף' }
        );
        if (!confirmShare) return null;

        try {
            const res = await fetch(`${API_BASE}/recipes/${recipeId}/visibility`, {
                method: 'PATCH',
                headers: {
                    'Content-Type': 'application/json',
                    'Authorization': `Bearer ${token}`
                },
                body: JSON.stringify({ visibility: 'unlisted' })
            });
            if (!res.ok) {
                showErrorToast('שגיאה ביצירת קישור שיתוף.');
                return null;
            }
            const updated = await res.json();
            activeVisibility = updated.visibility;
            activeShareToken = updated.share_token;
        } catch {
            showErrorToast('שגיאת תקשורת ביצירת קישור השיתוף.');
            return null;
        }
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

    const copied = await copyTextToClipboard(shareUrl);
    if (copied) {
        showToast('הקישור למתכון הועתק! ניתן להדביק בוואטסאפ');
    } else {
        showErrorToast('לא ניתן היה להעתיק אוטומטית את הקישור.');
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
    card.tabIndex = 0;
    card.setAttribute('role', 'button');
    card.setAttribute('aria-label', `${recipe.title} — קטגוריה: ${recipe.category}${isMine ? ' (המתכון שלי)' : ''}`);
    card.onclick = () => goToRecipe(recipe.id);
    card.addEventListener('keydown', (e) => {
        if (e.key === 'Enter' || e.key === ' ') {
            e.preventDefault();
            goToRecipe(recipe.id);
        }
    });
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

export function collapseAndRemove(el) {
    if (!el || !el.parentNode) return;
    const reduceMotion = document.documentElement.classList.contains('a11y-reduce-motion')
        || window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    if (reduceMotion) {
        el.remove();
        return;
    }
    el.style.maxHeight = `${el.offsetHeight}px`;
    // Force layout flush before applying collapsed state
    void el.offsetHeight;
    el.classList.add('collapsing-out');
    setTimeout(() => {
        el.remove();
    }, 240);
}

const OFFLINE_INDEX_KEY = 'cookbook_offline_index';
const OFFLINE_RECIPES_KEY = 'cookbook_offline_recipes';
const MAX_OFFLINE_RECIPES = 50;

export function cacheCookbookIndex(recipes) {
    try {
        if (!Array.isArray(recipes)) return;
        localStorage.setItem(OFFLINE_INDEX_KEY, JSON.stringify(recipes));
    } catch {
        // ignore quota errors
    }
}

export function getCachedCookbookIndex() {
    try {
        const raw = localStorage.getItem(OFFLINE_INDEX_KEY);
        const parsed = raw ? JSON.parse(raw) : null;
        return Array.isArray(parsed) ? parsed : null;
    } catch {
        return null;
    }
}

export function cacheRecipeDetail(recipe) {
    try {
        if (!recipe || !recipe.id) return;
        const raw = localStorage.getItem(OFFLINE_RECIPES_KEY);
        const map = raw ? JSON.parse(raw) : {};
        const slimRecipe = {
            ...recipe,
            image_url: (recipe.image_url && recipe.image_url.length > 200000) ? null : recipe.image_url,
            _cachedAt: Date.now()
        };
        map[String(recipe.id)] = slimRecipe;

        const keys = Object.keys(map);
        if (keys.length > MAX_OFFLINE_RECIPES) {
            keys.sort((a, b) => (map[a]._cachedAt || 0) - (map[b]._cachedAt || 0));
            keys.slice(0, keys.length - MAX_OFFLINE_RECIPES).forEach(k => delete map[k]);
        }
        localStorage.setItem(OFFLINE_RECIPES_KEY, JSON.stringify(map));
    } catch {
        // ignore storage quota errors
    }
}

export function getCachedRecipeDetail(recipeId) {
    try {
        const raw = localStorage.getItem(OFFLINE_RECIPES_KEY);
        if (!raw) return null;
        const map = JSON.parse(raw);
        return map[String(recipeId)] || null;
    } catch {
        return null;
    }
}

export function getOfflineBannerHTML() {
    return `<div class="offline-cooking-banner" role="status"><span class="material-symbols-outlined" aria-hidden="true">cloud_off</span><span>מצב לא מקוון — מציג גרסה שמורה מהמכשיר כדי שתוכל להמשיך לבשל</span></div>`;
}

export function getRecipeSkeletonHTML(count = 3) {
    return Array.from({ length: count })
        .map(() => '<div class="skeleton-card" aria-hidden="true"></div>')
        .join('');
}

/**
 * Toggles a clean inline loading spinner + status text on any button and restores its original markup cleanly.
 */
export function setButtonLoading(btn, isLoading, loadingText = 'טוען...') {
    if (!btn) return;
    if (isLoading) {
        if (!btn.dataset.originalHtml) {
            btn.dataset.originalHtml = btn.innerHTML;
        }
        btn.disabled = true;
        btn.classList.add('is-loading');
        btn.setAttribute('aria-busy', 'true');
        btn.innerHTML = `<span class="loading-spinner" aria-hidden="true"></span><span>${escapeHtml(loadingText)}</span>`;
    } else {
        btn.disabled = false;
        btn.classList.remove('is-loading');
        btn.removeAttribute('aria-busy');
        if (btn.dataset.originalHtml !== undefined) {
            btn.innerHTML = btn.dataset.originalHtml;
            delete btn.dataset.originalHtml;
        }
    }
}

export function appendIngredientRow(container, item = '', amount = '') {
    const row = document.createElement('div');
    row.className = 'ingredient-row';

    const itemInput = document.createElement('input');
    itemInput.type = 'text';
    itemInput.className = 'ing-item';
    itemInput.required = true;
    itemInput.placeholder = 'מצרך';
    itemInput.setAttribute('aria-label', 'שם המצרך');
    itemInput.value = item;

    const amountInput = document.createElement('input');
    amountInput.type = 'text';
    amountInput.className = 'ing-amount';
    amountInput.required = true;
    amountInput.placeholder = 'כמות';
    amountInput.setAttribute('aria-label', 'כמות המצרך');
    amountInput.value = amount;

    const removeBtn = document.createElement('button');
    removeBtn.type = 'button';
    removeBtn.className = 'remove-btn';
    removeBtn.textContent = 'X';
    removeBtn.setAttribute('aria-label', 'הסר שורת מצרך');
    removeBtn.onclick = () => {
        const savedItem = itemInput.value;
        const savedAmount = amountInput.value;
        const siblingIndex = Array.from(container.children).indexOf(row);
        collapseAndRemove(row);
        if (savedItem.trim() || savedAmount.trim()) {
            showUndoToast('שורת המצרך הוסרה', {
                onUndo: () => {
                    appendIngredientRow(container, savedItem, savedAmount);
                    const restoredRow = container.lastElementChild;
                    const refNode = container.children[siblingIndex];
                    if (restoredRow && refNode && restoredRow !== refNode) {
                        container.insertBefore(restoredRow, refNode);
                    }
                }
            });
        }
    };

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
    textarea.setAttribute('aria-label', 'תיאור שלב ההכנה');
    textarea.value = text;

    const removeBtn = document.createElement('button');
    removeBtn.type = 'button';
    removeBtn.className = 'remove-btn';
    removeBtn.textContent = 'מחק שלב';
    removeBtn.setAttribute('aria-label', 'מחק שלב הכנה');
    removeBtn.onclick = () => {
        const savedText = textarea.value;
        const siblingIndex = Array.from(container.children).indexOf(row);
        collapseAndRemove(row);
        if (savedText.trim()) {
            showUndoToast('שלב ההכנה הוסר', {
                onUndo: () => {
                    appendInstructionRow(container, savedText);
                    const restoredRow = container.lastElementChild;
                    const refNode = container.children[siblingIndex];
                    if (restoredRow && refNode && restoredRow !== refNode) {
                        container.insertBefore(restoredRow, refNode);
                    }
                }
            });
        }
    };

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
