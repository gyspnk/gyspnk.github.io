const CATEGORIES = ['Vokal solo', 'Dance beregu', 'Vokal grup rohani', 'Ranking 1 Alkitab'];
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
    if (!request || !['load', 'save'].includes(request.action)) return reply({error: 'bad_request'});

    const properties = PropertiesService.getScriptProperties();
    const expected = properties.getProperty('JUDGE_ACCESS_CODE');
    const sheetId = properties.getProperty('SPREADSHEET_ID');
    if (!expected || !/^[a-f0-9]{24}$/i.test(expected) || !sheetId) return reply({error: 'not_configured'});
    if (!sameCode(request.code, expected)) return reply({error: 'invalid_code'});

    const sheet = SpreadsheetApp.openById(sheetId).getSheetByName('Penilaian');
    if (!sheet) return reply({error: 'not_configured'});
    if (request.action === 'load') {
      const lastRow = Math.min(sheet.getLastRow(), LAST_ROW);
      const values = lastRow < FIRST_ROW ? [] : sheet.getRange(FIRST_ROW, 1, lastRow - FIRST_ROW + 1, 18).getValues();
      return reply({ok: true, values});
    }
    return reply(saveChanges(sheet, request.changes));
  } catch (error) {
    console.error(error.message);
    return reply({error: 'service_unavailable'});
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
    const participants = sheet.getRange(first, 1, last - first + 1, 2).getValues();
    for (const edit of edits) {
      const [category, participant] = participants[edit.row - first];
      if (category !== edit.category || participant !== edit.participant) return {error: 'participant_changed'};
    }
    for (const {row, column, value} of edits) {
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
  const cell = /^([D-Q])([1-9]\d{0,3})$/.exec(change.cell);
  if (!cell || !CATEGORIES.includes(change.category)) return null;
  const row = Number(cell[2]);
  const column = cell[1].charCodeAt(0) - 64;
  const ranking = change.category === CATEGORIES[3];
  if (row < FIRST_ROW || row > LAST_ROW || ranking !== (column >= 16)) return null;
  const min = ranking ? 1 : 0;
  const max = column === 16 ? 35 : column === 17 ? 999 : 100;
  const value = change.value;
  if (value !== '' && (!Number.isInteger(value) || value < min || value > max)) return null;
  return {cell: change.cell, row, column, category: change.category, participant: change.participant, value};
}

function reply(payload) {
  return ContentService.createTextOutput(JSON.stringify(payload)).setMimeType(ContentService.MimeType.JSON);
}
