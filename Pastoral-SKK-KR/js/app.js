import { CONFIG } from './config.js';
import { api, isDemoMode, clearApiCache } from './api.js?v=20270101q';
import { initAudit, loadAudit, refreshAuditBadge } from './audit.js?v=20270101q';
import { login, logout, getCurrentUser, checkHasUsers, setupAdmin, hasRole, getUserPermissions, hasAccess } from './auth.js';
import { initDashboard } from './dashboard.js';
import { initPresensi, loadPresensiData } from './attendance.js';
import { initHistory, loadHistory } from './history.js?v=20261109a';
import { initExport } from './export.js?v=20261109a';
import { getAvailableYears, getCurrentAcademicYear, loadKaryawanData } from './data-loader.js';
import { initCalendar, reloadCalendarConfig } from './calendar.js?v=20261109a';

let currentView = null;
let viewsInitialized = { dashboard: false, presensi: false, history: false, export: false, admin: false, audit: false, calendar: false, bot: false };

/* ===== Global Loading Bar ===== */
let _loadingCount = 0;
window.showLoading = function() {
  _loadingCount++;
  const bar = document.getElementById('loading-bar');
  if (bar) bar.classList.remove('hidden');
};
window.hideLoading = function() {
  _loadingCount = Math.max(0, _loadingCount - 1);
  if (_loadingCount === 0) {
    const bar = document.getElementById('loading-bar');
    if (bar) bar.classList.add('hidden');
  }
};

document.addEventListener('DOMContentLoaded', boot);

async function boot() {
  // Cek apakah ini redirect setelah sesi expired — hindari infinite refresh
  const sessionExpired = sessionStorage.getItem('auth_expired');
  if (sessionExpired) {
    sessionStorage.removeItem('auth_expired');
    initMobileMenu();
    showLogin();
    const errEl = document.getElementById('login-error');
    if (errEl) {
      errEl.textContent = 'Sesi berakhir. Silakan login ulang.';
      errEl.classList.remove('hidden');
    }
    document.getElementById('demo-setup')?.classList.add('hidden');
    return;
  }

  if (isDemoMode()) {
    document.getElementById('demo-banner').classList.remove('hidden');
    migrateDemoEmployeeData();
  }

  initMobileMenu();

  // Load dynamic presensi types before anything else
  await loadGlobalPresensiTypes();

  const user = getCurrentUser();
  if (user) {
    showMainApp();
  } else {
    showLogin();
  }
}

async function loadGlobalPresensiTypes() {
  if (isDemoMode()) return; // Demo uses hardcoded types
  // Penanda: kategori BENAR-BENAR dari database (bukan fallback hardcoded)
  CONFIG._presensiTypesLoaded = false;
  // Retry beberapa kali: API bisa gagal saat cold start — jangan sampai dropdown
  // memakai sisa kategori hardcoded dari config.js padahal DB punya daftar sendiri
  const maxAttempts = 3;
  for (let attempt = 1; attempt <= maxAttempts; attempt++) {
    try {
      const types = await api.getPresensiTypes();
      if (types && types.length > 0) {
        // Store ALL types (including inactive) for admin use
        CONFIG._allPresensiTypes = types;
        // CONFIG.PRESENSI_TYPES = active only (for dropdowns, forms)
        const activeTypes = types.filter(pt => pt.is_active != false);
        if (activeTypes.length > 0) {
          CONFIG.PRESENSI_TYPES = activeTypes.map(pt => ({
            value: pt.type_key, label: pt.type_label,
            icon: pt.category === 'siswa' ? '🎓' : '👤',
            group: pt.category === 'siswa' ? 'Siswa' : 'Guru',
            category: pt.category
          }));
          CONFIG.PRESENSI_TYPE_LABELS = {};
          activeTypes.forEach(pt => { CONFIG.PRESENSI_TYPE_LABELS[pt.type_key] = pt.type_label; });
        }
        CONFIG._presensiTypesLoaded = true;
        // Muat ulang dropdown agar benar-benar mengikuti database (bukan hardcoded)
        if (getCurrentUser() && typeof filterPresensiTypeSelectors === 'function') {
          try { filterPresensiTypeSelectors(); } catch (_) {}
        }
        return;
      }
      console.warn(`Presensi types kosong dari API (percobaan ${attempt}/${maxAttempts})`);
    } catch (e) {
      console.warn(`Gagal memuat presensi types (percobaan ${attempt}/${maxAttempts}):`, e.message);
    }
    if (attempt < maxAttempts) await new Promise(r => setTimeout(r, 700 * attempt));
  }
  CONFIG._presensiTypesLoaded = false;
}

// Get all presensi types (including inactive) for admin/permission panels
function getPresensiTypesForAdmin() {
  if (CONFIG._allPresensiTypes && CONFIG._allPresensiTypes.length > 0) {
    return CONFIG._allPresensiTypes.map(pt => ({
      value: pt.type_key, label: pt.type_label,
      icon: pt.category === 'siswa' ? '🎓' : '👤',
      group: pt.category === 'siswa' ? 'Siswa' : 'Guru',
      category: pt.category,
      is_active: pt.is_active
    }));
  }
  return CONFIG.PRESENSI_TYPES;
}

/* ===== Demo Data Migration ===== */
function migrateDemoEmployeeData() {
  try {
    const emps = JSON.parse(localStorage.getItem('pas_presensi_emp') || '[]');
    if (emps.length === 0) return;
    let changed = false;
    for (const emp of emps) {
      // Sync old is_active value to new columns, then delete is_active
      if (emp.is_active_rh === undefined && emp.is_active !== undefined) {
        emp.is_active_rh = emp.is_active !== false;
        changed = true;
      }
      if (emp.is_active_im === undefined && emp.is_active !== undefined) {
        emp.is_active_im = emp.is_active !== false;
        changed = true;
      }
      if (emp.is_active !== undefined) {
        delete emp.is_active;
        changed = true;
      }
    }
    if (changed) {
      localStorage.setItem('pas_presensi_emp', JSON.stringify(emps));
      console.log('Demo employee data migrated: is_active → is_active_rh / is_active_im, old column removed');
    }
  } catch (e) {
    console.warn('Demo data migration warning:', e.message);
  }
}

/* ===== Mobile Menu ===== */
function initMobileMenu() {
  const menuBtn = document.getElementById('mobile-menu-btn');
  const sidebar = document.querySelector('.sidebar');
  const overlay = document.getElementById('sidebar-overlay');

  if (!menuBtn || !sidebar || !overlay) return;

  function openMenu() {
    sidebar.classList.add('open');
    overlay.classList.remove('hidden');
    // Double RAF ensures browser commits opacity:0 before adding open class
    requestAnimationFrame(() => {
      requestAnimationFrame(() => {
        overlay.classList.add('open');
      });
    });
    document.body.style.overflow = 'hidden';
  }

  function closeMenu() {
    sidebar.classList.remove('open');
    overlay.classList.remove('open');
    overlay.classList.add('hidden');
    document.body.style.overflow = '';
  }

  menuBtn.onclick = openMenu;
  overlay.onclick = closeMenu;

  // Close sidebar when a nav link is clicked (mobile)
  sidebar.querySelectorAll('.nav-link').forEach(link => {
    link.addEventListener('click', () => {
      if (window.innerWidth <= 768) closeMenu();
    });
  });

  // Close sidebar on window resize to desktop
  window.addEventListener('resize', () => {
    if (window.innerWidth > 768) closeMenu();
  });
}

/* ===== Login ===== */
function showLogin() {
  document.getElementById('login-view').classList.remove('hidden');
  document.getElementById('main-app').classList.add('hidden');

  const loginForm = document.getElementById('login-form');
  loginForm.onsubmit = handleLogin;

  const logoutBtn = document.getElementById('logout-btn');
  if (logoutBtn) logoutBtn.onclick = handleLogout;

  if (isDemoMode()) {
    checkHasUsers().then(has => {
      if (!has) {
        document.getElementById('demo-setup').classList.remove('hidden');
        document.getElementById('setup-form').onsubmit = handleSetup;
      }
    });
  }
}

async function handleLogin(e) {
  e.preventDefault();
  const username = document.getElementById('login-username').value.trim();
  const password = document.getElementById('login-password').value;
  const errEl = document.getElementById('login-error');
  errEl.classList.add('hidden');

  try {
    await login(username, password);
    // Muat ulang kategori dari database SETIAP login — jangan sampai dropdown
    // memakai sisa kategori hardcoded dari config.js (mis. saat boot gagal cold start)
    await loadGlobalPresensiTypes();
    showMainApp();
  } catch (err) {
    errEl.textContent = err.message;
    errEl.classList.remove('hidden');
  }
}

async function handleSetup(e) {
  e.preventDefault();
  const username = document.getElementById('setup-username').value.trim();
  const fullName = document.getElementById('setup-fullname').value.trim();
  const password = document.getElementById('setup-password').value;
  const errEl = document.getElementById('login-error');
  errEl.classList.add('hidden');

  try {
    await setupAdmin(username, fullName, password);
    await login(username, password);
    showMainApp();
  } catch (err) {
    errEl.textContent = err.message;
    errEl.classList.remove('hidden');
  }
}

function handleLogout() {
  logout();
  showLogin();
  document.getElementById('login-username').value = '';
  document.getElementById('login-password').value = '';
  // Reset penanda kategori agar login berikutnya memuat ulang dari database
  CONFIG._presensiTypesLoaded = false;
  CONFIG._allPresensiTypes = null;
}

/* ===== Main App ===== */
function showMainApp() {
  document.getElementById('login-view').classList.add('hidden');
  document.getElementById('main-app').classList.remove('hidden');

  const user = getCurrentUser();
  document.getElementById('user-display-name').textContent = user.full_name || user.username;
  document.getElementById('user-display-role').textContent = CONFIG.ROLES[user.role] || user.role;

  const adminNav = document.getElementById('admin-nav');
  const auditNav = document.getElementById('audit-nav');
  if (hasRole('admin')) {
    adminNav.parentElement.style.display = '';
    if (auditNav) auditNav.parentElement.style.display = '';
    // Lazy background audit badge check (non-blocking)
    setTimeout(() => refreshAuditBadge(), 1500);
  } else {
    adminNav.parentElement.style.display = 'none';
    if (auditNav) auditNav.parentElement.style.display = 'none';
  }

  document.querySelectorAll('.nav-link').forEach(link => {
    link.onclick = (e) => {
      e.preventDefault();
      switchView(link.dataset.view);
    };
  });

  document.getElementById('logout-btn').onclick = handleLogout;

  // Jaga-jaga: jika kategori belum termuat dari DB (mis. gagal saat boot/cold
  // start), muat ulang di latar belakang — dropdown di-refresh saat sukses
  if (!isDemoMode() && !CONFIG._presensiTypesLoaded) {
    loadGlobalPresensiTypes().catch(() => {});
  }

  updateSidebarPermissions();

  switchView(currentView || 'dashboard');
}

function updateSidebarPermissions() {
  const user = getCurrentUser();
  if (!user) return;
  const perms = getUserPermissions();

  // Filter all presensi type selectors on the page
  filterPresensiTypeSelectors();

  // Show/hide sidebar menu items based on user permissions
  // Only count presensi-type permissions (objects with .level), not feature toggles (booleans like _kalender_pastoral)
  const presensiPerms = Object.entries(perms).filter(([k, v]) => typeof v === 'object' && v.level);
  const hasAnyAccess = presensiPerms.some(([k, v]) => v.level !== 'none');
  const hasAnyWrite = presensiPerms.some(([k, v]) => v.level === 'write');

  const presensiLink = document.querySelector('.nav-link[data-view="presensi"]');
  const historyLink = document.querySelector('.nav-link[data-view="history"]');
  const exportLink = document.querySelector('.nav-link[data-view="export"]');

  if (presensiLink) presensiLink.parentElement.style.display = hasAnyWrite ? '' : 'none';
  if (historyLink) historyLink.parentElement.style.display = hasAnyAccess ? '' : 'none';
  if (exportLink) exportLink.parentElement.style.display = hasAnyAccess ? '' : 'none';

  // Calendar visibility: admin and pastoral by default, or users with _kalender_pastoral permission
  const calendarNav = document.getElementById('calendar-nav');
  if (calendarNav) {
    const calPerm = perms._kalender_pastoral;
    const hasCalAccess = (typeof calPerm === 'boolean') ? calPerm : (user.role === 'admin' || user.role === 'pastoral');
    calendarNav.parentElement.style.display = hasCalAccess ? '' : 'none';
  }

  // Bot Telegram & Data Audit visibility: admin utama only
  const botNav = document.getElementById('bot-nav');
  if (botNav) {
    botNav.parentElement.style.display = (user.role === 'admin') ? '' : 'none';
  }
  const auditNavEl = document.getElementById('audit-nav');
  if (auditNavEl) {
    auditNavEl.parentElement.style.display = (user.role === 'admin') ? '' : 'none';
  }

  // Calendar settings gear: admin only
  const calSettingsBtn = document.getElementById('cal-settings-btn');
  if (calSettingsBtn) {
    const hasCalAccess = (typeof perms._kalender_pastoral === 'boolean') ? perms._kalender_pastoral : (user.role === 'admin' || user.role === 'pastoral');
    calSettingsBtn.style.display = (hasCalAccess && user.role === 'admin') ? '' : 'none';
  }
}

function filterPresensiTypeSelectors() {
  const perms = getUserPermissions();
  const allowedTypes = CONFIG.PRESENSI_TYPES.filter(t => {
    const p = perms[t.value];
    const level = (typeof p === 'string') ? p : (p && p.level ? p.level : 'none');
    return level !== 'none';
  });

  // Filter all presensi type selectors
  ['presensi-type', 'history-type', 'export-type', 'dash-presensi-type'].forEach(id => {
    const select = document.getElementById(id);
    if (!select) return;
    const currentVal = select.value;
    const isAllowed = allowedTypes.find(t => t.value === currentVal);

    select.innerHTML = '';
    allowedTypes.forEach(t => {
      const opt = document.createElement('option');
      opt.value = t.value;
      opt.textContent = `${t.icon} ${t.label}`;
      select.appendChild(opt);
    });

    // Keep current selection if still allowed, otherwise switch to first
    if (isAllowed) select.value = currentVal;
    else if (allowedTypes.length > 0) select.value = allowedTypes[0].value;
  });
}

function switchView(view) {
  // Skip if already on this view (prevents re-animation when clicking active link)
  if (view === currentView) return;
  currentView = view;

  // Hide all views with transition awareness
  document.querySelectorAll('.view').forEach(v => {
    v.classList.remove('visible');
    v.classList.add('hidden');
  });

  // Show target view with smooth fade-in animation
  const targetView = document.getElementById(`view-${view}`);
  if (!targetView) return;
  targetView.classList.remove('hidden');
  // Double requestAnimationFrame ensures the browser commits the display change
  // before the visible class triggers the CSS transition
  requestAnimationFrame(() => {
    requestAnimationFrame(() => {
      targetView.classList.add('visible');
    });
  });

  // Update nav link active state
  document.querySelectorAll('.nav-link').forEach(l => l.classList.remove('active'));
  const link = document.querySelector(`.nav-link[data-view="${view}"]`);
  if (link) link.classList.add('active');

  if (view === 'dashboard') {
    if (!viewsInitialized.dashboard) {
      viewsInitialized.dashboard = true;
      initDashboard();
    } else {
      loadDashboardRefresh();
    }
  }

  if (view === 'presensi') {
    if (!viewsInitialized.presensi) {
      viewsInitialized.presensi = true;
      initPresensi();
    } else {
      loadPresensiData();
    }
  }

  if (view === 'history') {
    if (!viewsInitialized.history) {
      viewsInitialized.history = true;
      initHistory();
    } else {
      loadHistory();
    }
  }

  if (view === 'export' && !viewsInitialized.export) {
    viewsInitialized.export = true;
    initExport();
  }

  if (view === 'calendar') {
    if (!viewsInitialized.calendar) {
      viewsInitialized.calendar = true;
      initCalendar();
    }
    // Always refresh calendar settings data when visiting calendar
    initCalendarSettings();
  }

  if (view === 'audit' && hasRole('admin')) {
    if (!viewsInitialized.audit) {
      viewsInitialized.audit = true;
      initAudit();
    } else {
      loadAudit(false);
    }
  }

  if (view === 'admin' && hasRole('admin')) {
    initAdmin();
  }

  if (view === 'telegram-bot') {
    if (!viewsInitialized.bot) {
      viewsInitialized.bot = true;
      initBotView();
    }
  }
}

async function loadDashboardRefresh() {
  const btn = document.getElementById('dash-refresh');
  if (btn) btn.click();
}

window.__openPresensiFromAudit = async function({ date, presensiType, academicYear, division }) {
  switchView('presensi');
  // Wait a tick for initPresensi if first visit
  await new Promise(r => setTimeout(r, 120));
  const typeEl = document.getElementById('presensi-type');
  const yearEl = document.getElementById('presensi-year');
  const dateEl = document.getElementById('presensi-date');
  const divEl = document.getElementById('presensi-division-filter');
  if (typeEl && presensiType) typeEl.value = presensiType;
  if (yearEl && academicYear) yearEl.value = academicYear;
  if (dateEl && date) dateEl.value = date;
  await loadPresensiData();
  if (divEl && division && division !== 'all') {
    const hasOpt = [...divEl.options].some(o => o.value === division);
    if (hasOpt) {
      divEl.value = division;
      divEl.dispatchEvent(new Event('change'));
    }
  }
};

/* ===== Admin ===== */
let adminData = { years: [], employees: [], divisions: [], roles: [] };

async function initAdmin() {
  document.querySelectorAll('.admin-tab').forEach(tab => {
    tab.onclick = () => switchAdminTab(tab.dataset.adminTab);
  });

  const form = document.getElementById('add-user-form');
  form.onsubmit = handleAddUser;

  // Load roles first — needed for user permission display
  try {
    adminData.roles = await api.getRoles();
  } catch (e) {
    console.error('Failed to load roles:', e);
  }

  // Sync dynamic presensi types BEFORE rendering user list
  console.log('[Admin] Memuat tipe presensi dari API...');
  try {
    const types = await api.getPresensiTypes();
    console.log('[Admin] API getPresensiTypes response:', types ? types.length : 0, 'types', types ? types.map(t => t.type_key).join(', ') : 'null');
    if (types && types.length > 0) {
      presensiTypesData = types;
      await syncPresensiTypes();
      console.log('[Admin] Sync selesai, CONFIG.PRESENSI_TYPES now:', CONFIG.PRESENSI_TYPES.length, 'types:', CONFIG.PRESENSI_TYPES.map(t => t.value).join(', '));
      console.log('[Admin] _allPresensiTypes:', CONFIG._allPresensiTypes ? CONFIG._allPresensiTypes.length : 0, 'items');
    } else {
      console.warn('[Admin] API returned empty types, using fallback');
    }
  } catch(e) {
    console.error('[Admin] Gagal load presensi types:', e.message);
  }

  try {
    const users = await api.getUsers();
    renderUsers(users);
    document.getElementById('export-users-btn').onclick = () => exportUsersToExcel(users);
  } catch (e) {
    console.error('Failed to load users:', e);
  }

  populateRoleDropdowns();

  initAdminYears();
  initAdminDivisions();
  initAdminEmployees();
  initAdminKFStudents();
  initAdminPresensiTypes().then(() => {
    initAdminPresensiConfig();
  });
}

function switchAdminTab(tab) {
  document.querySelectorAll('.admin-tab').forEach(t => t.classList.remove('active'));
  document.querySelector(`.admin-tab[data-admin-tab="${tab}"]`).classList.add('active');
  document.querySelectorAll('.admin-tab-content').forEach(c => c.classList.add('hidden'));
  document.getElementById(`admin-tab-${tab}`).classList.remove('hidden');
}

/* --- Academic Years --- */
function initAdminYears() {
  const form = document.getElementById('add-year-form');
  form.onsubmit = handleAddYear;
  loadAdminYears();
}

async function loadAdminYears() {
  try {
    adminData.years = await api.getAcademicYears();
    renderAdminYears();
    populateEmpYearSelect();
    populateKFSYearSelect();  // Also populate KF-Siswa year dropdown
  } catch (e) {
    console.error('Failed to load years:', e);
  }
}

function renderAdminYears() {
  const tbody = document.getElementById('years-tbody');
  tbody.innerHTML = '';
  adminData.years.forEach(y => {
    const tr = document.createElement('tr');
    tr.innerHTML = `
      <td><strong>${y.year_code}</strong></td>
      <td>${y.year_label}</td>
      <td>${y.is_active ? '<span class="toggle-switch toggle-active">Aktif</span>' : '<span class="toggle-switch toggle-inactive">Nonaktif</span>'}</td>
      <td id="year-emp-count-${y.id}">...</td>
      <td><button class="btn btn-danger btn-sm" data-del-year="${y.id}">Hapus</button></td>
    `;
    tbody.appendChild(tr);
    api.getEmployees({ academicYear: y.year_label }).then(emps => {
      const el = document.getElementById(`year-emp-count-${y.id}`);
      if (el) el.textContent = emps.length;
    }).catch(() => {});
  });
  tbody.querySelectorAll('[data-del-year]').forEach(btn => {
    btn.onclick = async () => {
      if (!confirm('Hapus tahun ajaran ini beserta semua data karyawannya? Data presensi yang sudah ada tidak akan terhapus.')) return;
      try {
        await api.deleteAcademicYear(parseInt(btn.dataset.delYear));
        await loadAdminYears();
      } catch (e) {
        alert('Gagal: ' + e.message);
      }
    };
  });
}

async function handleAddYear(e) {
  e.preventDefault();
  const yearCode = document.getElementById('new-year-code').value.trim().toUpperCase();
  const yearLabel = document.getElementById('new-year-label').value.trim();
  try {
    await api.addAcademicYear(yearCode, yearLabel);
    document.getElementById('new-year-code').value = '';
    document.getElementById('new-year-label').value = '';
    await loadAdminYears();
  } catch (e) {
    alert('Gagal: ' + e.message);
  }
}

/* --- Divisions --- */
function initAdminDivisions() {
  const form = document.getElementById('add-division-form');
  form.onsubmit = handleAddDivision;
  document.getElementById('quick-add-division').onclick = handleQuickAddDivision;
  loadAdminDivisions();
}

async function loadAdminDivisions() {
  try {
    adminData.divisions = await api.getDivisions();
    renderAdminDivisions();
    populateDivisionDropdown();
  } catch (e) {
    console.error('Failed to load divisions:', e);
  }
}

function renderAdminDivisions() {
  const tbody = document.getElementById('divisions-tbody');
  tbody.innerHTML = '';
  adminData.divisions.forEach(div => {
    const tr = document.createElement('tr');
    tr.innerHTML = `
      <td>${div.name}</td>
      <td id="div-emp-count-${div.id}">...</td>
      <td>
        <div class="action-cell">
          <button class="btn btn-danger btn-sm" data-del-div="${div.id}">Hapus</button>
        </div>
      </td>
    `;
    tbody.appendChild(tr);
    api.getEmployees({ active: 'true' }).then(emps => {
      const count = emps.filter(e => e.division === div.name).length;
      const el = document.getElementById(`div-emp-count-${div.id}`);
      if (el) el.textContent = count;
    }).catch(() => {});
  });
  tbody.querySelectorAll('[data-del-div]').forEach(btn => {
    btn.onclick = async () => {
      if (!confirm('Hapus divisi ini?')) return;
      try {
        await api.deleteDivision(parseInt(btn.dataset.delDiv, 10));
        await loadAdminDivisions();
      } catch (e) {
        alert('Gagal: ' + e.message);
      }
    };
  });
  if (tbody.children.length === 0) {
    tbody.innerHTML = '<tr><td colspan="3" style="text-align:center;color:var(--text-muted);padding:20px">Belum ada divisi</td></tr>';
  }
}

function populateDivisionDropdown() {
  const select = document.getElementById('new-emp-division');
  if (!select) return;
  const current = select.value;
  select.innerHTML = '<option value="">Pilih divisi...</option>';
  adminData.divisions.forEach(d => {
    const opt = document.createElement('option');
    opt.value = d.name;
    opt.textContent = d.name;
    select.appendChild(opt);
  });
  if (current && adminData.divisions.find(d => d.name === current)) select.value = current;
}

async function handleAddDivision(e) {
  e.preventDefault();
  const name = document.getElementById('new-division-name').value.trim();
  try {
    await api.addDivision(name);
    document.getElementById('new-division-name').value = '';
    await loadAdminDivisions();
  } catch (e) {
    alert('Gagal: ' + e.message);
  }
}

async function handleQuickAddDivision() {
  const name = prompt('Nama divisi baru:');
  if (!name || !name.trim()) return;
  try {
    await api.addDivision(name.trim());
    await loadAdminDivisions();
    const select = document.getElementById('new-emp-division');
    if (select) select.value = name.trim();
  } catch (e) {
    alert('Gagal: ' + e.message);
  }
}

/* --- Employees --- */
function initAdminEmployees() {
  const form = document.getElementById('add-employee-form');
  form.onsubmit = handleAddEmployee;
  document.getElementById('emp-load').onclick = loadAdminEmployees;
  let _empSearchT; document.getElementById('emp-search').oninput = () => { clearTimeout(_empSearchT); _empSearchT = setTimeout(renderAdminEmployees, 150); };
  document.getElementById('emp-filter-active').onchange = renderAdminEmployees;
  document.getElementById('emp-import-btn').onclick = handleImportEmployees;
  document.getElementById('export-employees-btn').onclick = () => showExportColumnSelector('employees');
}

function populateEmpYearSelect() {
  const select = document.getElementById('emp-year-select');
  if (!select) return;
  select.innerHTML = '';
  adminData.years.forEach(y => {
    const opt = document.createElement('option');
    opt.value = y.id;
    opt.textContent = y.year_label;
    select.appendChild(opt);
  });
  const currentAY = getCurrentAcademicYear(adminData.years.map(y => ({ code: y.year_code, label: y.year_label })));
  const match = adminData.years.find(y => y.year_label === currentAY.label);
  if (match) select.value = match.id;
  loadAdminEmployees();
}

async function loadAdminEmployees() {
  const yearId = parseInt(document.getElementById('emp-year-select').value, 10);
  if (!yearId) return;
  const year = adminData.years.find(y => y.id === yearId);
  if (!year) return;
  try {
    adminData.employees = await api.getEmployees({ academicYear: year.year_label });
    renderAdminEmployees();
  } catch (e) {
    console.error('Failed to load employees:', e);
  }
}

function renderAdminEmployees() {
  const tbody = document.getElementById('employees-tbody');
  tbody.innerHTML = '';
  const search = (document.getElementById('emp-search').value || '').toLowerCase();
  const filter = document.getElementById('emp-filter-active').value;

  let emps = adminData.employees;

  // Get guru presensi types for dynamic toggle columns
  let guruTypes = [];
  const rawTypes = CONFIG._allPresensiTypes || CONFIG._presensiTypes || CONFIG.PRESENSI_TYPES;
  if (Array.isArray(rawTypes) && rawTypes.length > 0) {
    guruTypes = rawTypes
      .map(pt => ({
        key: pt.type_key || pt.value,
        label: pt.type_label || pt.label,
        category: pt.category
      }))
      .filter(pt => pt.category === 'guru');
  }
  // Fallback: if no guru types found, use at least the legacy 3
  if (guruTypes.length === 0) {
    guruTypes = [
      { key: 'renungan_harian', label: 'RH', category: 'guru' },
      { key: 'ibadah_mingguan', label: 'IM', category: 'guru' },
      { key: 'kanaan_fellowship_guru', label: 'KF', category: 'guru' },
    ];
  }
  console.log('[EmpTable] guruTypes:', guruTypes.map(t => t.key).join(', '), '| count:', emps.length);
  // Debug: show raw JSON & parsed active state for first employee
  if (emps.length > 0) {
    const first = emps[0];
    console.log('[EmpTable] first employee id=' + first.id + ' name=' + first.name,
      '_raw_json:', first._raw_json,
      '_presensiActive:', JSON.stringify(first._presensi_active || first._presensiActive));
  }

  // Update dynamic header colspan
  const presensiHeader = document.getElementById('emp-presensi-headers');
  if (presensiHeader) presensiHeader.setAttribute('colspan', guruTypes.length);

  if (filter === 'active') emps = emps.filter(e => {
    const pa = e._presensi_active || e._presensiActive || {};
    return guruTypes.some(t => pa[t.key] !== false);
  });
  if (filter === 'inactive') emps = emps.filter(e => {
    const pa = e._presensi_active || e._presensiActive || {};
    return !guruTypes.some(t => pa[t.key] !== false);
  });
  if (search) emps = emps.filter(e => e.name.toLowerCase().includes(search) || (e.position || '').toLowerCase().includes(search) || (e.division || '').toLowerCase().includes(search));

  document.getElementById('emp-count').textContent = `(${emps.length})`;

  emps.forEach((emp, idx) => {
    const tr = document.createElement('tr');
    const divOptions = adminData.divisions.map(d => `<option value="${d.name}" ${d.name === emp.division ? 'selected' : ''}>${d.name}</option>`).join('');
    const pa = emp._presensi_active || emp._presensiActive || {};

    const toggleColsHtml = guruTypes.map(t => {
      const isActive = pa[t.key] !== false;
      return `<td><span class="toggle-switch ${isActive ? 'toggle-active' : 'toggle-inactive'}">${isActive ? 'Aktif' : 'Nonaktif'}</span></td>`;
    }).join('');

    const actionBtnsHtml = guruTypes.map(t => {
      const isActive = pa[t.key] !== false;
      const shortLabel = (t.key || '').replace(/kanaan_fellowship_guru/i, 'KF').replace(/renungan_harian/i, 'RH').replace(/ibadah_mingguan/i, 'IM').substring(0, 8);
      return `<button type="button" class="btn btn-sm ${isActive ? 'btn-warn' : 'btn-success'}" onclick="window._toggleEmpPresensi(${emp.id},'${t.key}',${isActive ? 1 : 0},this)" data-presensi-type="${t.key}">${shortLabel}: ${isActive ? 'Off' : 'On'}</button>`;
    }).join('');

    const escName = (emp.name || '').replace(/"/g, '&quot;');
    const escPos = (emp.position || '').replace(/"/g, '&quot;');
    const escStat = (emp.employment_status || '').replace(/"/g, '&quot;');

    tr.innerHTML = `
      <td style="color:var(--text-muted);font-size:12px">${idx + 1}</td>
      <td data-editable="text" data-emp-id="${emp.id}" data-field="name">
        <span class="cell-label">${escName}</span>
        <input class="cell-input hidden" type="text" value="${escName}" />
      </td>
      <td data-editable="text" data-emp-id="${emp.id}" data-field="position">
        <span class="cell-label">${escPos || '—'}</span>
        <input class="cell-input hidden" type="text" value="${escPos}" />
      </td>
      <td class="editable-div" data-emp-id="${emp.id}" data-emp-name="${escName}">
        <span class="div-label">${emp.division || '—'}</span>
        <select class="div-select hidden" data-emp-id="${emp.id}">${divOptions}</select>
      </td>
      <td data-editable="text" data-emp-id="${emp.id}" data-field="employment_status">
        <span class="cell-label">${escStat || '—'}</span>
        <input class="cell-input hidden" type="text" value="${escStat}" />
      </td>
      ${toggleColsHtml}
      <td>
        <div class="action-cell">
          ${actionBtnsHtml}
          <button class="btn btn-danger btn-sm" data-del-emp="${emp.id}">Hapus</button>
        </div>
      </td>
    `;
    tbody.appendChild(tr);

    // Division click-to-edit (existing pattern)
    const divCell = tr.querySelector('.editable-div');
    const divLabel = divCell.querySelector('.div-label');
    const divSelect = divCell.querySelector('.div-select');

    divCell.onclick = () => {
      divLabel.classList.add('hidden');
      divSelect.classList.remove('hidden');
      divSelect.focus();
    };

    divSelect.onchange = async () => {
      const newDiv = divSelect.value;
      const oldDiv = emp.division || '—';
      if (newDiv === oldDiv) {
        divSelect.classList.add('hidden');
        divLabel.classList.remove('hidden');
        return;
      }
      const ok = confirm(`Ubah divisi "${emp.name}" dari "${oldDiv}" menjadi "${newDiv}"?`);
      if (!ok) {
        divSelect.value = oldDiv;
        divSelect.classList.add('hidden');
        divLabel.classList.remove('hidden');
        return;
      }
      try {
        await api.updateEmployee(emp.id, { name: emp.name, position: emp.position, division: newDiv, employmentStatus: emp.employment_status });
        await loadAdminEmployees();
      } catch (e) {
        alert('Gagal: ' + e.message);
        divSelect.value = oldDiv;
        divSelect.classList.add('hidden');
        divLabel.classList.remove('hidden');
      }
    };

    divSelect.onblur = () => {
      setTimeout(() => {
        divSelect.classList.add('hidden');
        divLabel.classList.remove('hidden');
      }, 200);
    };
  });

  // Wire up inline text editing (event delegation on tbody, only once)
  if (!tbody._empEditingWired) {
    tbody._empEditingWired = true;
    tbody.addEventListener('click', function onClickCell(e) {
    const cell = e.target.closest('[data-editable="text"]');
    if (!cell) return;
    // Don't open if clicking on already-open input
    if (e.target.tagName === 'INPUT') return;
    const label = cell.querySelector('.cell-label');
    const input = cell.querySelector('.cell-input');
    if (!label || !input) return;
    label.classList.add('hidden');
    input.classList.remove('hidden');
    input.focus();
    input.select();
  });

  tbody.addEventListener('keydown', function onCellKeydown(e) {
    if (e.key !== 'Enter' && e.key !== 'Escape') return;
    const input = e.target.closest('.cell-input');
    if (!input) return;
    const cell = input.closest('[data-editable="text"]');
    if (!cell) return;
    const label = cell.querySelector('.cell-label');

    if (e.key === 'Escape') {
      input.value = label.textContent;
      input.classList.add('hidden');
      label.classList.remove('hidden');
      return;
    }

    // Enter — save
    const empId = parseInt(cell.dataset.empId, 10);
    const field = cell.dataset.field;
    const newVal = input.value.trim();
    const oldVal = label.textContent;

    if (newVal === oldVal || (newVal === '' && oldVal === '—')) {
      input.classList.add('hidden');
      label.classList.remove('hidden');
      return;
    }

    const emp = adminData.employees.find(e => e.id === empId);
    if (!emp) return;

    input.disabled = true;
    const payload = {
      name: field === 'name' ? newVal : emp.name,
      position: field === 'position' ? newVal : emp.position,
      division: emp.division || '',
      employmentStatus: field === 'employment_status' ? newVal : emp.employment_status
    };

    api.updateEmployee(empId, payload).then(() => {
      loadAdminEmployees();
    }).catch(err => {
      alert('Gagal: ' + err.message);
      input.disabled = false;
      input.classList.add('hidden');
      label.classList.remove('hidden');
    });
  });

  tbody.addEventListener('blur', function onCellBlur(e) {
    const input = e.target.closest('.cell-input');
    if (!input) return;
    // Small delay so click on save doesn't cancel before save
    setTimeout(() => {
      if (document.activeElement !== input) {
        const cell = input.closest('[data-editable="text"]');
        if (cell) {
          const label = cell.querySelector('.cell-label');
          input.value = label.textContent;
          input.classList.add('hidden');
          label.classList.remove('hidden');
        }
      }
    }, 200);
  }, true);
  }

  tbody.querySelectorAll('[data-del-emp]').forEach(btn => {
    btn.onclick = async () => {
      if (!confirm('Hapus karyawan ini? Seluruh data presensi yang sudah terisi atas namanya juga akan ikut terhapus.')) return;
      try {
        await api.deleteEmployee(parseInt(btn.dataset.delEmp, 10));
        await loadAdminEmployees();
      } catch (e) {
        alert('Gagal: ' + e.message);
      }
    };
  });

  if (tbody.children.length === 0) {
    const totalCols = 6 + guruTypes.length + 1; // No+Nama+Jabatan+Divisi+Status + toggles + Aksi
    tbody.innerHTML = `<tr><td colspan="${totalCols}" style="text-align:center;color:var(--text-muted);padding:20px">Tidak ada data karyawan</td></tr>`;
  }
}

// Global toggle handler — dipanggil via onclick inline di tombol
window._toggleEmpPresensi = async function(empId, presensiType, isActive, btnEl) {
  console.log('[Toggle]', { empId, presensiType, isActive });
  if (!btnEl) return;
  btnEl.disabled = true;
  const originalText = btnEl.textContent;
  btnEl.textContent = '...';
  try {
    const result = await api.updateEmployee(empId, { togglePresensi: isActive === 0, presensiType });
    console.log('[Toggle] API response:', result);
    await loadAdminEmployees();
  } catch (e) {
    alert('Gagal: ' + e.message);
    btnEl.disabled = false;
    btnEl.textContent = originalText;
  }
};

async function handleAddEmployee(e) {
  e.preventDefault();
  const yearId = parseInt(document.getElementById('emp-year-select').value, 10);
  const name = document.getElementById('new-emp-name').value.trim();
  const position = document.getElementById('new-emp-position').value.trim();
  const division = document.getElementById('new-emp-division').value.trim();
  const employmentStatus = document.getElementById('new-emp-status').value.trim();

  try {
    await api.addEmployee({ name, position, division, employmentStatus, academicYearId: yearId });
    document.getElementById('new-emp-name').value = '';
    document.getElementById('new-emp-position').value = '';
    document.getElementById('new-emp-division').value = '';
    document.getElementById('new-emp-status').value = '';
    await loadAdminEmployees();
  } catch (e) {
    alert('Gagal: ' + e.message);
  }
}

async function handleImportEmployees() {
  const fileInput = document.getElementById('emp-import-file');
  const msgEl = document.getElementById('emp-import-msg');
  const yearId = parseInt(document.getElementById('emp-year-select').value, 10);

  if (!fileInput.files || !fileInput.files[0]) {
    msgEl.textContent = 'Pilih file Excel terlebih dahulu.';
    msgEl.classList.remove('hidden');
    return;
  }
  if (!yearId) {
    msgEl.textContent = 'Pilih tahun ajaran terlebih dahulu.';
    msgEl.classList.remove('hidden');
    return;
  }

  msgEl.textContent = 'Memproses file...';
  msgEl.classList.remove('hidden');

  try {
    const file = fileInput.files[0];
    const arrayBuffer = await file.arrayBuffer();
    const wb = XLSX.read(arrayBuffer, { type: 'array' });
    const ws = wb.Sheets[wb.SheetNames[0]];
    const rows = XLSX.utils.sheet_to_json(ws, { header: 1 });
    const employees = rows
      .filter(r => r[0] && String(r[0]).trim())
      .map(r => ({
        name: String(r[0]).trim(),
        position: String(r[1] || '').trim(),
        division: String(r[2] || '').trim(),
        employmentStatus: String(r[3] || '').trim()
      }));

    if (employees.length === 0) {
      msgEl.textContent = 'Tidak ada data valid di file Excel.';
      msgEl.style.background = '#fee2e2';
      msgEl.style.color = '#991b1b';
      return;
    }

    const result = await api.importEmployees(yearId, employees);
    msgEl.textContent = `Berhasil import ${result.count} karyawan.`;
    msgEl.style.background = '#dcfce7';
    msgEl.style.color = '#166534';
    fileInput.value = '';
    await loadAdminEmployees();
  } catch (e) {
    msgEl.textContent = 'Gagal import: ' + e.message;
    msgEl.style.background = '#fee2e2';
    msgEl.style.color = '#991b1b';
  }
}

function getRoleLabel(roleKey) {
  const role = adminData.roles.find(r => r.role_key === roleKey);
  if (role) return role.role_label;
  return CONFIG.ROLES[roleKey] || roleKey;
}

function populateRoleDropdowns() {
  const roleSelect = document.getElementById('new-user-role');
  if (roleSelect) {
    const currentVal = roleSelect.value;
    roleSelect.innerHTML = '';
    adminData.roles.forEach(r => {
      const opt = document.createElement('option');
      opt.value = r.role_key;
      opt.textContent = r.role_label;
      roleSelect.appendChild(opt);
    });
    if (currentVal && adminData.roles.find(r => r.role_key === currentVal)) {
      roleSelect.value = currentVal;
    }
  }
  renderRoles();
}

function renderRoles() {
  const tbody = document.getElementById('roles-tbody');
  if (!tbody) return;
  tbody.innerHTML = '';
  adminData.roles.forEach(r => {
    let perms = {};
    try { perms = typeof r.default_permissions === 'string' ? JSON.parse(r.default_permissions) : (r.default_permissions || {}); } catch(e) {}
    // Admin & pastoral always get full access to everything
    if (r.role_key === 'admin' || r.role_key === 'pastoral') {
      CONFIG.PRESENSI_TYPES.forEach(t => {
        if (!perms[t.value] || (typeof perms[t.value] === 'object' && perms[t.value].level === 'none')) {
          perms[t.value] = { level: 'write', divisions: [], classes: [] };
        }
      });
      perms._kalender_pastoral = true;
    }
    const permSummary = CONFIG.PRESENSI_TYPES.map(t => {
      const p = perms[t.value];
      const level = (typeof p === 'string') ? p : (p && p.level ? p.level : 'none');
      const icon = level === 'write' ? '✏️' : level === 'view' ? '👁️' : '—';
      return `<span title="${t.label}: ${CONFIG.PERMISSION_LABELS[level]}" style="font-size:13px">${icon}</span>`;
    }).join(' ');

    // Calendar access indicator for roles
    const calAccess = perms._kalender_pastoral === true;
    const calIcon = calAccess ? '📅' : '<span style="opacity:0.3">📅</span>';
    const calTitle = calAccess ? 'Kalender Pastoral: Aktif' : 'Kalender Pastoral: Nonaktif';

    const isSystem = ['admin','pastoral','guru_agama','kepala_sekolah','gereja'].includes(r.role_key);
    const tr = document.createElement('tr');
    tr.innerHTML = `
      <td><code>${r.role_key}</code></td>
      <td>${r.role_label}</td>
      <td>${permSummary} <span title="${calTitle}" style="font-size:14px;margin-left:6px">${calIcon}</span></td>
      <td>
        <div class="action-cell">
          <button class="btn btn-sm btn-info" data-edit-role-perms="${r.id}" data-role-key="${r.role_key}" data-role-label="${r.role_label}" data-perms='${JSON.stringify(perms)}'>Izin</button>
          ${isSystem ? '<span class="muted" style="font-size:11px">sistem</span>' : `<button class="btn btn-danger btn-sm" data-del-role="${r.id}">Hapus</button>`}
        </div>
      </td>
    `;
    tbody.appendChild(tr);
  });

  // Add role button
  document.getElementById('add-role-btn').onclick = async () => {
    const key = document.getElementById('new-role-key').value.trim().toLowerCase().replace(/[^a-z0-9_]/g, '_');
    const label = document.getElementById('new-role-label').value.trim();
    if (!key || !label) { alert('Isi Role Key dan Nama Role.'); return; }
    if (adminData.roles.find(r => r.role_key === key)) { alert('Role key sudah ada.'); return; }
    try {
      await api.addRole(key, label, {});
      document.getElementById('new-role-key').value = '';
      document.getElementById('new-role-label').value = '';
      adminData.roles = await api.getRoles();
      populateRoleDropdowns();
      renderRoles();
    } catch (e) { alert('Gagal: ' + e.message); }
  };

  // Delete role buttons
  tbody.querySelectorAll('[data-del-role]').forEach(btn => {
    btn.onclick = async () => {
      if (!confirm('Hapus role ini? Role hanya bisa dihapus jika tidak ada user yang menggunakannya.')) return;
      try {
        await api.deleteRole(parseInt(btn.dataset.delRole, 10));
        adminData.roles = await api.getRoles();
        populateRoleDropdowns();
        renderRoles();
      } catch (e) { alert('Gagal: ' + e.message); }
    };
  });

  // Edit role default permissions
  tbody.querySelectorAll('[data-edit-role-perms]').forEach(btn => {
    btn.onclick = () => {
      const id = parseInt(btn.dataset.editRolePerms, 10);
      let perms = {};
      try { perms = JSON.parse(btn.dataset.perms); } catch(e) {}
      const roleKey = btn.dataset.roleKey;
      showPermissionModal(id, btn.dataset.roleLabel, perms, true, roleKey);
    };
  });
}

function renderUsers(users) {
  const tbody = document.getElementById('users-tbody');
  tbody.innerHTML = '';
  const currentUserObj = getCurrentUser();
  users.forEach(u => {
    const tr = document.createElement('tr');
    let userPerms = null;
    try { userPerms = (typeof u.permissions === 'string' ? JSON.parse(u.permissions) : u.permissions); } catch(e) {}
    const roleObj = adminData.roles.find(r => r.role_key === u.role);
    let perms = {};
    if (userPerms && Object.keys(userPerms).length > 0) {
      perms = userPerms;
    } else if (roleObj && roleObj.default_permissions) {
      try { perms = typeof roleObj.default_permissions === 'string' ? JSON.parse(roleObj.default_permissions) : roleObj.default_permissions; } catch(e) {}
    }
    // Admin & pastoral always get full access to everything
    if (u.role === 'admin' || u.role === 'pastoral') {
      CONFIG.PRESENSI_TYPES.forEach(t => {
        if (!perms[t.value] || (typeof perms[t.value] === 'object' && perms[t.value].level === 'none')) {
          perms[t.value] = { level: 'write', divisions: [], classes: [] };
        }
      });
      perms._kalender_pastoral = true;
    }

    const permSummary = CONFIG.PRESENSI_TYPES.map(t => {
      const p = perms[t.value];
      const level = (typeof p === 'string') ? p : (p && p.level ? p.level : 'none');
      const icon = level === 'write' ? '✏️' : level === 'view' ? '👁️' : '—';
      const extra = (p && p.divisions && p.divisions.length > 0) ? ` (${p.divisions.length} div)` : (p && p.classes && p.classes.length > 0) ? ` (${p.classes.length} kls)` : '';
      return `<span title="${t.label}: ${CONFIG.PERMISSION_LABELS[level]}${extra}" style="font-size:13px">${icon}</span>`;
    }).join(' ');

    // Calendar access indicator
    const calAccess = perms._kalender_pastoral === true;
    const calIcon = calAccess ? '📅' : '<span style="opacity:0.3">📅</span>';
    const calTitle = calAccess ? 'Kalender Pastoral: Aktif' : 'Kalender Pastoral: Nonaktif';

    tr.innerHTML = `
      <td>${u.username}</td>
      <td>${u.full_name}</td>
      <td><span class="status-badge" style="background:var(--primary);font-size:11px">${getRoleLabel(u.role)}</span></td>
      <td>${permSummary} <span title="${calTitle}" style="font-size:14px;margin-left:6px">${calIcon}</span></td>
      <td>${u.id === currentUserObj.id ? '<span class="muted">—</span>' : `
        <div class="action-cell">
          <button class="btn btn-sm btn-info" data-edit-perms="${u.id}" data-perms='${JSON.stringify(perms)}' data-username="${u.username}" data-role="${u.role}">Izin</button>
          <button class="btn btn-danger btn-sm" data-del="${u.id}">Hapus</button>
        </div>`}
      </td>
    `;
    tbody.appendChild(tr);
  });
  tbody.querySelectorAll('[data-edit-perms]').forEach(btn => {
    btn.onclick = () => {
      const id = parseInt(btn.dataset.editPerms, 10);
      let perms = {};
      try { perms = JSON.parse(btn.dataset.perms); } catch(e) {}
      const username = btn.dataset.username;
      const userRole = btn.dataset.role || ''; // Read from data attribute
      showPermissionModal(id, username, perms, false, userRole);
    };
  });

  tbody.querySelectorAll('[data-del]').forEach(btn => {
    btn.onclick = async () => {
      if (!confirm('Hapus user ini?')) return;
      try {
        await api.deleteUser(parseInt(btn.dataset.del));
        const users = await api.getUsers();
        renderUsers(users);
      } catch (e) {
        alert('Gagal: ' + e.message);
      }
    };
  });
}

async function showPermissionModal(targetId, targetName, currentPerms, isRole = false, roleKey = null) {
  // Use admin types (all, including inactive) for permission modal
  // If _allPresensiTypes not set yet, try loading on-demand
  if (!CONFIG._allPresensiTypes || CONFIG._allPresensiTypes.length === 0) {
    console.log('[PermModal] _allPresensiTypes not set, loading on-demand...');
    try {
      const types = await api.getPresensiTypes();
      if (types && types.length > 0) {
        presensiTypesData = types;
        CONFIG._allPresensiTypes = types;
        CONFIG.PRESENSI_TYPES = types.map(pt => ({
          value: pt.type_key, label: pt.type_label,
          icon: pt.category === 'siswa' ? '🎓' : '👤',
          group: pt.category === 'siswa' ? 'Siswa' : 'Guru',
          category: pt.category
        }));
        CONFIG.PRESENSI_TYPE_LABELS = {};
        types.forEach(pt => { CONFIG.PRESENSI_TYPE_LABELS[pt.type_key] = pt.type_label; });
        console.log('[PermModal] Loaded', types.length, 'types:', types.map(t => t.type_key).join(', '));
      }
    } catch(e) { console.error('[PermModal] Failed to load types:', e.message); }
  }
  const types = getPresensiTypesForAdmin();
  console.log('[PermModal] Using', types.length, 'types:', types.map(t => t.value).join(', '));
  const levels = CONFIG.PERMISSION_LEVELS;
  const labels = CONFIG.PERMISSION_LABELS;

  // Admin & pastoral auto-get full write + calendar access
  if (roleKey === 'admin' || roleKey === 'pastoral') {
    types.forEach(t => {
      const val = currentPerms[t.value];
      if (!val || (typeof val === 'object' && val.level === 'none') || (typeof val === 'string' && val === 'none')) {
        currentPerms[t.value] = { level: 'write', divisions: [], classes: [] };
      }
    });
    currentPerms._kalender_pastoral = true;
  }

  // Normalize current permissions
  const normalized = {};
  types.forEach(t => {
    const val = currentPerms[t.value];
    if (typeof val === 'string') normalized[t.value] = { level: val, divisions: [], classes: [] };
    else if (val && typeof val === 'object') normalized[t.value] = { level: val.level || 'none', divisions: val.divisions || [], classes: val.classes || [] };
    else normalized[t.value] = { level: 'none', divisions: [], classes: [] };
  });

  // Get available divisions and classes for the filters
  const allDivisions = [...new Set(adminData.employees.map(e => e.division).filter(Boolean))].sort();
  const allClasses = [...new Set(kfsData.map(s => s.class).filter(Boolean))].sort((a,b) => a.localeCompare(b, 'id', {numeric:true}));

  let html = `<div style="width:100%;max-width:750px">
    <h3 style="margin-bottom:4px">${isRole ? 'Default Izin Role' : 'Izin Akses'}</h3>
    <p style="color:var(--text-muted);font-size:13px;margin-bottom:16px">${targetName}</p>`;

  types.forEach((t, idx) => {
    const perm = normalized[t.value];
    const isStudent = t.category === 'siswa';
    const filterItems = isStudent ? allClasses : allDivisions;
    const filterLabel = isStudent ? 'Kelas' : 'Divisi';
    const filterKey = isStudent ? 'classes' : 'divisions';

    html += `<div style="border:1px solid var(--border);border-radius:8px;padding:12px;margin-bottom:8px;background:${idx%2===0?'#f8fafc':'white'}">
      <div style="display:flex;align-items:center;justify-content:space-between;flex-wrap:wrap;gap:8px">
        <span style="font-weight:600;font-size:14px">${t.icon} ${t.label}</span>
        <div style="display:flex;gap:4px">
          ${levels.map(l => `
            <label style="cursor:pointer;padding:4px 10px;border:1px solid var(--border);border-radius:4px;font-size:12px;${perm.level===l?'background:var(--primary);color:#fff;border-color:var(--primary)':''}">
              <input type="radio" name="perm_${t.value}_level" value="${l}" ${perm.level===l?'checked':''} style="display:none" />${labels[l]}
            </label>
          `).join('')}
        </div>
      </div>
      ${filterItems.length > 0 ? `
      <div style="margin-top:8px">
        <span style="font-size:11px;color:var(--text-muted);margin-bottom:4px;display:block">Batasi ${filterLabel} (kosongkan = semua):</span>
        <div style="display:flex;gap:4px;flex-wrap:wrap" data-perm-filter="${t.value}">
          ${filterItems.map(item => {
            const selected = (perm[filterKey] || []).includes(item);
            return `<label style="cursor:pointer;padding:3px 8px;border:1px solid var(--border);border-radius:4px;font-size:11px;${selected?'background:#dbeafe;border-color:var(--primary);font-weight:600':''}">
              <input type="checkbox" value="${item}" ${selected?'checked':''} style="display:none" />${item}
            </label>`;
          }).join('')}
        </div>
      </div>` : '<div style="margin-top:4px;font-size:11px;color:var(--text-muted)">Data belum dimuat — buka tab Karyawan/Siswa dulu untuk filter.</div>'}
    </div>`;
  });

  // Calendar access toggle
  const calAccess = currentPerms._kalender_pastoral === true;
  html += `<div style="border:1px solid var(--border);border-radius:8px;padding:12px;margin-bottom:8px;background:#f0fdf4">
    <div style="display:flex;align-items:center;justify-content:space-between;flex-wrap:wrap;gap:8px">
      <span style="font-weight:600;font-size:14px">📅 Kalender Pastoral</span>
      <label style="cursor:pointer;padding:6px 14px;border:1px solid var(--border);border-radius:6px;font-size:13px;${calAccess?'background:var(--primary);color:#fff;border-color:var(--primary)':''}">
        <input type="checkbox" name="perm__kalender_pastoral" ${calAccess?'checked':''} style="display:none" />
        ${calAccess ? '✅ Aktif' : '❌ Nonaktif'}
      </label>
    </div>
    <div style="font-size:11px;color:var(--text-muted);margin-top:4px">Akses ke kalender pastoral yang menampilkan jadwal dari Google Sheets</div>
  </div>`;

  html += `<div style="display:flex;gap:8px;justify-content:flex-end;margin-top:16px">
      <button id="perm-cancel" class="btn btn-secondary btn-sm">Batal</button>
      <button id="perm-save" class="btn btn-primary btn-sm">Simpan</button>
    </div>
    <div id="perm-msg" class="info-msg hidden" style="margin-top:8px"></div>
  </div>`;

  const overlay = document.createElement('div');
  overlay.className = 'modal-overlay-dynamic';
  overlay.style.cssText = 'position:fixed;inset:0;background:rgba(0,0,0,0.5);z-index:200;display:flex;align-items:center;justify-content:center;padding:20px';
  overlay.innerHTML = `<div style="background:var(--card-bg);border-radius:12px;padding:24px;width:100%;max-width:780px;max-height:90vh;overflow-y:auto;box-shadow:0 20px 60px rgba(0,0,0,0.2)">${html}</div>`;
  document.body.appendChild(overlay);
  // Fade in overlay
  requestAnimationFrame(() => {
    requestAnimationFrame(() => {
      overlay.classList.add('open');
    });
  });

  // Click handlers for styled radio/checkbox labels
  overlay.querySelectorAll('label').forEach(label => {
    const input = label.querySelector('input');
    if (!input) return;
    label.onclick = (e) => {
      e.stopPropagation();
      if (input.type === 'radio') {
        const name = input.name;
        overlay.querySelectorAll(`input[name="${name}"]`).forEach(r => {
          r.checked = false;
          r.parentElement.style.background = '';
          r.parentElement.style.color = '';
          r.parentElement.style.borderColor = 'var(--border)';
        });
        input.checked = true;
        label.style.background = 'var(--primary)';
        label.style.color = '#fff';
        label.style.borderColor = 'var(--primary)';
      } else {
        input.checked = !input.checked;
        label.style.background = input.checked ? '#dbeafe' : '';
        label.style.borderColor = input.checked ? 'var(--primary)' : 'var(--border)';
        label.style.fontWeight = input.checked ? '600' : '';
      }
    };
  });

  // Specific handler for calendar permission label (updates text on toggle)
  const calPermLabel = overlay.querySelector('input[name="perm__kalender_pastoral"]');
  if (calPermLabel) {
    const calLabel = calPermLabel.parentElement;
    calLabel.onclick = (e) => {
      e.stopPropagation();
      const cb = calLabel.querySelector('input');
      cb.checked = !cb.checked;
      if (cb.checked) {
        calLabel.style.background = 'var(--primary)';
        calLabel.style.color = '#fff';
        calLabel.style.borderColor = 'var(--primary)';
        calLabel.innerHTML = '<input type="checkbox" name="perm__kalender_pastoral" checked style="display:none" />✅ Aktif';
      } else {
        calLabel.style.background = '';
        calLabel.style.color = '';
        calLabel.style.borderColor = 'var(--border)';
        calLabel.innerHTML = '<input type="checkbox" name="perm__kalender_pastoral" style="display:none" />❌ Nonaktif';
      }
    };
  }

  const closePermModal = () => {
    overlay.classList.remove('open');
    setTimeout(() => overlay.remove(), 250);
  };

  overlay.querySelector('#perm-cancel').onclick = closePermModal;
  overlay.querySelector('#perm-save').onclick = async () => {
    const newPerms = {};
    types.forEach(t => {
      const levelRadio = overlay.querySelector(`input[name="perm_${t.value}_level"]:checked`);
      const level = levelRadio ? levelRadio.value : 'none';
      const isStudent = t.category === 'siswa';
      const filterDiv = overlay.querySelector(`[data-perm-filter="${t.value}"]`);
      const selected = filterDiv ? [...filterDiv.querySelectorAll('input:checked')].map(cb => cb.value) : [];
      newPerms[t.value] = {
        level,
        divisions: isStudent ? [] : selected,
        classes: isStudent ? selected : []
      };
    });

    // Calendar access
    const calCheckbox = overlay.querySelector('input[name="perm__kalender_pastoral"]');
    newPerms._kalender_pastoral = calCheckbox ? calCheckbox.checked : false;
    const msgEl = overlay.querySelector('#perm-msg');
    msgEl.textContent = 'Menyimpan...';
    msgEl.classList.remove('hidden');
    msgEl.style.background = '#dbeafe'; msgEl.style.color = '#1e40af';
    try {
      if (isRole) {
        await api.updateRolePermissions(targetId, newPerms);
        adminData.roles = await api.getRoles();
        populateRoleDropdowns();
        renderRoles();
      } else {
        await api.updateUser(targetId, { permissions: newPerms });
        const users = await api.getUsers();
        renderUsers(users);
      }
      msgEl.textContent = '✅ Izin berhasil disimpan.';
      msgEl.style.background = '#dcfce7'; msgEl.style.color = '#166534';
      setTimeout(() => closePermModal(), 600);
    } catch (e) {
      msgEl.textContent = 'Gagal: ' + e.message;
      msgEl.style.background = '#fee2e2'; msgEl.style.color = '#991b1b';
    }
  };
  overlay.onclick = (e) => { if (e.target === overlay) closePermModal(); };
}

async function handleAddUser(e) {
  e.preventDefault();
  const username = document.getElementById('new-user-username').value.trim();
  const fullName = document.getElementById('new-user-fullname').value.trim();
  const password = document.getElementById('new-user-password').value;
  const role = document.getElementById('new-user-role').value;

  try {
    const roleObj = adminData.roles.find(r => r.role_key === role);
    let defaultPerms = {};
    if (roleObj && roleObj.default_permissions) {
      try { defaultPerms = typeof roleObj.default_permissions === 'string' ? JSON.parse(roleObj.default_permissions) : roleObj.default_permissions; } catch(e) {}
    }
    await api.addUser(username, fullName, password, role, defaultPerms);
    document.getElementById('new-user-username').value = '';
    document.getElementById('new-user-fullname').value = '';
    document.getElementById('new-user-password').value = '';
    const users = await api.getUsers();
    renderUsers(users);
  } catch (e) {
    alert('Gagal: ' + e.message);
  }
}

/* ===== Export Users to Excel ===== */
async function exportUsersToExcel(users) {
  const ExcelJS = window.ExcelJS;
  if (!ExcelJS) {
    alert('Library ExcelJS tidak tersedia.');
    return;
  }

  const wb = new ExcelJS.Workbook();
  wb.creator = 'Pastoral Hub SKKKR';
  wb.created = new Date();
  const ws = wb.addWorksheet('Data User', { views: [{ state: 'frozen', xSplit: 1, ySplit: 1 }] });

  // Define columns
  const statusShort = { hadir: '✏️', terlambat: '✏️', izin: '👁️', sakit: '👁️', tidak_hadir_tk: '—' };

  ws.columns = [
    { header: 'No', key: 'no', width: 5 },
    { header: 'Username', key: 'username', width: 16 },
    { header: 'Nama Lengkap', key: 'fullName', width: 28 },
    { header: 'Role', key: 'role', width: 18 },
    { header: 'Izin Presensi', key: 'permissions', width: 45 },
    { header: 'Tanggal Dibuat', key: 'createdAt', width: 20 },
  ];

  // Style header
  const headerRow = ws.getRow(1);
  headerRow.height = 28;
  headerRow.eachCell(cell => {
    cell.font = { bold: true, color: { argb: 'FFFFFFFF' }, size: 10 };
    cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FF1E40AF' } };
    cell.alignment = { horizontal: 'center', vertical: 'middle' };
    cell.border = {
      top: { style: 'thin', color: { argb: 'FF000000' } },
      bottom: { style: 'thin', color: { argb: 'FF000000' } },
    };
  });

  // Data rows
  const conifPresensiTypes = CONFIG.PRESENSI_TYPES;
  users.forEach((u, i) => {
    let perms = {};
    try { perms = typeof u.permissions === 'string' ? JSON.parse(u.permissions) : (u.permissions || {}); } catch (e) {}

    // Build permission summary text
    const permParts = conifPresensiTypes.map(t => {
      const p = perms[t.value];
      let level = (typeof p === 'string') ? p : (p && p.level ? p.level : 'none');
      const label = statusShort[level] || level;
      const extra = (p && p.divisions && p.divisions.length > 0) ? ` (${p.divisions.length} div)` :
                    (p && p.classes && p.classes.length > 0) ? ` (${p.classes.length} kls)` : '';
      return `${t.label}: ${label}${extra}`;
    }).join('; ');

    let createdAt = u.created_at || '';
    if (createdAt) {
      try {
        const d = new Date(createdAt);
        if (!isNaN(d.getTime())) {
          createdAt = `${d.getFullYear()}-${String(d.getMonth()+1).padStart(2,'0')}-${String(d.getDate()).padStart(2,'0')} ${String(d.getHours()).padStart(2,'0')}:${String(d.getMinutes()).padStart(2,'0')}`;
        }
      } catch (e) {}
    }

    const row = ws.addRow({
      no: i + 1,
      username: u.username,
      fullName: u.full_name,
      role: getRoleLabel(u.role),
      permissions: permParts || '—',
      createdAt: createdAt || '—',
    });
    row.height = 20;

    if (i % 2 === 1) {
      row.eachCell(cell => { cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFF8FAFC' } }; });
    }
    row.getCell(1).alignment = { horizontal: 'center', vertical: 'middle' };
  });

  try {
    const buffer = await wb.xlsx.writeBuffer();
    const blob = new Blob([buffer], { type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `Data_User_PastoralHub_${new Date().toISOString().split('T')[0]}.xlsx`;
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    URL.revokeObjectURL(url);
  } catch (e) {
    alert('Gagal export: ' + e.message);
  }
}

/* ===== Column definitions for export ===== */
const EXPORT_COLUMNS = {
  employees: [
    { key: 'no', label: 'No', default: true },
    { key: 'name', label: 'Nama', default: true },
    { key: 'position', label: 'Jabatan', default: true },
    { key: 'division', label: 'Divisi', default: true },
    { key: 'employment_status', label: 'Status Karyawan', default: true },
    { key: 'is_active_rh', label: 'Aktif RH', default: true },
    { key: 'is_active_im', label: 'Aktif IM', default: true },
    { key: 'is_active_kf', label: 'Aktif KF', default: true },
  ],
  kfs: [
    { key: 'no', label: 'No', default: true },
    { key: 'nis', label: 'NIS', default: true },
    { key: 'name', label: 'Nama', default: true },
    { key: 'class', label: 'Kelas', default: true },
    { key: 'gender', label: 'Gender', default: true },
    { key: 'religion', label: 'Agama', default: true },
    { key: 'is_active', label: 'Aktif', default: true },
  ],
};

/* ===== Export Column Selector Modal ===== */
let _exportResolve = null;

function showExportColumnSelector(dataType) {
  const columns = EXPORT_COLUMNS[dataType];
  if (!columns) return;

  // Get current data & filter info
  let data, filterInfo, title;
  if (dataType === 'employees') {
    const search = (document.getElementById('emp-search').value || '').toLowerCase();
    const filter = document.getElementById('emp-filter-active').value;
    let emps = adminData.employees;
    if (filter === 'active') emps = emps.filter(e => (e.is_active_rh != false || e.is_active_im != false));
    if (filter === 'inactive') emps = emps.filter(e => (e.is_active_rh == false && e.is_active_im == false));
    if (search) emps = emps.filter(e => e.name.toLowerCase().includes(search) || (e.position || '').toLowerCase().includes(search) || (e.division || '').toLowerCase().includes(search));
    data = emps;
    const filterLabel = filter === 'active' ? 'Aktif' : filter === 'inactive' ? 'Nonaktif' : 'Semua';
    filterInfo = `${emps.length} karyawan (Status: ${filterLabel})${search ? ' — Cari: "' + search + '"' : ''}`;
    title = 'Export Karyawan';
  } else if (dataType === 'kfs') {
    const search = (document.getElementById('kfs-search').value || '').toLowerCase();
    const filter = document.getElementById('kfs-filter-active').value;
    const classFilter = document.getElementById('kfs-filter-class')?.value || 'all';
    let students = kfsData;
    if (filter === 'active') students = students.filter(s => s.is_active != false);
    if (filter === 'inactive') students = students.filter(s => s.is_active == false);
    if (classFilter !== 'all') students = students.filter(s => (s.class || '') === classFilter);
    if (search) students = students.filter(s => s.name.toLowerCase().includes(search) || (s.class || '').toLowerCase().includes(search) || (s.nis || '').toLowerCase().includes(search));
    data = students;
    const filterLabel = filter === 'active' ? 'Aktif' : filter === 'inactive' ? 'Nonaktif' : 'Semua';
    const classLabel = classFilter !== 'all' ? 'Kelas: ' + classFilter : 'Semua Kelas';
    filterInfo = students.length + ' siswa (' + filterLabel + ', ' + classLabel + ')' + (search ? ' — Cari: "' + search + '"' : '');
    title = 'Export Siswa KF';
  } else return;

  // Build checkboxes
  const list = document.getElementById('export-col-list');
  list.innerHTML = columns.map(col => {
    const checked = col.default ? 'checked' : '';
    return '<label class="export-col-item">' +
      '<input type="checkbox" data-col-key="' + col.key + '" ' + checked + ' />' +
      '<span class="col-label">' + col.label + '</span>' +
      '<span class="col-key">' + col.key + '</span>' +
    '</label>';
  }).join('');

  document.getElementById('export-col-title').textContent = title;
  document.getElementById('export-col-filter-info').textContent = filterInfo;
  document.getElementById('export-col-msg').classList.add('hidden');

  // Wire up select/deselect all
  document.getElementById('export-col-select-all').onclick = () => {
    list.querySelectorAll('input[type="checkbox"]').forEach(cb => cb.checked = true);
  };
  document.getElementById('export-col-deselect-all').onclick = () => {
    list.querySelectorAll('input[type="checkbox"]').forEach(cb => cb.checked = false);
  };

  // Wire up proceed
  _exportResolve = null;
  const proceedHandler = () => {
    const selected = [];
    list.querySelectorAll('input[type="checkbox"]').forEach(cb => {
      if (cb.checked) selected.push(cb.dataset.colKey);
    });
    if (selected.length === 0) {
      const msg = document.getElementById('export-col-msg');
      msg.textContent = 'Pilih minimal satu kolom.';
      msg.className = 'info-msg';
      msg.style.background = '#fee2e2';
      msg.style.color = '#991b1b';
      msg.classList.remove('hidden');
      return;
    }
    closeExportColumnModal();
    const activeCols = columns.filter(c => selected.includes(c.key));
    doExportDataToExcel(dataType, data, activeCols);
  };

  document.getElementById('export-col-proceed').onclick = proceedHandler;

  function closeExportColumnModal() {
    document.getElementById('export-column-modal').classList.add('hidden');
  }
  document.getElementById('export-col-close').onclick = closeExportColumnModal;
  document.getElementById('export-col-cancel').onclick = closeExportColumnModal;
  document.getElementById('export-column-modal').onclick = (e) => {
    if (e.target === document.getElementById('export-column-modal')) closeExportColumnModal();
  };

  document.getElementById('export-column-modal').classList.remove('hidden');
}

/* ===== Export to Excel from data ===== */
async function doExportDataToExcel(dataType, data, columns) {
  const ExcelJS = window.ExcelJS;
  if (!ExcelJS) { alert('Library ExcelJS tidak tersedia.'); return; }

  const wb = new ExcelJS.Workbook();
  wb.creator = 'Pastoral Hub SKKKR';
  wb.created = new Date();

  const sheetName = dataType === 'employees' ? 'Karyawan' : 'Siswa KF';
  const ws = wb.addWorksheet(sheetName, { views: [{ state: 'frozen', xSplit: 1, ySplit: 1 }] });

  // Build excel columns
  const widthMap = { no: 5, name: 28, nis: 14 };
  const excelCols = columns.map(c => ({
    header: c.label,
    key: c.key,
    width: widthMap[c.key] || 16,
  }));
  ws.columns = excelCols;

  // Style header
  const headerRow = ws.getRow(1);
  headerRow.height = 26;
  headerRow.eachCell(cell => {
    cell.font = { bold: true, color: { argb: 'FFFFFFFF' }, size: 10 };
    cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FF1E40AF' } };
    cell.alignment = { horizontal: 'center', vertical: 'middle' };
  });

  // Data rows
  data.forEach((item, idx) => {
    const rowData = {};
    columns.forEach(col => {
      if (col.key === 'no') { rowData.no = idx + 1; return; }
      let val = item[col.key];
      if (col.key.startsWith('is_')) {
        val = val != false ? 'Aktif' : 'Nonaktif';
      }
      rowData[col.key] = val ?? '—';
    });
    const row = ws.addRow(rowData);
    row.height = 20;
    if (idx % 2 === 1) {
      row.eachCell(cell => { cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFF8FAFC' } }; });
    }
    row.getCell(1).alignment = { horizontal: 'center', vertical: 'middle' };
  });

  try {
    const buffer = await wb.xlsx.writeBuffer();
    const blob = new Blob([buffer], { type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    const dateStr = new Date().toISOString().split('T')[0];
    const suffix = dataType === 'employees' ? 'Karyawan' : 'Siswa_KF';
    a.download = 'Data_' + suffix + '_' + dateStr + '.xlsx';
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    URL.revokeObjectURL(url);
  } catch (e) {
    alert('Gagal export: ' + e.message);
  }
}

/* ===== Kanaan Fellowship Student Management ===== */
let kfsData = [];

let kfsInitialized = false;
function initAdminKFStudents() {
  if (kfsInitialized) return;
  kfsInitialized = true;
  document.getElementById('kfs-load').onclick = loadAdminKFStudents;
  let _kfsSearchT; document.getElementById('kfs-search').oninput = () => { clearTimeout(_kfsSearchT); _kfsSearchT = setTimeout(renderAdminKFStudents, 150); };
  document.getElementById('kfs-filter-active').onchange = renderAdminKFStudents;
  document.getElementById('kfs-filter-class').onchange = renderAdminKFStudents;
  document.getElementById('add-kfs-form').onsubmit = handleAddKFStudent;
  document.getElementById('kfs-import-btn').onclick = handleImportKFStudents;
  document.getElementById('kfs-import-siswa-folder').onclick = handleImportSiswaFolder;
  document.getElementById('export-kfs-btn').onclick = async () => {
    // Ensure KF student data is loaded before showing export modal
    if (!kfsData || kfsData.length === 0) {
      // If years aren't loaded yet, fetch them on-demand
      if (!adminData.years || adminData.years.length === 0) {
        try {
          adminData.years = await api.getAcademicYears();
        } catch (e) {
          alert('Gagal memuat data tahun ajaran: ' + e.message);
          return;
        }
      }
      // Ensure year dropdown has options and a value selected
      const yearSelect = document.getElementById('kfs-year-select');
      if (yearSelect && (!yearSelect.options.length || !yearSelect.value)) {
        // Populate dropdown without triggering auto-load (we'll load explicitly below)
        yearSelect.innerHTML = '';
        adminData.years.forEach(y => {
          const opt = document.createElement('option');
          opt.value = y.id;
          opt.textContent = y.year_label;
          yearSelect.appendChild(opt);
        });
        // Select current academic year
        const currentAY = getCurrentAcademicYear(adminData.years.map(y => ({ code: y.year_code, label: y.year_label })));
        const match = adminData.years.find(y => y.year_label === currentAY.label);
        if (match) yearSelect.value = match.id;
      }
      // Load KF student data with error handling
      try {
        await loadAdminKFStudents();
      } catch (e) {
        alert('Gagal memuat data siswa: ' + e.message);
        return;
      }
    }
    if (!kfsData || kfsData.length === 0) {
      alert('Tidak ada data siswa KF untuk tahun ajaran ini.');
      return;
    }
    showExportColumnSelector('kfs');
  };
  populateKFSYearSelect();
}

function populateKFSYearSelect() {
  const select = document.getElementById('kfs-year-select');
  if (!select) return;
  const currentVal = select.value;
  select.innerHTML = '';
  adminData.years.forEach(y => {
    const opt = document.createElement('option');
    opt.value = y.id;
    opt.textContent = y.year_label;
    select.appendChild(opt);
  });
  // Preserve selected year if still valid
  if (currentVal && adminData.years.find(y => y.id == currentVal)) {
    select.value = currentVal;
  } else {
    const currentAY = getCurrentAcademicYear(adminData.years.map(y => ({ code: y.year_code, label: y.year_label })));
    const match = adminData.years.find(y => y.year_label === currentAY.label);
    if (match) select.value = match.id;
  }
  // Auto-load if we have a valid year selected
  if (select.value) {
    loadAdminKFStudents().catch(e => console.warn('Auto-load KF students gagal:', e.message));
  }
}

async function loadAdminKFStudents() {
  const yearId = parseInt(document.getElementById('kfs-year-select').value, 10);
  if (!yearId) return false;
  const year = adminData.years.find(y => y.id === yearId);
  if (!year) return false;
  try {
    kfsData = await api.getKFStudents({ academicYear: year.label });
    renderAdminKFStudents();
    return true;
  } catch (e) {
    console.error('Failed to load KF students:', e);
    throw e; // let callers decide how to handle
  }
}

function renderAdminKFStudents() {
  const tbody = document.getElementById('kfs-tbody');
  tbody.innerHTML = '';
  const search = (document.getElementById('kfs-search').value || '').toLowerCase();
  const filter = document.getElementById('kfs-filter-active').value;
  const classFilter = document.getElementById('kfs-filter-class')?.value || 'all';

  // Populate class filter dropdown from unique classes
  populateKFSClassFilter();

  let students = kfsData;
  if (filter === 'active') students = students.filter(s => s.is_active != false);
  if (filter === 'inactive') students = students.filter(s => s.is_active == false);
  if (classFilter !== 'all') students = students.filter(s => (s.class || '') === classFilter);
  if (search) students = students.filter(s => s.name.toLowerCase().includes(search) || (s.class || '').toLowerCase().includes(search) || (s.nis || '').toLowerCase().includes(search));

  document.getElementById('kfs-count').textContent = `(${students.length})`;

  students.forEach((s, idx) => {
    const tr = document.createElement('tr');
    const isActive = s.is_active != false;
    const escName = (s.name || '').replace(/"/g, '&quot;');
    const escNis = (s.nis || '').replace(/"/g, '&quot;');
    const escClass = (s.class || '').replace(/"/g, '&quot;');
    const escReligion = (s.religion || '').replace(/"/g, '&quot;');
    const genderOptions = ['', 'L', 'P'].map(g =>
      `<option value="${g}" ${(s.gender || '') === g ? 'selected' : ''}>${g || '—'}</option>`
    ).join('');

    tr.innerHTML = `
      <td style="color:var(--text-muted);font-size:12px">${idx + 1}</td>
      <td data-editable="text" data-student-id="${s.id}" data-field="nis">
        <span class="cell-label">${escNis || '—'}</span>
        <input class="cell-input hidden" type="text" value="${escNis}" />
      </td>
      <td data-editable="text" data-student-id="${s.id}" data-field="name">
        <span class="cell-label">${escName}</span>
        <input class="cell-input hidden" type="text" value="${escName}" />
      </td>
      <td data-editable="text" data-student-id="${s.id}" data-field="class">
        <span class="cell-label">${escClass || '—'}</span>
        <input class="cell-input hidden" type="text" value="${escClass}" />
      </td>
      <td data-editable="select" data-student-id="${s.id}" data-field="gender">
        <span class="cell-label">${s.gender || '—'}</span>
        <select class="cell-select hidden">${genderOptions}</select>
      </td>
      <td data-editable="text" data-student-id="${s.id}" data-field="religion">
        <span class="cell-label">${escReligion || '—'}</span>
        <input class="cell-input hidden" type="text" value="${escReligion}" />
      </td>
      <td><span class="toggle-switch ${isActive ? 'toggle-active' : 'toggle-inactive'}">${isActive ? 'Aktif' : 'Nonaktif'}</span></td>
      <td>
        <div class="action-cell">
          <button class="btn btn-sm ${isActive ? 'btn-warn' : 'btn-success'}" data-kfs-toggle="${s.id}" data-kfs-active="${isActive ? 1 : 0}">${isActive ? 'Nonaktif' : 'Aktifkan'}</button>
          <button class="btn btn-danger btn-sm" data-kfs-del="${s.id}">Hapus</button>
        </div>
      </td>
    `;
    tbody.appendChild(tr);
  });

  tbody.querySelectorAll('[data-kfs-toggle]').forEach(btn => {
    btn.onclick = async () => {
      const id = parseInt(btn.dataset.kfsToggle, 10);
      const isActive = btn.dataset.kfsActive === '1';
      try {
        await api.updateKFStudent(id, { toggleActive: !isActive });
        await loadAdminKFStudents();
      } catch (e) { alert('Gagal: ' + e.message); }
    };
  });

  tbody.querySelectorAll('[data-kfs-del]').forEach(btn => {
    btn.onclick = async () => {
      if (!confirm('Hapus siswa ini? Data presensi Sabat Ceria yang sudah terisi atas namanya juga akan ikut terhapus.')) return;
      try {
        await api.deleteKFStudent(parseInt(btn.dataset.kfsDel, 10));
        await loadAdminKFStudents();
      } catch (e) { alert('Gagal: ' + e.message); }
    };
  });

  if (tbody.children.length === 0) {
    tbody.innerHTML = '<tr><td colspan="7" style="text-align:center;color:var(--text-muted);padding:20px">Tidak ada data siswa</td></tr>';
  }

  // Wire up inline editing for text cells (event delegation)
  if (!tbody._kfsEditingWired) {
    tbody._kfsEditingWired = true;

    tbody.addEventListener('click', function onClickCell(e) {
      const cell = e.target.closest('[data-editable]');
      if (!cell) return;
      if (e.target.tagName === 'INPUT' || e.target.tagName === 'SELECT') return;
      const label = cell.querySelector('.cell-label');
      const input = cell.querySelector('.cell-input, .cell-select');
      if (!label || !input) return;
      label.classList.add('hidden');
      input.classList.remove('hidden');
      if (input.tagName === 'INPUT') { input.focus(); input.select(); }
    });

    tbody.addEventListener('change', function onSelectChange(e) {
      const select = e.target.closest('.cell-select');
      if (!select) return;
      const cell = select.closest('[data-editable="select"]');
      if (!cell) return;
      const label = cell.querySelector('.cell-label');
      if (!label) return;
      const studentId = parseInt(cell.dataset.studentId, 10);
      const field = cell.dataset.field;
      const newVal = select.value;
      const oldVal = label.textContent;

      if (newVal === oldVal || (newVal === '' && oldVal === '—')) {
        select.classList.add('hidden');
        label.classList.remove('hidden');
        return;
      }

      const s = kfsData.find(st => st.id === studentId);
      if (!s) return;
      select.disabled = true;

      const payload = {
        nis: s.nis || '',
        name: s.name,
        studentClass: s.class || '',
        gender: field === 'gender' ? newVal : (s.gender || ''),
        religion: s.religion || ''
      };

      api.updateKFStudent(studentId, payload).then(() => {
        loadAdminKFStudents();
      }).catch(err => {
        alert('Gagal: ' + err.message);
        select.disabled = false;
        select.classList.add('hidden');
        label.classList.remove('hidden');
      });
    });

    tbody.addEventListener('keydown', function onCellKeydown(e) {
      if (e.key !== 'Enter' && e.key !== 'Escape') return;
      const input = e.target.closest('.cell-input');
      if (!input) return;
      const cell = input.closest('[data-editable="text"]');
      if (!cell) return;
      const label = cell.querySelector('.cell-label');

      if (e.key === 'Escape') {
        input.value = label.textContent;
        input.classList.add('hidden');
        label.classList.remove('hidden');
        return;
      }

      // Enter — save
      const studentId = parseInt(cell.dataset.studentId, 10);
      const field = cell.dataset.field;
      const newVal = input.value.trim();
      const oldVal = label.textContent;

      if (newVal === oldVal || (newVal === '' && oldVal === '—')) {
        input.classList.add('hidden');
        label.classList.remove('hidden');
        return;
      }

      const s = kfsData.find(st => st.id === studentId);
      if (!s) return;

      input.disabled = true;
      const payload = {
        nis: field === 'nis' ? newVal : (s.nis || ''),
        name: field === 'name' ? newVal : s.name,
        studentClass: field === 'class' ? newVal : (s.class || ''),
        gender: s.gender || '',
        religion: field === 'religion' ? newVal : (s.religion || '')
      };

      api.updateKFStudent(studentId, payload).then(() => {
        loadAdminKFStudents();
      }).catch(err => {
        alert('Gagal: ' + err.message);
        input.disabled = false;
        input.classList.add('hidden');
        label.classList.remove('hidden');
      });
    });

    tbody.addEventListener('blur', function onCellBlur(e) {
      const input = e.target.closest('.cell-input');
      if (!input) return;
      setTimeout(() => {
        if (document.activeElement !== input) {
          const cell = input.closest('[data-editable="text"]');
          if (cell) {
            const label = cell.querySelector('.cell-label');
            input.value = label.textContent;
            input.classList.add('hidden');
            label.classList.remove('hidden');
          }
        }
      }, 200);
    }, true);
  }
}

function populateKFSClassFilter() {
  const select = document.getElementById('kfs-filter-class');
  if (!select) return;
  const currentVal = select.value;
  const classes = [...new Set(kfsData.map(s => s.class).filter(Boolean))].sort(
    (a, b) => a.localeCompare(b, 'id', { numeric: true })
  );
  select.innerHTML = '<option value="all">Semua Kelas</option>';
  classes.forEach(cls => {
    const opt = document.createElement('option');
    opt.value = cls;
    opt.textContent = cls;
    select.appendChild(opt);
  });
  if (currentVal && classes.includes(currentVal)) select.value = currentVal;
}

async function handleAddKFStudent(e) {
  e.preventDefault();
  const yearId = parseInt(document.getElementById('kfs-year-select').value, 10);
  const name = document.getElementById('new-kfs-name').value.trim();
  const nis = document.getElementById('new-kfs-nis').value.trim();
  const studentClass = document.getElementById('new-kfs-class').value.trim();
  const gender = document.getElementById('new-kfs-gender').value;
  const religion = document.getElementById('new-kfs-religion').value.trim();

  try {
    await api.addKFStudent({ name, nis, studentClass, gender, religion, academicYearId: yearId });
    document.getElementById('new-kfs-name').value = '';
    document.getElementById('new-kfs-nis').value = '';
    document.getElementById('new-kfs-class').value = '';
    document.getElementById('new-kfs-gender').value = '';
    document.getElementById('new-kfs-religion').value = '';
    await loadAdminKFStudents();
  } catch (e) { alert('Gagal: ' + e.message); }
}

async function handleImportKFStudents() {
  const fileInput = document.getElementById('kfs-import-file');
  const msgEl = document.getElementById('kfs-import-msg');
  const yearId = parseInt(document.getElementById('kfs-year-select').value, 10);
  if (!fileInput.files || !fileInput.files[0]) { msgEl.textContent = 'Pilih file Excel.'; msgEl.classList.remove('hidden'); return; }
  if (!yearId) { msgEl.textContent = 'Pilih tahun ajaran.'; msgEl.classList.remove('hidden'); return; }

  msgEl.textContent = 'Memproses...';
  msgEl.classList.remove('hidden');

  try {
    const file = fileInput.files[0];
    const arrayBuffer = await file.arrayBuffer();
    const wb = XLSX.read(arrayBuffer, { type: 'array' });
    const ws = wb.Sheets[wb.SheetNames[0]];
    const rows = XLSX.utils.sheet_to_json(ws, { header: 1 }).slice(1);
    const students = rows.filter(r => r[1] && String(r[1]).trim()).map(r => ({
      nis: String(r[0] || '').trim(),
      name: String(r[1] || '').trim(),
      studentClass: String(r[2] || '').trim(),
      gender: String(r[3] || '').trim(),
      religion: String(r[4] || '').trim()
    }));
    if (students.length === 0) { msgEl.textContent = 'Tidak ada data valid.'; return; }
    const result = await api.importKFStudents(yearId, students);
    msgEl.textContent = `Berhasil import ${result.count} siswa.`;
    msgEl.style.background = '#dcfce7'; msgEl.style.color = '#166534';
    fileInput.value = '';
    await loadAdminKFStudents();
  } catch (e) { msgEl.textContent = 'Gagal: ' + e.message; msgEl.style.background = '#fee2e2'; msgEl.style.color = '#991b1b'; }
}

async function handleImportSiswaFolder() {
  const msgEl = document.getElementById('kfs-import-msg');
  const yearId = parseInt(document.getElementById('kfs-year-select').value, 10);
  if (!yearId) { msgEl.textContent = 'Pilih tahun ajaran.'; msgEl.classList.remove('hidden'); return; }

  msgEl.textContent = 'Membaca file dari folder Siswa/AY2627...';
  msgEl.classList.remove('hidden');

  const classFiles = {
    'TK A': 'TK A.xlsx', 'TK B': 'TK B.xlsx',
    '1 SD': '1 SD.xlsx', '2 SD': '2 SD.xlsx', '3 SD': '3 SD.xlsx',
    '4 SD': '4 SD.xlsx', '5 SD': '5 SD.xlsx', '6 SD': '6 SD.xlsx',
    '7 SMP': '7 SMP.xlsx', '8 SMP': '8 SMP.xlsx', '9 SMP': '9 SMP.xlsx'
  };

  let totalCount = 0;
  try {
    for (const [className, filename] of Object.entries(classFiles)) {
      try {
        const url = `./Siswa/AY2627/${encodeURIComponent(filename)}`;
        const res = await fetch(url);
        if (!res.ok) { console.warn(`Skip ${filename}: ${res.status}`); continue; }
        const arrayBuffer = await res.arrayBuffer();
        const wb = XLSX.read(arrayBuffer, { type: 'array' });
        const ws = wb.Sheets[wb.SheetNames[0]];
        const rows = XLSX.utils.sheet_to_json(ws, { header: 1 }).slice(1);
        const students = rows.filter(r => r[3] && String(r[3]).trim()).map(r => ({
          nis: String(r[1] || '').trim(),
          name: String(r[3] || '').trim(),
          studentClass: className,
          gender: String(r[6] || '').trim(),
          religion: String(r[11] || '').trim()
        }));
        if (students.length > 0) {
          const result = await api.importKFStudents(yearId, students);
          totalCount += result.count || students.length;
          msgEl.textContent = `Mengimpor ${className} (${students.length} siswa)... Total: ${totalCount}`;
        }
      } catch (e) { console.warn(`Error importing ${filename}:`, e.message); }
    }
    msgEl.textContent = `✅ Berhasil impor ${totalCount} siswa dari folder Siswa/AY2627.`;
    msgEl.style.background = '#dcfce7'; msgEl.style.color = '#166534';
    await loadAdminKFStudents();
  } catch (e) { msgEl.textContent = 'Gagal: ' + e.message; msgEl.style.background = '#fee2e2'; msgEl.style.color = '#991b1b'; }
}

/* ===== Presensi Config Management ===== */
let presensiConfigData = {};

async function initAdminPresensiConfig() {
  await loadPresensiConfig();
}

async function loadPresensiConfig() {
  try {
    presensiConfigData = {};
    const config = await api.getPresensiConfig();
    config.forEach(c => { presensiConfigData[c.presensi_type] = c.allowed_days; });
    renderPresensiConfig();
  } catch (e) {
    console.error('Failed to load presensi config:', e);
  }
}

function renderPresensiConfig() {
  const container = document.getElementById('presensi-config-list');
  if (!container) return;
  const dayShort = CONFIG.DAY_SHORT;
  const dayNames = CONFIG.DAY_NAMES;

  let html = '';
  CONFIG.PRESENSI_TYPES.forEach(t => {
    const allowed = (presensiConfigData[t.value] || '').split(',').map(Number).filter(n => !isNaN(n));
    html += `<div style="background:var(--card-bg);border:1px solid var(--border);border-radius:8px;padding:14px;margin-bottom:10px">
      <div style="font-weight:600;margin-bottom:8px">${t.icon} ${t.label}</div>
      <div style="display:flex;gap:6px;flex-wrap:wrap" data-config-type="${t.value}">`;

    dayNames.forEach((day, i) => {
      const checked = allowed.includes(i);
      html += `<label style="display:flex;align-items:center;gap:4px;padding:6px 10px;border:1px solid var(--border);border-radius:6px;cursor:pointer;font-size:13px;${checked ? 'background:#dbeafe;border-color:var(--primary);font-weight:600' : ''}">
        <input type="checkbox" value="${i}" ${checked ? 'checked' : ''} onchange="window._updatePresensiDay('${t.value}')" style="accent-color:var(--primary)" />
        ${dayShort[i]}
      </label>`;
    });

    html += `</div></div>`;
  });

  container.innerHTML = html;

  window._updatePresensiDay = async function(type) {
    const dayDiv = document.querySelector(`[data-config-type="${type}"]`);
    if (!dayDiv) return;
    const checked = [...dayDiv.querySelectorAll('input:checked')].map(cb => parseInt(cb.value));
    if (checked.length === 0) {
      alert('Minimal satu hari harus dipilih.');
      loadPresensiConfig(); return;
    }
    const allowedDays = checked.sort((a, b) => a - b).join(',');
    try {
      await api.updatePresensiConfig(type, allowedDays);
      presensiConfigData[type] = allowedDays;
      renderPresensiConfig();
    } catch (e) { alert('Gagal: ' + e.message); loadPresensiConfig(); }
  };
}

/* ===== Presensi Types Management ===== */
let presensiTypesData = [];

async function initAdminPresensiTypes() {
  document.getElementById('add-pt-btn').onclick = handleAddPresensiType;
  await loadPresensiTypes();
  // Sync CONFIG.PRESENSI_TYPES with dynamic types
  await syncPresensiTypes();
}

async function loadPresensiTypes() {
  try {
    presensiTypesData = await api.getPresensiTypes();
    renderPresensiTypesTable();
  } catch(e) { console.error('Failed to load presensi types:', e); }
}

function renderPresensiTypesTable() {
  const tbody = document.getElementById('presensi-types-tbody');
  if (!tbody) return;
  tbody.innerHTML = '';
  presensiTypesData.forEach(pt => {
    const tr = document.createElement('tr');
    const catIcon = pt.category === 'siswa' ? '🎓' : '👤';
    const isActive = pt.is_active != false;
    tr.innerHTML = `
      <td><code>${pt.type_key}</code></td>
      <td>${pt.type_label}</td>
      <td>${catIcon} ${pt.category === 'siswa' ? 'Siswa' : 'Guru'}</td>
      <td><button class="btn btn-sm toggle-btn ${isActive ? 'toggle-active-btn' : 'toggle-inactive-btn'}" data-toggle-pt="${pt.id}" data-active="${isActive ? 1 : 0}">${isActive ? 'Aktif' : 'Nonaktif'}</button></td>
      <td><button class="btn btn-danger btn-sm" data-del-pt="${pt.id}">Hapus</button></td>
    `;
    tbody.appendChild(tr);
  });

  // Toggle handlers
  tbody.querySelectorAll('[data-toggle-pt]').forEach(btn => {
    btn.onclick = async () => {
      const id = parseInt(btn.dataset.togglePt, 10);
      const isActive = btn.dataset.active === '1';
      try {
        await api.togglePresensiType(id, !isActive);
        await loadPresensiTypes();
        await syncPresensiTypes();
        await loadPresensiConfig();
        await loadGlobalPresensiTypes(); // Refresh CONFIG.PRESENSI_TYPES for dropdowns
        // Re-render user list with updated types
        try { const users = await api.getUsers(); renderUsers(users); renderRoles(); } catch(e) {}
        if (typeof filterPresensiTypeSelectors === 'function') filterPresensiTypeSelectors();
      } catch(e) { alert('Gagal: ' + e.message); }
    };
  });

  // Delete handlers
  tbody.querySelectorAll('[data-del-pt]').forEach(btn => {
    btn.onclick = async () => {
      if (!confirm('Hapus kategori presensi ini?')) return;
      try {
        await api.deletePresensiType(parseInt(btn.dataset.delPt, 10));
        await loadPresensiTypes();
        await syncPresensiTypes();
        await loadPresensiConfig();
        await loadGlobalPresensiTypes();
        // Re-render user list with updated types
        try { const users = await api.getUsers(); renderUsers(users); renderRoles(); } catch(e) {}
        if (typeof filterPresensiTypeSelectors === 'function') filterPresensiTypeSelectors();
      } catch(e) { alert('Gagal: ' + e.message); }
    };
  });
}

async function handleAddPresensiType() {
  const key = document.getElementById('new-pt-key').value.trim().toLowerCase().replace(/[^a-z0-9_]/g, '_');
  const label = document.getElementById('new-pt-label').value.trim();
  const category = document.getElementById('new-pt-category').value;
  if (!key || !label) { alert('Isi Key dan Nama.'); return; }
  try {
    await api.addPresensiType(key, label, category);
    document.getElementById('new-pt-key').value = '';
    document.getElementById('new-pt-label').value = '';
    await loadPresensiTypes();
    await syncPresensiTypes();
    // Reload config and re-render — now includes new type
    await loadPresensiConfig();
    // Re-render user list with new types
    try {
      const users = await api.getUsers();
      renderUsers(users);
      renderRoles();
    } catch(e) {}
    // Also refresh all presensi type selectors on other pages
    if (typeof filterPresensiTypeSelectors === 'function') filterPresensiTypeSelectors();
  } catch(e) { alert('Gagal: ' + e.message); }
}

async function syncPresensiTypes() {
  // Update CONFIG.PRESENSI_TYPES dynamically from API data (all types for admin)
  if (presensiTypesData.length > 0) {
    CONFIG._allPresensiTypes = presensiTypesData;
    const allTypes = presensiTypesData.map(pt => ({
      value: pt.type_key, label: pt.type_label,
      icon: pt.category === 'siswa' ? '🎓' : '👤',
      group: pt.category === 'siswa' ? 'Siswa' : 'Guru',
      category: pt.category,
      is_active: pt.is_active
    }));
    CONFIG._presensiTypes = allTypes;
    CONFIG.PRESENSI_TYPES = allTypes; // Admin context: show all
    CONFIG.PRESENSI_TYPE_LABELS = {};
    presensiTypesData.forEach(pt => { CONFIG.PRESENSI_TYPE_LABELS[pt.type_key] = pt.type_label; });
    // Also update PERMISSION_DEFAULTS for new types
    presensiTypesData.forEach(pt => {
      if (!(pt.type_key in CONFIG.PERMISSION_DEFAULTS)) {
        CONFIG.PERMISSION_DEFAULTS[pt.type_key] = { level: 'write', divisions: [], classes: [] };
      }
    });
  }
}

/* ===== Calendar Config Management (Admin) ===== */
let calendarConfigData = [];
let _colEditorConfigId = null;
let _colEditorData = [];

/** Init calendar settings panel (gear icon on calendar page) */
function initCalendarSettings() {
  const btn = document.getElementById('cal-settings-btn');
  if (!btn) return;
  if (!btn._wired) {
    btn._wired = true;
    document.getElementById('cal-settings-btn').onclick = () => {
      document.getElementById('cal-settings-overlay').classList.add('open');
      loadCalendarConfigTable();
    };
    document.getElementById('cal-settings-close').onclick = () => {
      document.getElementById('cal-settings-overlay').classList.remove('open');
    };
    document.getElementById('cal-settings-overlay').onclick = (e) => {
      if (e.target === document.getElementById('cal-settings-overlay')) {
        document.getElementById('cal-settings-overlay').classList.remove('open');
      }
    };
    document.getElementById('cal-set-add-btn').onclick = handleAddCalendarConfig;
    // Column editor modal buttons (open via 📋 Kolom button in table)
    document.getElementById('cal-col-editor-close').onclick = closeColumnEditor;
    document.getElementById('cal-col-cancel').onclick = closeColumnEditor;
    document.getElementById('cal-col-save').onclick = saveColumnEditor;
    document.getElementById('cal-col-add-row').onclick = addColumnEditorRow;
    document.getElementById('cal-col-detect').onclick = detectColumnHeaders;
    document.getElementById('cal-column-editor-modal').onclick = (e) => {
      if (e.target === document.getElementById('cal-column-editor-modal')) closeColumnEditor();
    };
    // Notes format toolbar
    document.querySelectorAll('.notes-fmt-btn').forEach(b => {
      b.onmousedown = (e) => {
        e.preventDefault();
        document.getElementById('cal-col-notes').focus();
        document.execCommand(b.dataset.fmt, false, null);
      };
    });
  }
  loadCalendarConfigTable();
}

function initAdminCalendarConfig() {
  
  // Column editor modal buttons
  document.getElementById('cal-col-editor-close').onclick = closeColumnEditor;
  document.getElementById('cal-col-cancel').onclick = closeColumnEditor;
  document.getElementById('cal-col-save').onclick = saveColumnEditor;
  document.getElementById('cal-col-add-row').onclick = addColumnEditorRow;
  document.getElementById('cal-col-detect').onclick = detectColumnHeaders;
  document.getElementById('cal-column-editor-modal').onclick = (e) => {
    if (e.target === document.getElementById('cal-column-editor-modal')) closeColumnEditor();
  };
  // Notes format toolbar — target #cal-col-notes
  document.querySelectorAll('.notes-fmt-btn').forEach(btn => {
    btn.onmousedown = (e) => {
      e.preventDefault();
      document.getElementById('cal-col-notes').focus();
      document.execCommand(btn.dataset.fmt, false, null);
    };
  });
  loadCalendarConfigTable();
}

async function loadCalendarConfigTable() {
  try {
    calendarConfigData = await api.getCalendarConfig('') || [];
  } catch (e) {
    calendarConfigData = [];
    console.error('Failed to load calendar config:', e);
  }
  renderCalendarConfigTable();
}

function renderCalendarConfigTable() {
  const tbody = document.getElementById('cal-set-tbody');
  if (!tbody) return;
  tbody.innerHTML = '';
  calendarConfigData.forEach(c => {
    const tr = document.createElement('tr');
    tr.innerHTML = `
      <td><code>${c.academic_year}</code></td>
      <td><code style="font-size:11px">${c.sheet_key}</code></td>
      <td>${c.sheet_label}</td>
      <td><code style="font-size:10px">${c.sheet_id.substring(0, 12)}...</code></td>
      <td>${c.gid || '0'}</td>
      <td><span style="display:inline-block;width:16px;height:16px;border-radius:50%;background:${c.color};vertical-align:middle"></span></td>
      <td style="white-space:nowrap">
        <button class="btn btn-sm btn-secondary" data-edit-cols="${c.id}" title="Atur kolom sheet">📋 Kolom</button>
        <button class="btn btn-danger btn-sm" data-del-cal="${c.id}">Hapus</button>
      </td>
    `;
    tbody.appendChild(tr);
  });
  // Wire up column edit buttons
  tbody.querySelectorAll('[data-edit-cols]').forEach(btn => {
    btn.onclick = () => openColumnEditor(parseInt(btn.dataset.editCols, 10));
  });
  tbody.querySelectorAll('[data-del-cal]').forEach(btn => {
    btn.onclick = async () => {
      if (!confirm('Hapus konfigurasi kalender ini?')) return;
      try {
        await api.deleteCalendarConfig(parseInt(btn.dataset.delCal, 10));
        await loadCalendarConfigTable();
      } catch (e) { alert('Gagal: ' + e.message); }
    };
  });
  if (tbody.children.length === 0) {
    tbody.innerHTML = '<tr><td colspan="8" style="text-align:center;color:var(--text-muted);padding:20px">Belum ada konfigurasi — gunakan default dari sistem</td></tr>';
  }
}

async function handleAddCalendarConfig() {
  const academicYear = document.getElementById('cal-set-ay').value.trim();
  const sheetKey = document.getElementById('cal-set-key').value.trim().toLowerCase().replace(/[^a-z0-9_]/g, '_');
  const sheetLabel = document.getElementById('cal-set-label').value.trim();
  const sheetId = document.getElementById('cal-set-sheetid').value.trim();
  const gid = document.getElementById('cal-set-gid').value.trim() || '0';
  const color = document.getElementById('cal-set-color').value;

  if (!academicYear || !sheetKey || !sheetLabel || !sheetId) {
    alert('Isi Tahun Ajaran, Key, Label, dan Google Sheet ID.');
    return;
  }
  try {
    await api.saveCalendarConfig({ academicYear, sheetKey, sheetLabel, sheetId, gid, color, sortOrder: calendarConfigData.length + 1 });
    document.getElementById('cal-set-ay').value = '';
    document.getElementById('cal-set-key').value = '';
    document.getElementById('cal-set-label').value = '';
    document.getElementById('cal-set-sheetid').value = '';
    document.getElementById('cal-set-gid').value = '0';
    await loadCalendarConfigTable();
  } catch (e) { alert('Gagal: ' + e.message); }
}

/* ===== Column Editor Modal ===== */
function openColumnEditor(configId) {
  const config = calendarConfigData.find(c => c.id === configId);
  if (!config) return;
  _colEditorConfigId = configId;

  let cols = [];
  try { if (config.column_config) cols = JSON.parse(config.column_config); } catch (e) {}
  _colEditorData = cols.length > 0 ? cols : [];

  document.getElementById('cal-col-editor-title').textContent = `📋 Atur Kolom — ${config.sheet_label}`;
  document.getElementById('cal-col-editor-info').textContent = `Key: ${config.sheet_key} | Tahun: ${config.academic_year}`;
  renderColumnEditorList();
  // Load notes
  const notesEl = document.getElementById('cal-col-notes');
  if (notesEl) notesEl.innerHTML = config.notes || '';
  document.getElementById('cal-col-msg').classList.add('hidden');
  document.getElementById('cal-column-editor-modal').classList.remove('hidden');
}

function closeColumnEditor() {
  _colEditorConfigId = null;
  _colEditorData = [];
  document.getElementById('cal-column-editor-modal').classList.add('hidden');
  document.getElementById('cal-col-notes').innerHTML = '';
}

function renderColumnEditorList() {
  const container = document.getElementById('cal-col-editor-list');
  if (!container) return;

  if (_colEditorData.length === 0) {
    container.innerHTML = '<p class="muted" style="padding:20px;text-align:center">Belum ada kolom. Klik <strong>+ Tambah Kolom</strong> untuk menambah, atau <strong>Deteksi Otomatis</strong> untuk membaca header dari sheet.</p>';
    return;
  }

  container.innerHTML = _colEditorData.map((col, i) => {
    const labelEsc = String(col.label || '').replace(/"/g, '&quot;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
    return `<div class="col-editor-row" style="display:flex;align-items:center;gap:6px;padding:8px;border:1px solid var(--border);border-radius:6px;margin-bottom:6px;background:var(--bg)">
      <span style="font-size:11px;color:var(--text-muted);min-width:20px">${i + 1}</span>
      <input type="number" class="col-idx" value="${col.idx}" min="0" max="99" style="width:48px;padding:4px;border:1px solid var(--border);border-radius:4px;font-size:12px;font-family:monospace" placeholder="Idx" />
      <input type="text" class="col-label" value="${labelEsc}" style="flex:1;min-width:80px;padding:4px;border:1px solid var(--border);border-radius:4px;font-size:12px" placeholder="Nama kolom" />
      <select class="col-type" style="width:100px;padding:4px;border:1px solid var(--border);border-radius:4px;font-size:12px">
        <option value="ignore" ${col.type === 'ignore' ? 'selected' : ''}>Ignore</option>
        <option value="date" ${col.type === 'date' ? 'selected' : ''}>📅 Date</option>
        <option value="text" ${col.type === 'text' ? 'selected' : ''}>📝 Text</option>
        <option value="link" ${col.type === 'link' ? 'selected' : ''}>🔗 Link</option>
      </select>
      <input type="number" class="col-group" value="${col.group || 0}" min="0" max="99" style="width:38px;padding:4px;border:1px solid var(--border);border-radius:4px;font-size:12px;font-family:monospace" placeholder="Grp" title="Grup (0=tidak, >0=sub-event)" />
      <input type="text" class="col-notes" value="${(col.notes || '').replace(/"/g,'&quot;').replace(/</g,'&lt;')}" style="width:60px;padding:4px;border:1px solid var(--border);border-radius:4px;font-size:11px;font-family:monospace" placeholder="Notes" title="Keterangan grup ini" />
      <label title="Short label" style="display:flex;align-items:center;gap:2px;font-size:11px;cursor:pointer;white-space:nowrap">
        <input type="checkbox" class="col-short" ${col.short ? 'checked' : ''} /> S
      </label>
      <label title="Tampil di Kalender" style="display:flex;align-items:center;gap:2px;font-size:11px;cursor:pointer;white-space:nowrap">
        <input type="checkbox" class="col-show-cal" ${col.show_calendar !== false ? 'checked' : ''} /> 📅
      </label>
      <label title="Tampil di Telegram Bot" style="display:flex;align-items:center;gap:2px;font-size:11px;cursor:pointer;white-space:nowrap">
        <input type="checkbox" class="col-show-bot" ${(col.show_bot !== undefined ? col.show_bot : !!col.short) ? 'checked' : ''} /> 📱
      </label>
      <button class="btn btn-danger btn-sm col-del-btn" type="button" title="Hapus kolom" style="padding:2px 6px;font-size:14px;line-height:1">✕</button>
    </div>`;
  }).join('');

  // Wire up delete buttons
  container.querySelectorAll('.col-del-btn').forEach((btn, i) => {
    btn.onclick = () => {
      _colEditorData.splice(i, 1);
      renderColumnEditorList();
    };
  });
}

function addColumnEditorRow() {
  const nextIdx = _colEditorData.length > 0 ? Math.max(..._colEditorData.map(c => c.idx)) + 1 : 0;
  _colEditorData.push({ idx: nextIdx, label: `Kolom ${nextIdx + 1}`, type: 'text' });
  renderColumnEditorList();
}

async function detectColumnHeaders() {
  const config = calendarConfigData.find(c => c.id === _colEditorConfigId);
  if (!config) return;
  const msgEl = document.getElementById('cal-col-msg');
  msgEl.textContent = 'Mengambil header kolom...';
  msgEl.className = 'info-msg';
  msgEl.style.background = '#dbeafe';
  msgEl.style.color = '#1e40af';
  msgEl.classList.remove('hidden');

  try {
    const data = await api.getCalendarSchedules(config.sheet_id, config.gid || '0');
    if (data && data.columns && data.columns.length > 0) {
      _colEditorData = data.columns.map((label, idx) => {
        const lower = (label || '').toLowerCase();
        let type = 'text';
        if (/^(no\.|#|no|nomor|urut)$/i.test(lower)) type = 'ignore';
        else if (/hari|tanggal|date/i.test(lower)) type = 'date';
        const short = type === 'date' || type === 'text';
        return { idx, label: label || `Kolom ${idx + 1}`, type, short: short && type !== 'ignore' };
      });
      renderColumnEditorList();
      msgEl.textContent = `✅ Berhasil mendeteksi ${data.columns.length} kolom.`;
      msgEl.style.background = '#dcfce7';
      msgEl.style.color = '#166534';
    } else {
      msgEl.textContent = 'Gagal membaca data sheet. Pastikan sheet dapat diakses.';
      msgEl.style.background = '#fee2e2';
      msgEl.style.color = '#991b1b';
    }
  } catch (e) {
    msgEl.textContent = 'Gagal: ' + (e.message || 'Coba lagi');
    msgEl.style.background = '#fee2e2';
    msgEl.style.color = '#991b1b';
  }
}

async function saveColumnEditor() {
  const msgEl = document.getElementById('cal-col-msg');
  // Collect data from form
  const rows = document.querySelectorAll('#cal-col-editor-list .col-editor-row');
  const columnConfig = [];
  rows.forEach(row => {
    const idx = parseInt(row.querySelector('.col-idx').value, 10);
    const label = row.querySelector('.col-label').value.trim();
    const type = row.querySelector('.col-type').value;
    const short = row.querySelector('.col-short')?.checked || false;
    const group = parseInt(row.querySelector('.col-group').value, 10) || 0;
    const notes = (row.querySelector('.col-notes')?.value || '').trim();
    const showCal = row.querySelector('.col-show-cal')?.checked !== false;
    const showBot = row.querySelector('.col-show-bot')?.checked !== false;
    if (label) {
      const col = { idx, label, type };
      if (short) col.short = true;
      if (group > 0) col.group = group;
      if (notes) col.notes = notes;
      if (!showCal) col.show_calendar = false;
      col.show_bot = showBot;
      columnConfig.push(col);
    }
  });

  if (columnConfig.length === 0) {
    msgEl.textContent = 'Minimal satu kolom harus diisi.';
    msgEl.className = 'info-msg';
    msgEl.style.background = '#fee2e2';
    msgEl.style.color = '#991b1b';
    msgEl.classList.remove('hidden');
    return;
  }

  // Validate: must have a date column
  if (!columnConfig.some(c => c.type === 'date')) {
    msgEl.textContent = 'Harus ada minimal satu kolom bertipe Date sebagai sumber tanggal.';
    msgEl.className = 'info-msg';
    msgEl.style.background = '#fee2e2';
    msgEl.style.color = '#991b1b';
    msgEl.classList.remove('hidden');
    return;
  }

  msgEl.textContent = 'Menyimpan...';
  msgEl.className = 'info-msg';
  msgEl.style.background = '#dbeafe';
  msgEl.style.color = '#1e40af';
  msgEl.classList.remove('hidden');

  try {
    const notesEl = document.getElementById('cal-col-notes');
    const notes = (notesEl.innerHTML === '<br>' || !notesEl.innerHTML.trim()) ? '' : notesEl.innerHTML;
    await api.updateCalendarColumns(_colEditorConfigId, columnConfig, notes);
    msgEl.textContent = '✅ Konfigurasi kolom berhasil disimpan.';
    msgEl.style.background = '#dcfce7';
    msgEl.style.color = '#166534';
    // Update local data
    const config = calendarConfigData.find(c => c.id === _colEditorConfigId);
    if (config) {
      config.column_config = JSON.stringify(columnConfig);
      config.notes = notes;
    }
    // Reload calendar config so notes appear immediately (without page refresh)
    reloadCalendarConfig().catch(e => console.warn('Calendar reload after column save:', e.message));
    setTimeout(() => closeColumnEditor(), 1200);
  } catch (e) {
    msgEl.textContent = 'Gagal: ' + (e.message || 'Coba lagi');
    msgEl.style.background = '#fee2e2';
    msgEl.style.color = '#991b1b';
  }
}

/* ===== Telegram + WhatsApp Bot Management ===== */
let botGroupsData = [];
let waSession = null;
let waPollTimer = null;
let _editingBotGroupId = null;
let botAccessData = [];

function initBotView() {
  document.getElementById('bot-groups-reload').onclick = loadBotGroups;
  document.getElementById('bot-groups-sync').onclick = handleBotSync;
  document.getElementById('bot-group-add-btn').onclick = () => openBotGroupModal();
  document.getElementById('bot-group-modal-close').onclick = closeBotGroupModal;
  document.getElementById('bot-group-modal-cancel').onclick = closeBotGroupModal;
  document.getElementById('bot-group-modal-save').onclick = handleBotGroupSave;
  document.getElementById('bot-group-modal').onclick = (e) => {
    if (e.target === document.getElementById('bot-group-modal')) closeBotGroupModal();
  };
  document.getElementById('bot-platform-filter').onchange = renderBotGroups;
  document.getElementById('wa-refresh').onclick = loadWaStatus;
  document.getElementById('bot-access-add').onclick = handleBotAccessAdd;
  document.getElementById('bot-group-platform').onchange = applyBotPlatformUI;
  document.getElementById('bot-group-wa-select').onchange = (e) => {
    if (e.target.value) document.getElementById('bot-group-chatid').value = e.target.value;
  };
  loadBotGroups();
  loadWaStatus();
  loadBotAccess();
}

async function loadWaStatus() {
  const line = document.getElementById('wa-status-line');
  const wrap = document.getElementById('wa-qr-wrap');
  const img = document.getElementById('wa-qr-img');
  try {
    waSession = await api.getWhatsappStatus();
  } catch (e) {
    waSession = null;
  }
  if (!line) return;
  const s = waSession || {};
  const map = {
    ready: '✅ Terhubung' + (s.number ? ' sebagai +' + s.number : ''),
    qr: '📷 Menunggu scan QR',
    starting: '⏳ Menyiapkan WhatsApp...',
    authenticated: '⏳ Sesi tersimpan, memuat...',
    disconnected: '⚠️ Terputus',
    auth_failure: '❌ Login gagal',
    error: '❌ Error',
    not_configured: 'ℹ️ Bridge WhatsApp belum berjalan'
  };
  line.textContent = map[s.status] || ('Status: ' + (s.status || 'tidak diketahui'));
  if (s.message) line.textContent += ' — ' + s.message;
  if (s.updatedAt) line.textContent += ' (update ' + new Date(s.updatedAt).toLocaleString('id-ID') + ')';
  if (s.status === 'qr' && s.qr) {
    img.src = s.qr;
    wrap.classList.remove('hidden');
  } else {
    wrap.classList.add('hidden');
  }
  // Selama belum terhubung, QR di panel ikut berganti otomatis.
  clearTimeout(waPollTimer);
  const view = document.getElementById('view-telegram-bot');
  const visible = view && view.offsetParent !== null;
  if (visible && ['qr', 'starting', 'authenticated'].includes(s.status)) {
    waPollTimer = setTimeout(loadWaStatus, 5000);
  }
}

async function loadBotAccess() {
  try { botAccessData = await api.getBotAccess() || []; } catch (e) { botAccessData = []; }
  renderBotAccess();
}

function botAccessNotice(text, isError) {
  const el = document.getElementById('bot-access-msg');
  if (!el) return;
  el.textContent = text;
  el.classList.remove('hidden');
  el.style.color = isError ? '#c0392b' : '#1e8449';
  clearTimeout(el._t);
  el._t = setTimeout(() => el.classList.add('hidden'), 4000);
}

function renderBotAccess() {
  const tbody = document.getElementById('bot-access-tbody');
  if (!tbody) return;
  tbody.innerHTML = '';
  if (!botAccessData.length) {
    const tr = document.createElement('tr');
    const td = document.createElement('td');
    td.colSpan = 4;
    td.className = 'muted';
    td.style.textAlign = 'center';
    td.style.padding = '12px';
    td.textContent = 'Belum ada nomor terdaftar.';
    tr.appendChild(td);
    tbody.appendChild(tr);
    return;
  }
  botAccessData.forEach(a => {
    const phone = String(a.phone || '');
    const enabled = a.is_enabled == 1 || a.is_enabled === true;
    const tr = document.createElement('tr');

    const tdPhone = document.createElement('td');
    tdPhone.style.fontFamily = 'monospace';
    tdPhone.textContent = '+' + phone;
    const tdLabel = document.createElement('td');
    tdLabel.textContent = a.label || '-';
    const tdStatus = document.createElement('td');
    tdStatus.textContent = enabled ? '✅ Aktif' : '⛔ Nonaktif';
    const tdAksi = document.createElement('td');

    const btn = document.createElement('button');
    btn.className = 'btn btn-sm btn-secondary';
    btn.textContent = enabled ? 'Nonaktifkan' : 'Aktifkan';
    btn.onclick = async () => {
      try { await api.updateBotAccess(a.id, { isEnabled: !enabled }); loadBotAccess(); }
      catch (e) { botAccessNotice(e.message || 'Gagal mengubah akses', true); }
    };

    const del = document.createElement('button');
    del.className = 'btn btn-sm btn-secondary';
    del.textContent = 'Hapus';
    del.style.marginLeft = '4px';
    del.onclick = async () => {
      if (!confirm('Hapus akses untuk nomor +' + phone + '?')) return;
      try { await api.deleteBotAccess(a.id); loadBotAccess(); }
      catch (e) { botAccessNotice(e.message || 'Gagal menghapus akses', true); }
    };

    tdAksi.append(btn, del);
    tr.append(tdPhone, tdLabel, tdStatus, tdAksi);
    tbody.appendChild(tr);
  });
}

async function handleBotAccessAdd() {
  const phoneEl = document.getElementById('bot-access-phone');
  const labelEl = document.getElementById('bot-access-label');
  const phone = (phoneEl.value || '').trim();
  const label = (labelEl.value || '').trim();
  if (!phone) { botAccessNotice('Nomor wajib diisi.', true); return; }
  try {
    const r = await api.addBotAccess({ phone, label });
    botAccessNotice('Nomor +' + (r.phone || phone) + ' ditambahkan.');
    phoneEl.value = ''; labelEl.value = '';
    loadBotAccess();
  } catch (e) {
    botAccessNotice(e.message || 'Gagal menambah akses', true);
  }
}

function applyBotPlatformUI() {
  const platform = document.getElementById('bot-group-platform').value;
  const waWrap = document.getElementById('bot-wa-group-wrap');
  const chatIdInput = document.getElementById('bot-group-chatid');
  if (platform === 'whatsapp') {
    chatIdInput.placeholder = '1203630...@g.us';
    waWrap.style.display = '';
    const sel = document.getElementById('bot-group-wa-select');
    const groups = (waSession && waSession.groups) || [];
    sel.innerHTML = '<option value="">— pilih grup —</option>' +
      groups.map(g => `<option value="${g.id}">${(g.name || '(tanpa nama)')} — ${g.id}</option>`).join('');
  } else {
    chatIdInput.placeholder = '-1001234567890';
    waWrap.style.display = 'none';
  }
}

async function loadBotGroups() {
  try {
    botGroupsData = await api.getBotGroups() || [];
  } catch (e) { botGroupsData = []; }
  renderBotGroups();
}

function renderBotGroups() {
  const tbody = document.getElementById('bot-groups-tbody');
  if (!tbody) return;
  tbody.innerHTML = '';
  const platformFilter = document.getElementById('bot-platform-filter')?.value || '';
  botGroupsData.forEach(g => {
    if (String(g.chat_id) === '_sheets') return; // doc konfigurasi sheet, bukan grup
    const plat = (g.platform || 'telegram').toLowerCase();
    if (platformFilter && plat !== platformFilter) return;
    const platLabel = plat === 'whatsapp' ? '📱 WhatsApp' : '✈️ Telegram';
    const isEnabled = g.is_enabled == true;
    const timeStr = `${String(g.announce_hour || 13).padStart(2, '0')}:${String(g.announce_minute || 0).padStart(2, '0')} WIB`;
    let activeSched = [];
    if (g.active_schedules) {
      try { activeSched = JSON.parse(g.active_schedules); } catch (e) {}
    }
    const schedLabel = activeSched.length ? activeSched.map(s => s.replace(/_/g, ' ').replace(/\b\w/g, c => c.toUpperCase()).substring(0, 12)).join(', ') : 'Semua';
    const tr = document.createElement('tr');
    tr.innerHTML = `
      <td style="font-size:12px;white-space:nowrap">${platLabel}</td>
      <td><code style="font-size:11px">${g.chat_id}</code></td>
      <td>${g.group_name || '—'}</td>
      <td><span class="toggle-switch ${isEnabled ? 'toggle-active' : 'toggle-inactive'}">${isEnabled ? 'Aktif' : 'Nonaktif'}</span></td>
      <td>${timeStr}</td>
      <td style="font-size:11px;color:var(--text-muted);max-width:120px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap" title="${schedLabel}">${schedLabel}</td>
      <td style="font-size:12px;color:var(--text-muted)">${g.last_sent_date || '—'}</td>
      <td style="white-space:nowrap">
        <button class="btn btn-sm btn-secondary" data-bot-edit="${g.id}">✏️</button>
        <button class="btn btn-sm ${isEnabled ? 'btn-warn' : 'btn-success'}" data-bot-toggle="${g.id}" data-bot-enabled="${isEnabled ? 1 : 0}">${isEnabled ? 'Nonaktif' : 'Aktifkan'}</button>
        <button class="btn btn-danger btn-sm" data-bot-del="${g.id}">🗑</button>
      </td>
    `;
    tbody.appendChild(tr);
  });

  tbody.querySelectorAll('[data-bot-edit]').forEach(btn => {
    btn.onclick = () => {
      const g = botGroupsData.find(x => x.id == btn.dataset.botEdit);
      if (g) openBotGroupModal(g);
    };
  });
  tbody.querySelectorAll('[data-bot-toggle]').forEach(btn => {
    btn.onclick = async () => {
      const id = parseInt(btn.dataset.botToggle, 10);
      const nowEnabled = btn.dataset.botEnabled === '1';
      try {
        await api.updateBotGroup(id, { isEnabled: !nowEnabled });
        await loadBotGroups();
      } catch (e) { alert('Gagal: ' + e.message); }
    };
  });
  tbody.querySelectorAll('[data-bot-del]').forEach(btn => {
    btn.onclick = async () => {
      if (!confirm('Hapus grup ini?')) return;
      try {
        await api.deleteBotGroup(parseInt(btn.dataset.botDel, 10));
        await loadBotGroups();
      } catch (e) { alert('Gagal: ' + e.message); }
    };
  });
  if (tbody.children.length === 0) {
    tbody.innerHTML = '<tr><td colspan="8" style="text-align:center;color:var(--text-muted);padding:20px">Belum ada grup. Tambah grup Telegram atau WhatsApp.</td></tr>';
  }
}

/** Available schedule types for bot */
const BOT_SCHEDULE_TYPES = [
  { key: 'renungan_harian_siswa', label: '📖 Renungan Harian Siswa' },
  { key: 'renungan_harian_guru', label: '📖 Renungan Harian Guru/Karyawan' },
  { key: 'ibadah_mingguan_siswa', label: '⛪ Ibadah Mingguan Siswa' },
  { key: 'ibadah_mingguan_karyawan', label: '🙏 Ibadah Mingguan Karyawan' },
  { key: 'komsel_karyawan', label: '🤝 Komsel Karyawan' },
  { key: 'custom_event', label: '⭐ Event Khusus' },
];

/** Sync groups from Firestore (bot's database) */
async function handleBotSync() {
  const btn = document.getElementById('bot-groups-sync');
  const originalText = btn.textContent;
  btn.disabled = true;
  btn.textContent = '⏳ Sync...';
  try {
    const result = await api.syncBotGroups();
    const msg = result.firestoreAvailable
      ? `✅ Sync selesai: ${result.imported} grup diimport.`
      : `⚠️ Firestore tidak dapat diakses. Pastikan Service Account memiliki akses. (${result.imported} grup terproses)`;
    alert(msg);
    await loadBotGroups();
  } catch (e) {
    alert('Gagal sync: ' + e.message);
  } finally {
    btn.disabled = false;
    btn.textContent = originalText;
  }
}

function openBotGroupModal(group) {
  _editingBotGroupId = group ? group.id : null;
  const platform = (group && group.platform) || 'telegram';
  document.getElementById('bot-group-platform').value = platform;
  document.getElementById('bot-group-modal-title').textContent = group ? '✏️ Edit Grup' : 'Tambah Grup';
  document.getElementById('bot-group-chatid').value = group ? group.chat_id : '';
  document.getElementById('bot-group-chatid').readOnly = !!group;
  document.getElementById('bot-group-name').value = group ? (group.group_name || '') : '';
  document.getElementById('bot-group-hour').value = group ? (group.announce_hour || 13) : 13;
  document.getElementById('bot-group-minute').value = group ? (group.announce_minute || 0) : 0;
  document.getElementById('bot-group-enabled').checked = group ? (group.is_enabled != false) : true;
  document.getElementById('bot-group-notes').value = group ? (group.notes || '') : '';
  document.getElementById('bot-group-modal-msg').classList.add('hidden');

  // Populate schedule checkboxes
  let activeSched = [];
  if (group && group.active_schedules) {
    try { activeSched = JSON.parse(group.active_schedules); } catch (e) {}
  }
  const schedulesContainer = document.getElementById('bot-group-schedules');
  if (schedulesContainer) {
    const allChecked = !activeSched || activeSched.length === 0;
    schedulesContainer.innerHTML = BOT_SCHEDULE_TYPES.map(st => {
      const checked = allChecked || activeSched.includes(st.key);
      return `<label class="day-check-label" style="margin:0"><input type="checkbox" class="bot-sched-cb" value="${st.key}" ${checked ? 'checked' : ''} /> ${st.label}</label>`;
    }).join('');
  }

  document.getElementById('bot-group-modal').classList.remove('hidden');
  applyBotPlatformUI();
}

function closeBotGroupModal() {
  _editingBotGroupId = null;
  document.getElementById('bot-group-modal').classList.add('hidden');
}

async function handleBotGroupSave() {
  const msgEl = document.getElementById('bot-group-modal-msg');
  const platform = document.getElementById('bot-group-platform').value === 'whatsapp' ? 'whatsapp' : 'telegram';
  const waPick = document.getElementById('bot-group-wa-select').value;
  const chatId = (document.getElementById('bot-group-chatid').value.trim() || (platform === 'whatsapp' ? waPick : ''));
  const groupName = document.getElementById('bot-group-name').value.trim();
  const announceHour = parseInt(document.getElementById('bot-group-hour').value, 10) || 13;
  const announceMinute = parseInt(document.getElementById('bot-group-minute').value, 10) || 0;
  const isEnabled = document.getElementById('bot-group-enabled').checked;
  const activeSchedules = [...document.querySelectorAll('.bot-sched-cb:checked')].map(cb => cb.value);
  const notes = document.getElementById('bot-group-notes').value.trim();

  if (!chatId) {
    msgEl.textContent = 'Chat ID wajib diisi.';
    msgEl.className = 'info-msg'; msgEl.style.background = '#fee2e2'; msgEl.style.color = '#991b1b';
    msgEl.classList.remove('hidden'); return;
  }

  msgEl.textContent = 'Menyimpan...';
  msgEl.className = 'info-msg'; msgEl.style.background = '#dbeafe'; msgEl.style.color = '#1e40af';
  msgEl.classList.remove('hidden');

  try {
    if (_editingBotGroupId) {
      await api.updateBotGroup(_editingBotGroupId, { groupName, announceHour, announceMinute, isEnabled, activeSchedules, notes, platform });
    } else {
      await api.saveBotGroup({ chatId, groupName, announceHour, announceMinute, isEnabled, activeSchedules, notes, platform });
    }
    msgEl.textContent = '✅ Grup berhasil disimpan.';
    msgEl.style.background = '#dcfce7'; msgEl.style.color = '#166534';
    await loadBotGroups();
    setTimeout(() => closeBotGroupModal(), 1000);
  } catch (e) {
    msgEl.textContent = 'Gagal: ' + e.message;
    msgEl.style.background = '#fee2e2'; msgEl.style.color = '#991b1b';
  }
}
