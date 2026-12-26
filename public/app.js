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
    ${p.videoBoard && p.status === 'VIDEO_RUNNING' ? `<div class="p-board">${p.videoBoard.map(s => `<span class="vb ${esc(s.state)}">${esc(s.name)}: ${esc(s.text)}</span>`).join('')}</div>` : ''}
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
// Cài đặt: panel trái chọn mục, bên phải là các nhóm cài đặt của mục đó. Mọi mục có sẵn trong trang (chỉ ẩn / hiện) nên
// "Lưu cài đặt" lưu thay đổi của mọi mục cùng lúc.
// Trường: [khoá, nhãn, kiểu, giải thích (hiện dưới ô), { when }]; when(v): chỉ hiện trường khi đúng, v(khoá) = giá trị đang
// sửa của trường khác trong cùng mục.
// ---------------------------------------------------------------------------------------------------------------------
const SETTINGS_SECTIONS = [
  { id: 'general', nav: 'Hệ thống', icon: '⚙️', title: 'Chung', desc: 'Gối đầu, thông báo, Chrome, cổng', groups: [
    { title: 'Chạy', fields: [
      ['pipeline_ahead', 'Số sản phẩm gối đầu (0–9)', 'number', 'Bao nhiêu sản phẩm được làm trước (0 = tuần tự hẳn): mỗi tính năng làm cùng lúc tối đa (số này + 1) sản phẩm. ChatGPT / tạo ảnh vẫn mỗi bước 1 sản phẩm một lúc. Video Muse: các sản phẩm tạo video CÙNG LÚC, mỗi sản phẩm 1 tài khoản Muse riêng; hết tài khoản rảnh thì sản phẩm sau chờ. Video Google Flow vẫn 1 sản phẩm một lúc.'],
      ['notify', 'Thông báo Windows', 'bool', 'Báo khi một tính năng chạy xong hoặc dừng vì lỗi.']
    ] },
    { title: 'Chrome & server', fields: [
      ['chrome_profile', 'Profile Chrome', 'text', 'Tên hoặc thư mục profile Chrome đã đăng nhập ChatGPT + Google Flow (start_tool.bat dùng).'],
      ['port', 'Cổng server', 'number', 'Đổi cổng cần khởi động lại tool.']
    ] }
  ] },
  { id: 'muse', nav: 'Hệ thống', icon: '🎬', title: 'Muse AI', desc: 'Chờ video, chạy ẩn, proxy / VPN', groups: [
    { title: 'Tạo video', fields: [
      ['muse_scene_timeout_min', 'Thời gian chờ 1 video (phút)', 'number', 'Quá thời gian này mà Muse chưa trả video: ghi lỗi cho tài khoản đang dùng rồi chuyển sang tài khoản khác.'],
      ['headless', 'Chạy Muse ẩn', 'bool', 'Không hiện cửa sổ trình duyệt Muse khi tạo video.']
    ] },
    { title: 'Mạng', fields: [
      ['muse_network', 'Mạng cho Muse', 'select:proxy=Proxy có sẵn (riêng từng tài khoản / proxy chung)|vpn=VPN ngoài (ExpressVPN, NordVPN… bật trên máy)'],
      ['muse_countries', 'Quốc gia cho phép', 'text', 'Mã 2 chữ cái, vd US, JP; trống = không kiểm tra. Trước mỗi video tool xem Muse ra Internet từ nước nào; khác danh sách (VPN chưa bật / rớt, proxy sai nước) thì không gửi cho Muse.'],
      ['muse_proxy', 'Proxy chung', 'text', 'Cho tài khoản không đặt proxy riêng; trống = đi thẳng. Dạng http://user:pass@host:port, host:port:user:pass hoặc socks5://host:port. Chỉ Muse đi qua proxy; ChatGPT và Google Flow trên Chrome không bị ảnh hưởng.', { when: v => v('muse_network') !== 'vpn' }]
    ] }
  ] },
  { id: 'mtp', nav: 'Hệ thống', icon: '🔌', title: 'MTP Video API', desc: 'API key, luồng song song, số dư', groups: [
    { title: 'Kết nối', fields: [
      ['mtp_api_key', 'API key', 'password', 'Tạo tại studio.mtpbox.site → 🔑 API Key (dạng mtp_live_...). Dùng khi chọn "MTP Video API" ở ô Tạo video bằng của Video Sale / Video Review.'],
      ['mtp_base_url', 'Địa chỉ API', 'text', 'Mặc định https://studio.mtpbox.site/v1']
    ] },
    { title: 'Tạo video', fields: [
      ['mtp_max_parallel', 'Số video render cùng lúc', 'number', '0 = tự động theo "Luồng tối đa" của tài khoản (xem bằng Kiểm tra kết nối; không đọc được thì 10). Tính cho cả tool (Video Sale + Video Review): các cảnh của 1 sản phẩm và các sản phẩm gối đầu cùng render, quá số này thì cảnh sau chờ luồng trống. Tool cũng giữ giới hạn 15 lệnh tạo / phút của API.'],
      ['mtp_scene_timeout_min', 'Thời gian chờ 1 video (phút)', 'number', 'Quá thời gian mà video chưa xong: gửi lại cảnh đó (tối đa 3 lần) rồi báo lỗi tạo video.']
    ] }
  ] },
  { id: 'sale', nav: 'Tính năng', prefix: 'sale', icon: '🛒', title: 'Video Sale', desc: 'Thư mục, ChatGPT, Flow, Muse, ghép video', groups: [
    { title: 'Thư mục', fields: [
      ['content_dir', 'Ảnh content', 'text'],
      ['product_dir', 'Ảnh sản phẩm', 'text', 'Ghép cặp với ảnh content theo tên file.'],
      ['output_dir', 'Kết quả', 'text']
    ] },
    { title: 'ChatGPT', fields: [
      ['chatgpt_content_urls', 'Link chat viết content', 'lines', 'Mỗi dòng 1 link, dùng xoay vòng.'],
      ['chatgpt_motion_url', 'Link chat viết motion', 'text'],
      ['content_prompt', 'Prompt content', 'textarea'],
      ['content_max_syllables', 'Số âm tiết tối đa mỗi đoạn', 'text', 'Trống = tự tính.']
    ] },
    { title: 'Ảnh nhân vật & motion', fields: [
      ['default_image_prompt', 'Prompt ảnh mặc định', 'ipdefault', 'Cho sản phẩm chưa chọn prompt riêng.'],
      ['motion_prompt_prefix', 'Thêm vào đầu prompt motion', 'textarea'],
      ['motion_prompt_suffix', 'Thêm vào cuối prompt motion', 'textarea']
    ] },
    { title: 'Google Flow', fields: [
      ['flow_url', 'Link Google Flow', 'text'],
      ['flow_image_model', 'Model ảnh', 'text', 'Trống = mặc định của Flow.'],
      ['flow_video_retries', 'Tạo lại khi Flow lỗi video (lần)', 'number', 'Flow báo "Không thành công": xoá cache/cookie của Flow rồi tạo lại cảnh còn thiếu. 0 = dừng ngay.']
    ] },
    { title: 'Muse AI', fields: [
      ['museai_model', 'Model video', 'text', 'Trống = mặc định của Muse.'],
      ['museai_clip_seconds', 'Độ dài 1 clip (giây)', 'number', 'Google Flow luôn 8 giây.']
    ] },
    { title: 'Chạy & ghép video', fields: [
      ['max_retries_per_step', 'Số lần thử lại mỗi bước', 'number', 'Không áp dụng cho bước video.'],
      ['merge_video', 'Ghép video cuối', 'bool'],
      ['normalize_output', 'Chuẩn hoá video cuối', 'bool', 'Encode lại video cuối sau khi ghép.', { when: v => v('merge_video') }]
    ] }
  ] },
  { id: 'review', nav: 'Tính năng', prefix: 'review', icon: '⭐', title: 'Video Review', desc: 'Thư mục, nhân vật, Flow, Muse, B-roll', groups: [
    { title: 'Thư mục', fields: [
      ['input_dir', 'Đầu vào', 'text', 'Mỗi thư mục con (hoặc mỗi ảnh lẻ) là 1 sản phẩm.'],
      ['output_dir', 'Kết quả', 'text']
    ] },
    { title: 'Nhân vật & bối cảnh', fields: [
      ['default_reviewer_model', 'Model nhân vật mặc định', 'rvdefault', 'Ảnh người mẫu gửi kèm cho ChatGPT và Google Flow, cho sản phẩm chưa chọn model riêng.'],
      ['default_image_prompt', 'Prompt ảnh mặc định', 'ipdefault', 'Cho sản phẩm chưa chọn prompt riêng.'],
      ['scene_decor', 'Trang trí theo mùa', 'text', 'Tuỳ chọn: ChatGPT trang trí bối cảnh cửa hàng của 3 cảnh thoại theo mô tả này.']
    ] },
    { title: 'Google Flow & Muse AI', fields: [
      ['flow_url', 'Link Google Flow', 'text'],
      ['flow_image_model', 'Model ảnh Flow', 'text', 'Trống = mặc định của Flow.'],
      ['museai_model', 'Model video Muse', 'text', 'Trống = mặc định của Muse.']
    ] },
    { title: 'B-roll & ghép video', fields: [
      ['broll_enabled', 'Có B-roll', 'bool'],
      ['broll_mode', 'Kiểu B-roll', 'select:in_scene=Trong cảnh (video cảnh tự chèn)|overlay=Video B-roll riêng chèn lên', '', { when: v => v('broll_enabled') }],
      ['merge_video', 'Ghép video cuối', 'bool'],
      ['max_retries_per_step', 'Số lần thử lại mỗi bước', 'number', 'Không áp dụng cho bước video.']
    ] }
  ] },
  { id: 'prompts', nav: 'Nhân vật', icon: '📝', title: 'Prompt ảnh nhân vật', desc: 'Nhiều prompt, chọn theo sản phẩm', bodyId: 'ip-card',
    count: () => ($('#ip-list') ? readPromptLibrary().length : promptList().length),
    intro: 'Mỗi mục là 1 prompt đầy đủ. <b>Video Sale</b>: prompt được chọn thay hẳn prompt gửi Google Flow để tạo ảnh nhân vật. ' +
      '<b>Video Review</b>: prompt được chọn gửi cho ChatGPT làm mô tả nhân vật + bối cảnh bắt buộc khi viết kịch bản 3 cảnh. ' +
      'Chọn prompt mặc định ở mục Video Sale / Video Review, chọn riêng trên thẻ sản phẩm, hoặc tích nhiều sản phẩm rồi gán 1 lần. Bấm <b>Lưu cài đặt</b> sau khi sửa.' },
  { id: 'models', nav: 'Nhân vật', icon: '🧑', title: 'Model nhân vật', desc: 'Ảnh người mẫu cho Video Review', bodyId: 'rv-card',
    count: () => modelList().length,
    intro: 'Ảnh người mẫu (reviewer) gửi kèm cho ChatGPT viết kịch bản và Google Flow tạo ảnh, để giữ đúng 1 nhân vật xuyên suốt các cảnh. ' +
      'Mỗi ảnh là 1 model. Chọn <b>Model nhân vật mặc định</b> ở mục Video Review, chọn riêng trên thẻ sản phẩm, hoặc tích nhiều sản phẩm rồi gán 1 lần. ' +
      'Thêm / đổi tên / đổi ảnh / xoá ở đây <b>được lưu ngay</b>.' },
  // Nhật ký: phần thân có sẵn trong index.html (#log-system), không vẽ lại khi vẽ lại cài đặt
  { id: 'logs', nav: 'Khác', icon: '📜', title: 'Nhật ký hệ thống', desc: 'Server, extension, lỗi', static: true }
];
const settingsFields = () => SETTINGS_SECTIONS.flatMap(sec => (sec.groups || []).flatMap(g => g.fields.map(f => ({ sec, f }))));
const fieldId = (sec, key) => `set-${sec.prefix || 'g'}-${key}`;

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

function renderPromptLibrary(list = promptList()) {
  const card = $('#ip-card');
  if (!card) return;
  card.innerHTML = `<div id="ip-list">${list.map(promptItemHtml).join('') || '<div class="muted ip-empty">Chưa có prompt nào: Video Sale đang dùng prompt gốc, Video Review để ChatGPT tự viết.</div>'}</div>
    <div class="toolbar"><button class="btn small" id="ip-add">+ Thêm prompt</button>
    <button class="btn small" id="ip-add-builtin" title="Thêm 1 prompt mới bắt đầu từ prompt gốc của tool để sửa">+ Thêm từ prompt gốc</button></div>`;
  if (card.dataset.wired) return;
  card.dataset.wired = '1';
  const add = c => {
    const empty = card.querySelector('.ip-empty');
    if (empty) empty.remove();
    $('#ip-list').insertAdjacentHTML('beforeend', promptItemHtml({ id: newPromptId(), ...c }));
    $('#ip-list .ip-item:last-child .ip-name').focus();
  };
  card.addEventListener('click', e => {
    const item = e.target.closest('.ip-item');
    let changed = true;
    if (e.target.matches('[data-ip-del]')) {
      const nm = item.querySelector('.ip-name').value || 'prompt này';
      if (confirm(`Xoá "${nm}"? Sản phẩm đang dùng sẽ về prompt mặc định (bấm Lưu cài đặt để áp dụng).`)) item.remove(); else changed = false;
    } else if (e.target.matches('[data-ip-dup]')) add({ name: `${item.querySelector('.ip-name').value} (bản sao)`, prompt: item.querySelector('.ip-prompt').value });
    else if (e.target.id === 'ip-add') add({});
    else if (e.target.id === 'ip-add-builtin') add({ name: 'Prompt gốc (sửa)', prompt: state.defaults.builtinImagePrompt || '' });
    else changed = false;
    if (!changed) return;
    settingsEdits.prompts = true;
    refreshPromptSelects();
    renderSettingsChrome();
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
  const card = $('#rv-card');
  if (!card) return;
  if (!card.dataset.wired) {
    card.dataset.wired = '1';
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
  card.innerHTML = `<div class="rv-grid">${list.map(reviewerItemHtml).join('') || `<div class="muted ip-empty">Chưa có model nào: sản phẩm dùng ảnh người mẫu trong thư mục của nó (file tên có "reviewer", "mau" hoặc "nguoimau"); không có ảnh thì ChatGPT tự mô tả nhân vật.</div>`}</div>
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
  renderSettingsChrome();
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

// Thay đổi chưa lưu: id các ô đã sửa (→ mục của nó) + danh sách prompt đã sửa. Vẽ lại cài đặt (vd sau khi đổi công cụ tạo
// video ở trang tính năng) giữ nguyên các ô đang sửa; Lưu / Huỷ thay đổi xoá dấu.
const settingsEdits = { fields: new Map(), prompts: false };
const settingsDirty = () => settingsEdits.fields.size > 0 || settingsEdits.prompts;
const dirtySections = () => new Set([...settingsEdits.fields.values(), ...(settingsEdits.prompts ? ['prompts'] : [])]);
state.settingsSection = localStorage.getItem('settingsSection') || 'general';

function fieldHtml(sec, [key, label, type, help]) {
  const v = getPath(state.settings, sec.prefix, key);
  const id = fieldId(sec, key);
  let input;
  if (type === 'bool') input = `<input type="checkbox" class="switch" id="${id}" ${v ? 'checked' : ''}>`;
  else if (type === 'textarea') input = `<textarea id="${id}">${esc(v || '')}</textarea>`;
  else if (type === 'lines') input = `<textarea id="${id}">${esc((v || []).join('\n'))}</textarea>`;
  else if (type === 'ipdefault') input = `<div class="inline"><select id="${id}" data-ip-select="${sec.prefix}">${promptOptions(v || '', defaultSelectHead(sec.prefix))}</select><button type="button" class="btn small" data-goto="prompts">Sửa danh sách prompt</button></div>`;
  else if (type === 'rvdefault') input = `<div class="inline"><select id="${id}" data-rv-select>${promptOptions(v || '', RV_DEFAULT_HEAD, modelList())}</select><button type="button" class="btn small" data-goto="models">Thêm / sửa model</button></div>`;
  else if (type.startsWith('select:')) input = `<select id="${id}">${type.slice(7).split('|').map(o => { const [val, txt] = o.split('='); return `<option value="${val}" ${v === val ? 'selected' : ''}>${esc(txt)}</option>`; }).join('')}</select>`;
  else if (type === 'password') input = `<div class="inline"><input type="password" id="${id}" value="${esc(v ?? '')}" autocomplete="off" spellcheck="false"><button type="button" class="btn small" data-reveal="${id}">Hiện</button><button type="button" class="btn small" data-mtp-check>Kiểm tra kết nối</button></div><div class="help" id="mtp-check-result" hidden></div>`;
  else input = `<input type="${type === 'number' ? 'number' : 'text'}" id="${id}" value="${esc(v ?? '')}">`;
  return `<div class="field" data-field="${id}"><label for="${id}">${esc(label)}</label><div class="field-input">${input}<div class="help" id="help-${id}" ${help ? '' : 'hidden'}>${esc(help || '')}</div></div></div>`;
}

function sectionHtml(sec) {
  const body = sec.groups
    ? sec.groups.map(g => `<div class="set-group"><h4>${esc(g.title)}</h4>${g.fields.map(f => fieldHtml(sec, f)).join('')}</div>`).join('')
    : `<div class="set-group" id="${sec.bodyId}"></div>`;
  return `<div class="set-section" data-sec="${sec.id}">
    <div class="set-head"><h2>${sec.icon} ${esc(sec.title)}</h2>${sec.intro ? `<div class="muted">${sec.intro}</div>` : ''}</div>${body}</div>`;
}

function renderSettings() {
  // Giữ các ô đang sửa (chưa lưu)
  const keep = [...settingsEdits.fields.keys()].map(id => document.getElementById(id)).filter(Boolean)
    .map(el => [el.id, el.type === 'checkbox' ? el.checked : el.value]);
  const keepPrompts = settingsEdits.prompts && $('#ip-list') ? readPromptLibrary() : null;
  $('#settings-form').innerHTML = SETTINGS_SECTIONS.filter(sec => !sec.static).map(sectionHtml).join('');
  renderPromptLibrary(keepPrompts || promptList());
  renderReviewerLibrary();
  for (const [id, v] of keep) {
    const el = document.getElementById(id);
    if (el.type === 'checkbox') el.checked = v; else el.value = v;
  }
  if (keepPrompts) refreshPromptSelects();
  const net = $('#set-g-muse_network');
  if (net) {
    const help = $('#help-set-g-muse_network');
    const show = () => {
      help.hidden = false;
      help.innerHTML = net.value === 'vpn'
        ? 'Tool bỏ qua mọi proxy, Muse đi qua mạng của máy. Bật VPN trên máy trước khi chạy và điền <b>Quốc gia cho phép</b> để tool dừng khi VPN rớt. ' +
          'Muốn chỉ Muse đi qua VPN (ChatGPT, Flow giữ mạng thường): trong ExpressVPN → Cài đặt → <b>Split tunneling</b> → ' +
          '"Chỉ cho phép ứng dụng đã chọn dùng VPN" → thêm trình duyệt Muse của tool:<br><code>' + esc(state.museBrowser || '(chưa cài Playwright Chromium)') + '</code>'
        : 'Mỗi tài khoản dùng proxy riêng (nút <b>Proxy</b> trên thẻ tài khoản) hoặc <b>Proxy chung</b> bên dưới.';
    };
    net.addEventListener('change', show);
    show();
  }
  applyFieldConditions();
  showSettingsSection(state.settingsSection);
}

// Trường chỉ hiện khi cần (vd Proxy chung chỉ khi mạng = proxy, Kiểu B-roll chỉ khi có B-roll)
function applyFieldConditions() {
  for (const { sec, f } of settingsFields()) {
    const opts = f[4];
    if (!opts || !opts.when) continue;
    const row = document.querySelector(`[data-field="${fieldId(sec, f[0])}"]`);
    if (!row) continue;
    const v = key => { const el = document.getElementById(fieldId(sec, key)); return !el ? undefined : el.type === 'checkbox' ? el.checked : el.value; };
    row.hidden = !opts.when(v);
  }
}

function showSettingsSection(id) {
  if (!SETTINGS_SECTIONS.some(sec => sec.id === id)) id = 'general';
  state.settingsSection = id;
  localStorage.setItem('settingsSection', id);
  document.querySelectorAll('#page-settings .set-section').forEach(el => el.classList.toggle('active', el.dataset.sec === id));
  renderSettingsChrome();
}

// Panel trái (mục, số prompt / model, dấu chưa lưu) + thanh Lưu + chấm trên tab "Cài đặt"
function renderSettingsChrome() {
  const dirty = dirtySections();
  let group = '';
  $('#set-nav').innerHTML = SETTINGS_SECTIONS.map(sec => {
    const head = sec.nav !== group ? `<div class="set-nav-group">${esc(sec.nav)}</div>` : '';
    group = sec.nav;
    const n = sec.count ? sec.count() : null;
    return `${head}<button type="button" data-sec="${sec.id}" class="${sec.id === state.settingsSection ? 'active' : ''}">
      <span class="ico">${sec.icon}</span><span class="ttl">${esc(sec.title)}</span>
      ${dirty.has(sec.id) ? '<span class="dirty" title="Có thay đổi chưa lưu">●</span>' : n != null ? `<span class="badge">${n}</span>` : ''}
      <small>${esc(sec.desc)}</small></button>`;
  }).join('');
  const isDirty = settingsDirty();
  $('#set-actions').classList.toggle('dirty', isDirty);
  $('#set-dirty').innerHTML = isDirty
    ? `● Có thay đổi chưa lưu ở: ${[...dirty].map(id => esc((SETTINGS_SECTIONS.find(sec => sec.id === id) || {}).title || id)).join(', ')}`
    : 'Mọi thay đổi đã được lưu';
  $('#discard-settings').hidden = !isDirty;
  $('#dot-settings').className = `run-dot ${isDirty ? 'paused' : ''}`;
}

$('#set-nav').addEventListener('click', e => {
  const b = e.target.closest('button[data-sec]');
  if (!b) return;
  showSettingsSection(b.dataset.sec);
  window.scrollTo({ top: 0 });
});
// MTP: hiện / ẩn key, kiểm tra kết nối bằng key + địa chỉ đang nhập (chưa cần lưu)
$('#settings-form').addEventListener('click', e => {
  const reveal = e.target.closest('[data-reveal]');
  if (reveal) {
    const el = document.getElementById(reveal.dataset.reveal);
    el.type = el.type === 'password' ? 'text' : 'password';
    reveal.textContent = el.type === 'password' ? 'Hiện' : 'Ẩn';
  }
  if (e.target.closest('[data-mtp-check]')) run(checkMtp)();
});
async function checkMtp() {
  const out = $('#mtp-check-result');
  out.hidden = false;
  out.textContent = 'Đang kiểm tra…';
  try {
    const { account } = await api('POST', '/api/mtp/check', { api_key: $('#set-g-mtp_api_key').value.trim(), base_url: $('#set-g-mtp_base_url').value.trim() });
    const a = (account && (account.account || account.data)) || account || {};
    const pick = (...keys) => { for (const k of keys) if (a[k] !== undefined && a[k] !== null) return a[k]; return null; };
    const parts = [
      ['Credits', pick('balance_credits', 'credits', 'credit_balance')],
      ['Số dư', pick('balance_vnd', 'balance', 'vnd')],
      ['Luồng tối đa', pick('max_concurrency', 'max_concurrent', 'concurrency_limit')],
      ['Đang chạy', pick('running', 'running_tasks', 'active_tasks')]
    ].filter(([, v]) => v !== null).map(([k, v]) => `${k}: <b>${esc(typeof v === 'number' ? v.toLocaleString('vi-VN') : v)}</b>`);
    out.innerHTML = `<span style="color:var(--ok)">✓ Kết nối được.</span> ${parts.join(' · ') || esc(JSON.stringify(a).slice(0, 300))}`;
  } catch (err) {
    out.innerHTML = `<span style="color:var(--bad)">✗ ${esc(err.message)}</span>`;
  }
}

$('#settings-form').addEventListener('click', e => {
  const b = e.target.closest('[data-goto]');
  if (b) { showSettingsSection(b.dataset.goto); window.scrollTo({ top: 0 }); }
});
// Sửa 1 ô → đánh dấu chưa lưu (thư viện model lưu ngay nên không tính)
const onSettingsEdit = e => {
  const el = e.target;
  if (!el.id || !el.id.startsWith('set-') || el.type === 'file') return;
  const sec = el.closest('.set-section');
  if (!sec || sec.dataset.sec === 'models') return;
  if (!settingsEdits.fields.has(el.id)) { settingsEdits.fields.set(el.id, sec.dataset.sec); renderSettingsChrome(); }
  applyFieldConditions();
};
$('#settings-form').addEventListener('input', onSettingsEdit);
$('#settings-form').addEventListener('change', onSettingsEdit);
$('#settings-form').addEventListener('input', e => { if (e.target.closest('#ip-list') && !settingsEdits.prompts) { settingsEdits.prompts = true; renderSettingsChrome(); } });
window.addEventListener('beforeunload', e => { if (settingsDirty()) { e.preventDefault(); e.returnValue = ''; } });

function clearSettingsEdits() {
  settingsEdits.fields.clear();
  settingsEdits.prompts = false;
}

$('#discard-settings').addEventListener('click', () => {
  if (!confirm('Bỏ mọi thay đổi chưa lưu?')) return;
  clearSettingsEdits();
  renderSettings();
});

$('#save-settings').addEventListener('click', run(async () => {
  const patch = {};
  for (const { sec, f: [key, , type] } of settingsFields()) {
    const target = sec.prefix ? (patch[sec.prefix] = patch[sec.prefix] || {}) : patch;
    const el = document.getElementById(fieldId(sec, key));
    if (!el) continue;
    if (type === 'bool') target[key] = el.checked;
    else if (type === 'number') target[key] = el.value === '' ? '' : Number(el.value);
    else if (type === 'lines') target[key] = el.value.split('\n').map(x => x.trim()).filter(Boolean);
    else target[key] = el.value;
  }
  patch.image_prompts = readPromptLibrary();
  state.settings = await api('POST', '/api/settings', patch);
  clearSettingsEdits();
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
