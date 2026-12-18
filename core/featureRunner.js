// Bộ chạy chung của 1 tính năng (Video Sale / Video Review).
//
// Chạy GỐI ĐẦU (lấy từ tool-ai-review): mỗi "stage" (chatgpt, images, video, stitch) chỉ xử lý 1 sản phẩm một lúc,
// theo thứ tự sản phẩm tới. Các stage chạy cạnh nhau: trong lúc sản phẩm A đang tạo video trên Muse, sản phẩm B được
// viết kịch bản và tạo ảnh sẵn. Không còn chế độ nhiều sản phẩm / nhiều cửa sổ song song: mỗi stage tuần tự 1 sản phẩm.
//
// Mỗi tính năng có runner riêng (khoá stage riêng), nên Video Sale và Video Review chạy cùng lúc được.
const EventEmitter = require('events');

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

  withLock(name, fn) {
    const run = (this.locks[name] || Promise.resolve()).then(fn, fn);
    this.locks[name] = run.catch(() => {});
    return run;
  }

  // Tới lượt sản phẩm trên stage (theo thứ tự tới). Đang tạm dừng thì không bắt đầu stage mới; đã dừng thì bỏ lượt.
  withStage(stage, fn) {
    const runId = this.runId;
    return this.withLock(`stage_${stage}`, async () => {
      this.checkRun(runId);
      while (this.isPaused) {
        await new Promise(r => setTimeout(r, 1000));
        this.checkRun(runId);
      }
      return fn();
    });
  }

  /**
   * Chạy hàng đợi theo kiểu gối đầu. runProduct(product, runId) xử lý trọn 1 sản phẩm (đi qua các withStage).
   * ahead: số sản phẩm được chuẩn bị trước trong lúc 1 sản phẩm đang tạo video.
   */
  async runPipeline(runProduct, ahead = 2) {
    const runId = this.runId;
    const queue = this.queue; // quét lại trong lúc chạy không làm đổi danh sách của lượt này
    const workers = Math.max(1, 1 + Math.min(4, Math.max(0, ahead)));
    let next = 0;
    const worker = async () => {
      while (this.isCurrent(runId)) {
        while (this.isPaused && this.isCurrent(runId)) await new Promise(r => setTimeout(r, 1000));
        if (!this.isCurrent(runId)) return;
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

  /** Dừng cả tính năng. reason: lỗi khiến chương trình phải dừng (vd lỗi tạo video Muse). */
  stop(reason = null) {
    if (!this.isRunning) return;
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
    return { running: this.isRunning, paused: this.isPaused, stopReason: this.stopReason };
  }
}

module.exports = { FeatureRunner, StopError };
