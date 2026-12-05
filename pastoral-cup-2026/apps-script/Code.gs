const CATEGORIES = ['Vokal solo', 'Dance beregu', 'Vokal grup rohani', 'Ranking 1 Alkitab'];
const TEAM_CATEGORIES = CATEGORIES.slice(1, 3);
const FIRST_ROW = 2;
const LAST_ROW = 1000;
const MAX_CHANGES = 100;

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
    if (!request || !['load', 'save', 'presenter_login', 'sync_draw'].includes(request.action)) return reply({error: 'bad_request'});

    const properties = PropertiesService.getScriptProperties();
    const sheetId = properties.getProperty('SPREADSHEET_ID');
    const expected = properties.getProperty('JUDGE_ACCESS_CODE');
    if (!sheetId || !expected || !/^[a-f0-9]{24}$/i.test(expected)) return reply({error: 'not_configured'});
    if (!sameCode(request.code, expected)) return reply({error: 'invalid_code'});
    if (request.action === 'presenter_login') return reply({ok: true});

    const spreadsheet = SpreadsheetApp.openById(sheetId);
    const sheet = spreadsheet.getSheetByName('Penilaian');
    if (!sheet) return reply({error: 'not_configured'});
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
    return reply(saveChanges(sheet, request.changes));
  } catch (error) {
    console.error(error.message);
    return reply({error: 'service_unavailable'});
  }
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
  const drawRows = request.includeDraw === true ? occupiedRows(draw, 4).map(parseDrawRow).filter(Boolean) : undefined;
  return reply({
    ok: true,
    values: active ? values.map(row => row[0] && row[1] && active.has(drawParticipantKey(row)) ? row : []) : values,
    draw: active ? drawRows?.filter(row => active.has(drawParticipantKey(row))) : drawRows,
    drawWarning,
    linkedRoster: Boolean(active),
    teamMembers: registration?.teams
  });
}

function parseDrawEntries(entries) {
  if (!Array.isArray(entries) || !entries.length || entries.length >= LAST_ROW) return null;
  const rows = entries.map(parseDrawRow);
  if (rows.some(row => !row || (row[0] === CATEGORIES[3] && row[3] !== ''))) return null;
  if (new Set(rows.map(drawParticipantKey)).size !== rows.length) return null;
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
        newDrawRows.push(row);
        members.set(key, {row, index: drawRows.length + newDrawRows.length - 1});
      } else if (current.row[3] === '' && number !== '') {
        numberUpdates.push({index: current.index, number});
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
    for (const {index, number} of numberUpdates) draw.getRange(FIRST_ROW + index, 4).setValue(number);
    if (additions.length) {
      scoring.getRange(FIRST_ROW + scoringRows.length, 1, additions.length, 3).setValues(additions);
    }
    if (newDrawRows.length || numberUpdates.length || additions.length) SpreadsheetApp.flush();
    return {ok: true};
  } finally {
    lock.releaseLock();
  }
}

function sameCode(input, expected) {
  if (typeof input !== 'string' || input.length !== expected.length) return false;
  let difference = 0;
  for (let i = 0; i < expected.length; i++) {
    difference |= input.charCodeAt(i) ^ expected.charCodeAt(i);
  }
  return difference === 0;
}

function saveChanges(sheet, changes) {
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
  const max = column === 16 ? 35 : column === 17 ? 999 : 100;
  if (value !== '' && (!Number.isInteger(value) || value < min || value > max)) return null;
  return {cell: change.cell, row, column, category: change.category, participant: change.participant, value};
}

function reply(payload) {
  return ContentService.createTextOutput(JSON.stringify(payload)).setMimeType(ContentService.MimeType.JSON);
}
