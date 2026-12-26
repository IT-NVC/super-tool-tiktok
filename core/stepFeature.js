// Tính năng chạy theo các BƯỚC có phần trăm (cách thiết lập của tool-ai-sale), dùng chung cho Video Sale và Video Review.
// Mỗi sản phẩm có product.steps = { <key>: pending|waiting|running|done|skipped|failed } và product.progress (0-100).
// Lớp con khai báo: STEPS [{ key, label, tool, start, done }], STEP_STAGE { key: stage }, isStepDone(product, key),
// saveState(), onRetry(product, key).
// Bước video: VIDEO_STEP + VIDEO_OPTIONS (chọn công cụ tạo video, phần lõi ở core/videoChoice.js). Công cụ chạy song song
// được (Muse): bước video của các sản phẩm gối đầu chạy cùng lúc, mỗi sản phẩm 1 tài khoản riêng.
const { FeatureRunner, StopError, pipelineWorkers } = require('./featureRunner');
const { withVideoChoice } = require('./videoChoice');
const { sharedMtpClient } = require('../mtp/mtpClient');
const { withImagePromptLibrary } = require('./imagePromptLibrary');

class StepFeature extends FeatureRunner {
  emitProduct(product) {
    this.emit('product', product);
  }

  setStep(product, key, state, progress) {
    product.steps = product.steps || {};
    product.steps[key] = state;
    const def = this.STEPS.find(s => s.key === key);
    if (state === 'running') {
      product.status = `${key}_RUNNING`;
      product.currentStep = key;
      product.progress = Math.max(product.progress || 0, progress !== undefined ? progress : def.start);
    } else if (state === 'waiting') {
      product.status = `WAITING_${key}`;
      product.currentStep = key;
    } else if (state === 'done' || state === 'skipped') {
      product.status = `${key}_DONE`;
      product.progress = Math.max(product.progress || 0, def.done);
    } else if (state === 'failed') {
      product.failedStep = key;
    }
    this.emitProduct(product);
    this.saveState();
  }

  /** Bước video bằng công cụ chạy song song được (Muse): không chờ lượt, nhiều sản phẩm cùng tạo video. */
  isParallelStep(key) {
    return !!this.VIDEO_STEP && key === this.VIDEO_STEP && this.videoParallel();
  }

  /** Video tạo bằng Google Flow: mọi việc trên Flow (ảnh + video) xếp 1 hàng, mỗi lúc 1 việc. */
  flowSerial() {
    try { return this.videoEngine().id === 'flow'; } catch (e) { return false; }
  }

  /** Bước này làm trên Google Flow? (bước video khi công cụ là Flow, hoặc bước có tool 'Google Flow') */
  usesFlow(key) {
    if (this.VIDEO_STEP && key === this.VIDEO_STEP) return this.flowSerial();
    const def = (this.STEPS || []).find(s => s.key === key);
    return !!def && /google flow/i.test(def.tool || '');
  }

  /**
   * Stage (hàng chờ) của 1 bước. Khi video tạo bằng Google Flow: ảnh Flow và video Flow chung 1 hàng 'flow' (dùng chung
   * cả với tính năng khác) → Flow chỉ làm 1 việc một lúc; chỉ bước ChatGPT viết content là chạy gối đầu.
   */
  stageOf(key) {
    if (this.flowSerial() && this.usesFlow(key)) return 'flow';
    return this.STEP_STAGE[key];
  }

  /** Client MTP Video API dùng chung cả tool (test gán this.mtp để thay). */
  mtpClient() {
    if (!this.mtp) this.mtp = sharedMtpClient(() => (this.getSettings && this.getSettings()) || {});
    return this.mtp;
  }

  /** Số sản phẩm gối đầu (cài đặt chung pipeline_ahead). */
  pipelineAhead() {
    const s = (this.getSettings && this.getSettings()) || {};
    return s.pipeline_ahead ?? 2;
  }

  /** Mô tả cách chạy cho log lúc bấm Chạy. */
  pipelineDescription() {
    const n = pipelineWorkers(this.pipelineAhead());
    if (n === 1) return 'chạy tuần tự từng sản phẩm';
    if (this.flowSerial()) {
      return `chạy gối đầu ${n} sản phẩm: chỉ ChatGPT viết content chạy trước; Google Flow (ảnh + video) mỗi lúc 1 việc, tạo từng video một`;
    }
    let video = 'video mỗi lúc 1 sản phẩm';
    if (this.videoParallel() && !this.usesMuse()) {
      const max = this.mtpClient ? this.mtpClient().maxParallel() : null;
      video = `video ${this.videoEngine().label} tối đa ${n} sản phẩm cùng lúc${max ? ` (tối đa ${max} video render cùng lúc cho cả tool)` : ''}`;
    } else if (this.videoParallel()) {
      video = `video Muse tối đa ${n} sản phẩm cùng lúc, mỗi sản phẩm 1 tài khoản riêng`;
      const enabled = this.pool && this.pool.summary ? this.pool.summary().enabled : null;
      video += enabled !== null && enabled < n
        ? ` (đang bật ${enabled} tài khoản Muse: sản phẩm thứ ${enabled + 1} trở đi chờ tài khoản rảnh)`
        : ' (thiếu tài khoản rảnh thì sản phẩm sau chờ)';
    }
    return `chạy gối đầu ${n} sản phẩm: ChatGPT / ảnh mỗi bước 1 sản phẩm một lúc, ${video}`;
  }

  /** 1 bước: bỏ qua nếu đã có trên đĩa; chờ tới lượt trên stage (gối đầu); thử lại nếu lỗi (trừ bước video Muse). */
  async doStep(product, runId, key, fn, { retry = true } = {}) {
    this.checkRun(runId);
    if (this.isStepDone(product, key)) {
      this.setStep(product, key, 'skipped');
      return;
    }
    this.setStep(product, key, 'waiting');
    const stage = this.stageOf(key);
    await this.withStage(stage, async () => {
      const maxRetries = retry ? Math.max(0, Number(this.config.max_retries_per_step ?? 2)) : 0;
      let lastErr = null;
      for (let attempt = 0; attempt <= maxRetries; attempt++) {
        this.checkRun(runId);
        if (attempt > 0) {
          this.warn(`Thử lại bước ${key} cho "${product.name}" (lần ${attempt}/${maxRetries})...`, product.outputDir);
          if (this.onRetry) this.onRetry(product, key);
          await new Promise(r => setTimeout(r, 3000));
        }
        this.setStep(product, key, 'running');
        try {
          await fn();
          this.setStep(product, key, 'done');
          return;
        } catch (err) {
          if (err.stopped || !this.isCurrent(runId)) throw new StopError();
          lastErr = err;
          if (err.museKind || err.videoError) throw err; // lỗi tạo video (Muse hoặc Flow): không thử lại, dừng chương trình
          if (/vi phạm chính sách|policy violation/i.test(err.message)) break;
          this.warn(`Bước ${key} của "${product.name}" lỗi: ${err.message}`, product.outputDir);
        }
      }
      throw lastErr;
    }, { parallel: this.isParallelStep(key), shared: stage === 'flow' });
  }

  /**
   * Lỗi / dừng của 1 sản phẩm. Lỗi tạo video (Muse hoặc Flow) → dừng cả chương trình (tính năng này); sản phẩm khác
   * đang tạo video cùng lúc (Muse song song) được làm xong cảnh đang dở rồi mới dừng.
   */
  handleProductError(product, err, runId) {
    if (err.stopped || !this.isCurrent(runId)) {
      if (product.status && !/_DONE$|COMPLETED/.test(product.status)) {
        product.status = 'STOPPED';
        product.error = this.stopReason || this.stopping ? 'Dừng vì lỗi tạo video' : 'Đã dừng';
        if (product.currentStep && product.steps && product.steps[product.currentStep] !== 'done') product.steps[product.currentStep] = 'pending';
        this.emitProduct(product);
        this.saveState();
      }
      return;
    }
    product.status = 'FAILED';
    product.error = err.message;
    if (product.currentStep) this.setStep(product, product.currentStep, 'failed');
    product.status = 'FAILED';
    this.error(`"${product.name}" lỗi ở bước ${product.failedStep || product.currentStep}: ${err.message}`, product.outputDir);
    this.emitProduct(product);
    this.saveState();
    if (err.museKind || err.videoError) {
      this.notify(`${this.title} DỪNG: ${product.name}`, err.message);
      this.stopWhenIdle(`"${product.name}": ${err.message}`, this.stageOf(this.VIDEO_STEP) || 'video');
    }
  }

  markCompleted(product) {
    product.status = 'COMPLETED';
    product.progress = 100;
    product.currentStep = null;
    this.emitProduct(product);
    this.saveState();
    this.success(`🎉 Hoàn tất: "${product.name}"`, product.outputDir);
  }

  finishSummary(runId) {
    if (!this.isCurrent(runId)) return;
    const done = this.queue.filter(p => p.status === 'COMPLETED').length;
    const failed = this.queue.filter(p => p.status === 'FAILED').length;
    this.success(`🏁 ${this.title} xong: ${done}/${this.queue.length} hoàn thành${failed ? `, ${failed} lỗi` : ''}.`);
    this.notify(`${this.title} đã chạy xong`, `${done}/${this.queue.length} video hoàn thành${failed ? `, ${failed} lỗi` : ''}`);
  }

  extJob(action, payload, okType, failType, timeoutMs, runId) {
    return this.bridge.runJob(action, payload, okType, failType, timeoutMs, {
      feature: this.feature, isAlive: () => this.isCurrent(runId), addCancel: fn => this.addCancel(fn)
    });
  }
}

withVideoChoice(StepFeature);
withImagePromptLibrary(StepFeature);

module.exports = { StepFeature, StopError };
