// Nhiều tài khoản Muse AI (cách làm của multi-muse-ai: mỗi tài khoản 1 cookie, điều khiển muse.ai bằng Playwright).
//
// - Kiểm tra tài khoản trước khi dùng: cookie còn vào được ô chat không, đọc "Mức sử dụng" (hạn mức tuần).
// - Theo dõi hạn mức tuần: % đã dùng, ngày Muse đặt lại hạn mức (resetAt), số video đã tạo trong tuần.
// - Tái sử dụng: tài khoản hết hạn mức / bị giới hạn được khoá tới ngày đặt lại, qua ngày đó tool tự kiểm tra lại và
//   đưa về "Sẵn sàng". Tài khoản bị "không hỗ trợ quốc gia" khoá cho tới khi người dùng tự mở khoá.
// - Cấp phát: mỗi tài khoản chỉ làm 1 việc một lúc. Mọi sản phẩm đang tạo video cùng lúc (gối đầu trong 1 tính năng,
//   hoặc Video Sale + Video Review) nhận các tài khoản khác nhau. Trả tài khoản → phát sự kiện 'freed' để sản phẩm đang
//   chờ tài khoản lấy ngay.
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const EventEmitter = require('events');
const { MuseSession, parseCookies, loginInteractive, openAccountBrowser, shutdown } = require('./muse');
const { MuseError, KIND_LABEL } = require('./museErrors');
const proxyLib = require('./proxy');

const USAGE_TTL = 30 * 60 * 1000; // số liệu hạn mức cũ hơn 30 phút thì kiểm tra lại trước khi dùng
const RECHECK_AFTER_RESET = 60 * 60 * 1000; // đã qua ngày đặt lại mà vẫn hết: 1 tiếng kiểm tra lại 1 lần
const EXHAUSTED_NO_DATE_RECHECK = 6 * 60 * 60 * 1000; // hết hạn mức mà không đọc được ngày đặt lại
const LIMIT_FALLBACK = 24 * 60 * 60 * 1000; // bị giới hạn mà không biết ngày đặt lại: khoá 24 tiếng
const AUTO_RECHECK_EVERY = 20 * 60 * 1000;
const PROXY_RECHECK = 10 * 60 * 1000; // proxy lỗi: 10 phút sau tự thử lại
const NETWORK_RECHECK = 60 * 1000; // sai quốc gia (VPN chưa bật / rớt): 1 phút sau thử lại

const MONTHS_EN = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec'];

/**
 * Ngày Muse đặt lại hạn mức, từ chữ trong mục "Mức sử dụng".
 * VD: "Giới hạn hàng tuần sẽ đặt lại vào 24 tháng 12", "Resets on Dec 24 at 9:00 AM". Trả về mốc thời gian (ms) hoặc null.
 */
function parseResetAt(text, now = Date.now()) {
  const t = String(text || '');
  if (!t.trim()) return null;
  let day = null, month = null, year = null;
  let m = t.match(/(\d{1,2})\s*(?:tháng|th)\s*(\d{1,2})(?:[,\s]+(?:năm\s*)?(\d{4}))?/i) || t.match(/(\d{1,2})\s*[/-]\s*(\d{1,2})(?:\s*[/-]\s*(\d{4}))?/);
  if (m) { day = +m[1]; month = +m[2]; year = m[3] ? +m[3] : null; }
  if (!m) {
    m = t.match(/\b(jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)[a-z]*\.?\s+(\d{1,2})(?:,?\s+(\d{4}))?/i);
    if (m) { month = MONTHS_EN.indexOf(m[1].toLowerCase()) + 1; day = +m[2]; year = m[3] ? +m[3] : null; }
  }
  if (!m) {
    m = t.match(/\b(\d{1,2})\s+(jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)[a-z]*\.?(?:\s+(\d{4}))?/i);
    if (m) { day = +m[1]; month = MONTHS_EN.indexOf(m[2].toLowerCase()) + 1; year = m[3] ? +m[3] : null; }
  }
  if (!day || !month || month > 12 || day > 31) return null;
  let hh = 0, mm = 0;
  const tm = t.match(/(\d{1,2}):(\d{2})\s*(AM|PM|SA|CH)?/i);
  if (tm) {
    hh = +tm[1]; mm = +tm[2];
    const ap = (tm[3] || '').toUpperCase();
    if ((ap === 'PM' || ap === 'CH') && hh < 12) hh += 12;
    if ((ap === 'AM' || ap === 'SA') && hh === 12) hh = 0;
  }
  const base = new Date(now);
  let y = year || base.getFullYear();
  let at = new Date(y, month - 1, day, hh, mm).getTime();
  // Không ghi năm mà ngày đã qua lâu (vd tháng 1 khi đang tháng 12) → năm sau
  if (!year && at < now - 2 * 86400000) at = new Date(y + 1, month - 1, day, hh, mm).getTime();
  return at;
}

const fmtDate = ts => (ts ? new Date(ts).toLocaleString('vi-VN', { hour12: false, day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' }) : '');

class MuseAccountPool extends EventEmitter {
  constructor({ dataDir, logger, getSettings }) {
    super();
    this.file = path.join(dataDir, 'muse_accounts.json');
    this.logger = logger;
    this.getSettings = getSettings || (() => ({}));
    this.accounts = this.load();
    this.sessions = new Map(); // accountId -> MuseSession
    this.leases = new Map(); // accountId -> { feature, label, since }
    this.checking = new Set();
    // Mỗi sản phẩm đang chờ tài khoản rảnh nghe 'freed' (tối đa 10 sản phẩm gối đầu × 2 tính năng)
    this.setMaxListeners(100);
    this.loginBusy = false;
    this.browserOpen = new Set();
    for (const a of this.accounts) if (a.status === 'checking') a.status = a.usage ? 'ok' : 'new';
    this.timer = setInterval(() => this.autoRecheck().catch(() => {}), AUTO_RECHECK_EVERY);
  }

  load() {
    try { return JSON.parse(fs.readFileSync(this.file, 'utf8')); } catch (e) { return []; }
  }

  save() {
    try {
      fs.mkdirSync(path.dirname(this.file), { recursive: true });
      const tmp = this.file + '.tmp';
      fs.writeFileSync(tmp, JSON.stringify(this.accounts, null, 2));
      fs.renameSync(tmp, this.file);
    } catch (e) {
      this.logger.error(`Không lưu được danh sách tài khoản Muse: ${e.message}`);
    }
    this.emit('changed');
  }

  get(id) { return this.accounts.find(a => a.id === id); }

  // --------------------------------------------------------------------------------------------------------------
  // Trạng thái hiển thị
  // --------------------------------------------------------------------------------------------------------------
  usable(acc, now = Date.now()) {
    if (!acc.enabled) return { ok: false, reason: 'Đang tắt' };
    const lease = this.leases.get(acc.id);
    if (lease) return { ok: false, busy: true, reason: `Đang tạo video cho ${this.describeLease(acc.id)}` };
    if (this.checking.has(acc.id)) return { ok: false, busy: true, reason: 'Đang kiểm tra' };
    if (acc.status === 'invalid') return { ok: false, reason: 'Cookie lỗi — cần đăng nhập lại' };
    if (acc.status === 'proxy') {
      if (now - (acc.lastCheckAt || 0) >= PROXY_RECHECK) return { ok: false, recheck: true, reason: 'Proxy lỗi, tới lúc thử lại' };
      return { ok: false, reason: `Proxy lỗi: ${acc.lastError || ''}`.trim() };
    }
    if (acc.status === 'network') {
      if (now - (acc.lastCheckAt || 0) >= NETWORK_RECHECK) return { ok: false, recheck: true, reason: 'Sai mạng / quốc gia, tới lúc thử lại' };
      return { ok: false, reason: acc.lastError || 'Mạng của Muse không đúng quốc gia' };
    }
    if (acc.block) {
      if (acc.block.reason === 'region') return { ok: false, reason: 'Muse không hỗ trợ quốc gia/khu vực của tài khoản này' };
      const until = acc.block.until || acc.block.at + LIMIT_FALLBACK;
      if (now < until) return { ok: false, reason: `Bị giới hạn tới ${fmtDate(until)}` };
      return { ok: false, recheck: true, reason: 'Đã tới ngày đặt lại hạn mức, cần kiểm tra lại' };
    }
    if (acc.status === 'exhausted' || (acc.usage && acc.usage.exhausted)) {
      const resetAt = acc.usage && acc.usage.resetAt;
      const checkedAt = acc.lastCheckAt || (acc.usage && acc.usage.checkedAt) || 0;
      if (resetAt && now < resetAt) return { ok: false, reason: `Hết hạn mức tuần, đặt lại ${fmtDate(resetAt)}` };
      const wait = resetAt ? RECHECK_AFTER_RESET : EXHAUSTED_NO_DATE_RECHECK;
      if (now - checkedAt >= wait) return { ok: false, recheck: true, reason: 'Hết hạn mức, tới lúc kiểm tra lại' };
      return { ok: false, reason: 'Hết hạn mức tuần (chờ kiểm tra lại)' };
    }
    const stale = acc.status === 'new' || acc.status === 'error' || !acc.usage || now - (acc.lastCheckAt || acc.usage.checkedAt || 0) > USAGE_TTL;
    return { ok: true, stale, reason: 'Sẵn sàng' };
  }

  publicAccount(a) {
    const u = this.usable(a);
    const lease = this.leases.get(a.id);
    return {
      id: a.id, name: a.name, group: a.group || '', enabled: a.enabled, status: a.status,
      usable: u.ok, reason: u.reason, lastError: a.lastError || null, usageError: a.usageError || null, lastCheckAt: a.lastCheckAt || null,
      proxy: proxyLib.mask(a.proxy || ''), proxyText: proxyLib.describe(a, this.getSettings()), egress: a.egress || null,
      usage: a.usage || null, resetAtText: a.usage && a.usage.resetAt ? fmtDate(a.usage.resetAt) : '',
      block: a.block ? { ...a.block, untilText: a.block.until ? fmtDate(a.block.until) : '' } : null,
      done: a.done || 0, week: a.week || null, lastOkAt: a.lastOkAt || null, lastUsedAt: a.lastUsedAt || null,
      lease: lease || null, checking: this.checking.has(a.id),
      history: (a.history || []).slice(-15).reverse()
    };
  }

  list() { return this.accounts.map(a => this.publicAccount(a)); }

  summary() {
    const list = this.accounts.map(a => ({ a, u: this.usable(a) }));
    return {
      total: this.accounts.length,
      enabled: this.accounts.filter(a => a.enabled).length,
      usable: list.filter(x => x.u.ok).length,
      busy: list.filter(x => x.u.busy).length,
      recheck: list.filter(x => x.u.recheck).length
    };
  }

  // Có tài khoản nào có thể dùng (ngay, hoặc sau khi kiểm tra lại) không. Dùng trước khi bấm chạy.
  hasCandidate() {
    return this.accounts.some(a => { const u = this.usable(a); return u.ok || u.recheck || (u.busy && a.enabled); });
  }

  /** Tài khoản chưa thử nhưng đang bận (sản phẩm khác đang dùng, hoặc đang kiểm tra): có thể chờ nó rảnh. */
  busyAccounts(exclude = null) {
    return this.accounts.filter(a => a.enabled && (this.leases.has(a.id) || this.checking.has(a.id)) && !(exclude && exclude.has(a.id)));
  }

  /** Tài khoản đang làm cho ai, vd "Video Sale: Sản phẩm 2" ('' nếu đang rảnh). */
  describeLease(id) {
    const lease = this.leases.get(id);
    if (!lease) return this.checking.has(id) ? 'đang kiểm tra' : '';
    const feature = lease.feature === 'sale' ? 'Video Sale' : lease.feature === 'review' ? 'Video Review' : lease.feature;
    return lease.label ? `${feature}: ${lease.label}` : feature;
  }

  describeUnavailable(tried = null) {
    if (!this.accounts.length) return 'Chưa có tài khoản Muse nào. Vào tab "Tài khoản Muse" để thêm.';
    // Tài khoản đã thử cho sản phẩm này mà lỗi: hiện lỗi vừa gặp
    return this.accounts
      .map(a => `• ${a.name}: ${tried && tried.has(a.id) ? `đã thử, lỗi: ${a.lastError || this.usable(a).reason}` : this.usable(a).reason}`)
      .join('\n');
  }

  // --------------------------------------------------------------------------------------------------------------
  // Thêm / sửa / xoá
  // --------------------------------------------------------------------------------------------------------------
  add({ name, cookie, group, proxy }) {
    if (!parseCookies(cookie).length) throw new Error('Không đọc được cookie nào');
    const p = this.normProxy(proxy);
    const acc = {
      id: crypto.randomUUID(), name: (name || '').trim() || `Muse ${this.accounts.length + 1}`, group: (group || '').trim(),
      cookie, proxy: p, enabled: true, status: 'new', done: 0, createdAt: Date.now(), history: []
    };
    this.accounts.push(acc);
    this.save();
    this.check(acc).catch(() => {});
    return acc;
  }

  /** Kiểm tra chuỗi proxy người dùng nhập → chuỗi lưu ('' = dùng proxy chung, 'direct' = không proxy). */
  normProxy(proxy) {
    const s = String(proxy || '').trim();
    if (!s) return '';
    if (/^(direct|none|off|không|khong)$/i.test(s)) return proxyLib.DIRECT;
    proxyLib.parseProxy(s); // sai định dạng → lỗi
    return s;
  }

  /** Proxy Playwright của tài khoản (riêng → chung → không). Sai định dạng → MuseError('proxy'). */
  proxyFor(acc) {
    try {
      return proxyLib.parseProxy(proxyLib.effectiveProxy(acc, this.getSettings()));
    } catch (e) {
      throw new MuseError('proxy', e.message);
    }
  }

  async update(id, { name, cookie, enabled, group, proxy }) {
    const acc = this.get(id);
    if (!acc) throw new Error('Không tìm thấy tài khoản');
    // Ô proxy trên giao diện hiện bản đã ẩn mật khẩu: gửi lại y nguyên = không đổi
    if (proxy !== undefined && String(proxy).trim() !== proxyLib.mask(acc.proxy || '')) {
      if (this.leases.has(id)) throw new Error('Tài khoản đang tạo video, thử lại sau');
      acc.proxy = this.normProxy(proxy);
      // Đổi vùng mạng: khoá "không hỗ trợ quốc gia" cũ không còn đúng, kiểm tra lại từ đầu
      if (acc.block && acc.block.reason === 'region') delete acc.block;
      acc.status = 'new';
      acc.lastError = null;
      delete acc.egress;
      await this.dropSession(acc);
      this.logger.log(`🌐 Tài khoản Muse "${acc.name}": ${proxyLib.describe(acc, this.getSettings())}. Kiểm tra lại...`);
      this.check(acc).catch(() => {});
    }
    if (name !== undefined && String(name).trim()) acc.name = String(name).trim();
    if (group !== undefined) acc.group = String(group).trim();
    if (enabled !== undefined) acc.enabled = !!enabled;
    if (cookie) {
      if (this.leases.has(id)) throw new Error('Tài khoản đang tạo video, thử lại sau');
      parseCookies(cookie);
      acc.cookie = cookie;
      this.resetState(acc);
      await this.dropSession(acc);
      this.check(acc).catch(() => {});
    }
    this.save();
    return acc;
  }

  async remove(id) {
    if (this.leases.has(id)) throw new Error('Tài khoản đang tạo video');
    const acc = this.get(id);
    if (acc) await this.dropSession(acc);
    this.accounts = this.accounts.filter(a => a.id !== id);
    this.save();
  }

  resetState(acc) {
    acc.status = 'new';
    acc.lastError = null;
    acc.usage = null;
    delete acc.block;
  }

  unblock(id) {
    const acc = this.get(id);
    if (!acc) throw new Error('Không tìm thấy tài khoản');
    delete acc.block;
    acc.status = 'new';
    acc.lastError = null;
    this.save();
    this.check(acc).catch(() => {});
    return acc;
  }

  // Nhập tài khoản từ multi-muse-ai (data/accounts.json). Bỏ qua tài khoản đã có (cùng id).
  importFrom(file) {
    const list = JSON.parse(fs.readFileSync(file, 'utf8'));
    if (!Array.isArray(list)) throw new Error('File không đúng định dạng danh sách tài khoản');
    let added = 0;
    for (const x of list) {
      if (!x || !x.cookie || this.accounts.some(a => a.id === x.id || a.cookie === x.cookie)) continue;
      this.accounts.push({
        id: x.id || crypto.randomUUID(), name: x.name || `Muse ${this.accounts.length + 1}`, group: x.group || '',
        cookie: x.cookie, enabled: x.enabled !== false, status: 'new', done: x.done || 0, lastOkAt: x.lastOkAt || null,
        usage: x.usage ? { ...x.usage, resetAt: parseResetAt(x.usage.reset, x.usage.checkedAt) } : null,
        createdAt: Date.now(), history: []
      });
      added++;
    }
    this.save();
    return added;
  }

  async login({ id, name, group, proxy }) {
    if (this.loginBusy) throw new Error('Đang có 1 cửa sổ đăng nhập mở rồi');
    const acc = id ? this.get(id) : null;
    if (id && !acc) throw new Error('Không tìm thấy tài khoản');
    if (acc && this.leases.has(acc.id)) throw new Error('Tài khoản đang tạo video, thử lại sau');
    this.loginBusy = true;
    try {
      // Đăng nhập qua đúng proxy tài khoản sẽ dùng
      const proxyStr = acc ? undefined : this.normProxy(proxy);
      const pw = acc ? this.proxyFor(acc) : proxyLib.parseProxy(proxyLib.effectiveProxy({ proxy: proxyStr }, this.getSettings()));
      const cookie = await loginInteractive({ proxy: pw });
      if (acc) {
        if (name && name.trim()) acc.name = name.trim();
        if (group !== undefined) acc.group = String(group).trim();
        acc.cookie = cookie;
        this.resetState(acc);
        await this.dropSession(acc);
        this.save();
        this.check(acc).catch(() => {});
        return acc;
      }
      return this.add({ name, cookie, group, proxy: proxyStr });
    } finally {
      this.loginBusy = false;
    }
  }

  // Mở cửa sổ muse.ai thật của tài khoản (đã đăng nhập) để người dùng tự xem. Đóng cửa sổ → lưu cookie mới.
  openBrowser(id) {
    const acc = this.get(id);
    if (!acc) throw new Error('Không tìm thấy tài khoản');
    if (this.browserOpen.has(id)) throw new Error('Cửa sổ của tài khoản này đang mở rồi');
    this.browserOpen.add(id);
    openAccountBrowser(acc.cookie, { proxy: this.proxyFor(acc) })
      .then(cookie => { if (cookie && this.accounts.includes(acc)) { acc.cookie = cookie; this.save(); } })
      .catch(e => this.logger.warn(`Mở trình duyệt tài khoản "${acc.name}" lỗi: ${e.message}`))
      .finally(() => this.browserOpen.delete(id));
  }

  // --------------------------------------------------------------------------------------------------------------
  // Phiên trình duyệt & kiểm tra
  // --------------------------------------------------------------------------------------------------------------
  session(acc) {
    const headless = this.getSettings().headless !== false;
    const proxy = this.proxyFor(acc);
    const proxyKey = JSON.stringify(proxy);
    let s = this.sessions.get(acc.id);
    // Đổi chế độ ẩn/hiện hoặc đổi proxy (riêng hay chung) → mở phiên mới
    if (!s || s.opts.headless !== headless || s.opts.proxyKey !== proxyKey) {
      if (s) s.close();
      s = new MuseSession(acc, { headless, proxy, proxyKey });
      this.sessions.set(acc.id, s);
    }
    s.account = acc; // cookie mới nhất
    return s;
  }

  async dropSession(acc) {
    const s = this.sessions.get(acc.id);
    if (s) {
      this.sessions.delete(acc.id);
      await s.close();
    }
  }

  applyUsage(acc, usage) {
    usage.resetAt = parseResetAt(usage.reset, usage.checkedAt);
    acc.usage = usage;
    // Sang tuần hạn mức mới (chữ "đặt lại vào ..." đổi): đếm lại số video của tuần
    const key = usage.reset || '';
    if (!acc.week || acc.week.key !== key) acc.week = { key, count: 0, since: Date.now(), resetAt: usage.resetAt };
    else acc.week.resetAt = usage.resetAt;
  }

  /**
   * Kiểm tra tài khoản: vào được ô chat (cookie còn sống) + đọc hạn mức tuần. Không đọc được hạn mức thì vẫn coi là
   * dùng được nếu vào được ô chat. Trả về true nếu tài khoản dùng được.
   */
  async check(acc, log = null) {
    const say = m => (log ? log(m) : this.logger.log(m));
    if (this.checking.has(acc.id)) return acc.status === 'ok';
    this.checking.add(acc.id);
    const prev = acc.status;
    acc.status = 'checking';
    this.emit('changed');
    try {
      const s = this.session(acc);
      await s.open(); // lỗi cookie / proxy ném ra ở đây
      // IP + quốc gia Muse nhìn thấy (qua proxy nếu có)
      const eg = await s.egress();
      if (eg) {
        acc.egress = eg;
        say(`🌐 Tài khoản Muse "${acc.name}" ra Internet từ ${eg.country || '?'} (${eg.ip}) — ${proxyLib.describe(acc, this.getSettings())}.`);
      }
      const prob = proxyLib.countryProblem(eg, this.getSettings());
      if (prob) throw new MuseError('network', prob);
      try {
        const usage = await s.readUsage();
        this.applyUsage(acc, usage);
        delete acc.usageError;
      } catch (e) {
        // Vẫn vào được ô chat: dùng được, nhưng số liệu hạn mức là số cũ (giữ nguyên thời điểm đọc cũ)
        acc.usageError = `Không đọc được hạn mức: ${e.message}`;
        say(`⚠️ Tài khoản Muse "${acc.name}": ${acc.usageError} (vẫn vào được Muse)`);
        if (!acc.usage) acc.usage = { plan: '', checkedAt: null, exhausted: false, unknown: true };
      }
      if (acc.block && acc.block.reason === 'limit') {
        const until = acc.block.until || acc.block.at + LIMIT_FALLBACK;
        // Đã qua ngày đặt lại và hạn mức đọc được không còn hết → mở khoá
        if (Date.now() >= until && !(acc.usage && acc.usage.exhausted)) {
          say(`🔓 Tài khoản Muse "${acc.name}" đã được đặt lại hạn mức, dùng lại được.`);
          delete acc.block;
        }
      }
      if (acc.block) acc.status = acc.block.reason === 'region' ? 'region' : 'limited';
      else if (acc.usage && acc.usage.exhausted) {
        acc.status = 'exhausted';
        acc.lastError = `Đã hết hạn mức tuần${acc.usage.resetAt ? `, đặt lại ${fmtDate(acc.usage.resetAt)}` : ''}`;
      } else {
        acc.status = 'ok';
        if (!(acc.usage && acc.usage.unknown)) acc.lastError = null;
      }
      acc.lastCheckAt = Date.now();
      if (acc.status === 'ok') say(`✓ Tài khoản Muse "${acc.name}" hoạt động${acc.usage && acc.usage.planUsed !== undefined && !acc.usageError ? ` (đã dùng ${acc.usage.planUsed}% hạn mức tuần)` : ''}.`);
      return acc.status === 'ok';
    } catch (e) {
      if (e.museKind === 'network') {
        acc.status = 'network';
        acc.lastError = e.message;
        acc.lastCheckAt = Date.now();
        say(`❌ Tài khoản Muse "${acc.name}": ${e.message}`);
      } else if (e.museKind === 'proxy' || proxyLib.isProxyError(e)) {
        acc.status = 'proxy';
        acc.lastError = e.message;
        acc.lastCheckAt = Date.now();
        await this.dropSession(acc);
        say(`❌ Tài khoản Muse "${acc.name}": ${e.message}`);
      } else if (e.museKind === 'cookie' || /cookie/i.test(e.message)) {
        acc.status = 'invalid';
        acc.lastError = e.message;
        await this.dropSession(acc);
        say(`❌ Tài khoản Muse "${acc.name}": ${e.message}`);
      } else {
        acc.status = prev === 'checking' || prev === 'new' ? 'error' : prev;
        acc.lastError = `Kiểm tra lỗi: ${e.message}`;
        await this.dropSession(acc);
      }
      return false;
    } finally {
      this.checking.delete(acc.id);
      this.alertIfDown(acc);
      this.save();
      if (!this.leases.has(acc.id)) this.emit('freed', acc.id); // kiểm tra xong (không ai giữ): có thể đã dùng được
    }
  }

  // Tài khoản vừa chuyển sang không dùng được (cookie hỏng, không hỗ trợ quốc gia, hết hạn mức) → báo 1 lần
  alertIfDown(acc) {
    const down = { network: 'mạng sai quốc gia (VPN/proxy)', proxy: 'proxy không kết nối được', invalid: 'cần đăng nhập lại', region: 'Muse không hỗ trợ quốc gia/khu vực', exhausted: 'hết hạn mức tuần', limited: 'bị giới hạn' }[acc.status];
    if (!down) {
      if (acc.status === 'ok') delete acc.alertedStatus;
      return;
    }
    if (acc.alertedStatus === acc.status) return;
    acc.alertedStatus = acc.status;
    this.emit('alert', { title: `Tài khoản Muse "${acc.name}" không dùng được`, message: `${down}: ${acc.lastError || ''}`.trim() });
  }

  /**
   * Ngay trước khi gửi video: Muse có đang ra Internet từ quốc gia cho phép không (VPN có thể vừa rớt).
   * Không đặt quốc gia cho phép → bỏ qua. Sai → tài khoản chuyển 'network' (1 phút sau thử lại) và ném MuseError('network').
   */
  async verifyNetwork(acc, session, log = null) {
    const settings = this.getSettings();
    if (!proxyLib.allowedCountries(settings).length) return;
    const eg = await session.egress();
    if (eg) acc.egress = eg;
    const prob = proxyLib.countryProblem(eg, settings);
    if (!prob) {
      if (log) log(`🌐 Muse ra Internet từ ${eg.country} (${eg.ip}) — ${proxyLib.describe(acc, settings)}`);
      return;
    }
    acc.status = 'network';
    acc.lastError = prob;
    acc.lastCheckAt = Date.now();
    this.alertIfDown(acc);
    this.save();
    this.emit('changed');
    throw new MuseError('network', prob);
  }

  networkMode() {
    return proxyLib.networkMode(this.getSettings());
  }

  async checkAll() {
    for (const a of this.accounts.filter(x => x.enabled && !this.leases.has(x.id))) {
      await this.check(a).catch(() => {});
    }
  }

  // Định kỳ: tài khoản đã tới ngày đặt lại hạn mức → tự kiểm tra lại để dùng tiếp (tái sử dụng)
  async autoRecheck() {
    for (const a of this.accounts) {
      if (!a.enabled || this.leases.has(a.id) || this.checking.has(a.id)) continue;
      if (this.usable(a).recheck) {
        this.logger.log(`🔁 Kiểm tra lại tài khoản Muse "${a.name}" (đã tới ngày đặt lại hạn mức)...`);
        await this.check(a).catch(() => {});
      }
    }
  }

  // --------------------------------------------------------------------------------------------------------------
  // Cấp phát cho 1 sản phẩm
  // --------------------------------------------------------------------------------------------------------------
  /**
   * Lấy 1 tài khoản đang hoạt động cho tính năng. Kiểm tra lại tài khoản nếu số liệu cũ / vừa tới ngày đặt lại.
   * Không còn tài khoản nào → MuseError('no_account').
   */
  async acquire(feature, label, log, exclude = null, prefer = null) {
    const say = log || (m => this.logger.log(m));
    const order = this.accounts
      .filter(a => a.enabled && !(exclude && exclude.has(a.id)))
      // prefer: tài khoản cần dùng trước (VD tài khoản lúc trước bị Muse quá tải, nay quay lại)
      .sort((a, b) => (prefer ? Number(prefer.has(b.id)) - Number(prefer.has(a.id)) : 0) || ((a.usage && a.usage.planUsed) ?? 50) - ((b.usage && b.usage.planUsed) ?? 50) || (a.lastUsedAt || 0) - (b.lastUsedAt || 0));
    for (const acc of order) {
      const u = this.usable(acc);
      if (!u.ok && !u.recheck) continue;
      // Giữ chỗ ngay (trước khi await) để sản phẩm khác / tính năng kia không lấy trùng
      const mine = { feature, label, since: Date.now() };
      this.leases.set(acc.id, mine);
      this.emit('changed');
      try {
        if (u.recheck || u.stale) {
          say(`🔎 Kiểm tra tài khoản Muse "${acc.name}" trước khi tạo video...`);
          const ok = await this.check(acc, say);
          if (!ok) {
            say(`↷ Bỏ qua tài khoản "${acc.name}": ${acc.lastError || this.usable(acc).reason}`);
            this.leases.delete(acc.id);
            continue;
          }
          if (acc.usage && acc.usage.planUsed !== undefined) say(`Hạn mức tuần của "${acc.name}": đã dùng ${acc.usage.planUsed}%${acc.usage.resetAt ? `, đặt lại ${fmtDate(acc.usage.resetAt)}` : ''}`);
        }
        acc.lastUsedAt = Date.now();
        this.save();
        return {
          account: acc,
          session: this.session(acc),
          release: () => {
            // Chỉ trả đúng lượt giữ của mình (trả 2 lần không gỡ nhầm lượt của sản phẩm khác vừa lấy tài khoản này)
            if (this.leases.get(acc.id) !== mine) return;
            this.leases.delete(acc.id);
            this.emit('changed');
            this.emit('freed', acc.id); // sản phẩm đang chờ tài khoản rảnh lấy ngay
          }
        };
      } catch (e) {
        this.leases.delete(acc.id);
        say(`↷ Bỏ qua tài khoản "${acc.name}": ${e.message}`);
      }
    }
    this.emit('changed');
    throw new MuseError('no_account', `${KIND_LABEL.no_account}:\n${this.describeUnavailable(exclude)}`);
  }

  recordSuccess(acc, info) {
    acc.done = (acc.done || 0) + 1;
    acc.lastOkAt = Date.now();
    acc.status = 'ok';
    acc.lastError = null;
    if (!acc.week) acc.week = { key: (acc.usage && acc.usage.reset) || '', count: 0, since: Date.now() };
    acc.week.count++;
    this.pushHistory(acc, { ok: true, ...info });
    this.save();
  }

  /** Ghi nhận lỗi tạo video và khoá tài khoản nếu lỗi do tài khoản. */
  async recordFailure(acc, err, info) {
    const kind = err.museKind || 'other';
    acc.lastError = err.message;
    if (kind === 'cookie') {
      acc.status = 'invalid';
      await this.dropSession(acc);
    } else if (kind === 'network') {
      acc.status = 'network';
      acc.lastCheckAt = Date.now();
    } else if (kind === 'proxy') {
      acc.status = 'proxy';
      acc.lastCheckAt = Date.now();
      await this.dropSession(acc);
    } else if (kind === 'region') {
      acc.block = { reason: 'region', at: Date.now(), msg: err.message };
      acc.status = 'region';
    } else if (kind === 'limit') {
      // Đọc lại hạn mức để biết ngày đặt lại (khoá tới ngày đó, qua ngày tool tự kiểm tra lại)
      try { this.applyUsage(acc, await this.session(acc).readUsage()); } catch (e) {}
      const resetAt = acc.usage && acc.usage.resetAt;
      acc.block = { reason: 'limit', at: Date.now(), msg: err.message, until: resetAt && resetAt > Date.now() ? resetAt : Date.now() + LIMIT_FALLBACK };
      acc.status = 'limited';
    } else if (kind === 'timeout') {
      try { this.applyUsage(acc, await this.session(acc).readUsage()); } catch (e) {}
      if (acc.usage && acc.usage.exhausted) {
        acc.status = 'exhausted';
        err.museKind = 'limit';
        err.message = `${err.message} — tài khoản đã hết hạn mức tuần`;
      }
      await this.dropSession(acc);
    } else if (kind !== 'stopped') {
      await this.dropSession(acc); // trang có thể đang ở trạng thái lạ
    }
    if (kind !== 'stopped') this.pushHistory(acc, { ok: false, error: err.message, kind: err.museKind, ...info });
    this.save();
  }

  pushHistory(acc, entry) {
    acc.history = acc.history || [];
    acc.history.push({ at: Date.now(), ...entry });
    if (acc.history.length > 60) acc.history.splice(0, acc.history.length - 60);
  }

  async shutdown() {
    clearInterval(this.timer);
    for (const s of this.sessions.values()) await s.close().catch(() => {});
    await shutdown();
  }
}

module.exports = { MuseAccountPool, parseResetAt, fmtDate };
