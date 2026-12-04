// 純前端標準 ISO/IEC 18004 QR Code 產生器（Byte Mode / UTF-8，Error Correction Level M，版本 1–12）。
// 無外部依賴、離線可用，適合將學生入班網址即時渲染為清晰 SVG 或高解析 PNG。

const EXP = new Uint8Array(512);
const LOG = new Uint8Array(256);
{
  let value = 1;
  for (let i = 0; i < 255; i++) {
    EXP[i] = value;
    LOG[value] = i;
    value <<= 1;
    if (value & 0x100) value ^= 0x11d;
  }
  for (let i = 255; i < 512; i++) EXP[i] = EXP[i - 255];
}

// Level M (糾錯率約 15%) 各版本參數：[version, totalDataBytes, ecBytesPerBlock, group1Blocks, group1Data, group2Blocks, group2Data]
const VERSION_M = [
  null,
  [1, 16, 10, 1, 16, 0, 0],
  [2, 28, 16, 1, 28, 0, 0],
  [3, 44, 26, 1, 44, 0, 0],
  [4, 64, 18, 2, 32, 0, 0],
  [5, 86, 24, 2, 43, 0, 0],
  [6, 108, 16, 4, 27, 0, 0],
  [7, 124, 18, 4, 31, 0, 0],
  [8, 154, 22, 2, 38, 2, 39],
  [9, 182, 22, 3, 36, 2, 37],
  [10, 216, 26, 4, 43, 1, 44],
  [11, 254, 30, 1, 50, 4, 51],
  [12, 290, 22, 6, 36, 2, 37],
];

const ALIGNMENT_POSITIONS = [
  null,
  [],
  [6, 18],
  [6, 22],
  [6, 26],
  [6, 30],
  [6, 34],
  [6, 22, 38],
  [6, 24, 42],
  [6, 26, 46],
  [6, 28, 50],
  [6, 30, 54],
  [6, 32, 58],
];

const MASKS = [
  (r, c) => (r + c) % 2 === 0,
  (r) => r % 2 === 0,
  (_, c) => c % 3 === 0,
  (r, c) => (r + c) % 3 === 0,
  (r, c) => (Math.floor(r / 2) + Math.floor(c / 3)) % 2 === 0,
  (r, c) => ((r * c) % 2) + ((r * c) % 3) === 0,
  (r, c) => (((r * c) % 2) + ((r * c) % 3)) % 2 === 0,
  (r, c) => (((r + c) % 2) + ((r * c) % 3)) % 2 === 0,
];

function gfMul(a, b) {
  return a === 0 || b === 0 ? 0 : EXP[LOG[a] + LOG[b]];
}

function rsGeneratorPoly(degree) {
  let poly = new Uint8Array([1]);
  for (let i = 0; i < degree; i++) {
    const next = new Uint8Array(poly.length + 1);
    const factor = EXP[i];
    for (let j = 0; j < poly.length; j++) {
      next[j] ^= poly[j];
      next[j + 1] ^= gfMul(poly[j], factor);
    }
    poly = next;
  }
  return poly;
}

function rsRemainder(data, ecCount) {
  const gen = rsGeneratorPoly(ecCount);
  const rem = new Uint8Array(ecCount);
  for (const byte of data) {
    const factor = byte ^ rem[0];
    for (let i = 0; i < ecCount - 1; i++) rem[i] = rem[i + 1];
    rem[ecCount - 1] = 0;
    if (factor !== 0) {
      for (let i = 0; i < ecCount; i++) rem[i] ^= gfMul(gen[i + 1], factor);
    }
  }
  return rem;
}

function bchRemainder(value, poly, dataBits, totalBits) {
  const shift = totalBits - dataBits;
  let rem = value << shift;
  const polyBits = 32 - Math.clz32(poly);
  for (let bit = totalBits - 1; bit >= shift; bit--) {
    if ((rem >>> bit) & 1) rem ^= poly << (bit - (polyBits - 1));
  }
  return (value << shift) | rem;
}

function formatInfoBits(mask) {
  // Error Correction Level M indicator = 0b00
  const data = (0b00 << 3) | mask;
  return bchRemainder(data, 0x537, 5, 15) ^ 0x5412;
}

function versionInfoBits(version) {
  return bchRemainder(version, 0x1f25, 6, 18);
}

function chooseVersion(byteLength) {
  for (let version = 1; version < VERSION_M.length; version++) {
    const countBits = version <= 9 ? 8 : 16;
    const capacityBits = VERSION_M[version][1] * 8;
    const neededBits = 4 + countBits + byteLength * 8;
    if (neededBits <= capacityBits) return version;
  }
  throw new Error('網址過長，無法產生 QR Code。');
}

function encodeDataCodewords(bytes, version) {
  const totalDataBytes = VERSION_M[version][1];
  const capacityBits = totalDataBytes * 8;
  const countBits = version <= 9 ? 8 : 16;
  const bits = [];
  const pushBits = (val, length) => {
    for (let i = length - 1; i >= 0; i--) bits.push((val >>> i) & 1);
  };

  pushBits(0b0100, 4); // Byte mode
  pushBits(bytes.length, countBits);
  for (const byte of bytes) pushBits(byte, 8);

  const terminator = Math.min(4, capacityBits - bits.length);
  for (let i = 0; i < terminator; i++) bits.push(0);
  while (bits.length % 8 !== 0) bits.push(0);

  const codewords = new Uint8Array(totalDataBytes);
  let idx = 0;
  for (let i = 0; i < bits.length; i += 8) {
    let byte = 0;
    for (let j = 0; j < 8; j++) byte = (byte << 1) | bits[i + j];
    codewords[idx++] = byte;
  }
  const padBytes = [0xec, 0x11];
  let padIndex = 0;
  while (idx < totalDataBytes) {
    codewords[idx++] = padBytes[padIndex];
    padIndex ^= 1;
  }
  return codewords;
}

function interleaveCodewords(dataCodewords, version) {
  const [, , ecCount, g1Blocks, g1Data, g2Blocks, g2Data] = VERSION_M[version];
  const dataBlocks = [];
  const ecBlocks = [];
  let offset = 0;
  const pushBlocks = (count, len) => {
    for (let i = 0; i < count; i++) {
      const slice = dataCodewords.subarray(offset, offset + len);
      offset += len;
      dataBlocks.push(slice);
      ecBlocks.push(rsRemainder(slice, ecCount));
    }
  };
  pushBlocks(g1Blocks, g1Data);
  pushBlocks(g2Blocks, g2Data);

  const maxDataLen = Math.max(g1Data, g2Data);
  const out = [];
  for (let i = 0; i < maxDataLen; i++) {
    for (const block of dataBlocks) {
      if (i < block.length) out.push(block[i]);
    }
  }
  for (let i = 0; i < ecCount; i++) {
    for (const block of ecBlocks) out.push(block[i]);
  }
  return new Uint8Array(out);
}

function createBaseMatrix(version) {
  const size = version * 4 + 17;
  const modules = Array.from({ length: size }, () => new Uint8Array(size));
  const reserved = Array.from({ length: size }, () => new Uint8Array(size));

  const setFunction = (r, c, dark) => {
    if (r < 0 || c < 0 || r >= size || c >= size) return;
    modules[r][c] = dark ? 1 : 0;
    reserved[r][c] = 1;
  };

  const drawFinder = (top, left) => {
    for (let dr = -1; dr <= 7; dr++) {
      for (let dc = -1; dc <= 7; dc++) {
        const r = top + dr;
        const c = left + dc;
        if (r < 0 || c < 0 || r >= size || c >= size) continue;
        const inOuter = dr >= 0 && dr <= 6 && dc >= 0 && dc <= 6;
        const onBorder = dr === 0 || dr === 6 || dc === 0 || dc === 6;
        const inCenter = dr >= 2 && dr <= 4 && dc >= 2 && dc <= 4;
        setFunction(r, c, inOuter && (onBorder || inCenter));
      }
    }
  };

  drawFinder(0, 0);
  drawFinder(0, size - 7);
  drawFinder(size - 7, 0);

  for (let i = 8; i < size - 8; i++) {
    setFunction(6, i, i % 2 === 0);
    setFunction(i, 6, i % 2 === 0);
  }

  const centers = ALIGNMENT_POSITIONS[version];
  for (let i = 0; i < centers.length; i++) {
    for (let j = 0; j < centers.length; j++) {
      const isCorner = (i === 0 && j === 0) ||
        (i === 0 && j === centers.length - 1) ||
        (i === centers.length - 1 && j === 0);
      if (isCorner) continue;
      const cr = centers[i];
      const cc = centers[j];
      for (let dr = -2; dr <= 2; dr++) {
        for (let dc = -2; dc <= 2; dc++) {
          const dist = Math.max(Math.abs(dr), Math.abs(dc));
          setFunction(cr + dr, cc + dc, dist === 0 || dist === 2);
        }
      }
    }
  }

  // Reserve format info areas and dark module
  for (let i = 0; i <= 8; i++) {
    if (i !== 6) {
      setFunction(8, i, false);
      setFunction(i, 8, false);
    }
  }
  for (let i = size - 8; i < size; i++) {
    setFunction(8, i, false);
    setFunction(i, 8, false);
  }
  setFunction(size - 8, 8, true); // Dark module

  if (version >= 7) {
    const bits = versionInfoBits(version);
    for (let i = 0; i < 18; i++) {
      const dark = Boolean((bits >>> i) & 1);
      const a = size - 11 + (i % 3);
      const b = Math.floor(i / 3);
      setFunction(a, b, dark);
      setFunction(b, a, dark);
    }
  }

  return { size, modules, reserved };
}

function placeDataBits(base, codewords) {
  const { size, modules, reserved } = base;
  let bitIndex = 0;
  const totalBits = codewords.length * 8;
  let upward = true;

  for (let right = size - 1; right >= 1; right -= 2) {
    if (right === 6) right = 5;
    for (let step = 0; step < size; step++) {
      const row = upward ? size - 1 - step : step;
      for (let offset = 0; offset < 2; offset++) {
        const col = right - offset;
        if (reserved[row][col]) continue;
        let bit = 0;
        if (bitIndex < totalBits) {
          bit = (codewords[bitIndex >>> 3] >>> (7 - (bitIndex & 7))) & 1;
          bitIndex++;
        }
        modules[row][col] = bit;
      }
    }
    upward = !upward;
  }
}

function applyMaskAndFormat(base, mask) {
  const { size, modules, reserved } = base;
  const out = modules.map(row => new Uint8Array(row));
  const condition = MASKS[mask];
  for (let r = 0; r < size; r++) {
    for (let c = 0; c < size; c++) {
      if (!reserved[r][c] && condition(r, c)) out[r][c] ^= 1;
    }
  }

  const fmt = formatInfoBits(mask);
  const bit = index => (fmt >>> index) & 1;
  // Copy 1 around top-left finder
  const copy1Coords = [
    [8, 0], [8, 1], [8, 2], [8, 3], [8, 4], [8, 5], [8, 7], [8, 8],
    [7, 8], [5, 8], [4, 8], [3, 8], [2, 8], [1, 8], [0, 8],
  ];
  for (let i = 0; i < 15; i++) {
    const [r, c] = copy1Coords[i];
    out[r][c] = bit(14 - i);
  }
  // Copy 2 along bottom-left and top-right
  for (let i = 0; i < 7; i++) out[size - 1 - i][8] = bit(14 - i);
  for (let i = 0; i < 8; i++) out[8][size - 8 + i] = bit(7 - i);

  return out;
}

function penaltyScore(matrix) {
  const size = matrix.length;
  let score = 0;

  // Rule 1: 5+ consecutive modules of same color
  for (let r = 0; r < size; r++) {
    let runColor = matrix[r][0];
    let runLen = 1;
    for (let c = 1; c < size; c++) {
      if (matrix[r][c] === runColor) {
        runLen++;
      } else {
        if (runLen >= 5) score += 3 + (runLen - 5);
        runColor = matrix[r][c];
        runLen = 1;
      }
    }
    if (runLen >= 5) score += 3 + (runLen - 5);
  }
  for (let c = 0; c < size; c++) {
    let runColor = matrix[0][c];
    let runLen = 1;
    for (let r = 1; r < size; r++) {
      if (matrix[r][c] === runColor) {
        runLen++;
      } else {
        if (runLen >= 5) score += 3 + (runLen - 5);
        runColor = matrix[r][c];
        runLen = 1;
      }
    }
    if (runLen >= 5) score += 3 + (runLen - 5);
  }

  // Rule 2: 2x2 blocks of same color
  for (let r = 0; r < size - 1; r++) {
    for (let c = 0; c < size - 1; c++) {
      const v = matrix[r][c];
      if (v === matrix[r][c + 1] && v === matrix[r + 1][c] && v === matrix[r + 1][c + 1]) {
        score += 3;
      }
    }
  }

  // Rule 3: Finder-like 1:1:3:1:1 patterns with 4 light modules on either side
  const isPatternA = (get, i) =>
    get(i) === 1 && get(i + 1) === 0 && get(i + 2) === 1 && get(i + 3) === 1 &&
    get(i + 4) === 1 && get(i + 5) === 0 && get(i + 6) === 1 &&
    get(i + 7) === 0 && get(i + 8) === 0 && get(i + 9) === 0 && get(i + 10) === 0;
  const isPatternB = (get, i) =>
    get(i) === 0 && get(i + 1) === 0 && get(i + 2) === 0 && get(i + 3) === 0 &&
    get(i + 4) === 1 && get(i + 5) === 0 && get(i + 6) === 1 && get(i + 7) === 1 &&
    get(i + 8) === 1 && get(i + 9) === 0 && get(i + 10) === 1;

  for (let r = 0; r < size; r++) {
    const row = matrix[r];
    const get = i => row[i];
    for (let c = 0; c <= size - 11; c++) {
      if (isPatternA(get, c) || isPatternB(get, c)) score += 40;
    }
  }
  for (let c = 0; c < size; c++) {
    const get = i => matrix[i][c];
    for (let r = 0; r <= size - 11; r++) {
      if (isPatternA(get, r) || isPatternB(get, r)) score += 40;
    }
  }

  // Rule 4: Dark/light balance
  let dark = 0;
  for (let r = 0; r < size; r++) {
    for (let c = 0; c < size; c++) dark += matrix[r][c];
  }
  const percent = (dark * 100) / (size * size);
  const k = Math.floor(Math.abs(percent - 50) / 5);
  score += k * 10;

  return score;
}

/**
 * 將任意 UTF-8 字串編碼為標準 QR Code 矩陣（Error Correction Level M）。
 * @param {string} text
 * @returns {{ version: number, size: number, mask: number, matrix: Uint8Array[] }}
 */
export function encodeQrMatrix(text) {
  const bytes = new TextEncoder().encode(String(text));
  if (!bytes.length) throw new Error('請提供要產生 QR Code 的網址。');
  const version = chooseVersion(bytes.length);
  const dataCodewords = encodeDataCodewords(bytes, version);
  const interleaved = interleaveCodewords(dataCodewords, version);
  const base = createBaseMatrix(version);
  placeDataBits(base, interleaved);

  let bestMask = 0;
  let bestMatrix = null;
  let bestScore = Infinity;
  for (let mask = 0; mask < 8; mask++) {
    const candidate = applyMaskAndFormat(base, mask);
    const score = penaltyScore(candidate);
    if (score < bestScore) {
      bestScore = score;
      bestMask = mask;
      bestMatrix = candidate;
    }
  }
  return { version, size: base.size, mask: bestMask, matrix: bestMatrix };
}

/**
 * 產生乾淨高對比的 SVG 字串（含標準 4 格靜音白邊，任意縮放皆清晰銳利）。
 */
export function renderQrSvg(text, { quietZone = 4, dark = '#111827', light = '#ffffff', label = '學生入班 QR Code' } = {}) {
  const { size, matrix } = encodeQrMatrix(text);
  const total = size + quietZone * 2;
  const segments = [];
  for (let r = 0; r < size; r++) {
    let c = 0;
    while (c < size) {
      if (!matrix[r][c]) {
        c++;
        continue;
      }
      const start = c;
      while (c < size && matrix[r][c]) c++;
      segments.push(`M${start + quietZone} ${r + quietZone}h${c - start}v1h-${c - start}z`);
    }
  }
  const safeLabel = String(label).replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('"', '&quot;');
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${total} ${total}" role="img" aria-label="${safeLabel}" shape-rendering="crispEdges">` +
    `<rect width="${total}" height="${total}" fill="${light}"/>` +
    `<path d="${segments.join('')}" fill="${dark}"/>` +
    `</svg>`;
}

/**
 * 繪製高解析度 PNG Blob（適合下載貼入簡報或列印講義）。
 */
export function renderQrPngBlob(text, { pixelSize = 720, quietZone = 4, caption = '' } = {}) {
  const { size, matrix } = encodeQrMatrix(text);
  const totalModules = size + quietZone * 2;
  const modulePx = Math.max(8, Math.floor(pixelSize / totalModules));
  const qrSize = totalModules * modulePx;
  const footerHeight = caption ? Math.round(modulePx * 2.8) : 0;

  const canvas = document.createElement('canvas');
  canvas.width = qrSize;
  canvas.height = qrSize + footerHeight;
  const ctx = canvas.getContext('2d');
  ctx.fillStyle = '#ffffff';
  ctx.fillRect(0, 0, canvas.width, canvas.height);

  ctx.fillStyle = '#111827';
  for (let r = 0; r < size; r++) {
    for (let c = 0; c < size; c++) {
      if (matrix[r][c]) {
        ctx.fillRect((c + quietZone) * modulePx, (r + quietZone) * modulePx, modulePx, modulePx);
      }
    }
  }

  if (caption) {
    const fontSize = Math.max(16, Math.min(24, Math.floor(qrSize / Math.max(24, caption.length * 0.62))));
    ctx.fillStyle = '#334155';
    ctx.font = `600 ${fontSize}px "Segoe UI", "Microsoft JhengHei", sans-serif`;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText(caption, qrSize / 2, qrSize + footerHeight * 0.42, qrSize - modulePx * 4);
  }

  return new Promise((resolve, reject) => {
    canvas.toBlob(blob => {
      if (blob) resolve(blob);
      else reject(new Error('無法產生 QR Code 圖檔。'));
    }, 'image/png');
  });
}
