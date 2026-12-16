import type { Page } from "@playwright/test";

/**
 * Files for the Import dialog tests (Phase 13), built in memory and handed to
 * the file input with setInputFiles({ name, mimeType, buffer }). Nothing is
 * written to disk, and no file holds a phone number unless a test passes one.
 */

export type ImportFile = { name: string; mimeType: string; buffer: Buffer };

/** Rows as CSV: every cell quoted only when it needs to be (comma, quote, line break). */
export function csv(rows: string[][], delimiter = ","): string {
  const cell = (v: string) => (/[",\r\n;\t|]/.test(v) ? `"${v.replace(/"/g, '""')}"` : v);
  return rows.map((r) => r.map(cell).join(delimiter)).join("\r\n") + "\r\n";
}

export function textFile(name: string, text: string, mimeType = "text/csv"): ImportFile {
  return { name, mimeType, buffer: Buffer.from(text, "utf8") };
}

/**
 * A one-sheet .xlsx, built in the page with the app's own zip writer
 * (window.OdListExport.zip, which the Import sample file and Export use).
 * `rows[i]` is written as sheet row i + 1; null leaves that row out (a blank
 * row in Excel). Text cells only.
 */
export async function xlsx(page: Page, name: string, rows: Array<string[] | null>): Promise<ImportFile> {
  const bytes = await page.evaluate((rows) => {
    const w = window as unknown as { OdListExport?: { zip: (files: { name: string; data: Uint8Array }[]) => Uint8Array | Blob } };
    if (!w.OdListExport?.zip) throw new Error("window.OdListExport.zip is not on the page");
    const enc = new TextEncoder(), X = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>';
    const R = "http://schemas.openxmlformats.org/officeDocument/2006/relationships";
    const col = (i: number) => (i < 26 ? String.fromCharCode(65 + i) : "A" + String.fromCharCode(65 + i - 26));
    const xe = (v: string) => v.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
    const sheet = X + '<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><sheetData>' +
      rows.map((r, i) => (r === null ? "" : `<row r="${i + 1}">` + r.map((v, j) =>
        `<c r="${col(j)}${i + 1}" t="inlineStr"><is><t xml:space="preserve">${xe(v)}</t></is></c>`).join("") + "</row>")).join("") +
      "</sheetData></worksheet>";
    const out = w.OdListExport.zip([
      { name: "[Content_Types].xml", data: enc.encode(X + '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/><Override PartName="/xl/worksheets/sheet1.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/><Override PartName="/xl/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml"/></Types>') },
      { name: "_rels/.rels", data: enc.encode(X + `<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="${R}/officeDocument" Target="xl/workbook.xml"/></Relationships>`) },
      { name: "xl/workbook.xml", data: enc.encode(X + `<workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="${R}"><sheets><sheet name="Requests" sheetId="1" r:id="rId1"/></sheets></workbook>`) },
      { name: "xl/_rels/workbook.xml.rels", data: enc.encode(X + `<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="${R}/worksheet" Target="worksheets/sheet1.xml"/><Relationship Id="rId2" Type="${R}/styles" Target="styles.xml"/></Relationships>`) },
      { name: "xl/styles.xml", data: enc.encode(X + '<styleSheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><fonts count="1"><font><sz val="11"/><name val="Calibri"/></font></fonts><fills count="2"><fill><patternFill patternType="none"/></fill><fill><patternFill patternType="gray125"/></fill></fills><borders count="1"><border/></borders><cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs><cellXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0"/></cellXfs></styleSheet>') },
      { name: "xl/worksheets/sheet1.xml", data: enc.encode(sheet) },
    ]);
    return out instanceof Uint8Array ? Array.from(out) : null;
  }, rows);
  if (!bytes) throw new Error("OdListExport.zip did not return bytes");
  return { name, mimeType: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet", buffer: Buffer.from(bytes) };
}
