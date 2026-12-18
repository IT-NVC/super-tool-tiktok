const test = require('node:test');
const assert = require('node:assert');
const { FeatureRunner } = require('../core/featureRunner');

const quiet = { log() {}, warn() {}, error() {}, success() {} };
const sleep = ms => new Promise(r => setTimeout(r, ms));

test('gối đầu: mỗi stage chỉ 1 sản phẩm một lúc, nhưng các stage chạy chồng nhau', async () => {
  const r = new FeatureRunner('t', quiet);
  r.queue = [1, 2, 3, 4].map(id => ({ id, status: 'PENDING' }));
  const active = { a: 0, b: 0 };
  const max = { a: 0, b: 0 };
  let overlap = false;
  const stage = async (name, ms) => r.withStage(name, async () => {
    active[name]++;
    max[name] = Math.max(max[name], active[name]);
    if (active.a && active.b) overlap = true;
    await sleep(ms);
    active[name]--;
  });
  const order = [];
  await r.start(async () => {
    await r.runPipeline(async p => { await stage('a', 20); await stage('b', 40); order.push(p.id); p.status = 'COMPLETED'; }, 2);
  });
  while (r.isRunning) await sleep(10);
  assert.strictEqual(max.a, 1);
  assert.strictEqual(max.b, 1);
  assert.ok(overlap, 'stage a của sản phẩm sau phải chạy trong lúc stage b của sản phẩm trước');
  assert.deepStrictEqual(order, [1, 2, 3, 4]);
});

test('ahead = 0: tuần tự hẳn', async () => {
  const r = new FeatureRunner('t', quiet);
  r.queue = [1, 2, 3].map(id => ({ id, status: 'PENDING' }));
  let running = 0, maxRunning = 0;
  await r.start(async () => {
    await r.runPipeline(async p => { running++; maxRunning = Math.max(maxRunning, running); await sleep(10); running--; p.status = 'COMPLETED'; }, 0);
  });
  while (r.isRunning) await sleep(10);
  assert.strictEqual(maxRunning, 1);
});

test('stop(): bỏ các sản phẩm còn lại', async () => {
  const r = new FeatureRunner('t', quiet);
  r.queue = [1, 2, 3, 4, 5].map(id => ({ id, status: 'PENDING' }));
  const done = [];
  r.start(async () => {
    await r.runPipeline(async (p, runId) => {
      await r.withStage('v', async () => { await sleep(20); r.checkRun(runId); done.push(p.id); if (p.id === 2) r.stop('lỗi video'); });
    }, 0).catch(() => {});
  });
  await sleep(200);
  assert.deepStrictEqual(done, [1, 2]);
  assert.strictEqual(r.stopReason, 'lỗi video');
});
