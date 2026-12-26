// CHỌN CÔNG CỤ TẠO VIDEO — phần lõi dùng chung, gắn vào StepFeature (mọi tính năng có bước video).
//
// Tính năng khai báo:
//   this.VIDEO_STEP = 'VIDEO'            bước video (nhãn công cụ của bước này đổi theo lựa chọn)
//   this.VIDEO_OPTIONS = [{
//     id: 'museai',                      giá trị lưu ở cài đặt <feature>.video_provider
//     engine: 'muse',                    công cụ trong core/videoEngines.js
//     label: 'Muse AI (nhiều tài khoản)',  chữ trên ô chọn
//     hint: '10 giây/clip',              (tuỳ chọn) dòng giải thích cạnh ô chọn
//     clipSeconds: cfg => 10,            (tuỳ chọn) độ dài 1 clip; mặc định theo engine
//     model: { key, listKey, defaults }, (tuỳ chọn) ô chọn model: cài đặt <key>, danh sách ở <listKey> hoặc defaults
//     settings: [{ key, label, type: 'select'|'number', default, options: [[value, label]], min, max, step, help,
//                  showIf: ({ model, cfg }) => bool }]   (tuỳ chọn) cài đặt riêng của công cụ, hiện cạnh ô model
//     run: async function (product, runId) {...}   tạo video (this = tính năng)
//     ...                                (tuỳ chọn) cờ riêng của tính năng, đọc qua this.videoOption()
//   }, ...]                              lựa chọn đầu tiên là mặc định
//
// Lõi lo: đọc lựa chọn từ cài đặt, khoá lựa chọn trong 1 lượt chạy, kiểm tra điều kiện engine khi bấm Chạy,
// chạy bước video (lỗi gì cũng đánh dấu là lỗi tạo video → không thử lại, dừng tính năng), mô tả cho giao diện,
// kiểm tra lựa chọn người dùng gửi lên.
const { getEngine, checkNeeds } = require('./videoEngines');

const SETTING_KEY = 'video_provider';

const videoChoice = {
  videoOptions() {
    if (!Array.isArray(this.VIDEO_OPTIONS) || !this.VIDEO_OPTIONS.length) throw new Error(`${this.title}: chưa khai báo VIDEO_OPTIONS.`);
    return this.VIDEO_OPTIONS;
  },

  /** Cài đặt thô của tính năng (không qua getter config, vì config có thể đọc lại lựa chọn video). */
  rawConfig() {
    return (this.getConfig && this.getConfig()) || {};
  },

  /** Lựa chọn đang dùng. Trong 1 lượt chạy luôn là lựa chọn lúc bấm Chạy, dù cài đặt có đổi. */
  videoOption() {
    const options = this.videoOptions();
    if (this.isRunning && this.lockedVideoOption) return this.lockedVideoOption;
    const want = this.rawConfig()[SETTING_KEY];
    return options.find(o => o.id === want) || options[0];
  },

  videoProvider() { return this.videoOption().id; },
  videoEngine() { return getEngine(this.videoOption().engine); },
  usesEngine(id) { return this.videoOption().engine === id; },
  usesMuse() { return this.usesEngine('muse'); },
  /** Bước video của nhiều sản phẩm chạy cùng lúc được không (Muse: mỗi sản phẩm 1 tài khoản riêng). */
  videoParallel() { return !!this.videoEngine().parallel; },

  videoClipSeconds() {
    const opt = this.videoOption();
    if (typeof opt.clipSeconds === 'function') return opt.clipSeconds(this.rawConfig());
    return opt.clipSeconds || this.videoEngine().clipSeconds;
  },

  videoModel() {
    const opt = this.videoOption();
    if (!opt.model) return '';
    const cfg = this.rawConfig();
    return cfg[opt.model.key] || this.videoModelList(opt)[0] || '';
  },

  videoModelList(opt) {
    const cfg = this.rawConfig();
    const list = opt.model.listKey && Array.isArray(cfg[opt.model.listKey]) && cfg[opt.model.listKey].length ? cfg[opt.model.listKey] : opt.model.defaults;
    return list || [];
  },

  /** Giá trị các cài đặt riêng của lựa chọn hiện tại (mặc định nếu chưa đặt). */
  videoSettingValues(opt = this.videoOption()) {
    const cfg = this.rawConfig();
    const out = {};
    for (const s of opt.settings || []) out[s.key] = cfg[s.key] !== undefined && cfg[s.key] !== '' ? cfg[s.key] : s.default;
    return out;
  },

  /** Mô tả ngắn cho log, vd "Google Flow (Veo 3.1 - Fast)". */
  videoDescription() {
    const model = this.videoModel();
    return `${this.videoEngine().label}${model ? ` (${model})` : ''}`;
  },

  /** Các bước, với nhãn công cụ của bước video theo lựa chọn hiện tại. */
  steps() {
    const tool = this.videoEngine().label;
    return this.STEPS.map(s => (s.key === this.VIDEO_STEP ? { ...s, tool } : s));
  },

  /** Gọi trong validateStart(): điều kiện của công cụ đã chọn (tài khoản Muse, extension...). */
  checkVideoReady() {
    const problem = checkNeeds(this.videoEngine(), { pool: this.pool, bridge: this.bridge, settings: this.getSettings ? this.getSettings() : {} });
    if (problem) throw new Error(problem);
  },

  /** Khoá lựa chọn cho lượt chạy sắp bắt đầu. Gọi ngay trước this.start(...). */
  lockVideoChoice() {
    this.lockedVideoOption = null;
    this.lockedVideoOption = this.videoOption();
    return this.lockedVideoOption;
  },

  /** Chạy bước video bằng công cụ đã chọn. Mọi lỗi (trừ khi bị dừng) là lỗi tạo video: không thử lại, dừng tính năng. */
  async runVideo(product, runId) {
    const opt = this.videoOption();
    try {
      await opt.run.call(this, product, runId);
    } catch (err) {
      if (!err.stopped && !err.museKind) err.videoError = true;
      throw err;
    }
  },

  /** Cho giao diện: các lựa chọn, lựa chọn hiện tại, có khoá không (đang chạy). */
  videoState() {
    const current = this.videoOption();
    return {
      setting: SETTING_KEY,
      selected: current.id,
      locked: !!this.isRunning,
      options: this.videoOptions().map(o => {
        const engine = getEngine(o.engine);
        return {
          id: o.id,
          label: o.label,
          hint: o.hint || '',
          engine: engine.id,
          engineLabel: engine.label,
          needs: engine.needs,
          model: o.model ? { key: o.model.key, options: this.videoModelList(o), value: this.rawConfig()[o.model.key] || this.videoModelList(o)[0] || '' } : null,
          settings: this.videoSettingsState(o)
        };
      })
    };
  },

  videoSettingsState(opt) {
    const cfg = this.rawConfig();
    const model = opt.model ? (cfg[opt.model.key] || this.videoModelList(opt)[0] || '') : '';
    const values = this.videoSettingValues(opt);
    return (opt.settings || []).map(s => ({
      key: s.key, label: s.label, type: s.type, help: s.help || '',
      options: s.options || null, min: s.min ?? null, max: s.max ?? null, step: s.step ?? null,
      value: values[s.key],
      visible: s.showIf ? !!s.showIf({ model, cfg }) : true
    }));
  },

  /** Kiểm tra 1 giá trị cài đặt riêng → giá trị đã chuẩn hoá. */
  checkVideoSetting(opt, key, value) {
    const def = (opt.settings || []).find(s => s.key === key);
    if (!def) throw new Error(`"${opt.label}" không có cài đặt "${key}".`);
    if (def.type === 'number') {
      const n = Number(value);
      if (!Number.isFinite(n)) throw new Error(`${def.label}: phải là số.`);
      if ((def.min != null && n < def.min) || (def.max != null && n > def.max)) throw new Error(`${def.label}: phải từ ${def.min} đến ${def.max}.`);
      return n;
    }
    if (def.type === 'select' && !(def.options || []).some(([v]) => v === value)) throw new Error(`${def.label}: giá trị "${value}" không hợp lệ.`);
    return value;
  },

  /**
   * Kiểm tra lựa chọn người dùng gửi lên ({ id, model, settings: { key: value } }) → phần cài đặt cần lưu cho tính
   * năng này. Không cho đổi công cụ / model / cài đặt của công cụ đang dùng khi đang chạy.
   */
  videoChoicePatch({ id, model, settings } = {}) {
    const patch = {};
    const opt = id ? this.videoOptions().find(o => o.id === id) : this.videoOption();
    if (!opt) throw new Error(`Lựa chọn tạo video không hợp lệ: "${id}".`);
    if (id && id !== this.videoProvider() && this.isRunning) throw new Error(`${this.title} đang chạy: dừng trước khi đổi công cụ tạo video.`);
    if (id) patch[SETTING_KEY] = id;
    if (model !== undefined && model !== null && model !== '') {
      if (!opt.model) throw new Error(`"${opt.label}" không có lựa chọn model.`);
      if (this.isRunning && opt === this.videoOption()) throw new Error(`${this.title} đang chạy: dừng trước khi đổi model video.`);
      patch[opt.model.key] = String(model);
    }
    if (settings && typeof settings === 'object') {
      const keys = Object.keys(settings);
      if (keys.length && this.isRunning && opt === this.videoOption()) throw new Error(`${this.title} đang chạy: dừng trước khi đổi cài đặt video.`);
      for (const key of keys) patch[key] = this.checkVideoSetting(opt, key, settings[key]);
    }
    return patch;
  }
};

/** Gắn các hàm chọn công cụ video vào 1 lớp tính năng. */
function withVideoChoice(Base) {
  for (const [name, fn] of Object.entries(videoChoice)) {
    if (!Object.prototype.hasOwnProperty.call(Base.prototype, name)) Base.prototype[name] = fn;
  }
  return Base;
}

module.exports = { withVideoChoice, videoChoice, SETTING_KEY };
