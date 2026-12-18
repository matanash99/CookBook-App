import { API_BASE } from './config.js';

let binders = {}; // { "CategoryName": [recipe1, recipe2] }
let currentBinderCategory = null;
let currentRecipes = [];
let currentPageIndex = 0; // 0 = TOC, 1 = recipe[0], 2 = recipe[1]...
let listenersInitialized = false;
let lastBooksPerRow = 0;
let activePulledSlot = null;

// Rich editorial cloth/leather hardcover colors
const COVER_COLORS = [
    '#6e1d27', // Bordeaux Burgundy
    '#1f3347', // Oxford Navy
    '#264a3a', // Forest Sage
    '#5c3a21', // Espresso Leather
    '#87581a', // Warm Ochre
    '#3f274d', // Plum Aubergine
    '#2d4046', // Deep Petrol Slate
    '#7a3221'  // Terracotta Rust
];

function hashCategory(category) {
    let hash = 0;
    for (let i = 0; i < category.length; i++) {
        hash = category.charCodeAt(i) + ((hash << 5) - hash);
    }
    return Math.abs(hash);
}

function getColorForCategory(category) {
    return COVER_COLORS[hashCategory(category) % COVER_COLORS.length];
}

function getHeightOffsetForCategory(category) {
    // Subtle -8px to +4px organic spine height variation
    const offsets = [0, -6, 4, -4, 2, -8, -2];
    return offsets[hashCategory(category + '_h') % offsets.length];
}

function updateSubtitleForDevice() {
    const subtitle = document.getElementById('library-subtitle');
    if (!subtitle) return;
    const isFineHover = window.matchMedia('(hover: hover) and (pointer: fine)').matches;
    subtitle.textContent = isFineHover
        ? 'רחף מעל ספר כדי לשלוף מהמדף, ולחץ לפתיחה'
        : 'הקש על ספר כדי לשלוף מהמדף, והקש שוב לפתיחה';
}

function computeBooksPerRow(shelfEl) {
    const isMobile = window.innerWidth <= 768;
    const cabinetWidth = shelfEl.clientWidth || (isMobile ? 330 : 820);
    const horizontalPadding = isMobile ? 48 : 84;
    const bookendReserve = 26;
    const slotFootprint = isMobile ? 50 : 58; // spine width + gap
    const usable = Math.max(160, cabinetWidth - horizontalPadding - bookendReserve);
    return Math.max(3, Math.floor((usable + (isMobile ? 6 : 8)) / slotFootprint));
}

function resetAllPulledBooks() {
    if (activePulledSlot) {
        activePulledSlot.classList.remove('is-pulled');
        const parentTier = activePulledSlot.closest('.bookshelf-tier');
        if (parentTier) parentTier.classList.remove('has-pulled-book');
        activePulledSlot = null;
    }
}

function updateEdgeSafePullOffset(slotEl) {
    const alcove = slotEl.closest('.shelf-alcove');
    const book3d = slotEl.querySelector('.book-3d');
    if (!alcove || !book3d) return;

    const isMobile = window.innerWidth <= 768;
    const projectedCoverSpan = isMobile ? 154 : 176;
    let pullX = isMobile ? 48 : 54;

    const alcoveRect = alcove.getBoundingClientRect();
    const slotRect = slotEl.getBoundingClientRect();

    const projectedLeft = slotRect.right + pullX - projectedCoverSpan;
    const projectedRight = slotRect.right + pullX + 10;
    const minLeft = alcoveRect.left + 8;
    const maxRight = alcoveRect.right - 8;

    if (projectedLeft < minLeft) {
        pullX += (minLeft - projectedLeft);
    } else if (projectedRight > maxRight) {
        pullX -= (projectedRight - maxRight);
    }

    book3d.style.setProperty('--pull-x', `${Math.round(pullX)}px`);
}

function pullOutBook(slotEl, tierEl) {
    if (activePulledSlot && activePulledSlot !== slotEl) {
        resetAllPulledBooks();
    }
    updateEdgeSafePullOffset(slotEl);
    slotEl.classList.add('is-pulled');
    tierEl.classList.add('has-pulled-book');
    activePulledSlot = slotEl;
}

function pushInBook(slotEl, tierEl) {
    slotEl.classList.remove('is-pulled');
    tierEl.classList.remove('has-pulled-book');
    if (activePulledSlot === slotEl) {
        activePulledSlot = null;
    }
}

export async function initLibrary() {
    updateSubtitleForDevice();
    try {
        const token = localStorage.getItem('token');
        const response = await fetch(`${API_BASE}/users/me/saved-recipes`, {
            headers: { 'Authorization': `Bearer ${token}` }
        });

        if (!response.ok) {
            if (response.status === 401) {
                window.location.href = '/views/login.html';
                return;
            }
            throw new Error('Failed to fetch recipes');
        }
        const recipes = await response.json();

        // Group by category
        binders = {};
        recipes.forEach(recipe => {
            const cat = recipe.category || 'כללי';
            if (!binders[cat]) binders[cat] = [];
            binders[cat].push(recipe);
        });

        renderLibrary();
        setupEventListeners();
    } catch (err) {
        console.error('Error loading library', err);
        document.getElementById('binder-shelf').innerHTML = '<div class="bookcase-empty">שגיאה בטעינת הקלסרים.</div>';
    }
}

function createBookElement(cat, tierEl) {
    const color = getColorForCategory(cat);
    const heightDelta = getHeightOffsetForCategory(cat);
    const count = binders[cat].length;
    const safeCatName = cat.replace(/ /g, '-');
    const countText = count === 1 ? 'מתכון אחד' : `${count} מתכונים`;

    const slot = document.createElement('div');
    slot.className = 'book-slot';
    slot.tabIndex = 0;
    slot.setAttribute('role', 'button');
    slot.setAttribute('aria-label', `${cat} - ${countText}`);
    slot.style.setProperty('--book-color', color);
    slot.style.setProperty('--book-item-h', `calc(var(--book-h) + ${heightDelta}px)`);

    const book3d = document.createElement('div');
    book3d.className = 'book-3d';

    // Shadow on shelf plank
    const shadow = document.createElement('div');
    shadow.className = 'book-shelf-shadow';

    // 1. Spine Face
    const spine = document.createElement('div');
    spine.className = 'book-face book-face-spine';

    const spineTitleWrap = document.createElement('div');
    spineTitleWrap.className = 'spine-title-wrap';
    const spineText = document.createElement('span');
    spineText.className = 'spine-text';
    spineText.textContent = cat;
    spineTitleWrap.appendChild(spineText);

    const spineBadge = document.createElement('span');
    spineBadge.className = 'spine-count-badge';
    spineBadge.textContent = count;

    spine.append(spineTitleWrap, spineBadge);

    // 2. Front Cover Face
    const cover = document.createElement('div');
    cover.className = 'book-face book-face-cover';

    const coverFrame = document.createElement('div');
    coverFrame.className = 'book-cover-frame';

    const coverArt = document.createElement('div');
    coverArt.className = 'book-cover-art';
    const coverImg = document.createElement('img');
    coverImg.src = `../assets/categories/${safeCatName}.jpeg`;
    coverImg.alt = cat;
    coverImg.loading = 'lazy';
    coverImg.onerror = () => {
        coverImg.src = '../assets/favicon.png';
        coverImg.style.objectFit = 'contain';
        coverImg.style.padding = '8px';
    };
    coverArt.appendChild(coverImg);

    const label = document.createElement('div');
    label.className = 'binder-label';
    label.textContent = cat;
    const countSpan = document.createElement('span');
    countSpan.className = 'binder-label-count';
    countSpan.textContent = countText;
    label.appendChild(countSpan);

    const openCta = document.createElement('div');
    openCta.className = 'book-open-cta';
    openCta.textContent = 'פתח קלסר ←';

    coverFrame.append(coverArt, label, openCta);
    cover.appendChild(coverFrame);

    // 3. Back Cover + 4. Top Pages + 5. Fore-edge Pages
    const back = document.createElement('div');
    back.className = 'book-face book-face-back';

    const topPages = document.createElement('div');
    topPages.className = 'book-face book-face-top';

    const forePages = document.createElement('div');
    forePages.className = 'book-face book-face-pages';

    book3d.append(spine, cover, back, topPages, forePages);
    slot.append(shadow, book3d);

    // Pointer & Mobile Tap-to-Pull-Out Interactions
    let lastPointerType = 'mouse';

    slot.addEventListener('pointerdown', (e) => {
        lastPointerType = e.pointerType || 'mouse';
    });

    slot.addEventListener('pointerenter', (e) => {
        if (e.pointerType === 'mouse') {
            pullOutBook(slot, tierEl);
        }
    });

    slot.addEventListener('pointerleave', (e) => {
        if (e.pointerType === 'mouse') {
            pushInBook(slot, tierEl);
        }
    });

    slot.addEventListener('click', (e) => {
        e.stopPropagation();
        const isTouchDevice = lastPointerType === 'touch'
            || lastPointerType === 'pen'
            || !window.matchMedia('(hover: hover) and (pointer: fine)').matches;

        if (isTouchDevice && !slot.classList.contains('is-pulled')) {
            pullOutBook(slot, tierEl);
            return;
        }

        resetAllPulledBooks();
        openBinder(cat);
    });

    slot.addEventListener('keydown', (e) => {
        if (e.key === 'Enter' || e.key === ' ') {
            e.preventDefault();
            resetAllPulledBooks();
            openBinder(cat);
        }
    });

    return slot;
}

const MIN_SHELF_TIERS = 3;

function createShelfTier(rowCategories, booksPerRow, emptyMessage = '') {
    const tier = document.createElement('div');
    tier.className = 'bookshelf-tier';

    const alcove = document.createElement('div');
    alcove.className = 'shelf-alcove';

    const stage = document.createElement('div');
    stage.className = 'shelf-stage';

    const booksRow = document.createElement('div');
    booksRow.className = 'shelf-books-row';

    if (emptyMessage) {
        const msg = document.createElement('div');
        msg.className = 'bookcase-empty';
        msg.textContent = emptyMessage;
        booksRow.appendChild(msg);
    } else {
        rowCategories.forEach(cat => {
            booksRow.appendChild(createBookElement(cat, tier));
        });

        // Add brass bookend when shelf row has books and room left
        if (rowCategories.length > 0 && rowCategories.length < booksPerRow) {
            const bookend = document.createElement('div');
            bookend.className = 'shelf-bookend';
            bookend.setAttribute('aria-hidden', 'true');
            booksRow.appendChild(bookend);
        }
    }

    stage.appendChild(booksRow);
    alcove.appendChild(stage);

    const plank = document.createElement('div');
    plank.className = 'shelf-plank';
    plank.innerHTML = `
        <div class="shelf-plank-top"></div>
        <div class="shelf-plank-front"></div>
    `;

    tier.append(alcove, plank);
    return tier;
}

function renderLibrary() {
    const shelf = document.getElementById('binder-shelf');
    if (!shelf) return;

    activePulledSlot = null;
    shelf.innerHTML = '';

    const categories = Object.keys(binders);
    const booksPerRow = computeBooksPerRow(shelf);
    lastBooksPerRow = booksPerRow;

    if (categories.length === 0) {
        for (let s = 0; s < MIN_SHELF_TIERS; s++) {
            const msg = s === 0 ? 'עדיין לא שמרת מתכונים. התחל לחקור ולהוסיף לספרייה שלך!' : '';
            shelf.appendChild(createShelfTier([], booksPerRow, msg));
        }
        return;
    }

    const usedShelves = Math.ceil(categories.length / booksPerRow);
    const totalShelves = Math.max(usedShelves, MIN_SHELF_TIERS);

    for (let s = 0; s < totalShelves; s++) {
        const rowCategories = categories.slice(s * booksPerRow, (s + 1) * booksPerRow);
        shelf.appendChild(createShelfTier(rowCategories, booksPerRow));
    }
}

function setupEventListeners() {
    if (listenersInitialized) return;
    const closeBtn = document.getElementById('close-book-btn');
    if (!closeBtn) return;
    listenersInitialized = true;

    closeBtn.addEventListener('click', closeBinder);

    // Tap/click anywhere outside a book on mobile (including iOS Safari) or desktop pushes pulled book back onto shelf
    document.addEventListener('pointerdown', (e) => {
        if (!e.target.closest('.book-slot')) {
            resetAllPulledBooks();
        }
    });

    // Re-flow shelf tiers only when horizontal book capacity changes (ignores mobile URL bar height changes)
    let resizeTimer = null;
    window.addEventListener('resize', () => {
        clearTimeout(resizeTimer);
        resizeTimer = setTimeout(() => {
            updateSubtitleForDevice();
            const shelf = document.getElementById('binder-shelf');
            const libraryView = document.getElementById('library-view');
            if (!shelf || !libraryView || libraryView.style.display === 'none') return;
            if (Object.keys(binders).length === 0) return;

            const newPerRow = computeBooksPerRow(shelf);
            if (newPerRow !== lastBooksPerRow) {
                renderLibrary();
            }
        }, 150);
    });

    document.getElementById('book-search').addEventListener('input', (e) => {
        if (!currentBinderCategory) return;
        const query = e.target.value.toLowerCase();

        if (query.trim() === '') {
            currentRecipes = binders[currentBinderCategory];
        } else {
            currentRecipes = binders[currentBinderCategory].filter(r =>
                r.title.toLowerCase().includes(query)
            );
        }

        // Go back to TOC when searching
        currentPageIndex = 0;
        renderPage();
    });

    document.getElementById('page-dog-ear').addEventListener('click', () => {
        if (currentPageIndex < currentRecipes.length) {
            turnPage(currentPageIndex + 1);
        }
    });
}

function openBinder(category) {
    currentBinderCategory = category;
    currentRecipes = binders[category];
    currentPageIndex = 0;

    document.getElementById('open-book-title').textContent = category;
    document.getElementById('book-search').value = '';

    document.getElementById('library-view').style.display = 'none';
    document.getElementById('open-book-view').style.display = 'block';

    renderPage();
}

function closeBinder() {
    currentBinderCategory = null;
    document.getElementById('open-book-view').style.display = 'none';
    document.getElementById('library-view').style.display = 'block';

    const shelf = document.getElementById('binder-shelf');
    if (shelf && Object.keys(binders).length > 0) {
        const newPerRow = computeBooksPerRow(shelf);
        if (newPerRow !== lastBooksPerRow) {
            renderLibrary();
        }
    }
}

function turnPage(newIndex) {
    const pageContent = document.getElementById('binder-page-content');
    pageContent.classList.add('turning');

    setTimeout(() => {
        currentPageIndex = newIndex;
        renderPage();
        pageContent.classList.remove('turning');
    }, 200); // Wait for CSS animation
}

async function renderPage() {
    const pageContent = document.getElementById('binder-page-content');
    const dogEar = document.getElementById('page-dog-ear');

    // Hide dog ear if on last page
    dogEar.style.display = (currentPageIndex >= currentRecipes.length) ? 'none' : 'block';

    if (currentPageIndex === 0) {
        // Table of Contents
        let html = '<h2 style="font-family: var(--font-serif); border-bottom: 2px solid var(--color-dark); padding-bottom: 10px;">תוכן עניינים</h2>';

        if (currentRecipes.length === 0) {
            html += '<p>לא נמצאו מתכונים בחיפוש זה.</p>';
        } else {
            currentRecipes.forEach((recipe, idx) => {
                html += `
                    <div class="toc-item" data-index="${idx + 1}">
                        <span class="recipe-title">${recipe.title}</span>
                        <span class="page-num">עמוד ${idx + 1}</span>
                    </div>
                `;
            });
        }
        pageContent.innerHTML = html;

        // Add click events to TOC items
        pageContent.querySelectorAll('.toc-item').forEach(item => {
            item.addEventListener('click', () => {
                turnPage(parseInt(item.getAttribute('data-index')));
            });
        });
    } else {
        // Recipe Page
        const recipeSummary = currentRecipes[currentPageIndex - 1];
        pageContent.innerHTML = '<p>טוען מתכון...</p>';

        try {
            // Fetch full recipe details
            const token = localStorage.getItem('token');
            const response = await fetch(`${API_BASE}/recipes/${recipeSummary.id}`, {
                headers: { 'Authorization': `Bearer ${token}` }
            });
            if (!response.ok) throw new Error('Recipe not found');
            const fullRecipe = await response.json();

            let html = `
                <div style="display: flex; justify-content: space-between; align-items: flex-start; margin-bottom: 30px;">
                    <div>
                        <h1 style="font-family: var(--font-serif); font-size: 2.5rem; margin: 0;">${fullRecipe.title}</h1>
                        <span style="color: #666; font-size: 0.9rem;">עמוד ${currentPageIndex} מתוך ${currentRecipes.length}</span>
                    </div>
                </div>
            `;

            if (fullRecipe.image_url) {
                html += `<img src="${fullRecipe.image_url}" style="width: 100%; height: 250px; object-fit: cover; border-radius: 2px; margin-bottom: 30px;">`;
            }

            html += `
                <div style="display: flex; gap: 40px; flex-wrap: wrap;">
                    <div style="flex: 1; min-width: 250px;">
                        <h3 style="font-family: var(--font-serif); border-bottom: 1px solid #ddd; padding-bottom: 5px;">מצרכים:</h3>
                        <ul class="checklist" style="padding-right: 0; margin-top: 15px;">
                            ${fullRecipe.ingredients.map(i => `
                                <li>
                                    <label style="display: flex; align-items: center; gap: 12px; line-height: 1.4;">
                                        <input type="checkbox" style="width: 20px !important; height: 20px !important; margin: 0 !important; padding: 0 !important;">
                                        <span>${i.amount} ${i.item}</span>
                                    </label>
                                </li>
                            `).join('')}
                        </ul>
                    </div>
                    <div style="flex: 2; min-width: 300px;">
                        <h3 style="font-family: var(--font-serif); border-bottom: 1px solid #ddd; padding-bottom: 5px;">הוראות הכנה:</h3>
                        <ol style="padding-right: 20px; margin-top: 15px;">
                            ${fullRecipe.instructions.map(step => `<li style="margin-bottom: 15px; line-height: 1.6;">${step}</li>`).join('')}
                        </ol>
                    </div>
                </div>
                
                <div style="margin-top: 40px; text-align: center;">
                    <button class="remove-btn" onclick="turnPage(0)" style="width: auto;">חזור לתוכן העניינים</button>
                </div>
            `;

            pageContent.innerHTML = html;
        } catch (err) {
            pageContent.innerHTML = '<p>שגיאה בטעינת המתכון.</p><button onclick="turnPage(0)">חזור</button>';
        }
    }
}

// Expose turnPage globally for inline onclick handlers
window.turnPage = turnPage;
