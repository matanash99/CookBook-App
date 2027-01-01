import { API_BASE } from './config.js';
import { RECIPE_CATEGORIES } from './categories.js';
import { mountRecipeScanner } from './scanner.js';
import {
    appendIngredientRow,
    appendInstructionRow,
    compressDishImage,
    setButtonLoading,
    setupPublicRequestCheckbox,
    showErrorToast
} from './utils.js';

export function setupUpload() {
    const categorySelect = document.getElementById('recipe-category');
    if (categorySelect) {
        RECIPE_CATEGORIES.forEach(cat => {
            const opt = document.createElement('option');
            opt.value = cat;
            opt.innerText = cat;
            categorySelect.appendChild(opt);
        });
    }

    const saveBtn = document.getElementById('save-recipe-btn');
    const uploadSection = document.getElementById('upload-section');
    const reviewSection = document.getElementById('review-section');
    const ingredientsContainer = document.getElementById('ingredients-container');
    const instructionsContainer = document.getElementById('instructions-container');
    const addIngredientBtn = document.getElementById('add-ingredient-btn');
    const addInstructionBtn = document.getElementById('add-instruction-btn');
    const manualEntryBtn = document.getElementById('manual-entry-btn');

    const publicReqCtrl = setupPublicRequestCheckbox({
        checkboxId: 'request-public-checkbox',
        cardId: 'upload-public-request-card',
        titleInputId: 'recipe-title',
        warningBoxId: 'similar-recipes-warning',
        initialChecked: false
    });

    // Respect live Admin Feature Flags on Upload page
    fetch(`${API_BASE}/config/flags`)
        .then(r => (r.ok ? r.json() : null))
        .then(flags => {
            if (!flags) return;
            if (flags.ai_scanning_enabled === false) {
                const initScan = document.getElementById('initial-scanner');
                const appendScan = document.getElementById('append-scanner');
                if (initScan) {
                    initScan.innerHTML = `<div class="offline-cooking-banner" style="margin-bottom:14px;">סריקת מתכונים ב-AI מושהית זמנית — ניתן להזין מתכונים ידנית למטה.</div>`;
                }
                if (appendScan) appendScan.style.display = 'none';
            }
            if (flags.public_requests_enabled === false) {
                const pubCard = document.getElementById('upload-public-request-card');
                if (pubCard) pubCard.style.display = 'none';
                publicReqCtrl.setRequested(false);
            }
        })
        .catch(() => {});

    function setUploadStep(stepNum) {
        const stepper = document.getElementById('upload-stepper');
        if (!stepper) return;
        stepper.querySelectorAll('.upload-step').forEach(el => {
            const num = parseInt(el.dataset.step, 10);
            el.classList.toggle('done', num < stepNum);
            el.classList.toggle('active', num === stepNum);
            const numBadge = el.querySelector('.upload-step-num');
            if (numBadge) {
                numBadge.textContent = num < stepNum ? '✓' : String(num);
            }
        });
    }

    function applyDraftMetadata(data, { overwrite = false } = {}) {
        const titleInput = document.getElementById('recipe-title');
        if (titleInput && (overwrite || !titleInput.value.trim())) {
            const draftTitle = (data.title || '').trim();
            if (draftTitle || overwrite) {
                titleInput.value = draftTitle;
                titleInput.dispatchEvent(new Event('input', { bubbles: true }));
            }
        }

        if (categorySelect && (overwrite || !categorySelect.value)) {
            const draftCategory = (data.category || '').trim();
            if (RECIPE_CATEGORIES.includes(draftCategory)) {
                categorySelect.value = draftCategory;
            } else if (overwrite) {
                categorySelect.value = '';
            }
        }
    }

    function appendScannedData(data) {
        (data.ingredients || []).forEach(ing => appendIngredientRow(ingredientsContainer, ing.item, ing.weight_or_quantity));
        (data.instructions || []).forEach(inst => appendInstructionRow(instructionsContainer, inst));
    }

    function populateReviewSection(data) {
        ingredientsContainer.innerHTML = '';
        instructionsContainer.innerHTML = '';
        publicReqCtrl.setRequested(false);
        const aiDraftNotice = document.getElementById('ai-draft-notice');
        if (aiDraftNotice) aiDraftNotice.style.display = 'inline-flex';
        applyDraftMetadata(data, { overwrite: true });
        appendScannedData(data);
    }

    mountRecipeScanner('#initial-scanner', {
        labelText: 'צלם מתכון או בחר מגלריה',
        buttonText: 'סרוק מתכון בעזרת AI',
        onScanSuccess: (data) => {
            populateReviewSection(data);
            uploadSection.style.display = 'none';
            reviewSection.style.display = 'block';
            setUploadStep(2);
        }
    });

    mountRecipeScanner('#append-scanner', {
        labelText: 'המשך סריקה מתמונה נוספת',
        buttonText: 'סרוק המשך בעזרת AI',
        onScanSuccess: (data) => {
            applyDraftMetadata(data, { overwrite: false });
            appendScannedData(data);
        }
    });

    if (manualEntryBtn) {
        manualEntryBtn.addEventListener('click', () => {
            uploadSection.style.display = 'none';

            document.getElementById('recipe-title').value = '';
            document.getElementById('recipe-category').value = '';
            publicReqCtrl.setRequested(false);
            const aiDraftNotice = document.getElementById('ai-draft-notice');
            if (aiDraftNotice) aiDraftNotice.style.display = 'none';
            ingredientsContainer.innerHTML = '';
            instructionsContainer.innerHTML = '';

            appendIngredientRow(ingredientsContainer, '', '');
            appendInstructionRow(instructionsContainer, '');

            reviewSection.style.display = 'block';
            setUploadStep(2);
        });
    }

    if (addIngredientBtn) addIngredientBtn.addEventListener('click', () => appendIngredientRow(ingredientsContainer));
    if (addInstructionBtn) addInstructionBtn.addEventListener('click', () => appendInstructionRow(instructionsContainer));

    if (saveBtn) {
        saveBtn.addEventListener('click', async () => {
            const title = document.getElementById('recipe-title').value.trim();
            const category = document.getElementById('recipe-category').value;
            const requestPublic = publicReqCtrl.isRequested();
            const token = localStorage.getItem('token');

            if (title.length < 2) {
                showErrorToast('שם המתכון חייב להכיל לפחות 2 תווים.');
                return;
            }
            if (!category) {
                showErrorToast('נא לבחור קטגוריה למתכון.');
                return;
            }

            const rawIngredients = Array.from(document.querySelectorAll('#ingredients-container .ingredient-row'))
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

            const instructions = Array.from(document.querySelectorAll('#instructions-container .instruction-row'))
                .map(row => row.querySelector('.inst-text').value.trim())
                .filter(Boolean);

            if (instructions.length === 0) {
                showErrorToast('יש להוסיף לפחות שלב הכנה אחד למתכון.');
                return;
            }

            const ingredients = rawIngredients;
            const dishImageInput = document.getElementById('dish-image-upload');

            const sendToServer = async (base64Image) => {
                const payload = { title, category, request_public: requestPublic, ingredients, instructions };

                if (base64Image) {
                    payload.image_url = base64Image;
                }

                try {
                    setButtonLoading(saveBtn, true, 'שומר מתכון...');

                    const response = await fetch(`${API_BASE}/recipes`, {
                        method: 'POST',
                        headers: { 'Content-Type': 'application/json', 'Authorization': `Bearer ${token}` },
                        body: JSON.stringify(payload)
                    });

                    if (response.ok) {
                        setUploadStep(3);
                        const newRecipe = await response.json();
                        const reqSuffix = newRecipe.public_request_status === 'pending' ? '&requested=1' : '';
                        window.location.href = `/views/my-recipes.html?recipe=${encodeURIComponent(newRecipe.recipe_id)}&saved=1${reqSuffix}`;
                    } else {
                        const errData = await response.json().catch(() => ({}));
                        showErrorToast(errData.detail || 'שגיאה בשמירת המתכון.');
                        setButtonLoading(saveBtn, false);
                    }
                } catch (error) {
                    showErrorToast('שגיאת תקשורת.');
                    setButtonLoading(saveBtn, false);
                }
            };

            if (dishImageInput && dishImageInput.files.length > 0) {
                try {
                    setButtonLoading(saveBtn, true, 'מכווץ תמונה...');
                    const compressedDataUrl = await compressDishImage(dishImageInput.files[0]);
                    await sendToServer(compressedDataUrl);
                } catch {
                    showErrorToast('שגיאה בעיבוד תמונת המנה.');
                    setButtonLoading(saveBtn, false);
                }
            } else {
                await sendToServer(null);
            }
        });
    }
}
