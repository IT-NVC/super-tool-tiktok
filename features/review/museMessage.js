// Tin nhắn gửi Muse cho từng cảnh của Video Review (lấy nguyên từ tool-ai-review/chrome_extension/content_museai.js).
// Chế độ "Google Flow tạo ảnh + Muse AI tạo video": cảnh nào cũng đã có ảnh khung hình đầu (ảnh base của Flow cho các
// cảnh thoại, ảnh riêng cho B-roll), nên chỉ dùng videoOnlyMessage / brollVideoOnlyMessage.
const SCENE_COUNT = 3;

function buildReviewMessages(sceneSecondsArg) {
const sceneSeconds = Number(sceneSecondsArg) || 10;

// Muse picks the voice and the video length itself, and drops the end of a dialogue that does not fit: ask for the
// scene length and for every word of the dialogue
const voiceInstruction = () => 'Giọng đọc nữ thanh thoát: trong, sáng, nhẹ, rõ chữ, tự nhiên như người bán hàng TikTok, ' +
  'không nũng nịu, không the thé. ĐỌC ĐỦ TOÀN BỘ lời thoại trong ngoặc kép, đúng nguyên văn từ chữ đầu tới chữ cuối, ' +
  `KHÔNG bỏ, KHÔNG rút gọn, KHÔNG cắt câu nào; nhịp NHANH như người bán hàng livestream (khoảng 6 âm tiết mỗi giây, không ngắt nghỉ giữa các câu) để nói hết trong ${sceneSeconds} giây, ` +
  'câu cuối phải nói xong trước khi video kết thúc; nếu thiếu thời gian thì nói nhanh hơn chứ không bỏ chữ. ' +
  'Lời thoại trải đều gần hết video, không nói xong quá sớm. ' +
  'Biểu cảm thân thiện, điềm đạm, cảm xúc VỪA PHẢI như đang nói chuyện bình thường với khách quen: KHÔNG hào hứng thái quá, ' +
  'KHÔNG la to, KHÔNG trợn mắt hay nhướng mày mạnh, KHÔNG cử chỉ cường điệu; chỉ ánh mắt cười nhẹ, gật đầu nhẹ, tay cử động nhỏ và chậm. Sau chữ cuối cùng KHÔNG đứng yên tạo dáng cười, KHÔNG giữ nụ cười cứng: ' +
  'vẫn cử động tự nhiên (gật nhẹ, đưa sản phẩm về phía camera), mặt thả lỏng cho tới hết video. ' +
  'Giọng tự nhiên như trò chuyện, lên xuống giọng NHẸ, nhấn nhẹ vào từ khoá (câu ưu đãi, lợi ích, từng mốc giá, lời kêu gọi), ' +
  'không đọc đều đều nhưng cũng không cường điệu, năng lượng đều và vừa phải ở mọi cảnh.Người mẫu NHÌN THẲNG vào ống kính camera suốt lúc nói, chỉ liếc xuống sản phẩm thoáng qua rồi nhìn lại camera. ' +
  'Biểu cảm thân thiện, TUYỆT ĐỐI KHÔNG cười thành tiếng (không cười khúc khích, không bật cười) ở bất kỳ lúc nào trong video. ';

// After the last scene Muse tends to also stitch all scenes into one video on its own; the tool stitches them itself
const oneVideoInstruction = () => `CHỈ trả về ĐÚNG 1 video ${sceneSeconds} giây của riêng cảnh này. KHÔNG ghép các cảnh lại với nhau, ` +
  'KHÔNG tạo video tổng hợp / video hoàn chỉnh nhiều cảnh, KHÔNG gửi lại video của các cảnh trước (việc ghép video đã có công cụ khác làm). ';

// The models drew a TikTok logo / cart icon where the reviewer points: no generated logo, icon or text at all
const noLogoRule = () => 'KHÔNG tạo bất kỳ logo, icon ứng dụng (không logo TikTok, không icon giỏ hàng), watermark, ' +
  'sticker, nút bấm hay chữ nào trên hình; chỉ giữ chữ/logo in sẵn trên chính sản phẩm như ảnh gốc; góc màn hình người mẫu chỉ vào để trống. ';

// Muse sometimes redraws the product mid-video (other shape, colors, label): lock it to the start frame / product photo,
// and keep the motions that make the model re-imagine it (turning, opening, covering it) out of the video
const productLockRule = () => 'KHOÁ SẢN PHẨM (ưu tiên cao nhất): sản phẩm trong video phải GIỐNG HỆT sản phẩm trong ảnh khung hình đầu ' +
  'và ảnh ugc_ref_product từ khung đầu tới khung cuối: cùng hình dáng, tỉ lệ, số lượng, màu từng bộ phận, nắp/vòi, nhãn, chữ và logo in trên bao bì. ' +
  'KHÔNG đổi sản phẩm, KHÔNG vẽ lại nhãn, KHÔNG đổi chữ trên bao bì, KHÔNG thêm/bớt chai hay hộp. Người mẫu cầm sản phẩm yên, mặt trước nhãn luôn hướng về camera; ' +
  'KHÔNG xoay sản phẩm, KHÔNG lật ra mặt sau, KHÔNG mở nắp, KHÔNG bóp/xịt/rót, KHÔNG che nhãn bằng tay, KHÔNG đưa sát ống kính. ';

// broll_mode 'in_scene': this talking scene's video cuts to product-only B-roll shots between scene.brollWindow.from
// and .to (seconds) while the reviewer's voice goes on as a voice-over
function inSceneBrollRule(scene) {
  const w = scene && scene.brollWindow;
  if (!w) return '';
  const toEnd = w.to >= sceneSeconds;
  return 'VIDEO NÀY CÓ CẮT CẢNH theo mốc thời gian (quy tắc này ưu tiên hơn yêu cầu camera tĩnh / nhìn camera suốt video ở trên): ' +
    `0-${w.from}s người mẫu nói trước camera; ${w.from}-${w.to}s chuyển sang 2-3 shot B-roll nhanh CHỈ CÓ SẢN PHẨM ` +
    '(thấy trọn cả sản phẩm, giống hệt ảnh ugc_ref_product, không biến dạng), người mẫu KHÔNG xuất hiện, giọng người mẫu ' +
    'vẫn đọc tiếp lời thoại liền mạch như thuyết minh' +
    (toEnd ? '. ' : `; ${w.to}-${sceneSeconds}s quay lại người mẫu đúng vị trí và khung hình cũ, nhìn camera và nói nốt lời thoại. `) +
    'Lời thoại đọc liên tục qua các lần cắt, đủ từng chữ, không dừng ở chỗ cắt. ';
}

// B-roll scenes (kind 'broll', index after the talking scenes): product-only cinematic cut-aways shown over the
// reviewer's voice when the tool edits the final video. No person, no voice, several quick shots in one video.
const isBroll = scene => !!scene && scene.kind === 'broll';
const sceneLabel = scene => isBroll(scene) ? `B-roll ${scene.index - SCENE_COUNT}` : `Cảnh ${scene.index}/${SCENE_COUNT}`;

const brollRules = () => 'Đây là cảnh B-roll quảng cáo sản phẩm (cảnh chèn), KHÔNG có người mẫu reviewer, KHÔNG có ai nói, ' +
  'KHÔNG lời thoại, KHÔNG giọng đọc (chỉ âm thanh nền nhẹ hoặc im lặng). Sản phẩm phải giống ảnh ugc_ref_product gần như 100% ' +
  '(hình dáng, màu, chi tiết, logo), không biến dạng. Được cắt nhiều shot nhanh trong cùng 1 video như quảng cáo TikTok. ' +
  'Không chữ, không phụ đề, không logo lạ trên hình. ' + noLogoRule() +
  'KHUNG HÌNH: mọi shot đều thấy TRỌN VẸN cả sản phẩm trong khung, có khoảng trống xung quanh (sản phẩm chiếm khoảng ' +
  '50-70% chiều cao khung), không bị mép khung cắt; KHÔNG macro, KHÔNG cận cảnh sát, KHÔNG zoom vào chi tiết. ' +
  'Sản phẩm GIỐNG HỆT ảnh khung hình đầu / ugc_ref_product trong mọi shot: KHÔNG vẽ lại nhãn, KHÔNG đổi chữ hay màu bao bì, KHÔNG mở nắp, KHÔNG thêm/bớt sản phẩm. ';

function brollMessage(scene, payload, hasRefs) {
  return `[${sceneLabel(scene)}] ` +
    (hasRefs ? 'Ảnh đính kèm: ugc_ref_product là sản phẩm (bỏ qua ảnh người mẫu nếu có, cảnh này không có người mẫu). ' : '') +
    brollRules() +
    `Bước 1: tạo 1 ảnh tĩnh dọc 9:16 full-frame (không ghép nhiều khung) theo mô tả: ${scene.imagePrompt} ` +
    (payload.imageModel ? `Dùng model ảnh ${payload.imageModel}. ` : '') +
    `Bước 2: dùng chính ảnh đó làm khung hình đầu, tạo 1 video dọc 9:16 dài ${sceneSeconds} giây: ${scene.videoPrompt} ` +
    (payload.model ? `Dùng model video ${payload.model}. ` : '') +
    oneVideoInstruction() +
    'Không hỏi lại, không đưa lựa chọn: làm luôn cả 2 bước.';
}

function brollVideoOnlyMessage(scene, payload, hasRefs) {
  return `[${sceneLabel(scene)}] ` +
    `Ảnh đính kèm scene_0${scene.index}_khung_dau là khung hình đầu đã có sẵn của cảnh này` +
    (hasRefs ? '; ugc_ref_product là sản phẩm để giữ đúng chi tiết. ' : '. ') +
    brollRules() +
    `Không tạo ảnh mới. Dùng đúng ảnh scene_0${scene.index}_khung_dau làm khung hình đầu, tạo 1 video dọc 9:16 dài ${sceneSeconds} giây: ${scene.videoPrompt} ` +
    (payload.model ? `Dùng model video ${payload.model}. ` : '') +
    oneVideoInstruction() +
    'Không hỏi lại, không đưa lựa chọn: tạo luôn video.';
}

function sceneMessage(scene, payload, hasRefs) {
  if (isBroll(scene)) return brollMessage(scene, payload, hasRefs);
  return `[Cảnh ${scene.index}/${SCENE_COUNT}] ` +
    (hasRefs ? `Ảnh đính kèm: ugc_ref_product là sản phẩm, ugc_ref_reviewer (nếu có) là người mẫu. Giữ đúng sản phẩm và nhân vật này, đồng nhất xuyên suốt ${SCENE_COUNT} cảnh. ` : `Giữ cùng một nhân vật và sản phẩm xuyên suốt ${SCENE_COUNT} cảnh. `) +
    `Bước 1: tạo 1 ảnh tĩnh dọc 9:16 full-frame (không ghép nhiều khung, không chữ, không logo) theo mô tả: ${scene.imagePrompt} ` +
    (payload.imageModel ? `Dùng model ảnh ${payload.imageModel}. ` : '') +
    `Bước 2: dùng chính ảnh đó làm khung hình đầu, tạo 1 video dọc 9:16 dài ${sceneSeconds} giây: ${scene.videoPrompt} ` +
    'Giữ nguyên nhân vật, sản phẩm và bối cảnh trong ảnh; lời thoại tiếng Việt đọc đúng nguyên văn trong ngoặc kép, không thêm bớt. ' +
    voiceInstruction() + noLogoRule() + productLockRule() + inSceneBrollRule(scene) +
    (payload.model ? `Dùng model video ${payload.model}. ` : '') +
    oneVideoInstruction() +
    'Không hỏi lại, không đưa lựa chọn: làm luôn cả 2 bước.';
}

// Resumed scene: the image was made on an earlier run and is attached as scene_0N_khung_dau
function videoOnlyMessage(scene, payload, hasRefs) {
  if (isBroll(scene)) return brollVideoOnlyMessage(scene, payload, hasRefs);
  return `[Cảnh ${scene.index}/${SCENE_COUNT}] ` +
    `Ảnh đính kèm scene_0${scene.index}_khung_dau là khung hình đầu đã có sẵn của cảnh này` +
    (hasRefs ? '; ugc_ref_product là sản phẩm để giữ đúng chi tiết (người mẫu lấy đúng như trong ảnh khung hình đầu). ' : '. ') +
    `Không tạo ảnh mới. Dùng đúng ảnh scene_0${scene.index}_khung_dau làm khung hình đầu, tạo 1 video dọc 9:16 dài ${sceneSeconds} giây: ${scene.videoPrompt} ` +
    'Giữ nguyên nhân vật, sản phẩm và bối cảnh trong ảnh; lời thoại tiếng Việt đọc đúng nguyên văn trong ngoặc kép, không thêm bớt. ' +
    voiceInstruction() + noLogoRule() + productLockRule() + inSceneBrollRule(scene) +
    (payload.model ? `Dùng model video ${payload.model}. ` : '') +
    oneVideoInstruction() +
    'Không hỏi lại, không đưa lựa chọn: tạo luôn video.';
}

return { videoOnlyMessage, sceneLabel, isBroll };
}

module.exports = { buildReviewMessages, SCENE_COUNT };
