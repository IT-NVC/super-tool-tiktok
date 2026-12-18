const test = require('node:test');
const assert = require('node:assert');
const { parseResetAt } = require('../muse/accountPool');
const { classifyReply, MuseError } = require('../muse/museErrors');

const NOW = new Date(2026, 11, 18, 10, 0).getTime(); // 18/12/2026

test('parseResetAt: tiếng Việt "24 tháng 12"', () => {
  const t = new Date(parseResetAt('Giới hạn hàng tuần sẽ đặt lại vào 24 tháng 12', NOW));
  assert.strictEqual(t.getFullYear(), 2026);
  assert.strictEqual(t.getMonth(), 11);
  assert.strictEqual(t.getDate(), 24);
});

test('parseResetAt: ngày đã qua → sang năm sau', () => {
  const t = new Date(parseResetAt('đặt lại vào 2 tháng 1', NOW));
  assert.strictEqual(t.getFullYear(), 2027);
  assert.strictEqual(t.getMonth(), 0);
});

test('parseResetAt: tiếng Anh', () => {
  const t = new Date(parseResetAt('Weekly limit resets on Dec 21', NOW));
  assert.strictEqual(t.getMonth(), 11);
  assert.strictEqual(t.getDate(), 21);
});

test('parseResetAt: không có ngày → null', () => {
  assert.strictEqual(parseResetAt('', NOW), null);
  assert.strictEqual(parseResetAt('Gói miễn phí', NOW), null);
});

test('classifyReply: hết hạn mức', () => {
  assert.strictEqual(classifyReply("You've reached your weekly limit. Please try again later."), 'limit');
});

test('classifyReply: không hỗ trợ quốc gia', () => {
  assert.strictEqual(classifyReply('Tính năng này không được hỗ trợ ở quốc gia của bạn.'), 'region');
  assert.strictEqual(classifyReply('Video generation is not available in your country.'), 'region');
});

test('classifyReply: từ chối tạo', () => {
  assert.strictEqual(classifyReply('Xin lỗi, tôi không thể tạo video này vì vi phạm chính sách.'), 'refused');
});

test('classifyReply: câu bình thường → null', () => {
  assert.strictEqual(classifyReply('Đây là video của bạn, chúc bạn bán hàng đắt!'), null);
});

test('MuseError mang loại lỗi', () => {
  const e = new MuseError('limit', 'hết lượt');
  assert.strictEqual(e.museKind, 'limit');
  assert.ok(e instanceof Error);
});
