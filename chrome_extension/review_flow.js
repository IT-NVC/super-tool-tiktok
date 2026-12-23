// Tính năng Video Review: Google Flow tạo ảnh (gộp từ tool-ai-review/chrome_extension/content_flow.js) — bọc trong IIFE để không trùng tên biến với script của tính năng còn lại
(() => {
// Google Flow Ultra Automation Content Script
// Per scene: (1) generate a still image from ChatGPT's image_prompt (product + reviewer photos as references),
// (2) use that image as the start frame and generate an 8s video from ChatGPT's flow_prompt_text.
// Scenes per video (HOOK -> NEO GIÁ -> CTA); keep in sync with SCENE_COUNT in services/sceneTiming.js
const SCENE_COUNT = 3;

chrome.runtime.onMessage.addListener((request, sender, sendResponse) => {
  if (request.action === 'RUN_FLOW_JOB') {
    // Respond immediately so port does not time out
    sendResponse({ success: true, started: true });
    watchVisibility();

    handleFlowExecution(request.payload)
      .then(data => {
        jobRunning = false;
        chrome.runtime.sendMessage({
          action: 'FLOW_JOB_DONE',
          productId: request.payload.productId,
          data
        });
      })
      .catch(err => {
        jobRunning = false;
        chrome.runtime.sendMessage({
          action: 'FLOW_JOB_ERROR',
          productId: request.payload.productId,
          error: err.message
        });
      });
    return true;
  }
});

function findElByText(selector, regex) {
  try {
    const els = Array.from(document.querySelectorAll(selector));
    return els.find(el => regex.test((el.textContent || el.innerText || '').trim()));
  } catch (e) {
    return null;
  }
}

async function handleFlowExecution(payload) {
  reportProgress(payload.imagesOnly
    ? `Bắt đầu tạo ảnh cho ${payload.scenes.length} cảnh (${payload.scenes.map(s => s.index).join(', ')}) — chỉ tạo ảnh, video do Muse AI làm`
    : `Bắt đầu xử lý ${payload.scenes.length} cảnh (${payload.scenes.map(s => s.index).join(', ')}) — ảnh → video, model video: ${payload.model}`);

  // 1. Check login
  // The SPA renders slowly, and a Google account link (accounts.google.com) also exists when logged in,
  // so wait for the app UI to appear before concluding the user is signed out.
  const appReadySel = 'video, div[contenteditable="true"], textarea, button[aria-label*="generate" i], button[aria-label*="tạo" i]';
  let appReady = false;
  for (let waited = 0; waited < 30000; waited += 1000) {
    if (document.querySelector(appReadySel) || findSettingsChip() || findProjectsTab() || findNewProjectButton()) {
      appReady = true;
      break;
    }
    await sleep(1000);
  }

  if (!appReady) {
    const onLoginPage = /accounts\.google\.com/.test(location.hostname) ||
                        !!findElByText('button, a', /^(sign in|đăng nhập)$/i);
    if (onLoginPage) {
      throw new Error(`Google Flow chưa được đăng nhập trên Chrome này! Vui lòng mở ${location.origin} đăng nhập trước.`);
    }
    reportProgress(`⚠️ Chưa thấy giao diện Flow sau 30s (URL: ${location.href}). Vẫn thử tiếp...`);
  }

  // 2. Get into a project (the prompt box only exists inside a project)
  await dismissOverlays();
  await ensureInProject(payload.productName);
  await dismissOverlays();

  const refFiles = (payload.references || []).map(r => base64ToFile(r.base64, r.name, r.mimeType));
  const videos = [];
  const images = [];

  // 3. Process each scene (1 to 4): image first, then video from that image
  for (const scene of payload.scenes) {
    let image;
    if (scene.startImage) {
      // Resumed scene: its image was made on an earlier run, only the video is missing
      reportProgress(`⏭️ Cảnh ${scene.index}/${SCENE_COUNT}: đã có ảnh từ lần chạy trước, bỏ qua bước tạo ảnh`);
      image = { base64: scene.startImage.base64, url: null, fromEarlierRun: true };
    } else {
      reportProgress(`Cảnh ${scene.index}/${SCENE_COUNT} — bước 1: tạo ảnh bằng Flow...`);
      await configureFlowSettings('image', payload.imageModel);
      image = await generateSceneImage(scene, refFiles);
      images.push({ index: scene.index, base64: image.base64, url: image.url });
      reportProgress(`✓ Cảnh ${scene.index}/${SCENE_COUNT}: đã tạo xong ảnh`);
      // Saved on the server right away: if the video step fails, the next run reuses this image
      chrome.runtime.sendMessage({
        action: 'FLOW_IMAGE_DONE',
        productId: payload.productId,
        data: { index: scene.index, image: images[images.length - 1] }
      });
    }

    // "Flow makes the images, Muse AI makes the videos" mode: the image (sent above) is all Flow does
    if (payload.imagesOnly) continue;

    const vs = payload.videoSettings || {};
    reportProgress(`Cảnh ${scene.index}/${SCENE_COUNT} — bước 2: tạo video ${vs.seconds || 8} giây từ ảnh (${vs.mode === 'ingredients' ? 'Thành phần' : 'Khung hình'})...`);
    await configureFlowSettings('video', payload.model, vs);
    const videoData = await generateSceneVideo(scene, image, scene === payload.scenes[0], vs);
    videos.push({ index: scene.index, ...videoData });
    reportProgress(`✓ Cảnh ${scene.index}/${SCENE_COUNT}: đã tạo xong video!`);

    // Save this scene's video on the server right away (its image was sent above), so a later failure does not lose it
    chrome.runtime.sendMessage({
      action: 'FLOW_SCENE_DONE',
      productId: payload.productId,
      data: { index: scene.index, image: null, video: videos[videos.length - 1] }
    });
  }

  // The media already went to the server scene by scene
  return { scenes: videos.map(v => v.index) };
}

function reportProgress(text) {
  console.log(`[Google Flow] ${text}`);
  try {
    chrome.runtime.sendMessage({ action: 'FLOW_PROGRESS', text });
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

// ---------------------------------------------------------------------------
// Generic DOM helpers
// ---------------------------------------------------------------------------
const normText = el => (el.textContent || '').replace(/\s+/g, ' ').trim();
// "Veo 3.1 - Lite" and "Veo 3.1 Lite" must compare equal
const normModel = s => (s || '').toLowerCase().replace(/[^a-z0-9]/g, '');

// Chrome throttles timers of hidden/background tabs (down to one tick per minute), which made every wait here take
// minutes. The extension's service worker is not throttled, so let it do the waiting and just await its reply.
function sleep(ms) {
  return new Promise(resolve => {
    const start = Date.now();
    const finish = () => {
      // If the worker did not really wait (e.g. extension not reloaded), wait out the rest locally
      const rest = ms - (Date.now() - start);
      if (rest > 50) setTimeout(resolve, rest);
      else resolve();
    };
    try {
      chrome.runtime.sendMessage({ action: 'SLEEP', ms }, () => {
        void chrome.runtime.lastError;
        finish();
      });
    } catch (e) {
      setTimeout(resolve, ms);
    }
  });
}

function isVisible(el) {
  const r = el.getBoundingClientRect();
  return r.width > 0 && r.height > 0;
}

const CLICKABLE_SEL = 'button, [role="button"], [role="tab"], [role="option"], [role="radio"], [role="menuitem"], li';

function findClickable(regex, exclude, root) {
  return Array.from((root || document).querySelectorAll(CLICKABLE_SEL))
    .filter(isVisible)
    .find(el => el !== exclude && regex.test(normText(el))) || null;
}

function pressEscape() {
  document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', code: 'Escape', keyCode: 27, bubbles: true }));
}

function base64ToFile(base64, name, mime) {
  const bin = atob(base64);
  const bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
  return new File([new Blob([bytes], { type: mime || 'image/png' })], name, { type: mime || 'image/png' });
}

async function blobToBase64(blob) {
  return new Promise(resolve => {
    const reader = new FileReader();
    reader.onloadend = () => resolve(String(reader.result).split(',')[1]);
    reader.readAsDataURL(blob);
  });
}

// React/Slate editors ignore a plain .value / .innerText assignment, so go through the native paths
function setFlowPrompt(el, text) {
  el.focus();
  const tag = el.tagName.toLowerCase();
  if (tag === 'textarea' || tag === 'input') {
    const proto = tag === 'textarea' ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
    Object.getOwnPropertyDescriptor(proto, 'value').set.call(el, text);
    el.dispatchEvent(new Event('input', { bubbles: true }));
    el.dispatchEvent(new Event('change', { bubbles: true }));
  } else {
    document.execCommand('selectAll', false, null);
    if (!document.execCommand('insertText', false, text)) {
      el.innerText = text;
      el.dispatchEvent(new Event('input', { bubbles: true }));
    }
  }
}

// Close promo/onboarding popups (e.g. "Bạn đang tạo bằng Gemini Omni Flash..." with a "Tôi hiểu" button)
async function dismissOverlays() {
  for (let i = 0; i < 3; i++) {
    const btn = Array.from(document.querySelectorAll('button, div[role="button"]')).filter(isVisible)
      .find(b => /(tôi hiểu|đã hiểu|got it|i understand)\s*$/i.test(normText(b)));
    if (!btn) return;
    reportProgress('Đóng popup giới thiệu của Flow');
    btn.click();
    await sleep(800);
  }
}

// The prompt box is the lowest visible text input on the page; the search bar sits at the top
function findPromptInput() {
  const candidates = Array.from(document.querySelectorAll(
    'textarea, input[type="text"], input:not([type]), div[contenteditable="true"], [role="textbox"]'
  )).filter(el => {
    if (!isVisible(el)) return false;
    if (el.closest('[role="search"]') || el.type === 'search') return false;
    const hint = `${el.getAttribute('placeholder') || ''} ${el.getAttribute('aria-label') || ''}`;
    return !/search|tìm/i.test(hint);
  });
  candidates.sort((a, b) => b.getBoundingClientRect().top - a.getBoundingClientRect().top);
  return candidates[0] || null;
}

// Climb from the prompt input to the container that also holds the composer buttons (+, settings chip, send arrow)
function getComposerRoot(promptInput) {
  let root = promptInput;
  for (let i = 0; i < 8 && root.parentElement; i++) {
    root = root.parentElement;
    if (Array.from(root.querySelectorAll('button, div[role="button"]')).filter(isVisible).length >= 3) break;
  }
  return root;
}

function findGenerateButton(promptInput) {
  const label = b => `${b.getAttribute('aria-label') || ''} ${b.textContent || ''}`.replace(/\s+/g, ' ').trim();
  const isEnabled = b => !b.disabled && b.getAttribute('aria-disabled') !== 'true';
  const root = promptInput ? getComposerRoot(promptInput) : document;
  const enabled = Array.from(root.querySelectorAll('button, div[role="button"]'))
    .filter(b => isVisible(b) && isEnabled(b));

  // Flow's send button is labelled "Bắt đầu tạo" (must be checked BEFORE excluding the "Bắt đầu" start-frame slot)
  const explicit = enabled.find(b => /bắt đầu tạo|start (creating|generating)|generate|create/i.test(label(b)));
  if (explicit) return explicit;

  const buttons = enabled
    // skip the settings chip ("Video · 720p · 8 giây x1"), agent button, start/end frame slots, clear/swap and project-style buttons
    .filter(b => !/720p|1080p|giây|\bx\d\b|tác nhân|agent|project|dự án|\bnew\b|mới|bắt đầu|kết thúc|xoá|xóa|clear|delete|hoán đổi|swap|điều kiện|cài đặt/i.test(label(b)));

  // Otherwise a labelled send button, otherwise the right-most icon button (the → arrow)
  const labelled = buttons.find(b => /tạo|gửi|send|submit|arrow_forward/i.test(label(b)));
  if (labelled) return labelled;
  buttons.sort((a, b) => b.getBoundingClientRect().right - a.getBoundingClientRect().right);
  return buttons[0] || null;
}

// Send a compact snapshot of visible buttons/inputs to the dashboard log for selector debugging
function dumpFlowDom(reason) {
  const clip = s => (s || '').replace(/\s+/g, ' ').trim().slice(0, 40);
  const btns = Array.from(new Set(
    Array.from(document.querySelectorAll('button, [role="button"], a[href]')).filter(isVisible)
      .map(b => clip(b.getAttribute('aria-label') || b.textContent) || '(icon)')
  )).slice(0, 40);
  const inputs = Array.from(document.querySelectorAll('textarea, input, [contenteditable="true"], [role="textbox"]')).filter(isVisible)
    .slice(0, 8).map(i => `${i.tagName.toLowerCase()}[${clip(i.getAttribute('placeholder') || i.getAttribute('aria-label'))}]`);
  // Error/notice text Flow may be showing (a failed generation card, a policy message...)
  const notices = Array.from(new Set(
    Array.from(document.querySelectorAll('div, span, p')).filter(el => el.children.length === 0 && isVisible(el))
      .map(el => clip(el.textContent))
      .filter(t => t.length > 8 && /không thể|không tạo|lỗi|thất bại|failed|error|vi phạm|policy|thử lại|quá tải/i.test(t))
  )).slice(0, 5);
  reportProgress(`🔍 ${reason}. URL: ${location.href} | Inputs: ${inputs.join(', ') || 'không có'} | Thông báo: ${notices.join(' ; ') || 'không có'} | Buttons: ${btns.join(' | ')}`);
}

// ---------------------------------------------------------------------------
// Project + settings
// ---------------------------------------------------------------------------

// Home page tab "Dự án" / "Projects" (sits beside "Quy trình nhanh" / "Học viện").
// Must never match "+ Dự án mới", "Xoá dự án", "Chỉnh sửa tiêu đề dự án", etc.
function findProjectsTab() {
  const matchTab = el => {
    const t = normText(el);
    if (!t || t.length > 40) return false;
    if (/mới|new|tạo|create|xoá|xóa|delete|sửa|edit|rename/i.test(t)) return false;
    return /^(?:[a-z][a-z0-9_]*\s*)?(dự án|projects)$/i.test(t);
  };
  const clickable = Array.from(document.querySelectorAll('button, [role="tab"], [role="button"], a')).filter(isVisible);
  const found = clickable.find(matchTab);
  if (found) return found;
  return Array.from(document.querySelectorAll('div, span, li')).filter(isVisible)
    .filter(el => el.children.length <= 2)
    .find(matchTab) || null;
}

// "+ Dự án mới" / "New project" card/button on the Projects tab.
// Must not match "Chỉnh sửa tiêu đề dự án" / "Xoá dự án" or a large container holding other project cards.
function findNewProjectButton() {
  const re = /(dự án mới|new project|tạo dự án|create project)/i;
  const isSmall = el => {
    const t = normText(el);
    return t.length > 0 && t.length <= 50 && re.test(t);
  };
  const clickable = Array.from(document.querySelectorAll('button, [role="button"], a')).filter(isVisible);
  const exact = clickable.find(isSmall);
  if (exact) return exact;
  // In the new UI, "+ Dự án mới" may be rendered as a card div without role="button"
  const leaves = Array.from(document.querySelectorAll('div, span, p, h2, h3')).filter(el => isVisible(el) && isSmall(el));
  leaves.sort((a, b) => normText(a).length - normText(b).length || (a.querySelectorAll('*').length - b.querySelectorAll('*').length));
  return leaves[0] || null;
}

function isOnFlowHome() {
  return Boolean(findProjectsTab() || findNewProjectButton());
}

// The new Flow home page also has a center prompt bar ("Tạo quảng cáo, phim ngắn..."), so findPromptInput() alone
// does not mean we are inside a project: require no home-page tabs/buttons AND the project composer settings chip (or /project/ URL).
function isInProject() {
  if (isOnFlowHome()) return false;
  if (!findPromptInput()) return false;
  return Boolean(findSettingsChip() || /\/project\//i.test(location.pathname));
}

// flow.google.com now opens on the home page ("Quy trình nhanh" tab): click "Dự án" first, then "+ Dự án mới".
async function ensureInProject(productName) {
  const waitForProject = async (seconds) => {
    for (let i = 0; i < seconds; i++) {
      if (isInProject()) return true;
      await sleep(1000);
    }
    return false;
  };

  // Wait briefly for either a project workspace or the home page tabs/buttons to render
  for (let i = 0; i < 10; i++) {
    if (isInProject()) return;
    if (isOnFlowHome()) break;
    await sleep(1000);
  }
  if (isInProject()) return;

  reportProgress(`Đang ở trang chủ / danh sách dự án (${location.href}), mở dự án mới...`);

  // Step 1: If "+ Dự án mới" is not visible yet, click the "Dự án" ("Projects") tab first
  let newBtn = findNewProjectButton();
  if (!newBtn) {
    const projectsTab = findProjectsTab();
    if (projectsTab) {
      reportProgress(`Bấm tab "${normText(projectsTab).slice(0, 40)}" để hiện nút tạo dự án mới`);
      for (const method of ['click', 'real', 'trusted']) {
        const tab = findProjectsTab() || projectsTab;
        if (method === 'click') tab.click();
        else if (method === 'real') realClick(tab);
        else await trustedClick(tab);
        for (let w = 0; w < 4; w++) {
          await sleep(800);
          newBtn = findNewProjectButton();
          if (newBtn) break;
        }
        if (newBtn) break;
      }
    }
  }

  // Give "+ Dự án mới" a few more seconds to appear if the tab transition is slow
  for (let i = 0; i < 6 && !newBtn; i++) {
    await sleep(1000);
    newBtn = findNewProjectButton();
  }

  if (!newBtn) {
    dumpFlowDom('Không thấy nút tạo dự án mới');
    throw new Error('Google Flow đang ở trang chủ/danh sách dự án nhưng không tìm thấy nút "+ Dự án mới" (kể cả sau khi bấm tab "Dự án"). Xem log dump giao diện phía trên.');
  }

  // Step 2: Click "+ Dự án mới" and wait until the project composer appears
  reportProgress(`Bấm "${normText(newBtn).slice(0, 40)}"`);
  let entered = false;
  for (const method of ['click', 'real', 'trusted']) {
    const btn = findNewProjectButton() || newBtn;
    if (method === 'click') btn.click();
    else if (method === 'real') realClick(btn);
    else await trustedClick(btn);
    entered = await waitForProject(method === 'trusted' ? 14 : 6);
    if (entered || !isOnFlowHome()) break;
  }
  if (!entered) entered = await waitForProject(10);

  if (!entered) {
    dumpFlowDom('Đã bấm tạo dự án nhưng chưa thấy ô nhập prompt của dự án');
    throw new Error(`Đã bấm tạo dự án mới nhưng không vào được màn hình tạo ảnh/video (URL: ${location.href}).`);
  }
  reportProgress(`Đã vào dự án mới (${location.href})`);
  await sleep(1500);
}

// The settings chip at the bottom of the composer, e.g. "Nano Banana 3 x1" or "Video · 720p · 8 giây x1": ends with "x1".."x4"
function findSettingsChip() {
  const all = Array.from(document.querySelectorAll('button, [role="button"]')).filter(isVisible);
  let chips = all.filter(b => /\bx[1-4]\s*$/i.test(normText(b)) && normText(b).length > 3);
  if (!chips.length) {
    // Fallback if an icon ligature is glued directly before "x1" with no whitespace
    chips = all.filter(b => /(?:nano|banana|veo|imagen|omni|video|hình ảnh|image|720p|1080p|giây).*x[1-4]\s*$/i.test(normText(b)));
  }
  chips.sort((a, b) => b.getBoundingClientRect().top - a.getBoundingClientRect().top);
  return chips[0] || null;
}

// Locate the settings popover card (contains "Hình ảnh"/"Image", "Video", aspect ratio dropdown, model dropdown, x1..x4)
// without stopping too early on an inner subgroup (e.g. 1K/2K + Cấp độ tư duy + x1..x4 already has 9 buttons).
function findSettingsPopover(chip) {
  const hasModeTabs = root =>
    Boolean(findClickable(/(hình ảnh|images?)$/i, chip, root) && findClickable(/videos?$/i, chip, root));

  const x1 = findClickable(/^x1$/i, chip);
  if (x1) {
    let el = x1;
    for (let i = 0; i < 10 && el.parentElement; i++) {
      el = el.parentElement;
      if (el === document.body || (chip && el.contains(chip))) break;
      if (hasModeTabs(el)) return el;
    }
  }

  const overlays = Array.from(document.querySelectorAll(
    '[role="dialog"], [role="menu"], [data-radix-popper-content-wrapper], [data-state="open"]'
  )).filter(el => isVisible(el) && (!chip || !el.contains(chip)));
  overlays.sort((a, b) => a.querySelectorAll('*').length - b.querySelectorAll('*').length);
  const byOverlay = overlays.find(hasModeTabs);
  if (byOverlay) return byOverlay;

  if (x1) {
    let el = x1;
    for (let i = 0; i < 6 && el.parentElement; i++) {
      el = el.parentElement;
      if (chip && el.contains(chip)) break;
      if (el.querySelectorAll(CLICKABLE_SEL).length >= 8) return el;
    }
  }
  return null;
}

const ASPECT_RATIO_RE = /(?<!\d)(\d{1,2}:\d{1,2})(?!\d)/;
const ASPECT_RATIO_RE_G = /(?<!\d)\d{1,2}:\d{1,2}(?!\d)/g;

function findRatioButtonsInPopover(pop, chip) {
  const raw = Array.from(pop.querySelectorAll(`${CLICKABLE_SEL}, [role="combobox"]`))
    .filter(el => isVisible(el) && el !== chip)
    .filter(el => {
      const t = normText(el);
      const matches = t.match(ASPECT_RATIO_RE_G) || [];
      return matches.length === 1 && t.length <= 50;
    });
  // Keep only the innermost matching interactive element if any are nested
  return raw.filter(el => !raw.some(other => other !== el && el.contains(other)));
}

// Select aspect ratio inside the settings popover.
// Supports both the new UI (dropdown button showing e.g. "9:16" / "16:9" that opens a 2-column grid of ratios like
// "9:16 Tin bài", "16:9 Màn hình rộng") and the older inline ratio buttons.
async function selectAspectRatio(pop, chip, mode, targetRatio = '9:16') {
  const ratioButtons = findRatioButtonsInPopover(pop, chip);
  const distinctRatios = new Set(ratioButtons.map(el => ASPECT_RATIO_RE.exec(normText(el))[1]));

  // Case 1: Multiple ratios directly visible inline (old UI)
  if (distinctRatios.size >= 2) {
    const direct = ratioButtons.find(el => ASPECT_RATIO_RE.exec(normText(el))[1] === targetRatio);
    if (direct) {
      direct.click();
      reportProgress(`Cài đặt Flow (${mode}): Tỉ lệ ${targetRatio}`);
      await sleep(400);
      return true;
    }
  }

  // Case 2: New UI — single aspect ratio dropdown trigger inside the popover (e.g. "[📱 9:16 ▾]" or "[🖥️ 16:9 ▾]")
  if (ratioButtons.length >= 1) {
    const trigger = ratioButtons[0];
    const current = ASPECT_RATIO_RE.exec(normText(trigger))[1];
    if (current === targetRatio) {
      reportProgress(`Cài đặt Flow (${mode}): Tỉ lệ đã là ${targetRatio}`);
      return true;
    }

    const findOption = () => {
      const isTargetOption = el => {
        if (!isVisible(el) || el === trigger || el === chip) return false;
        if (el.contains(trigger) || trigger.contains(el)) return false;
        const t = normText(el);
        if (!t || t.length > 60) return false;
        const matches = t.match(ASPECT_RATIO_RE_G) || [];
        return matches.length === 1 && matches[0] === targetRatio;
      };
      const candidates = Array.from(document.querySelectorAll(
        '[role="option"], [role="menuitem"], [role="menuitemradio"], [role="radio"], button, [role="button"], li'
      )).filter(isTargetOption);
      if (candidates.length) {
        const innermost = candidates.filter(el => !candidates.some(other => other !== el && el.contains(other)));
        const list = innermost.length ? innermost : candidates;
        const outside = list.find(el => !pop.contains(el));
        return outside || list[0];
      }
      // Fallback: leaf text "9:16" inside the opened 2-column ratio menu (e.g. "9:16" + "Tin bài")
      const leaf = Array.from(document.querySelectorAll('span, div, p')).find(el =>
        el.children.length === 0 && isVisible(el) &&
        !trigger.contains(el) && (!chip || !chip.contains(el)) &&
        normText(el) === targetRatio
      );
      if (!leaf) return null;
      let tile = leaf;
      for (let i = 0; i < 3 && tile.parentElement; i++) {
        const parent = tile.parentElement;
        const r = parent.getBoundingClientRect();
        const matches = normText(parent).match(ASPECT_RATIO_RE_G) || [];
        if (matches.length === 1 && r.width > 0 && r.width < 280 && r.height > 0 && r.height < 100 && !parent.contains(trigger)) {
          tile = parent;
        } else {
          break;
        }
      }
      return tile;
    };

    reportProgress(`Cài đặt Flow (${mode}): tỉ lệ hiện tại là ${current}, mở danh sách chọn ${targetRatio}...`);
    let option = null;
    for (const openMethod of ['click', 'real', 'trusted']) {
      if (openMethod === 'click') trigger.click();
      else if (openMethod === 'real') realClick(trigger);
      else await trustedClick(trigger);
      await sleep(600);
      option = findOption();
      if (option) break;
    }

    if (!option) {
      reportProgress(`⚠️ Cài đặt Flow (${mode}): đã bấm ô tỉ lệ (${current}) nhưng không thấy lựa chọn "${targetRatio}"`);
      pressEscape();
      await sleep(300);
      return false;
    }

    for (const pickMethod of ['click', 'real', 'trusted']) {
      const opt = findOption() || option;
      if (!opt || !isVisible(opt)) break;
      const optLabel = normText(opt).slice(0, 30);
      if (pickMethod === 'click') opt.click();
      else if (pickMethod === 'real') realClick(opt);
      else await trustedClick(opt);
      await sleep(500);

      const livePop = findSettingsPopover(chip) || pop;
      const liveTrigger = findRatioButtonsInPopover(livePop, chip)[0] || trigger;
      const nowMatch = ASPECT_RATIO_RE.exec(normText(liveTrigger));
      if ((nowMatch && nowMatch[1] === targetRatio) || !findOption()) {
        reportProgress(`Cài đặt Flow (${mode}): đã chọn tỉ lệ ${targetRatio} ("${optLabel}")`);
        return true;
      }
    }

    reportProgress(`⚠️ Cài đặt Flow (${mode}): đã bấm "${targetRatio}" nhưng tỉ lệ chưa đổi`);
    pressEscape();
    await sleep(300);
    return false;
  }

  // Case 3: Fallback (e.g. a button labelled "Dọc" / "Portrait" without numeric ratio)
  const fallback = findClickable(/(9:16|dọc|portrait)/i, chip, pop);
  if (fallback) {
    fallback.click();
    reportProgress(`Cài đặt Flow (${mode}): Tỉ lệ ${targetRatio} (${normText(fallback).slice(0, 30)})`);
    await sleep(400);
    return true;
  }
  reportProgress(`⚠️ Cài đặt Flow (${mode}): không thấy mục chọn tỉ lệ "${targetRatio}"`);
  return false;
}

// Settings live in a popover opened by that chip. mode = 'image' | 'video'
//  video: Video tab, Khung hình (frames) mode, 9:16 (dropdown or inline), model dropdown (Veo...), x1
//  image: Hình ảnh tab, 9:16 (dropdown or inline), optional model dropdown, x1
// videoSettings (chỉ mode 'video', từ tool): { mode: 'frames'|'ingredients', resolution: '720p', seconds: 8 }
async function configureFlowSettings(mode, modelName, videoSettings = null) {
  try {
    let chip = findSettingsChip();
    if (!chip) {
      reportProgress('⚠️ Không thấy nút cài đặt của khung nhập (…x1), bỏ qua bước cấu hình');
      return;
    }

    let pop = null;
    for (const openMethod of ['click', 'real', 'trusted']) {
      if (openMethod === 'click') chip.click();
      else if (openMethod === 'real') realClick(chip);
      else await trustedClick(chip);
      await sleep(800);
      pop = findSettingsPopover(chip);
      if (pop) break;
    }
    if (!pop) pop = document;

    const getPop = () => findSettingsPopover(chip) || pop;

    const closePopover = async () => {
      pressEscape();
      await sleep(500);
      if (findClickable(/^x4$/i, chip)) {
        const liveChip = findSettingsChip() || chip;
        liveChip.click();
        await sleep(500);
      }
      if (findClickable(/^x4$/i, chip)) {
        const liveChip = findSettingsChip() || chip;
        realClick(liveChip);
        await sleep(500);
      }
    };

    // Bảng VIDEO khác bảng ảnh (2 nút 16:9 | 9:16 có icon dính chữ, model riêng): dùng bộ cài đặt riêng của video
    const FV = globalThis.SuperToolFlowVideo;
    if (mode === 'video' && FV && FV.configureVideoPopover) {
      const res = await FV.configureVideoPopover({
        chip, fallbackPop: pop === document ? null : pop, model: modelName, aspectRatio: '9:16', settings: videoSettings, report: reportProgress
      });
      await closePopover();
      const chipNow = FV.readChip(findSettingsChip() || chip);
      if (chipNow.ratio && chipNow.ratio !== '9:16') reportProgress(`⚠️ Chip cài đặt vẫn báo tỉ lệ ${chipNow.ratio} (cần 9:16)`);
      if (chipNow.count && chipNow.count !== 1) reportProgress(`⚠️ Chip cài đặt vẫn báo số lượng x${chipNow.count} (cần x1)`);
      if (!res.modelOk && modelName) reportProgress(`⚠️ Chưa chọn được model video "${modelName}", Flow sẽ dùng model đang chọn`);
      return;
    }

    // Icon ligature names are glued to the label ("addDự án mới", "apps_spark_2Công cụ"), so never require a space before it
    const pick = async (label, regex) => {
      const el = findClickable(regex, chip, getPop());
      if (el) {
        el.click();
        reportProgress(`Cài đặt Flow (${mode}): ${label}`);
        await sleep(500);
        return true;
      }
      reportProgress(`⚠️ Cài đặt Flow (${mode}): không thấy "${label}"`);
      return false;
    };

    if (mode === 'image') {
      // Generating in the wrong mode would waste credits on a video, so this one is mandatory
      if (!(await pick('Hình ảnh', /(hình ảnh|images?)$/i))) {
        dumpFlowDom('Không chuyển được sang chế độ Hình ảnh');
        pressEscape();
        throw new Error('Không tìm thấy tab "Hình ảnh" trong cài đặt của Flow nên không thể tạo ảnh. Xem log dump giao diện phía trên.');
      }
    } else {
      if (!(await pick('Video', /videos?$/i))) {
        dumpFlowDom('Không chuyển được sang chế độ Video');
        pressEscape();
        throw new Error('Không tìm thấy tab "Video" trong cài đặt của Flow nên không thể tạo video. Xem log dump giao diện phía trên.');
      }
      await sleep(300);
      if (videoSettings && globalThis.SuperToolFlowVideo) {
        // Chế độ con theo tool: Khung hình (ảnh → video) hoặc Thành phần
        await globalThis.SuperToolFlowVideo.selectSubMode(getPop(), chip, videoSettings.mode || 'frames', reportProgress);
      } else {
      // Frames mode (ảnh → video): either an inline tab/button or inside a sub-mode dropdown
      const framesInline = findClickable(/(khung hình|frames?)$/i, chip, getPop());
      if (framesInline) {
        framesInline.click();
        reportProgress(`Cài đặt Flow (${mode}): Khung hình (ảnh → video)`);
        await sleep(500);
      } else {
        const modeDropdown = Array.from(getPop().querySelectorAll('button, [role="button"], [role="combobox"]')).filter(isVisible)
          .find(el => el !== chip && /(thành phần|ingredients|văn bản|text to video)/i.test(normText(el)));
        if (modeDropdown) {
          modeDropdown.click();
          await sleep(600);
          const framesOpt = Array.from(document.querySelectorAll('[role="option"], [role="menuitem"], [role="menuitemradio"], li, button, [role="button"]'))
            .filter(el => isVisible(el) && el !== modeDropdown && el !== chip && !el.contains(modeDropdown))
            .find(el => /(khung hình|frames?)/i.test(normText(el)) && normText(el).length <= 50);
          if (framesOpt) {
            framesOpt.click();
            reportProgress(`Cài đặt Flow (${mode}): đã chọn Khung hình (${normText(framesOpt).slice(0, 30)})`);
            await sleep(500);
          } else {
            pressEscape();
            await sleep(300);
          }
        }
      }
      }
    }

    // Model dropdown (shows e.g. "Nano Banana 3" or "Veo 3.1 - Fast") — set BEFORE ratio/x1 so a model switch cannot reset them
    if (modelName) {
      const want = normModel(modelName);
      const modelRe = mode === 'image' ? /nano|banana|imagen|gemini|veo/i : /veo|omni|gemini/i;
      const curPop = getPop();
      const trigger = Array.from(curPop.querySelectorAll('button, [role="button"], [role="combobox"]')).filter(isVisible)
        .find(el => el !== chip && modelRe.test(normText(el)) && !ASPECT_RATIO_RE.test(normText(el)));
      if (trigger && normModel(normText(trigger)).includes(want)) {
        reportProgress(`Model (${mode}) đã đúng: ${normText(trigger)}`);
      } else if (trigger) {
        const findModelOption = () => {
          const matches = Array.from(document.querySelectorAll('[role="option"], [role="menuitem"], [role="menuitemradio"], li, button, [role="button"]'))
            .filter(el => isVisible(el) && el !== trigger && el !== chip && !el.contains(trigger) && !trigger.contains(el))
            .filter(el => normModel(normText(el)).includes(want) && normText(el).length <= 120);
          return matches.filter(el => !matches.some(other => other !== el && el.contains(other)))[0] || null;
        };
        let option = null;
        for (const openMethod of ['click', 'real', 'trusted']) {
          if (openMethod === 'click') trigger.click();
          else if (openMethod === 'real') realClick(trigger);
          else await trustedClick(trigger);
          await sleep(700);
          option = findModelOption();
          if (option) break;
        }
        if (option) {
          option.click();
          reportProgress(`Đã chọn model (${mode}): ${normText(option)}`);
          await sleep(600);
        } else {
          reportProgress(`⚠️ Không thấy model "${modelName}" trong danh sách, giữ model hiện tại (${normText(trigger)})`);
          pressEscape();
          await sleep(400);
        }
      } else {
        reportProgress(`⚠️ Không thấy ô chọn model (${mode}) trong cài đặt`);
      }
    } else {
      reportProgress(`Model (${mode}): giữ model mặc định của Flow`);
    }

    await selectAspectRatio(getPop(), chip, mode, '9:16');
    await pick('Số lượng x1', /^x1$/i);

    // Độ phân giải + độ dài: chỉ có ở một số model (vd Omni 1.2 Flash), hiện sau khi đã chọn model
    if (mode === 'video' && videoSettings && globalThis.SuperToolFlowVideo) {
      await globalThis.SuperToolFlowVideo.applyAfterModel(getPop, chip, videoSettings, reportProgress);
    }

    await closePopover();
  } catch (e) {
    console.warn('[Google Flow] Lỗi cấu hình cài đặt:', e);
    reportProgress(`⚠️ Lỗi cấu hình cài đặt Flow (${mode}): ${e.message}`);
  }
}

// ---------------------------------------------------------------------------
// Picking images through Flow's picker dialog ("Chọn một hình ảnh khung" -> "Thêm vào câu lệnh")
// ---------------------------------------------------------------------------
const uploadedNames = new Set();

// Flow's image picker is not marked role="dialog": recognise it by its "Tìm kiếm thành phần" search box (only present
// while the picker is open) and take the big container around it.
function getDialogRoot() {
  const dlg = Array.from(document.querySelectorAll('[role="dialog"], [aria-modal="true"]')).find(isVisible);
  if (dlg) return dlg;

  const search = Array.from(document.querySelectorAll('input')).filter(isVisible)
    .find(i => /thành phần|ingredient/i.test(`${i.getAttribute('placeholder') || ''} ${i.getAttribute('aria-label') || ''}`));
  if (!search) return null;
  let el = search;
  for (let i = 0; i < 10 && el.parentElement; i++) {
    el = el.parentElement;
    const r = el.getBoundingClientRect();
    if (r.width >= 500 && r.height >= 300) return el;
  }
  return null;
}

// Close the picker dialog so it cannot block the prompt box
async function closePickerDialog() {
  pressEscape();
  await sleep(500);
  const dialog = getDialogRoot();
  if (dialog) {
    const closeBtn = Array.from(dialog.querySelectorAll('button, [role="button"]')).filter(isVisible)
      .find(b => /^(close|đóng)/i.test(normText(b)) || /close|đóng/i.test(b.getAttribute('aria-label') || ''));
    if (closeBtn) closeBtn.click();
    await sleep(500);
  }
}

// openFn opens the picker (clicks the start-frame slot, or the composer "+").
// Uploads the file (once per file name), selects it in the list and confirms with "Thêm vào câu lệnh".
async function uploadViaPicker(file, openFn, label) {
  const fileName = file.name;

  const attach = async input => {
    const dt = new DataTransfer();
    dt.items.add(file);
    input.files = dt.files;
    input.dispatchEvent(new Event('change', { bubbles: true }));
  };

  // Search inside the picker dialog when there is one: the project grid behind it also shows these file names
  const findItem = () => {
    const dialog = getDialogRoot();
    return Array.from((dialog || document).querySelectorAll('div, span, p, li, button')).filter(isVisible)
      .find(el => el.children.length === 0 && (el.textContent || '').includes(fileName)) || null;
  };

  const confirmPicked = async () => {
    let item = null;
    for (let i = 0; i < 20 && !item; i++) {
      await sleep(1000);
      item = findItem();
      // The picker may open on a different tab than the one holding the file: try "Tệp tải lên", then "Hình ảnh"
      if (!item && (i === 2 || i === 6)) {
        const dialog = getDialogRoot();
        const tab = dialog && findClickable(i === 2 ? /(tệp tải lên|uploads?)$/i : /hình ảnh$/i, null, dialog);
        if (tab) { tab.click(); await sleep(800); item = findItem(); }
      }
    }
    if (!item) {
      reportProgress(`${label}: ⚠️ không thấy file ${fileName} trong thư viện sau 20s (upload có thể chưa xong)`);
      return false;
    }

    // Selecting while Flow still shows "Đang tải lên" does nothing: wait for the upload to finish first
    for (let i = 0; i < 40; i++) {
      const dialog = getDialogRoot();
      const scopeText = (dialog ? normText(dialog) : document.body.innerText) || '';
      if (!/đang tải lên|uploading/i.test(scopeText) && !uploadPercentLabels().length) break;
      if (i === 0) reportProgress(`${label}: Flow đang tải ảnh lên, chờ xong...`);
      await sleep(1000);
    }
    item = findItem() || item; // the row may have been re-rendered after the upload

    reportProgress(`${label}: đã thấy ${fileName} trong thư viện, đang chọn...`);
    item.click();
    await sleep(1200);
    let addBtn = findClickable(/(thêm vào câu lệnh|add to prompt)/i);
    if (!addBtn) {
      // The ingredient picker adds the image as soon as it is clicked (no confirm button) and closes itself
      if (!document.contains(item) || !isVisible(item) || !getDialogRoot()) {
        reportProgress(`${label}: đã chọn ảnh (hộp thoại tự đóng, không cần nút xác nhận)`);
        return true;
      }
      reportProgress(`${label}: ⚠️ không thấy nút "Thêm vào câu lệnh" sau khi chọn ảnh`);
      return false;
    }
    addBtn.click();
    await sleep(1500);
    // The first click can be swallowed while the preview is still loading: retry once
    addBtn = findClickable(/(thêm vào câu lệnh|add to prompt)/i);
    if (addBtn) {
      (findItem() || item).click();
      await sleep(1000);
      (findClickable(/(thêm vào câu lệnh|add to prompt)/i) || addBtn).click();
      await sleep(1500);
    }
    const closed = !findClickable(/(thêm vào câu lệnh|add to prompt)/i);
    reportProgress(`${label}: ${closed ? 'đã thêm ảnh vào câu lệnh' : '⚠️ hộp thoại chọn ảnh vẫn còn mở'}`);
    return closed;
  };

  await openFn();
  await sleep(1200);

  // A file uploaded earlier in this job is already in the library ("Tệp tải lên" tab): just select it
  if (uploadedNames.has(fileName)) {
    const dialog = getDialogRoot();
    const tab = findClickable(/(tệp tải lên|uploads?)$/i, null, dialog || document);
    if (tab && dialog) { tab.click(); await sleep(800); }
    // Already in the library: never upload it a second time (that only creates duplicates)
    const ok = await confirmPicked();
    if (!ok) {
      dumpFlowDom('Không chọn được ảnh đã có trong thư viện');
      await closePickerDialog();
    }
    return ok;
  }

  let fileInput = document.querySelector('input[type="file"]');
  if (!fileInput) {
    const dialog = getDialogRoot();
    const scope = dialog || document;
    // Prefer the "Tải nội dung ..." button over the "Tệp tải lên" tab
    const upload = findClickable(/(tải nội dung|upload (content|file|image))/i, null, scope) ||
                   (dialog ? findClickable(/(tải.*lên|upload)/i, null, dialog) : null) ||
                   findClickable(/(thư viện|library|chọn tệp|choose file|browse)/i, null, scope);
    if (upload) {
      upload.click();
      await sleep(1200);
      fileInput = document.querySelector('input[type="file"]');
    }
  }
  reportProgress(`${label}: ${fileInput ? 'tìm thấy ô chọn tệp, đang tải ảnh lên' : '⚠️ chưa thấy ô chọn tệp'}`);

  if (fileInput) {
    await attach(fileInput);
    uploadedNames.add(fileName);
    if (await confirmPicked()) return true;
    reportProgress(`${label}: ⚠️ đã tải ảnh ${fileName} lên nhưng không chọn/thêm được vào câu lệnh`);
    dumpFlowDom('Kẹt ở hộp thoại chọn ảnh');
    await closePickerDialog();
    return false;
  }

  dumpFlowDom(`Không thấy ô chọn tệp ảnh (${label})`);
  await closePickerDialog();
  return false;
}

// Video (frames mode): the generated image goes into the "Bắt đầu" (start frame) slot
async function uploadStartFrame(file, sceneIndex) {
  return uploadViaPicker(file, async () => {
    const slot = findClickable(/(bắt đầu|start)$/i);
    if (!slot) throw new Error('Không thấy khung "Bắt đầu" trong chế độ Khung hình');
    slot.click();
  }, `Cảnh ${sceneIndex} (khung Bắt đầu)`);
}

// Image mode: paste the reference photos (like Ctrl+V). Flow puts pasted images into the project's media library
// without any upload dialog; they are then attached to the prompt through "Thêm thành phần" (addReferenceImage).
async function pasteUploadToLibrary(files, label) {
  const input = findPromptInput();
  if (!input || !files.length) return false;

  const pageHasAll = () => {
    const text = document.body.innerText || '';
    return files.every(f => text.includes(f.name));
  };
  const toPaste = files.filter(f => !uploadedNames.has(f.name));

  // Paste each photo only ONCE per job: a slow upload (card stuck at "99%") is not a failed one, and pasting again
  // only piles duplicates into the project library.
  if (toPaste.length) {
    const before = libraryCardCount();
    input.focus();
    const dt = new DataTransfer();
    toPaste.forEach(f => dt.items.add(f));
    input.dispatchEvent(new ClipboardEvent('paste', { clipboardData: dt, bubbles: true, cancelable: true }));

    // Did Flow take the paste? (new cards / upload progress / the names show up)
    let taken = false;
    for (let i = 0; i < 20 && !taken; i++) {
      await sleep(1000);
      taken = pageHasAll() || libraryUploading() || libraryCardCount() > before;
    }
    if (!taken) {
      reportProgress(`${label}: ⚠️ Flow không nhận ảnh dán vào, sẽ tải lên qua nút "+"`);
      return false;
    }
    toPaste.forEach(f => uploadedNames.add(f.name));
  }

  // Wait (generously: the network can be slow) until Flow has finished uploading and shows every name
  const ok = await waitForLibraryUploads(files, label);
  reportProgress(`${label}: ${toPaste.length ? `dán ${toPaste.length} ảnh tham chiếu vào Flow` : 'ảnh tham chiếu đã có trong dự án'} → ${ok ? 'đã vào thư viện của dự án' : '⚠️ vẫn chưa tải xong'}`);
  return ok;
}

// Number of media cards in the project grid (everything above the composer)
function libraryCardCount() {
  const input = findPromptInput();
  const top = input ? input.getBoundingClientRect().top - 60 : Infinity;
  return Array.from(document.querySelectorAll('img')).filter(isVisible)
    .filter(img => { const r = img.getBoundingClientRect(); return r.width >= 120 && r.bottom < top; }).length +
    uploadPercentLabels().length;
}

// "99%" style labels Flow puts on cards that are still uploading / rendering
function uploadPercentLabels() {
  return Array.from(document.querySelectorAll('span, div, p')).filter(el =>
    el.children.length === 0 && /^\d{1,3}\s?%$/.test((el.textContent || '').trim()) && isVisible(el));
}

function libraryUploading() {
  return /đang tải lên|uploading/i.test(document.body.innerText || '') || uploadPercentLabels().length > 0;
}

async function waitForLibraryUploads(files, label, maxSeconds = 180) {
  const hasAll = () => {
    const text = document.body.innerText || '';
    return files.every(f => text.includes(f.name));
  };
  for (let i = 0; i < maxSeconds; i++) {
    if (hasAll() && !libraryUploading()) return true;
    if (i > 0 && i % 20 === 0) reportProgress(`${label}: Flow vẫn đang tải ảnh tham chiếu lên (${i}s, mạng chậm?), tiếp tục chờ...`);
    await sleep(1000);
  }
  return hasAll() && !libraryUploading();
}

// Fallback: reference photos are added from the "+" button of the composer
async function addReferenceImage(file, sceneIndex) {
  return uploadViaPicker(file, async () => {
    const input = findPromptInput();
    const root = input ? getComposerRoot(input) : document;
    const composerButtons = Array.from(root.querySelectorAll('button, [role="button"]')).filter(isVisible);
    // Flow labels it "Thêm thành phần vào ô nhập câu lệnh" (add ingredient to the prompt box)
    const plus = composerButtons.find(b => /thêm thành phần|add (ingredient|media|reference)/i.test(`${b.getAttribute('aria-label') || ''} ${normText(b)}`)) ||
      composerButtons
      .find(b => {
        const t = `${b.getAttribute('aria-label') || ''} ${normText(b)}`;
        return !/\bx\d\s*$/i.test(normText(b)) &&
               !/tác nhân|agent|bắt đầu|kết thúc|hoán đổi|swap|xoá|xóa|clear|điều kiện|cài đặt/i.test(t);
      });
    if (!plus) throw new Error('Không thấy nút "+" để thêm ảnh tham chiếu (có thể Flow chưa ở chế độ Hình ảnh)');
    plus.click();
  }, `Cảnh ${sceneIndex} (ảnh tham chiếu ${file.name})`);
}

// ---------------------------------------------------------------------------
// Generation
// ---------------------------------------------------------------------------

// Snapshot of media currently on the page, so we can tell what a generation added.
function mediaSnapshot(kind) {
  return new Set(listMedia(kind).map(m => m.src));
}

function listMedia(kind) {
  if (kind === 'video') {
    // A finished video shows in the library grid only as a thumbnail card ("play_circle" + title), with no <video>
    // element until it is opened. Count both: real <video> elements and those cards.
    const realVideos = Array.from(document.querySelectorAll('video'))
      .map(el => ({ el, src: el.currentSrc || el.src || (el.querySelector('source') && el.querySelector('source').src) || '' }))
      .filter(m => m.src);
    const seen = new Map();
    const cards = Array.from(document.querySelectorAll('button, [role="button"]')).filter(isVisible)
      .filter(b => /^play_circle/i.test(normText(b)))
      .map(el => {
        const text = normText(el);
        const n = seen.get(text) || 0;
        seen.set(text, n + 1);
        return { el, src: `card:${text}#${n}`, isCard: true };
      });
    return [...realVideos, ...cards];
  }
  return Array.from(document.querySelectorAll('img'))
    .filter(img => {
      if (!isVisible(img) || !img.src || /avatar|profile/i.test(img.src)) return false;
      const w = img.naturalWidth || img.width, h = img.naturalHeight || img.height;
      return w >= 200 && h >= 200;
    })
    .map(el => ({ el, src: el.currentSrc || el.src }));
}

function newMedia(kind, snapshot) {
  return listMedia(kind).filter(m => !snapshot.has(m.src));
}

function isRenderInProgress() {
  if (document.querySelector('[role="progressbar"], .loading, .rendering')) return true;
  // Flow often shows a percentage on the card while rendering
  return Array.from(document.querySelectorAll('span, div, p')).some(el =>
    el.children.length === 0 && /^\d{1,3}\s?%$/.test((el.textContent || '').trim()));
}

async function waitForGenerationStart(kind, snapshot, seconds = 25, onTick) {
  for (let i = 0; i < seconds; i++) {
    await sleep(1000);
    if (onTick) onTick();
    if (isRenderInProgress() || newMedia(kind, snapshot).length > 0) return true;
  }
  return false;
}

async function waitForRender(kind, snapshot, label) {
  let waited = 0;
  const maxWait = 360000; // 6 mins
  const interval = 4000;
  const minWait = kind === 'image' ? 6000 : 8000;

  while (waited < maxWait) {
    await sleep(interval);
    waited += interval;

    if (waited % 16000 === 0) {
      reportProgress(`${label}: đang render ${kind === 'image' ? 'ảnh' : 'video'}... (${Math.round(waited / 1000)}s) — ${isRenderInProgress() ? 'Flow đang xử lý' : 'chưa thấy tiến trình'}`);
    }

    // Done only when NEW media appeared and nothing is rendering any more
    const fresh = newMedia(kind, snapshot);
    if (!isRenderInProgress() && fresh.length > 0 && waited >= minWait &&
        (kind === 'video' || fresh.every(m => m.el.complete))) {
      return;
    }
  }
  throw new Error(`${label}: hết thời gian chờ Flow render ${kind === 'image' ? 'ảnh' : 'video'} (${Math.round(maxWait / 1000)}s)`);
}

// Fill the prompt, press generate, make sure rendering really started, wait until it finishes.
// Returns the media snapshot taken just before generating.
async function submitPrompt(label, promptText, kind) {
  await dismissOverlays();
  const promptInput = findPromptInput();
  if (!promptInput) {
    dumpFlowDom('Không tìm thấy ô nhập prompt');
    throw new Error(`Không tìm thấy ô nhập prompt trên Google Flow (URL: ${location.href}). Có thể cần mở/tạo một project trước hoặc giao diện đã đổi.`);
  }
  setFlowPrompt(promptInput, promptText);
  reportProgress(`${label}: đã điền prompt (${promptText.length} ký tự)`);
  await sleep(1000);

  // A picker dialog left open would swallow the click on the generate button
  if (getDialogRoot()) {
    reportProgress(`${label}: đóng hộp thoại còn mở trước khi bấm tạo`);
    await closePickerDialog();
  }

  const snapshot = mediaSnapshot(kind);
  const currentPromptLength = () => {
    const el = findPromptInput();
    return el ? String(el.value || el.innerText || '').trim().length : 0;
  };

  // Flow re-renders the composer after typing, so the input captured above may be stale: always look the button up again.
  // The send button ("Bắt đầu tạo") stays disabled for a moment after typing, so wait for it to become enabled.
  const clickGenerate = async (mode) => {
    // Only the explicit "Bắt đầu tạo" button while waiting (never the generic right-most-icon guess)
    const findExplicit = () => Array.from(document.querySelectorAll('button, div[role="button"]'))
      .filter(b => isVisible(b) && !b.disabled && b.getAttribute('aria-disabled') !== 'true')
      .find(b => /bắt đầu tạo|start (creating|generating)|generate/i.test(`${b.getAttribute('aria-label') || ''} ${normText(b)}`)) || null;
    let btn = null;
    for (let i = 0; i < 15 && !btn; i++) {
      btn = findExplicit();
      if (!btn) await sleep(1000);
    }
    if (!btn) btn = findGenerateButton(findPromptInput());
    if (!btn) {
      reportProgress(`${label}: ⚠️ không thấy nút tạo sau 15s, thử nhấn Enter trong ô nhập`);
      const input = findPromptInput();
      if (input) {
        input.focus();
        for (const type of ['keydown', 'keypress', 'keyup']) {
          input.dispatchEvent(new KeyboardEvent(type, { key: 'Enter', code: 'Enter', keyCode: 13, which: 13, bubbles: true }));
        }
      }
      return;
    }
    reportProgress(`${label}: bấm nút "${(btn.getAttribute('aria-label') || btn.textContent || '').trim().slice(0, 40)}" (${mode === 'trusted' ? 'cú bấm thật qua trình duyệt' : 'bấm bằng script'})`);
    if (mode === 'trusted') {
      // Flow seems to ignore script-made clicks at times (isTrusted=false): send a real mouse click via the debugger API
      const ok = await trustedClick(btn);
      if (!ok) realClick(btn);
    } else {
      btn.click();
    }
  };

  // Texts visible before the click, so a toast/error that flashes up right after it can be reported
  const textsBefore = visibleLeafTexts();
  const newTextsSince = () => Array.from(visibleLeafTexts()).filter(t => !textsBefore.has(t)).slice(0, 6);
  let sawNewTexts = new Set();
  const noteNewTexts = () => newTextsSince().forEach(t => sawNewTexts.add(t));

  // Flow ignores some clicks, and not always the same kind (script clicks failed for the image step but worked for the video
  // step; real clicks worked once and failed once). Alternate between a real click and a script click, up to 5 attempts.
  // Stop as soon as it starts; if the prompt box was emptied the request was probably sent, so wait instead of clicking again.
  const MAX_ATTEMPTS = 5;
  let started = false;
  for (let attempt = 1; attempt <= MAX_ATTEMPTS && !started; attempt++) {
    if (attempt > 1) {
      if (currentPromptLength() <= 20) {
        reportProgress(`${label}: ô nhập đã trống (có thể đã gửi), chờ thêm tối đa 60s...`);
        for (let i = 0; i < 12 && !started; i++) {
          await sleep(5000);
          started = isRenderInProgress() || newMedia(kind, snapshot).length > 0;
        }
        break;
      }
      reportProgress(`${label}: Flow chưa bắt đầu, thử bấm lần ${attempt}/${MAX_ATTEMPTS}...`);
      await sleep(3000);
    }
    await clickGenerate(attempt % 2 === 1 ? 'trusted' : 'dom');
    if (attempt === 1) {
      // Screenshot shortly after the click: shows what Flow displays (toast, dialog...) if it then refuses to start
      await sleep(1500);
      requestScreenshot(`flow_${kind}_canh${scene_digit(label)}_sau_khi_bam`);
    }
    started = await waitForGenerationStart(kind, snapshot, 14, noteNewTexts);
  }
  if (!started) {
    // What changed on the page after the click, and what the send button looked like
    noteNewTexts();
    reportProgress(`🔍 ${label}: chữ mới xuất hiện sau khi bấm: ${Array.from(sawNewTexts).join(' ; ') || 'không có'} | ${describeGenerateButton()} | độ dài prompt trong ô: ${currentPromptLength()}`);
    dumpFlowDom(`Không thấy Flow bắt đầu tạo ${kind === 'image' ? 'ảnh' : 'video'}`);
    throw new Error(`${label}: đã bấm tạo nhưng Google Flow không bắt đầu render ${kind === 'image' ? 'ảnh' : 'video'} (không thấy tiến trình hay nội dung mới). Xem log dump giao diện phía trên.`);
  }
  await waitForRender(kind, snapshot, label);
  return snapshot;
}

function scene_digit(label) {
  const m = /\d+/.exec(label || '');
  return m ? m[0] : '0';
}

// Ask the extension to screenshot this tab; the server saves it under output/<product>/debug/<name>.png
function requestScreenshot(name) {
  try {
    chrome.runtime.sendMessage({ action: 'DEBUG_SCREENSHOT', name }, res => {
      void chrome.runtime.lastError;
      if (res && !res.ok) reportProgress(`⚠️ Không chụp được màn hình (${name}): ${res.error}`);
    });
  } catch (e) {}
}

// Visible short texts on the page (to spot a toast / error that appears after an action)
function visibleLeafTexts() {
  const out = new Set();
  for (const el of document.querySelectorAll('div, span, p, li')) {
    if (el.children.length !== 0 || !isVisible(el)) continue;
    const t = (el.textContent || '').replace(/\s+/g, ' ').trim();
    if (t.length >= 4 && t.length <= 160 && !/^\d{1,3}\s?%$/.test(t)) out.add(t);
  }
  return out;
}

// State of the "Bắt đầu tạo" button: disabled-looking buttons ignore every click
function describeGenerateButton() {
  const btn = Array.from(document.querySelectorAll('button, div[role="button"]')).filter(isVisible)
    .find(b => /bắt đầu tạo|start (creating|generating)|generate/i.test(`${b.getAttribute('aria-label') || ''} ${normText(b)}`));
  if (!btn) return 'không thấy nút "Bắt đầu tạo"';
  const cs = getComputedStyle(btn);
  return `nút tạo: disabled=${!!btn.disabled}, aria-disabled=${btn.getAttribute('aria-disabled')}, pointer-events=${cs.pointerEvents}, opacity=${cs.opacity}, class="${String(btn.className).slice(0, 60)}"`;
}

// Real mouse click at the element's centre, performed by the browser (chrome.debugger Input.dispatchMouseEvent) so it
// is a trusted event. Returns false if the extension could not do it (the caller falls back to script events).
async function trustedClick(el) {
  try {
    el.scrollIntoView({ block: 'center', inline: 'center' });
    await sleep(300);
    const r = el.getBoundingClientRect();
    const x = Math.round(r.left + r.width / 2);
    const y = Math.round(r.top + r.height / 2);
    return await new Promise(resolve => {
      chrome.runtime.sendMessage({ action: 'TRUSTED_CLICK', x, y }, res => {
        if (chrome.runtime.lastError) {
          reportProgress(`⚠️ Cú bấm thật thất bại: ${chrome.runtime.lastError.message}`);
          resolve(false);
        } else if (!res || !res.ok) {
          reportProgress(`⚠️ Cú bấm thật thất bại: ${(res && res.error) || 'không có phản hồi (extension chưa reload?)'}`);
          resolve(false);
        } else {
          resolve(true);
        }
      });
    });
  } catch (e) {
    reportProgress(`⚠️ Cú bấm thật thất bại: ${e.message}`);
    return false;
  }
}

// Full pointer/mouse sequence: some React buttons ignore a bare .click()
function realClick(el) {
  for (const type of ['pointerdown', 'mousedown', 'pointerup', 'mouseup', 'click']) {
    const Ctor = type.startsWith('pointer') ? PointerEvent : MouseEvent;
    el.dispatchEvent(new Ctor(type, { bubbles: true, cancelable: true, view: window, button: 0 }));
  }
}

// "Xoá câu lệnh" clears the prompt box (and whatever is attached to it)
async function clearComposer(label) {
  const btn = Array.from(document.querySelectorAll('button, [role="button"]')).filter(isVisible)
    .find(b => /xoá câu lệnh|xóa câu lệnh|clear (prompt|all)/i.test(`${b.getAttribute('aria-label') || ''} ${normText(b)}`));
  if (btn) {
    btn.click();
    reportProgress(`${label}: đã xoá khung nhập của cảnh trước`);
    await sleep(1000);
  }
}

// The attachment thumbnails of the composer: small images sitting just above the prompt box (inside the composer card).
// Counted before the prompt is typed, while the box is still small.
function composerThumbs() {
  const input = findPromptInput();
  if (!input) return [];
  const ir = input.getBoundingClientRect();
  return Array.from(document.querySelectorAll('img')).filter(isVisible).filter(img => {
    const r = img.getBoundingClientRect();
    return r.width >= 24 && r.width <= 160 &&
           r.bottom <= ir.top + 30 && r.top >= ir.top - 170 &&
           r.left >= ir.left - 30 && r.right <= ir.right + 30;
  });
}

// Remove attachments still sitting in the composer (e.g. the previous scene's start frame / newest image / video)
async function removeComposerAttachments(label) {
  for (let round = 0; round < 6; round++) {
    const thumbs = composerThumbs();
    if (!thumbs.length) return;
    let removed = false;
    for (const thumb of thumbs) {
      let el = thumb;
      for (let i = 0; i < 4 && el.parentElement && !removed; i++) {
        el = el.parentElement;
        const rm = Array.from(el.querySelectorAll('button, [role="button"]')).filter(isVisible)
          .find(b => /xoá|xóa|remove|delete|close|cancel|^clear$/i.test(`${b.getAttribute('aria-label') || ''} ${normText(b)}`) &&
                     !/câu lệnh/i.test(`${b.getAttribute('aria-label') || ''} ${normText(b)}`));
        if (rm) { rm.click(); removed = true; }
      }
      if (removed) break;
    }
    if (!removed) {
      reportProgress(`${label}: ⚠️ còn ${thumbs.length} ảnh trong khung nhập nhưng không tìm thấy nút gỡ`);
      return;
    }
    await sleep(700);
  }
}

// Attach the product + model photos to the prompt box and VERIFY that exactly those are attached.
async function ensureReferencesAttached(sceneIndex, refFiles, label) {
  if (!refFiles.length) return true;
  for (let attempt = 1; attempt <= 3; attempt++) {
    await clearComposer(label);
    await removeComposerAttachments(label);

    // Paste puts the photos into the project library (no upload dialog); then attach each one to the prompt
    await pasteUploadToLibrary(refFiles, label);
    for (const file of refFiles) {
      try {
        await addReferenceImage(file, sceneIndex);
      } catch (e) {
        reportProgress(`${label}: ⚠️ không thêm được ảnh tham chiếu ${file.name}: ${e.message}`);
      }
    }
    // The composer chips load their thumbnails a little after being added: give them time before judging
    let n = 0;
    for (let i = 0; i < 30; i++) {
      await sleep(1000);
      n = composerThumbs().length;
      if (n >= refFiles.length) break;
    }
    reportProgress(`${label}: khung nhập có ${n}/${refFiles.length} ảnh đính kèm (lần thử ${attempt}/3)`);
    if (n === refFiles.length) return true;
    // Still uploading: wait for it instead of starting over (starting over would upload the photos again)
    await waitForLibraryUploads(refFiles, label);
  }
  return false;
}

// Video step: put the NEWEST image of the project library into the "Bắt đầu" slot.
// The picker lists the project's images newest-first; the right pane previews the highlighted one, so the choice is
// verified against the generated image's id (taken from its flow-content.google/image/<id> URL).
async function selectNewestImageAsStartFrame(image, label) {
  const slot = findClickable(/(bắt đầu|start)$/i);
  if (!slot) throw new Error('Không thấy khung "Bắt đầu" trong chế độ Khung hình');
  slot.click();
  await sleep(1500);

  const dialog = getDialogRoot();
  if (!dialog) {
    reportProgress(`${label}: không thấy hộp thoại chọn ảnh khung`);
    return false;
  }
  const imagesTab = findClickable(/hình ảnh$/i, null, dialog);
  if (imagesTab) { imagesTab.click(); await sleep(1000); }

  const idMatch = /\/image\/([0-9a-f-]{20,})/i.exec(image.url || '');
  const wantedId = idMatch ? idMatch[1] : null;

  const thumbs = () => Array.from(dialog.querySelectorAll('img')).filter(isVisible)
    .filter(i => { const w = i.getBoundingClientRect().width; return w >= 24 && w <= 140; })
    .sort((a, b) => a.getBoundingClientRect().top - b.getBoundingClientRect().top || a.getBoundingClientRect().left - b.getBoundingClientRect().left);
  const previewSrc = () => {
    const big = Array.from(dialog.querySelectorAll('img')).filter(isVisible)
      .filter(i => i.getBoundingClientRect().width > 200)
      .sort((a, b) => b.getBoundingClientRect().width - a.getBoundingClientRect().width)[0];
    return big ? (big.currentSrc || big.src) : '';
  };

  // Never guess: the start frame must be THE image just generated, not the model/product photo that also sits in the library.
  const rows = thumbs().map(img => {
    const row = img.closest('[role="option"], [role="button"], button, li') || img.parentElement;
    return { row, text: normText(row), src: img.currentSrc || img.src || '' };
  });
  const titleKey = (image.title || '').slice(0, 25).trim();
  let pick = null;
  let how = '';
  if (wantedId) {
    pick = rows.find(r => r.src.includes(wantedId)) || null;
    if (pick) how = 'khớp ID của ảnh vừa tạo';
  }
  if (!pick && titleKey.length >= 6) {
    pick = rows.find(r => r.text.includes(titleKey)) || null;
    if (pick) how = `khớp tên "${titleKey}"`;
  }
  // Scene 1 only: the library then holds just the two uploaded references (ugc_*) and the new image
  if (!pick && image.allowGuess) {
    pick = rows.find(r => !/ugc_/i.test(r.text)) || null;
    if (pick) how = 'ảnh đầu tiên không phải ảnh tham chiếu (ugc_*)';
  }
  if (!pick) {
    reportProgress(`${label}: không nhận ra ảnh vừa tạo trong thư viện (ID=${wantedId ? 'có' : 'không'}, tên="${titleKey}", ${rows.length} ảnh trong danh sách), sẽ tải đúng ảnh lên thay thế`);
    await closePickerDialog();
    return false;
  }
  pick.row.click();
  await sleep(1500);
  reportProgress(`${label}: đã chọn ảnh vừa tạo trong thư viện (${how})`);
  const chosen = true;

  const addBtn = findClickable(/(thêm vào câu lệnh|add to prompt)/i);
  if (addBtn) {
    addBtn.click();
    await sleep(1500);
  }
  if (getDialogRoot()) {
    reportProgress(`${label}: ⚠️ hộp thoại chọn ảnh vẫn còn mở sau khi chọn`);
    await closePickerDialog();
    return false;
  }
  reportProgress(`${label}: đã gắn ảnh vào khung "Bắt đầu"`);
  return true;
}

function fetchImageViaBackground(url) {
  return new Promise(resolve => {
    try {
      chrome.runtime.sendMessage({ action: 'FETCH_IMAGE_BASE64', url }, res => {
        if (chrome.runtime.lastError) {
          reportProgress(`⚠️ Nhờ extension tải ảnh thất bại: ${chrome.runtime.lastError.message}`);
          resolve(null);
        } else if (!res || !res.base64) {
          reportProgress(`⚠️ Extension không tải được ảnh: ${(res && res.error) || 'không có phản hồi (extension chưa reload?)'}`);
          resolve(null);
        } else {
          resolve(res.base64);
        }
      });
    } catch (e) {
      reportProgress(`⚠️ Không gọi được extension để tải ảnh: ${e.message}`);
      resolve(null);
    }
  });
}

// Step 1: still image from image_prompt, with the product/reviewer photos as references
async function generateSceneImage(scene, refFiles) {
  const label = `Cảnh ${scene.index} (ảnh)`;
  await dismissOverlays();
  // Leftovers of the previous scene (prompt, start frame, ingredients) must not leak into this generation
  await clearComposer(label);

  // EVERY image prompt must carry exactly the product photo + the model photo, nothing else
  const refsOk = await ensureReferencesAttached(scene.index, refFiles, label);
  const attached = refsOk ? refFiles.length : 0;
  if (refFiles.length > 0 && !refsOk) {
    dumpFlowDom('Khung nhập không có đúng ảnh sản phẩm + người mẫu');
    throw new Error(`${label}: không đính kèm đúng ${refFiles.length} ảnh tham chiếu (sản phẩm + người mẫu) vào khung nhập sau 3 lần thử. Dừng để không tạo ảnh sai sản phẩm/nhân vật.`);
  }

  // B-roll scenes (kind 'broll') show only the product: no person even if a reviewer photo is attached
  const prompt = attached === 0 ? scene.imagePrompt
    : scene.kind === 'broll'
      ? `${scene.imagePrompt} Use the attached product reference photo: keep the exact same product. The whole product is fully visible inside the frame with space around it (no macro, no close-up crop). No people in the image (ignore any person photo attached).`
      : `${scene.imagePrompt} Use the attached reference photos: keep the exact same person (face, hair, body) and the exact same product.`;
  const snapshot = await submitPrompt(label, prompt, 'image');

  // Take the newest large image Flow produced
  const fresh = newMedia('image', snapshot)
    .sort((a, b) => (b.el.naturalWidth * b.el.naturalHeight) - (a.el.naturalWidth * a.el.naturalHeight));
  const target = fresh[0];
  if (!target) throw new Error(`${label}: không tìm thấy ảnh Flow vừa tạo`);
  reportProgress(`${label}: ảnh ${target.el.naturalWidth}x${target.el.naturalHeight}`);

  // flow-content.google blocks in-page fetch (CORS); the extension's service worker has host permission, so ask it first
  let base64 = await fetchImageViaBackground(target.src);
  if (!base64) {
    try {
      const resp = await fetch(target.src, { credentials: 'include' });
      base64 = await blobToBase64(await resp.blob());
    } catch (e) {
      try {
        const canvas = document.createElement('canvas');
        canvas.width = target.el.naturalWidth;
        canvas.height = target.el.naturalHeight;
        canvas.getContext('2d').drawImage(target.el, 0, 0);
        base64 = canvas.toDataURL('image/png').split(',')[1];
      } catch (e2) {
        // tainted canvas
      }
    }
  }
  if (!base64) {
    throw new Error(`${label}: không đọc được dữ liệu ảnh Flow vừa tạo (CORS). URL: ${target.src.slice(0, 80)}`);
  }

  // The video must come from a vertical 9:16 start frame
  const dims = await new Promise(resolve => {
    const probe = new Image();
    probe.onload = () => resolve({ w: probe.naturalWidth, h: probe.naturalHeight });
    probe.onerror = () => resolve(null);
    probe.src = `data:image/png;base64,${base64}`;
  });
  if (dims) {
    reportProgress(`${label}: ảnh thật ${dims.w}x${dims.h}`);
    if (dims.w > dims.h) {
      throw new Error(`${label}: Flow tạo ra ảnh NGANG (${dims.w}x${dims.h}) thay vì dọc 9:16. Kiểm tra tỉ lệ 9:16 trong cài đặt chế độ Hình ảnh.`);
    }
  }
  return { base64, url: target.src, title: cardTitle(target.el) };
}

// Name Flow gave the new image (shown on its card in the library grid), used later to find it in the picker.
// Card text starts with icon ligatures glued to the title ("favoritemore_vertimageWoman holding...").
function cardTitle(imgEl) {
  let el = imgEl;
  for (let i = 0; i < 7 && el.parentElement; i++) {
    el = el.parentElement;
    const t = normText(el);
    if (t && t.length <= 160) {
      return t.replace(/^((favorite|more_vert|play_circle|image|videocam|content_copy|download|replay|edit)\s*)+/i, '').trim().slice(0, 40);
    }
  }
  return '';
}

// Step 2: video from the generated image (start frame) + flow_prompt_text (Vietnamese dialogue)
// isFirst: first scene of this job (a resumed job can start at scene 2-4 in a fresh project)
async function generateSceneVideo(scene, image, isFirst, videoSettings = {}) {
  const label = `Cảnh ${scene.index} (video)`;
  await dismissOverlays();

  // The previous scene's start frame may still be attached: reset the composer first
  await clearComposer(label);

  // Thẻ % đang có trước khi gắn ảnh không phải ảnh của cảnh này
  const FV = globalThis.SuperToolFlowVideo;
  const uploadSnap = FV && FV.uploadSnapshot ? FV.uploadSnapshot() : new Set();
  // Ảnh hiện trong khung ngay khi dán nhưng Flow còn đang tải lên ("6%"): bấm tạo lúc đó sẽ "Không thành công"
  const ensureUploaded = async (appearSeconds = 4) => {
    if (!FV || !FV.waitForUploads) return;
    if (!(await FV.waitForUploads({ snapshot: uploadSnap, label, report: reportProgress, maxSeconds: 240, appearSeconds }))) {
      throw new Error(`${label}: Flow tải ảnh lên quá 240 giây vẫn chưa xong (mạng chậm?). Dừng để không bấm tạo khi ảnh chưa lên đủ.`);
    }
  };

  // Chế độ Thành phần: ảnh của cảnh được đính kèm vào khung nhập như 1 thành phần (không có khung "Bắt đầu")
  if (videoSettings.mode === 'ingredients') {
    const file = base64ToFile(image.base64, `ugc_${Date.now()}_scene_0${scene.index}.png`, 'image/png');
    if (!(await ensureReferencesAttached(scene.index, [file], label))) {
      dumpFlowDom(`Không gắn được ảnh cảnh làm thành phần (${label})`);
      throw new Error(`${label}: không gắn được ảnh của cảnh làm thành phần. Dừng để không tạo video chỉ từ prompt.`);
    }
    await ensureUploaded();
    const snap = await submitPrompt(label, scene.videoPrompt, 'video');
    return extractRenderedVideo(snap, label);
  }

  // The image Flow just generated is already in the project library: pick the newest one instead of re-uploading it.
  // An image from an earlier run is not in this project: it is uploaded.
  let framed = false;
  if (!image.fromEarlierRun) {
    try {
      framed = await selectNewestImageAsStartFrame({ ...image, allowGuess: isFirst }, label);
    } catch (e) {
      reportProgress(`${label}: ⚠️ chọn ảnh mới nhất trong thư viện thất bại: ${e.message}`);
    }
  }
  if (!framed) {
    reportProgress(`${label}: ${image.fromEarlierRun ? 'dùng ảnh của lần chạy trước' : 'không chọn được ảnh mới nhất trong thư viện'}, tải ảnh lên làm khung "Bắt đầu"`);
    const file = base64ToFile(image.base64, `ugc_${Date.now()}_scene_0${scene.index}.png`, 'image/png');
    if (!(await uploadStartFrame(file, scene.index))) {
      throw new Error(`${label}: không gắn được ảnh vừa tạo vào khung "Bắt đầu" (xem log phía trên). Dừng để không tạo video chỉ từ prompt.`);
    }
  }
  await ensureUploaded(framed ? 2 : 4);

  const snapshot = await submitPrompt(label, scene.videoPrompt, 'video');
  return extractRenderedVideo(snapshot, label);
}

// The new video only exists as a thumbnail card: open it and read the <video> that appears in the viewer.
async function openCardAndReadVideo(card, label) {
  // Click the thumbnail itself (the label button sits on top of it); the click bubbles up to the card
  let target = card.el;
  let up = card.el;
  for (let i = 0; i < 5 && up.parentElement; i++) {
    up = up.parentElement;
    const thumb = up.querySelector('img');
    if (thumb && isVisible(thumb)) { target = thumb; break; }
  }
  const openedAt = Date.now();
  target.scrollIntoView({ block: 'center' });
  await sleep(400);
  target.click();
  reportProgress(`${label}: đã mở video mới trong thư viện để lấy file`);

  // Screenshot while the viewer is open (the request is queued in the extension, so ask early)
  await sleep(2500);
  requestScreenshot('flow_video_viewer');

  // Any <video> element, visible or not (the player may keep it hidden until played)
  const findVideoSrc = () => {
    for (const v of document.querySelectorAll('video')) {
      const s = v.currentSrc || v.src || (v.querySelector('source') && v.querySelector('source').src);
      if (s) return s;
    }
    return '';
  };
  // Video URLs the tab actually requested over the network (recorded by the extension)
  const requestedMediaUrls = () => new Promise(resolve => {
    try {
      chrome.runtime.sendMessage({ action: 'GET_MEDIA_URLS', since: openedAt }, res => {
        void chrome.runtime.lastError;
        resolve((res && res.urls) || []);
      });
    } catch (e) {
      resolve([]);
    }
  });

  let src = '';
  let playPressed = false;
  for (let i = 0; i < 25 && !src; i++) {
    src = findVideoSrc();
    if (!src || /^blob:/i.test(src)) {
      const urls = await requestedMediaUrls();
      if (urls.length) src = urls[urls.length - 1];
    }
    // Some players only load the file once played
    if (!src && i === 4 && !playPressed) {
      const play = findClickable(/^(phát|play)\b/i) ||
        Array.from(document.querySelectorAll('button, [role="button"]')).filter(isVisible)
          .find(b => /^(phát|play)$/i.test((b.getAttribute('aria-label') || '').trim()));
      if (play) { play.click(); playPressed = true; reportProgress(`${label}: bấm Phát để video tải xuống`); }
    }
    if (!src) await sleep(1000);
  }
  if (!src) {
    const seen = await requestedMediaUrls();
    dumpFlowDom(`${label}: mở video nhưng không lấy được đường dẫn video`);
    reportProgress(`${label}: yêu cầu mạng đã ghi nhận: ${seen.length ? seen.map(u => u.slice(0, 70)).join(' ; ') : 'không có'}`);
    await leaveVideoViewer(label);
    throw new Error(`${label}: mở video mới trong Flow nhưng không tìm thấy đường dẫn video để tải về.`);
  }
  reportProgress(`${label}: đã thấy video (${src.slice(0, 70)}...)`);

  let base64 = null;
  if (/^blob:/i.test(src)) {
    try { base64 = await blobToBase64(await (await fetch(src)).blob()); } catch (e) {}
  }
  if (!base64) base64 = await fetchImageViaBackground(src);
  if (!base64) {
    try { base64 = await blobToBase64(await (await fetch(src, { credentials: 'include' })).blob()); } catch (e) {}
  }

  await leaveVideoViewer(label);

  if (!base64) {
    throw new Error(`${label}: không tải được file video từ Flow (${src.slice(0, 80)})`);
  }
  return { base64, url: src };
}

// The viewer is a separate page (.../edit/<id>) inside the single-page app: go back to the project grid so the
// composer is available for the next scene.
async function leaveVideoViewer(label) {
  for (let attempt = 0; attempt < 3 && /\/edit\//.test(location.pathname); attempt++) {
    const back = Array.from(document.querySelectorAll('button, [role="button"]')).filter(isVisible)
      .find(b => /quay lại|go back|^back$/i.test(`${b.getAttribute('aria-label') || ''} ${normText(b)}`));
    if (back) back.click();
    else if (attempt === 2) history.back();
    else pressEscape();
    await sleep(1500);
  }
  if (/\/edit\//.test(location.pathname)) history.back();
  for (let i = 0; i < 8 && /\/edit\//.test(location.pathname); i++) await sleep(500);
  reportProgress(`${label}: ${/\/edit\//.test(location.pathname) ? '⚠️ vẫn đang ở trang xem video' : 'đã quay lại trang dự án'}`);
  await sleep(800);
}

async function extractRenderedVideo(snapshot, label) {
  const fresh = newMedia('video', snapshot);
  const realVideos = fresh.filter(m => !m.isCard);
  const cards = fresh.filter(m => m.isCard);
  const src = realVideos.length ? realVideos[realVideos.length - 1].src : null;

  if (!src && cards.length) {
    return openCardAndReadVideo(cards[0], label);
  }

  if (!src) {
    // Look for download link
    const downloadA = document.querySelector('a[download], a[href*=".mp4"]');
    if (downloadA && downloadA.href) {
      return { url: downloadA.href };
    }
    throw new Error(`${label}: không tìm thấy link video đã render trên Google Flow`);
  }

  // Try to convert to base64
  try {
    const resp = await fetch(src);
    return { base64: await blobToBase64(await resp.blob()), url: src };
  } catch (e) {
    // Fallback: return raw URL if CORS blocks in-page fetch
    return { url: src, base64: null };
  }
}

})();
