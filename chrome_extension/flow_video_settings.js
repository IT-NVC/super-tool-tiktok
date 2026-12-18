// Cài đặt VIDEO của Google Flow dùng chung cho Video Sale (sale_flow.js) và Video Review (review_flow.js).
// Bảng cài đặt video của Flow (mở từ chip "Video · 720p · 8 giây · x1" ở khung nhập):
//   [Hình ảnh | Video]  [Khung hình | Thành phần]  [16:9 | 9:16]  [model ▾]  ([360p | 720p]  Độ dài ──●── 8 giây)  [x1..x4]
// Phần độ phân giải + độ dài chỉ có ở một số model (vd Omni 1.2 Flash); Veo 3.1 - Lite luôn 8 giây.
// sale_flow.js / review_flow.js chọn tab Video, tỉ lệ, model, x1 như trước; module này lo chế độ con, độ phân giải, độ dài.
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

  globalThis.SuperToolFlowVideo = { selectSubMode, selectResolution, setDuration, applyAfterModel, SUB_MODES };
})();
