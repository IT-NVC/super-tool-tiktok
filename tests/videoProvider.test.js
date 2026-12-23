// Chọn công cụ tạo video: Muse AI hoặc Google Flow (Video Sale), Flow+Muse hoặc Flow (Video Review).
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { SaleFeature } = require('../features/sale/saleFeature');
const { ReviewFeature } = require('../features/review/reviewFeature');

const quiet = { log() {}, warn() {}, error() {}, success() {} };
const sleep = ms => new Promise(r => setTimeout(r, ms));

// Pool Muse không có tài khoản nào: chế độ Flow vẫn phải chạy được
const emptyPool = { hasCandidate: () => false, describeUnavailable: () => 'không có tài khoản' };

function saleSetup(provider, onFlowVideo) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'st-prov-'));
  const jobs = [];
  const bridge = {
    isConnected: () => true,
    send: async () => {},
    on() {}, removeListener() {},
    async runJob(action, payload) {
      jobs.push({ action, payload });
      if (action === 'RUN_FLOW_VIDEO') return onFlowVideo(payload, root);
      throw new Error(`job không mong đợi: ${action}`);
    }
  };
  const cfg = {
    output_dir: 'output/sale', chatgpt_content_urls: ['https://chatgpt.com/c/a'], chatgpt_motion_url: 'https://chatgpt.com/c/m',
    video_provider: provider, flow_video_model: 'Veo 3.1 - Quality', max_retries_per_step: 2
  };
  const notes = [];
  const stitcher = {
    stitchVideos: async (clips, out) => fs.writeFileSync(out, 'final'),
    getDuration: async () => 8
  };
  const sale = new SaleFeature({
    root, logger: quiet, bridge, pool: emptyPool, stitcher,
    getConfig: () => cfg, getSettings: () => ({ pipeline_ahead: 0 }), notify: (t, m) => notes.push(`${t}: ${m}`)
  });
  // Sản phẩm đã xong B1-B3: chỉ còn video + ghép
  const product = { id: 'p1', name: 'Sản phẩm 1', slug: 'san_pham_1', status: 'PENDING', steps: {} };
  const dir = path.join(root, 'output/sale/san_pham_1');
  fs.mkdirSync(path.join(dir, 'assets'), { recursive: true });
  fs.writeFileSync(path.join(dir, 'content.txt'), 'Json1: a\nJson2: b\nJson3: c');
  fs.writeFileSync(path.join(dir, 'assets', 'base_image.png'), 'png');
  fs.writeFileSync(path.join(dir, 'motion.json'), JSON.stringify([{ a: 1 }, { a: 2 }, { a: 3 }]));
  sale.queue = [product];
  return { sale, product, dir, jobs, notes, cfg };
}

async function runToEnd(f) {
  f.startBatch();
  while (f.isRunning) await sleep(10);
}

test('Video Sale: chọn Google Flow → B4 gửi RUN_FLOW_VIDEO, không cần tài khoản Muse', async () => {
  const { sale, product, dir, jobs } = saleSetup('flow', payload => {
    // Extension lưu từng clip về server (upload-clip) rồi báo xong
    for (const s of payload.scenes) fs.writeFileSync(path.join(dir, 'raw_clips', `clip_0${s.index}.mp4`), `video ${s.index}`);
    return { data: { videos: [] } };
  });
  assert.strictEqual(sale.steps().find(s => s.key === 'VIDEO').tool, 'Google Flow');
  await runToEnd(sale);
  assert.strictEqual(product.status, 'COMPLETED', product.error);
  assert.strictEqual(jobs.length, 1);
  const p = jobs[0].payload;
  assert.strictEqual(p.videoModel, 'Veo 3.1 - Quality');
  assert.deepStrictEqual(p.scenes.map(s => s.index), [1, 2, 3]);
  assert.strictEqual(p.allScenes.length, 3);
  assert.ok(p.baseImage && p.baseImage.base64);
  assert.ok(fs.existsSync(path.join(dir, 'san_pham_1_FINAL.mp4')));
});

test('Video Sale: Flow chỉ làm các clip còn thiếu', async () => {
  const { sale, dir, jobs } = saleSetup('flow', payload => {
    for (const s of payload.scenes) fs.writeFileSync(path.join(dir, 'raw_clips', `clip_0${s.index}.mp4`), `video ${s.index}`);
    return { data: {} };
  });
  fs.mkdirSync(path.join(dir, 'raw_clips'), { recursive: true });
  fs.writeFileSync(path.join(dir, 'raw_clips', 'clip_02.mp4'), 'video 2 cũ');
  await runToEnd(sale);
  assert.deepStrictEqual(jobs[0].payload.scenes.map(s => s.index), [1, 3]);
});

test('Video Sale: lỗi tạo video Flow → không thử lại, dừng tính năng và thông báo', async () => {
  const { sale, product, jobs, notes } = saleSetup('flow', () => { throw new Error('Flow báo vi phạm chính sách'); });
  await runToEnd(sale);
  assert.strictEqual(jobs.length, 1, 'không được thử lại bước video');
  assert.strictEqual(product.status, 'FAILED');
  assert.match(sale.stopReason, /Google Flow lỗi khi tạo video/);
  assert.ok(notes.some(n => /DỪNG/.test(n)));
});

test('Video Sale: chọn Muse mà không có tài khoản → báo lỗi ngay khi bấm chạy', () => {
  const { sale } = saleSetup('museai', () => ({}));
  assert.strictEqual(sale.steps().find(s => s.key === 'VIDEO').tool, 'Muse AI');
  assert.throws(() => sale.startBatch(), /tài khoản Muse/);
});

test('Video Sale: công cụ tạo video khoá theo lượt chạy', async () => {
  let release;
  const { sale, cfg } = saleSetup('flow', () => new Promise(r => { release = r; }));
  cfg.flow_video_retries = 0; // job trả về không có clip: không tạo lại
  sale.startBatch();
  while (!release) await sleep(5);
  cfg.video_provider = 'museai'; // đổi cài đặt giữa lượt
  assert.strictEqual(sale.videoProvider(), 'flow');
  release({ data: {} });
  while (sale.isRunning) await sleep(10);
  assert.strictEqual(sale.videoProvider(), 'museai');
});

test('Video Review: chế độ Flow cần ảnh riêng từng cảnh, video 8 giây/cảnh', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'st-rev-'));
  const cfg = { output_dir: 'out', video_provider: 'flow', broll_enabled: false };
  const review = new ReviewFeature({
    root, logger: quiet, bridge: { isConnected: () => true }, pool: emptyPool, stitcher: {},
    getConfig: () => cfg, getSettings: () => ({})
  });
  const p = { id: 'r1', name: 'R', slug: 'R' };
  const dir = path.join(root, 'out', 'R', 'assets');
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, 'scene_01.png'), 'x');
  assert.strictEqual(review.config.video_provider, 'flow');
  assert.strictEqual(review.steps().find(s => s.key === 'VIDEO').tool, 'Google Flow');
  assert.strictEqual(review.isStepDone(p, 'IMAGES'), false, 'Flow: còn thiếu ảnh cảnh 2, 3');
  fs.writeFileSync(path.join(dir, 'scene_02.png'), 'x');
  fs.writeFileSync(path.join(dir, 'scene_03.png'), 'x');
  assert.strictEqual(review.isStepDone(p, 'IMAGES'), true);
  assert.match(review.finalPath(p), /_FINAL_24s\.mp4$/);

  cfg.video_provider = 'flow_museai';
  fs.unlinkSync(path.join(dir, 'scene_02.png'));
  assert.strictEqual(review.steps().find(s => s.key === 'VIDEO').tool, 'Muse AI');
  assert.strictEqual(review.isStepDone(p, 'IMAGES'), true, 'Flow+Muse: 1 ảnh base là đủ');
  assert.match(review.finalPath(p), /_FINAL_30s\.mp4$/);
});

test('Video Review: B3 bằng Google Flow lưu video từng cảnh, thiếu cảnh → lỗi tạo video', async () => {
  const { EventEmitter } = require('events');
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'st-rev3-'));
  const cfg = { output_dir: 'out', video_provider: 'flow', broll_enabled: false, flow_model: 'Veo 3.1 Fast' };
  const bridge = new EventEmitter();
  const sent = [];
  let failScene = 0;
  bridge.runJob = async (action, payload) => {
    sent.push({ action, payload });
    for (const s of payload.scenes) {
      if (s.index === failScene) throw new Error('Flow quá tải');
      bridge.emit(`${payload.jobId}:FLOW_SCENE_DONE`, { data: { index: s.index, video: { base64: Buffer.from(`v${s.index}`).toString('base64') } } });
    }
    return { data: {} };
  };
  const review = new ReviewFeature({
    root, logger: quiet, bridge, pool: emptyPool, stitcher: { getDuration: async () => 8 },
    getConfig: () => cfg, getSettings: () => ({})
  });
  const p = { id: 'r1', name: 'R', slug: 'R', imagePath: null };
  const dir = path.join(root, 'out', 'R');
  fs.mkdirSync(path.join(dir, 'assets'), { recursive: true });
  fs.mkdirSync(path.join(dir, 'raw_clips'), { recursive: true });
  const plan = i => ({ dialogue: `câu ${i}`, image_prompt: `img ${i}`, video_prompt: `vid ${i}` });
  fs.writeFileSync(path.join(dir, 'prompts.json'), JSON.stringify([1, 2, 3].map(plan)));
  for (const i of [1, 2, 3]) fs.writeFileSync(path.join(dir, 'assets', `scene_0${i}.png`), 'png');

  failScene = 3;
  await assert.rejects(review.step3Video(p, 1), err => err.videoError && /Cảnh 3/.test(err.message));
  assert.ok(fs.existsSync(path.join(dir, 'raw_clips', 'scene_01.mp4')), 'cảnh xong trước lỗi vẫn được giữ');
  assert.strictEqual(sent[0].action, 'PROCESS_FLOW');
  assert.strictEqual(sent[0].payload.imagesOnly, false);
  assert.strictEqual(sent[0].payload.model, 'Veo 3.1 Fast');
  assert.ok(sent[0].payload.scenes.every(s => s.startImage && s.startImage.base64), 'mỗi cảnh gửi kèm ảnh khung đầu');

  failScene = 0;
  await review.step3Video(p, 1);
  assert.deepStrictEqual(sent[1].payload.scenes.map(s => s.index), [3], 'lần sau chỉ làm cảnh còn thiếu');
  assert.ok(review.isStepDone(p, 'VIDEO'));
});

test('Google Flow: độ phân giải + độ dài chỉ có với Omni; gửi kèm job; độ dài clip theo cài đặt', async () => {
  const { sale, cfg, jobs, dir } = saleSetup('flow', payload => {
    for (const s of payload.scenes) fs.writeFileSync(path.join(dir, 'raw_clips', `clip_0${s.index}.mp4`), `video ${s.index}`);
    return { data: {} };
  });
  const flowOpt = () => sale.videoState().options.find(o => o.id === 'flow');
  const visible = () => flowOpt().settings.filter(s => s.visible).map(s => s.key);

  cfg.flow_video_model = 'Veo 3.1 - Lite';
  assert.deepStrictEqual(visible(), ['flow_video_mode'], 'Veo Lite: chỉ có chế độ');
  assert.strictEqual(sale.videoClipSeconds(), 8);

  cfg.flow_video_model = 'Omni 1.2 Flash';
  Object.assign(cfg, sale.videoChoicePatch({ settings: { flow_video_mode: 'ingredients', flow_video_resolution: '360p', flow_video_seconds: 10 } }));
  assert.deepStrictEqual(visible(), ['flow_video_mode', 'flow_video_resolution', 'flow_video_seconds']);
  assert.strictEqual(sale.videoClipSeconds(), 10);
  assert.strictEqual(sale.contentLengthLimit().seconds, 10, 'lời thoại viết vừa độ dài clip');

  assert.throws(() => sale.videoChoicePatch({ settings: { flow_video_seconds: 99 } }), /từ 2 đến 15/);
  assert.throws(() => sale.videoChoicePatch({ settings: { flow_video_resolution: '4k' } }), /không hợp lệ/);
  assert.throws(() => sale.videoChoicePatch({ settings: { la: 1 } }), /không có cài đặt/);

  await runToEnd(sale);
  assert.deepStrictEqual(jobs[0].payload.videoSettings, { mode: 'ingredients', resolution: '360p', seconds: 10 });
  assert.strictEqual(jobs[0].payload.videoModel, 'Omni 1.2 Flash');
});

test('Video Review: độ dài cảnh theo cài đặt Flow (lời thoại + tên file video cuối)', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'st-rev4-'));
  const cfg = { output_dir: 'out', video_provider: 'flow', flow_model: 'Omni 1.2 Flash', flow_video_seconds: 6 };
  const review = new ReviewFeature({ root, logger: quiet, bridge: {}, pool: emptyPool, stitcher: {}, getConfig: () => cfg, getSettings: () => ({}) });
  assert.strictEqual(review.config.scene_seconds, 6);
  assert.match(review.finalPath({ slug: 'R' }), /_FINAL_18s\.mp4$/);
  const t = require('../features/review/sceneTiming').sceneTiming(6);
  assert.ok(t.min < t.max && t.seconds === 6);
  cfg.flow_model = 'Veo 3.1 - Lite';
  assert.strictEqual(review.config.scene_seconds, 8, 'Veo Lite luôn 8 giây');
});

test('Google Flow: ảnh Flow + video Flow chung 1 hàng chờ (mỗi lúc 1 việc), chỉ ChatGPT gối đầu; cảnh tạo từng cái một', async () => {
  const { sale, jobs, dir } = saleSetup('flow', payload => {
    for (const s of payload.scenes) fs.writeFileSync(path.join(dir, 'raw_clips', `clip_0${s.index}.mp4`), `video ${s.index}`);
    return { data: { videos: [] } };
  });
  assert.strictEqual(sale.stageOf('IMAGE'), 'flow');
  assert.strictEqual(sale.stageOf('VIDEO'), 'flow');
  assert.strictEqual(sale.stageOf('CONTENT'), 'chatgpt');
  assert.strictEqual(sale.stageOf('MOTION'), 'chatgpt');
  await runToEnd(sale);
  assert.strictEqual(jobs[0].payload.parallel, false);

  const muse = saleSetup('museai', () => ({}));
  assert.strictEqual(muse.sale.stageOf('IMAGE'), 'images');
  assert.strictEqual(muse.sale.stageOf('VIDEO'), 'video');
});

test('Google Flow báo "Không thành công": tạo lại cảnh còn thiếu trong job mới (đã giữ cảnh xong), lỗi chính sách thì dừng ngay', async () => {
  let n = 0;
  const { sale, product, dir, jobs } = saleSetup('flow', payload => {
    n++;
    if (n === 1) {
      fs.writeFileSync(path.join(dir, 'raw_clips', 'clip_01.mp4'), 'video 1');
      throw new Error('Google Flow tạo nội dung thất bại: "Không thành công Không tạo được âm thanh"');
    }
    for (const s of payload.scenes) fs.writeFileSync(path.join(dir, 'raw_clips', `clip_0${s.index}.mp4`), `video ${s.index}`);
    return { data: { videos: [] } };
  });
  sale.bridge.send = async () => {};
  const realSetTimeout = global.setTimeout;
  global.setTimeout = (fn, ms, ...a) => realSetTimeout(fn, Math.min(ms, 5), ...a);
  try { await runToEnd(sale); } finally { global.setTimeout = realSetTimeout; }
  assert.strictEqual(product.status, 'COMPLETED', product.error);
  assert.strictEqual(jobs.length, 2);
  assert.deepStrictEqual(jobs[1].payload.scenes.map(s => s.index), [2, 3]);

  const pol = saleSetup('flow', () => { throw new Error('Google Flow báo vi phạm chính sách: "x"'); });
  await runToEnd(pol.sale);
  assert.strictEqual(pol.jobs.length, 1);
  assert.strictEqual(pol.product.status, 'FAILED');
});
