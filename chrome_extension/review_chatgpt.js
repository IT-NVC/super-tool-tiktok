// Tính năng Video Review: ChatGPT kịch bản (gộp từ tool-ai-review/chrome_extension/content_chatgpt.js) — bọc trong IIFE để không trùng tên biến với script của tính năng còn lại
(() => {
// ChatGPT Plus Automation Content Script
// Scenes per video (HOOK -> NEO GIÁ -> CTA); keep in sync with SCENE_COUNT in services/sceneTiming.js
const SCENE_COUNT = 3;
chrome.runtime.onMessage.addListener((request, sender, sendResponse) => {
  if (request.action === 'RUN_CHATGPT_JOB') {
    // Respond immediately to prevent port timeout
    sendResponse({ success: true, started: true });
    watchVisibility();

    handleChatGPTExecution(request.payload)
      .then(data => {
        jobRunning = false;
        chrome.runtime.sendMessage({
          action: 'CHATGPT_JOB_DONE',
          productId: request.payload.productId,
          data
        });
      })
      .catch(err => {
        jobRunning = false;
        chrome.runtime.sendMessage({
          action: 'CHATGPT_JOB_ERROR',
          productId: request.payload.productId,
          error: err.message
        });
      });
    return true;
  }
});

function reportProgress(text) {
  console.log(`[ChatGPT] ${text}`);
  try {
    chrome.runtime.sendMessage({ action: 'CHATGPT_PROGRESS', text });
  } catch (e) {}
}

// Chrome may pause a hidden page. Warn only while this page runs a job and stays hidden for 5s (a short switch to
// another window is fine, and the tab of a failed job left open for inspection must not warn when the next job's
// window covers it); the background says why the page is hidden.
let visibilityWatched = false;
let jobRunning = false;
function watchVisibility() {
  jobRunning = true;
  if (visibilityWatched) return;
  visibilityWatched = true;
  let timer = null;
  const check = () => {
    clearTimeout(timer);
    if (document.visibilityState !== "hidden") return;
    timer = setTimeout(async () => {
      if (!jobRunning || document.visibilityState !== "hidden") return;
      let why = null;
      try { why = await chrome.runtime.sendMessage({ action: "JOB_HIDDEN_REASON" }); } catch (e) {}
      if (why && why.text) reportProgress(why.text);
    }, 5000);
  };
  document.addEventListener("visibilitychange", check);
  check();
}

async function handleChatGPTExecution(payload) {
  reportProgress(`Bắt đầu xử lý sản phẩm: "${payload.productName}"`);

  // 1. Check login status
  const loginBtn = document.querySelector('button[data-testid="login-button"], a[href*="/login"]');
  if (loginBtn) {
    throw new Error('ChatGPT chưa được đăng nhập trên Chrome này! Vui lòng đăng nhập tài khoản ChatGPT Plus trước.');
  }

  // 2. Click new chat if available
  const newChat = document.querySelector('a[data-testid="sidebar-new-chat-button"], button[aria-label="New chat"], a[href="/"]');
  if (newChat) {
    try {
      newChat.click();
      await sleep(1500);
    } catch (e) {}
  }

  // 3. Attach image files if provided
  const hasFiles = !!(payload.files && payload.files.length > 0);
  if (hasFiles) {
    reportProgress(`Đang tải lên ${payload.files.length} ảnh sản phẩm...`);
    await attachImages(payload.files.map(f => base64ToFile(f.base64, f.name, f.mimeType)));
  }

  // 4 + 5. Fill the prompt and send it (waits for the image uploads to finish: Send is disabled until then)
  reportProgress('Đang gửi prompt theo kịch bản Master Agent v2.3...');
  // Taken BEFORE sending: ChatGPT adds the (empty) reply element right after the send, so a snapshot taken later
  // counted the new reply as an old message and the end of the reply was never seen (waited the whole 10 minutes)
  let before = replySnapshot();
  await sendChatGPTMessage(payload.promptText);
  if (hasFiles) {
    // The sent images render a moment after the message itself
    let shown = false;
    for (let waited = 0; waited < 10000 && !shown; waited += 500) {
      await sleep(500);
      shown = lastUserMessageHasImage();
    }
    if (!shown) {
      reportProgress('⚠️ Không thấy ảnh trong tin nhắn vừa gửi lên ChatGPT: có thể ảnh sản phẩm chưa được đính kèm.');
    }
  }

  // 6. Wait for response completion (text only: Google Flow generates the images later)
  reportProgress(`Đang chờ ChatGPT viết kịch bản ${SCENE_COUNT} phân cảnh...`);
  await waitForChatGPTCompletion(before);

  // 7. Extract the JSON scene plans
  reportProgress('ChatGPT đã hoàn thành! Đang trích xuất kịch bản JSON...');
  let plans = await collectScenePlans();

  // The JSON from ChatGPT is mandatory: ask up to 3 times, never fall back to made-up prompts.
  const MAX_JSON_ATTEMPTS = 3;
  // Only the talking scenes are required; the B-roll blocks (video_04, video_05) are optional (the tool falls back to
  // a still-image B-roll without them)
  const talking = p => p.scenes.filter(s => !isBrollPlan(s)).length;
  for (let attempt = 1; talking(plans) < SCENE_COUNT && attempt <= MAX_JSON_ATTEMPTS; attempt++) {
    reportProgress(`ChatGPT mới trả ${talking(plans)}/${SCENE_COUNT} khối JSON hợp lệ. Chẩn đoán: ${plans.diag}`);
    // Never send the follow-up while ChatGPT is still writing: it would cut the answer off mid-way
    for (let w = 0; w < 300000 && isGenerating(); w += 2000) {
      if (w % 30000 === 0) reportProgress('ChatGPT vẫn đang viết, chờ xong rồi mới yêu cầu lại...');
      await sleep(2000);
    }
    const late = await collectScenePlans();
    if (talking(late) > talking(plans)) plans = late;
    if (talking(plans) >= SCENE_COUNT) break;
    reportProgress(`Yêu cầu xuất lại JSON (lần ${attempt}/${MAX_JSON_ATTEMPTS})...`);
    before = replySnapshot();
    await sendChatGPTMessage(
      'KHÔNG tạo ảnh. KHÔNG dùng canvas. Trong giá trị chuỗi JSON, lời thoại đặt trong nháy đơn \'...\', KHÔNG dùng dấu " bên trong chuỗi. ' +
      'Hãy xuất đúng 3 khối JSON độc lập (video_01 đến video_03), ' +
      'mỗi khối nằm trong MỘT code block riêng, đúng định dạng: ' +
      '{"video_id":"video_01","thoi_luong":"<thời lượng cảnh như yêu cầu ở trên>","khung_hinh":"9:16","phan_canh":"HOOK","loi_thoai":"<lời thoại tiếng Việt>",' +
      '"product_lock":"<mô tả tiếng Anh thật chi tiết sản phẩm trong ảnh: hình dáng, tỉ lệ, màu từng bộ phận, chất liệu, chi tiết, logo; giống hệt nhau ở cả 3 khối>",' +
      '"image_prompt":"<English prompt to generate ONE full-frame vertical 9:16 still image of this scene with the same fictional adult presenter (modest staff uniform) and the product closely matching the product photo, no collage>",' +
      '"flow_prompt_text":"<prompt tiếng Anh chi tiết để biến ảnh đó thành video đúng thời lượng cảnh: camera, ánh sáng, chuyển động, kèm lời thoại tiếng Việt trong nháy đơn>"}. ' +
      'Lời thoại tiếng Việt phải khớp với từng phân cảnh HOOK ƯU ĐÃI, NEO GIÁ, CTA. ' +
      'Sau đó, NẾU yêu cầu ở trên có xin khối B-roll riêng thì xuất thêm 2 khối B-roll video_04 (phan_canh "BROLL_HOOK") và video_05 (phan_canh "BROLL_CONG_DUNG"): chỉ sản phẩm, không người nói, không loi_thoai; nếu yêu cầu ở trên nói B-roll nằm ngay trong cảnh thì KHÔNG xuất 2 khối này.'
    );
    await waitForChatGPTCompletion(before);
    const retry = await collectScenePlans();
    reportProgress(`Sau yêu cầu bổ sung: lấy được ${talking(retry)}/${SCENE_COUNT} khối JSON hợp lệ.`);
    if (talking(retry) > talking(plans)) plans = retry;
  }

  if (talking(plans) < SCENE_COUNT) {
    reportProgress(`Chẩn đoán lần cuối: ${plans.diag}`);
    throw new Error(`ChatGPT không trả đủ ${SCENE_COUNT} khối JSON có image_prompt và flow_prompt_text (chỉ có ${talking(plans)}/${SCENE_COUNT}) sau ${MAX_JSON_ATTEMPTS} lần yêu cầu. Dừng để tránh dùng prompt dự phòng.`);
  }
  const brolls = plans.scenes.filter(isBrollPlan);
  reportProgress(`Kịch bản: ${SCENE_COUNT} cảnh thoại + ${brolls.length} cảnh B-roll.`);

  return {
    // The talking scenes first (HOOK, NEO GIÁ, CTA), then the B-roll scenes
    prompts: [...plans.scenes.filter(s => !isBrollPlan(s)).slice(0, SCENE_COUNT), ...brolls],
    images: [],
    fullScript: plans.fullScript
  };
}

const COMPOSER_INPUT = '#prompt-textarea, textarea, div[contenteditable="true"]';
const SEND_BUTTON = 'button[data-testid="send-button"], button[aria-label*="Send" i]';
// Only the "stop generating" button: a loose aria-label*="Stop" also matched unrelated buttons, so the reply never
// looked finished
const STOP_BUTTON = 'button[data-testid="stop-button"], button[aria-label="Stop streaming" i], ' +
  'button[aria-label*="Stop generating" i], button[aria-label*="Dừng phát" i], button[aria-label*="Dừng tạo" i]';
// Whether ChatGPT is still writing (or thinking): the Stop button or a streaming marker on the reply
const isGenerating = () => !!document.querySelector(
  `${STOP_BUTTON}, [data-is-streaming="true"], .result-streaming`);
// The whole conversation text: any change in it (thinking status, prose between the JSON blocks) means ChatGPT is
// still working, even when the reply elements themselves are not recognised
const pageText = () => (document.querySelector('main') || document.body).innerText;
// Code blocks of the replies (ChatGPT renders them as <pre> or as a CodeMirror editor)
const CODE_BLOCKS = 'pre, .cm-content, [class*="code-block" i], [data-testid*="code-block" i]';

// The full text of ChatGPT's replies in this conversation, read from ChatGPT's own conversation data instead of the
// page: the page may render the JSON blocks in markup the tool does not recognise, or only the visible part of a
// long code block. One text per reply, oldest first; [] when it cannot be read (the page is then the only source).
async function conversationTextFromApi() {
  const m = location.pathname.match(/\/c\/([\w-]+)/);
  if (!m) return [];
  try {
    const session = await fetch('/api/auth/session', { credentials: 'include' }).then(r => (r.ok ? r.json() : null));
    const headers = session && session.accessToken ? { Authorization: `Bearer ${session.accessToken}` } : {};
    const res = await fetch(`/backend-api/conversation/${m[1]}`, { credentials: 'include', headers });
    if (!res.ok) return [];
    const data = await res.json();
    return Object.values(data.mapping || {})
      .map(node => node && node.message)
      .filter(msg => msg && msg.author && msg.author.role === 'assistant' && msg.content)
      .sort((a, b) => (a.create_time || 0) - (b.create_time || 0))
      .map(msg => (msg.content.parts || [msg.content.text || ''])
        .map(p => (typeof p === 'string' ? p : (p && p.text) || ''))
        .join('\n'))
      .filter(text => text.trim());
  } catch (e) {
    return [];
  }
}

function base64ToFile(base64, name, mimeType) {
  const bin = atob(base64);
  const bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
  return new File([bytes], name, { type: mimeType || 'image/png' });
}

// The composer box around the message input (holds the attachment previews and the Send button)
function composerRoot() {
  const inputEl = document.querySelector(COMPOSER_INPUT);
  if (!inputEl) return document.body;
  const form = inputEl.closest('form');
  if (form) return form;
  let el = inputEl;
  for (let i = 0; i < 8 && el.parentElement; i++) {
    el = el.parentElement;
    if (el.querySelector(SEND_BUTTON) || el.querySelector('input[type="file"]')) break;
  }
  return el;
}

// Attachment previews in the composer: thumbnails (img or background-image) or their "Remove file" buttons
function countAttachments() {
  const root = composerRoot();
  const removeBtns = root.querySelectorAll('button[aria-label*="Remove" i], button[aria-label*="Xóa" i], button[aria-label*="Gỡ" i]').length;
  const thumbs = Array.from(root.querySelectorAll('img, [style*="background-image"]'))
    .filter(el => el.getBoundingClientRect().width >= 24).length;
  // ChatGPT sometimes renders the previews outside the composer's form: local previews use blob:/data: URLs
  const localPreviews = Array.from(document.querySelectorAll('img[src^="blob:"], img[src^="data:image"]'))
    .filter(el => !el.closest('[data-message-author-role], article')).length;
  return Math.max(removeBtns, thumbs, localPreviews);
}

// The file inputs that accept images (not the camera one), the general multi-file one first
function imageFileInputs() {
  const inputs = Array.from(document.querySelectorAll('input[type="file"]')).filter(i => {
    const accept = (i.getAttribute('accept') || '').toLowerCase();
    return !i.hasAttribute('capture') && (!accept || /image|\*\/\*|png|jpe?g|webp/.test(accept));
  });
  const rank = i => (i.multiple ? 0 : 2) + (i.getAttribute('accept') ? 1 : 0);
  return inputs.sort((a, b) => rank(a) - rank(b));
}

async function waitForComposer() {
  for (let waited = 0; waited < 30000; waited += 500) {
    const inputEl = document.querySelector(COMPOSER_INPUT);
    if (inputEl) return inputEl;
    await sleep(500);
  }
  throw new Error('Không tìm thấy ô nhập tin nhắn ChatGPT');
}

// Attach the product/reviewer photos, checking that their previews really show up in the composer. ChatGPT's page
// changes often, so three ways are tried in turn: the upload input, a paste into the message box, a drag-and-drop.
async function attachImages(files) {
  const inputEl = await waitForComposer();
  const before = countAttachments();
  const dataTransfer = () => {
    const dt = new DataTransfer();
    files.forEach(f => dt.items.add(f));
    return dt;
  };
  const appeared = async (ms) => {
    for (let waited = 0; waited < ms; waited += 500) {
      if (countAttachments() > before) return true;
      await sleep(500);
    }
    return false;
  };

  // The upload inputs are rendered a moment after the composer (after "New chat" the page re-renders): wait for them,
  // otherwise this way was skipped and only paste/drop (which ChatGPT ignores for synthetic events) were tried
  for (let waited = 0; waited < 10000 && !imageFileInputs().length; waited += 500) await sleep(500);

  // Each upload input in turn (ChatGPT has several; only one of them is wired to the composer)
  const viaInput = (index) => () => {
    const fileInput = imageFileInputs()[index];
    if (!fileInput) return false;
    fileInput.files = dataTransfer().files;
    fileInput.dispatchEvent(new Event('input', { bubbles: true }));
    fileInput.dispatchEvent(new Event('change', { bubbles: true }));
    return true;
  };
  const inputCount = Math.max(1, imageFileInputs().length);
  const strategies = [
    ...Array.from({ length: inputCount }, (_, i) => [`ô upload #${i + 1}`, viaInput(i)]),
    ['dán vào ô tin nhắn', () => {
      inputEl.focus();
      inputEl.dispatchEvent(new ClipboardEvent('paste', { clipboardData: dataTransfer(), bubbles: true, cancelable: true }));
      return true;
    }],
    ['kéo thả vào ô tin nhắn', () => {
      const dt = dataTransfer();
      for (const type of ['dragenter', 'dragover', 'drop']) {
        inputEl.dispatchEvent(new DragEvent(type, { dataTransfer: dt, bubbles: true, cancelable: true }));
      }
      return true;
    }]
  ];

  for (const [name, run] of strategies) {
    let tried = false;
    try { tried = run(); } catch (e) { reportProgress(`⚠️ Đính kèm ảnh qua ${name} lỗi: ${e.message}`); }
    if (!tried) continue;
    if (await appeared(8000)) {
      reportProgress(`Đã đính kèm ${files.length} ảnh vào ChatGPT (qua ${name}).`);
      return true;
    }
    reportProgress(`⚠️ Chưa thấy ảnh hiện trong ô chat sau khi đính kèm qua ${name}, thử cách khác...`);
  }
  const fileInputs = Array.from(document.querySelectorAll('input[type="file"]'))
    .map(i => `${i.id || '(no id)'}[accept=${i.getAttribute('accept') || '*'}]`).join(' | ') || 'không có';
  reportProgress(`⚠️ Không xác nhận được ảnh đã đính kèm vào ChatGPT (ô upload trên trang: ${fileInputs}). Vẫn gửi prompt.`);
  return false;
}

// The chat messages of one role. ChatGPT renames its markup often: try the known attributes in turn.
function messagesOf(role) {
  const selectors = role === 'assistant'
    ? ['[data-message-author-role="assistant"]', '[data-turn="assistant"]', 'article[data-testid^="conversation-turn"] .markdown',
       '.markdown', '[class*="markdown"]', '.prose']
    : ['[data-message-author-role="user"]', '[data-turn="user"]', '[data-testid*="user-message" i]', '[class*="user-message"]'];
  for (const sel of selectors) {
    const found = Array.from(document.querySelectorAll(sel));
    if (found.length) return found;
  }
  // Last resort for the replies: every conversation turn that is not a user message
  if (role === 'assistant') {
    const turns = Array.from(document.querySelectorAll('article, [data-testid^="conversation-turn"]'))
      .filter(t => t.getAttribute('data-turn') !== 'user' &&
        !t.querySelector('[data-message-author-role="user"], [data-turn="user"], [data-testid*="user-message" i]'));
    return turns.filter(t => !turns.some(o => o !== t && o.contains(t)));
  }
  return [];
}
const assistantMessages = () => messagesOf('assistant');
const userMessageCount = () => messagesOf('user').length;

// Whether the last message sent to ChatGPT shows an attached image
function lastUserMessageHasImage() {
  const messages = messagesOf('user');
  const last = messages[messages.length - 1];
  if (!last) return false;
  const turn = last.closest('article, [data-testid*="conversation-turn"]') || last.parentElement || last;
  return !!turn.querySelector('img, [style*="background-image"]');
}

// Type a message and send it. Send stays disabled while attachments upload: clicking it then does nothing and the
// prompt would stay in the box (and be overwritten by the next message), so wait for it and check it really went.
async function sendChatGPTMessage(text) {
  const inputEl = await waitForComposer();
  inputEl.focus();
  if (inputEl.tagName.toLowerCase() === 'textarea') {
    inputEl.value = text;
  } else {
    inputEl.innerText = text;
  }
  inputEl.dispatchEvent(new Event('input', { bubbles: true }));
  await sleep(1000);

  const sentBefore = userMessageCount();
  const composerText = () => {
    const el = document.querySelector(COMPOSER_INPUT);
    return el ? (el.value !== undefined && el.tagName.toLowerCase() === 'textarea' ? el.value : el.innerText).trim() : '';
  };
  // Sent = a new user message, the Stop button, or the message box emptied after the click
  const isSent = () => userMessageCount() > sentBefore || !!document.querySelector(STOP_BUTTON) || composerText() === '';

  for (let attempt = 1; attempt <= 4; attempt++) {
    let sendBtn = document.querySelector(SEND_BUTTON);
    for (let waited = 0; waited < 90000 && sendBtn && sendBtn.disabled; waited += 1000) {
      if (waited % 15000 === 0) reportProgress('Đang chờ ảnh upload xong để gửi (nút Send còn khoá)...');
      await sleep(1000);
      sendBtn = document.querySelector(SEND_BUTTON);
    }
    if (sendBtn && !sendBtn.disabled) {
      sendBtn.click();
    } else {
      (document.querySelector(COMPOSER_INPUT) || inputEl)
        .dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', code: 'Enter', keyCode: 13, which: 13, bubbles: true, cancelable: true }));
    }
    for (let waited = 0; waited < 10000; waited += 500) {
      await sleep(500);
      if (isSent()) return;
    }
    reportProgress(`⚠️ Tin nhắn chưa được gửi lên ChatGPT, thử lại (${attempt}/4)...`);
  }
  throw new Error('Đã nhập prompt nhưng không gửi được lên ChatGPT (nút Send bị khoá hoặc ảnh upload chưa xong).');
}

// Next non-whitespace character at or after position i ('' at the end)
function nextSolid(text, i) {
  while (i < text.length && /\s/.test(text[i])) i++;
  return i < text.length ? text[i] : '';
}

// Whether the '"' at position i closes a JSON string. ChatGPT often puts the Vietnamese dialogue in raw quotes inside
// a string ("says "Nguyên cả..." to camera"), so a quote closes the string only when JSON structure follows it.
function closesString(text, i) {
  const n = nextSolid(text, i + 1);
  if (n === '' || n === '}' || n === ']' || n === ':') return true;
  if (n === ',') {
    let j = i + 1;
    while (text[j] !== ',') j++;
    const after = nextSolid(text, j + 1);
    return after === '"' || after === '}' || after === ']' || after === '{' || after === '';
  }
  return false;
}

// Scan the {...} object starting at `start`, repairing the usual ChatGPT JSON mistakes on the way: raw quotes and
// raw line breaks inside strings, trailing commas. Returns { end, json } or null when the braces never close.
function scanJsonObject(text, start) {
  let out = '', depth = 0, inStr = false, esc = false;
  for (let i = start; i < text.length; i++) {
    const ch = text[i];
    if (inStr) {
      if (esc) { esc = false; out += ch; }
      else if (ch === '\\') { esc = true; out += ch; }
      else if (ch === '"') {
        if (closesString(text, i)) { inStr = false; out += ch; }
        else out += '\\"';
      }
      else if (ch === '\n') out += '\\n';
      else if (ch === '\r') {}
      else if (ch === '\t') out += '\\t';
      else out += ch;
      continue;
    }
    if (ch === '"') { inStr = true; out += ch; continue; }
    if (ch === '{' || ch === '[') depth++;
    if (ch === '}' || ch === ']') {
      out = out.replace(/,\s*$/, '');
      depth--;
      out += ch;
      if (depth === 0) return { end: i, json: out };
      continue;
    }
    out += ch;
  }
  return null;
}

let lastParseError = '';

// Every object (also nested ones, e.g. {"videos":[{...},{...}]}) found in a text
function extractJsonObjects(text) {
  // Curly quotes used as JSON delimiters (“video_id”: “...”)
  if (!/"video_id"/.test(text) && /[“”]video_id[“”]/.test(text)) {
    text = text.replace(/[“”](?=\s*[:,}\]])/g, '"').replace(/([{\[,:]\s*)[“”]/g, '$1"');
  }
  const objects = [];
  const collect = (v) => {
    if (Array.isArray(v)) v.forEach(collect);
    else if (v && typeof v === 'object') {
      objects.push(v);
      Object.values(v).forEach(collect);
    }
  };
  for (let i = 0; i < text.length; i++) {
    if (text[i] !== '{') continue;
    const scanned = scanJsonObject(text, i);
    if (!scanned) continue;
    let obj = null;
    try { obj = JSON.parse(text.slice(i, scanned.end + 1)); } catch (e) {
      try { obj = JSON.parse(scanned.json); } catch (e2) { lastParseError = e2.message; }
    }
    if (obj) { collect(obj); i = scanned.end; }
  }
  return objects;
}

// The prompt fields, accepting the names ChatGPT sometimes uses instead
const flowPromptOf = o => o.flow_prompt_text || o.flow_prompt || o.video_prompt || o.veo_prompt || '';
const imagePromptOf = o => o.image_prompt || o.image_prompt_text || o.img_prompt || '';
// A template value copied from our own prompt ("<English prompt to ...>"), not a real prompt
const isPlaceholder = v => /^\s*<[^>]*>\s*$/.test(String(v));
// A usable scene block: both prompts present and neither is a template placeholder
const hasPrompts = o => !!flowPromptOf(o) && !!imagePromptOf(o) &&
  !isPlaceholder(flowPromptOf(o)) && !isPlaceholder(imagePromptOf(o));

// A B-roll block (product-only cut-away, no dialogue): phan_canh "BROLL_..." or video_04 and later
function isBrollPlan(plan) {
  return /B-?ROLL/i.test(plan.phan_canh || '') || /^video_0*([4-9]|[1-9]\d+)$/i.test(plan.video_id || '');
}

// Scene plans from ChatGPT's JSON blocks. A block counts only if it has BOTH image_prompt and flow_prompt_text.
// The Vietnamese dialogue (loi_thoai) is always part of the video prompt.
async function collectScenePlans() {
  const apiTexts = await conversationTextFromApi();
  const codeBlocks = Array.from(document.querySelectorAll(`pre code, ${CODE_BLOCKS}`)).map(c => c.innerText);
  const textBlocks = assistantMessages().map(d => d.innerText);
  const pageScript = textBlocks.join('\n\n');
  const fullScript = apiTexts.length ? apiTexts.join('\n\n') : pageScript;

  const byId = new Map();
  let parsed = 0;
  const missing = new Set();
  lastParseError = '';
  // Newest reply first (the first valid block of a video_id wins, so a re-sent block replaces an older one), then
  // what is on the page
  for (const src of [...apiTexts.slice().reverse(), ...codeBlocks, pageScript]) {
    for (const obj of extractJsonObjects(src)) {
      if (!obj.video_id && !obj.loi_thoai && !flowPromptOf(obj) && !imagePromptOf(obj)) continue;
      parsed++;
      if (!hasPrompts(obj)) {
        Object.keys(obj).forEach(k => missing.add(k));
        continue;
      }
      obj.flow_prompt_text = flowPromptOf(obj);
      obj.image_prompt = imagePromptOf(obj);
      const id = obj.video_id || `idx_${byId.size + 1}`;
      if (byId.has(id)) continue;
      let videoPrompt = String(obj.flow_prompt_text);
      if (obj.loi_thoai && !videoPrompt.includes(obj.loi_thoai)) {
        videoPrompt += ` The reviewer says in Vietnamese: "${obj.loi_thoai}"`;
      }
      byId.set(id, {
        video_id: id,
        phan_canh: obj.phan_canh || '',
        dialogue: obj.loi_thoai || '',
        product_lock: obj.product_lock ? String(obj.product_lock) : '',
        image_prompt: String(obj.image_prompt),
        video_prompt: videoPrompt
      });
    }
  }
  const scenes = Array.from(byId.values()).sort((a, b) => a.video_id.localeCompare(b.video_id));
  const diag = `dữ liệu hội thoại: ${apiTexts.length} câu trả lời (${apiTexts.join('').length} ký tự), ` +
    `${codeBlocks.length} code block, ${textBlocks.length} tin nhắn ChatGPT trên trang (${pageScript.length} ký tự), ` +
    `${parsed} khối JSON đọc được` +
    (missing.size ? `, khối thiếu image_prompt/flow_prompt_text (có các trường: ${[...missing].join(', ')})` : '') +
    (lastParseError ? `, lỗi JSON: ${lastParseError}` : '') +
    `. Đoạn cuối câu trả lời: "${fullScript.slice(-300).replace(/\s+/g, ' ')}"`;
  return { scenes, fullScript, diag };
}

// The assistant messages and code blocks on the page now, taken before a message is sent: the reply is what is not in it
function replySnapshot() {
  return new Set([...assistantMessages(), ...document.querySelectorAll(CODE_BLOCKS)]);
}

async function waitForChatGPTCompletion(before = new Set()) {
  let waited = 0;
  const maxWait = 600000; // 10 mins max (the thinking models write the 5-block script slowly)
  const interval = 2000;
  // The Stop/Copy buttons change with every ChatGPT redesign, so the answer is also judged by its content: a new reply
  // whose text has stopped changing, with all the JSON blocks in it
  // The new reply: ALL the assistant messages and code blocks that were not on the page before the send (ChatGPT often
  // splits one answer into several message elements, so the last one alone can miss the first JSON blocks)
  const replyText = () => [...assistantMessages(), ...document.querySelectorAll(CODE_BLOCKS)]
    .filter(el => !before.has(el))
    .map(el => el.innerText)
    .join('\n\n');
  // Distinct scene blocks (the same block is seen both in a message and in its code block)
  const countBlocks = text => {
    const ids = new Map();
    for (const o of extractJsonObjects(text)) {
      if (!hasPrompts(o)) continue;
      ids.set(o.video_id || `${o.phan_canh || ''}|${imagePromptOf(o).slice(0, 80)}`, o);
    }
    const blocks = [...ids.values()];
    return { total: blocks.length, talking: blocks.filter(o => !isBrollPlan(o)).length };
  };
  // Stability is judged on the WHOLE page, not only the recognised reply: while ChatGPT thinks or writes prose between
  // the JSON blocks the code blocks do not change, and judging on them alone ended the wait after 1 of 3 blocks
  let lastPage = '', stableFor = 0;

  while (waited < maxWait) {
    await sleep(interval);
    waited += interval;

    if (waited % 30000 === 0) {
      reportProgress(`Đang chờ ChatGPT viết kịch bản... (${Math.round(waited / 1000)}s)`);
    }

    const page = pageText();
    if (page === lastPage) stableFor += interval; else stableFor = 0;
    lastPage = page;
    if (stableFor < 4000) continue;

    const reply = replyText();
    let { total, talking } = reply ? countBlocks(reply) : { total: 0, talking: 0 };
    const generating = isGenerating();
    // The page shows fewer blocks than ChatGPT wrote when it renders them in unrecognised markup: check the
    // conversation data every 10s once the page is quiet
    if (talking < SCENE_COUNT && !generating && stableFor % 10000 === 0) {
      const fromApi = (await collectScenePlans()).scenes;
      const apiTalking = fromApi.filter(s => !isBrollPlan(s)).length;
      if (apiTalking > talking) { talking = apiTalking; total = fromApi.length; }
    }
    // Done when: all talking blocks and (the B-roll blocks too, or ChatGPT stopped, or no change for 15s);
    // or ChatGPT stopped and nothing changed for 60s; or nothing at all changed on the page for 4 minutes (the Stop
    // button may not be recognised after a ChatGPT redesign)
    if ((talking >= SCENE_COUNT && (total >= SCENE_COUNT + 2 || !generating || stableFor >= 15000)) ||
        (!generating && stableFor >= 60000) || stableFor >= 240000) {
      reportProgress(`ChatGPT đã viết xong (${talking} khối thoại + ${total - talking} khối B-roll).`);
      break;
    }
  }
  if (waited >= maxWait) reportProgress(`⚠️ Hết ${Math.round(maxWait / 60000)} phút chờ ChatGPT, lấy những gì đã có.`);
}

function sleep(ms) {
  return new Promise(r => setTimeout(r, ms));
}

})();
