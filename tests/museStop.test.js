// Lỗi khi tạo video Muse → dừng tính năng đó + thông báo; tính năng kia vẫn chạy bình thường.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { StepFeature } = require('../core/stepFeature');
const { runMuseScenes } = require('../muse/museVideo');
const { MuseError, classifyReply } = require('../muse/museErrors');

const quiet = { log() {}, warn() {}, error() {}, success() {} };
const sleep = ms => new Promise(r => setTimeout(r, ms));
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'st-test-'));
const img = path.join(tmp, 'a.png');
fs.writeFileSync(img, 'x');

// Pool giả: mỗi tài khoản có 1 session giả; generate() lỗi theo kịch bản behaviour(feature, account)
function fakePool(behaviour, names = ['acc A', 'acc B'], late = null) {
  const accounts = names.map((name, i) => ({ id: String.fromCharCode(65 + i), name, enabled: true }));
  const leased = new Set();
  const failures = [];
  return {
    failures,
    accounts,
    leased,
    async acquire(feature, label, log, exclude, prefer) {
      const free = accounts.filter(a => !leased.has(a.id) && !(exclude && exclude.has(a.id)));
      const acc = free.find(a => prefer && prefer.has(a.id)) || free[0];
      if (!acc) throw new MuseError('no_account', 'hết tài khoản');
      leased.add(acc.id);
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
            await sleep(30);
            const err = behaviour(feature, acc);
            if (err) throw err;
            const file = path.join(outDir, `${fileBase}.mp4`);
            fs.writeFileSync(file, 'video');
            return { file, size: 5 };
          }
        },
        release: () => leased.delete(acc.id)
      };
    },
    busyAccounts(exclude) { return accounts.filter(a => leased.has(a.id) && !(exclude && exclude.has(a.id))); },
    async verifyNetwork() {},
    networkMode: () => 'proxy',
    async recordFailure(acc, e) { failures.push({ acc: acc.name, kind: e.museKind }); },
    recordSuccess() {},
    async dropSession() {}
  };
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
      await this.doStep(p, runId, 'VIDEO', () => runMuseScenes({
        pool: this.pool, runner: this, runId, label: p.name, log() {}, busyPollMs: 30, overloadRetryMs: 20,
        scenes: [1, 2, 3].map(i => ({ index: i, name: `Cảnh ${i}`, message: 'm', attachments: [{ src: img, as: 'k.png' }], target: path.join(tmp, this.feature, p.name, `c${i}.mp4`) }))
      }), { retry: false });
      this.markCompleted(p);
    } catch (err) {
      this.handleProductError(p, err, runId);
    }
  }
}

const runAll = f => async () => { await f.runPipeline((p, rid) => f.runProduct(p, rid), 2); };
const waitIdle = async (...fs) => { while (fs.some(f => f.isRunning)) await sleep(20); };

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
