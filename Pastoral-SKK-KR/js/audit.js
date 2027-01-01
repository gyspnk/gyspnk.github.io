import { api, clearApiCache } from './api.js?v=20270101q';
import { CONFIG } from './config.js';
import { hasRole, getCurrentUser } from './auth.js';
import { getAvailableYears, getCurrentAcademicYear, loadKaryawanData } from './data-loader.js';

let auditYears = [];
let auditIssues = [];
let auditSummary = null;
let auditRecordsCache = [];
let auditMasterByType = {};
let auditCurrentYearObj = null;
let auditRunning = false;
let auditFilterTimer = null;

const IGNORED_UNKNOWN_STORAGE_KEY = 'pas_audit_ignored_unknowns_v1';
const IGNORED_ISSUES_STORAGE_KEY = 'pas_audit_ignored_issues_v1';

function makeIssueIgnoreKey(yearLabel, kind, presensiType, date, group = '*') {
  return `${yearLabel || ''}|${kind || ''}|${presensiType || ''}|${date || ''}|${normGroup(group || '*').toLowerCase()}`;
}

export function getIgnoredIssues() {
  try {
    const raw = localStorage.getItem(IGNORED_ISSUES_STORAGE_KEY);
    const parsed = raw ? JSON.parse(raw) : [];
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

function saveIgnoredIssues(list) {
  try {
    localStorage.setItem(IGNORED_ISSUES_STORAGE_KEY, JSON.stringify(list));
  } catch { /* ignore */ }
}

function addIgnoredIssues(entries) {
  const cur = getIgnoredIssues();
  const byKey = new Map(cur.map(x => [x.key, x]));
  for (const e of entries) {
    if (!byKey.has(e.key)) byKey.set(e.key, e);
  }
  saveIgnoredIssues([...byKey.values()]);
}

function removeIgnoredIssue(key) {
  saveIgnoredIssues(getIgnoredIssues().filter(x => x.key !== key));
}

function updateIgnoredTabBadge() {
  const yearLabel = document.getElementById('audit-year')?.value || '';
  const unkCnt = getIgnoredUnknowns().filter(x => !yearLabel || x.yearLabel === yearLabel).length;
  const issCnt = getIgnoredIssues().filter(x => !yearLabel || x.yearLabel === yearLabel).length;
  const badgeIss = document.getElementById('audit-ignored-tab-count');
  const badgeMaster = document.getElementById('audit-ignored-master-tab-count');
  if (badgeIss) badgeIss.textContent = String(issCnt);
  if (badgeMaster) badgeMaster.textContent = String(unkCnt);
}

function makeIgnoreKey(yearLabel, presensiType, name, date = '*') {
  return `${yearLabel || ''}|${presensiType || ''}|${normName(name)}|${date || '*'}`;
}

export function getIgnoredUnknowns() {
  try {
    const raw = localStorage.getItem(IGNORED_UNKNOWN_STORAGE_KEY);
    const parsed = raw ? JSON.parse(raw) : [];
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

function saveIgnoredUnknowns(list) {
  try {
    localStorage.setItem(IGNORED_UNKNOWN_STORAGE_KEY, JSON.stringify(list));
  } catch { /* ignore quota errors */ }
}

function addIgnoredUnknowns(entries) {
  const cur = getIgnoredUnknowns();
  const byKey = new Map(cur.map(x => [x.key, x]));
  for (const e of entries) {
    if (!byKey.has(e.key)) byKey.set(e.key, e);
  }
  saveIgnoredUnknowns([...byKey.values()]);
}

function removeIgnoredUnknown(key) {
  saveIgnoredUnknowns(getIgnoredUnknowns().filter(x => x.key !== key));
}

function clearIgnoredUnknownsForYear(yearLabel) {
  if (!yearLabel) {
    saveIgnoredUnknowns([]);
    return;
  }
  saveIgnoredUnknowns(getIgnoredUnknowns().filter(x => x.yearLabel !== yearLabel));
}

const AUDIT_HISTORY_STORAGE_KEY = 'pas_audit_action_history_v1';
let activeAuditTab = 'issues'; // 'issues' | 'history'

export function getAuditHistory() {
  try {
    const raw = localStorage.getItem(AUDIT_HISTORY_STORAGE_KEY);
    const parsed = raw ? JSON.parse(raw) : [];
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

function saveAuditHistory(list) {
  try {
    localStorage.setItem(AUDIT_HISTORY_STORAGE_KEY, JSON.stringify(list.slice(0, 200)));
  } catch { /* ignore quota errors */ }
}

function recordAuditAction({ actionType, label, summary, details = [], revertPayload }) {
  const user = getCurrentUser();
  const entry = {
    id: `act_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`,
    timestamp: new Date().toISOString(),
    actor: user?.username || 'admin',
    actionType,
    label,
    summary,
    details,
    revertPayload,
    revertedAt: null
  };
  const list = getAuditHistory();
  list.unshift(entry);
  saveAuditHistory(list);
  updateHistoryTabBadge();
  return entry;
}

function markHistoryReverted(actionId) {
  const list = getAuditHistory();
  const item = list.find(x => x.id === actionId);
  if (item) {
    item.revertedAt = new Date().toISOString();
    saveAuditHistory(list);
  }
  updateHistoryTabBadge();
}

function updateHistoryTabBadge() {
  const list = getAuditHistory();
  const activeCnt = list.filter(x => !x.revertedAt).length;
  const badge = document.getElementById('audit-history-tab-count');
  if (badge) badge.textContent = String(activeCnt);
}

function formatDateTimeID(iso) {
  if (!iso) return '—';
  const d = new Date(iso);
  if (isNaN(d.getTime())) return iso;
  return d.toLocaleString('id-ID', { day: '2-digit', month: '2-digit', year: 'numeric', hour: '2-digit', minute: '2-digit' });
}

function normName(str) {
  return String(str || '').trim().replace(/\s+/g, ' ').toLowerCase();
}

function normGroup(str) {
  return String(str || '').trim().replace(/\s+/g, ' ');
}

function levenshtein(a, b) {
  if (a === b) return 0;
  const al = a.length, bl = b.length;
  if (Math.abs(al - bl) > 2) return 99;
  const dp = new Array(bl + 1);
  for (let j = 0; j <= bl; j++) dp[j] = j;
  for (let i = 1; i <= al; i++) {
    let prev = dp[0];
    dp[0] = i;
    let rowMin = dp[0];
    for (let j = 1; j <= bl; j++) {
      const tmp = dp[j];
      const cost = a[i - 1] === b[j - 1] ? 0 : 1;
      dp[j] = Math.min(dp[j] + 1, dp[j - 1] + 1, prev + cost);
      prev = tmp;
      if (dp[j] < rowMin) rowMin = dp[j];
    }
    if (rowMin > 2) return 99;
  }
  return dp[bl];
}

function findClosestMasterEntry(nn, masterByNorm) {
  if (!nn || nn.length < 6) return null;
  let best = null;
  let bestDist = 3;
  for (const [mNorm, entry] of masterByNorm.entries()) {
    if (mNorm === nn) continue;
    const d = levenshtein(nn, mNorm);
    if (d > 0 && d < bestDist) {
      bestDist = d;
      best = { ...entry, dist: d };
      if (d === 1) break;
    }
  }
  return best;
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
 * Note: Partial input within a division/class is considered NORMAL (autofilled/selective)
 * and is NOT flagged as an issue. Only completely uninputted divisions (0/total) are flagged.
 */
export function runAuditAnalysis({
  records = [],
  masterByType = {},
  presensiConfig = {},
  typesMeta = [],
  validStatuses = null,
  ignoredUnknownKeys = null,
  ignoredIssueKeys = null,
  academicYear = ''
}) {
  const issues = [];
  const typeMap = new Map(typesMeta.map(t => [t.value, t]));
  const statusSet = new Set(validStatuses || CONFIG.ATTENDANCE_STATUSES.map(s => s.value));
  const allowedDaysMap = normalizePresensiConfig(presensiConfig);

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
    const expectedGroups = new Map(); // groupKey(lower) -> { label, members: [{ norm, name, member }] }
    const masterByNorm = new Map();

    for (const m of masterList) {
      const grp = normGroup(m.division) || 'Tanpa Divisi';
      const grpKey = grp.toLowerCase();
      const nn = normName(m.name);
      if (!nn) continue;
      masterByNorm.set(nn, { name: m.name, group: grp, groupKey: grpKey, member: m });
      if (!expectedGroups.has(grpKey)) expectedGroups.set(grpKey, { label: grp, members: [] });
      expectedGroups.get(grpKey).members.push({ norm: nn, name: m.name, member: m });
    }

    const expectedGroupKeys = [...expectedGroups.keys()].sort((a, b) => expectedGroups.get(a).label.localeCompare(expectedGroups.get(b).label, 'id'));
    const allowedDays = Array.isArray(allowedDaysMap[pType]) && allowedDaysMap[pType].length > 0
      ? allowedDaysMap[pType]
      : null;

    const sortedDates = [...dateMap.keys()].sort((a, b) => b.localeCompare(a));

    for (const date of sortedDates) {
      const dayRecs = dateMap.get(date);
      totalDateTypeChecks++;
      let dateHasIssue = false;

      const seenNormRecords = new Map(); // normName -> [records]
      const recordedByGroup = new Map(); // group -> Set(norm)
      const unknownRecords = [];
      const divisionDiffRecords = [];
      const nameCaseDiffRecords = [];
      const typoMatchRecords = [];
      const invalidStatusNames = [];

      for (const r of dayRecs) {
        const nn = normName(r.employee_name);
        if (!seenNormRecords.has(nn)) seenNormRecords.set(nn, []);
        seenNormRecords.get(nn).push(r);

        if (r.status && !statusSet.has(r.status)) {
          invalidStatusNames.push(`${r.employee_name} (${r.status})`);
        }

        const masterEntry = masterByNorm.get(nn);
        const recGroup = normGroup(r.employee_division);
        const effectiveGroupKey = masterEntry ? masterEntry.groupKey : (recGroup || 'Tanpa Divisi').toLowerCase();

        if (!recordedByGroup.has(effectiveGroupKey)) recordedByGroup.set(effectiveGroupKey, new Set());
        recordedByGroup.get(effectiveGroupKey).add(nn);

        if (masterList.length > 0) {
          if (!masterEntry) {
            const yr = academicYear || r.academic_year || '';
            const igDateKey = makeIgnoreKey(yr, pType, r.employee_name, date);
            const igAllKey = makeIgnoreKey(yr, pType, r.employee_name, '*');
            const igLegacyKey = `${yr}|${pType}|${normName(r.employee_name)}`;
            const isIgnored = ignoredUnknownKeys && (
              ignoredUnknownKeys.has(igDateKey) ||
              ignoredUnknownKeys.has(igAllKey) ||
              ignoredUnknownKeys.has(igLegacyKey)
            );
            if (!isIgnored) {
              const closeMaster = findClosestMasterEntry(nn, masterByNorm);
              if (closeMaster) {
                typoMatchRecords.push({
                  record: r,
                  recordName: r.employee_name,
                  recordNorm: nn,
                  masterName: closeMaster.name,
                  masterNorm: normName(closeMaster.name),
                  masterDivision: closeMaster.group,
                  dist: closeMaster.dist
                });
              } else {
                unknownRecords.push({
                  record: r,
                  name: r.employee_name,
                  division: recGroup,
                  position: r.employee_position || '',
                  employmentStatus: r.employee_status || ''
                });
              }
            }
          } else {
            if (r.employee_name !== masterEntry.name) {
              nameCaseDiffRecords.push({
                record: r,
                recordName: r.employee_name,
                masterName: masterEntry.name,
                masterDivision: masterEntry.group,
                masterMember: masterEntry.member
              });
            }
            if (!recGroup || recGroup.toLowerCase() !== masterEntry.group.toLowerCase()) {
              divisionDiffRecords.push({
                record: r,
                name: r.employee_name,
                recordDivision: recGroup || '(kosong)',
                masterDivision: masterEntry.group,
                masterMember: masterEntry.member
              });
            }
          }
        }
      }

      // 1. Duplicate normalized name warning (with full records for 1-click deduplication & revert)
      const dupeEntries = [...seenNormRecords.entries()].filter(([, list]) => list.length > 1);
      const dupIgKey = makeIssueIgnoreKey(academicYear || (dayRecs[0]?.academic_year || ''), 'duplicate_name', pType, date, '*');
      if (dupeEntries.length > 0 && !(ignoredIssueKeys && ignoredIssueKeys.has(dupIgKey))) {
        dateHasIssue = true;
        const duplicateGroups = dupeEntries.map(([nn, list]) => {
          const sorted = [...list].sort((a, b) => (b.id || 0) - (a.id || 0));
          const masterEntry = masterByNorm.get(nn);
          // Prefer a real attendance status over auto tidak_hadir_tk; otherwise newest id
          const bestRec = sorted.find(r => r.status && r.status !== 'tidak_hadir_tk') || sorted[0];
          const canonicalName = masterEntry ? masterEntry.name : String(bestRec.employee_name || '').trim().replace(/\s+/g, ' ');
          const canonicalDivision = masterEntry ? masterEntry.group : (normGroup(bestRec.employee_division) || '');
          return {
            normName: nn,
            canonicalName,
            canonicalDivision,
            canonicalPosition: masterEntry?.member?.position || bestRec.employee_position || '',
            canonicalStatus: masterEntry?.member?.status || bestRec.employee_status || '',
            chosenRecord: bestRec,
            records: sorted
          };
        });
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
          isSiswa,
          title: `${duplicateGroups.length} nama terduplikasi pada hari yang sama`,
          summary: duplicateGroups.slice(0, 5).map(g => `${g.canonicalName} (${g.records.length}x)`).join(', '),
          missingGroups: [],
          recordedGroups: [],
          duplicateGroups,
          details: duplicateGroups.map(g => `${g.canonicalName} (${g.records.length}x): ${g.records.map(r => `"${r.employee_name}" [${r.status}]`).join(' vs ')}`),
          actionDivision: 'all'
        });
      }

      // 2. Missing divisions/classes ONLY (0/total). Partial input is normal and NOT flagged!
      if (expectedGroupKeys.length > 0) {
        const missingGroups = [];
        const recordedGroups = [];

        for (const grpKey of expectedGroupKeys) {
          const entry = expectedGroups.get(grpKey);
          const grp = entry.label;
          const members = entry.members;
          const recSet = recordedByGroup.get(grpKey) || new Set();
          const matchedCount = Math.max(
            members.filter(m => recSet.has(m.norm)).length,
            recSet.size
          );

          if (matchedCount === 0) {
            const yr = academicYear || (dayRecs[0]?.academic_year || '');
            const grpIgKey = makeIssueIgnoreKey(yr, 'missing_division', pType, date, grp);
            const allIgKey = makeIssueIgnoreKey(yr, 'missing_division', pType, date, '*');
            if (!(ignoredIssueKeys && (ignoredIssueKeys.has(grpIgKey) || ignoredIssueKeys.has(allIgKey)))) {
              missingGroups.push({ group: grp, recorded: 0, total: members.length });
            }
          } else {
            recordedGroups.push({ group: grp, recorded: Math.min(matchedCount, members.length), total: members.length });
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
            isSiswa,
            title: `${missingGroups.length} dari ${expectedGroupKeys.length} ${groupNoun.toLowerCase()} belum ada input sama sekali`,
            summary: `Belum diinput: ${missingGroups.map(g => `${g.group} (0/${g.total})`).join(', ')}`,
            missingGroups,
            recordedGroups,
            details: missingGroups.map(g => `Kosong — ${g.group}: 0/${g.total} belum diinput`),
            actionDivision: firstMissing
          });
        }
      }

      // 3. Off-schedule weekday
      const dow = getDayOfWeek(date);
      const schedIgKey = makeIssueIgnoreKey(academicYear || (dayRecs[0]?.academic_year || ''), 'off_schedule', pType, date, '*');
      if (allowedDays && dow >= 0 && !allowedDays.includes(dow) && !(ignoredIssueKeys && ignoredIssueKeys.has(schedIgKey))) {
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
          isSiswa,
          title: `Input pada hari ${CONFIG.DAY_NAMES[dow]} (${dayRecs.length} record)`,
          summary: `Jadwal aktif ${meta.label}: ${allowedLabels}`,
          missingGroups: [],
          recordedGroups: [],
          details: [`Tercatat ${dayRecs.length} record pada hari ${CONFIG.DAY_NAMES[dow]}, sementara hari yang diizinkan adalah: ${allowedLabels}.`],
          actionDivision: 'all'
        });
      }

      // 4. Master data mismatch (with actionable payloads for 1-click fixes)
      if (unknownRecords.length > 0 || divisionDiffRecords.length > 0 || nameCaseDiffRecords.length > 0 || typoMatchRecords.length > 0 || invalidStatusNames.length > 0) {
        const parts = [];
        const details = [];
        if (unknownRecords.length > 0) {
          parts.push(`${unknownRecords.length} tidak di master aktif`);
          details.push(`Tidak ada / nonaktif di master: ${unknownRecords.slice(0, 6).map(u => u.name).join(', ')}${unknownRecords.length > 6 ? ` +${unknownRecords.length - 6} lainnya` : ''}`);
        }
        if (typoMatchRecords.length > 0) {
          parts.push(`${typoMatchRecords.length} kemungkinan typo nama`);
          details.push(...typoMatchRecords.slice(0, 6).map(d => `"${d.recordName}" ≈ Master: "${d.masterName}" (beda ${d.dist} huruf)`));
        }
        if (nameCaseDiffRecords.length > 0) {
          parts.push(`${nameCaseDiffRecords.length} nama beda huruf besar/kecil`);
          details.push(...nameCaseDiffRecords.slice(0, 6).map(d => `"${d.recordName}" → Master: "${d.masterName}"`));
          if (nameCaseDiffRecords.length > 6) details.push(`+${nameCaseDiffRecords.length - 6} lainnya`);
        }
        if (divisionDiffRecords.length > 0) {
          parts.push(`${divisionDiffRecords.length} divisi berbeda/kosong`);
          details.push(...divisionDiffRecords.slice(0, 6).map(d => `${d.name} (record: ${d.recordDivision} → master: ${d.masterDivision})`));
          if (divisionDiffRecords.length > 6) details.push(`+${divisionDiffRecords.length - 6} lainnya`);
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
          isSiswa,
          title: `Ketidaksesuaian master data (${parts.join(', ')})`,
          summary: parts.join(' • '),
          missingGroups: [],
          recordedGroups: [],
          details,
          unknownRecords,
          divisionDiffRecords,
          nameCaseDiffRecords,
          typoMatchRecords,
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

/**
 * Pure helper: build autofill attendance records for target missing groups on `targetDate`.
 * mode = 'nearest_prev' | 'absent_all'
 */
export function buildAutofillRecords({
  mode,
  targetDate,
  presensiType,
  targetGroups,
  masterList = [],
  allRecords = []
}) {
  const groupSet = new Set(targetGroups.map(g => normGroup(g)));
  const targetMembers = masterList.filter(m => groupSet.has(normGroup(m.division) || 'Tanpa Divisi'));
  if (!targetMembers.length) {
    return { records: [], sourceByGroup: {}, missingPrevGroups: [...groupSet] };
  }

  if (mode === 'absent_all') {
    return {
      records: targetMembers.map(m => ({
        employee_name: m.name,
        employee_position: m.position || '',
        employee_division: m.division || '',
        employee_status: m.status || '',
        status: 'tidak_hadir_tk',
        notes: 'Otomatis: tidak hadir (Autofix Data Audit)'
      })),
      sourceByGroup: {},
      missingPrevGroups: []
    };
  }

  // mode === 'nearest_prev': for each target group, find nearest previous date (< targetDate);
  // if none exists before targetDate (e.g. early semester date like 16/10), fall back to nearest next date (> targetDate)
  const masterByNorm = new Map(masterList.map(m => [normName(m.name), normGroup(m.division) || 'Tanpa Divisi']));
  const prevByGroupDate = new Map(); // group -> Map(date -> Map(normName -> record))
  const nextByGroupDate = new Map(); // group -> Map(date -> Map(normName -> record))

  for (const r of allRecords) {
    if ((r.presensi_type || 'renungan_harian') !== presensiType) continue;
    const d = String(r.attendance_date || '').slice(0, 10);
    if (!d || d === targetDate) continue;
    const nn = normName(r.employee_name);
    const grp = masterByNorm.get(nn) || normGroup(r.employee_division) || 'Tanpa Divisi';
    if (!groupSet.has(grp)) continue;
    const bucket = d < targetDate ? prevByGroupDate : nextByGroupDate;
    if (!bucket.has(grp)) bucket.set(grp, new Map());
    const dMap = bucket.get(grp);
    if (!dMap.has(d)) dMap.set(d, new Map());
    dMap.get(d).set(nn, r);
  }

  const outRecords = [];
  const sourceByGroup = {};
  const missingPrevGroups = [];

  for (const grp of groupSet) {
    const prevMap = prevByGroupDate.get(grp);
    const nextMap = nextByGroupDate.get(grp);
    let nearestDate = null;
    let prevRecsMap = null;
    if (prevMap && prevMap.size > 0) {
      nearestDate = [...prevMap.keys()].sort((a, b) => b.localeCompare(a))[0];
      prevRecsMap = prevMap.get(nearestDate);
      sourceByGroup[grp] = nearestDate;
    } else if (nextMap && nextMap.size > 0) {
      nearestDate = [...nextMap.keys()].sort((a, b) => a.localeCompare(b))[0];
      prevRecsMap = nextMap.get(nearestDate);
      sourceByGroup[grp] = `${nearestDate} (terdekat setelahnya)`;
    } else {
      missingPrevGroups.push(grp);
      continue;
    }

    // Determine fallback majority status on nearestDate for any member not present then
    const statusFreq = {};
    for (const pr of prevRecsMap.values()) {
      const st = pr.status || 'hadir';
      statusFreq[st] = (statusFreq[st] || 0) + 1;
    }
    const fallbackStatus = Object.entries(statusFreq).sort((a, b) => b[1] - a[1])[0]?.[0] || 'hadir';

    const membersInGrp = targetMembers.filter(m => (normGroup(m.division) || 'Tanpa Divisi') === grp);
    for (const m of membersInGrp) {
      const prev = prevRecsMap.get(normName(m.name));
      outRecords.push({
        employee_name: m.name,
        employee_position: m.position || '',
        employee_division: m.division || '',
        employee_status: m.status || '',
        status: prev?.status || fallbackStatus,
        notes: prev?.notes
          ? `${prev.notes} (Autofill dari ${nearestDate})`
          : `Autofill dari ${nearestDate} (Data Audit)`
      });
    }
  }

  return { records: outRecords, sourceByGroup, missingPrevGroups };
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

async function fetchAndAnalyze({ yearLabel, typeFilter, startDate, endDate, forceFresh = false }) {
  const yearObj = auditYears.find(y => y.label === yearLabel) || auditYears[0];
  auditCurrentYearObj = yearObj || null;

  // Query attendance per presensiType in parallel so each query is indexed & never truncated
  const typeKeys = (typeFilter && typeFilter !== 'all')
    ? [typeFilter]
    : CONFIG.PRESENSI_TYPES.map(t => t.value);

  const [presensiConfigRaw, perTypeRecords, masterLists] = await Promise.all([
    api.getPresensiConfig().catch(() => []),
    Promise.all(typeKeys.map(tKey => {
      const p = { academicYear: yearLabel, presensiType: tKey, _noCache: forceFresh };
      if (startDate) p.startDate = startDate;
      if (endDate) p.endDate = endDate;
      return api.getAttendance(p).catch(() => []);
    })),
    Promise.all(typeKeys.map(tKey => yearObj ? loadKaryawanData(yearObj, tKey).catch(() => []) : Promise.resolve([])))
  ]);

  const records = perTypeRecords.flatMap(arr => Array.isArray(arr) ? arr : []);
  auditRecordsCache = records;

  const masterByType = {};
  typeKeys.forEach((tKey, idx) => {
    masterByType[tKey] = masterLists[idx] || [];
  });
  auditMasterByType = masterByType;

  const ignoredSet = new Set(getIgnoredUnknowns().map(x => x.key));
  const ignoredIssueSet = new Set(getIgnoredIssues().map(x => x.key));
  return runAuditAnalysis({
    records,
    masterByType,
    presensiConfig: presensiConfigRaw,
    typesMeta: CONFIG.PRESENSI_TYPES,
    ignoredUnknownKeys: ignoredSet,
    ignoredIssueKeys: ignoredIssueSet,
    academicYear: yearLabel
  });
}

export async function refreshAuditBadge() {
  if (!hasRole('admin')) return;
  try {
    if (!auditYears.length) auditYears = await getAvailableYears();
    const curYear = getCurrentAcademicYear(auditYears);
    if (!curYear) return;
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

  document.querySelectorAll('.audit-subtab').forEach(tab => {
    tab.onclick = () => switchAuditTab(tab.dataset.auditTab);
  });
  updateHistoryTabBadge();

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

    const { issues, summary } = await fetchAndAnalyze({ yearLabel, typeFilter, startDate, endDate, forceFresh });
    auditIssues = issues;
    auditSummary = summary;

    renderAuditSummary(summary);
    updateSidebarBadge(summary);
    renderIgnoredTab();
    renderIgnoredMasterTab();
    renderAuditList();
    renderAuditHistory();
    updateIgnoredTabBadge();
    updateHistoryTabBadge();

    if (statusEl) {
      const spanInfo = summary.minDate && summary.maxDate
        ? ` • Rentang data: ${formatDateID(summary.minDate)} s/d ${formatDateID(summary.maxDate)}`
        : '';
      statusEl.textContent = `Terakhir dipindai: ${new Date().toLocaleTimeString('id-ID')} • ${summary.totalRecords.toLocaleString('id-ID')} record presensi dianalisis${spanInfo} (parsial dianggap normal).`;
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

function showAuditToast(msg, isError = false, action = null) {
  const statusEl = document.getElementById('audit-status-bar');
  if (statusEl) {
    statusEl.innerHTML = `<span class="${isError ? 'audit-toast-err' : 'audit-toast-ok'}">${escapeHtml(msg)}</span>` +
      (action ? ` <button type="button" id="audit-status-action-btn" class="btn btn-primary btn-xs" style="margin-left:6px">${escapeHtml(action.label)}</button>` : '');
    if (action && typeof action.onClick === 'function') {
      const sb = statusEl.querySelector('#audit-status-action-btn');
      if (sb) sb.onclick = action.onClick;
    }
  }
  let flt = document.getElementById('audit-floating-toast');
  if (!flt) {
    flt = document.createElement('div');
    flt.id = 'audit-floating-toast';
    document.body.appendChild(flt);
  }
  flt.className = `audit-floating-toast ${isError ? 'is-error' : 'is-ok'}`;
  flt.innerHTML = `<div>${escapeHtml(msg)}</div>` +
    (action ? `<div style="margin-top:8px"><button type="button" id="audit-toast-action-btn" class="btn btn-xs audit-toast-btn">${escapeHtml(action.label)}</button></div>` : '');
  if (action && typeof action.onClick === 'function') {
    const tb = flt.querySelector('#audit-toast-action-btn');
    if (tb) tb.onclick = () => {
      clearTimeout(flt._hideTimer);
      action.onClick();
    };
  }
  flt.style.display = 'block';
  clearTimeout(flt._hideTimer);
  flt._hideTimer = setTimeout(() => { flt.style.display = 'none'; }, action ? 14000 : (isError ? 9000 : 5000));
}

async function handleAutofixMissing(issue, mode, specificGroup = null, btnEl = null) {
  const user = getCurrentUser();
  const yearLabel = document.getElementById('audit-year')?.value || auditCurrentYearObj?.label || '';
  if (!user || !yearLabel) return;

  const targetGroups = specificGroup
    ? [specificGroup]
    : (issue.missingGroups || []).map(g => g.group);
  if (!targetGroups.length) return;

  const masterList = auditMasterByType[issue.presensiType] || [];
  let sourceRecords = auditRecordsCache;

  // Always fetch full academic year records for nearest lookup so date/type filters never hide source dates
  if (mode === 'nearest_prev') {
    try {
      const fullRecs = await api.getAttendance({ academicYear: yearLabel, presensiType: issue.presensiType, _noCache: true });
      if (Array.isArray(fullRecs) && fullRecs.length > 0) sourceRecords = fullRecs;
    } catch { /* fallback to auditRecordsCache */ }
  }

  const built = buildAutofillRecords({
    mode,
    targetDate: issue.date,
    presensiType: issue.presensiType,
    targetGroups,
    masterList,
    allRecords: sourceRecords
  });

  if (mode === 'nearest_prev' && built.records.length === 0) {
    alert(`Belum ada data tanggal sebelumnya untuk ${targetGroups.join(', ')} pada kategori ${issue.presensiLabel}.\nGunakan tombol "Tandai Tidak Hadir Semua" atau isi manual di Presensi.`);
    return;
  }

  const modeDesc = mode === 'nearest_prev'
    ? `Autofill dari tanggal terdekat sebelumnya:\n${Object.entries(built.sourceByGroup).map(([g, d]) => `• ${g} ← ${d.includes('(') ? formatDateID(d.slice(0, 10)) + ' ' + d.slice(11) : formatDateID(d)}`).join('\n')}${built.missingPrevGroups.length ? `\n\n(Tidak ditemukan data sebelumnya untuk: ${built.missingPrevGroups.join(', ')})` : ''}`
    : `Tandai TIDAK HADIR semua untuk: ${targetGroups.join(', ')}`;

  const ok = confirm(
    `Konfirmasi Autofix Data Audit\n\nTanggal: ${formatDateID(issue.date)}\nKategori: ${issue.presensiLabel}\nJumlah record baru: ${built.records.length}\n\n${modeDesc}\n\nData existing di jenjang lain TIDAK akan diubah. Lanjutkan?`
  );
  if (!ok) return;

  if (btnEl) {
    btnEl.disabled = true;
    btnEl.dataset.origText = btnEl.textContent;
    btnEl.textContent = 'Menyimpan...';
  }
  if (window.showLoading) window.showLoading();

  try {
    // Save in safe chunks of 80 records to stay well within Cloudflare Worker limits
    let savedTotal = 0;
    const CHUNK_SIZE = 80;
    for (let i = 0; i < built.records.length; i += CHUNK_SIZE) {
      const chunk = built.records.slice(i, i + CHUNK_SIZE);
      const res = await api.saveAttendance({
        date: issue.date,
        academicYear: yearLabel,
        recordedBy: user.username,
        recordedByRole: user.role,
        presensiType: issue.presensiType,
        records: chunk
      });
      savedTotal += (res && typeof res.count === 'number') ? res.count : chunk.length;
    }

    const filledGroups = mode === 'nearest_prev'
      ? Object.keys(built.sourceByGroup)
      : targetGroups;

    recordAuditAction({
      actionType: mode === 'nearest_prev' ? 'autofill_prev' : 'autofill_absent',
      label: mode === 'nearest_prev' ? 'Autofill Sebelumnya' : 'Tandai Tidak Hadir',
      summary: `${formatDateID(issue.date)} • ${issue.presensiLabel} • ${filledGroups.join(', ')} (${savedTotal} record)`,
      details: mode === 'nearest_prev'
        ? Object.entries(built.sourceByGroup).map(([g, d]) => `${g} disalin dari ${d.includes('(') ? d : formatDateID(d)}`)
        : [`${savedTotal} anggota ditandai Tidak Hadir`],
      revertPayload: {
        date: issue.date,
        academicYear: yearLabel,
        presensiType: issue.presensiType,
        createdNames: built.records.map(r => r.employee_name)
      }
    });
    clearApiCache();
    await loadAudit(true);
    const remainNote = (built.missingPrevGroups && built.missingPrevGroups.length > 0)
      ? ` (Sisa ${built.missingPrevGroups.join(', ')} belum punya data referensi — gunakan "Tandai Tidak Hadir Semua").`
      : '';
    showAuditToast(`✅ Autofix berhasil: ${savedTotal} record disimpan untuk ${formatDateID(issue.date)} (${filledGroups.join(', ')}).${remainNote}`);
  } catch (err) {
    console.error('Autofix error:', err);
    showAuditToast(`❌ Gagal autofix: ${err.message}`, true);
    alert(`Gagal menyimpan autofix: ${err.message}`);
    if (btnEl) {
      btnEl.disabled = false;
      btnEl.textContent = btnEl.dataset.origText || 'Autofix';
    }
  } finally {
    if (window.hideLoading) window.hideLoading();
  }
}

async function handleFixMasterSyncDivision(issue, btnEl, singleName = null, batchAllDates = false) {
  const user = getCurrentUser();
  const yearLabel = document.getElementById('audit-year')?.value || auditCurrentYearObj?.label || '';
  const allDiffs = issue.divisionDiffRecords || [];
  let diffs = [];

  if (singleName && batchAllDates) {
    const baseDiff = allDiffs.find(d => normName(d.name) === normName(singleName));
    if (!baseDiff) return;
    // Fetch full academic year records for this presensiType so batch covers ALL dates
    let allTypeRecs = auditRecordsCache.filter(r => (r.presensi_type || 'renungan_harian') === issue.presensiType);
    try {
      const fresh = await api.getAttendance({ academicYear: yearLabel, presensiType: issue.presensiType, _noCache: true });
      if (Array.isArray(fresh) && fresh.length > 0) allTypeRecs = fresh;
    } catch { /* fallback to cache */ }

    const targetNorm = normName(singleName);
    const masterDivLower = baseDiff.masterDivision.toLowerCase();
    diffs = allTypeRecs
      .filter(r => normName(r.employee_name) === targetNorm && normGroup(r.employee_division).toLowerCase() !== masterDivLower)
      .map(r => ({
        record: r,
        date: String(r.attendance_date || '').slice(0, 10),
        name: r.employee_name,
        recordDivision: normGroup(r.employee_division) || '(kosong)',
        masterDivision: baseDiff.masterDivision,
        masterMember: baseDiff.masterMember
      }))
      .filter(d => d.date);
  } else {
    diffs = (singleName
      ? allDiffs.filter(d => normName(d.name) === normName(singleName))
      : allDiffs
    ).map(d => ({ ...d, date: issue.date }));
  }

  if (!user || !yearLabel || !diffs.length) return;

  const targetDesc = (singleName && batchAllDates)
    ? `${diffs[0].name} (→ ${diffs[0].masterDivision}) secara BATCH pada ${diffs.length} tanggal`
    : singleName
      ? `${diffs[0].name} (${diffs[0].recordDivision} → ${diffs[0].masterDivision}) pada ${formatDateID(issue.date)}`
      : `${diffs.length} record presensi pada ${formatDateID(issue.date)}`;

  const ok = confirm(
    `Migrasikan divisi ${targetDesc} agar mengikuti Master Data saat ini?\n\nStatus kehadiran & catatan di setiap tanggal tetap dipertahankan 100%.`
  );
  if (!ok) return;

  const origText = btnEl ? btnEl.textContent : '';
  if (btnEl) { btnEl.disabled = true; btnEl.textContent = 'Memigrasikan...'; }
  if (window.showLoading) window.showLoading();

  try {
    for (const d of diffs) {
      const orig = d.record;
      const m = d.masterMember;
      await api.deleteAttendance({
        date: d.date,
        academicYear: yearLabel,
        presensiType: issue.presensiType,
        employeeName: orig.employee_name
      });
      await api.saveAttendance({
        date: d.date,
        academicYear: yearLabel,
        recordedBy: orig.recorded_by || user.username,
        recordedByRole: orig.recorded_by_role || user.role,
        presensiType: issue.presensiType,
        records: [{
          employee_name: m.name || orig.employee_name,
          employee_position: m.position || orig.employee_position || '',
          employee_division: d.masterDivision,
          employee_status: m.status || orig.employee_status || '',
          status: orig.status,
          notes: orig.notes || ''
        }]
      });
    }
    recordAuditAction({
      actionType: 'sync_division',
      label: (singleName && batchAllDates) ? 'Batch Migrasi Divisi' : (singleName ? 'Migrasi Divisi' : 'Sinkron Divisi'),
      summary: (singleName && batchAllDates)
        ? `${issue.presensiLabel} • ${diffs[0].name} → ${diffs[0].masterDivision} (${diffs.length} tanggal batch)`
        : singleName
          ? `${formatDateID(issue.date)} • ${issue.presensiLabel} • ${diffs[0].name}: ${diffs[0].recordDivision} → ${diffs[0].masterDivision}`
          : `${formatDateID(issue.date)} • ${issue.presensiLabel} • ${diffs.length} record disinkronkan ke Master`,
      details: diffs.slice(0, 6).map(d => `${formatDateID(d.date)} — ${d.name}: ${d.recordDivision} → ${d.masterDivision}`).concat(diffs.length > 6 ? [`+${diffs.length - 6} tanggal lainnya`] : []),
      revertPayload: {
        date: issue.date,
        academicYear: yearLabel,
        presensiType: issue.presensiType,
        originalRecords: diffs.map(d => ({
          attendance_date: d.date,
          employee_name: d.record.employee_name,
          employee_position: d.record.employee_position || '',
          employee_division: d.record.employee_division || '',
          employee_status: d.record.employee_status || '',
          status: d.record.status,
          notes: d.record.notes || '',
          recorded_by: d.record.recorded_by || user.username,
          recorded_by_role: d.record.recorded_by_role || user.role
        }))
      }
    });
    clearApiCache();
    await loadAudit(true);
    showAuditToast(`✅ Berhasil memigrasikan divisi ${targetDesc}.`);
  } catch (err) {
    showAuditToast(`❌ Gagal migrasi divisi: ${err.message}`, true);
    alert(`Gagal migrasi divisi: ${err.message}`);
    if (btnEl) { btnEl.disabled = false; btnEl.textContent = origText; }
  } finally {
    if (window.hideLoading) window.hideLoading();
  }
}

async function handleFixMasterAddUnknown(issue, btnEl) {
  const yearObj = auditCurrentYearObj || auditYears.find(y => y.label === document.getElementById('audit-year')?.value);
  const unknowns = issue.unknownRecords || [];
  if (!yearObj || !yearObj.id || !unknowns.length) {
    alert('Tahun ajaran belum memiliki ID database.');
    return;
  }

  // Deduplicate by normalized name
  const uniqueMap = new Map();
  unknowns.forEach(u => {
    const nn = normName(u.name);
    if (!uniqueMap.has(nn)) uniqueMap.set(nn, u);
  });
  const list = [...uniqueMap.values()];

  const ok = confirm(
    `Tambahkan / aktifkan kembali ${list.length} nama berikut ke Master Data (${yearObj.label})?\n\n` +
    list.slice(0, 8).map(u => `• ${u.name} (${u.division || 'Tanpa Divisi'})`).join('\n') +
    (list.length > 8 ? `\n+${list.length - 8} lainnya` : '') +
    `\n\nRecord presensi lama tetap aman tanpa dihapus.`
  );
  if (!ok) return;

  if (btnEl) { btnEl.disabled = true; btnEl.textContent = 'Memproses Master...'; }
  if (window.showLoading) window.showLoading();

  try {
    let added = 0;
    let reactivated = 0;
    const addedItems = [];
    const reactivatedItems = [];
    if (issue.isSiswa) {
      const existingAll = await api.getKFStudents({ academicYear: yearObj.label }).catch(() => []);
      const existingByNorm = new Map((existingAll || []).map(s => [normName(s.name), s]));
      for (const u of list) {
        const ex = existingByNorm.get(normName(u.name));
        if (ex) {
          await api.updateKFStudent(ex.id, { toggleActive: true });
          reactivatedItems.push({ id: ex.id, name: ex.name, isSiswa: true });
          reactivated++;
        } else {
          await api.addKFStudent({
            nis: u.employmentStatus || '',
            name: u.name,
            studentClass: u.division || '',
            gender: '',
            religion: '',
            academicYearId: yearObj.id
          });
          addedItems.push({ name: u.name, division: u.division || '', isSiswa: true });
          added++;
        }
      }
    } else {
      const existingAll = await api.getEmployees({ academicYear: yearObj.label }).catch(() => []);
      const existingByNorm = new Map((existingAll || []).map(e => [normName(e.name), e]));
      for (const u of list) {
        const ex = existingByNorm.get(normName(u.name));
        if (ex) {
          const pa = { ...(ex._presensi_active || {}), [issue.presensiType]: true };
          const prevPa = { ...(ex._presensi_active || {}) };
          await api.updateEmployee(ex.id, {
            name: ex.name,
            position: ex.position || u.position || '',
            division: ex.division || u.division || '',
            employmentStatus: ex.employment_status || u.employmentStatus || '',
            presensiActive: pa
          });
          reactivatedItems.push({
            id: ex.id,
            name: ex.name,
            position: ex.position || '',
            division: ex.division || '',
            employmentStatus: ex.employment_status || '',
            prevPresensiActive: prevPa,
            isSiswa: false
          });
          reactivated++;
        } else {
          await api.addEmployee({
            name: u.name,
            position: u.position || '',
            division: u.division || '',
            employmentStatus: u.employmentStatus || '',
            academicYearId: yearObj.id
          });
          addedItems.push({ name: u.name, division: u.division || '', isSiswa: false });
          added++;
        }
      }
    }
    recordAuditAction({
      actionType: 'add_master',
      label: 'Perbaiki Master Data',
      summary: `${yearObj.label} • ${issue.presensiLabel} • ${added} ditambah, ${reactivated} diaktifkan`,
      details: [
        ...addedItems.map(x => `Ditambahkan: ${x.name} (${x.division || 'Tanpa Divisi'})`),
        ...reactivatedItems.map(x => `Diaktifkan kembali: ${x.name}`)
      ],
      revertPayload: {
        yearLabel: yearObj.label,
        presensiType: issue.presensiType,
        isSiswa: issue.isSiswa,
        addedItems,
        reactivatedItems
      }
    });
    clearApiCache();
    await loadAudit(true);
    showAuditToast(`✅ Master Data diperbarui: ${added} ditambahkan, ${reactivated} diaktifkan kembali.`);
  } catch (err) {
    showAuditToast(`❌ Gagal memperbaiki Master Data: ${err.message}`, true);
    if (btnEl) { btnEl.disabled = false; btnEl.textContent = '➕ Tambah/Aktifkan ke Master'; }
  } finally {
    if (window.hideLoading) window.hideLoading();
  }
}

function renderIgnoredTab() {
  const container = document.getElementById('audit-ignored-list');
  if (!container) return;
  const yearLabel = document.getElementById('audit-year')?.value || '';
  const ignoredIssues = getIgnoredIssues().filter(x => !yearLabel || x.yearLabel === yearLabel);

  if (!ignoredIssues.length) {
    container.innerHTML = '<div class="audit-empty">Belum ada peringatan tanggal/jenjang yang diabaikan pada tahun ajaran ini.</div>';
    return;
  }

  const toolbar = `
    <div style="display:flex;justify-content:space-between;align-items:center;gap:8px;flex-wrap:wrap;margin-bottom:10px">
      <span class="muted" style="font-size:12.5px">Total <strong>${ignoredIssues.length}</strong> peringatan tanggal/jenjang diabaikan</span>
      <button type="button" id="audit-restore-all-issues" class="btn btn-secondary btn-sm">♻️ Aktifkan Kembali Semua</button>
    </div>
  `;

  container.innerHTML = toolbar + ignoredIssues.map(item => `
    <div class="audit-card audit-history-reverted">
      <div class="audit-card-top">
        <div class="audit-card-meta">
          <span class="audit-badge audit-badge-reverted">${escapeHtml(item.kindLabel || item.kind)}</span>
          <span class="audit-date-tag">${escapeHtml(formatDateID(item.date))}</span>
          <span class="audit-type-tag">${escapeHtml(item.presensiLabel || item.presensiType)}</span>
          ${item.group && item.group !== '*' ? `<span class="audit-kind-tag">${escapeHtml(item.group)}</span>` : ''}
        </div>
        <button type="button" class="btn btn-primary btn-sm audit-reactivate-issue-btn" data-key="${escapeHtml(item.key)}">♻️ Aktifkan Kembali</button>
      </div>
      <div class="audit-card-title">${escapeHtml(item.summary || item.title || 'Peringatan diabaikan')}</div>
      <div class="muted" style="font-size:12px">Diabaikan pada ${escapeHtml(formatDateTimeID(item.ignoredAt))}</div>
    </div>
  `).join('');

  container.querySelectorAll('.audit-reactivate-issue-btn').forEach(btn => {
    btn.onclick = async () => {
      const target = getIgnoredIssues().find(x => x.key === btn.dataset.key);
      removeIgnoredIssue(btn.dataset.key);
      if (target) {
        recordAuditAction({
          actionType: 'unignore_issue',
          label: 'Aktifkan Peringatan',
          summary: `${formatDateID(target.date)} • ${target.presensiLabel || target.presensiType} • ${target.group && target.group !== '*' ? target.group : target.kindLabel}`,
          details: [`Diaktifkan kembali untuk diaudit: ${target.summary || target.kindLabel}`],
          revertPayload: { restoredEntries: [target] }
        });
      }
      await loadAudit(false);
      showAuditToast('♻️ Peringatan diaktifkan kembali dan akan dipantau di Data Audit.');
    };
  });

  const restoreAllBtn = container.querySelector('#audit-restore-all-issues');
  if (restoreAllBtn) {
    restoreAllBtn.onclick = async () => {
      if (!confirm(`Aktifkan kembali seluruh ${ignoredIssues.length} peringatan yang diabaikan pada tahun ajaran ini?`)) return;
      const prevIssues = [...ignoredIssues];
      saveIgnoredIssues(getIgnoredIssues().filter(x => yearLabel && x.yearLabel !== yearLabel));
      recordAuditAction({
        actionType: 'unignore_bulk',
        label: 'Aktifkan Semua Peringatan',
        summary: `${yearLabel || 'Semua'} • ${prevIssues.length} peringatan diaktifkan kembali`,
        details: prevIssues.slice(0, 5).map(x => x.summary || x.kindLabel),
        revertPayload: { restoredIssues: prevIssues, restoredUnknowns: [] }
      });
      await loadAudit(false);
      showAuditToast(`♻️ Seluruh ${prevIssues.length} peringatan diaktifkan kembali.`);
    };
  }
}

function renderIgnoredMasterTab() {
  const container = document.getElementById('audit-ignored-master-list');
  if (!container) return;
  const yearLabel = document.getElementById('audit-year')?.value || '';
  const ignoredUnknowns = getIgnoredUnknowns().filter(x => !yearLabel || x.yearLabel === yearLabel);

  if (!ignoredUnknowns.length) {
    container.innerHTML = '<div class="audit-empty">Belum ada data master yang diabaikan pada tahun ajaran ini. Di kartu peringatan Master Data, Anda bisa memilih <strong>Abaikan Tanggal Ini</strong> (hanya 1 tanggal) atau <strong>Abaikan Semua Tanggal</strong>.</div>';
    return;
  }

  const toolbar = `
    <div style="display:flex;justify-content:space-between;align-items:center;gap:8px;flex-wrap:wrap;margin-bottom:10px">
      <span class="muted" style="font-size:12.5px">Total <strong>${ignoredUnknowns.length}</strong> entri Master Data diabaikan</span>
      <button type="button" id="audit-restore-all-master" class="btn btn-secondary btn-sm">♻️ Aktifkan Kembali Semua</button>
    </div>
  `;

  container.innerHTML = toolbar + ignoredUnknowns.map(item => {
    const scopeLabel = item.date && item.date !== '*'
      ? `Hanya tanggal ${formatDateID(item.date)}`
      : 'Semua tanggal di tahun ajaran ini';
    return `
      <div class="audit-card audit-history-reverted">
        <div class="audit-card-top">
          <div class="audit-card-meta">
            <span class="audit-badge audit-badge-reverted">Master Data</span>
            <span class="audit-kind-tag">${escapeHtml(scopeLabel)}</span>
            <span class="audit-type-tag">${escapeHtml(item.presensiLabel || item.presensiType)}</span>
          </div>
          <button type="button" class="btn btn-primary btn-sm audit-reactivate-unknown-btn" data-key="${escapeHtml(item.key)}">♻️ Aktifkan Kembali</button>
        </div>
        <div class="audit-card-title">Nama diabaikan: ${escapeHtml(item.name)}</div>
        <div class="muted" style="font-size:12px">Diabaikan pada ${escapeHtml(formatDateTimeID(item.ignoredAt))} • Tahun Ajaran ${escapeHtml(item.yearLabel || '')}</div>
      </div>
    `;
  }).join('');

  container.querySelectorAll('.audit-reactivate-unknown-btn').forEach(btn => {
    btn.onclick = async () => {
      const target = getIgnoredUnknowns().find(x => x.key === btn.dataset.key);
      removeIgnoredUnknown(btn.dataset.key);
      if (target) {
        recordAuditAction({
          actionType: 'unignore_unknown',
          label: 'Aktifkan Nama Master',
          summary: `${target.yearLabel} • ${target.presensiLabel || target.presensiType} • ${target.name}`,
          details: [`Diaktifkan kembali untuk diaudit: ${target.name}`],
          revertPayload: { restoredEntries: [target] }
        });
      }
      await loadAudit(false);
      showAuditToast(`♻️ Nama "${target?.name || ''}" diaktifkan kembali di Data Audit.`);
    };
  });

  const restoreAllBtn = container.querySelector('#audit-restore-all-master');
  if (restoreAllBtn) {
    restoreAllBtn.onclick = async () => {
      if (!confirm(`Aktifkan kembali seluruh ${ignoredUnknowns.length} entri Master Data yang diabaikan pada tahun ajaran ini?`)) return;
      const prevUnknowns = [...ignoredUnknowns];
      clearIgnoredUnknownsForYear(yearLabel);
      recordAuditAction({
        actionType: 'unignore_bulk',
        label: 'Aktifkan Semua Master Data',
        summary: `${yearLabel || 'Semua'} • ${prevUnknowns.length} entri Master Data diaktifkan kembali`,
        details: prevUnknowns.slice(0, 5).map(x => x.name),
        revertPayload: { restoredIssues: [], restoredUnknowns: prevUnknowns }
      });
      await loadAudit(false);
      showAuditToast(`♻️ Seluruh ${prevUnknowns.length} entri Master Data diaktifkan kembali.`);
    };
  }
}

async function handleIgnoreIssue(issue, specificGroup = null) {
  const yearLabel = document.getElementById('audit-year')?.value || auditCurrentYearObj?.label || '';
  const entries = [];
  if (issue.kind === 'missing_division') {
    const groups = specificGroup ? [specificGroup] : (issue.missingGroups || []).map(g => g.group);
    for (const grp of groups) {
      entries.push({
        key: makeIssueIgnoreKey(yearLabel, 'missing_division', issue.presensiType, issue.date, grp),
        yearLabel,
        kind: 'missing_division',
        kindLabel: issue.kindLabel,
        presensiType: issue.presensiType,
        presensiLabel: issue.presensiLabel,
        date: issue.date,
        group: grp,
        summary: `${grp} belum diinput pada ${formatDateID(issue.date)}`,
        ignoredAt: new Date().toISOString()
      });
    }
  } else {
    entries.push({
      key: makeIssueIgnoreKey(yearLabel, issue.kind, issue.presensiType, issue.date, '*'),
      yearLabel,
      kind: issue.kind,
      kindLabel: issue.kindLabel,
      presensiType: issue.presensiType,
      presensiLabel: issue.presensiLabel,
      date: issue.date,
      group: '*',
      summary: `${issue.title} (${formatDateID(issue.date)})`,
      ignoredAt: new Date().toISOString()
    });
  }
  if (!entries.length) return;
  addIgnoredIssues(entries);
  recordAuditAction({
    actionType: 'ignore_issue',
    label: 'Abaikan Peringatan',
    summary: `${formatDateID(issue.date)} • ${issue.presensiLabel} • ${entries.map(e => e.group !== '*' ? e.group : e.kindLabel).join(', ')}`,
    details: entries.map(e => `Diabaikan: ${e.summary}`),
    revertPayload: { keys: entries.map(e => e.key), entries }
  });
  await loadAudit(false);
  showAuditToast(`🙈 Peringatan diabaikan (${entries.map(e => e.group !== '*' ? e.group : e.kindLabel).join(', ')}). Bisa diaktifkan kembali di tab "Data Diabaikan".`);
}

async function handleIgnoreUnknowns(issue, specificName = null, scope = 'date') {
  const yearLabel = document.getElementById('audit-year')?.value || auditCurrentYearObj?.label || '';
  const unknowns = issue.unknownRecords || [];
  if (!unknowns.length) return;

  const uniqueMap = new Map();
  unknowns.forEach(u => {
    const nn = normName(u.name);
    if (!uniqueMap.has(nn)) uniqueMap.set(nn, u);
  });
  const targets = specificName
    ? [...uniqueMap.values()].filter(u => normName(u.name) === normName(specificName))
    : [...uniqueMap.values()];
  if (!targets.length) return;

  const dateScope = scope === 'all' ? '*' : issue.date;
  const scopeText = scope === 'all' ? 'semua tanggal' : `tanggal ${formatDateID(issue.date)} saja`;

  const newEntries = targets.map(u => ({
    key: makeIgnoreKey(yearLabel, issue.presensiType, u.name, dateScope),
    yearLabel,
    presensiType: issue.presensiType,
    presensiLabel: issue.presensiLabel,
    date: dateScope,
    name: u.name,
    ignoredAt: new Date().toISOString()
  }));
  addIgnoredUnknowns(newEntries);
  recordAuditAction({
    actionType: 'ignore_unknown',
    label: scope === 'all' ? 'Abaikan Master (Semua Tgl)' : 'Abaikan Master (1 Tgl)',
    summary: `${yearLabel} • ${issue.presensiLabel} • ${targets.map(t => t.name).join(', ')} (${scopeText})`,
    details: targets.map(t => `Diabaikan (${scopeText}): ${t.name}`),
    revertPayload: { keys: newEntries.map(e => e.key), entries: newEntries }
  });

  await loadAudit(false);
  showAuditToast(`🙈 ${targets.length} nama diabaikan untuk ${scopeText}. Kelola di tab "Abaikan Master Data".`);
}

async function handleEditMasterData({ presensiType, isSiswa, currentName, sourceNormName = null }) {
  const yearObj = auditCurrentYearObj || auditYears.find(y => y.label === document.getElementById('audit-year')?.value);
  const yearLabel = yearObj?.label || document.getElementById('audit-year')?.value || '';
  if (!yearLabel) return;

  const targetNorm = normName(currentName);
  const extraNorm = sourceNormName ? normName(sourceNormName) : null;

  // Fetch all master entries (employees or students) for this academic year
  const allMaster = isSiswa
    ? await api.getKFStudents({ academicYear: yearLabel }).catch(() => [])
    : await api.getEmployees({ academicYear: yearLabel }).catch(() => []);

  const matching = (allMaster || []).filter(m => {
    const mn = normName(m.name);
    return mn === targetNorm || (extraNorm && mn === extraNorm);
  });

  if (!matching.length) {
    alert(`Data master untuk "${currentName}" tidak ditemukan di tahun ajaran ${yearLabel}.`);
    return;
  }

  const primary = matching.find(m => m.name === currentName) || matching[0];
  const dupMasters = matching.filter(m => m.id !== primary.id);
  const currentGroup = isSiswa ? (primary.class || '') : (primary.division || '');

  // Suggest clean Title Case if currently ALL CAPS or all lowercase
  const isAllUpperOrLower = primary.name === primary.name.toUpperCase() || primary.name === primary.name.toLowerCase();
  const suggestedName = isAllUpperOrLower
    ? primary.name.toLowerCase().replace(/\b\w/g, ch => ch.toUpperCase())
    : primary.name;

  const newNameRaw = prompt(
    `Perbaiki Nama di Master Data (${isSiswa ? 'Siswa' : 'Karyawan'} • ${yearLabel}):\n` +
    (dupMasters.length ? `(Akan sekaligus menghapus ${dupMasters.length} duplikat entri master: ${dupMasters.map(d => d.name).join(', ')})\n` : '') +
    `Masukkan nama final yang benar:`,
    suggestedName
  );
  if (newNameRaw === null) return;
  const newName = newNameRaw.trim().replace(/\s+/g, ' ');
  if (!newName) return;

  const newGroupRaw = prompt(
    `Perbaiki ${isSiswa ? 'Kelas' : 'Divisi'} di Master Data untuk "${newName}":`,
    currentGroup
  );
  if (newGroupRaw === null) return;
  const newGroup = newGroupRaw.trim();

  if (window.showLoading) window.showLoading();
  try {
    // 1. Delete any duplicate master records for the same person
    for (const dm of dupMasters) {
      if (isSiswa) await api.deleteKFStudent(dm.id);
      else await api.deleteEmployee(dm.id);
    }

    // 2. Update primary master record
    if (isSiswa) {
      await api.updateKFStudent(primary.id, {
        nis: primary.nis || '',
        name: newName,
        studentClass: newGroup,
        gender: primary.gender || '',
        religion: primary.religion || ''
      });
    } else {
      await api.updateEmployee(primary.id, {
        name: newName,
        position: primary.position || '',
        division: newGroup,
        employmentStatus: primary.employment_status || '',
        presensiActive: primary._presensi_active || { [presensiType]: true }
      });
    }

    // 3. Also sync attendance records if name or division changed so everything stays 100% consistent
    let syncedCount = 0;
    const oldAttendanceSnapshots = [];
    const newAttendanceItems = [];
    if (newName !== primary.name || newGroup !== currentGroup) {
      const freshAtt = await api.getAttendance({ academicYear: yearLabel, presensiType, _noCache: true }).catch(() => []);
      const user = getCurrentUser();
      const matchSet = new Set([targetNorm, normName(newName)]);
      if (extraNorm) matchSet.add(extraNorm);

      const affected = (freshAtt || []).filter(r =>
        matchSet.has(normName(r.employee_name)) &&
        (r.employee_name !== newName || normGroup(r.employee_division) !== newGroup)
      );
      for (const r of affected) {
        const dt = String(r.attendance_date || '').slice(0, 10);
        if (!dt) continue;
        oldAttendanceSnapshots.push({
          attendance_date: dt,
          employee_name: r.employee_name,
          employee_position: r.employee_position || '',
          employee_division: r.employee_division || '',
          employee_status: r.employee_status || '',
          status: r.status,
          notes: r.notes || '',
          recorded_by: r.recorded_by || user?.username || 'admin',
          recorded_by_role: r.recorded_by_role || user?.role || 'admin'
        });
        await api.deleteAttendance({ date: dt, academicYear: yearLabel, presensiType, employeeName: r.employee_name });
        await api.saveAttendance({
          date: dt,
          academicYear: yearLabel,
          recordedBy: r.recorded_by || user?.username || 'admin',
          recordedByRole: r.recorded_by_role || user?.role || 'admin',
          presensiType,
          records: [{
            employee_name: newName,
            employee_position: isSiswa ? newGroup : (primary.position || r.employee_position || ''),
            employee_division: newGroup,
            employee_status: isSiswa ? (primary.nis || r.employee_status || '') : (primary.employment_status || r.employee_status || ''),
            status: r.status,
            notes: r.notes || ''
          }]
        });
        newAttendanceItems.push({ date: dt, name: newName });
        syncedCount++;
      }
    }

    recordAuditAction({
      actionType: 'edit_master',
      label: 'Perbaiki Master Data',
      summary: `${yearLabel} • "${primary.name}" → "${newName}" (${newGroup || 'Tanpa Divisi'})${dupMasters.length ? ` • -${dupMasters.length} duplikat master` : ''}${syncedCount ? ` • ${syncedCount} presensi disinkronkan` : ''}`,
      details: [
        `Master: "${primary.name}" (${currentGroup || '-'}) → "${newName}" (${newGroup || '-'})`,
        ...(dupMasters.length ? [`Duplikat master dihapus: ${dupMasters.map(d => d.name).join(', ')}`] : [])
      ],
      revertPayload: {
        yearLabel,
        yearId: yearObj?.id,
        presensiType,
        isSiswa,
        primaryId: primary.id,
        prevMaster: primary,
        deletedMasters: dupMasters,
        newAttendanceItems,
        oldAttendanceSnapshots
      }
    });

    clearApiCache();
    await loadAudit(true);
    showAuditToast(`✅ Master Data "${newName}" (${newGroup || '-'}) diperbarui${dupMasters.length ? `, ${dupMasters.length} duplikat dihapus` : ''}${syncedCount ? `, ${syncedCount} presensi disinkronkan` : ''}.`);
  } catch (err) {
    showAuditToast(`❌ Gagal perbaiki Master Data: ${err.message}`, true);
    alert(`Gagal perbaiki Master Data: ${err.message}`);
  } finally {
    if (window.hideLoading) window.hideLoading();
  }
}

async function handleMergeCanonicalName(issue, targetNormName, masterName, btnEl, batchAllDates = false, sourceNormName = null) {
  const user = getCurrentUser();
  const yearLabel = document.getElementById('audit-year')?.value || auditCurrentYearObj?.label || '';
  if (!user || !yearLabel || !targetNormName) return;

  const masterList = auditMasterByType[issue.presensiType] || [];
  const masterMember = masterList.find(m => normName(m.name) === targetNormName) || null;
  const canonicalName = masterMember ? masterMember.name : masterName;
  const canonicalDivision = masterMember ? (normGroup(masterMember.division) || '') : '';
  const canonicalPosition = masterMember ? (masterMember.position || '') : '';
  const canonicalStatus = masterMember ? (masterMember.status || '') : '';

  let allTypeRecs = auditRecordsCache.filter(r => (r.presensi_type || 'renungan_harian') === issue.presensiType);
  if (batchAllDates) {
    try {
      const fresh = await api.getAttendance({ academicYear: yearLabel, presensiType: issue.presensiType, _noCache: true });
      if (Array.isArray(fresh) && fresh.length > 0) allTypeRecs = fresh;
    } catch { /* fallback to cache */ }
  }

  // Group all records of this person (matching canonical OR typo source normName) by date
  const matchNorms = new Set([targetNormName]);
  if (sourceNormName) matchNorms.add(sourceNormName);
  const byDate = new Map();
  for (const r of allTypeRecs) {
    if (!matchNorms.has(normName(r.employee_name))) continue;
    const d = String(r.attendance_date || '').slice(0, 10);
    if (!d) continue;
    if (!batchAllDates && d !== issue.date) continue;
    if (!byDate.has(d)) byDate.set(d, []);
    byDate.get(d).push(r);
  }

  // Keep only dates that actually need merge or case normalization
  const targetDates = [...byDate.entries()].filter(([, list]) =>
    list.length > 1 || list.some(r => r.employee_name !== canonicalName)
  );
  if (!targetDates.length) {
    showAuditToast('Semua record untuk nama ini sudah sesuai Master Data.');
    return;
  }

  const totalRaw = targetDates.reduce((acc, [, list]) => acc + list.length, 0);
  const scopeDesc = batchAllDates
    ? `secara BATCH pada ${targetDates.length} tanggal (${totalRaw} record → ${targetDates.length} record)`
    : `pada ${formatDateID(issue.date)}`;

  const ok = confirm(
    `Gabungkan & samakan penulisan nama ke "${canonicalName}" ${scopeDesc}?\n\nSemua varian huruf besar/kecil atau duplikat untuk nama ini akan digabung menjadi 1 record bersih per tanggal dengan mempertahankan status kehadiran & catatan. Bisa di-revert kapan saja.`
  );
  if (!ok) return;

  const origText = btnEl ? btnEl.textContent : '';
  if (btnEl) { btnEl.disabled = true; btnEl.textContent = 'Menggabungkan...'; }
  if (window.showLoading) window.showLoading();

  try {
    const allOriginalRecords = [];
    const savedCanonicalItems = [];

    for (const [dt, list] of targetDates) {
      const sorted = [...list].sort((a, b) => (b.id || 0) - (a.id || 0));
      const best = sorted.find(r => r.status && r.status !== 'tidak_hadir_tk') || sorted[0];
      const uniqueRawNames = [...new Set(list.map(r => r.employee_name))];

      list.forEach(r => allOriginalRecords.push({
        attendance_date: dt,
        employee_name: r.employee_name,
        employee_position: r.employee_position || '',
        employee_division: r.employee_division || '',
        employee_status: r.employee_status || '',
        status: r.status,
        notes: r.notes || '',
        recorded_by: r.recorded_by || user.username,
        recorded_by_role: r.recorded_by_role || user.role
      }));

      for (const rawName of uniqueRawNames) {
        await api.deleteAttendance({
          date: dt,
          academicYear: yearLabel,
          presensiType: issue.presensiType,
          employeeName: rawName
        });
      }

      const mergedNotes = [...new Set(list.map(r => String(r.notes || '').trim()).filter(Boolean))].join(' | ');
      await api.saveAttendance({
        date: dt,
        academicYear: yearLabel,
        recordedBy: best.recorded_by || user.username,
        recordedByRole: best.recorded_by_role || user.role,
        presensiType: issue.presensiType,
        records: [{
          employee_name: canonicalName,
          employee_position: canonicalPosition || best.employee_position || '',
          employee_division: canonicalDivision || normGroup(best.employee_division) || '',
          employee_status: canonicalStatus || best.employee_status || '',
          status: best.status,
          notes: mergedNotes
        }]
      });
      savedCanonicalItems.push({ date: dt, name: canonicalName });
    }

    recordAuditAction({
      actionType: 'fix_duplicate',
      label: batchAllDates ? 'Batch Merge Nama' : 'Samakan Nama Master',
      summary: `${issue.presensiLabel} • "${canonicalName}" (${targetDates.length} tanggal, ${totalRaw} → ${targetDates.length} record)`,
      details: targetDates.slice(0, 6).map(([dt, list]) => `${formatDateID(dt)}: ${list.map(r => `"${r.employee_name}"`).join(' + ')} → "${canonicalName}"`),
      revertPayload: {
        date: issue.date,
        academicYear: yearLabel,
        presensiType: issue.presensiType,
        savedCanonicalItems,
        originalRecords: allOriginalRecords
      }
    });

    clearApiCache();
    await loadAudit(true);
    showAuditToast(
      `✅ Berhasil menggabungkan & menyamakan nama "${canonicalName}" pada ${targetDates.length} tanggal.`,
      false,
      {
        label: `🛠️ Perbaiki Master "${canonicalName}"`,
        onClick: () => handleEditMasterData({
          presensiType: issue.presensiType,
          isSiswa: !!issue.isSiswa,
          currentName: canonicalName,
          sourceNormName
        })
      }
    );
  } catch (err) {
    showAuditToast(`❌ Gagal merge nama: ${err.message}`, true);
    alert(`Gagal merge nama: ${err.message}`);
    if (btnEl) { btnEl.disabled = false; btnEl.textContent = origText; }
  } finally {
    if (window.hideLoading) window.hideLoading();
  }
}

async function handleFixDuplicates(issue, btnEl) {
  const user = getCurrentUser();
  const yearLabel = document.getElementById('audit-year')?.value || auditCurrentYearObj?.label || '';
  const groups = issue.duplicateGroups || [];
  if (!user || !yearLabel || !groups.length) return;

  const previewLines = groups.slice(0, 6).map(g =>
    `• ${g.canonicalName} (${g.records.length}x → 1 record: status ${g.chosenRecord.status})`
  ).join('\n');

  const ok = confirm(
    `Gabungkan & hapus duplikat nama pada ${formatDateID(issue.date)} (${issue.presensiLabel})?\n\n${previewLines}${groups.length > 6 ? `\n+${groups.length - 6} lainnya` : ''}\n\n1 record terbaik per nama akan dipertahankan (mengikuti nama Master Data), dan bisa di-revert kapan saja di Riwayat Aksi.`
  );
  if (!ok) return;

  const origText = btnEl ? btnEl.textContent : '';
  if (btnEl) { btnEl.disabled = true; btnEl.textContent = 'Merapikan...'; }
  if (window.showLoading) window.showLoading();

  try {
    const allOriginalRecords = [];
    const savedCanonicalNames = [];

    for (const g of groups) {
      const uniqueRawNames = [...new Set(g.records.map(r => r.employee_name))];
      g.records.forEach(r => allOriginalRecords.push({
        employee_name: r.employee_name,
        employee_position: r.employee_position || '',
        employee_division: r.employee_division || '',
        employee_status: r.employee_status || '',
        status: r.status,
        notes: r.notes || '',
        recorded_by: r.recorded_by || user.username,
        recorded_by_role: r.recorded_by_role || user.role
      }));

      // Delete all raw duplicate name variants for this person on this date
      for (const rawName of uniqueRawNames) {
        await api.deleteAttendance({
          date: issue.date,
          academicYear: yearLabel,
          presensiType: issue.presensiType,
          employeeName: rawName
        });
      }

      // Merge any unique non-empty notes
      const mergedNotes = [...new Set(g.records.map(r => String(r.notes || '').trim()).filter(Boolean))].join(' | ');
      const chosen = g.chosenRecord;
      await api.saveAttendance({
        date: issue.date,
        academicYear: yearLabel,
        recordedBy: chosen.recorded_by || user.username,
        recordedByRole: chosen.recorded_by_role || user.role,
        presensiType: issue.presensiType,
        records: [{
          employee_name: g.canonicalName,
          employee_position: g.canonicalPosition,
          employee_division: g.canonicalDivision,
          employee_status: g.canonicalStatus,
          status: chosen.status,
          notes: mergedNotes
        }]
      });
      savedCanonicalNames.push(g.canonicalName);
    }

    recordAuditAction({
      actionType: 'fix_duplicate',
      label: 'Hapus Duplikat Nama',
      summary: `${formatDateID(issue.date)} • ${issue.presensiLabel} • ${groups.length} nama dirapikan (${allOriginalRecords.length} → ${groups.length} record)`,
      details: groups.slice(0, 6).map(g => `${g.canonicalName}: ${g.records.length} record digabung jadi 1 (${g.chosenRecord.status})`),
      revertPayload: {
        date: issue.date,
        academicYear: yearLabel,
        presensiType: issue.presensiType,
        savedCanonicalNames,
        originalRecords: allOriginalRecords
      }
    });

    clearApiCache();
    await loadAudit(true);
    showAuditToast(`✅ Berhasil merapikan ${groups.length} nama duplikat pada ${formatDateID(issue.date)}.`);
  } catch (err) {
    showAuditToast(`❌ Gagal merapikan duplikat: ${err.message}`, true);
    alert(`Gagal merapikan duplikat: ${err.message}`);
    if (btnEl) { btnEl.disabled = false; btnEl.textContent = origText; }
  } finally {
    if (window.hideLoading) window.hideLoading();
  }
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
      ...(item.missingGroups || []).map(g =>
        `<span class="audit-pill audit-pill-missing" title="Belum ada input sama sekali">${escapeHtml(g.group)}: 0/${g.total}</span>`
      ),
      ...(item.recordedGroups || []).map(g =>
        `<span class="audit-pill audit-pill-ok" title="Sudah terinput">${escapeHtml(g.group)}: ${g.recorded}/${g.total}</span>`
      )
    ].join('');

    let detailsHtml = '';
    if (item.kind === 'master_mismatch') {
      const liParts = [];
      if (item.unknownRecords && item.unknownRecords.length > 0) {
        const uniqNames = [...new Map(item.unknownRecords.map(u => [normName(u.name), u.name])).values()];
        liParts.push(`<li>Tidak ada / nonaktif di master: ${escapeHtml(uniqNames.slice(0, 6).join(', '))}${uniqNames.length > 6 ? ` +${uniqNames.length - 6} lainnya` : ''}</li>`);
      }
      if (item.typoMatchRecords && item.typoMatchRecords.length > 0) {
        const uniqTypo = [...new Map(item.typoMatchRecords.map(d => [d.recordNorm, d])).values()];
        uniqTypo.forEach(d => {
          liParts.push(`
            <li class="audit-div-diff-row">
              <span>Kemungkinan typo (beda ${d.dist} huruf): <code>${escapeHtml(d.recordName)}</code> → Master: <strong>${escapeHtml(d.masterName)}</strong></span>
              <span class="audit-migrate-btns">
                <button type="button" class="btn btn-primary btn-xs audit-merge-name-btn"
                  data-issue-id="${escapeHtml(item.id)}"
                  data-norm-name="${escapeHtml(d.masterNorm)}"
                  data-source-norm="${escapeHtml(d.recordNorm)}"
                  data-master-name="${escapeHtml(d.masterName)}"
                  data-batch="0">
                  🔄 Gabung (Tgl Ini)
                </button>
                <button type="button" class="btn btn-secondary btn-xs audit-merge-name-btn"
                  data-issue-id="${escapeHtml(item.id)}"
                  data-norm-name="${escapeHtml(d.masterNorm)}"
                  data-source-norm="${escapeHtml(d.recordNorm)}"
                  data-master-name="${escapeHtml(d.masterName)}"
                  data-batch="1">
                  ⚡ Batch Merge Semua Tgl
                </button>
                <button type="button" class="btn btn-text btn-xs audit-edit-master-btn"
                  data-issue-id="${escapeHtml(item.id)}"
                  data-master-name="${escapeHtml(d.masterName)}"
                  data-source-norm="${escapeHtml(d.recordNorm || '')}"
                  title="Edit / perbaiki langsung entri Master Data untuk ${escapeHtml(d.masterName)}">
                  🛠️ Perbaiki Master
                </button>
              </span>
            </li>
          `);
        });
      }
      if (item.nameCaseDiffRecords && item.nameCaseDiffRecords.length > 0) {
        const uniqCase = [...new Map(item.nameCaseDiffRecords.map(d => [normName(d.masterName), d])).values()];
        uniqCase.forEach(d => {
          liParts.push(`
            <li class="audit-div-diff-row">
              <span>Nama beda huruf: <code>${escapeHtml(d.recordName)}</code> → Master: <strong>${escapeHtml(d.masterName)}</strong></span>
              <span class="audit-migrate-btns">
                <button type="button" class="btn btn-primary btn-xs audit-merge-name-btn"
                  data-issue-id="${escapeHtml(item.id)}"
                  data-norm-name="${escapeHtml(normName(d.masterName))}"
                  data-master-name="${escapeHtml(d.masterName)}"
                  data-batch="0">
                  🔄 Samakan (Tgl Ini)
                </button>
                <button type="button" class="btn btn-secondary btn-xs audit-merge-name-btn"
                  data-issue-id="${escapeHtml(item.id)}"
                  data-norm-name="${escapeHtml(normName(d.masterName))}"
                  data-master-name="${escapeHtml(d.masterName)}"
                  data-batch="1">
                  ⚡ Batch Merge Semua Tgl
                </button>
                <button type="button" class="btn btn-text btn-xs audit-edit-master-btn"
                  data-issue-id="${escapeHtml(item.id)}"
                  data-master-name="${escapeHtml(d.masterName)}"
                  data-source-norm="${escapeHtml(d.recordNorm || '')}"
                  title="Edit / perbaiki langsung entri Master Data untuk ${escapeHtml(d.masterName)}">
                  🛠️ Perbaiki Master
                </button>
              </span>
            </li>
          `);
        });
      }
      if (item.divisionDiffRecords && item.divisionDiffRecords.length > 0) {
        item.divisionDiffRecords.forEach(d => {
          liParts.push(`
            <li class="audit-div-diff-row">
              <span><strong>${escapeHtml(d.name)}</strong> (record: <code>${escapeHtml(d.recordDivision)}</code> → master: <code>${escapeHtml(d.masterDivision)}</code>)</span>
              <span class="audit-migrate-btns">
                <button type="button" class="btn btn-primary btn-xs audit-migrate-one-btn"
                  data-issue-id="${escapeHtml(item.id)}"
                  data-emp-name="${escapeHtml(d.name)}"
                  data-batch="0"
                  title="Migrasikan divisi ${escapeHtml(d.name)} ke ${escapeHtml(d.masterDivision)} hanya pada tanggal ini">
                  🔄 Ke ${escapeHtml(d.masterDivision)} (Tgl Ini)
                </button>
                <button type="button" class="btn btn-secondary btn-xs audit-migrate-one-btn"
                  data-issue-id="${escapeHtml(item.id)}"
                  data-emp-name="${escapeHtml(d.name)}"
                  data-batch="1"
                  title="Batch migrasikan semua tanggal untuk ${escapeHtml(d.name)} ke ${escapeHtml(d.masterDivision)}">
                  ⚡ Batch Semua Tgl
                </button>
              </span>
            </li>
          `);
        });
      }
      const otherDetails = (item.details || []).filter(t => t.startsWith('Status tidak dikenal:'));
      otherDetails.forEach(t => liParts.push(`<li>${escapeHtml(t)}</li>`));
      if (liParts.length > 0) {
        detailsHtml = `<ul class="audit-detail-list">${liParts.join('')}</ul>`;
      }
    } else if (item.kind === 'duplicate_name' && item.duplicateGroups && item.duplicateGroups.length > 0) {
      detailsHtml = `<ul class="audit-detail-list">${item.duplicateGroups.map(g => `
        <li class="audit-div-diff-row">
          <span><strong>${escapeHtml(g.canonicalName)}</strong> (${g.records.length}x): ${escapeHtml(g.records.map(r => `"${r.employee_name}" [${r.status}]`).join(' vs '))}</span>
          <button type="button" class="btn btn-secondary btn-xs audit-merge-name-btn"
            data-issue-id="${escapeHtml(item.id)}"
            data-norm-name="${escapeHtml(g.normName)}"
            data-master-name="${escapeHtml(g.canonicalName)}"
            data-batch="1"
            title="Gabungkan & samakan semua tanggal untuk ${escapeHtml(g.canonicalName)}">
            ⚡ Batch Merge Semua Tgl
          </button>
        </li>
      `).join('')}</ul>`;
    } else if (item.details && item.details.length > 0) {
      detailsHtml = `<ul class="audit-detail-list">${item.details.map(d => `<li>${escapeHtml(d)}</li>`).join('')}</ul>`;
    }

    let actionBarHtml = '';
    if (item.kind === 'missing_division') {
      const targetOptions = (item.missingGroups || []).length > 1
        ? `<select class="audit-target-select" data-issue-id="${escapeHtml(item.id)}" title="Pilih jenjang yang mau di-autofix">
             <option value="__ALL__">Semua Kosong (${item.missingGroups.length} ${escapeHtml(item.groupNoun.toLowerCase())})</option>
             ${item.missingGroups.map(g => `<option value="${escapeHtml(g.group)}">${escapeHtml(g.group)} saja (0/${g.total})</option>`).join('')}
           </select>`
        : '';
      actionBarHtml = `
        <div class="audit-fix-bar">
          ${targetOptions}
          <button class="btn btn-primary btn-sm audit-autofix-prev" data-issue-id="${escapeHtml(item.id)}">⚡ Autofill Tanggal Sebelumnya</button>
          <button class="btn btn-danger btn-sm audit-autofix-absent" data-issue-id="${escapeHtml(item.id)}">🚫 Tandai Tidak Hadir Semua</button>
          <button class="btn btn-secondary btn-sm audit-jump-btn"
            data-date="${escapeHtml(item.date)}"
            data-type="${escapeHtml(item.presensiType)}"
            data-year="${escapeHtml(yearLabel)}"
            data-division="${escapeHtml(item.actionDivision || 'all')}">
            Buka di Presensi →
          </button>
          <button class="btn btn-text btn-sm audit-ignore-issue-btn" data-issue-id="${escapeHtml(item.id)}" title="Abaikan peringatan ini (bisa diaktifkan kembali di tab Data Diabaikan)">🙈 Abaikan</button>
        </div>
      `;
    } else if (item.kind === 'master_mismatch') {
      const btns = [];
      if (item.divisionDiffRecords && item.divisionDiffRecords.length > 0) {
        btns.push(`<button class="btn btn-primary btn-sm audit-fix-sync-div" data-issue-id="${escapeHtml(item.id)}">🔄 Sinkronkan Divisi ke Master (${item.divisionDiffRecords.length})</button>`);
      }
      if (item.unknownRecords && item.unknownRecords.length > 0) {
        const uniqUnknowns = [...new Map(item.unknownRecords.map(u => [normName(u.name), u.name])).values()];
        if (uniqUnknowns.length > 1) {
          btns.push(`<select class="audit-unknown-select" data-issue-id="${escapeHtml(item.id)}" title="Pilih nama yang mau diabaikan">
            <option value="__ALL__">Semua nama tak terdaftar (${uniqUnknowns.length})</option>
            ${uniqUnknowns.map(n => `<option value="${escapeHtml(n)}">${escapeHtml(n)}</option>`).join('')}
          </select>`);
        }
        btns.push(`<button class="btn btn-secondary btn-sm audit-fix-add-master" data-issue-id="${escapeHtml(item.id)}">➕ Tambah/Aktifkan ke Master (${uniqUnknowns.length})</button>`);
        btns.push(`<button class="btn btn-text btn-sm audit-fix-ignore-unknown" data-issue-id="${escapeHtml(item.id)}" data-scope="date" title="Abaikan nama ini hanya pada tanggal ${escapeHtml(formatDateID(item.date))} (tanggal lain tetap diperiksa)">🙈 Abaikan Tanggal Ini</button>`);
        btns.push(`<button class="btn btn-text btn-sm audit-fix-ignore-unknown" data-issue-id="${escapeHtml(item.id)}" data-scope="all" title="Abaikan nama ini di semua tanggal pada kategori ini">🙈 Abaikan Semua Tanggal</button>`);
      }
      if (btns.length > 0) {
        actionBarHtml = `<div class="audit-fix-bar">${btns.join('')}</div>`;
      }
    } else if (item.kind === 'duplicate_name') {
      actionBarHtml = `
        <div class="audit-fix-bar">
          <button class="btn btn-primary btn-sm audit-fix-dup-btn" data-issue-id="${escapeHtml(item.id)}">🧹 Gabungkan &amp; Hapus Duplikat (${(item.duplicateGroups || []).length})</button>
          <button class="btn btn-text btn-sm audit-ignore-issue-btn" data-issue-id="${escapeHtml(item.id)}" title="Abaikan peringatan ini (bisa diaktifkan kembali di tab Peringatan Diabaikan)">🙈 Abaikan</button>
        </div>
      `;
    } else if (item.kind === 'off_schedule') {
      actionBarHtml = `
        <div class="audit-fix-bar">
          <button class="btn btn-text btn-sm audit-ignore-issue-btn" data-issue-id="${escapeHtml(item.id)}" title="Abaikan peringatan ini (bisa diaktifkan kembali di tab Peringatan Diabaikan)">🙈 Abaikan Peringatan Ini</button>
        </div>
      `;
    }

    return `
      <div class="audit-card audit-sev-${escapeHtml(item.severity)}">
        <div class="audit-card-top">
          <div class="audit-card-meta">
            <span class="audit-badge audit-badge-${escapeHtml(item.severity)}">${sevLabels[item.severity] || item.severity}</span>
            <span class="audit-kind-tag">${escapeHtml(item.kindLabel)}</span>
            <span class="audit-date-tag">${escapeHtml(formatDateID(item.date))}</span>
            <span class="audit-type-tag">${escapeHtml(item.presensiIcon)} ${escapeHtml(item.presensiLabel)}</span>
          </div>
        </div>
        <div class="audit-card-title">${escapeHtml(item.title)}</div>
        ${pillsHtml ? `<div class="audit-pills-row">${pillsHtml}</div>` : `<div class="audit-card-summary">${escapeHtml(item.summary)}</div>`}
        ${detailsHtml}
        ${actionBarHtml}
      </div>
    `;
  }).join('');

  const issueById = new Map(filtered.map(i => [i.id, i]));

  const getSelectedGroup = (issueId) => {
    const sel = listEl.querySelector(`.audit-target-select[data-issue-id="${CSS.escape(issueId)}"]`);
    if (!sel || sel.value === '__ALL__') return null;
    return sel.value;
  };

  listEl.querySelectorAll('.audit-autofix-prev').forEach(btn => {
    btn.onclick = () => {
      const issue = issueById.get(btn.dataset.issueId);
      if (issue) handleAutofixMissing(issue, 'nearest_prev', getSelectedGroup(issue.id), btn);
    };
  });

  listEl.querySelectorAll('.audit-autofix-absent').forEach(btn => {
    btn.onclick = () => {
      const issue = issueById.get(btn.dataset.issueId);
      if (issue) handleAutofixMissing(issue, 'absent_all', getSelectedGroup(issue.id), btn);
    };
  });

  listEl.querySelectorAll('.audit-migrate-one-btn').forEach(btn => {
    btn.onclick = () => {
      const issue = issueById.get(btn.dataset.issueId);
      if (issue) handleFixMasterSyncDivision(issue, btn, btn.dataset.empName, btn.dataset.batch === '1');
    };
  });

  listEl.querySelectorAll('.audit-fix-sync-div').forEach(btn => {
    btn.onclick = () => {
      const issue = issueById.get(btn.dataset.issueId);
      if (issue) handleFixMasterSyncDivision(issue, btn);
    };
  });

  listEl.querySelectorAll('.audit-fix-add-master').forEach(btn => {
    btn.onclick = () => {
      const issue = issueById.get(btn.dataset.issueId);
      if (issue) handleFixMasterAddUnknown(issue, btn);
    };
  });

  listEl.querySelectorAll('.audit-fix-ignore-unknown').forEach(btn => {
    btn.onclick = () => {
      const issue = issueById.get(btn.dataset.issueId);
      if (!issue) return;
      const sel = listEl.querySelector(`.audit-unknown-select[data-issue-id="${CSS.escape(issue.id)}"]`);
      const targetName = (sel && sel.value !== '__ALL__') ? sel.value : null;
      handleIgnoreUnknowns(issue, targetName, btn.dataset.scope || 'date');
    };
  });

  listEl.querySelectorAll('.audit-edit-master-btn').forEach(btn => {
    btn.onclick = () => {
      const issue = issueById.get(btn.dataset.issueId);
      if (issue) {
        handleEditMasterData({
          presensiType: issue.presensiType,
          isSiswa: !!issue.isSiswa,
          currentName: btn.dataset.masterName,
          sourceNormName: btn.dataset.sourceNorm || null
        });
      }
    };
  });

  listEl.querySelectorAll('.audit-merge-name-btn').forEach(btn => {
    btn.onclick = () => {
      const issue = issueById.get(btn.dataset.issueId);
      if (issue) handleMergeCanonicalName(issue, btn.dataset.normName, btn.dataset.masterName, btn, btn.dataset.batch === '1', btn.dataset.sourceNorm || null);
    };
  });

  listEl.querySelectorAll('.audit-fix-dup-btn').forEach(btn => {
    btn.onclick = () => {
      const issue = issueById.get(btn.dataset.issueId);
      if (issue) handleFixDuplicates(issue, btn);
    };
  });

  listEl.querySelectorAll('.audit-ignore-issue-btn').forEach(btn => {
    btn.onclick = () => {
      const issue = issueById.get(btn.dataset.issueId);
      if (issue) handleIgnoreIssue(issue, getSelectedGroup(issue.id));
    };
  });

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


function switchAuditTab(tabName) {
  activeAuditTab = ['issues', 'ignored', 'ignored-master', 'history'].includes(tabName) ? tabName : 'issues';
  document.querySelectorAll('.audit-subtab').forEach(btn => {
    btn.classList.toggle('active', btn.dataset.auditTab === activeAuditTab);
  });
  const issuesPane = document.getElementById('audit-pane-issues');
  const ignoredPane = document.getElementById('audit-pane-ignored');
  const ignoredMasterPane = document.getElementById('audit-pane-ignored-master');
  const historyPane = document.getElementById('audit-pane-history');
  if (issuesPane) issuesPane.classList.toggle('hidden', activeAuditTab !== 'issues');
  if (ignoredPane) ignoredPane.classList.toggle('hidden', activeAuditTab !== 'ignored');
  if (ignoredMasterPane) ignoredMasterPane.classList.toggle('hidden', activeAuditTab !== 'ignored-master');
  if (historyPane) historyPane.classList.toggle('hidden', activeAuditTab !== 'history');
  if (activeAuditTab === 'ignored') renderIgnoredTab();
  if (activeAuditTab === 'ignored-master') renderIgnoredMasterTab();
  if (activeAuditTab === 'history') renderAuditHistory();
}

async function handleRevertAction(actionId, btnEl) {
  const entry = getAuditHistory().find(x => x.id === actionId);
  if (!entry || entry.revertedAt) return;

  const ok = confirm(
    `Konfirmasi Revert Aksi Data Audit\n\nAksi: ${entry.label}\nRingkasan: ${entry.summary}\n\nPerubahan dari aksi ini akan dikembalikan ke kondisi sebelumnya. Lanjutkan?`
  );
  if (!ok) return;

  if (btnEl) { btnEl.disabled = true; btnEl.textContent = 'Merevert...'; }
  if (window.showLoading) window.showLoading();

  try {
    const p = entry.revertPayload || {};
    if (entry.actionType === 'autofill_prev' || entry.actionType === 'autofill_absent') {
      for (const empName of (p.createdNames || [])) {
        await api.deleteAttendance({
          date: p.date,
          academicYear: p.academicYear,
          presensiType: p.presensiType,
          employeeName: empName
        });
      }
    } else if (entry.actionType === 'sync_division') {
      for (const orig of (p.originalRecords || [])) {
        const recDate = orig.attendance_date || p.date;
        await api.deleteAttendance({
          date: recDate,
          academicYear: p.academicYear,
          presensiType: p.presensiType,
          employeeName: orig.employee_name
        });
        await api.saveAttendance({
          date: recDate,
          academicYear: p.academicYear,
          recordedBy: orig.recorded_by || 'admin',
          recordedByRole: orig.recorded_by_role || 'admin',
          presensiType: p.presensiType,
          records: [{
            employee_name: orig.employee_name,
            employee_position: orig.employee_position || '',
            employee_division: orig.employee_division || '',
            employee_status: orig.employee_status || '',
            status: orig.status,
            notes: orig.notes || ''
          }]
        });
      }
    } else if (entry.actionType === 'add_master') {
      // Revert reactivated items
      for (const item of (p.reactivatedItems || [])) {
        if (item.isSiswa) {
          await api.updateKFStudent(item.id, { toggleActive: false });
        } else {
          await api.updateEmployee(item.id, {
            name: item.name,
            position: item.position || '',
            division: item.division || '',
            employmentStatus: item.employmentStatus || '',
            presensiActive: item.prevPresensiActive || { [p.presensiType]: false }
          });
        }
      }
      // Revert newly added master items
      if ((p.addedItems || []).length > 0) {
        if (p.isSiswa) {
          const allS = await api.getKFStudents({ academicYear: p.yearLabel }).catch(() => []);
          const byNorm = new Map((allS || []).map(x => [normName(x.name), x]));
          for (const added of p.addedItems) {
            const found = byNorm.get(normName(added.name));
            if (found) await api.deleteKFStudent(found.id);
          }
        } else {
          const allE = await api.getEmployees({ academicYear: p.yearLabel }).catch(() => []);
          const byNorm = new Map((allE || []).map(x => [normName(x.name), x]));
          for (const added of p.addedItems) {
            const found = byNorm.get(normName(added.name));
            if (found) await api.deleteEmployee(found.id);
          }
        }
      }
    } else if (entry.actionType === 'ignore_unknown') {
      for (const k of (p.keys || [])) removeIgnoredUnknown(k);
    } else if (entry.actionType === 'unignore_unknown') {
      if (Array.isArray(p.restoredEntries) && p.restoredEntries.length > 0) {
        addIgnoredUnknowns(p.restoredEntries);
      }
    } else if (entry.actionType === 'ignore_issue') {
      for (const k of (p.keys || [])) removeIgnoredIssue(k);
    } else if (entry.actionType === 'unignore_issue') {
      if (Array.isArray(p.restoredEntries) && p.restoredEntries.length > 0) {
        addIgnoredIssues(p.restoredEntries);
      }
    } else if (entry.actionType === 'edit_master') {
      const pm = p.prevMaster;
      if (pm) {
        if (p.isSiswa) {
          await api.updateKFStudent(p.primaryId, {
            nis: pm.nis || '',
            name: pm.name,
            studentClass: pm.class || '',
            gender: pm.gender || '',
            religion: pm.religion || ''
          });
        } else {
          await api.updateEmployee(p.primaryId, {
            name: pm.name,
            position: pm.position || '',
            division: pm.division || '',
            employmentStatus: pm.employment_status || '',
            presensiActive: pm._presensi_active || {}
          });
        }
      }
      for (const dm of (p.deletedMasters || [])) {
        if (p.isSiswa && p.yearId) {
          await api.addKFStudent({
            nis: dm.nis || '', name: dm.name, studentClass: dm.class || '',
            gender: dm.gender || '', religion: dm.religion || '', academicYearId: p.yearId
          });
        } else if (!p.isSiswa && p.yearId) {
          await api.addEmployee({
            name: dm.name, position: dm.position || '', division: dm.division || '',
            employmentStatus: dm.employment_status || '', academicYearId: p.yearId
          });
        }
      }
      for (const item of (p.newAttendanceItems || [])) {
        await api.deleteAttendance({ date: item.date, academicYear: p.yearLabel, presensiType: p.presensiType, employeeName: item.name });
      }
      for (const orig of (p.oldAttendanceSnapshots || [])) {
        await api.saveAttendance({
          date: orig.attendance_date,
          academicYear: p.yearLabel,
          recordedBy: orig.recorded_by || 'admin',
          recordedByRole: orig.recorded_by_role || 'admin',
          presensiType: p.presensiType,
          records: [{
            employee_name: orig.employee_name,
            employee_position: orig.employee_position || '',
            employee_division: orig.employee_division || '',
            employee_status: orig.employee_status || '',
            status: orig.status,
            notes: orig.notes || ''
          }]
        });
      }
    } else if (entry.actionType === 'fix_duplicate') {
      if (Array.isArray(p.savedCanonicalItems) && p.savedCanonicalItems.length > 0) {
        for (const item of p.savedCanonicalItems) {
          await api.deleteAttendance({
            date: item.date,
            academicYear: p.academicYear,
            presensiType: p.presensiType,
            employeeName: item.name
          });
        }
      } else {
        for (const cname of (p.savedCanonicalNames || [])) {
          await api.deleteAttendance({
            date: p.date,
            academicYear: p.academicYear,
            presensiType: p.presensiType,
            employeeName: cname
          });
        }
      }
      for (const orig of (p.originalRecords || [])) {
        await api.saveAttendance({
          date: orig.attendance_date || p.date,
          academicYear: p.academicYear,
          recordedBy: orig.recorded_by || 'admin',
          recordedByRole: orig.recorded_by_role || 'admin',
          presensiType: p.presensiType,
          records: [{
            employee_name: orig.employee_name,
            employee_position: orig.employee_position || '',
            employee_division: orig.employee_division || '',
            employee_status: orig.employee_status || '',
            status: orig.status,
            notes: orig.notes || ''
          }]
        });
      }
    } else if (entry.actionType === 'unignore_bulk') {
      if (Array.isArray(p.restoredIssues) && p.restoredIssues.length > 0) addIgnoredIssues(p.restoredIssues);
      if (Array.isArray(p.restoredUnknowns) && p.restoredUnknowns.length > 0) addIgnoredUnknowns(p.restoredUnknowns);
    }

    markHistoryReverted(entry.id);
    clearApiCache();
    await loadAudit(true);
    showAuditToast(`↩️ Berhasil revert aksi "${entry.label}" (${entry.summary}).`);
  } catch (err) {
    showAuditToast(`❌ Gagal revert: ${err.message}`, true);
    if (btnEl) { btnEl.disabled = false; btnEl.textContent = '↩️ Revert'; }
  } finally {
    if (window.hideLoading) window.hideLoading();
  }
}

function renderAuditHistory() {
  const container = document.getElementById('audit-history-list');
  if (!container) return;
  const list = getAuditHistory();

  if (!list.length) {
    container.innerHTML = '<div class="audit-empty">Belum ada riwayat aksi dari Data Audit. Setiap aksi autofix, sinkronisasi master, atau abaikan akan otomatis tercatat di sini dan dapat direvert.</div>';
    return;
  }

  const hasReverted = list.some(x => x.revertedAt);
  const toolbar = hasReverted
    ? `<div style="display:flex;justify-content:flex-end;margin-bottom:10px"><button type="button" id="audit-prune-reverted" class="btn btn-text btn-sm">Bersihkan yang Sudah Direvert</button></div>`
    : '';

  container.innerHTML = toolbar + list.map(entry => {
    const isReverted = !!entry.revertedAt;
    const detailsHtml = (entry.details && entry.details.length)
      ? `<ul class="audit-detail-list">${entry.details.map(d => `<li>${escapeHtml(d)}</li>`).join('')}</ul>`
      : '';
    const statusOrBtn = isReverted
      ? `<span class="audit-reverted-pill">✓ Direvert pada ${escapeHtml(formatDateTimeID(entry.revertedAt))}</span>`
      : `<button type="button" class="btn btn-secondary btn-sm audit-revert-btn" data-action-id="${escapeHtml(entry.id)}">↩️ Revert</button>`;

    return `
      <div class="audit-card ${isReverted ? 'audit-history-reverted' : 'audit-sev-info'}">
        <div class="audit-card-top">
          <div class="audit-card-meta">
            <span class="audit-badge ${isReverted ? 'audit-badge-reverted' : 'audit-badge-info'}">${escapeHtml(entry.label)}</span>
            <span class="audit-date-tag">${escapeHtml(formatDateTimeID(entry.timestamp))}</span>
            <span class="audit-type-tag">oleh ${escapeHtml(entry.actor)}</span>
          </div>
          ${statusOrBtn}
        </div>
        <div class="audit-card-title">${escapeHtml(entry.summary)}</div>
        ${detailsHtml}
      </div>
    `;
  }).join('');

  container.querySelectorAll('.audit-revert-btn').forEach(btn => {
    btn.onclick = () => handleRevertAction(btn.dataset.actionId, btn);
  });

  const pruneBtn = container.querySelector('#audit-prune-reverted');
  if (pruneBtn) {
    pruneBtn.onclick = () => {
      saveAuditHistory(getAuditHistory().filter(x => !x.revertedAt));
      renderAuditHistory();
      updateHistoryTabBadge();
    };
  }
}
