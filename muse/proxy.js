// Proxy cho tài khoản Muse: mỗi tài khoản có thể ra Internet qua 1 proxy riêng (quốc gia riêng), không ảnh hưởng
// ChatGPT / Google Flow trên Chrome của bạn và không cần bật VPN cả máy.
//
// Cài đặt proxy của tài khoản (acc.proxy):
//   ''        → dùng proxy chung (Cài đặt → "Proxy chung cho Muse"); proxy chung trống thì đi thẳng
//   'direct'  → không dùng proxy (kể cả khi có proxy chung)
//   địa chỉ   → proxy riêng của tài khoản
// Địa chỉ nhận các dạng:
//   http://user:pass@host:port   https://host:port   socks5://host:port   host:port   host:port:user:pass
// Chromium không hỗ trợ SOCKS5 có mật khẩu: nhà cung cấp VPN/proxy thường có cả cổng HTTP, dùng cổng đó.

// Chế độ mạng của Muse (Cài đặt → muse_network):
//   'proxy' → mỗi tài khoản đi qua proxy riêng / proxy chung / đi thẳng như trên
//   'vpn'   → bỏ qua mọi proxy, Muse đi qua mạng của máy (VPN ngoài như ExpressVPN, NordVPN... bật trên Windows)
// Quốc gia cho phép (muse_countries, vd "US, JP"): trước khi tạo video tool xem Muse thấy IP ở nước nào; khác danh sách
// (VPN chưa bật / rớt mạng / proxy sai nước) → không gửi video cho Muse, tránh bị Muse khoá vì "không hỗ trợ quốc gia".

const DIRECT = 'direct';

function networkMode(settings) {
  return settings && settings.muse_network === 'vpn' ? 'vpn' : 'proxy';
}

/** "us, jp;GB" → ['US','JP','GB'] */
function allowedCountries(settings) {
  return String((settings && settings.muse_countries) || '')
    .split(/[\s,;]+/).map(s => s.trim().toUpperCase()).filter(s => /^[A-Z]{2}$/.test(s));
}

/** Kiểm tra IP Muse thấy: null = ổn, chuỗi = lý do không dùng được. */
function countryProblem(egress, settings) {
  const list = allowedCountries(settings);
  if (!list.length) return null;
  const vpn = networkMode(settings) === 'vpn';
  const hint = vpn ? 'Bật VPN và chọn máy chủ ở ' : 'Kiểm tra proxy của tài khoản (cần IP ở ';
  if (!egress || !egress.country) return `Không kiểm tra được mạng của Muse (mất mạng hoặc VPN đang kết nối lại). ${hint}${list.join('/')}${vpn ? '' : ')'}.`;
  if (list.includes(String(egress.country).toUpperCase())) return null;
  return `Muse đang ra Internet từ ${egress.country} (${egress.ip}), không thuộc quốc gia cho phép ${list.join('/')}. ${hint}${list.join('/')}${vpn ? '' : ')'}.`;
}
const DIRECT_WORDS = /^(direct|none|off|không|khong)$/i;

/** Chuỗi proxy → { server, username?, password? } cho Playwright; null nếu không dùng proxy. Sai định dạng → lỗi. */
function parseProxy(raw) {
  const s = String(raw || '').trim();
  if (!s || DIRECT_WORDS.test(s)) return null;
  let url;
  const parts = s.split(':');
  if (!/^[a-z0-9]+:\/\//i.test(s) && parts.length === 4) {
    // host:port:user:pass (dạng nhà cung cấp proxy hay đưa)
    const [host, port, user, pass] = parts;
    url = new URL(`http://${host}:${port}`);
    url.username = encodeURIComponent(user);
    url.password = encodeURIComponent(pass);
  } else {
    try { url = new URL(/^[a-z0-9]+:\/\//i.test(s) ? s : `http://${s}`); } catch (e) { throw new Error(`Proxy không đúng định dạng: "${mask(s)}"`); }
  }
  const scheme = url.protocol.replace(':', '').toLowerCase();
  if (!['http', 'https', 'socks5', 'socks4'].includes(scheme)) throw new Error(`Proxy chỉ hỗ trợ http, https, socks5, socks4 (đang là "${scheme}")`);
  if (!url.hostname || !url.port) throw new Error('Proxy cần đủ máy chủ và cổng, vd 123.45.67.89:8080');
  const username = decodeURIComponent(url.username || '');
  const password = decodeURIComponent(url.password || '');
  if (scheme.startsWith('socks') && (username || password)) {
    throw new Error('Chromium không hỗ trợ proxy SOCKS có mật khẩu: dùng cổng HTTP của nhà cung cấp (vd http://user:pass@host:port).');
  }
  const out = { server: `${scheme}://${url.hostname}:${url.port}` };
  if (username) out.username = username;
  if (password) out.password = password;
  return out;
}

/** Proxy thực dùng cho tài khoản: riêng → chung → không. Trả về chuỗi (đã chuẩn hoá) hoặc ''. */
function effectiveProxy(acc, settings) {
  if (networkMode(settings) === 'vpn') return '';
  const own = String((acc && acc.proxy) || '').trim();
  if (DIRECT_WORDS.test(own)) return '';
  if (own) return own;
  return String((settings && settings.muse_proxy) || '').trim();
}

/** Ẩn mật khẩu để hiện / ghi log. */
function mask(raw) {
  const s = String(raw || '').trim();
  if (!s) return '';
  const parts = s.split(':');
  if (!/:\/\//.test(s) && parts.length === 4) return `${parts[0]}:${parts[1]}:${parts[2]}:***`;
  return s.replace(/(\/\/[^:/@]+):[^@]*@/, '$1:***@');
}

/** Mô tả ngắn: "proxy riêng 1.2.3.4:8080", "proxy chung ...", "không proxy". */
function describe(acc, settings) {
  if (networkMode(settings) === 'vpn') return 'VPN ngoài (mạng của máy)';
  const own = String((acc && acc.proxy) || '').trim();
  if (DIRECT_WORDS.test(own)) return 'không proxy';
  if (own) return `proxy riêng ${mask(own)}`;
  const shared = String((settings && settings.muse_proxy) || '').trim();
  return shared ? `proxy chung ${mask(shared)}` : 'không proxy';
}

/** Lỗi kết nối do proxy (Chromium net::ERR_PROXY_..., ERR_TUNNEL_..., ERR_SOCKS_...). */
function isProxyError(err) {
  return /ERR_(PROXY|TUNNEL|SOCKS|NO_SUPPORTED_PROXIES|MANDATORY_PROXY)|407|Proxy Authentication/i.test(String((err && err.message) || err || ''));
}

module.exports = { networkMode, allowedCountries, countryProblem, DIRECT, parseProxy, effectiveProxy, mask, describe, isProxyError };
