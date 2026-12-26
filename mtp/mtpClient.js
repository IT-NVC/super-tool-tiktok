// Client REST API "MTP Video Studio" (https://studio.mtpbox.site/v1) — tạo video AI qua API của bên thứ 3.
// Cài đặt chung: mtp_api_key (mtp_live_...), mtp_base_url, mtp_max_parallel (số video cùng lúc, cả 2 tính năng;
// 0 / trống = tự động theo "luồng tối đa" của tài khoản trong GET /v1/account, không đọc được thì 10).
//
// Docs không ghi đủ JSON trả về, nên các trường được đọc mềm (id / status / download_url / output_url / error ...).
// Giới hạn của API: N luồng song song (mặc định 10-15) và 15 lệnh tạo / phút → client giữ 2 giới hạn đó cho CẢ tool
// (Video Sale + Video Review dùng chung 1 client), gặp 429 thì chờ rồi gửi lại.
const fs = require('fs');
const path = require('path');

const DEFAULT_BASE = 'https://studio.mtpbox.site/v1';
const CREATES_PER_MIN = 15;

// kind: auth (sai / thu hồi key), balance (hết Credits), bad_request (sai tham số), rate (429), busy (5xx / mạng),
// failed (tác vụ lỗi), timeout
class MtpError extends Error {
  constructor(kind, message, extra = {}) {
    super(message);
    this.name = 'MtpError';
    this.mtpKind = kind;
    Object.assign(this, extra);
  }
  /** Lỗi gửi lại được (chờ rồi thử lại cùng lệnh). */
  get retryable() { return this.mtpKind === 'rate' || this.mtpKind === 'busy'; }
}

const sleep = ms => new Promise(r => setTimeout(r, ms));
const mimeOf = file => ({ '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.webp': 'image/webp', '.mp4': 'video/mp4' }[path.extname(file).toLowerCase()] || 'application/octet-stream');
const errText = body => {
  if (!body || typeof body !== 'object') return '';
  const e = body.error;
  return (e && typeof e === 'object' ? e.message || e.code : e) || body.message || body.detail || '';
};

class MtpClient {
  constructor({ getSettings, fetchImpl, sleepImpl } = {}) {
    this.getSettings = getSettings || (() => ({}));
    this.fetch = fetchImpl || ((...a) => fetch(...a));
    this.sleep = sleepImpl || sleep;
    this.running = 0;          // video đang render (đã giữ chỗ)
    this.waiters = [];         // chờ chỗ trống (FIFO)
    this.creates = [];         // thời điểm các lệnh tạo trong 60 giây gần nhất
    this.createChain = Promise.resolve();
  }

  settings() { return this.getSettings() || {}; }
  baseUrl(over) { return String((over && over.base_url) || this.settings().mtp_base_url || DEFAULT_BASE).replace(/\/+$/, ''); }
  apiKey(over) { return String((over && over.api_key) || this.settings().mtp_api_key || '').trim(); }
  maxParallel() {
    const set = Number(this.settings().mtp_max_parallel);
    return Math.max(1, Math.min(50, set > 0 ? set : this.accountLimit || 10));
  }

  /** Ghi nhớ luồng tối đa của tài khoản từ response GET /v1/account. */
  noteLimit(data) {
    const a = (data && (data.account || data.data)) || data || {};
    const v = ['max_concurrency', 'max_concurrent', 'concurrency_limit', 'max_threads', 'max_parallel', 'concurrency']
      .map(k => Number(a[k] ?? (data || {})[k])).find(n => Number.isFinite(n) && n > 0);
    if (v) this.accountLimit = v;
    this.limitAt = Date.now();
    return data;
  }

  /** Cài đặt để tự động: đọc lại luồng tối đa của tài khoản (tối đa 5 phút / lần; lỗi thì giữ mức cũ). */
  async syncLimit() {
    if (Number(this.settings().mtp_max_parallel) > 0 || (this.limitAt && Date.now() - this.limitAt < 300000)) return;
    try { await this.account(); } catch (e) { this.limitAt = Date.now(); }
  }

  /** Gọi API → JSON. Lỗi HTTP / ok:false → MtpError đúng loại. over: { api_key, base_url } để thử key chưa lưu. */
  async request(method, pathname, { json, form, over, auth = true } = {}) {
    const key = this.apiKey(over);
    if (auth && !key) throw new MtpError('auth', 'Chưa nhập API key MTP Video Studio (Cài đặt → MTP Video API).');
    const headers = {};
    if (auth) headers.Authorization = `Bearer ${key}`;
    let body;
    if (json !== undefined) { headers['Content-Type'] = 'application/json'; body = JSON.stringify(json); }
    if (form) body = form;
    let res;
    try {
      res = await this.fetch(`${this.baseUrl(over)}${pathname}`, { method, headers, body });
    } catch (e) {
      throw new MtpError('busy', `Không kết nối được MTP Video Studio: ${e.message}`);
    }
    const text = await res.text();
    let data = null;
    try { data = text ? JSON.parse(text) : {}; } catch (e) {
      // Trang HTML / chữ thường: sai Địa chỉ API hoặc máy chủ lỗi
      data = { message: `HTTP ${res.status}, phản hồi không phải của API (kiểm tra Địa chỉ API): ${text.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 120)}` };
    }
    const msg = errText(data) || `HTTP ${res.status}`;
    if (res.status === 401 || res.status === 403) throw new MtpError('auth', `MTP: API key sai, đã thu hồi hoặc tài khoản bị khoá (${msg}).`, { status: res.status });
    // MTP trả 402 / 4xx cả khi hệ thống bảo trì / quá tải (kèm "đã hoàn Credits"): lỗi tạm, gửi lại sau
    const refunded = !!(data && data.refunded) || /hoàn\s*\d*\s*%?\s*credits?|refund/i.test(msg);
    if (res.status >= 400 && (/bảo trì|quá tải|maintenance|overload/i.test(msg) || (res.status === 402 && /thử lại|try again/i.test(msg)))) {
      throw new MtpError('busy', `MTP: hệ thống tạm bảo trì / quá tải (${msg}).`, { status: res.status, refunded });
    }
    if (res.status === 402) throw new MtpError('balance', `MTP: số dư Credits không đủ, nạp thêm tại studio.mtpbox.site (${msg}).`, { status: res.status });
    if (res.status === 429) throw new MtpError('rate', `MTP: chạm giới hạn luồng / lệnh mỗi phút (${msg}).`, { status: res.status });
    if (res.status >= 500) throw new MtpError('busy', `MTP: máy chủ tạm bận (${msg})${data && data.refunded ? ', đã hoàn Credits' : ''}.`, { status: res.status, refunded: !!(data && data.refunded) });
    if (res.status >= 400) throw new MtpError('bad_request', `MTP từ chối lệnh: ${msg}`, { status: res.status });
    if (data && data.ok === false) throw new MtpError('bad_request', `MTP từ chối lệnh: ${msg}`);
    return data;
  }

  async account(over) {
    const data = await this.request('GET', '/account', { over });
    return over && over.api_key && over.api_key !== this.apiKey() ? data : this.noteLimit(data);
  }
  models() { return this.request('GET', '/models', { auth: false }); }

  /** Tải 1 file tham chiếu lên → mã "mtp_file_..." (hiệu lực 24 giờ). */
  async upload(file) {
    const form = new FormData();
    form.append('file', new Blob([fs.readFileSync(file)], { type: mimeOf(file) }), path.basename(file));
    const data = await this.request('POST', '/uploads', { form });
    const url = data.url || data.file_url || (data.file && (data.file.url || data.file.id)) || (data.data && data.data.url) || data.id;
    if (!url) throw new MtpError('bad_request', `MTP không trả mã file khi tải "${path.basename(file)}" lên.`);
    return url;
  }

  /** Gửi lệnh tạo → { id, raw }. Giữ giới hạn 15 lệnh / phút cho cả tool. */
  async create(body) {
    const gate = this.createChain.then(() => this.waitCreateSlot());
    this.createChain = gate.catch(() => {});
    await gate;
    const data = await this.request('POST', '/generations', { json: body });
    const id = data.id || data.generation_id || (data.generation && data.generation.id) || (data.data && data.data.id);
    if (!id) throw new MtpError('bad_request', 'MTP không trả mã tác vụ (id) sau khi gửi lệnh tạo.');
    return { id: String(id), raw: data };
  }

  async waitCreateSlot() {
    for (;;) {
      const now = Date.now();
      this.creates = this.creates.filter(t => now - t < 60000);
      if (this.creates.length < CREATES_PER_MIN) { this.creates.push(now); return; }
      await this.sleep(60000 - (now - this.creates[0]) + 200);
    }
  }

  /** Trạng thái tác vụ → { status: queued|running|completed|failed, progress, url, error, refunded, raw }. */
  async status(id) {
    const raw = await this.request('GET', `/generations/${encodeURIComponent(id)}`);
    const d = raw.generation || raw.data || raw;
    const status = String(d.status || raw.status || '').toLowerCase();
    return {
      status: ['succeeded', 'success', 'done'].includes(status) ? 'completed' : ['error', 'cancelled', 'canceled'].includes(status) ? 'failed' : status,
      progress: Number(d.progress ?? raw.progress) || 0,
      url: d.download_url || d.output_url || raw.download_url || raw.output_url || '',
      error: errText(d) || errText(raw),
      refunded: !!(d.refunded || raw.refunded),
      raw
    };
  }

  /** Tải video về file (ghi file tạm rồi đổi tên). Link đã ký → không gửi key; khác máy chủ API cũng không gửi key. */
  async download(id, url, target) {
    const base = new URL(this.baseUrl());
    const tries = [];
    if (url) tries.push({ url, auth: new URL(url, base).origin === base.origin });
    tries.push({ url: `${this.baseUrl()}/media/${encodeURIComponent(id)}`, auth: true });
    let last = null;
    for (const t of tries) {
      try {
        const res = await this.fetch(new URL(t.url, base).href, { headers: t.auth ? { Authorization: `Bearer ${this.apiKey()}` } : {} });
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        const buf = Buffer.from(await res.arrayBuffer());
        if (buf.length < 1000) throw new Error(`file quá nhỏ (${buf.length} byte)`);
        const tmp = `${target}.part`;
        fs.mkdirSync(path.dirname(target), { recursive: true });
        fs.writeFileSync(tmp, buf);
        fs.renameSync(tmp, target);
        return buf.length;
      } catch (e) { last = e; }
    }
    throw new MtpError('busy', `Không tải được video MTP (${id}): ${last && last.message}`);
  }

  // ---- Giới hạn số video render cùng lúc (cả tool) ----
  async acquire(isAlive = () => true) {
    while (this.running >= this.maxParallel()) {
      if (!isAlive()) return false;
      await new Promise(r => { this.waiters.push(r); setTimeout(r, 2000); });
    }
    this.running++;
    return true;
  }

  release() {
    this.running = Math.max(0, this.running - 1);
    const w = this.waiters.shift();
    if (w) w();
  }
}

// 1 client cho cả tool: Video Sale + Video Review chung giới hạn luồng / lệnh mỗi phút
let shared = null;
function sharedMtpClient(getSettings) {
  if (!shared) shared = new MtpClient({ getSettings });
  return shared;
}

module.exports = { MtpClient, MtpError, DEFAULT_BASE, sharedMtpClient };
