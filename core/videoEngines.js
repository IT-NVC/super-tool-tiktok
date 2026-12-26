// CÔNG CỤ TẠO VIDEO (engine) dùng chung cho mọi tính năng.
//
// Mỗi engine mô tả MỘT công cụ (Muse AI, Google Flow, ...) và những gì nó cần để chạy. Cách gọi công cụ cho từng
// loại content nằm ở tính năng (lựa chọn video của tính năng, xem core/videoChoice.js), vì mỗi loại content gửi
// prompt / ảnh / số cảnh khác nhau.
//
// Thêm 1 công cụ mới:
//   1. registerEngine({ id, label, needs: [...], clipSeconds }) ở đây (hoặc trong module của công cụ).
//   2. Trong tính năng muốn dùng nó: thêm 1 lựa chọn vào VIDEO_OPTIONS với engine: '<id>' và hàm run().
//   Giao diện (ô "Tạo video bằng"), kiểm tra trước khi chạy, khoá theo lượt chạy và dừng khi lỗi đều tự có.
//
// needs: điều kiện để chạy, kiểm tra khi bấm Chạy:
//   'museAccount' — cần ít nhất 1 tài khoản Muse dùng được (pool tài khoản)
//   'extension'   — cần Chrome Extension đang kết nối
//   'mtpKey'      — cần API key MTP Video Studio (cài đặt chung mtp_api_key)
// parallel: true → bước video của nhiều sản phẩm gối đầu chạy CÙNG LÚC (công cụ tự giới hạn, vd Muse: mỗi sản phẩm
//   1 tài khoản riêng, hết tài khoản rảnh thì sản phẩm sau chờ). false (mặc định) → mỗi lúc 1 sản phẩm tạo video.
const ENGINES = new Map();

function registerEngine(def) {
  if (!def || !def.id || !def.label) throw new Error('Engine cần id và label.');
  ENGINES.set(def.id, { needs: [], clipSeconds: null, parallel: false, ...def });
  return ENGINES.get(def.id);
}

function getEngine(id) {
  const e = ENGINES.get(id);
  if (!e) throw new Error(`Không có công cụ tạo video "${id}".`);
  return e;
}

function listEngines() {
  return [...ENGINES.values()];
}

// Điều kiện của engine → lỗi rõ ràng cho người dùng, hoặc null nếu chạy được
const NEED_CHECKS = {
  museAccount: ({ pool }) => (pool && pool.hasCandidate()
    ? null
    : `Không có tài khoản Muse nào dùng được để tạo video:\n${pool ? pool.describeUnavailable() : 'chưa cấu hình pool tài khoản'}`),
  extension: ({ bridge }) => (bridge && bridge.isConnected()
    ? null
    : 'Chrome Extension chưa kết nối! Cài và bật extension "Super Tool TikTok Bridge" trên Chrome trước.'),
  mtpKey: ({ settings }) => (settings && String(settings.mtp_api_key || '').trim()
    ? null
    : 'Chưa nhập API key MTP Video Studio: Cài đặt → MTP Video API → API key (mtp_live_...).')
};

function checkNeeds(engine, ctx) {
  for (const need of engine.needs) {
    const check = NEED_CHECKS[need];
    const problem = check ? check(ctx) : `Engine "${engine.id}" cần "${need}" nhưng chưa có cách kiểm tra điều kiện này.`;
    if (problem) return problem;
  }
  return null;
}

registerEngine({ id: 'muse', label: 'Muse AI', needs: ['museAccount'], clipSeconds: 10, parallel: true });
registerEngine({ id: 'flow', label: 'Google Flow', needs: ['extension'], clipSeconds: 8 });
// MTP Video Studio (API bên thứ 3): nhiều sản phẩm cùng tạo video, client giới hạn số video render cùng lúc
registerEngine({ id: 'mtp', label: 'MTP Video API', needs: ['mtpKey'], clipSeconds: 10, parallel: true });

module.exports = { registerEngine, getEngine, listEngines, checkNeeds, NEED_CHECKS };
