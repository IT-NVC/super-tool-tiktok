const test = require('node:test');
const assert = require('node:assert/strict');
const { numberToVietnamese, spellNumbersVi } = require('../features/sale/viNumber');
const { SaleMuseScene } = require('../features/sale/museScene');

test('numberToVietnamese - Vietnamese reading rules', () => {
  assert.equal(numberToVietnamese(0), 'không');
  assert.equal(numberToVietnamese(70), 'bảy mươi');
  assert.equal(numberToVietnamese(100), 'một trăm');
  assert.equal(numberToVietnamese(15), 'mười lăm');
  assert.equal(numberToVietnamese(21), 'hai mươi mốt');
  assert.equal(numberToVietnamese(24), 'hai mươi tư');
  assert.equal(numberToVietnamese(105), 'một trăm lẻ năm');
  assert.equal(numberToVietnamese(150000), 'một trăm năm mươi nghìn');
  assert.equal(numberToVietnamese(1005), 'một nghìn không trăm lẻ năm');
  assert.equal(numberToVietnamese(1200000), 'một triệu hai trăm nghìn');
});

test('spellNumbersVi - prices the way sellers write them', () => {
  assert.equal(spellNumbersVi('chưa tới 100 ka đâu'), 'chưa tới một trăm ka đâu');
  assert.equal(spellNumbersVi('chưa tới 100k ấy'), 'chưa tới một trăm ka ấy');
  assert.equal(spellNumbersVi('70k, 70 nghìn'), 'bảy mươi ka, bảy mươi nghìn');
  assert.equal(spellNumbersVi('1 triệu 200 ka'), 'một triệu hai trăm ka');
  assert.equal(spellNumbersVi('150.000đ giảm 50%'), 'một trăm năm mươi nghìn đồng giảm năm mươi phần trăm');
  assert.equal(spellNumbersVi('loại 3kg và 10kg'), 'loại ba ký và mười ký');
});

test('spellNumbersVi - leaves model codes, ratios and phone numbers alone', () => {
  assert.equal(spellNumbersVi('Mini X55, khổ A8, tỉ lệ 9:16, 1080p, 5G'), 'Mini X55, khổ A8, tỉ lệ 9:16, 1080p, 5G');
  assert.equal(spellNumbersVi('gọi 0987654321'), 'gọi 0987654321');
});

test('buildMuseScene - numbers spelled in the dialogue and its copies, not in English directions', () => {
  const qm = new SaleMuseScene({});
  const dialogue = 'Không phải 200 ka, chưa tới 100k đâu!';
  const scene = qm.buildMuseScene(2, JSON.stringify({
    loi_thoai: dialogue,
    khung_hinh: '9:16',
    flow_prompt_text: `Vertical 9:16 4K video. Say exactly: "${dialogue}"`,
    quy_tac_bat_buoc: ['Giữ đúng các mốc 200 ka và 100k.']
  }));
  assert.equal(scene.dialogue, 'Không phải hai trăm ka, chưa tới một trăm ka đâu!');
  assert.ok(scene.promptText.includes('Vertical 9:16 4K video'));
  // the dialogue copy in the prompt is replaced by a pointer to the dialogue given at the top
  assert.ok(!scene.promptText.includes('Không phải'));
  assert.ok(scene.promptText.includes('LỜI THOẠI BẮT BUỘC given at the top'));
  assert.ok(scene.promptText.includes('Giữ đúng các mốc hai trăm ka và một trăm ka.'));
  assert.ok(!/\b(200|100)\b/.test(scene.promptText));
});
