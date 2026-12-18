// Lõi chọn công cụ tạo video (core/videoChoice.js + core/videoEngines.js): dùng chung cho mọi loại content.
const test = require('node:test');
const assert = require('node:assert');
const { StepFeature } = require('../core/stepFeature');
const { registerEngine, getEngine } = require('../core/videoEngines');

const quiet = { log() {}, warn() {}, error() {}, success() {} };
const sleep = ms => new Promise(r => setTimeout(r, ms));

// 1 loại content mới chỉ cần khai báo bước + VIDEO_OPTIONS
function makeFeature(cfg, extra = {}) {
  const f = new StepFeature('demo', quiet);
  f.title = 'Demo';
  f.STEPS = [{ key: 'TEXT', label: 'Viết', tool: 'ChatGPT', start: 10, done: 50 }, { key: 'CLIP', label: 'Video', tool: '?', start: 60, done: 100 }];
  f.STEP_STAGE = { TEXT: 'text', CLIP: 'video' };
  f.VIDEO_STEP = 'CLIP';
  f.ran = [];
  f.VIDEO_OPTIONS = [
    { id: 'm', engine: 'muse', label: 'Muse', run(p) { this.ran.push(['m', p]); } },
    { id: 'f', engine: 'flow', label: 'Flow', model: { key: 'flow_model', defaults: ['Veo A', 'Veo B'] }, run(p) { this.ran.push(['f', p]); } }
  ];
  f.getConfig = () => cfg;
  f.pool = { hasCandidate: () => !!extra.muse, describeUnavailable: () => 'không có tài khoản' };
  f.bridge = { isConnected: () => extra.ext !== false };
  return f;
}

test('lựa chọn đọc từ cài đặt, mặc định là lựa chọn đầu, nhãn bước video theo công cụ', () => {
  const cfg = {};
  const f = makeFeature(cfg);
  assert.strictEqual(f.videoProvider(), 'm');
  assert.strictEqual(f.steps()[1].tool, 'Muse AI');
  cfg.video_provider = 'f';
  assert.strictEqual(f.steps()[1].tool, 'Google Flow');
  assert.strictEqual(f.videoModel(), 'Veo A');
  assert.strictEqual(f.videoClipSeconds(), 8);
  cfg.video_provider = 'không-có';
  assert.strictEqual(f.videoProvider(), 'm', 'giá trị lạ → mặc định');
});

test('kiểm tra điều kiện công cụ khi bấm chạy', () => {
  assert.throws(() => makeFeature({ video_provider: 'm' }).checkVideoReady(), /tài khoản Muse/);
  assert.doesNotThrow(() => makeFeature({ video_provider: 'm' }, { muse: true }).checkVideoReady());
  assert.throws(() => makeFeature({ video_provider: 'f' }, { ext: false }).checkVideoReady(), /Extension/);
  assert.doesNotThrow(() => makeFeature({ video_provider: 'f' }).checkVideoReady());
});

test('videoChoicePatch: chặn lựa chọn sai, model sai chỗ, đổi khi đang chạy', async () => {
  const cfg = { video_provider: 'f' };
  const f = makeFeature(cfg);
  assert.deepStrictEqual(f.videoChoicePatch({ id: 'm' }), { video_provider: 'm' });
  assert.deepStrictEqual(f.videoChoicePatch({ model: 'Veo B' }), { flow_model: 'Veo B' });
  assert.throws(() => f.videoChoicePatch({ id: 'x' }), /không hợp lệ/);
  assert.throws(() => f.videoChoicePatch({ id: 'm', model: 'Veo B' }), /không có lựa chọn model/);
  let release;
  f.lockVideoChoice();
  f.start(() => new Promise(r => { release = r; }));
  await sleep(5);
  assert.throws(() => f.videoChoicePatch({ id: 'm' }), /đang chạy/);
  cfg.video_provider = 'm';
  assert.strictEqual(f.videoProvider(), 'f', 'đang chạy: giữ lựa chọn lúc bấm Chạy');
  assert.strictEqual(f.videoState().locked, true);
  release();
  while (f.isRunning) await sleep(5);
  assert.strictEqual(f.videoProvider(), 'm');
});

test('runVideo: chạy đúng lựa chọn; lỗi bất kỳ thành lỗi tạo video (dừng tính năng)', async () => {
  const f = makeFeature({ video_provider: 'f' });
  await f.runVideo('p1');
  assert.deepStrictEqual(f.ran, [['f', 'p1']]);
  f.VIDEO_OPTIONS[1].run = () => { throw new Error('hỏng'); };
  await assert.rejects(f.runVideo('p2'), e => e.videoError === true);
});

test('mở rộng: đăng ký công cụ mới là dùng được ngay, giao diện nhận mô tả', () => {
  registerEngine({ id: 'kling_test', label: 'Kling (thử)', needs: ['extension'], clipSeconds: 5 });
  const cfg = { video_provider: 'k' };
  const f = makeFeature(cfg);
  f.VIDEO_OPTIONS.push({ id: 'k', engine: 'kling_test', label: 'Kling', hint: '5 giây', run() {} });
  assert.strictEqual(f.steps()[1].tool, 'Kling (thử)');
  assert.strictEqual(f.videoClipSeconds(), 5);
  const st = f.videoState();
  assert.strictEqual(st.selected, 'k');
  assert.deepStrictEqual(st.options.map(o => o.engineLabel), ['Muse AI', 'Google Flow', 'Kling (thử)']);
  assert.strictEqual(getEngine('kling_test').clipSeconds, 5);
  assert.throws(() => getEngine('không-có'), /Không có công cụ/);
});
