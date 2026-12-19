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

export function getVisibilityBadgeHTML(visibility) {
    if (visibility === 'private') {
        return `<span class="vis-badge vis-private"><span class="material-symbols-outlined" style="font-size:14px;">lock</span>אישי</span>`;
    }
    if (visibility === 'unlisted') {
        return `<span class="vis-badge vis-unlisted"><span class="material-symbols-outlined" style="font-size:14px;">link</span>קישור למשפחה</span>`;
    }
    return `<span class="vis-badge vis-public"><span class="material-symbols-outlined" style="font-size:14px;">public</span>ציבורי</span>`;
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
 * Wires a 3-way visibility selector + debounced public duplicate warning banner.
 */
export function setupVisibilityController({
    boxId,
    radioName,
    titleInputId,
    warningBoxId,
    excludeId = null,
    initialVisibility = 'private'
}) {
    const box = document.getElementById(boxId);
    const titleInput = document.getElementById(titleInputId);
    const warningBox = document.getElementById(warningBoxId);
    if (!box) {
        return {
            getVisibility: () => initialVisibility,
            setVisibility: () => {}
        };
    }

    const radios = Array.from(box.querySelectorAll(`input[name="${radioName}"]`));
    let debounceTimer = null;

    function getVisibility() {
        const checked = radios.find(r => r.checked);
        return checked ? checked.value : initialVisibility;
    }

    function syncCardsUI() {
        const current = getVisibility();
        box.querySelectorAll('.visibility-option').forEach(label => {
            label.classList.toggle('selected', label.dataset.vis === current);
        });
    }

    async function checkDuplicatesIfPublic() {
        if (!warningBox || !titleInput) return;
        const vis = getVisibility();
        const title = titleInput.value.trim();

        if (vis !== 'public' || title.length < 2) {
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
            if (!data.similar || data.similar.length === 0 || getVisibility() !== 'public') {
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
                <div>אם זו גרסה משפחתית או אישית, מומלץ לבחור ב<strong>"אישי"</strong> או לתת שם ייחודי (למשל: <em>"${escapeHtml(title)} של סבתא רחל"</em>).</div>
            `;
            warningBox.style.display = 'block';
        } catch (err) {
            console.error('Duplicate check failed:', err);
        }
    }

    function scheduleDuplicateCheck() {
        clearTimeout(debounceTimer);
        debounceTimer = setTimeout(checkDuplicatesIfPublic, 320);
    }

    function setVisibility(value) {
        const target = radios.find(r => r.value === value) || radios[0];
        if (target) target.checked = true;
        syncCardsUI();
        scheduleDuplicateCheck();
    }

    radios.forEach(radio => {
        radio.addEventListener('change', () => {
            syncCardsUI();
            scheduleDuplicateCheck();
        });
    });

    if (titleInput) {
        titleInput.addEventListener('input', scheduleDuplicateCheck);
    }

    setVisibility(initialVisibility);

    return { getVisibility, setVisibility };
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
