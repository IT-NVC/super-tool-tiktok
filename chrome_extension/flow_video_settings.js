// Cài đặt VIDEO của Google Flow dùng chung cho Video Sale (sale_flow.js) và Video Review (review_flow.js).
// Bảng cài đặt video của Flow (mở từ chip "Video · 720p · 8 giây · x1" ở khung nhập):
//   [Hình ảnh | Video]  [Khung hình | Thành phần]  [16:9 | 9:16]  [model ▾]  ([360p | 720p]  Độ dài ──●── 8 giây)  [x1..x4]
// Phần độ phân giải + độ dài chỉ có ở một số model (vd Omni 1.2 Flash); Veo 3.1 - Lite luôn 8 giây.
// Bảng video KHÁC bảng ảnh (ảnh: 1 ô tỉ lệ thả xuống "9:16 ▾"; video: 2 nút 16:9 | 9:16 có icon "crop_16_9" dính
// liền chữ "16:9"), nên video dùng configureVideoPopover() ở đây thay cho đoạn cài đặt của bảng ảnh.
// waitForUploads(): chờ ảnh vừa dán/tải lên chạy hết % (thẻ "6%" trong thư viện) rồi mới được bấm tạo.
(() => {
  if (globalThis.SuperToolFlowVideo) return;

  const CLICKABLE = 'button, [role="button"], [role="tab"], [role="radio"], [role="option"], [role="menuitem"], [role="menuitemradio"], li';
  const SUB_MODES = {
    frames: { label: 'Khung hình', re: /(khung hình|frames?)/i },
    ingredients: { label: 'Thành phần', re: /(thành phần|ingredients?)/i }
  };

  const text = el => ((el && (el.innerText || el.textContent)) || '').replace(/\s+/g, ' ').trim();
  const visible = el => {
    if (!el || !el.getBoundingClientRect) return false;
    const r = el.getBoundingClientRect();
    if (r.width < 2 || r.height < 2) return false;
    const st = getComputedStyle(el);
    return st.visibility !== 'hidden' && st.display !== 'none' && Number(st.opacity) !== 0;
  };
  const outside = (el, chip) => !chip || (el !== chip && !chip.contains(el) && !el.contains(chip));
  const innermost = els => els.filter(el => !els.some(o => o !== el && el.contains(o)));

  // Đồng hồ ở service worker (tab bị che thì setTimeout của trang chạy chậm); lấy cái xong trước
  const sleep = ms => new Promise(resolve => {
    let done = false;
    const finish = () => { if (!done) { done = true; resolve(); } };
    setTimeout(finish, ms + 50);
    try { chrome.runtime.sendMessage({ action: 'SLEEP', ms }, finish); } catch (e) {}
  });
  const trustedKey = key => new Promise(resolve => {
    try { chrome.runtime.sendMessage({ action: 'TRUSTED_KEY', key }, res => resolve(!!(res && res.ok))); } catch (e) { resolve(false); }
  });

  function findAll(root, re, chip, maxLen = 40) {
    return innermost(Array.from((root || document).querySelectorAll(CLICKABLE))
      .filter(el => visible(el) && outside(el, chip))
      .filter(el => { const t = text(el); return t && t.length <= maxLen && re.test(t); }));
  }

  /** Chế độ tạo video: 'frames' (Khung hình: ảnh làm khung bắt đầu) hoặc 'ingredients' (Thành phần: ảnh làm thành phần). */
  async function selectSubMode(pop, chip, mode, report) {
    const want = SUB_MODES[mode] || SUB_MODES.frames;
    const other = mode === 'ingredients' ? SUB_MODES.frames : SUB_MODES.ingredients;
    // 1. Hai nút nằm sẵn trong bảng
    const direct = findAll(pop, want.re, chip).find(el => !other.re.test(text(el)));
    if (direct) {
      direct.click();
      await sleep(500);
      report(`Cài đặt Flow (video): chế độ ${want.label}`);
      return true;
    }
    // 2. Bản cũ: 1 ô thả xuống đang hiện chế độ khác
    const trigger = findAll(pop, /(khung hình|frames?|thành phần|ingredients?|văn bản sang video|text to video)/i, chip)[0];
    if (!trigger) {
      report(`⚠️ Cài đặt Flow (video): không thấy mục chọn chế độ "${want.label}"`);
      return false;
    }
    if (want.re.test(text(trigger))) return true;
    trigger.click();
    await sleep(700);
    const opt = findAll(document, want.re, chip, 60).find(el => el !== trigger && !el.contains(trigger));
    if (opt) {
      opt.click();
      await sleep(500);
      report(`Cài đặt Flow (video): đã chọn chế độ ${want.label}`);
      return true;
    }
    report(`⚠️ Cài đặt Flow (video): không chọn được chế độ "${want.label}"`);
    return false;
  }

  /** Độ phân giải (vd 720p). Model không có lựa chọn này thì bỏ qua. */
  async function selectResolution(pop, chip, resolution, report) {
    if (!resolution) return null;
    const buttons = findAll(pop, /^\D{0,3}\d{3,4}\s*p\b/i, chip);
    if (!buttons.length) {
      report(`Cài đặt Flow (video): model này không có chọn độ phân giải, giữ mặc định`);
      return null;
    }
    const wantRe = new RegExp(`(^|\\D)${String(resolution).replace(/\D/g, '')}\\s*p\\b`, 'i');
    const target = buttons.find(el => wantRe.test(text(el)));
    if (!target) {
      report(`⚠️ Cài đặt Flow (video): không có độ phân giải ${resolution} (có: ${buttons.map(text).join(', ')})`);
      return null;
    }
    target.click();
    await sleep(400);
    report(`Cài đặt Flow (video): độ phân giải ${resolution}`);
    return resolution;
  }

  function findSlider(pop, chip) {
    return Array.from((pop || document).querySelectorAll('[role="slider"], input[type="range"]'))
      .find(el => outside(el, chip) && (visible(el) || (el.parentElement && visible(el.parentElement))));
  }

  function sliderValue(el) {
    const v = el.getAttribute('aria-valuenow') ?? el.value;
    return v === undefined || v === null || v === '' ? NaN : Number(v);
  }

  /** Độ dài video (giây) bằng thanh trượt "Độ dài". Trả về số giây thực tế, hoặc null nếu model không có thanh này. */
  async function setDuration(pop, chip, seconds, report) {
    const want = Number(seconds);
    if (!want) return null;
    const slider = findSlider(pop, chip);
    if (!slider) {
      report('Cài đặt Flow (video): model này không chỉnh được độ dài, dùng độ dài mặc định');
      return null;
    }
    const min = Number(slider.getAttribute('aria-valuemin') ?? slider.min);
    const max = Number(slider.getAttribute('aria-valuemax') ?? slider.max);
    const target = Math.min(Number.isFinite(max) ? max : want, Math.max(Number.isFinite(min) ? min : want, want));
    if (target !== want) report(`⚠️ Flow chỉ cho độ dài ${min}-${max} giây: dùng ${target} giây thay cho ${want}`);

    if (slider.tagName === 'INPUT') {
      const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set;
      setter.call(slider, String(target));
      slider.dispatchEvent(new Event('input', { bubbles: true }));
      slider.dispatchEvent(new Event('change', { bubbles: true }));
      await sleep(300);
    } else {
      // Thanh trượt kiểu Radix: chỉnh bằng phím mũi tên (sự kiện thường trước, phím thật qua debugger nếu không ăn)
      slider.focus();
      for (let i = 0; i < 40; i++) {
        const cur = sliderValue(slider);
        if (!Number.isFinite(cur) || cur === target) break;
        const key = cur < target ? 'ArrowRight' : 'ArrowLeft';
        slider.dispatchEvent(new KeyboardEvent('keydown', { key, code: key, bubbles: true, cancelable: true }));
        await sleep(120);
        if (sliderValue(slider) === cur) {
          slider.focus();
          await trustedKey(key);
          await sleep(150);
          if (sliderValue(slider) === cur) break; // không nhích được nữa
        }
      }
    }
    const got = sliderValue(slider);
    if (got === target) report(`Cài đặt Flow (video): độ dài ${got} giây`);
    else report(`⚠️ Cài đặt Flow (video): chỉnh độ dài về ${target} giây không được (đang ${Number.isFinite(got) ? got : '?'} giây)`);
    return Number.isFinite(got) ? got : null;
  }

  /** Gọi sau khi đã chọn model (đổi model làm hiện / ẩn độ phân giải và độ dài). getPop() trả về bảng cài đặt hiện tại. */
  async function applyAfterModel(getPop, chip, settings, report) {
    if (!settings) return {};
    await sleep(300);
    const resolution = await selectResolution(getPop(), chip, settings.resolution, report);
    const seconds = await setDuration(getPop(), chip, settings.seconds, report);
    return { resolution, seconds };
  }

  // -------------------------------------------------------------------------
  // Bảng cài đặt VIDEO (riêng, không dùng chung đoạn chọn của bảng ảnh)
  // -------------------------------------------------------------------------
  const RATIO_G = /(?<!\d)\d{1,2}:\d{1,2}(?!\d)/g;
  const MODEL_RE = /veo|omni|gemini|kling|sora|wan\s?\d|seedance|hailuo/i;
  const normModel = s => String(s || '').toLowerCase().replace(/[^a-z0-9]/g, '');

  // Chữ của icon Material ("crop_16_9", "arrow_drop_down", "videocam"): nằm trong thẻ icon hoặc có dấu "_"
  const isIconEl = el => !!el && (el.tagName === 'I' ||
    /icon|symbol|material/i.test(String((el.className && el.className.baseVal !== undefined) ? el.className.baseVal : el.className || '')));
  const isIconText = (t, parent) => /^[a-z][a-z0-9]*(?:_[a-z0-9]+)+$/.test(t) || (/^[a-z][a-z0-9_]*$/.test(t) && isIconEl(parent));

  function textParts(el) {
    const label = [], icons = [];
    if (!el) return { label, icons };
    const walker = document.createTreeWalker(el, NodeFilter.SHOW_TEXT);
    let n;
    while ((n = walker.nextNode())) {
      const t = (n.nodeValue || '').replace(/\s+/g, ' ').trim();
      if (!t) continue;
      if (isIconText(t, n.parentElement)) icons.push(t); else label.push(t);
    }
    return { label, icons };
  }
  /** Chữ hiển thị KHÔNG gồm tên icon: "crop_16_916:9" → "16:9", "Veo 3.1 - Litearrow_drop_down" → "Veo 3.1 - Lite". */
  const labelText = el => textParts(el).label.join(' ').trim();

  /** Tỉ lệ của 1 nút: theo chữ, không có chữ thì theo icon (crop_9_16, crop_portrait...). */
  function ratioOf(el) {
    const { label, icons } = textParts(el);
    const m = label.join(' ').match(RATIO_G) || [];
    if (m.length === 1) return m[0];
    if (m.length > 1) return null;
    for (const ic of icons) {
      const c = /^crop_(\d{1,2})_(\d{1,2})$/.exec(ic);
      if (c) return `${c[1]}:${c[2]}`;
      if (/^(crop_portrait|smartphone|stay_current_portrait)$/.test(ic)) return '9:16';
      if (/^(crop_landscape|crop_7_5|desktop_windows|stay_current_landscape)$/.test(ic)) return '16:9';
    }
    return null;
  }

  // Nút đang được chọn? true / false / null (trang không đánh dấu thì không biết)
  function selState(el) {
    for (let cur = el, i = 0; cur && i < 3; cur = cur.parentElement, i++) {
      for (const a of ['aria-selected', 'aria-checked', 'aria-pressed', 'data-selected']) {
        const v = cur.getAttribute && cur.getAttribute(a);
        if (v === 'true') return true;
        if (v === 'false') return false;
      }
      const st = cur.getAttribute && cur.getAttribute('data-state');
      if (st && /^(on|active|checked|selected)$/i.test(st)) return true;
      if (st && /^(off|inactive|unchecked)$/i.test(st)) return false;
    }
    return null;
  }

  const trustedClick = el => new Promise(resolve => {
    try {
      const r = el.getBoundingClientRect();
      chrome.runtime.sendMessage({ action: 'TRUSTED_CLICK', x: Math.round(r.left + r.width / 2), y: Math.round(r.top + r.height / 2) },
        res => resolve(!!(res && res.ok)));
    } catch (e) { resolve(false); }
  });
  // Radix (menu thả xuống của Flow) mở bằng pointerdown, không phải click
  function pointerPress(el) {
    try {
      const r = el.getBoundingClientRect();
      const o = { bubbles: true, cancelable: true, view: window, button: 0, clientX: r.left + r.width / 2, clientY: r.top + r.height / 2 };
      if (typeof PointerEvent === 'function') el.dispatchEvent(new PointerEvent('pointerdown', { ...o, pointerId: 1, isPrimary: true, pointerType: 'mouse' }));
      el.dispatchEvent(new MouseEvent('mousedown', o));
      if (typeof PointerEvent === 'function') el.dispatchEvent(new PointerEvent('pointerup', { ...o, pointerId: 1, isPrimary: true, pointerType: 'mouse' }));
      el.dispatchEvent(new MouseEvent('mouseup', o));
    } catch (e) {}
  }

  /** Bảng cài đặt video đang mở: khối nhỏ nhất chứa nút x1..x4 + tab Video + (Khung hình/Thành phần hoặc nút tỉ lệ). */
  function findVideoPopover(chip) {
    const anchors = findAll(document, /^x[1-4]$/i, chip, 4);
    for (const a of anchors) {
      let el = a;
      for (let i = 0; i < 12 && el.parentElement; i++) {
        el = el.parentElement;
        if (el === document.body || (chip && el.contains(chip))) break;
        const hasVideoTab = findAll(el, /videos?$/i, chip).length > 0;
        const hasSub = findAll(el, /(khung hình|frames?|thành phần|ingredients?)/i, chip).length > 0;
        if (hasVideoTab && (hasSub || ratioButtons(el, chip).length)) return el;
      }
    }
    return null;
  }

  function ratioButtons(pop, chip) {
    const els = Array.from((pop || document).querySelectorAll(`${CLICKABLE}, [role="combobox"]`))
      .filter(el => visible(el) && outside(el, chip) && ratioOf(el) && labelText(el).length <= 40);
    return innermost(els);
  }

  // Bấm 1 nút và kiểm tra đã được chọn (click thường, không ăn thì click thật)
  async function clickAndCheck(el, isOk) {
    el.click();
    await sleep(450);
    if (isOk()) return true;
    pointerPress(el);
    el.click();
    await sleep(450);
    if (isOk()) return true;
    await trustedClick(el);
    await sleep(600);
    return isOk();
  }

  async function selectVideoTab(getPop, chip, report) {
    const pop = getPop();
    const tab = findAll(pop, /videos?$/i, chip).find(el => !/(hình ảnh|image)/i.test(labelText(el)))
      || findAll(document, /^videos?$/i, chip).find(el => labelText(el).length <= 8);
    if (!tab) {
      report('⚠️ Cài đặt Flow (video): không thấy tab "Video"');
      return false;
    }
    if (selState(tab) === true) return true;
    tab.click();
    await sleep(700);
    if (selState(tab) === false) { await trustedClick(tab); await sleep(700); }
    report('Cài đặt Flow (video): chọn tab Video');
    return true;
  }

  /** Tỉ lệ trong bảng video: 2 nút [16:9 | 9:16] (bản cũ: 1 ô thả xuống). */
  async function selectVideoRatio(getPop, chip, ratio, report) {
    const want = ratio === '16:9' ? '16:9' : '9:16';
    const buttons = ratioButtons(getPop(), chip);
    const distinct = new Set(buttons.map(ratioOf));
    if (distinct.size >= 2) {
      const target = buttons.find(el => ratioOf(el) === want);
      if (!target) {
        report(`⚠️ Cài đặt Flow (video): bảng video không có tỉ lệ ${want} (có: ${[...distinct].join(', ')})`);
        return false;
      }
      if (selState(target) === true) {
        report(`Cài đặt Flow (video): tỉ lệ đã là ${want}`);
        return true;
      }
      const isOk = () => {
        const live = ratioButtons(getPop(), chip).find(el => ratioOf(el) === want) || target;
        const s = selState(live);
        return s === null ? true : s;
      };
      const ok = await clickAndCheck(target, isOk);
      report(ok ? `Cài đặt Flow (video): chọn tỉ lệ ${want}` : `⚠️ Cài đặt Flow (video): đã bấm ${want} nhưng tỉ lệ chưa đổi`);
      return ok;
    }

    if (buttons.length === 1) {
      const trigger = buttons[0];
      if (ratioOf(trigger) === want) { report(`Cài đặt Flow (video): tỉ lệ đã là ${want}`); return true; }
      const findOpt = () => innermost(Array.from(document.querySelectorAll(CLICKABLE))
        .filter(el => visible(el) && el !== trigger && !trigger.contains(el) && !el.contains(trigger) && outside(el, chip))
        .filter(el => ratioOf(el) === want && labelText(el).length <= 60))[0];
      let opt = null;
      for (const how of ['click', 'pointer', 'trusted']) {
        if (how === 'click') trigger.click(); else if (how === 'pointer') pointerPress(trigger); else await trustedClick(trigger);
        await sleep(650);
        if ((opt = findOpt())) break;
      }
      if (!opt) { report(`⚠️ Cài đặt Flow (video): mở ô tỉ lệ nhưng không thấy ${want}`); return false; }
      opt.click();
      await sleep(500);
      if (findOpt()) { await trustedClick(findOpt()); await sleep(500); }
      report(`Cài đặt Flow (video): chọn tỉ lệ ${want}`);
      return true;
    }

    report(`⚠️ Cài đặt Flow (video): không thấy nút tỉ lệ ${want} trong bảng video`);
    return false;
  }

  function findModelTrigger(pop, chip) {
    const cands = innermost(Array.from((pop || document).querySelectorAll('button, [role="button"], [role="combobox"], [aria-haspopup]'))
      .filter(el => visible(el) && outside(el, chip) && !ratioOf(el) && !/^x[1-4]$/i.test(labelText(el))));
    return cands.find(el => MODEL_RE.test(labelText(el)))
      || cands.find(el => (el.getAttribute('aria-haspopup') || textParts(el).icons.includes('arrow_drop_down')) &&
        !/(khung hình|thành phần|hình ảnh|video|\d{3,4}\s*p)\b/i.test(labelText(el)));
  }

  /** Model trong bảng video (ô thả xuống "Veo 3.1 - Lite ▾"); kiểm tra lại sau khi chọn. */
  async function selectVideoModel(getPop, chip, modelName, report) {
    if (!modelName) { report('Cài đặt Flow (video): giữ model mặc định của Flow'); return true; }
    const want = normModel(modelName);
    const current = () => { const t = findModelTrigger(getPop(), chip); return t ? labelText(t) : ''; };
    const isOk = () => normModel(current()).includes(want);

    const trigger = findModelTrigger(getPop(), chip);
    if (!trigger) { report('⚠️ Cài đặt Flow (video): không thấy ô chọn model trong bảng video'); return false; }
    if (isOk()) { report(`Cài đặt Flow (video): model đã đúng ${current()}`); return true; }

    const findOpt = () => {
      const trig = findModelTrigger(getPop(), chip) || trigger;
      return innermost(Array.from(document.querySelectorAll(`${CLICKABLE}, [role="menuitemcheckbox"]`))
        .filter(el => visible(el) && el !== trig && !trig.contains(el) && !el.contains(trig) && outside(el, chip))
        .filter(el => { const t = labelText(el); return t.length <= 120 && normModel(t).includes(want); }))[0] || null;
    };

    for (let round = 1; round <= 2 && !isOk(); round++) {
      const trig = findModelTrigger(getPop(), chip) || trigger;
      let opt = null;
      for (const how of ['click', 'pointer', 'trusted']) {
        if (how === 'click') trig.click(); else if (how === 'pointer') pointerPress(trig); else await trustedClick(trig);
        await sleep(700);
        if ((opt = findOpt())) break;
      }
      if (!opt) {
        report(`⚠️ Cài đặt Flow (video): mở danh sách model nhưng không thấy "${modelName}" (đang: ${current() || '?'})`);
        await trustedKey('Escape');
        await sleep(400);
        return false;
      }
      opt.click();
      await sleep(700);
      if (!isOk() && findOpt()) { await trustedClick(findOpt()); await sleep(700); }
    }
    const ok = isOk();
    report(ok ? `Cài đặt Flow (video): chọn model ${current()}` : `⚠️ Cài đặt Flow (video): chọn "${modelName}" không được, đang là ${current() || '?'}`);
    return ok;
  }

  async function selectCountX1(getPop, chip, report) {
    const btn = findAll(getPop(), /^x1$/i, chip, 4)[0];
    if (!btn) { report('⚠️ Cài đặt Flow (video): không thấy nút x1'); return false; }
    if (selState(btn) === true) return true;
    const ok = await clickAndCheck(btn, () => {
      const live = findAll(getPop(), /^x1$/i, chip, 4)[0] || btn;
      const s = selState(live);
      return s === null ? true : s;
    });
    report(ok ? 'Cài đặt Flow (video): số lượng x1' : '⚠️ Cài đặt Flow (video): chưa chọn được x1');
    return ok;
  }

  /**
   * Cài đặt toàn bộ bảng VIDEO đang mở (bảng đã được mở từ chip). Thứ tự: Video → chế độ con → model → tỉ lệ
   * → độ phân giải / độ dài → x1 (đổi model có thể đặt lại các mục sau nó).
   * opts: { chip, fallbackPop, model, aspectRatio, settings: { mode, resolution, seconds }, report }
   */
  async function configureVideoPopover({ chip, fallbackPop, model, aspectRatio = '9:16', settings, report = () => {} }) {
    const getPop = () => findVideoPopover(chip) || fallbackPop || document;
    await selectVideoTab(getPop, chip, report);
    await sleep(300);
    await selectSubMode(getPop(), chip, (settings && settings.mode) || 'frames', report);
    const modelOk = await selectVideoModel(getPop, chip, model, report);
    await sleep(300);
    const ratioOk = await selectVideoRatio(getPop, chip, aspectRatio, report);
    if (settings) await applyAfterModel(getPop, chip, settings, report);
    const countOk = await selectCountX1(getPop, chip, report);
    return { modelOk, ratioOk, countOk };
  }

  /** Sau khi đóng bảng: chip "Video · 720p · 8 giây ▭ x1" cho biết tỉ lệ (icon) và số lượng đang dùng. */
  function readChip(chip) {
    if (!chip) return {};
    const ratio = ratioOf(chip);
    const count = (/x([1-4])\s*$/i.exec(labelText(chip)) || [])[1];
    return { ratio, count: count ? Number(count) : null, text: labelText(chip) };
  }

  // -------------------------------------------------------------------------
  // Chờ ảnh tải lên xong (thẻ "6%" ... trong thư viện / khung nhập)
  // -------------------------------------------------------------------------
  // Nhãn "6%" (cả khi số và dấu % nằm ở 2 thẻ con: <span>20</span><span>%</span>) — lấy thẻ trong cùng
  function percentLeaves() {
    const isPct = el => el.children.length <= 3 && /^\d{1,3}%$/.test((el.textContent || '').replace(/\s+/g, ''));
    const els = Array.from(document.querySelectorAll('span, div, p')).filter(el => isPct(el) && visible(el));
    return els.filter(el => !els.some(o => o !== el && el.contains(o)));
  }
  function cardOf(leaf) {
    let el = leaf;
    for (let i = 0; i < 8 && el.parentElement; i++) {
      el = el.parentElement;
      const r = el.getBoundingClientRect();
      if (r.width >= 60 && r.height >= 60) return el;
    }
    return leaf.parentElement || leaf;
  }
  const isVideoRenderCard = card => {
    const icons = textParts(card).icons.join(' ');
    return /videocam|movie|play_circle|play_arrow|smart_display/.test(icons) || !!card.querySelector('video');
  };

  /** Chụp các thẻ % đang có TRƯỚC khi dán ảnh (vd video cảnh trước đang render) để không chờ nhầm chúng. */
  function uploadSnapshot() {
    const set = new Set();
    for (const l of percentLeaves()) { set.add(l); set.add(cardOf(l)); }
    return set;
  }

  /** Thẻ % mới xuất hiện sau khi dán ảnh = ảnh đang tải lên. */
  function pendingUploads(snapshot) {
    return percentLeaves().filter(l => {
      const card = cardOf(l);
      if (snapshot && (snapshot.has(l) || snapshot.has(card))) return false;
      return !isVideoRenderCard(card);
    });
  }

  /**
   * Chờ đến khi ảnh vừa dán / tải lên đã lên xong 100% (hết thẻ %, hết chữ "Đang tải lên").
   * appearSeconds: chờ tối đa bấy nhiêu giây để thẻ tải lên xuất hiện (không thấy thì coi như đã xong).
   * Trả về true khi xong, false khi hết maxSeconds mà vẫn đang tải.
   */
  async function waitForUploads({ snapshot, label = '', report = () => {}, maxSeconds = 180, appearSeconds = 4 } = {}) {
    let seen = false, calm = 0, lastLog = 0;
    const start = Date.now();
    while (Date.now() - start < maxSeconds * 1000) {
      if (window.__TOOL_AI_SALE_ABORTED) throw new Error('Tiến trình bị hủy');
      const pend = pendingUploads(snapshot);
      const busy = pend.length > 0 || /đang tải lên|uploading/i.test(document.body.innerText || '');
      const elapsed = (Date.now() - start) / 1000;
      if (busy) {
        if (!seen) report(`${label}: Flow đang tải ảnh lên (${pend[0] ? pend[0].textContent.trim() : '...'}), chờ lên đủ 100% rồi mới tạo video...`);
        seen = true;
        calm = 0;
        if (elapsed - lastLog >= 15) {
          lastLog = elapsed;
          if (elapsed >= 15) report(`${label}: ảnh vẫn đang tải lên (${pend[0] ? pend[0].textContent.trim() : '...'}, ${Math.round(elapsed)}s)...`);
        }
      } else {
        calm++;
        // Xong khi đã thấy tải lên rồi hết hẳn (6 lần kiểm tra liền = 3 giây), hoặc chờ đủ lâu mà không thấy gì đang tải
        if (seen && calm >= 6) { report(`${label}: ✓ ảnh đã tải lên xong 100%`); await sleep(800); return true; }
        if (!seen && elapsed >= appearSeconds) return true;
      }
      await sleep(500);
    }
    return false;
  }

  globalThis.SuperToolFlowVideo = {
    selectSubMode, selectResolution, setDuration, applyAfterModel, SUB_MODES,
    configureVideoPopover, findVideoPopover, readChip, labelText, ratioOf,
    uploadSnapshot, pendingUploads, waitForUploads
  };
})();
