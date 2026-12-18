import { API_BASE } from './config.js';
import { RECIPE_CATEGORIES } from './categories.js';
import { mountRecipeScanner } from './scanner.js';
import { appendIngredientRow, appendInstructionRow } from './utils.js';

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

    function appendScannedData(data) {
        data.ingredients.forEach(ing => appendIngredientRow(ingredientsContainer, ing.item, ing.weight_or_quantity));
        data.instructions.forEach(inst => appendInstructionRow(instructionsContainer, inst));
    }

    function populateReviewSection(data) {
        ingredientsContainer.innerHTML = '';
        instructionsContainer.innerHTML = '';
        appendScannedData(data);
    }

    mountRecipeScanner('#initial-scanner', {
        labelText: 'צלם מתכון או בחר מגלריה',
        buttonText: 'סרוק מתכון בעזרת AI',
        onScanSuccess: (data) => {
            populateReviewSection(data);
            uploadSection.style.display = 'none';
            reviewSection.style.display = 'block';
        }
    });

    mountRecipeScanner('#append-scanner', {
        labelText: 'המשך סריקה מתמונה נוספת',
        buttonText: 'סרוק המשך בעזרת AI',
        onScanSuccess: (data) => {
            appendScannedData(data);
        }
    });

    if (manualEntryBtn) {
        manualEntryBtn.addEventListener('click', () => {
            uploadSection.style.display = 'none';

            document.getElementById('recipe-title').value = '';
            document.getElementById('recipe-category').value = '';
            ingredientsContainer.innerHTML = '';
            instructionsContainer.innerHTML = '';

            appendIngredientRow(ingredientsContainer, '', '');
            appendInstructionRow(instructionsContainer, '');

            reviewSection.style.display = 'block';
        });
    }

    if (addIngredientBtn) addIngredientBtn.addEventListener('click', () => appendIngredientRow(ingredientsContainer));
    if (addInstructionBtn) addInstructionBtn.addEventListener('click', () => appendInstructionRow(instructionsContainer));

    if (saveBtn) {
        saveBtn.addEventListener('click', async () => {
            const title = document.getElementById('recipe-title').value;
            const category = document.getElementById('recipe-category').value;
            const token = localStorage.getItem('token');

            if (!title || !category) return alert('נא למלא שם וקטגוריה');

            const ingredients = Array.from(document.querySelectorAll('#ingredients-container .ingredient-row')).map(row => ({
                item: row.querySelector('.ing-item').value,
                weight_or_quantity: row.querySelector('.ing-amount').value
            }));

            const instructions = Array.from(document.querySelectorAll('#instructions-container .instruction-row')).map(row => row.querySelector('.inst-text').value);

            const dishImageInput = document.getElementById('dish-image-upload');

            const sendToServer = async (base64Image) => {
                const payload = { title, category, ingredients, instructions };

                if (base64Image) {
                    payload.image_url = base64Image;
                }

                try {
                    saveBtn.innerText = 'שומר...';
                    saveBtn.disabled = true;

                    const response = await fetch(`${API_BASE}/recipes`, {
                        method: 'POST',
                        headers: { 'Content-Type': 'application/json', 'Authorization': `Bearer ${token}` },
                        body: JSON.stringify(payload)
                    });

                    if (response.ok) {
                        const newRecipe = await response.json();
                        window.location.href = `/views/view-recipe.html?id=${newRecipe.recipe_id}`;
                    } else {
                        alert('שגיאה בשמירת המתכון.');
                        saveBtn.innerText = 'שמור מתכון';
                        saveBtn.disabled = false;
                    }
                } catch (error) {
                    alert('שגיאת תקשורת.');
                    saveBtn.innerText = 'שמור מתכון';
                    saveBtn.disabled = false;
                }
            };

            if (dishImageInput && dishImageInput.files.length > 0) {
                const file = dishImageInput.files[0];
                const reader = new FileReader();
                reader.readAsDataURL(file);
                reader.onload = function(event) {
                    sendToServer(event.target.result);
                };
            } else {
                sendToServer(null);
            }
        });
    }
}
