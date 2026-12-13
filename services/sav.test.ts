import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { SPSSDataset } from '../types';
import { buildSav, spssDate, utf8 } from './sav';

function dataset(overrides: Partial<SPSSDataset> = {}): SPSSDataset {
  return {
    title: 'Penduduk menurut provinsi – Sulawesi Selatan',
    description: '',
    suggestedAnalysis: '',
    variables: [
      { name: 'wilayah', type: 'String', width: 20, decimals: 0, label: 'Wilayah', measure: 'Nominal' },
      { name: 'tahun', type: 'Numeric', width: 8, decimals: 0, label: 'Tahun', measure: 'Ordinal' },
      { name: 'jenis_kelamin', type: 'Numeric', width: 8, decimals: 0, label: 'Jenis kelamin', measure: 'Nominal',
        values: [{ value: '1', label: 'Laki-laki' }, { value: '2', label: 'Perempuan' }] },
      { name: 'penduduk_ribu', type: 'Numeric', width: 10, decimals: 2, label: 'Jumlah penduduk (ribu jiwa)', measure: 'Scale' },
      { name: 'tanggal', type: 'Date', width: 10, decimals: 0, label: 'Tanggal rilis', measure: 'Ordinal' },
    ],
    data: [
      { wilayah: 'Makassar', tahun: 2024, jenis_kelamin: 1, penduduk_ribu: 712.45, tanggal: '2025-02-28' },
      { wilayah: 'Kab. Gowa', tahun: 2024, jenis_kelamin: 2, penduduk_ribu: null, tanggal: '2025-03-01' },
      { wilayah: 'Pangkajene dan Kepulauan – ñ', tahun: 2023, jenis_kelamin: 2, penduduk_ribu: 170.1, tanggal: null },
    ],
    sources: [{ url: 'https://www.bps.go.id/', title: 'BPS' }],
    warnings: [],
    provider: 'bps',
    providerLabel: 'BPS',
    model: '',
    mode: 'bps',
    query: '',
    retrievedAt: '2026-12-13T20:00:00.000Z',
    ...overrides,
  };
}

/**
 * Minimal reader for the records this writer produces. It checks that every record has the length
 * its header claims, so the data section starts exactly where a real reader expects it.
 */
function readSav(bytes: Uint8Array) {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const text = (from: number, n: number) => new TextDecoder().decode(bytes.subarray(from, from + n));
  let at = 0;
  const i32 = () => { const v = view.getInt32(at, true); at += 4; return v; };
  const f64 = () => { const v = view.getFloat64(at, true); at += 8; return v; };

  assert.equal(text(0, 4), '$FL2');
  at = 64;
  const layout = i32();
  const caseSize = i32();
  const compression = i32();
  i32();
  const ncases = i32();
  const bias = f64();
  const fileLabel = text(109, 64).trimEnd();
  at = 176;

  const vars: { type: number; shortName: string; label: string; format: number }[] = [];
  const valueLabels: { indices: number[]; labels: [number, string][] }[] = [];
  const extensions = new Map<number, Uint8Array>();
  let documents: string[] = [];
  for (;;) {
    const rec = i32();
    if (rec === 2) {
      const type = i32();
      const hasLabel = i32();
      const nMissing = i32();
      const format = i32();
      i32();
      const shortName = text(at, 8).trimEnd();
      at += 8;
      let label = '';
      if (hasLabel) {
        const len = i32();
        label = text(at, len);
        at += Math.ceil(len / 4) * 4;
      }
      at += Math.abs(nMissing) * 8;
      vars.push({ type, shortName, label, format });
    } else if (rec === 3) {
      const count = i32();
      const labels: [number, string][] = [];
      for (let k = 0; k < count; k++) {
        const value = f64();
        const len = bytes[at];
        labels.push([value, text(at + 1, len)]);
        at += Math.ceil((len + 1) / 8) * 8;
      }
      assert.equal(i32(), 4, 'a value label record is followed by its variable list');
      const n = i32();
      const indices = Array.from({ length: n }, () => i32());
      valueLabels.push({ indices, labels });
    } else if (rec === 6) {
      const n = i32();
      documents = Array.from({ length: n }, (_, k) => text(at + k * 80, 80).trimEnd());
      at += n * 80;
    } else if (rec === 7) {
      const subtype = i32();
      const size = i32();
      const count = i32();
      extensions.set(subtype, bytes.slice(at, at + size * count));
      at += size * count;
    } else if (rec === 999) {
      i32();
      break;
    } else {
      assert.fail(`unexpected record type ${rec} at byte ${at - 4}`);
    }
  }
  assert.equal(bytes.length - at, ncases * caseSize * 8, 'data section has one slot per variable segment and case');
  return { layout, caseSize, compression, ncases, bias, fileLabel, vars, valueLabels, extensions, documents, dataStart: at, view };
}

test('utf8 cuts on a character boundary', () => {
  assert.equal(new TextDecoder().decode(utf8('abc', 10)), 'abc');
  assert.deepEqual(Array.from(utf8('añ', 2)), [0x61]);
  assert.equal(utf8('ññ', 3).length, 2);
});

test('spssDate counts seconds from 14 October 1582', () => {
  assert.equal(spssDate('1582-10-14'), 0);
  assert.equal(spssDate('1970-01-01'), 12219379200);
  assert.equal(spssDate('2025-02-30'), null);
  assert.equal(spssDate('2025/02/28'), null);
});

test('buildSav writes a well-formed uncompressed system file', () => {
  const { bytes, warnings } = buildSav(dataset(), new Date('2026-12-13T08:09:10Z'));
  const sav = readSav(bytes);
  assert.deepEqual(warnings, []);
  assert.equal(sav.layout, 2);
  assert.equal(sav.compression, 0);
  assert.equal(sav.bias, 100);
  assert.equal(sav.ncases, 3);
  assert.equal(new TextDecoder().decode(bytes.subarray(92, 109)), '13 Dec 2608:09:10');
  assert.ok(sav.fileLabel.startsWith('Penduduk menurut provinsi'));

  // "Pangkajene dan Kepulauan – ñ" is 31 bytes in UTF-8: four 8-byte slots, three continuation records.
  assert.equal(sav.caseSize, 4 + 1 + 1 + 1 + 1);
  assert.deepEqual(sav.vars.map((v) => v.type), [31, -1, -1, -1, 0, 0, 0, 0]);
  assert.deepEqual(sav.vars.filter((v) => v.type >= 0).map((v) => v.shortName), ['WILAYAH', 'TAHUN', 'JENIS_KE', 'PENDUDUK', 'TANGGAL']);
  assert.equal(sav.vars[7].format, (20 << 16) | (11 << 8), 'dates use DATE11');
  assert.equal(sav.vars[6].format, (5 << 16) | (10 << 8) | 2, 'F10.2');
  assert.equal(sav.vars[6].label, 'Jumlah penduduk (ribu jiwa)');

  assert.equal(sav.valueLabels.length, 1);
  assert.deepEqual(sav.valueLabels[0].indices, [6], 'jenis_kelamin is the sixth slot');
  assert.deepEqual(sav.valueLabels[0].labels, [[1, 'Laki-laki'], [2, 'Perempuan']]);

  const longNames = new TextDecoder().decode(sav.extensions.get(13));
  assert.equal(longNames, 'WILAYAH=wilayah\tTAHUN=tahun\tJENIS_KE=jenis_kelamin\tPENDUDUK=penduduk_ribu\tTANGGAL=tanggal');
  assert.equal(new TextDecoder().decode(sav.extensions.get(20)), 'UTF-8');
  const display = new DataView(sav.extensions.get(11)!.buffer);
  assert.deepEqual([0, 3, 6, 9, 12].map((k) => display.getInt32(k * 4, true)), [1, 2, 1, 3, 2]);
  assert.ok(sav.documents.includes('https://www.bps.go.id/'));

  // Second case: Kab. Gowa, 2024, 2, system-missing, 2025-03-01.
  const caseBytes = sav.caseSize * 8;
  const at = sav.dataStart + caseBytes;
  assert.equal(new TextDecoder().decode(bytes.subarray(at, at + 32)).trimEnd(), 'Kab. Gowa');
  assert.equal(sav.view.getFloat64(at + 32, true), 2024);
  assert.equal(sav.view.getFloat64(at + 48, true), -Number.MAX_VALUE);
  assert.equal(sav.view.getFloat64(at + 56, true), spssDate('2025-03-01'));
});

test('buildSav keeps short names unique and reports what it cannot keep', () => {
  const ds = dataset({
    variables: [
      { name: 'penduduk_laki', type: 'Numeric', width: 8, decimals: 0, label: '', measure: 'Scale' },
      { name: 'penduduk_perempuan', type: 'Numeric', width: 8, decimals: 0, label: '', measure: 'Scale' },
      { name: 'catatan', type: 'String', width: 8, decimals: 0, label: 'Catatan', measure: 'Nominal',
        values: [{ value: 'kode panjang sekali', label: 'Tidak muat' }] },
      { name: 'tanggal', type: 'Date', width: 8, decimals: 0, label: '', measure: 'Ordinal' },
    ],
    data: [
      { penduduk_laki: 1, penduduk_perempuan: 'abc', catatan: 'x'.repeat(300), tanggal: 'awal 2025' },
    ],
  });
  const { bytes, warnings } = buildSav(ds);
  const sav = readSav(bytes);
  assert.deepEqual(sav.vars.filter((v) => v.type >= 0).map((v) => v.shortName), ['PENDUDUK', 'PENDUDU1', 'CATATAN', 'TANGGAL']);
  // A Date column with text that is not YYYY-MM-DD is written as text.
  assert.equal(sav.vars.filter((v) => v.type >= 0).at(-1)!.type, 9);
  assert.equal(sav.vars[2].type, 255);
  assert.equal(warnings.length, 3);
  assert.match(warnings.join(' '), /catatan/);
  assert.match(warnings.join(' '), /dipotong/);
  assert.match(warnings.join(' '), /bukan angka/);
});

/**
 * Opens the file with pyreadstat (ReadStat), the library SPSS users read .sav files with in Python.
 * It returns a pandas data frame, so both are needed. Skipped when they are not installed, unless SAV_ORACLE=required (as in CI).
 */
const ORACLE = `
import json, sys, pyreadstat
df, meta = pyreadstat.read_sav(sys.argv[1])
def cell(v):
    if v is None or v != v:  # NaN and NaT are not equal to themselves
        return None
    if hasattr(v, 'isoformat'):
        return v.isoformat()[:10]
    return v
print(json.dumps({
    "names": list(meta.column_names),
    "labels": list(meta.column_labels),
    "value_labels": {k: {str(int(a)): b for a, b in v.items()} for k, v in meta.variable_value_labels.items()},
    "measure": meta.variable_measure,
    "formats": meta.original_variable_types,
    "file_label": meta.file_label,
    "encoding": meta.file_encoding,
    "rows": [[cell(v) for v in row] for row in df.itertuples(index=False)],
}))
`;

function hasPyreadstat(): boolean {
  const probe = spawnSync('python3', ['-c', 'import pyreadstat, pandas'], { encoding: 'utf8' });
  return probe.status === 0;
}

test('pyreadstat reads the file back with labels and values', (t) => {
  if (!hasPyreadstat()) {
    if (process.env.SAV_ORACLE === 'required') assert.fail('pyreadstat or pandas is not installed');
    t.skip('pyreadstat or pandas is not installed');
    return;
  }
  const dir = mkdtempSync(join(tmpdir(), 'sav-'));
  try {
    const file = join(dir, 'test.sav');
    writeFileSync(file, buildSav(dataset()).bytes);
    const run = spawnSync('python3', ['-c', ORACLE, file], { encoding: 'utf8' });
    assert.equal(run.status, 0, run.stderr);
    const out = JSON.parse(run.stdout);
    assert.deepEqual(out.names, ['wilayah', 'tahun', 'jenis_kelamin', 'penduduk_ribu', 'tanggal']);
    assert.deepEqual(out.labels, ['Wilayah', 'Tahun', 'Jenis kelamin', 'Jumlah penduduk (ribu jiwa)', 'Tanggal rilis']);
    assert.deepEqual(out.value_labels, { jenis_kelamin: { '1': 'Laki-laki', '2': 'Perempuan' } });
    assert.deepEqual(out.measure, { wilayah: 'nominal', tahun: 'ordinal', jenis_kelamin: 'nominal', penduduk_ribu: 'scale', tanggal: 'ordinal' });
    assert.equal(out.formats.wilayah, 'A31');
    assert.equal(out.formats.penduduk_ribu, 'F10.2');
    assert.equal(out.formats.tanggal, 'DATE11');
    assert.equal(out.file_label, 'Penduduk menurut provinsi – Sulawesi Selatan');
    assert.deepEqual(out.rows, [
      ['Makassar', 2024, 1, 712.45, '2025-02-28'],
      ['Kab. Gowa', 2024, 2, null, '2025-03-01'],
      ['Pangkajene dan Kepulauan – ñ', 2023, 2, 170.1, null],
    ]);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
