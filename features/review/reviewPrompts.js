// Quy tắc prompt của Video Review (lấy nguyên từ tool-ai-review/services/queueManager.js).
const { SCENE_COUNT, sceneTiming, fillTiming, fullDialogueInstruction } = require('./sceneTiming');

// A scene clip is ~8s; a longer one is a video of several scenes stitched together (Muse sometimes adds one)
const MAX_SCENE_SECONDS = 15;

// Folder inside the output folder that gathers all products' final videos (see syncFinalVideos)
const FINAL_COLLECTION_DIR = '_VIDEO_TONG_HOP';

// Appended to every scene's video prompt (also to scripts saved before this rule existed): video models tend to make
// the reviewer laugh out loud
const NO_LAUGH_INSTRUCTION = 'IMPORTANT: the reviewer has a natural, friendly expression; there is NO laughing, ' +
  'NO giggling and NO chuckling sound anywhere in the audio, not before, between or after the dialogue. The dialogue ' +
  'is spread over almost the whole video; after the last word she does NOT freeze into a posed or forced smile: she ' +
  'keeps moving naturally (small nod, brings the product slightly toward the camera) with a relaxed face until the end.';

// Appended to every scene's image and video prompt (also to older scripts that asked for a "push-in"): the models
// otherwise frame the reviewer's face too close
const framing = setting => 'FRAMING: medium-wide shot from about 2 meters at eye level; the reviewer is seen from head ' +
  `to mid-thigh and fills about 40-50% of the frame height, with plenty of the surrounding ${setting}; product held at ` +
  'chest height. NO close-up, NO face close-up, NO zoom, NO push-in, she does not lean toward the lens; static or ' +
  'gently handheld camera. This framing overrides any camera move written above.';
const FRAMING_INSTRUCTION = framing('upscale retail showroom visible ' +
  '(a modern Vietnamese showroom of the same product category; illuminated light-wood and glass display shelves ' +
  'behind her neatly showcasing related products of that category, which look clearly different from the featured ' +
  'product and are not color variants of it; directly in front of her a premium display table densely stocked with ' +
  'many units (about 8-15) of the featured product, all looking the same as the one she holds, neatly lined up or ' +
  'stacked and clearly visible in the foreground; polished stone floor and warm soft lighting; no warehouse, no ' +
  'cardboard boxes, no signage, logos or text)');
// Products with their own image prompt (imagePromptFor): the place comes from that prompt (warehouse, kitchen...), so the
// default showroom above, which forbids a warehouse and cardboard boxes, must not be added
const FRAMING_CUSTOM_SCENE_INSTRUCTION = framing('place described above visible (keep that place exactly as described, ' +
  'do not turn it into another kind of place; no signage, logos or text in the background)');

// Appended to every scene's image and video prompt: the models otherwise let the reviewer look at the product or off
// to the side while she talks
const EYE_CONTACT_INSTRUCTION = 'EYE CONTACT: the reviewer looks straight into the camera lens, making direct eye ' +
  'contact with the viewer while she speaks; she only glances down at the product briefly when pointing at it, then ' +
  'immediately looks back into the lens. Never looking off to the side, up, or past the camera.';

// Appended to every scene's video prompt: without it the voice is read flat, with no emphasis
// Toned down: with "expressive, emotional, more energy" the models over-acted (big eyebrows, wide eyes, shouting)
const DELIVERY_INSTRUCTION = 'DELIVERY: calm, warm and confident like a real seller casually telling a regular ' +
  'customer about a deal: natural conversational intonation with gentle rises and falls, light stress on the key words ' +
  '(the benefit, "chưa tới" and the price, the call to action) by voice only with no pauses (the pace stays fast); ' +
  'MODERATE emotion, the same relaxed energy in every scene; subtle facial expression (soft smile in the eyes, small ' +
  'nods) and small, slow hand gestures toward the product. NOT over-excited, NOT shouting, no exaggerated faces, no ' +
  'wide eyes or big raised eyebrows, no dramatic gestures; not monotone either.';

// Product fidelity, appended to every scene (after ChatGPT's product_lock description when there is one): image
// models redesign the product unless told to copy the reference photo, video models morph it while it is handled
// Worded without "exact replica / identical copy / same logos": Flow and Veo refuse prompts that ask to copy a
// reference photo or reproduce brand marks (policy violation)
const PRODUCT_IMAGE_INSTRUCTION = 'PRODUCT LOOK: the product follows the attached product photo (ugc_ref_product) ' +
  'closely as a design reference: same overall shape and proportions, same colors of each part, same materials and ' +
  'surface finish, same number and placement of parts and the same visible details. Keep the design as it is (no ' +
  'redesign, recoloring, extra or missing parts) and show only the product itself (ignore any price tags, captions or ' +
  'frames if the photo is a shop screenshot). Realistic size relative to her hands, fully visible.';
const PRODUCT_VIDEO_INSTRUCTION = 'PRODUCT CONSISTENCY: the product keeps the same look as in the start frame for ' +
  'the entire video: same shape, size, colors, parts and details in every frame, rigid and stable, no morphing, ' +
  'melting, flickering or changing into another design. Only simple, slow handling (hold, raise to chest height, ' +
  'turn slightly, point at a detail); never open, fold, take apart or squeeze it; keep it clearly visible.';
// Appended to every image and video prompt with the reviewer: the image/video models block prompts that could
// depict a real or famous person, a minor, or revealing content
const SAFE_PERSON_INSTRUCTION = 'PRESENTER: a fictional adult Vietnamese woman in her late twenties (not a real or ' +
  'famous person), wearing the modest, fully covering outfit described above, friendly and professional; a ' +
  'normal product-demo scene in a workplace, nothing suggestive.';

// Put in front of the talking scenes' image prompt when a reviewer photo is attached (step2Images). ChatGPT may only
// describe the presenter in words (policy rule 5a), so its text alone gives another woman: this line says which attached
// photo is the presenter and that the photo wins over the text. The clothes are not taken from the photo.
const REVIEWER_REF_INSTRUCTION = 'REFERENCE PHOTOS: ugc_ref_reviewer shows the presenter, ugc_ref_product shows the ' +
  'product. The presenter in this image is the woman in ugc_ref_reviewer: keep her face, facial features, hairstyle, ' +
  'hair color, hair length, skin tone and build as in that photo. If any text below describes her differently, follow ' +
  'the photo. That photo may be a sheet with several views of the same woman: show her once, in one single scene, and ' +
  'do not copy its panels, labels or room. Do NOT copy her clothes from the photo: she wears the outfit described below.';

// B-roll (product-only cut-aways, Master Agent rule 8): made after the talking scenes as scenes 4 and 5, and shown in
// the final edit over the voice of the talking scene `over` (see VideoStitcher.composeUgc). config.broll_enabled: false
// turns them off (plain concat as before).
const BROLL_SLOTS = [
  { index: SCENE_COUNT + 1, over: 1, phase: 'BROLL_HOOK' },
  { index: SCENE_COUNT + 2, over: SCENE_COUNT, phase: 'BROLL_CONG_DUNG' }
];
// B-roll framing: the viewer must see the whole product, not a macro of one part
const BROLL_FRAMING = 'FRAMING: wide or medium shots that show the WHOLE product fully inside the frame with space ' +
  'around it (the product fills about 50-70% of the frame height), never cut off by the frame edges; no macro, no ' +
  'extreme close-up, no zooming in on parts.';
const BROLL_VIDEO_INSTRUCTION ='B-ROLL: product-only commercial cut-away made of 4-6 quick cinematic shots of about 1 ' +
  'second each; no reviewer, nobody speaking, no dialogue, no voice-over, no subtitles or on-screen text. The product ' +
  'keeps the same shape, colors and parts as in the product photo in every shot (no morphing). ' +
  BROLL_FRAMING;
const BROLL_IMAGE_INSTRUCTION = 'B-ROLL START FRAME: product-focused cinematic shot (only hands or a non-speaking model ' +
  'if the scene needs them), no reviewer, no text, no collage. ' + BROLL_FRAMING;
// Appended to every image and video prompt: the models drew a TikTok logo / shopping-cart icon in the corner the
// reviewer points at in scene 3 (the prompt named the "TikTok shopping cart")
const NO_LOGO_INSTRUCTION = 'NO LOGOS OR GRAPHICS: do not generate any logo, brand mark, app icon (no TikTok logo or ' +
  'music-note symbol, no shopping-cart icon), watermark, sticker, badge, UI overlay, button, caption or on-screen text ' +
  'anywhere in the frame; the only markings allowed are those printed on the product itself exactly as in the ' +
  'reference photo. The corner of the frame the reviewer points at stays empty, nothing is drawn there.';

// ChatGPT's scene 3 prompts (also in prompts.json of earlier runs) say the bottom-left corner is "where the TikTok
// shopping cart (icon) is located": the models then draw that icon. The mention is taken out before the prompt is used.
// Also rewords the phrases Flow / Veo refuse as a policy violation (copying a real person's face, "exact replica"
// of a photo), in case ChatGPT still writes them
const stripUiMentions = text => String(text || '')
  .replace(/\b(?:an? )?(?:exact|perfect|identical|1:1|100%|near[ -]100%)(?:,? (?:near )?(?:100% )?identical)? (?:replica|copy|clone|reproduction)s?\b(?: of)?/gi, 'closely matching')
  .replace(/\b(?:exactly |100% )?(?:identical|same) (?:face|facial features)(?: as (?:in )?the (?:reference )?(?:photo|image))?/gi, 'a consistent friendly look')
  .replace(/\bthe same (?:real )?person (?:as|from) (?:in )?the (?:reference )?(?:photo|image)\b/gi, 'the same fictional presenter')
  .replace(/\breference (?:product )?(?:photo|image)\b/gi, 'product photo')
  .replace(/\b(?:sexy|seductive|hot|curvy)\b/gi, 'friendly')
  .replace(/,?\s*\(?\s*(?:where|which is where) the TikTok shop(?:ping)? cart(?: icon| button)? (?:is|sits|would be)(?: located| placed| shown)?\s*\)?/gi, '')
  .replace(/(?:the )?TikTok shop(?:ping)? cart(?: icon| button)?/gi, 'the bottom-left corner of the frame');

// broll_mode 'in_scene': no separate B-roll videos; scene 1 and the last scene cut to product B-roll shots inside the
// same generated video while the reviewer's voice goes on as a voice-over. Scene 1: second S/2 to the end; last
// scene: seconds 3 to 6, then back to the reviewer for the call to action.
function inSceneBrollWindow(index, seconds) {
  if (index === 1) return { from: Math.round(seconds / 2), to: seconds };
  if (index === SCENE_COUNT) return { from: 3, to: Math.min(6, seconds - 1) };
  return null;
}
function inSceneBrollInstruction(w, seconds) {
  const toEnd = w.to >= seconds;
  return 'TIMELINE (for the B-roll part this overrides the framing, eye-contact and static-camera rules above): ' +
    `0-${w.from}s: the reviewer on camera as described above, speaking into the lens. ` +
    `${w.from}-${w.to}s: hard cut to 2-3 quick cinematic B-roll shots of ONLY the product (about 1 second each: hero ` +
    'shot of the whole product, slow orbit around it, a simple real-use moment); the reviewer is NOT on screen; her ' +
    'voice goes on without a break as a voice-over saying the next words of the dialogue, same voice, same pace. The ' +
    'WHOLE product stays fully inside the frame and looks the same as in the start frame and the product photo ' +
    '(same shape, colors, parts and details, no morphing). ' +
    (toEnd ? '' : `${w.to}-${seconds}s: hard cut back to the reviewer in the same place and framing as the start ` +
      'frame, looking into the lens and saying the rest of the dialogue on camera. ') +
    'The dialogue runs continuously across the cuts, every word spoken, no pause at the cuts.';
}

const isBrollPlan = p => /B-?ROLL/i.test((p && p.phan_canh) || '') || /^video_0*([4-9]|[1-9]\d+)$/i.test((p && p.video_id) || '');

// The hook styles of the Master Agent's HOOK rule (config/master_agent.json): the price-offer openers. Each product's
// script is written in a new ChatGPT chat that can't see the other products, so the rotation between styles is done here
const HOOK_STYLES = [
  'Dạng 1 - Mỗi người một lần',
  'Dạng 2 - Rẻ như cho',
  'Dạng 3 - Hết chương trình hôm nay',
  'Dạng 4 - Khoan lướt',
  'Dạng 5 - Sale cuối năm',
  'Dạng 6 - Ngày cuối',
  'Dạng 7 - Như cho',
  'Dạng 8 - Không đồng',
  'Dạng 9 - Mỗi tài khoản một lần',
  'Dạng 10 - Giá vốn'
];
// Hook styles whose Master Agent template is the whole scene 1 (product + benefit inside it), not the 3-part
// "câu khẩn cấp + Nguyên cả + công dụng"
const FULL_SCENE_HOOKS = ['Dạng 7 ', 'Dạng 8 ', 'Dạng 9 ', 'Dạng 10 '];
const { PRICE_OPENERS, PRICE_ANCHOR_TEMPLATE, CTA_TEMPLATE, CTA_PRODUCT_SLOT, rotation, fixedDialogues } = require('./scriptStyles');

// Puts the exact dialogue into a scene plan: replaces ChatGPT's wording in the video prompt and states the line the
// video must speak word for word (the timeline of the prompt may still quote parts of ChatGPT's wording)
function withExactDialogue(plan, dialogue) {
  const old = String(plan.dialogue || '').trim();
  let videoPrompt = String(plan.video_prompt || '');
  if (old && old !== dialogue) videoPrompt = videoPrompt.split(old).join(dialogue);
  if (!videoPrompt.includes(dialogue) || (old && old !== dialogue)) {
    videoPrompt += ` EXACT DIALOGUE (this is the only line she speaks, word for word, and it replaces any other ` +
      `dialogue wording above): '${dialogue}'`;
  }
  return { ...plan, dialogue, video_prompt: videoPrompt };
}

/**
 * Câu lệnh gửi ChatGPT để viết kịch bản 3 cảnh (+ B-roll) cho 1 sản phẩm (từ QueueManager.runChatGPT).
 * ctx: { product, config, masterAgent, hookStyle, priceOpener, brollInScene, reviewerAttached }
 */
function buildScriptPrompt(ctx) {
  const { product, config, masterAgent, hookStyle, priceOpener, brollInScene, reviewerAttached, characterPrompt } = ctx;
    const timing = sceneTiming(config.scene_seconds || config.video_provider);
    let promptText = `[HỆ THỐNG: ÁP DỤNG MASTER AGENT TIKTOK UGC VIDEO FACTORY V3.1]\n\n`;
    if (masterAgent && masterAgent.instructions) {
      promptText += `${fillTiming(masterAgent.instructions, timing)}\n\n`;
    }
    promptText += `THÔNG TIN SẢN PHẨM MỚI:\n- Tên sản phẩm: ${product.name}\n`;
    if (product.infoText) {
      promptText += `- Mô tả & giá: ${product.infoText}\n`;
    } else {
      promptText += `- Mô tả: Nhìn trực tiếp từ hình ảnh sản phẩm đính kèm để nhận diện sản phẩm, kiểu dáng, tính năng thực tế và tự soạn kịch bản mới 3 đoạn (Hook ưu đãi, Neo giá, CTA) theo đúng quy tắc new_script của Master Agent.\n`;
    }
    if (reviewerAttached) {
      promptText += `- ẢNH REVIEWER THAM CHIẾU: Đã đính kèm ảnh người mẫu reviewer để tham khảo phong cách. Giữ nhân vật nhất quán xuyên suốt cả ${SCENE_COUNT} cảnh. KIỂU TÓC, màu tóc, độ dài tóc và tông da PHẢI đúng như người trong ảnh này (công cụ tạo ảnh cũng nhận ảnh này để giữ gương mặt), tả tóc ngắn gọn đúng như thấy trong ảnh, KHÔNG tả chi tiết gương mặt, KHÔNG tự đổi kiểu tóc; KHÔNG lấy quần áo trong ảnh (xem mục 5c). Trong image_prompt/flow_prompt_text chỉ mô tả bằng lời một nữ reviewer người Việt TRƯỞNG THÀNH, HƯ CẤU; KHÔNG viết "giống hệt gương mặt", "exact face", "same person as the photo", "replica", "clone" hay tên người thật (model tạo ảnh/video từ chối vì chính sách).\n`;
    }

    promptText += `\nYÊU CẦU THỰC HIỆN NGAY:\n`;
    const providerName = config.video_tools || 'Google Flow';
    promptText += `1. KHÔNG tạo ảnh. Chỉ viết nội dung bằng chữ. ${providerName} sẽ tự tạo ảnh và video từ nội dung của bạn.\n`;
    promptText += `2. Xuất đúng 3 khối JSON độc lập (video_01 đến video_03), mỗi khối nằm trong MỘT code block riêng, chứa đủ các trường "loi_thoai" (lời thoại tiếng Việt), "image_prompt" (prompt tiếng Anh để tạo 1 ảnh dọc 9:16 full-frame của cảnh đó) và "flow_prompt_text" (prompt tiếng Anh để biến ảnh đó thành video ${timing.seconds} giây, kèm lời thoại tiếng Việt đặt trong nháy đơn '...'; KHÔNG dùng dấu " bên trong giá trị chuỗi JSON để JSON luôn hợp lệ). Không dùng canvas.\n`;
    promptText += `3. Mỗi lời thoại "loi_thoai" dài khoảng ${timing.words} từ tiếng Việt (tối thiểu ${timing.min}, TUYỆT ĐỐI KHÔNG quá ${timing.max} từ; riêng cảnh 2 và cảnh 3 giữ nguyên văn mẫu NEO GIÁ / CTA, không cắt chữ nào) để đọc trọn vẹn trong ${timing.seconds} giây của cảnh (video sẽ cắt mất phần thoại dài hơn). Giọng người bán hàng TikTok báo tin ưu đãi cho khách quen: thân thiện, tự tin, điềm đạm, cảm xúc VỪA PHẢI (không hào hứng thái quá, không la to, không biểu cảm cường điệu), thân mật, xưng "em", LUÔN gọi người xem là "các bác" (không dùng "anh em", "chị em", "anh chị", "cả nhà", "mọi người"); cả 3 cảnh bám sát câu chữ công thức (được lặp câu nhấn mạnh, dùng "nha/ạ/luôn"), phần nói về sản phẩm là thông tin thật, không khen sáo rỗng, không nũng nịu. Reviewer chỉ tươi cười trên gương mặt, KHÔNG cười thành tiếng; lời thoại không có "haha/hihi/hehe". Đọc tự nhiên, có nhấn nhá NHẸ (không đều đều nhưng cũng không cường điệu): dùng dấu phẩy để tạo nhịp, hạn chế dấu chấm than; trong flow_prompt_text mô tả giọng và biểu cảm điềm đạm, cảm xúc vừa phải, cử chỉ nhỏ (KHÔNG dùng các từ excited, energetic, enthusiastic, dramatic), ghi rõ những từ cần nhấn nhẹ (câu ưu đãi, lợi ích, từng mốc giá, lời kêu gọi) và yêu cầu đọc hết nguyên văn lời thoại, không bỏ chữ nào. Reviewer NHÌN THẲNG vào camera khi nói.\n`;

    if (FULL_SCENE_HOOKS.some(h => hookStyle.startsWith(h))) {
      promptText += `4. Lời thoại cảnh 1 (HOOK ƯU ĐÃI) theo QUY TẮC HOOK, dùng MẪU TRỌN CẢNH ${hookStyle}: giữ nguyên văn các câu của mẫu, chỉ điền [sản phẩm + công dụng] / [tên sản phẩm] bằng tên sản phẩm cụ thể + 2-3 công dụng nổi bật thật, khoảng 12-18 từ (mẫu Dạng 10 thì luôn nối thêm MỘT câu về 2-3 công dụng); KHÔNG thêm vế "Nguyên cả" hay câu đối chiếu giá; nói ngay từ giây 0; tổng ${timing.words} từ, tuyệt đối không quá ${timing.max} từ (dài thì rút gọn tên sản phẩm hoặc bỏ câu lặp của mẫu, KHÔNG cắt công dụng xuống dưới 2 công dụng). BẮT BUỘC có 2-3 công dụng thật của sản phẩm, nói theo kiểu "giúp..." / "hỗ trợ..." (vd "giúp làm sạch vết ố", "hỗ trợ khử mùi hôi"), không khẳng định chắc chắn kiểu "xịt là sạch", trong lời thoại (TikTok quét video không nêu công dụng).\n`;
    } else {
      promptText += `4. Lời thoại cảnh 1 (HOOK ƯU ĐÃI) theo QUY TẮC HOOK, đủ 2 vế: [câu khẩn cấp theo ${hookStyle}, giữ gần nguyên văn, bỏ câu lặp nếu cần để dành chỗ] + ["Nguyên cả" + lượng từ đúng sản phẩm + tên sản phẩm cụ thể + 2-3 CÔNG DỤNG thật (dùng để làm gì, giải quyết vấn đề gì, điểm tiện lợi, khoảng 18-22 từ, nói kỹ từng công dụng, đây là phần dài nhất của cảnh, vd "giúp làm sạch vết ố và cặn khoáng, hỗ trợ khử mùi hôi, không cần cọ nhiều")]; KHÔNG thêm câu đối chiếu giá sau công dụng (không "giá không phải như các bác mua tại cửa hàng", không "đang được khuyến mãi giá cực kỳ rẻ"), cảnh 1 kết thúc bằng công dụng; nói ngay từ giây 0, câu ngắn tự nhiên; tổng ${timing.words} từ. BẮT BUỘC có 2-3 công dụng thật của sản phẩm, nói theo kiểu "giúp..." / "hỗ trợ..." (vd "giúp làm sạch vết ố", "hỗ trợ khử mùi hôi"), không khẳng định chắc chắn kiểu "xịt là sạch", (TikTok quét video không nêu công dụng); dài thì bỏ câu lặp ở vế khẩn cấp hoặc rút gọn tên sản phẩm, KHÔNG cắt công dụng xuống dưới 2 công dụng.\n`;
    }

    promptText += `5. Lời thoại cảnh 2 (NEO GIÁ) LUÔN có đủ 3 mốc giá, giữ nguyên văn đúng mẫu, chỉ điền 3 mốc giá ([M1] cao hẳn > [M2] thấp hơn một chút > [GIÁ SÁT] sát giá sản phẩm), KHÔNG thêm/bớt/đổi chữ nào, câu mở đầu dùng ĐÚNG câu đã cho: "${priceOpener} ${PRICE_ANCHOR_TEMPLATE}" (số đọc gọn như "bảy mươi", "sáu mươi", riêng [GIÁ SÁT] thêm "nghìn"; KHÔNG kể thêm mốc giá nào khác, KHÔNG nói "chưa tới" ở cảnh 2, KHÔNG nói voucher/mã giảm giá). Lời thoại cảnh 3 (CTA) theo MẪU CỐ ĐỊNH: 3 câu đầu giữ nguyên văn từng chữ (bắt đầu bằng "Cho nên"), chỉ điền [GIÁ SÁT] (đúng bằng mốc thấp nhất của cảnh 2), KHÔNG biến tấu; rồi KẾT BẰNG đúng 1 câu ngắn 5-9 từ thay cho ${CTA_PRODUCT_SLOT}: TÊN SẢN PHẨM viết gọn (2-4 từ) + 1 công dụng nổi bật thật, nói khác câu chữ ở cảnh 1 (vd "Búa đục dừa inox, lấy nước dừa siêu nhanh!", "Bình giữ nhiệt inox, giữ nóng lạnh cả ngày!"): "${CTA_TEMPLATE}". Trong flow_prompt_text của cảnh 3, mô tả reviewer nhìn thẳng camera và tay chỉ dứt khoát về hướng góc trái phía dưới màn hình ("points clearly toward the empty bottom-left corner of the frame, urging viewers to click and buy now"); TUYỆT ĐỐI KHÔNG nhắc tới TikTok, giỏ hàng, icon hay nút bấm trong image_prompt và flow_prompt_text (model sẽ vẽ logo/icon lên hình), góc đó để trống.\n`;
    promptText += `5a. AN TOÀN CHÍNH SÁCH cho image_prompt và flow_prompt_text (Google Flow/Veo từ chối nếu vi phạm): reviewer là nhân vật hư cấu, phụ nữ trưởng thành khoảng 28 tuổi, trang phục kín đáo lịch sự; KHÔNG mô tả cơ thể, KHÔNG dùng từ gợi cảm (sexy, hot, seductive, curvy, body), KHÔNG nhắc trẻ em; KHÔNG dùng các từ "exact replica", "identical copy", "clone", "100% identical", "same face"; viết "closely matching the product photo" thay vào đó; KHÔNG nêu tên thương hiệu, nhân vật hay người nổi tiếng khác; KHÔNG cam kết y tế, chữa bệnh hay tuyệt đối.\n`;
    promptText += `5b. KHÔNG LOGO: trong mọi image_prompt và flow_prompt_text ghi rõ không có logo, icon ứng dụng (TikTok...), watermark, sticker, nút bấm hay chữ trên hình; chỉ giữ chữ/logo in sẵn trên chính sản phẩm như ảnh gốc.\n`;
    promptText += `5c. TRANG PHỤC LINH HOẠT THEO SẢN PHẨM (thay cho đồng phục mặc định của Master Agent): tự chọn MỘT bộ đồ hợp với ngành hàng, người dùng và bối cảnh của sản phẩm này (vd đồ bếp -> áo sơ mi sáng màu và tạp dề; phụ kiện xe máy -> áo khoác gọn và quần jean; mỹ phẩm -> áo blouse thanh lịch; đồ Tết -> áo dài kín đáo), màu áo không trùng màu sản phẩm để sản phẩm nổi bật; kín đáo, lịch sự, không logo, không chữ. Ghi rõ loại áo, quần/váy và màu trong image_prompt và flow_prompt_text, GIỐNG HỆT nhau ở cả ${SCENE_COUNT} cảnh.${characterPrompt && characterPrompt.prompt ? ' Nếu prompt ở mục 11 đã ghi rõ một bộ đồ cụ thể thì dùng đúng bộ đồ đó.' : ''}\n`;
    promptText += `6. Khóa kịch bản và chia đều theo 3 phân cảnh, mỗi cảnh ${timing.seconds} giây: HOOK ƯU ĐÃI (0-${timing.seconds}s), NEO GIÁ (${timing.seconds}-${timing.seconds * 2}s), CTA (${timing.seconds * 2}-${timing.seconds * 3}s).\n`;
    promptText += `7. KHÔNG nói thẳng giá bán thật ở bất kỳ cảnh nào. Tính 3 mốc theo QUY TẮC GIÁ: [M1] > [M2] > [GIÁ SÁT], với [GIÁ SÁT] = số tròn nhỏ nhất lớn hơn giá thật + 1 bước giá, [M2] = [GIÁ SÁT] + 1 bước, [M1] = [M2] x 1,4 làm tròn lên (vd giá 45k -> 100 / 70 / 60 nghìn), viết bằng chữ. Cảnh 2 phủ định cả 3 mốc theo đúng mẫu NEO GIÁ (không nói "chưa tới"), cảnh 3 nói "chưa tới [GIÁ SÁT]" với đúng giá chốt đó. LUÔN có 3 mốc giá: nếu thông tin sản phẩm và ảnh không có giá, tự ước lượng giá bán lẻ hợp lý của sản phẩm này trên thị trường Việt Nam, coi đó là giá thật để tính 3 mốc.\n`;
    promptText += `8. KHÓA SẢN PHẨM: mỗi khối JSON có thêm trường "product_lock" là MỘT đoạn mô tả tiếng Anh thật chi tiết sản phẩm trong ảnh (hình dáng, tỉ lệ, màu từng bộ phận, chất liệu, chi tiết, logo/chữ), giống hệt nhau ở cả 3 khối; chỉ cho động tác đơn giản với sản phẩm (cầm, giơ, xoay nhẹ, chỉ), không mở/gấp/tháo sản phẩm.`;
    if (brollInScene) {
      const w1 = inSceneBrollWindow(1, timing.seconds);
      const w3 = inSceneBrollWindow(SCENE_COUNT, timing.seconds);
      promptText += `\n9. B-ROLL NGAY TRONG CẢNH (BỎ QUA mục 8 của Master Agent: KHÔNG xuất khối video_04, video_05). Cảnh 1 và cảnh ${SCENE_COUNT} mỗi cảnh là MỘT video có cắt cảnh theo mốc thời gian, lời thoại đọc liền mạch xuyên qua các lần cắt:\n` +
        `   - Cảnh 1: 0-${w1.from}s reviewer nói trước camera; ${w1.from}-${w1.to}s cắt sang 2-3 shot B-roll nhanh chỉ có sản phẩm (cảnh quảng cáo "wow" toàn bộ sản phẩm, xoay quanh sản phẩm, khoảnh khắc dùng thật), reviewer KHÔNG xuất hiện, giọng reviewer vẫn đọc tiếp phần còn lại của lời thoại như thuyết minh.\n` +
        `   - Cảnh ${SCENE_COUNT}: 0-${w3.from}s reviewer nói trước camera; ${w3.from}-${w3.to}s B-roll sản phẩm (dùng thật chứng minh công dụng) với giọng thuyết minh; ${w3.to}-${timing.seconds}s quay lại reviewer đúng vị trí cũ, nhìn camera, chỉ tay về góc trái phía dưới và nói hết lời kêu gọi.\n` +
        `   - Trong flow_prompt_text của 2 cảnh này ghi rõ từng mốc thời gian và câu nào của lời thoại rơi vào đoạn nào (khoảng 6 từ mỗi giây). image_prompt vẫn là ảnh reviewer cầm sản phẩm (khung hình đầu). Sản phẩm trong các shot B-roll đúng product_lock, thấy trọn cả sản phẩm, không chữ, không logo lạ.`;
    } else if (config.broll_enabled !== false) {
      promptText += `\n9. B-ROLL: sau 3 khối thoại, xuất thêm 2 khối JSON theo mục 8 của Master Agent: video_04 (phan_canh "BROLL_HOOK": cảnh quảng cáo điện ảnh "wow" của sản phẩm) và video_05 (phan_canh "BROLL_CONG_DUNG": cảnh dùng thật chứng minh công dụng và cận chi tiết đáng tiền). Mỗi khối có image_prompt và flow_prompt_text (5-6 shot nhanh khoảng 1 giây ghi theo mốc thời gian, video ${timing.seconds} giây), "loi_thoai" là chuỗi rỗng, KHÔNG có reviewer, KHÔNG ai nói, KHÔNG chữ trên hình, sản phẩm đúng product_lock.`;
    }
    if (config.scene_decor) {
      promptText += `\n10. TRANG TRÍ THEO MÙA cho bối cảnh cửa hàng của 3 cảnh thoại: ${config.scene_decor}.`;
    }
    if (characterPrompt && characterPrompt.prompt) {
      promptText += `\n11. PROMPT ẢNH NHÂN VẬT BẮT BUỘC cho 3 cảnh thoại (thay cho mô tả nhân vật và bối cảnh cửa hàng mặc định của Master Agent): image_prompt và flow_prompt_text của cả 3 cảnh đều phải mô tả đúng nhân vật, trang phục, bối cảnh, ánh sáng theo prompt dưới đây, giữ nhất quán cả 3 cảnh; mỗi cảnh chỉ đổi tư thế, cử chỉ, góc máy cho hợp lời thoại; vẫn tuân thủ các mục an toàn chính sách và không logo ở trên.\n"""\n${characterPrompt.prompt}\n"""`;
    }
  return promptText;
}

module.exports = { SCENE_COUNT, sceneTiming, fillTiming, fullDialogueInstruction, MAX_SCENE_SECONDS, FINAL_COLLECTION_DIR, NO_LAUGH_INSTRUCTION, FRAMING_INSTRUCTION, FRAMING_CUSTOM_SCENE_INSTRUCTION, EYE_CONTACT_INSTRUCTION, DELIVERY_INSTRUCTION, PRODUCT_IMAGE_INSTRUCTION, PRODUCT_VIDEO_INSTRUCTION, SAFE_PERSON_INSTRUCTION, REVIEWER_REF_INSTRUCTION, BROLL_SLOTS, BROLL_IMAGE_INSTRUCTION, BROLL_VIDEO_INSTRUCTION, NO_LOGO_INSTRUCTION, stripUiMentions, inSceneBrollWindow, inSceneBrollInstruction, isBrollPlan, HOOK_STYLES, FULL_SCENE_HOOKS, PRICE_OPENERS, rotation, fixedDialogues, withExactDialogue, buildScriptPrompt };
