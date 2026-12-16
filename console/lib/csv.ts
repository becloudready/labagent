/**
 * Split a table into rows of cells. It takes what Excel gives you either way: cells pasted from a sheet (tabs) or a saved CSV
 * (commas, or semicolons in some locales). A cell in quotes may hold the delimiter, a doubled quote and line breaks.
 * Empty rows are dropped and every cell is trimmed. Pure, so the browser and the server use the same one.
 */
export function parseTable(text: string, maxRows = 20_000): string[][] {
  const src = text.replace(/^﻿/, '');
  const first = src.split(/\r?\n/).find(l => l.trim()) ?? '';
  const count = (ch: string) => first.split(ch).length - 1;
  const delim = count('\t') > 0 ? '\t' : count(';') > count(',') ? ';' : ',';
  const rows: string[][] = [];
  let row: string[] = [], cell = '', quoted = false;
  const endRow = () => { row.push(cell.trim()); cell = ''; if (row.some(c => c)) rows.push(row); row = []; };
  for (let i = 0; i < src.length && rows.length <= maxRows; i++) {
    const ch = src[i];
    if (quoted) {
      if (ch === '"') { if (src[i + 1] === '"') { cell += '"'; i++; } else quoted = false; }
      else cell += ch;
    } else if (ch === '"' && cell.trim() === '') { quoted = true; cell = ''; }
    else if (ch === delim) { row.push(cell.trim()); cell = ''; }
    else if (ch === '\n' || ch === '\r') { if (ch === '\r' && src[i + 1] === '\n') i++; endRow(); }
    else cell += ch;
  }
  endRow();
  return rows.slice(0, maxRows);
}

/** Rows back to CSV text, quoting what needs it, so a sheet and a pasted list go through the same parser. */
export function toCsv(rows: string[][]): string {
  const q = (c: string) => /[",\r\n]/.test(c) ? `"${c.replace(/"/g, '""')}"` : c;
  return rows.map(r => r.map(q).join(',')).join('\n');
}
