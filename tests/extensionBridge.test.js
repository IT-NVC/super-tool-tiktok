const test = require('node:test');
const assert = require('node:assert');
const ExtensionBridge = require('../core/extensionBridge');

const quiet = { log() {}, warn() {}, error() {}, success() {} };

test('kết quả job chỉ nhận từ extension đã xác nhận job đó (bản kia chạy trùng bị bỏ qua)', async () => {
  const bridge = new ExtensionBridge(quiet);
  const mine = { readyState: 1, send(data) { const { commandId } = JSON.parse(data); setTimeout(() => bridge.handleMessage({ type: 'COMMAND_ACK', commandId }, mine), 5); } };
  const other = { readyState: 1 };
  bridge.setSocket(mine, '2.3.0');
  const wait = bridge.runJob('RUN_FLOW_VIDEO', { jobId: 'j1' }, 'OK', 'FAIL', 2000, { feature: 'sale' });
  await new Promise(r => setTimeout(r, 30));
  bridge.handleMessage({ type: 'FAIL', jobId: 'j1', error: 'Không thành công' }, other); // bản cũ báo lỗi: bỏ qua
  bridge.handleMessage({ type: 'OK', jobId: 'j1', data: 1 }, mine);
  const res = await wait;
  assert.strictEqual(res.data, 1);
});
