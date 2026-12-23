// Tính năng Video Sale: Google Flow tạo ảnh (gộp từ tool-ai-sale/chrome_extension/content_flow.js) — bọc trong IIFE để không trùng tên biến với script của tính năng còn lại
(() => {
// Google Flow Ultra Automation Content Script for Tool AI Sale
// Step 3: Generate 1 showroom base image from reference product photo
// Step 4: Generate 3 video clips using the same base image as start frame + motion prompt JSON

const SELECTORS = {
  // Common action buttons & tabs
  projectsTab: /(?:^[a-z0-9_]+\s*)?(dự án|projects)$/i,
  quickWorkflowsTab: /(quy trình nhanh|quick workflows?|học viện|academy)/i,
  newProject: /(dự án mới|new project|tạo dự án|create project)/i,
  imageTab: /(hình ảnh|image)$/i,
  videoTab: /(video)$/i,
  framesMode: /(khung hình|frames)/i,
  videoSubModeTrigger: /(thành phần|ingredients|khung hình|frames|văn bản sang video|text to video)/i,
  anyAspectRatio: /(?:^|[^\d])(\d{1,2}:\d{1,2})(?:[^\d]|$)/,
  aspectRatio9_16: /(?:^|[^\d])9:16(?:[^\d]|$)/,
  aspectRatio16_9: /(?:^|[^\d])16:9(?:[^\d]|$)/,
  countX1: /^x1$/i,
  countX4: /^x4$/i,
  startFrameSlot: /(bắt đầu|start)$/i,
  addToPrompt: /(thêm vào câu lệnh|add to prompt)/i,
  generateButton: /bắt đầu tạo|start (creating|generating)|generate|create|submit|gửi/i,
  closeDialog: /^(close|đóng)/i,
  playButton: /^(phát|play)\b/i,
  backButton: /quay lại|go back|^back$/i,
  uploadTab: /(tệp tải lên|uploads?)$/i,
  // Specific error phrases: differentiate true policy violations from transient errors (overload, generation failure, retry button)
  policyViolation: /vi phạm (chính sách|nguyên tắc|tiêu chuẩn)|policy\s*violation|violated\s*(our\s*)?(policy|terms|guidelines)|safety\s*guidelines|tiêu chuẩn cộng đồng|inappropriate content/i,
  transientError: /quá tải|overloaded|high demand|capacity|không thể tạo|couldn['’]?t generate|unable to generate|generation failed|thất bại|không thành công|đã xảy ra lỗi|something went wrong|vui lòng thử lại|please try again|lỗi kết nối|network error|server error/i,
  policyOrOverload: /vi phạm (chính sách|nguyên tắc|tiêu chuẩn)|policy|violat|quá tải|overloaded|high demand|không thể tạo|couldn['’]?t generate|unable to generate|generation failed|thất bại|không thành công|đã xảy ra lỗi|something went wrong|thử lại/i
};

chrome.runtime.onMessage.addListener((request, sender, sendResponse) => {
  if (request.action === 'EXECUTE_FLOW_IMAGE') {
    sendResponse({ success: true, started: true });
    handleFlowImageExecution(request.payload)
      .then(data => {
        chrome.runtime.sendMessage({
          action: 'FLOW_IMAGE_JOB_DONE',
          jobId: request.payload.jobId,
          productId: request.payload.productId,
          data
        });
      })
      .catch(err => {
        chrome.runtime.sendMessage({
          action: 'FLOW_IMAGE_JOB_ERROR',
          jobId: request.payload.jobId,
          productId: request.payload.productId,
          error: err.message
        });
      });
    return true;
  }

  if (request.action === 'EXECUTE_FLOW_VIDEO') {
    sendResponse({ success: true, started: true });
    handleFlowVideoExecution(request.payload)
      .then(data => {
        chrome.runtime.sendMessage({
          action: 'FLOW_VIDEO_JOB_DONE',
          jobId: request.payload.jobId,
          productId: request.payload.productId,
          data
        });
      })
      .catch(err => {
        chrome.runtime.sendMessage({
          action: 'FLOW_VIDEO_JOB_ERROR',
          jobId: request.payload.jobId,
          productId: request.payload.productId,
          error: err.message
        });
      });
    return true;
  }

  if (request.action === 'CLEAR_FLOW_CACHE') {
    clearFlowCache()
      .then(() => sendResponse({ success: true }))
      .catch(err => sendResponse({ success: false, error: err.message }));
    return true;
  }

  if (request.action === 'ABORT_JOB') {
    window.__TOOL_AI_SALE_ABORTED = true;
    sendResponse({ aborted: true });
    return true;
  }
});

function reportProgress(text) {
  console.log(`[Google Flow] ${text}`);
  try {
    chrome.runtime.sendMessage({ action: 'JOB_PROGRESS', text: `[Google Flow] ${text}` });
  } catch (e) {}
}

const normText = el => (el.textContent || '').replace(/\s+/g, ' ').trim();
const normModel = s => (s || '').toLowerCase().replace(/[^a-z0-9]/g, '');

function isVisible(el) {
  if (!el) return false;
  const r = el.getBoundingClientRect();
  return r.width > 0 && r.height > 0;
}

const CLICKABLE_SEL = 'button, [role="button"], [role="tab"], [role="option"], [role="radio"], [role="menuitem"], [role="menuitemradio"], [role="combobox"], li';

function escapeRegExp(s) {
  return String(s || '').replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function isExcludedEl(el, exclude) {
  if (!exclude) return false;
  return el === exclude || (typeof exclude.contains === 'function' && exclude.contains(el));
}

function findClickable(regex, exclude, root) {
  return Array.from((root || document).querySelectorAll(CLICKABLE_SEL))
    .filter(isVisible)
    .find(el => !isExcludedEl(el, exclude) && regex.test(normText(el))) || null;
}

function dispatchPointerClick(el) {
  if (!el) return;
  try {
    if (typeof el.scrollIntoView === 'function') el.scrollIntoView({ block: 'nearest' });
  } catch (e) {}
  try {
    const r = el.getBoundingClientRect();
    const opts = {
      bubbles: true,
      cancelable: true,
      view: window,
      clientX: Math.round(r.left + r.width / 2),
      clientY: Math.round(r.top + r.height / 2),
      button: 0
    };
    if (typeof PointerEvent === 'function') {
      el.dispatchEvent(new PointerEvent('pointerdown', { ...opts, pointerId: 1, isPrimary: true }));
    }
    el.dispatchEvent(new MouseEvent('mousedown', opts));
    if (typeof PointerEvent === 'function') {
      el.dispatchEvent(new PointerEvent('pointerup', { ...opts, pointerId: 1, isPrimary: true }));
    }
    el.dispatchEvent(new MouseEvent('mouseup', opts));
  } catch (e) {}
}

function pressEscape() {
  document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', code: 'Escape', keyCode: 27, bubbles: true }));
}

function base64ToFile(base64, name, mime) {
  const clean = (base64 || '').replace(/^data:[^;]+;base64,/, '').trim();
  const bin = atob(clean);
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

// ---------------------------------------------------------------------------
// Cache Management: Clear Flow Local Storage, Session Storage & Cookies
// ---------------------------------------------------------------------------
let lastFlowCacheClear = 0;
async function clearFlowCache() {
  // Several catch layers report the same failure: clear once, not 2-4 times in a row
  if (Date.now() - lastFlowCacheClear < 10000) return;
  lastFlowCacheClear = Date.now();
  reportProgress('🧹 Đang xóa toàn bộ bộ nhớ đệm của Google Flow (cache, localStorage, sessionStorage, cookies, IndexedDB; giữ cookie đăng nhập)...');
  try {
    localStorage.clear();
    console.log('[Google Flow] Đã xóa localStorage');
  } catch (e) {
    console.warn('[Google Flow] Lỗi xóa localStorage:', e.message);
  }

  try {
    sessionStorage.clear();
    console.log('[Google Flow] Đã xóa sessionStorage');
  } catch (e) {
    console.warn('[Google Flow] Lỗi xóa sessionStorage:', e.message);
  }

  try {
    // Clear page document cookies (preserve Google session/auth cookies)
    const cookies = document.cookie.split(";");
    for (let c of cookies) {
      const eqPos = c.indexOf("=");
      const name = eqPos > -1 ? c.substr(0, eqPos).trim() : c.trim();
      if (name && !/auth|account|login|user|session|token|sid|hsid|ssid|apisid|sapisid|__secure/i.test(name)) {
        document.cookie = `${name}=;expires=Thu, 01 Jan 1970 00:00:00 GMT;path=/;`;
        document.cookie = `${name}=;expires=Thu, 01 Jan 1970 00:00:00 GMT;path=/;domain=${window.location.hostname};`;
        document.cookie = `${name}=;expires=Thu, 01 Jan 1970 00:00:00 GMT;path=/;domain=.labs.google;`;
      }
    }
    console.log('[Google Flow] Đã xóa document.cookie');
  } catch (e) {
    console.warn('[Google Flow] Lỗi xóa document.cookie:', e.message);
  }

  try {
    // Clear non-auth IndexedDB databases
    if (window.indexedDB && indexedDB.databases) {
      const dbs = await indexedDB.databases();
      for (const db of dbs) {
        if (db.name && !db.name.includes('account') && !db.name.includes('auth')) {
          indexedDB.deleteDatabase(db.name);
          console.log(`[Google Flow] Đã xóa IndexedDB: ${db.name}`);
        }
      }
    }
  } catch (e) {}

  try {
    // Cache Storage của trang
    if (window.caches && caches.keys) {
      for (const k of await caches.keys()) await caches.delete(k);
    }
  } catch (e) {}

  // Request background to clear cookies via chrome.cookies
  try {
    await new Promise(resolve => {
      chrome.runtime.sendMessage({ action: 'CLEAR_FLOW_COOKIES' }, () => resolve());
    });
  } catch (e) {}

  reportProgress('✓ Đã dọn sạch bộ nhớ đệm của Google Flow.');
}

// ---------------------------------------------------------------------------
// Step 3 Execution: Flow Showroom Image Generation
// ---------------------------------------------------------------------------
let currentBaseImage = null; // cached base image info across Step 3 and Step 4 in same project

async function handleFlowImageExecution(payload) {
  try {
    reportProgress(`Bắt đầu tạo ảnh nhân vật + sản phẩm cho "${payload.productName}"...`);
    await checkLoginFlow();

    await dismissOverlays();
    await ensureInProject(payload.productName);
    await dismissOverlays();

    reportProgress('Đang cấu hình cài đặt chế độ Hình ảnh...');
    await configureFlowSettings('image', payload.imageModel, payload.aspectRatio || '9:16');

    // Attach product reference image
    const refFile = base64ToFile(payload.referenceImage.base64, payload.referenceImage.name, payload.referenceImage.mimeType);
    refFile.diskPath = payload.referenceImage.path; // used only if pasting fails and the picker must upload it
    const attached = await ensureReferencesAttached(1, [refFile], 'Tạo ảnh showroom');
    if (!attached) {
      throw new Error('Không đính kèm được ảnh sản phẩm tham chiếu vào khung nhập.');
    }

    // Submit showroom prompt
    const snapshot = await submitPrompt('Tạo ảnh showroom', payload.promptText, 'image');

    // Find generated image
    const fresh = newMedia('image', snapshot)
      .sort((a, b) => (b.el.naturalWidth * b.el.naturalHeight) - (a.el.naturalWidth * a.el.naturalHeight));
    const target = fresh[0];
    if (!target) throw new Error('Không tìm thấy ảnh showroom Flow vừa tạo.');

    // The tile shows a small preview (e.g. a 286x512 WebP): fetch the full-resolution image instead, or the video
    // AI gets a product only a few dozen pixels wide and redraws it
    const best = await fetchFullResImage(target.el, 'Ảnh showroom');
    let base64 = best && best.base64;
    if (!base64) {
      throw new Error(`Không đọc được dữ liệu ảnh base_image từ Flow: ${target.src}`);
    }

    // Verify vertical aspect ratio if 9:16
    if (payload.aspectRatio === '9:16') {
      const dims = await new Promise(resolve => {
        const img = new Image();
        img.onload = () => resolve({ w: img.naturalWidth, h: img.naturalHeight });
        img.onerror = () => resolve(null);
        img.src = `data:image/png;base64,${base64}`;
      });
      if (dims && dims.w > dims.h) {
        reportProgress(`⚠️ Cảnh báo: Kích thước ảnh ${dims.w}x${dims.h} (ngang). Đảm bảo chọn đúng tỉ lệ 9:16.`);
      }
    }

    currentBaseImage = {
      base64,
      url: target.src,
      title: cardTitle(target.el)
    };

    // Upload image to server directly
    try {
      await uploadImageViaExtension(payload.slug, 'base_image', base64);
    } catch (e) {
      reportProgress(`Gửi ảnh qua HTTP thất bại, gửi kèm qua WebSocket: ${e.message}`);
    }

    return {
      base64,
      url: target.src
    };
  } catch (err) {
    if (window.__TOOL_AI_SALE_ABORTED) throw err;
    reportProgress(`⚠️ Lỗi tạo ảnh showroom: ${err.message}`);
    await clearFlowCache();
    throw err;
  }
}

// ---------------------------------------------------------------------------
// Step 4 Execution: Flow 3 Videos Generation from Base Image
// ---------------------------------------------------------------------------
async function handleFlowVideoExecution(payload) {
  reportProgress(`Bắt đầu tạo ${payload.scenes.length} video từ ảnh showroom cho "${payload.productName}"...`);
  await checkLoginFlow();

  // A retry (or a restart) opens a fresh tab on the project list: get into a project first. In a new project the
  // base image isn't in the library, so the start frame falls back to re-uploading base_image.png.
  await dismissOverlays();
  await ensureInProject(payload.productName);
  await dismissOverlays();
  await switchToVideosTab();
  await sleep(1000);

  const generatedVideos = [];
  const scenesToGenerate = [...payload.scenes];
  const savedVideoSignatures = new Set();
  usedVideoKeys = new Set(payload.usedVideoKeys || []);
  allScenesForMatch = Array.isArray(payload.allScenes) && payload.allScenes.length ? payload.allScenes : [...payload.scenes];
  if (usedVideoKeys.size) reportProgress(`[Google Flow] Bỏ qua ${usedVideoKeys.size} video đã được lưu cho các cảnh khác.`);

  // 1. Kiểm tra video đã có sẵn trong dự án Flow để tránh render trùng lặp gây tốn token
  const existingCards = getAllVideoCards();
  if (existingCards.length > 0) {
    reportProgress(`[Google Flow] Phát hiện ${existingCards.length} video trong dự án, kiểm tra video đã tạo xong...`);
    const collectedCards = [];
    for (let i = 0; i < existingCards.length; i++) {
      if (scenesToGenerate.length === 0) break;
      const card = existingCards[i];
      const data = await openCardAndReadVideo(card, `Kiểm tra video có sẵn ${i + 1}/${existingCards.length}`);
      if (!data || (!data.url && !data.base64)) continue;
      if (usedVideoKeys.has(videoKeyOf(data))) continue; // already saved as another scene's clip

      const sig = getVideoSignature(data);
      if (sig && savedVideoSignatures.has(sig)) {
        reportProgress(`⚠️ Video ${i + 1} trùng lặp nội dung với video đã lưu, bỏ qua.`);
        continue;
      }
      collectedCards.push({ card, data, sig, originalIndex: i });
    }

    // Giai đoạn 1: Khớp theo từ khóa/nội dung prompt với độ tin cậy cao
    for (const item of [...collectedCards]) {
      if (scenesToGenerate.length === 0) break;
      const matched = matchCardToScene(item.card, item.data, scenesToGenerate);
      if (matched && matched.scene && matched.score >= 8) {
        const bestScene = matched.scene;
        const idx = scenesToGenerate.indexOf(bestScene);
        if (idx !== -1) scenesToGenerate.splice(idx, 1);
        const cIdx = collectedCards.indexOf(item);
        if (cIdx !== -1) collectedCards.splice(cIdx, 1);

        const label = `Cảnh ${bestScene.index}/3 (video)`;
        try {
          await saveSceneClip(payload.slug, bestScene, item.data, label);
          if (item.sig) savedVideoSignatures.add(item.sig);
          generatedVideos.push({ index: bestScene.index, url: item.data.url, base64: item.data.base64 });
          reportProgress(`✓ ${label}: Khớp chính xác video có sẵn (điểm: ${matched.score})! ĐÃ LƯU clip_0${bestScene.index}.mp4.`);
        } catch (saveErr) {
          reportProgress(`⚠️ ${label}: lỗi khi lưu clip có sẵn: ${saveErr.message}`);
        }
      }
    }

    // No positional fallback here. These are ALL videos of the project, including those of scenes that were
    // saved in an earlier attempt; "oldest card = missing scene" handed scene 3's video to scene 2 (1,2,3 became
    // 1,3,2). A video is reused only when its prompt clearly identifies the missing scene; otherwise the scene
    // is generated again, which costs a generation but never breaks the order.
    if (scenesToGenerate.length > 0 && collectedCards.length > 0) {
      reportProgress(`[Google Flow] ${collectedCards.length} video có sẵn không khớp chắc chắn cảnh còn thiếu (${scenesToGenerate.map(s => s.index).join(', ')}), sẽ tạo mới.`);
    }
  }

  // Nếu tất cả các cảnh đều đã có sẵn trong Flow và đã được lưu về máy, hoàn thành ngay!
  if (scenesToGenerate.length === 0) {
    reportProgress(`✓ Đã thu thập và lưu thành công toàn bộ ${payload.scenes.length} video có sẵn trong Flow!`);
    return {
      videos: generatedVideos.sort((a, b) => a.index - b.index)
    };
  }

  if (generatedVideos.length > 0) {
    reportProgress(`[Google Flow] Đã tận dụng ${generatedVideos.length} video có sẵn, chỉ cần tạo tiếp ${scenesToGenerate.length} cảnh còn thiếu: ${scenesToGenerate.map(s => s.index).join(', ')}.`);
  }

  const baseImageObj = {
    base64: (payload.baseImage && payload.baseImage.base64) || (currentBaseImage && currentBaseImage.base64),
    url: (currentBaseImage && currentBaseImage.url) || '',
    title: (currentBaseImage && currentBaseImage.title) || 'base_image'
  };

  // Parallel: submit every remaining scene first, then wait for all renders at once (Flow renders them concurrently)
  const parallel = payload.parallel !== false && scenesToGenerate.length > 1;
  const batchSnapshot = mediaSnapshot('video');
  if (parallel) reportProgress(`Chế độ song song: gửi lệnh tạo ${scenesToGenerate.length} video liên tiếp, không chờ từng video.`);

  const submitted = [];
  let submitError = null;

  try {
    for (const scene of scenesToGenerate) {
      const label = `Cảnh ${scene.index}/3 (video)`;

      if (parallel) {
        // Only wait until Flow has ACCEPTED the request, then move on to the next scene. If a scene cannot be
        // submitted, the ones already rendering are still collected and saved below, so the retry only has to
        // make the missing clips (re-making them all wasted paid generations).
        try {
          await prepareSceneForVideo(scene, label, payload, baseImageObj);
          await submitPrompt(label, scene.promptText, 'video', { waitRender: false });
          submitted.push(scene);
          reportProgress(`${label}: Flow đã nhận lệnh, chuyển sang cảnh tiếp theo`);
        } catch (e) {
          if (window.__TOOL_AI_SALE_ABORTED) throw e;
          submitError = e;
          reportProgress(`⚠️ ${label}: ${e.message}. Vẫn chờ và lưu ${submitted.length} cảnh đã gửi được; cảnh còn thiếu sẽ tạo lại ở lần thử sau.`);
          break;
        }
        continue;
      }

      // Sequential: render, extract and save this scene before starting the next one
      try {
        await prepareSceneForVideo(scene, label, payload, baseImageObj);
        const snapshot = await submitPrompt(label, scene.promptText, 'video');
        // The newest media is not necessarily this scene's (e.g. a slow render from an earlier attempt finishing
        // now): never save a video whose prompt clearly belongs to another scene
        const readOwnVideo = async () => {
          const data = await extractRenderedVideo(snapshot, label);
          const check = matchCardToScene({}, data, [scene]);
          if (check && check.scene === null) {
            throw new Error(`${label}: video vừa lấy được là của cảnh ${check.otherIndex}, không phải cảnh ${scene.index}. Không lưu để tránh sai thứ tự.`);
          }
          return data;
        };
        let videoData = await readOwnVideo();
        // Video đã tạo xong (đã tốn lượt): lưu lỗi thì mở lại video lấy link mới, thử thêm 2 lần chứ không bỏ
        for (let saveTry = 1; ; saveTry++) {
          try {
            await saveSceneClip(payload.slug, scene, videoData, label);
            break;
          } catch (saveErr) {
            if (saveTry >= 3 || /đã được lưu cho cảnh|đã bị loại|HTTP 409/i.test(saveErr.message)) throw saveErr;
            reportProgress(`⚠️ ${saveErr.message}. Mở lại video trên Flow để lấy link mới (lần ${saveTry + 1}/3)...`);
            await sleep(3000);
            videoData = await readOwnVideo();
          }
        }
        generatedVideos.push({ index: scene.index, url: videoData.url, base64: videoData.base64 });
        reportProgress(`✓ ${label}: hoàn tất tạo và lưu video clip_0${scene.index}.mp4!`);
      } catch (err) {
        if (window.__TOOL_AI_SALE_ABORTED) throw err;
        reportProgress(`❌ ${label} bị lỗi: ${err.message}`);
        await clearFlowCache();
        throw err;
      }
    }

    if (parallel && submitted.length > 0) {
      const results = await monitorAndCollectParallelVideos(payload.slug, submitted, batchSnapshot, savedVideoSignatures);
      for (const item of results) {
        generatedVideos.push(item);
      }
    }

    // Report the scene that could not be submitted only after the others are safely saved
    if (submitError) {
      await clearFlowCache();
      throw submitError;
    }

    return {
      videos: generatedVideos.sort((a, b) => a.index - b.index)
    };
  } catch (err) {
    if (window.__TOOL_AI_SALE_ABORTED) throw err;
    await clearFlowCache();
    throw err;
  }
}

function uploadSnapshotNow() {
  const FV = globalThis.SuperToolFlowVideo;
  return FV && FV.uploadSnapshot ? FV.uploadSnapshot() : new Set();
}

// Chờ ảnh vừa gắn vào khung nhập được Flow tải lên đủ 100% rồi mới cho bấm tạo video.
// appearSeconds: chờ bấy nhiêu giây cho thẻ "…%" hiện ra (ảnh có sẵn trong thư viện thì không có thẻ này).
async function ensureUploadFinished(snapshot, label, appearSeconds = 4) {
  const FV = globalThis.SuperToolFlowVideo;
  if (!FV || !FV.waitForUploads) {
    for (let i = 0; i < 60 && /đang tải lên|uploading/i.test(document.body.innerText || ''); i++) await sleep(1000);
    return;
  }
  const done = await FV.waitForUploads({ snapshot, label, report: reportProgress, maxSeconds: 240, appearSeconds });
  if (!done) {
    throw new Error(`${label}: Flow tải ảnh lên quá 240 giây vẫn chưa xong (mạng chậm?). Dừng để không bấm tạo khi ảnh chưa lên đủ.`);
  }
}

// Clear the composer, switch to video/frames mode and put the base image into the "Bắt đầu" slot
async function prepareSceneForVideo(scene, label, payload, baseImageObj) {
  const vs = payload.videoSettings || {};
  const ingredients = vs.mode === 'ingredients';
  reportProgress(`${label}: chuẩn bị tạo video (${ingredients ? 'Thành phần: ảnh làm thành phần' : 'Khung hình: ảnh làm khung bắt đầu'})...`);
  await dismissOverlays();
  await configureFlowSettings('video', payload.videoModel, payload.aspectRatio || '9:16', vs);

  // Thẻ % đang có trước khi dán ảnh (vd video cảnh trước đang render): không phải ảnh của cảnh này
  const uploadSnap = uploadSnapshotNow();

  // Chế độ Thành phần: ảnh nhân vật được đính kèm vào khung nhập như 1 thành phần (không có khung bắt đầu)
  if (ingredients) {
    const b64 = (baseImageObj && baseImageObj.base64) || (payload.baseImage && payload.baseImage.base64);
    if (!b64) throw new Error(`${label}: Không có dữ liệu base_image để làm thành phần!`);
    const ingredient = base64ToFile(b64, `base_image_scene_${scene.index}.png`, 'image/png');
    if (payload.baseImage && payload.baseImage.path) ingredient.diskPath = payload.baseImage.path;
    if (!(await ensureReferencesAttached(scene.index, [ingredient], label))) {
      dumpFlowDom(`Không gắn được base_image làm thành phần (${label})`);
      throw new Error(`${label}: không gắn được base_image làm thành phần. Dừng để không tạo video chỉ từ prompt!`);
    }
    await ensureUploadFinished(uploadSnap, label);
    reportProgress(`✓ ${label}: đã gắn base_image làm thành phần`);
    return;
  }

  // If start frame already has base_image attached (e.g. from previous scene), retain it
  if (hasStartFrameAttached()) {
    reportProgress(`${label}: khung bắt đầu đã có sẵn base_image, tiếp tục`);
    await ensureUploadFinished(uploadSnap, label, 1);
    return;
  }

  await clearComposer(label);

  const base64Data = (baseImageObj && baseImageObj.base64) || (payload.baseImage && payload.baseImage.base64);
  if (!base64Data) {
    throw new Error(`${label}: Không có dữ liệu base_image để làm khung bắt đầu!`);
  }
  const file = base64ToFile(base64Data, `base_image_scene_${scene.index}.png`, 'image/png');
  if (payload.baseImage && payload.baseImage.path) {
    file.diskPath = payload.baseImage.path;
  }

  // Strategy 1 (Primary - as user requested: paste base_image directly into Flow)
  const pastedOk = await pasteBaseImageToStartFrame(file, label);
  if (pastedOk || hasStartFrameAttached()) {
    // Khung đã hiện ảnh ngay khi dán, nhưng Flow còn đang tải ảnh lên (thẻ "6%"): bấm tạo lúc này sẽ "Không thành công"
    await ensureUploadFinished(uploadSnap, label);
    if (hasStartFrameAttached()) {
      reportProgress(`✓ ${label}: đã gắn base_image vào khung bắt đầu qua paste!`);
      return;
    }
    reportProgress(`⚠️ ${label}: tải ảnh lên xong thì khung bắt đầu bị trống, thử cách khác...`);
  }

  // Strategy 2 (Fallback): Select newest image from library
  reportProgress(`${label}: paste chưa nhận diện được khung, thử chọn ảnh trong thư viện...`);
  let framed = false;
  try {
    framed = await selectNewestImageAsStartFrame(baseImageObj, label);
  } catch (e) {
    reportProgress(`${label}: chọn ảnh mới nhất gặp sự cố: ${e.message}`);
  }
  if (framed || hasStartFrameAttached()) {
    await ensureUploadFinished(uploadSnap, label, 2);
    reportProgress(`✓ ${label}: đã gắn base_image vào khung bắt đầu từ thư viện!`);
    return;
  }

  // Strategy 3 (Fallback): Upload via picker file chooser
  reportProgress(`${label}: không chọn được ảnh trong thư viện, tải base_image.png lên làm khung bắt đầu...`);
  const uploadedOk = await uploadStartFrame(file, scene.index);
  if (uploadedOk || hasStartFrameAttached()) {
    await ensureUploadFinished(uploadSnap, label);
    reportProgress(`✓ ${label}: đã tải base_image lên làm khung bắt đầu!`);
    return;
  }

  dumpFlowDom(`Không gắn được base_image (${label})`);
  throw new Error(`${label}: không gắn được base_image vào khung bắt đầu. Dừng để không tạo video chỉ từ prompt!`);
}

// A clip that never reaches the server is a failure, not a warning: otherwise the job reports success and the
// batch later fails on a missing file.
async function saveSceneClip(slug, scene, videoData, label) {
  if (!videoData || (!videoData.base64 && !videoData.url)) {
    throw new Error(`${label}: không có dữ liệu video để lưu.`);
  }
  // A video already saved for another scene (in this run or an earlier attempt) must never become this clip
  const key = videoKeyOf(videoData);
  if (key && usedVideoKeys.has(key)) {
    throw new Error(`${label}: video này đã được lưu cho cảnh khác, không dùng lại.`);
  }
  // 1. Đường dẫn video (extension tải), 2. dữ liệu video đọc ngay trong trang (blob:, hoặc link cho phép đọc)
  const sources = [];
  if (videoData.url && !/^blob:/i.test(videoData.url)) sources.push(() => videoData.url);
  if (videoData.base64) sources.push(() => videoData.base64);
  if (videoData.url && !videoData.base64) {
    sources.push(async () => {
      const b64 = await fetchVideoInPage(videoData.url);
      if (b64) videoData.base64 = b64;
      return b64;
    });
  }
  let lastErr = null;
  for (const getSource of sources) {
    let src = null;
    try { src = await getSource(); } catch (e) { lastErr = e; }
    if (!src) continue;
    try {
      await uploadClipViaExtension(slug, scene.index, src, key);
      if (key) usedVideoKeys.add(key);
      return;
    } catch (e) {
      lastErr = e;
      // Server từ chối (video đã là clip của cảnh khác): thử nguồn khác cũng vậy
      if (/HTTP 409|đã được lưu cho cảnh|đã bị loại/i.test(e.message)) break;
      reportProgress(`${label}: ⚠️ lưu clip chưa được (${e.message}), thử cách khác...`);
    }
  }
  throw new Error(`${label}: không lưu được clip về máy: ${lastErr ? lastErr.message : 'không có nguồn video đọc được'}`);
}

// Đọc video ngay trong trang (blob: của trang, hoặc link cho phép đọc chéo) → base64
async function fetchVideoInPage(url) {
  try {
    const resp = await fetch(url, /^blob:/i.test(url) ? {} : { credentials: 'include' });
    if (!resp.ok) return null;
    const blob = await resp.blob();
    return blob && blob.size > 10000 ? await blobToBase64(blob) : null;
  } catch (e) {
    return null;
  }
}

// Flow videos already saved as a clip of this product. Seeded from the server (payload.usedVideoKeys, from
// raw_clips/clips_source.json) so that a RETRY knows which videos belong to the scenes that were already saved.
let usedVideoKeys = new Set();
// All scenes of the product, for telling a video's scene apart (set per video job)
let allScenesForMatch = [];

// Stable identity of a Flow video: the id in its URL (signed URLs change their query string), else a content
// signature of the downloaded bytes
function videoKeyOf(data) {
  if (!data) return null;
  const id = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/i.exec(data.url || '');
  if (id) return `flow_${id[0].toLowerCase()}`;
  if (data.url && !/^blob:/i.test(data.url)) return `url_${data.url.split('?')[0]}`;
  return getVideoSignature(data);
}

// Number of generations Flow currently shows as in progress (percentage tiles / progress bars)
function renderingCount() {
  const bars = document.querySelectorAll('[role="progressbar"]').length;
  const percents = Array.from(document.querySelectorAll('span, div, p')).filter(el =>
    el.children.length === 0 && isVisible(el) && /^\d{1,3}\s?%$/.test((el.textContent || '').trim())).length;
  return Math.max(bars, percents);
}

// Determines if a card container in Flow's media gallery is a VIDEO (and not an image)
function isVideoCard(container) {
  if (!container) return false;

  // 1. Tag name is video or contains a <video> element
  if (container.tagName && container.tagName.toLowerCase() === 'video') return true;
  if (container.querySelector('video')) return true;

  // 2. Contains link to a video
  if (container.querySelector('a[href*="/video/"]')) return true;

  // 3. Contains play button or play icon (Material Symbol, icon font, or SVG play triangle)
  const descendants = [container, ...Array.from(container.querySelectorAll('*'))];
  for (const el of descendants) {
    const txt = normText(el).toLowerCase();
    if (txt === 'play_arrow' || txt === 'play_circle' || txt === 'play' || txt === 'phát') {
      return true;
    }

    const aria = `${el.getAttribute('aria-label') || ''} ${el.getAttribute('title') || ''}`.toLowerCase();
    if (/play|phát|video/i.test(aria) && !/playlist|autoplay|add video/i.test(aria)) {
      return true;
    }

    const cls = `${el.className || ''}`.toLowerCase();
    if (cls.includes('play') || cls.includes('video-icon')) {
      return true;
    }

    if (el.tagName && el.tagName.toLowerCase() === 'svg') {
      const html = (el.innerHTML || '').toLowerCase();
      if (html.includes('polygon') || /play/i.test(html)) return true;
    }

    // Video duration badge (e.g. "8s", "5s", "0:08")
    if (/^\d{1,2}s$/i.test(txt) || /^0:\d\d$/.test(txt)) {
      return true;
    }
  }

  // Duration mention in container text
  const cText = normText(container);
  if (/\b\d+s\b/i.test(cText) || /\b0:\d\d\b/.test(cText)) {
    return true;
  }

  return false;
}

// Switch to the "Videos" tab on the left sidebar to show ONLY videos in the gallery
async function switchToVideosTab() {
  try {
    const videoTab = Array.from(document.querySelectorAll('button, [role="tab"], [role="button"], a, li')).filter(isVisible)
      .find(b => {
        if (b.closest('[role="dialog"], [role="menu"], [data-radix-popper-content-wrapper]')) return false;
        const t = normText(b);
        return /^(videos?)$/i.test(t) || (/video/i.test(t) && /^(movie|videocam)?\s*videos?$/i.test(t));
      });
    if (videoTab) {
      const isSelected = videoTab.getAttribute('aria-selected') === 'true' ||
                         videoTab.getAttribute('aria-current') === 'page' ||
                         videoTab.getAttribute('aria-current') === 'true' ||
                         videoTab.hasAttribute('selected') ||
                         videoTab.classList.contains('active') ||
                         videoTab.classList.contains('selected') ||
                         !!videoTab.closest('[aria-selected="true"], [aria-current], .active, .selected');
      if (!isSelected) {
        videoTab.click();
        reportProgress('Đã chuyển sang tab "Videos" trên thanh bên để lọc danh sách video');
        await sleep(1000);
        return true;
      }
    }
  } catch (e) {
    console.warn('[Google Flow] Lỗi chuyển tab Videos:', e.message);
  }
  return false;
}

// Parallel mode: monitors rendering cards, matching and saving completed videos IMMEDIATELY to disk
async function monitorAndCollectParallelVideos(slug, scenes, snapshot, existingSignatures = new Set()) {
  const maxWait = 900000; // 15 min for all scenes together
  const start = Date.now();
  let idlePolls = 0;
  let lastReport = 0;
  const savedScenes = new Map(); // scene.index -> { index, url, base64 }
  const processedCardSrcs = new Set();
  const savedVideoSignatures = new Set(existingSignatures);
  const remainingScenes = [...scenes];
  // Set once Flow reports a failed generation in this batch: from then on the position of a card in the gallery
  // says nothing reliable about its scene (a failed tile can take a slot), so only prompt matches are accepted
  let batchErrorSeen = false;

  // Try switching to Videos tab on sidebar if available
  await switchToVideosTab();
  await sleep(1000);

  async function harvestReadyCards() {
    const cards = videoCards(snapshot);
    if (cards.length === 0) return;

    for (let i = 0; i < cards.length; i++) {
      const card = cards[i];
      if (processedCardSrcs.has(card.src)) continue;

      const el = Array.from(document.querySelectorAll('img, video')).find(e => (e.currentSrc || e.src) === card.src) || card.el;
      const data = await openCardAndReadVideo({ el, src: card.src, container: card.container }, `Video mới ${i + 1}/${cards.length}`);
      if (!data || (!data.url && !data.base64)) {
        continue;
      }

      const sig = getVideoSignature(data);
      if ((sig && savedVideoSignatures.has(sig)) || usedVideoKeys.has(videoKeyOf(data))) {
        reportProgress(`⚠️ Bỏ qua video mới trùng lặp nội dung với cảnh đã lưu.`);
        processedCardSrcs.add(card.src);
        continue;
      }

      // Xác định vị trí của card trong danh sách tạo mới
      // Trong Flow DOM: cards[0] = Cảnh tạo sau cùng (newest = Cảnh 3), cards[cards.length - 1] = Cảnh tạo đầu tiên (oldest = Cảnh 1)
      const posIndex = cards.length - 1 - i;
      const positionalScene = remainingScenes.find(s => s.index === (posIndex + 1)) ||
                              remainingScenes.find(s => s.index === scenes[posIndex]?.index);

      // Match card to scene by intelligent score
      const matched = matchCardToScene(card, data, remainingScenes);
      let bestScene = null;
      let matchScore = 0;

      if (matched && matched.scene && matched.score >= 8) {
        bestScene = matched.scene;
        matchScore = matched.score;
      } else if (!matched && !batchErrorSeen && cards.length === scenes.length && positionalScene) {
        // Position only when the prompt gives no evidence at all (matched === null; a video clearly belonging to
        // another scene comes back as { scene: null }), exactly one new card exists per submitted scene, AND no
        // generation of this batch failed (otherwise 1,2,3 could come out as 3,2,1).
        // Khi tất cả thẻ đã có trong DOM và từ khóa không đủ cao, dùng vị trí đảo ngược (Cũ nhất -> Cảnh 1)
        bestScene = positionalScene;
        matchScore = (matched && matched.score) || 1;
      } else if (matched && matched.scene && matched.score >= 5) {
        bestScene = matched.scene;
        matchScore = matched.score;
      }

      if (bestScene) {
        const label = `Cảnh ${bestScene.index}/3 (video)`;
        try {
          await saveSceneClip(slug, bestScene, data, label);
          // Chỉ đánh dấu xong khi đã lưu được: lưu lỗi (vd "Failed to fetch") thì lượt quét sau mở lại thẻ, lấy link mới
          processedCardSrcs.add(card.src);
          const idx = remainingScenes.indexOf(bestScene);
          if (idx !== -1) remainingScenes.splice(idx, 1);
          if (sig) savedVideoSignatures.add(sig);
          savedScenes.set(bestScene.index, { index: bestScene.index, url: data.url, base64: data.base64 });
          const matchMethod = matchScore >= 8 ? `Khớp chuẩn xác (điểm: ${matchScore})` : `Khớp theo vị trí tạo trong Flow (Cảnh ${bestScene.index})`;
          reportProgress(`✓ ${label}: ${matchMethod}! ĐÃ LƯU clip_0${bestScene.index}.mp4 thành công! (Tiến độ: ${savedScenes.size}/${scenes.length})`);
        } catch (saveErr) {
          reportProgress(`⚠️ ${label}: lỗi khi lưu clip: ${saveErr.message}`);
        }
      }
    }
  }

  while (Date.now() - start < maxWait) {
    if (window.__TOOL_AI_SALE_ABORTED) throw new Error('Tiến trình bị hủy');
    await sleep(4000);

    // Harvest any completed videos immediately
    await harvestReadyCards();

    // If all scenes have been saved, we are completely done!
    if (savedScenes.size >= scenes.length) {
      reportProgress(`✓ Đã lưu thành công toàn bộ ${scenes.length} video clips!`);
      return Array.from(savedScenes.values()).sort((a, b) => a.index - b.index);
    }

    // An error notice concerns ONE generation: note it and keep waiting for the others. Stopping here dropped
    // scenes that were still rendering fine ("Đã lưu an toàn: Cảnh ." with nothing saved) and forced all three
    // to be generated again; a scene that really failed is reported missing at the end and retried alone.
    for (const notice of detectFlowErrors(true)) {
      knownErrorEls.add(notice.el);
      batchErrorSeen = true;
      reportProgress(`⚠️ Flow báo lỗi ở một video ("${notice.message.slice(0, 120)}"). Vẫn tiếp tục chờ và lưu các video còn lại.`);
    }

    const rendering = renderingCount();
    const elapsed = Date.now() - start;

    if (elapsed - lastReport >= 15000) {
      lastReport = elapsed;
      reportProgress(`Đang render song song: ${rendering} video đang chạy, đã lưu ${savedScenes.size}/${scenes.length} video (${Math.round(elapsed / 1000)}s)`);
    }

    // Check if all renders stopped
    idlePolls = rendering === 0 && elapsed >= 12000 ? idlePolls + 1 : 0;
    if (idlePolls >= 3) {
      await sleep(2000);
      await harvestReadyCards();
      break;
    }
  }

  // Fallback matching for any remaining unmatched cards
  if (remainingScenes.length > 0) {
    const cards = videoCards(snapshot);
    let unassignedCards = cards.filter(c => !processedCardSrcs.has(c.src));
    if (unassignedCards.length === 0) {
      const allCards = getAllVideoCards();
      unassignedCards = allCards.filter(c => !processedCardSrcs.has(c.src));
    }
    if (unassignedCards.length > 0) {
      reportProgress(`⚠️ Còn ${remainingScenes.length} cảnh chưa xong, kiểm tra ${unassignedCards.length} video còn lại...`);
      // Đảo ngược unassignedCards để theo thứ tự thời gian tạo (cũ nhất ở đầu -> khớp Cảnh 1)
      const chronologicalUnassigned = [...unassignedCards].reverse();
      remainingScenes.sort((a, b) => a.index - b.index);

      for (let uIdx = 0; uIdx < chronologicalUnassigned.length; uIdx++) {
        if (remainingScenes.length === 0) break;
        const card = chronologicalUnassigned[uIdx];
        const el = Array.from(document.querySelectorAll('img, video')).find(e => (e.currentSrc || e.src) === card.src) || card.el;
        const data = await openCardAndReadVideo({ el, src: card.src, container: card.container }, `Video kiểm tra thêm ${uIdx + 1}/${chronologicalUnassigned.length}`);
        if (!data || (!data.url && !data.base64)) continue;

        const sig = getVideoSignature(data);
        if (sig && savedVideoSignatures.has(sig)) continue;
        if (usedVideoKeys.has(videoKeyOf(data))) continue; // already saved as another scene's clip

        // Clear prompt evidence only. These leftover cards can include videos of other scenes (all project
        // videos are scanned here), so "next missing scene" would put a wrong video in this slot; an
        // unmatched scene is reported missing below and generated again on the retry.
        let matchedScene = null;
        let matchScore = 0;
        const matched = matchCardToScene(card, data, remainingScenes);
        if (matched && matched.scene && matched.score >= 8) {
          matchedScene = matched.scene;
          matchScore = matched.score;
        }

        if (matchedScene) {
          processedCardSrcs.add(card.src);
          const idx = remainingScenes.indexOf(matchedScene);
          if (idx !== -1) remainingScenes.splice(idx, 1);
          const label = `Cảnh ${matchedScene.index}/3 (video)`;
          try {
            await saveSceneClip(slug, matchedScene, data, label);
            if (sig) savedVideoSignatures.add(sig);
            savedScenes.set(matchedScene.index, { index: matchedScene.index, url: data.url, base64: data.base64 });
            reportProgress(`✓ ${label}: ${matchScore >= 8 ? `Khớp chính xác (điểm: ${matchScore})` : 'Khớp theo thứ tự tạo trong Flow'}! ĐÃ LƯU clip_0${matchedScene.index}.mp4 thành công!`);
          } catch (e) {
            reportProgress(`⚠️ ${label}: lỗi khi lưu clip fallback: ${e.message}`);
          }
        }
      }
    }
  }

  const missing = scenes.filter(s => !savedScenes.has(s.index));
  if (missing.length > 0) {
    const savedIndices = Array.from(savedScenes.keys()).sort((a, b) => a - b);
    const missingIndices = missing.map(s => s.index).sort((a, b) => a - b);

    reportProgress(`⚠️ Cảnh ${missingIndices.join(', ')} bị lỗi hoặc chưa tạo xong! Đã lưu an toàn: Cảnh ${savedIndices.join(', ')}.`);
    await clearFlowCache();
    throw new Error(`Google Flow không hoàn thành Cảnh ${missingIndices.join(', ')}. Đã lưu an toàn: Cảnh ${savedIndices.join(', ')}.`);
  }

  return Array.from(savedScenes.values()).sort((a, b) => a.index - b.index);
}

// All video cards currently visible on page, without filtering by snapshot
function getAllVideoCards() {
  const seen = new Set();
  const cards = [];
  const current = Array.from(document.querySelectorAll('video, img'));
  for (const el of current) {
    if (!isVisible(el)) continue;
    const src = el.currentSrc || el.src || '';
    const container = el.closest('a, button, [role="button"], [role="gridcell"], li') || el.parentElement || el;
    if (seen.has(container)) continue;
    if (el.tagName.toLowerCase() === 'img' && !isVideoCard(container)) continue;
    seen.add(container);
    cards.push({ el, src, container, isCard: el.tagName.toLowerCase() === 'img' });
  }
  return cards;
}

// New video results since the snapshot, one entry per card (a card may contain several images), in page order
function videoCards(snapshot) {
  const seen = new Set();
  const cards = [];
  for (const m of newMedia('video', snapshot)) {
    const container = m.el.closest('a, button, [role="button"], [role="gridcell"], li') || m.el.parentElement || m.el;
    if (seen.has(container)) continue;
    // Filter out image cards (pasted base_images) - only accept actual video cards
    if (m.el.tagName.toLowerCase() === 'img' && !isVideoCard(container)) {
      continue;
    }
    seen.add(container);
    cards.push({ ...m, container });
  }
  return cards;
}

// Clean text for matching Vietnamese phrases without punctuation interference
function cleanVietnameseText(s) {
  return normSpace(s).toLowerCase().replace(/[^\p{L}\p{N}\s]/gu, ' ');
}

// 6-word windows of a prompt (step 2), compared on cleaned text
function sceneShingles(promptText) {
  const words = cleanVietnameseText(promptText).split(' ').filter(w => w.length > 1);
  const out = new Set();
  for (let i = 0; i + 6 <= words.length; i += 2) out.add(words.slice(i, i + 6).join(' '));
  return out;
}

// For each scene, the windows that occur in ITS prompt and in no other scene's prompt of the product.
// Generic per-scene keywords ("mức giá", "ưu đãi"…) also occur in the other scenes' prompts (the CTA talks about
// the price too), which is how a retry matched scene 3's video to scene 2.
function uniqueShinglesByScene(scenes) {
  const sets = scenes.map(s => ({ scene: s, set: sceneShingles(s.promptText || '') }));
  return sets.map(({ scene, set }) => ({
    scene,
    unique: [...set].filter(sh => !sets.some(o => o.scene !== scene && o.set.has(sh)))
  }));
}

// Which scene a video belongs to, judged against ALL scenes of the product (allScenesForMatch), not only the
// ones still missing. Returns:
//  - { scene, score }               the video clearly belongs to one of candidateScenes (score >= 8)
//  - { scene: null, otherIndex }    it clearly belongs to another scene (e.g. one saved earlier): never use it
//  - null                           no clear evidence (e.g. the detail page does not show the prompt)
function matchCardToScene(card, viewerData, candidateScenes) {
  const cardText = normText(card.container || card.el || '') + ' ' +
    ((card.container && card.container.getAttribute('aria-label')) || '') + ' ' +
    ((card.container && card.container.getAttribute('title')) || '');
  const viewerText = (viewerData && viewerData.viewerText) || '';
  const text = cleanVietnameseText(cardText + ' ' + viewerText);

  const pool = allScenesForMatch.length ? allScenesForMatch : candidateScenes;
  const ranked = uniqueShinglesByScene(pool)
    .map(({ scene, unique }) => ({ scene, hits: unique.filter(sh => text.includes(sh)).length }))
    .sort((a, b) => b.hits - a.hits);

  const best = ranked[0];
  const second = ranked[1] || { hits: 0 };
  // Clear evidence only: at least 2 windows unique to that scene, and at least twice as many as the runner-up
  if (!best || best.hits < 2 || best.hits < second.hits * 2) return null;

  const target = candidateScenes.find(s => s.index === best.scene.index);
  if (!target) return { scene: null, otherIndex: best.scene.index, score: best.hits * 4 };
  return { scene: target, score: Math.max(8, best.hits * 4) };
}

// Unique signature of a video to prevent duplicate assignment across scenes
function getVideoSignature(data) {
  if (!data) return null;
  if (data.base64 && typeof data.base64 === 'string') {
    const len = data.base64.length;
    const mid = Math.floor(len / 2);
    return `b64_${len}_${data.base64.slice(100, 140)}_${data.base64.slice(mid, mid + 40)}_${data.base64.slice(-140, -100)}`;
  }
  if (data.url) {
    return `url_${data.url}`;
  }
  return null;
}

// Legacy fallback helper
function promptShingles(promptText) {
  const words = cleanVietnameseText(promptText).split(' ').filter(w => w.length > 1);
  const out = [];
  for (let i = 0; i + 4 <= words.length && out.length < 60; i += 3) out.push(words.slice(i, i + 4).join(' '));
  return out;
}

// ---------------------------------------------------------------------------
// Login & Project Management
// ---------------------------------------------------------------------------
function findProjectsTab() {
  const candidates = Array.from(document.querySelectorAll('button, [role="tab"], [role="button"], a')).filter(isVisible)
    .filter(el => {
      const t = normText(el);
      const aria = (el.getAttribute('aria-label') || '').trim();
      if (SELECTORS.newProject.test(t) || SELECTORS.newProject.test(aria)) return false;
      if (t.length > 40) return false;
      return SELECTORS.projectsTab.test(t) || /^(dự án|projects)$/i.test(aria);
    });
  if (!candidates.length) return null;
  // Prefer explicit tab/button and smallest bounding area (avoid wrapping containers)
  candidates.sort((a, b) => {
    const aTab = a.getAttribute('role') === 'tab' ? 0 : 1;
    const bTab = b.getAttribute('role') === 'tab' ? 0 : 1;
    if (aTab !== bTab) return aTab - bTab;
    const ra = a.getBoundingClientRect();
    const rb = b.getBoundingClientRect();
    return (ra.width * ra.height) - (rb.width * rb.height);
  });
  return candidates[0];
}

function findQuickWorkflowsTab() {
  return Array.from(document.querySelectorAll('button, [role="tab"], [role="button"], a')).filter(isVisible)
    .find(el => {
      const t = normText(el);
      return t.length <= 45 && SELECTORS.quickWorkflowsTab.test(t);
    }) || null;
}

function findNewProjectButton() {
  const direct = Array.from(document.querySelectorAll('button, [role="button"], a')).filter(isVisible)
    .filter(el => {
      const t = normText(el);
      const aria = (el.getAttribute('aria-label') || '').trim();
      return (t.length <= 60 && SELECTORS.newProject.test(t)) || SELECTORS.newProject.test(aria);
    });
  if (direct.length) {
    direct.sort((a, b) => {
      const ra = a.getBoundingClientRect();
      const rb = b.getBoundingClientRect();
      return (ra.width * ra.height) - (rb.width * rb.height);
    });
    return direct[0];
  }

  // Fallback: "+ Dự án mới" card rendered as a clickable <div> without role="button"
  const leaf = Array.from(document.querySelectorAll('span, p, div')).filter(isVisible)
    .find(el => el.children.length === 0 && SELECTORS.newProject.test(normText(el)));
  if (!leaf) return null;
  return leaf.closest('button, [role="button"], a') || leaf.parentElement || leaf;
}

function isOnFlowHomePage() {
  // Inside a project, Flow navigates to /.../project/<id>
  if (/\/project\/[^/]+/i.test(location.pathname)) return false;

  // New Flow home page shows "Quy trình nhanh" / "Dự án" / "Học viện" tabs and/or "+ Dự án mới" card
  if (findProjectsTab() || findNewProjectButton() || findQuickWorkflowsTab()) return true;

  // On the root Flow URL without /project/, only consider inside a project if the project settings chip is visible
  if (/\/tools\/flow\/?$/i.test(location.pathname)) {
    return !findSettingsChip();
  }
  return false;
}

function isInProject() {
  if (isOnFlowHomePage()) return false;
  return !!findPromptInput();
}

async function checkLoginFlow() {
  // A minimized window leaves the page ~2px tall: nothing is "visible", pasting fails and Flow falls back to the
  // project list. Give the extension a moment to restore it, then fail with a clear message instead of retrying.
  for (let i = 0; i < 10 && window.innerHeight < 300; i++) await sleep(500);
  if (window.innerHeight < 300) {
    throw new Error(`Cửa sổ Chrome chạy tool đang bị thu nhỏ (trang chỉ cao ${window.innerHeight}px). Mở lại cửa sổ đó và đừng thu nhỏ nó khi tool đang chạy.`);
  }

  const appReadySel = 'video, div[contenteditable="true"], textarea, button[aria-label*="generate" i], button[aria-label*="tạo" i]';
  let appReady = false;
  for (let waited = 0; waited < 30000; waited += 1000) {
    // The home page ("Dự án" tab / "Dự án mới" button) is ready too: don't wait 30s for nothing
    if (document.querySelector(appReadySel) || findNewProjectButton() || findProjectsTab()) { appReady = true; break; }
    await sleep(1000);
  }

  if (!appReady) {
    const onLoginPage = /accounts\.google\.com/.test(location.hostname) ||
                        !!findElByText('button, a', /^(sign in|đăng nhập)$/i);
    if (onLoginPage) {
      throw new Error(`Google Flow chưa được đăng nhập trên Chrome này! Vui lòng đăng nhập Google trước.`);
    }
  }
}

async function ensureInProject(productName) {
  const waitForProjectComposer = async (seconds) => {
    for (let i = 0; i < seconds; i++) {
      if (isInProject()) return true;
      await sleep(1000);
    }
    return false;
  };

  // Already inside a project (e.g. reused tab from Step 3)
  for (let i = 0; i < 3; i++) {
    if (isInProject()) return;
    if (findNewProjectButton() || findProjectsTab()) break;
    await sleep(1000);
  }
  if (isInProject()) return;

  // New Flow UI lands on "Quy trình nhanh": switch to "Dự án" tab first so "+ Dự án mới" becomes visible
  let newBtn = findNewProjectButton();
  if (!newBtn) {
    let projectsTab = null;
    for (let i = 0; i < 6 && !projectsTab && !newBtn; i++) {
      projectsTab = findProjectsTab();
      newBtn = findNewProjectButton();
      if (!projectsTab && !newBtn) await sleep(800);
    }

    if (!newBtn && projectsTab) {
      reportProgress('Đang chuyển sang tab "Dự án" trên Google Flow...');
      try { projectsTab.scrollIntoView({ block: 'center' }); } catch (e) {}
      projectsTab.click();

      for (let i = 0; i < 6 && !newBtn; i++) {
        await sleep(700);
        newBtn = findNewProjectButton();
        if (!newBtn && i === 2) {
          // Retry with pointer + trusted click in case the tab ignores synthetic click
          dispatchPointerClick(projectsTab);
          await trustedClick(projectsTab);
        }
      }
    }
  }

  if (!newBtn) {
    dumpFlowDom('Không tìm thấy nút Dự án mới');
    throw new Error('Google Flow đang ở trang chủ nhưng không tìm thấy nút "Dự án mới" / "New project" (kể cả sau khi chuyển sang tab "Dự án").');
  }

  reportProgress(`Đang ở trang danh sách dự án, tạo dự án mới cho "${productName}"...`);
  try { newBtn.scrollIntoView({ block: 'center' }); } catch (e) {}
  newBtn.click();

  let entered = false;
  for (let i = 0; i < 25; i++) {
    if (isInProject()) { entered = true; break; }
    if (i === 4 && isOnFlowHomePage()) {
      const retryBtn = findNewProjectButton();
      if (retryBtn) {
        reportProgress('Thử bấm lại "+ Dự án mới" bằng click thật...');
        dispatchPointerClick(retryBtn);
        await trustedClick(retryBtn);
      }
    }
    await sleep(1000);
  }

  if (!entered && !(await waitForProjectComposer(2))) {
    dumpFlowDom('Chưa vào được dự án mới');
    throw new Error(`Đã bấm tạo dự án mới nhưng chưa thấy ô nhập prompt dự án sau 25s (URL: ${location.href}).`);
  }
  reportProgress('Đã vào dự án mới thành công.');
  await sleep(1500);
}

// ---------------------------------------------------------------------------
// Flow Settings Configuration
// ---------------------------------------------------------------------------
function isSettingsChipCandidate(el) {
  const t = normText(el);
  if (!t || t.length <= 2) return false;
  // Matches "Nano Banana 3 x1", "Nano Banana 3crop_portraitx1", "Veo 3.1 - Fast x1", etc.
  if (/x[1-4]\s*$/i.test(t) && t.length > 3) return true;
  if (/nano\s*banana|imagen|veo|omni/i.test(t)) return true;
  if (/hình ảnh|image|video/i.test(t) && !/thêm|add|tải|upload|tạo ảnh|create image/i.test(t)) return true;
  return false;
}

function findSettingsChip() {
  // Prefer buttons inside the project composer bar at the bottom of the page
  const promptInput = findPromptInput();
  if (promptInput) {
    const composerRoot = getComposerRoot(promptInput);
    const inComposer = Array.from(composerRoot.querySelectorAll('button, [role="button"]')).filter(isVisible)
      .filter(isSettingsChipCandidate);
    if (inComposer.length) {
      inComposer.sort((a, b) => b.getBoundingClientRect().top - a.getBoundingClientRect().top);
      return inComposer[0];
    }
  }

  // Page-wide fallback (ignore cards in the main gallery / home page)
  const chips = Array.from(document.querySelectorAll('button, [role="button"]')).filter(isVisible)
    .filter(b => !b.closest('[role="dialog"], [role="menu"], [data-radix-popper-content-wrapper]'))
    .filter(isSettingsChipCandidate);
  chips.sort((a, b) => b.getBoundingClientRect().top - a.getBoundingClientRect().top);
  return chips[0] || null;
}

function findSettingsPopover(chip) {
  const anchor = findClickable(/^x1$/i, chip) ||
                 findClickable(SELECTORS.imageTab, chip) ||
                 findClickable(SELECTORS.videoTab, chip);
  if (!anchor) return null;

  let el = anchor;
  let fallback = null;
  for (let i = 0; i < 10 && el.parentElement; i++) {
    el = el.parentElement;
    if (el === document.body || el === document.documentElement) break;
    // Never climb above the popover into the container that also holds the composer chip
    if (chip && el.contains(chip)) break;

    const hasModeTab = !!(findClickable(SELECTORS.imageTab, chip, el) || findClickable(SELECTORS.videoTab, chip, el));
    const hasCountOrRatio = !!(
      findClickable(/^x1$/i, chip, el) ||
      findClickable(SELECTORS.anyAspectRatio, chip, el)
    );
    if (hasModeTab && hasCountOrRatio) return el;
    if (!fallback && hasModeTab && el.querySelectorAll(CLICKABLE_SEL).length >= 4) fallback = el;
  }
  return fallback;
}

// Keep only the inner-most elements from a candidate list (drop wrapper ancestors)
function innermostElements(els) {
  return els.filter(el => !els.some(other => other !== el && el.contains(other)));
}

async function openDropdownAndFind(trigger, findOptionsFn) {
  trigger.click();
  await sleep(600);
  let found = findOptionsFn();
  if (found && found.length) return found;

  dispatchPointerClick(trigger);
  await sleep(600);
  found = findOptionsFn();
  if (found && found.length) return found;

  await trustedClick(trigger);
  await sleep(700);
  return findOptionsFn();
}

function findRatioOptionInMenu(aspectRatio, trigger, chip) {
  const targetRatioRe = new RegExp(`(?:^|[^\\d])${escapeRegExp(aspectRatio)}(?:[^\\d]|$)`);
  const notTriggerOrChip = el =>
    !isExcludedEl(el, trigger) &&
    !isExcludedEl(el, chip) &&
    (!trigger || !el.contains(trigger)) &&
    (!chip || !el.contains(chip));

  const matchesSingleRatio = el => {
    if (!notTriggerOrChip(el)) return false;
    const t = normText(el);
    if (!t || t.length > 65) return false;
    if (!targetRatioRe.test(t)) return false;
    // Exclude the whole 2-column popup container that lists multiple ratios (8:1, 1:8, 9:16, 16:9...)
    const ratios = t.match(/\d{1,2}:\d{1,2}/g) || [];
    if (ratios.length !== 1) return false;
    const r = el.getBoundingClientRect();
    return r.width >= 24 && r.width <= 420 && r.height >= 16 && r.height <= 140;
  };

  const clickableMatches = Array.from(document.querySelectorAll(
    '[role="option"], [role="menuitem"], [role="menuitemradio"], [role="radio"], button, [role="button"], li'
  )).filter(isVisible).filter(matchesSingleRatio);

  if (clickableMatches.length) {
    clickableMatches.sort((a, b) => {
      const ra = a.getBoundingClientRect();
      const rb = b.getBoundingClientRect();
      return (ra.width * ra.height) - (rb.width * rb.height);
    });
    return clickableMatches[0];
  }

  // Fallback for custom menu items rendered as plain <div>/<span> without ARIA role
  const leaf = Array.from(document.querySelectorAll('div, span, p')).filter(isVisible)
    .find(el => notTriggerOrChip(el) && el.children.length === 0 && targetRatioRe.test(normText(el)) && normText(el).length <= 20);
  if (!leaf) return null;
  return leaf.closest('[role="option"], [role="menuitem"], [role="menuitemradio"], button, [role="button"], li') || leaf.parentElement || leaf;
}

async function selectAspectRatio(pop, chip, mode, aspectRatio) {
  const targetRatioRe = new RegExp(`(?:^|[^\\d])${escapeRegExp(aspectRatio)}(?:[^\\d]|$)`);
  const controls = Array.from(pop.querySelectorAll('button, [role="button"], [role="combobox"], [role="tab"], [role="radio"]'))
    .filter(isVisible)
    .filter(el => !isExcludedEl(el, chip));

  const ratioEls = innermostElements(controls.filter(el => SELECTORS.anyAspectRatio.test(normText(el))));

  // Case 1: Legacy segmented buttons (multiple distinct ratio buttons visible directly in popover)
  if (ratioEls.length >= 2) {
    const direct = ratioEls.find(el => targetRatioRe.test(normText(el)));
    if (direct) {
      direct.click();
      reportProgress(`Cài đặt Flow (${mode}): chọn Tỉ lệ ${aspectRatio}`);
      await sleep(400);
      return true;
    }
  }

  // Case 2: New Flow UI dropdown button (single ratio button like "[9:16 v]" that opens the 2-column ratio grid)
  if (ratioEls.length === 1) {
    const trigger = ratioEls[0];
    if (targetRatioRe.test(normText(trigger))) {
      reportProgress(`Tỉ lệ (${mode}) đã đúng: ${normText(trigger)}`);
      return true;
    }

    reportProgress(`Đang mở danh sách tỉ lệ (hiện tại: ${normText(trigger)}) để chọn ${aspectRatio}...`);
    const found = await openDropdownAndFind(trigger, () => {
      const opt = findRatioOptionInMenu(aspectRatio, trigger, chip);
      return opt ? [opt] : [];
    });

    const option = found[0] || null;
    if (!option) {
      reportProgress(`⚠️ Không thấy tỉ lệ "${aspectRatio}" trong menu tỉ lệ, giữ hiện tại (${normText(trigger)})`);
      pressEscape();
      await sleep(300);
      return false;
    }

    const optText = normText(option);
    option.click();
    await sleep(500);

    // Verify selection took effect; retry with trusted click if trigger text did not update
    if (isVisible(trigger) && !targetRatioRe.test(normText(trigger))) {
      const retryOpt = findRatioOptionInMenu(aspectRatio, trigger, chip);
      if (retryOpt) {
        await trustedClick(retryOpt);
        await sleep(500);
      }
    }

    reportProgress(`Cài đặt Flow (${mode}): đã chọn Tỉ lệ ${aspectRatio} (${optText})`);
    return true;
  }

  // Case 3: Text-only orientation fallback ("Dọc"/"Portrait" vs "Ngang"/"Landscape")
  const orientRe = aspectRatio === '16:9' ? /(ngang|landscape)/i : /(dọc|portrait)/i;
  const orientBtn = controls.find(el => orientRe.test(normText(el)));
  if (orientBtn) {
    orientBtn.click();
    reportProgress(`Cài đặt Flow (${mode}): chọn Tỉ lệ ${aspectRatio} (${normText(orientBtn)})`);
    await sleep(400);
    return true;
  }

  reportProgress(`⚠️ Không tìm thấy mục chọn tỉ lệ ${aspectRatio} trong cài đặt Flow (${mode})`);
  return false;
}

async function selectVideoFramesMode(pop, chip) {
  // 1. Direct "Khung hình" / "Frames" tab/button inside the settings popover
  const direct = findClickable(SELECTORS.framesMode, chip, pop);
  if (direct) {
    direct.click();
    reportProgress('Cài đặt Flow (video): chọn Khung hình (ảnh → video)');
    await sleep(500);
    return true;
  }

  // 2. Dropdown trigger showing another video sub-mode ("Thành phần" / "Ingredients" / "Văn bản sang video")
  const trigger = Array.from(pop.querySelectorAll('button, [role="button"], [role="combobox"]')).filter(isVisible)
    .find(el => !isExcludedEl(el, chip) && SELECTORS.videoSubModeTrigger.test(normText(el)));
  if (!trigger) return false;
  if (SELECTORS.framesMode.test(normText(trigger))) {
    reportProgress(`Chế độ video đã là Khung hình: ${normText(trigger)}`);
    return true;
  }

  const found = await openDropdownAndFind(trigger, () =>
    Array.from(document.querySelectorAll('[role="option"], [role="menuitem"], [role="menuitemradio"], [role="radio"], li, button, [role="button"]'))
      .filter(isVisible)
      .filter(el => !isExcludedEl(el, trigger) && !isExcludedEl(el, chip) && SELECTORS.framesMode.test(normText(el)))
  );
  if (found[0]) {
    found[0].click();
    reportProgress(`Cài đặt Flow (video): đã chọn ${normText(found[0])}`);
    await sleep(500);
    return true;
  }
  pressEscape();
  await sleep(300);
  return false;
}

async function selectFlowModel(pop, chip, mode, modelName) {
  if (!modelName) return;
  const want = normModel(modelName);
  const modelRe = mode === 'image' ? /nano|banana|imagen|gemini|veo/i : /veo|omni|gemini/i;
  const trigger = Array.from(pop.querySelectorAll('button, [role="button"], [role="combobox"]')).filter(isVisible)
    .find(el => !isExcludedEl(el, chip) && modelRe.test(normText(el)));
  if (!trigger) return;

  if (normModel(normText(trigger)).includes(want)) {
    reportProgress(`Model (${mode}) đã đúng: ${normText(trigger)}`);
    return;
  }

  const findModelOpts = () => innermostElements(
    Array.from(document.querySelectorAll('[role="option"], [role="menuitem"], [role="menuitemradio"], [role="radio"], li, button, [role="button"]'))
      .filter(isVisible)
      .filter(el => !isExcludedEl(el, trigger) && !isExcludedEl(el, chip) && !el.contains(trigger) && normModel(normText(el)).includes(want))
  );

  const options = await openDropdownAndFind(trigger, findModelOpts);
  const option = options[0] || null;
  if (option) {
    const label = normText(option);
    option.click();
    await sleep(600);
    if (isVisible(trigger) && !normModel(normText(trigger)).includes(want)) {
      const retry = findModelOpts()[0];
      if (retry) {
        await trustedClick(retry);
        await sleep(600);
      }
    }
    reportProgress(`Đã chọn model (${mode}): ${label}`);
  } else {
    reportProgress(`⚠️ Không thấy model "${modelName}", giữ model hiện tại (${normText(trigger)})`);
    pressEscape();
    await sleep(300);
  }
}

async function closeSettingsPopover(chip) {
  pressEscape();
  await sleep(400);
  if (findSettingsPopover(chip)) {
    await trustedKey('Escape');
    await sleep(400);
  }
  if (findSettingsPopover(chip) && chip && isVisible(chip)) {
    chip.click();
    await sleep(400);
  }
}

// Cài đặt video đã đặt thành công trong dự án này (key = model + tỉ lệ + cài đặt video)
let lastVideoConfig = null;
const videoConfigKey = (modelName, aspectRatio, videoSettings) => JSON.stringify([location.pathname, modelName || '', aspectRatio, videoSettings || {}]);

// videoSettings (chỉ mode 'video', từ tool): { mode: 'frames'|'ingredients', resolution: '720p', seconds: 8 }
async function configureFlowSettings(mode, modelName, aspectRatio = '9:16', videoSettings = null) {
  try {
    await handleConsentDialogs();
    let chip = findSettingsChip();
    // Cảnh 2, 3 cùng dự án: Flow giữ nguyên cài đặt của cảnh trước. Chip vẫn báo "Video · … ▯ x1" đúng tỉ lệ thì
    // không mở lại bảng (mở lại sau khi vừa gửi lệnh hay hụt, rồi báo "không thấy tab Video")
    const FVq = globalThis.SuperToolFlowVideo;
    const want = aspectRatio === '16:9' ? '16:9' : '9:16';
    if (mode === 'video' && chip && FVq && lastVideoConfig === videoConfigKey(modelName, want, videoSettings)) {
      const c = FVq.readChip(chip);
      if (/video/i.test(c.text || '') && c.count === 1 && (!c.ratio || c.ratio === want)) {
        reportProgress(`Cài đặt Flow (video): giữ nguyên như cảnh trước (${c.text})`);
        return;
      }
    }
    if (!chip) {
      // Flow might be in "Tác nhân" (Agent) mode or show the "Cài đặt" / tune icon button
      const promptInput = findPromptInput();
      const root = promptInput ? getComposerRoot(promptInput) : document;
      const composerButtons = Array.from(root.querySelectorAll('button, [role="button"]')).filter(isVisible);

      // Check for "Tác nhân" / "Agent" button
      const agentBtn = composerButtons.find(b => /^(tác nhân|agent|chỉ dẫn)/i.test(normText(b)) ||
                                                 /tác nhân|agent/i.test(b.getAttribute('aria-label') || ''));
      // Check for "Cài đặt" / "Settings" / tune button
      const settingsBtn = composerButtons.find(b => /cài đặt|settings|tune/i.test(`${b.getAttribute('aria-label') || ''} ${normText(b)}`));

      const triggerBtn = agentBtn || settingsBtn;
      if (triggerBtn) {
        reportProgress(`Đang chuyển từ "${normText(triggerBtn) || 'Cài đặt'}" sang chế độ ${mode === 'image' ? 'Hình ảnh' : 'Video'}...`);
        triggerBtn.click();
        await sleep(900);

        // Click target mode from the dropdown menu ("Hình ảnh" or "Video")
        const targetModeRegex = mode === 'image' ? /(hình ảnh|image)$/i : /(video)$/i;
        const targetModeEl = findClickable(targetModeRegex, triggerBtn);
        if (targetModeEl) {
          targetModeEl.click();
          reportProgress(`Cài đặt Flow (${mode}): đã chọn ${mode === 'image' ? 'Hình ảnh' : 'Video'}`);
          await sleep(1000);
        }
        chip = findSettingsChip();
      }
    }

    if (!chip) {
      reportProgress('⚠️ Không thấy chip cài đặt (…x1), bỏ qua cấu hình');
      return;
    }

    // Open the settings popover if not already open
    let pop = findSettingsPopover(chip);
    if (!pop) {
      chip.click();
      await sleep(800);
      pop = findSettingsPopover(chip);
    }
    if (!pop) {
      dispatchPointerClick(chip);
      await sleep(700);
      pop = findSettingsPopover(chip);
    }
    if (!pop) {
      await trustedClick(chip);
      await sleep(800);
      pop = findSettingsPopover(chip);
    }
    pop = pop || document;

    // Bảng VIDEO khác bảng ảnh (2 nút 16:9 | 9:16 có icon dính chữ, model riêng): dùng bộ cài đặt riêng của video
    const FV = globalThis.SuperToolFlowVideo;
    if (mode === 'video' && FV && FV.configureVideoPopover) {
      const res = await FV.configureVideoPopover({
        chip, fallbackPop: pop === document ? null : pop, model: modelName, aspectRatio: want, settings: videoSettings, report: reportProgress
      });
      await closeSettingsPopover(chip);
      const chipNow = FV.readChip(findSettingsChip() || chip);
      if (chipNow.ratio && chipNow.ratio !== want) reportProgress(`⚠️ Chip cài đặt vẫn báo tỉ lệ ${chipNow.ratio} (cần ${want})`);
      if (chipNow.count && chipNow.count !== 1) reportProgress(`⚠️ Chip cài đặt vẫn báo số lượng x${chipNow.count} (cần x1)`);
      if (!res.modelOk && modelName) reportProgress(`⚠️ Chưa chọn được model video "${modelName}", Flow sẽ dùng model đang chọn`);
      lastVideoConfig = res.modelOk && res.ratioOk && res.countOk ? videoConfigKey(modelName, want, videoSettings) : null;
      return;
    }

    const pick = async (label, regex) => {
      const el = findClickable(regex, chip, pop);
      if (el) {
        el.click();
        reportProgress(`Cài đặt Flow (${mode}): chọn ${label}`);
        await sleep(500);
        return true;
      }
      return false;
    };

    if (mode === 'image') {
      if (!(await pick('Hình ảnh', SELECTORS.imageTab))) {
        await closeSettingsPopover(chip);
        throw new Error('Không tìm thấy tab "Hình ảnh" trong cài đặt của Flow.');
      }
      pop = findSettingsPopover(chip) || pop;
    } else {
      await pick('Video', SELECTORS.videoTab);
      pop = findSettingsPopover(chip) || pop;
      if (videoSettings && globalThis.SuperToolFlowVideo) await globalThis.SuperToolFlowVideo.selectSubMode(pop, chip, videoSettings.mode || 'frames', reportProgress);
      else await selectVideoFramesMode(pop, chip);
      pop = findSettingsPopover(chip) || pop;
    }

    await selectAspectRatio(pop, chip, mode, aspectRatio);
    pop = findSettingsPopover(chip) || pop;

    await pick('Số lượng x1', SELECTORS.countX1);
    pop = findSettingsPopover(chip) || pop;

    await selectFlowModel(pop, chip, mode, modelName);

    // Độ phân giải + độ dài: chỉ hiện sau khi đã chọn model (vd Omni 1.2 Flash)
    if (mode === 'video' && videoSettings && globalThis.SuperToolFlowVideo) {
      await globalThis.SuperToolFlowVideo.applyAfterModel(() => findSettingsPopover(chip) || pop, chip, videoSettings, reportProgress);
    }

    await closeSettingsPopover(chip);
  } catch (e) {
    console.warn('[Google Flow] Lỗi cài đặt:', e.message);
    reportProgress(`⚠️ Lỗi cấu hình Flow (${mode}): ${e.message}`);
  }
}

// ---------------------------------------------------------------------------
// Image picker and Start Frame selection
// ---------------------------------------------------------------------------
function hasStartFrameAttached() {
  const input = findPromptInput();
  if (!input) return false;
  const root = getComposerRoot(input);

  // 1. Composer thumbnails sitting just above prompt input
  if (composerThumbs().length > 0) return true;

  // 2. Any visible media inside composer card (images, videos, canvases)
  if (root) {
    const media = Array.from(root.querySelectorAll('img, video, canvas, image')).filter(isVisible).filter(el => {
      const r = el.getBoundingClientRect();
      return r.width >= 20 && r.height >= 20;
    });
    if (media.length > 0) return true;

    // 3. Elements with background-image inside composer card
    const bgEls = Array.from(root.querySelectorAll('div, span, button, [role="button"]')).filter(isVisible).filter(el => {
      const r = el.getBoundingClientRect();
      if (r.width < 20 || r.height < 20) return false;
      const bg = window.getComputedStyle(el).backgroundImage;
      return bg && (bg.includes('blob:') || bg.includes('data:') || (bg.includes('url(') && !bg.includes('gradient')));
    });
    if (bgEls.length > 0) return true;

    // 4. Remove / clear button for attached frame
    const rm = Array.from(root.querySelectorAll('button, [role="button"]')).filter(isVisible).find(b => {
      const t = `${b.getAttribute('aria-label') || ''} ${normText(b)}`;
      return /xoá|xóa|remove|delete|clear|gỡ/i.test(t) && !/câu lệnh|prompt|dự án|project/i.test(t);
    });
    if (rm) return true;
  }

  // 5. Start slot element specifically
  const slot = findClickable(SELECTORS.startFrameSlot);
  if (slot) {
    if (slot.querySelector('img, video, canvas, image')) return true;
    const bg = window.getComputedStyle(slot).backgroundImage;
    if (bg && (bg.includes('blob:') || bg.includes('data:') || (bg.includes('url(') && !bg.includes('gradient')))) return true;
  }

  return false;
}

// Paste base_image directly into Flow as start frame (user's preferred and fastest method)
async function pasteBaseImageToStartFrame(file, label) {
  reportProgress(`${label}: dán base_image vào Flow làm khung bắt đầu...`);

  const input = findPromptInput();
  const slot = findClickable(SELECTORS.startFrameSlot);
  const root = input ? getComposerRoot(input) : document;

  const dispatchPaste = (el) => {
    if (!el) return;
    try {
      if (typeof el.focus === 'function') el.focus();
      const dt = new DataTransfer();
      dt.items.add(file);
      const ev = new ClipboardEvent('paste', {
        clipboardData: dt,
        bubbles: true,
        cancelable: true,
        composed: true
      });
      el.dispatchEvent(ev);
    } catch (e) {
      console.warn('[Google Flow] Lỗi dispatch paste:', e.message);
    }
  };

  const dispatchDrop = (el) => {
    if (!el) return;
    try {
      const dt = new DataTransfer();
      dt.items.add(file);
      el.dispatchEvent(new DragEvent('dragenter', { bubbles: true, cancelable: true, dataTransfer: dt }));
      el.dispatchEvent(new DragEvent('dragover', { bubbles: true, cancelable: true, dataTransfer: dt }));
      el.dispatchEvent(new DragEvent('drop', { bubbles: true, cancelable: true, dataTransfer: dt }));
    } catch (e) {
      console.warn('[Google Flow] Lỗi dispatch drop:', e.message);
    }
  };

  // Step 1: Paste directly to prompt input (matches how pasteUploadToLibrary attaches in Image mode)
  if (input) {
    input.focus();
    await sleep(200);
    dispatchPaste(input);
  }

  // Poll for attachment
  for (let i = 0; i < 6; i++) {
    await sleep(500);
    if (hasStartFrameAttached()) return true;
  }

  // Step 2: Try focusing/clicking Start slot and pasting to it
  if (slot) {
    try { slot.focus(); } catch (e) {}
    try { slot.click(); } catch (e) {}
    await sleep(300);
    dispatchPaste(slot);
    if (input) dispatchPaste(input);

    for (let i = 0; i < 6; i++) {
      await sleep(500);
      if (hasStartFrameAttached()) return true;
    }
  }

  // Step 3: Try pasting to composer card container & active element
  dispatchPaste(root);
  if (document.activeElement && document.activeElement !== input && document.activeElement !== slot) {
    dispatchPaste(document.activeElement);
  }

  for (let i = 0; i < 6; i++) {
    await sleep(500);
    if (hasStartFrameAttached()) return true;
  }

  // Step 4: Try drag and drop onto Start slot & input
  if (slot) dispatchDrop(slot);
  if (input) dispatchDrop(input);

  for (let i = 0; i < 6; i++) {
    await sleep(500);
    if (hasStartFrameAttached()) return true;
  }

  // Step 5: Wait if Flow is showing "Đang tải lên" / "uploading"
  for (let i = 0; i < 20 && /đang tải lên|uploading/i.test(document.body.innerText || ''); i++) {
    await sleep(1000);
    if (hasStartFrameAttached()) return true;
  }

  return hasStartFrameAttached();
}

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

async function closePickerDialog() {
  await handleConsentDialogs();
  pressEscape();
  await sleep(500);
  const dialog = getDialogRoot();
  if (dialog) {
    const closeBtn = Array.from(dialog.querySelectorAll('button, [role="button"]')).filter(isVisible)
      .find(b => SELECTORS.closeDialog.test(normText(b)) || SELECTORS.closeDialog.test(b.getAttribute('aria-label') || ''));
    if (closeBtn) closeBtn.click();
    await sleep(500);
  }

  // The ingredient picker ignores a scripted Escape and has no close button: a dialog left open swallows the
  // next click (the first "Bắt đầu tạo" only closed it). Use a real Escape key, then a real click outside it.
  if (getDialogRoot()) {
    await handleConsentDialogs();
    await trustedKey('Escape');
    await sleep(600);
  }
  if (getDialogRoot()) {
    await trustedClickAt(5, window.innerHeight - 5); // bottom-left corner: only the footer notice is there
    await sleep(600);
  }
  if (getDialogRoot()) {
    if (await handleConsentDialogs()) await sleep(600);
  }
  if (getDialogRoot()) reportProgress('⚠️ Không đóng được hộp chọn thành phần của Flow');
}

async function selectNewestImageAsStartFrame(image, label) {
  const slot = findClickable(SELECTORS.startFrameSlot);
  if (!slot) throw new Error('Không thấy khung "Bắt đầu" trong chế độ Khung hình');
  slot.click();
  await sleep(1500);

  const dialog = getDialogRoot();
  if (!dialog) {
    reportProgress(`${label}: không thấy hộp thoại chọn ảnh khung`);
    return false;
  }
  const imagesTab = findClickable(SELECTORS.imageTab, null, dialog);
  if (imagesTab) { imagesTab.click(); await sleep(1000); }

  const idMatch = /\/image\/([0-9a-f-]{20,})/i.exec(image.url || '');
  const wantedId = idMatch ? idMatch[1] : null;

  const thumbs = () => Array.from(dialog.querySelectorAll('img')).filter(isVisible)
    .filter(i => { const w = i.getBoundingClientRect().width; return w >= 24 && w <= 140; })
    .sort((a, b) => a.getBoundingClientRect().top - b.getBoundingClientRect().top || a.getBoundingClientRect().left - b.getBoundingClientRect().left);

  const rows = thumbs().map(img => {
    const row = img.closest('[role="option"], [role="button"], button, li') || img.parentElement;
    return { row, text: normText(row), src: img.currentSrc || img.src || '' };
  });

  const titleKey = (image.title || '').slice(0, 25).trim();
  let pick = null;
  if (wantedId) pick = rows.find(r => r.src.includes(wantedId)) || null;
  if (!pick && titleKey.length >= 6) pick = rows.find(r => r.text.includes(titleKey)) || null;
  // No guessing: if the generated image can't be identified by id or title, report failure so the
  // caller re-uploads base_image.png (deterministic) instead of risking the wrong start frame.
  if (!pick) {
    reportProgress(`${label}: không nhận diện chắc chắn được ảnh vừa tạo trong thư viện (${rows.length} ảnh), sẽ tải lại base_image.`);
    await closePickerDialog();
    return false;
  }

  pick.row.click();
  await sleep(1500);

  const addBtn = findClickable(SELECTORS.addToPrompt);
  if (addBtn) { addBtn.click(); await sleep(1500); }

  if (getDialogRoot()) await closePickerDialog();
  reportProgress(`${label}: đã gắn ảnh vào khung "Bắt đầu"`);
  return true;
}

async function uploadStartFrame(file, sceneIndex) {
  return uploadViaPicker(file, async () => {
    const slot = findClickable(SELECTORS.startFrameSlot);
    if (!slot) throw new Error('Không thấy ô "Bắt đầu"');
    slot.click();
    await sleep(1200);
  }, `Tải khung bắt đầu cảnh ${sceneIndex}`);
}

// ---------------------------------------------------------------------------
// Reference upload / picker helpers (ported from tool-ai-review, proven against the live Flow UI)
// ---------------------------------------------------------------------------
const uploadedNames = new Set();

// openFn opens the picker (clicks the start-frame slot, or the composer "+").
// Uploads the file (once per file name), selects it in the list and confirms with "Thêm vào câu lệnh".
async function uploadViaPicker(file, openFn, label) {
  // `let`: after an upload from disk the library shows the disk file's name, which the item search must use
  let fileName = file.name;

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
      if (!/đang tải lên|uploading/i.test(scopeText)) break;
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
  await handleConsentDialogs();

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
    // Flow's upload button opens a native file dialog from an input that never enters the page. When the file
    // exists on disk, let the extension intercept that dialog and fill in the path (no window pops up).
    if (upload && file.diskPath) {
      const r = upload.getBoundingClientRect();
      const res = await new Promise(resolve => {
        try {
          chrome.runtime.sendMessage({
            action: 'UPLOAD_VIA_FILE_CHOOSER',
            x: Math.round(r.left + r.width / 2),
            y: Math.round(r.top + r.height / 2),
            filePath: file.diskPath
          }, resp => resolve(resp || { ok: false, error: (chrome.runtime.lastError && chrome.runtime.lastError.message) || 'không có phản hồi' }));
        } catch (e) { resolve({ ok: false, error: e.message }); }
      });
      if (res.ok) {
        fileName = file.diskPath.split(/[\\/]/).pop();
        uploadedNames.add(fileName);
        reportProgress(`${label}: đã tải ${fileName} lên qua hộp chọn tệp của Flow`);
        if (await confirmPicked()) return true;
        reportProgress(`${label}: ⚠️ đã tải ${fileName} lên nhưng không chọn/thêm được vào câu lệnh`);
        dumpFlowDom('Kẹt ở hộp thoại chọn ảnh');
        await closePickerDialog();
        return false;
      }
      reportProgress(`${label}: ⚠️ tải qua hộp chọn tệp thất bại (${res.error})`);
    } else if (upload) {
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

// Image mode: paste the reference photos (like Ctrl+V). Flow puts pasted images into the project's media library
// without any upload dialog; they are then attached to the prompt through "Thêm thành phần" (addReferenceImage).
async function pasteUploadToLibrary(files, label) {
  const input = findPromptInput();
  if (!input || !files.length) return false;

  await handleConsentDialogs();

  const pageHasAll = () => {
    const text = document.body.innerText || '';
    return files.every(f => text.includes(f.name));
  };
  if (files.every(f => uploadedNames.has(f.name)) && pageHasAll()) return true;

  input.focus();
  const dt = new DataTransfer();
  files.forEach(f => dt.items.add(f));
  input.dispatchEvent(new ClipboardEvent('paste', { clipboardData: dt, bubbles: true, cancelable: true }));

  // Wait until every file name shows up in the project, then until Flow has finished uploading
  for (let i = 0; i < 20 && !pageHasAll(); i++) {
    await sleep(1000);
    await handleConsentDialogs();
  }
  for (let i = 0; i < 40 && /đang tải lên|uploading/i.test(document.body.innerText || ''); i++) {
    await sleep(1000);
    await handleConsentDialogs();
  }
  const ok = pageHasAll();
  if (ok) files.forEach(f => uploadedNames.add(f.name));
  reportProgress(`${label}: dán ${files.length} ảnh tham chiếu vào Flow → ${ok ? 'đã vào thư viện của dự án' : '⚠️ chưa thấy ảnh trong thư viện'}`);
  return ok;
}

// Fallback: reference photos are added from the "+" button of the composer
async function addReferenceImage(file, sceneIndex) {
  return uploadViaPicker(file, async () => {
    await handleConsentDialogs();
    const input = findPromptInput();
    const root = input ? getComposerRoot(input) : document;
    const composerButtons = Array.from(root.querySelectorAll('button, [role="button"]')).filter(isVisible);
    const inputLeft = input ? input.getBoundingClientRect().left : Infinity;
    // Flow labels it "Thêm thành phần vào ô nhập câu lệnh" or "Trình đơn thêm nội dung nghe nhìn"
    const plus = composerButtons.find(b => /thêm thành phần|trình đơn thêm|add (ingredient|media|reference)/i.test(`${b.getAttribute('aria-label') || ''} ${normText(b)}`)) ||
      composerButtons
      .filter(b => {
        const t = `${b.getAttribute('aria-label') || ''} ${normText(b)}`;
        return !/x[1-4]\s*$/i.test(normText(b)) &&
               !/nano\s*banana|imagen|veo|omni|arrow_forward|arrow_upward|gửi|send|submit/i.test(t) &&
               !/tác nhân|agent|bắt đầu|kết thúc|hoán đổi|swap|xoá|xóa|clear|điều kiện|cài đặt/i.test(t);
      })
      .sort((a, b) => {
        const aLeft = a.getBoundingClientRect().left < inputLeft ? 0 : 1;
        const bLeft = b.getBoundingClientRect().left < inputLeft ? 0 : 1;
        if (aLeft !== bLeft) return aLeft - bLeft;
        return a.getBoundingClientRect().left - b.getBoundingClientRect().left;
      })[0];
    if (!plus) throw new Error('Không thấy nút "+" để thêm ảnh tham chiếu (có thể Flow chưa ở chế độ Hình ảnh)');
    plus.click();
  }, `Cảnh ${sceneIndex} (ảnh tham chiếu ${file.name})`);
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

    // Flow usually attaches pasted photos to the prompt box right away: then the picker is not needed at all
    // (opening it cost ~20s on an empty list, and the dialog left open swallowed the first "Bắt đầu tạo" click)
    await sleep(800);
    await handleConsentDialogs();
    if (composerThumbs().length === refFiles.length) {
      reportProgress(`${label}: ảnh tham chiếu đã nằm trong khung nhập sau khi dán, bỏ qua bước chọn từ thư viện`);
      return true;
    }

    for (const file of refFiles) {
      try {
        await addReferenceImage(file, sceneIndex);
      } catch (e) {
        reportProgress(`${label}: ⚠️ không thêm được ảnh tham chiếu ${file.name}: ${e.message}`);
      }
    }
    await sleep(1000);
    await handleConsentDialogs();
    const n = composerThumbs().length;
    reportProgress(`${label}: khung nhập có ${n}/${refFiles.length} ảnh đính kèm (lần thử ${attempt}/3)`);
    if (n === refFiles.length) return true;
  }
  return false;
}

// ---------------------------------------------------------------------------
// Composer & Submit
// ---------------------------------------------------------------------------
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
    if (Array.from(root.querySelectorAll('button, [role="button"]')).filter(isVisible).length >= 3) break;
  }
  return root;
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

function setFlowPrompt(inputEl, text) {
  if (!inputEl) return;
  inputEl.focus();

  const tag = inputEl.tagName.toLowerCase();
  if (tag === 'textarea' || tag === 'input') {
    // 1. Try Native Property Setter (penetrates React/Angular/Wiz virtual DOM state tracking)
    const proto = tag === 'textarea' ? window.HTMLTextAreaElement.prototype : window.HTMLInputElement.prototype;
    const setter = Object.getOwnPropertyDescriptor(proto, 'value')?.set;
    if (setter) {
      setter.call(inputEl, text);
    } else {
      inputEl.value = text;
    }

    // 2. Clear and insert via execCommand if value is empty or not matching
    if ((inputEl.value || '').trim() !== text.trim()) {
      try {
        document.execCommand('selectAll', false, null);
        document.execCommand('delete', false, null);
        document.execCommand('insertText', false, text);
      } catch (e) {}
    }

    // 3. Dispatch standard input events with composed: true to penetrate shadow DOM
    try {
      inputEl.dispatchEvent(new InputEvent('beforeinput', { bubbles: true, composed: true, inputType: 'insertText', data: text }));
    } catch (e) {}
    inputEl.dispatchEvent(new Event('input', { bubbles: true, composed: true }));
    inputEl.dispatchEvent(new Event('change', { bubbles: true, composed: true }));
    inputEl.dispatchEvent(new KeyboardEvent('keydown', { bubbles: true, composed: true, key: ' ' }));
    inputEl.dispatchEvent(new KeyboardEvent('keyup', { bubbles: true, composed: true, key: ' ' }));
  } else {
    // Contenteditable or role=textbox
    document.execCommand('selectAll', false, null);
    document.execCommand('delete', false, null);
    const ok = document.execCommand('insertText', false, text);
    if (!ok) inputEl.innerText = text;
    inputEl.dispatchEvent(new Event('input', { bubbles: true, composed: true }));
    inputEl.dispatchEvent(new Event('change', { bubbles: true, composed: true }));
  }
}

// opts.waitRender === false: return as soon as Flow has accepted the request (parallel video mode)
async function submitPrompt(label, promptText, kind, opts = {}) {
  const waitRender = opts.waitRender !== false;
  await dismissOverlays();
  const promptInput = findPromptInput();
  if (!promptInput) {
    throw new Error(`Không tìm thấy ô nhập prompt Flow (URL: ${location.href}).`);
  }
  submittedPrompts.add(normSpace(promptText));
  setFlowPrompt(promptInput, promptText);
  reportProgress(`${label}: đã điền prompt (${promptText.length} ký tự)`);
  await sleep(1000);

  // Verify prompt was retained
  if (promptBoxTextLength() <= 20) {
    reportProgress(`${label}: ⚠️ Prompt chưa lưu vào ô nhập, thử nhập lại qua execCommand...`);
    promptInput.focus();
    try {
      document.execCommand('selectAll', false, null);
      document.execCommand('insertText', false, promptText);
    } catch (e) {}
    promptInput.dispatchEvent(new Event('input', { bubbles: true, composed: true }));
    await sleep(800);
  }

  if (promptBoxTextLength() <= 20) {
    throw new Error(`${label}: không điền được prompt vào ô nhập của Flow.`);
  }

  // Ensure Flow has registered the prompt and enabled the generate button
  for (let waitBtn = 0; waitBtn < 8; waitBtn++) {
    const btn = findGenerateButtonNear(findPromptInput());
    if (btn && !btn.disabled && btn.getAttribute('aria-disabled') !== 'true') {
      break;
    }
    // Nudge the input box to trigger Flow's input listener if button is still disabled
    const box = findPromptInput();
    if (box) {
      box.focus();
      try {
        document.execCommand('insertText', false, ' ');
        document.execCommand('delete', false, null);
      } catch (e) {}
      box.dispatchEvent(new Event('input', { bubbles: true, composed: true }));
      box.dispatchEvent(new Event('change', { bubbles: true, composed: true }));
    }
    await sleep(500);
  }

  if (getDialogRoot()) await closePickerDialog();

  const snapshot = mediaSnapshot(kind);

  // A different way of pressing "send" on every attempt: when one way misses, repeating it misses again
  const METHODS = ['trusted-click', 'script-click', 'trusted-enter', 'trusted-click'];
  const METHOD_LABEL = {
    'trusted-click': 'click thật', 'script-click': 'click bằng script', 'trusted-enter': 'phím Enter thật'
  };

  const clickGenerate = async (method) => {
    // Ensure prompt is still present before clicking generate
    const curBox = findPromptInput();
    if (curBox && promptBoxTextLength() <= 20) {
      setFlowPrompt(curBox, promptText);
      await sleep(500);
    }

    const btn = findGenerateButtonNear(findPromptInput());
    if (!btn) {
      reportProgress(`${label}: ⚠️ không thấy nút gửi đang bật, thử phím Enter`);
      method = 'trusted-enter';
    }

    if (btn) {
      btn.scrollIntoView({ block: 'nearest' });
      await sleep(200);
      // Something covering the button (settings popover, picker...) swallows the click: close it first
      const r = btn.getBoundingClientRect();
      const top = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2);
      if (top && top !== btn && !btn.contains(top)) {
        reportProgress(`${label}: nút gửi đang bị che bởi "${normText(top).slice(0, 40) || top.tagName}", đóng lớp phủ trước khi bấm`);
        await trustedKey('Escape');
        await sleep(500);
        if (getDialogRoot()) await closePickerDialog();
      }
    }

    reportProgress(`${label}: bấm nút tạo video/ảnh (${METHOD_LABEL[method]})`);
    if (method === 'trusted-click') {
      if (!(await trustedClick(btn))) btn.click();
    } else if (method === 'script-click') {
      for (const type of ['pointerdown', 'mousedown', 'pointerup', 'mouseup']) {
        btn.dispatchEvent(new MouseEvent(type, { bubbles: true, cancelable: true, view: window }));
      }
      btn.click();
    } else {
      const box = findPromptInput();
      if (box) box.focus();
      await trustedKey('Enter');
    }
  };

  // Accepted requests show up within a few seconds (the prompt box empties), so in parallel mode a short wait is
  // enough before trying another way; sequential/image generation keeps the longer wait for its progress UI.
  const waitSeconds = waitRender ? 30 : 12;
  let started = false;
  for (let attempt = 1; attempt <= METHODS.length && !started; attempt++) {
    if (attempt > 1) {
      reportProgress(`${label}: Flow chưa nhận lệnh, thử lại lần ${attempt} bằng cách khác...`);
      // Refill prompt if it was cleared by previous attempt without starting
      const box = findPromptInput();
      if (box && promptBoxTextLength() <= 20) {
        setFlowPrompt(box, promptText);
        await sleep(1000);
      }
      await sleep(1500);
    }
    const renderingBefore = renderingCount();
    // Only error notices that appear AFTER this click can belong to this request
    rememberExistingFlowErrors();
    await clickGenerate(METHODS[attempt - 1]);
    await sleep(1500);
    checkPolicyViolation();
    started = await waitForGenerationStart(kind, snapshot, waitSeconds, { renderingBefore, ownSignalsOnly: !waitRender });
  }

  if (!started) {
    checkPolicyViolation();
    throw new Error(`${label}: đã bấm tạo nhưng Google Flow không bắt đầu xử lý ${kind}.`);
  }

  if (waitRender) await waitForRender(kind, snapshot, label);
  return snapshot;
}

// The enabled "send" button of the composer. Searched inside the composer first: page-wide, the first text
// containing "Bắt đầu tạo" can be the empty-project hint "Bắt đầu tạo hoặc thả nội dung nghe nhìn".
function findGenerateButtonNear(promptInput) {
  const enabled = root => Array.from(root.querySelectorAll('button, div[role="button"]'))
    .filter(b => isVisible(b) && !b.disabled && b.getAttribute('aria-disabled') !== 'true');
  const labelOf = b => `${b.getAttribute('aria-label') || ''} ${b.getAttribute('title') || ''} ${normText(b)}`;
  const isSend = b => SELECTORS.generateButton.test(labelOf(b)) && !/thả nội dung|drop/i.test(labelOf(b));

  if (promptInput) {
    const inComposer = enabled(getComposerRoot(promptInput));
    const explicit = inComposer.find(isSend);
    if (explicit) return explicit;
    // Icon-only send arrow: the right-most labelled send/arrow button of the composer
    const arrows = inComposer.filter(b => /arrow_forward|arrow_upward|gửi|send|submit/i.test(labelOf(b)));
    arrows.sort((a, b) => b.getBoundingClientRect().right - a.getBoundingClientRect().right);
    if (arrows[0]) return arrows[0];

    // Fallback: the rightmost enabled button in the composer container
    if (inComposer.length > 0) {
      inComposer.sort((a, b) => b.getBoundingClientRect().right - a.getBoundingClientRect().right);
      const rightmost = inComposer[0];
      // Make sure it's not the mode chip / format dropdown on the left
      if (rightmost && rightmost.getBoundingClientRect().left > promptInput.getBoundingClientRect().left) {
        return rightmost;
      }
    }
  }
  return enabled(document).find(isSend) || null;
}

function promptBoxTextLength() {
  const box = findPromptInput();
  return box ? (box.value || box.innerText || '').trim().length : 0;
}

// Prompts sent in this tab (whitespace-normalized). Flow shows them again in the prompt box and under every
// generated card, and a motion prompt can itself contain words like "không thể" or "chính sách": that text
// must never be mistaken for an error message from Flow.
const submittedPrompts = new Set();
const normSpace = s => String(s || '').replace(/\s+/g, ' ').trim();

function isOurPromptText(t) {
  const n = normSpace(t);
  for (const p of submittedPrompts) {
    if (p.includes(n)) return true;
  }
  return false;
}

// Error notices already on the page when the current request was made (e.g. a failed card from an earlier
// attempt in this reused project): they say nothing about the new request and must not fail it again.
let knownErrorEls = new WeakSet();
function rememberExistingFlowErrors() {
  for (const e of detectFlowErrors(true)) knownErrorEls.add(e.el);
}

// Text made only of icon ligature names ("refreshundodelete_forever" = the refresh/undo/delete toolbar that
// appears when the mouse is over a NORMAL card) is not a message
function isIconOnlyText(t) {
  return /^[a-z0-9_]+$/.test(String(t || '').replace(/\s+/g, ''));
}

function classifyErrorText(t) {
  if (!t || t.length <= 5 || isIconOnlyText(t) || isOurPromptText(t)) return null;
  if (SELECTORS.policyViolation.test(t)) return 'POLICY';
  if (SELECTORS.transientError.test(t)) return 'TRANSIENT';
  return null;
}

// Every NEW error notice on the page ({ type, message, el }), or only the first one
function detectFlowErrors(collectAll = false) {
  const found = [];
  const add = (type, message, el) => {
    if (!el || knownErrorEls.has(el) || found.some(f => f.el === el)) return false;
    found.push({ type, message, el });
    return !collectAll;
  };

  // 1. Alerts, toasts, snackbars: only when they actually say something went wrong
  const alertEls = Array.from(document.querySelectorAll(
    '[role="alert"], [aria-live="assertive"], .toast, .snackbar, [class*="error-banner" i], [class*="alert-banner" i], [class*="toast" i], [class*="snackbar" i]'
  )).filter(isVisible);
  for (const el of alertEls) {
    const t = normText(el);
    const type = classifyErrorText(t);
    if (type && add(type, t, el)) return found;
  }

  // 2. Cards with a retry button AND error wording. A "Tạo lại"/refresh button alone is the normal hover
  //    toolbar of every finished card, not a failure.
  const retryBtns = Array.from(document.querySelectorAll('button, [role="button"], a')).filter(isVisible)
    .filter(b => {
      const t = `${b.getAttribute('aria-label') || ''} ${normText(b)}`;
      return /thử lại|retry|tạo lại/i.test(t) && !/câu lệnh|prompt/i.test(t);
    });
  for (const btn of retryBtns) {
    const card = btn.closest('[role="gridcell"], [role="listitem"], .card') || btn.parentElement;
    const cardText = card ? normText(card).slice(0, 200) : '';
    const type = classifyErrorText(cardText);
    if (type && add(type, cardText, card)) return found;
  }

  // 3. Error / warning icons inside cards, with some real text next to them
  const errorIcons = Array.from(document.querySelectorAll('i, span, svg')).filter(isVisible)
    .filter(el => {
      const t = normText(el).toLowerCase();
      const cls = (el.className || '').toString().toLowerCase();
      return (t === 'error' || t === 'warning' || t === 'error_outline' || t === 'report_problem') &&
             (cls.includes('icon') || cls.includes('material') || cls.includes('symbol'));
    });
  for (const icon of errorIcons) {
    const card = icon.closest('[role="gridcell"], [role="listitem"], div');
    if (!card || card.closest('nav, header, [role="navigation"]')) continue;
    const cardText = normText(card).slice(0, 200);
    if (cardText.length > 3 && !isIconOnlyText(cardText) && !isOurPromptText(cardText)) {
      if (add(SELECTORS.policyViolation.test(cardText) ? 'POLICY' : 'TRANSIENT', cardText, card)) return found;
    }
  }

  // 4. Plain text nodes with error or policy wording
  const candidates = Array.from(document.querySelectorAll('div, span, p, [role="status"]'))
    .filter(el => isVisible(el) && !el.closest('[contenteditable="true"], textarea, script, style'));
  for (const el of candidates) {
    if (el.children.length > 2) continue;
    const t = (el.textContent || '').trim();
    if (t.length >= 250) continue;
    const type = classifyErrorText(t);
    if (type && add(type, t, el)) return found;
  }

  return found;
}

function detectFlowError() {
  return detectFlowErrors(false)[0] || null;
}

function checkPolicyViolation() {
  const err = detectFlowError();
  if (err) {
    if (err.type === 'POLICY') {
      throw new Error(`Google Flow báo vi phạm chính sách: "${err.message}"`);
    } else {
      throw new Error(`Google Flow tạo nội dung thất bại: "${err.message}"`);
    }
  }
}

// Signals that THIS request was accepted:
//  - Flow empties the prompt box once it has accepted a request (often before any progress shows up)
//  - one more generation is in progress than before the click
// With opts.ownSignalsOnly (parallel mode) only those count: earlier scenes are still rendering or finishing,
// so "something is rendering" or "a new video appeared" says nothing about this scene.
async function waitForGenerationStart(kind, snapshot, seconds = 15, opts = {}) {
  for (let i = 0; i < seconds; i++) {
    await sleep(1000);
    checkPolicyViolation();

    // 1. Direct generation signals: new progress bar or rendering count increased
    if (opts.renderingBefore !== undefined && renderingCount() > opts.renderingBefore) return true;
    if (isRenderInProgress()) return true;
    if (newMedia(kind, snapshot).length > 0) return true;

    // 2. Check if prompt box emptied. An empty box ONLY indicates start if not accompanied by a prompt error
    if (promptBoxTextLength() <= 20) {
      // Check for prompt validation error (tooltip "Prompt must be provided" or similar)
      const hasPromptError = /prompt must be provided|nhập câu lệnh/i.test(document.body.innerText) ||
        Array.from(document.querySelectorAll('[role="tooltip"], .tooltip, [class*="tooltip" i]'))
          .some(t => isVisible(t) && /prompt must be provided|nhập câu lệnh/i.test(t.textContent || ''));

      if (!hasPromptError) {
        // Wait up to 3s to confirm rendering actually starts
        for (let check = 0; check < 3; check++) {
          if (opts.renderingBefore !== undefined && renderingCount() > opts.renderingBefore) return true;
          if (isRenderInProgress() || newMedia(kind, snapshot).length > 0) return true;
          await sleep(1000);
        }
      }
    }
  }
  return false;
}

function isRenderInProgress() {
  if (document.querySelector('[role="progressbar"], .loading, .rendering')) return true;
  return Array.from(document.querySelectorAll('span, div, p')).some(el =>
    el.children.length === 0 && /^\d{1,3}\s?%$/.test((el.textContent || '').trim()));
}

async function waitForRender(kind, snapshot, label) {
  let waited = 0;
  // Image takes 10-30s normally, max 120s (2 mins). Video takes longer, up to 480s (8 mins).
  const maxWait = kind === 'image' ? 120000 : 480000;
  const interval = 2000;
  let renderStarted = false;
  let idlePolls = 0;

  while (waited < maxWait) {
    if (window.__TOOL_AI_SALE_ABORTED) throw new Error('Tiến trình bị hủy');
    await sleep(interval);
    waited += interval;

    // Detect explicit error banners, alerts, or retry cards immediately
    checkPolicyViolation();

    const inProgress = isRenderInProgress();
    const rendering = renderingCount();
    if (inProgress || rendering > 0) {
      renderStarted = true;
      idlePolls = 0;
    }

    if (waited % (kind === 'image' ? 8000 : 16000) === 0) {
      reportProgress(`${label}: đang render ${kind}... (${Math.round(waited / 1000)}s)`);
    }

    const fresh = newMedia(kind, snapshot);
    if (!inProgress && fresh.length > 0 && waited >= (kind === 'image' ? 4000 : 8000)) {
      return;
    }

    // Silent failure: nothing rendering and nothing new for a long time. Flow's newer tiles do not always show a
    // "%" while working, so judging this after ~12s failed requests that were still being processed; explicit
    // error notices are still caught immediately by checkPolicyViolation() above.
    if (waited >= (kind === 'image' ? 60000 : 120000) && !inProgress && rendering === 0 && fresh.length === 0) {
      idlePolls++;
      if (idlePolls >= 5) {
        // Last chance to check if Flow posted an error
        checkPolicyViolation();
        throw new Error(`Google Flow đã dừng xử lý nhưng không tạo được ${kind === 'image' ? 'hình ảnh' : 'video'} nào (Flow bị lỗi render hoặc quá tải).`);
      }
    }
  }
  throw new Error(`${label}: hết thời gian chờ Flow render ${kind} (${Math.round(maxWait / 1000)}s)`);
}

// ---------------------------------------------------------------------------
// Media Snapshot & Extraction
// ---------------------------------------------------------------------------
function mediaSnapshot(kind) {
  const snap = new Set(Array.from(document.querySelectorAll(kind === 'image' ? 'img' : 'video, img')).map(el => el.currentSrc || el.src || ''));
  // Thẻ video đang có (theo phần tử): link ảnh thu nhỏ của Flow có thể đổi (link ký tên làm mới), nên chỉ so link thì
  // thẻ CŨ bị tưởng là video mới → lưu nhầm video cảnh khác (sai thứ tự)
  if (kind === 'video') snap.cardContainers = new Set(getAllVideoCards().map(c => c.container));
  return snap;
}

// Thẻ video tạo SAU snapshot: phần tử thẻ mới VÀ link mới; theo thứ tự trên trang (Flow xếp mới nhất lên đầu)
function newVideoCardsSince(snapshot) {
  if (!snapshot || !snapshot.cardContainers) return videoCards(snapshot);
  return getAllVideoCards().filter(c =>
    !snapshot.cardContainers.has(c.container) && !snapshot.has(c.src) &&
    !Array.from(snapshot.cardContainers).some(old => old.contains(c.container) || c.container.contains(old)));
}

function newMedia(kind, snapshot) {
  const current = Array.from(document.querySelectorAll(kind === 'image' ? 'img' : 'video, img'));
  const fresh = [];
  for (const el of current) {
    const src = el.currentSrc || el.src || '';
    if (src && !snapshot.has(src) && isVisible(el)) {
      if (kind === 'video' && el.tagName.toLowerCase() === 'img') {
        const container = el.closest('a, button, [role="button"], [role="gridcell"], li') || el.parentElement || el;
        if (!isVideoCard(container)) {
          // It's an image card (pasted base_image), not a video card - skip
          continue;
        }
      }
      const isCard = el.tagName.toLowerCase() === 'img' && kind === 'video';
      fresh.push({ el, src, isCard });
    }
  }
  return fresh;
}

// Video của lệnh vừa gửi = thẻ video MỚI duy nhất so với snapshot chụp ngay trước khi bấm tạo. Không lấy <video> đang
// phát trên trang (rê chuột qua thẻ cũ cũng làm Flow phát video cũ) và không đoán theo vị trí.
async function extractRenderedVideo(snapshot, label) {
  await switchToVideosTab();
  let cards = newVideoCardsSince(snapshot);
  for (let i = 0; i < 15 && !cards.length; i++) {
    await sleep(1000);
    cards = newVideoCardsSince(snapshot);
  }
  if (!cards.length) throw new Error(`${label}: không tìm thấy thẻ video mới vừa render trên Google Flow`);
  if (cards.length > 1) reportProgress(`${label}: ⚠️ có ${cards.length} thẻ video mới, lấy thẻ mới nhất (đầu danh sách)`);

  for (const card of cards) {
    const data = await openCardAndReadVideo(card, label);
    if (data && (data.url || data.base64)) return data;
  }
  throw new Error(`${label}: mở thẻ video mới nhưng không đọc được video`);
}

async function openCardAndReadVideo(card, label) {
  const container = card.container || (card.el && (card.el.closest('a, button, [role="button"], [role="gridcell"], li') || card.el.parentElement)) || card.el;
  const target = card.el || container;
  if (!container) return null;

  container.scrollIntoView({ block: 'center' });
  await sleep(400);

  // Play button or clickable child if available
  const playBtn = container.querySelector('button, [role="button"], [aria-label*="play" i], [aria-label*="phát" i], .play-icon, svg');
  const clickTarget = playBtn || container;

  // Real hardware click via debugger
  let trustedOk = await trustedClick(clickTarget);
  if (!trustedOk && clickTarget !== container) {
    trustedOk = await trustedClick(container);
  }
  if (!trustedOk) {
    container.click();
    if (target && target !== container) target.click();
    if (playBtn && playBtn !== container) playBtn.click();
  }
  reportProgress(`${label}: đã mở chi tiết video để lấy đường dẫn`);

  const openedAt = Date.now();
  await sleep(1500);

  const requestedMediaUrls = () => new Promise(resolve => {
    try {
      chrome.runtime.sendMessage({ action: 'GET_MEDIA_URLS', since: openedAt - 1500 }, res => {
        resolve((res && res.urls) || []);
      });
    } catch (e) { resolve([]); }
  });

  let src = '';
  let base64 = null;

  for (let i = 0; i < 20 && (!src || (!base64 && src.startsWith('blob:'))); i++) {
    // 1. Check for <video> tag specifically inside dialog, or inside card container, then page
    const modal = document.querySelector('[role="dialog"], [aria-modal="true"], .modal, [class*="viewer" i]');
    const candidateRoots = [modal, container, document].filter(Boolean);
    for (const root of candidateRoots) {
      const v = root.querySelector('video');
      if (v) {
        const s = v.currentSrc || v.src;
        if (s) { src = s; break; }
      }
    }
    // 2. Check for download/mp4 link
    if (!src) {
      const downloadA = (modal || container || document).querySelector('a[download], a[href*=".mp4"], a[href*="/video/"]');
      if (downloadA && downloadA.href) src = downloadA.href;
    }

    // If src is a blob: URL, fetch its base64 directly in the page context
    if (src && src.startsWith('blob:') && !base64) {
      try {
        const resp = await fetch(src);
        const blob = await resp.blob();
        if (blob && blob.size > 10000) {
          base64 = await blobToBase64(blob);
          break; // Successfully got unique video data from blob!
        }
      } catch (e) {
        // Blob fetch in content script may fail due to world isolation
      }
    }

    // 3. Network sniffed URL if no src or if src is blob without base64
    if (!src || (src.startsWith('blob:') && !base64)) {
      const urls = await requestedMediaUrls();
      if (urls.length) src = urls[urls.length - 1];
    }

    // Quick exit if we have a real network URL or base64
    if (base64 || (src && !/^blob:/i.test(src))) break;

    // Retry clicking card after 4s if viewer hasn't opened (no video tag or url yet)
    if (i === 3 && !src) {
      reportProgress(`${label}: chưa thấy video phát, bấm lại thẻ video...`);
      await trustedClick(clickTarget);
      container.click();
    }

    if (!src && !base64) await sleep(1000);
  }

  // Extract text strictly from viewer modal or card container, NEVER from document.body or composer
  const modal = document.querySelector('[role="dialog"], [aria-modal="true"], .modal, [class*="viewer" i], [class*="detail" i]');
  const viewerRoot = modal || container;

  let viewerText = '';
  if (viewerRoot) {
    const textEls = Array.from(viewerRoot.querySelectorAll('textarea, input, [contenteditable="true"], p, span, div, h1, h2, h3, h4'))
      .filter(el => {
        if (!isVisible(el)) return false;
        if (el.closest('[role="search"]') || el.type === 'search') return false;
        // Exclude global prompt input / composer
        if (el.closest('footer, [class*="composer" i], [class*="bottom" i]')) return false;
        return true;
      });
    const cardAttr = ((container && container.getAttribute('aria-label')) || '') + ' ' +
                     ((container && container.getAttribute('title')) || '');
    const parts = [
      viewerRoot.innerText || '',
      ...textEls.map(el => el.value || el.innerText || el.textContent || ''),
      cardAttr
    ];
    viewerText = normSpace(parts.join(' ')).slice(0, 20000);
  }

  await leaveVideoViewer(label);

  if (!src && !base64) {
    reportProgress(`${label}: ⚠️ không lấy được URL video.`);
    return null;
  }

  return { url: src, base64, viewerText };
}

async function leaveVideoViewer(label) {
  for (let attempt = 0; attempt < 3; attempt++) {
    const isStillInViewer = document.querySelector('video') || /\/edit\//.test(location.pathname);
    if (!isStillInViewer) break;

    const back = Array.from(document.querySelectorAll('button, [role="button"], a')).filter(isVisible)
      .find(b => {
        const text = `${b.getAttribute('aria-label') || ''} ${b.getAttribute('title') || ''} ${normText(b)}`.toLowerCase();
        return /quay lại|go back|^back$|^close$|^đóng$|arrow_back|close/i.test(text);
      });
    if (back) {
      await trustedClick(back).catch(() => {});
      back.click();
      await sleep(1000);
    } else {
      pressEscape();
      await sleep(600);
    }
  }
}

function cardTitle(imgEl) {
  let el = imgEl;
  for (let i = 0; i < 6 && el.parentElement; i++) {
    el = el.parentElement;
    const t = normText(el);
    if (t && t.length <= 160) return t.slice(0, 40);
  }
  return '';
}

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------
function findElByText(selector, regex) {
  try {
    return Array.from(document.querySelectorAll(selector)).find(el => regex.test(normText(el)));
  } catch (e) { return null; }
}

async function handleConsentDialogs() {
  const btns = Array.from(document.querySelectorAll('button, [role="button"]')).filter(isVisible);

  // 1. Consent dialog: "Quyền sử dụng hình ảnh này" / "Rights to use this image" -> click "Tôi đồng ý" / "I agree"
  const consentBtn = btns.find(b => {
    const t = `${b.getAttribute('aria-label') || ''} ${normText(b)}`.trim();
    return /^(tôi đồng ý|i agree|đồng ý|accept)$/i.test(t) ||
           /tôi đồng ý|i agree/i.test(t);
  });
  if (consentBtn) {
    reportProgress(`✓ Đã tự động chấp thuận điều khoản Flow ("${normText(consentBtn)}")`);
    consentBtn.click();
    await sleep(800);
    return true;
  }

  // 2. Feature / onboarding notice: "Đã hiểu, đóng thông báo giới thiệu" / "Got it"
  const introBtn = btns.find(b => {
    const t = `${b.getAttribute('aria-label') || ''} ${normText(b)}`.trim();
    return /đã hiểu|got it|đóng thông báo|close announcement/i.test(t);
  });
  if (introBtn) {
    reportProgress(`✓ Đã đóng thông báo giới thiệu Flow ("${normText(introBtn)}")`);
    introBtn.click();
    await sleep(500);
    return true;
  }

  return false;
}

async function dismissOverlays() {
  await handleConsentDialogs();
  pressEscape();
  await sleep(300);
}

async function trustedClick(el) {
  const r = el.getBoundingClientRect();
  const x = Math.round(r.left + r.width / 2);
  const y = Math.round(r.top + r.height / 2);
  return new Promise(resolve => {
    try {
      chrome.runtime.sendMessage({ action: 'TRUSTED_CLICK', x, y }, res => {
        resolve(res && res.ok);
      });
    } catch (e) { resolve(false); }
  });
}

function trustedClickAt(x, y) {
  return new Promise(resolve => {
    try {
      chrome.runtime.sendMessage({ action: 'TRUSTED_CLICK', x: Math.round(x), y: Math.round(y) }, res => resolve(res && res.ok));
    } catch (e) { resolve(false); }
  });
}

// A real key press through the debugger (scripted KeyboardEvents are ignored by some Flow dialogs)
function trustedKey(key) {
  return new Promise(resolve => {
    try {
      chrome.runtime.sendMessage({ action: 'TRUSTED_KEY', key }, res => resolve(res && res.ok));
    } catch (e) { resolve(false); }
  });
}

// ---------------------------------------------------------------------------
// Full-resolution image download
// ---------------------------------------------------------------------------
// Larger versions of an image URL: the original behind a Next.js "/_next/image?url=..&w=.." preview, the same
// preview at its largest width, and a googleusercontent URL without its "=w..-h.." size suffix.
function fullResUrlVariants(url) {
  const out = [];
  try {
    const u = new URL(url, location.href);
    if (/\/_next\/image/.test(u.pathname) && u.searchParams.get('url')) {
      out.push(new URL(u.searchParams.get('url'), location.href).href);
      const big = new URL(u.href);
      big.searchParams.set('w', '3840');
      big.searchParams.set('q', '100');
      out.push(big.href);
    }
    if (/googleusercontent\.com$/.test(u.hostname) || /ggpht\.com$/.test(u.hostname)) {
      if (/=[a-z]\d[^/]*$/i.test(u.href)) out.push(u.href.replace(/=[a-z]\d[^/]*$/i, '=s0'));
      else if (!/=/.test(u.pathname)) out.push(u.href + '=s0');
    }
  } catch (e) {}
  return out;
}

function srcsetUrls(el) {
  return String((el && el.getAttribute && el.getAttribute('srcset')) || '')
    .split(',')
    .map(part => part.trim().split(/\s+/))
    .filter(p => p[0])
    .map(([u, d]) => ({ u, n: parseFloat(d) || 0 }))
    .sort((a, b) => b.n - a.n)
    .map(x => x.u);
}

// Size of an image and the same image as a real PNG (Flow serves WebP previews; the file is saved as .png)
async function decodeToPng(base64) {
  try {
    const bin = atob(base64);
    const bytes = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
    const bitmap = await createImageBitmap(new Blob([bytes]));
    const canvas = document.createElement('canvas');
    canvas.width = bitmap.width;
    canvas.height = bitmap.height;
    canvas.getContext('2d').drawImage(bitmap, 0, 0);
    const png = canvas.toDataURL('image/png').split(',')[1];
    return { w: bitmap.width, h: bitmap.height, base64: png };
  } catch (e) {
    return null;
  }
}

async function fetchImageAnyway(url) {
  let base64 = await fetchImageViaBackground(url);
  if (!base64) {
    try {
      const resp = await fetch(url, { credentials: 'include' });
      if (resp.ok) base64 = await blobToBase64(await resp.blob());
    } catch (e) {}
  }
  return base64 || null;
}

async function fetchFullResImage(imgEl, label) {
  const tried = new Set();
  let best = null;
  // Only a bigger copy of THIS image counts: same shape as the generated tile. Flow's viewer also shows the
  // product reference photo (square), which was once taken for the generated image.
  const tileRatio = imgEl.naturalWidth && imgEl.naturalHeight ? imgEl.naturalWidth / imgEl.naturalHeight : 0;
  let ratio = tileRatio;
  const sameShape = img => !ratio || Math.abs(img.w / img.h - ratio) / ratio < 0.04;
  const tryUrls = async urls => {
    for (const url of urls) {
      if (!url || tried.has(url) || /^data:/.test(url)) continue;
      tried.add(url);
      const raw = await fetchImageAnyway(url);
      const img = raw && await decodeToPng(raw);
      if (!img || img.w < 64) continue;
      if (!ratio) ratio = img.w / img.h; // the tile's own picture comes first and sets the shape
      if (!sameShape(img)) continue;
      if (!best || img.w * img.h > best.w * best.h) best = { ...img, url };
    }
  };
  const urlsOf = el => {
    const base = [...srcsetUrls(el), el.currentSrc, el.src].filter(Boolean);
    return [...base.flatMap(fullResUrlVariants), ...base];
  };

  await tryUrls(urlsOf(imgEl));

  // Still a preview: open the image in Flow's viewer, which loads a larger version
  if (!best || best.w < 700) {
    const pageBefore = location.href;
    try {
      const card = imgEl.closest('a, button, [role="button"], [role="gridcell"], li') || imgEl;
      const before = new Set(Array.from(document.querySelectorAll('img')));
      card.click();
      for (let i = 0; i < 8; i++) {
        await sleep(1000);
        const opened = Array.from(document.querySelectorAll('img'))
          .filter(el => !before.has(el) && el.naturalWidth > (best ? best.w : 0) &&
            (!ratio || Math.abs(el.naturalWidth / el.naturalHeight - ratio) / ratio < 0.04));
        if (opened.length) {
          opened.sort((a, b) => b.naturalWidth * b.naturalHeight - a.naturalWidth * a.naturalHeight);
          await tryUrls(opened.flatMap(urlsOf));
          break;
        }
      }
    } catch (e) {}
    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', code: 'Escape', keyCode: 27, bubbles: true }));
    await sleep(800);
    // The click opened an image page instead of a viewer: go back to the project
    if (location.href !== pageBefore) {
      history.back();
      for (let i = 0; i < 10 && location.href !== pageBefore; i++) await sleep(500);
      await sleep(1000);
    }
  }

  if (best) {
    reportProgress(`${label}: lấy ảnh độ phân giải ${best.w}x${best.h}` +
      (best.w < 700 ? ' (⚠️ vẫn là ảnh nhỏ, chi tiết sản phẩm trong video có thể bị vẽ lại)' : ''));
  }
  return best;
}

function fetchImageViaBackground(url) {
  return new Promise(resolve => {
    try {
      chrome.runtime.sendMessage({ action: 'FETCH_IMAGE_BASE64', url }, res => {
        resolve((res && res.base64) || null);
      });
    } catch (e) { resolve(null); }
  });
}

function uploadClipViaExtension(slug, index, urlOrBase64, videoKey) {
  return new Promise((resolve, reject) => {
    chrome.runtime.sendMessage({
      action: 'UPLOAD_CLIP_HTTP',
      slug,
      index,
      videoKey: videoKey || null,
      blobUrl: urlOrBase64.startsWith('http') || urlOrBase64.startsWith('blob:') ? urlOrBase64 : null,
      base64: !urlOrBase64.startsWith('http') && !urlOrBase64.startsWith('blob:') ? urlOrBase64 : null
    }, res => {
      if (res && res.ok) resolve(res);
      else reject(new Error((res && res.error) || 'Upload clip error'));
    });
  });
}

function uploadImageViaExtension(slug, kind, base64) {
  return new Promise((resolve, reject) => {
    chrome.runtime.sendMessage({
      action: 'UPLOAD_IMAGE_HTTP',
      slug,
      kind,
      base64
    }, res => {
      if (res && res.ok) resolve(res);
      else reject(new Error((res && res.error) || 'Upload image error'));
    });
  });
}

// The service worker keeps time (page timers are throttled in background tabs), but a local timer always
// resolves too: when the worker never answered (restarted, extension reloaded), the job used to hang forever
// without a single log line (10 min in the motion step, 6 min in a Flow retry).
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
