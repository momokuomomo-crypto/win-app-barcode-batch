// バーコード一括生成（JAN・Code128） - コアロジック（ブラウザ / Node 共通）
// バーコードのエンコード表は JAN/EAN および Code128 の公開仕様に基づく自前実装。
// 参照実装（python-barcode）の出力と突き合わせて検証済み（test/core.test.js）。
(function (global) {
  'use strict';

  var MAX_FILE_BYTES = 50 * 1024 * 1024;
  var MAX_ROWS = 5000;

  // A4ラベルシートの代表寸法（宛名ラベル印刷と共通の面付け）
  var LABEL_SPECS = {
    '12': { id: '12', label: '12面（2列×6段）', cols: 2, rows: 6, labelWidthMm: 83.8, labelHeightMm: 42.3, marginLeftMm: 21.2, marginTopMm: 21.6, gapXMm: 0, gapYMm: 0 },
    '24': { id: '24', label: '24面（3列×8段）', cols: 3, rows: 8, labelWidthMm: 70, labelHeightMm: 33.9, marginLeftMm: 0, marginTopMm: 12.9, gapXMm: 0, gapYMm: 0 },
    '44': { id: '44', label: '44面（4列×11段）', cols: 4, rows: 11, labelWidthMm: 48.3, labelHeightMm: 25.4, marginLeftMm: 8.4, marginTopMm: 8.8, gapXMm: 0, gapYMm: 0 },
    '65': { id: '65', label: '65面（5列×13段）', cols: 5, rows: 13, labelWidthMm: 38.1, labelHeightMm: 21.2, marginLeftMm: 9.75, marginTopMm: 10.7, gapXMm: 0, gapYMm: 0 }
  };

  function startsWith(bytes, prefix) {
    if (bytes.length < prefix.length) return false;
    for (var i = 0; i < prefix.length; i++) if (bytes[i] !== prefix[i]) return false;
    return true;
  }

  function isProbablyBinary(bytes) {
    if (!bytes || bytes.length === 0) return false;
    if (startsWith(bytes, [0xff, 0xfe]) || startsWith(bytes, [0xfe, 0xff])) return false;
    var n = Math.min(bytes.length, 8192), nul = 0, ctrl = 0;
    for (var i = 0; i < n; i++) {
      var b = bytes[i];
      if (b === 0) nul++;
      else if ((b < 0x20 && b !== 9 && b !== 10 && b !== 13 && b !== 0x1b) || b === 0x7f) ctrl++;
    }
    return nul > 0 || ctrl / n > 0.02;
  }

  function scoreDecoded(text) {
    var bad = 0, kana = 0;
    for (var i = 0; i < text.length; i++) {
      var c = text.charCodeAt(i);
      if (c === 0xfffd) bad += 10;
      else if (c >= 0x3040 && c <= 0x30ff) kana += 2;
      else if (c >= 0xff61 && c <= 0xff9f) bad += 1; // 半角カナは不自然側に寄せる
    }
    return kana - bad;
  }

  // 戻り値: { encoding, bom }
  function detectEncoding(bytes) {
    if (startsWith(bytes, [0xef, 0xbb, 0xbf])) return { encoding: 'utf-8', bom: true };
    if (startsWith(bytes, [0xff, 0xfe])) return { encoding: 'utf-16le', bom: true };
    if (startsWith(bytes, [0xfe, 0xff])) return { encoding: 'utf-16be', bom: true };
    try {
      new TextDecoder('utf-8', { fatal: true }).decode(bytes);
      return { encoding: 'utf-8', bom: false };
    } catch (e) { /* 次の候補へ */ }
    var sjis = new TextDecoder('shift_jis').decode(bytes);
    var euc = new TextDecoder('euc-jp').decode(bytes);
    return { encoding: scoreDecoded(euc) > scoreDecoded(sjis) ? 'euc-jp' : 'shift_jis', bom: false };
  }

  function decode(bytes, encoding) {
    var text = new TextDecoder(encoding).decode(bytes);
    if (text.charCodeAt(0) === 0xfeff) text = text.slice(1);
    return text;
  }

  function detectDelimiter(text) {
    var firstLine = text.split(/\r\n|\r|\n/)[0] || '';
    var counts = { ',': 0, '\t': 0, ';': 0 }, inQuote = false, best = ',', bestN = -1;
    for (var i = 0; i < firstLine.length; i++) {
      var c = firstLine[i];
      if (c === '"') inQuote = !inQuote;
      else if (!inQuote && counts.hasOwnProperty(c)) counts[c]++;
    }
    for (var k in counts) if (counts[k] > bestN) { bestN = counts[k]; best = k; }
    return best;
  }

  function parseCsv(text, delimiter) {
    delimiter = delimiter || detectDelimiter(text);
    var rows = [], row = [], cell = '', inQuote = false;
    function pushCell() { row.push(cell); cell = ''; }
    function pushRow() { pushCell(); rows.push(row); row = []; }
    for (var i = 0; i < text.length; i++) {
      var c = text[i];
      if (inQuote) {
        if (c === '"') { if (text[i + 1] === '"') { cell += '"'; i++; } else inQuote = false; }
        else cell += c;
      } else if (c === '"' && cell === '') inQuote = true;
      else if (c === delimiter) pushCell();
      else if (c === '\n' || c === '\r') { if (c === '\r' && text[i + 1] === '\n') i++; pushRow(); }
      else cell += c;
    }
    if (cell !== '' || row.length > 0) pushRow();
    while (rows.length && rows[rows.length - 1].length === 1 && rows[rows.length - 1][0] === '') rows.pop();
    return rows;
  }

  function normalizeHeader(h) {
    return String(h == null ? '' : h).replace(/[\s　]/g, '').toLowerCase();
  }

  var HEADER_ALIASES = {
    code: ['コード', 'jan', 'janコード', 'バーコード', 'バーコード番号', '商品コード', '品番', 'code', 'barcode', 'ean'],
    name: ['商品名', '品名', '名称', '名前', 'ラベル名', 'name', 'label'],
    sub: ['価格', '値段', '備考', 'メモ', 'price', 'note']
  };

  function findColumn(headers, aliases) {
    var norm = headers.map(normalizeHeader);
    for (var a = 0; a < aliases.length; a++) {
      var idx = norm.indexOf(normalizeHeader(aliases[a]));
      if (idx >= 0) return idx;
    }
    return -1;
  }

  function findColumnMapping(headers) {
    return {
      code: findColumn(headers, HEADER_ALIASES.code),
      name: findColumn(headers, HEADER_ALIASES.name),
      sub: findColumn(headers, HEADER_ALIASES.sub)
    };
  }

  // ===== JAN / EAN =====
  var EAN_L = ['0001101', '0011001', '0010011', '0111101', '0100011', '0110001', '0101111', '0111011', '0110111', '0001011'];
  var EAN_G = ['0100111', '0110011', '0011011', '0100001', '0011101', '0111001', '0000101', '0010001', '0001001', '0010111'];
  var EAN_R = ['1110010', '1100110', '1101100', '1000010', '1011100', '1001110', '1010000', '1000100', '1001000', '1110100'];
  var EAN_PARITY = ['LLLLLL', 'LLGLGG', 'LLGGLG', 'LLGGGL', 'LGLLGG', 'LGGLLG', 'LGGGLL', 'LGLGLG', 'LGLGGL', 'LGGLGL'];

  function digitsOnly(s) { return String(s == null ? '' : s).replace(/[^0-9]/g, ''); }

  // 12桁（本体）→ チェックデジット。左から奇数位置×1、偶数位置×3。
  function ean13CheckDigit(d12) {
    var sum = 0;
    for (var i = 0; i < 12; i++) sum += Number(d12[i]) * (i % 2 === 0 ? 1 : 3);
    return String((10 - (sum % 10)) % 10);
  }
  // 7桁（本体）→ チェックデジット。重みは 3,1,3,1,3,1,3。
  function ean8CheckDigit(d7) {
    var sum = 0;
    for (var i = 0; i < 7; i++) sum += Number(d7[i]) * (i % 2 === 0 ? 3 : 1);
    return String((10 - (sum % 10)) % 10);
  }

  // 12桁ならチェックデジットを付けて13桁に、13桁なら検証する。
  function completeJan13(input) {
    var d = digitsOnly(input);
    if (d.length === 12) return { code: d + ean13CheckDigit(d), addedCheckDigit: true };
    if (d.length === 13) {
      if (ean13CheckDigit(d.slice(0, 12)) !== d[12]) throw new Error('JAN-13のチェックデジットが合いません: ' + d);
      return { code: d, addedCheckDigit: false };
    }
    throw new Error('JAN-13は12桁または13桁の数字です: ' + input);
  }
  function completeJan8(input) {
    var d = digitsOnly(input);
    if (d.length === 7) return { code: d + ean8CheckDigit(d), addedCheckDigit: true };
    if (d.length === 8) {
      if (ean8CheckDigit(d.slice(0, 7)) !== d[7]) throw new Error('JAN-8のチェックデジットが合いません: ' + d);
      return { code: d, addedCheckDigit: false };
    }
    throw new Error('JAN-8は7桁または8桁の数字です: ' + input);
  }

  function encodeJan13(code13) {
    var parity = EAN_PARITY[Number(code13[0])], out = '101';
    for (var i = 1; i <= 6; i++) out += (parity[i - 1] === 'L' ? EAN_L : EAN_G)[Number(code13[i])];
    out += '01010';
    for (var j = 7; j <= 12; j++) out += EAN_R[Number(code13[j])];
    return out + '101';
  }
  function encodeJan8(code8) {
    var out = '101', i;
    for (i = 0; i < 4; i++) out += EAN_L[Number(code8[i])];
    out += '01010';
    for (i = 4; i < 8; i++) out += EAN_R[Number(code8[i])];
    return out + '101';
  }

  // ===== Code128（自前実装、コードセットB/C自動切替）=====
  // 各コード値のモジュールパターン（11モジュール、開始コード103〜105含む）
  var CODE128_PATTERNS = [
    '11011001100',
    '11001101100',
    '11001100110',
    '10010011000',
    '10010001100',
    '10001001100',
    '10011001000',
    '10011000100',
    '10001100100',
    '11001001000',
    '11001000100',
    '11000100100',
    '10110011100',
    '10011011100',
    '10011001110',
    '10111001100',
    '10011101100',
    '10011100110',
    '11001110010',
    '11001011100',
    '11001001110',
    '11011100100',
    '11001110100',
    '11101101110',
    '11101001100',
    '11100101100',
    '11100100110',
    '11101100100',
    '11100110100',
    '11100110010',
    '11011011000',
    '11011000110',
    '11000110110',
    '10100011000',
    '10001011000',
    '10001000110',
    '10110001000',
    '10001101000',
    '10001100010',
    '11010001000',
    '11000101000',
    '11000100010',
    '10110111000',
    '10110001110',
    '10001101110',
    '10111011000',
    '10111000110',
    '10001110110',
    '11101110110',
    '11010001110',
    '11000101110',
    '11011101000',
    '11011100010',
    '11011101110',
    '11101011000',
    '11101000110',
    '11100010110',
    '11101101000',
    '11101100010',
    '11100011010',
    '11101111010',
    '11001000010',
    '11110001010',
    '10100110000',
    '10100001100',
    '10010110000',
    '10010000110',
    '10000101100',
    '10000100110',
    '10110010000',
    '10110000100',
    '10011010000',
    '10011000010',
    '10000110100',
    '10000110010',
    '11000010010',
    '11001010000',
    '11110111010',
    '11000010100',
    '10001111010',
    '10100111100',
    '10010111100',
    '10010011110',
    '10111100100',
    '10011110100',
    '10011110010',
    '11110100100',
    '11110010100',
    '11110010010',
    '11011011110',
    '11011110110',
    '11110110110',
    '10101111000',
    '10100011110',
    '10001011110',
    '10111101000',
    '10111100010',
    '11110101000',
    '11110100010',
    '10111011110',
    '10111101110',
    '11101011110',
    '11110101110',
    '11010000100',
    '11010010000',
    '11010011100'
  ];
  var CODE128_STOP = '1100011101011'; // ストップ(11) + 終端バー(2)
  var START_B = 104, START_C = 105, TO_C = 99, TO_B = 100;

  function isDigitRun(s, i, n) {
    if (i + n > s.length) return false;
    for (var k = 0; k < n; k++) if (s[i + k] < '0' || s[i + k] > '9') return false;
    return true;
  }
  function digitRunLength(s, i) {
    var n = 0;
    while (i + n < s.length && s[i + n] >= '0' && s[i + n] <= '9') n++;
    return n;
  }

  // 文字列 → コード値列（開始コード〜チェックサム手前まで）
  function code128Values(str) {
    var s = String(str == null ? '' : str);
    if (s.length === 0) throw new Error('Code128の文字列が空です');
    for (var c = 0; c < s.length; c++) {
      var cc = s.charCodeAt(c);
      if (cc < 32 || cc > 126) throw new Error('Code128で使えない文字があります: ' + s[c]);
    }
    var values = [], i = 0, inC = false;
    if (digitRunLength(s, 0) >= 4) {
      values.push(START_C); inC = true;
    } else {
      values.push(START_B);
    }
    while (i < s.length) {
      if (inC) {
        if (isDigitRun(s, i, 2)) { values.push(Number(s.substr(i, 2))); i += 2; }
        else { values.push(TO_B); inC = false; }
      } else if (digitRunLength(s, i) >= 4) {
        values.push(TO_C); inC = true;
      } else {
        values.push(s.charCodeAt(i) - 32); i += 1;
      }
    }
    return values;
  }

  function code128Checksum(values) {
    var sum = values[0];
    for (var i = 1; i < values.length; i++) sum += values[i] * i;
    return sum % 103;
  }

  function encodeCode128(str) {
    var values = code128Values(str);
    values.push(code128Checksum(values));
    var out = '';
    for (var i = 0; i < values.length; i++) out += CODE128_PATTERNS[values[i]];
    return out + CODE128_STOP;
  }

  // ===== 種類の判定とラベル生成 =====
  // type: 'auto' | 'jan13' | 'jan8' | 'code128'
  function encodeValue(raw, type) {
    var s = String(raw == null ? '' : raw).trim();
    if (!s) throw new Error('コードが空です');
    var t = type || 'auto';
    if (t === 'auto') {
      var d = digitsOnly(s);
      if (d === s && (d.length === 12 || d.length === 13)) t = 'jan13';
      else if (d === s && (d.length === 7 || d.length === 8)) t = 'jan8';
      else t = 'code128';
    }
    if (t === 'jan13') { var j13 = completeJan13(s); return { type: t, code: j13.code, modules: encodeJan13(j13.code), addedCheckDigit: j13.addedCheckDigit }; }
    if (t === 'jan8') { var j8 = completeJan8(s); return { type: t, code: j8.code, modules: encodeJan8(j8.code), addedCheckDigit: j8.addedCheckDigit }; }
    return { type: 'code128', code: s, modules: encodeCode128(s), addedCheckDigit: false };
  }

  // rows: parseCsvの結果（先頭行は見出し）。mapping未指定なら見出しから推定。
  function buildLabels(rows, options) {
    options = options || {};
    if (!rows || rows.length < 2) throw new Error('見出し行とデータ行が必要です');
    var headers = rows[0];
    var mapping = options.mapping || findColumnMapping(headers);
    if (mapping.code < 0) throw new Error('コードの列が見つかりません（見出しに コード / JAN / バーコード 等を含めてください）');
    var labels = [], errors = [];
    var limit = Math.min(rows.length - 1, MAX_ROWS);
    for (var r = 1; r <= limit; r++) {
      var row = rows[r];
      var raw = row[mapping.code];
      if (raw == null || String(raw).trim() === '') continue;
      var item = {
        rowNumber: r + 1,
        name: mapping.name >= 0 ? String(row[mapping.name] || '') : '',
        sub: mapping.sub >= 0 ? String(row[mapping.sub] || '') : '',
        copies: options.copies || 1
      };
      try {
        var enc = encodeValue(raw, options.type || 'auto');
        item.type = enc.type; item.code = enc.code; item.modules = enc.modules;
        item.addedCheckDigit = enc.addedCheckDigit;
        for (var k = 0; k < item.copies; k++) labels.push(item);
      } catch (e) {
        item.error = e.message;
        errors.push(item);
      }
    }
    return { labels: labels, errors: errors };
  }

  function cellPosition(spec, indexInPage) {
    var col = indexInPage % spec.cols, row = Math.floor(indexInPage / spec.cols);
    return {
      leftMm: spec.marginLeftMm + col * (spec.labelWidthMm + spec.gapXMm),
      topMm: spec.marginTopMm + row * (spec.labelHeightMm + spec.gapYMm)
    };
  }

  function paginate(labels, spec, startPosition) {
    var perPage = spec.cols * spec.rows;
    var slots = [];
    var start = Math.max(1, startPosition || 1) - 1;
    for (var i = 0; i < start; i++) slots.push(null);
    labels.forEach(function (l) { slots.push(l); });
    var pages = [];
    for (var p = 0; p < slots.length; p += perPage) pages.push(slots.slice(p, p + perPage));
    return pages;
  }

  // モジュール列（'1'/'0'）→ SVG文字列。バー高さ・数字表示は呼び出し側の用途向けに最小構成。
  function modulesToSvg(modules, options) {
    options = options || {};
    var w = modules.length, h = options.height || 40;
    var rects = '';
    for (var i = 0; i < w; i++) {
      if (modules[i] === '1') rects += '<rect x="' + i + '" y="0" width="1" height="' + h + '"/>';
    }
    return '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ' + w + ' ' + h + '" preserveAspectRatio="none"><g fill="#000">' + rects + '</g></svg>';
  }

  function escapeHtml(s) {
    return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) {
      return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c];
    });
  }

  var api = {
    MAX_FILE_BYTES: MAX_FILE_BYTES, MAX_ROWS: MAX_ROWS, LABEL_SPECS: LABEL_SPECS,
    detectEncoding: detectEncoding, decode: decode, isProbablyBinary: isProbablyBinary,
    detectDelimiter: detectDelimiter, parseCsv: parseCsv, normalizeHeader: normalizeHeader,
    findColumnMapping: findColumnMapping,
    ean13CheckDigit: ean13CheckDigit, ean8CheckDigit: ean8CheckDigit,
    completeJan13: completeJan13, completeJan8: completeJan8,
    encodeJan13: encodeJan13, encodeJan8: encodeJan8,
    CODE128_PATTERNS: CODE128_PATTERNS, CODE128_STOP: CODE128_STOP,
    code128Values: code128Values, code128Checksum: code128Checksum, encodeCode128: encodeCode128,
    encodeValue: encodeValue, buildLabels: buildLabels,
    cellPosition: cellPosition, paginate: paginate, modulesToSvg: modulesToSvg, escapeHtml: escapeHtml
  };
  global.BarcodeBatchCore = api;
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
})(typeof window !== 'undefined' ? window : globalThis);
