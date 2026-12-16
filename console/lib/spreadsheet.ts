import { toCsv } from '@/lib/csv';

/** What a file picker should offer: CSV or text, or an Excel .xlsx file. */
export const TABLE_FILE_ACCEPT = '.csv,.tsv,.txt,.xlsx,text/csv,text/plain,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';

const MAX_TEXT_BYTES = 500_000, MAX_SHEET_BYTES = 5_000_000, MAX_SHEET_ROWS = 5_000;

const cellText = (v: unknown): string => v == null ? '' : v instanceof Date ? v.toISOString().slice(0, 10) : String(v);

/**
 * Read a CSV, a text file or the first sheet of an Excel .xlsx file as CSV text, in the browser: the file is never uploaded, only the
 * text that the person then reviews and sends. Throws an Error with a message that is safe to show.
 */
export async function readTableFile(file: File): Promise<string> {
  const name = file.name.toLowerCase();
  if (name.endsWith('.xls') || name.endsWith('.ods') || name.endsWith('.numbers')) throw new Error('That is an old or unsupported spreadsheet format. In Excel use Save As, then pick .xlsx or .csv.');
  if (name.endsWith('.xlsx')) {
    if (file.size > MAX_SHEET_BYTES) throw new Error('That spreadsheet is too large. Keep it under 5 MB.');
    try {
      const { readSheet } = await import('read-excel-file/universal');        // loaded only when someone picks a sheet
      const rows = await readSheet(file);
      return toCsv(rows.slice(0, MAX_SHEET_ROWS + 1).map(r => r.map(cellText)));
    } catch {
      throw new Error('Could not read that spreadsheet. Check it opens in Excel, or save it as .csv.');
    }
  }
  if (file.size > MAX_TEXT_BYTES) throw new Error('That file is too large. Use a list of emails, or an .xlsx or .csv file.');
  const text = await file.text();
  if (text.includes('\u0000')) throw new Error('That is not a CSV or Excel (.xlsx) file.');
  return text;
}
