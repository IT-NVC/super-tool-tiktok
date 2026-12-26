// Lựa chọn "MTP Video API" cho bước video — dùng chung cho mọi tính năng (Video Sale, Video Review).
// Model + độ dài + độ phân giải lưu trong cài đặt của từng tính năng (mtp_model, mtp_seconds, mtp_resolution);
// API key + giới hạn luồng là cài đặt chung (mtp/mtpClient.js). Cách gọi API cho từng cảnh: mtp/mtpVideo.js.
const { MTP_MODELS, MTP_MODEL_IDS, modelInfo, snapSeconds } = require('../mtp/mtpVideo');

const DEFAULT_SECONDS = 10;
const durationsText = () => MTP_MODEL_IDS.map(id => `${id}: ${MTP_MODELS[id].durations.join('/')}`).join('; ');

function mtpVideoSettings() {
  return [
    {
      key: 'mtp_seconds', label: 'Độ dài (giây)', type: 'number', default: DEFAULT_SECONDS, min: 3, max: 15, step: 1,
      help: `Tự làm tròn về độ dài model hỗ trợ (${durationsText()}); lời thoại viết vừa độ dài này.`
    },
    {
      key: 'mtp_resolution', label: 'Độ phân giải', type: 'select', default: '720p',
      options: [['720p', '720p'], ['1080p', '1080p']],
      showIf: ({ model }) => modelInfo(model).resolutions.length > 1
    }
  ];
}

/** Lựa chọn "MTP Video API" của 1 tính năng. run: hàm tạo video của tính năng; extra: cờ riêng của tính năng. */
function mtpVideoOption({ id = 'mtp', label = 'MTP Video API', hint = '', modelKey = 'mtp_model', run, ...extra }) {
  return {
    id, engine: 'mtp', label,
    hint: hint || 'Tạo video qua API MTP Video Studio (trừ Credits); cần API key ở Cài đặt → MTP Video API.',
    model: { key: modelKey, defaults: MTP_MODEL_IDS },
    settings: mtpVideoSettings(),
    clipSeconds: cfg => snapSeconds(cfg[modelKey] || MTP_MODEL_IDS[0], cfg.mtp_seconds ?? DEFAULT_SECONDS),
    run,
    ...extra
  };
}

/** Phần chung của lệnh tạo cho tính năng: { model, duration, resolution?, aspect_ratio }. */
function mtpRequest(feature, aspectRatio = '9:16') {
  const model = feature.videoModel() || MTP_MODEL_IDS[0];
  const v = feature.videoSettingValues();
  const info = modelInfo(model);
  const resolution = info.resolutions.includes(v.mtp_resolution) ? v.mtp_resolution : info.resolutions[0];
  return { model, duration: feature.videoClipSeconds(), ...(info.resolutions.length > 1 ? { resolution } : {}), aspect_ratio: aspectRatio };
}

module.exports = { mtpVideoOption, mtpVideoSettings, mtpRequest };
