// Tạo các video cảnh của 1 sản phẩm qua MTP Video Studio API (dùng chung cho Video Sale + Video Review).
//
// Mỗi cảnh: ảnh khung đầu (image_url) + ảnh tham chiếu (reference_images, vd ảnh sản phẩm) + prompt → 1 lệnh tạo,
// theo dõi mỗi pollMs, xong thì tải MP4 về đúng file cảnh. Các cảnh của 1 sản phẩm chạy CÙNG LÚC, không chờ nhau:
//   1. tải mọi ảnh (khác nhau) lên MTP cùng lúc
//   2. gửi lệnh tạo cho mọi cảnh ngay (client chỉ giữ giới hạn số video render cùng lúc + 15 lệnh / phút cho cả tool)
//   3. mỗi cảnh tự theo dõi và tải video về ngay khi xong; cảnh lỗi gửi lại riêng, không chặn cảnh khác
// Tiến độ từng cảnh báo qua onBoard([{ name, text, state }]) để thẻ sản phẩm hiện các cảnh đang render cùng lúc.
// - Tác vụ lỗi (MTP tự hoàn Credits) → gửi lại cảnh đó, tối đa maxAttempts lần.
// - 429 / máy chủ bận / mất mạng → chờ rồi gửi lại cùng lệnh.
// - Sai key, hết Credits, sai tham số → lỗi tạo video (tính năng dừng).
// - Tạm dừng: chưa gửi cảnh mới. Dừng hẳn: không chờ nữa (video đang render trên MTP vẫn tính Credits).
//   "Đang dừng…" (sản phẩm khác lỗi video): cảnh đã gửi được chờ xong và lưu, cảnh chưa gửi thì không gửi.
const fs = require('fs');
const path = require('path');
const { MtpError } = require('./mtpClient');
const { StopError } = require('../core/featureRunner');
const { MTP_PROMPT_BUDGET, MTP_PROMPT_MIN, isTooLong } = require('./mtpPrompt');

// Model video của API (GET /v1/models). refs: số ảnh tham chiếu tối đa ngoài khung đầu (0 = không gửi ảnh sản phẩm).
const MTP_MODELS = {
  'muse-2': { label: 'Muse Video 2', durations: [5, 8, 10, 15], resolutions: ['720p'], refs: 20, refType: true },
  'muse-2-turbo': { label: 'Muse 2 Turbo', durations: [5, 8, 10, 15], resolutions: ['720p', '1080p'], refs: 20 },
  'muse-2-pro': { label: 'Muse Video 2 SV 2', durations: [5, 8, 10, 15], resolutions: ['720p'], refs: 20 },
  'muse-2-sv5': { label: 'Muse Video 2 SV 5 Siêu Tốc', durations: [5, 8, 10, 15], resolutions: ['720p'], refs: 14 },   // tối đa 15 ảnh, chừa 1 cho khung đầu
  'gemini-omni-1.2': { label: 'Gemini Omni 1.2 Flash', durations: [3, 5, 8, 10, 15], resolutions: ['720p', '1080p'], refs: 3 },
  'veo-3-lite': { label: 'Veo 3 Lite', durations: [5, 8, 10], resolutions: ['720p'], refs: 0 },
  'veo-3.1': { label: 'Veo 3.1 Lite', durations: [4, 6, 8], resolutions: ['720p'], refs: 0 },
  'grok-1.5': { label: 'Grok Video 1.5', durations: [6, 8, 10, 15], resolutions: ['720p', '1080p'], refs: 0 },
  'minimax-h3': { label: 'Minimax H3 Fast', durations: [10], resolutions: ['720p', '1080p'], refs: 0 }
};
const MTP_MODEL_IDS = Object.keys(MTP_MODELS);
const modelInfo = id => MTP_MODELS[id] || MTP_MODELS['muse-2'];

/** Độ dài model hỗ trợ gần nhất với số giây muốn (ưu tiên số nhỏ hơn khi cách đều). */
function snapSeconds(model, seconds) {
  const list = modelInfo(model).durations;
  const want = Number(seconds) || 10;
  return list.reduce((best, d) => (Math.abs(d - want) < Math.abs(best - want) ? d : best), list[0]);
}

/**
 * Prompt viết cho Muse chat (gọi ảnh theo tên file đính kèm) → prompt cho API: tên ảnh khung đầu thành "khung hình
 * đầu", tên ảnh tham chiếu thành "@Ảnh N" (theo thứ tự reference_images); ảnh không gửi được (model không nhận ảnh tham
 * chiếu) thành "sản phẩm trong khung hình đầu". Tối đa 8.000 ký tự.
 */
function apiPrompt(text, { first = [], refs = [], dropped = [] } = {}) {
  const escRe = s => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  let out = String(text || '');
  for (const name of first.filter(Boolean)) out = out.replace(new RegExp(`(ảnh\\s+)?${escRe(name)}(\\.\\w+)?`, 'gi'), 'khung hình đầu');
  for (const name of dropped.filter(Boolean)) out = out.replace(new RegExp(`(ảnh\\s+)?${escRe(name)}(\\.\\w+)?`, 'gi'), 'sản phẩm trong khung hình đầu');
  refs.forEach((name, i) => { if (name) out = out.replace(new RegExp(`${escRe(name)}(\\.\\w+)?`, 'gi'), `@Ảnh ${i + 1}`); });
  out = out.replace(/\s+/g, ' ').trim();
  return out.length > 8000 ? out.slice(0, 7990) : out;
}

/**
 * o: {
 *   client, runner, runId, label,
 *   request: { model, duration, resolution, aspect_ratio }   phần chung của lệnh tạo
 *   scenes: [{ index, name, prompt, firstFrame, refs: [file], target }]
 *   timeoutMs, pollMs, maxAttempts, log(msg), validate(file, scene), onSaved(scene, file), onProgress(scene, st),
 *   onBoard([{ name, text, state: wait|run|done|bad }])   tiến độ mọi cảnh (mỗi khi có thay đổi)
 * }
 */
async function runMtpScenes(o) {
  const { client, runner, runId, label, scenes } = o;
  const log = o.log || (() => {});
  const pollMs = o.pollMs ?? 8000;
  const timeoutMs = o.timeoutMs || 20 * 60000;
  const maxAttempts = o.maxAttempts || 3;
  const sleep = client.sleep;
  const alive = () => runner.isCurrent(runId);
  const checkAlive = () => { if (!alive()) throw new StopError(); };
  const info = modelInfo(o.request.model);
  // scene.prompt: chuỗi, hoặc hàm (budget) => chuỗi để gửi lại bản ngắn hơn khi MTP báo prompt quá dài
  const promptOf = (scene, budget) => (typeof scene.prompt === 'function' ? scene.prompt(budget) : scene.prompt);

  // Gửi lại khi 429 / máy chủ bận / mất mạng
  const withRetry = async (what, fn) => {
    for (let i = 1; ; i++) {
      checkAlive();
      try { return await fn(); } catch (e) {
        if (!(e instanceof MtpError) || !e.retryable || i >= 8) throw e;
        const wait = e.mtpKind === 'rate' ? 15000 : 10000;
        log(`${label}: ${e.message} → chờ ${wait / 1000}s rồi ${what} lại (lần ${i})`);
        await sleep(wait);
      }
    }
  };

  // Ảnh tải lên 1 lần cho cả sản phẩm
  const uploaded = new Map();
  const fileRef = file => {
    if (!uploaded.has(file)) uploaded.set(file, withRetry('tải ảnh', () => client.upload(file)));
    return uploaded.get(file);
  };
  const refsOf = scene => (info.refs ? (scene.refs || []).slice(0, info.refs) : []);

  // Bảng tiến độ: chi tiết (% từng cảnh) cho giao diện, mốc thô (25%) cho log để log không quá dày
  const board = new Map(scenes.map(s => [s.index, { text: 'chờ gửi', state: 'wait', coarse: 'chờ gửi' }]));
  let boardKey = '';
  let logKey = '';
  const setBoard = (scene, text, state, coarse = text) => {
    board.set(scene.index, { text, state, coarse });
    const list = scenes.map(s => ({ name: s.name, ...board.get(s.index) }));
    const key = list.map(x => `${x.text}|${x.state}`).join(';');
    if (key !== boardKey) {
      boardKey = key;
      if (o.onBoard) o.onBoard(list.map(({ name, text: t, state: st }) => ({ name, text: t, state: st })));
    }
    const line = list.map(x => `${x.name}: ${x.coarse}`).join(' · ');
    if (line !== logKey && list.some(x => x.state === 'run')) { logKey = line; log(`${label} — ${line}`); }
  };

  const poll = async (scene, id) => {
    const started = Date.now();
    let lastStatus = '';
    let lastStep = -1;
    for (;;) {
      await sleep(pollMs);
      if (!alive()) throw new StopError(`Đã dừng (video ${scene.name} vẫn đang render trên MTP, mã ${id}).`);
      const st = await withRetry('kiểm tra', () => client.status(id));
      const step = Math.floor(st.progress / 25);
      if (st.status === 'queued') setBoard(scene, 'xếp hàng', 'run');
      else if (st.status === 'running') setBoard(scene, `render${st.progress ? ` ${Math.round(st.progress)}%` : ''}`, 'run', `render${step > 0 ? ` ${step * 25}%+` : ''}`);
      if (st.status !== lastStatus || step > lastStep) {
        lastStatus = st.status;
        lastStep = step;
        if (o.onProgress) o.onProgress(scene, st);
      }
      if (st.status === 'completed' || st.status === 'failed') return st;
      if (Date.now() - started > timeoutMs) throw new MtpError('timeout', `MTP: ${scene.name} quá ${Math.round(timeoutMs / 60000)} phút chưa xong (mã ${id}).`);
    }
  };

  const runScene = async scene => {
    let budget = MTP_PROMPT_BUDGET;
    for (let attempt = 1; ; attempt++) {
      while (runner.isPaused && alive()) await sleep(1000);
      checkAlive();
      if (runner.stopping) throw new StopError();
      if (client.running >= client.maxParallel()) setBoard(scene, 'chờ luồng trống', 'wait');
      if (!(await client.acquire(alive))) throw new StopError();
      try {
        const refs = refsOf(scene);
        const body = {
          ...o.request,
          prompt: promptOf(scene, budget),
          ...(scene.firstFrame ? { image_url: await fileRef(scene.firstFrame) } : {}),
          ...(refs.length ? { reference_images: await Promise.all(refs.map(fileRef)) } : {}),
          ...(refs.length && info.refType ? { ref_type: 'product' } : {})
        };
        const job = await withRetry('gửi lệnh', () => client.create(body));
        setBoard(scene, 'đã gửi', 'run');
        log(`${label} — ${scene.name}: đã gửi MTP (${o.request.model}, ${o.request.duration}s, mã ${job.id})${attempt > 1 ? ` — lần ${attempt}` : ''}`);
        const st = await poll(scene, job.id);
        if (st.status === 'failed') {
          throw new MtpError('failed', `MTP tạo ${scene.name} lỗi: ${st.error || 'không rõ lý do'}${st.refunded ? ' (đã hoàn Credits)' : ''}`);
        }
        setBoard(scene, 'đang tải về', 'run');
        const tmp = `${scene.target}.mtp.mp4`;
        const size = await withRetry('tải video', () => client.download(job.id, st.url, tmp));
        try {
          if (o.validate) await o.validate(tmp, scene);
        } catch (e) {
          try { fs.unlinkSync(tmp); } catch (_) {}
          throw new MtpError('failed', e.message);
        }
        fs.renameSync(tmp, scene.target);
        setBoard(scene, '✓ xong', 'done');
        log(`💾 ${label} — ${scene.name}: đã lưu ${path.basename(scene.target)} (${(size / 1048576).toFixed(2)} MB)`);
        if (o.onSaved) await o.onSaved(scene, scene.target);
        return;
      } catch (e) {
        if (e.stopped) throw e;
        if (e instanceof MtpError && e.mtpKind === 'bad_request' && isTooLong(e) && typeof scene.prompt === 'function' && budget > MTP_PROMPT_MIN && alive() && !runner.stopping) {
          const before = promptOf(scene, budget).length;
          budget = Math.max(MTP_PROMPT_MIN, Math.round(budget * 0.7));
          log(`⚠️ ${label}: MTP báo prompt ${scene.name} quá dài (${before} ký tự) → rút còn ${promptOf(scene, budget).length} ký tự và gửi lại`);
          setBoard(scene, 'rút gọn prompt, gửi lại', 'wait');
          attempt--;
          continue;
        }
        if (e instanceof MtpError && (e.mtpKind === 'failed' || e.mtpKind === 'timeout') && attempt < maxAttempts && alive() && !runner.stopping) {
          log(`⚠️ ${label}: ${e.message} → gửi lại ${scene.name} (lần ${attempt + 1}/${maxAttempts})`);
          setBoard(scene, `lỗi, gửi lại (${attempt + 1}/${maxAttempts})`, 'wait');
          continue;
        }
        setBoard(scene, '✗ lỗi', 'bad');
        throw e;
      } finally {
        client.release();
      }
    }
  };

  // Giới hạn luồng theo tài khoản (khi cài đặt để tự động), rồi tải mọi ảnh lên cùng lúc trước khi gửi lệnh
  await client.syncLimit();
  const files = [...new Set(scenes.flatMap(s => [s.firstFrame, ...refsOf(s)]).filter(Boolean))];
  if (files.length) {
    const t0 = Date.now();
    await Promise.all(files.map(fileRef));
    log(`${label}: đã tải ${files.length} ảnh lên MTP (${((Date.now() - t0) / 1000).toFixed(1)}s), gửi ${scenes.length} cảnh cùng lúc (tối đa ${client.maxParallel()} video render cùng lúc cho cả tool)`);
  }

  // Mọi cảnh chạy cùng lúc; cảnh lỗi không cắt ngang cảnh khác đang render (đã tính Credits)
  const results = await Promise.allSettled(scenes.map(runScene));
  const errors = results.filter(r => r.status === 'rejected').map(r => r.reason);
  const real = errors.find(e => !e.stopped);
  if (real) throw real;
  if (errors.length) throw errors[0];
}

module.exports = { MTP_MODELS, MTP_MODEL_IDS, modelInfo, snapSeconds, apiPrompt, runMtpScenes };
