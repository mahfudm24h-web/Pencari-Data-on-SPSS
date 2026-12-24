/**
 * Writes a dataset as an SPSS system file (.sav) that SPSS, PSPP, R (haven) and Python
 * (pyreadstat) open directly, with variable labels, value labels and measurement levels.
 *
 * The file is uncompressed, little-endian and UTF-8, following the system file format described in
 * the PSPP manual ("System File Format"). It has no runtime dependencies so it runs in the browser.
 *
 * Limits, chosen so every reader accepts the file:
 * - text values are cut at 255 bytes (longer values need "very long string" records);
 * - value labels are written for numeric variables and for text variables up to 8 bytes wide;
 * - a Date variable becomes an SPSS date (DATE11) when every value is YYYY-MM-DD, otherwise text.
 */
import type { CellValue, SPSSDataset, SPSSVariable } from '../types';

export const MAX_STRING_BYTES = 255;
const MAX_LABEL_BYTES = 255;
const MAX_VALUE_LABEL_BYTES = 120;
const SYSMIS = -Number.MAX_VALUE;
/** Seconds between the SPSS epoch (14 October 1582) and 1970-01-01. */
const SPSS_EPOCH_OFFSET = -Date.UTC(1582, 9, 14) / 1000;
const ISO_DATE = /^(\d{4})-(\d{2})-(\d{2})$/;
const RESERVED = new Set(['ALL', 'AND', 'BY', 'EQ', 'GE', 'GT', 'LE', 'LT', 'NE', 'NOT', 'OR', 'TO', 'WITH']);

const FORMAT_A = 1;
const FORMAT_F = 5;
const FORMAT_DATE = 20;

const encoder = new TextEncoder();

/** UTF-8 bytes of `text`, cut to at most `max` bytes without splitting a character. */
export function utf8(text: string, max = Infinity): Uint8Array {
  const bytes = encoder.encode(text);
  if (bytes.length <= max) return bytes;
  let end = max;
  // Step back over continuation bytes (10xxxxxx) so the cut falls on a character boundary.
  while (end > 0 && (bytes[end] & 0xc0) === 0x80) end--;
  return bytes.slice(0, end);
}

/** Days since the SPSS epoch for an ISO date, in seconds, or null when it is not a real date. */
export function spssDate(text: string): number | null {
  const m = ISO_DATE.exec(text.trim());
  if (!m) return null;
  const [y, mo, d] = [Number(m[1]), Number(m[2]), Number(m[3])];
  const ms = Date.UTC(y, mo - 1, d);
  const check = new Date(ms);
  if (check.getUTCFullYear() !== y || check.getUTCMonth() !== mo - 1 || check.getUTCDate() !== d) return null;
  return ms / 1000 + SPSS_EPOCH_OFFSET;
}

function toNumber(value: CellValue | undefined): number | null {
  if (value === null || value === undefined || value === '') return null;
  const n = typeof value === 'number' ? value : Number(String(value).trim());
  return Number.isFinite(n) ? n : null;
}

type Kind = 'numeric' | 'date' | 'string';

interface Column {
  variable: SPSSVariable;
  kind: Kind;
  /** Bytes per value for text, 0 for numbers. */
  width: number;
  /** Number of 8-byte slots the variable takes in each case. */
  segments: number;
  /** 1-based position of the variable's first slot, as value label records refer to it. */
  index: number;
  shortName: string;
  name: string;
}

/** Legal SPSS name for the long-name record; falls back to VAR<n> for anything else. */
function longName(raw: string, used: Set<string>, n: number): string {
  let name = raw.trim();
  if (!/^[A-Za-z][A-Za-z0-9_]{0,63}$/.test(name) || RESERVED.has(name.toUpperCase())) name = `VAR${n}`;
  let candidate = name;
  for (let k = 2; used.has(candidate.toUpperCase()); k++) candidate = `${name.slice(0, 58)}_${k}`;
  used.add(candidate.toUpperCase());
  return candidate;
}

/** Unique uppercase name of at most 8 characters, as the variable record requires. */
function shortName(name: string, used: Set<string>): string {
  let base = name.toUpperCase().slice(0, 8);
  if (RESERVED.has(base)) base = `${base}_`;
  let candidate = base;
  for (let k = 1; used.has(candidate); k++) {
    const suffix = String(k);
    candidate = `${base.slice(0, 8 - suffix.length)}${suffix}`;
  }
  used.add(candidate);
  return candidate;
}

function planColumns(dataset: SPSSDataset): Column[] {
  const longUsed = new Set<string>();
  const shortUsed = new Set<string>();
  let index = 1;
  return dataset.variables.map((variable, i) => {
    const cells = dataset.data.map((r) => r[variable.name]).filter((c) => c !== null && c !== undefined && c !== '');
    let kind: Kind = 'string';
    if (variable.type === 'Numeric') kind = 'numeric';
    else if (variable.type === 'Date' && cells.length > 0 && cells.every((c) => spssDate(String(c)) !== null)) kind = 'date';

    const width =
      kind === 'string'
        ? Math.max(1, Math.min(MAX_STRING_BYTES, cells.reduce<number>((m, c) => Math.max(m, encoder.encode(String(c)).length), 1)))
        : 0;
    const segments = kind === 'string' ? Math.ceil(width / 8) : 1;
    const name = longName(variable.name, longUsed, i + 1);
    const column: Column = { variable, kind, width, segments, index, name, shortName: shortName(name, shortUsed) };
    index += segments;
    return column;
  });
}

/** Grows as bytes are added; all numbers are little-endian. */
class Writer {
  private buf = new Uint8Array(4096);
  private view = new DataView(this.buf.buffer);
  length = 0;

  private ensure(extra: number) {
    if (this.length + extra <= this.buf.length) return;
    let size = this.buf.length * 2;
    while (size < this.length + extra) size *= 2;
    const next = new Uint8Array(size);
    next.set(this.buf.subarray(0, this.length));
    this.buf = next;
    this.view = new DataView(next.buffer);
  }

  int32(n: number) {
    this.ensure(4);
    this.view.setInt32(this.length, n, true);
    this.length += 4;
  }

  float64(n: number) {
    this.ensure(8);
    this.view.setFloat64(this.length, n, true);
    this.length += 8;
  }

  bytes(b: Uint8Array) {
    this.ensure(b.length);
    this.buf.set(b, this.length);
    this.length += b.length;
  }

  /** `b` padded with `fill` (space by default) or cut to exactly `size` bytes. */
  padded(b: Uint8Array, size: number, fill = 0x20) {
    this.ensure(size);
    const n = Math.min(b.length, size);
    this.buf.set(b.subarray(0, n), this.length);
    this.buf.fill(fill, this.length + n, this.length + size);
    this.length += size;
  }

  result(): Uint8Array {
    return this.buf.slice(0, this.length);
  }
}

const pad = (n: number, multiple: number) => Math.ceil(n / multiple) * multiple;
const format = (type: number, width: number, decimals: number) => (type << 16) | (width << 8) | decimals;
const ascii = (text: string) => encoder.encode(text.replace(/[^\x20-\x7e]/g, '?'));

function writeHeader(w: Writer, dataset: SPSSDataset, caseSize: number, now: Date) {
  const months = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
  const two = (n: number) => String(n).padStart(2, '0');
  w.bytes(ascii('$FL2'));
  w.padded(ascii('@(#) SPSS DATA FILE - SPSS DataScout'), 60);
  w.int32(2); // layout code
  w.int32(caseSize);
  w.int32(0); // uncompressed
  w.int32(0); // no weight variable
  w.int32(dataset.data.length);
  w.float64(100); // compression bias
  w.padded(ascii(`${two(now.getUTCDate())} ${months[now.getUTCMonth()]} ${two(now.getUTCFullYear() % 100)}`), 9);
  w.padded(ascii(`${two(now.getUTCHours())}:${two(now.getUTCMinutes())}:${two(now.getUTCSeconds())}`), 8);
  w.padded(utf8(dataset.title, 64), 64);
  w.padded(new Uint8Array(0), 3, 0);
}

function writeVariable(w: Writer, c: Column) {
  const label = utf8(c.variable.label.replace(/[\r\n]+/g, ' ').trim(), MAX_LABEL_BYTES);
  let fmt: number;
  if (c.kind === 'string') fmt = format(FORMAT_A, c.width, 0);
  else if (c.kind === 'date') fmt = format(FORMAT_DATE, 11, 0);
  else {
    const decimals = Math.max(0, Math.min(16, c.variable.decimals || 0));
    fmt = format(FORMAT_F, Math.max(1, Math.min(40, Math.max(c.variable.width || 8, decimals + 2))), decimals);
  }

  w.int32(2);
  w.int32(c.kind === 'string' ? c.width : 0);
  w.int32(label.length > 0 ? 1 : 0);
  w.int32(0); // no missing values
  w.int32(fmt);
  w.int32(fmt);
  w.padded(ascii(c.shortName), 8);
  if (label.length > 0) {
    w.int32(label.length);
    w.padded(label, pad(label.length, 4));
  }
  // A text variable wider than 8 bytes takes one continuation record per extra 8-byte slot.
  for (let s = 1; s < c.segments; s++) {
    w.int32(2);
    w.int32(-1);
    w.int32(0);
    w.int32(0);
    w.int32(0);
    w.int32(0);
    w.padded(new Uint8Array(0), 8);
  }
}

/** Value labels the file can hold; returns names of variables whose labels had to be left out. */
function writeValueLabels(w: Writer, columns: Column[]): string[] {
  const skipped: string[] = [];
  for (const c of columns) {
    const labels = (c.variable.values ?? []).filter((x) => x.value.trim() !== '' && x.label.trim() !== '');
    if (labels.length === 0) continue;

    const entries: { value: (w: Writer) => void; label: Uint8Array }[] = [];
    let usable = true;
    for (const item of labels) {
      const label = utf8(item.label.trim(), MAX_VALUE_LABEL_BYTES);
      if (c.kind === 'numeric') {
        const n = toNumber(item.value);
        if (n === null) { usable = false; break; }
        entries.push({ value: (x) => x.float64(n), label });
      } else if (c.kind === 'string' && c.width <= 8) {
        const value = utf8(item.value, 8);
        entries.push({ value: (x) => x.padded(value, 8), label });
      } else {
        usable = false;
        break;
      }
    }
    if (!usable) {
      skipped.push(c.name);
      continue;
    }

    w.int32(3);
    w.int32(entries.length);
    for (const e of entries) {
      e.value(w);
      w.bytes(new Uint8Array([e.label.length]));
      w.padded(e.label, pad(e.label.length + 1, 8) - 1);
    }
    w.int32(4);
    w.int32(1);
    w.int32(c.index);
  }
  return skipped;
}

/** Notes on where the data came from, shown in SPSS under File > Display Data File Information. */
function writeDocument(w: Writer, dataset: SPSSDataset) {
  const lines = [
    dataset.title,
    `Sumber: ${[dataset.providerLabel, dataset.model].filter(Boolean).join(', ') || '-'}`,
    dataset.retrievedAt ? `Diambil: ${dataset.retrievedAt}` : '',
    ...dataset.sources.slice(0, 10).map((s) => s.url),
    'Dibuat oleh SPSS DataScout.',
  ]
    .map((line) => line.replace(/[\r\n]+/g, ' ').trim())
    .filter(Boolean);
  w.int32(6);
  w.int32(lines.length);
  for (const line of lines) w.padded(utf8(line, 80), 80);
}

function writeExtension(w: Writer, subtype: number, size: number, count: number, body: (w: Writer) => void) {
  w.int32(7);
  w.int32(subtype);
  w.int32(size);
  w.int32(count);
  body(w);
}

function writeFloatBits(w: Writer, hi: number, lo: number) {
  w.int32(lo);
  w.int32(hi);
}

const MEASURE: Record<string, number> = { Nominal: 1, Ordinal: 2, Scale: 3 };

export interface SavResult {
  bytes: Uint8Array;
  /** Indonesian notes on anything that could not be kept exactly. */
  warnings: string[];
}

/** Builds the .sav file. `now` sets the creation date in the header (for tests). */
export function buildSav(dataset: SPSSDataset, now = new Date()): SavResult {
  const columns = planColumns(dataset);
  const caseSize = columns.reduce((n, c) => n + c.segments, 0);
  const w = new Writer();
  const warnings: string[] = [];

  writeHeader(w, dataset, caseSize, now);
  columns.forEach((c) => writeVariable(w, c));
  const skipped = writeValueLabels(w, columns);
  if (skipped.length) {
    warnings.push(`Label nilai untuk ${skipped.join(', ')} tidak ikut disimpan (kode harus angka, atau teks maksimal 8 byte).`);
  }
  writeDocument(w, dataset);

  // Machine integer info: version 20.0.0, IEEE 754, little-endian, UTF-8 (code page 65001).
  writeExtension(w, 3, 4, 8, (x) => [20, 0, 0, -1, 1, 1, 2, 65001].forEach((n) => x.int32(n)));
  // Machine floating-point info: system-missing, highest and lowest values.
  writeExtension(w, 4, 8, 3, (x) => {
    writeFloatBits(x, 0xffefffff | 0, 0xffffffff | 0);
    writeFloatBits(x, 0x7fefffff, 0xffffffff | 0);
    writeFloatBits(x, 0xffefffff | 0, 0xfffffffe | 0);
  });
  // Variable display: measurement level, column width, alignment (0 left, 1 right).
  writeExtension(w, 11, 4, columns.length * 3, (x) =>
    columns.forEach((c) => {
      x.int32(c.kind === 'string' && c.variable.measure === 'Scale' ? 1 : MEASURE[c.variable.measure] ?? 1);
      x.int32(Math.max(8, Math.min(c.kind === 'string' ? c.width : 40, c.variable.width || 8)));
      x.int32(c.kind === 'string' ? 0 : 1);
    })
  );
  const longNames = utf8(columns.map((c) => `${c.shortName}=${c.name}`).join('\t'));
  writeExtension(w, 13, 1, longNames.length, (x) => x.bytes(longNames));
  const encoding = ascii('UTF-8');
  writeExtension(w, 20, 1, encoding.length, (x) => x.bytes(encoding));
  w.int32(999);
  w.int32(0);

  let truncated = 0;
  let unreadable = 0;
  for (const row of dataset.data) {
    for (const c of columns) {
      const cell = row[c.variable.name];
      if (c.kind === 'numeric') {
        const n = toNumber(cell);
        if (n === null && cell !== null && cell !== undefined && cell !== '') unreadable++;
        w.float64(n ?? SYSMIS);
      } else if (c.kind === 'date') {
        const seconds = cell === null || cell === undefined || cell === '' ? null : spssDate(String(cell));
        w.float64(seconds ?? SYSMIS);
      } else {
        const text = cell === null || cell === undefined ? '' : String(cell);
        const bytes = utf8(text, c.width);
        if (bytes.length < encoder.encode(text).length) truncated++;
        w.padded(bytes, c.segments * 8);
      }
    }
  }
  if (truncated) warnings.push(`${truncated} sel teks dipotong menjadi ${MAX_STRING_BYTES} byte.`);
  if (unreadable) warnings.push(`${unreadable} sel di variabel numerik bukan angka dan disimpan sebagai nilai hilang.`);

  return { bytes: w.result(), warnings };
}
