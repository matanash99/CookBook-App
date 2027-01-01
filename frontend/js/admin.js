import { API_BASE } from './config.js';
import { RECIPE_CATEGORIES } from './categories.js';
import {
    collapseAndRemove,
    escapeHtml,
    flashToast,
    getVisibilityBadgeHTML,
    setButtonLoading,
    showConfirmToast,
    showErrorToast,
    showToast
} from './utils.js';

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
        flashToast('אין לך הרשאות גישה לעמוד זה.', 'error');
        window.location.href = '/views/index.html';
        return;
    }

    // Setup Tabs
    const tabs = document.querySelectorAll('.admin-tab');
    tabs.forEach(tab => {
        tab.addEventListener('click', () => {
            document.querySelectorAll('.admin-tab').forEach(t => {
                t.classList.remove('active');
                t.setAttribute('aria-selected', 'false');
            });
            document.querySelectorAll('.admin-panel').forEach(p => p.classList.remove('active'));

            tab.classList.add('active');
            tab.setAttribute('aria-selected', 'true');
            document.getElementById(tab.dataset.target).classList.add('active');

            if (tab.dataset.target === 'users-panel') {
                loadAdminUsers();
            } else if (tab.dataset.target === 'review-panel') {
                loadPublicRequests();
            } else if (tab.dataset.target === 'reports-panel') {
                loadAdminReports();
            } else if (tab.dataset.target === 'settings-panel') {
                loadAdminFlagsAndAnalytics();
            } else {
                loadAdminRecipes();
            }
        });
    });

    document.getElementById('refresh-requests-btn')?.addEventListener('click', () => {
        loadPublicRequests();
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

    // Initial Load: review queue + open reports badge
    loadPublicRequests();
    refreshOpenReportsCount();
}

function updateReportsBadge(count) {
    const badge = document.getElementById('open-reports-badge');
    if (!badge) return;
    const num = Number(count) || 0;
    badge.textContent = String(num);
    badge.style.display = num > 0 ? 'inline-flex' : 'none';
}

async function refreshOpenReportsCount() {
    const token = localStorage.getItem('token');
    try {
        const res = await fetch(`${API_BASE}/admin/reports`, {
            headers: { 'Authorization': `Bearer ${token}` }
        });
        if (res.ok) {
            const data = await res.json();
            updateReportsBadge(data.total ?? 0);
        }
    } catch {
        // ignore background badge error
    }
}

async function loadAdminReports() {
    const token = localStorage.getItem('token');
    const container = document.getElementById('admin-reports-list');
    if (!container) return;

    try {
        const res = await fetch(`${API_BASE}/admin/reports`, {
            headers: { 'Authorization': `Bearer ${token}` }
        });
        if (!res.ok) {
            container.innerHTML = '<div class="review-empty-box">שגיאה בטעינת הדיווחים.</div>';
            return;
        }
        const data = await res.json();
        const reports = data.reports || [];
        updateReportsBadge(data.total ?? reports.length);

        if (reports.length === 0) {
            container.innerHTML = '<div class="review-empty-box">אין דיווחים פתוחים כרגע.</div>';
            return;
        }

        container.innerHTML = '';
        reports.forEach(rep => {
            const card = document.createElement('div');
            card.className = 'review-request-card';
            card.style.borderRightColor = '#c0392b';
            const dt = rep.created_at
                ? new Date(rep.created_at).toLocaleString('he-IL', { dateStyle: 'short', timeStyle: 'short' })
                : '';

            card.innerHTML = `
                <div class="review-card-header" style="margin-bottom:12px; padding-bottom:10px;">
                    <div>
                        <h3 style="margin:0 0 4px 0; font-family:'Heebo',sans-serif; -webkit-text-stroke:0;">${escapeHtml(rep.recipe_title)}</h3>
                        <div class="review-card-meta">
                            מאת ${escapeHtml(rep.recipe_owner)} · דווח ע"י <strong>${escapeHtml(rep.reporter_name)}</strong> · ${dt}
                        </div>
                    </div>
                    <button type="button" class="action-btn btn-view" onclick="window.open('/views/view-recipe.html?id=${rep.recipe_id}', '_blank')">צפה במתכון ↗</button>
                </div>
                <p style="margin:0 0 14px 0; font-size:0.95rem;"><strong>סיבת הדיווח:</strong> ${escapeHtml(rep.reason)}</p>
                <div class="admin-row-actions">
                    <button type="button" class="action-btn btn-danger rep-unpublish-btn">העבר מתכון לפרטי וסגור דיווח</button>
                    <button type="button" class="action-btn btn-unpublish rep-dismiss-btn">דחה דיווח (השאר ציבורי)</button>
                </div>
            `;

            const unpubBtn = card.querySelector('.rep-unpublish-btn');
            const dismissBtn = card.querySelector('.rep-dismiss-btn');

            const handleResolve = async (action, activeBtn, otherBtn) => {
                setButtonLoading(activeBtn, true, 'מעדכן...');
                if (otherBtn) otherBtn.disabled = true;
                try {
                    const r = await fetch(`${API_BASE}/admin/reports/${rep.id}/resolve`, {
                        method: 'POST',
                        headers: {
                            'Content-Type': 'application/json',
                            'Authorization': `Bearer ${token}`
                        },
                        body: JSON.stringify({ action })
                    });
                    const d = await r.json().catch(() => ({}));
                    if (r.ok) {
                        showToast(d.message || 'הדיווח עודכן');
                        collapseAndRemove(card);
                        setTimeout(() => loadAdminReports(), 260);
                    } else {
                        showErrorToast(d.detail || 'שגיאה בעדכון הדיווח');
                        setButtonLoading(activeBtn, false);
                        if (otherBtn) otherBtn.disabled = false;
                    }
                } catch {
                    showErrorToast('שגיאת רשת');
                    setButtonLoading(activeBtn, false);
                    if (otherBtn) otherBtn.disabled = false;
                }
            };

            unpubBtn.addEventListener('click', () => handleResolve('unpublish', unpubBtn, dismissBtn));
            dismissBtn.addEventListener('click', () => handleResolve('dismiss', dismissBtn, unpubBtn));
            container.appendChild(card);
        });
    } catch {
        container.innerHTML = '<div class="review-empty-box">שגיאת רשת בטעינת הדיווחים.</div>';
    }
}

async function loadAdminFlagsAndAnalytics() {
    const token = localStorage.getItem('token');
    const flagsBox = document.getElementById('admin-flags-list');
    const statsGrid = document.getElementById('admin-analytics-grid');
    if (!flagsBox || !statsGrid) return;

    flagsBox.innerHTML = '<div class="review-empty-box">טוען מתגים...</div>';
    statsGrid.innerHTML = '';

    try {
        const [flagsRes, statsRes] = await Promise.all([
            fetch(`${API_BASE}/admin/flags`, { headers: { 'Authorization': `Bearer ${token}` } }),
            fetch(`${API_BASE}/admin/analytics`, { headers: { 'Authorization': `Bearer ${token}` } })
        ]);

        if (flagsRes.ok) {
            const flags = await flagsRes.json();
            flagsBox.innerHTML = '';
            flags.forEach(flag => {
                const row = document.createElement('div');
                row.className = 'review-request-card';
                row.style.cssText = 'padding:14px 18px; margin:0; border-right-color:' + (flag.enabled ? '#27ae60' : '#95a5a6') + '; display:flex; justify-content:space-between; align-items:center; gap:12px; flex-wrap:wrap;';
                row.innerHTML = `
                    <div>
                        <strong>${escapeHtml(flag.description)}</strong>
                        <div style="font-size:0.8rem; color:#666;"><code>${escapeHtml(flag.key)}</code></div>
                    </div>
                    <button type="button" class="action-btn ${flag.enabled ? 'btn-publish' : 'btn-unpublish'} flag-toggle-btn">
                        ${flag.enabled ? 'פעיל ✓ (לחץ להשהות)' : 'מושהה (לחץ להפעיל)'}
                    </button>
                `;
                const btn = row.querySelector('.flag-toggle-btn');
                btn.addEventListener('click', async () => {
                    setButtonLoading(btn, true, 'מעדכן...');
                    try {
                        const up = await fetch(`${API_BASE}/admin/flags/${encodeURIComponent(flag.key)}`, {
                            method: 'PATCH',
                            headers: {
                                'Content-Type': 'application/json',
                                'Authorization': `Bearer ${token}`
                            },
                            body: JSON.stringify({ enabled: !flag.enabled })
                        });
                        if (up.ok) {
                            showToast(!flag.enabled ? 'הפיצ\'ר הופעל' : 'הפיצ\'ר הושהה');
                            loadAdminFlagsAndAnalytics();
                        } else {
                            showErrorToast('שגיאה בעדכון המתג');
                            setButtonLoading(btn, false);
                        }
                    } catch {
                        showErrorToast('שגיאת רשת');
                        setButtonLoading(btn, false);
                    }
                });
                flagsBox.appendChild(row);
            });
        }

        if (statsRes.ok) {
            const stats = await statsRes.json();
            const cards = [
                { label: 'סה"כ משתמשים', value: stats.totals?.users ?? 0 },
                { label: 'סה"כ מתכונים', value: stats.totals?.recipes ?? 0 },
                { label: 'מתכונים ציבוריים', value: stats.totals?.public_recipes ?? 0 },
                { label: 'ממתינים לאישור', value: stats.totals?.pending_requests ?? 0 },
                { label: 'סריקות AI (7 ימים)', value: `${stats.last_7_days?.scan_succeeded ?? 0} / ${stats.last_7_days?.scan_started ?? 0}` },
                { label: 'מתכונים חדשים (7 ימים)', value: stats.last_7_days?.recipe_created ?? 0 },
                { label: 'בקשות פרסום (30 ימים)', value: stats.last_30_days?.public_requested ?? 0 },
                { label: 'דיווחים פתוחים', value: stats.totals?.open_reports ?? 0 }
            ];
            statsGrid.innerHTML = cards.map(c => `
                <div class="review-request-card" style="padding:16px; margin:0; border-right:3px solid var(--color-dark); text-align:center;">
                    <div style="font-size:1.6rem; font-weight:800; color:var(--color-dark);">${escapeHtml(String(c.value))}</div>
                    <div style="font-size:0.84rem; color:#555; margin-top:4px;">${escapeHtml(c.label)}</div>
                </div>
            `).join('');
        }
    } catch {
        flagsBox.innerHTML = '<div class="review-empty-box">שגיאת רשת בטעינת ההגדרות.</div>';
    }
}

function updatePendingBadge(count) {
    const badge = document.getElementById('pending-requests-badge');
    if (!badge) return;
    const num = Number(count) || 0;
    badge.textContent = String(num);
    badge.style.display = num > 0 ? 'inline-flex' : 'none';
}

async function loadPublicRequests() {
    const token = localStorage.getItem('token');
    const container = document.getElementById('admin-review-list');
    if (!container) return;

    try {
        const response = await fetch(`${API_BASE}/admin/public-requests`, {
            headers: { 'Authorization': `Bearer ${token}` }
        });

        if (!response.ok) {
            container.innerHTML = '<div class="review-empty-box">שגיאה בטעינת בקשות הפרסום.</div>';
            return;
        }

        const data = await response.json();
        const requests = data.requests || [];
        updatePendingBadge(data.total ?? requests.length);
        renderPublicRequests(requests);
    } catch (e) {
        console.error(e);
        container.innerHTML = '<div class="review-empty-box">שגיאת רשת בטעינת הבקשות.</div>';
    }
}

function renderPublicRequests(requests) {
    const container = document.getElementById('admin-review-list');
    if (!container) return;
    container.innerHTML = '';

    if (requests.length === 0) {
        container.innerHTML = '<div class="review-empty-box">אין כרגע בקשות פרסום הממתינות לבדיקה.</div>';
        return;
    }

    requests.forEach(req => {
        const card = document.createElement('div');
        card.className = 'review-request-card';

        const requestedDate = req.public_requested_at
            ? new Date(req.public_requested_at).toLocaleString('he-IL', { dateStyle: 'short', timeStyle: 'short' })
            : new Date(req.created_at).toLocaleDateString('he-IL');
        const ownerEmailPart = req.owner_email ? ` (${escapeHtml(req.owner_email)})` : '';

        const catOptionsHtml = RECIPE_CATEGORIES.map(cat => {
            const selected = cat === req.category ? 'selected' : '';
            return `<option value="${escapeHtml(cat)}" ${selected}>${escapeHtml(cat)}</option>`;
        }).join('');

        const imageHtml = req.image_url
            ? `<img src="${escapeHtml(req.image_url)}" alt="" style="width:100%; max-height:240px; object-fit:cover; border-radius:6px; margin-bottom:16px;">`
            : '';

        const ingredientsHtml = (req.ingredients || []).length > 0
            ? req.ingredients.map(i => `<li><strong>${escapeHtml(i.amount)}</strong> ${escapeHtml(i.item)}</li>`).join('')
            : '<li>ללא מצרכים</li>';

        const instructionsHtml = (req.instructions || []).length > 0
            ? req.instructions.map(step => `<li>${escapeHtml(step)}</li>`).join('')
            : '<li>ללא הוראות הכנה</li>';

        card.innerHTML = `
            <div class="review-card-header">
                <div>
                    <h2 class="review-card-title">${escapeHtml(req.title)}</h2>
                    <div class="review-card-meta">
                        מאת <strong>${escapeHtml(req.owner)}</strong>${ownerEmailPart} · הוגש ב-${requestedDate} · מזהה #${req.id}
                    </div>
                </div>
                <div class="review-category-box">
                    <label style="font-size:0.88rem; font-weight:700;" for="review-cat-${req.id}">קטגוריה:</label>
                    <select id="review-cat-${req.id}" class="review-cat-select" aria-label="קטגוריית המתכון">${catOptionsHtml}</select>
                    <button type="button" class="action-btn btn-view" onclick="window.open('/views/view-recipe.html?id=${req.id}', '_blank')">צפה בעמוד מלא ↗</button>
                </div>
            </div>

            ${imageHtml}

            <div class="review-body-grid">
                <div class="review-section-box">
                    <h4>מצרכים (${(req.ingredients || []).length})</h4>
                    <ul>${ingredientsHtml}</ul>
                </div>
                <div class="review-section-box">
                    <h4>הוראות הכנה (${(req.instructions || []).length})</h4>
                    <ol>${instructionsHtml}</ol>
                </div>
            </div>

            <div class="review-actions-bar">
                <button type="button" class="action-btn btn-publish review-approve-btn" style="padding: 9px 18px; font-size: 0.95rem;">✓ אשר ופרסם במאגר הציבורי</button>
                <input type="text" class="review-reject-note" maxlength="300" aria-label="סיבת דחייה למעלה המתכון (אופציונלי)" placeholder="סיבת דחייה למעלה המתכון (אופציונלי, למשל: חסרות כמויות)...">
                <button type="button" class="action-btn btn-danger review-reject-btn" style="padding: 9px 16px; font-size: 0.95rem;">✕ דחה בקשה</button>
            </div>
        `;

        const catSelect = card.querySelector('.review-cat-select');
        const noteInput = card.querySelector('.review-reject-note');
        const approveBtn = card.querySelector('.review-approve-btn');
        const rejectBtn = card.querySelector('.review-reject-btn');

        approveBtn.addEventListener('click', () => {
            submitAdminReview(req.id, {
                action: 'approve',
                category: catSelect ? catSelect.value : req.category
            }, approveBtn, rejectBtn, card);
        });

        rejectBtn.addEventListener('click', () => {
            submitAdminReview(req.id, {
                action: 'reject',
                note: noteInput ? noteInput.value.trim() : ''
            }, approveBtn, rejectBtn, card);
        });

        container.appendChild(card);
    });
}

async function submitAdminReview(recipeId, payload, approveBtn, rejectBtn, cardEl) {
    const token = localStorage.getItem('token');
    const activeBtn = payload.action === 'approve' ? approveBtn : rejectBtn;
    const otherBtn = payload.action === 'approve' ? rejectBtn : approveBtn;
    setButtonLoading(activeBtn, true, payload.action === 'approve' ? 'מאשר...' : 'דוחה...');
    if (otherBtn) otherBtn.disabled = true;

    try {
        const response = await fetch(`${API_BASE}/admin/recipes/${recipeId}/review`, {
            method: 'POST',
            headers: {
                'Content-Type': 'application/json',
                'Authorization': `Bearer ${token}`
            },
            body: JSON.stringify(payload)
        });

        const data = await response.json().catch(() => ({}));
        if (response.ok) {
            showToast(payload.action === 'approve'
                ? 'המתכון אושר ופורסם במאגר הציבורי!'
                : 'בקשת הפרסום נדחתה (המתכון נשמר בספרייה האישית של המשתמש)');
            if (cardEl) {
                collapseAndRemove(cardEl);
                setTimeout(() => loadPublicRequests(), 260);
            } else {
                loadPublicRequests();
            }
        } else {
            showErrorToast(data.detail || 'שגיאה בביצוע הפעולה');
            setButtonLoading(activeBtn, false);
            if (otherBtn) otherBtn.disabled = false;
        }
    } catch (e) {
        console.error(e);
        showErrorToast('שגיאת רשת');
        setButtonLoading(activeBtn, false);
        if (otherBtn) otherBtn.disabled = false;
    }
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
        if (data.pending_requests_count !== undefined) {
            updatePendingBadge(data.pending_requests_count);
        }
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
            <td>${getVisibilityBadgeHTML(vis, r.public_request_status)}</td>
            <td>${r.views ?? 0}</td>
            <td>${escapeHtml(r.owner)}</td>
            <td>
                <div class="admin-row-actions">
                    <button class="action-btn btn-view" onclick="window.open('/views/view-recipe.html?id=${r.id}', '_blank')">צפה</button>
                    ${visToggleBtn}
                    <button class="action-btn btn-danger" onclick="deleteRecipeAdmin(${r.id})">מחק</button>
                </div>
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
                ? ` · הצטרף ${new Date(u.created_at).toLocaleDateString('he-IL')}`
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
                actionsHtml = `<div class="admin-row-actions">${toggleBtn}<button class="action-btn btn-danger" onclick="deleteUserAdmin(${u.id})">מחק</button></div>`;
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
        : 'להשהות משתמש זה? הוא לא יוכל להתחבר עד שתפעיל אותו מחדש (מתכוניו לא יימחקו).';
    const ok = await showConfirmToast(confirmMsg, {
        confirmText: nextActive ? 'הפעל משתמש' : 'השהה משתמש',
        variant: nextActive ? 'default' : 'danger'
    });
    if (!ok) return;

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
            showToast(nextActive ? 'המשתמש הופעל מחדש' : 'המשתמש הושהה');
            loadAdminUsers();
        } else {
            const err = await response.json().catch(() => ({}));
            showErrorToast(err.detail || 'שגיאה בעדכון סטטוס המשתמש');
        }
    } catch (e) {
        console.error(e);
        showErrorToast('שגיאת רשת');
    }
};

window.setRecipeVisibilityAdmin = async function(id, targetVis) {
    if (targetVis === 'private') {
        const ok = await showConfirmToast('להסיר את המתכון מהמאגר הציבורי ולהעבירו למצב "אישי"?', {
            confirmText: 'העבר לאישי'
        });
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
            showToast(targetVis === 'private' ? 'המתכון הועבר למצב אישי' : 'המתכון פורסם למאגר הציבורי');
            loadAdminRecipes();
        } else {
            showErrorToast('שגיאה בעדכון פרטיות המתכון');
        }
    } catch (e) {
        console.error(e);
        showErrorToast('שגיאת רשת');
    }
};

window.deleteRecipeAdmin = async function(id) {
    const ok = await showConfirmToast('למחוק מתכון זה לצמיתות?', {
        confirmText: 'מחק לצמיתות',
        variant: 'danger'
    });
    if (!ok) return;

    const token = localStorage.getItem('token');
    try {
        const response = await fetch(`${API_BASE}/recipes/${id}`, {
            method: 'DELETE',
            headers: { 'Authorization': `Bearer ${token}` }
        });

        if (response.ok) {
            showToast('המתכון נמחק בהצלחה');
            loadAdminRecipes();
        } else {
            showErrorToast('שגיאה במחיקת המתכון');
        }
    } catch (e) {
        console.error(e);
        showErrorToast('שגיאת רשת');
    }
};

window.deleteUserAdmin = async function(id) {
    const ok = await showConfirmToast('למחוק משתמש זה ואת כל המתכונים שהעלה לצמיתות?', {
        confirmText: 'מחק משתמש',
        variant: 'danger'
    });
    if (!ok) return;

    const token = localStorage.getItem('token');
    try {
        const response = await fetch(`${API_BASE}/admin/users/${id}`, {
            method: 'DELETE',
            headers: { 'Authorization': `Bearer ${token}` }
        });

        if (response.ok) {
            showToast('המשתמש ומתכוניו נמחקו בהצלחה');
            loadAdminUsers();
        } else {
            const data = await response.json().catch(() => ({}));
            showErrorToast(data.detail || 'שגיאה במחיקת המשתמש');
        }
    } catch (e) {
        console.error(e);
        showErrorToast('שגיאת רשת');
    }
};
