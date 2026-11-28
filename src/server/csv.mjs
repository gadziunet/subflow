// Minimal RFC 4180 CSV: quoted fields, doubled quotes, CRLF/LF, comma or semicolon (Excel in Polish locale uses ";").

export function parseCsv(text, delimiter) {
  const src = String(text).replace(/^﻿/, '');
  const firstLine = src.split(/\r?\n/, 1)[0];
  const d = delimiter || ((firstLine.match(/;/g) || []).length > (firstLine.match(/,/g) || []).length ? ';' : ',');
  const rows = [];
  let row = [];
  let field = '';
  let quoted = false;
  for (let i = 0; i < src.length; i++) {
    const c = src[i];
    if (quoted) {
      if (c === '"' && src[i + 1] === '"') { field += '"'; i++; }
      else if (c === '"') quoted = false;
      else field += c;
    } else if (c === '"' && field === '') quoted = true;
    else if (c === d) { row.push(field); field = ''; }
    else if (c === '\n' || c === '\r') {
      if (c === '\r' && src[i + 1] === '\n') i++;
      row.push(field);
      rows.push(row);
      row = [];
      field = '';
    } else field += c;
  }
  if (quoted) throw Error('Unclosed quote in CSV');
  if (field !== '' || row.length) {
    row.push(field);
    rows.push(row);
  }
  return {rows: rows.filter(r => r.some(cell => cell.trim() !== '')), delimiter: d};
}

// Cells that start like a formula are prefixed with ' so spreadsheet apps do not execute them.
const safeCell = v => {
  let s = String(v ?? '');
  if (/^[=+\-@\t\r]/.test(s)) s = "'" + s;
  return /[",;\r\n]/.test(s) ? '"' + s.replace(/"/g, '""') + '"' : s;
};

export function toCsv(rows, delimiter = ',') {
  return rows.map(r => r.map(safeCell).join(delimiter)).join('\r\n') + '\r\n';
}

export const unsafePrefix = v => (/^'[=+\-@]/.test(v) ? v.slice(1) : v);
