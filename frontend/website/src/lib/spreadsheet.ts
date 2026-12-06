import { strFromU8, strToU8, unzipSync, zipSync } from "fflate";

export type CellValue = string | number | boolean | null | undefined;

export interface WorksheetSpec {
  name: string;
  rows: CellValue[][];
  autoFilterRef?: string;
}

const MAX_ZIP_ENTRIES = 128;
const MAX_UNCOMPRESSED_BYTES = 20 * 1024 * 1024;
const UNSAFE_KEYS = new Set(["__proto__", "constructor", "prototype"]);

function colName(zeroBasedCol: number): string {
  let n = zeroBasedCol + 1;
  let label = "";
  while (n > 0) {
    const rem = (n - 1) % 26;
    label = String.fromCharCode(65 + rem) + label;
    n = Math.floor((n - 1) / 26);
  }
  return label;
}

function colIndex(colLetters: string): number {
  let col = 0;
  for (let i = 0; i < colLetters.length; i++) {
    col = col * 26 + (colLetters.charCodeAt(i) - 64);
  }
  return col - 1;
}

function xmlEscape(value: string): string {
  return value
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&apos;");
}

function xmlUnescape(value: string): string {
  return value
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&amp;/g, "&");
}

function sanitizeSheetName(name: string): string {
  const cleaned = name.replace(/[\\/?*[\]:]/g, " ").trim().slice(0, 31);
  return cleaned || "Sheet1";
}

export function jsonRowsToAoa(rows: Array<Record<string, CellValue>>): CellValue[][] {
  if (rows.length === 0) return [];
  const headers: string[] = [];
  const seen = new Set<string>();
  for (const row of rows) {
    for (const key of Object.keys(row)) {
      if (!seen.has(key) && !UNSAFE_KEYS.has(key)) {
        seen.add(key);
        headers.push(key);
      }
    }
  }
  return [headers, ...rows.map((row) => headers.map((key) => row[key]))];
}

export function rangeRef(rows: CellValue[][]): string {
  if (rows.length === 0) return "A1";
  const maxCols = Math.max(1, ...rows.map((r) => r.length));
  return `A1:${colName(maxCols - 1)}${rows.length}`;
}

export function appendAoaAtRow(base: CellValue[][], aoa: CellValue[][], startRow: number): CellValue[][] {
  const out = base.map((r) => [...r]);
  while (out.length < startRow) out.push([]);
  for (const row of aoa) out.push([...row]);
  return out;
}

function encodeWorksheetXml(spec: WorksheetSpec): string {
  const rowXml: string[] = [];
  spec.rows.forEach((row, rIdx) => {
    const rowNum = rIdx + 1;
    const cells: string[] = [];
    row.forEach((val, cIdx) => {
      if (val === null || val === undefined || val === "") return;
      const ref = `${colName(cIdx)}${rowNum}`;
      if (typeof val === "number" && Number.isFinite(val)) {
        cells.push(`<c r="${ref}"><v>${val}</v></c>`);
      } else if (typeof val === "boolean") {
        cells.push(`<c r="${ref}" t="b"><v>${val ? 1 : 0}</v></c>`);
      } else {
        cells.push(`<c r="${ref}" t="inlineStr"><is><t xml:space="preserve">${xmlEscape(String(val))}</t></is></c>`);
      }
    });
    if (cells.length > 0) {
      rowXml.push(`<row r="${rowNum}">${cells.join("")}</row>`);
    }
  });
  const filter = spec.autoFilterRef ? `<autoFilter ref="${xmlEscape(spec.autoFilterRef)}"/>` : "";
  return `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><sheetData>${rowXml.join("")}</sheetData>${filter}</worksheet>`;
}

export function buildXlsxBytes(sheets: WorksheetSpec[]): Uint8Array {
  const safeSheets = (sheets.length > 0 ? sheets : [{ name: "Sheet1", rows: [] }]).map((s) => ({
    ...s,
    name: sanitizeSheetName(s.name),
  }));
  const files: Record<string, Uint8Array> = {};

  const overrides = safeSheets
    .map((_, i) => `<Override PartName="/xl/worksheets/sheet${i + 1}.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>`)
    .join("");
  files["[Content_Types].xml"] = strToU8(
    `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/>${overrides}</Types>`,
  );
  files["_rels/.rels"] = strToU8(
    `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/></Relationships>`,
  );

  const sheetDefs = safeSheets
    .map((s, i) => `<sheet name="${xmlEscape(s.name)}" sheetId="${i + 1}" r:id="rId${i + 1}"/>`)
    .join("");
  files["xl/workbook.xml"] = strToU8(
    `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n<workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><sheets>${sheetDefs}</sheets></workbook>`,
  );
  const rels = safeSheets
    .map((_, i) => `<Relationship Id="rId${i + 1}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet${i + 1}.xml"/>`)
    .join("");
  files["xl/_rels/workbook.xml.rels"] = strToU8(
    `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">${rels}</Relationships>`,
  );
  safeSheets.forEach((s, i) => {
    files[`xl/worksheets/sheet${i + 1}.xml`] = strToU8(encodeWorksheetXml(s));
  });
  return zipSync(files, { level: 6 });
}

export function downloadXlsxWorkbook(sheets: WorksheetSpec[], fileName: string): void {
  const bytes = buildXlsxBytes(sheets);
  const copy = new Uint8Array(bytes.byteLength);
  copy.set(bytes);
  const blob = new Blob([copy.buffer], {
    type: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
  });
  const url = URL.createObjectURL(blob);
  try {
    const a = document.createElement("a");
    a.href = url;
    a.download = fileName.endsWith(".xlsx") ? fileName : `${fileName}.xlsx`;
    document.body.appendChild(a);
    a.click();
    a.remove();
  } finally {
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  }
}

function parseSharedStrings(xml: string): string[] {
  const out: string[] = [];
  const siRe = /<si\b[^>]*>([\s\S]*?)<\/si>/g;
  let m: RegExpExecArray | null;
  while ((m = siRe.exec(xml)) !== null) {
    const inner = m[1] ?? "";
    const texts: string[] = [];
    const tRe = /<t\b[^>]*>([\s\S]*?)<\/t>/g;
    let tm: RegExpExecArray | null;
    while ((tm = tRe.exec(inner)) !== null) {
      texts.push(xmlUnescape(tm[1] ?? ""));
    }
    out.push(texts.join(""));
  }
  return out;
}

function parseWorksheetXml(xml: string, sharedStrings: string[]): CellValue[][] {
  const grid: CellValue[][] = [];
  const rowRe = /<row\b([^>]*)>([\s\S]*?)<\/row>/g;
  let rm: RegExpExecArray | null;
  while ((rm = rowRe.exec(xml)) !== null) {
    const rowAttrs = rm[1] ?? "";
    const rowBody = rm[2] ?? "";
    const rAttr = /\br="(\d+)"/.exec(rowAttrs);
    const rowIdx = rAttr?.[1] ? Math.max(0, Number(rAttr[1]) - 1) : grid.length;
    const row: CellValue[] = grid[rowIdx] ?? [];
    grid[rowIdx] = row;

    const cellRe = /<c\b([^>]*)>([\s\S]*?)<\/c>/g;
    let cm: RegExpExecArray | null;
    while ((cm = cellRe.exec(rowBody)) !== null) {
      const attrs = cm[1] ?? "";
      const body = cm[2] ?? "";
      const refMatch = /\br="([A-Z]+)\d+"/.exec(attrs);
      const colIdx = refMatch?.[1] ? colIndex(refMatch[1]) : row.length;
      const typeMatch = /\bt="([^"]+)"/.exec(attrs);
      const cellType = typeMatch?.[1] ?? "";

      if (cellType === "inlineStr") {
        const tTexts: string[] = [];
        const tRe = /<t\b[^>]*>([\s\S]*?)<\/t>/g;
        let tm: RegExpExecArray | null;
        while ((tm = tRe.exec(body)) !== null) tTexts.push(xmlUnescape(tm[1] ?? ""));
        row[colIdx] = tTexts.join("");
      } else {
        const vMatch = /<v\b[^>]*>([\s\S]*?)<\/v>/.exec(body);
        if (!vMatch) continue;
        const rawVal = xmlUnescape(vMatch[1] ?? "");
        if (cellType === "s") {
          row[colIdx] = sharedStrings[Number(rawVal)] ?? "";
        } else if (cellType === "b") {
          row[colIdx] = rawVal === "1" || rawVal.toLowerCase() === "true";
        } else if (cellType === "str" || cellType === "e") {
          row[colIdx] = rawVal;
        } else {
          const num = Number(rawVal);
          row[colIdx] = Number.isFinite(num) && rawVal.trim() !== "" ? num : rawVal;
        }
      }
    }
  }
  return grid;
}

function parseCsvText(text: string): CellValue[][] {
  const clean = text.replace(/^\uFEFF/, "");
  const firstLine = clean.split(/\r?\n/, 1)[0] ?? "";
  const delimiter = firstLine.includes("\t") && !firstLine.includes(",") ? "\t" : ",";
  const rows: CellValue[][] = [];
  let row: CellValue[] = [];
  let field = "";
  let inQuotes = false;

  for (let i = 0; i < clean.length; i++) {
    const ch = clean[i];
    if (inQuotes) {
      if (ch === '"' && clean[i + 1] === '"') {
        field += '"';
        i++;
      } else if (ch === '"') {
        inQuotes = false;
      } else {
        field += ch;
      }
    } else if (ch === '"') {
      inQuotes = true;
    } else if (ch === delimiter) {
      row.push(field);
      field = "";
    } else if (ch === "\n" || ch === "\r") {
      if (ch === "\r" && clean[i + 1] === "\n") i++;
      row.push(field);
      field = "";
      if (row.some((c) => String(c).trim() !== "")) rows.push(row);
      row = [];
    } else {
      field += ch;
    }
  }
  row.push(field);
  if (row.some((c) => String(c).trim() !== "")) rows.push(row);
  return rows;
}

export function readSpreadsheetRows(data: ArrayBuffer | Uint8Array): Array<Record<string, CellValue>> {
  const bytes = data instanceof Uint8Array ? data : new Uint8Array(data);
  if (bytes.byteLength === 0) return [];

  let grid: CellValue[][];
  const isZip = bytes.byteLength >= 4 && bytes[0] === 0x50 && bytes[1] === 0x4b;
  if (isZip) {
    let entries = 0;
    let totalBytes = 0;
    const files = unzipSync(bytes, {
      filter(file) {
        entries++;
        totalBytes += file.originalSize;
        if (entries > MAX_ZIP_ENTRIES || totalBytes > MAX_UNCOMPRESSED_BYTES) {
          throw new Error("Spreadsheet archive exceeds safety limits.");
        }
        return file.name === "xl/sharedStrings.xml" || /^xl\/worksheets\/sheet\d+\.xml$/i.test(file.name);
      },
    });
    const sheetNames = Object.keys(files)
      .filter((k) => /^xl\/worksheets\/sheet\d+\.xml$/i.test(k))
      .sort((a, b) => a.localeCompare(b, undefined, { numeric: true }));
    const firstSheet = sheetNames[0];
    const sheetBytes = firstSheet ? files[firstSheet] : undefined;
    if (!sheetBytes) {
      throw new Error("Spreadsheet contains no readable worksheets.");
    }
    const sharedStrings = files["xl/sharedStrings.xml"]
      ? parseSharedStrings(strFromU8(files["xl/sharedStrings.xml"]))
      : [];
    grid = parseWorksheetXml(strFromU8(sheetBytes), sharedStrings);
  } else {
    grid = parseCsvText(strFromU8(bytes));
  }

  const headerIdx = grid.findIndex((r) => Array.isArray(r) && r.some((c) => c !== undefined && c !== null && String(c).trim() !== ""));
  const headerRow = headerIdx >= 0 ? grid[headerIdx] : undefined;
  if (!headerRow) return [];
  const rawHeaders = headerRow.map((h, i) => {
    const s = h === undefined || h === null ? "" : String(h).trim();
    return s && !UNSAFE_KEYS.has(s) ? s : `__EMPTY_${i}`;
  });

  const objects: Array<Record<string, CellValue>> = [];
  for (let r = headerIdx + 1; r < grid.length; r++) {
    const row = grid[r];
    if (!row || !row.some((c) => c !== undefined && c !== null && String(c).trim() !== "")) continue;
    const record: Record<string, CellValue> = {};
    for (let c = 0; c < rawHeaders.length; c++) {
      const header = rawHeaders[c];
      const cell = row[c];
      if (header !== undefined && cell !== undefined) {
        record[header] = cell;
      }
    }
    objects.push(record);
  }
  return objects;
}
