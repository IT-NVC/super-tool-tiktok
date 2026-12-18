// Chế độ mạng của Muse: VPN ngoài / proxy có sẵn + kiểm tra quốc gia trước khi tạo video.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { networkMode, allowedCountries, countryProblem, effectiveProxy, describe } = require('../muse/proxy');
const { MuseAccountPool } = require('../muse/accountPool');

test('VPN ngoài: bỏ qua mọi proxy', () => {
  const s = { muse_network: 'vpn', muse_proxy: 'shared:1' };
  assert.strictEqual(networkMode(s), 'vpn');
  assert.strictEqual(networkMode({}), 'proxy');
  assert.strictEqual(effectiveProxy({ proxy: 'own:2' }, s), '');
  assert.strictEqual(describe({ proxy: 'own:2' }, s), 'VPN ngoài (mạng của máy)');
});

test('quốc gia cho phép', () => {
  const s = { muse_network: 'vpn', muse_countries: 'us, jp;x1 GB' };
  assert.deepStrictEqual(allowedCountries(s), ['US', 'JP', 'GB']);
  assert.strictEqual(countryProblem({ country: 'US', ip: '1.1.1.1' }, s), null);
  assert.match(countryProblem({ country: 'VN', ip: '1.1.1.1' }, s), /VN.*Bật VPN/);
  assert.match(countryProblem(null, s), /Không kiểm tra được/);
  assert.strictEqual(countryProblem({ country: 'VN' }, {}), null, 'không đặt danh sách → không kiểm tra');
});

test('pool.verifyNetwork: VPN rớt → tài khoản "network", 1 phút sau thử lại', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'st-net-'));
  const settings = { muse_network: 'vpn', muse_countries: 'US', headless: true };
  const pool = new MuseAccountPool({ dataDir: dir, logger: { log() {}, warn() {} }, getSettings: () => settings });
  clearInterval(pool.timer);
  pool.check = async () => true;
  const acc = pool.add({ name: 'A', cookie: 'hatch_sess=x', proxy: 'own:2' });
  assert.strictEqual(pool.session(acc).opts.proxy, null, 'VPN ngoài → không proxy');

  await pool.verifyNetwork(acc, { egress: async () => ({ country: 'US', ip: '8.8.8.8' }) });
  await assert.rejects(pool.verifyNetwork(acc, { egress: async () => ({ country: 'VN', ip: '1.2.3.4' }) }), e => e.museKind === 'network');
  assert.strictEqual(acc.status, 'network');
  assert.strictEqual(pool.usable(acc).ok, false);
  assert.ok(pool.usable(acc, Date.now() + 61000).recheck);
  assert.ok(!acc.block, 'không khoá vĩnh viễn như lỗi quốc gia của Muse');
  await pool.shutdown?.();
});
