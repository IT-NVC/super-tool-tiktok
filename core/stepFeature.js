// Tính năng chạy theo các BƯỚC có phần trăm (cách thiết lập của tool-ai-sale), dùng chung cho Video Sale và Video Review.
// Mỗi sản phẩm có product.steps = { <key>: pending|waiting|running|done|skipped|failed } và product.progress (0-100).
// Lớp con khai báo: STEPS [{ key, label, tool, start, done }], STEP_STAGE { key: stage }, isStepDone(product, key),
// saveState(), onRetry(product, key).
// Bước video: VIDEO_STEP + VIDEO_OPTIONS (chọn công cụ tạo video, phần lõi ở core/videoChoice.js).
const { FeatureRunner, StopError } = require('./featureRunner');
const { withVideoChoice } = require('./videoChoice');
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

  /** 1 bước: bỏ qua nếu đã có trên đĩa; chờ tới lượt trên stage (gối đầu); thử lại nếu lỗi (trừ bước video Muse). */
  async doStep(product, runId, key, fn, { retry = true } = {}) {
    this.checkRun(runId);
    if (this.isStepDone(product, key)) {
      this.setStep(product, key, 'skipped');
      return;
    }
    this.setStep(product, key, 'waiting');
    await this.withStage(this.STEP_STAGE[key], async () => {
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
    });
  }

  /** Lỗi / dừng của 1 sản phẩm. Lỗi tạo video (Muse hoặc Flow) → trả về và dừng cả chương trình (tính năng này). */
  handleProductError(product, err, runId) {
    if (err.stopped || !this.isCurrent(runId)) {
      if (product.status && !/_DONE$|COMPLETED/.test(product.status)) {
        product.status = 'STOPPED';
        product.error = this.stopReason ? 'Dừng vì lỗi tạo video' : 'Đã dừng';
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
      this.stop(`"${product.name}": ${err.message}`);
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
