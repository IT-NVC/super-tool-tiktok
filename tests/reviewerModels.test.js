// "Model nhân vật" của Video Review: thư viện ảnh người mẫu, chọn riêng / mặc định / xoay vòng / ảnh trong thư mục sản phẩm,
// gán nhiều sản phẩm, chuyển cài đặt cũ "1 người review cho mọi sản phẩm", ảnh gửi kèm ChatGPT / Flow.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const RM = require('../features/review/reviewerModels');
const { ReviewFeature } = require('../features/review/reviewFeature');

const quiet = { log() {}, warn() {}, error() {}, success() {} };
const pool = { hasCandidate: () => false, describeUnavailable: () => '' };

function setup(cfg) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'st-rv-'));
  fs.mkdirSync(path.join(root, 'uploads', 'reviewers'), { recursive: true });
  fs.mkdirSync(path.join(root, 'input', 'b'), { recursive: true });
  for (const [f, body] of [['uploads/reviewers/rv_an.png', 'AN'], ['uploads/reviewers/rv_binh.jpg', 'BINH'], ['input/b/nguoimau.png', 'FOLDER'], ['input/b/sp.png', 'SP']]) {
    fs.writeFileSync(path.join(root, f), body);
  }
  const config = {
    reviewer_models: [
      { id: 'an', name: 'An', path: 'uploads/reviewers/rv_an.png' },
      { id: 'binh', name: 'Bình', path: 'uploads/reviewers/rv_binh.jpg' }
    ],
    ...cfg
  };
  const warns = [];
  const logger = { ...quiet, warn: m => warns.push(m) };
  const f = new ReviewFeature({ root, logger, bridge: { isConnected: () => true }, pool, stitcher: {}, getConfig: () => config, getSettings: () => ({}) });
  f.warn = m => warns.push(m);
  f.queue = ['a', 'b', 'c'].map((s, i) => ({
    id: `p${i}`, name: s.toUpperCase(), slug: s,
    imagePath: s === 'b' ? path.join(root, 'input/b/sp.png') : null,
    reviewerPath: s === 'b' ? path.join(root, 'input/b/nguoimau.png') : null
  }));
  return { f, root, config, warns };
}

test('chọn model: riêng > mặc định > ảnh trong thư mục sản phẩm; FOLDER bỏ qua mặc định', () => {
  const { f, config } = setup({ default_reviewer_model: 'an', product_reviewer_models: { a: 'binh', b: RM.FOLDER } });
  const [a, b, c] = f.queue;
  assert.deepStrictEqual([f.reviewerFor(a).name, f.reviewerFor(a).source], ['Bình', 'product']);
  assert.deepStrictEqual([path.basename(f.reviewerFor(b).path), f.reviewerFor(b).source], ['nguoimau.png', 'folder']);
  assert.deepStrictEqual([f.reviewerFor(c).name, f.reviewerFor(c).source], ['An', 'default']);
  assert.ok(path.isAbsolute(f.reviewerFor(c).path));

  config.product_reviewer_models = { a: 'da-xoa' };
  assert.strictEqual(f.reviewerFor(a).name, 'An', 'model riêng đã xoá → theo mặc định');
  config.default_reviewer_model = '';
  assert.strictEqual(f.reviewerFor(a), null, 'không có model, không có ảnh trong thư mục → không gửi ảnh');
  assert.strictEqual(f.reviewerFor(b).source, 'folder', 'mặc định "như cũ" → ảnh trong thư mục sản phẩm');
  config.default_reviewer_model = 'da-xoa';
  assert.strictEqual(f.reviewerFor(b).source, 'folder');

  config.default_reviewer_model = RM.ROTATE;
  config.product_reviewer_models = {};
  assert.deepStrictEqual(f.queue.map(p => f.reviewerFor(p).name), ['An', 'Bình', 'An']);
  config.product_reviewer_models = { b: RM.FOLDER };
  assert.strictEqual(f.reviewerFor(f.queue[1]).source, 'folder', 'chọn FOLDER cũng bỏ qua xoay vòng');
  assert.deepStrictEqual(f.publicReviewer(f.queue[0]), { choice: '', id: 'an', name: 'An', source: 'rotate' });
});

test('gán model cho nhiều sản phẩm: kiểm tra sản phẩm và model', () => {
  const { f } = setup({});
  assert.deepStrictEqual(f.productReviewerPatch(['p0', 'p2', 'p0'], 'binh').patch, { product_reviewer_models: { a: 'binh', c: 'binh' } });
  assert.deepStrictEqual(f.productReviewerPatch('p1', RM.FOLDER).patch, { product_reviewer_models: { b: RM.FOLDER } });
  assert.deepStrictEqual(f.productReviewerPatch(['p1'], '').patch, { product_reviewer_models: { b: '' } });
  assert.throws(() => f.productReviewerPatch([], 'an'), /Chưa chọn/);
  assert.throws(() => f.productReviewerPatch(['p0'], 'khong-co'), /không tồn tại/);
  assert.throws(() => f.productReviewerPatch(['p0', 'xx'], 'an'), /Không tìm thấy/);
});

test('ảnh gửi kèm ChatGPT / Flow: ảnh sản phẩm + ảnh model đã chọn; không đổi reviewerPath của sản phẩm', () => {
  const { f, config, warns } = setup({ product_reviewer_models: { b: 'binh' } });
  const b = f.queue[1];
  const files = f.referenceFiles(b);
  assert.deepStrictEqual(files.map(x => [x.kind, Buffer.from(x.base64, 'base64').toString(), x.mimeType]),
    [['product', 'SP', 'image/png'], ['reviewer', 'BINH', 'image/jpeg']]);
  assert.strictEqual(path.basename(b.reviewerPath), 'nguoimau.png');
  config.product_reviewer_models = {};
  assert.strictEqual(Buffer.from(f.referenceFiles(b)[1].base64, 'base64').toString(), 'FOLDER');
  config.product_reviewer_models = { b: 'an' };
  fs.unlinkSync(path.resolve(f.root, 'uploads/reviewers/rv_an.png'));
  assert.deepStrictEqual(f.referenceFiles(b).map(x => x.kind), ['product'], 'ảnh model mất → không gửi ảnh người mẫu');
  assert.match(warns.join('\n'), /không thấy ảnh model nhân vật "An"/);
});

test('B1 kịch bản: báo ChatGPT có ảnh người mẫu khi gửi kèm ảnh model', async () => {
  const { f } = setup({ default_reviewer_model: 'an', broll_enabled: false });
  const seen = [];
  f.extJob = async (type, payload) => { seen.push(payload); throw new Error('dừng ở đây'); };
  f.log = () => {};
  const a = f.queue[0];
  await assert.rejects(f.step1Script(a, 1, f.referenceFiles(a)), /dừng ở đây/);
  assert.match(seen[0].promptText, /ẢNH REVIEWER THAM CHIẾU/);
  assert.deepStrictEqual(seen[0].files.map(x => x.kind), ['reviewer']);
  await assert.rejects(f.step1Script(a, 1, []), /dừng ở đây/);
  assert.doesNotMatch(seen[1].promptText, /ẢNH REVIEWER THAM CHIẾU/);
});

test('chuyển cài đặt cũ "1 người review cho mọi sản phẩm" thành model mặc định (1 lần)', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'st-rvm-'));
  fs.mkdirSync(path.join(root, 'uploads'));
  fs.writeFileSync(path.join(root, 'uploads', 'global_reviewer_1.png'), 'X');

  const on = { use_global_reviewer: true, global_reviewer_path: 'uploads/global_reviewer_1.png', reviewer_models: [], default_reviewer_model: '' };
  const p1 = RM.migrateLegacyReviewer(on, root);
  assert.strictEqual(p1.reviewer_models.length, 1);
  assert.deepStrictEqual([p1.reviewer_models[0].name, p1.reviewer_models[0].path], ['Người review chung', 'uploads/global_reviewer_1.png']);
  assert.strictEqual(p1.default_reviewer_model, p1.reviewer_models[0].id);
  assert.deepStrictEqual([p1.use_global_reviewer, p1.global_reviewer_path], [false, '']);
  assert.strictEqual(RM.migrateLegacyReviewer({ ...on, ...p1 }, root), null, 'đã chuyển → không chuyển lại');

  const off = { use_global_reviewer: false, global_reviewer_path: 'uploads/global_reviewer_1.png' };
  const p2 = RM.migrateLegacyReviewer(off, root);
  assert.strictEqual(p2.reviewer_models.length, 1, 'ảnh cũ vẫn vào thư viện');
  assert.strictEqual(p2.default_reviewer_model, undefined, 'không bật "mọi sản phẩm" → không đặt mặc định');

  const same = { ...on, reviewer_models: [{ id: 'k', name: 'Cũ', path: 'uploads/global_reviewer_1.png' }] };
  const p3 = RM.migrateLegacyReviewer(same, root);
  assert.strictEqual(p3.reviewer_models, undefined, 'ảnh đã có trong thư viện → không thêm trùng');
  assert.strictEqual(p3.default_reviewer_model, 'k');

  const missing = RM.migrateLegacyReviewer({ use_global_reviewer: true, global_reviewer_path: 'uploads/khong_co.png' }, root);
  assert.deepStrictEqual(missing, { use_global_reviewer: false, global_reviewer_path: '' }, 'ảnh cũ không còn → chỉ xoá khoá cũ');
  assert.strictEqual(RM.migrateLegacyReviewer({ reviewer_models: [] }, root), null);
  assert.strictEqual(RM.migrateLegacyReviewer(undefined, root), null);
});

test('ảnh tải lên: chỉ PNG / JPG / WEBP; tên model theo tên file', () => {
  assert.strictEqual(RM.imageExt('Mẫu 1.PNG', 'image/png'), '.png');
  assert.strictEqual(RM.imageExt('a.jpeg', ''), '.jpg');
  assert.strictEqual(RM.imageExt('blob', 'image/webp'), '.webp');
  assert.strictEqual(RM.imageExt('a.gif', 'image/gif'), null);
  assert.strictEqual(RM.imageExt('a.txt', 'text/plain'), null);
  assert.strictEqual(RM.nameFromFile('Chị_Lan_tóc_dài.jpg'), 'Chị Lan tóc dài');
  assert.strictEqual(RM.nameFromFile(''), 'Model');
  const ids = Array.from({ length: 50 }, () => RM.newModelId());
  assert.strictEqual(new Set(ids).size, 50);
});

test('Ảnh nhân vật: Flow được chỉ rõ ảnh nào là người mẫu; trang phục linh hoạt theo sản phẩm, không ép đồng phục', async () => {
  const P = require('../features/review/reviewPrompts');
  const { ReviewFeature } = require('../features/review/reviewFeature');
  const osx = require('os'), fsx = require('fs'), px = require('path');
  const root = fsx.mkdtempSync(px.join(osx.tmpdir(), 'st-ref-'));
  const quiet = { log() {}, warn() {}, error() {}, success() {} };
  const run = async files => {
    const f = new ReviewFeature({ root, logger: quiet, bridge: { isConnected: () => true, on() {}, removeListener() {} }, pool: {}, stitcher: {}, getConfig: () => ({}), getSettings: () => ({}) });
    let sent = null;
    f.sharedBaseImage = () => true;
    f.buildScenes = () => ({ talking: [{ index: 1, imagePrompt: 'IMG' }], brolls: [{ index: 4, kind: 'broll', imagePrompt: 'BROLL' }] });
    f.extJob = async (type, payload) => { sent = payload; throw new Error('dừng ở đây'); };
    await assert.rejects(f.step2Images({ name: 'A', slug: 'a' }, 1, files));
    return sent.scenes.map(s => s.imagePrompt);
  };
  const product = { kind: 'product', name: 'p.png', base64: '', mimeType: 'image/png' };
  const [talk, broll] = await run([product, { ...product, kind: 'reviewer' }]);
  assert.ok(talk.startsWith('REFERENCE PHOTOS: ugc_ref_reviewer') && talk.endsWith(' IMG'));
  assert.strictEqual(broll, 'BROLL', 'B-roll không có người mẫu');
  assert.deepStrictEqual(await run([product]), ['IMG', 'BROLL'], 'không có ảnh người mẫu: giữ nguyên prompt');
  assert.doesNotMatch(P.SAFE_PERSON_INSTRUCTION, /polo|trousers/i);
  const script = P.buildScriptPrompt({ product: { name: 'A' }, config: {}, masterAgent: null, hookStyle: 'x', priceOpener: 'y', reviewerAttached: true, characterPrompt: null });
  assert.match(script, /5c\. TRANG PHỤC LINH HOẠT/);
  assert.match(script, /KIỂU TÓC[^\n]*PHẢI đúng như người trong ảnh/);
});
