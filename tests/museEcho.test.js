const test = require('node:test');
const assert = require('node:assert');
const { stripEcho } = require('../muse/muse');
const { classifyReply } = require('../muse/museErrors');

const prompt = 'x'.repeat(5000) + ' ĐỌC ĐỦ TOÀN BỘ lời thoại, nếu thiếu thời gian thì nói nhanh hơn chứ không bỏ chữ.';

test('stripEcho: chỉ còn đoạn cuối prompt (bị cắt 4000 ký tự) vẫn bỏ được, giữ chữ Muse trả lời', () => {
  const reply = 'Region notice: Muse is not available in your country.';
  const seen = (prompt + ' ' + reply).slice(-4000);
  assert.strictEqual(stripEcho(seen, prompt).trim(), reply);
  assert.strictEqual(classifyReply(stripEcho(seen, prompt)), 'region');
});

test('stripEcho: prompt lặp lại nguyên vẹn hoặc không có prompt', () => {
  assert.strictEqual(stripEcho(prompt + ' OK', prompt).trim(), 'OK');
  assert.strictEqual(stripEcho('Đang tạo video', prompt), 'Đang tạo video');
  assert.strictEqual(classifyReply(stripEcho(prompt.slice(-4000), prompt)), null);
});
