import { api, clearApiCache } from './api.js?v=20270101c';
import { CONFIG } from './config.js';
import { hasRole } from './auth.js';
import { getAvailableYears, getCurrentAcademicYear, loadKaryawanData } from './data-loader.js';

let auditYears = [];
let auditIssues = [];
let auditSummary = null;
let auditRunning = false;
let auditFilterTimer = null;

function normName(str) {
  return String(str || '').trim().replace(/\s+/g, ' ').toLowerCase();
}

function normGroup(str) {
  return String(str || '').trim().replace(/\s+/g, ' ');
}

function escapeHtml(str) {
  return String(str || '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function formatDateID(isoDate) {
  if (!isoDate) return '—';
  const parts = String(isoDate).slice(0, 10).split('-');
  if (parts.length !== 3) return isoDate;
  const d = new Date(Number(parts[0]), Number(parts[1]) - 1, Number(parts[2]));
  if (isNaN(d.getTime())) return isoDate;
  const dayName = CONFIG.DAY_SHORT[d.getDay()] || '';
  return `${dayName}, ${parts[2]}/${parts[1]}/${parts[0]}`;
}

function getDayOfWeek(isoDate) {
  const parts = String(isoDate || '').slice(0, 10).split('-');
  if (parts.length !== 3) return -1;
  const d = new Date(Number(parts[0]), Number(parts[1]) - 1, Number(parts[2]));
  return isNaN(d.getTime()) ? -1 : d.getDay();
}

function fmtLocalDate(d) {
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

function getDateRangePreset(days) {
  const end = new Date();
  const endStr = fmtLocalDate(end);
  if (!days || days === 'all') return { start: '', end: '' };
  const start = new Date();
  start.setDate(start.getDate() - Number(days));
  return { start: fmtLocalDate(start), end: endStr };
}

/**
 * Normalize /api/presensi-config response:
 * Worker returns Array<{ presensi_type, allowed_days: "1,2,3,4,5" }>,
 * while unit tests may pass { renungan_harian: [1,2,3,4,5] }.
 */
export function normalizePresensiConfig(raw) {
  const out = {};
  if (Array.isArray(raw)) {
    for (const c of raw) {
      if (!c || !c.presensi_type) continue;
      if (Array.isArray(c.allowed_days)) {
        out[c.presensi_type] = c.allowed_days.map(Number).filter(n => !isNaN(n));
      } else {
        out[c.presensi_type] = String(c.allowed_days || '')
          .split(',')
          .map(s => s.trim())
          .filter(Boolean)
          .map(Number)
          .filter(n => !isNaN(n));
      }
    }
  } else if (raw && typeof raw === 'object') {
    for (const [k, v] of Object.entries(raw)) {
      if (Array.isArray(v)) {
        out[k] = v.map(Number).filter(n => !isNaN(n));
      } else if (typeof v === 'string') {
        out[k] = v.split(',').map(s => s.trim()).filter(Boolean).map(Number).filter(n => !isNaN(n));
      }
    }
  }
  return out;
}

/**
 * Pure audit analysis engine (100% read-only).
 * Detects:
 * 1. missing_division (critical): On a date where >=1 division/class has input, another active division/class has 0 input.
 * 2. partial_division (warning): Division/class has input on that date, but recorded < active master count.
 * 3. off_schedule (warning): Attendance recorded on a weekday not in allowedDays config.
 * 4. master_mismatch (info): Record name not found in active master list or division differs/empty.
 * 5. duplicate_name (warning): Multiple records for same normalized name on same date & category.
 */
export function runAuditAnalysis({
  records = [],
  masterByType = {},
  presensiConfig = {},
  typesMeta = [],
  validStatuses = null
}) {
  const issues = [];
  const typeMap = new Map(typesMeta.map(t => [t.value, t]));
  const statusSet = new Set(validStatuses || CONFIG.ATTENDANCE_STATUSES.map(s => s.value));
  const allowedDaysMap = normalizePresensiConfig(presensiConfig);

  // Group records by (presensiType -> date -> list)
  const byTypeDate = new Map();
  const uniqueDates = new Set();
  const countsByType = {};
  let minDate = '';
  let maxDate = '';

  for (const r of records) {
    const pType = r.presensi_type || 'renungan_harian';
    const date = String(r.attendance_date || '').slice(0, 10);
    if (!date) continue;
    uniqueDates.add(date);
    if (!minDate || date < minDate) minDate = date;
    if (!maxDate || date > maxDate) maxDate = date;
    countsByType[pType] = (countsByType[pType] || 0) + 1;
    if (!byTypeDate.has(pType)) byTypeDate.set(pType, new Map());
    const dateMap = byTypeDate.get(pType);
    if (!dateMap.has(date)) dateMap.set(date, []);
    dateMap.get(date).push(r);
  }

  let totalDateTypeChecks = 0;
  let cleanDateTypeChecks = 0;

  for (const [pType, dateMap] of byTypeDate.entries()) {
    const meta = typeMap.get(pType) || {
      value: pType,
      label: CONFIG.PRESENSI_TYPE_LABELS[pType] || pType,
      icon: '📋',
      category: CONFIG.isSiswaType(pType) ? 'siswa' : 'guru'
    };
    const isSiswa = meta.category === 'siswa' || CONFIG.isSiswaType(pType);
    const groupNoun = isSiswa ? 'Kelas' : 'Jenjang/Divisi';

    const masterList = masterByType[pType] || [];
    const expectedGroups = new Map(); // groupName -> [{ norm, name }]
    const masterByNorm = new Map();

    for (const m of masterList) {
      const grp = normGroup(m.division) || 'Tanpa Divisi';
      const nn = normName(m.name);
      if (!nn) continue;
      masterByNorm.set(nn, { name: m.name, group: grp });
      if (!expectedGroups.has(grp)) expectedGroups.set(grp, []);
      expectedGroups.get(grp).push({ norm: nn, name: m.name });
    }

    const expectedGroupNames = [...expectedGroups.keys()].sort((a, b) => a.localeCompare(b, 'id'));
    const allowedDays = Array.isArray(allowedDaysMap[pType]) && allowedDaysMap[pType].length > 0
      ? allowedDaysMap[pType]
      : null;

    const sortedDates = [...dateMap.keys()].sort((a, b) => b.localeCompare(a));

    for (const date of sortedDates) {
      const dayRecs = dateMap.get(date);
      totalDateTypeChecks++;
      let dateHasIssue = false;

      const seenNormCount = new Map();
      const recordedByGroup = new Map(); // group -> Set(norm)
      const unknownNames = [];
      const divisionDiffs = [];
      const invalidStatusNames = [];

      for (const r of dayRecs) {
        const nn = normName(r.employee_name);
        seenNormCount.set(nn, (seenNormCount.get(nn) || 0) + 1);

        if (r.status && !statusSet.has(r.status)) {
          invalidStatusNames.push(`${r.employee_name} (${r.status})`);
        }

        const masterEntry = masterByNorm.get(nn);
        const recGroup = normGroup(r.employee_division);
        const effectiveGroup = masterEntry ? masterEntry.group : (recGroup || 'Tanpa Divisi');

        if (!recordedByGroup.has(effectiveGroup)) recordedByGroup.set(effectiveGroup, new Set());
        recordedByGroup.get(effectiveGroup).add(nn);

        if (masterList.length > 0) {
          if (!masterEntry) {
            unknownNames.push(r.employee_name);
          } else if (!recGroup) {
            divisionDiffs.push(`${r.employee_name} (divisi kosong, master: ${masterEntry.group})`);
          } else if (recGroup.toLowerCase() !== masterEntry.group.toLowerCase()) {
            divisionDiffs.push(`${r.employee_name} (record: ${recGroup} vs master: ${masterEntry.group})`);
          }
        }
      }

      // 1. Duplicate normalized name warning
      const dupes = [...seenNormCount.entries()].filter(([, cnt]) => cnt > 1);
      if (dupes.length > 0) {
        dateHasIssue = true;
        issues.push({
          id: `dup|${pType}|${date}`,
          severity: 'warning',
          kind: 'duplicate_name',
          kindLabel: 'Duplikat Nama',
          date,
          presensiType: pType,
          presensiLabel: meta.label,
          presensiIcon: meta.icon || '📋',
          groupNoun,
          title: `${dupes.length} nama terduplikasi pada hari yang sama`,
          summary: dupes.slice(0, 5).map(([n, c]) => `${n} (${c}x)`).join(', '),
          missingGroups: [],
          partialGroups: [],
          completeGroups: [],
          details: dupes.map(([n, c]) => `${n} tercatat ${c} kali`),
          actionDivision: 'all'
        });
      }

      // 2. Missing & partial divisions/classes across active master groups
      if (expectedGroupNames.length > 0) {
        const missingGroups = [];
        const partialGroups = [];
        const completeGroups = [];

        for (const grp of expectedGroupNames) {
          const members = expectedGroups.get(grp);
          const recSet = recordedByGroup.get(grp) || new Set();
          const matchedCount = members.filter(m => recSet.has(m.norm)).length;
          const missingMembers = members.filter(m => !recSet.has(m.norm)).map(m => m.name);

          if (matchedCount === 0) {
            missingGroups.push({ group: grp, recorded: 0, total: members.length, missingNames: missingMembers });
          } else if (matchedCount < members.length) {
            partialGroups.push({ group: grp, recorded: matchedCount, total: members.length, missingNames: missingMembers });
          } else {
            completeGroups.push({ group: grp, recorded: matchedCount, total: members.length });
          }
        }

        if (missingGroups.length > 0) {
          dateHasIssue = true;
          const firstMissing = missingGroups[0].group;
          issues.push({
            id: `miss|${pType}|${date}`,
            severity: 'critical',
            kind: 'missing_division',
            kindLabel: `${groupNoun} Belum Diinput`,
            date,
            presensiType: pType,
            presensiLabel: meta.label,
            presensiIcon: meta.icon || '📋',
            groupNoun,
            title: `${missingGroups.length} dari ${expectedGroupNames.length} ${groupNoun.toLowerCase()} belum ada input`,
            summary: `Belum diinput: ${missingGroups.map(g => `${g.group} (0/${g.total})`).join(', ')}`,
            missingGroups,
            partialGroups,
            completeGroups,
            details: [
              ...missingGroups.map(g => `Kosong — ${g.group}: 0/${g.total} belum diinput`),
              ...partialGroups.map(g => `Parsial — ${g.group}: ${g.recorded}/${g.total} (kurang: ${g.missingNames.slice(0, 4).join(', ')}${g.missingNames.length > 4 ? ` +${g.missingNames.length - 4}` : ''})`)
            ],
            actionDivision: firstMissing
          });
        } else if (partialGroups.length > 0) {
          dateHasIssue = true;
          const firstPartial = partialGroups[0].group;
          issues.push({
            id: `part|${pType}|${date}`,
            severity: 'warning',
            kind: 'partial_division',
            kindLabel: 'Input Belum Lengkap',
            date,
            presensiType: pType,
            presensiLabel: meta.label,
            presensiIcon: meta.icon || '📋',
            groupNoun,
            title: `${partialGroups.length} ${groupNoun.toLowerCase()} terinput sebagian`,
            summary: partialGroups.map(g => `${g.group} (${g.recorded}/${g.total})`).join(', '),
            missingGroups: [],
            partialGroups,
            completeGroups,
            details: partialGroups.map(g => `${g.group} (${g.recorded}/${g.total}) — belum diinput: ${g.missingNames.slice(0, 5).join(', ')}${g.missingNames.length > 5 ? ` +${g.missingNames.length - 5} lainnya` : ''}`),
            actionDivision: firstPartial
          });
        }
      }

      // 3. Off-schedule weekday
      const dow = getDayOfWeek(date);
      if (allowedDays && dow >= 0 && !allowedDays.includes(dow)) {
        dateHasIssue = true;
        const allowedLabels = allowedDays.map(d => CONFIG.DAY_NAMES[d] || d).join(', ');
        issues.push({
          id: `sched|${pType}|${date}`,
          severity: 'warning',
          kind: 'off_schedule',
          kindLabel: 'Di Luar Jadwal',
          date,
          presensiType: pType,
          presensiLabel: meta.label,
          presensiIcon: meta.icon || '📋',
          groupNoun,
          title: `Input pada hari ${CONFIG.DAY_NAMES[dow]} (${dayRecs.length} record)`,
          summary: `Jadwal aktif ${meta.label}: ${allowedLabels}`,
          missingGroups: [],
          partialGroups: [],
          completeGroups: [],
          details: [`Tercatat ${dayRecs.length} record pada hari ${CONFIG.DAY_NAMES[dow]}, sementara hari yang diizinkan adalah: ${allowedLabels}.`],
          actionDivision: 'all'
        });
      }

      // 4. Master data mismatch or invalid status
      if (unknownNames.length > 0 || divisionDiffs.length > 0 || invalidStatusNames.length > 0) {
        const parts = [];
        const details = [];
        if (unknownNames.length > 0) {
          parts.push(`${unknownNames.length} tidak di master aktif`);
          details.push(`Tidak ada / nonaktif di master: ${unknownNames.slice(0, 6).join(', ')}${unknownNames.length > 6 ? ` +${unknownNames.length - 6} lainnya` : ''}`);
        }
        if (divisionDiffs.length > 0) {
          parts.push(`${divisionDiffs.length} divisi berbeda/kosong`);
          details.push(...divisionDiffs.slice(0, 6));
          if (divisionDiffs.length > 6) details.push(`+${divisionDiffs.length - 6} lainnya`);
        }
        if (invalidStatusNames.length > 0) {
          parts.push(`${invalidStatusNames.length} status tidak standar`);
          details.push(`Status tidak dikenal: ${invalidStatusNames.slice(0, 5).join(', ')}`);
        }
        issues.push({
          id: `mast|${pType}|${date}`,
          severity: invalidStatusNames.length > 0 ? 'warning' : 'info',
          kind: 'master_mismatch',
          kindLabel: 'Master Data',
          date,
          presensiType: pType,
          presensiLabel: meta.label,
          presensiIcon: meta.icon || '📋',
          groupNoun,
          title: `Ketidaksesuaian master data (${parts.join(', ')})`,
          summary: parts.join(' • '),
          missingGroups: [],
          partialGroups: [],
          completeGroups: [],
          details,
          actionDivision: 'all'
        });
      }

      if (!dateHasIssue) cleanDateTypeChecks++;
    }
  }

  const sevRank = { critical: 0, warning: 1, info: 2 };
  issues.sort((a, b) => {
    const sr = (sevRank[a.severity] ?? 9) - (sevRank[b.severity] ?? 9);
    if (sr !== 0) return sr;
    return b.date.localeCompare(a.date);
  });

  const criticalCount = issues.filter(i => i.severity === 'critical').length;
  const warningCount = issues.filter(i => i.severity === 'warning').length;
  const infoCount = issues.filter(i => i.severity === 'info').length;
  const score = totalDateTypeChecks > 0 ? Math.round((cleanDateTypeChecks / totalDateTypeChecks) * 100) : null;

  return {
    issues,
    summary: {
      totalRecords: records.length,
      auditedDates: uniqueDates.size,
      totalChecks: totalDateTypeChecks,
      cleanChecks: cleanDateTypeChecks,
      criticalCount,
      warningCount,
      infoCount,
      score,
      minDate,
      maxDate,
      countsByType
    }
  };
}

function updateSidebarBadge(summary) {
  const badge = document.getElementById('audit-nav-badge');
  if (!badge) return;
  const alertCount = (summary?.criticalCount || 0) + (summary?.warningCount || 0);
  if (alertCount > 0) {
    badge.textContent = alertCount > 99 ? '99+' : String(alertCount);
    badge.classList.remove('hidden');
    badge.classList.toggle('badge-critical', (summary?.criticalCount || 0) > 0);
  } else {
    badge.classList.add('hidden');
  }
}

async function fetchAndAnalyze({ yearLabel, typeFilter, startDate, endDate }) {
  const yearObj = auditYears.find(y => y.label === yearLabel) || auditYears[0];

  const attParams = { academicYear: yearLabel };
  if (startDate) attParams.startDate = startDate;
  if (endDate) attParams.endDate = endDate;
  if (typeFilter && typeFilter !== 'all') attParams.presensiType = typeFilter;

  const [recordsRaw, presensiConfigRaw] = await Promise.all([
    api.getAttendance(attParams),
    api.getPresensiConfig().catch(() => [])
  ]);

  const records = Array.isArray(recordsRaw) ? recordsRaw : [];

  // Collect all presensi types to load master data for: configured + any type present in records
  const typeKeysSet = new Set();
  if (typeFilter && typeFilter !== 'all') {
    typeKeysSet.add(typeFilter);
  } else {
    CONFIG.PRESENSI_TYPES.forEach(t => typeKeysSet.add(t.value));
    records.forEach(r => typeKeysSet.add(r.presensi_type || 'renungan_harian'));
  }
  const typeKeys = [...typeKeysSet];

  const masterLists = await Promise.all(
    typeKeys.map(tKey => yearObj ? loadKaryawanData(yearObj, tKey).catch(() => []) : Promise.resolve([]))
  );

  const masterByType = {};
  typeKeys.forEach((tKey, idx) => {
    masterByType[tKey] = masterLists[idx] || [];
  });

  return runAuditAnalysis({
    records,
    masterByType,
    presensiConfig: presensiConfigRaw,
    typesMeta: CONFIG.PRESENSI_TYPES
  });
}

export async function refreshAuditBadge() {
  if (!hasRole('admin')) return;
  try {
    if (!auditYears.length) auditYears = await getAvailableYears();
    const curYear = getCurrentAcademicYear(auditYears);
    if (!curYear) return;
    // Scan full current academic year so holiday gaps never hide real issues
    const { summary } = await fetchAndAnalyze({
      yearLabel: curYear.label,
      typeFilter: 'all',
      startDate: '',
      endDate: ''
    });
    updateSidebarBadge(summary);
  } catch {
    // Non-blocking background badge check
  }
}

function populateAuditTypeDropdown() {
  const typeSel = document.getElementById('audit-type');
  if (!typeSel) return;
  const prev = typeSel.value || 'all';
  typeSel.innerHTML = '<option value="all">Semua Kategori</option>';
  CONFIG.PRESENSI_TYPES.forEach(t => {
    const opt = document.createElement('option');
    opt.value = t.value;
    opt.textContent = `${t.icon || '📋'} ${t.label}`;
    typeSel.appendChild(opt);
  });
  if ([...typeSel.options].some(o => o.value === prev)) typeSel.value = prev;
}

export async function initAudit() {
  if (!hasRole('admin')) return;

  auditYears = await getAvailableYears();
  const curYear = getCurrentAcademicYear(auditYears);

  const yearSel = document.getElementById('audit-year');
  if (yearSel) {
    yearSel.innerHTML = '';
    auditYears.forEach(y => {
      const opt = document.createElement('option');
      opt.value = y.label;
      opt.textContent = y.label;
      if (curYear && y.label === curYear.label) opt.selected = true;
      yearSel.appendChild(opt);
    });
  }

  populateAuditTypeDropdown();

  // Default to full academic year ("Semua") so real inconsistencies are immediately detected
  const startInput = document.getElementById('audit-start-date');
  const endInput = document.getElementById('audit-end-date');
  if (startInput) startInput.value = '';
  if (endInput) endInput.value = '';

  document.querySelectorAll('.audit-preset-btn').forEach(btn => {
    btn.classList.toggle('active', btn.dataset.days === 'all');
    btn.onclick = () => {
      document.querySelectorAll('.audit-preset-btn').forEach(b => b.classList.remove('active'));
      btn.classList.add('active');
      const preset = getDateRangePreset(btn.dataset.days);
      if (startInput) startInput.value = preset.start;
      if (endInput) endInput.value = preset.end;
      loadAudit(false);
    };
  });

  ['audit-year', 'audit-type', 'audit-start-date', 'audit-end-date'].forEach(id => {
    const el = document.getElementById(id);
    if (el) el.onchange = () => loadAudit(false);
  });

  ['audit-severity-filter', 'audit-kind-filter'].forEach(id => {
    const el = document.getElementById(id);
    if (el) el.onchange = renderAuditList;
  });

  const searchInput = document.getElementById('audit-search');
  if (searchInput) {
    searchInput.oninput = () => {
      clearTimeout(auditFilterTimer);
      auditFilterTimer = setTimeout(renderAuditList, 150);
    };
  }

  const refreshBtn = document.getElementById('audit-refresh');
  if (refreshBtn) refreshBtn.onclick = () => loadAudit(true);

  const exportBtn = document.getElementById('audit-export-csv');
  if (exportBtn) exportBtn.onclick = exportAuditCSV;

  await loadAudit(false);
}

export async function loadAudit(forceFresh = false) {
  if (!hasRole('admin') || auditRunning) return;
  auditRunning = true;

  const listEl = document.getElementById('audit-list');
  const statusEl = document.getElementById('audit-status-bar');
  if (listEl) listEl.innerHTML = '<div class="audit-empty">Memindai konsistensi data presensi...</div>';

  try {
    if (forceFresh) clearApiCache();
    populateAuditTypeDropdown();

    const yearLabel = document.getElementById('audit-year')?.value || '';
    const typeFilter = document.getElementById('audit-type')?.value || 'all';
    const startDate = document.getElementById('audit-start-date')?.value || '';
    const endDate = document.getElementById('audit-end-date')?.value || '';

    const { issues, summary } = await fetchAndAnalyze({ yearLabel, typeFilter, startDate, endDate });
    auditIssues = issues;
    auditSummary = summary;

    renderAuditSummary(summary);
    updateSidebarBadge(summary);
    renderAuditList();

    if (statusEl) {
      const spanInfo = summary.minDate && summary.maxDate
        ? ` • Rentang data: ${formatDateID(summary.minDate)} s/d ${formatDateID(summary.maxDate)}`
        : '';
      statusEl.textContent = `Terakhir dipindai: ${new Date().toLocaleTimeString('id-ID')} • ${summary.totalRecords.toLocaleString('id-ID')} record presensi dianalisis${spanInfo} (mode baca saja — data aman).`;
    }
  } catch (err) {
    if (listEl) listEl.innerHTML = `<div class="audit-empty audit-error">Gagal memuat audit data: ${escapeHtml(err.message)}</div>`;
  } finally {
    auditRunning = false;
  }
}

function renderAuditSummary(s) {
  const setText = (id, val) => {
    const el = document.getElementById(id);
    if (el) el.textContent = val;
  };
  setText('audit-kpi-score', s.score === null ? '—' : `${s.score}%`);
  setText('audit-kpi-dates', String(s.auditedDates));
  setText('audit-kpi-critical', String(s.criticalCount));
  setText('audit-kpi-warning', String(s.warningCount));
  setText('audit-kpi-info', String(s.infoCount));
}

function getFilteredIssues() {
  const sev = document.getElementById('audit-severity-filter')?.value || 'all';
  const kind = document.getElementById('audit-kind-filter')?.value || 'all';
  const q = (document.getElementById('audit-search')?.value || '').trim().toLowerCase();

  return auditIssues.filter(item => {
    if (sev !== 'all' && item.severity !== sev) return false;
    if (kind !== 'all' && item.kind !== kind) return false;
    if (q) {
      const hay = [
        item.date,
        formatDateID(item.date),
        item.presensiLabel,
        item.kindLabel,
        item.title,
        item.summary,
        ...(item.details || [])
      ].join(' ').toLowerCase();
      if (!hay.includes(q)) return false;
    }
    return true;
  });
}

function renderAuditList() {
  const listEl = document.getElementById('audit-list');
  if (!listEl) return;

  const filtered = getFilteredIssues();
  if (!filtered.length) {
    if (auditSummary && auditSummary.totalRecords === 0) {
      listEl.innerHTML = '<div class="audit-empty">ℹ️ Belum ada record presensi pada tahun ajaran & rentang tanggal yang dipilih (0 record). Coba ubah Tahun Ajaran atau klik preset <strong>Semua</strong>.</div>';
      return;
    }
    const msg = auditIssues.length === 0
      ? 'Tidak ditemukan inkonsistensi data pada rentang tanggal yang dipilih. Semua jenjang/divisi terinput konsisten.'
      : 'Tidak ada temuan yang cocok dengan filter saat ini.';
    listEl.innerHTML = `<div class="audit-empty audit-clean">✅ ${escapeHtml(msg)}</div>`;
    return;
  }

  const sevLabels = { critical: 'Kritis', warning: 'Peringatan', info: 'Info' };
  const yearLabel = document.getElementById('audit-year')?.value || '';

  listEl.innerHTML = filtered.map(item => {
    const pillsHtml = [
      ...(item.missingGroups || []).map(g => `<span class="audit-pill audit-pill-missing" title="Belum ada input">${escapeHtml(g.group)}: 0/${g.total}</span>`),
      ...(item.partialGroups || []).map(g => `<span class="audit-pill audit-pill-partial" title="Sebagian terinput">${escapeHtml(g.group)}: ${g.recorded}/${g.total}</span>`),
      ...(item.completeGroups || []).map(g => `<span class="audit-pill audit-pill-ok" title="Lengkap">${escapeHtml(g.group)}: ${g.recorded}/${g.total}</span>`)
    ].join('');

    const detailsHtml = (item.details && item.details.length > 0)
      ? `<ul class="audit-detail-list">${item.details.map(d => `<li>${escapeHtml(d)}</li>`).join('')}</ul>`
      : '';

    const canJump = item.kind === 'missing_division' || item.kind === 'partial_division';
    const actionBtn = canJump
      ? `<button class="btn btn-primary btn-sm audit-jump-btn"
           data-date="${escapeHtml(item.date)}"
           data-type="${escapeHtml(item.presensiType)}"
           data-year="${escapeHtml(yearLabel)}"
           data-division="${escapeHtml(item.actionDivision || 'all')}">
           Buka di Presensi →
         </button>`
      : '';

    return `
      <div class="audit-card audit-sev-${escapeHtml(item.severity)}">
        <div class="audit-card-top">
          <div class="audit-card-meta">
            <span class="audit-badge audit-badge-${escapeHtml(item.severity)}">${sevLabels[item.severity] || item.severity}</span>
            <span class="audit-kind-tag">${escapeHtml(item.kindLabel)}</span>
            <span class="audit-date-tag">${escapeHtml(formatDateID(item.date))}</span>
            <span class="audit-type-tag">${escapeHtml(item.presensiIcon)} ${escapeHtml(item.presensiLabel)}</span>
          </div>
          ${actionBtn}
        </div>
        <div class="audit-card-title">${escapeHtml(item.title)}</div>
        ${pillsHtml ? `<div class="audit-pills-row">${pillsHtml}</div>` : `<div class="audit-card-summary">${escapeHtml(item.summary)}</div>`}
        ${detailsHtml}
      </div>
    `;
  }).join('');

  listEl.querySelectorAll('.audit-jump-btn').forEach(btn => {
    btn.onclick = () => {
      if (typeof window.__openPresensiFromAudit === 'function') {
        window.__openPresensiFromAudit({
          date: btn.dataset.date,
          presensiType: btn.dataset.type,
          academicYear: btn.dataset.year,
          division: btn.dataset.division
        });
      }
    };
  });
}

function exportAuditCSV() {
  const rows = getFilteredIssues();
  if (!rows.length) {
    alert('Tidak ada temuan audit untuk diexport.');
    return;
  }
  const header = ['Tanggal', 'Kategori', 'Tingkat', 'Jenis Masalah', 'Ringkasan', 'Detail'];
  const csvEscape = v => `"${String(v || '').replace(/"/g, '""')}"`;
  const lines = [
    header.map(csvEscape).join(','),
    ...rows.map(r => [
      r.date,
      r.presensiLabel,
      r.severity,
      r.kindLabel,
      r.summary,
      (r.details || []).join(' | ')
    ].map(csvEscape).join(','))
  ];
  const blob = new Blob(['\uFEFF' + lines.join('\n')], { type: 'text/csv;charset=utf-8;' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = `Data-Audit-Pastoral-Hub-${fmtLocalDate(new Date())}.csv`;
  a.click();
  URL.revokeObjectURL(url);
}
