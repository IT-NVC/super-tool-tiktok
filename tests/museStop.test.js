// Lỗi khi tạo video Muse → dừng tính năng đó + thông báo; tính năng kia vẫn chạy bình thường.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const EventEmitter = require('events');
const { StepFeature } = require('../core/stepFeature');
const { runMuseScenes } = require('../muse/museVideo');
const { MuseError, classifyReply } = require('../muse/museErrors');

const quiet = { log() {}, warn() {}, error() {}, success() {} };
const sleep = ms => new Promise(r => setTimeout(r, ms));
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'st-test-'));
const img = path.join(tmp, 'a.png');
fs.writeFileSync(img, 'x');

// Pool giả: mỗi tài khoản có 1 session giả; generate() lỗi theo kịch bản behaviour(feature, account, sản phẩm)
// opts.events: có on/off và phát 'freed' khi trả tài khoản (như pool thật)
function fakePool(behaviour, names = ['acc A', 'acc B'], late = null, opts = {}) {
  const accounts = names.map((name, i) => ({ id: String.fromCharCode(65 + i), name, enabled: true }));
  const leased = new Set();
  const failures = [];
  const ee = opts.events ? new EventEmitter() : null;
  const pool = {
    failures,
    accounts,
    leased,
    maxLeased: 0, // số tài khoản bị giữ cùng lúc nhiều nhất
    uses: [], // [{ label, acc }] mỗi lần 1 sản phẩm nhận 1 tài khoản
    async acquire(feature, label, log, exclude, prefer) {
      const free = accounts.filter(a => !leased.has(a.id) && !(exclude && exclude.has(a.id)));
      const acc = free.find(a => prefer && prefer.has(a.id)) || free[0];
      if (!acc) throw new MuseError('no_account', 'hết tài khoản');
      leased.add(acc.id);
      pool.maxLeased = Math.max(pool.maxLeased, leased.size);
      pool.uses.push({ label, acc: acc.name });
      let lastOut = null;
      return {
        account: acc,
        session: {
          reload: async () => {},
          // late(acc) → true: Muse tự gửi video trong lúc chờ sau khi báo quá tải
          awaitLate: async () => {
            await sleep(10);
            if (!(late && late(acc) && lastOut)) return null;
            const file = path.join(lastOut.outDir, `${lastOut.fileBase}.mp4`);
            fs.writeFileSync(file, 'video');
            return { file, size: 5 };
          },
          generate: async ({ outDir, fileBase }) => {
            lastOut = { outDir, fileBase };
            await sleep(opts.sceneMs || 30);
            const err = behaviour(feature, acc, label);
            if (err) throw err;
            const file = path.join(outDir, `${fileBase}.mp4`);
            fs.writeFileSync(file, 'video');
            return { file, size: 5 };
          }
        },
        release: () => { if (leased.delete(acc.id) && ee) ee.emit('freed', acc.id); }
      };
    },
    busyAccounts(exclude) { return accounts.filter(a => leased.has(a.id) && !(exclude && exclude.has(a.id))); },
    async verifyNetwork() {},
    networkMode: () => 'proxy',
    async recordFailure(acc, e) { failures.push({ acc: acc.name, kind: e.museKind }); },
    recordSuccess() {},
    async dropSession() {}
  };
  if (ee) {
    pool.on = (ev, fn) => ee.on(ev, fn);
    pool.off = (ev, fn) => ee.off(ev, fn);
  }
  return pool;
}

class FakeFeature extends StepFeature {
  constructor(name, pool, notes) {
    super(name, quiet);
    this.title = name;
    this.pool = pool;
    this.notify = (t, m) => notes.push(`${t}: ${m}`);
    this.STEPS = [{ key: 'TEXT', label: 'T', tool: 'x', start: 10, done: 40 }, { key: 'VIDEO', label: 'V', tool: 'Muse', start: 50, done: 100 }];
    this.STEP_STAGE = { TEXT: 'text', VIDEO: 'video' };
    this.config = { max_retries_per_step: 2 };
  }
  saveState() {}
  isStepDone() { return false; }
  async runProduct(p, runId) {
    try {
      await this.doStep(p, runId, 'TEXT', () => sleep(10));
      await this.doStep(p, runId, 'VIDEO', async () => {
        // p.failVideo: promise → sản phẩm này lỗi tạo video (không qua Muse) khi promise xong
        if (p.failVideo) {
          await p.failVideo;
          throw Object.assign(new Error(`video của ${p.name} lỗi`), { videoError: true });
        }
        await runMuseScenes({
          pool: this.pool, runner: this, runId, label: p.name, log() {}, busyPollMs: this.busyPollMs ?? 30, overloadRetryMs: 20,
          onWaiting: w => { if (w) p.waited = true; },
          onSaved: scene => { (p.saved = p.saved || []).push(scene.index); if (this.onSaved) this.onSaved(p, scene); },
          scenes: [1, 2, 3].map(i => ({ index: i, name: `Cảnh ${i}`, message: 'm', attachments: [{ src: img, as: 'k.png' }], target: path.join(tmp, this.feature, p.name, `c${i}.mp4`) }))
        });
      }, { retry: false });
      this.markCompleted(p);
    } catch (err) {
      this.handleProductError(p, err, runId);
    }
  }
}

// Bước video bằng công cụ chạy song song được (như Muse thật): nhiều sản phẩm cùng tạo video
class ParallelFeature extends FakeFeature {
  constructor(...args) {
    super(...args);
    this.VIDEO_STEP = 'VIDEO';
  }
  videoParallel() { return true; }
}

const runAll = (f, ahead = 2) => async () => { await f.runPipeline((p, rid) => f.runProduct(p, rid), ahead); };
const waitIdle = async (...fs) => { while (fs.some(f => f.isRunning)) await sleep(20); };
const products = (...names) => names.map((name, i) => ({ id: i, name, status: 'PENDING' }));

test('Tài khoản Muse lỗi → ghi lỗi cho tài khoản đó, chuyển tài khoản khác làm tiếp, không dừng', async () => {
  let calls = 0;
  const pool = fakePool((feature, acc) => {
    if (feature !== 'sale') return null;
    calls++;
    return calls === 2 ? new MuseError('limit', 'You have reached your weekly limit') : null;
  }, ['acc A', 'acc B', 'acc C']);
  const notes = [];
  const sale = new FakeFeature('sale', pool, notes);
  const review = new FakeFeature('review', pool, notes);
  sale.queue = ['s1', 's2', 's3'].map((name, i) => ({ id: i, name, status: 'PENDING' }));
  review.queue = ['r1', 'r2'].map((name, i) => ({ id: i, name, status: 'PENDING' }));
  sale.start(runAll(sale));
  review.start(runAll(review));
  await waitIdle(sale, review);

  assert.strictEqual(pool.failures.length, 1);
  assert.strictEqual(pool.failures[0].kind, 'limit');
  assert.strictEqual(sale.stopReason, null, 'còn tài khoản thì không dừng');
  assert.ok(sale.queue.every(p => p.status === 'COMPLETED'), 'mọi sản phẩm sale vẫn xong');
  assert.strictEqual(calls, 9 + 1, '9 cảnh + 1 lần lỗi (cảnh lỗi làm lại bằng tài khoản khác)');
  assert.ok(review.queue.every(p => p.status === 'COMPLETED'), 'Video Review không bị ảnh hưởng');
  assert.ok(!notes.some(n => /DỪNG/.test(n)));
});

test('Mọi tài khoản đều lỗi → thử mỗi tài khoản 1 lần rồi mới dừng', async () => {
  let calls = 0;
  const pool = fakePool(() => { calls++; return new MuseError('refused', 'Muse từ chối'); });
  const notes = [];
  const f = new FakeFeature('sale', pool, notes);
  f.queue = ['p1', 'p2'].map((name, i) => ({ id: i, name, status: 'PENDING' }));
  f.start(runAll(f));
  await waitIdle(f);
  assert.strictEqual(calls, 2, 'mỗi tài khoản thử đúng 1 lần');
  assert.deepStrictEqual(pool.failures.map(x => x.acc), ['acc A', 'acc B']);
  assert.match(f.stopReason, /Đã thử hết tài khoản Muse/);
  assert.match(f.stopReason, /acc A[\s\S]*acc B/);
  assert.strictEqual(f.queue[0].status, 'FAILED');
  assert.notStrictEqual(f.queue[1].status, 'COMPLETED');
  assert.ok(notes.some(n => /DỪNG/.test(n)), 'phải có thông báo dừng');
});

test('Tài khoản còn lại đang bận cho tính năng kia → chờ nó rảnh rồi làm tiếp', async () => {
  const pool = fakePool((feature, acc) => (acc.name === 'acc A' ? new MuseError('timeout', 'Hết thời gian') : null));
  pool.leased.add('B'); // acc B đang bận
  setTimeout(() => pool.leased.delete('B'), 200);
  const f = new FakeFeature('sale', pool, []);
  f.queue = [{ id: 1, name: 'p', status: 'PENDING' }];
  f.start(runAll(f));
  await waitIdle(f);
  assert.strictEqual(f.stopReason, null);
  assert.strictEqual(f.queue[0].status, 'COMPLETED');
});

test('Câu Muse báo quá tải → phân loại overload (không phải limit)', () => {
  const t = 'Mình đã thử lại Cảnh 2 nhưng công cụ tạo video đang quá tải nên chưa có file để gửi bạn. Cảnh này vẫn còn thiếu, chưa được ghép hay thay bằng video khác — bạn bấm thử lại sau vài phút, mình sẽ tạo lại đúng khung hình đầu và lời thoại trợ giá như yêu cầu. Thử tạo lại Cảnh 2 ngay';
  assert.strictEqual(classifyReply(t), 'overload');
  assert.strictEqual(classifyReply('The video tool is overloaded right now, please try again in a few minutes.'), 'overload');
  assert.strictEqual(classifyReply('You have reached your weekly limit'), 'limit');
});

test('Muse quá tải → chờ rồi gửi lại trên cùng tài khoản, không ghi lỗi tài khoản', async () => {
  let calls = 0;
  const pool = fakePool(() => (++calls <= 2 ? new MuseError('overload', 'quá tải') : null));
  const f = new FakeFeature('sale', pool, []);
  f.queue = [{ id: 1, name: 'p', status: 'PENDING' }];
  f.start(runAll(f));
  await waitIdle(f);
  assert.strictEqual(f.stopReason, null);
  assert.strictEqual(f.queue[0].status, 'COMPLETED');
  assert.strictEqual(calls, 2 + 3, '2 lần quá tải + 3 cảnh');
  assert.deepStrictEqual(pool.failures, []);
});

test('Quá tải sau 3 lần gửi lại → chuyển tài khoản; tài khoản sau hết lượt → dùng lại tài khoản quá tải', async () => {
  const seq = [];
  let aCalls = 0;
  const pool = fakePool((feature, acc) => {
    seq.push(acc.name);
    if (acc.name === 'acc A') return ++aCalls <= 4 ? new MuseError('overload', 'quá tải') : null;
    return new MuseError('limit', 'You have reached your weekly limit');
  });
  const f = new FakeFeature('sale', pool, []);
  f.queue = [{ id: 1, name: 'p', status: 'PENDING' }];
  f.start(runAll(f));
  await waitIdle(f);
  assert.strictEqual(f.stopReason, null);
  assert.strictEqual(f.queue[0].status, 'COMPLETED');
  assert.deepStrictEqual(seq.slice(0, 6), ['acc A', 'acc A', 'acc A', 'acc A', 'acc B', 'acc A'], '1 lần + 3 lần gửi lại, rồi B, rồi quay lại A');
  assert.deepStrictEqual(pool.failures.map(x => `${x.acc}:${x.kind}`), ['acc A:overload', 'acc B:limit']);
});

test('Tài khoản kế tiếp hết lượt → quay lại NGAY tài khoản quá tải, trước cả tài khoản chưa dùng', async () => {
  const seq = [];
  let aCalls = 0;
  const pool = fakePool((feature, acc) => {
    seq.push(acc.name);
    if (acc.name === 'acc A') return ++aCalls <= 4 ? new MuseError('overload', 'quá tải') : null;
    if (acc.name === 'acc B') return new MuseError('limit', 'You have reached your weekly limit');
    return null;
  }, ['acc A', 'acc B', 'acc C']);
  const f = new FakeFeature('sale', pool, []);
  f.queue = [{ id: 1, name: 'p', status: 'PENDING' }];
  f.start(runAll(f));
  await waitIdle(f);
  assert.strictEqual(f.queue[0].status, 'COMPLETED');
  assert.deepStrictEqual(seq.slice(4, 6), ['acc B', 'acc A'], 'B hết lượt → quay lại A, không sang C');
  assert.ok(!seq.includes('acc C'));
});

test('Muse tự gửi video trong lúc chờ sau khi báo quá tải → dùng video đó, không gửi lại', async () => {
  let calls = 0;
  const pool = fakePool(() => (++calls === 1 ? new MuseError('overload', 'quá tải') : null), ['acc A'], () => true);
  const f = new FakeFeature('sale', pool, []);
  f.queue = [{ id: 1, name: 'p', status: 'PENDING' }];
  f.start(runAll(f));
  await waitIdle(f);
  assert.strictEqual(f.queue[0].status, 'COMPLETED');
  assert.strictEqual(calls, 1 + 2, 'cảnh 1 không gửi lại; chỉ gửi thêm cảnh 2, 3');
  assert.deepStrictEqual(pool.failures, []);
});

test('Mọi tài khoản đều quá tải mãi → không lặp vô hạn, dừng và báo lỗi', async () => {
  let calls = 0;
  const pool = fakePool(() => { calls++; return new MuseError('overload', 'quá tải'); });
  const f = new FakeFeature('sale', pool, []);
  f.queue = [{ id: 1, name: 'p', status: 'PENDING' }];
  f.start(runAll(f));
  await waitIdle(f);
  assert.match(f.stopReason, /Đã thử hết tài khoản Muse/);
  assert.strictEqual(calls, 2 * 4 * 4, '2 tài khoản × 4 lần gửi × (1 + 3 vòng dùng lại)');
});

test('Không có tài khoản Muse → dừng và báo lỗi', async () => {
  const pool = fakePool(() => null, []);
  const notes = [];
  const f = new FakeFeature('sale', pool, notes);
  f.queue = [{ id: 1, name: 'p', status: 'PENDING' }];
  f.start(async () => { await f.runPipeline((p, rid) => f.runProduct(p, rid), 0); });
  await waitIdle(f);
  assert.strictEqual(f.queue[0].status, 'FAILED');
  assert.match(f.stopReason, /hết tài khoản/);
});

// ---------------------------------------------------------------------------------------------------------------------
// Gối đầu + Muse: nhiều sản phẩm tạo video cùng lúc, mỗi sản phẩm 1 tài khoản riêng
// ---------------------------------------------------------------------------------------------------------------------
test('Gối đầu + Muse: các sản phẩm tạo video CÙNG LÚC, mỗi sản phẩm 1 tài khoản riêng', async () => {
  const pool = fakePool(() => null, ['acc A', 'acc B', 'acc C'], null, { sceneMs: 40 });
  const f = new ParallelFeature('par', pool, []);
  f.queue = products('p1', 'p2', 'p3');
  f.start(runAll(f, 2));
  await waitIdle(f);
  assert.strictEqual(f.stopReason, null);
  assert.ok(f.queue.every(p => p.status === 'COMPLETED'));
  assert.strictEqual(pool.maxLeased, 3, '3 sản phẩm gối đầu → 3 tài khoản cùng tạo video');
  const byProduct = new Map(f.queue.map(p => [p.name, new Set(pool.uses.filter(u => u.label === p.name).map(u => u.acc))]));
  for (const [name, accs] of byProduct) assert.strictEqual(accs.size, 1, `${name} chỉ dùng 1 tài khoản`);
  assert.strictEqual(new Set([...byProduct.values()].map(s => [...s][0])).size, 3, 'mỗi sản phẩm 1 tài khoản khác nhau');
  assert.ok(!f.queue.some(p => p.waited), 'đủ tài khoản thì không ai phải chờ');
});

test('Video Flow (không song song): vẫn mỗi lúc 1 sản phẩm tạo video', async () => {
  const pool = fakePool(() => null, ['acc A', 'acc B', 'acc C']);
  const f = new FakeFeature('ser', pool, []); // công cụ không chạy song song được
  f.queue = products('p1', 'p2', 'p3');
  f.start(runAll(f, 2));
  await waitIdle(f);
  assert.ok(f.queue.every(p => p.status === 'COMPLETED'));
  assert.strictEqual(pool.maxLeased, 1);
});

test('Nhiều sản phẩm gối đầu hơn số tài khoản → sản phẩm sau CHỜ tài khoản rảnh (đánh thức ngay khi có), không lỗi', async () => {
  const pool = fakePool(() => null, ['acc A', 'acc B'], null, { events: true });
  const f = new ParallelFeature('wait', pool, []);
  f.busyPollMs = 60000; // chỉ thức dậy nhờ sự kiện 'freed' (không có thì test treo tới hết giờ)
  f.queue = products('p1', 'p2', 'p3', 'p4', 'p5');
  const t0 = Date.now();
  f.start(runAll(f, 4));
  await waitIdle(f);
  assert.strictEqual(f.stopReason, null);
  assert.ok(f.queue.every(p => p.status === 'COMPLETED'), 'mọi sản phẩm đều xong');
  assert.strictEqual(pool.maxLeased, 2, 'không bao giờ quá số tài khoản');
  assert.deepStrictEqual(pool.failures, []);
  assert.ok(f.queue.some(p => p.waited), 'có sản phẩm phải chờ tài khoản');
  assert.ok(Date.now() - t0 < 5000, 'được đánh thức ngay khi tài khoản rảnh, không chờ hết chu kỳ');
  for (const p of f.queue) assert.strictEqual(new Set(pool.uses.filter(u => u.label === p.name).map(u => u.acc)).size, 1, `${p.name}: 3 cảnh cùng 1 tài khoản`);
});

test('Sản phẩm lỗi video trong lúc sản phẩm khác đang tạo video → làm xong cảnh đang dở rồi mới dừng, không bắt đầu việc mới', async () => {
  const pool = fakePool(() => null, ['acc A', 'acc B'], null, { sceneMs: 40 });
  const notes = [];
  const f = new ParallelFeature('drain', pool, notes);
  let failNow;
  const [p1, p2, p3] = f.queue = products('p1', 'p2', 'p3');
  p2.failVideo = new Promise(r => { failNow = r; });
  // p1 lưu xong cảnh 1 (và đã gửi cảnh 2) → p2 lỗi video
  f.onSaved = (p, scene) => { if (p === p1 && scene.index === 1) setTimeout(failNow, 5); };
  const events = [];
  f.on('finished', () => events.push(`stop after ${(p1.saved || []).join(',')}`));
  f.start(runAll(f, 1));
  await waitIdle(f);
  assert.match(f.stopReason, /p2[\s\S]*video của p2 lỗi/);
  assert.strictEqual(p2.status, 'FAILED');
  assert.deepStrictEqual(p1.saved, [1, 2], 'cảnh 2 đang dở được làm xong và lưu; cảnh 3 không gửi');
  assert.deepStrictEqual(events, ['stop after 1,2'], 'chỉ dừng hẳn sau khi cảnh đang dở của p1 xong');
  assert.strictEqual(p1.status, 'STOPPED');
  assert.strictEqual(p1.error, 'Dừng vì lỗi tạo video');
  assert.strictEqual(p3.status, 'PENDING', 'không bắt đầu sản phẩm mới khi đang chờ dừng');
  assert.strictEqual(pool.leased.size, 0, 'trả hết tài khoản');
  assert.ok(notes.some(n => /DỪNG/.test(n)));
});

test('Đang chờ dừng mà bấm Dừng → dừng ngay, vẫn giữ lý do lỗi', async () => {
  const pool = fakePool(() => null, ['acc A', 'acc B'], null, { sceneMs: 200 });
  const f = new ParallelFeature('drain2', pool, []);
  const [p1, p2] = f.queue = products('p1', 'p2');
  let failNow;
  p2.failVideo = new Promise(r => { failNow = r; });
  f.start(runAll(f, 1));
  while (!pool.leased.size) await sleep(5); // p1 đang tạo video
  failNow();
  while (!f.stopping) await sleep(5);
  assert.strictEqual(f.status().stopping, f.stopping.reason);
  f.stop();
  await waitIdle(f);
  assert.match(f.stopReason, /video của p2 lỗi/);
  assert.strictEqual(f.stopping, null);
  assert.ok(!(p1.saved && p1.saved.length), 'bấm Dừng: không chờ cảnh đang dở');
});

test('Tạm dừng: sản phẩm đang chờ tài khoản không lấy tài khoản mới tới khi Tiếp tục', async () => {
  const pool = fakePool(() => null, ['acc A'], null, { events: true, sceneMs: 30 });
  const f = new ParallelFeature('pause', pool, []);
  const [p1, p2] = f.queue = products('p1', 'p2');
  f.start(runAll(f, 1));
  while (!p2.waited) await sleep(5); // p1 giữ acc A, p2 đang chờ
  f.pause();
  while (!(p1.saved && p1.saved.length === 3)) await sleep(5); // p1 vẫn làm xong bước video đang dở
  await sleep(150);
  assert.ok(!pool.uses.some(u => u.label === 'p2'), 'đang tạm dừng: p2 chưa lấy tài khoản');
  f.resume();
  await waitIdle(f);
  assert.ok(f.queue.every(p => p.status === 'COMPLETED'));
});
