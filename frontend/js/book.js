import { API_BASE } from './config.js';
import {
    cacheCookbookIndex,
    cacheRecipeDetail,
    escapeHtml,
    getCachedCookbookIndex,
    getCachedRecipeDetail,
    getOfflineBannerHTML,
    getVisibilityBadgeHTML,
    setButtonLoading,
    shareOrCopyRecipeLink,
    showConfirmToast,
    showErrorToast,
    showToast,
    toggleRecipePublicRequest
} from './utils.js';

let allCookbookRecipes = [];
let activeLibraryFilter = 'all'; // 'all' | 'mine' | 'saved'
let binders = {}; // { "CategoryName": [recipe1, recipe2] }
let currentBinderCategory = null;
let currentRecipes = [];
let currentPageIndex = 0; // 0 = TOC, 1 = recipe[0], 2 = recipe[1]...
let listenersInitialized = false;
let lastBooksPerRow = 0;
let activePulledSlot = null;
let savedLibraryScrollY = 0;
let binderHistoryPushed = false;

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

function rebuildBindersFromFilter() {
    const filtered = allCookbookRecipes.filter(r => {
        if (activeLibraryFilter === 'mine') return r.is_mine;
        if (activeLibraryFilter === 'saved') return !r.is_mine && r.is_saved;
        return true;
    });

    binders = {};
    filtered.forEach(recipe => {
        const cat = recipe.category || 'כללי';
        if (!binders[cat]) binders[cat] = [];
        binders[cat].push(recipe);
    });

    // Update filter pill counts
    const filterBar = document.getElementById('library-filter-bar');
    if (filterBar) {
        const totalAll = allCookbookRecipes.length;
        const totalMine = allCookbookRecipes.filter(r => r.is_mine).length;
        const totalSaved = allCookbookRecipes.filter(r => !r.is_mine && r.is_saved).length;

        const labels = {
            all: `הכל (${totalAll})`,
            mine: `המתכונים שלי (${totalMine})`,
            saved: `שמורים מהקהילה (${totalSaved})`
        };
        filterBar.querySelectorAll('.library-filter-pill').forEach(btn => {
            const key = btn.dataset.filter;
            if (labels[key]) btn.textContent = labels[key];
            btn.classList.toggle('active', key === activeLibraryFilter);
        });
    }
}

export async function initLibrary() {
    updateSubtitleForDevice();
    try {
        const token = localStorage.getItem('token');
        const response = await fetch(`${API_BASE}/users/me/cookbook`, {
            headers: { 'Authorization': `Bearer ${token}` }
        });

        if (!response.ok) {
            if (response.status === 401) {
                window.location.href = '/views/login.html';
                return;
            }
            throw new Error('Failed to fetch cookbook');
        }
        allCookbookRecipes = await response.json();
        cacheCookbookIndex(allCookbookRecipes);

        rebuildBindersFromFilter();
        renderLibrary();
        setupEventListeners();
        handleInitialLibraryRoute();
    } catch (err) {
        console.error('Error loading library', err);
        const cached = getCachedCookbookIndex();
        if (cached) {
            allCookbookRecipes = cached;
            rebuildBindersFromFilter();
            renderLibrary();
            setupEventListeners();
            handleInitialLibraryRoute();
            const libView = document.getElementById('library-view');
            if (libView && !libView.querySelector('.offline-cooking-banner')) {
                libView.insertAdjacentHTML('afterbegin', getOfflineBannerHTML());
            }
            return;
        }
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

function getEmptyLibraryMessage() {
    if (activeLibraryFilter === 'mine') {
        return 'עדיין לא סרקת או העלית מתכונים משלך. לחץ על "העלאה" כדי לסרוק מתכון משפחתי!';
    }
    if (activeLibraryFilter === 'saved') {
        return 'עדיין לא שמרת מתכונים מהקהילה. חפש במגזין הראשי והוסף לספרייה שלך!';
    }
    return 'הספרייה שלך עדיין ריקה. סרוק מתכון משפחתי או שמור מתכונים מהקהילה!';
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
        const emptyText = getEmptyLibraryMessage();
        for (let s = 0; s < MIN_SHELF_TIERS; s++) {
            const msg = s === 0 ? emptyText : '';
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

    closeBtn.addEventListener('click', () => closeBinder());

    window.addEventListener('popstate', (e) => {
        const params = new URLSearchParams(window.location.search);
        const binderCat = e.state?.category || params.get('binder');
        if (binderCat && binders[binderCat]) {
            binderHistoryPushed = false;
            openBinder(binderCat, { initialPageIndex: 0, pushHistory: false });
        } else if (currentBinderCategory) {
            closeBinder({ fromPopState: true });
        }
    });

    const filterBar = document.getElementById('library-filter-bar');
    if (filterBar) {
        filterBar.querySelectorAll('.library-filter-pill').forEach(btn => {
            btn.addEventListener('click', () => {
                activeLibraryFilter = btn.dataset.filter || 'all';
                rebuildBindersFromFilter();
                renderLibrary();
            });
        });
    }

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

    const dogEarEl = document.getElementById('page-dog-ear');
    if (dogEarEl) {
        dogEarEl.setAttribute('role', 'button');
        dogEarEl.setAttribute('tabindex', '0');
        dogEarEl.setAttribute('aria-label', 'עבור לעמוד הבא בקלסר');
        dogEarEl.addEventListener('click', () => {
            if (currentPageIndex < currentRecipes.length) {
                turnPage(currentPageIndex + 1);
            }
        });
        dogEarEl.addEventListener('keydown', (e) => {
            if ((e.key === 'Enter' || e.key === ' ') && currentPageIndex < currentRecipes.length) {
                e.preventDefault();
                turnPage(currentPageIndex + 1);
            }
        });
    }

    // Allow Left/Right arrow page turning inside an open binder when not typing in search/inputs
    document.addEventListener('keydown', (e) => {
        if (!currentBinderCategory) return;
        const activeTag = document.activeElement?.tagName;
        if (activeTag === 'INPUT' || activeTag === 'TEXTAREA' || activeTag === 'SELECT') return;
        if (e.key === 'ArrowLeft' && currentPageIndex < currentRecipes.length) {
            e.preventDefault();
            turnPage(currentPageIndex + 1);
        } else if (e.key === 'ArrowRight' && currentPageIndex > 0) {
            e.preventDefault();
            turnPage(currentPageIndex - 1);
        }
    });
}

function handleInitialLibraryRoute() {
    if ('scrollRestoration' in history) {
        history.scrollRestoration = 'manual';
    }

    const params = new URLSearchParams(window.location.search);
    const recipeIdParam = parseInt(params.get('recipe') || '', 10);
    const wasJustSaved = params.get('saved') === '1';
    const wasPublicRequested = params.get('requested') === '1';
    const binderParam = params.get('binder');

    if (!Number.isNaN(recipeIdParam)) {
        const targetRecipe = allCookbookRecipes.find(r => r.id === recipeIdParam);
        if (targetRecipe) {
            const cat = targetRecipe.category || 'כללי';
            const catRecipes = binders[cat] || [];
            const idx = catRecipes.findIndex(r => r.id === recipeIdParam);

            savedLibraryScrollY = 0;
            sessionStorage.setItem('myLibraryScrollY', '0');
            history.replaceState({ view: 'library' }, '', window.location.pathname);

            openBinder(cat, {
                initialPageIndex: idx >= 0 ? idx + 1 : 0,
                pushHistory: true
            });

            if (wasJustSaved) {
                showToast(wasPublicRequested
                    ? 'המתכון נשמר בספרייה שלך ונשלח לאישור פרסום! ⏳'
                    : 'המתכון נשמר בספרייה שלך!');
            }
            return;
        }
    }

    if (binderParam && binders[binderParam]) {
        savedLibraryScrollY = parseInt(sessionStorage.getItem('myLibraryScrollY') || '0', 10) || 0;
        openBinder(binderParam, { initialPageIndex: 0, pushHistory: false });
        return;
    }

    history.replaceState({ view: 'library' }, '', window.location.pathname);
}

function openBinder(category, { initialPageIndex = 0, pushHistory = true } = {}) {
    if (!binders[category]) return;

    const libraryView = document.getElementById('library-view');
    if (libraryView && libraryView.style.display !== 'none') {
        savedLibraryScrollY = window.scrollY;
        sessionStorage.setItem('myLibraryScrollY', String(savedLibraryScrollY));
    }

    currentBinderCategory = category;
    currentRecipes = binders[category];
    currentPageIndex = (initialPageIndex >= 0 && initialPageIndex <= currentRecipes.length)
        ? initialPageIndex
        : 0;

    const openTitleEl = document.getElementById('open-book-title');
    openTitleEl.textContent = category;
    document.getElementById('book-search').value = '';

    document.getElementById('library-view').style.display = 'none';
    document.getElementById('open-book-view').style.display = 'block';
    window.scrollTo(0, 0);
    openTitleEl.setAttribute('tabindex', '-1');
    openTitleEl.focus({ preventScroll: true });

    if (pushHistory) {
        const url = new URL(window.location.href);
        url.searchParams.delete('recipe');
        url.searchParams.delete('saved');
        url.searchParams.set('binder', category);
        history.pushState({ view: 'binder', category }, '', url.pathname + url.search);
        binderHistoryPushed = true;
    }

    renderPage();
}

function closeBinder({ fromPopState = false } = {}) {
    if (!fromPopState && binderHistoryPushed) {
        binderHistoryPushed = false;
        history.back();
        return;
    }

    binderHistoryPushed = false;
    currentBinderCategory = null;
    document.getElementById('open-book-view').style.display = 'none';
    document.getElementById('library-view').style.display = 'block';

    if (!fromPopState) {
        history.replaceState({ view: 'library' }, '', window.location.pathname);
    }

    const shelf = document.getElementById('binder-shelf');
    if (shelf && Object.keys(binders).length > 0) {
        const newPerRow = computeBooksPerRow(shelf);
        if (newPerRow !== lastBooksPerRow) {
            renderLibrary();
        }
    }

    const targetY = savedLibraryScrollY || parseInt(sessionStorage.getItem('myLibraryScrollY') || '0', 10) || 0;
    window.scrollTo(0, targetY);
    requestAnimationFrame(() => window.scrollTo(0, targetY));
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

function renderTocBadges(recipe) {
    const badges = [];
    if (recipe.is_mine) {
        badges.push(getVisibilityBadgeHTML(recipe.visibility || 'private', recipe.public_request_status));
        if (recipe.parent_recipe_id) {
            badges.push(`<span class="vis-badge vis-fork"><span class="material-symbols-outlined" style="font-size:13px;">auto_awesome</span>גרסה שלי</span>`);
        }
    } else {
        badges.push(`<span class="vis-badge vis-saved"><span class="material-symbols-outlined" style="font-size:13px;">bookmark</span>שמור${recipe.owner_username ? ` · ${escapeHtml(recipe.owner_username)}` : ''}</span>`);
    }
    return badges.join(' ');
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
                    <div class="toc-item" role="button" tabindex="0" data-index="${idx + 1}" aria-label="${escapeHtml(recipe.title)}, עמוד ${idx + 1}">
                        <span class="recipe-title" style="display:flex; align-items:center; gap:10px; flex-wrap:wrap;">
                            <span>${escapeHtml(recipe.title)}</span>
                            ${renderTocBadges(recipe)}
                        </span>
                        <span class="page-num">עמוד ${idx + 1}</span>
                    </div>
                `;
            });
        }
        pageContent.innerHTML = html;

        // Add click and keyboard events to TOC items
        pageContent.querySelectorAll('.toc-item').forEach(item => {
            const targetIdx = parseInt(item.getAttribute('data-index'), 10);
            item.addEventListener('click', () => turnPage(targetIdx));
            item.addEventListener('keydown', (e) => {
                if (e.key === 'Enter' || e.key === ' ') {
                    e.preventDefault();
                    turnPage(targetIdx);
                }
            });
        });
    } else {
        // Recipe Page
        const recipeSummary = currentRecipes[currentPageIndex - 1];
        pageContent.innerHTML = `
            <div aria-busy="true" aria-label="טוען מתכון">
                <div class="skeleton-line title"></div>
                <div class="skeleton-line short"></div>
                <div style="margin-top: 24px;">
                    <div class="skeleton-line medium"></div>
                    <div class="skeleton-line"></div>
                    <div class="skeleton-line medium"></div>
                    <div class="skeleton-line"></div>
                </div>
            </div>
        `;

        try {
            const token = localStorage.getItem('token');
            const shareQuery = recipeSummary.share_token ? `?share=${encodeURIComponent(recipeSummary.share_token)}` : '';
            let fullRecipe = null;
            let loadedOffline = false;
            try {
                const response = await fetch(`${API_BASE}/recipes/${recipeSummary.id}${shareQuery}`, {
                    headers: { 'Authorization': `Bearer ${token}` }
                });
                if (!response.ok) throw new Error('Recipe not found');
                fullRecipe = await response.json();
                cacheRecipeDetail(fullRecipe);
            } catch (fetchErr) {
                const cachedRec = getCachedRecipeDetail(recipeSummary.id);
                if (cachedRec) {
                    fullRecipe = cachedRec;
                    loadedOffline = true;
                } else {
                    throw fetchErr;
                }
            }

            const currentUserId = parseInt(localStorage.getItem('user_id'));
            const isMine = fullRecipe.owner_id === currentUserId;

            let metaBadges = getVisibilityBadgeHTML(fullRecipe.visibility, fullRecipe.public_request_status);
            if (!isMine && fullRecipe.owner_username) {
                metaBadges += ` <span class="vis-badge vis-saved">מאת ${escapeHtml(fullRecipe.owner_username)}</span>`;
            }
            if (fullRecipe.parent_recipe) {
                const parentAuthor = fullRecipe.parent_recipe.owner_username
                    ? ` של ${escapeHtml(fullRecipe.parent_recipe.owner_username)}`
                    : '';
                metaBadges += ` <span class="vis-badge vis-fork"><span class="material-symbols-outlined" style="font-size:13px;">auto_awesome</span>מבוסס על "${escapeHtml(fullRecipe.parent_recipe.title)}"${parentAuthor}</span>`;
            }

            let rejectionBannerHtml = '';
            if (isMine && fullRecipe.public_request_status === 'rejected') {
                const noteHtml = fullRecipe.public_review_note
                    ? `<br><strong>הערת המנהל:</strong> ${escapeHtml(fullRecipe.public_review_note)}`
                    : '';
                rejectionBannerHtml = `
                    <div class="review-rejection-banner">
                        <strong>בקשת הפרסום במאגר הציבורי נדחתה.</strong>${noteHtml}
                        <br><small>ניתן לערוך את המתכון ולהגיש בקשה לפרסום מחדש.</small>
                    </div>
                `;
            }

            let html = `
                ${loadedOffline ? getOfflineBannerHTML() : ''}
                <div style="display: flex; justify-content: space-between; align-items: flex-start; margin-bottom: 24px; flex-wrap: wrap; gap: 12px;">
                    <div>
                        <h1 style="font-family: var(--font-serif); font-size: 2.5rem; line-height: 1.25; margin: 0 0 16px 0;">${escapeHtml(fullRecipe.title)}</h1>
                        <div style="display:flex; align-items:center; gap:10px; flex-wrap:wrap; line-height: 1.3;">
                            <span style="color: #666; font-size: 0.9rem;">עמוד ${currentPageIndex} מתוך ${currentRecipes.length}</span>
                            ${metaBadges}
                        </div>
                    </div>
                </div>
                ${rejectionBannerHtml}
            `;

            if (fullRecipe.image_url) {
                html += `<img src="${fullRecipe.image_url}" alt="${escapeHtml(fullRecipe.title)}" style="width: 100%; height: 250px; object-fit: cover; border-radius: 2px; margin-bottom: 30px;">`;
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
                                        <span>${escapeHtml(i.amount)} ${escapeHtml(i.item)}</span>
                                    </label>
                                </li>
                            `).join('')}
                        </ul>
                    </div>
                    <div style="flex: 2; min-width: 300px;">
                        <h3 style="font-family: var(--font-serif); border-bottom: 1px solid #ddd; padding-bottom: 5px;">הוראות הכנה:</h3>
                        <ol style="padding-right: 20px; margin-top: 15px;">
                            ${fullRecipe.instructions.map(step => `<li style="margin-bottom: 15px; line-height: 1.6;">${escapeHtml(step)}</li>`).join('')}
                        </ol>
                    </div>
                </div>

                <div id="binder-inline-actions" style="margin-top: 36px; display: flex; flex-wrap: wrap; gap: 8px; justify-content: center; align-items: center;">
                    ${currentPageIndex > 1
                        ? `<button type="button" class="recipe-action-pill pill-neutral" id="binder-prev-recipe-btn">
                               <span class="material-symbols-outlined" aria-hidden="true">chevron_right</span>
                               <span>עמוד קודם</span>
                           </button>`
                        : ''
                    }
                    <button type="button" class="recipe-action-pill pill-neutral" id="binder-toc-btn">
                        <span class="material-symbols-outlined" aria-hidden="true">list</span>
                        <span>חזור לתוכן העניינים</span>
                    </button>
                    ${currentPageIndex < currentRecipes.length
                        ? `<button type="button" class="recipe-action-pill pill-neutral" id="binder-next-recipe-btn">
                               <span>עמוד הבא</span>
                               <span class="material-symbols-outlined" aria-hidden="true">chevron_left</span>
                           </button>`
                        : ''
                    }
                    ${isMine
                        ? `<button type="button" class="recipe-action-pill pill-amber" id="binder-edit-btn">
                               <span class="material-symbols-outlined">edit</span>
                               <span>ערוך מתכון</span>
                           </button>
                           <button type="button" class="recipe-action-pill pill-blue" id="binder-share-btn">
                               <span class="material-symbols-outlined">link</span>
                               <span>שתף עם המשפחה</span>
                           </button>
                           ${fullRecipe.visibility !== 'public'
                               ? `<button type="button" class="recipe-action-pill ${fullRecipe.public_request_status === 'pending' ? 'pill-amber' : 'pill-green'}" id="binder-public-req-btn">
                                      <span class="material-symbols-outlined">${fullRecipe.public_request_status === 'pending' ? 'hourglass_top' : 'public'}</span>
                                      <span>${fullRecipe.public_request_status === 'pending' ? 'בטל בקשת פרסום' : 'בקש פרסום לקהילה'}</span>
                                  </button>`
                               : ''
                           }`
                        : `<button type="button" class="recipe-action-pill pill-purple" id="binder-fork-btn">
                               <span class="material-symbols-outlined" aria-hidden="true">auto_awesome</span>
                               <span>צור גרסה משלי</span>
                           </button>
                           <button type="button" class="recipe-action-pill pill-danger" id="binder-unsave-btn">
                               <span class="material-symbols-outlined" aria-hidden="true">bookmark_remove</span>
                               <span>הסר מהשמורים שלי</span>
                           </button>`
                    }
                </div>
            `;

            pageContent.innerHTML = html;

            pageContent.querySelector('#binder-toc-btn')?.addEventListener('click', () => turnPage(0));
            pageContent.querySelector('#binder-prev-recipe-btn')?.addEventListener('click', () => turnPage(currentPageIndex - 1));
            pageContent.querySelector('#binder-next-recipe-btn')?.addEventListener('click', () => turnPage(currentPageIndex + 1));

            pageContent.querySelector('#binder-edit-btn')?.addEventListener('click', () => {
                window.location.href = `/views/edit-recipe.html?id=${fullRecipe.id}`;
            });

            pageContent.querySelector('#binder-public-req-btn')?.addEventListener('click', async (ev) => {
                const btn = ev.currentTarget;
                btn.disabled = true;
                const updated = await toggleRecipePublicRequest({
                    recipeId: fullRecipe.id,
                    currentStatus: fullRecipe.public_request_status,
                    token
                });
                if (updated) {
                    recipeSummary.public_request_status = updated.public_request_status;
                    renderPage();
                } else {
                    btn.disabled = false;
                }
            });

            pageContent.querySelector('#binder-share-btn')?.addEventListener('click', async () => {
                const result = await shareOrCopyRecipeLink({
                    recipeId: fullRecipe.id,
                    title: fullRecipe.title,
                    visibility: fullRecipe.visibility,
                    shareToken: fullRecipe.share_token,
                    token
                });
                if (result && result.visibility !== fullRecipe.visibility) {
                    recipeSummary.visibility = result.visibility;
                    recipeSummary.share_token = result.shareToken;
                    renderPage();
                }
            });

            pageContent.querySelector('#binder-fork-btn')?.addEventListener('click', async (ev) => {
                const btn = ev.currentTarget;
                setButtonLoading(btn, true, 'יוצר גרסה...');
                try {
                    const forkUrl = `${API_BASE}/recipes/${fullRecipe.id}/fork${shareQuery}`;
                    const forkRes = await fetch(forkUrl, {
                        method: 'POST',
                        headers: { 'Authorization': `Bearer ${token}` }
                    });
                    if (forkRes.ok) {
                        const forked = await forkRes.json();
                        window.location.href = `/views/edit-recipe.html?id=${forked.recipe_id}`;
                    } else {
                        showErrorToast('שגיאה ביצירת גרסה אישית.');
                        setButtonLoading(btn, false);
                    }
                } catch {
                    showErrorToast('שגיאת תקשורת.');
                    setButtonLoading(btn, false);
                }
            });

            pageContent.querySelector('#binder-unsave-btn')?.addEventListener('click', async (ev) => {
                const btn = ev.currentTarget;
                const ok = await showConfirmToast('להסיר מתכון זה מהמתכונים השמורים שלך?', {
                    confirmText: 'הסר מהשמורים',
                    variant: 'danger'
                });
                if (!ok) return;

                setButtonLoading(btn, true, 'מסיר...');
                try {
                    const res = await fetch(`${API_BASE}/recipes/${fullRecipe.id}/save`, {
                        method: 'DELETE',
                        headers: { 'Authorization': `Bearer ${token}` }
                    });
                    if (res.ok) {
                        showToast('המתכון הוסר מהשמורים שלך');
                        allCookbookRecipes = allCookbookRecipes.filter(r => r.id !== fullRecipe.id);
                        rebuildBindersFromFilter();
                        renderLibrary();

                        if (binders[currentBinderCategory] && binders[currentBinderCategory].length > 0) {
                            currentRecipes = binders[currentBinderCategory];
                            currentPageIndex = 0;
                            renderPage();
                        } else {
                            closeBinder();
                        }
                    } else {
                        showErrorToast('שגיאה בהסרת המתכון מהשמורים.');
                        setButtonLoading(btn, false);
                    }
                } catch {
                    showErrorToast('שגיאת תקשורת.');
                    setButtonLoading(btn, false);
                }
            });
        } catch (err) {
            pageContent.innerHTML = '<p>שגיאה בטעינת המתכון.</p><button onclick="turnPage(0)">חזור</button>';
        }
    }
}

// Expose turnPage globally for inline onclick handlers
window.turnPage = turnPage;
