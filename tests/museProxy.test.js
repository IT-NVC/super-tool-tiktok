// Proxy riêng cho từng tài khoản Muse (muse/proxy.js + accountPool).
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { parseProxy, effectiveProxy, mask, describe, isProxyError } = require('../muse/proxy');
const { MuseAccountPool } = require('../muse/accountPool');

test('parseProxy: các dạng địa chỉ', () => {
  assert.deepStrictEqual(parseProxy('http://u:p%40ss@1.2.3.4:8080'), { server: 'http://1.2.3.4:8080', username: 'u', password: 'p@ss' });
  assert.deepStrictEqual(parseProxy('1.2.3.4:8080'), { server: 'http://1.2.3.4:8080' });
  assert.deepStrictEqual(parseProxy('gate.example.com:7000:user-jp:secret'), { server: 'http://gate.example.com:7000', username: 'user-jp', password: 'secret' });
  assert.deepStrictEqual(parseProxy('socks5://10.0.0.1:1080'), { server: 'socks5://10.0.0.1:1080' });
  assert.strictEqual(parseProxy(''), null);
  assert.strictEqual(parseProxy('direct'), null);
  assert.throws(() => parseProxy('socks5://u:p@10.0.0.1:1080'), /SOCKS có mật khẩu/);
  assert.throws(() => parseProxy('ftp://1.2.3.4:21'), /chỉ hỗ trợ/);
  assert.throws(() => parseProxy('1.2.3.4'), /cổng/);
});

test('proxy riêng → chung → không; ẩn mật khẩu', () => {
  const shared = { muse_proxy: 'http://a:b@shared:1' };
  assert.strictEqual(effectiveProxy({ proxy: '' }, shared), 'http://a:b@shared:1');
  assert.strictEqual(effectiveProxy({ proxy: 'own:2' }, shared), 'own:2');
  assert.strictEqual(effectiveProxy({ proxy: 'direct' }, shared), '');
  assert.strictEqual(mask('http://user:secret@h:1'), 'http://user:***@h:1');
  assert.strictEqual(mask('h:1:user:secret'), 'h:1:user:***');
  assert.match(describe({ proxy: '' }, shared), /proxy chung http:\/\/a:\*\*\*@shared:1/);
  assert.strictEqual(describe({ proxy: 'direct' }, shared), 'không proxy');
  assert.ok(isProxyError(new Error('net::ERR_PROXY_CONNECTION_FAILED at https://muse.ai/')));
  assert.ok(!isProxyError(new Error('Timeout 30000ms exceeded')));
});

test('pool: đổi proxy → phiên mới, gỡ khoá "không hỗ trợ quốc gia", không lộ mật khẩu', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'st-proxy-'));
  const settings = { muse_proxy: '', headless: true };
  const pool = new MuseAccountPool({ dataDir: dir, logger: { log() {}, warn() {} }, getSettings: () => settings });
  clearInterval(pool.timer);
  pool.check = async () => true; // không mở trình duyệt thật
  const acc = pool.add({ name: 'A', cookie: 'hatch_sess=x', proxy: 'http://u:secret@jp.example:8000' });
  assert.strictEqual(pool.publicAccount(acc).proxy, 'http://u:***@jp.example:8000');
  assert.ok(!JSON.stringify(pool.list()).includes('secret'), 'danh sách gửi giao diện không có mật khẩu');

  const s1 = pool.session(acc);
  assert.deepStrictEqual(s1.opts.proxy, { server: 'http://jp.example:8000', username: 'u', password: 'secret' });
  assert.strictEqual(pool.session(acc), s1, 'cùng proxy → giữ phiên');

  // Giao diện gửi lại bản đã ẩn mật khẩu → không đổi
  await pool.update(acc.id, { proxy: 'http://u:***@jp.example:8000' });
  assert.strictEqual(acc.proxy, 'http://u:secret@jp.example:8000');

  acc.block = { reason: 'region', at: Date.now() };
  acc.status = 'region';
  await pool.update(acc.id, { proxy: 'us.example:9000:u2:p2' });
  assert.ok(!acc.block, 'đổi proxy → gỡ khoá quốc gia');
  const s2 = pool.session(acc);
  assert.notStrictEqual(s2, s1, 'đổi proxy → phiên mới');
  assert.strictEqual(s2.opts.proxy.server, 'http://us.example:9000');

  // Proxy chung
  await pool.update(acc.id, { proxy: '' });
  settings.muse_proxy = 'shared.example:3128';
  assert.strictEqual(pool.session(acc).opts.proxy.server, 'http://shared.example:3128');
  await pool.update(acc.id, { proxy: 'direct' });
  assert.strictEqual(pool.session(acc).opts.proxy, null);

  await assert.rejects(pool.update(acc.id, { proxy: 'socks5://a:b@h:1' }), /SOCKS/);

  // Proxy lỗi: không dùng được, 10 phút sau tự thử lại
  acc.status = 'proxy';
  acc.lastCheckAt = Date.now();
  assert.strictEqual(pool.usable(acc).ok, false);
  assert.ok(pool.usable(acc, Date.now() + 11 * 60000).recheck);
});
