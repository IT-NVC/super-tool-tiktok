// Chèn vào Dashboard của Super Tool TikTok (localhost): báo cổng server cho extension, giữ service worker thức,
// và đánh thức extension khi server yêu cầu.
(function () {
  if (!document.documentElement || !/super-tool/i.test(document.documentElement.getAttribute('data-app') || '')) {
    // Trang localhost khác: chỉ chạy khi DOM có dấu của Super Tool TikTok (kiểm tra lại sau khi tải xong)
    document.addEventListener('DOMContentLoaded', () => {
      if (/super-tool/i.test(document.documentElement.getAttribute('data-app') || '')) init();
    });
    return;
  }
  init();

  function init() {
    if (window.__superToolBridge) return;
    window.__superToolBridge = true;
    const port = window.location.port ? parseInt(window.location.port, 10) : 80;
    const send = msg => { try { chrome.runtime.sendMessage(msg, () => { void chrome.runtime.lastError; }); } catch (e) {} };
    send({ action: 'DASHBOARD_PORT_ANNOUNCE', port });
    send({ action: 'DASHBOARD_OPENED' });
    window.postMessage({ type: 'SUPER_TOOL_EXTENSION_INSTALLED', version: chrome.runtime.getManifest().version }, '*');

    let keepAlive = null;
    const connectPort = () => {
      try {
        keepAlive = chrome.runtime.connect({ name: 'DASHBOARD_KEEPALIVE' });
        keepAlive.onDisconnect.addListener(() => { keepAlive = null; setTimeout(connectPort, 1000); });
      } catch (e) { setTimeout(connectPort, 2000); }
    };
    connectPort();
    setInterval(() => {
      if (keepAlive) { try { keepAlive.postMessage({ type: 'PING' }); } catch (e) { connectPort(); } } else connectPort();
      send({ action: 'DASHBOARD_HEARTBEAT' });
    }, 10000);

    window.addEventListener('message', event => {
      if (!event.data) return;
      if (event.data.type === 'PING_EXTENSION') window.postMessage({ type: 'SUPER_TOOL_EXTENSION_PONG' }, '*');
      if (event.data.type === 'SUPER_TOOL_WAKE_EXTENSION') {
        send({ action: 'DASHBOARD_PORT_ANNOUNCE', port });
        send({ action: 'FORCE_RECONNECT' });
      }
    });
  }
})();
