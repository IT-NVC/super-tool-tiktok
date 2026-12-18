// Dựng cảnh Muse của Video Sale từ motion.json (lấy nguyên từ tool-ai-sale/services/queueManager.js) và soạn tin
// nhắn gửi Muse cho từng cảnh (lấy nguyên từ tool-ai-sale/chrome_extension/content_museai.js, hàm videoMessage).
const { spellNumbersVi } = require('./viNumber');

class SaleMuseScene {
  constructor(config) {
    this.config = config || {};
  }

  /**
   * One Muse scene from its motion prompt (a JSON object as text):
   *  - dialogue: the Vietnamese dialogue (loi_thoai), sent first and on its own so Muse reads all of it
   *  - targetSeconds: Muse makes clips of a fixed length (10s, setting museai_clip_seconds; Flow makes 8s), so the
   *    whole dialogue has to be said within it
   *  - pace: syllables per second needed to say all of it in targetSeconds; tooLong when no natural fast pace can
   *  - maxSeconds: longer than this is a video of several scenes stitched by Muse, not this scene
   *  - promptText: the motion prompt on one line, without what Muse does not need (image_prompt: the image already
   *    exists; the dialogue: sent separately; product_lock when flow_prompt_text already repeats it)
   */
  buildMuseScene(index, promptText) {
    let obj = null;
    try { obj = JSON.parse(promptText); } catch (e) {}

    let dialogue = '';
    let compact = promptText;
    if (obj && typeof obj === 'object' && !Array.isArray(obj)) {
      const dialogueKey = Object.keys(obj).find(k => /^(loi_thoai|lời_thoại|dialogue|script)$/i.test(k)) ||
        Object.keys(obj).find(k => /tho[aạ]i|dialogue/i.test(k) && typeof obj[k] === 'string');
      if (dialogueKey && typeof obj[dialogueKey] === 'string') dialogue = obj[dialogueKey].trim();

      const rest = { ...obj };
      if (dialogueKey) delete rest[dialogueKey];
      for (const k of Object.keys(rest)) {
        if (/image_prompt/i.test(k)) delete rest[k];
      }
      const otherText = Object.entries(rest).filter(([k]) => !/product_lock/i.test(k)).map(([, v]) => JSON.stringify(v)).join(' ');
      for (const k of Object.keys(rest)) {
        if (/product_lock/i.test(k) && typeof rest[k] === 'string' && otherText.includes(rest[k].slice(0, 200))) delete rest[k];
      }
      // The prompt repeats the dialogue (Muse then got it twice and mixed the copies) and asks to "extend the
      // duration" (impossible: Muse clips are 10s). Point to the dialogue given first instead; drop those lines.
      const stripped = this.stripDialogueCopies(rest, dialogue);
      // The prompt repeats the price points: spell them the same way as the dialogue
      compact = JSON.stringify(this.spellPromptNumbers(stripped, dialogue));
    } else {
      compact = this.spellQuotedNumbers(promptText);
    }

    // Muse misreads digits in Vietnamese ("100 ka" said "1 ka", "70k" said "7k"): send the numbers as words
    dialogue = spellNumbersVi(dialogue);
    const syllables = this.countSyllables(dialogue);
    const targetSeconds = Number(this.config.museai_clip_seconds) || 10;
    // Speech must end ~0.5s before the clip does; a fast TikTok-seller pace tops out around 6.5 syllables per second
    const pace = Math.round((syllables / Math.max(1, targetSeconds - 0.5)) * 10) / 10;
    return {
      index,
      dialogue: this.oneLinePrompt(dialogue),
      targetSeconds,
      pace,
      tooLong: pace > 6.5,
      maxSeconds: targetSeconds + 5,
      syllables,
      // One line: a line break typed into Muse's chat box could send the message early
      promptText: this.oneLinePrompt(compact)
    };
  }

  stripDialogueCopies(value, dialogue) {
    if (Array.isArray(value)) return value.map(v => this.stripDialogueCopies(v, dialogue)).filter(v => v !== '');
    if (value && typeof value === 'object') {
      return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, this.stripDialogueCopies(v, dialogue)]));
    }
    if (typeof value !== 'string') return value;
    let str = value;
    const d = String(dialogue || '').trim();
    if (d.length >= 10) {
      const esc = d.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
      str = str.replace(new RegExp(`(["'“”‘’]?)${esc}\\1?["'“”‘’]?`, 'g'), '(the LỜI THOẠI BẮT BUỘC given at the top of this message)');
    }
    // "extend the duration / the clip must be extended / kéo dài thời lượng" sentences
    str = str.replace(/[^.!?]*\b(extend|extending|extended|lengthen)\b[^.!?]*\b(duration|clip|video|seconds?)\b[^.!?]*[.!?]\s*/gi, '')
      .replace(/[^.!?]*\b(duration|clip|video|seconds?)\b[^.!?]*\b(extend|extending|extended|lengthen)\b[^.!?]*[.!?]\s*/gi, '')
      .replace(/[^.!?]*kéo dài (thời lượng|video|clip)[^.!?]*[.!?]\s*/gi, '');
    return str.trim();
  }

  // Spell numbers out in the Vietnamese parts of a prompt value: the dialogue copy, quoted text, and
  // strings written in Vietnamese. English directions ("9:16", "4K", "1080p") keep their digits.
  spellPromptNumbers(value, rawDialogue) {
    if (Array.isArray(value)) return value.map(v => this.spellPromptNumbers(v, rawDialogue));
    if (value && typeof value === 'object') {
      return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, this.spellPromptNumbers(v, rawDialogue)]));
    }
    if (typeof value !== 'string') return value;
    let str = rawDialogue ? value.split(rawDialogue).join(spellNumbersVi(rawDialogue)) : value;
    const outsideQuotes = str.replace(/"[^"]*"|“[^”]*”/g, ' ');
    const words = outsideQuotes.split(/\s+/).filter(w => /\p{L}/u.test(w));
    const viWords = words.filter(w => /[àáạảãâầấậẩẫăằắặẳẵèéẹẻẽêềếệểễìíịỉĩòóọỏõôồốộổỗơờớợởỡùúụủũưừứựửữỳýỵỷỹđ]/i.test(w));
    if (words.length && viWords.length / words.length >= 0.3) return spellNumbersVi(str);
    return this.spellQuotedNumbers(str);
  }

  spellQuotedNumbers(text) {
    return String(text).replace(/"[^"]*"|“[^”]*”|\\"(?:[^"\\]|\\[^"])*\\"/g, q => spellNumbersVi(q));
  }

  // Spoken syllables of Vietnamese text: one per word; numbers count more ("100W" is said "một trăm oát")
  countSyllables(text) {
    return String(text || '').split(/\s+/).filter(Boolean).reduce((sum, word) => {
      const digits = (word.match(/\d/g) || []).length;
      return sum + 1 + Math.max(0, Math.min(digits, 4) - 1) + (digits >= 3 ? 1 : 0);
    }, 0);
  }

  oneLinePrompt(text) {
    let str = String(text || '');
    try { str = JSON.stringify(JSON.parse(str)); } catch (e) {}
    return str.replace(/\s*[\r\n]+\s*/g, ' ').trim();
  }
}

// ---------------------------------------------------------------------------------------------------------------------
// Tin nhắn gửi Muse (từ content_museai.js của tool-ai-sale)
// ---------------------------------------------------------------------------------------------------------------------
// ---------------------------------------------------------------------------
// The character (man or woman) is chosen per product when Flow makes the image, so the voice follows the image.
// Muse makes 10s clips: the whole dialogue must be said within them (the prompt used to say "8 giây", so Muse cut it).
const VOICE_INSTRUCTION = 'Giọng đọc tiếng Việt khớp đúng giới tính và độ tuổi của nhân vật trong ảnh: trong, rõ chữ, tự nhiên và chân thành ' +
  'như nhân viên bán hàng thật đang giới thiệu sản phẩm, không thảo mai, không the thé. Nhịp đọc nhanh, gọn như người bán hàng TikTok, ' +
  'không ngắt nghỉ dài. Đọc CÓ CẢM XÚC và NHẤN NHÁ: lên xuống giọng tự nhiên, nhấn mạnh từ khoá (lợi ích, giá, ưu đãi, lời kêu gọi), ' +
  'không đọc đều đều. Nhân vật NHÌN THẲNG vào ống kính camera khi nói, chỉ liếc xuống sản phẩm thoáng qua rồi nhìn lại camera. ' +
  'Chỉ tươi cười trên gương mặt, KHÔNG cười thành tiếng ở bất kỳ lúc nào trong video. ';

// After the last scene Muse tends to also stitch all scenes into one video on its own; the tool stitches them itself
const ONE_VIDEO_INSTRUCTION = 'CHỈ trả về ĐÚNG 1 video của riêng cảnh này. KHÔNG ghép các cảnh lại với nhau, ' +
  'KHÔNG tạo video tổng hợp / video hoàn chỉnh nhiều cảnh, KHÔNG gửi lại video của các cảnh trước (việc ghép video đã có công cụ khác làm). ';

// The product drifted when the motion prompt made the character pick it up / bring it to the camera (the model then
// redraws it from scratch) or described it in words that differ from the image. The image wins over every text.
const PRODUCT_LOCK_INSTRUCTION = 'KHOÁ SẢN PHẨM (ưu tiên CAO NHẤT, cao hơn mọi mô tả bên dưới): sản phẩm phải GIỐNG Y HỆT trong ảnh khung_hinh_dau ' +
  'ở MỌI khung hình từ đầu đến cuối video: cùng hình dạng, kích thước, tỉ lệ, màu sắc, chất liệu, nhãn, chữ và hình in, số lượng; ' +
  'không vẽ lại, không biến đổi, không thay bằng sản phẩm khác. Sản phẩm giữ ĐÚNG vị trí, góc nhìn và kích thước trên khung hình như ảnh đầu: ' +
  'nếu trong ảnh sản phẩm đang đặt trên bàn hoặc kệ thì để nguyên ở đó, nhân vật KHÔNG nhấc lên, chỉ chỉ tay hoặc đặt tay nhẹ lên sản phẩm; ' +
  'nếu nhân vật đang cầm thì giữ nguyên tư thế cầm đó. KHÔNG đưa sản phẩm lại gần camera, KHÔNG xoay, KHÔNG lật, KHÔNG mở, KHÔNG che nhãn. ' +
  'Camera cố định, không zoom, không đẩy cận vào sản phẩm. Chuyển động chỉ ở gương mặt, miệng, đầu và tay của nhân vật. ' +
  'Nếu mô tả chữ hoặc hành động trong prompt bên dưới khác với ảnh hay trái với khoá này thì làm theo ẢNH và khoá này. ';

// Scenes read faster than the others (scene index -> pace multiplier): scene 2 lost its last 1-5 words
const SPEED_UP_SCENES = { 2: 1.15 };

// One message per scene: the start frame made by Google Flow (base_image) + the real product photo + the dialogue + the motion prompt.
// The dialogue comes first and on its own, so it is not lost inside the long motion prompt.
function videoMessage(scene, payload) {
  const total = payload.totalScenes || 3;
  const ratio = payload.aspectRatio || '9:16';
  const seconds = scene.targetSeconds || 10;
  // Scene 2 kept losing its last 1-5 words at the normal pace: ask for a faster reading and an earlier finish
  const speedUp = SPEED_UP_SCENES[scene.index];
  const pace = speedUp ? Math.max(6, Math.round((scene.pace || 5.5) * speedUp * 10) / 10) : scene.pace;
  // Faster than the usual ~5.5 syllables/s: say so, or the end of the dialogue falls outside the clip
  const paceText = speedUp
    ? `Cảnh này phải đọc NHANH HƠN bình thường khoảng ${Math.round((speedUp - 1) * 100)}% (khoảng ${pace} âm tiết mỗi giây), ` +
      'giọng dồn dập, liền mạch như người bán hàng TikTok chốt đơn, KHÔNG ngắt nghỉ giữa các câu, KHÔNG kéo dài chữ cuối câu. ' +
      `Phải nói xong chữ CUỐI CÙNG của lời thoại trước giây thứ ${seconds - 1}, còn khoảng 1 giây cuối chỉ mỉm cười nhìn camera. `
    : pace > 5.5
      ? `Lời thoại khá dài nên phải đọc NHANH (khoảng ${pace} âm tiết mỗi giây), liền mạch, không ngắt nghỉ, để nói hết trước khi video kết thúc. `
      : '';
  const dialoguePart = scene.dialogue
    ? `Video dài ${seconds} giây. LỜI THOẠI BẮT BUỘC (đọc HẾT 100% nguyên văn trong ${seconds} giây này, từ chữ đầu đến chữ cuối, không cắt, không tóm tắt, không bỏ từ, không đổi từ): "${scene.dialogue}" ` +
      `Bắt đầu nói ngay từ giây đầu tiên và nói xong câu cuối trước khi hết ${seconds} giây. ` + paceText +
      'Các con số trong lời thoại đã được viết bằng chữ: đọc ĐỦ từng chữ số đúng như viết (ví dụ "một trăm ka" phải nói đủ "một trăm ka", không nói thành "một ka"), phát âm tiếng Việt rõ ràng. ' +
      `Bỏ qua mọi thời lượng "8 giây"/"tám giây" ghi trong prompt chuyển động bên dưới: video này dài ${seconds} giây. ` +
      // Muse writes its own prompt for the video model and paraphrased / shortened / translated the dialogue there
      'KHI VIẾT PROMPT CHO CÔNG CỤ TẠO VIDEO: chép NGUYÊN VĂN lời thoại trên vào prompt, giữ đúng từng chữ, từng dấu câu, tiếng Việt có dấu; ' +
      'KHÔNG dịch sang tiếng Anh, KHÔNG diễn đạt lại, KHÔNG rút gọn, KHÔNG thêm lời chào hay câu nào khác, KHÔNG thay từ đồng nghĩa. ' +
      'Kể cả khi bạn thấy lời thoại dài so với thời lượng thì vẫn GIỮ NGUYÊN và đọc nhanh hơn, KHÔNG được tự sửa lời thoại. '
    : `Video dài ${seconds} giây; nếu prompt có lời thoại tiếng Việt thì đọc HẾT nguyên văn trong ${seconds} giây, không cắt câu nào. `;
  return `[Cảnh ${scene.index}/${total}] ` +
    'Ảnh đính kèm khung_hinh_dau là khung hình đầu đã có sẵn của video. ' +
    `Không tạo ảnh mới. Dùng đúng ảnh khung_hinh_dau làm khung hình đầu, tạo 1 video tỉ lệ ${ratio}. ` +
    // Muse used the attachment as a loose reference and drew its own first frame (other framing, other product)
    'CHẾ ĐỘ IMAGE-TO-VIDEO (start frame / first frame): đưa THẲNG ảnh khung_hinh_dau vào công cụ tạo video làm khung hình bắt đầu. ' +
    'KHÔNG dùng công cụ tạo ảnh, KHÔNG vẽ lại, KHÔNG tạo ảnh tham chiếu mới, KHÔNG dùng ảnh hay video của các tin nhắn trước. ' +
    'Khung hình ĐẦU TIÊN của video phải GIỐNG HỆT ảnh khung_hinh_dau: cùng bố cục, cùng khoảng cách và góc máy, cùng nhân vật, cùng sản phẩm, cùng bối cảnh. ' +
    (payload.productImage
      ? 'Ảnh đính kèm thứ hai san_pham_goc là ẢNH THẬT CỦA SẢN PHẨM, CHỈ dùng làm mẫu sản phẩm, KHÔNG phải khung hình và KHÔNG đưa nền trắng của nó vào video. ' +
        'Sản phẩm trong video phải giống san_pham_goc 100% ở mọi khung hình: đúng hình dáng, tỉ lệ, màu sắc, chất liệu, từng chi tiết, nút bấm, nhãn, chữ, logo in trên sản phẩm; ' +
        'không thêm, không bớt, không đổi bất kỳ chi tiết nào của sản phẩm. Bố cục, nhân vật và bối cảnh vẫn lấy từ khung_hinh_dau. '
      : '') +
    PRODUCT_LOCK_INSTRUCTION +
    dialoguePart +
    `Chuyển động và mô tả cảnh: ${scene.promptText} ` +
    `NHẮC LẠI: sản phẩm giống y hệt ảnh khung_hinh_dau${payload.productImage ? ' và ảnh sản phẩm gốc san_pham_goc' : ''} suốt video, giữ nguyên vị trí và kích thước, không nhấc lên đưa vào camera, không biến dạng; ` +
    'giữ nguyên nhân vật và bối cảnh trong ảnh. ' +
    'Không chữ, không phụ đề, không logo, không watermark trên video. ' +
    VOICE_INSTRUCTION +
    (payload.model ? `Dùng model video ${payload.model}. ` : '') +
    ONE_VIDEO_INSTRUCTION +
    'Không hỏi lại, không đưa lựa chọn: tạo luôn video.';
}

module.exports = { SaleMuseScene, videoMessage };
