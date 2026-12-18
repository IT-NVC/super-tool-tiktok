document.addEventListener('DOMContentLoaded', () => {
  const status = document.getElementById('status');
  chrome.runtime.sendMessage({ action: 'GET_STATUS' }, res => {
    const r = res || {};
    document.getElementById('open').href = `http://localhost:${r.port || 3300}`;
    status.textContent = r.connected ? `Đã kết nối server (cổng ${r.port}) · ${r.jobs || 0} job` : `Chưa kết nối server (cổng ${r.port || 3300})`;
    status.className = `badge ${r.connected ? 'ok' : 'bad'}`;
  });
});
