import { API_BASE } from './config.js';
import { createRecipeCard, escapeHtml, getRecipeSkeletonHTML, goToRecipe } from './utils.js';
import { RECIPE_CATEGORIES } from './categories.js';

let allRecipes = [];
let isGridShowingSearchResults = false;
let savedMagazineScrollY = 0;
let currentOpenCategory = null;
let categoryHistoryPushed = false;
let categoryNavListenersAttached = false;

const MAG_SCROLL_STORAGE_KEY = 'cookbook_mag_scroll_y';
const CAT_STATE_STORAGE_KEY = 'cookbook_cat_scroll_state';

function restoreScrollY(y) {
    const target = Math.max(0, Number(y) || 0);
    window.scrollTo(0, target);
    requestAnimationFrame(() => {
        window.scrollTo(0, target);
    });
}

function persistOpenCategoryState() {
    if (!currentOpenCategory) return;
    const scopedInput = document.getElementById('scoped-search');
    sessionStorage.setItem(CAT_STATE_STORAGE_KEY, JSON.stringify({
        category: currentOpenCategory,
        scrollY: window.scrollY,
        query: scopedInput ? scopedInput.value : ''
    }));
}

function renderFilteredRecipes(recipesToDisplay, container, {
    emptyTitle = 'עדיין אין מתכונים כאן.',
    actionLabel = 'העלה מתכון חדש',
    onAction = () => { window.location.href = '/views/upload.html'; }
} = {}) {
    const currentUserId = parseInt(localStorage.getItem('user_id'));
    if (recipesToDisplay.length === 0) {
        container.innerHTML = `
            <div class="empty-state-card">
                <span class="material-symbols-outlined" aria-hidden="true">menu_book</span>
                <p>${escapeHtml(emptyTitle)}</p>
                <button type="button" class="recipe-action-pill pill-blue empty-state-action-btn">${escapeHtml(actionLabel)}</button>
            </div>
        `;
        container.querySelector('.empty-state-action-btn')?.addEventListener('click', onAction);
        return;
    }
    container.innerHTML = '';
    recipesToDisplay.forEach(recipe => {
        container.appendChild(createRecipeCard(recipe, currentUserId));
    });
}

function handleGlobalSearch() {
    const searchInput = document.getElementById('global-search');
    const query = searchInput.value.toLowerCase();
    const magazineGrid = document.getElementById('magazine-grid');
    
    if (query.trim() === '') {
        magazineGrid.innerHTML = '';
        renderMagazineGrid();
        return;
    }
    
    const results = allRecipes.filter(r => r.title.toLowerCase().includes(query) || r.category.toLowerCase().includes(query));
    magazineGrid.innerHTML = '';
    isGridShowingSearchResults = true;
    renderFilteredRecipes(results, magazineGrid, {
        emptyTitle: `לא נמצאו מתכונים ציבוריים התואמים ל-"${searchInput.value.trim()}".`,
        actionLabel: 'נקה חיפוש',
        onAction: () => {
            searchInput.value = '';
            renderMagazineGrid();
            searchInput.focus();
        }
    });
}

function renderMagazineGrid() {
    const magazineGrid = document.getElementById('magazine-grid');
    magazineGrid.innerHTML = '';
    isGridShowingSearchResults = false;
    
    RECIPE_CATEGORIES.forEach(category => {
        const card = document.createElement('div');
        card.tabIndex = 0;
        card.setAttribute('role', 'button');
        card.setAttribute('aria-label', `קטגוריה: ${category}`);
        card.style.height = '200px';
        card.style.borderRadius = '4px';
        card.style.position = 'relative';
        card.style.cursor = 'pointer';
        card.style.overflow = 'hidden';
        card.style.border = '1px solid rgba(0,0,0,0.1)';
        card.style.boxShadow = '0 4px 6px rgba(0,0,0,0.1)';
        card.style.transition = 'box-shadow 0.3s ease';
        
        const safeCatName = category.replace(/ /g, '-');
        
        // Bottom layer (Image) - using <img> for native lazy loading
        const imageLayer = document.createElement('img');
        imageLayer.src = `../assets/categories/${safeCatName}.jpeg`;
        imageLayer.alt = '';
        imageLayer.setAttribute('aria-hidden', 'true');
        imageLayer.loading = 'lazy'; // crucial for performance
        imageLayer.style.position = 'absolute';
        imageLayer.style.top = '0';
        imageLayer.style.left = '0';
        imageLayer.style.width = '100%';
        imageLayer.style.height = '100%';
        imageLayer.style.objectFit = 'cover';
        imageLayer.style.zIndex = '1';
        
        // Handle error gracefully if image doesn't exist yet
        imageLayer.onerror = () => {
            imageLayer.src = '../assets/favicon.png'; // Fallback
            imageLayer.style.objectFit = 'contain';
        };
        card.appendChild(imageLayer);

        // Top layer (Cover)
        const coverLayer = document.createElement('div');
        coverLayer.style.position = 'absolute';
        coverLayer.style.top = '0';
        coverLayer.style.left = '0';
        coverLayer.style.right = '0';
        coverLayer.style.bottom = '0';
        coverLayer.style.backgroundImage = `url('../assets/categories/${safeCatName}.svg')`;
        coverLayer.style.backgroundSize = 'cover';
        coverLayer.style.backgroundPosition = 'center';
        coverLayer.style.zIndex = '2';
        coverLayer.style.transition = 'transform 0.4s cubic-bezier(0.25, 0.8, 0.25, 1)'; 
        coverLayer.style.opacity = '0.9'; // slight transparency so the image gently peaks through even when closed
        
        card.onmouseenter = () => {
            coverLayer.style.transform = 'translateY(-66%)';
            card.style.boxShadow = '0 8px 15px rgba(0,0,0,0.15)';
        };
        card.onmouseleave = () => {
            coverLayer.style.transform = 'translateY(0)';
            card.style.boxShadow = '0 4px 6px rgba(0,0,0,0.1)';
        };
        card.onfocus = () => {
            coverLayer.style.transform = 'translateY(-66%)';
            card.style.boxShadow = '0 8px 15px rgba(0,0,0,0.15)';
        };
        card.onblur = () => {
            coverLayer.style.transform = 'translateY(0)';
            card.style.boxShadow = '0 4px 6px rgba(0,0,0,0.1)';
        };
        
        // Inner white lined box
        const innerBox = document.createElement('div');
        innerBox.style.position = 'absolute';
        innerBox.style.top = '12px';
        innerBox.style.bottom = '12px';
        innerBox.style.left = '12px';
        innerBox.style.right = '12px';
        innerBox.style.border = '2px solid rgba(255, 255, 255, 0.8)';
        innerBox.style.borderRadius = '2px';
        innerBox.style.pointerEvents = 'none'; // allows clicks to pass through
        coverLayer.appendChild(innerBox);

        // Category Card Title in handwritten DanaYad font
        const title = document.createElement('h3');
        title.className = 'category-card-title';
        title.innerText = category;
        title.setAttribute('data-title', category);
        coverLayer.appendChild(title);
        
        card.appendChild(coverLayer);
        
        card.onclick = () => openCategoryView(category);
        card.addEventListener('keydown', (e) => {
            if (e.key === 'Enter' || e.key === ' ') {
                e.preventDefault();
                openCategoryView(category);
            }
        });
        
        magazineGrid.appendChild(card);
    });
}

let recipesFetchPromise = null;

async function openCategoryView(category, { pushHistory = true, restoreCategoryState = false } = {}) {
    const magazineHomeView = document.getElementById('magazine-home-view');
    const categoryView = document.getElementById('category-view');
    if (!magazineHomeView || !categoryView) return;

    if (magazineHomeView.style.display !== 'none' && !restoreCategoryState) {
        savedMagazineScrollY = window.scrollY;
        sessionStorage.setItem(MAG_SCROLL_STORAGE_KEY, String(savedMagazineScrollY));
    }

    currentOpenCategory = category;
    magazineHomeView.style.display = 'none';
    categoryView.style.display = 'block';

    if (!restoreCategoryState) {
        sessionStorage.removeItem(CAT_STATE_STORAGE_KEY);
        window.scrollTo(0, 0);
    }

    if (pushHistory) {
        const url = new URL(window.location.href);
        url.searchParams.set('category', category);
        history.pushState({ view: 'category', category }, '', url.pathname + url.search);
        categoryHistoryPushed = true;
    }
    
    const safeCatName = category.replace(/ /g, '-');
    document.getElementById('category-banner').style.backgroundImage = `url('../assets/categories/${safeCatName}.svg')`;
    const categoryTitleEl = document.getElementById('selected-category-title');
    categoryTitleEl.innerText = category;
    if (!restoreCategoryState) {
        categoryTitleEl.setAttribute('tabindex', '-1');
        categoryTitleEl.focus({ preventScroll: true });
    }

    const listContainer = document.getElementById('filtered-recipes-list');
    if (recipesFetchPromise) {
        listContainer.innerHTML = getRecipeSkeletonHTML(4);
        await recipesFetchPromise;
    }

    // Abort if user navigated back before recipes finished loading
    if (currentOpenCategory !== category) return;
    
    const categoryRecipes = allRecipes.filter(r => r.category === category);
    const scopedSearch = document.getElementById('scoped-search');

    let restoredQuery = '';
    let restoredScrollY = 0;
    if (restoreCategoryState) {
        try {
            const savedState = JSON.parse(sessionStorage.getItem(CAT_STATE_STORAGE_KEY) || 'null');
            if (savedState && savedState.category === category) {
                restoredQuery = savedState.query || '';
                restoredScrollY = Number(savedState.scrollY) || 0;
            }
        } catch {
            // ignore corrupted sessionStorage entry
        }
    }

    const categoryEmptyOpts = {
        emptyTitle: `עדיין אין מתכונים ציבוריים בקטגוריית "${category}".`,
        actionLabel: 'העלה מתכון ראשון',
        onAction: () => { window.location.href = '/views/upload.html'; }
    };

    scopedSearch.value = restoredQuery;
    const initialList = restoredQuery
        ? categoryRecipes.filter(r => r.title.toLowerCase().includes(restoredQuery.toLowerCase()))
        : categoryRecipes;
    renderFilteredRecipes(initialList, listContainer, restoredQuery ? {
        emptyTitle: `לא נמצאו מתכונים התואמים ל-"${restoredQuery}" בקטגוריה זו.`,
        actionLabel: 'נקה חיפוש',
        onAction: () => {
            scopedSearch.value = '';
            renderFilteredRecipes(categoryRecipes, listContainer, categoryEmptyOpts);
            scopedSearch.focus();
        }
    } : categoryEmptyOpts);

    if (restoreCategoryState && restoredScrollY > 0) {
        restoreScrollY(restoredScrollY);
    }
    
    scopedSearch.oninput = (e) => {
        const rawQuery = e.target.value;
        const query = rawQuery.toLowerCase();
        const filtered = categoryRecipes.filter(r => r.title.toLowerCase().includes(query));
        renderFilteredRecipes(filtered, listContainer, query.trim() ? {
            emptyTitle: `לא נמצאו מתכונים התואמים ל-"${rawQuery.trim()}" בקטגוריה זו.`,
            actionLabel: 'נקה חיפוש',
            onAction: () => {
                scopedSearch.value = '';
                renderFilteredRecipes(categoryRecipes, listContainer, categoryEmptyOpts);
                scopedSearch.focus();
            }
        } : categoryEmptyOpts);
    };
}

function closeCategoryView({ fromPopState = false } = {}) {
    if (!fromPopState && categoryHistoryPushed) {
        categoryHistoryPushed = false;
        history.back();
        return;
    }

    categoryHistoryPushed = false;
    currentOpenCategory = null;
    sessionStorage.removeItem(CAT_STATE_STORAGE_KEY);

    const magazineHomeView = document.getElementById('magazine-home-view');
    const categoryView = document.getElementById('category-view');
    const magazineGrid = document.getElementById('magazine-grid');
    const globalSearch = document.getElementById('global-search');

    if (categoryView) categoryView.style.display = 'none';
    if (magazineHomeView) magazineHomeView.style.display = 'block';

    if (!fromPopState) {
        history.replaceState({ view: 'magazine' }, '', window.location.pathname);
    }

    // Only rebuild grid if global search had replaced the category cards
    if (isGridShowingSearchResults || !magazineGrid || magazineGrid.children.length === 0) {
        if (globalSearch) globalSearch.value = '';
        renderMagazineGrid();
    }

    const targetY = savedMagazineScrollY || parseInt(sessionStorage.getItem(MAG_SCROLL_STORAGE_KEY) || '0', 10) || 0;
    restoreScrollY(targetY);
}

let categoriesPageInitialized = false;

export async function loadCategoriesPage() {
    const magazineGrid = document.getElementById('magazine-grid');
    if (!magazineGrid || categoriesPageInitialized) return;
    categoriesPageInitialized = true;

    if ('scrollRestoration' in history) {
        history.scrollRestoration = 'manual';
    }

    // 1. Render category cards + colored SVG covers immediately (0ms network wait)
    renderMagazineGrid();

    document.getElementById('global-search').oninput = async () => {
        if (recipesFetchPromise) await recipesFetchPromise;
        handleGlobalSearch();
    };

    document.getElementById('back-to-magazine').onclick = () => {
        closeCategoryView();
    };

    if (!categoryNavListenersAttached) {
        categoryNavListenersAttached = true;

        const filteredList = document.getElementById('filtered-recipes-list');
        if (filteredList) {
            filteredList.addEventListener('click', persistOpenCategoryState, true);
        }
        window.addEventListener('pagehide', persistOpenCategoryState);

        window.addEventListener('popstate', (e) => {
            const params = new URLSearchParams(window.location.search);
            const cat = e.state?.category || params.get('category');
            if (cat && RECIPE_CATEGORIES.includes(cat)) {
                categoryHistoryPushed = false;
                openCategoryView(cat, { pushHistory: false, restoreCategoryState: true });
            } else if (currentOpenCategory) {
                closeCategoryView({ fromPopState: true });
            }
        });
    }

    // 2. Fetch lightweight recipe metadata in the background
    recipesFetchPromise = (async () => {
        try {
            const response = await fetch(`${API_BASE}/recipes`);
            if (response.ok) {
                allRecipes = await response.json();
            }
        } catch (e) {
            console.error(e);
        } finally {
            recipesFetchPromise = null;
        }
    })();

    // 3. Restore active category (and its scroll offset) if returning via Back from a recipe page
    const params = new URLSearchParams(window.location.search);
    const initialCategory = params.get('category');
    if (initialCategory && RECIPE_CATEGORIES.includes(initialCategory)) {
        savedMagazineScrollY = parseInt(sessionStorage.getItem(MAG_SCROLL_STORAGE_KEY) || '0', 10) || 0;
        openCategoryView(initialCategory, { pushHistory: false, restoreCategoryState: true });
    } else {
        history.replaceState({ view: 'magazine' }, '', window.location.pathname);
    }
}

export async function loadMyRecipesPage() {
    const listContainer = document.getElementById('my-recipes-list');
    const token = localStorage.getItem('token');
    if (!listContainer) return;
    try {
        const response = await fetch(`${API_BASE}/users/me/saved-recipes`, { headers: { 'Authorization': `Bearer ${token}` } });
        if (!response.ok) { if (response.status === 401) { localStorage.clear(); window.location.href = '/views/login.html'; } return; }
        const savedRecipes = await response.json();
        if (savedRecipes.length === 0) { listContainer.innerHTML = '<p>אין מתכונים שמורים.</p>'; return; }
    } catch (e) { console.error(e); }
}

export async function loadHeroSection() {}

export async function loadTop10Page() {
    const container = document.getElementById('top-10-page-list');
    const currentUserId = parseInt(localStorage.getItem('user_id')); 
    
    try {
        const response = await fetch(`${API_BASE}/recipes/top10`);
        const recipes = await response.json();
        
        container.innerHTML = '';
        if (recipes.length === 0) return container.innerHTML = '<p>No recipes found.</p>';

        recipes.forEach((recipe, index) => {
            const isMine = recipe.owner_id == currentUserId;
            const myBadgeHTML = isMine ? `<div class="my-recipe-badge"><span class="material-symbols-outlined" style="font-size: 14px;">person</span>שלי</div>` : '';

            const card = document.createElement('div');
            card.className = 'recipe-card';
            card.tabIndex = 0;
            card.setAttribute('role', 'button');
            card.setAttribute('aria-label', `מקום ${index + 1}: ${recipe.title}, קטגוריה: ${recipe.category}, ${recipe.views || 0} צפיות`);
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
                <div class="ranking-badge">#${index + 1}</div>
                <h3>${recipe.title}</h3>
                <p>קטגוריה: ${recipe.category}</p>
                <p style="font-size: 0.9em; color: gray; display: flex; align-items: center; gap: 4px;">
                    <span class="material-symbols-outlined" style="font-size: 16px;">visibility</span> 
                    ${recipe.views || 0} צפיות
                </p>
            `;
            container.appendChild(card);
        });
    } catch (e) { console.error(e); }
}

export async function loadRecentPage() {
    const container = document.getElementById('recent-page-list');
    const currentUserId = parseInt(localStorage.getItem('user_id')); 
    
    try {
        const response = await fetch(`${API_BASE}/recipes/recent?limit=100`);
        const recipes = await response.json();
        
        container.innerHTML = '';
        if (recipes.length === 0) return container.innerHTML = '<p>No recipes found.</p>';

        recipes.forEach(recipe => {
            container.appendChild(createRecipeCard(recipe, currentUserId));
        });
    } catch (e) { console.error(e); }
}
