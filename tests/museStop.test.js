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

// Pool giả: mỗi tài khoản có 1 session giả; generate() lỗi theo kịch bản behaviour(feature, account)
function fakePool(behaviour, names = ['acc A', 'acc B']) {
  const accounts = names.map((name, i) => ({ id: String.fromCharCode(65 + i), name, enabled: true }));
  const leased = new Set();
  const failures = [];
  return {
    failures,
    accounts,
    leased,
    async acquire(feature, label, log, exclude) {
      const acc = accounts.find(a => !leased.has(a.id) && !(exclude && exclude.has(a.id)));
      if (!acc) throw new MuseError('no_account', 'hết tài khoản');
      leased.add(acc.id);
      return {
        account: acc,
        session: {
          reload: async () => {},
          generate: async ({ outDir, fileBase }) => {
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
        pool: this.pool, runner: this, runId, label: p.name, log() {}, busyPollMs: 30,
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
