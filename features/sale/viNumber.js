// Spell numbers out in Vietnamese words ("100 ka" -> "một trăm ka").
// Video AIs read digits badly in Vietnamese ("100 ka" comes out "1 ka", "70k" as "7k"), but read words correctly.

const DIGITS = ['không', 'một', 'hai', 'ba', 'bốn', 'năm', 'sáu', 'bảy', 'tám', 'chín'];
const GROUPS = ['', 'nghìn', 'triệu', 'tỷ'];

// 0..999; `full` = not the leading group, so "không trăm" / "lẻ" are said (1.005 = một nghìn không trăm lẻ năm)
function readTriple(n, full) {
  const h = Math.floor(n / 100);
  const t = Math.floor((n % 100) / 10);
  const u = n % 10;
  const words = [];
  if (full || h > 0) {
    words.push(DIGITS[h], 'trăm');
    if (t === 0 && u > 0) words.push('lẻ');
  }
  if (t === 1) words.push('mười');
  else if (t > 1) words.push(DIGITS[t], 'mươi');
  if (u > 0) {
    if (u === 1 && t > 1) words.push('mốt');
    else if (u === 5 && t > 0) words.push('lăm');
    else if (u === 4 && t > 1) words.push('tư');
    else words.push(DIGITS[u]);
  }
  return words.join(' ');
}

function numberToVietnamese(num) {
  let n = Math.floor(Number(num));
  if (!Number.isFinite(n) || n < 0) return String(num);
  if (n === 0) return 'không';
  const groups = [];
  while (n > 0) { groups.push(n % 1000); n = Math.floor(n / 1000); }
  if (groups.length > GROUPS.length) return String(num);
  const words = [];
  for (let i = groups.length - 1; i >= 0; i--) {
    if (groups[i] === 0) continue;
    words.push(readTriple(groups[i], i < groups.length - 1));
    if (GROUPS[i]) words.push(GROUPS[i]);
  }
  return words.join(' ');
}

const UNITS = {
  k: 'ka', K: 'ka', ka: 'ka', 'đ': 'đồng', tr: 'triệu', '%': 'phần trăm',
  kg: 'ký', g: 'gam', ml: 'mi li lít', l: 'lít', W: 'oát', w: 'oát', cm: 'xăng ti mét', mm: 'mi li mét', m: 'mét'
};

// Numbers standing alone (not part of a code like "X55", "A8", "9:16", "1080p"), with an optional price unit.
// "150.000" / "150,000" = thousands; "1,5" = decimal.
const NUMBER_RE = /(?<![\p{L}\d:/_#.,])(\d{1,3}(?:[.,]\d{3})+|\d+)(?:[.,](\d{1,2}))?(?:(\s?)(ka|kg|k|K|tr|đ|%|ml|mm|cm|m|g|l|W|w))?(?![\p{L}\d:/_])/gu;

function spellNumbersVi(text) {
  return String(text || '').replace(NUMBER_RE, (match, intPart, decPart, space, unit) => {
    const digits = intPart.replace(/[.,]/g, '');
    if (digits.length > 12 || /^0\d/.test(digits)) return match; // phone numbers, codes...
    let words = numberToVietnamese(Number(digits));
    if (decPart) words += ' phẩy ' + (decPart.length === 1 || decPart[0] === '0'
      ? decPart.split('').map(d => DIGITS[d]).join(' ')
      : numberToVietnamese(Number(decPart)));
    if (unit) words += ' ' + (UNITS[unit] || unit);
    return words;
  });
}

module.exports = { numberToVietnamese, spellNumbersVi };
