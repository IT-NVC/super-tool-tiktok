'use strict';

/**
 * Prompt gọn cho MTP Video API (chỉ dùng ở provider MTP; Muse / Flow vẫn dùng tin nhắn dài của mình).
 *
 * MTP giới hạn prompt 8.000 ký tự TÍNH CẢ thẻ tệp tham chiếu mà nó tự gắn vào, nên tin nhắn Muse (11-15 nghìn ký tự:
 * prompt ChatGPT + các luật dặn chatbot "khi viết prompt cho công cụ…", "không hỏi lại"…) bị từ chối. Ở đây prompt gửi
 * thẳng cho model video gồm:
 *   - đầu: khung hình đầu, tỉ lệ, thời lượng, ảnh sản phẩm (@Ảnh 1)
 *   - phần mô tả cảnh (prompt ChatGPT / motion), rút gọn theo câu khi dài: bỏ trước các câu luật đã có ở phần cuối,
 *     rồi các câu tả người / bối cảnh / sản phẩm (khung hình đầu đã có), giữ các câu có mốc thời gian và lời thoại
 *   - cuối: lời thoại nguyên văn + luật ngắn (giữ sản phẩm, giọng, không cười, không logo)
 * Lời thoại luôn được giữ đủ.
 */

const MTP_PROMPT_BUDGET = 6000;   // để dư ~2.000 ký tự cho thẻ tệp tham chiếu MTP tự gắn
const MTP_PROMPT_MIN = 2500;

const clean = s => String(s || '').replace(/\s+/g, ' ').trim();

// Câu đã nói lại ở phần luật cuối (bỏ trước tiên khi phải rút gọn)
const RULE_RE = /^(AUDIO|DIALOGUE|PRODUCT CONSISTENCY|PRESENTER|FRAMING|EYE CONTACT|DELIVERY|NO LOGOS|Full dialogue)\b|\b(logos?|watermarks?|on-screen text|captions?|stickers?|laugh\w*|giggl\w*|chuckl\w*|syllables per second|word for word|intonation|diction|morphing)\b/i;
// Câu cốt lõi: có mốc thời gian hoặc lời thoại
const TIME_RE = /\[\s*\d+(?:[.,]\d+)?\s*s?\s*[-–]\s*\d+(?:[.,]\d+)?\s*s?\s*\]|\b\d+(?:[.,]\d+)?\s*[-–]\s*\d+(?:[.,]\d+)?\s*s\b/i;
const VI_RE = /[àáạảãâầấậẩẫăằắặẳẵèéẹẻẽêềếệểễìíịỉĩòóọỏõôồốộổỗơờớợởỡùúụủũưừứựửữỳýỵỷỹđ]/i;

/**
 * Rút text còn tối đa budget ký tự bằng cách bỏ cả câu (không cắt giữa lời thoại).
 * Thứ tự bỏ: câu luật trùng phần cuối → câu trước mốc thời gian đầu tiên (tả người, bối cảnh, sản phẩm) → câu tả
 * khác; câu có mốc thời gian / lời thoại tiếng Việt trong ngoặc giữ đến cuối, quá nữa mới cắt ở ranh giới câu.
 */
function fitText(text, budget) {
  const src = clean(text);
  if (src.length <= budget) return src;
  if (budget <= 0) return '';
  // Che lời thoại trong ngoặc để không tách câu giữa lời thoại
  const quotes = [];
  const masked = src.replace(/(["“'])([^"“”']{2,}?)(["”'])/g, (m, a, body) => {
    if (!VI_RE.test(body)) return m;
    quotes.push(m);
    return `\u0001${quotes.length - 1}\u0002`;
  });
  const restore = s => s.replace(/\u0001(\d+)\u0002/g, (m, i) => quotes[+i]);
  const parts = masked.split(/(?<=[.!?;])\s+(?=["“'\[(\u0001]?[A-ZÀ-Ỹ0-9\[\u0001])/u).map(restore);
  const firstTime = parts.findIndex(p => TIME_RE.test(p));
  const items = parts.map((p, i) => {
    const core = TIME_RE.test(p) || (/["“'][^"“”']*["”']/.test(p) && VI_RE.test(p) && !/^Full dialogue/i.test(p));
    const rank = core ? 9 : RULE_RE.test(p) ? 0 : (firstTime < 0 || i < firstTime) ? 1 : 2;
    return { p, i, rank, keep: true };
  });
  let len = src.length;
  for (const rank of [0, 1, 2]) {
    // Trong cùng nhóm bỏ từ cuối lên (giữ câu mở đầu mô tả chung lâu nhất)
    for (const it of items.filter(x => x.rank === rank).reverse()) {
      if (len <= budget) break;
      it.keep = false;
      len -= it.p.length + 1;
    }
  }
  let out = items.filter(x => x.keep).map(x => x.p).join(' ');
  if (out.length > budget) {
    const cut = out.slice(0, budget);
    const end = Math.max(cut.lastIndexOf('. '), cut.lastIndexOf('! '), cut.lastIndexOf('? '));
    out = end > budget * 0.5 ? cut.slice(0, end + 1) : cut;
  }
  return out;
}

// Ghép đầu + thân (rút gọn) + cuối, cả prompt ≤ budget
function assemble(head, body, tail, budget) {
  head = clean(head);
  tail = clean(tail);
  const room = budget - head.length - tail.length - 2;
  return clean(`${head} ${fitText(body, Math.max(0, room))} ${tail}`).slice(0, budget);
}

const quoteOf = s => clean(s).replace(/"/g, '\'');

function dialogueRule(dialogue, seconds, voice = 'the speaker') {
  return dialogue
    ? `DIALOGUE (Vietnamese, say ALL of it word for word, no skipping, adding or paraphrasing; start in the first half second, ` +
      `speak fast like a TikTok seller and finish the last word before ${seconds}s): "${quoteOf(dialogue)}". ` +
      `Voice: natural Vietnamese voice matching ${voice}'s gender and age, clear and sincere, lively intonation, no laughing. `
    : 'No dialogue, no voice-over. ';
}

const LOCK_RULE = 'Keep the person, product and setting exactly as in the first frame for the whole video: same product shape, ' +
  'size, colors, parts and labels in every frame, rigid, no morphing or redesign. ';
const NO_TEXT_RULE = 'No logos, app icons, watermarks, captions, subtitles or on-screen text (only markings printed on the product). ';
const refRule = withRef => (withRef
  ? '@Ảnh 1 is the real product photo (product reference only, not a frame, ignore its background): the product must match it in every detail. '
  : '');

/**
 * Cảnh Review (thoại hoặc B-roll). scene: { index, kind, dialogue, basePrompt, brollWindow }
 * o: { seconds, total, withRef, budget }
 */
function mtpReviewPrompt(scene, { seconds, total = 3, withRef = false, budget = MTP_PROMPT_BUDGET } = {}) {
  const broll = scene.kind === 'broll';
  const head = `[${broll ? 'B-roll' : `Scene ${scene.index}/${total}`}] Image-to-video: the attached image is the first frame ` +
    `(khung hình đầu), the video starts exactly from it (same framing, person, product, setting). Vertical 9:16, ${seconds} seconds. ` +
    refRule(withRef);
  const w = scene.brollWindow;
  const timeline = w
    ? `TIMELINE: 0-${w.from}s the presenter speaks to camera; ${w.from}-${w.to}s hard cut to 2-3 quick product-only B-roll shots ` +
      '(whole product in frame, same look, presenter not visible) while her voice continues as voice-over' +
      (w.to < seconds ? `; ${w.to}-${seconds}s cut back to the presenter on camera for the rest of the dialogue` : '') + '. '
    : '';
  const tail = broll
    ? 'B-ROLL: product-only cut-away of 4-6 quick cinematic shots, whole product fully in frame, no person speaking, no voice, ' +
      'no dialogue. ' + LOCK_RULE + NO_TEXT_RULE
    : timeline + dialogueRule(scene.dialogue, seconds, 'the presenter') +
      (w ? 'When on camera she' : 'She') + ' looks into the lens, small natural gestures, static camera (no zoom, no close-up). ' + LOCK_RULE + NO_TEXT_RULE;
  return assemble(head, scene.basePrompt || scene.videoPrompt || '', tail, budget);
}

/**
 * Cảnh Sale. scene: SaleMuseScene ({ index, dialogue, promptText, targetSeconds })
 * o: { seconds, total, ratio, withRef, budget }
 */
function mtpSalePrompt(scene, { seconds, total = 3, ratio = '9:16', withRef = false, budget = MTP_PROMPT_BUDGET } = {}) {
  const secs = seconds || scene.targetSeconds || 10;
  const head = `[Scene ${scene.index}/${total}] Image-to-video: the attached image is the first frame (khung hình đầu), ` +
    `the video starts exactly from it (same framing, person, product, setting). Aspect ratio ${ratio}, ${secs} seconds. ` +
    refRule(withRef) +
    'The product stays where it is in the first frame (do not lift it toward the camera, do not turn, open or cover it); ' +
    'camera fixed, no zoom; only the face, mouth, head and hands move. ';
  const tail = dialogueRule(scene.dialogue, secs, 'the character') +
    'Numbers in the dialogue are already written as words: read every word as written. ' +
    'The character looks into the lens. ' + LOCK_RULE + NO_TEXT_RULE;
  return assemble(head, `Motion and scene: ${scene.promptText || ''}`, tail, budget);
}

// MTP từ chối vì prompt dài → gửi lại với prompt ngắn hơn
const isTooLong = e => /quá dài|too long|8[.,]?000|ký tự|characters/i.test(String((e && e.message) || ''));

module.exports = { MTP_PROMPT_BUDGET, MTP_PROMPT_MIN, fitText, mtpReviewPrompt, mtpSalePrompt, isTooLong };
