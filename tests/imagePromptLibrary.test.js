// Danh sách "Prompt tạo ảnh nhân vật": mặc định / xoay vòng / chọn riêng / gán nhiều sản phẩm.
// Video Sale: prompt chọn thay hẳn prompt gửi Flow. Video Review: prompt chọn gửi cho ChatGPT khi viết kịch bản.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { normalizePrompts, ROTATE, BUILTIN } = require('../core/imagePromptLibrary');
const { SaleFeature } = require('../features/sale/saleFeature');
const { ReviewFeature } = require('../features/review/reviewFeature');
const P = require('../features/review/reviewPrompts');

const quiet = { log() {}, warn() {}, error() {}, success() {} };
const pool = { hasCandidate: () => false, describeUnavailable: () => '' };
const LIB = [
  { id: 'showroom', name: 'Showroom nữ', prompt: 'PROMPT SHOWROOM đầy đủ' },
  { id: 'bep', name: 'Nhà bếp', prompt: 'PROMPT NHÀ BẾP đầy đủ' }
];
function make(Cls, cfg, settings = { image_prompts: LIB }) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'st-ip-'));
  fs.mkdirSync(path.join(root, 'config'));
  fs.writeFileSync(path.join(root, 'config', 'image_prompt.txt'), 'PROMPT GỐC\n');
  const f = new Cls({ root, logger: quiet, bridge: { isConnected: () => true }, pool, stitcher: {}, getConfig: () => cfg, getSettings: () => settings });
  f.queue = ['a', 'b', 'c'].map((s, i) => ({ id: `p${i}`, name: s.toUpperCase(), slug: s }));
  return f;
}

test('normalizePrompts: bắt buộc tên + nội dung, id không trùng', () => {
  const out = normalizePrompts([{ name: ' A ', prompt: 'x' }, { id: 'k', name: 'B', prompt: 'y' }, { id: 'k', name: 'C', prompt: 'z' }]);
  assert.strictEqual(out[0].name, 'A');
  assert.ok(out[0].id);
  assert.notStrictEqual(out[1].id, out[2].id);
  assert.throws(() => normalizePrompts([{ name: 'A', prompt: '' }]), /chưa có nội dung/);
  assert.throws(() => normalizePrompts([{ name: '', prompt: 'x' }]), /chưa có tên/);
});

test('chọn prompt: riêng > mặc định; xoay vòng; prompt gốc; gán nhiều sản phẩm', () => {
  const cfg = { default_image_prompt: 'showroom', product_image_prompts: { b: 'bep', c: BUILTIN } };
  const sale = make(SaleFeature, cfg);
  const [a, b, c] = sale.queue;
  assert.strictEqual(sale.imagePromptFor(a).source, 'default');
  assert.strictEqual(sale.imagePromptFor(b).name, 'Nhà bếp');
  assert.strictEqual(sale.imagePromptFor(c), null, 'prompt gốc');
  cfg.default_image_prompt = ROTATE;
  cfg.product_image_prompts = {};
  assert.deepStrictEqual(sale.queue.map(p => sale.imagePromptFor(p).name), ['Showroom nữ', 'Nhà bếp', 'Showroom nữ']);
  cfg.default_image_prompt = 'đã-xoá';
  assert.strictEqual(sale.imagePromptFor(a), null, 'prompt đã xoá → prompt gốc');
  assert.deepStrictEqual(sale.productImagePromptPatch(['p0', 'p2', 'p0'], 'bep').patch, { product_image_prompts: { a: 'bep', c: 'bep' } });
  assert.throws(() => sale.productImagePromptPatch([], 'bep'), /Chưa chọn/);
  assert.throws(() => sale.productImagePromptPatch(['p0'], 'khong-co'), /không tồn tại/);
  assert.throws(() => sale.productImagePromptPatch(['p0', 'xx'], 'bep'), /Không tìm thấy/);
});

test('Video Sale: prompt chọn THAY HẲN prompt gửi Flow, không chọn → prompt gốc', () => {
  const sale = make(SaleFeature, { product_image_prompts: { a: 'bep' } });
  assert.strictEqual(sale.imagePromptText(sale.queue[0]), 'PROMPT NHÀ BẾP đầy đủ');
  assert.strictEqual(sale.imagePromptText(sale.queue[1]), 'PROMPT GỐC');
  const empty = make(SaleFeature, {}, {});
  assert.strictEqual(empty.imagePromptText(empty.queue[0]), 'PROMPT GỐC', 'chưa có prompt nào → prompt gốc');
});

test('Video Review: prompt chọn đưa cho ChatGPT viết kịch bản; ảnh cảnh dùng prompt ChatGPT viết', () => {
  const review = make(ReviewFeature, { default_image_prompt: 'bep', broll_enabled: false });
  const chosen = review.imagePromptFor(review.queue[0]);
  const script = P.buildScriptPrompt({ product: { name: 'A' }, config: {}, masterAgent: null, hookStyle: 'x', priceOpener: 'y', characterPrompt: chosen });
  assert.match(script, /PROMPT ẢNH NHÂN VẬT BẮT BUỘC[\s\S]*PROMPT NHÀ BẾP đầy đủ/);
  const plain = P.buildScriptPrompt({ product: { name: 'A' }, config: {}, masterAgent: null, hookStyle: 'x', priceOpener: 'y', characterPrompt: null });
  assert.doesNotMatch(plain, /PROMPT ẢNH NHÂN VẬT BẮT BUỘC/);
  review.scenePlansFixed = () => [1, 2, 3].map(i => ({ image_prompt: `img ${i}`, video_prompt: `vid ${i}` }));
  const { talking } = review.buildScenes('x');
  assert.ok(talking.every((s, i) => s.imagePrompt.startsWith(`img ${i + 1}`) && !s.imagePrompt.includes('NHÀ BẾP')));
});

test('Video Review: có prompt ảnh riêng → bối cảnh theo prompt đó, không ép showroom / cấm kho', () => {
  const review = make(ReviewFeature, { default_image_prompt: 'bep', product_image_prompts: { c: BUILTIN }, broll_enabled: false });
  review.scenePlansFixed = () => [1, 2, 3].map(i => ({ image_prompt: `warehouse ${i}`, video_prompt: `warehouse ${i}` }));
  const [a, , c] = review.queue;
  for (const s of review.buildScenes('x', { product: a }).talking) {
    for (const p of [s.imagePrompt, s.videoPrompt]) {
      assert.doesNotMatch(p, /showroom|no warehouse|cardboard/i);
      assert.match(p, /FRAMING: medium-wide shot[\s\S]*place described above[\s\S]*NO close-up/);
    }
  }
  for (const s of review.buildScenes('x', { product: c }).talking) {
    assert.match(s.imagePrompt, /upscale retail showroom/, 'prompt gốc: giữ showroom như cũ');
    assert.match(s.videoPrompt, /upscale retail showroom/);
  }
});
