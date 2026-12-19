// Tạo các video cảnh của 1 sản phẩm trên Muse AI (Playwright, như multi-muse-ai).
// Mỗi cảnh: đính kèm ảnh (đổi tên đúng như prompt nhắc tới) + gửi prompt, chờ video, lưu ngay thành clip của cảnh.
// Tài khoản lỗi (hết lượt, không hỗ trợ quốc gia, cookie hỏng, Muse từ chối, quá giờ, video hỏng...) → ghi lỗi cho
// tài khoản đó rồi chuyển sang tài khoản tiếp theo làm tiếp các cảnh còn thiếu. Mỗi tài khoản chỉ thử 1 lần cho mỗi
// sản phẩm; thử hết mọi tài khoản dùng được mà vẫn lỗi → MuseError('no_account') để tính năng dừng.
// Riêng VPN ngoài rớt / sai quốc gia: mọi tài khoản dùng chung mạng nên dừng ngay.
const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');
const { MuseError, KIND_LABEL } = require('./museErrors');
const { isProxyError } = require('./proxy');
const { StopError } = require('../core/featureRunner');

/**
 * @param {object} o
 * @param {MuseAccountPool} o.pool
 * @param {FeatureRunner} o.runner  tính năng đang chạy (để biết đã bị dừng chưa)
 * @param {number} o.runId
 * @param {string} o.label  tên sản phẩm (hiện trong log / lịch sử tài khoản)
 * @param {Array} o.scenes [{ index, name, message, attachments: [{ src, as }], target, ignoreTexts }]
 * @param {Function} o.validate async (file, scene) => void, ném MuseError('bad_video') nếu video không dùng được
 * @param {Function} o.onSaved (scene, file) => void
 * @param {Function} o.log
 * @param {number} o.sceneTimeoutMs
 */
async function runMuseScenes(o) {
  const { runner, runId } = o;
  const alive = () => runner.isCurrent(runId);
  if (!alive()) throw new StopError();
  const tried = new Set(); // tài khoản đã thử cho sản phẩm này
  const failures = []; // [{ account, scene, message }]
  let pending = [...o.scenes];

  while (pending.length) {
    let lease;
    try {
      lease = await acquireWorking(o, tried, failures);
    } catch (e) {
      if (e.museKind === 'no_account' && failures.length) {
        e.message = `Đã thử hết tài khoản Muse dùng được mà vẫn lỗi (${failures.length} lần):\n` +
          failures.map(f => `• ${f.account}${f.scene ? ` (${f.scene})` : ''}: ${f.message}`).join('\n') +
          `\n${e.message}`;
      }
      throw e;
    }
    pending = await runOnAccount(o, lease, pending, tried, failures);
  }
}

// Lấy tài khoản mở được khung chat Muse (và đúng quốc gia). Tài khoản lỗi ở bước này → ghi lỗi, đổi tài khoản khác.
async function acquireWorking(o, tried, failures) {
  const { pool, runner, runId, label, log } = o;
  const alive = () => runner.isCurrent(runId);
  let waiting = false;
  for (;;) {
    let lease;
    try {
      lease = await pool.acquire(runner.feature, label, log, tried);
    } catch (e) {
      // Không còn tài khoản rảnh nhưng còn tài khoản chưa thử đang bận cho tính năng kia → chờ nó xong
      const busy = e.museKind === 'no_account' && pool.busyAccounts ? pool.busyAccounts(tried) : [];
      if (!busy.length) throw e;
      if (!waiting) log(`⏳ Chờ tài khoản Muse ${busy.map(a => `"${a.name}"`).join(', ')} đang bận cho tính năng khác...`);
      waiting = true;
      await waitFor(o.busyPollMs || 15000, alive);
      if (!alive()) throw new StopError();
      continue;
    }
    waiting = false;
    try {
      await lease.session.reload(); // khung chat mới cho sản phẩm này
      await pool.verifyNetwork(lease.account, lease.session, log); // VPN / proxy đúng quốc gia
      return lease;
    } catch (err) {
      lease.release();
      if (!alive() || err.stopped || err.museKind === 'stopped') throw new StopError();
      const e = err.museKind ? err : new MuseError(isProxyError(err) ? 'proxy' : 'other', err.message);
      // VPN ngoài: mọi tài khoản dùng chung mạng của máy → đổi tài khoản không giúp gì, dừng và báo lỗi
      if (e.museKind === 'network' && pool.networkMode() === 'vpn') {
        e.message = `${KIND_LABEL.network} (tài khoản "${lease.account.name}"): ${e.message}`;
        throw e;
      }
      tried.add(lease.account.id);
      await pool.recordFailure(lease.account, e, { feature: runner.feature, product: label });
      failures.push({ account: lease.account.name, message: `${KIND_LABEL[e.museKind] || KIND_LABEL.other}: ${e.message}` });
      log(`❌ Tài khoản Muse "${lease.account.name}" không vào được Muse: ${e.message}. ↷ Chuyển sang tài khoản tiếp theo...`);
    }
  }
}

function waitFor(ms, alive) {
  return new Promise(resolve => {
    const end = Date.now() + ms;
    const tick = () => (!alive() || Date.now() >= end ? resolve() : setTimeout(tick, Math.min(500, ms)));
    tick();
  });
}

// Làm các cảnh còn thiếu bằng 1 tài khoản. Trả về các cảnh chưa làm được ([] = xong hết).
async function runOnAccount(o, lease, pending, tried, failures) {
  const { pool, runner, runId, label, log } = o;
  const alive = () => runner.isCurrent(runId);
  const acc = lease.account;
  const session = lease.session;
  if (o.onAccount) o.onAccount(acc);
  log(`👤 Dùng tài khoản Muse "${acc.name}"${acc.usage && acc.usage.planUsed !== undefined ? ` (đã dùng ${acc.usage.planUsed}% hạn mức tuần)` : ''}`);
  // Dừng tính năng → đóng trang Muse để ngắt lượt chờ ngay
  const removeCancel = runner.addCancel(() => { pool.dropSession(acc).catch(() => {}); });
  const tmpRoot = path.join(os.tmpdir(), 'super-tool-tiktok-muse', crypto.randomUUID().slice(0, 8));
  const left = [...pending];
  try {
    while (left.length) {
      if (!alive()) throw new StopError();
      const scene = left[0];
      try {
        const dir = path.join(tmpRoot, `scene_${scene.index}`);
        fs.mkdirSync(dir, { recursive: true });
        const images = (scene.attachments || []).map(a => {
          const dest = path.join(dir, a.as);
          fs.copyFileSync(a.src, dest);
          return dest;
        });
        log(`🎬 ${scene.name}: gửi ${images.length} ảnh + prompt cho Muse (tài khoản "${acc.name}")...`);
        const r = await session.generate({
          kind: 'video',
          prompt: scene.message,
          images,
          outDir: dir,
          fileBase: `video_${scene.index}`,
          timeoutMs: o.sceneTimeoutMs,
          log: m => log(`${scene.name}: ${m}`),
          ignoreTexts: scene.ignoreTexts || [],
          isCancelled: () => !alive()
        });
        if (o.validate) await o.validate(r.file, scene);
        fs.mkdirSync(path.dirname(scene.target), { recursive: true });
        fs.copyFileSync(r.file, scene.target);
        try { fs.unlinkSync(r.file); } catch (e) {}
        pool.recordSuccess(acc, { feature: runner.feature, product: label, scene: scene.name });
        log(`💾 ${scene.name}: đã lưu ${path.basename(scene.target)} (${(r.size / 1048576).toFixed(1)} MB)`);
        if (o.onSaved) o.onSaved(scene, scene.target);
        left.shift();
      } catch (err) {
        if (err instanceof StopError || err.stopped || err.museKind === 'stopped' || !alive()) throw new StopError();
        const e = err.museKind ? err : new MuseError(isProxyError(err) ? 'proxy' : 'other', err.message);
        tried.add(acc.id);
        await pool.recordFailure(acc, e, { feature: runner.feature, product: label, scene: scene.name });
        const msg = `${KIND_LABEL[e.museKind] || KIND_LABEL.other}: ${e.message}`;
        failures.push({ account: acc.name, scene: scene.name, message: msg });
        log(`❌ Tài khoản Muse "${acc.name}" lỗi ở ${scene.name} — ${msg}`);
        log(`↷ Chuyển sang tài khoản Muse tiếp theo để làm ${left.map(s => s.name).join(', ')}...`);
        return left;
      }
    }
    return [];
  } finally {
    removeCancel();
    lease.release();
    fs.rm(tmpRoot, { recursive: true, force: true }, () => {});
  }
}

module.exports = { runMuseScenes };
