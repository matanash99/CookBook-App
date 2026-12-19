import { API_BASE } from './config.js';
import { RECIPE_CATEGORIES } from './categories.js';
import { escapeHtml, getVisibilityBadgeHTML, showToast } from './utils.js';

let currentSkip = 0;
const PAGE_LIMIT = 50;
let currentSearch = '';
let currentCategory = 'all';
let currentVisibility = 'all';
let currentSort = 'created_at';

export function setupAdminDashboard() {
    const token = localStorage.getItem('token');
    const isAdmin = localStorage.getItem('is_admin') === 'true';

    if (!token || !isAdmin) {
        alert('אין לך הרשאות גישה לעמוד זה.');
        window.location.href = '/views/index.html';
        return;
    }

    // Setup Tabs
    const tabs = document.querySelectorAll('.admin-tab');
    tabs.forEach(tab => {
        tab.addEventListener('click', () => {
            document.querySelectorAll('.admin-tab').forEach(t => t.classList.remove('active'));
            document.querySelectorAll('.admin-panel').forEach(p => p.classList.remove('active'));

            tab.classList.add('active');
            document.getElementById(tab.dataset.target).classList.add('active');

            if (tab.dataset.target === 'users-panel') {
                loadAdminUsers();
            } else {
                loadAdminRecipes();
            }
        });
    });

    // Populate Category Dropdown
    const catSelect = document.getElementById('admin-category');
    if (catSelect) {
        RECIPE_CATEGORIES.forEach(cat => {
            const opt = document.createElement('option');
            opt.value = cat;
            opt.innerText = cat;
            catSelect.appendChild(opt);
        });
    }

    // Setup Filters
    document.getElementById('admin-search')?.addEventListener('input', (e) => {
        currentSearch = e.target.value;
        currentSkip = 0;
        loadAdminRecipes();
    });

    document.getElementById('admin-category')?.addEventListener('change', (e) => {
        currentCategory = e.target.value;
        currentSkip = 0;
        loadAdminRecipes();
    });

    document.getElementById('admin-visibility')?.addEventListener('change', (e) => {
        currentVisibility = e.target.value;
        currentSkip = 0;
        loadAdminRecipes();
    });

    document.getElementById('admin-sort')?.addEventListener('change', (e) => {
        currentSort = e.target.value;
        currentSkip = 0;
        loadAdminRecipes();
    });

    // Setup Pagination
    document.getElementById('prev-page-btn')?.addEventListener('click', () => {
        if (currentSkip >= PAGE_LIMIT) {
            currentSkip -= PAGE_LIMIT;
            loadAdminRecipes();
        }
    });

    document.getElementById('next-page-btn')?.addEventListener('click', () => {
        currentSkip += PAGE_LIMIT;
        loadAdminRecipes();
    });

    // Initial Load
    loadAdminRecipes();
}

async function loadAdminRecipes() {
    const token = localStorage.getItem('token');
    const tbody = document.getElementById('admin-recipes-tbody');
    if (!tbody) return;

    try {
        let url = `${API_BASE}/admin/recipes?skip=${currentSkip}&limit=${PAGE_LIMIT}&sort_by=${currentSort}&order=desc`;
        if (currentSearch) url += `&search=${encodeURIComponent(currentSearch)}`;
        if (currentCategory && currentCategory !== 'all') url += `&category=${encodeURIComponent(currentCategory)}`;
        if (currentVisibility && currentVisibility !== 'all') url += `&visibility=${encodeURIComponent(currentVisibility)}`;

        const response = await fetch(url, {
            headers: { 'Authorization': `Bearer ${token}` }
        });

        if (!response.ok) {
            tbody.innerHTML = '<tr><td colspan="7">שגיאה בטעינת הנתונים</td></tr>';
            return;
        }

        const data = await response.json();
        renderRecipesTable(data.recipes);
        updatePagination(data.total);

    } catch (e) {
        console.error(e);
        tbody.innerHTML = '<tr><td colspan="7">שגיאת רשת</td></tr>';
    }
}

function renderRecipesTable(recipes) {
    const tbody = document.getElementById('admin-recipes-tbody');
    tbody.innerHTML = '';

    if (recipes.length === 0) {
        tbody.innerHTML = '<tr><td colspan="7" style="text-align:center;">לא נמצאו מתכונים</td></tr>';
        return;
    }

    recipes.forEach(r => {
        const tr = document.createElement('tr');
        const date = new Date(r.created_at).toLocaleDateString('he-IL');
        const vis = r.visibility || 'public';
        const forkBadge = r.variations_count > 0
            ? `<br><small style="color:#6a1b9a;">✨ ${r.variations_count} גרסאות</small>`
            : '';

        const visToggleBtn = vis === 'public'
            ? `<button class="action-btn btn-unpublish" title="הסר מהמאגר הציבורי מבלי למחוק מהספרייה האישית של המשתמש" onclick="setRecipeVisibilityAdmin(${r.id}, 'private')">העבר לפרטי</button>`
            : `<button class="action-btn btn-publish" title="פרסם למאגר הציבורי" onclick="setRecipeVisibilityAdmin(${r.id}, 'public')">הפוך לציבורי</button>`;

        tr.innerHTML = `
            <td>${r.id}</td>
            <td><strong>${escapeHtml(r.title)}</strong><br><small>${date}</small>${forkBadge}</td>
            <td>${escapeHtml(r.category)}</td>
            <td>${getVisibilityBadgeHTML(vis)}</td>
            <td>${r.views ?? 0}</td>
            <td>${escapeHtml(r.owner)}</td>
            <td>
                <button class="action-btn btn-view" onclick="window.open('/views/view-recipe.html?id=${r.id}', '_blank')">צפה</button>
                ${visToggleBtn}
                <button class="action-btn btn-danger" onclick="deleteRecipeAdmin(${r.id})">מחק</button>
            </td>
        `;
        tbody.appendChild(tr);
    });
}

function updatePagination(total) {
    const prevBtn = document.getElementById('prev-page-btn');
    const nextBtn = document.getElementById('next-page-btn');
    const info = document.getElementById('page-info');

    prevBtn.disabled = currentSkip === 0;
    nextBtn.disabled = (currentSkip + PAGE_LIMIT) >= total;

    const currentPage = Math.floor(currentSkip / PAGE_LIMIT) + 1;
    const totalPages = Math.ceil(total / PAGE_LIMIT) || 1;
    info.innerText = `עמוד ${currentPage} מתוך ${totalPages} (${total} סה"כ)`;
}

async function loadAdminUsers() {
    const token = localStorage.getItem('token');
    const tbody = document.getElementById('admin-users-tbody');
    if (!tbody) return;

    try {
        const response = await fetch(`${API_BASE}/admin/users`, {
            headers: { 'Authorization': `Bearer ${token}` }
        });

        if (!response.ok) {
            tbody.innerHTML = '<tr><td colspan="6">שגיאה בטעינת משתמשים</td></tr>';
            return;
        }

        const users = await response.json();
        tbody.innerHTML = '';

        if (users.length === 0) {
            tbody.innerHTML = '<tr><td colspan="6" style="text-align:center;">לא נמצאו משתמשים</td></tr>';
            return;
        }

        users.forEach(u => {
            const tr = document.createElement('tr');
            const fullName = `${u.first_name || ''} ${u.last_name || ''}`.trim();
            const subName = (u.display_name && fullName && u.display_name !== fullName)
                ? `<br><small style="color:#666;">${escapeHtml(fullName)}</small>`
                : '';

            const emailInfo = u.email
                ? `<span>${escapeHtml(u.email)}</span>`
                : `<span style="color:#b35900;">ללא אימייל (ישן: ${escapeHtml(u.username || '')})</span>`;
            const providerLabel = u.auth_provider === 'google+password'
                ? 'Google + סיסמה'
                : (u.auth_provider === 'google' ? 'Google' : 'סיסמה');
            const joinDate = u.created_at
                ? ` · הוצטרף ${new Date(u.created_at).toLocaleDateString('he-IL')}`
                : '';

            let statusHtml = u.is_admin
                ? '<span style="color:var(--color-accent);font-weight:bold;">מנהל</span>'
                : (u.is_active
                    ? '<span style="color:#27ae60;font-weight:600;">פעיל</span>'
                    : '<span style="color:#c0392b;font-weight:700;">מושהה</span>');

            let actionsHtml = '';
            if (!u.is_admin) {
                const toggleBtn = u.is_active
                    ? `<button class="action-btn btn-unpublish" onclick="toggleUserActiveAdmin(${u.id}, false)">השהה</button>`
                    : `<button class="action-btn btn-publish" onclick="toggleUserActiveAdmin(${u.id}, true)">הפעל</button>`;
                actionsHtml = `${toggleBtn} <button class="action-btn btn-danger" onclick="deleteUserAdmin(${u.id})">מחק</button>`;
            }

            tr.innerHTML = `
                <td>${u.id}</td>
                <td><strong>${escapeHtml(u.public_name)}</strong>${subName}</td>
                <td>${emailInfo}<br><small style="color:#777;">${providerLabel}${joinDate}</small></td>
                <td>${statusHtml}</td>
                <td>${u.recipe_count}</td>
                <td>${actionsHtml}</td>
            `;
            tbody.appendChild(tr);
        });

    } catch (e) {
        console.error(e);
        tbody.innerHTML = '<tr><td colspan="6">שגיאת רשת</td></tr>';
    }
}

window.toggleUserActiveAdmin = async function(id, nextActive) {
    const confirmMsg = nextActive
        ? 'להפעיל מחדש את חשבון המשתמש?'
        : 'להשהות משתמש זה? הוא לא יוכל להתחבר עד שתפעיל אותו מחדש (המתכונים שלו לא יימחקו).';
    if (!confirm(confirmMsg)) return;

    const token = localStorage.getItem('token');
    try {
        const response = await fetch(`${API_BASE}/admin/users/${id}/active`, {
            method: 'PATCH',
            headers: {
                'Content-Type': 'application/json',
                'Authorization': `Bearer ${token}`
            },
            body: JSON.stringify({ is_active: nextActive })
        });
        if (response.ok) {
            showToast(nextActive ? 'המשתמש הופעל מחדש ✓' : 'המשתמש הושהה');
            loadAdminUsers();
        } else {
            const err = await response.json().catch(() => ({}));
            alert(err.detail || 'שגיאה בעדכון סטטוס המשתמש');
        }
    } catch (e) {
        console.error(e);
        alert('שגיאת רשת');
    }
};

window.setRecipeVisibilityAdmin = async function(id, targetVis) {
    if (targetVis === 'private') {
        const ok = confirm('להסיר את המתכון מהמאגר הציבורי ולהעבירו למצב "אישי"? (המתכון יישמר בספרייה האישית של המעלה)');
        if (!ok) return;
    }

    const token = localStorage.getItem('token');
    try {
        const response = await fetch(`${API_BASE}/admin/recipes/${id}/visibility`, {
            method: 'PATCH',
            headers: {
                'Content-Type': 'application/json',
                'Authorization': `Bearer ${token}`
            },
            body: JSON.stringify({ visibility: targetVis })
        });

        if (response.ok) {
            showToast(targetVis === 'private' ? 'המתכון הועבר למצב אישי 🔒' : 'המתכון פורסם למאגר הציבורי 🌍');
            loadAdminRecipes();
        } else {
            alert('שגיאה בעדכון פרטיות המתכון');
        }
    } catch (e) {
        console.error(e);
        alert('שגיאת רשת');
    }
};

window.deleteRecipeAdmin = async function(id) {
    if (!confirm('האם אתה בטוח שברצונך למחוק מתכון זה לצמיתות?')) return;

    const token = localStorage.getItem('token');
    try {
        const response = await fetch(`${API_BASE}/recipes/${id}`, {
            method: 'DELETE',
            headers: { 'Authorization': `Bearer ${token}` }
        });

        if (response.ok) {
            alert('המתכון נמחק בהצלחה');
            loadAdminRecipes();
        } else {
            alert('שגיאה במחיקת המתכון');
        }
    } catch (e) {
        console.error(e);
        alert('שגיאת רשת');
    }
};

window.deleteUserAdmin = async function(id) {
    if (!confirm('האם אתה בטוח שברצונך למחוק משתמש זה? פעולה זו תמחק גם את כל המתכונים שהוא העלה לצמיתות!')) return;

    const token = localStorage.getItem('token');
    try {
        const response = await fetch(`${API_BASE}/admin/users/${id}`, {
            method: 'DELETE',
            headers: { 'Authorization': `Bearer ${token}` }
        });

        if (response.ok) {
            alert('המשתמש ומתכוניו נמחקו בהצלחה');
            loadAdminUsers();
        } else {
            const data = await response.json();
            alert(data.detail || 'שגיאה במחיקת המשתמש');
        }
    } catch (e) {
        console.error(e);
        alert('שגיאת רשת');
    }
};
