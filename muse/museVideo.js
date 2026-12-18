// Tạo các video cảnh của 1 sản phẩm trên Muse AI bằng 1 tài khoản (Playwright, như multi-muse-ai).
// Mỗi cảnh: đính kèm ảnh (đổi tên đúng như prompt nhắc tới) + gửi prompt, chờ video, lưu ngay thành clip của cảnh.
// Có lỗi → ghi nhận cho tài khoản (khoá nếu bị limit / không hỗ trợ quốc gia / cookie hỏng) rồi ném lỗi ra để tính
// năng dừng chương trình.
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
  const { pool, runner, runId, label, scenes, log } = o;
  const alive = () => runner.isCurrent(runId);
  if (!alive()) throw new StopError();

  // Lấy tài khoản còn hoạt động: mở được khung chat Muse. Cookie hỏng lúc mở trang thì khoá tài khoản đó và lấy tài
  // khoản khác (đây là bước kiểm tra tài khoản, chưa phải lỗi tạo video). Hết tài khoản → MuseError('no_account').
  let lease;
  for (;;) {
    lease = await pool.acquire(runner.feature, label, log);
    try {
      await lease.session.reload(); // khung chat mới cho sản phẩm này
      await pool.verifyNetwork(lease.account, lease.session, log); // VPN / proxy đúng quốc gia
      break;
    } catch (e) {
      lease.release();
      if (!alive()) throw new StopError();
      // VPN ngoài: mọi tài khoản dùng chung mạng của máy → đổi tài khoản không giúp gì, dừng và báo lỗi
      const vpnDown = e.museKind === 'network' && pool.networkMode() === 'vpn';
      if (vpnDown) e.message = `${KIND_LABEL.network} (tài khoản "${lease.account.name}"): ${e.message}`;
      if (vpnDown || !['cookie', 'proxy', 'network'].includes(e.museKind)) throw e;
      await pool.recordFailure(lease.account, e, { feature: runner.feature, product: label });
      log(`↷ Tài khoản Muse "${lease.account.name}" không dùng được (${{ proxy: 'proxy lỗi', network: e.message, cookie: 'cookie hỏng' }[e.museKind]}), đổi tài khoản khác.`);
    }
  }
  const acc = lease.account;
  const session = lease.session;
  if (o.onAccount) o.onAccount(acc);
  log(`👤 Dùng tài khoản Muse "${acc.name}"${acc.usage && acc.usage.planUsed !== undefined ? ` (đã dùng ${acc.usage.planUsed}% hạn mức tuần)` : ''}`);
  // Dừng tính năng → đóng trang Muse để ngắt lượt chờ ngay
  const removeCancel = runner.addCancel(() => { pool.dropSession(acc).catch(() => {}); });
  const tmpRoot = path.join(os.tmpdir(), 'super-tool-tiktok-muse', crypto.randomUUID().slice(0, 8));
  let current = null;
  try {
    for (const scene of scenes) {
      if (!alive()) throw new StopError();
      current = scene;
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
    }
  } catch (err) {
    if (err.stopped || err.museKind === 'stopped' || !alive()) throw new StopError();
    const e = err.museKind ? err : new MuseError(isProxyError(err) ? 'proxy' : 'other', err.message);
    await pool.recordFailure(acc, e, { feature: runner.feature, product: label, scene: current && current.name });
    e.accountName = acc.name;
    e.message = `${KIND_LABEL[e.museKind] || KIND_LABEL.other} (tài khoản "${acc.name}"${current ? `, ${current.name}` : ''}): ${e.message}`;
    throw e;
  } finally {
    removeCancel();
    lease.release();
    fs.rm(tmpRoot, { recursive: true, force: true }, () => {});
  }
}

module.exports = { runMuseScenes };
