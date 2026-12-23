const test = require('node:test');
const assert = require('node:assert');
const { FeatureRunner, pipelineWorkers } = require('../core/featureRunner');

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

test('stage song song (video Muse): mọi sản phẩm gối đầu cùng ở stage; stage thường vẫn 1 sản phẩm một lúc', async () => {
  const r = new FeatureRunner('t', quiet);
  r.queue = [1, 2, 3, 4].map(id => ({ id, status: 'PENDING' }));
  const active = { a: 0, v: 0 };
  const max = { a: 0, v: 0 };
  const stage = (name, ms, parallel) => r.withStage(name, async () => {
    active[name]++;
    max[name] = Math.max(max[name], active[name]);
    await sleep(ms);
    active[name]--;
  }, { parallel });
  await r.start(async () => {
    await r.runPipeline(async p => { await stage('a', 5, false); await stage('v', 60, true); p.status = 'COMPLETED'; }, 2);
  });
  while (r.isRunning) await sleep(10);
  assert.strictEqual(max.a, 1);
  assert.strictEqual(max.v, 3, '3 sản phẩm (1 + 2 gối đầu) cùng ở stage video');
  assert.ok(r.queue.every(p => p.status === 'COMPLETED'));
});

test('stopWhenIdle: chờ sản phẩm đang ở stage làm xong rồi mới dừng; không có ai thì dừng ngay', async () => {
  const r = new FeatureRunner('t', quiet);
  r.queue = [1, 2, 3].map(id => ({ id, status: 'PENDING' }));
  const done = [];
  let finishedAfter = null;
  r.on('finished', () => { finishedAfter = [...done]; });
  r.start(async () => {
    await r.runPipeline(async (p, runId) => {
      try {
        await r.withStage('v', async () => {
          if (p.id === 2) { await sleep(10); throw new Error('lỗi video'); }
          await sleep(60);
          done.push(p.id);
        }, { parallel: true });
      } catch (e) {
        if (!e.stopped) r.stopWhenIdle('lỗi video', 'v');
      }
    }, 1);
  });
  while (r.isRunning) await sleep(10);
  assert.deepStrictEqual(finishedAfter, [1], 'dừng hẳn sau khi sản phẩm 1 làm xong');
  assert.strictEqual(r.stopReason, 'lỗi video');
  assert.ok(!done.includes(3), 'không bắt đầu sản phẩm 3');

  const r2 = new FeatureRunner('t', quiet);
  r2.start(() => sleep(50));
  r2.stopWhenIdle('lỗi', 'v');
  assert.strictEqual(r2.isRunning, false, 'không ai đang ở stage → dừng ngay');
  assert.strictEqual(r2.stopReason, 'lỗi');
});

test('pipelineWorkers: số sản phẩm làm cùng lúc = gối đầu + 1, tối đa 10', () => {
  assert.strictEqual(pipelineWorkers(0), 1);
  assert.strictEqual(pipelineWorkers(2), 3);
  assert.strictEqual(pipelineWorkers('4'), 5);
  assert.strictEqual(pipelineWorkers(50), 10);
  assert.strictEqual(pipelineWorkers(-3), 1);
  assert.strictEqual(pipelineWorkers('abc'), 3);
});

test('stage dùng chung (shared, vd Google Flow): 2 tính năng cũng không chạy cùng lúc', async () => {
  const a = new FeatureRunner('a', quiet);
  const b = new FeatureRunner('b', quiet);
  let active = 0, max = 0;
  const work = r => r.withStage('flow_test', async () => { active++; max = Math.max(max, active); await sleep(20); active--; }, { shared: true });
  a.isRunning = b.isRunning = true;
  await Promise.all([work(a), work(b), work(a), work(b)]);
  assert.strictEqual(max, 1);
});
