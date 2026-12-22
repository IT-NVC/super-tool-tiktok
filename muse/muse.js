// Điều khiển muse.ai qua trình duyệt ngầm (Playwright).
// Muse gửi chat qua WebSocket mã hoá nên không gọi API trực tiếp được —
// tool gõ prompt vào ô chat, chờ video mới xuất hiện rồi tải blob mp4 về.
// (Bản trong super-tool-tiktok: thêm phân loại lỗi museKind, đọc thông báo toast/banner, bỏ qua lời thoại khi soi câu trả lời,
// gắn mã vào tin nhắn và tìm lại tin nhắn ở mỗi lần soi vì Muse vẽ lại khung chat.)
const { chromium } = require('playwright');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { classifyReply, MuseError } = require('./museErrors');
const { isProxyError } = require('./proxy');

const MUSE_URL = 'https://muse.ai/';
const INPUT_SEL = 'textarea[placeholder]';
const FILE_SEL = 'input[type=file]';
// Màn hình đăng nhập của Muse: cookie hết hạn / bị đăng xuất. Ô chat có thể thoáng hiện (ẩn) trước khi trang chuyển sang đây.
const LOGIN_RE = /Tiếp tục bằng Facebook|Tiếp tục bằng Instagram|Continue with Facebook|Continue with Instagram|Chào mừng bạn đến với Muse|Welcome to Muse/;

// Trang đang ở trạng thái đăng nhập: ô chat hiện và không có màn hình đăng nhập
async function loginState(page) {
  return page.evaluate(({ sel, re }) => {
    const box = [...document.querySelectorAll(sel)].find((t) => t.offsetParent !== null);
    const loggedOut = new RegExp(re).test(document.body ? document.body.innerText : '');
    return { chat: !!box, loggedOut };
  }, { sel: INPUT_SEL, re: LOGIN_RE.source }).catch(() => ({ chat: false, loggedOut: false }));
}
// User-agent khớp hệ điều hành đang chạy (Windows / macOS / Linux).
const USER_AGENT = `Mozilla/5.0 (${
  process.platform === 'win32' ? 'Windows NT 10.0; Win64; x64' : process.platform === 'darwin' ? 'Macintosh; Intel Mac OS X 10_15_7' : 'X11; Linux x86_64'
}) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/142.0.0.0 Safari/537.36`;

let browser = null;
let browserHeadless = null;
let launching = null; // đang mở trình duyệt: nhiều tài khoản mở phiên cùng lúc chỉ mở 1 trình duyệt

async function getBrowser(headless) {
  while (launching) await launching.catch(() => {});
  if (browser && browserHeadless === headless && browser.isConnected()) return browser;
  launching = (async () => {
    if (browser) await browser.close().catch(() => {});
    browser = null;
    const b = await chromium.launch({
      headless,
      args: ['--disable-blink-features=AutomationControlled'],
    });
    browser = b;
    browserHeadless = headless;
    return b;
  })();
  try {
    return await launching;
  } finally {
    launching = null;
  }
}

// Nhận cookie dạng JSON (Cookie-Editor / EditThisCookie export) hoặc chuỗi "a=b; c=d".
function parseCookies(raw) {
  raw = String(raw || '').trim();
  if (!raw) throw new Error('Cookie trống');
  if (raw.startsWith('[') || raw.startsWith('{')) {
    let arr = JSON.parse(raw);
    if (!Array.isArray(arr)) arr = arr.cookies || [arr];
    return arr
      .filter((c) => c.name && c.value !== undefined)
      .map((c) => {
        const out = {
          name: c.name,
          value: String(c.value),
          domain: c.domain || 'muse.ai',
          path: c.path || '/',
          httpOnly: !!c.httpOnly,
          secure: c.secure !== false,
        };
        const exp = c.expirationDate || c.expires;
        if (exp && exp > 0) out.expires = Math.floor(exp);
        const ss = String(c.sameSite || '').toLowerCase();
        out.sameSite = ss === 'strict' ? 'Strict' : ss === 'lax' ? 'Lax' : 'None';
        if (out.sameSite === 'None') out.secure = true;
        return out;
      });
  }
  const s = raw.replace(/^cookie:\s*/i, '');
  return s
    .split(';')
    .map((p) => p.trim())
    .filter(Boolean)
    .map((p) => {
      const i = p.indexOf('=');
      return {
        name: p.slice(0, i).trim(),
        value: p.slice(i + 1).trim(),
        url: MUSE_URL,
        secure: true,
        sameSite: 'Lax',
      };
    })
    .filter((c) => c.name);
}

// Tách số liệu từ đoạn text "Mức sử dụng".
// VD: "Mức sử dụng\nGói miễn phí\nGiới hạn hàng tuần sẽ đặt lại vào 17 tháng 11\nĐã dùng 17%\nToken bổ sung\n…Đã dùng 0% (còn 31 tỷ token)\nNâng cấp"
function parseUsage(text) {
  const lines = text.split('\n').map((s) => s.trim()).filter(Boolean);
  let i = lines.findIndex((l) => /^(Mức sử dụng|Usage)$/.test(l));
  const end = lines.findIndex((l, k) => k > i && /^(Nâng cấp|Upgrade)/.test(l));
  const sec = lines.slice(i + 1, end > 0 ? end : undefined);
  const pctIdx = sec.map((l, k) => (/\d+\s*%/.test(l) ? k : -1)).filter((k) => k >= 0);
  const pct = (l) => parseInt(l.match(/(\d+)\s*%/)[1], 10);
  const u = { plan: sec[0] || '', checkedAt: Date.now() };
  if (pctIdx[0] !== undefined) {
    u.planUsed = pct(sec[pctIdx[0]]);
    u.reset = sec.slice(1, pctIdx[0]).join(' · ');
  }
  if (pctIdx[1] !== undefined) {
    const l = sec[pctIdx[1]];
    u.extraName = sec[pctIdx[0] + 1] || 'Token bổ sung';
    u.extraUsed = pct(l);
    const m = l.match(/\(([^)]+)\)/);
    u.extraLeft = m ? m[1] : '';
  }
  u.exhausted = u.planUsed >= 100 && (u.extraUsed === undefined || u.extraUsed >= 100);
  return u;
}

// Lỗi mở trang do proxy → MuseError('proxy'), lỗi khác giữ nguyên
// Bỏ phần Muse hiện lại prompt của mình khỏi chữ sau tin nhắn, chỉ giữ chữ Muse viết.
// Prompt dài (hơn 4000 ký tự lấy về) nên chữ lấy được có thể chỉ chứa ĐOẠN CUỐI prompt: cắt tới hết đuôi prompt.
function stripEcho(text, prompt) {
  let r = String(text || '');
  const p = String(prompt || '');
  if (!p) return r;
  r = r.split(p).join(' ');
  for (const n of [120, 60, 30]) {
    if (p.length < n) continue;
    const i = r.lastIndexOf(p.slice(-n));
    if (i >= 0) return r.slice(i + n);
  }
  return r;
}

function proxyFailure(err, proxy) {
  if (!proxy || !isProxyError(err)) return err;
  return new MuseError('proxy', `Proxy ${proxy.server} không kết nối được (${String(err.message).split('\n')[0].slice(0, 160)})`);
}

// Mỗi tài khoản giữ 1 context + 1 tab muse.ai. opts.proxy: { server, username?, password? } (Playwright) hoặc null.
class MuseSession {
  constructor(account, opts) {
    this.account = account;
    this.opts = opts;
    this.context = null;
    this.page = null;
  }

  async open() {
    if (this.page && !this.page.isClosed()) return;
    const b = await getBrowser(this.opts.headless);
    this.context = await b.newContext({
      viewport: { width: 1440, height: 900 },
      locale: 'vi-VN',
      userAgent:
        USER_AGENT,
      ...(this.opts.proxy ? { proxy: this.opts.proxy } : {}),
    });
    await this.context.addCookies(parseCookies(this.account.cookie));
    this.page = await this.context.newPage();
    try {
      await this.page.goto(MUSE_URL, { waitUntil: 'domcontentloaded', timeout: 60000 });
    } catch (e) {
      await this.close();
      throw proxyFailure(e, this.opts.proxy);
    }
    try {
      await this.page.waitForSelector(INPUT_SEL, { state: 'visible', timeout: 45000 });
    } catch {
      const st = await loginState(this.page);
      await this.close();
      throw new MuseError('cookie', st.loggedOut
        ? 'Tài khoản đã bị Muse đăng xuất (cookie hết hạn) — cần đăng nhập lại'
        : 'Không vào được ô chat — cookie hết hạn hoặc không hợp lệ');
    }
    // Ô chat hiện trước khi Muse kết nối xong; gửi sớm sẽ bị nuốt mất.
    await this.page
      .getByText(/Đã kết nối|Connected/)
      .first()
      .waitFor({ state: 'visible', timeout: 40000 })
      .catch(() => {});
    await this.page.waitForTimeout(2000);
    // Ô chat có thể thoáng hiện rồi trang chuyển sang màn hình đăng nhập: kiểm tra lại vài lần
    for (let i = 0; i < 4; i++) {
      const st = await loginState(this.page);
      if (st.loggedOut || !st.chat) {
        if (i < 3 && !st.loggedOut) { await this.page.waitForTimeout(1500); continue; }
        await this.close();
        throw new MuseError('cookie', st.loggedOut
          ? 'Tài khoản đã bị Muse đăng xuất (cookie hết hạn) — cần đăng nhập lại'
          : 'Ô chat Muse biến mất sau khi mở trang — cookie hết hạn hoặc không hợp lệ');
      }
      if (i >= 1) break;
      await this.page.waitForTimeout(1500);
    }
  }

  // Gửi prompt, xác nhận ô nhập đã được xoá (tin đã đi); thử lại tối đa 3 lần.
  async sendPrompt(prompt, log) {
    const box = this.page.locator(INPUT_SEL).first();
    for (let attempt = 1; attempt <= 3; attempt++) {
      await box.click();
      await box.fill('');
      await this.page.keyboard.insertText(prompt);
      await this.page.waitForTimeout(500);
      await box.press('Enter');
      const sent = await this.page
        .waitForFunction((sel) => !document.querySelector(sel)?.value.trim(), INPUT_SEL, { timeout: 6000 })
        .then(() => true)
        .catch(() => false);
      if (sent) return;
      log(`Muse chưa nhận tin nhắn, thử gửi lại (${attempt}/3)`);
      await this.page.waitForTimeout(4000);
    }
    throw new MuseError('other', 'Muse không nhận tin nhắn (đã thử gửi 3 lần)');
  }

  // Đọc "Mức sử dụng" trong Cài đặt của Muse (số liệu này đi qua kênh mã hoá nên phải đọc từ giao diện).
  async readUsage() {
    await this.open();
    const page = this.page;
    await page.keyboard.press('Escape').catch(() => {});
    try {
      return await this.readUsageByClick();
    } catch (e) {
      await page.keyboard.press('Escape').catch(() => {});
      await page.waitForTimeout(300);
      try {
        return await this.readUsageByScript();
      } catch (e2) {
        throw new Error(`${e.message} / ${e2.message}`);
      }
    }
  }

  async readUsageByClick() {
    const page = this.page;
    const triggers = page.locator('button[aria-haspopup="menu"], [role=button][aria-haspopup="menu"]');
    const n = await triggers.count();
    // Ưu tiên nút có nhãn Cài đặt / tài khoản, rồi tới các nút menu khác
    const order = [];
    for (let i = 0; i < n; i++) {
      const label = ((await triggers.nth(i).getAttribute('aria-label').catch(() => '')) || '') + ' ' + ((await triggers.nth(i).innerText().catch(() => '')) || '');
      order.push({ i, score: /Cài đặt|Settings/i.test(label) ? 0 : /tài khoản|account|hồ sơ|profile/i.test(label) ? 1 : 2 });
    }
    order.sort((a, b) => a.score - b.score);
    for (const { i } of order.slice(0, 5)) {
      const t = triggers.nth(i);
      if (!(await t.isVisible().catch(() => false))) continue;
      await t.click({ timeout: 5000 }).catch(() => {});
      const item = page.getByRole('menuitem', { name: /Cài đặt|Settings/ }).first();
      if (!(await item.isVisible({ timeout: 1500 }).catch(() => false))) {
        await page.keyboard.press('Escape').catch(() => {});
        continue;
      }
      await item.click({ timeout: 5000 });
      const dlg = page.locator('[role=dialog]').first();
      const tab = dlg.getByText(/^(Mức sử dụng|Usage)$/).first();
      await tab.waitFor({ timeout: 8000 });
      // Mục "Mức sử dụng" có thể là 1 tab bên trái: bấm vào nếu chưa thấy số %
      for (let k = 0; k < 2; k++) {
        const text = await dlg.innerText().catch(() => '');
        const idx = text.search(/(^|\n)(Mức sử dụng|Usage)\n/);
        if (idx >= 0 && /\d+\s*%/.test(text.slice(idx))) {
          await page.keyboard.press('Escape').catch(() => {});
          return parseUsage(text.slice(idx).trim());
        }
        await tab.click({ timeout: 3000 }).catch(() => {});
        await page.waitForTimeout(1200);
      }
      await page.keyboard.press('Escape').catch(() => {});
      throw new Error('Không thấy số % trong mục Mức sử dụng');
    }
    throw new Error('Không mở được menu Cài đặt');
  }

  async readUsageByScript() {
    const page = this.page;
    const raw = await page.evaluate(async () => {
      const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
      const btn = document.querySelector('button[aria-haspopup="menu"][aria-label="Cài đặt"], button[aria-haspopup="menu"][aria-label="Settings"]');
      if (!btn) return { err: 'Không thấy nút Cài đặt' };
      btn.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, button: 0, pointerType: 'mouse' }));
      btn.click();
      await sleep(800);
      const item = [...document.querySelectorAll('[role=menuitem]')].find((m) => /Cài đặt|Settings/.test(m.innerText));
      if (!item) return { err: 'Không mở được menu Cài đặt' };
      item.click();
      for (let i = 0; i < 20; i++) {
        await sleep(400);
        const dlg = document.querySelector('[role=dialog]');
        const h = dlg && [...dlg.querySelectorAll('h1,h2,h3')].find((e) => /^(Mức sử dụng|Usage)$/.test(e.textContent.trim()));
        if (h) {
          let blk = h;
          for (let k = 0; k < 3 && blk.innerText.length < 60; k++) blk = blk.parentElement;
          if (/\d+\s*%/.test(blk.innerText)) return { text: blk.innerText };
        }
      }
      return { err: 'Không đọc được mục Mức sử dụng' };
    });
    await page.keyboard.press('Escape').catch(() => {});
    await page.waitForTimeout(400);
    if (raw.err) throw new Error(raw.err);
    return parseUsage(raw.text);
  }

  // Mở lại trang Muse (khung chat sạch) trước mỗi sản phẩm
  async reload() {
    await this.close();
    await this.open();
  }

  /** IP và quốc gia mà Muse nhìn thấy (đi qua proxy của tài khoản): { ip, country } hoặc null. */
  async egress() {
    if (!this.context) return null;
    try {
      const r = await this.context.request.get('https://www.cloudflare.com/cdn-cgi/trace', { timeout: 15000 });
      const t = await r.text();
      const get = k => ((t.match(new RegExp(`^${k}=(.*)$`, 'm')) || [])[1] || '').trim();
      return get('ip') ? { ip: get('ip'), country: get('loc'), checkedAt: Date.now() } : null;
    } catch (e) {
      return null;
    }
  }

  async close() {
    if (this.context) await this.context.close().catch(() => {});
    this.context = null;
    this.page = null;
  }

  /**
   * Soi khung chat sau tin nhắn vừa gửi. sent = { tag, head, len }: mã gắn cuối tin nhắn, phần đầu prompt, độ dài tin
   * nhắn (đã gộp khoảng trắng).
   *
   * Muse VẼ LẠI cả khung chat khi có tin nhắn mới (phần tử cũ và đánh dấu trên chúng mất theo, blob: URL đổi), nên
   * tin nhắn của mình được TÌM LẠI ở MỖI lần soi. Lấy bản khớp ĐẦU TIÊN: Muse hay nhắc lại prompt / mã trong câu trả lời,
   * lấy bản cuối thì mốc nhảy xuống dưới video khi Muse viết thêm tin nhắn sau video → không thấy video, treo tới hết giờ.
   * Bản khớp phải là bong bóng chứa cả phần đầu prompt (không lấy nhầm ô xem trước / tiêu đề chat ở thanh bên).
   *
   * opts.scroll: cuộn tới video chưa tải (trình phát chỉ tải khi hiện trên màn hình).
   * opts.dialog: lấy cả video trong hộp thoại (sau khi bấm thẻ xem trước).
   * opts.debug: kèm mô tả các thẻ video để chẩn đoán.
   */
  async scanReply(sent, opts = {}) {
    return this.page.evaluate(({ tag, head, len, opts }) => {
      const norm = (s) => String(s || '').replace(/\s+/g, ' ').trim();
      const EDITING = 'form, textarea, [contenteditable]:not([contenteditable="false"]), [role="textbox"], [role="dialog"]';
      // Bong bóng tin nhắn: phần tử chứa mã, hoặc 1-2 cấp cha nhưng vẫn chỉ cỡ 1 tin nhắn, có cả phần đầu prompt
      const bubbleOf = (el) => {
        for (let e = el, k = 0; e && e !== document.body && k < 3; e = e.parentElement, k++) {
          const t = norm(e.textContent);
          if (t.length > len * 1.5 + 500) return false;
          if (t.includes(head)) return true;
        }
        return false;
      };
      let anchor = null;
      const tw = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
      for (let t = tw.nextNode(); t; t = tw.nextNode()) {
        if (!t.nodeValue.includes(tag)) continue;
        const el = t.parentElement;
        if (!el || el.closest(EDITING) || !bubbleOf(el)) continue;
        anchor = el;
        break;
      }
      document.querySelectorAll('[data-tm-sent]').forEach((e) => { if (e !== anchor) e.removeAttribute('data-tm-sent'); });
      const videoSrc = (v) => v.currentSrc || v.src || v.querySelector('source')?.src || '';
      const loaded = (v) => v.readyState >= 1 && v.duration > 0;
      // Trình phát chưa tải (preload="none", hoặc nằm ngoài màn hình): cho tải metadata để đọc được độ dài
      const nudge = (v) => { try { if (v.preload === 'none') v.preload = 'metadata'; } catch (e) {} };
      const dialogVideos = [];
      if (opts.dialog) {
        for (const v of document.querySelectorAll('[role="dialog"] video')) {
          if (!videoSrc(v)) continue;
          if (loaded(v)) dialogVideos.push(videoSrc(v));
          else nudge(v);
        }
      }
      if (!anchor) return { anchor: false, videos: [], pending: 0, dialogVideos, images: [], hasVideoWrap: false, reply: '', notices: [], busy: false };
      anchor.setAttribute('data-tm-sent', tag);
      const after = (n) => !!(anchor.compareDocumentPosition(n) & Node.DOCUMENT_POSITION_FOLLOWING);
      const outside = (el) =>
        !el.closest('[data-hatch-avatar-host]') &&
        !el.closest('[data-testid^="hatch-status-panel"]') &&
        !el.closest('[role="complementary"]') &&
        !el.closest('[role="dialog"]') &&
        !el.closest('form') &&
        !el.closest('textarea');
      const videos = [];
      const pending = [];
      const lazy = []; // <video> chỉ có ảnh poster, chưa có nguồn: bấm vào mới tải
      for (const v of document.querySelectorAll('video')) {
        if (!outside(v) || !after(v)) continue;
        if (!videoSrc(v)) {
          if (v.poster) lazy.push(v);
          continue;
        }
        if (loaded(v)) videos.push(videoSrc(v));
        else {
          nudge(v);
          pending.push(v);
        }
      }
      if (opts.scroll && pending.length) pending[pending.length - 1].scrollIntoView({ block: 'center' });
      // Chữ Muse trả lời sau tin nhắn của mình (để hiện trong nhật ký).
      const parts = [];
      const w = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
      let n;
      while ((n = w.nextNode())) {
        const t = n.textContent.trim();
        if (t && after(n) && n.parentElement && outside(n.parentElement) && n.parentElement.offsetParent !== null) parts.push(t);
      }
      // Muse đang tạo (Generating / Đang tạo ...): chưa phải câu trả lời cuối
      const BUSY = /^(generating|creating|thinking|đang tạo|đang suy nghĩ)(?![a-z])[\w\s]{0,30}(\.{0,3}|…)?(\s*[·•\-]?\s*\d{1,2}:\d{2})?$/i;
      const busy = parts.some((t) => BUSY.test(t));
      // Muse có thể hiển thị thẻ preview video (role="button", data-hatch-video-wrapper="true") và chỉ dựng/tải thẻ
      // <video> (trong dialog hoặc tại chỗ) khi bấm vào. Thẻ có ảnh poster / nhãn mở video: bấm được ngay; thẻ trơn
      // (có thể là khung chờ lúc đang tạo): chỉ bấm khi Muse đã thôi "Đang tạo".
      document.querySelectorAll('[data-tm-video-wrap]').forEach((e) => e.removeAttribute('data-tm-video-wrap'));
      const wraps = [...document.querySelectorAll('[data-hatch-video-wrapper="true"]')]
        .filter((el) =>
          outside(el) &&
          after(el) &&
          (!busy ||
            el.getAttribute('data-hatch-video-poster') ||
            /\.mp4\b|mở video|open video/i.test(el.getAttribute('aria-label') || '') ||
            el.querySelector('img[src]'))
        );
      const clickable = wraps.length ? wraps : lazy;
      if (clickable.length) clickable[clickable.length - 1].setAttribute('data-tm-video-wrap', '1');
      // Ảnh Muse tạo ra: nằm trong nút "Mở hình ảnh đã tạo …" (ảnh tham chiếu mình tải lên không có nhãn này).
      const images = [...document.querySelectorAll('img')]
        .filter((i) => {
          if (!outside(i) || !after(i) || !i.complete || !i.naturalWidth) return false;
          const b = i.closest('button,[role="button"]');
          return !!b && /hình ảnh đã tạo|generated image/i.test(b.getAttribute('aria-label') || '');
        })
        .map((i) => i.currentSrc || i.src);
      // Thông báo nổi (toast, banner, hộp thoại) của Muse: báo hết lượt / không hỗ trợ vùng có thể nằm ngoài khung chat
      const notices = [...document.querySelectorAll('[role="alert"], [role="status"], [data-sonner-toast], [role="alertdialog"], [role="dialog"]')]
        .filter((el) => el.offsetParent !== null || el.getClientRects().length)
        .map((el) => (el.innerText || '').trim())
        .filter((t) => t && t.length <= 600 && !/Mức sử dụng|\bUsage\b|Cài đặt|Settings/i.test(t)); // bỏ hộp Cài đặt / Mức sử dụng của chính tool
      const out = { anchor: true, videos, pending: pending.length, dialogVideos, images, hasVideoWrap: clickable.length > 0, reply: parts.join(' ').slice(-4000), notices, busy };
      if (opts.debug) {
        out.debug = {
          videos: [...document.querySelectorAll('video')].map((v) => {
            const r = v.getBoundingClientRect();
            return { src: videoSrc(v).slice(0, 120), poster: !!v.poster, readyState: v.readyState, duration: v.duration, preload: v.preload, error: v.error && v.error.code, size: `${Math.round(r.width)}x${Math.round(r.height)}`, afterSent: after(v), counted: outside(v) };
          }),
          videoWrappers: document.querySelectorAll('[data-hatch-video-wrapper]').length,
          wrappersAfterSent: wraps.length,
          tagMatches: (() => { let c = 0; const t2 = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT); for (let x = t2.nextNode(); x; x = t2.nextNode()) if (x.nodeValue.includes(tag)) c++; return c; })()
        };
      }
      return out;
    }, { ...sent, opts });
  }

  // Bấm vào thẻ preview video để mở player (tại chỗ hoặc trong dialog) và lấy src video.
  async openWrappedVideo(sent) {
    const wrap = this.page.locator('[data-tm-video-wrap="1"]').first();
    if (!(await wrap.count())) return null;
    await wrap.scrollIntoViewIfNeeded().catch(() => {});
    await wrap.click().catch(() => {});
    const end = Date.now() + 20000;
    while (Date.now() < end) {
      const st = await this.scanReply(sent, { dialog: true, scroll: true }).catch(() => null);
      const src = st && (st.dialogVideos[st.dialogVideos.length - 1] || st.videos[st.videos.length - 1]);
      if (src) return src;
      await this.page.waitForTimeout(500);
    }
    await this.page.keyboard.press('Escape').catch(() => {});
    return null;
  }

  /** Lưu ảnh màn hình + HTML + mô tả các thẻ video của trang Muse để chẩn đoán vì sao chưa nhận ra video. */
  async debugDump(dir, name, info) {
    if (!dir || !this.page || this.page.isClosed()) return null;
    try {
      fs.mkdirSync(dir, { recursive: true });
      const base = path.join(dir, `${new Date().toISOString().replace(/[:.]/g, '-')}_muse_${String(name || 'scene').replace(/[^\w\-À-ɏẠ-ỹ]/g, '_').slice(0, 60)}`);
      await this.page.screenshot({ path: `${base}.png` }).catch(() => {});
      fs.writeFileSync(`${base}.html`, await this.page.content().catch(() => ''));
      fs.writeFileSync(`${base}.json`, JSON.stringify({ at: new Date().toISOString(), account: this.account && this.account.name, url: this.page.url(), ...info }, null, 2));
      return base;
    } catch (e) {
      return null;
    }
  }

  /**
   * Gửi ảnh + prompt và chờ Muse trả video / ảnh. Tin nhắn gửi đi có thêm 1 mã riêng ở CUỐI ([#a1b2c3]) để mỗi lần soi
   * tìm lại đúng tin nhắn này (xem scanReply). debugDir: Muse trả lời xong lâu mà chưa nhận ra video, hoặc hết giờ →
   * lưu ảnh màn hình + HTML + mô tả các thẻ video vào đây (tên file có debugName) để chẩn đoán.
   */
  async generate({ kind = 'video', prompt, images = [], outDir, fileBase, timeoutMs, log, ignoreTexts = [], isCancelled = () => false, pollMs = 3000, debugDir = null, debugName = '', idleDumpMs = 120000 }) {
    const what = kind === 'image' ? 'ảnh' : 'video';
    await this.open();
    const page = this.page;
    const norm = (s) => String(s || '').replace(/\s+/g, ' ').trim();
    const tag = `#${crypto.randomBytes(3).toString('hex')}`;
    const text = `${prompt} [${tag}]`;
    const sent = { tag, head: norm(prompt).slice(0, 80), len: norm(text).length };
    this.lastReply = '';
    this.lastGen = { kind, sent, outDir, fileBase }; // để awaitLate() soi tiếp khung chat khi Muse báo quá tải

    if (images.length) {
      log(`Đính ${images.length} ảnh tham chiếu`);
      await page.setInputFiles(FILE_SEL, images);
      await page.waitForTimeout(2500 + images.length * 1500);
    }

    await this.sendPrompt(text, log);
    log(`Đã gửi prompt (mã ${tag}), đang chờ Muse tạo ${what}…`);

    const deadline = Date.now() + timeoutMs;
    const markDeadline = Date.now() + 30000;
    let seen = false; // đã thấy tin nhắn vừa gửi trong khung chat
    let lostLogged = false;
    let found = null;
    let openedWrap = false;
    let lastWrapClick = 0;
    let lastReply = '';
    let changedAt = Date.now(); // lần cuối câu trả lời của Muse thay đổi
    let stable = 0; // số lần liên tiếp câu trả lời không đổi
    let pendingPolls = 0; // số lần liên tiếp thấy video chưa tải xong
    let dumped = false;
    const clean = (raw) => {
      // Bỏ mọi chỗ lặp lại prompt của mình (Muse có thể hiện lại prompt sau tin nhắn), chỉ giữ chữ Muse trả lời.
      let r = stripEcho(norm(raw), norm(text)).split(tag).join(' ');
      // Muse hay chép lại lời thoại (có thể chứa "số lượng có giới hạn"...): không được coi là lời từ chối
      for (const t of ignoreTexts) if (t && norm(t).length >= 8) r = r.split(norm(t)).join(' ');
      return norm(r).replace(/^[\s👍]+/u, '').replace(/\s*(Nhắn tin|Message)$/i, '').trim();
    };
    const dump = async (why) => {
      if (!debugDir || dumped) return;
      dumped = true;
      const st = await this.scanReply(sent, { debug: true }).catch((e) => ({ error: e.message }));
      const base = await this.debugDump(debugDir, debugName || fileBase, { why, tag, anchor: !!st.anchor, reply: clean(lastReply).slice(0, 3000), scan: { ...st, reply: undefined } });
      if (base) log(`📸 Đã lưu ảnh + HTML trang Muse để kiểm tra: ${base}.png`);
    };
    while (Date.now() < deadline) {
      await page.waitForTimeout(pollMs);
      if (isCancelled()) throw new MuseError('stopped', 'Đã dừng');
      const { anchor, videos, pending, images: imgs, hasVideoWrap, reply, notices, busy } = await this.scanReply(sent, { scroll: pendingPolls >= 2 });
      if (!anchor) {
        if (!seen && Date.now() > markDeadline) break;
        // Muse vẽ lại khung chat: lần soi sau tìm lại
        if (seen && !lostLogged) {
          lostLogged = true;
          log(`Tạm chưa thấy tin nhắn mã ${tag} (Muse đang vẽ lại khung chat), tìm lại…`);
        }
        continue;
      }
      seen = true;
      // Toast / banner báo hết lượt hoặc không hỗ trợ vùng: dừng ngay
      for (const n of notices || []) {
        const k = classifyReply(n);
        if (k === 'limit' || k === 'region' || k === 'overload') {
          log(`Muse thông báo: ${n.slice(0, 300)}`);
          throw new MuseError(k, `Muse không tạo ${what}: ${n.slice(0, 300)}`);
        }
      }
      const media = kind === 'image' ? imgs : videos;
      if (reply && reply !== lastReply) {
        lastReply = reply;
        this.lastReply = reply;
        changedAt = Date.now();
        stable = 0;
      } else if (reply) stable++;
      if (media.length) {
        found = media[media.length - 1];
        break;
      }
      // Video đã có trong khung chat nhưng trình phát chưa tải: đã cho tải, lần sau cuộn tới để nó tải
      if (kind === 'video' && pending) {
        if (!pendingPolls) log(`Thấy ${pending} video sau tin nhắn nhưng chưa tải xong, đang tải…`);
        pendingPolls++;
      } else pendingPolls = 0;
      if (kind === 'video' && hasVideoWrap && Date.now() - lastWrapClick > 20000) {
        lastWrapClick = Date.now();
        const src = await this.openWrappedVideo(sent);
        if (src) {
          found = src;
          openedWrap = true;
          break;
        }
      }
      // Muse đã trả lời xong (chữ đứng yên ~9 giây) mà là lời từ chối → báo lỗi ngay, không chờ hết giờ.
      // Riêng câu báo quá tải: không đợi hết "busy" — dòng trạng thái "Đang tạo video" cũ có thể còn nằm trong
      // khung chat sau tin nhắn, khiến tool ngồi chờ tới hết giờ dù Muse đã báo quá tải.
      const r = clean(lastReply);
      if (stable >= 3 && r) {
        const k = classifyReply(r);
        if (k && (!busy || k === 'overload')) {
          log(`Muse trả lời: ${r.slice(0, 1000)}`);
          throw new MuseError(k, `Muse không tạo ${what}: ${r.slice(0, 300)}`);
        }
      }
      // Muse đã thôi trả lời một lúc lâu mà vẫn chưa nhận ra video: ghi lại trang để chẩn đoán, vẫn chờ tiếp
      if (!busy && r && !dumped && Date.now() - changedAt >= idleDumpMs) {
        log(`⚠️ Muse đã ngừng trả lời ${Math.round((Date.now() - changedAt) / 60000)} phút mà chưa nhận ra ${what}. Muse trả lời: ${r.slice(0, 300)}`);
        await dump('Muse ngừng trả lời mà chưa thấy video');
      }
    }
    if (!seen) throw new MuseError('other', 'Không thấy tin nhắn vừa gửi trong khung chat Muse');
    if (lastReply) {
      const r = clean(lastReply);
      if (r) log(`Muse trả lời: ${r.slice(0, 1000)}`);
    }
    if (!found) {
      await dump('Hết thời gian chờ');
      const e = new MuseError('timeout', `Hết thời gian chờ (${Math.round(timeoutMs / 60000)} phút) mà chưa thấy ${what}`);
      e.timeout = true;
      throw e;
    }
    return this.saveFound(found, openedWrap, { kind, outDir, fileBase });
  }

  /**
   * Sau khi Muse báo quá tải: chờ ms mili-giây nhưng vẫn soi khung chat (sau tin nhắn vừa gửi). Muse có thể tự thử
   * lại ngầm rồi gửi video → tải luôn video đó để khỏi gửi lại prompt (tránh tạo trùng). Trả về { file, size } hoặc null.
   */
  async awaitLate(ms, isCancelled = () => false, log = () => {}) {
    const g = this.lastGen;
    const end = Date.now() + ms;
    let lastWrapClick = 0;
    while (Date.now() < end) {
      await new Promise((r) => setTimeout(r, Math.min(3000, Math.max(0, end - Date.now()))));
      if (isCancelled()) return null;
      if (!g || !this.page || this.page.isClosed()) continue;
      const { videos, images, hasVideoWrap } = await this.scanReply(g.sent, { scroll: true }).catch(() => ({ videos: [], images: [] }));
      const media = g.kind === 'image' ? images : videos;
      if (media.length) {
        log('Muse đã gửi video sau khi báo quá tải');
        return this.saveFound(media[media.length - 1], false, g);
      }
      if (g.kind === 'video' && hasVideoWrap && Date.now() - lastWrapClick > 20000) {
        lastWrapClick = Date.now();
        const src = await this.openWrappedVideo(g.sent).catch(() => null);
        if (src) {
          log('Muse đã gửi video sau khi báo quá tải');
          return this.saveFound(src, true, g);
        }
      }
    }
    return null;
  }

  // Tải blob video/ảnh trong trang về file.
  async saveFound(found, openedWrap, { kind, outDir, fileBase }) {
    const what = kind === 'image' ? 'ảnh' : 'video';
    const page = this.page;
    // Chờ blob tải xong rồi lấy dữ liệu file.
    await page.waitForTimeout(1500);
    let data;
    try {
      data = await page.evaluate(async (src) => {
        const blob = await (await fetch(src)).blob();
        const buf = new Uint8Array(await blob.arrayBuffer());
        let bin = '';
        for (let i = 0; i < buf.length; i += 0x8000) bin += String.fromCharCode.apply(null, buf.subarray(i, i + 0x8000));
        return { b64: btoa(bin), type: blob.type };
      }, found);
    } finally {
      if (openedWrap) await page.keyboard.press('Escape').catch(() => {});
    }
    const { b64, type } = data;
    const buf = Buffer.from(b64, 'base64');
    if (buf.length < 10000) throw new MuseError('bad_video', `File ${what} tải về quá nhỏ, có thể lỗi`);
    const ext = kind === 'image' ? ({ 'image/png': '.png', 'image/jpeg': '.jpg' }[type] || '.webp') : '.mp4';
    fs.mkdirSync(outDir, { recursive: true });
    const file = path.join(outDir, `${fileBase}${ext}`);
    fs.writeFileSync(file, buf);
    return { file, size: buf.length };
  }
}

async function shutdown() {
  if (browser) await browser.close().catch(() => {});
}


// Mở cửa sổ Chromium thật để người dùng tự đăng nhập muse.ai; đăng nhập xong thì trả về cookie (JSON).
// Mật khẩu gõ thẳng vào trang muse.ai, tool không đọc. Đóng cửa sổ = huỷ.
// proxy: đăng nhập qua đúng proxy tài khoản sẽ dùng (Muse thấy cùng quốc gia khi đăng nhập và khi tạo video).
async function loginInteractive({ timeoutMs = 10 * 60000, proxy = null } = {}) {
  const b = await chromium.launch({ headless: false, args: ['--disable-blink-features=AutomationControlled'] });
  try {
    const ctx = await b.newContext({
      viewport: null,
      locale: 'vi-VN',
      userAgent:
        USER_AGENT,
      ...(proxy ? { proxy } : {}),
    });
    const page = await ctx.newPage();
    await page.goto(MUSE_URL, { waitUntil: 'domcontentloaded', timeout: 60000 }).catch(e => { throw proxyFailure(e, proxy); });
    const end = Date.now() + timeoutMs;
    while (Date.now() < end) {
      if (!b.isConnected() || ctx.pages().length === 0) throw new Error('Đã đóng cửa sổ đăng nhập');
      const cookies = await ctx.cookies().catch(() => []);
      const p = ctx.pages()[0];
      const st = p ? await loginState(p) : { chat: false, loggedOut: true };
      if (st.chat && !st.loggedOut && cookies.some((c) => c.name === 'hatch_sess')) {
        await new Promise((r) => setTimeout(r, 2000)); // chờ cookie ghi xong
        const all = (await ctx.cookies()).filter((c) => /muse\.ai$/.test(c.domain.replace(/^\./, '')));
        return JSON.stringify(all.map((c) => ({ ...c, expirationDate: c.expires > 0 ? c.expires : undefined })));
      }
      await new Promise((r) => setTimeout(r, 1500));
    }
    throw new Error('Hết 10 phút chờ đăng nhập');
  } finally {
    await b.close().catch(() => {});
  }
}

// Mở cửa sổ Chromium thật đã nạp sẵn cookie của tài khoản để người dùng tự dùng muse.ai.
// Trả về cookie mới nhất (JSON) khi người dùng đóng cửa sổ, hoặc null nếu không lấy được.
async function openAccountBrowser(cookieRaw, { proxy = null } = {}) {
  const b = await chromium.launch({ headless: false, args: ['--disable-blink-features=AutomationControlled'] });
  let last = null;
  try {
    const ctx = await b.newContext({ viewport: null, locale: 'vi-VN', userAgent: USER_AGENT, ...(proxy ? { proxy } : {}) });
    await ctx.addCookies(parseCookies(cookieRaw));
    const page = await ctx.newPage();
    await page.goto(MUSE_URL, { waitUntil: 'domcontentloaded', timeout: 60000 }).catch(() => {});
    // Cửa sổ đóng thì không đọc cookie được nữa → chụp lại định kỳ khi còn mở.
    while (b.isConnected() && ctx.pages().length > 0) {
      const all = await ctx.cookies().catch(() => null);
      if (all) {
        const mine = all.filter((c) => /muse\.ai$/.test(c.domain.replace(/^\./, '')));
        if (mine.some((c) => c.name === 'hatch_sess')) last = mine;
      }
      await new Promise((r) => setTimeout(r, 3000));
    }
  } finally {
    await b.close().catch(() => {});
  }
  return last && JSON.stringify(last.map((c) => ({ ...c, expirationDate: c.expires > 0 ? c.expires : undefined })));
}

module.exports = { stripEcho, MuseSession, parseCookies, parseUsage, shutdown, loginInteractive, openAccountBrowser };
