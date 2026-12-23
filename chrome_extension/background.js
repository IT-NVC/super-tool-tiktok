// Super Tool TikTok Bridge — Background Service Worker (gộp extension của tool-ai-sale và tool-ai-review).
// - 1 WebSocket tới server (ws://localhost:<port>/extension), heartbeat + phát hiện kết nối chết, outbox giữ kết quả
//   khi đang mất kết nối, xác nhận lệnh (COMMAND_ACK) để server gửi lại khi service worker bị Chrome cho ngủ.
// - Mỗi job (ChatGPT / Google Flow) chạy trong cửa sổ riêng của nó, không lấy focus; xong thì giữ cửa sổ lại cho job
//   sau (cùng loại trước). keep_active_main.js được chèn vào trang để trang không tự dừng khi cửa sổ bị che.
// - Video KHÔNG làm ở đây: server tạo video bằng Muse AI qua Playwright (nhiều tài khoản).
// Mọi sự kiện gửi về server mang jobId + feature (sale | review).
const DEFAULT_PORT = 3300;
let serverPort = DEFAULT_PORT;
let socket = null;
let reconnectTimer = null;
let lastHeartbeatSent = 0;
let lastHeartbeatAck = Date.now();

const startingJobs = new Set(); // jobId đang được mở tab (trước khi vào jobsById)
const jobsById = new Map();   // jobId -> { jobId, feature, tabId, windowId, kind, type, productId }
const jobsByTab = new Map();  // tabId -> job
const seenCommandIds = new Set();
const outbox = [];

chrome.storage.local.get(['serverPort'], res => {
  if (res && res.serverPort) serverPort = res.serverPort;
  connectWebSocket();
});

function socketOpen() {
  return socket && socket.readyState === WebSocket.OPEN;
}

function sendToServer(obj) {
  const data = JSON.stringify(obj);
  if (socketOpen()) socket.send(data);
  else {
    outbox.push(data);
    if (outbox.length > 50) outbox.shift();
    connectWebSocket();
  }
}

function sendLog(job, message) {
  if (!socketOpen()) return;
  socket.send(JSON.stringify({ type: 'LOG', jobId: job && job.jobId, feature: job && job.feature, message }));
}

function connectWebSocket(force = false) {
  if (reconnectTimer) { clearTimeout(reconnectTimer); reconnectTimer = null; }
  if (!force && socket && (socket.readyState === WebSocket.CONNECTING || socket.readyState === WebSocket.OPEN)) return;
  if (socket) {
    try { socket.onclose = null; socket.onerror = null; socket.close(); } catch (e) {}
    socket = null;
  }
  try {
    const ws = new WebSocket(`ws://localhost:${serverPort}/extension`);
    socket = ws;
    ws.onopen = () => {
      if (socket !== ws) return;
      lastHeartbeatAck = Date.now();
      ws.send(JSON.stringify({ type: 'EXTENSION_REGISTER', version: chrome.runtime.getManifest().version }));
      while (outbox.length && ws.readyState === WebSocket.OPEN) ws.send(outbox.shift());
    };
    ws.onmessage = event => {
      try {
        const msg = JSON.parse(event.data);
        if (msg.type === 'HEARTBEAT_ACK') { lastHeartbeatAck = Date.now(); return; }
        if (msg.commandId) {
          ws.send(JSON.stringify({ type: 'COMMAND_ACK', commandId: msg.commandId }));
          if (seenCommandIds.has(msg.commandId)) return;
          seenCommandIds.add(msg.commandId);
          if (seenCommandIds.size > 200) seenCommandIds.delete(seenCommandIds.values().next().value);
        }
        handleServerCommand(msg).catch(err => console.error('[Super Tool TikTok Bridge] Lỗi lệnh:', err));
      } catch (err) {
        console.error('[Super Tool TikTok Bridge] Lỗi parse message:', err);
      }
    };
    ws.onclose = () => {
      if (socket !== ws) return;
      if (!reconnectTimer) reconnectTimer = setTimeout(connectWebSocket, 3000);
    };
    ws.onerror = () => { try { ws.close(); } catch (e) {} };
  } catch (e) {
    reconnectTimer = setTimeout(connectWebSocket, 3000);
  }
}

// Heartbeat 15s; không có HEARTBEAT_ACK sau 40s → kết nối nửa sống, nối lại
setInterval(() => {
  if (socketOpen()) {
    if (lastHeartbeatSent > 0 && Date.now() - lastHeartbeatAck > 40000) { connectWebSocket(true); return; }
    lastHeartbeatSent = Date.now();
    socket.send(JSON.stringify({ type: 'HEARTBEAT', timestamp: Date.now() }));
  } else connectWebSocket();
}, 15000);

// Alarm đánh thức service worker mỗi phút
chrome.alarms.create('serviceWorkerKeepAlive', { periodInMinutes: 1 });
chrome.alarms.onAlarm.addListener(alarm => {
  if (alarm.name !== 'serviceWorkerKeepAlive') return;
  closeStaleIdleWindows().catch(() => {});
  if (!socketOpen()) connectWebSocket();
  else socket.send(JSON.stringify({ type: 'HEARTBEAT', timestamp: Date.now() }));
});

// Cổng giữ thức từ Dashboard
chrome.runtime.onConnect.addListener(port => {
  if (port.name !== 'DASHBOARD_KEEPALIVE') return;
  port.onMessage.addListener(() => { if (!socketOpen()) connectWebSocket(); });
  port.onDisconnect.addListener(() => { if (!socketOpen()) connectWebSocket(); });
});

// Link video/media mà mỗi tab đã tải (Flow có thể phát video từ blob: mà script không đọc được)
const mediaUrlsByTab = new Map();
chrome.webRequest.onBeforeRequest.addListener(details => {
  if (details.tabId < 0) return;
  const looksLikeVideo = details.type === 'media' ||
    /\.mp4(\?|$)|\/video\/[0-9a-f-]{10,}|googlevideo\.com|googleusercontent\.com.*video|storage\.googleapis\.com.*(\.mp4|video)/i.test(details.url);
  if (!looksLikeVideo) return;
  const list = mediaUrlsByTab.get(details.tabId) || [];
  list.push({ url: details.url, time: Date.now() });
  if (list.length > 100) list.shift();
  mediaUrlsByTab.set(details.tabId, list);
}, { urls: ['https://*/*'] });

// ---------------------------------------------------------------------------------------------------------------------
// Debugger: click/phím thật, chụp màn hình, chọn tệp (một hàng đợi: 2 lần attach chồng nhau sẽ lỗi)
// ---------------------------------------------------------------------------------------------------------------------
let debuggerChain = Promise.resolve();
function withDebugger(tabId, fn) {
  if (!tabId) return Promise.reject(new Error('Không xác định được tab'));
  const run = async () => {
    const target = { tabId };
    let lastErr = null;
    for (let i = 0; i < 5; i++) {
      try { await chrome.debugger.attach(target, '1.3'); lastErr = null; break; } catch (e) {
        lastErr = e;
        if (/already attached/i.test(e.message)) { try { await chrome.debugger.detach(target); } catch (_) {} }
        await sleep(400);
      }
    }
    if (lastErr) throw lastErr;
    try {
      try { await chrome.debugger.sendCommand(target, 'Emulation.setFocusEmulationEnabled', { enabled: true }); } catch (_) {}
      return await fn(target);
    } finally {
      try { await chrome.debugger.detach(target); } catch (e) {}
    }
  };
  const result = debuggerChain.then(run, run);
  debuggerChain = result.catch(() => {});
  return result;
}

async function captureAndSendScreenshot(tabId, name) {
  if (!tabId) return;
  const base64 = await withDebugger(tabId, async target => {
    const shot = await Promise.race([
      chrome.debugger.sendCommand(target, 'Page.captureScreenshot', { format: 'png' }),
      new Promise((_, reject) => setTimeout(() => reject(new Error('Chụp màn hình quá thời gian')), 10000))
    ]);
    return shot.data;
  });
  const job = jobsByTab.get(tabId);
  sendToServer({ type: 'DEBUG_SCREENSHOT', jobId: job && job.jobId, feature: job && job.feature, name, base64 });
}

async function trustedClickInTab(tabId, x, y) {
  await withDebugger(tabId, async target => {
    const send = params => chrome.debugger.sendCommand(target, 'Input.dispatchMouseEvent', params);
    await send({ type: 'mouseMoved', x, y });
    await send({ type: 'mousePressed', x, y, button: 'left', buttons: 1, clickCount: 1 });
    await send({ type: 'mouseReleased', x, y, button: 'left', buttons: 0, clickCount: 1 });
  });
}

const KEY_CODES = { Escape: 27, Enter: 13, ArrowLeft: 37, ArrowRight: 39, Home: 36, End: 35 };
async function trustedKeyInTab(tabId, key, typeText) {
  await withDebugger(tabId, async target => {
    const params = { key, code: key, windowsVirtualKeyCode: KEY_CODES[key] || 0, nativeVirtualKeyCode: KEY_CODES[key] || 0 };
    const text = typeText && key === 'Enter' ? '\r' : '';
    await chrome.debugger.sendCommand(target, 'Input.dispatchKeyEvent',
      text ? { type: 'keyDown', text, unmodifiedText: text, ...params } : { type: 'rawKeyDown', ...params });
    await chrome.debugger.sendCommand(target, 'Input.dispatchKeyEvent', { type: 'keyUp', ...params });
  });
}

// Tải tệp lên qua hộp chọn tệp của trang (Flow): debugger chặn hộp thoại và điền đường dẫn tệp
async function uploadViaFileChooserInTab(tabId, x, y, filePath) {
  await withDebugger(tabId, async target => {
    await chrome.debugger.sendCommand(target, 'Page.enable');
    await chrome.debugger.sendCommand(target, 'DOM.getDocument', { depth: 0 });
    await chrome.debugger.sendCommand(target, 'Page.setInterceptFileChooserDialog', { enabled: true });
    try {
      const opened = new Promise((resolve, reject) => {
        const timer = setTimeout(() => { chrome.debugger.onEvent.removeListener(listener); reject(new Error('Hộp chọn tệp của Flow không mở ra sau 8s')); }, 8000);
        function listener(source, method, params) {
          if (source.tabId === tabId && method === 'Page.fileChooserOpened') {
            clearTimeout(timer);
            chrome.debugger.onEvent.removeListener(listener);
            resolve(params);
          }
        }
        chrome.debugger.onEvent.addListener(listener);
      });
      const send = params => chrome.debugger.sendCommand(target, 'Input.dispatchMouseEvent', params);
      await send({ type: 'mouseMoved', x, y });
      await send({ type: 'mousePressed', x, y, button: 'left', buttons: 1, clickCount: 1 });
      await send({ type: 'mouseReleased', x, y, button: 'left', buttons: 0, clickCount: 1 });
      const chooser = await opened;
      if (!chooser.backendNodeId) throw new Error('Flow không dùng ô chọn tệp chuẩn, không điền được tệp');
      await chrome.debugger.sendCommand(target, 'DOM.setFileInputFiles', { files: [filePath], backendNodeId: chooser.backendNodeId });
    } finally {
      try { await chrome.debugger.sendCommand(target, 'Page.setInterceptFileChooserDialog', { enabled: false }); } catch (e) {}
    }
  });
}

// ---------------------------------------------------------------------------------------------------------------------
// Tin nhắn cần trả lời ngay (listener không async)
// ---------------------------------------------------------------------------------------------------------------------
chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
  const tabId = sender.tab && sender.tab.id;
  const reply = p => p.then(r => sendResponse({ ok: true, ...(r || {}) })).catch(err => sendResponse({ ok: false, error: err.message }));
  switch (msg.action) {
    case 'DASHBOARD_PORT_ANNOUNCE': {
      const p = parseInt(msg.port, 10);
      if (p && p !== serverPort) {
        serverPort = p;
        chrome.storage.local.set({ serverPort: p });
        connectWebSocket(true);
      } else if (!socketOpen()) connectWebSocket();
      sendResponse({ ok: true, port: serverPort, connected: socketOpen() });
      return false;
    }
    case 'DASHBOARD_HEARTBEAT':
      if (!socketOpen()) connectWebSocket();
      sendResponse({ ok: true, connected: socketOpen() });
      return false;
    case 'DASHBOARD_OPENED': {
      const keep = tabId;
      if (keep) {
        chrome.tabs.query({ url: ['http://localhost/*', 'http://127.0.0.1/*'] }).then(tabs => {
          const origin = new URL(sender.tab.url || sender.url).origin;
          const older = tabs.filter(t => t.id !== keep && t.url && new URL(t.url).origin === origin).map(t => t.id);
          if (older.length) chrome.tabs.remove(older).catch(() => {});
        }).catch(() => {});
      }
      sendResponse({ ok: true });
      return false;
    }
    case 'FORCE_RECONNECT':
      connectWebSocket(true);
      sendResponse({ ok: true });
      return false;
    case 'GET_STATUS':
      sendResponse({ connected: socketOpen(), port: serverPort, jobs: jobsById.size });
      return false;
    case 'JOB_HIDDEN_REASON':
      hiddenReason(sender.tab).then(text => sendResponse({ text })).catch(() => sendResponse({ text: null }));
      return true;
    case 'SLEEP':
      setTimeout(() => sendResponse({ ok: true }), Math.min(Number(msg.ms) || 0, 60000));
      return true;
    case 'GET_MEDIA_URLS': {
      const list = (tabId && mediaUrlsByTab.get(tabId)) || [];
      sendResponse({ urls: list.filter(m => m.time >= (msg.since || 0)).map(m => m.url) });
      return false;
    }
    case 'DEBUG_SCREENSHOT': reply(captureAndSendScreenshot(tabId, msg.name)); return true;
    case 'TRUSTED_CLICK': reply(trustedClickInTab(tabId, msg.x, msg.y)); return true;
    case 'TRUSTED_KEY': reply(trustedKeyInTab(tabId, msg.key || 'Escape', !!msg.typeText)); return true;
    case 'UPLOAD_VIA_FILE_CHOOSER': reply(uploadViaFileChooserInTab(tabId, msg.x, msg.y, msg.filePath)); return true;
    case 'CLEAR_FLOW_COOKIES': reply(clearFlowCookies()); return true;
    case 'UPLOAD_IMAGE_HTTP': reply(uploadImageToServer(msg.slug, msg.kind, msg.base64).then(res => ({ res }))); return true;
    case 'UPLOAD_CLIP_HTTP': reply(uploadClipToServer(msg.slug, msg.index, msg.blobUrl || msg.base64, msg.videoKey).then(res => ({ res }))); return true;
    case 'FETCH_IMAGE_BASE64':
      fetchImageAsBase64(msg.url).then(base64 => sendResponse({ base64 })).catch(err => sendResponse({ error: err.message }));
      return true;
    default:
      return false;
  }
});

// Sự kiện job từ content script: xử lý lần lượt (ảnh của 1 cảnh phải tới server trước DONE của job)
let contentChain = Promise.resolve();
chrome.runtime.onMessage.addListener((msg, sender) => {
  contentChain = contentChain.then(() => handleJobEvent(msg, sender)).catch(err => console.error('[Super Tool TikTok Bridge] Lỗi sự kiện:', err));
});

// Tên sự kiện content script → loại sự kiện gửi về server, và job có kết thúc không
const EVENTS = {
  // Video Sale
  CONTENT_JOB_DONE: { type: 'CONTENT_COMPLETED', end: 'ok' },
  CONTENT_JOB_ERROR: { type: 'CONTENT_FAILED', end: 'fail', shot: 'content_loi' },
  MOTION_JOB_DONE: { type: 'MOTION_COMPLETED', end: 'ok' },
  MOTION_JOB_ERROR: { type: 'MOTION_FAILED', end: 'fail', shot: 'motion_loi' },
  FLOW_IMAGE_JOB_DONE: { type: 'FLOW_IMAGE_COMPLETED', end: 'ok' },
  FLOW_IMAGE_JOB_ERROR: { type: 'FLOW_IMAGE_FAILED', end: 'fail', shot: 'flow_anh_loi', clearFlow: true },
  FLOW_VIDEO_JOB_DONE: { type: 'FLOW_VIDEO_COMPLETED', end: 'ok' },
  FLOW_VIDEO_JOB_ERROR: { type: 'FLOW_VIDEO_FAILED', end: 'fail', shot: 'flow_video_loi', clearFlow: true },
  // Video Review
  CHATGPT_JOB_DONE: { type: 'CHATGPT_COMPLETED', end: 'ok' },
  CHATGPT_JOB_ERROR: { type: 'CHATGPT_FAILED', end: 'fail', shot: 'chatgpt_loi' },
  FLOW_IMAGE_DONE: { type: 'FLOW_IMAGE_DONE', media: true },
  FLOW_SCENE_DONE: { type: 'FLOW_SCENE_DONE', media: true },
  FLOW_JOB_DONE: { type: 'FLOW_COMPLETED', end: 'ok' },
  FLOW_JOB_ERROR: { type: 'FLOW_FAILED', end: 'fail', shot: 'flow_loi_cuoi' }
};
const PROGRESS = new Set(['JOB_PROGRESS', 'CHATGPT_PROGRESS', 'FLOW_PROGRESS']);

async function handleJobEvent(msg, sender) {
  const tabId = sender.tab && sender.tab.id;
  const tabJob = tabId ? jobsByTab.get(tabId) : null;
  // Sale gửi jobId; Review gửi productId (= jobId do server đặt)
  const jobId = msg.jobId || (msg.productId && jobsById.has(msg.productId) ? msg.productId : null) || (tabJob && tabJob.jobId) || msg.productId;
  const job = jobsById.get(jobId) || tabJob || { jobId };
  if (PROGRESS.has(msg.action)) {
    sendLog(job, msg.text);
    return;
  }
  const ev = EVENTS[msg.action];
  if (!ev) return;
  if (ev.media) {
    for (const media of [msg.data && msg.data.image, msg.data && msg.data.video]) {
      if (media && !media.base64 && media.url) {
        try { media.base64 = await fetchImageAsBase64(media.url); } catch (e) {}
      }
    }
  }
  if (ev.end === 'fail' && tabId) {
    try { await captureAndSendScreenshot(tabId, ev.shot); } catch (e) {}
  }
  if (ev.end && tabId) await releaseJobTab(tabId);
  if (ev.end) jobsById.delete(jobId);
  if (ev.clearFlow && ![...jobsById.values()].some(j => j.kind === 'flow')) {
    try { await clearFlowCookies(); } catch (e) {}
  }
  sendToServer({ type: ev.type, jobId, feature: job.feature, data: msg.data, error: msg.error });
}

// ---------------------------------------------------------------------------------------------------------------------
// Cửa sổ của job (cách chạy nền của tool-ai-review): mỗi job 1 cửa sổ 1 tab; xong thì giữ lại cho job sau.
// Cửa sổ không lấy focus (không chen lên trước việc của bạn) và không bao giờ thu nhỏ (trang bị Chrome dừng).
// ---------------------------------------------------------------------------------------------------------------------
const IDLE_WINDOW_MS = 10 * 60 * 1000;
async function getIdleWindows() { return (await chrome.storage.session.get('idleJobWindows')).idleJobWindows || []; }
async function setIdleWindows(list) { await chrome.storage.session.set({ idleJobWindows: list }); }
let idleChain = Promise.resolve();
function withIdleWindows(fn) {
  const result = idleChain.then(async () => {
    const list = await getIdleWindows();
    const out = await fn(list);
    await setIdleWindows(list);
    return out;
  });
  idleChain = result.catch(() => {});
  return result;
}

async function closeStaleIdleWindows() {
  const stale = await withIdleWindows(async list => {
    const old = list.filter(w => Date.now() - w.since > IDLE_WINDOW_MS);
    list.splice(0, list.length, ...list.filter(w => !old.includes(w)));
    return old;
  });
  for (const w of stale) { try { await chrome.windows.remove(w.windowId); } catch (e) {} }
}

function takeIdleWindow(kind) {
  return withIdleWindows(async list => {
    while (true) {
      let i = list.findIndex(w => w.kind === kind);
      if (i < 0) i = list.length ? 0 : -1;
      if (i < 0) return null;
      const [w] = list.splice(i, 1);
      try {
        const tab = await chrome.tabs.get(w.tabId);
        if (tab.windowId === w.windowId) return w;
      } catch (e) {}
    }
  });
}

async function navigateAndWait(tabId, url) {
  await new Promise(resolve => {
    const done = () => { clearTimeout(timer); chrome.tabs.onUpdated.removeListener(listener); resolve(); };
    const listener = (id, info) => { if (id === tabId && info.status === 'loading') done(); };
    const timer = setTimeout(done, 10000);
    chrome.tabs.onUpdated.addListener(listener);
    chrome.tabs.update(tabId, { url, active: true }).catch(done);
  });
  await waitForTabComplete(tabId);
}

async function ensureWindowUsable(windowId) {
  try {
    const win = await chrome.windows.get(windowId);
    if (win.state === 'minimized' || (win.height || 0) < 400 || (win.width || 0) < 800) {
      await chrome.windows.update(windowId, { state: 'normal' });
      const after = await chrome.windows.get(windowId);
      if ((after.height || 0) < 400 || (after.width || 0) < 800) await chrome.windows.update(windowId, { width: 1400, height: 900 });
    }
  } catch (e) {}
}

function trackJob(job) {
  jobsById.set(job.jobId, job);
  jobsByTab.set(job.tabId, job);
}

async function openJobTab(url, job) {
  const idle = await takeIdleWindow(job.kind);
  if (idle) {
    trackJob({ ...job, tabId: idle.tabId, windowId: idle.windowId });
    mediaUrlsByTab.delete(idle.tabId);
    try {
      const others = (await chrome.tabs.query({ windowId: idle.windowId })).filter(t => t.id !== idle.tabId).map(t => t.id);
      if (others.length) await chrome.tabs.remove(others);
      await ensureWindowUsable(idle.windowId);
      await navigateAndWait(idle.tabId, url);
      return idle.tabId;
    } catch (e) {
      jobsByTab.delete(idle.tabId);
    }
  }
  const win = await chrome.windows.create({ url, type: 'normal', focused: false, state: 'normal', width: 1400, height: 900 });
  const tabId = win.tabs[0].id;
  trackJob({ ...job, tabId, windowId: win.id });
  return tabId;
}

async function releaseJobTab(tabId) {
  const job = jobsByTab.get(tabId);
  jobsByTab.delete(tabId);
  if (!job || !job.windowId) { try { await chrome.tabs.remove(tabId); } catch (e) {} return; }
  await withIdleWindows(async list => { list.push({ kind: job.kind, windowId: job.windowId, tabId, since: Date.now() }); });
}

async function closeJobTab(tabId) {
  const job = jobsByTab.get(tabId);
  jobsByTab.delete(tabId);
  try {
    if (job && job.windowId) await chrome.windows.remove(job.windowId);
    else await chrome.tabs.remove(tabId);
  } catch (e) {}
}

async function hiddenReason(tab) {
  if (!tab) return null;
  const win = await chrome.windows.get(tab.windowId);
  if (win.state === 'minimized') return '⚠️ Cửa sổ của job đang bị thu nhỏ: Chrome tạm dừng trang. Đừng thu nhỏ cửa sổ job.';
  const current = await chrome.tabs.get(tab.id);
  if (!current.active) return '⚠️ Trong cửa sổ của job đang mở tab khác: tab job bị ẩn. Hãy chuyển lại tab job.';
  return '⚠️ Cửa sổ của job bị cửa sổ khác che và Chrome đã ẩn trang: Chrome không được mở bằng start_tool.bat. ' +
    'Đóng hết Chrome rồi mở lại bằng start_tool.bat.';
}

chrome.tabs.onRemoved.addListener(tabId => {
  const job = jobsByTab.get(tabId);
  jobsByTab.delete(tabId);
  mediaUrlsByTab.delete(tabId);
  // Cửa sổ job bị đóng tay giữa chừng: báo lỗi ngay để server không phải chờ hết giờ
  if (job && jobsById.get(job.jobId) === job) {
    jobsById.delete(job.jobId);
    const failType = { CONTENT: 'CONTENT_FAILED', MOTION: 'MOTION_FAILED', FLOW_IMAGE: 'FLOW_IMAGE_FAILED', FLOW_VIDEO: 'FLOW_VIDEO_FAILED', CHATGPT: 'CHATGPT_FAILED', FLOW: 'FLOW_FAILED' }[job.type];
    if (failType && !job.cancelled) sendToServer({ type: failType, jobId: job.jobId, feature: job.feature, error: 'Cửa sổ của job đã bị đóng.' });
  }
});

// ---------------------------------------------------------------------------------------------------------------------
// Lệnh từ server
// ---------------------------------------------------------------------------------------------------------------------
// action → { message gửi vào content script, loại job, URL mặc định, sự kiện lỗi, thời gian chờ sau khi tải trang }
const COMMANDS = {
  RUN_CHATGPT_CONTENT: { exec: 'EXECUTE_CHATGPT_CONTENT', type: 'CONTENT', kind: 'chatgpt', url: p => p.chatUrl || 'https://chatgpt.com', fail: 'CONTENT_FAILED', wait: 1500 },
  RUN_CHATGPT_MOTION: { exec: 'EXECUTE_CHATGPT_MOTION', type: 'MOTION', kind: 'chatgpt', url: p => p.chatUrl || 'https://chatgpt.com', fail: 'MOTION_FAILED', wait: 1500 },
  RUN_FLOW_IMAGE: { exec: 'EXECUTE_FLOW_IMAGE', type: 'FLOW_IMAGE', kind: 'flow', url: p => p.flowUrl || 'https://labs.google/fx/tools/flow', fail: 'FLOW_IMAGE_FAILED', wait: 4000 },
  RUN_FLOW_VIDEO: { exec: 'EXECUTE_FLOW_VIDEO', type: 'FLOW_VIDEO', kind: 'flow', url: p => p.flowUrl || 'https://labs.google/fx/tools/flow', fail: 'FLOW_VIDEO_FAILED', wait: 4000 },
  PROCESS_CHATGPT: { exec: 'RUN_CHATGPT_JOB', type: 'CHATGPT', kind: 'chatgpt', url: () => 'https://chatgpt.com', fail: 'CHATGPT_FAILED', wait: 3000 },
  PROCESS_FLOW: { exec: 'RUN_FLOW_JOB', type: 'FLOW', kind: 'flow', url: p => p.flowUrl || 'https://labs.google/fx/tools/flow', fail: 'FLOW_FAILED', wait: 3500 }
};

async function handleServerCommand(msg) {
  const payload = msg.payload || {};
  if (msg.action === 'PING') { sendToServer({ type: 'PONG', active: true }); return; }

  if (msg.action === 'CLEAR_FLOW_CACHE') {
    if (![...jobsById.values()].some(j => j.kind === 'flow' && j.feature !== 'sale')) clearFlowCookies().catch(() => {});
    for (const job of jobsById.values()) {
      if (job.type === 'FLOW_IMAGE' || job.type === 'FLOW_VIDEO') { try { await chrome.tabs.sendMessage(job.tabId, { action: 'CLEAR_FLOW_CACHE' }); } catch (e) {} }
    }
    return;
  }

  if (msg.action === 'CANCEL_JOB') {
    const job = jobsById.get(payload.jobId);
    if (!job) return;
    job.cancelled = true;
    jobsById.delete(job.jobId);
    if (job.tabId) {
      try { await chrome.tabs.sendMessage(job.tabId, { action: 'ABORT_JOB', jobId: job.jobId }); } catch (e) {}
      await closeJobTab(job.tabId);
    }
    return;
  }

  const cmd = COMMANDS[msg.action];
  if (!cmd) return;
  const jobId = payload.jobId;
  // Lệnh gửi lại của job đang chạy / đang mở tab: không mở thêm tab chạy trùng (tốn thêm 1 lượt tạo)
  if (jobId && (jobsById.has(jobId) || startingJobs.has(jobId))) return;
  if (jobId) {
    startingJobs.add(jobId);
    setTimeout(() => startingJobs.delete(jobId), 120000);
  }
  const job = { jobId, feature: payload.feature, productId: payload.productId, kind: cmd.kind, type: cmd.type };
  let tabId = null;
  try {
    tabId = await openJobTab(cmd.url(payload), job);
    await waitForTabComplete(tabId);
    await sleep(cmd.wait);
    if (!jobsById.has(jobId)) return; // đã bị huỷ trong lúc mở trang
    // Giữ trang chạy khi cửa sổ bị che (thế giới MAIN của trang)
    try { await chrome.scripting.executeScript({ target: { tabId }, world: 'MAIN', files: ['keep_active_main.js'] }); } catch (e) {}
    await sendMessageWithRetry(tabId, { action: cmd.exec, payload }, 15);
  } catch (err) {
    if (tabId) await closeJobTab(tabId);
    jobsById.delete(jobId);
    sendToServer({ type: cmd.fail, jobId, feature: payload.feature, error: `Không khởi chạy được job trên Chrome: ${err.message}` });
  }
}

// ---------------------------------------------------------------------------------------------------------------------
// Tiện ích
// ---------------------------------------------------------------------------------------------------------------------
// Clip video Flow của Video Sale → server (raw_clips/clip_0N.mp4). Server từ chối video đã lưu cho cảnh khác.
// Tải video của Flow: thử kèm cookie rồi không kèm, mỗi cách vài lần (lỗi mạng "Failed to fetch" thường chỉ thoáng qua)
async function downloadFlowVideo(url) {
  if (/^blob:/i.test(url)) throw new Error('Đường dẫn video là blob: của trang (service worker không đọc được).');
  let lastErr = null;
  for (let attempt = 1; attempt <= 3; attempt++) {
    for (const credentials of ['include', 'omit']) {
      try {
        const resp = await fetch(url, { credentials });
        if (!resp.ok) { lastErr = new Error(`HTTP ${resp.status}`); continue; }
        const blob = await resp.blob();
        if (blob.size > 10000) return blob;
        lastErr = new Error(`video rỗng (${blob.size} byte)`);
      } catch (e) { lastErr = e; }
    }
    await sleep(1500 * attempt);
  }
  throw new Error(`Tải video từ Flow thất bại: ${lastErr ? lastErr.message : 'không rõ lỗi'}`);
}

async function uploadClipToServer(slug, index, blobUrlOrBase64, videoKey) {
  let blob = null;
  if (/^(blob:|https?:)/i.test(blobUrlOrBase64)) {
    // Service worker có quyền host với flow-content.google; trang thì bị CORS chặn
    blob = await downloadFlowVideo(blobUrlOrBase64);
  } else {
    const bin = atob(blobUrlOrBase64);
    const bytes = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
    blob = new Blob([bytes], { type: 'video/mp4' });
  }
  const form = new FormData();
  form.append('slug', slug);
  form.append('index', String(index));
  if (videoKey) form.append('videoKey', videoKey);
  form.append('clip', blob, `clip_0${index}.mp4`);
  let resp = null, lastErr = null;
  for (let attempt = 1; attempt <= 3 && !resp; attempt++) {
    try { resp = await fetch(`http://localhost:${serverPort}/api/sale/upload-clip`, { method: 'POST', body: form }); } catch (e) {
      lastErr = e;
      await sleep(1500 * attempt);
    }
  }
  if (!resp) throw new Error(`Gửi clip về tool thất bại (tool có đang chạy?): ${lastErr ? lastErr.message : ''}`);
  if (!resp.ok) {
    let reason = '';
    try { reason = (await resp.json()).error || ''; } catch (e) {}
    throw new Error(`Server từ chối lưu clip (HTTP ${resp.status})${reason ? `: ${reason}` : ''}`);
  }
  return await resp.json();
}

async function uploadImageToServer(slug, kind, base64) {
  const bin = atob(base64);
  const bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
  const form = new FormData();
  form.append('slug', slug);
  form.append('kind', kind || 'base_image');
  form.append('image', new Blob([bytes], { type: 'image/png' }), `${kind || 'base_image'}.png`);
  const resp = await fetch(`http://localhost:${serverPort}/api/sale/upload-image`, { method: 'POST', body: form });
  if (!resp.ok) throw new Error(`Server từ chối lưu ảnh (HTTP ${resp.status})`);
  return await resp.json();
}

async function blobToBase64(blob) {
  const bytes = new Uint8Array(await blob.arrayBuffer());
  let binary = '';
  for (let i = 0; i < bytes.length; i += 0x8000) binary += String.fromCharCode.apply(null, bytes.subarray(i, i + 0x8000));
  return btoa(binary);
}

async function fetchImageAsBase64(url) {
  const resp = await fetch(url);
  return blobToBase64(await resp.blob());
}

function waitForTabComplete(tabId, timeoutMs = 60000) {
  return new Promise(resolve => {
    const done = () => { clearTimeout(timer); chrome.tabs.onUpdated.removeListener(listener); resolve(); };
    const listener = (id, info) => { if (id === tabId && info.status === 'complete') done(); };
    const timer = setTimeout(done, timeoutMs);
    chrome.tabs.onUpdated.addListener(listener);
    chrome.tabs.get(tabId).then(tab => { if (tab.status === 'complete') done(); }).catch(() => {});
  });
}

async function sendMessageWithRetry(tabId, message, maxRetries = 15) {
  for (let i = 0; i < maxRetries; i++) {
    try {
      return await new Promise((resolve, reject) => {
        chrome.tabs.sendMessage(tabId, message, response => {
          if (chrome.runtime.lastError) reject(new Error(chrome.runtime.lastError.message));
          else resolve(response);
        });
      });
    } catch (err) {
      if (i === maxRetries - 1) throw err;
      await sleep(1500);
    }
  }
}

function sleep(ms) { return new Promise(r => setTimeout(r, ms)); }

// Dọn cookie cache của labs.google, giữ cookie đăng nhập
async function clearFlowCookies() {
  if (!chrome.cookies) return;
  const cookies = await chrome.cookies.getAll({ domain: 'labs.google' });
  for (const c of cookies) {
    if (/auth|account|login|user|session|token|sid|hsid|ssid|apisid|sapisid|__secure/i.test(c.name)) continue;
    const domain = c.domain.startsWith('.') ? c.domain.slice(1) : c.domain;
    try { await chrome.cookies.remove({ url: `${c.secure ? 'https:' : 'http:'}//${domain}${c.path}`, name: c.name, storeId: c.storeId }); } catch (e) {}
  }
}
