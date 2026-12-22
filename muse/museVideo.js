// Tạo các video cảnh của 1 sản phẩm trên Muse AI (Playwright, như multi-muse-ai).
// Mỗi cảnh: đính kèm ảnh (đổi tên đúng như prompt nhắc tới) + gửi prompt, chờ video, lưu ngay thành clip của cảnh.
// Tài khoản lỗi (hết lượt, không hỗ trợ quốc gia, cookie hỏng, Muse từ chối, quá giờ, video hỏng...) → ghi lỗi cho
// tài khoản đó rồi chuyển sang tài khoản tiếp theo làm tiếp các cảnh còn thiếu. Mỗi tài khoản chỉ thử 1 lần cho mỗi
// sản phẩm; thử hết mọi tài khoản dùng được mà vẫn lỗi → MuseError('no_account') để tính năng dừng.
// Riêng VPN ngoài rớt / sai quốc gia: mọi tài khoản dùng chung mạng nên dừng ngay.
// Muse báo quá tải: chờ 30s rồi gửi lại trên cùng tài khoản (tối đa 3 lần); vẫn quá tải → chuyển tài khoản tiếp theo
// nhưng KHÔNG khoá tài khoản đó; khi các tài khoản khác hết lượt / lỗi hết thì quay lại dùng tài khoản đã quá tải.
// Nhiều sản phẩm tạo video CÙNG LÚC (gối đầu, cả Video Sale lẫn Video Review): mỗi sản phẩm giữ 1 tài khoản riêng (pool
// cấp phát, không bao giờ trùng); hết tài khoản rảnh → sản phẩm chờ tới khi có tài khoản được trả lại (chờ trước được
// trước). Tính năng sắp dừng vì sản phẩm khác lỗi video → làm xong cảnh đang dở rồi thôi, không gửi cảnh mới.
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
 * @param {Function} o.onAccount (account) => void   bắt đầu dùng 1 tài khoản
 * @param {Function} o.onWaiting (waiting: boolean) => void   bắt đầu / thôi chờ tài khoản rảnh
 * @param {Function} o.log
 * @param {number} o.sceneTimeoutMs
 * @param {string} o.debugDir  thư mục lưu ảnh + HTML trang Muse khi chờ lâu / hết giờ mà chưa nhận ra video
 */
async function runMuseScenes(o) {
  const { runner, runId } = o;
  const alive = () => runner.isCurrent(runId);
  if (!alive() || runner.stopping) throw new StopError();
  const tried = new Set(); // tài khoản đã thử cho sản phẩm này
  const failures = []; // [{ account, scene, message }]
  const overloaded = new Set(); // tài khoản bỏ qua vì Muse quá tải (không phải lỗi tài khoản) → được dùng lại sau
  let reuseRounds = 0;
  let prefer = null; // tài khoản quá tải được quay lại dùng: ưu tiên lấy trước tài khoản chưa dùng
  let pending = [...o.scenes];
  // Đưa các tài khoản đã quá tải trở lại (bỏ khỏi danh sách đã thử) và ưu tiên dùng chúng ngay
  const reuseOverloaded = (why) => {
    if (!overloaded.size || reuseRounds >= MAX_OVERLOAD_REUSE) return false;
    reuseRounds++;
    for (const id of overloaded) tried.delete(id);
    prefer = new Set(overloaded);
    overloaded.clear();
    o.log(`♻️ ${why} → quay lại tài khoản Muse lúc trước bị quá tải (vòng ${reuseRounds}/${MAX_OVERLOAD_REUSE})...`);
    return true;
  };

  while (pending.length) {
    let lease;
    try {
      lease = await acquireWorking(o, tried, failures, prefer);
      prefer = null;
    } catch (e) {
      // Không còn tài khoản nào khác dùng được → quay lại tài khoản lúc trước bị quá tải
      if (e.museKind === 'no_account' && reuseOverloaded('Không còn tài khoản Muse nào khác dùng được')) continue;
      if (e.museKind === 'no_account' && failures.length) {
        e.message = `Đã thử hết tài khoản Muse dùng được mà vẫn lỗi (${failures.length} lần):\n` +
          failures.map(f => `• ${f.account}${f.scene ? ` (${f.scene})` : ''}: ${f.message}`).join('\n') +
          `\n${e.message}`;
      }
      throw e;
    }
    const before = failures.length;
    pending = await runOnAccount(o, lease, pending, tried, failures, overloaded);
    // Tài khoản kế tiếp hết lượt / lỗi → quay lại ngay tài khoản lúc trước bị quá tải (Muse có thể đã hết quá tải)
    const last = failures.length > before ? failures[failures.length - 1] : null;
    if (pending.length && last && last.kind !== 'overload') {
      reuseOverloaded(`Tài khoản "${last.account}" ${last.kind === 'limit' ? 'hết lượt' : 'bị lỗi'}`);
    }
  }
}

// Muse quá tải: chờ rồi gửi lại trên cùng tài khoản; quá số lần thì chuyển tài khoản.
const OVERLOAD_RETRY_MS = 30000;
const OVERLOAD_RETRIES = 3;
// Số vòng tối đa quay lại các tài khoản từng quá tải (tránh lặp mãi khi mọi tài khoản đều quá tải)
const MAX_OVERLOAD_REUSE = 3;

// Lấy tài khoản mở được khung chat Muse (và đúng quốc gia). Tài khoản lỗi ở bước này → ghi lỗi, đổi tài khoản khác.
// Mọi tài khoản còn lại đang bận (sản phẩm khác / tính năng kia đang dùng) → chờ tới khi có tài khoản được trả lại.
async function acquireWorking(o, tried, failures, prefer = null) {
  const { pool, runner, runId, label, log } = o;
  const alive = () => runner.isCurrent(runId);
  // Còn được lấy tài khoản mới: tính năng chưa dừng và không đang chờ để dừng
  const canStart = () => alive() && !runner.stopping;
  let waiting = false;
  const setWaiting = w => {
    if (waiting === w) return;
    waiting = w;
    if (o.onWaiting) o.onWaiting(w);
  };
  try {
    for (;;) {
      // Tạm dừng: không lấy tài khoản mới (không gửi việc mới cho Muse) tới khi bấm Tiếp tục
      while (runner.isPaused && canStart()) await waitFor(1000, () => runner.isPaused && canStart());
      if (!canStart()) throw new StopError();
      let lease;
      try {
        lease = await pool.acquire(runner.feature, label, log, tried, prefer);
      } catch (e) {
        // Không còn tài khoản rảnh nhưng còn tài khoản chưa thử đang bận → chờ nó được trả lại
        const busy = e.museKind === 'no_account' && pool.busyAccounts ? pool.busyAccounts(tried) : [];
        if (!busy.length) throw e;
        if (!waiting) log(`⏳ Hết tài khoản Muse rảnh — chờ tài khoản đang bận: ${busy.map(a => busyName(pool, a)).join(', ')}...`);
        setWaiting(true);
        await waitForAccount(pool, o.busyPollMs || 15000, canStart);
        continue;
      }
      if (!canStart()) {
        lease.release();
        throw new StopError();
      }
      if (waiting) log(`✓ Đã có tài khoản Muse rảnh: "${lease.account.name}"`);
      setWaiting(false);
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
  } finally {
    setWaiting(false);
  }
}

// "acc 1" (Video Sale: Sản phẩm 2)
function busyName(pool, acc) {
  const who = pool.describeLease ? pool.describeLease(acc.id) : '';
  return `"${acc.name}"${who ? ` (${who})` : ''}`;
}

// Chờ tới khi pool trả lại 1 tài khoản (sự kiện 'freed'), hoặc hết ms (thử lại định kỳ: tài khoản có thể tự hết khoá),
// hoặc thôi chờ (tính năng dừng). Nhiều sản phẩm cùng chờ: ai chờ trước được đánh thức trước, lấy tài khoản trước.
function waitForAccount(pool, ms, keepWaiting) {
  return new Promise(resolve => {
    const done = () => {
      clearTimeout(timer);
      clearInterval(tick);
      if (pool.off) pool.off('freed', done);
      resolve();
    };
    const timer = setTimeout(done, ms);
    const tick = setInterval(() => { if (!keepWaiting()) done(); }, Math.min(500, ms));
    if (pool.on) pool.on('freed', done);
  });
}

function waitFor(ms, alive) {
  return new Promise(resolve => {
    const end = Date.now() + ms;
    const tick = () => (!alive() || Date.now() >= end ? resolve() : setTimeout(tick, Math.min(500, ms)));
    tick();
  });
}

// Làm các cảnh còn thiếu bằng 1 tài khoản. Trả về các cảnh chưa làm được ([] = xong hết).
async function runOnAccount(o, lease, pending, tried, failures, overloaded) {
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
  const retryMs = o.overloadRetryMs ?? OVERLOAD_RETRY_MS;
  const retries = o.overloadRetries ?? OVERLOAD_RETRIES;
  let overloadTries = 0; // số lần đã gửi lại cảnh hiện tại vì quá tải
  let late = null; // video Muse tự tạo xong trong lúc chờ sau khi báo quá tải (khỏi gửi lại → không bị trùng)
  try {
    while (left.length) {
      if (!alive()) throw new StopError();
      // Tính năng sắp dừng (sản phẩm khác lỗi video): cảnh đang dở đã xong và được lưu, không gửi cảnh mới
      if (!late && runner.stopping) throw new StopError();
      const scene = left[0];
      try {
        const dir = path.join(tmpRoot, `scene_${scene.index}`);
        fs.mkdirSync(dir, { recursive: true });
        const images = late ? [] : (scene.attachments || []).map(a => {
          const dest = path.join(dir, a.as);
          fs.copyFileSync(a.src, dest);
          return dest;
        });
        if (!late) log(`🎬 ${scene.name}: gửi ${images.length} ảnh + prompt cho Muse (tài khoản "${acc.name}")...`);
        const got = late;
        late = null;
        const r = got || await session.generate({
          kind: 'video',
          prompt: scene.message,
          images,
          outDir: dir,
          fileBase: `video_${scene.index}`,
          timeoutMs: o.sceneTimeoutMs,
          log: m => log(`${scene.name}: ${m}`),
          ignoreTexts: scene.ignoreTexts || [],
          isCancelled: () => !alive(),
          debugDir: o.debugDir || null,
          debugName: `${label}_canh${scene.index}_${acc.name}`
        });
        if (o.validate) await o.validate(r.file, scene);
        fs.mkdirSync(path.dirname(scene.target), { recursive: true });
        fs.copyFileSync(r.file, scene.target);
        try { fs.unlinkSync(r.file); } catch (e) {}
        pool.recordSuccess(acc, { feature: runner.feature, product: label, scene: scene.name });
        log(`💾 ${scene.name}: đã lưu ${path.basename(scene.target)} (${(r.size / 1048576).toFixed(1)} MB)`);
        if (o.onSaved) o.onSaved(scene, scene.target);
        left.shift();
        overloadTries = 0;
      } catch (err) {
        if (err instanceof StopError || err.stopped || err.museKind === 'stopped' || !alive()) throw new StopError();
        const e = err.museKind ? err : new MuseError(isProxyError(err) ? 'proxy' : 'other', err.message);
        if (e.museKind === 'overload') {
          if (overloadTries < retries) {
            overloadTries++;
            log(`⏳ ${scene.name}: Muse đang quá tải — ${Math.round(retryMs / 1000)}s nữa gửi lại (lần ${overloadTries}/${retries}, tài khoản "${acc.name}")...`);
            // Trong lúc chờ vẫn theo dõi khung chat: Muse có thể tự thử lại ngầm và gửi video → lấy luôn, không gửi lại
            if (session.awaitLate) {
              late = await session.awaitLate(retryMs, () => !alive(), m => log(`${scene.name}: ${m}`)).catch(() => null);
            } else {
              await waitFor(retryMs, () => alive() && !runner.stopping);
            }
            if (!alive()) throw new StopError();
            if (late) {
              log(`✅ ${scene.name}: Muse đã tự tạo xong video trong lúc chờ → dùng video này, không gửi lại`);
              overloadTries--; // không tính là 1 lần gửi lại
            }
            continue;
          }
          e.message = `${e.message} (đã gửi lại ${retries} lần, vẫn quá tải)`;
          if (overloaded) overloaded.add(acc.id); // không khoá tài khoản, sẽ dùng lại khi tài khoản khác hết lượt
        }
        tried.add(acc.id);
        await pool.recordFailure(acc, e, { feature: runner.feature, product: label, scene: scene.name });
        const msg = `${KIND_LABEL[e.museKind] || KIND_LABEL.other}: ${e.message}`;
        failures.push({ account: acc.name, scene: scene.name, kind: e.museKind, message: msg });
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
