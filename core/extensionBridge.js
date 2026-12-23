// Cầu nối tới Chrome Extension (dùng chung cho cả 2 tính năng, 1 WebSocket).
// - Lệnh gửi đi có commandId, extension xác nhận ngay (COMMAND_ACK); không có xác nhận thì đánh thức extension và gửi
//   lại (cơ chế chạy nền của tool-ai-review: service worker MV3 có thể bị Chrome cho ngủ).
// - Mọi sự kiện extension gửi về mang jobId; tính năng chờ theo jobId.
const EventEmitter = require('events');

class ExtensionBridge extends EventEmitter {
  constructor(logger) {
    super();
    this.setMaxListeners(200);
    this.logger = logger;
    this.socket = null;
    this.version = null;
    this.jobFeature = new Map(); // jobId -> feature, để log của extension về đúng tab
    // jobId -> socket của extension đã xác nhận nhận job. Lệnh gửi lại (chưa thấy xác nhận) có thể tới 1 extension
    // khác: kết quả của job chỉ nhận từ extension đang làm nó, không để bản kia báo lỗi / kết quả thay.
    this.jobSocket = new Map();
  }

  setSocket(ws, version) {
    this.socket = ws;
    if (version) this.version = version;
    this.emit('connection', this.isConnected());
  }

  isConnected() {
    return !!(this.socket && this.socket.readyState === 1);
  }

  featureOf(jobId) {
    return this.jobFeature.get(jobId) || null;
  }

  // Tin nhắn từ extension (đã parse)
  handleMessage(msg, ws = null) {
    if (msg.type === 'COMMAND_ACK') {
      this.emit(`ack_${msg.commandId}`, ws);
      return;
    }
    if (msg.jobId && msg.type) {
      const owner = this.jobSocket.get(msg.jobId);
      if (owner && ws && owner !== ws) {
        this.logger.warn(`Bỏ qua ${msg.type} của job ${msg.jobId} từ 1 Chrome Extension khác (job đang do extension đầu tiên nhận làm).`);
        return;
      }
      this.emit(`${msg.jobId}:${msg.type}`, msg);
    }
  }

  /**
   * Gửi lệnh tới extension, chờ extension xác nhận đã nhận. isAlive(): false thì bỏ (tính năng đã dừng).
   */
  async send(action, payload, { feature, isAlive = () => true, attempts = 6, ackTimeoutMs = 4000 } = {}) {
    if (payload && payload.jobId && feature) this.jobFeature.set(payload.jobId, feature);
    if (this.jobFeature.size > 500) this.jobFeature.delete(this.jobFeature.keys().next().value);
    const commandId = `cmd_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
    const data = JSON.stringify({ action, commandId, payload });
    for (let attempt = 1; attempt <= attempts; attempt++) {
      if (!isAlive()) throw Object.assign(new Error('Đã dừng tiến trình.'), { stopped: true });
      if (!this.isConnected()) {
        this.logger.warn(`Chrome Extension chưa kết nối, chờ để gửi lệnh ${action} (lần ${attempt}/${attempts})...`);
        this.emit('wake');
        await new Promise(resolve => {
          const start = Date.now();
          const t = setInterval(() => {
            if (this.isConnected() || Date.now() - start > 3000) { clearInterval(t); resolve(); }
          }, 300);
        });
      }
      if (this.isConnected()) {
        try { this.socket.send(data); } catch (e) { this.logger.warn(`Không gửi được tới extension: ${e.message}`); }
      }
      const acked = await new Promise(resolve => {
        const onAck = ws => {
          clearTimeout(timer);
          if (payload && payload.jobId && ws && !this.jobSocket.has(payload.jobId)) {
            this.jobSocket.set(payload.jobId, ws);
            if (this.jobSocket.size > 500) this.jobSocket.delete(this.jobSocket.keys().next().value);
          }
          resolve(true);
        };
        const timer = setTimeout(() => { this.removeListener(`ack_${commandId}`, onAck); resolve(false); }, ackTimeoutMs);
        this.once(`ack_${commandId}`, onAck);
      });
      if (acked) return;
      if (attempt < attempts) {
        this.logger.warn(`Extension chưa xác nhận lệnh ${action}, đánh thức và gửi lại (lần ${attempt + 1}/${attempts})...`);
        this.emit('wake');
        const s = this.socket;
        if (s) {
          try { s.ping(); } catch (e) {
            try { s.terminate(); } catch (_) {}
            if (this.socket === s) this.socket = null;
          }
        }
        await new Promise(r => setTimeout(r, 1000));
      }
    }
    throw new Error(`Chrome Extension không nhận lệnh ${action} sau ${attempts} lần gửi. Kiểm tra extension (chrome://extensions → Tải lại) rồi chạy lại.`);
  }

  /**
   * Chờ sự kiện okType / failType của jobId. addCancel(fn): đăng ký hàm huỷ với tính năng (stop() gọi nó).
   */
  waitFor(jobId, okType, failType, timeoutMs, addCancel) {
    let abort = () => {};
    const promise = new Promise((resolve, reject) => {
      let removeCancel = () => {};
      const cleanup = () => {
        clearTimeout(timer);
        this.removeListener(`${jobId}:${okType}`, onOk);
        this.removeListener(`${jobId}:${failType}`, onFail);
        removeCancel();
      };
      const onOk = msg => { cleanup(); resolve(msg); };
      const onFail = msg => { cleanup(); reject(new Error(msg.error || 'Lỗi trong Chrome Extension')); };
      const timer = setTimeout(() => {
        cleanup();
        reject(new Error(`Quá thời gian chờ (${Math.round(timeoutMs / 1000)}s) phản hồi từ Chrome Extension.`));
      }, timeoutMs);
      this.once(`${jobId}:${okType}`, onOk);
      this.once(`${jobId}:${failType}`, onFail);
      abort = err => { cleanup(); reject(err); };
      if (addCancel) {
        removeCancel = addCancel(() => {
          cleanup();
          reject(Object.assign(new Error('Đã dừng tiến trình.'), { stopped: true }));
          this.cancelJob(jobId);
        });
      }
    });
    promise.abort = err => abort(err);
    return promise;
  }

  /** Gửi lệnh rồi chờ kết quả của job (đăng ký chờ trước khi gửi để không lỡ kết quả). */
  async runJob(action, payload, okType, failType, timeoutMs, { feature, isAlive, addCancel }) {
    const wait = this.waitFor(payload.jobId, okType, failType, timeoutMs, addCancel);
    wait.catch(() => {});
    try {
      await this.send(action, { ...payload, feature }, { feature, isAlive });
    } catch (e) {
      wait.abort(e);
      throw e;
    }
    return wait;
  }

  // Bảo extension bỏ job (đóng cửa sổ của job)
  cancelJob(jobId) {
    if (!this.isConnected()) return;
    try { this.socket.send(JSON.stringify({ action: 'CANCEL_JOB', payload: { jobId } })); } catch (e) {}
  }
}

module.exports = ExtensionBridge;
