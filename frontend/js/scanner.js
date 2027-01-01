import { API_BASE } from './config.js';
import { escapeHtml, setButtonLoading, showErrorToast } from './utils.js';

let scannerInstanceCount = 0;

function compressImage(file, maxWidth = 600, quality = 0.5) {
    return new Promise((resolve, reject) => {
        const reader = new FileReader();
        reader.onerror = () => reject(new Error('שגיאה בקריאת הקובץ'));
        reader.onload = (event) => {
            const img = new Image();
            img.onerror = () => reject(new Error('שגיאה בטעינת התמונה'));
            img.onload = () => {
                const canvas = document.createElement('canvas');
                const scaleSize = maxWidth / img.width;
                canvas.width = maxWidth;
                canvas.height = img.height * scaleSize;

                const ctx = canvas.getContext('2d');
                ctx.drawImage(img, 0, 0, canvas.width, canvas.height);

                canvas.toBlob((blob) => {
                    if (!blob) return reject(new Error('שגיאה בכיווץ התמונה'));
                    resolve(blob);
                }, 'image/jpeg', quality);
            };
            img.src = event.target.result;
        };
        reader.readAsDataURL(file);
    });
}

export function mountRecipeScanner(containerSelectorOrEl, {
    labelText = 'צלם מתכון או בחר מגלריה',
    buttonText = 'סרוק מתכון בעזרת AI',
    resetOnSuccess = true,
    onScanSuccess
} = {}) {
    const container = typeof containerSelectorOrEl === 'string'
        ? document.querySelector(containerSelectorOrEl)
        : containerSelectorOrEl;

    if (!container) return null;

    scannerInstanceCount += 1;
    const inputId = `recipe-scan-input-${scannerInstanceCount}`;

    container.innerHTML = `
        <div class="recipe-scanner">
            <input type="file" id="${inputId}" class="scan-file-input" accept="image/*">
            <label for="${inputId}" class="scan-picker-label">
                <span class="material-symbols-outlined scan-picker-icon">add_a_photo</span>
                <span class="scan-file-name"></span>
            </label>
            <button type="button" class="scan-submit-btn">
                <span class="scan-btn-text"></span>
                <span class="material-symbols-outlined" aria-hidden="true">memory</span>
            </button>
            <p class="scan-hint-msg">בחר או צלם תמונה למעלה כדי להתחיל סריקה.</p>
            <p class="scan-loading-msg" role="status" aria-live="polite"></p>
        </div>
    `;

    const fileInput = container.querySelector('.scan-file-input');
    const fileNameDisplay = container.querySelector('.scan-file-name');
    const scanBtn = container.querySelector('.scan-submit-btn');
    const scanBtnText = container.querySelector('.scan-btn-text');
    const hintMsg = container.querySelector('.scan-hint-msg');
    const loadingMsg = container.querySelector('.scan-loading-msg');

    fileNameDisplay.textContent = labelText;
    scanBtnText.textContent = buttonText;

    const resetPicker = () => {
        fileInput.value = '';
        fileNameDisplay.textContent = labelText;
        fileNameDisplay.classList.remove('selected');
        if (hintMsg) hintMsg.style.display = 'block';
    };

    fileInput.addEventListener('change', () => {
        if (fileInput.files.length > 0) {
            fileNameDisplay.textContent = `✅ התמונה נבחרה: ${fileInput.files[0].name}`;
            fileNameDisplay.classList.add('selected');
            if (hintMsg) hintMsg.style.display = 'none';
        } else {
            resetPicker();
        }
    });

    scanBtn.addEventListener('click', async () => {
        const token = localStorage.getItem('token');
        if (!token) {
            showErrorToast('יש להתחבר לחשבון כדי לסרוק מתכונים.');
            return;
        }

        const file = fileInput.files[0];
        if (!file) {
            showErrorToast('אנא בחר תמונה קודם.');
            return;
        }

        loadingMsg.style.display = 'flex';
        loadingMsg.innerHTML = `<span class="loading-spinner" aria-hidden="true"></span><span>מכווץ תמונה...</span>`;
        setButtonLoading(scanBtn, true, 'מכווץ תמונה...');

        try {
            const blob = await compressImage(file);
            const formData = new FormData();
            formData.append('file', blob, 'recipe.jpg');

            loadingMsg.innerHTML = `<span class="loading-spinner" aria-hidden="true"></span><span>סורק בעזרת AI... (עשוי לקחת מספר שניות)</span>`;
            setButtonLoading(scanBtn, true, 'סורק בעזרת AI...');

            const response = await fetch(`${API_BASE}/upload-scan`, {
                method: 'POST',
                headers: { 'Authorization': `Bearer ${token}` },
                body: formData
            });

            if (!response.ok) {
                if (response.status === 401) {
                    throw new Error('ההתחברות פגה תוקף. אנא התחבר מחדש לחשבון.');
                }
                const errorText = await response.text();
                let errorData;
                try {
                    errorData = JSON.parse(errorText);
                } catch {
                    if (errorText && errorText.trim().startsWith('<')) {
                        throw new Error(`השרת או שירות הסריקה עמוסים כרגע (שגיאה ${response.status}). אנא נסה שוב בעוד מספר שניות.`);
                    }
                    throw new Error(errorText || `שגיאת שרת פנימית (${response.status})`);
                }
                throw new Error(errorData?.detail || 'שגיאה לא ידועה בסריקה');
            }

            const data = await response.json();

            if (resetOnSuccess) {
                resetPicker();
            }

            if (typeof onScanSuccess === 'function') {
                onScanSuccess(data);
            }
        } catch (error) {
            showErrorToast(error.message || 'שגיאה בסריקת המתכון.');
        } finally {
            loadingMsg.style.display = 'none';
            loadingMsg.innerHTML = '';
            setButtonLoading(scanBtn, false);
        }
    });

    return { reset: resetPicker };
}
