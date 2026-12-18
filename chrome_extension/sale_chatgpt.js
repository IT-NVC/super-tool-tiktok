// Tính năng Video Sale: ChatGPT content + motion (gộp từ tool-ai-sale/chrome_extension/content_chatgpt.js) — bọc trong IIFE để không trùng tên biến với script của tính năng còn lại
(() => {
// ChatGPT Content & Motion Automation Script for Tool AI Sale
chrome.runtime.onMessage.addListener((request, sender, sendResponse) => {
  if (request.action === 'EXECUTE_CHATGPT_CONTENT') {
    sendResponse({ success: true, started: true });
    handleContentJob(request.payload)
      .then(data => {
        chrome.runtime.sendMessage({
          action: 'CONTENT_JOB_DONE',
          jobId: request.payload.jobId,
          productId: request.payload.productId,
          data
        });
      })
      .catch(err => {
        chrome.runtime.sendMessage({
          action: 'CONTENT_JOB_ERROR',
          jobId: request.payload.jobId,
          productId: request.payload.productId,
          error: err.message
        });
      });
    return true;
  }

  if (request.action === 'EXECUTE_CHATGPT_MOTION') {
    sendResponse({ success: true, started: true });
    handleMotionJob(request.payload)
      .then(data => {
        chrome.runtime.sendMessage({
          action: 'MOTION_JOB_DONE',
          jobId: request.payload.jobId,
          productId: request.payload.productId,
          data
        });
      })
      .catch(err => {
        chrome.runtime.sendMessage({
          action: 'MOTION_JOB_ERROR',
          jobId: request.payload.jobId,
          productId: request.payload.productId,
          error: err.message
        });
      });
    return true;
  }

  if (request.action === 'ABORT_JOB') {
    window.__TOOL_AI_SALE_ABORTED = true;
    sendResponse({ aborted: true });
    return true;
  }
});

function reportProgress(text) {
  console.log(`[ChatGPT] ${text}`);
  try {
    chrome.runtime.sendMessage({ action: 'JOB_PROGRESS', text: `[ChatGPT] ${text}` });
  } catch (e) {}
}

function checkLogin() {
  const loginBtn = document.querySelector('button[data-testid="login-button"], a[href*="/login"]');
  if (loginBtn) {
    throw new Error('ChatGPT chưa được đăng nhập trên Chrome này! Vui lòng đăng nhập tài khoản ChatGPT trước.');
  }
}

async function waitForComposerReady(timeoutMs = 30000) {
  const start = Date.now();
  while ((Date.now() - start) < timeoutMs) {
    if (window.__TOOL_AI_SALE_ABORTED) throw new Error('Tiến trình đã bị hủy');
    checkLogin();
    const inputEl = document.querySelector('#prompt-textarea, textarea, div[contenteditable="true"]');
    if (inputEl) return inputEl;
    await sleep(800);
  }
  throw new Error('Không tìm thấy ô nhập tin nhắn ChatGPT sau khi trang tải xong.');
}

async function dismissChatGPTDialogs() {
  const dismissBtns = Array.from(document.querySelectorAll('button, a')).filter(b => {
    const text = (b.innerText || b.getAttribute('aria-label') || '').trim().toLowerCase();
    return /stay logged out|stay in browser|got it|đã hiểu|tiếp tục|continue|không phải bây giờ|not now|dismiss|đóng/i.test(text);
  });
  for (const btn of dismissBtns) {
    try {
      const rect = btn.getBoundingClientRect();
      if (rect.width > 0 && rect.height > 0) {
        btn.click();
        await sleep(400);
      }
    } catch (e) {}
  }
}

// ---------------------------------------------------------------------------
// Step 1: Content Job Handler (MUST UPLOAD CONTENT IMAGE + PROMPT)
// ---------------------------------------------------------------------------
async function handleContentJob(payload) {
  reportProgress(`Bắt đầu viết content cho: "${payload.productName}"`);
  checkLogin();

  const isExistingConv = window.location.pathname.includes('/c/');

  // If NOT an existing conversation and not custom GPT, click new chat
  if (!isExistingConv && !window.location.pathname.includes('/g/')) {
    const newChatBtn = document.querySelector('a[data-testid="sidebar-new-chat-button"], button[aria-label="New chat"], a[href="/"]');
    if (newChatBtn) {
      try {
        newChatBtn.click();
        await sleep(1500);
      } catch (e) {}
    }
  }

  await dismissChatGPTDialogs();
  const inputEl = await waitForComposerReady();

  // MUST HAVE content image
  if (!payload.image || !payload.image.base64) {
    throw new Error(`Không có dữ liệu ảnh giá cho sản phẩm "${payload.productName}"! Vui lòng kiểm tra thư mục content.`);
  }

  const promptText = payload.promptText || 'Viết cho tôi sản phẩm này, lưu ý là không phải tạo hình ảnh.';

  // Wait for older messages to finish loading, then remember how often our prompt already appears
  reportProgress('Đang chờ lịch sử chat tải xong...');
  await markSent(promptText);
  const initialAssistantCount = getAssistantTurnElements().length;

  // 1. Fill prompt text into composer first
  reportProgress('Đang điền prompt viết content bán hàng...');
  await setComposerText(promptText);
  await sleep(600);

  // 2. Attach content image and verify attachment thumbnail
  reportProgress(`Đang tải lên ảnh chứa giá (${payload.image.name})...`);
  await attachImageAndVerify(payload.image);
  await sleep(800);

  // 3. Ensure prompt text is still present in composer (in case pasting affected text)
  const currentText = (inputEl.innerText || inputEl.value || '').trim();
  if (currentText.length === 0) {
    reportProgress('Điền lại prompt text sau khi đính kèm ảnh...');
    await setComposerText(promptText);
    await sleep(600);
  }

  // 4. Send message (wait for upload to settle and send button to enable)
  reportProgress('Đang gửi cả prompt và ảnh giá sang ChatGPT...');
  await clickSendButton(inputEl);

  // 5. Wait for response completion
  reportProgress('Đang chờ ChatGPT phản hồi content...');
  await waitForChatGPTCompletion(initialAssistantCount, 'content');

  // 6. Extract response from new assistant message(s)
  let rawText = getLatestAssistantText(initialAssistantCount);
  let parsed = parseJson123(rawText);

  // If not valid 3 parts, retry asking in the same chat up to 3 times
  const MAX_RETRY = 3;
  for (let attempt = 1; !parsed.success && attempt <= MAX_RETRY; attempt++) {
    reportProgress(`Chưa đủ 3 đoạn Json1, Json2, Json3 (${parsed.error}). Yêu cầu ChatGPT trả lại đúng định dạng (lần ${attempt}/${MAX_RETRY})...`);
    const retryAssistantCount = getAssistantTurnElements().length;
    const retryPrompt =
      'Hãy trả lời lại đúng định dạng 3 đoạn không rỗng, bắt đầu bằng Json1:, Json2:, Json3: như sau:\n' +
      'Json1: <lời thoại hook + giới thiệu sản phẩm>\n' +
      'Json2: <lời thoại về giá/ưu đãi>\n' +
      'Json3: <lời thoại CTA>\n' +
      'Lưu ý: Không tạo hình ảnh, chỉ xuất đúng 3 đoạn text.';
    await markSent(retryPrompt);

    await setComposerText(retryPrompt);

    await clickSendButton(inputEl);
    await waitForChatGPTCompletion(retryAssistantCount, 'content');
    const retryText = getLatestAssistantText(retryAssistantCount);
    parsed = parseJson123(retryText);
    if (parsed.success) {
      rawText = retryText;
      break;
    }
  }

  if (!parsed.success) {
    throw new Error(`ChatGPT không trả lời đúng 3 đoạn Json1, Json2, Json3 sau ${MAX_RETRY} lần yêu cầu: ${parsed.error}`);
  }

  reportProgress('✓ Đã nhận đủ 3 đoạn content (Json1, Json2, Json3)!');

  return {
    rawText,
    parsedContent: parsed.parts,
    formatted: parsed.formatted
  };
}

// ---------------------------------------------------------------------------
// Step 2: Motion Job Handler
// ---------------------------------------------------------------------------
async function handleMotionJob(payload) {
  reportProgress(`Bắt đầu tạo prompt chuyển động cho: "${payload.productName}"`);
  checkLogin();
  await dismissChatGPTDialogs();
  const inputEl = await waitForComposerReady();

  // Wait for older messages to finish loading, then remember how often our prompt already appears
  reportProgress('Đang chờ lịch sử chat tải xong...');
  await markSent(payload.promptText);
  const initialAssistantCount = getAssistantTurnElements().length;

  // Type the prompt, attach the image made by Google Flow (base_image), then send both together
  await setComposerText(payload.promptText);
  await sleep(600);
  if (payload.image && payload.image.base64) {
    reportProgress(`Đang tải lên ảnh Flow (${payload.image.name}) kèm content...`);
    await attachImageAndVerify(payload.image);
    await sleep(800);
    const currentText = (inputEl.innerText || inputEl.value || '').trim();
    if (currentText.length === 0) {
      reportProgress('Điền lại prompt content sau khi đính kèm ảnh...');
      await setComposerText(payload.promptText);
      await sleep(600);
    }
    reportProgress('Đang gửi ảnh Flow + 3 đoạn content sang chat motion...');
  } else {
    reportProgress('Đang gửi 3 đoạn content sang chat motion...');
  }
  await clickSendButton(inputEl);

  // Wait for completion
  reportProgress('Đang chờ ChatGPT tạo prompt chuyển động JSON...');
  await waitForChatGPTCompletion(initialAssistantCount, 'motion');

  // Extract new assistant text
  let rawText = getLatestAssistantText(initialAssistantCount);
  let objects = extractJsonObjects(rawText);

  // If not enough 3 objects, retry asking up to 3 times
  const MAX_RETRY = 3;
  for (let attempt = 1; objects.length < 3 && attempt <= MAX_RETRY; attempt++) {
    reportProgress(`Mới tìm thấy ${objects.length}/3 object JSON chuyển động. Yêu cầu ChatGPT xuất lại (lần ${attempt}/${MAX_RETRY})...`);
    const retryAssistantCount = getAssistantTurnElements().length;
    const retryPrompt =
      'Hãy xuất lại đúng 3 code block JSON chuyển động tương ứng với 3 cảnh (cảnh 1, cảnh 2, cảnh 3), ' +
      'mỗi code block là một JSON chứa ít nhất một trong các trường "thời_lượng" hoặc "mục_đích".';
    await markSent(retryPrompt);

    await setComposerText(retryPrompt);

    await clickSendButton(inputEl);
    await waitForChatGPTCompletion(retryAssistantCount, 'motion');
    const retryText = getLatestAssistantText(retryAssistantCount);
    const retryObjs = extractJsonObjects(retryText);
    if (retryObjs.length >= 3) {
      rawText = retryText;
      objects = retryObjs;
      break;
    }
  }

  if (objects.length < 3) {
    throw new Error(`ChatGPT không trả đủ 3 object JSON chuyển động (chỉ có ${objects.length}/3) sau ${MAX_RETRY} lần yêu cầu.`);
  }

  reportProgress('✓ Đã nhận đủ 3 object JSON prompt chuyển động!');

  return {
    rawText,
    motionObjects: objects.slice(0, 3)
  };
}

// ---------------------------------------------------------------------------
// DOM Operations: Safe Text Typing & Sending
// ---------------------------------------------------------------------------
async function setComposerText(text) {
  const inputEl = document.querySelector('#prompt-textarea, textarea, div[contenteditable="true"]');
  if (!inputEl) throw new Error('Không tìm thấy ô nhập tin nhắn ChatGPT');
  inputEl.focus();

  if (inputEl.tagName.toLowerCase() === 'textarea') {
    inputEl.value = text;
    inputEl.dispatchEvent(new Event('input', { bubbles: true }));
    inputEl.dispatchEvent(new Event('change', { bubbles: true }));
    return;
  }

  // ProseMirror / contenteditable: go through the editor's own input pipeline so its state updates
  document.execCommand('selectAll', false, null);
  const inserted = document.execCommand('insertText', false, text);

  if (!inserted || !(inputEl.innerText || '').trim()) {
    // Fallback: write into the <p> node directly (does not wipe the attachment chip)
    let p = inputEl.querySelector('p');
    if (!p) {
      p = document.createElement('p');
      inputEl.appendChild(p);
    }
    p.textContent = text;
    inputEl.dispatchEvent(new InputEvent('input', { bubbles: true, inputType: 'insertText', data: text }));
  }
  inputEl.dispatchEvent(new Event('change', { bubbles: true }));
}

async function clickSendButton(inputEl) {
  const sendSelectors = [
    'button[data-testid="send-button"]',
    'button[data-testid="fruitjuice-send-button"]',
    'button[aria-label*="Send" i]',
    'button[aria-label*="Gửi" i]',
    'form button[type="submit"]'
  ];

  const maxWait = 20000;
  const start = Date.now();
  let sendBtn = null;

  while ((Date.now() - start) < maxWait) {
    if (window.__TOOL_AI_SALE_ABORTED) throw new Error('Tiến trình đã bị hủy');

    for (const sel of sendSelectors) {
      const btn = document.querySelector(sel);
      if (btn && !btn.disabled && btn.getAttribute('aria-disabled') !== 'true') {
        sendBtn = btn;
        break;
      }
    }

    if (sendBtn) {
      sendBtn.click();
      await sleep(1500);
      return;
    }

    await sleep(600);
  }

  // Fallback: try click or dispatch Enter key
  const anySendBtn = document.querySelector('button[data-testid="send-button"], button[aria-label*="Send" i], button[aria-label*="Gửi" i]');
  if (anySendBtn) {
    anySendBtn.click();
    await sleep(1200);
  } else if (inputEl) {
    inputEl.focus();
    inputEl.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', code: 'Enter', keyCode: 13, bubbles: true }));
    await sleep(1200);
  }
}

// ---------------------------------------------------------------------------
// File Attachment: Multi-Strategy Upload & Verification
// ---------------------------------------------------------------------------
function createFileFromBase64(imgObj) {
  const byteCharacters = atob(imgObj.base64);
  const byteNumbers = new Array(byteCharacters.length);
  for (let i = 0; i < byteCharacters.length; i++) {
    byteNumbers[i] = byteCharacters.charCodeAt(i);
  }
  const byteArray = new Uint8Array(byteNumbers);
  const mimeType = imgObj.mimeType || 'image/png';
  const fileName = imgObj.name || 'price_image.png';
  const blob = new Blob([byteArray], { type: mimeType });
  return new File([blob], fileName, { type: mimeType, lastModified: Date.now() });
}

function setFilesOnInput(inputEl, file) {
  const dt = new DataTransfer();
  dt.items.add(file);
  try {
    const desc = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'files');
    if (desc && desc.set) {
      desc.set.call(inputEl, dt.files);
    } else {
      inputEl.files = dt.files;
    }
  } catch (e) {
    try {
      inputEl.files = dt.files;
    } catch (_) {}
  }
  inputEl.dispatchEvent(new Event('input', { bubbles: true }));
  inputEl.dispatchEvent(new Event('change', { bubbles: true }));
}

function dispatchPasteEvent(target, file) {
  const dt = new DataTransfer();
  dt.items.add(file);
  const pasteEvent = new ClipboardEvent('paste', {
    bubbles: true,
    cancelable: true,
    composed: true,
    clipboardData: dt
  });
  target.dispatchEvent(pasteEvent);
}

function dispatchDropEvent(target, file) {
  const dt = new DataTransfer();
  dt.items.add(file);
  const enter = new DragEvent('dragenter', { bubbles: true, cancelable: true, dataTransfer: dt });
  const over = new DragEvent('dragover', { bubbles: true, cancelable: true, dataTransfer: dt });
  const drop = new DragEvent('drop', { bubbles: true, cancelable: true, dataTransfer: dt });
  target.dispatchEvent(enter);
  target.dispatchEvent(over);
  target.dispatchEvent(drop);
}

function findAttachButton() {
  const form = document.querySelector('form');
  if (!form) return null;

  // 1. Direct attach button selectors
  const directBtn = form.querySelector(
    'button[data-testid="attach-button"], button[data-testid*="attach"], button[aria-label*="Attach" i], button[aria-label*="Đính kèm" i], button[aria-label*="Tải tệp" i], button[aria-label*="Thêm tệp" i], button[aria-label*="Upload" i], button[aria-label*="Add files" i]'
  );
  if (directBtn) return directBtn;

  // 2. Button with aria-haspopup="menu" inside form (excluding model dropdown)
  const menuButtons = Array.from(form.querySelectorAll('button[aria-haspopup="menu"]')).filter(b => {
    const label = (b.getAttribute('aria-label') || b.innerText || '').toLowerCase();
    return !label.includes('model') && !label.includes('gpt-4') && !label.includes('gpt-3');
  });
  if (menuButtons.length > 0) return menuButtons[0];

  // 3. Plus/icon button inside form (excluding send or mic)
  const buttons = Array.from(form.querySelectorAll('button')).filter(b => {
    const testid = b.getAttribute('data-testid') || '';
    if (testid.includes('send') || testid.includes('speech') || testid.includes('voice')) return false;
    const svg = b.querySelector('svg');
    return !!svg;
  });
  if (buttons.length > 0) return buttons[0];

  return null;
}

async function clickAttachMenuAndUpload(file) {
  const attachBtn = findAttachButton();
  if (!attachBtn) return;

  try {
    attachBtn.click();
    await sleep(800);

    // Look for "Upload from computer" or similar menu item
    const menuItems = Array.from(document.querySelectorAll(
      '[role="menuitem"], [role="menu"] button, [data-radix-menu-content] [role="menuitem"], div[class*="menu"] [role="menuitem"]'
    ));

    const uploadItem = menuItems.find(el => {
      const text = (el.innerText || el.getAttribute('aria-label') || '').toLowerCase();
      return /upload|tải lên|tải tệp|máy tính|computer|file|tệp/i.test(text);
    });

    if (uploadItem) {
      let input = document.querySelector('input[type="file"]');
      if (input) {
        setFilesOnInput(input, file);
      } else {
        uploadItem.click();
        await sleep(600);
        input = document.querySelector('input[type="file"]');
        if (input) setFilesOnInput(input, file);
      }
    } else {
      const input = document.querySelector('input[type="file"]');
      if (input) setFilesOnInput(input, file);
    }
  } catch (e) {
    console.warn('[ChatGPT] Lỗi mở menu đính kèm:', e.message);
  }
}

function isImageAttachedInComposer() {
  const form = document.querySelector('form');
  if (!form) return false;

  // 1. Any image preview in the form (excluding icons or avatars)
  const imgs = Array.from(form.querySelectorAll('img')).filter(img => {
    const r = img.getBoundingClientRect();
    return r.width >= 24 && r.height >= 24;
  });
  if (imgs.length > 0) return true;

  // 2. Remove/Delete attachment button
  const removeBtn = form.querySelector(
    'button[aria-label*="Remove" i], button[aria-label*="Xóa" i], button[aria-label*="Delete" i], button[aria-label*="Dismiss" i], [data-testid*="remove-attachment"], [data-testid*="delete-attachment"]'
  );
  if (removeBtn) return true;

  // 3. Attachment container or data-testid
  const attachmentEl = form.querySelector(
    '[data-testid*="attachment"], [data-testid*="image-preview"], [data-testid*="file-preview"], div[class*="attachment"]'
  );
  if (attachmentEl) return true;

  // 4. Background image thumbnails
  const bgThumbs = Array.from(form.querySelectorAll('div[style*="background-image"]')).filter(el => {
    const r = el.getBoundingClientRect();
    return r.width >= 24 && r.height >= 24;
  });
  if (bgThumbs.length > 0) return true;

  return false;
}

async function checkAttachmentPresence(waitMs = 2500) {
  const start = Date.now();
  while ((Date.now() - start) < waitMs) {
    if (isImageAttachedInComposer()) return true;
    await sleep(400);
  }
  return isImageAttachedInComposer();
}

async function waitForUploadToComplete(timeoutMs = 25000) {
  const start = Date.now();
  while ((Date.now() - start) < timeoutMs) {
    if (window.__TOOL_AI_SALE_ABORTED) throw new Error('Tiến trình đã bị hủy');

    const form = document.querySelector('form');
    if (!form) break;

    // Check for spinners, progressbars, or loading indicators in form
    const spinner = form.querySelector(
      'svg.animate-spin, [role="progressbar"], [data-testid*="spinner"], [class*="loading"], [class*="spinner"], [class*="uploading"]'
    );

    // Check if send button is explicitly disabled while upload is in progress
    const sendBtn = form.querySelector(
      'button[data-testid="send-button"], button[data-testid="fruitjuice-send-button"], button[aria-label*="Send" i], button[aria-label*="Gửi" i]'
    );
    const isSendDisabled = sendBtn && (sendBtn.disabled || sendBtn.getAttribute('aria-disabled') === 'true');

    if (!spinner && (!sendBtn || !isSendDisabled)) {
      await sleep(1000);
      return true;
    }

    await sleep(600);
  }
  return true;
}

async function attachImageAndVerify(imgObj, maxWaitMs = 25000) {
  const file = createFileFromBase64(imgObj);

  reportProgress(`Đang tải ảnh giá "${file.name}" lên ChatGPT...`);

  // Strategy 1: Find existing input[type="file"]
  let attached = false;
  let fileInputs = Array.from(document.querySelectorAll('form input[type="file"], input[type="file"]'));
  if (fileInputs.length === 0) {
    const attachBtn = findAttachButton();
    if (attachBtn) {
      attachBtn.click();
      await sleep(600);
      fileInputs = Array.from(document.querySelectorAll('form input[type="file"], input[type="file"]'));
    }
  }

  if (fileInputs.length > 0) {
    const input = fileInputs[fileInputs.length - 1];
    setFilesOnInput(input, file);
    attached = await checkAttachmentPresence(2500);
  }

  // Strategy 2: Synthetic Clipboard Paste directly on #prompt-textarea
  if (!attached) {
    reportProgress('Đang thử đính kèm ảnh qua clipboard paste...');
    const composer = document.querySelector('#prompt-textarea') || document.querySelector('form');
    if (composer) {
      composer.focus();
      dispatchPasteEvent(composer, file);
      attached = await checkAttachmentPresence(3000);
    }
  }

  // Strategy 3: Synthetic Drag & Drop on composer form
  if (!attached) {
    reportProgress('Đang thử đính kèm ảnh qua drag & drop...');
    const form = document.querySelector('form') || document.querySelector('#prompt-textarea');
    if (form) {
      dispatchDropEvent(form, file);
      attached = await checkAttachmentPresence(3000);
    }
  }

  // Strategy 4: Attach popover menu item
  if (!attached) {
    reportProgress('Đang thử mở menu đính kèm của ChatGPT...');
    await clickAttachMenuAndUpload(file);
    attached = await checkAttachmentPresence(4000);
  }

  // Polling remaining time if needed
  const start = Date.now();
  while (!attached && (Date.now() - start) < 8000) {
    await sleep(1000);
    attached = isImageAttachedInComposer();
  }

  if (!attached) {
    throw new Error(`Không thể đính kèm ảnh giá "${file.name}" vào ChatGPT! Vui lòng kiểm tra lại giao diện chat.`);
  }

  reportProgress(`✓ Đã đính kèm ảnh "${file.name}". Đang chờ hoàn tất upload...`);
  await waitForUploadToComplete(maxWaitMs);
  reportProgress(`✓ Ảnh giá "${file.name}" đã được tải lên thành công!`);
}

// ---------------------------------------------------------------------------
// Helpers: Assistant Messages Extraction & Completion Detection
// ---------------------------------------------------------------------------

/**
 * Finds all assistant message turn elements cleanly without parent/child duplication.
 */
function getAssistantTurnElements() {
  // Strategy A: by data-message-author-role="assistant"
  const roleNodes = Array.from(document.querySelectorAll('[data-message-author-role="assistant"]'));
  if (roleNodes.length > 0) {
    return roleNodes;
  }

  // Strategy B: by top-level .markdown elements
  const markdowns = Array.from(document.querySelectorAll('.markdown')).filter(el => {
    return !el.parentElement || !el.parentElement.closest('.markdown');
  });
  if (markdowns.length > 0) {
    return markdowns;
  }

  // Strategy C: conversation articles that are not user messages
  const articles = Array.from(document.querySelectorAll('article, [data-testid^="conversation-turn-"]')).filter(art => {
    return !art.querySelector('[data-message-author-role="user"]') &&
           !art.querySelector('.user-message');
  });
  return articles;
}

function getAssistantElements() {
  return getAssistantTurnElements();
}

/**
 * Extracts pure text from an assistant element, preferring .markdown child if present
 */
function getAssistantTextFromElement(el) {
  if (!el) return '';
  const md = el.querySelector ? el.querySelector('.markdown') : null;
  const target = md || el;
  return (target.innerText || target.textContent || '').trim();
}

// These chats hold many earlier products and old history loads lazily ("Loading older messages…"), so the
// response must NOT be located by turn positions or counts taken before sending, or the tool reads an OLD
// product's Json1/2/3 or motion JSON. markSent() snapshots what is on the page before we send;
// getNewTextFromMain() then accepts only a response that is new relative to that snapshot.
let sentAnchor = null; // { regex, baselineCount, labelCount, lastResponse }

function getMainText() {
  const root = document.querySelector('main') || document.body;
  return (root.innerText || '').trim();
}

// Whitespace-tolerant regex for the last words of the text we send (innerText may re-wrap lines)
function buildAnchorRegex(sentText, wordCount = 12) {
  const words = String(sentText || '').replace(/\s+/g, ' ').trim().split(' ').filter(Boolean).slice(-wordCount);
  if (words.length === 0) return null;
  const esc = w => w.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  return new RegExp(words.map(esc).join('\\s+'), 'g');
}

// End offsets of every occurrence of the anchor in the page text
function anchorEnds(text) {
  const ends = [];
  if (!sentAnchor || !sentAnchor.regex) return ends;
  const re = new RegExp(sentAnchor.regex.source, 'g');
  let m;
  while ((m = re.exec(text)) !== null) {
    ends.push(m.index + m[0].length);
    if (m[0].length === 0) re.lastIndex++;
  }
  return ends;
}

// Wait until the page text stops changing. The "Loading older messages…" hint can stay on screen for a long
// chat without anything more being loaded, so a stable length is what counts; the guards in
// getNewTextFromMain cover history that still arrives later.
async function settleHistory(maxMs = 12000) {
  const start = Date.now();
  let lastLen = -1;
  let stable = 0;
  while (Date.now() - start < maxMs) {
    const len = getMainText().length;
    if (len === lastLen) {
      if (++stable >= 4) return;
    } else {
      stable = 0;
    }
    lastLen = len;
    await sleep(700);
  }
}

// Each response in the page text is introduced by a label line ("ChatGPT said:"). These labels give a second,
// text-independent way to find the newest response.
const RESPONSE_LABEL_RE = /ChatGPT said:|ChatGPT đã nói:/gi;

function labelEnds(text) {
  const ends = [];
  const re = new RegExp(RESPONSE_LABEL_RE.source, 'gi');
  let m;
  while ((m = re.exec(text)) !== null) ends.push(m.index + m[0].length);
  return ends;
}

function lastLabelledResponse(text) {
  const ends = labelEnds(text);
  return ends.length ? cleanResponseText(text.slice(ends[ends.length - 1])) : '';
}

// Call BEFORE typing/sending: records what is already on the page so the new response can be told apart
async function markSent(sentText) {
  apiState.resultText = null;
  apiState.baseline = null;
  if (!apiState.disabled) {
    try {
      apiState.baseline = await snapshotApi();
      if (!apiState.announced) {
        apiState.announced = true;
        reportProgress('Đọc phản hồi qua API ChatGPT (chính xác, không phụ thuộc giao diện).');
      }
    } catch (e) {
      apiState.disabled = true;
      reportProgress(`⚠️ Không dùng được API ChatGPT (${e.message}), dùng cách đọc văn bản trang (chậm hơn).`);
    }
  }

  // The page-text snapshot below is only a fallback while the API works: skip the slow settling then
  if (!apiState.baseline) await settleHistory();
  const text = getMainText();
  const regex = buildAnchorRegex(sentText);
  sentAnchor = {
    regex,
    baselineCount: 0,
    labelCount: labelEnds(text).length,
    lastResponse: lastLabelledResponse(text),
    // The very end of the newest response already on the page (footer removed). Once we send, the page reads
    // "<this tail> You said: <our message> ChatGPT said: <new response>", whatever the responses say.
    tailRegex: buildAnchorRegex(stripPageFooter(text), 25),
    relaxed: false
  };
  if (regex) sentAnchor.baselineCount = anchorEnds(text).length;
}

function stripPageFooter(t) {
  return String(t || '').replace(/\n\s*(ChatGPT can make mistakes|ChatGPT có thể mắc lỗi|Latest response|Phản hồi mới nhất)[\s\S]*$/i, '');
}

// Drop the "ChatGPT said:" label and the page footer that innerText adds around the response
function cleanResponseText(t) {
  return t
    .replace(/^\s*(ChatGPT said:|ChatGPT đã nói:?)\s*/i, '')
    .replace(/\n\s*(ChatGPT can make mistakes|ChatGPT có thể mắc lỗi|Latest response|Phản hồi mới nhất)[\s\S]*$/i, '')
    .trim();
}

function getNewTextFromMain() {
  const text = getMainText();
  if (!sentAnchor) return text;

  // 1) No response labels on this page at all: locate our own message instead. The FIRST new occurrence of the
  //    sent text is our message (later ones can be the response quoting it, e.g. the motion JSON repeats the
  //    dialogue).
  if (sentAnchor.labelCount === 0 && labelEnds(text).length === 0) {
    const ends = anchorEnds(text);
    if (ends.length > sentAnchor.baselineCount) {
      return cleanResponseText(text.slice(ends[sentAnchor.baselineCount]));
    }
    return ''; // nothing new yet
  }

  // 2) By position (primary). Before sending, the page ended with the newest old response; after sending, that
  //    same tail is followed by the "You said:" label of OUR message, then our new response. This holds even
  //    when the new response is word-for-word identical to the old one (same image + same prompt again), and
  //    older history that loads late sits above, so it cannot disturb it.
  if (sentAnchor.tailRegex) {
    const re = new RegExp(sentAnchor.tailRegex.source + '\\s*(?:You said:|Bạn đã nói:)', 'g');
    let m;
    let found = null;
    while ((m = re.exec(text)) !== null) found = m;
    if (found) {
      const rest = text.slice(found.index + found[0].length);
      const label = new RegExp(RESPONSE_LABEL_RE.source, 'i').exec(rest);
      return label ? cleanResponseText(rest.slice(label.index + label[0].length)) : '';
    }
  } else {
    // Empty chat before sending: the first response label is ours
    const first = labelEnds(text)[0];
    if (first !== undefined) return cleanResponseText(text.slice(first));
  }

  // 3) By response labels, as a late fallback if our tail was not found (the page may re-render old messages
  //    differently). A new label has appeared and, early on, the newest response must differ from the old one
  //    (late history adds labels too). `relaxed` is set after the history has had ample time to settle, so an
  //    identical response is then accepted.
  if (labelEnds(text).length > sentAnchor.labelCount) {
    const latest = lastLabelledResponse(text);
    if (latest && (sentAnchor.relaxed || latest !== sentAnchor.lastResponse)) return latest;
  }

  return ''; // nothing new yet
}

// ---------------------------------------------------------------------------
// Reading responses through ChatGPT's own conversation API (preferred)
// ---------------------------------------------------------------------------
// The page text is unreliable for long chats: code blocks are scroll views that may only render the visible
// lines (a long motion JSON came back as 1-2 of 3 objects) and old messages get unloaded from the page (label
// counts went DOWN, 6 -> 4). The conversation API returns the exact raw text of every message, with ids, so the
// new response is identified precisely and completely. It uses the session already logged in on this tab.
// Messages are still typed and sent through the UI; only reading goes through the API.
const apiState = {
  baseline: null,     // { ids: Set } of message ids that existed before we sent
  resultText: null,   // raw text of the finished response, set by waitViaApi
  disabled: false,    // set after the API failed once in this tab: fall back to reading the page
  announced: false
};
let cachedAccessToken = null;

async function getAccessToken() {
  if (cachedAccessToken) return cachedAccessToken;
  const r = await fetch(`${location.origin}/api/auth/session`, { credentials: 'include' });
  if (!r.ok) throw new Error(`session HTTP ${r.status}`);
  const j = await r.json();
  if (!j || !j.accessToken) throw new Error('phiên đăng nhập không có accessToken');
  cachedAccessToken = j.accessToken;
  return cachedAccessToken;
}

function currentConversationId() {
  const m = /\/c\/([0-9a-f-]{20,})/i.exec(location.pathname);
  return m ? m[1] : null;
}

async function fetchConversation(id) {
  const headers = { Authorization: `Bearer ${await getAccessToken()}` };
  const did = /(?:^|;\s*)oai-did=([^;]+)/.exec(document.cookie || '');
  if (did) headers['oai-device-id'] = decodeURIComponent(did[1]);
  const r = await fetch(`${location.origin}/backend-api/conversation/${id}`, { credentials: 'include', headers });
  if (r.status === 401) cachedAccessToken = null;
  if (!r.ok) throw new Error(`conversation HTTP ${r.status}`);
  const conv = await r.json();
  if (!conv || !conv.mapping) throw new Error('dữ liệu hội thoại không đúng định dạng');
  return conv;
}

// Messages of the visible branch, oldest first (walk back from current_node to the root)
function currentThread(conv) {
  const out = [];
  const seen = new Set();
  let id = conv.current_node;
  while (id && conv.mapping[id] && !seen.has(id)) {
    seen.add(id);
    const node = conv.mapping[id];
    if (node.message) out.unshift(node.message);
    id = node.parent;
  }
  return out;
}

function isAnswerMessage(m) {
  const ct = m.content && m.content.content_type;
  return m.author && m.author.role === 'assistant' &&
    (ct === 'text' || ct === 'multimodal_text') && (!m.recipient || m.recipient === 'all');
}

function messageText(m) {
  const c = m && m.content;
  if (!c) return '';
  if (Array.isArray(c.parts)) return c.parts.filter(p => typeof p === 'string').join('\n').trim();
  return typeof c.text === 'string' ? c.text.trim() : '';
}

async function snapshotApi() {
  const id = currentConversationId();
  const ids = new Set();
  if (id) {
    const conv = await fetchConversation(id);
    for (const [key, node] of Object.entries(conv.mapping)) {
      ids.add(key);
      if (node.message && node.message.id) ids.add(node.message.id);
    }
  } else {
    await getAccessToken(); // brand-new chat: nothing exists yet, just make sure the API is usable
  }
  return { ids };
}

// state: 'none' (our message is not in the conversation yet), 'pending' (sent, answer not finished), 'done'
async function readResponseViaApi() {
  const id = currentConversationId();
  if (!id) return { state: 'none', text: '' };
  const thread = currentThread(await fetchConversation(id));
  const base = apiState.baseline.ids;
  const userIdx = thread.findIndex(m => !base.has(m.id) && m.author && m.author.role === 'user');
  if (userIdx < 0) return { state: 'none', text: '' };

  const answers = thread.slice(userIdx + 1).filter(isAnswerMessage);
  const text = answers.length ? messageText(answers[answers.length - 1]) : '';
  const last = thread[thread.length - 1];
  const done = !!text && isAnswerMessage(last) && last.status === 'finished_successfully' && last.end_turn !== false;
  return { state: done ? 'done' : 'pending', text };
}

function composerHasText() {
  const el = document.querySelector('#prompt-textarea, textarea, div[contenteditable="true"]');
  return !!el && ((el.value || el.innerText || '').trim().length > 0);
}

// Returns true when the response was read through the API (apiState.resultText is set),
// false when the API stopped working and the caller should fall back to reading the page.
async function waitViaApi(maxWait = 240000) {
  const start = Date.now();
  let resent = false;
  let lastLen = 0;
  let lastReport = 0;
  while (Date.now() - start < maxWait) {
    if (window.__TOOL_AI_SALE_ABORTED) throw new Error('Tiến trình đã bị hủy');
    await sleep(2500);
    const elapsed = Date.now() - start;

    let r;
    try {
      r = await readResponseViaApi();
    } catch (e) {
      apiState.disabled = true;
      reportProgress(`⚠️ API ChatGPT lỗi giữa chừng (${e.message}), chuyển sang đọc văn bản trang.`);
      return false;
    }

    if (r.state === 'done') {
      apiState.resultText = r.text;
      reportProgress(`✓ ChatGPT đã trả lời xong (${r.text.length} ký tự, đọc qua API) sau ${Math.round(elapsed / 1000)}s.`);
      return true;
    }

    if (r.state === 'none') {
      // Our message is not in the conversation: if it is still sitting in the composer, sending failed
      if (composerHasText()) {
        if (!resent && elapsed > 8000) {
          resent = true;
          reportProgress('Tin nhắn chưa được gửi đi, bấm gửi lại...');
          await clickSendButton(document.querySelector('#prompt-textarea, textarea, div[contenteditable="true"]'));
        } else if (elapsed > 30000) {
          throw new Error('Tin nhắn không gửi được tới ChatGPT (vẫn nằm trong ô nhập sau 30s).');
        }
      }
    } else if (r.text.length > lastLen) {
      lastLen = r.text.length;
    }

    if (elapsed - lastReport >= 10000) {
      lastReport = elapsed;
      reportProgress(r.state === 'none'
        ? `Đang chờ ChatGPT nhận tin nhắn... (${Math.round(elapsed / 1000)}s)`
        : `Đang chờ ChatGPT viết xong... (${Math.round(elapsed / 1000)}s${lastLen ? `, ${lastLen} ký tự` : ''})`);
    }
  }
  throw new Error(`Quá thời gian chờ ChatGPT (${Math.round(maxWait / 1000)}s).`);
}

function reportDomDiagnostics() {
  const counts = {
    'data-message-author-role=assistant': document.querySelectorAll('[data-message-author-role="assistant"]').length,
    '.markdown': document.querySelectorAll('.markdown').length,
    'article': document.querySelectorAll('article').length,
    'conversation-turn': document.querySelectorAll('[data-testid^="conversation-turn-"]').length,
    'main': document.querySelectorAll('main').length
  };
  reportProgress(`[DOM] Không đọc được tin nhắn assistant bằng selector, dùng đọc văn bản trang. ${JSON.stringify(counts)}`);

  // What the text-based detection sees right now, to tell WHY nothing new was found
  const text = getMainText();
  const tail = text.slice(-240).replace(/\s+/g, ' ');
  const a = sentAnchor
    ? `mốc-văn-bản: ${anchorEnds(text).length} (trước khi gửi: ${sentAnchor.baselineCount}), nhãn "ChatGPT said:": ${labelEnds(text).length} (trước khi gửi: ${sentAnchor.labelCount})`
    : 'chưa đặt mốc gửi';
  reportProgress(`[DOM] Độ dài trang: ${text.length} ký tự; ${a}; cuối trang: "${tail}"`);
}

/**
 * Gets new assistant message text after initialCount, with fallback to the last assistant message
 */
function getLatestAssistantText(initialCount = 0) {
  // Exact raw text read through the conversation API
  if (apiState.resultText !== null) return apiState.resultText;

  // Anchored on the message we sent: immune to old products' responses further up the chat
  if (sentAnchor) return getNewTextFromMain();

  const turns = getAssistantTurnElements();
  if (turns.length === 0) return getNewTextFromMain();

  if (initialCount > 0 && turns.length > initialCount) {
    const newTurns = turns.slice(initialCount);
    const joined = newTurns.map(getAssistantTextFromElement).filter(Boolean).join('\n\n');
    if (joined.length > 0) return joined;
  }

  return getAssistantTextFromElement(turns[turns.length - 1]);
}

/**
 * Robust completion waiter that works seamlessly in both new and existing chats.
 * Exits as soon as ChatGPT finishes outputting the expected response.
 */
async function waitForChatGPTCompletion(initialCount = 0, expectedType = 'content') {
  // Preferred: the conversation API knows exactly when OUR response is finished and returns its full text
  if (apiState.baseline && !apiState.disabled) {
    if (await waitViaApi()) return;
    // The API stopped working mid-way: continue with page-text detection below
  }

  let waited = 0;
  const maxWait = 240000; // 4 mins max
  const interval = 1200;
  let lastText = '';
  let stableCycles = 0;
  let lastReportedLen = 0;
  let diagReported = false;

  // Initial wait for ChatGPT to register submission
  await sleep(2000);
  waited += 2000;

  while (waited < maxWait) {
    if (window.__TOOL_AI_SALE_ABORTED) throw new Error('Tiến trình đã bị hủy');

    await sleep(interval);
    waited += interval;

    // By now any older history has finished loading: a new response identical to an old one is legitimate
    if (sentAnchor && waited >= 40000) sentAnchor.relaxed = true;

    const turns = getAssistantTurnElements();

    // If waiting for new turn to appear, wait up to 15s before inspecting existing turns
    if (initialCount > 0 && turns.length <= initialCount && waited < 15000) {
      if (waited % 6000 < interval) {
        reportProgress(`Đang chờ ChatGPT bắt đầu tạo phản hồi... (${Math.round(waited / 1000)}s)`);
      }
      continue;
    }

    const latestText = getLatestAssistantText(initialCount);
    const latestTurn = turns.length > 0 ? turns[turns.length - 1] : null;

    if (!latestText || latestText.length < 15) {
      if (waited % 6000 < interval) {
        reportProgress(`Đang chờ ChatGPT viết... (${Math.round(waited / 1000)}s)`);
      }
      if (!diagReported && waited >= 30000) {
        diagReported = true;
        reportDomDiagnostics();
      }
      continue;
    }

    // Track text stability
    if (latestText === lastText) {
      stableCycles++;
    } else {
      stableCycles = 0;
      lastText = latestText;
      // Report progress when text grows significantly
      if (Math.abs(latestText.length - lastReportedLen) > 80) {
        lastReportedLen = latestText.length;
        reportProgress(`Đang nhận phản hồi... (${latestText.length} ký tự)`);
      }
    }

    // Check if Stop button is actively visible in form (never match mic/voice button!)
    const stopBtn = document.querySelector('button[data-testid="stop-button"]');
    const isStopVisible = stopBtn && (stopBtn.offsetWidth > 0 || stopBtn.offsetHeight > 0 || stopBtn.offsetParent !== null);

    // Check streaming indicator
    const isStreaming = latestTurn && (
      latestTurn.classList.contains('result-streaming') ||
      latestTurn.querySelector('.result-streaming, [class*="streaming"]') !== null
    );

    // 1. Content check: Step 1 (Json1, Json2, Json3)
    if (expectedType === 'content') {
      // Require a real parse (non-empty, non-template parts), not just the tags being mentioned
      const hasAllParts = parseJson123(latestText).success;

      // As soon as all 3 parts parse and text is stable for at least 1 cycle (~1.2s)
      if (hasAllParts && stableCycles >= 1 && !isStreaming && !isStopVisible) {
        await sleep(800);
        reportProgress('✓ ChatGPT đã hoàn tất viết content (đủ Json1, Json2, Json3)!');
        return;
      }
    }

    // 2. Motion check: Step 2 (3 JSON objects)
    if (expectedType === 'motion') {
      const objs = extractJsonObjects(latestText);
      if (objs.length >= 3 && stableCycles >= 1 && !isStreaming && !isStopVisible) {
        await sleep(800);
        reportProgress('✓ ChatGPT đã hoàn tất prompt chuyển động (đủ 3 JSON)!');
        return;
      }
    }

    // 3. Generic completion fallback (text stable for >= 2 cycles after waiting at least 6s, and not actively streaming)
    if (stableCycles >= 2 && waited >= 6000 && !isStreaming && !isStopVisible) {
      await sleep(800);
      reportProgress('✓ ChatGPT đã hoàn tất câu trả lời!');
      return;
    }

    if (waited % 10000 < interval) {
      reportProgress(`Đang chờ ChatGPT phản hồi... (${Math.round(waited / 1000)}s)`);
    }
  }

  throw new Error(`Quá thời gian chờ ChatGPT (${Math.round(maxWait / 1000)}s).`);
}

// ---------------------------------------------------------------------------
// Parsers
// ---------------------------------------------------------------------------
function parseJson123(rawText) {
  if (!rawText) return { success: false, error: 'Text rỗng' };

  let clean = rawText.replace(/```[a-zA-Z]*\n?([\s\S]*?)```/g, '$1');
  const tagRegex = /(?:^|\n)[ \t]*(?:[#*`\-_ ]*)*Json\s*([1-3])\s*(?:[#*`\-_ ]*)*[:：][ \t]*/gi;

  const matches = [];
  let m;
  while ((m = tagRegex.exec(clean)) !== null) {
    matches.push({
      num: parseInt(m[1], 10),
      startIndex: m.index,
      contentIndex: m.index + m[0].length
    });
  }

  if (matches.length < 3) {
    return { success: false, error: `Chỉ thấy ${matches.length}/3 thẻ Json` };
  }

  const parts = {};
  for (let i = 0; i < matches.length; i++) {
    const cur = matches[i];
    const nextStart = (i + 1 < matches.length) ? matches[i + 1].startIndex : clean.length;
    let content = clean.slice(cur.contentIndex, nextStart).trim();
    content = content.replace(/^[\s*#`\-_]+/g, '').replace(/[\s*#`\-_]+$/g, '').trim();
    if (!parts[cur.num]) parts[cur.num] = content;
  }

  const j1 = parts[1] || '';
  const j2 = parts[2] || '';
  const j3 = parts[3] || '';

  if (!j1 || !j2 || !j3) {
    return { success: false, error: 'Một trong các đoạn Json1..3 bị rỗng' };
  }

  // Reject our own retry template echoed back from the user message, e.g. "<lời thoại hook ...>"
  if ([j1, j2, j3].some(p => /^<[^>]*>$/.test(p))) {
    return { success: false, error: 'Các đoạn Json1..3 chỉ là mẫu placeholder' };
  }

  return {
    success: true,
    parts: { json1: j1, json2: j2, json3: j3 },
    formatted: `Json1: ${j1}\nJson2: ${j2}\nJson3: ${j3}`
  };
}

function extractJsonObjects(text) {
  if (!text) return [];
  const objects = [];
  let depth = 0, start = -1, inStr = false, esc = false;

  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (inStr) {
      if (esc) esc = false;
      else if (ch === '\\') esc = true;
      else if (ch === '"') inStr = false;
      continue;
    }
    if (ch === '"') {
      if (depth > 0) inStr = true;
      continue;
    }
    if (ch === '{') {
      if (depth === 0) start = i;
      depth++;
    } else if (ch === '}' && depth > 0) {
      depth--;
      if (depth === 0 && start >= 0) {
        const raw = text.slice(start, i + 1);
        start = -1;

        let obj = null;
        try {
          obj = JSON.parse(raw);
        } catch (e1) {
          try {
            const repaired = raw
              .replace(/[\u201C\u201D\u201E\u201F\u00AB\u00BB]/g, '"')
              .replace(/[\u2018\u2019\u201A\u201B]/g, "'")
              .replace(/,\s*([}\]])/g, '$1');
            obj = JSON.parse(repaired);
          } catch (e2) {
            obj = raw; // verbatim fallback
          }
        }

        if (obj) {
          if (typeof obj === 'object') {
            const keys = Object.keys(obj).map(k => k.toLowerCase().replace(/[^a-z0-9_]/g, ''));
            const isMotion = keys.some(k =>
              k.includes('thoi_luong') || k.includes('thoiluong') ||
              k.includes('muc_dich') || k.includes('mucdich') ||
              k.includes('canh') || k.includes('scene') || k.includes('prompt')
            );
            if (isMotion || Object.keys(obj).length >= 2) objects.push(obj);
          } else if (typeof obj === 'string') {
            objects.push(obj);
          }
        }
      }
    }
  }

  return objects;
}

// The service worker keeps time (page timers are throttled in background tabs), but a local timer always
// resolves too: when the worker never answered, the job used to hang without a log line (10 min, motion step).
function sleep(ms) {
  return new Promise(resolve => {
    let done = false;
    const finish = () => { if (!done) { done = true; resolve(); } };
    setTimeout(finish, ms + 3000);
    try {
      chrome.runtime.sendMessage({ action: 'SLEEP', ms }, () => {
        void chrome.runtime.lastError;
        finish();
      });
    } catch (e) {
      setTimeout(finish, ms);
    }
  });
}

})();
