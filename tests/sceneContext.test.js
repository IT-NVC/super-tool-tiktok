// Bối cảnh: thư viện, mặc định / xoay vòng / chọn riêng từng sản phẩm, ghép vào prompt ảnh của 2 tính năng.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { normalizeContexts, ROTATE, NONE } = require('../core/sceneContext');
const { SaleFeature } = require('../features/sale/saleFeature');
const { ReviewFeature } = require('../features/review/reviewFeature');
const P = require('../features/review/reviewPrompts');

const quiet = { log() {}, warn() {}, error() {}, success() {} };
const pool = { hasCandidate: () => false, describeUnavailable: () => '' };
const LIB = [
  { id: 'showroom', name: 'Showroom', prompt: 'showroom sáng' },
  { id: 'bep', name: 'Nhà bếp', prompt: 'căn bếp gỗ' }
];
function make(Cls, cfg, settings = { scene_contexts: LIB }) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'st-ctx-'));
  fs.mkdirSync(path.join(root, 'config'));
  fs.writeFileSync(path.join(root, 'config', 'image_prompt.txt'), 'PROMPT GỐC');
  const f = new Cls({ root, logger: quiet, bridge: { isConnected: () => true }, pool, stitcher: {}, getConfig: () => cfg, getSettings: () => settings });
  f.queue = ['a', 'b', 'c'].map((s, i) => ({ id: `p${i}`, name: s.toUpperCase(), slug: s }));
  return f;
}

test('normalizeContexts: bắt buộc tên + mô tả, id không trùng', () => {
  const out = normalizeContexts([{ name: ' A ', prompt: 'x' }, { id: 'k', name: 'B', prompt: 'y' }, { id: 'k', name: 'C', prompt: 'z' }]);
  assert.strictEqual(out[0].name, 'A');
  assert.ok(out[0].id);
  assert.notStrictEqual(out[1].id, out[2].id);
  assert.throws(() => normalizeContexts([{ name: 'A', prompt: '' }]), /chưa có mô tả/);
  assert.throws(() => normalizeContexts([{ name: '', prompt: 'x' }]), /chưa có tên/);
});

test('chọn bối cảnh: riêng > mặc định; xoay vòng; không dùng', () => {
  const cfg = { default_context: 'showroom', product_contexts: { b: 'bep', c: NONE } };
  const sale = make(SaleFeature, cfg);
  const [a, b, c] = sale.queue;
  assert.strictEqual(sale.contextFor(a).name, 'Showroom');
  assert.strictEqual(sale.contextFor(a).source, 'default');
  assert.strictEqual(sale.contextFor(b).name, 'Nhà bếp');
  assert.strictEqual(sale.contextFor(c), null);
  cfg.default_context = ROTATE;
  cfg.product_contexts = {};
  assert.deepStrictEqual(sale.queue.map(p => sale.contextFor(p).name), ['Showroom', 'Nhà bếp', 'Showroom']);
  cfg.default_context = 'đã-xoá';
  assert.strictEqual(sale.contextFor(a), null, 'bối cảnh đã xoá → không dùng');
  assert.throws(() => sale.productContextPatch('p0', 'khong-co'), /không tồn tại/);
  assert.deepStrictEqual(sale.productContextPatch('p0', 'bep').patch, { product_contexts: { a: 'bep' } });
  assert.deepStrictEqual(sale.productContextPatch(['p0', 'p2', 'p0'], 'showroom').patch, { product_contexts: { a: 'showroom', c: 'showroom' } });
  assert.throws(() => sale.productContextPatch([], 'bep'), /Chưa chọn/);
  assert.throws(() => sale.productContextPatch(['p0', 'xx'], 'bep'), /Không tìm thấy/);
});

test('Video Sale: bối cảnh ghép vào prompt ảnh nhân vật', () => {
  const sale = make(SaleFeature, { product_contexts: { a: 'bep' } });
  const text = sale.imagePromptText(sale.queue[0]);
  assert.match(text, /^PROMPT GỐC\n\nBỐI CẢNH BẮT BUỘC.*căn bếp gỗ$/s);
  assert.strictEqual(sale.imagePromptText(sale.queue[1]), 'PROMPT GỐC');
});

test('Video Review: bối cảnh vào ảnh cảnh thoại + kịch bản ChatGPT, không vào B-roll', () => {
  const review = make(ReviewFeature, { default_context: 'bep', broll_enabled: false });
  review.scenePlansFixed = () => [1, 2, 3].map(i => ({ image_prompt: `img ${i}`, video_prompt: `vid ${i}` }));
  const { talking } = review.buildScenes('x', review.queue[0]);
  assert.ok(talking.every(s => s.imagePrompt.includes('căn bếp gỗ')));
  assert.ok(talking.every(s => !s.videoPrompt.includes('căn bếp gỗ')));
  const script = P.buildScriptPrompt({ product: { name: 'A' }, config: {}, masterAgent: null, hookStyle: 'x', priceOpener: 'y', sceneContext: review.contextFor(review.queue[0]) });
  assert.match(script, /BỐI CẢNH BẮT BUỘC của 3 cảnh thoại.*căn bếp gỗ/);
});
