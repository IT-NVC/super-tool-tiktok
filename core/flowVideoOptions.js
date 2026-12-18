// Lựa chọn "Google Flow" cho bước video — dùng chung cho mọi tính năng (Video Sale, Video Review, ...).
// Khớp bảng cài đặt video của Flow:
//   Video → [Khung hình | Thành phần] → [16:9 | 9:16] → model (Veo 3.1 - Lite, Omni 1.2 Flash)
//   → với Omni: [360p | 720p] + Độ dài (thanh trượt, giây) → x1 (tool luôn tạo 1 video / cảnh)
// Tỉ lệ khung theo ảnh của tính năng (9:16) để ghép video không bị lệch; số lượng luôn x1 để mỗi cảnh đúng 1 video.
// Extension đặt các cài đặt này: chrome_extension/flow_video_settings.js.

const FLOW_MODELS = ['Veo 3.1 - Lite', 'Omni 1.2 Flash'];
const DEFAULT_SECONDS = 8;

// Model có chọn độ phân giải + độ dài trong Flow (Veo 3.1 - Lite luôn 720p, 8 giây)
const hasDurationControl = model => /omni/i.test(String(model || ''));

/** Các cài đặt riêng của Flow, hiện cạnh ô chọn model. */
function flowVideoSettings() {
  return [
    {
      key: 'flow_video_mode', label: 'Chế độ', type: 'select', default: 'frames',
      options: [['frames', 'Khung hình (ảnh làm khung bắt đầu)'], ['ingredients', 'Thành phần (ảnh làm thành phần)']]
    },
    {
      key: 'flow_video_resolution', label: 'Độ phân giải', type: 'select', default: '720p',
      options: [['720p', '720p'], ['360p', '360p']],
      showIf: ({ model }) => hasDurationControl(model)
    },
    {
      key: 'flow_video_seconds', label: 'Độ dài (giây)', type: 'number', default: DEFAULT_SECONDS, min: 2, max: 15, step: 1,
      help: 'Flow giới hạn trong khoảng của thanh trượt; lời thoại ChatGPT viết vừa độ dài này.',
      showIf: ({ model }) => hasDurationControl(model)
    }
  ];
}

/**
 * Tạo lựa chọn "Google Flow" cho 1 tính năng.
 * modelKey / listKey: tên cài đặt model của tính năng; run: hàm tạo video của tính năng; extra: cờ riêng của tính năng.
 */
function flowVideoOption({ id = 'flow', label = 'Google Flow', hint = '', modelKey, listKey, run, ...extra }) {
  return {
    id, engine: 'flow', label, hint,
    model: { key: modelKey, listKey, defaults: FLOW_MODELS },
    settings: flowVideoSettings(),
    // Độ dài 1 clip: theo thanh "Độ dài" khi model có, không thì 8 giây
    clipSeconds: cfg => (hasDurationControl(cfg[modelKey] || FLOW_MODELS[0]) ? Number(cfg.flow_video_seconds) || DEFAULT_SECONDS : DEFAULT_SECONDS),
    run,
    ...extra
  };
}

/** Phần cài đặt gửi cho extension trong job video Flow: { mode, resolution, seconds }. */
function flowVideoPayload(feature) {
  const v = feature.videoSettingValues();
  const model = feature.videoModel();
  const timed = hasDurationControl(model);
  return {
    mode: v.flow_video_mode === 'ingredients' ? 'ingredients' : 'frames',
    resolution: timed ? v.flow_video_resolution : null,
    seconds: timed ? feature.videoClipSeconds() : null
  };
}

module.exports = { FLOW_MODELS, flowVideoOption, flowVideoSettings, flowVideoPayload, hasDurationControl };
