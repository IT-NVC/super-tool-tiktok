// Bộ chạy chung của 1 tính năng (Video Sale / Video Review).
//
// Chạy GỐI ĐẦU (lấy từ tool-ai-review): mỗi "stage" (chatgpt, images, video, stitch) chỉ xử lý 1 sản phẩm một lúc,
// theo thứ tự sản phẩm tới. Các stage chạy cạnh nhau: trong lúc sản phẩm A đang tạo video trên Muse, sản phẩm B được
// viết kịch bản và tạo ảnh sẵn.
// Stage SONG SONG (withStage(..., { parallel: true }), dùng cho video Muse): không khoá 1 sản phẩm một lúc — mọi sản phẩm
// đang gối đầu tới stage đó cùng làm; giới hạn thật nằm ở tài khoản (mỗi sản phẩm 1 tài khoản Muse riêng, thiếu thì chờ).
//
// Mỗi tính năng có runner riêng (khoá stage riêng), nên Video Sale và Video Review chạy cùng lúc được.
// Riêng stage dùng chung (shared: true, vd 'flow' = mọi việc trên Google Flow): khoá chung cho mọi tính năng, vì cùng
// 1 tài khoản / 1 Chrome — Video Sale và Video Review cũng không được dùng Flow cùng lúc.
const EventEmitter = require('events');

const SHARED_LOCKS = {};

class StopError extends Error {
  constructor(message = 'Đã dừng tiến trình.') {
    super(message);
    this.stopped = true;
  }
}

class FeatureRunner extends EventEmitter {
  /**
   * @param {string} feature 'sale' | 'review'
   * @param {object} logger  core/logger.js (scoped)
   */
  constructor(feature, logger) {
    super();
    this.feature = feature;
    this.logger = logger;
    this.queue = [];
    this.isRunning = false;
    this.isPaused = false;
    // Mỗi lần bấm chạy có runId riêng: vòng lặp cũ (đã dừng) không được chạy tiếp song song với lượt mới
    this.runId = 0;
    // Các lượt chờ extension / Muse đang treo: stop() huỷ hết để không chờ tới hết timeout
    this.pendingCancels = new Set();
    this.locks = {};
    // Lý do dừng gần nhất (lỗi video Muse...) để giao diện hiện rõ
    this.stopReason = null;
    // Sắp dừng vì lỗi ({ reason, stage }): không bắt đầu việc mới, chờ các sản phẩm đang ở stage đó làm xong rồi dừng
    this.stopping = null;
    // Số sản phẩm đang ở trong từng stage (của lượt chạy hiện tại)
    this.active = {};
  }

  log(msg, dir) { this.logger.log(msg, dir); }
  warn(msg, dir) { this.logger.warn(msg, dir); }
  error(msg, dir) { this.logger.error(msg, dir); }
  success(msg, dir) { this.logger.success(msg, dir); }

  isCurrent(runId) {
    return this.isRunning && this.runId === runId;
  }

  checkRun(runId) {
    if (!this.isCurrent(runId)) throw new StopError();
  }

  // Đăng ký 1 hàm huỷ (gọi khi stop()). Trả về hàm gỡ đăng ký.
  addCancel(fn) {
    this.pendingCancels.add(fn);
    return () => this.pendingCancels.delete(fn);
  }

  withLock(name, fn, locks = this.locks) {
    const run = (locks[name] || Promise.resolve()).then(fn, fn);
    locks[name] = run.catch(() => {});
    return run;
  }

  /**
   * Tới lượt sản phẩm trên stage (theo thứ tự tới). Đang tạm dừng thì không bắt đầu stage mới; đã dừng / sắp dừng thì
   * bỏ lượt. parallel: không khoá 1 sản phẩm một lúc (nhiều sản phẩm cùng ở stage này). shared: khoá chung với các
   * tính năng khác (cùng tên stage).
   */
  withStage(stage, fn, { parallel = false, shared = false } = {}) {
    const runId = this.runId;
    const active = this.active; // của lượt này: lượt cũ kết thúc muộn không làm sai số đếm của lượt mới
    const enter = async () => {
      this.checkRun(runId);
      while (this.isPaused) {
        await new Promise(r => setTimeout(r, 1000));
        this.checkRun(runId);
      }
      if (this.stopping) throw new StopError();
      active[stage] = (active[stage] || 0) + 1;
      try {
        return await fn();
      } finally {
        active[stage]--;
        // Đang chờ để dừng và sản phẩm cuối cùng đang làm dở ở stage đó đã xong → dừng hẳn
        if (this.stopping && this.isCurrent(runId) && !(active[this.stopping.stage] > 0)) this.stop(this.stopping.reason);
      }
    };
    if (parallel) return enter();
    return shared ? this.withLock(`stage_${stage}`, enter, SHARED_LOCKS) : this.withLock(`stage_${stage}`, enter);
  }

  /**
   * Chạy hàng đợi theo kiểu gối đầu. runProduct(product, runId) xử lý trọn 1 sản phẩm (đi qua các withStage).
   * ahead: số sản phẩm được chuẩn bị trước trong lúc 1 sản phẩm đang tạo video.
   */
  async runPipeline(runProduct, ahead = 2) {
    const runId = this.runId;
    const queue = this.queue; // quét lại trong lúc chạy không làm đổi danh sách của lượt này
    const workers = pipelineWorkers(ahead);
    let next = 0;
    const worker = async () => {
      while (this.isCurrent(runId) && !this.stopping) {
        while (this.isPaused && this.isCurrent(runId)) await new Promise(r => setTimeout(r, 1000));
        if (!this.isCurrent(runId) || this.stopping) return;
        const i = next++;
        if (i >= queue.length) return;
        const product = queue[i];
        if (product.status === 'COMPLETED') continue;
        await runProduct(product, runId);
      }
    };
    await Promise.all(Array.from({ length: workers }, worker));
  }

  async start(runAll) {
    if (this.isRunning) throw new Error('Tính năng này đang chạy.');
    this.isRunning = true;
    this.isPaused = false;
    this.stopReason = null;
    this.stopping = null;
    this.active = {};
    const runId = ++this.runId;
    this.emit('status');
    try {
      await runAll(runId);
    } catch (e) {
      if (!e.stopped) this.error(`Lỗi thực thi: ${e.message}`);
    } finally {
      // Lượt đã bị dừng thì để nguyên trạng thái: có thể lượt mới đã chạy
      if (this.runId === runId) {
        const stoppedByError = !!this.stopReason;
        this.isRunning = false;
        this.isPaused = false;
        this.emit('status');
        this.emit('finished', { stoppedByError, reason: this.stopReason });
      }
    }
  }

  pause() {
    if (!this.isRunning) return;
    this.isPaused = true;
    this.emit('status');
    this.log('⏸ Đã tạm dừng (sản phẩm đang ở giữa 1 bước vẫn làm xong bước đó).');
  }

  resume() {
    this.isPaused = false;
    this.emit('status');
    this.log('▶ Tiếp tục.');
  }

  /**
   * Dừng khi các sản phẩm đang ở stage `stage` làm xong phần đang dở (vd video Muse đang tạo: không bỏ ngang, đỡ mất
   * lượt Muse). Không sản phẩm nào đang ở stage đó → dừng ngay. Trong lúc chờ: không bắt đầu sản phẩm / bước mới.
   */
  stopWhenIdle(reason, stage) {
    if (!this.isRunning || this.stopping) return;
    const busy = this.active[stage] || 0;
    if (!busy) {
      this.stop(reason);
      return;
    }
    this.stopping = { reason, stage };
    this.emit('status');
    this.error(`⛔ ${reason}`);
    this.warn(`⏳ Sắp DỪNG: chờ ${busy} sản phẩm đang tạo video làm xong cảnh đang dở (giữ được video, không mất lượt), không bắt đầu việc mới.`);
  }

  /** Dừng cả tính năng. reason: lỗi khiến chương trình phải dừng (vd lỗi tạo video Muse). */
  stop(reason = null) {
    if (!this.isRunning) return;
    // Bấm Dừng trong lúc đang chờ để dừng vì lỗi: vẫn giữ lý do lỗi để giao diện hiện
    if (!reason && this.stopping) reason = this.stopping.reason;
    this.stopping = null;
    this.stopReason = reason;
    this.isRunning = false;
    this.isPaused = false;
    this.runId++;
    for (const cancel of [...this.pendingCancels]) {
      try { cancel(); } catch (e) {}
    }
    this.pendingCancels.clear();
    this.emit('status');
    this.emit('finished', { stoppedByError: !!reason, reason });
    if (reason) this.error(`⛔ DỪNG CHƯƠNG TRÌNH: ${reason}`);
    else this.log('🛑 Đã dừng theo yêu cầu.');
  }

  status() {
    return { running: this.isRunning, paused: this.isPaused, stopReason: this.stopReason, stopping: this.stopping ? this.stopping.reason : null };
  }
}

// Số sản phẩm làm cùng lúc từ cài đặt "Số sản phẩm gối đầu" (ahead): 1 sản phẩm + `ahead` sản phẩm làm trước.
const MAX_AHEAD = 9;
function pipelineWorkers(ahead) {
  const n = Number(ahead);
  return 1 + Math.min(MAX_AHEAD, Math.max(0, Number.isFinite(n) ? Math.floor(n) : 2));
}

module.exports = { FeatureRunner, StopError, pipelineWorkers, MAX_AHEAD };
