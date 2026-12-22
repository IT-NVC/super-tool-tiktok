// "Model nhân vật" của Video Review: thư viện nhiều ảnh người mẫu (reviewer) tải lên trong Cài đặt, mỗi sản phẩm chọn 1.
//   review.reviewer_models: [{ id, name, path }]   — path tương đối thư mục tool (uploads/reviewers/<id>.png)
//   review.default_reviewer_model: '' (ảnh người mẫu trong thư mục sản phẩm, như cũ) | id | ROTATE (xoay vòng theo thứ tự sản phẩm)
//   review.product_reviewer_models[slug]: '' (theo mặc định) | FOLDER (ảnh trong thư mục sản phẩm) | id
// Ảnh model được gửi kèm (ugc_ref_reviewer) cho ChatGPT ở B1 kịch bản và Google Flow ở B2 ảnh / video Flow.
// Cài đặt cũ "Dùng 1 người review cho mọi sản phẩm" (use_global_reviewer + global_reviewer_path) được chuyển thành
// 1 model trong thư viện và đặt làm mặc định (migrateLegacyReviewer, chạy 1 lần khi khởi động server).
const fs = require('fs');
const path = require('path');

const ROTATE = '__rotate__';
const FOLDER = 'folder';
const IMAGE_TYPES = { '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.webp': 'image/webp' };
const UPLOAD_DIR = 'uploads/reviewers';

/** Các model hợp lệ (có id, tên và đường dẫn ảnh). */
function listModels(cfg) {
  const list = (cfg && cfg.reviewer_models) || [];
  return Array.isArray(list) ? list.filter(m => m && m.id && String(m.name || '').trim() && m.path) : [];
}

function newModelId(taken = []) {
  let id;
  do id = `rv_${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`; while (taken.includes(id));
  return id;
}

/** Đuôi file ảnh hợp lệ từ tên file / kiểu MIME, hoặc null (không phải PNG / JPG / WEBP). */
function imageExt(originalName, mimeType) {
  const ext = path.extname(String(originalName || '')).toLowerCase();
  if (IMAGE_TYPES[ext]) return ext === '.jpeg' ? '.jpg' : ext;
  const byMime = Object.keys(IMAGE_TYPES).find(e => IMAGE_TYPES[e] === mimeType);
  return byMime ? (byMime === '.jpeg' ? '.jpg' : byMime) : null;
}

/** Tên model mặc định từ tên file ảnh. */
function nameFromFile(originalName) {
  return path.parse(String(originalName || '')).name.replace(/[_]+/g, ' ').trim().slice(0, 60) || 'Model';
}

/**
 * Cài đặt cũ "Ảnh người review" (global_reviewer_path) → 1 model trong thư viện; nếu đang bật "Dùng 1 người review cho mọi
 * sản phẩm" (use_global_reviewer) thì model đó thành model mặc định. Trả về patch cho settings.review, hoặc null nếu không
 * cần đổi gì (đã chuyển rồi: 2 khoá cũ bị xoá trắng).
 */
function migrateLegacyReviewer(cfg, root) {
  if (!cfg || (!cfg.use_global_reviewer && !cfg.global_reviewer_path)) return null;
  const patch = { use_global_reviewer: false, global_reviewer_path: '' };
  const rel = cfg.global_reviewer_path;
  if (rel && fs.existsSync(path.resolve(root, rel))) {
    const list = listModels(cfg);
    let model = list.find(m => path.resolve(root, m.path) === path.resolve(root, rel));
    if (!model) {
      model = { id: newModelId(list.map(m => m.id)), name: 'Người review chung', path: rel };
      patch.reviewer_models = [...list, model];
    }
    if (cfg.use_global_reviewer && !cfg.default_reviewer_model) patch.default_reviewer_model = model.id;
  }
  return patch;
}

const methods = {
  reviewerModels() {
    return listModels(this.config);
  },

  /** Lựa chọn đã lưu của sản phẩm ('' = theo mặc định). */
  productReviewerChoice(product) {
    const map = this.config.product_reviewer_models || {};
    return (product && map[product.slug]) || '';
  },

  /**
   * Ảnh người mẫu cho sản phẩm: { id, name, path (tuyệt đối), source: 'product'|'default'|'rotate'|'folder' } hoặc null.
   * Chọn riêng > mặc định / xoay vòng > ảnh người mẫu trong thư mục sản phẩm. Chọn riêng FOLDER: chỉ dùng ảnh trong thư mục.
   */
  reviewerFor(product) {
    if (!product) return null;
    const list = this.reviewerModels();
    const byId = id => list.find(m => m.id === id);
    const model = (m, source) => ({ id: m.id, name: m.name, path: this.resolve(m.path), source });
    const own = this.productReviewerChoice(product);
    if (own !== FOLDER) {
      if (own && byId(own)) return model(byId(own), 'product');
      const def = this.config.default_reviewer_model || '';
      if (def === ROTATE && list.length) {
        const i = Math.max(0, (this.queue || []).findIndex(p => p.slug === product.slug));
        return model(list[i % list.length], 'rotate');
      }
      if (def && byId(def)) return model(byId(def), 'default');
    }
    return product.reviewerPath ? { id: '', name: path.basename(product.reviewerPath), path: product.reviewerPath, source: 'folder' } : null;
  },

  /** Gán 1 lựa chọn ('' / FOLDER / id) cho 1 hoặc nhiều sản phẩm → { products, patch } (lưu vào settings.review). */
  productReviewerPatch(productIds, choice) {
    const ids = [...new Set(Array.isArray(productIds) ? productIds : [productIds])].filter(Boolean);
    if (!ids.length) throw new Error('Chưa chọn sản phẩm nào');
    const products = ids.map(id => {
      const p = (this.queue || []).find(x => x.id === id);
      if (!p) throw new Error('Không tìm thấy sản phẩm (hãy quét lại đầu vào)');
      return p;
    });
    const c = String(choice || '');
    if (c && c !== FOLDER && !this.reviewerModels().some(m => m.id === c)) throw new Error('Model nhân vật không tồn tại');
    return { products, patch: { product_reviewer_models: Object.fromEntries(products.map(p => [p.slug, c])) } };
  },

  /** Cho giao diện: model đang dùng của 1 sản phẩm (không lộ đường dẫn trên máy). */
  publicReviewer(product) {
    const rv = this.reviewerFor(product);
    return { choice: this.productReviewerChoice(product), id: rv ? rv.id : '', name: rv ? rv.name : '', source: rv ? rv.source : '' };
  }
};

function withReviewerModels(Base) {
  for (const [k, fn] of Object.entries(methods)) {
    if (!Object.prototype.hasOwnProperty.call(Base.prototype, k)) Base.prototype[k] = fn;
  }
  return Base;
}

module.exports = { ROTATE, FOLDER, UPLOAD_DIR, IMAGE_TYPES, listModels, newModelId, imageExt, nameFromFile, migrateLegacyReviewer, withReviewerModels };
