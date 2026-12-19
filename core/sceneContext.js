// Bối cảnh (phần lõi, dùng chung cho mọi tính năng): thư viện bối cảnh ở Cài đặt → "Bối cảnh" (settings.scene_contexts:
// [{ id, name, prompt }]), mỗi tính năng có bối cảnh mặc định (config.default_context: '' = không dùng, id, hoặc
// ROTATE = xoay vòng theo thứ tự sản phẩm) và từng sản phẩm có thể chọn riêng (config.product_contexts[slug]:
// '' = theo mặc định, NONE = không dùng, id). Bối cảnh được ghép vào prompt tạo ảnh (và kịch bản nếu tính năng cần).

const ROTATE = '__rotate__';
const NONE = 'none';

/** Thư viện bối cảnh hợp lệ (có id, tên và mô tả). */
function listContexts(settings) {
  const list = (settings && settings.scene_contexts) || [];
  return Array.isArray(list) ? list.filter(c => c && c.id && String(c.name || '').trim() && String(c.prompt || '').trim()) : [];
}

/** Kiểm tra + chuẩn hoá thư viện người dùng gửi lên. */
function normalizeContexts(list) {
  if (!Array.isArray(list)) throw new Error('Danh sách bối cảnh không hợp lệ');
  const ids = new Set();
  return list.map((c, i) => {
    const name = String((c && c.name) || '').trim();
    const prompt = String((c && c.prompt) || '').trim();
    if (!name) throw new Error(`Bối cảnh thứ ${i + 1} chưa có tên`);
    if (!prompt) throw new Error(`Bối cảnh "${name}" chưa có mô tả`);
    let id = String((c && c.id) || '').trim().replace(/[^\w-]/g, '') || `ctx_${Date.now().toString(36)}_${i}`;
    while (ids.has(id) || id === ROTATE || id === NONE) id += '_';
    ids.add(id);
    return { id, name, prompt };
  });
}

/** Câu ghép vào prompt ảnh: ưu tiên hơn mô tả bối cảnh có sẵn trong prompt. */
function contextInstruction(ctx) {
  return ctx ? `BỐI CẢNH BẮT BUỘC (dùng bối cảnh này, thay cho mọi mô tả bối cảnh khác ở trên): ${ctx.prompt}` : '';
}

const methods = {
  sceneContexts() {
    return listContexts(this.getSettings ? this.getSettings() : {});
  },

  /** Lựa chọn đã lưu của sản phẩm ('' = theo mặc định). */
  productContextChoice(product) {
    const map = this.config.product_contexts || {};
    return (product && map[product.slug]) || '';
  },

  /** Bối cảnh dùng cho sản phẩm: { id, name, prompt, source: 'product'|'default'|'rotate' } hoặc null. */
  contextFor(product) {
    const list = this.sceneContexts();
    if (!list.length || !product) return null;
    const own = this.productContextChoice(product);
    if (own === NONE) return null;
    const byId = id => list.find(c => c.id === id);
    if (own && byId(own)) return { ...byId(own), source: 'product' };
    const def = this.config.default_context || '';
    if (def === ROTATE) {
      const i = Math.max(0, (this.queue || []).findIndex(p => p.slug === product.slug));
      return { ...list[i % list.length], source: 'rotate' };
    }
    return byId(def) ? { ...byId(def), source: 'default' } : null;
  },

  contextInstructionFor(product) {
    return contextInstruction(this.contextFor(product));
  },

  /**
   * Gán 1 lựa chọn bối cảnh ('' = theo mặc định, NONE, id) cho 1 hoặc nhiều sản phẩm → { products, patch } để lưu
   * vào settings của tính năng.
   */
  productContextPatch(productIds, choice) {
    const ids = [...new Set(Array.isArray(productIds) ? productIds : [productIds])].filter(Boolean);
    if (!ids.length) throw new Error('Chưa chọn sản phẩm nào');
    const products = ids.map(id => {
      const p = (this.queue || []).find(x => x.id === id);
      if (!p) throw new Error('Không tìm thấy sản phẩm (hãy quét lại đầu vào)');
      return p;
    });
    const c = String(choice || '');
    if (c && c !== NONE && !this.sceneContexts().some(x => x.id === c)) throw new Error('Bối cảnh không tồn tại');
    return { products, patch: { product_contexts: Object.fromEntries(products.map(p => [p.slug, c])) } };
  },

  /** Cho giao diện: thư viện + mặc định + bối cảnh từng sản phẩm. */
  contextState() {
    return {
      list: this.sceneContexts().map(({ id, name }) => ({ id, name })),
      default: this.config.default_context || '',
      products: Object.fromEntries((this.queue || []).map(p => {
        const ctx = this.contextFor(p);
        return [p.id, { choice: this.productContextChoice(p), name: ctx ? ctx.name : '', source: ctx ? ctx.source : '' }];
      }))
    };
  }
};

function withSceneContext(Base) {
  for (const [k, fn] of Object.entries(methods)) {
    if (!Object.prototype.hasOwnProperty.call(Base.prototype, k)) Base.prototype[k] = fn;
  }
  return Base;
}

module.exports = { ROTATE, NONE, listContexts, normalizeContexts, contextInstruction, withSceneContext };
