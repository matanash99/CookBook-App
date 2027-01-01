import { API_BASE } from './config.js';
import { RECIPE_CATEGORIES } from './categories.js';
import { mountRecipeScanner } from './scanner.js';
import {
    appendIngredientRow,
    appendInstructionRow,
    cacheRecipeDetail,
    compressDishImage,
    escapeHtml,
    flashToast,
    getCachedRecipeDetail,
    getOfflineBannerHTML,
    getVisibilityBadgeHTML,
    setButtonLoading,
    setupPublicRequestCheckbox,
    shareOrCopyRecipeLink,
    showConfirmToast,
    showErrorToast,
    showToast,
    toggleRecipePublicRequest
} from './utils.js';

export async function loadSingleRecipe() {
    const urlParams = new URLSearchParams(window.location.search);
    const recipeId = urlParams.get('id');
    const shareParam = urlParams.get('share');
    const token = localStorage.getItem('token');
    if (!recipeId) return;

    const shareQuery = shareParam ? `?share=${encodeURIComponent(shareParam)}` : '';
    const authHeaders = token ? { 'Authorization': `Bearer ${token}` } : {};

    fetch(`${API_BASE}/recipes/${recipeId}/view${shareQuery}`, {
        method: 'POST',
        headers: authHeaders
    }).catch(e => console.error(e));

    try {
        let recipe = null;
        let loadedOffline = false;
        try {
            const response = await fetch(`${API_BASE}/recipes/${recipeId}${shareQuery}`, {
                headers: authHeaders
            });

            if (response.status === 403 || response.status === 404) {
                const errData = await response.json().catch(() => ({}));
                document.getElementById('view-title').innerText =
                    response.status === 403 ? 'מתכון אישי 🔒' : 'המתכון לא נמצא';
                document.getElementById('view-category').innerText =
                    errData.detail || 'אין לך הרשאה לצפות במתכון זה.';
                return;
            }
            if (!response.ok) return;
            recipe = await response.json();
            cacheRecipeDetail(recipe);
        } catch (netErr) {
            const cached = getCachedRecipeDetail(recipeId);
            if (cached) {
                recipe = cached;
                loadedOffline = true;
            } else {
                throw netErr;
            }
        }

        if (loadedOffline) {
            const detailBox = document.getElementById('recipe-detail');
            if (detailBox && !detailBox.querySelector('.offline-cooking-banner')) {
                detailBox.insertAdjacentHTML('afterbegin', getOfflineBannerHTML());
            }
        }

        document.getElementById('view-title').innerText = recipe.title;
        document.getElementById('view-category').innerText = recipe.category;

        // Meta row: visibility, author, adaptations count
        const metaRow = document.getElementById('view-meta-row');
        if (metaRow) {
            const chips = [getVisibilityBadgeHTML(recipe.visibility, recipe.public_request_status)];
            if (recipe.owner_username) {
                chips.push(`<span style="color:#555; font-size:0.9rem;">מאת <strong>${escapeHtml(recipe.owner_username)}</strong></span>`);
            }
            if (recipe.variations_count > 0) {
                const countLabel = recipe.variations_count === 1
                    ? 'נוצרה גרסה אישית אחת'
                    : `נוצרו ${recipe.variations_count} גרסאות אישיות`;
                chips.push(`<span class="vis-badge vis-fork"><span class="material-symbols-outlined" style="font-size:14px;">auto_awesome</span>${countLabel}</span>`);
            }
            metaRow.innerHTML = chips.join('');
        }

        // Rejection feedback banner (visible to recipe owner / admin)
        const reviewNoteBanner = document.getElementById('view-review-note-banner');
        if (reviewNoteBanner) {
            if (recipe.public_request_status === 'rejected') {
                const notePart = recipe.public_review_note
                    ? `<br><strong>הערת המנהל:</strong> ${escapeHtml(recipe.public_review_note)}`
                    : '';
                reviewNoteBanner.innerHTML = `<strong>בקשת הפרסום במאגר הציבורי נדחתה.</strong>${notePart}<br><small>המתכון שמור בבטחה בספרייה האישית שלך — ניתן לערוך אותו ולהגיש בקשה מחדש.</small>`;
                reviewNoteBanner.style.display = 'block';
            } else {
                reviewNoteBanner.style.display = 'none';
                reviewNoteBanner.innerHTML = '';
            }
        }

        // Lineage banner if forked
        const lineageBanner = document.getElementById('view-lineage-banner');
        if (lineageBanner) {
            if (recipe.parent_recipe) {
                const parentTitle = escapeHtml(recipe.parent_recipe.title);
                const parentOwner = recipe.parent_recipe.owner_username
                    ? ` של <strong>${escapeHtml(recipe.parent_recipe.owner_username)}</strong>`
                    : '';
                const parentLink = recipe.parent_recipe.can_view
                    ? `<a href="/views/view-recipe.html?id=${recipe.parent_recipe.id}">${parentTitle}</a>`
                    : `<strong>${parentTitle}</strong>`;
                lineageBanner.innerHTML = `✨ גרסה אישית המבוססת על המתכון ${parentLink}${parentOwner}`;
                lineageBanner.style.display = 'block';
            } else {
                lineageBanner.style.display = 'none';
                lineageBanner.innerHTML = '';
            }
        }

        const recipeImage = document.getElementById('view-recipe-image');
        if (recipe.image_url) {
            recipeImage.src = recipe.image_url;
            recipeImage.style.display = 'block';
        } else {
            recipeImage.style.display = 'none';
        }

        const ingList = document.getElementById('view-ingredients');
        ingList.className = 'checklist';
        ingList.innerHTML = recipe.ingredients
            .map(i => `<li><label><input type="checkbox"> <span>${escapeHtml(i.amount)} ${escapeHtml(i.item)}</span></label></li>`)
            .join('');
        const instList = document.getElementById('view-instructions');
        instList.innerHTML = recipe.instructions.map(s => `<li>${escapeHtml(s)}</li>`).join('');

        const actionButtons = document.getElementById('action-buttons');
        actionButtons.innerHTML = '';

        if (!token) {
            const loginToSaveBtn = document.createElement('button');
            loginToSaveBtn.className = 'recipe-action-pill pill-neutral';
            loginToSaveBtn.innerHTML = `<span class="material-symbols-outlined">login</span><span>התחבר כדי לשמור לספרייה שלך או ליצור גרסה אישית</span>`;
            loginToSaveBtn.onclick = () => {
                const nextUrl = encodeURIComponent(window.location.pathname + window.location.search);
                window.location.href = `/views/login.html?next=${nextUrl}`;
            };
            actionButtons.appendChild(loginToSaveBtn);
            return;
        }

        const currentUserId = parseInt(localStorage.getItem('user_id'));
        const isAdmin = localStorage.getItem('is_admin') === 'true';
        const isOwner = recipe.owner_id === currentUserId;

        if (!isOwner) {
            let isAlreadySaved = false;
            const savedRes = await fetch(`${API_BASE}/users/me/saved-recipes`, {
                headers: { 'Authorization': `Bearer ${token}` }
            });
            if (savedRes.ok) {
                const savedData = await savedRes.json();
                isAlreadySaved = savedData.some(r => r.id === parseInt(recipeId));
            }

            const saveBtn = document.createElement('button');
            saveBtn.className = `recipe-action-pill ${isAlreadySaved ? 'pill-danger' : 'pill-blue'}`;
            saveBtn.innerHTML = isAlreadySaved
                ? `<span class="material-symbols-outlined" aria-hidden="true">bookmark_remove</span><span>הסר מהשמורים שלי</span>`
                : `<span class="material-symbols-outlined" aria-hidden="true">bookmark_add</span><span>שמור לספרייה שלי</span>`;
            saveBtn.onclick = async () => {
                if (isAlreadySaved) {
                    const ok = await showConfirmToast('להסיר מתכון זה מהמתכונים השמורים שלך?', {
                        confirmText: 'הסר מהשמורים',
                        variant: 'danger'
                    });
                    if (!ok) return;
                }
                const method = isAlreadySaved ? 'DELETE' : 'POST';
                const saveUrl = method === 'POST'
                    ? `${API_BASE}/recipes/${recipeId}/save${shareQuery}`
                    : `${API_BASE}/recipes/${recipeId}/save`;
                setButtonLoading(saveBtn, true, isAlreadySaved ? 'מסיר...' : 'שומר...');
                try {
                    const res = await fetch(saveUrl, {
                        method,
                        headers: { 'Authorization': `Bearer ${token}` }
                    });
                    if (res.ok) {
                        showToast(isAlreadySaved ? 'המתכון הוסר מהשמורים שלך' : 'המתכון נשמר בספרייה שלך!');
                        loadSingleRecipe();
                    } else {
                        showErrorToast('שגיאה בעדכון המתכונים השמורים.');
                        setButtonLoading(saveBtn, false);
                    }
                } catch {
                    showErrorToast('שגיאת תקשורת.');
                    setButtonLoading(saveBtn, false);
                }
            };
            actionButtons.appendChild(saveBtn);
        }

        // "Make My Version" (Fork) button — highlighted for community/shared recipes, also available to owners for variations
        const forkLabel = isOwner ? 'צור וריאציה חדשה' : 'צור גרסה משלי';
        const forkBtn = document.createElement('button');
        forkBtn.className = 'recipe-action-pill pill-purple';
        forkBtn.innerHTML = `<span class="material-symbols-outlined" aria-hidden="true">auto_awesome</span><span>${forkLabel}</span>`;
        forkBtn.onclick = async () => {
            setButtonLoading(forkBtn, true, 'יוצר גרסה בספרייה שלך...');
            try {
                const res = await fetch(`${API_BASE}/recipes/${recipeId}/fork${shareQuery}`, {
                    method: 'POST',
                    headers: { 'Authorization': `Bearer ${token}` }
                });
                if (res.ok) {
                    const forked = await res.json();
                    window.location.href = `/views/edit-recipe.html?id=${forked.recipe_id}`;
                } else {
                    showErrorToast('שגיאה ביצירת גרסה אישית.');
                    setButtonLoading(forkBtn, false);
                }
            } catch {
                showErrorToast('שגיאת תקשורת.');
                setButtonLoading(forkBtn, false);
            }
        };
        actionButtons.appendChild(forkBtn);

        if (isOwner || recipe.visibility !== 'private') {
            const shareBtn = document.createElement('button');
            shareBtn.className = 'recipe-action-pill pill-blue';
            shareBtn.innerHTML = `<span class="material-symbols-outlined">link</span><span>שתף עם המשפחה</span>`;
            shareBtn.onclick = async () => {
                const result = await shareOrCopyRecipeLink({
                    recipeId: recipe.id,
                    title: recipe.title,
                    visibility: recipe.visibility,
                    shareToken: recipe.share_token || shareParam,
                    token
                });
                if (result && result.visibility !== recipe.visibility) {
                    const newUrl = `/views/view-recipe.html?id=${recipe.id}&share=${encodeURIComponent(result.shareToken)}`;
                    window.history.replaceState({}, '', newUrl);
                    loadSingleRecipe();
                }
            };
            actionButtons.appendChild(shareBtn);
        }

        if (isOwner) {
            if (recipe.visibility !== 'public') {
                const isPending = recipe.public_request_status === 'pending';
                const pubReqBtn = document.createElement('button');
                pubReqBtn.className = `recipe-action-pill ${isPending ? 'pill-amber' : 'pill-green'}`;
                pubReqBtn.innerHTML = isPending
                    ? `<span class="material-symbols-outlined">hourglass_top</span><span>בטל בקשת פרסום</span>`
                    : `<span class="material-symbols-outlined">public</span><span>בקש פרסום לקהילה</span>`;
                pubReqBtn.onclick = async () => {
                    pubReqBtn.disabled = true;
                    const updated = await toggleRecipePublicRequest({
                        recipeId: recipe.id,
                        currentStatus: recipe.public_request_status,
                        token
                    });
                    if (updated) {
                        loadSingleRecipe();
                    } else {
                        pubReqBtn.disabled = false;
                    }
                };
                actionButtons.appendChild(pubReqBtn);
            } else {
                const makePrivBtn = document.createElement('button');
                makePrivBtn.className = 'recipe-action-pill pill-neutral';
                makePrivBtn.innerHTML = `<span class="material-symbols-outlined">lock</span><span>העבר לאישי</span>`;
                makePrivBtn.onclick = async () => {
                    const ok = await showConfirmToast('להסיר את המתכון מהמאגר הציבורי ולהשאירו בספרייה האישית בלבד?', {
                        confirmText: 'העבר לאישי'
                    });
                    if (!ok) return;
                    setButtonLoading(makePrivBtn, true, 'מעדכן...');
                    try {
                        const res = await fetch(`${API_BASE}/recipes/${recipe.id}/visibility`, {
                            method: 'PATCH',
                            headers: {
                                'Content-Type': 'application/json',
                                'Authorization': `Bearer ${token}`
                            },
                            body: JSON.stringify({ visibility: 'private' })
                        });
                        if (res.ok) {
                            showToast('המתכון הועבר למצב אישי');
                            loadSingleRecipe();
                        } else {
                            showErrorToast('שגיאה בעדכון פרטיות המתכון.');
                            setButtonLoading(makePrivBtn, false);
                        }
                    } catch {
                        showErrorToast('שגיאת תקשורת.');
                        setButtonLoading(makePrivBtn, false);
                    }
                };
                actionButtons.appendChild(makePrivBtn);
            }
        }

        if (isOwner || isAdmin) {
            const editBtn = document.createElement('button');
            editBtn.className = 'recipe-action-pill pill-amber';
            editBtn.innerHTML = `<span class="material-symbols-outlined">edit</span><span>ערוך מתכון</span>`;
            editBtn.onclick = () => window.location.href = `/views/edit-recipe.html?id=${recipeId}`;
            actionButtons.appendChild(editBtn);

            const delBtn = document.createElement('button');
            delBtn.className = 'recipe-action-pill pill-danger';
            delBtn.innerHTML = `<span class="material-symbols-outlined">delete</span><span>מחק מתכון</span>`;
            delBtn.onclick = async () => {
                const ok = await showConfirmToast('למחוק את המתכון לצמיתות?', {
                    confirmText: 'מחק לצמיתות',
                    variant: 'danger'
                });
                if (!ok) return;
                setButtonLoading(delBtn, true, 'מוחק...');
                try {
                    const res = await fetch(`${API_BASE}/recipes/${recipeId}`, {
                        method: 'DELETE',
                        headers: { 'Authorization': `Bearer ${token}` }
                    });
                    if (res.ok) {
                        flashToast('המתכון נמחק בהצלחה');
                        window.location.href = '/views/my-recipes.html';
                    } else {
                        showErrorToast('שגיאה במחיקת המתכון.');
                        setButtonLoading(delBtn, false);
                    }
                } catch {
                    showErrorToast('שגיאת תקשורת.');
                    setButtonLoading(delBtn, false);
                }
            };
            const dangerWrap = document.createElement('span');
            dangerWrap.className = 'action-buttons-danger-sep';
            dangerWrap.appendChild(delBtn);
            actionButtons.appendChild(dangerWrap);
        }

        if (!isOwner && recipe.visibility === 'public') {
            const reportBtn = document.createElement('button');
            reportBtn.className = 'recipe-action-pill pill-neutral';
            reportBtn.innerHTML = `<span class="material-symbols-outlined" aria-hidden="true">flag</span><span>דווח על בעיה</span>`;
            reportBtn.onclick = () => {
                let box = document.getElementById('recipe-report-box');
                if (box) {
                    box.style.display = box.style.display === 'none' ? 'block' : 'none';
                    return;
                }
                box = document.createElement('div');
                box.id = 'recipe-report-box';
                box.className = 'report-inline-box';
                box.innerHTML = `
                    <strong style="display:block; margin-bottom:8px;">דיווח על בעיה במתכון ציבורי</strong>
                    <div style="display:flex; flex-wrap:wrap; gap:6px; margin-bottom:10px;">
                        <button type="button" class="recipe-action-pill pill-neutral report-chip" data-reason="מתכון חסר או שבור">מתכון חסר / שבור</button>
                        <button type="button" class="recipe-action-pill pill-neutral report-chip" data-reason="תוכן לא מתאים">תוכן לא מתאים</button>
                        <button type="button" class="recipe-action-pill pill-neutral report-chip" data-reason="כפילות במאגר">כפילות במאגר</button>
                    </div>
                    <input type="text" id="report-reason-input" aria-label="סיבת הדיווח" maxlength="300" placeholder="פרט בקצרה מה הבעיה במתכון...">
                    <div style="display:flex; gap:8px; margin-top:8px;">
                        <button type="button" id="submit-report-btn" class="recipe-action-pill pill-danger">שלח דיווח למנהל</button>
                        <button type="button" id="cancel-report-btn" class="recipe-action-pill pill-neutral">ביטול</button>
                    </div>
                `;
                actionButtons.insertAdjacentElement('afterend', box);

                const reasonInput = box.querySelector('#report-reason-input');
                box.querySelectorAll('.report-chip').forEach(chip => {
                    chip.addEventListener('click', () => {
                        reasonInput.value = chip.dataset.reason || '';
                        reasonInput.focus();
                    });
                });
                box.querySelector('#cancel-report-btn').addEventListener('click', () => {
                    box.style.display = 'none';
                });
                box.querySelector('#submit-report-btn').addEventListener('click', async (ev) => {
                    const submitBtn = ev.currentTarget;
                    const reason = reasonInput.value.trim();
                    if (reason.length < 3) {
                        showErrorToast('נא לבחור או לכתוב סיבה קצרה לדיווח.');
                        return;
                    }
                    setButtonLoading(submitBtn, true, 'שולח דיווח...');
                    try {
                        const res = await fetch(`${API_BASE}/recipes/${recipeId}/report`, {
                            method: 'POST',
                            headers: {
                                'Content-Type': 'application/json',
                                'Authorization': `Bearer ${token}`
                            },
                            body: JSON.stringify({ reason })
                        });
                        const data = await res.json().catch(() => ({}));
                        if (res.ok) {
                            showToast(data.message || 'הדיווח נשלח לבדיקת מנהל המערכת.');
                            box.remove();
                            reportBtn.disabled = true;
                        } else {
                            showErrorToast(data.detail || 'שגיאה בשליחת הדיווח.');
                            setButtonLoading(submitBtn, false);
                        }
                    } catch {
                        showErrorToast('שגיאת תקשורת.');
                        setButtonLoading(submitBtn, false);
                    }
                });
            };
            actionButtons.appendChild(reportBtn);
        }
    } catch (e) { console.error(e); }
}

export async function loadEditRecipePage() {
    const urlParams = new URLSearchParams(window.location.search);
    const recipeId = urlParams.get('id');
    const token = localStorage.getItem('token');
    if (!recipeId) return window.location.href = '/views/index.html';
    const ingContainer = document.getElementById('edit-ingredients-container');
    const instContainer = document.getElementById('edit-instructions-container');

    const isAdmin = localStorage.getItem('is_admin') === 'true';
    let loadedVisibility = 'private';

    const publicReqCtrl = setupPublicRequestCheckbox({
        checkboxId: 'edit-request-public-checkbox',
        cardId: 'edit-public-request-card',
        titleInputId: 'edit-recipe-title',
        warningBoxId: 'edit-similar-recipes-warning',
        excludeId: recipeId,
        initialChecked: false
    });

    try {
        const headers = token ? { 'Authorization': `Bearer ${token}` } : {};
        const response = await fetch(`${API_BASE}/recipes/${recipeId}`, { headers });
        if (!response.ok) {
            flashToast('לא ניתן לטעון את המתכון לעריכה.', 'error');
            window.location.href = '/views/my-recipes.html';
            return;
        }
        const recipe = await response.json();
        loadedVisibility = recipe.visibility || 'private';

        const categorySelect = document.getElementById('edit-recipe-category');
        RECIPE_CATEGORIES.forEach(cat => {
            const opt = document.createElement('option');
            opt.value = cat;
            opt.innerText = cat;
            categorySelect.appendChild(opt);
        });

        document.getElementById('edit-recipe-title').value = recipe.title;
        categorySelect.value = recipe.category;

        const statusText = document.getElementById('edit-privacy-status-text');
        const reqTitle = document.getElementById('edit-request-public-title');
        const reqDesc = document.getElementById('edit-request-public-desc');

        if (loadedVisibility === 'public') {
            if (isAdmin) {
                if (statusText) {
                    statusText.innerHTML = `<strong>מתכון ציבורי בקהילה 🌍</strong><div class="visibility-option-desc">מנהל מערכת: המתכון יישאר ציבורי לאחר שמירת השינויים (הסר סימון למטה כדי להעבירו למצב אישי).</div>`;
                }
                if (reqTitle) reqTitle.innerHTML = `<span class="material-symbols-outlined" style="font-size:18px;">public</span>השאר במאגר הציבורי`;
                if (reqDesc) reqDesc.textContent = 'הסרת הסימון תעביר את המתכון למצב אישי.';
            } else {
                if (statusText) {
                    statusText.innerHTML = `<strong>מתכון ציבורי — עריכה דורשת אישור מחדש</strong><div class="visibility-option-desc">שמירת שינויים במתכון ציבורי תשלח את הגרסה המעודכנת לאישור מחדש של מנהל המערכת.</div>`;
                }
                if (reqTitle) reqTitle.innerHTML = `<span class="material-symbols-outlined" style="font-size:18px;">public</span>שלח גרסה מעודכנת לאישור פרסום מחדש`;
                if (reqDesc) reqDesc.textContent = 'הסרת הסימון תשמור את המתכון כמתכון אישי בלבד בספרייה שלך ללא שליחה לפרסום.';
            }
            publicReqCtrl.setRequested(true);
        } else {
            publicReqCtrl.setRequested(recipe.public_request_status === 'pending');
        }

        recipe.ingredients.forEach(ing => appendIngredientRow(ingContainer, ing.item, ing.amount));
        recipe.instructions.forEach(step => appendInstructionRow(instContainer, step));
    } catch (e) { console.error(e); }
    document.getElementById('edit-add-ingredient-btn').onclick = () => appendIngredientRow(ingContainer);
    document.getElementById('edit-add-instruction-btn').onclick = () => appendInstructionRow(instContainer);

    mountRecipeScanner('#edit-append-scanner', {
        labelText: 'המשך סריקה מתמונה נוספת',
        buttonText: 'סרוק המשך בעזרת AI',
        onScanSuccess: (data) => {
            data.ingredients.forEach(ing => appendIngredientRow(ingContainer, ing.item, ing.weight_or_quantity));
            data.instructions.forEach(step => appendInstructionRow(instContainer, step));
        }
    });

    document.getElementById('update-recipe-btn').onclick = async () => {
        const updateBtn = document.getElementById('update-recipe-btn');
        const title = document.getElementById('edit-recipe-title').value.trim();
        const category = document.getElementById('edit-recipe-category').value;
        const wantsPublic = publicReqCtrl.isRequested();

        if (title.length < 2) {
            showErrorToast('שם המתכון חייב להכיל לפחות 2 תווים.');
            return;
        }
        if (!category) {
            showErrorToast('נא לבחור קטגוריה למתכון.');
            return;
        }

        const rawIngredients = Array.from(document.querySelectorAll('#edit-ingredients-container .ingredient-row'))
            .map(row => ({
                item: row.querySelector('.ing-item').value.trim(),
                weight_or_quantity: row.querySelector('.ing-amount').value.trim()
            }))
            .filter(ing => ing.item || ing.weight_or_quantity);

        if (rawIngredients.some(ing => !ing.item)) {
            showErrorToast('לכל שורת מצרך עם כמות חייב להיות גם שם מצרך.');
            return;
        }
        if (rawIngredients.length === 0) {
            showErrorToast('יש להוסיף לפחות מצרך אחד למתכון.');
            return;
        }

        const instructions = Array.from(document.querySelectorAll('#edit-instructions-container .instruction-row'))
            .map(row => row.querySelector('.inst-text').value.trim())
            .filter(Boolean);

        if (instructions.length === 0) {
            showErrorToast('יש להוסיף לפחות שלב הכנה אחד למתכון.');
            return;
        }

        const ingredients = rawIngredients;
        const editImageInput = document.getElementById('edit-dish-image-upload');

        const sendUpdate = async (base64Image) => {
            let nextVisibility = loadedVisibility;
            if (loadedVisibility === 'public') {
                nextVisibility = (isAdmin && wantsPublic) ? 'public' : 'private';
            }
            const payload = {
                title,
                category,
                visibility: nextVisibility,
                request_public: wantsPublic,
                ingredients,
                instructions
            };

            if (base64Image) {
                payload.image_url = base64Image;
            }

            try {
                setButtonLoading(updateBtn, true, 'שומר שינויים...');

                const res = await fetch(`${API_BASE}/recipes/${recipeId}`, {
                    method: 'PUT',
                    headers: { 'Content-Type': 'application/json', 'Authorization': `Bearer ${token}` },
                    body: JSON.stringify(payload)
                });

                if (res.ok) {
                    const updated = await res.json();
                    flashToast(updated.reapproval_required
                        ? 'המתכון עודכן ונשלח לאישור פרסום מחדש!'
                        : 'השינויים נשמרו בהצלחה');
                    const shareParam = (updated.visibility === 'unlisted' && updated.share_token)
                        ? `&share=${encodeURIComponent(updated.share_token)}`
                        : '';
                    window.location.href = `/views/view-recipe.html?id=${recipeId}${shareParam}`;
                } else {
                    const errData = await res.json().catch(() => ({}));
                    showErrorToast(errData.detail || 'שגיאה בעדכון המתכון.');
                    setButtonLoading(updateBtn, false);
                }
            } catch (error) {
                showErrorToast('שגיאת תקשורת.');
                setButtonLoading(updateBtn, false);
            }
        };

        if (editImageInput && editImageInput.files.length > 0) {
            try {
                setButtonLoading(updateBtn, true, 'מכווץ תמונה...');
                const compressedDataUrl = await compressDishImage(editImageInput.files[0]);
                await sendUpdate(compressedDataUrl);
            } catch {
                showErrorToast('שגיאה בעיבוד תמונת המנה.');
                setButtonLoading(updateBtn, false);
            }
        } else {
            await sendUpdate(null);
        }
    };
}
