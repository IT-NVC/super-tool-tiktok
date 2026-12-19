// Phân loại lỗi Muse AI. Lời thoại bán hàng có thể chứa "số lượng có giới hạn", "unlimited"... nên chỉ nhận đúng các
// câu báo hạn mức / không hỗ trợ vùng / từ chối của Muse (regex lấy từ tool-ai-sale, đã kiểm chứng).

// Báo hết hạn mức / giới hạn lượt
const LIMIT_RE = new RegExp([
  '(?:reached|hit|exceeded|over)\\s+(?:your\\s+|the\\s+)?(?:daily|weekly|monthly|hourly|usage|rate|generation|video|message|free|plan|account|credit|request)?\\s*(?:limit|quota)\\b',
  '\\b(?:rate|usage|daily|weekly|monthly|hourly|generation|video|message|credit|plan|request)\\s+limit\\b',
  '\\blimit\\s+(?:has\\s+been\\s+)?(?:reached|exceeded|hit)\\b',
  '\\btoo\\s+many\\s+requests\\b',
  '\\bquota\\s+(?:exceeded|reached|exhausted|limit)\\b',
  '\\b(?:out\\s+of|no\\s+more|insufficient|not\\s+enough|depleted)\\s+(?:credits?|tokens?|quota|generations?)\\b',
  '\\bmaximum\\s+(?:number\\s+of\\s+)?(?:videos?|generations?|requests?)\\s+(?:reached|exceeded)\\b',
  '(?:đạt|vượt|chạm|hết)\\s+(?:đến\\s+|quá\\s+|mức\\s+)?(?:giới\\s+hạn|hạn\\s+mức|lượt\\s+tạo|lượt\\s+sử\\s+dụng|credit|tín\\s+dụng)',
  '(?:giới\\s+hạn|hạn\\s+mức)\\s+(?:tạo\\s+video|tạo\\s+ảnh|sử\\s+dụng|hàng\\s+ngày|hàng\\s+tháng|hàng\\s+tuần|tài\\s+khoản|lượt|tin\\s+nhắn|yêu\\s+cầu)',
  '(?:không\\s+đủ|hết)\\s+(?:credit|tín\\s+dụng|lượt\\s+tạo|quota)',
  'quá\\s+nhiều\\s+yêu\\s+cầu',
  'bị\\s+giới\\s+hạn\\s+(?:tạo|sử\\s+dụng|tốc\\s+độ|lượt|yêu\\s+cầu)',
  '(?:hết|chạm|bị|đạt|vượt|quá)\\s+limit\\b',
  'thử\\s+lại\\s+(?:sau|vào\\s+ngày\\s+mai|vào\\s+tuần\\s+sau)'
].join('|'), 'i');

// Không hỗ trợ khu vực / quốc gia
const REGION_RE = new RegExp([
  '(?:khu\\s+vực|vùng|quốc\\s+gia|nước)[^.!?\\n]{0,60}(?:không|chưa)\\s+(?:được\\s+)?(?:hỗ\\s+trợ|khả\\s+dụng|cung\\s+cấp)',
  '(?:không|chưa)\\s+(?:được\\s+)?(?:hỗ\\s+trợ|khả\\s+dụng|cung\\s+cấp)[^.!?\\n]{0,60}(?:khu\\s+vực|vùng|quốc\\s+gia|nước)',
  'not\\s+(?:yet\\s+)?(?:available|supported)\\s+in\\s+(?:your|this)\\s+(?:region|country|location|area)',
  '(?:region|country|location)[^.!?\\n]{0,40}(?:is\\s+)?not\\s+(?:yet\\s+)?(?:supported|available)',
  'unsupported\\s+(?:region|country|location)'
].join('|'), 'i');

// Muse / công cụ tạo video đang quá tải (lỗi tạm thời, không phải do tài khoản) → chờ rồi gửi lại.
// Kiểm tra TRƯỚC LIMIT_RE vì câu báo quá tải thường kèm "thử lại sau vài phút".
const OVERLOAD_RE = new RegExp([
  'quá\\s+tải',
  '\\boverload(?:ed)?\\b',
  '\\b(?:high|heavy|unusually\\s+high)\\s+(?:demand|traffic|load)\\b',
  '\\b(?:servers?|service|system|tool)\\s+(?:is|are)\\s+(?:currently\\s+)?(?:busy|overloaded|at\\s+capacity|unavailable)\\b',
  '\\bat\\s+(?:full\\s+)?capacity\\b',
  '\\btry\\s+again\\s+in\\s+a\\s+(?:few|couple\\s+of)\\s+(?:minutes|moments)\\b',
  '(?:hệ\\s+thống|máy\\s+chủ|công\\s+cụ(?:\\s+tạo\\s+(?:video|ảnh))?)\\s+(?:đang\\s+)?(?:bận|quá\\s+tải|gián\\s+đoạn)',
  'thử\\s+lại\\s+sau\\s+(?:vài|ít|một\\s+vài|một\\s+lát|giây\\s+lát)'
].join('|'), 'i');

// Muse từ chối / không tạo được (không phải do tài khoản)
const REFUSE_RE = /(?:chưa|không)\s+(?:thể\s+)?tạo\s+được|không\s+thể\s+tạo|vi\s+phạm\s+(?:chính\s+sách|nguyên\s+tắc|tiêu\s+chuẩn)|can'?t\s+(?:create|generate|make)|cannot\s+(?:create|generate|make)|couldn'?t\s+(?:create|generate|make)|unable\s+to\s+(?:create|generate|make)|violates?\s+(?:our\s+)?(?:policy|policies|guidelines)/i;

/** 'region' | 'overload' | 'limit' | 'refused' | null */
function classifyReply(text) {
  const t = String(text || '');
  if (!t.trim()) return null;
  if (REGION_RE.test(t)) return 'region';
  if (OVERLOAD_RE.test(t)) return 'overload';
  if (LIMIT_RE.test(t)) return 'limit';
  if (REFUSE_RE.test(t)) return 'refused';
  return null;
}

const KIND_LABEL = {
  limit: 'Tài khoản Muse bị giới hạn / hết lượt tạo',
  overload: 'Muse đang quá tải',
  region: 'Muse không hỗ trợ khu vực / quốc gia của tài khoản',
  cookie: 'Cookie tài khoản Muse hết hạn hoặc không hợp lệ',
  refused: 'Muse từ chối tạo video',
  timeout: 'Hết thời gian chờ Muse tạo video',
  no_account: 'Không còn tài khoản Muse nào dùng được',
  proxy: 'Proxy của tài khoản Muse không kết nối được',
  network: 'Mạng của Muse không ở quốc gia cho phép (VPN chưa bật / proxy sai nước)',
  bad_video: 'Video Muse trả về không dùng được',
  other: 'Lỗi khi tạo video Muse'
};

class MuseError extends Error {
  constructor(kind, message) {
    super(message);
    this.museKind = kind;
  }
}

module.exports = { classifyReply, LIMIT_RE, OVERLOAD_RE, REGION_RE, REFUSE_RE, KIND_LABEL, MuseError };
