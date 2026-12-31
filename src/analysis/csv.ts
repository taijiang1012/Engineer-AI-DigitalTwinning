/** Lightweight CSV helpers optimized for large Abaqus export tables (300k+ rows). */

export function decodeUtf8(bytes: Uint8Array): string {
  return new TextDecoder("utf-8").decode(bytes);
}

export function splitCsvLines(text: string): string[] {
  const lines = text.split(/\r?\n/);
  while (lines.length > 0 && lines[lines.length - 1].trim() === "") {
    lines.pop();
  }
  return lines;
}

/** Parse a CSV with header into row objects (suitable for small/medium CSVs). */
export function parseCsvObjects(text: string): Record<string, string>[] {
  const lines = splitCsvLines(text);
  if (lines.length < 2) return [];
  const headers = lines[0].split(",").map((h) => h.trim());
  const rows: Record<string, string>[] = [];
  for (let i = 1; i < lines.length; i++) {
    const line = lines[i];
    if (!line) continue;
    const cols = line.split(",");
    const obj: Record<string, string> = {};
    for (let j = 0; j < headers.length; j++) {
      obj[headers[j]] = (cols[j] ?? "").trim();
    }
    rows.push(obj);
  }
  return rows;
}

export function parseCsvHeaderIndex(headerLine: string): Record<string, number> {
  const map: Record<string, number> = {};
  const cols = headerLine.split(",");
  for (let i = 0; i < cols.length; i++) {
    map[cols[i].trim()] = i;
  }
  return map;
}

/** Iterate over lines of a UTF-8 CSV without creating huge intermediate arrays. */
export function forEachCsvLine(
  text: string,
  cb: (line: string, lineIndex: number) => void,
): void {
  let start = 0;
  let lineIdx = 0;
  const len = text.length;
  for (let i = 0; i < len; i++) {
    const ch = text.charCodeAt(i);
    if (ch === 10 /* \n */ || ch === 13 /* \r */) {
      if (i > start) {
        cb(text.slice(start, i), lineIdx++);
      }
      if (ch === 13 && i + 1 < len && text.charCodeAt(i + 1) === 10) {
        i++;
      }
      start = i + 1;
    }
  }
  if (start < len) {
    cb(text.slice(start, len), lineIdx);
  }
}
