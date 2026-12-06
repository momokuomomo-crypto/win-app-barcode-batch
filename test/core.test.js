const { test } = require('node:test');
const assert = require('node:assert');
const core = require('../core.js');

// 期待モジュール列は参照実装（python-barcode）の出力と突き合わせて検証済みの値。

test('JAN-13チェックデジットの計算', () => {
  assert.strictEqual(core.ean13CheckDigit('490123456789'), '4');
  assert.strictEqual(core.ean13CheckDigit('490108876543'), '9');
  assert.strictEqual(core.ean13CheckDigit('000000000000'), '0');
});

test('JAN-13の補完と検証', () => {
  assert.deepStrictEqual(core.completeJan13('490123456789'), { code: '4901234567894', addedCheckDigit: true });
  assert.deepStrictEqual(core.completeJan13('4901234567894'), { code: '4901234567894', addedCheckDigit: false });
  assert.throws(() => core.completeJan13('4901234567890'), /チェックデジットが合いません/);
  assert.throws(() => core.completeJan13('12345'), /12桁または13桁/);
});

test('JAN-8チェックデジットの計算と補完・検証', () => {
  assert.strictEqual(core.ean8CheckDigit('4901230'), '9');
  assert.strictEqual(core.ean8CheckDigit('1234567'), '0');
  assert.deepStrictEqual(core.completeJan8('4901230'), { code: '49012309', addedCheckDigit: true });
  assert.deepStrictEqual(core.completeJan8('12345670'), { code: '12345670', addedCheckDigit: false });
  assert.throws(() => core.completeJan8('12345671'), /チェックデジットが合いません/);
});

test('JAN-13のモジュール列（95モジュール、参照実装と一致）', () => {
  const m = core.encodeJan13('4901234567894');
  assert.strictEqual(m.length, 95);
  assert.strictEqual(m, '10100010110100111001100100100110100001001110101010100111010100001000100100100011101001011100101');
});

test('JAN-8のモジュール列（67モジュール、参照実装と一致）', () => {
  const m = core.encodeJan8('12345670');
  assert.strictEqual(m.length, 67);
  assert.strictEqual(m, '1010011001001001101111010100011010101001110101000010001001110010101');
});

test('Code128パターン表の形（106件・各11モジュール）', () => {
  assert.strictEqual(core.CODE128_PATTERNS.length, 106);
  for (const p of core.CODE128_PATTERNS) {
    assert.strictEqual(p.length, 11);
    assert.match(p, /^[01]+$/);
    assert.strictEqual(p[0], '1'); // バーから始まる
  }
  assert.strictEqual(core.CODE128_PATTERNS[104], '11010010000'); // Start B
  assert.strictEqual(core.CODE128_PATTERNS[105], '11010011100'); // Start C
  assert.strictEqual(core.CODE128_STOP, '1100011101011');
});

test('Code128のコード値列（B/C自動切替）', () => {
  // 数字だけ8桁: Start C + ペア
  assert.deepStrictEqual(core.code128Values('12345678'), [105, 12, 34, 56, 78]);
  // 数字5桁: Start C + ペア + Bへ切替 + 1桁
  assert.deepStrictEqual(core.code128Values('12345'), [105, 12, 34, 100, 21]);
  // 英字のみ: Start B
  assert.deepStrictEqual(core.code128Values('ABC'), [104, 33, 34, 35]);
  // 途中の7桁数字: B→C→B
  assert.deepStrictEqual(core.code128Values('JAN4901234'), [104, 42, 33, 46, 99, 49, 1, 23, 100, 20]);
  // チェックサム: (開始コード + Σ 値×位置) mod 103
  assert.strictEqual(core.code128Checksum([105, 12, 34, 56, 78]), (105 + 12 + 68 + 168 + 312) % 103);
});

test('Code128のモジュール列（参照実装と一致）', () => {
  assert.strictEqual(core.encodeCode128('12345678'),
    '1101001110010110011100100010110001110001011011000010100100011101101100011101011');
  assert.strictEqual(core.encodeCode128('ABC123456'),
    '1101001000010100011000100010110001000100011010111011110101100111001000101100011100010110111011011101100011101011');
});

test('Code128で使えない文字はエラー', () => {
  assert.throws(() => core.encodeCode128('あいう'), /使えない文字/);
  assert.throws(() => core.encodeCode128(''), /空です/);
});

test('種類の自動判定', () => {
  assert.strictEqual(core.encodeValue('490123456789').type, 'jan13');
  assert.strictEqual(core.encodeValue('4901230').type, 'jan8');
  assert.strictEqual(core.encodeValue('ABC-123').type, 'code128');
  assert.strictEqual(core.encodeValue('123456789').type, 'code128'); // 9桁数字はJANにしない
});

test('Shift_JISを検出してCSVを読める', () => {
  const SJIS = new Uint8Array([
    0x83,0x52,0x81,0x5b,0x83,0x68,0x2c,0x8f,0xa4,0x95,0x69,0x96,0xbc,0x0a,
    0x34,0x39,0x30,0x31,0x32,0x33,0x34,0x35,0x36,0x37,0x38,0x39,0x2c,0x83,0x65,0x83,0x58,0x83,0x67,0x0a
  ]);
  const d = core.detectEncoding(SJIS);
  assert.strictEqual(d.encoding, 'shift_jis');
  const rows = core.parseCsv(core.decode(SJIS, d.encoding));
  assert.strictEqual(rows[0][0], 'コード');
  assert.strictEqual(rows[1][0], '490123456789');
});

test('UTF-8と見出しマッピング、ラベル生成（エラー行の分離）', () => {
  const text = 'コード,商品名,価格\n490123456789,ポテトチップス,150\n49012309,ガム,100\nXYZ-001,サンプル,500\n4901234567890,壊れた行,10\n';
  const rows = core.parseCsv(text);
  const m = core.findColumnMapping(rows[0]);
  assert.deepStrictEqual(m, { code: 0, name: 1, sub: 2 });
  const r = core.buildLabels(rows, {});
  assert.strictEqual(r.labels.length, 3);
  assert.strictEqual(r.labels[0].code, '4901234567894'); // チェックデジット付加
  assert.strictEqual(r.labels[0].addedCheckDigit, true);
  assert.strictEqual(r.labels[2].type, 'code128');
  assert.strictEqual(r.errors.length, 1);
  assert.strictEqual(r.errors[0].rowNumber, 5);
});

test('枚数展開と面付け・ページ分割', () => {
  const rows = core.parseCsv('コード\n490123456789\n49012309\n');
  const r = core.buildLabels(rows, { copies: 3 });
  assert.strictEqual(r.labels.length, 6);
  const spec = core.LABEL_SPECS['24'];
  const pages = core.paginate(r.labels, spec, 3); // 開始位置3 → 先頭2マス空き
  assert.strictEqual(pages.length, 1);
  assert.strictEqual(pages[0][0], null);
  assert.strictEqual(pages[0][2].code, '4901234567894');
  const pos = core.cellPosition(spec, 4); // 2行目2列目（0始まり: 列1, 行1）
  assert.strictEqual(pos.leftMm, spec.marginLeftMm + spec.labelWidthMm);
  assert.strictEqual(pos.topMm, spec.marginTopMm + spec.labelHeightMm);
});

test('SVG生成とHTMLエスケープ', () => {
  const svg = core.modulesToSvg('101', { height: 10 });
  assert.match(svg, /<svg/);
  assert.strictEqual((svg.match(/<rect/g) || []).length, 2);
  assert.strictEqual(core.escapeHtml('<a>&"'), '&lt;a&gt;&amp;&quot;');
});
