const CATEGORIES = ['Vokal solo', 'Dance beregu', 'Vokal grup rohani', 'Ranking 1 Alkitab'];
const TEAM_CATEGORIES = CATEGORIES.slice(1, 3);
const FIRST_ROW = 2;
const LAST_ROW = 1000;
const MAX_CHANGES = 100;
const DRAW_HISTORY_LIMIT = 20;
const JUDGE_SESSION_DURATION_MS = 12 * 60 * 60 * 1000;

function doPost(event) {
  try {
    const body = event && event.postData && event.postData.contents;
    if (!body || body.length > 60000) return reply({error: 'bad_request'});
    let request;
    try {
      request = JSON.parse(body);
    } catch {
      return reply({error: 'bad_request'});
    }
    if (!request || !['load', 'save', 'judge_login', 'presenter_login', 'presenter_quiz', 'sync_draw', 'draw_history'].includes(request.action)) return reply({error: 'bad_request'});

    const properties = PropertiesService.getScriptProperties();
    const sheetId = properties.getProperty('SPREADSHEET_ID');
    const expected = properties.getProperty('JUDGE_ACCESS_CODE');
    if (!sheetId || !expected || !/^[a-f0-9]{24}$/i.test(expected)) return reply({error: 'not_configured'});
    const sharedCodeAccepted = sameCode(request.code, expected);
    if (request.action === 'judge_login' && sharedCodeAccepted) {
      return reply({ok: true, session: createJudgeSession(expected)});
    }
    if (!sharedCodeAccepted) {
      if (!['judge_login', 'load', 'save'].includes(request.action) || !validJudgeSession(request.session, expected)) {
        return reply({error: request.session ? 'session_expired' : 'invalid_code'});
      }
    }
    if (request.action === 'judge_login') return reply({ok: true});
    if (request.action === 'presenter_login') return reply({ok: true});

    const spreadsheet = SpreadsheetApp.openById(sheetId);
    if (request.action === 'presenter_quiz') return reply(readPresenterQuiz(spreadsheet));
    const sheet = spreadsheet.getSheetByName('Penilaian');
    if (!sheet) return reply({error: 'not_configured'});
    if (request.action === 'draw_history') {
      const draw = spreadsheet.getSheetByName('Undian');
      if (!draw) return reply({error: 'not_configured'});
      const registration = linkedRegistration(spreadsheet);
      if (registration?.error) return reply({error: registration.error});
      return reply(changeDrawHistory(draw, request, registration?.keys));
    }
    if (request.action === 'sync_draw') {
      const draw = spreadsheet.getSheetByName('Undian');
      if (!draw) return reply({error: 'not_configured'});
      const incoming = parseDrawEntries(request.entries);
      if (!incoming) return reply({error: 'bad_draw'});
      const registration = linkedRegistration(spreadsheet);
      if (registration?.error) return reply({error: registration.error});
      if (registration?.keys && incoming.some(row => !registration.keys.has(drawParticipantKey(row)))) {
        return reply({error: 'participant_changed'});
      }
      return reply(syncDraw(draw, sheet, incoming, false, registration?.keys));
    }
    if (request.action === 'load') return readParticipants(spreadsheet, sheet, request);
    const isPodiumEdit = Array.isArray(request.changes) && request.changes.some(edit =>
      typeof edit?.cell === 'string' && /^Q\d+$/.test(edit.cell));
    const registration = isPodiumEdit ? linkedRegistration(spreadsheet) : null;
    if (registration?.error) return reply({error: registration.error});
    return reply(saveChanges(sheet, request.changes, registration?.keys));
  } catch (error) {
    console.error(error.message);
    return reply({error: 'service_unavailable'});
  }
}

function readPresenterQuiz(spreadsheet) {
  const sheet = spreadsheet.getSheetByName('Bank Soal Ranking 1');
  if (!sheet || sheet.getLastRow() !== 44) return {error: 'quiz_unavailable'};
  const rows = sheet.getRange(2, 1, 43, 8).getDisplayValues();
  const quiz = [];
  for (const [i, row] of rows.entries()) {
    const [number, question, a, b, c, d, answer, reference] = row.map(value => value.trim());
    const options = [a, b, c, d];
    if (Number(number) !== i + 1 || !question || options.some(option => !option) ||
        new Set(options).size !== 4 || !/^[ABCD]$/.test(answer) || !reference) return {error: 'quiz_unavailable'};
    quiz.push({number: i + 1, question, options, answer, reference});
  }
  return {ok: true, quiz};
}

function linkedRegistration(spreadsheet) {
  const sheet = spreadsheet.getSheetByName('Pendaftaran Terverifikasi');
  if (!sheet) return null;
  const count = Math.min(sheet.getLastRow(), LAST_ROW) - 1;
  const rows = count > 0 ? sheet.getRange(2, 1, count, 3).getDisplayValues() : [];
  const labels = {
    'Vokal Solo Rohani': CATEGORIES[0],
    'Dance Beregu': CATEGORIES[1],
    'Vokal Grup Rohani': CATEGORIES[2],
    'Ranking 1 Alkitab': CATEGORIES[3]
  };
  const participants = new Map();
  const teams = {};
  for (const [label, className, name] of rows) {
    if (!label && !className && !name) continue;
    const category = labels[label];
    const grade = /^(?:SD|SMP) ([5-9])(?:\s*-\s*[A-Z])?$/.exec(className)?.[1];
    if (!category || !grade || !name.trim() || name.startsWith('=')) return {error: 'registration_unavailable'};
    const team = TEAM_CATEGORIES.includes(category);
    const row = parseDrawRow([category, team ? 'Kelas ' + grade : name, grade, '']);
    if (!row) return {error: 'registration_unavailable'};
    const key = drawParticipantKey(row);
    participants.set(key, row);
    if (team) {
      const members = teams[key] || (teams[key] = []);
      const member = name.trim();
      if (!members.includes(member)) members.push(member);
    }
  }
  return {participants: [...participants.values()], keys: new Set(participants.keys()), teams};
}

function readParticipants(spreadsheet, scoring, request) {
  const draw = spreadsheet.getSheetByName('Undian');
  const registration = linkedRegistration(spreadsheet);
  const active = registration?.keys;
  const seedTeams = !registration && request.includeDraw === true && request.seedTeams === true;
  const drawWarning = registration?.error || (draw && (active || seedTeams || draw.getLastRow() >= FIRST_ROW)
    ? syncDraw(draw, scoring, registration?.participants || [], seedTeams, active).error : undefined);
  if (request.includeDraw === true && !draw) return reply({error: 'not_configured'});
  const lastRow = Math.min(scoring.getLastRow(), LAST_ROW);
  const values = lastRow < FIRST_ROW ? [] : scoring.getRange(FIRST_ROW, 1, lastRow - FIRST_ROW + 1, 19).getValues();
  const drawGrid = draw && occupiedRows(draw, 5);
  const drawRows = drawGrid?.map(row => parseDrawRow(row.slice(0, 4))).filter(Boolean);
  const drawNumbers = new Map((drawRows || []).map(row => [drawParticipantKey(row), row[3]]));
  for (const row of values) {
    if (draw && row[0] && row[1]) row[18] = drawNumbers.get(drawParticipantKey(row)) ?? '';
  }
  return reply({
    ok: true,
    values: active ? values.map(row => row[0] && row[1] && active.has(drawParticipantKey(row)) ? row : []) : values,
    draw: request.includeDraw === true ? drawRows.filter(row => !active || active.has(drawParticipantKey(row))) : undefined,
    drawWarning,
    linkedRoster: Boolean(active),
    teamMembers: registration?.teams,
    drawHistory: request.includeDraw === true ? DRAW_CATEGORIES.map(category => historySummary(drawGrid, category, active)) : undefined
  });
}

function parseDrawEntries(entries) {
  if (!Array.isArray(entries) || !entries.length || entries.length >= LAST_ROW) return null;
  const rows = entries.map(parseDrawRow);
  if (rows.some(row => !row || (row[0] === CATEGORIES[3] && row[3] !== ''))) return null;
  if (new Set(rows.map(drawParticipantKey)).size !== rows.length) return null;
  if (new Set(rows.filter(row => row[3] !== '').map(row => row[0])).size > 1) return null;
  return rows;
}

function parseDrawRow(row) {
  if (!Array.isArray(row) || row.length !== 4) return null;
  const [category, rawName, rawClass, number] = row;
  if (!CATEGORIES.includes(category) || typeof rawName !== 'string') return null;
  const name = rawName.trim();
  const className = String(rawClass ?? '').trim().toUpperCase();
  if (!name || name.length > 120 || name.startsWith('=')) return null;
  if ((className || TEAM_CATEGORIES.includes(category)) && !/^[5-9][A-Z]?$/.test(className)) return null;
  if (number !== '' && (!Number.isInteger(number) || number < 1 || number >= LAST_ROW)) return null;
  return [category, name, /^\d$/.test(className) ? Number(className) : className, number];
}

function drawParticipantKey([category, name, className]) {
  const grade = String(className ?? '').trim()[0] || '';
  return JSON.stringify(TEAM_CATEGORIES.includes(category)
    ? [category, grade] : [category, String(name).trim().normalize('NFC').toLowerCase(), grade]);
}

function occupiedRows(sheet, width) {
  const count = Math.min(sheet.getLastRow(), LAST_ROW) - FIRST_ROW + 1;
  if (count < 1) return [];
  const rows = sheet.getRange(FIRST_ROW, 1, count, width).getValues();
  while (rows.length && rows[rows.length - 1].every(value => value === '')) rows.pop();
  return rows;
}

const DRAW_CATEGORIES = CATEGORIES.slice(0, 3);

function getDrawHistory(rows) {
  const cell = rows[0]?.[4];
  if (!cell) return {};
  const value = JSON.parse(cell);
  if (value.version !== 1 || !value.categories || typeof value.categories !== 'object') {
    throw new Error('Riwayat undian tidak valid.');
  }
  return value.categories;
}

function drawHistoryState(rows, category, active, history) {
  const roster = [];
  rows.forEach((raw, index) => {
    if (raw[0] !== category) return;
    const row = parseDrawRow(raw.slice(0, 4));
    if (!row) return;
    const key = drawParticipantKey(row);
    if (!active || active.has(key)) roster.push({index, key, number: row[3]});
  });
  const rosterId = JSON.stringify(roster.map(({index, key}) => [index, key]));
  const numbers = roster.map(({number}) => number);
  const prior = history[category];
  const revision = Number.isInteger(prior?.revision) ? prior.revision : 0;
  const matches = prior?.rosterId === rosterId && JSON.stringify(prior.numbers) === JSON.stringify(numbers);
  return {
    roster, rosterId, numbers, revision, token: JSON.stringify([rosterId, numbers, revision]),
    past: matches ? prior.past : [], future: matches ? prior.future : []
  };
}

function historySummary(rows, category, active) {
  const state = drawHistoryState(rows, category, active, getDrawHistory(rows));
  return {token: state.token, canReset: state.numbers.some(number => number !== ''),
    canUndo: state.past.length > 0, canRedo: state.future.length > 0};
}

function writeDrawHistory(draw, rows, category, history, state, numbers, past, future) {
  history[category] = {
    rosterId: state.rosterId, numbers, revision: state.revision + 1,
    past: past.slice(-DRAW_HISTORY_LIMIT), future: future.slice(-DRAW_HISTORY_LIMIT)
  };
  const content = JSON.stringify({version: 1, categories: history});
  if (content.length > 45000) return {error: 'draw_capacity'};
  const target = draw.getRange(FIRST_ROW, 4, rows.length, 2);
  const values = target.getValues();
  const formulas = target.getFormulas();
  for (let i = 0; i < values.length; i++) {
    for (let j = 0; j < 2; j++) if (formulas[i][j]) values[i][j] = formulas[i][j];
  }
  state.roster.forEach(({index}, position) => { values[index][0] = numbers[position]; });
  values[0][1] = content; // E2 is reserved for history. Numbers and history commit in one write.
  target.setValues(values);
  SpreadsheetApp.flush();
  return {ok: true};
}

function changeDrawHistory(draw, request, active) {
  const {category, operation, token} = request;
  if (!DRAW_CATEGORIES.includes(category) || !['reset', 'undo', 'redo'].includes(operation) ||
      typeof token !== 'string') return {error: 'bad_draw'};
  const lock = LockService.getScriptLock();
  if (!lock.tryLock(5000)) return {error: 'service_unavailable'};
  try {
    const rows = occupiedRows(draw, 5);
    const history = getDrawHistory(rows);
    const state = drawHistoryState(rows, category, active, history);
    const {numbers, past, future} = state;
    if (token !== state.token) return {error: 'draw_changed'};
    if (operation === 'undo' && past.length) {
      return writeDrawHistory(draw, rows, category, history, state, past[past.length - 1], past.slice(0, -1), [...future, numbers]);
    }
    if (operation === 'redo' && future.length) {
      return writeDrawHistory(draw, rows, category, history, state, future[future.length - 1], [...past, numbers], future.slice(0, -1));
    }
    if (operation === 'reset' && numbers.some(number => number !== '')) {
      return writeDrawHistory(draw, rows, category, history, state, numbers.map(() => ''), [...past, numbers], []);
    }
    return {ok: true};
  } finally {
    lock.releaseLock();
  }
}

function syncDraw(draw, scoring, incoming, seedTeams = false, active) {
  const lock = LockService.getScriptLock();
  if (!lock.tryLock(5000)) return {error: 'service_unavailable'};
  try {
    const drawRows = occupiedRows(draw, 4);
    const members = new Map();
    const numbers = new Map();
    for (let i = 0; i < drawRows.length; i++) {
      const row = parseDrawRow(drawRows[i]);
      if (!row) continue;
      const key = drawParticipantKey(row);
      if (active && !active.has(key)) continue;
      const position = JSON.stringify([row[0], row[3]]);
      const numbered = row[0] !== CATEGORIES[3] && row[3] !== '';
      if (members.has(key) || (numbered && numbers.has(position))) return {error: 'draw_conflict'};
      members.set(key, {row, index: i});
      if (numbered) numbers.set(position, key);
    }

    const scoringRows = occupiedRows(scoring, 17);
    const existing = new Map(scoringRows.filter(row => row[0] && row[1])
      .map(row => [drawParticipantKey(row), row]));
    const teamEntries = seedTeams ? TEAM_CATEGORIES.flatMap(category =>
      [5, 6, 7, 8, 9].map(grade => {
        const fresh = [category, 'Kelas ' + grade, grade, ''];
        const previous = existing.get(drawParticipantKey(fresh));
        return previous ? parseDrawRow([...previous.slice(0, 3), '']) || fresh : fresh;
      })) : [];
    const newDrawRows = [];
    const numberUpdates = [];
    for (const row of [...incoming, ...teamEntries]) {
      const key = drawParticipantKey(row);
      const current = members.get(key);
      const number = row[3];
      const position = JSON.stringify([row[0], number]);
      if (number !== '' && ((numbers.has(position) && numbers.get(position) !== key) ||
          (current && current.row[3] !== '' && current.row[3] !== number))) return {error: 'draw_conflict'};
      if (!current) {
        const index = drawRows.length + newDrawRows.length;
        newDrawRows.push([...row.slice(0, 3), '']);
        members.set(key, {row, index});
        if (number !== '') numberUpdates.push({index, number, category: row[0]});
      } else if (current.row[3] === '' && number !== '') {
        numberUpdates.push({index: current.index, number, category: row[0]});
      }
      if (number !== '') numbers.set(position, key);
    }

    const additions = [...members.entries()].filter(([key]) => !existing.has(key))
      .map(([, {row}]) => row.slice(0, 3));
    if (drawRows.length + newDrawRows.length >= Math.min(draw.getMaxRows(), LAST_ROW) ||
        scoringRows.length + additions.length >= Math.min(scoring.getMaxRows(), LAST_ROW)) {
      return {error: 'draw_capacity'};
    }

    if (newDrawRows.length) {
      draw.getRange(FIRST_ROW + drawRows.length, 1, newDrawRows.length, 4).setValues(newDrawRows);
    }
    if (additions.length) {
      scoring.getRange(FIRST_ROW + scoringRows.length, 1, additions.length, 3).setValues(additions);
    }
    if (numberUpdates.length) {
      const rows = occupiedRows(draw, 5);
      const history = getDrawHistory(rows);
      const category = numberUpdates[0].category;
      const state = drawHistoryState(rows, category, active, history);
      const updates = new Map(numberUpdates.map(({index, number}) => [index, number]));
      const next = state.roster.map(({index, number}) => updates.get(index) ?? number);
      return writeDrawHistory(draw, rows, category, history, state, next, [...state.past, state.numbers], []);
    }
    if (newDrawRows.length || additions.length) SpreadsheetApp.flush();
    return {ok: true};
  } finally {
    lock.releaseLock();
  }
}

function judgeSessionSignature(payload, secret) {
  const bytes = Utilities.computeHmacSha256Signature('pastoral-judge:' + payload, secret);
  return Utilities.base64EncodeWebSafe(bytes).replace(/=+$/, '');
}

function createJudgeSession(secret) {
  const payload = (Date.now() + JUDGE_SESSION_DURATION_MS) + '.' + Utilities.getUuid();
  return payload + '.' + judgeSessionSignature(payload, secret);
}

function validJudgeSession(token, secret) {
  if (typeof token !== 'string') return false;
  const parts = /^(\d{13})\.([a-f0-9-]{36})\.([A-Za-z0-9_-]{43})$/.exec(token);
  return Boolean(parts && Number(parts[1]) > Date.now() &&
    sameCode(parts[3], judgeSessionSignature(parts[1] + '.' + parts[2], secret)));
}

function sameCode(input, expected) {
  if (typeof input !== 'string' || input.length !== expected.length) return false;
  let difference = 0;
  for (let i = 0; i < expected.length; i++) {
    difference |= input.charCodeAt(i) ^ expected.charCodeAt(i);
  }
  return difference === 0;
}

function validateBiblePlacements(rows, edits, active) {
  const updates = new Map(edits.map(edit => [edit.row, edit]));
  const occupied = new Set();
  const assignsRank = edits.some(edit => edit.value !== '');
  for (const [index, row] of rows.entries()) {
    const edit = updates.get(FIRST_ROW + index);
    const inRoster = row[0] === CATEGORIES[3] && row[1] && (!active || active.has(drawParticipantKey(row)));
    if (!inRoster) {
      if (edit) return 'participant_changed';
      continue;
    }
    const saved = [1, 2, 3].includes(Number(row[16])) ? Number(row[16]) : '';
    if (edit?.previousRank !== undefined && edit.previousRank !== saved) return 'rank_unavailable';
    const next = edit ? edit.value : saved;
    if (next === '') continue;
    if (assignsRank && occupied.has(next)) return 'rank_unavailable';
    occupied.add(next);
  }
}

function saveChanges(sheet, changes, active) {
  if (!Array.isArray(changes) || !changes.length || changes.length > MAX_CHANGES) return {error: 'bad_request'};
  const edits = changes.map(parseChange);
  if (edits.some(edit => !edit) || new Set(edits.map(edit => edit.cell)).size !== edits.length) return {error: 'bad_request'};

  const lock = LockService.getScriptLock();
  if (!lock.tryLock(5000)) return {error: 'service_unavailable'};
  try {
    const first = Math.min(...edits.map(edit => edit.row));
    const last = Math.max(...edits.map(edit => edit.row));
    if (last > sheet.getMaxRows()) return {error: 'participant_changed'};
    const participants = sheet.getRange(first, 1, last - first + 1, 3).getValues();
    for (const edit of edits) {
      const [category, participant, className] = participants[edit.row - first];
      if (category !== edit.category || participant !== edit.participant) return {error: 'participant_changed'};
      const grade = String(className).trim()[0];
      if (edit.column === 3 && grade && grade !== String(edit.value)) {
        return {error: 'participant_changed'};
      }
    }
    const placements = edits.filter(edit => edit.column === 17);
    if (placements.length) {
      const error = validateBiblePlacements(occupiedRows(sheet, 17), placements, active);
      if (error) return {error};
    }
    for (const {row, column, value} of edits) {
      if (column === 3 && String(participants[row - first][2]).trim()) continue;
      sheet.getRange(row, column).setValue(value);
    }
    SpreadsheetApp.flush();
    return {ok: true};
  } finally {
    lock.releaseLock();
  }
}

function parseChange(change) {
  if (!change || typeof change.cell !== 'string' || typeof change.participant !== 'string' || !change.participant.trim()) return null;
  const cell = /^([C-Q])([1-9]\d{0,3})$/.exec(change.cell);
  if (!cell || !CATEGORIES.includes(change.category)) return null;
  const row = Number(cell[2]);
  const column = cell[1].charCodeAt(0) - 64;
  const ranking = change.category === CATEGORIES[3];
  if (row < FIRST_ROW || row > LAST_ROW) return null;
  const value = change.value;
  if (column === 3) {
    if (TEAM_CATEGORIES.includes(change.category) || !Number.isInteger(value) || value < 5 || value > 9) return null;
    return {cell: change.cell, row, column, category: change.category, participant: change.participant, value};
  }
  if (ranking !== (column >= 16)) return null;
  const min = ranking ? 1 : 0;
  const max = column === 16 ? 35 : column === 17 ? 3 : 100;
  if (value !== '' && (!Number.isInteger(value) || value < min || value > max)) return null;
  const previousRank = column === 17 ? change.previousRank : undefined;
  if (previousRank !== undefined && !['', 1, 2, 3].includes(previousRank)) return null;
  return {cell: change.cell, row, column, category: change.category, participant: change.participant, value, previousRank};
}

function reply(payload) {
  return ContentService.createTextOutput(JSON.stringify(payload)).setMimeType(ContentService.MimeType.JSON);
}
