// Lỗi khi tạo video Muse → dừng tính năng đó + thông báo; tính năng kia vẫn chạy bình thường.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { StepFeature } = require('../core/stepFeature');
const { runMuseScenes } = require('../muse/museVideo');
const { MuseError } = require('../muse/museErrors');

const quiet = { log() {}, warn() {}, error() {}, success() {} };
const sleep = ms => new Promise(r => setTimeout(r, ms));
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'st-test-'));
const img = path.join(tmp, 'a.png');
fs.writeFileSync(img, 'x');

// Pool giả: mỗi tài khoản có 1 session giả; generate() lỗi theo kịch bản
function fakePool(behaviour) {
  const accounts = [{ id: 'A', name: 'acc A' }, { id: 'B', name: 'acc B' }];
  const leased = new Set();
  const failures = [];
  return {
    failures,
    async acquire(feature) {
      const acc = accounts.find(a => !leased.has(a.id));
      if (!acc) throw new MuseError('no_account', 'hết tài khoản');
      leased.add(acc.id);
      return {
        account: acc,
        session: {
          reload: async () => {},
          generate: async ({ outDir, fileBase }) => {
            await sleep(30);
            const err = behaviour(feature);
            if (err) throw err;
            const file = path.join(outDir, `${fileBase}.mp4`);
            fs.writeFileSync(file, 'video');
            return { file, size: 5 };
          }
        },
        release: () => leased.delete(acc.id)
      };
    },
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
        pool: this.pool, runner: this, runId, label: p.name, log() {},
        scenes: [1, 2, 3].map(i => ({ index: i, name: `Cảnh ${i}`, message: 'm', attachments: [{ src: img, as: 'k.png' }], target: path.join(tmp, this.feature, p.name, `c${i}.mp4`) }))
      }), { retry: false });
      this.markCompleted(p);
    } catch (err) {
      this.handleProductError(p, err, runId);
    }
  }
}

test('Muse báo hết hạn mức → tính năng đó dừng, không thử lại, tính năng kia vẫn xong', async () => {
  let calls = 0;
  const pool = fakePool(feature => {
    if (feature !== 'sale') return null;
    calls++;
    return calls === 2 ? new MuseError('limit', 'You have reached your weekly limit') : null;
  });
  const notes = [];
  const sale = new FakeFeature('sale', pool, notes);
  const review = new FakeFeature('review', pool, notes);
  sale.queue = ['s1', 's2', 's3'].map((name, i) => ({ id: i, name, status: 'PENDING' }));
  review.queue = ['r1', 'r2'].map((name, i) => ({ id: i, name, status: 'PENDING' }));
  const runAll = f => async () => { await f.runPipeline((p, rid) => f.runProduct(p, rid), 2); };
  sale.start(runAll(sale));
  review.start(runAll(review));
  while (sale.isRunning || review.isRunning) await sleep(20);

  assert.strictEqual(calls, 2, 'không được thử lại bước video sau lỗi Muse');
  assert.match(sale.stopReason, /hạn mức|limit/i);
  assert.strictEqual(sale.queue[0].status, 'FAILED');
  assert.ok(sale.queue.slice(1).every(p => p.status !== 'COMPLETED'), 'sản phẩm sale còn lại không được làm tiếp');
  assert.deepStrictEqual(pool.failures, [{ acc: 'acc A', kind: 'limit' }]);
  assert.ok(notes.some(n => /DỪNG/.test(n)), 'phải có thông báo dừng');
  assert.ok(review.queue.every(p => p.status === 'COMPLETED'), 'Video Review không bị ảnh hưởng');
  assert.strictEqual(review.stopReason, null);
});

test('Không còn tài khoản Muse → dừng và báo lỗi', async () => {
  const pool = fakePool(() => null);
  await pool.acquire('x'); await pool.acquire('x'); // chiếm hết tài khoản
  const notes = [];
  const f = new FakeFeature('sale', pool, notes);
  f.queue = [{ id: 1, name: 'p', status: 'PENDING' }];
  f.start(async () => { await f.runPipeline((p, rid) => f.runProduct(p, rid), 0); });
  while (f.isRunning) await sleep(20);
  assert.strictEqual(f.queue[0].status, 'FAILED');
  assert.match(f.stopReason, /hết tài khoản/);
});
