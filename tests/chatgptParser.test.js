const test = require('node:test');
const assert = require('node:assert/strict');
const { parseContentParts, extractJsonObjects, validateMotionObjects } = require('../features/sale/chatgptParser');

test('parseContentParts - parses standard Json1, Json2, Json3', () => {
  const input = `
Json1: Chào các bạn, hôm nay mình giới thiệu áo hoodie cực đẹp.
Json2: Giá chỉ 199k duy nhất hôm nay trên livestream.
Json3: Bấm ngay vào giỏ hàng góc trái màn hình nhé!
  `;
  const res = parseContentParts(input);
  assert.equal(res.success, true);
  assert.equal(res.parts.json1, 'Chào các bạn, hôm nay mình giới thiệu áo hoodie cực đẹp.');
  assert.equal(res.parts.json2, 'Giá chỉ 199k duy nhất hôm nay trên livestream.');
  assert.equal(res.parts.json3, 'Bấm ngay vào giỏ hàng góc trái màn hình nhé!');
  assert.match(res.formatted, /^Json1: Chào.*Json2: Giá.*Json3: Bấm/s);
});

test('parseContentParts - parses with full-width colon and markdown headers/bold', () => {
  const input = `
### **Json 1**： Áo khoác gió chống nước siêu cấp.
**Json2**: Giảm giá sốc chỉ còn 250k.
# Json3: Số lượng có hạn, đặt ngay kẻo hết!
  `;
  const res = parseContentParts(input);
  assert.equal(res.success, true);
  assert.equal(res.parts.json1, 'Áo khoác gió chống nước siêu cấp.');
  assert.equal(res.parts.json2, 'Giảm giá sốc chỉ còn 250k.');
  assert.equal(res.parts.json3, 'Số lượng có hạn, đặt ngay kẻo hết!');
});

test('parseContentParts - handles code block wrappers and multiline content', () => {
  const input = '```text\nJson1: Lời thoại cảnh 1\ndòng 2 của cảnh 1\nJson2: Lời thoại cảnh 2\nJson3: Lời thoại cảnh 3\n```';
  const res = parseContentParts(input);
  assert.equal(res.success, true);
  assert.equal(res.parts.json1, 'Lời thoại cảnh 1\ndòng 2 của cảnh 1');
});

test('parseContentParts - fails when missing one of the parts', () => {
  const input = `
Json1: Đoạn 1
Json2: Đoạn 2
  `;
  const res = parseContentParts(input);
  assert.equal(res.success, false);
  assert.match(res.error, /Chỉ tìm thấy 2\/3/);
});

test('parseContentParts - fails when any part is empty', () => {
  const input = `
Json1: Đoạn 1
Json2:
Json3: Đoạn 3
  `;
  const res = parseContentParts(input);
  assert.equal(res.success, false);
  assert.match(res.error, /bị rỗng/);
});

test('extractJsonObjects - extracts 3 Vietnamese JSON objects', () => {
  const input = `
Dưới đây là 3 prompt chuyển động cho 3 cảnh:
\`\`\`json
{
  "thời_lượng": "8s",
  "mục_đích": "Nhân vật tươi cười cầm áo khoác giới thiệu",
  "chuyển_động": "Camera tiến gần từ từ"
}
\`\`\`
\`\`\`json
{
  "thời_lượng": "8s",
  "mục_đích": "Nhân vật kéo khóa áo chứng minh độ bền",
  "chuyển_động": "Góc quay cận cảnh khóa kéo"
}
\`\`\`
\`\`\`json
{
  "thời_lượng": "8s",
  "mục_đích": "Nhân vật chỉ tay về phía giỏ hàng kêu gọi mua",
  "chuyển_động": "Zoom out nhẹ nhàng"
}
\`\`\`
  `;
  const objs = extractJsonObjects(input);
  assert.equal(objs.length, 3);
  assert.equal(objs[0]['thời_lượng'], '8s');
  assert.equal(objs[1]['thời_lượng'], '8s');
  assert.equal(objs[2]['thời_lượng'], '8s');
});

test('extractJsonObjects - handles braces inside strings, trailing commas and smart quotes', () => {
  const input = `
{
  "thoi_luong": "8 giây",
  "muc_dich": “Nhân vật nói {Chào mọi người!} rồi cười”,
  "camera": "Góc quay cận {full-frame}",
}
{
  "thoi_luong": "8 giây",
  "muc_dich": "Cận cảnh logo và giá sốc {199k}",
}
{
  "thoi_luong": "8 giây",
  "muc_dich": "CTA giỏ hàng {mua ngay}",
}
  `;
  const objs = extractJsonObjects(input);
  assert.equal(objs.length, 3);
  assert.match(objs[0]['muc_dich'], /Chào mọi người!/);
});

test('validateMotionObjects - validates scenes array', () => {
  const valid = [
    { thời_lượng: '8s', mục_đích: 'Cảnh 1' },
    { thời_lượng: '8s', mục_đích: 'Cảnh 2' },
    { thời_lượng: '8s', mục_đích: 'Cảnh 3' }
  ];
  const validation = validateMotionObjects(valid);
  assert.equal(validation.success, true);
  assert.equal(validation.count, 3);
  assert.equal(validation.scenes[0].index, 1);
  assert.equal(validation.scenes[1].index, 2);
  assert.equal(validation.scenes[2].index, 3);

  const invalid = [{ thời_lượng: '8s' }];
  const invalidRes = validateMotionObjects(invalid);
  assert.equal(invalidRes.success, false);
});

test('parseContentParts - parses plain paragraphs exactly as ChatGPT returns them (no code block)', () => {
  const input = [
    'Json1: Cái này là cho các bác này! Gối cổ xe ô tô sang trọng, tựa đầu da Nappa.',
    '',
    'Json2: Mà ngày hôm nay, trợ giá trên kênh của em cực kỳ đậm sâu luôn!',
    '',
    'Json3: Cho nên là các bác bấm tay ngay vào cái giỏ hàng bên góc trái video giúp em này.'
  ].join('\n');
  const result = parseContentParts(input);
  assert.equal(result.success, true);
  assert.match(result.parts.json1, /^Cái này là cho các bác này/);
  assert.match(result.parts.json3, /giỏ hàng bên góc trái video/);
});

test('parseContentParts - rejects the retry template echoed back as placeholders', () => {
  const input = [
    'Json1: <lời thoại hook + giới thiệu sản phẩm>',
    'Json2: <lời thoại về giá/ưu đãi>',
    'Json3: <lời thoại CTA>'
  ].join('\n');
  const result = parseContentParts(input);
  assert.equal(result.success, false);
  assert.match(result.error, /placeholder/);
});
