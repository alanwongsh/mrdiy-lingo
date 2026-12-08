import ExcelJS from "exceljs";

export const XLS_UNSUPPORTED = "Old .xls files are not supported. Save the file as .xlsx and try again.";

export type SheetRows = { name: string; rows: string[][] };

function cellText(value: ExcelJS.CellValue): string {
  if (value === null || value === undefined) return "";
  if (value instanceof Date) return value.toISOString();
  if (typeof value !== "object") return String(value);
  if ("richText" in value) return value.richText.map((part) => part.text).join("");
  if ("result" in value) return cellText(value.result ?? null);
  if ("formula" in value || "sharedFormula" in value) return "";
  if ("hyperlink" in value) return cellText(value.text);
  if ("error" in value) return value.error;
  return "";
}

const blank = (row: string[]) => row.every((cell) => cell.trim() === "");

/**
 * Every sheet of an .xlsx file as rows of cell text, from the first used row and column.
 * Cells covered by a merge are empty; only the top-left cell holds the text.
 */
export async function readWorkbookRows(buffer: ArrayBuffer | Buffer): Promise<SheetRows[]> {
  const workbook = new ExcelJS.Workbook();
  try {
    // exceljs declares its own Buffer type, which Node's Buffer no longer matches.
    await workbook.xlsx.load(
      (Buffer.isBuffer(buffer) ? buffer : Buffer.from(buffer)) as unknown as ExcelJS.Buffer
    );
  } catch {
    throw new Error("Could not read this Excel file. Save it as .xlsx and try again.");
  }
  return workbook.worksheets.map((sheet) => {
    const width = sheet.columnCount;
    let rows: string[][] = [];
    for (let r = 1; r <= sheet.rowCount; r += 1) {
      const row = sheet.getRow(r);
      const cells: string[] = [];
      for (let c = 1; c <= width; c += 1) {
        const cell = row.getCell(c);
        cells.push(cell.type === ExcelJS.ValueType.Merge ? "" : cellText(cell.value));
      }
      rows.push(cells);
    }
    const first = rows.findIndex((row) => !blank(row));
    const last = rows.findLastIndex((row) => !blank(row));
    rows = first < 0 ? [] : rows.slice(first, last + 1);
    const firstColumn = Math.min(
      ...rows.map((row) => {
        const index = row.findIndex((cell) => cell.trim() !== "");
        return index < 0 ? width : index;
      })
    );
    if (firstColumn > 0 && firstColumn < width) rows = rows.map((row) => row.slice(firstColumn));
    return { name: sheet.name, rows };
  });
}
