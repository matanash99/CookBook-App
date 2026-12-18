export function goToRecipe(id) {
    window.location.href = `/views/view-recipe.html?id=${id}`;
}

export function createRecipeCard(recipe, currentUserId) {
    const isMine = recipe.owner_id === currentUserId;
    const myBadgeHTML = isMine ? `<div class="my-recipe-badge"><span class="material-symbols-outlined" style="font-size: 14px;">person</span>שלי</div>` : '';

    const card = document.createElement('div');
    card.className = 'recipe-card';
    card.onclick = () => goToRecipe(recipe.id); 
    card.style.cursor = 'pointer'; 
    card.innerHTML = `
        ${myBadgeHTML}
        <div style="padding-right: 5px;">
            <h3 style="margin: 0 0 6px 0; font-size: 1.2rem;">${recipe.title}</h3>
            <p style="margin: 0; font-size: 0.9rem; opacity: 0.8;">קטגוריה: ${recipe.category}</p>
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
