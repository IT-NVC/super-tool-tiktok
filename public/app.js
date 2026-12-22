// Giao diện Super Tool TikTok: 2 tính năng (Video Sale, Video Review), tài khoản Muse, cài đặt. Cập nhật trực tiếp qua WebSocket.
const state = { selected: { sale: new Set(), review: new Set() }, lastPicked: {}, features: {}, accounts: { list: [], summary: {} }, settings: {}, defaults: {}, extension: {}, logs: { sale: [], review: [], muse: [], system: [] } };
const FEATURES = ['sale', 'review'];
const $ = (sel, root = document) => root.querySelector(sel);
const esc = s => String(s == null ? '' : s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

async function api(method, url, body) {
  const opts = { method, headers: {} };
  if (body instanceof FormData) opts.body = body;
  else if (body !== undefined) { opts.headers['Content-Type'] = 'application/json'; opts.body = JSON.stringify(body); }
  const res = await fetch(url, opts);
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.error || `HTTP ${res.status}`);
  return data;
}
const run = (fn, okMsg, onError) => async (...args) => {
  try { const r = await fn(...args); if (okMsg) toast(okMsg); return r; } catch (e) { alert(e.message); if (onError) onError(e); }
};
function toast(msg) {
  const el = $('#settings-msg');
  if (el) { el.textContent = msg; setTimeout(() => { if (el.textContent === msg) el.textContent = ''; }, 3000); }
}

// ---------------------------------------------------------------------------------------------------------------------
// Tabs
// ---------------------------------------------------------------------------------------------------------------------
document.querySelectorAll('#tabs button').forEach(b => b.addEventListener('click', () => showTab(b.dataset.tab)));
function showTab(tab) {
  document.querySelectorAll('#tabs button').forEach(b => b.classList.toggle('active', b.dataset.tab === tab));
  document.querySelectorAll('.tab-page').forEach(p => p.classList.toggle('active', p.id === `page-${tab}`));
  location.hash = tab;
}
if (location.hash) showTab(location.hash.slice(1));

// ---------------------------------------------------------------------------------------------------------------------
// Tính năng
// ---------------------------------------------------------------------------------------------------------------------
// Ô "Tạo video bằng": vẽ từ state.features[name].video (server gửi, lấy từ VIDEO_OPTIONS của tính năng).
// Thêm công cụ / lựa chọn mới ở server là ô chọn tự có, không sửa file này.
function renderVideoOptions(name) {
  const box = $(`#${name}-video-opts`);
  const v = state.features[name] && state.features[name].video;
  if (!box || !v) return;
  const opt = v.options.find(o => o.id === v.selected) || v.options[0];
  const dis = v.locked ? 'disabled' : '';
  const needs = { museAccount: 'cần tài khoản Muse (tab "Tài khoản Muse")', extension: 'chạy qua Chrome Extension' };
  box.innerHTML = `<label>🎬 Tạo video bằng:
      <select data-k="id" ${dis}>${v.options.map(o => `<option value="${esc(o.id)}" ${o.id === opt.id ? 'selected' : ''}>${esc(o.label)}</option>`).join('')}</select></label>
    ${opt.model ? `<label>Model:
      <select data-k="model" ${dis}>${[...new Set([opt.model.value, ...opt.model.options].filter(Boolean))].map(m => `<option ${m === opt.model.value ? 'selected' : ''}>${esc(m)}</option>`).join('')}</select></label>` : ''}
    ${(opt.settings || []).filter(s => s.visible).map(s => `<label title="${esc(s.help)}">${esc(s.label)}:
      ${s.type === 'select'
        ? `<select data-setting="${esc(s.key)}" ${dis}>${s.options.map(([val, txt]) => `<option value="${esc(val)}" ${String(val) === String(s.value) ? 'selected' : ''}>${esc(txt)}</option>`).join('')}</select>`
        : `<input type="number" class="num" data-setting="${esc(s.key)}" value="${esc(s.value)}" ${s.min != null ? `min="${s.min}"` : ''} ${s.max != null ? `max="${s.max}"` : ''} ${s.step != null ? `step="${s.step}"` : ''} ${dis}>`}</label>`).join('')}
    <span class="muted">${esc(opt.hint || opt.needs.map(n => needs[n] || n).join(', '))}</span>
    ${v.locked ? '<span class="muted">(đang chạy: dừng trước khi đổi)</span>' : ''}`;
  box.querySelectorAll('select, input[data-setting]').forEach(sel => sel.addEventListener('change', run(async () => {
    const body = sel.dataset.setting ? { settings: { [sel.dataset.setting]: sel.type === 'number' ? Number(sel.value) : sel.value } } : { [sel.dataset.k]: sel.value };
    const r = await api('POST', `/api/${name}/video`, body);
    state.settings = r.settings;
    Object.assign(state.features[name], { video: r.video, steps: r.steps });
    renderFeatureState(name);
    renderProducts(name);
    renderSettings();
  }, null, () => renderVideoOptions(name))));
}

const STATE_TEXT = { pending: 'chờ', waiting: 'chờ lượt', running: 'đang chạy', done: 'xong', skipped: 'bỏ qua', failed: 'lỗi' };

function buildFeaturePage(name) {
  const page = $(`#page-${name}`);
  const isSale = name === 'sale';
  page.innerHTML = `
    <div class="feature-head"><h2>${isSale ? 'Video Sale' : 'Video Review'}</h2><span class="state" id="${name}-state"></span></div>
    <p class="hint"><span id="${name}-flow"></span>. ${isSale
      ? 'Ghép cặp ảnh content + ảnh sản phẩm theo tên file.'
      : 'Mỗi thư mục con (hoặc mỗi ảnh) trong thư mục đầu vào là 1 sản phẩm.'}
      Mỗi bước chỉ làm 1 sản phẩm một lúc, các sản phẩm gối đầu nhau (sản phẩm sau viết content trong lúc sản phẩm trước làm video).</p>
    <div id="${name}-banner"></div>
    <div class="toolbar video-opts" id="${name}-video-opts"></div>
    <div class="toolbar">
      <button class="btn" data-act="scan">Quét đầu vào</button>
      <button class="btn primary" data-act="start">▶ Chạy</button>
      <button class="btn" data-act="pause">⏸ Tạm dừng</button>
      <button class="btn" data-act="resume">⏵ Tiếp tục</button>
      <button class="btn danger" data-act="stop">■ Dừng</button>
      <button class="btn" data-act="rerun-failed">↻ Chạy lại sản phẩm lỗi</button>
      <span style="flex:1"></span>
      ${isSale
        ? '<button class="btn small" data-open="content">Thư mục content</button><button class="btn small" data-open="product">Thư mục sản phẩm</button>'
        : '<button class="btn small" data-open="input">Thư mục đầu vào</button>'}
      <button class="btn small" data-open="output">Thư mục kết quả</button>
    </div>
    <div class="layout">
      <div><div class="bulk" id="${name}-bulk"></div><div class="products" id="${name}-products"></div></div>
      <div><div class="log" id="log-${name}"></div></div>
    </div>`;
  page.querySelectorAll('[data-act]').forEach(b => b.addEventListener('click', run(async () => {
    const act = b.dataset.act;
    if (act === 'stop' && !confirm('Dừng tính năng này?')) return;
    const r = await api('POST', `/api/${name}/${act}`);
    if (act === 'scan' && r.products) {
      state.features[name].products = r.products;
      renderProducts(name);
      const um = [...(r.unmatchedContent || []), ...(r.unmatchedProduct || [])];
      if (um.length) alert(`Không ghép được cặp:\n${um.join('\n')}`);
    }
  })));
  page.querySelectorAll('[data-open]').forEach(b => b.addEventListener('click', run(() => api('POST', `/api/${name}/open-folder`, { which: b.dataset.open }))));
}

function renderFeatureState(name) {
  const f = state.features[name];
  if (!f) return;
  const el = $(`#${name}-state`);
  const txt = f.running ? (f.stopping ? 'Đang dừng…' : f.paused ? 'Tạm dừng' : 'Đang chạy') : 'Đang nghỉ';
  el.textContent = txt;
  el.className = `state ${f.running ? (f.paused || f.stopping ? 'paused' : 'running') : ''}`;
  $(`#dot-${name}`).className = `run-dot ${f.running ? (f.paused || f.stopping ? 'paused' : 'running') : ''}`;
  $(`#${name}-banner`).innerHTML = f.running && f.stopping
    ? `<div class="banner">⏳ Sắp dừng vì lỗi tạo video: ${esc(f.stopping)}\nĐang chờ các sản phẩm khác tạo xong cảnh video đang dở (giữ video, không mất lượt Muse); không bắt đầu việc mới. Bấm Dừng để dừng ngay.</div>`
    : !f.running && f.stopReason ? `<div class="banner">⛔ Đã dừng vì lỗi tạo video: ${esc(f.stopReason)}</div>` : '';
  const page = $(`#page-${name}`);
  page.querySelector('[data-act=start]').disabled = !!f.running;
  page.querySelector('[data-act=pause]').disabled = !f.running || f.paused;
  page.querySelector('[data-act=resume]').disabled = !f.running || !f.paused;
  page.querySelector('[data-act=stop]').disabled = !f.running;
  $(`#${name}-flow`).textContent = (f.steps || []).map(s => `${s.label} (${s.tool})`).join(' → ');
  renderVideoOptions(name);
}

function productHtml(name, p) {
  const f = state.features[name];
  const steps = (f.steps || []).map(s => {
    const st = (p.steps && p.steps[s.key]) || 'pending';
    return `<span class="step ${st}" title="${esc(s.tool)} — ${STATE_TEXT[st] || st}">${esc(s.label)} <small>${esc(s.tool)}</small></span>`;
  }).join('');
  const done = p.status === 'COMPLETED';
  const failed = p.status === 'FAILED';
  const pct = Math.round(p.progress || 0);
  const opts = (f.rerunOptions || []).map(o => `<option value="${o.value}" title="${esc(o.desc)}">${esc(o.label)}</option>`).join('');
  return `<div class="product ${done ? 'done' : ''} ${failed ? 'failed' : ''}" data-id="${p.id}">
    <div class="p-top">${canPick(name) ? `<input type="checkbox" class="p-sel" data-sel title="Chọn để gán prompt ảnh / model nhân vật hàng loạt (Shift + bấm để chọn cả đoạn)" ${state.selected[name].has(p.id) ? 'checked' : ''}>` : ''}<span class="p-name" title="${esc(p.name)}">${esc(p.name)}</span><span class="muted">${esc(statusText(f, p))}</span><span class="p-pct">${pct}%</span></div>
    <div class="bar"><div style="width:${pct}%"></div></div>
    <div class="steps">${steps}</div>
    ${p.error ? `<div class="p-err">${esc(p.error)}</div>` : ''}
    <div class="p-meta">
      ${p.museAccount ? `<span>Muse: <b>${esc(p.museAccount)}</b></span>` : ''}
      ${productPromptHtml(name, p)}
      ${productReviewerHtml(name, p)}
      <span class="p-actions">
        <button class="btn small" data-detail>Chi tiết</button>
        <button class="btn small" data-folder>Thư mục</button>
        <select class="small" data-step><option value="">Chạy lại từ…</option>${opts}</select>
      </span>
    </div>
  </div>`;
}

function statusText(f, p) {
  if (p.status === 'COMPLETED') return '✓ Hoàn thành';
  if (p.status === 'FAILED') return '✗ Lỗi';
  if (p.status === 'STOPPED') return 'Đã dừng';
  if (p.status === 'PENDING') return 'Chờ';
  const step = (f.steps || []).find(s => p.status && p.status.includes(s.key));
  if (!step) return p.status || '';
  if (/^WAITING_/.test(p.status)) return `Chờ lượt ${step.label}`;
  if (/_RUNNING$/.test(p.status) && p.museWaiting) return `${step.label}: chờ tài khoản Muse rảnh…`;
  if (/_RUNNING$/.test(p.status)) return `${step.label}…`;
  if (/_DONE$/.test(p.status)) return `Xong ${step.label}`;
  return p.status;
}

function renderProducts(name) {
  const f = state.features[name];
  const box = $(`#${name}-products`);
  // Bỏ chọn sản phẩm không còn trong danh sách
  const ids = new Set((f.products || []).map(p => p.id));
  for (const id of [...state.selected[name]]) if (!ids.has(id)) state.selected[name].delete(id);
  renderBulkBar(name);
  if (!f.products || !f.products.length) {
    box.innerHTML = `<div class="empty">Chưa có sản phẩm. Bỏ ảnh vào thư mục đầu vào rồi bấm "Quét đầu vào".</div>`;
    return;
  }
  box.innerHTML = f.products.map(p => productHtml(name, p)).join('');
}

// Thanh gán hàng loạt: tích nhiều sản phẩm → 1 prompt ảnh nhân vật / 1 model nhân vật (Video Review)
const hasModels = name => name === 'review' && modelList().length > 0;
const canPick = name => promptList().length > 0 || hasModels(name);
function renderBulkBar(name) {
  const bar = $(`#${name}-bulk`);
  const products = state.features[name].products || [];
  if (!bar) return;
  if (!canPick(name) || !products.length) { bar.innerHTML = ''; return; }
  const sel = state.selected[name];
  const kept = attr => { const el = bar.querySelector(`[${attr}]`); return el ? el.value : ''; };
  const all = products.length && products.every(p => sel.has(p.id));
  const dis = sel.size ? '' : 'disabled';
  bar.innerHTML = `<label class="bulk-all"><input type="checkbox" data-bulk-all ${all ? 'checked' : ''}> Chọn tất cả</label>
    <span class="muted">Đã chọn <b>${sel.size}</b>/${products.length}</span>
    <span style="flex:1"></span>
    ${promptList().length ? `<span class="bulk-group"><span class="muted">Prompt ảnh nhân vật:</span>
      <select class="small" data-bulk-ip>${promptOptions(kept('data-bulk-ip'), [['', 'Theo prompt mặc định'], ['builtin', BUILTIN_LABEL[name]]])}</select>
      <button class="btn small primary" data-bulk-apply ${dis}>Gán cho ${sel.size || ''} sản phẩm đã chọn</button></span>` : ''}
    ${hasModels(name) ? `<span class="bulk-group"><span class="muted">Model nhân vật:</span>
      <select class="small" data-bulk-rv>${promptOptions(kept('data-bulk-rv'), [['', 'Theo model mặc định'], ['folder', RV_FOLDER_LABEL]], modelList())}</select>
      <button class="btn small primary" data-bulk-rv-apply ${dis}>Gán cho ${sel.size || ''} sản phẩm đã chọn</button></span>` : ''}
    ${sel.size ? '<button class="btn small" data-bulk-clear>Bỏ chọn</button>' : ''}`;
}

async function applyBulkReviewer(name) {
  const ids = [...state.selected[name]];
  const sel = $(`#${name}-bulk [data-bulk-rv]`);
  const label = sel.selectedOptions[0].textContent;
  if (!ids.length) return;
  if (!confirm(`Gán model nhân vật "${label}" cho ${ids.length} sản phẩm đã chọn?`)) return;
  state.selected[name].clear();
  await assignReviewer(ids, sel.value, label);
  renderProducts(name);
}

async function applyBulkPrompt(name) {
  const ids = [...state.selected[name]];
  const sel = $(`#${name}-bulk [data-bulk-ip]`);
  const label = sel.selectedOptions[0].textContent;
  if (!ids.length) return;
  if (!confirm(`Gán prompt ảnh "${label}" cho ${ids.length} sản phẩm đã chọn?`)) return;
  state.selected[name].clear();
  await assignPrompt(name, ids, sel.value, label);
  renderProducts(name);
}

function updateProduct(name, product) {
  const f = state.features[name];
  if (!f) return;
  const i = f.products.findIndex(p => p.id === product.id);
  if (i >= 0) f.products[i] = product; else f.products.push(product);
  const el = $(`#${name}-products [data-id="${product.id}"]`);
  if (!el) return renderProducts(name);
  const tmp = document.createElement('div');
  tmp.innerHTML = productHtml(name, product);
  el.replaceWith(tmp.firstElementChild);
}

// Nút trong thẻ sản phẩm (uỷ quyền sự kiện)
for (const name of FEATURES) {
  document.addEventListener('click', e => {
    const card = e.target.closest(`#${name}-products .product`);
    if (!card) return;
    const id = card.dataset.id;
    if (e.target.matches('[data-detail]')) showDetails(name, id);
    if (e.target.matches('[data-folder]')) run(() => api('POST', `/api/${name}/open-folder`, { which: 'product', productId: id }))();
  });
  // Chọn sản phẩm (Shift + bấm: chọn cả đoạn từ lần bấm trước)
  document.addEventListener('click', e => {
    if (!e.target.matches(`#${name}-products [data-sel]`)) return;
    const id = e.target.closest('.product').dataset.id;
    const list = (state.features[name].products || []).map(p => p.id);
    const sel = state.selected[name];
    const on = e.target.checked;
    const last = state.lastPicked[name];
    if (e.shiftKey && last && list.includes(last)) {
      const [a, b] = [list.indexOf(last), list.indexOf(id)].sort((x, y) => x - y);
      for (const pid of list.slice(a, b + 1)) on ? sel.add(pid) : sel.delete(pid);
      document.querySelectorAll(`#${name}-products .product`).forEach(el => { el.querySelector('[data-sel]').checked = sel.has(el.dataset.id); });
    } else on ? sel.add(id) : sel.delete(id);
    state.lastPicked[name] = id;
    renderBulkBar(name);
  });
  document.addEventListener('click', e => {
    const bar = e.target.closest(`#${name}-bulk`);
    if (!bar) return;
    if (e.target.matches('[data-bulk-all]')) {
      const sel = state.selected[name];
      if (e.target.checked) (state.features[name].products || []).forEach(p => sel.add(p.id)); else sel.clear();
      renderProducts(name);
    }
    if (e.target.matches('[data-bulk-clear]')) { state.selected[name].clear(); renderProducts(name); }
    if (e.target.matches('[data-bulk-apply]')) run(() => applyBulkPrompt(name))();
    if (e.target.matches('[data-bulk-rv-apply]')) run(() => applyBulkReviewer(name))();
  });
  document.addEventListener('change', e => {
    if (!e.target.matches(`#${name}-products [data-ip]`)) return;
    const id = e.target.closest('.product').dataset.id;
    run(() => assignPrompt(name, [id], e.target.value, e.target.selectedOptions[0].textContent))();
  });
  document.addEventListener('change', e => {
    if (!e.target.matches(`#${name}-products [data-rv]`)) return;
    const id = e.target.closest('.product').dataset.id;
    run(() => assignReviewer([id], e.target.value, e.target.selectedOptions[0].textContent))();
  });
  document.addEventListener('change', e => {
    if (!e.target.matches(`#${name}-products [data-step]`)) return;
    const step = e.target.value;
    const id = e.target.closest('.product').dataset.id;
    e.target.value = '';
    if (!step) return;
    const opt = (state.features[name].rerunOptions || []).find(o => o.value === step);
    if (!confirm(`Chạy lại từ "${opt ? opt.label : step}"?\n${opt ? opt.desc : ''}`)) return;
    run(() => api('POST', `/api/${name}/rerun`, { productId: id, step }))();
  });
}

async function showDetails(name, id) {
  try {
    const d = await api('GET', `/api/${name}/details/${id}`);
    $('#modal-title').textContent = d.name;
    const media = (list, video) => list.length ? `<div class="media-row">${list.map(m => `<figure>${video ? `<video src="${m.url}" controls preload="metadata"></video>` : `<a href="${m.url}" target="_blank"><img src="${m.url}"></a>`}<figcaption>${esc(m.label)}</figcaption></figure>`).join('')}</div>` : '<p class="muted">Chưa có.</p>';
    $('#modal-body').innerHTML = `
      ${d.finalVideoUrl ? `<h3>Video cuối</h3><div class="media-row"><video src="${d.finalVideoUrl}" controls style="max-height:420px"></video></div>` : ''}
      <h3>Ảnh</h3>${media(d.images || [])}
      <h3>Video cảnh</h3>${media(d.clips || [], true)}
      ${(d.texts || []).filter(t => t.text).map(t => `<h3>${esc(t.label)}</h3><pre class="box">${esc(t.text)}</pre>`).join('')}
      ${(d.json || []).map(j => `<h3>${esc(j.label)}</h3><pre class="box">${esc(JSON.stringify(j.data, null, 2))}</pre>`).join('')}
      <p class="muted">Thư mục: ${esc(d.outputDir)}</p>`;
    $('#modal').classList.remove('hidden');
  } catch (e) { alert(e.message); }
}
$('#modal-close').addEventListener('click', closeModal);
$('#modal').addEventListener('click', e => { if (e.target.id === 'modal') closeModal(); });
function closeModal() { $('#modal').classList.add('hidden'); $('#modal-body').innerHTML = ''; }

// ---------------------------------------------------------------------------------------------------------------------
// Nhật ký
// ---------------------------------------------------------------------------------------------------------------------
function logLine(entry) {
  const t = entry.text || '';
  const cls = /❌|lỗi|LỖI|⛔/.test(t) ? 'e' : /⚠️/.test(t) ? 'w' : /✓|🎉|🏁/.test(t) ? 's' : '';
  return `<div class="${cls}"><span class="t">[${esc(entry.time)}]</span> ${esc(t)}</div>`;
}
function renderLog(scope) {
  const el = $(`#log-${scope}`);
  if (!el) return;
  el.innerHTML = (state.logs[scope] || []).map(logLine).join('');
  el.scrollTop = el.scrollHeight;
}
function appendLog(scope, entry) {
  const list = state.logs[scope] || (state.logs[scope] = []);
  list.push(entry);
  if (list.length > 500) list.shift();
  const el = $(`#log-${scope}`);
  if (!el) return;
  const stick = el.scrollTop + el.clientHeight >= el.scrollHeight - 30;
  el.insertAdjacentHTML('beforeend', logLine(entry));
  while (el.childElementCount > 500) el.firstElementChild.remove();
  if (stick) el.scrollTop = el.scrollHeight;
}

// ---------------------------------------------------------------------------------------------------------------------
// Tài khoản Muse
// ---------------------------------------------------------------------------------------------------------------------
const fmtTime = t => t ? new Date(t).toLocaleString('vi-VN', { hour12: false, day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' }) : '';
const FEATURE_NAME = { sale: 'Sale', review: 'Review' };

// Mã quốc gia (US, JP...) → cờ
const flag = cc => (/^[A-Z]{2}$/.test(cc || '') ? String.fromCodePoint(...[...cc].map(c => 127397 + c.charCodeAt(0))) : '');

function renderAccounts() {
  const { list, summary } = state.accounts;
  $('#muse-count').textContent = `${summary.usable || 0}/${summary.total || 0}`;
  $('#acc-summary').textContent = `${summary.total || 0} tài khoản · ${summary.usable || 0} dùng được · ${summary.busy || 0} đang bận${summary.recheck ? ` · ${summary.recheck} chờ kiểm tra lại` : ''}`;
  const box = $('#acc-list');
  if (!list.length) {
    box.innerHTML = '<div class="empty">Chưa có tài khoản Muse. Bấm "Đăng nhập tài khoản mới" hoặc "Nhập từ multi-muse-ai".</div>';
    return;
  }
  box.innerHTML = list.map(a => {
    const cls = a.usable ? 'ok' : (a.lease || a.checking) ? 'busy' : 'bad';
    const u = a.usage;
    const usage = u ? `<div class="usage">
        ${esc(u.plan || 'Gói')}: <b>${u.planUsed ?? '?'}%</b> đã dùng${u.extraUsed !== undefined ? ` · ${esc(u.extraName)}: ${u.extraUsed}%` : ''}
        <div class="bar"><div style="width:${Math.min(100, u.planUsed || 0)}%;background:${(u.planUsed || 0) >= 100 ? 'var(--bad)' : (u.planUsed || 0) >= 80 ? 'var(--warn)' : 'var(--ok)'}"></div></div>
        ${a.resetAtText ? `Đặt lại: <b>${esc(a.resetAtText)}</b> · ` : (u.reset ? `${esc(u.reset)} · ` : '')}đọc lúc ${fmtTime(u.checkedAt) || '?'}${a.lastCheckAt ? ` · kiểm tra lúc ${fmtTime(a.lastCheckAt)}` : ''}
      </div>` : '<div class="usage">Chưa đọc được hạn mức.</div>';
    const hist = (a.history || []).map(h => `<div class="${h.ok ? '' : 'bad'}">${fmtTime(h.at)} ${h.feature ? `[${FEATURE_NAME[h.feature] || h.feature}]` : ''} ${esc(h.product || '')} ${esc(h.scene || '')} ${h.ok ? '✓' : `✗ ${esc(h.error || '')}`}</div>`).join('');
    return `<div class="acc ${cls}" data-id="${a.id}">
      <div class="acc-top"><span class="acc-name">${esc(a.name)}</span>${a.group ? `<span class="pill">${esc(a.group)}</span>` : ''}
        <label class="muted" style="font-size:12px"><input type="checkbox" data-acc="toggle" ${a.enabled ? 'checked' : ''}> bật</label></div>
      <div class="acc-reason ${cls}">${a.checking ? 'Đang kiểm tra…' : esc(a.reason)}</div>
      ${a.block && a.block.msg ? `<div class="p-err">${esc(a.block.msg)}</div>` : (a.lastError && !a.usable ? `<div class="p-err">${esc(a.lastError)}</div>` : '')}
      ${a.usageError ? `<div class="p-err">⚠️ ${esc(a.usageError)} — số liệu dưới đây có thể là số cũ</div>` : ''}
      ${usage}
      <div class="acc-net">🌐 ${esc(a.proxyText)}${a.egress ? ` · Muse thấy: <b>${flag(a.egress.country)} ${esc(a.egress.country || '?')}</b> ${esc(a.egress.ip)}` : ''}</div>
      <div class="muted" style="font-size:12px">Tuần này: <b>${a.week ? a.week.count : 0}</b> video · Tổng: ${a.done || 0}${a.lastOkAt ? ` · thành công gần nhất ${fmtTime(a.lastOkAt)}` : ''}</div>
      <div class="acc-actions">
        <button class="btn small" data-acc="check">Kiểm tra</button>
        ${a.block ? '<button class="btn small" data-acc="unblock">Bỏ khoá</button>' : ''}
        <button class="btn small" data-acc="proxy">Proxy</button>
        <button class="btn small" data-acc="browser">Mở Muse</button>
        <button class="btn small" data-acc="relogin">Đăng nhập lại</button>
        <button class="btn small" data-acc="rename">Đổi tên</button>
        <button class="btn small danger" data-acc="delete">Xoá</button>
      </div>
      ${hist ? `<div class="hist">${hist}</div>` : ''}
    </div>`;
  }).join('');
}

$('#acc-list').addEventListener('click', e => {
  const act = e.target.dataset.acc;
  if (!act || act === 'toggle') return;
  const id = e.target.closest('.acc').dataset.id;
  const acc = state.accounts.list.find(a => a.id === id) || {};
  const go = {
    check: () => api('POST', `/api/accounts/${id}/check`),
    unblock: () => api('POST', `/api/accounts/${id}/unblock`),
    browser: () => api('POST', `/api/accounts/${id}/browser`),
    relogin: () => { alert('Một cửa sổ Chrome sẽ mở: đăng nhập Muse rồi đóng cửa sổ đó.'); return api('POST', '/api/accounts/login', { id }); },
    proxy: () => {
      const v = prompt(`Proxy cho "${acc.name}" (Muse sẽ thấy quốc gia của proxy này):\n` +
        '• Để trống = dùng proxy chung (tab Cài đặt)\n• direct = không dùng proxy\n' +
        '• Dạng: http://user:pass@host:port  hoặc  host:port:user:pass  hoặc  socks5://host:port', acc.proxy || '');
      return v === null ? null : api('PATCH', `/api/accounts/${id}`, { proxy: v });
    },
    rename: () => { const n = prompt('Tên mới', acc.name); return n ? api('PATCH', `/api/accounts/${id}`, { name: n }) : null; },
    delete: () => confirm(`Xoá tài khoản "${acc.name}"?`) ? api('DELETE', `/api/accounts/${id}`) : null
  }[act];
  if (go) run(go)();
});
$('#acc-list').addEventListener('change', e => {
  if (e.target.dataset.acc !== 'toggle') return;
  const id = e.target.closest('.acc').dataset.id;
  run(() => api('PATCH', `/api/accounts/${id}`, { enabled: e.target.checked }))();
});
$('#acc-login').addEventListener('click', run(async () => {
  const name = prompt('Tên tài khoản (để trống = tự đặt)') ;
  if (name === null) return;
  const proxy = prompt('Proxy của tài khoản này (để trống = dùng proxy chung, direct = không proxy).\nCửa sổ đăng nhập cũng đi qua proxy này.', '');
  if (proxy === null) return;
  alert('Một cửa sổ Chrome sẽ mở: đăng nhập Muse rồi đóng cửa sổ đó, tài khoản sẽ được lưu.');
  await api('POST', '/api/accounts/login', { name, proxy });
}));
$('#acc-add-cookie').addEventListener('click', () => {
  $('#modal-title').textContent = 'Thêm tài khoản Muse bằng cookie';
  $('#modal-body').innerHTML = `
    <div class="field"><label>Tên</label><input type="text" id="ck-name"></div>
    <div class="field"><label>Nhóm (tuỳ chọn)</label><input type="text" id="ck-group"></div>
    <div class="field"><label>Proxy (trống = proxy chung, direct = không proxy)</label><input type="text" id="ck-proxy" placeholder="http://user:pass@host:port"></div>
    <div class="field"><label>Cookie (JSON xuất từ extension cookie, hoặc chuỗi "a=b; c=d")</label><textarea id="ck-cookie" style="min-height:160px"></textarea></div>
    <button class="btn primary" id="ck-save">Thêm</button>`;
  $('#modal').classList.remove('hidden');
  $('#ck-save').addEventListener('click', run(async () => {
    await api('POST', '/api/accounts', { name: $('#ck-name').value, group: $('#ck-group').value, proxy: $('#ck-proxy').value, cookie: $('#ck-cookie').value });
    closeModal();
  }));
});
$('#acc-import').addEventListener('click', run(async () => {
  const r = await api('POST', '/api/accounts/import');
  alert(`Đã nhập ${r.added} tài khoản mới từ multi-muse-ai.`);
}));
$('#acc-check-all').addEventListener('click', run(() => api('POST', '/api/accounts/check-all')));

// ---------------------------------------------------------------------------------------------------------------------
// Cài đặt
// ---------------------------------------------------------------------------------------------------------------------
const SETTINGS_SCHEMA = [
  { title: 'Chung', fields: [
    ['pipeline_ahead', 'Số sản phẩm gối đầu (0–9)', 'number', 'Bao nhiêu sản phẩm được làm trước (0 = tuần tự hẳn): mỗi tính năng làm cùng lúc tối đa (số này + 1) sản phẩm. ChatGPT / tạo ảnh vẫn mỗi bước 1 sản phẩm một lúc. Video Muse: các sản phẩm tạo video CÙNG LÚC, mỗi sản phẩm 1 tài khoản Muse riêng; hết tài khoản rảnh thì sản phẩm sau chờ. Video Google Flow vẫn 1 sản phẩm một lúc.'],
    ['muse_scene_timeout_min', 'Thời gian chờ 1 video Muse (phút)', 'number'],
    ['muse_network', 'Mạng cho Muse', 'select:proxy=Proxy có sẵn (riêng từng tài khoản / proxy chung)|vpn=VPN ngoài (ExpressVPN, NordVPN… bật trên máy)', 'VPN ngoài: tool bỏ qua mọi proxy, Muse đi qua mạng của máy.'],
    ['muse_countries', 'Quốc gia cho phép (mã 2 chữ, vd US, JP; trống = không kiểm tra)', 'text', 'Trước mỗi video tool xem Muse ra Internet từ nước nào; khác danh sách (VPN chưa bật/rớt, proxy sai nước) thì không gửi cho Muse.'],
    ['muse_proxy', 'Proxy chung cho Muse (tài khoản không đặt proxy riêng dùng proxy này; trống = đi thẳng)', 'text', 'http://user:pass@host:port, host:port:user:pass hoặc socks5://host:port. Chỉ Muse đi qua proxy; ChatGPT và Google Flow trên Chrome không bị ảnh hưởng.'],
    ['headless', 'Chạy Muse ẩn (không hiện cửa sổ)', 'bool'],
    ['notify', 'Thông báo Windows khi xong / dừng', 'bool'],
    ['chrome_profile', 'Profile Chrome', 'text', 'Tên hoặc thư mục profile Chrome đã đăng nhập ChatGPT + Google Flow (start_tool.bat dùng).'],
    ['port', 'Cổng server (cần khởi động lại)', 'number']
  ] },
  { title: 'Video Sale', prefix: 'sale', fields: [
    ['content_dir', 'Thư mục ảnh content', 'text'],
    ['product_dir', 'Thư mục ảnh sản phẩm', 'text'],
    ['output_dir', 'Thư mục kết quả', 'text'],
    ['chatgpt_content_urls', 'Link chat ChatGPT viết content (mỗi dòng 1 link, xoay vòng)', 'lines'],
    ['chatgpt_motion_url', 'Link chat ChatGPT viết motion', 'text'],
    ['content_prompt', 'Prompt content', 'textarea'],
    ['content_max_syllables', 'Số âm tiết tối đa mỗi đoạn (trống = tự tính)', 'text'],
    ['default_image_prompt', 'Prompt ảnh nhân vật mặc định (sản phẩm chưa chọn riêng)', 'ipdefault'],
    ['motion_prompt_prefix', 'Thêm vào đầu prompt motion', 'textarea'],
    ['motion_prompt_suffix', 'Thêm vào cuối prompt motion', 'textarea'],
    ['flow_url', 'Link Google Flow', 'text'],
    ['flow_image_model', 'Model ảnh Flow (trống = mặc định)', 'text'],
    ['flow_parallel_videos', 'Flow: gửi cả 3 cảnh rồi chờ cùng lúc', 'bool'],
    ['museai_model', 'Model video Muse (trống = mặc định)', 'text'],
    ['museai_clip_seconds', 'Độ dài 1 clip Muse (giây; Flow luôn 8 giây)', 'number'],
    ['max_retries_per_step', 'Số lần thử lại mỗi bước (không áp dụng bước video)', 'number'],
    ['merge_video', 'Ghép video cuối', 'bool'],
    ['normalize_output', 'Chuẩn hoá video cuối (encode lại)', 'bool']
  ] },
  { title: 'Video Review', prefix: 'review', fields: [
    ['input_dir', 'Thư mục đầu vào', 'text'],
    ['output_dir', 'Thư mục kết quả', 'text'],
    ['flow_url', 'Link Google Flow', 'text'],
    ['flow_image_model', 'Model ảnh Flow (trống = mặc định)', 'text'],
    ['museai_model', 'Model video Muse (trống = mặc định)', 'text'],
    ['default_reviewer_model', 'Model nhân vật mặc định (sản phẩm chưa chọn riêng)', 'rvdefault', 'Ảnh người mẫu gửi kèm cho ChatGPT và Google Flow. Thêm / đổi model ở thẻ "Model nhân vật" bên dưới.'],
    ['broll_enabled', 'Có B-roll', 'bool'],
    ['broll_mode', 'Kiểu B-roll', 'select:in_scene=Trong cảnh (video cảnh tự chèn)|overlay=Video B-roll riêng chèn lên'],
    ['default_image_prompt', 'Prompt ảnh nhân vật mặc định (sản phẩm chưa chọn riêng)', 'ipdefault'],
    ['scene_decor', 'Trang trí theo mùa (tuỳ chọn)', 'text'],
    ['max_retries_per_step', 'Số lần thử lại mỗi bước (không áp dụng bước video)', 'number'],
    ['merge_video', 'Ghép video cuối', 'bool']
  ] }
];

// ---------------------------------------------------------------------------------------------------------------------
// Prompt tạo ảnh nhân vật: danh sách nhiều prompt (Cài đặt) + chọn cho từng sản phẩm / nhiều sản phẩm
// ---------------------------------------------------------------------------------------------------------------------
const promptList = () => (state.settings.image_prompts || []).filter(c => c && c.id && c.name);
// Không chọn prompt nào: Video Sale dùng prompt gốc (config/image_prompt.txt), Video Review để ChatGPT tự viết như cũ
const BUILTIN_LABEL = { sale: 'Prompt gốc của tool', review: 'ChatGPT tự viết (như cũ)' };
const defaultSelectHead = name => [['', BUILTIN_LABEL[name]], ['__rotate__', 'Xoay vòng các prompt theo thứ tự sản phẩm']];
function promptOptions(selected, head, list = promptList()) {
  return [...head, ...list.map(c => [c.id, c.name])]
    .map(([v, t]) => `<option value="${esc(v)}" ${v === selected ? 'selected' : ''}>${esc(t)}</option>`).join('');
}

function promptItemHtml(c) {
  return `<div class="ip-item" data-ip-id="${esc(c.id || '')}">
    <div class="ip-head"><input type="text" class="ip-name" placeholder="Tên prompt, vd Showroom nữ, Nhà bếp, Ngoài trời nam" value="${esc(c.name || '')}">
    <button class="btn small" data-ip-dup>Nhân bản</button><button class="btn small danger" data-ip-del>Xoá</button></div>
    <textarea class="ip-prompt" placeholder="Prompt tạo ảnh nhân vật đầy đủ: bối cảnh, nhân vật, trang phục, ánh sáng, cách cầm sản phẩm...">${esc(c.prompt || '')}</textarea>
  </div>`;
}

const newPromptId = () => `img_${Date.now().toString(36)}${Math.random().toString(36).slice(2, 5)}`;

function renderPromptLibrary() {
  const card = document.createElement('div');
  card.className = 'card ip-card';
  card.innerHTML = `<h4>Prompt tạo ảnh nhân vật</h4>
    <div class="muted ip-help">Mỗi mục là 1 prompt đầy đủ. <b>Video Sale</b>: prompt được chọn thay hẳn prompt gửi Google Flow để tạo ảnh nhân vật.
      <b>Video Review</b>: prompt được chọn gửi cho ChatGPT làm mô tả nhân vật + bối cảnh bắt buộc khi viết kịch bản 3 cảnh.
      Chọn prompt mặc định cho từng tính năng ở dưới, chọn riêng trên thẻ sản phẩm, hoặc tích nhiều sản phẩm rồi gán 1 lần. Bấm <b>Lưu cài đặt</b> sau khi sửa.</div>
    <div id="ip-list">${promptList().map(promptItemHtml).join('') || '<div class="muted ip-empty">Chưa có prompt nào: Video Sale đang dùng prompt gốc, Video Review để ChatGPT tự viết.</div>'}</div>
    <button class="btn small" id="ip-add">+ Thêm prompt</button>
    <button class="btn small" id="ip-add-builtin" title="Thêm 1 prompt mới bắt đầu từ prompt gốc của tool để sửa">+ Thêm từ prompt gốc</button>`;
  $('#settings-form').prepend(card);
  const add = c => {
    const empty = card.querySelector('.ip-empty');
    if (empty) empty.remove();
    $('#ip-list').insertAdjacentHTML('beforeend', promptItemHtml({ id: newPromptId(), ...c }));
    $('#ip-list .ip-item:last-child .ip-name').focus();
  };
  card.addEventListener('click', e => {
    const item = e.target.closest('.ip-item');
    if (e.target.matches('[data-ip-del]')) {
      const nm = item.querySelector('.ip-name').value || 'prompt này';
      if (confirm(`Xoá "${nm}"? Sản phẩm đang dùng sẽ về prompt mặc định (bấm Lưu cài đặt để áp dụng).`)) item.remove();
    }
    if (e.target.matches('[data-ip-dup]')) add({ name: `${item.querySelector('.ip-name').value} (bản sao)`, prompt: item.querySelector('.ip-prompt').value });
    if (e.target.id === 'ip-add') add({});
    if (e.target.id === 'ip-add-builtin') add({ name: 'Prompt gốc (sửa)', prompt: state.defaults.builtinImagePrompt || '' });
    refreshPromptSelects();
  });
  card.addEventListener('input', e => { if (e.target.matches('.ip-name')) refreshPromptSelects(); });
}

// Ô "Prompt mặc định" của 2 tính năng cập nhật ngay theo danh sách đang sửa (chưa cần Lưu)
function refreshPromptSelects() {
  const list = readPromptLibrary().filter(c => c.name);
  document.querySelectorAll('select[data-ip-select]').forEach(sel => {
    const v = sel.value;
    sel.innerHTML = promptOptions(v, defaultSelectHead(sel.dataset.ipSelect), list);
    if (sel.value !== v) sel.value = '';
  });
}

function readPromptLibrary() {
  return [...document.querySelectorAll('#ip-list .ip-item')]
    .map(el => ({ id: el.dataset.ipId, name: el.querySelector('.ip-name').value.trim(), prompt: el.querySelector('.ip-prompt').value.trim() }))
    .filter(c => c.name || c.prompt);
}

// Ô chọn prompt trên thẻ sản phẩm
function productPromptHtml(name, p) {
  if (!promptList().length) return '';
  const c = p.imagePrompt || {};
  const def = (state.features[name].imagePrompts || {}).default || '';
  const defName = def === '__rotate__' ? `xoay vòng${!c.choice && c.name ? `: ${c.name}` : ''}` : (promptList().find(x => x.id === def) || {}).name || BUILTIN_LABEL[name];
  return `<label class="p-ip" title="Prompt tạo ảnh nhân vật: ${esc(c.name || BUILTIN_LABEL[name])}">Prompt ảnh
    <select class="small" data-ip>${promptOptions(c.choice || '', [['', `Mặc định (${defName})`], ['builtin', BUILTIN_LABEL[name]]])}</select></label>`;
}

// Gán prompt cho sản phẩm (1 hoặc nhiều); báo sản phẩm nào cần chạy lại bước dùng prompt
async function assignPrompt(name, ids, choice, label) {
  const r = await api('POST', `/api/${name}/image-prompt`, { productIds: ids, choice });
  if (r.done.length) alert(`Đã gán "${label}" cho ${r.count} sản phẩm.\n\n${r.done.length} sản phẩm đã làm xong bước dùng prompt này, muốn áp dụng thì chọn "Chạy lại từ… → ${r.rerunLabel}":\n${r.done.join('\n')}`);
  return r;
}

// ---------------------------------------------------------------------------------------------------------------------
// Model nhân vật (Video Review): thư viện ảnh người mẫu (Cài đặt, lưu ngay khi sửa) + chọn cho từng sản phẩm / nhiều sản phẩm
// ---------------------------------------------------------------------------------------------------------------------
const modelList = () => ((state.settings.review || {}).reviewer_models || []).filter(m => m && m.id && m.name && m.path);
const RV_FOLDER_LABEL = 'Ảnh trong thư mục sản phẩm';
const RV_DEFAULT_HEAD = [['', 'Ảnh người mẫu trong thư mục sản phẩm (như cũ)'], ['__rotate__', 'Xoay vòng các model theo thứ tự sản phẩm']];
const rvImageUrl = m => `/api/review/reviewer-models/${encodeURIComponent(m.id)}/image?v=${encodeURIComponent(m.path)}`;

function reviewerItemHtml(m) {
  return `<div class="rv-item" data-rv-id="${esc(m.id)}">
    <img src="${rvImageUrl(m)}" alt="${esc(m.name)}" title="${esc(m.name)}">
    <input type="text" class="rv-name" value="${esc(m.name)}" title="Sửa tên rồi bấm Enter hoặc bấm ra ngoài để lưu">
    <div class="rv-actions"><button class="btn small" data-rv-replace>Đổi ảnh</button><button class="btn small danger" data-rv-del>Xoá</button></div>
  </div>`;
}

function renderReviewerLibrary() {
  let card = $('#rv-card');
  if (!card) {
    card = document.createElement('div');
    card.className = 'card rv-card';
    card.id = 'rv-card';
    $('#settings-form').append(card);
    card.addEventListener('click', e => {
      const item = e.target.closest('.rv-item');
      if (e.target.matches('[data-rv-del]')) run(() => deleteReviewer(item.dataset.rvId))();
      if (e.target.matches('[data-rv-replace]')) { card.dataset.replacing = item.dataset.rvId; $('#rv-replace').click(); }
    });
    card.addEventListener('change', e => {
      if (e.target.id === 'rv-upload') run(() => uploadReviewers(e.target.files), null, renderReviewerLibrary)();
      if (e.target.id === 'rv-replace') run(() => replaceReviewer(card.dataset.replacing, e.target.files[0]), null, renderReviewerLibrary)();
      if (e.target.matches('.rv-name')) run(() => renameReviewer(e.target.closest('.rv-item').dataset.rvId, e.target.value), null, renderReviewerLibrary)();
    });
    card.addEventListener('keydown', e => { if (e.key === 'Enter' && e.target.matches('.rv-name')) e.target.blur(); });
  }
  const list = modelList();
  card.innerHTML = `<h4>Model nhân vật (Video Review)</h4>
    <div class="muted ip-help">Ảnh người mẫu (reviewer) gửi kèm cho ChatGPT viết kịch bản và Google Flow tạo ảnh, để giữ đúng 1 nhân vật
      xuyên suốt các cảnh. Mỗi ảnh là 1 model. Chọn <b>Model nhân vật mặc định</b> ở thẻ Video Review, chọn riêng trên thẻ sản phẩm,
      hoặc tích nhiều sản phẩm rồi gán 1 lần. Thêm / đổi tên / đổi ảnh / xoá ở đây được lưu ngay.</div>
    <div class="rv-grid">${list.map(reviewerItemHtml).join('') || `<div class="muted ip-empty">Chưa có model nào: sản phẩm dùng ảnh người mẫu trong thư mục của nó (file tên có "reviewer", "mau" hoặc "nguoimau"); không có ảnh thì ChatGPT tự mô tả nhân vật.</div>`}</div>
    <label class="btn small rv-upload">+ Tải ảnh model (chọn được nhiều ảnh)<input type="file" id="rv-upload" accept="image/png,image/jpeg,image/webp" multiple hidden></label>
    <input type="file" id="rv-replace" accept="image/png,image/jpeg,image/webp" hidden>`;
}

// Ô "Model nhân vật mặc định" cập nhật ngay theo thư viện (giữ lựa chọn đang sửa nếu model còn)
function refreshReviewerSelects() {
  document.querySelectorAll('select[data-rv-select]').forEach(sel => {
    const v = sel.value;
    sel.innerHTML = promptOptions(v, RV_DEFAULT_HEAD, modelList());
    if (sel.value !== v) sel.value = '';
  });
}

function reviewerLibraryChanged(r) {
  state.settings = r.settings;
  renderReviewerLibrary();
  refreshReviewerSelects();
  renderProducts('review');
}

async function uploadReviewers(files) {
  if (!files || !files.length) return;
  const fd = new FormData();
  for (const file of files) fd.append('images', file);
  const r = await api('POST', '/api/review/reviewer-models', fd);
  reviewerLibraryChanged(r);
  toast(`Đã thêm ${r.added.length} model nhân vật ✓`);
}

async function replaceReviewer(id, file) {
  if (!id || !file) return;
  const fd = new FormData();
  fd.append('image', file);
  reviewerLibraryChanged(await api('POST', `/api/review/reviewer-models/${encodeURIComponent(id)}/image`, fd));
  toast('Đã đổi ảnh model ✓');
}

async function renameReviewer(id, name) {
  const m = modelList().find(x => x.id === id);
  if (!m || m.name === name.trim()) return;
  reviewerLibraryChanged(await api('POST', `/api/review/reviewer-models/${encodeURIComponent(id)}`, { name }));
  toast('Đã đổi tên model ✓');
}

async function deleteReviewer(id) {
  const m = modelList().find(x => x.id === id);
  if (!m) return;
  const isDefault = (state.settings.review || {}).default_reviewer_model === id;
  if (!confirm(`Xoá model "${m.name}"? Sản phẩm đang chọn model này sẽ dùng model mặc định${isDefault ? '; model mặc định đổi thành ảnh người mẫu trong thư mục sản phẩm' : ''}.`)) return;
  reviewerLibraryChanged(await api('DELETE', `/api/review/reviewer-models/${encodeURIComponent(id)}`));
  toast('Đã xoá model ✓');
}

// Ô chọn model trên thẻ sản phẩm Video Review (kèm ảnh nhỏ của model đang dùng)
function productReviewerHtml(name, p) {
  if (!hasModels(name)) return '';
  const r = p.reviewer || {};
  const list = modelList();
  const def = (state.settings.review || {}).default_reviewer_model || '';
  const defName = def === '__rotate__' ? `xoay vòng${!r.choice && r.name ? `: ${r.name}` : ''}` : (list.find(m => m.id === def) || {}).name || 'ảnh trong thư mục';
  const using = list.find(m => m.id === r.id);
  const title = r.name ? `${r.name}${r.source === 'folder' ? ' (ảnh trong thư mục sản phẩm)' : ''}` : 'không có ảnh người mẫu';
  return `<label class="p-ip p-rv" title="Model nhân vật đang dùng: ${esc(title)}">${using ? `<img class="p-rv-img" src="${rvImageUrl(using)}" alt="">` : ''}Model
    <select class="small" data-rv>${promptOptions(r.choice || '', [['', `Mặc định (${defName})`], ['folder', RV_FOLDER_LABEL]], list)}</select></label>`;
}

// Gán model cho sản phẩm (1 hoặc nhiều); báo sản phẩm nào đã có kịch bản (cần chạy lại từ B1 để áp dụng)
async function assignReviewer(ids, choice, label) {
  const r = await api('POST', '/api/review/reviewer-model', { productIds: ids, choice });
  if (r.done.length) alert(`Đã gán model "${label}" cho ${r.count} sản phẩm.\n\n${r.done.length} sản phẩm đã có kịch bản, muốn áp dụng model mới thì chọn "Chạy lại từ… → ${r.rerunLabel}" (viết lại kịch bản, tạo lại ảnh và video):\n${r.done.join('\n')}`);
  return r;
}

function getPath(obj, prefix, key) { return prefix ? (obj[prefix] || {})[key] : obj[key]; }

function renderSettings() {
  const s = state.settings;
  $('#settings-form').innerHTML = SETTINGS_SCHEMA.map(group => `<div class="card"><h4>${group.title}</h4>${group.fields.map(([key, label, type, help]) => {
    const v = getPath(s, group.prefix, key);
    const id = `set-${group.prefix || 'g'}-${key}`;
    let input;
    if (type === 'bool') input = `<input type="checkbox" id="${id}" ${v ? 'checked' : ''}>`;
    else if (type === 'textarea') input = `<textarea id="${id}">${esc(v || '')}</textarea>`;
    else if (type === 'ipdefault') input = `<select id="${id}" data-ip-select="${group.prefix}">${promptOptions(v || '', defaultSelectHead(group.prefix))}</select>`;
    else if (type === 'lines') input = `<textarea id="${id}">${esc((v || []).join('\n'))}</textarea>`;
    else if (type === 'rvdefault') input = `<select id="${id}" data-rv-select>${promptOptions(v || '', RV_DEFAULT_HEAD, modelList())}</select>`;
    else if (type.startsWith('select:')) input = `<select id="${id}">${type.slice(7).split('|').map(o => { const [val, txt] = o.split('='); return `<option value="${val}" ${v === val ? 'selected' : ''}>${esc(txt)}</option>`; }).join('')}</select>`;
    else input = `<input type="${type === 'number' ? 'number' : 'text'}" id="${id}" value="${esc(v ?? '')}">`;
    return `<div class="field"><label for="${id}" title="${esc(help || '')}">${esc(label)}</label>${input}</div>`;
  }).join('')}</div>`).join('');
  renderPromptLibrary();
  renderReviewerLibrary();
  const net = $('#set-g-muse_network');
  if (net) {
    const note = document.createElement('div');
    note.className = 'muted net-note';
    net.closest('.field').after(note);
    const show = () => {
      note.innerHTML = net.value === 'vpn'
        ? 'Bật VPN trên máy trước khi chạy và điền <b>Quốc gia cho phép</b> để tool dừng khi VPN rớt. ' +
          'Muốn chỉ Muse đi qua VPN (ChatGPT, Flow giữ mạng thường): trong ExpressVPN → Cài đặt → <b>Split tunneling</b> → ' +
          '"Chỉ cho phép ứng dụng đã chọn dùng VPN" → thêm trình duyệt Muse của tool:<br><code>' + esc(state.museBrowser || '(chưa cài Playwright Chromium)') + '</code>'
        : 'Mỗi tài khoản dùng proxy riêng (nút <b>Proxy</b> trên thẻ tài khoản) hoặc proxy chung bên dưới.';
    };
    net.addEventListener('change', show);
    show();
  }
}

$('#save-settings').addEventListener('click', run(async () => {
  const patch = {};
  for (const group of SETTINGS_SCHEMA) {
    const target = group.prefix ? (patch[group.prefix] = {}) : patch;
    for (const [key, , type] of group.fields) {
      const el = $(`#set-${group.prefix || 'g'}-${key}`);
      if (!el) continue;
      if (type === 'bool') target[key] = el.checked;
      else if (type === 'number') target[key] = el.value === '' ? '' : Number(el.value);
      else if (type === 'lines') target[key] = el.value.split('\n').map(x => x.trim()).filter(Boolean);
      else target[key] = el.value;
    }
  }
  patch.image_prompts = readPromptLibrary();
  state.settings = await api('POST', '/api/settings', patch);
  renderSettings();
  toast('Đã lưu cài đặt ✓');
}));

// ---------------------------------------------------------------------------------------------------------------------
// Header + cảnh báo
// ---------------------------------------------------------------------------------------------------------------------
function renderExtension() {
  const el = $('#ext-status');
  el.textContent = state.extension.connected ? `Extension: đã kết nối${state.extension.version ? ` v${state.extension.version}` : ''}` : 'Extension: CHƯA kết nối';
  el.className = `chip ${state.extension.connected ? 'ok' : 'bad'}`;
}
function addAlert(title, message) {
  const div = document.createElement('div');
  div.className = 'alert';
  div.innerHTML = `<div class="grow"><b>${esc(title)}</b>\n${esc(message || '')}</div><button class="btn small">✕</button>`;
  div.querySelector('button').addEventListener('click', () => div.remove());
  $('#alerts').prepend(div);
}

// ---------------------------------------------------------------------------------------------------------------------
// Tải trạng thái + WebSocket
// ---------------------------------------------------------------------------------------------------------------------
async function loadState() {
  const s = await api('GET', '/api/state');
  state.settings = s.settings;
  state.extension = s.extension;
  state.accounts = s.accounts;
  state.museBrowser = s.museBrowser || '';
  state.defaults = s.defaults || {};
  for (const name of FEATURES) {
    state.features[name] = s.features[name];
    state.logs[name] = s.features[name].logs || [];
  }
  state.logs.muse = s.museLogs || [];
  state.logs.system = s.systemLogs || [];
  for (const name of FEATURES) { renderFeatureState(name); renderProducts(name); renderLog(name); }
  renderLog('muse'); renderLog('system');
  renderAccounts(); renderSettings(); renderExtension();
}

function connectWs() {
  const ws = new WebSocket(`ws://${location.host}/ws`);
  const wsEl = $('#ws-status');
  ws.onopen = () => { wsEl.textContent = 'Server: đã kết nối'; wsEl.className = 'chip ok'; loadState().catch(() => {}); };
  ws.onclose = () => { wsEl.textContent = 'Server: mất kết nối'; wsEl.className = 'chip bad'; setTimeout(connectWs, 2000); };
  ws.onmessage = ev => {
    const { type, data } = JSON.parse(ev.data);
    switch (type) {
      case 'log': appendLog(data.scope, data); break;
      case 'product': updateProduct(data.feature, data.product); break;
      case 'queue': state.features[data.feature].products = data.products; renderProducts(data.feature); break;
      case 'status':
        Object.assign(state.features[data.feature], data);
        renderFeatureState(data.feature);
        if (data.steps) renderProducts(data.feature);
        break;
      case 'accounts': state.accounts = data; renderAccounts(); break;
      case 'extension': state.extension = data; renderExtension(); break;
      case 'settings': state.settings = data; break;
      case 'alert': addAlert(data.title, data.message); break;
      // Server không liên lạc được extension: nhờ content_dashboard.js đánh thức service worker
      case 'wake': window.postMessage({ type: 'SUPER_TOOL_WAKE_EXTENSION' }, '*'); break;
    }
  };
}

FEATURES.forEach(buildFeaturePage);
connectWs();
