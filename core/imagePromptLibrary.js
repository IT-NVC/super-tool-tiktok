// Thư viện "Prompt tạo ảnh nhân vật" (phần lõi, dùng chung cho mọi tính năng).
//   settings.image_prompts: [{ id, name, prompt }]   — mỗi mục là 1 prompt ĐẦY ĐỦ (nhân vật + bối cảnh...)
//   config.default_image_prompt: '' (prompt gốc của tính năng) | id | ROTATE (xoay vòng theo thứ tự sản phẩm)
//   config.product_image_prompts[slug]: '' (theo mặc định) | BUILTIN (prompt gốc) | id
// Tính năng tự quyết định dùng prompt thế nào: Video Sale thay hẳn prompt gửi Google Flow, Video Review đưa cho ChatGPT
// làm mô tả nhân vật + bối cảnh bắt buộc khi viết kịch bản.

const ROTATE = '__rotate__';
const BUILTIN = 'builtin';

/** Các prompt hợp lệ (có id, tên và nội dung). */
function listPrompts(settings) {
  const list = (settings && settings.image_prompts) || [];
  return Array.isArray(list) ? list.filter(c => c && c.id && String(c.name || '').trim() && String(c.prompt || '').trim()) : [];
}

/** Kiểm tra + chuẩn hoá danh sách người dùng gửi lên. */
function normalizePrompts(list) {
  if (!Array.isArray(list)) throw new Error('Danh sách prompt ảnh không hợp lệ');
  const ids = new Set();
  return list.map((c, i) => {
    const name = String((c && c.name) || '').trim();
    const prompt = String((c && c.prompt) || '').trim();
    if (!name) throw new Error(`Prompt ảnh thứ ${i + 1} chưa có tên`);
    if (!prompt) throw new Error(`Prompt ảnh "${name}" chưa có nội dung`);
    let id = String((c && c.id) || '').trim().replace(/[^\w-]/g, '') || `img_${Date.now().toString(36)}_${i}`;
    while (ids.has(id) || id === ROTATE || id === BUILTIN) id += '_';
    ids.add(id);
    return { id, name, prompt };
  });
}

const methods = {
  imagePromptLibrary() {
    return listPrompts(this.getSettings ? this.getSettings() : {});
  },

  /** Lựa chọn đã lưu của sản phẩm ('' = theo mặc định). */
  productImagePromptChoice(product) {
    const map = this.config.product_image_prompts || {};
    return (product && map[product.slug]) || '';
  },

  /** Prompt dùng cho sản phẩm: { id, name, prompt, source: 'product'|'default'|'rotate' } hoặc null (= prompt gốc). */
  imagePromptFor(product) {
    const list = this.imagePromptLibrary();
    if (!list.length || !product) return null;
    const own = this.productImagePromptChoice(product);
    if (own === BUILTIN) return null;
    const byId = id => list.find(c => c.id === id);
    if (own && byId(own)) return { ...byId(own), source: 'product' };
    const def = this.config.default_image_prompt || '';
    if (def === ROTATE) {
      const i = Math.max(0, (this.queue || []).findIndex(p => p.slug === product.slug));
      return { ...list[i % list.length], source: 'rotate' };
    }
    return byId(def) ? { ...byId(def), source: 'default' } : null;
  },

  /** Gán 1 lựa chọn ('' / BUILTIN / id) cho 1 hoặc nhiều sản phẩm → { products, patch } (lưu vào settings tính năng). */
  productImagePromptPatch(productIds, choice) {
    const ids = [...new Set(Array.isArray(productIds) ? productIds : [productIds])].filter(Boolean);
    if (!ids.length) throw new Error('Chưa chọn sản phẩm nào');
    const products = ids.map(id => {
      const p = (this.queue || []).find(x => x.id === id);
      if (!p) throw new Error('Không tìm thấy sản phẩm (hãy quét lại đầu vào)');
      return p;
    });
    const c = String(choice || '');
    if (c && c !== BUILTIN && !this.imagePromptLibrary().some(x => x.id === c)) throw new Error('Prompt ảnh không tồn tại');
    return { products, patch: { product_image_prompts: Object.fromEntries(products.map(p => [p.slug, c])) } };
  },

  /** Cho giao diện: danh sách (id, tên) + lựa chọn mặc định của tính năng. */
  imagePromptState() {
    return { list: this.imagePromptLibrary().map(({ id, name }) => ({ id, name })), default: this.config.default_image_prompt || '' };
  }
};

function withImagePromptLibrary(Base) {
  for (const [k, fn] of Object.entries(methods)) {
    if (!Object.prototype.hasOwnProperty.call(Base.prototype, k)) Base.prototype[k] = fn;
  }
  return Base;
}

module.exports = { ROTATE, BUILTIN, listPrompts, normalizePrompts, withImagePromptLibrary };
