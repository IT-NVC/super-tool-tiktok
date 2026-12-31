// MTP Video API: client (đọc response, lỗi HTTP, giới hạn luồng), tạo video cảnh (gửi cùng lúc, gửi lại khi lỗi / 429,
// tải ảnh 1 lần, lưu file), lựa chọn "MTP Video API" của Video Sale + Video Review.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { MtpClient, MtpError } = require('../mtp/mtpClient');
const { runMtpScenes, apiPrompt, snapSeconds, MTP_MODEL_IDS } = require('../mtp/mtpVideo');
const { fitText, mtpReviewPrompt, mtpSalePrompt } = require('../mtp/mtpPrompt');
const { SaleFeature } = require('../features/sale/saleFeature');
const { ReviewFeature } = require('../features/review/reviewFeature');

const MP4 = Buffer.alloc(5000, 7);
const json = (status, body) => ({ ok: status < 400, status, text: async () => JSON.stringify(body), arrayBuffer: async () => new ArrayBuffer(0) });
const fast = () => new Promise(r => setImmediate(r));

// API giả: ghi lại mọi lệnh, kịch bản riêng cho từng prompt
function fakeApi({ script = {}, maxSeen, maxPrompt } = {}) {
  const calls = [];
  const jobs = new Map();
  let n = 0;
  let running = 0;
  const state = { peak: 0 };
  const fetchImpl = async (url, opts = {}) => {
    const u = new URL(url);
    const p = u.pathname.replace(/^\/v1/, '');
    calls.push({ method: opts.method || 'GET', path: p, headers: opts.headers || {}, body: opts.body });
    if (p === '/uploads') return json(200, { ok: true, url: `mtp_file_${calls.filter(c => c.path === '/uploads').length}` });
    if (p === '/generations' && opts.method === 'POST') {
      const body = JSON.parse(opts.body);
      if (maxPrompt && body.prompt.length > maxPrompt) {
        return json(400, { ok: false, error: 'Mô tả quá dài sau khi gắn thẻ tệp tham chiếu (tối đa 8.000 ký tự), vui lòng rút gọn (Đã hoàn 100% Credits)' });
      }
      const plan = script[body.prompt] || [];
      const next = plan.shift();
      if (next === 429) return json(429, { ok: false, error: 'rate limited' });
      if (next === 402) return json(402, { ok: false, error: 'Số dư không đủ' });
      if (next === 'maint') return json(402, { ok: false, error: 'Hệ thống tạo AI đang tạm bảo trì hoặc quá tải trong giây lát. Hệ thống đã hoàn 100% Credits, vui lòng thử lại sau.' });
      const id = `gen_${++n}`;
      running++;
      state.peak = Math.max(state.peak, running);
      jobs.set(id, { polls: 0, fail: next === 'fail', body });
      return json(200, { ok: true, id, poll_url: `/v1/generations/${id}`, balance_credits: 100 });
    }
    const g = p.match(/^\/generations\/(gen_\d+)$/);
    if (g) {
      const j = jobs.get(g[1]);
      j.polls++;
      if (j.polls < 2) return json(200, { ok: true, id: g[1], status: 'running', progress: 50 });
      if (!j.done) { j.done = true; running--; }
      return j.fail
        ? json(200, { ok: true, id: g[1], status: 'failed', error: 'AI server busy', refunded: true })
        : json(200, { ok: true, id: g[1], status: 'completed', progress: 100, download_url: `https://cdn.example/${g[1]}.mp4?sig=1` });
    }
    if (u.host === 'cdn.example') return { ok: true, status: 200, arrayBuffer: async () => MP4.buffer.slice(MP4.byteOffset, MP4.byteOffset + MP4.length) };
    return json(404, { ok: false, error: 'not found' });
  };
  return { calls, fetchImpl, state };
}

function setup(apiOpts, settings = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'st-mtp-'));
  for (const f of ['base.png', 'sp.jpg', 'b4.png']) fs.writeFileSync(path.join(dir, f), 'IMG');
  const api = fakeApi(apiOpts);
  const client = new MtpClient({ getSettings: () => ({ mtp_api_key: 'mtp_live_test', ...settings }), fetchImpl: api.fetchImpl, sleepImpl: fast });
  const runner = { isCurrent: () => true, isPaused: false, stopping: null };
  const scenes = [1, 2, 4].map(i => ({
    index: i, name: `Cảnh ${i}`, prompt: `P${i}`, target: path.join(dir, `scene_0${i}.mp4`),
    firstFrame: path.join(dir, i === 4 ? 'b4.png' : 'base.png'), refs: [path.join(dir, 'sp.jpg')]
  }));
  return { dir, api, client, runner, scenes };
}

test('tạo video: các cảnh gửi cùng lúc, ảnh tải lên 1 lần, gửi lại khi tác vụ lỗi / 429, lưu đúng file', async () => {
  const { api, client, runner, scenes } = setup({ script: { P1: ['fail'], P2: [429] } });
  const logs = [];
  const saved = [];
  await runMtpScenes({ client, runner, runId: 1, label: 'SP', scenes, pollMs: 0, log: m => logs.push(m),
    request: { model: 'muse-2', duration: 10, aspect_ratio: '9:16' }, onSaved: s => saved.push(s.index) });
  assert.deepStrictEqual(saved.sort(), [1, 2, 4]);
  for (const s of scenes) assert.strictEqual(fs.readFileSync(s.target).length, MP4.length);
  assert.strictEqual(api.calls.filter(c => c.path === '/uploads').length, 3, 'base, sp, b4: mỗi ảnh 1 lần');
  const creates = api.calls.filter(c => c.path === '/generations' && c.method === 'POST');
  const ok = creates.map(c => JSON.parse(c.body));
  assert.strictEqual(ok.filter(b => b.prompt === 'P1').length, 2, 'P1 lỗi lần đầu → gửi lại');
  assert.strictEqual(ok.filter(b => b.prompt === 'P2').length, 2, 'P2 bị 429 → gửi lại');
  const b = ok.find(x => x.prompt === 'P4');
  assert.deepStrictEqual([b.model, b.duration, b.aspect_ratio, b.ref_type], ['muse-2', 10, '9:16', 'product']);
  assert.match(b.image_url, /^mtp_file_/);
  assert.strictEqual(b.reference_images.length, 1);
  assert.strictEqual(creates[0].headers.Authorization, 'Bearer mtp_live_test');
  const cdn = api.calls.filter(c => c.path.endsWith('.mp4'));
  assert.ok(cdn.every(c => !c.headers.Authorization), 'link tải ở máy chủ khác → không gửi key');
  assert.match(logs.join('\n'), /gửi lại Cảnh 1 \(lần 2\/3\)/);
  assert.match(logs.join('\n'), /chạm giới hạn/);
});

test('muse-2-pro / muse-2-sv5 gửi ảnh sản phẩm nhưng không gửi ref_type; veo-3-lite chỉ gửi khung đầu', async () => {
  for (const [model, withRef] of [['muse-2-pro', true], ['muse-2-sv5', true], ['veo-3-lite', false]]) {
    assert.ok(MTP_MODEL_IDS.includes(model), model);
    assert.strictEqual(snapSeconds(model, 10), 10);
    const { api, client, runner, scenes } = setup({});
    await runMtpScenes({ client, runner, runId: 1, label: 'SP', scenes, pollMs: 0, request: { model, duration: 10, aspect_ratio: '9:16' } });
    const bodies = api.calls.filter(c => c.path === '/generations' && c.method === 'POST').map(c => JSON.parse(c.body));
    assert.strictEqual(bodies.length, 3);
    assert.ok(bodies.every(b => b.model === model && b.image_url && !b.ref_type && !!b.reference_images === withRef), model);
  }
});

test('model không nhận ảnh tham chiếu (veo-3.1): chỉ gửi khung đầu; giới hạn số video render cùng lúc', async () => {
  const { api, client, runner, scenes } = setup({}, { mtp_max_parallel: 1 });
  await runMtpScenes({ client, runner, runId: 1, label: 'SP', scenes, pollMs: 0, request: { model: 'veo-3.1', duration: 8, aspect_ratio: '9:16' } });
  const bodies = api.calls.filter(c => c.path === '/generations' && c.method === 'POST').map(c => JSON.parse(c.body));
  assert.ok(bodies.every(b => !b.reference_images && !b.ref_type && b.image_url));
  assert.strictEqual(api.state.peak, 1, 'mtp_max_parallel = 1 → mỗi lúc 1 video');
  assert.strictEqual(client.running, 0, 'trả hết chỗ sau khi xong');
});

test('hết Credits → lỗi ngay (không gửi lại); dừng → StopError; cảnh đã lưu được giữ', async () => {
  const a = setup({ script: { P2: [402] } });
  await assert.rejects(runMtpScenes({ client: a.client, runner: a.runner, runId: 1, label: 'SP', scenes: a.scenes, pollMs: 0, request: { model: 'muse-2', duration: 10 } }),
    e => e instanceof MtpError && e.mtpKind === 'balance');
  assert.ok(fs.existsSync(a.scenes[0].target) && fs.existsSync(a.scenes[2].target), 'cảnh khác vẫn render xong và được lưu');
  assert.strictEqual(a.client.running, 0);

  const b = setup({});
  let alive = true;
  b.runner.isCurrent = () => alive;
  const p = runMtpScenes({ client: b.client, runner: b.runner, runId: 1, label: 'SP', scenes: b.scenes, pollMs: 0, request: { model: 'muse-2', duration: 10 } });
  alive = false;
  await assert.rejects(p, e => e.stopped);
});

test('client: lỗi HTTP → đúng loại; thiếu key; đọc trạng thái mềm', async () => {
  const mk = res => new MtpClient({ getSettings: () => ({ mtp_api_key: 'k' }), fetchImpl: async () => res, sleepImpl: fast });
  await assert.rejects(mk(json(401, { error: 'bad key' })).account(), e => e.mtpKind === 'auth' && /bad key/.test(e.message));
  await assert.rejects(mk(json(503, { error: 'busy', refunded: true })).account(), e => e.retryable && e.refunded);
  await assert.rejects(mk(json(400, { ok: false, error: { message: 'thiếu prompt' } })).create({}), e => e.mtpKind === 'bad_request' && /thiếu prompt/.test(e.message));
  await assert.rejects(new MtpClient({ getSettings: () => ({}) }).account(), e => e.mtpKind === 'auth' && /Chưa nhập API key/.test(e.message));
  const st = await mk(json(200, { data: { status: 'succeeded', output_url: '/v1/media/x' } })).status('x');
  assert.deepStrictEqual([st.status, st.url], ['completed', '/v1/media/x']);
  // Key chưa lưu dùng để thử
  let seen;
  const c = new MtpClient({ getSettings: () => ({}), fetchImpl: async (u, o) => { seen = [u, o.headers.Authorization]; return json(200, { ok: true }); } });
  await c.account({ api_key: 'mtp_live_moi', base_url: 'https://x.test/v1/' });
  assert.deepStrictEqual(seen, ['https://x.test/v1/account', 'Bearer mtp_live_moi']);
});

test('prompt cho API: tên ảnh đính kèm → khung hình đầu / @Ảnh N; độ dài làm tròn theo model', () => {
  const t = apiPrompt('Ảnh đính kèm khung_hinh_dau là khung đầu. Dùng đúng ảnh khung_hinh_dau.png. Sản phẩm giống san_pham_goc.jpg 100%.',
    { first: ['khung_hinh_dau'], refs: ['san_pham_goc'] });
  assert.strictEqual(t, 'Ảnh đính kèm khung hình đầu là khung đầu. Dùng đúng khung hình đầu. Sản phẩm giống @Ảnh 1 100%.');
  assert.strictEqual(apiPrompt('x'.repeat(9000)).length, 7990);
  assert.strictEqual(snapSeconds('veo-3.1', 10), 8);
  assert.strictEqual(snapSeconds('muse-2', 9), 8);
  assert.strictEqual(snapSeconds('muse-2', 12), 10);
  assert.strictEqual(snapSeconds('minimax-h3', 5), 10);
});

test('Video Sale / Review: lựa chọn "MTP Video API" — cần API key, độ dài cảnh theo model, chạy song song', () => {
  const quiet = { log() {}, warn() {}, error() {}, success() {} };
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'st-mtpf-'));
  let settings = {};
  const make = (Cls, cfg) => new Cls({ root, logger: quiet, bridge: { isConnected: () => true }, pool: { hasCandidate: () => false, describeUnavailable: () => '' }, stitcher: {}, getConfig: () => cfg, getSettings: () => settings });
  const sale = make(SaleFeature, { video_provider: 'mtp', mtp_model: 'veo-3.1', mtp_seconds: 10 });
  assert.strictEqual(sale.videoEngine().id, 'mtp');
  assert.strictEqual(sale.videoClipSeconds(), 8, 'veo-3.1 tối đa 8 giây');
  assert.ok(sale.videoParallel());
  assert.strictEqual(sale.steps().find(s => s.key === 'VIDEO').tool, 'MTP Video API');
  assert.throws(() => sale.checkVideoReady(), /Chưa nhập API key MTP/);
  settings = { mtp_api_key: 'mtp_live_x', mtp_max_parallel: 6, pipeline_ahead: 3 };
  assert.doesNotThrow(() => sale.checkVideoReady());
  assert.match(sale.pipelineDescription(), /MTP Video API tối đa 4 sản phẩm cùng lúc \(tối đa 6 video render/);
  const review = make(ReviewFeature, { video_provider: 'flow_mtp', mtp_model: 'muse-2', mtp_seconds: 10 });
  assert.strictEqual(review.sceneSeconds(), 10);
  assert.ok(review.sharedBaseImage());
  assert.deepStrictEqual(review.videoChoicePatch({ id: 'flow_mtp', model: 'grok-1.5', settings: { mtp_resolution: '1080p' } }),
    { video_provider: 'flow_mtp', mtp_model: 'grok-1.5', mtp_resolution: '1080p' });
  assert.throws(() => review.videoChoicePatch({ settings: { mtp_seconds: 40 } }), /từ 3 đến 15/);
});

test('bước video MTP của Video Sale (3 clip) và Video Review (cảnh thoại + B-roll): prompt, ảnh, file đúng chỗ', async () => {
  const quiet = { log() {}, warn() {}, error() {}, success() {} };
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'st-mtps-'));
  const settings = { mtp_api_key: 'mtp_live_x' };
  const stitcher = { getDuration: async () => 8 };
  const make = (Cls, cfg) => {
    const f = new Cls({ root, logger: quiet, bridge: { isConnected: () => true }, pool: {}, stitcher, getConfig: () => cfg, getSettings: () => settings });
    const api = fakeApi();
    f.mtp = new MtpClient({ getSettings: () => settings, fetchImpl: api.fetchImpl, sleepImpl: fast });
    f.isCurrent = () => true;
    return { f, api };
  };
  const posted = api => api.calls.filter(c => c.path === '/generations' && c.method === 'POST').map(c => JSON.parse(c.body));
  // Poll không chờ: thay sleep 8 giây bằng setImmediate
  const fastPoll = f => { f.mtp.sleep = fast; };

  // Video Sale
  const sale = make(SaleFeature, { video_provider: 'mtp', mtp_model: 'muse-2', mtp_seconds: 8, output_dir: 'out/sale', product_dir: 'in' });
  fastPoll(sale.f);
  const sp = { id: 's1', name: 'Bình giữ nhiệt', slug: 'binh', productFileName: 'binh.jpg' };
  const sdir = sale.f.productDir(sp);
  fs.mkdirSync(path.join(sdir, 'assets'), { recursive: true });
  fs.mkdirSync(path.join(root, 'in'), { recursive: true });
  fs.writeFileSync(path.join(root, 'in', 'binh.jpg'), 'IMG');
  fs.writeFileSync(path.join(sdir, 'assets', 'base_image.png'), 'IMG');
  fs.writeFileSync(path.join(sdir, 'motion.json'), JSON.stringify([1, 2, 3].map(i => ({ loi_thoai: `Lời thoại cảnh ${i} nha các bác`, flow_prompt_text: `motion ${i}` }))));
  await sale.f.runVideo(sp, 1);
  assert.deepStrictEqual([1, 2, 3].map(i => fs.existsSync(path.join(sdir, 'raw_clips', `clip_0${i}.mp4`))), [true, true, true]);
  const sb = posted(sale.api);
  assert.strictEqual(sb.length, 3);
  assert.ok(sb.every(b => b.duration === 8 && b.reference_images.length === 1 && b.image_url));
  assert.ok(sb.every(b => !/khung_hinh_dau|san_pham_goc/.test(b.prompt) && /@Ảnh 1/.test(b.prompt) && /8 seconds/.test(b.prompt) && b.prompt.length <= 6000));
  assert.ok(sb.every(b => !/KHI VIẾT PROMPT|Không hỏi lại|CHỈ trả về/.test(b.prompt)), 'không gửi luật dặn chatbot Muse');
  assert.match(sb[0].prompt, /Lời thoại cảnh một nha các bác/);

  // Video Review
  const review = make(ReviewFeature, { video_provider: 'flow_mtp', mtp_model: 'grok-1.5', mtp_seconds: 8, mtp_resolution: '1080p', output_dir: 'out/review' });
  fastPoll(review.f);
  const rp = { id: 'r1', name: 'Nồi', slug: 'noi', imagePath: path.join(root, 'in', 'binh.jpg') };
  const rdir = review.f.productDir(rp);
  fs.mkdirSync(path.join(rdir, 'assets'), { recursive: true });
  fs.writeFileSync(review.f.sceneImage(rdir, 1), 'IMG');
  fs.writeFileSync(review.f.sceneImage(rdir, 4), 'IMG');
  review.f.buildScenes = () => ({
    talking: [1, 2, 3].map(i => ({ index: i, dialogue: `thoại ${i}`, imagePrompt: 'img', videoPrompt: `video ${i}` })),
    brolls: [{ index: 4, kind: 'broll', dialogue: '', imagePrompt: 'img', videoPrompt: 'broll' }, { index: 5, kind: 'broll', dialogue: '', imagePrompt: 'img', videoPrompt: 'broll 2' }]
  });
  await review.f.runVideo(rp, 1);
  assert.deepStrictEqual([1, 2, 3, 4, 5].map(i => fs.existsSync(review.f.sceneClip(rdir, i))), [true, true, true, true, false], 'B-roll chưa có ảnh: bỏ qua');
  const rb = posted(review.api);
  assert.strictEqual(rb.length, 4);
  assert.ok(rb.every(b => b.model === 'grok-1.5' && b.resolution === '1080p' && b.duration === 8 && !b.reference_images));
  assert.ok(rb.every(b => !/scene_0\d_khung_dau|ugc_ref_product/.test(b.prompt)));
  assert.match(rb[0].prompt, /"thoại 1"/);
  assert.match(rb[3].prompt, /B-ROLL: product-only/);
  const uploads = review.api.calls.filter(c => c.path === '/uploads').length;
  assert.strictEqual(uploads, 2, 'ảnh base dùng chung 3 cảnh thoại tải 1 lần + ảnh B-roll');
});

test('3 cảnh render CÙNG LÚC (không chờ nhau): ảnh tải lên song song, lệnh tạo gửi hết trước khi cảnh nào xong, bảng tiến độ', async () => {
  const { api, client, runner, scenes } = setup({});
  // Đếm số lần tải ảnh đang dở cùng lúc
  let uploading = 0;
  let uploadPeak = 0;
  const inner = client.fetch;
  client.fetch = async (url, opts) => {
    if (url.endsWith('/uploads')) {
      uploading++; uploadPeak = Math.max(uploadPeak, uploading);
      await new Promise(r => setTimeout(r, 20));
      uploading--;
    }
    return inner(url, opts);
  };
  const boards = [];
  await runMtpScenes({ client, runner, runId: 1, label: 'SP', scenes, pollMs: 0, request: { model: 'muse-2', duration: 10 },
    onBoard: b => boards.push(b) });
  assert.strictEqual(uploadPeak, 3, '3 ảnh khác nhau tải lên cùng lúc');
  const order = api.calls.filter(c => c.path === '/generations' || /^\/generations\/gen_/.test(c.path)).map(c => (c.method === 'POST' ? 'create' : 'poll'));
  assert.deepStrictEqual(order.slice(0, 3), ['create', 'create', 'create'], 'gửi cả 3 lệnh trước lần kiểm tra đầu tiên');
  assert.strictEqual(api.state.peak, 3, '3 video render cùng lúc');
  assert.ok(boards.some(b => b.filter(s => s.state === 'run').length === 3), 'có lúc cả 3 cảnh cùng đang chạy trên bảng tiến độ');
  assert.ok(boards.at(-1).every(s => s.state === 'done' && s.text === '✓ xong'));
  assert.deepStrictEqual(boards.at(-1).map(s => s.name), ['Cảnh 1', 'Cảnh 2', 'Cảnh 4']);
});

test('số video render cùng lúc: 0 = theo luồng tối đa của tài khoản; đặt số thì theo cài đặt', async () => {
  const withAccount = (settings, account) => {
    const s = setup({}, settings);
    const inner = s.client.fetch;
    s.client.fetch = async (url, opts) => (url.endsWith('/account') ? json(200, account) : inner(url, opts));
    return s;
  };
  const a = withAccount({ mtp_max_parallel: 0 }, { ok: true, balance_credits: 900, max_concurrency: 2, running: 0 });
  await runMtpScenes({ client: a.client, runner: a.runner, runId: 1, label: 'SP', scenes: a.scenes, pollMs: 0, request: { model: 'muse-2', duration: 10 } });
  assert.strictEqual(a.client.maxParallel(), 2);
  assert.strictEqual(a.api.state.peak, 2, 'tài khoản 2 luồng → cảnh thứ 3 chờ luồng trống');
  const b = withAccount({ mtp_max_parallel: 5 }, { ok: true, max_concurrency: 2 });
  await runMtpScenes({ client: b.client, runner: b.runner, runId: 1, label: 'SP', scenes: b.scenes, pollMs: 0, request: { model: 'muse-2', duration: 10 } });
  assert.strictEqual(b.client.maxParallel(), 5);
  assert.strictEqual(b.api.state.peak, 3);
  const c = withAccount({}, { ok: false, error: 'x' });
  await c.client.syncLimit();
  assert.strictEqual(c.client.maxParallel(), 10, 'không đọc được tài khoản → 10');
});

test('Muse AI / Google Flow giữ nguyên flow cũ: MTP chỉ là 1 lựa chọn thêm, không đổi mặc định, không chạm client MTP', () => {
  const quiet = { log() {}, warn() {}, error() {}, success() {} };
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'st-mtpg-'));
  const settings = { pipeline_ahead: 2 };
  const pool = { hasCandidate: () => true, describeUnavailable: () => '', summary: () => ({ enabled: 5 }) };
  const make = (Cls, cfg) => new Cls({ root, logger: quiet, bridge: { isConnected: () => true }, pool, stitcher: {}, getConfig: () => cfg, getSettings: () => settings });
  const sale = make(SaleFeature, {});
  const review = make(ReviewFeature, {});
  assert.deepStrictEqual([sale.videoProvider(), review.videoProvider()], ['museai', 'flow_museai'], 'mặc định vẫn là Muse');
  assert.deepStrictEqual(sale.VIDEO_OPTIONS.map(o => o.id), ['museai', 'flow', 'mtp'], 'MTP thêm vào cuối');
  assert.deepStrictEqual(review.VIDEO_OPTIONS.map(o => o.id), ['flow_museai', 'flow', 'flow_mtp']);
  assert.match(sale.pipelineDescription(), /video Muse tối đa 3 sản phẩm cùng lúc, mỗi sản phẩm 1 tài khoản riêng/);
  assert.strictEqual(sale.videoClipSeconds(), 10);
  const flow = make(SaleFeature, { video_provider: 'flow' });
  assert.strictEqual(flow.videoParallel(), false, 'Flow vẫn mỗi lúc 1 sản phẩm');
  assert.match(flow.pipelineDescription(), /Google Flow \(ảnh \+ video\) mỗi lúc 1 việc/);
  assert.doesNotThrow(() => { sale.checkVideoReady(); flow.checkVideoReady(); }, 'Muse / Flow không cần API key MTP');
  assert.ok(!sale.mtp && !flow.mtp && !review.mtp, 'không tạo client MTP khi không dùng MTP');
});

// Prompt ChatGPT dài như thật (~5.500 ký tự): mô tả người / bối cảnh / sản phẩm, các mốc thời gian có lời thoại, luật
const LONG_PLAN = 'Create a photorealistic vertical 9:16 commercial UGC video lasting exactly 10 seconds, beginning from the supplied still image. ' +
  'Maintain a consistent fictional adult Vietnamese female reviewer with long straight dark brown hair. '.repeat(14) +
  'Product appearance: A set of two matching multicolor diamond-shaped LED string lights with black wires and a control box. '.repeat(20) +
  "[0-5s] Static medium-wide shot. She holds the product at chest height and says: 'Khoan lướt vội các bác ơi, có một điều khá bất ngờ này!' " +
  'She keeps the same framing and gestures gently toward the bulbs while looking at the lens. '.repeat(6) +
  "[5-10s] Clean cut to product-only B-roll. Her voice continues: 'giúp tạo điểm nhấn lung linh bảy màu cho không gian ngày Tết!' " +
  'AUDIO: A clear, light, bright adult female Vietnamese voice with crisp diction and moderate emotion. '.repeat(5) +
  'No added logos, no application icons, no watermarks, no stickers and no on-screen text. '.repeat(6);
const DIALOGUE = 'Khoan lướt vội các bác ơi, có một điều khá bất ngờ này! Giúp tạo điểm nhấn lung linh bảy màu cho không gian ngày Tết!';

test('prompt MTP gọn: dưới giới hạn, giữ đủ lời thoại + mốc thời gian, bỏ trước mô tả / luật trùng; không có luật dặn chatbot', () => {
  assert.ok(LONG_PLAN.length > 5000);
  for (const budget of [6000, 4200, 2940]) {
    const p = mtpReviewPrompt({ index: 1, dialogue: DIALOGUE, basePrompt: LONG_PLAN, brollWindow: { from: 5, to: 10 } }, { seconds: 10, withRef: true, budget });
    assert.ok(p.length <= budget, `${p.length} > ${budget}`);
    assert.ok(p.includes(`"${DIALOGUE}"`), 'lời thoại đầy đủ');
    assert.ok(p.includes('[0-5s]') && p.includes('[5-10s]'), 'giữ các mốc thời gian');
    assert.ok(p.includes("'giúp tạo điểm nhấn lung linh bảy màu cho không gian ngày Tết!'"), 'lời thoại trong mốc không bị cắt giữa chừng');
    assert.match(p, /@Ảnh 1/);
    assert.match(p, /^\[Scene 1\/3\] Image-to-video/);
    assert.doesNotMatch(p, /KHI VIẾT PROMPT|Không hỏi lại|CHỈ trả về/);
  }
  const broll = mtpReviewPrompt({ index: 4, kind: 'broll', dialogue: '', basePrompt: 'Hero shot of the lights.' }, { seconds: 8 });
  assert.match(broll, /^\[B-roll\].*Hero shot of the lights\..*no dialogue/);
  const sale = mtpSalePrompt({ index: 2, dialogue: 'Mua ngay nha', promptText: LONG_PLAN.repeat(2) }, { seconds: 10, ratio: '9:16', withRef: false, budget: 6000 });
  assert.ok(sale.length <= 6000 && sale.includes('"Mua ngay nha"') && !/@Ảnh/.test(sale));
  // Văn bản ngắn giữ nguyên; câu có lời thoại tiếng Việt không bị tách
  assert.strictEqual(fitText('Ngắn  gọn. ', 100), 'Ngắn gọn.');
  assert.strictEqual(fitText("Long intro sentence here. Another filler sentence. She says: 'Chào các bác. Mua đi!' End.", 40), "She says: 'Chào các bác. Mua đi!' End.");
});

test('MTP báo "Mô tả quá dài" → tự rút gọn prompt và gửi lại (không dừng tính năng); chuỗi cố định thì báo lỗi như cũ', async () => {
  const { api, client, runner, scenes } = setup({ maxPrompt: 4500 });
  const logs = [];
  const asked = [];
  scenes.forEach(s => { s.prompt = budget => { asked.push(budget); return mtpReviewPrompt({ index: s.index, dialogue: DIALOGUE, basePrompt: LONG_PLAN }, { seconds: 10, budget }); }; });
  await runMtpScenes({ client, runner, runId: 1, label: 'SP', scenes, pollMs: 0, log: m => logs.push(m), request: { model: 'muse-2', duration: 10 } });
  for (const s of scenes) assert.ok(fs.existsSync(s.target));
  const posts = api.calls.filter(c => c.path === '/generations' && c.method === 'POST').map(c => JSON.parse(c.body).prompt);
  assert.strictEqual(posts.length, 6, 'mỗi cảnh: 1 lần bị từ chối + 1 lần gửi bản ngắn');
  assert.ok(posts.filter(p => p.length <= 4500).every(p => p.includes(`"${DIALOGUE}"`)));
  assert.ok(asked.includes(6000) && asked.includes(4200));
  assert.ok(logs.some(m => /quá dài .* → rút còn/.test(m)));

  const b = setup({ maxPrompt: 10 });
  await assert.rejects(runMtpScenes({ client: b.client, runner: b.runner, runId: 1, label: 'SP', scenes: b.scenes.slice(0, 1).map(s => ({ ...s, prompt: 'x'.repeat(50) })), pollMs: 0, request: { model: 'muse-2', duration: 10 } }),
    e => e.mtpKind === 'bad_request' && /quá dài/.test(e.message));
});

test('MTP trả 402 "tạm bảo trì / quá tải… đã hoàn Credits" → lỗi tạm (chờ rồi gửi lại), không phải hết Credits', async () => {
  const { api, client, runner, scenes } = setup({ script: { P1: ['maint', 'maint'] } });
  const logs = [];
  await runMtpScenes({ client, runner, runId: 1, label: 'SP', scenes, pollMs: 0, log: m => logs.push(m), request: { model: 'muse-2', duration: 10 } });
  for (const s of scenes) assert.ok(fs.existsSync(s.target));
  assert.strictEqual(api.calls.filter(c => c.path === '/generations' && c.method === 'POST').length, 5);
  assert.ok(logs.some(m => /bảo trì/.test(m) && /chờ 10s/.test(m)));
  const e = await client.create({ prompt: 'P1' }).catch(x => x);
  assert.ok(!(e instanceof Error), 'hết kịch bản lỗi thì tạo được');
  // 402 hết tiền thật vẫn dừng
  const b = setup({ script: { P1: [402] } });
  const err = await b.client.create({ prompt: 'P1' }).catch(x => x);
  assert.ok(err instanceof MtpError && err.mtpKind === 'balance' && !err.retryable);
});
