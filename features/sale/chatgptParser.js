/**
 * Parser for ChatGPT responses in tool-ai-sale:
 * 1. Step 1: parseContentParts (Json1, Json2, Json3)
 * 2. Step 2: extractJsonObjects (motion scene plans)
 */

/**
 * Parses response text to extract Json1, Json2, Json3 parts.
 * Strips markdown formatting (**, #) and trims excess whitespace.
 */
function parseContentParts(rawText) {
  if (!rawText || typeof rawText !== 'string') {
    return {
      success: false,
      error: 'Nội dung phản hồi từ ChatGPT rỗng hoặc không hợp lệ.',
      parts: null
    };
  }

  // Remove code block markers if wrapped in ``` ... ```
  let cleanText = rawText.replace(/```[a-zA-Z]*\n?([\s\S]*?)```/g, '$1');

  // Regex to match Json1:, Json2:, Json3: with optional markdown like **Json1**: or ## Json 1:
  // Supports both colon ':' and full-width colon '：'
  const tagRegex = /(?:^|\n)[ \t]*(?:[#*`\-_ ]*)*Json\s*([1-3])\s*(?:[#*`\-_ ]*)*[:：][ \t]*/gi;

  const matches = [];
  let m;
  while ((m = tagRegex.exec(cleanText)) !== null) {
    matches.push({
      num: parseInt(m[1], 10),
      startIndex: m.index,
      contentIndex: m.index + m[0].length
    });
  }

  if (matches.length < 3) {
    return {
      success: false,
      error: `Chỉ tìm thấy ${matches.length}/3 thẻ Json (cần đủ Json1, Json2, Json3).`,
      parts: null
    };
  }

  const parts = {};
  for (let i = 0; i < matches.length; i++) {
    const cur = matches[i];
    const nextStart = (i + 1 < matches.length) ? matches[i + 1].startIndex : cleanText.length;
    let content = cleanText.slice(cur.contentIndex, nextStart).trim();

    // Clean markdown bold, italic, code marks at edges or whole lines
    content = content
      .replace(/^[\s*#`\-_]+/g, '')
      .replace(/[\s*#`\-_]+$/g, '')
      .trim();

    if (!parts[cur.num]) {
      parts[cur.num] = content;
    }
  }

  const json1 = parts[1] || '';
  const json2 = parts[2] || '';
  const json3 = parts[3] || '';

  if (!json1 || !json2 || !json3) {
    return {
      success: false,
      error: `Một trong 3 đoạn Json1, Json2, Json3 bị rỗng: [Json1: ${!!json1}, Json2: ${!!json2}, Json3: ${!!json3}]`,
      parts: null
    };
  }

  // Reject placeholder text echoed back from a retry template, e.g. "<lời thoại hook ...>"
  if ([json1, json2, json3].some(p => /^<[^>]*>$/.test(p))) {
    return {
      success: false,
      error: 'Các đoạn Json1, Json2, Json3 chỉ là mẫu placeholder.',
      parts: null
    };
  }

  const formatted = `Json1: ${json1}\nJson2: ${json2}\nJson3: ${json3}`;

  return {
    success: true,
    parts: {
      json1,
      json2,
      json3
    },
    formatted
  };
}

/**
 * Attempts a light repair on malformed JSON strings
 */
function repairJsonString(str) {
  if (!str) return str;
  return str
    // Replace smart double quotes with straight double quote
    .replace(/[\u201C\u201D\u201E\u201F\u00AB\u00BB]/g, '"')
    // Replace smart single quotes with straight single quote
    .replace(/[\u2018\u2019\u201A\u201B]/g, "'")
    // Remove trailing commas before } or ]
    .replace(/,\s*([}\]])/g, '$1')
    .trim();
}

/**
 * Checks if an object has motion keys: thời_lượng / mục_đích (or thoi_luong / muc_dich)
 */
function hasMotionKeys(obj) {
  if (!obj || typeof obj !== 'object' || Array.isArray(obj)) return false;
  const keys = Object.keys(obj).map(k => k.toLowerCase().replace(/[^a-z0-9_]/g, ''));
  return keys.some(k =>
    k.includes('thoi_luong') ||
    k.includes('thoiluong') ||
    k.includes('muc_dich') ||
    k.includes('mucdich') ||
    k.includes('chuyen_dong') ||
    k.includes('chuyendong') ||
    k.includes('canh') ||
    k.includes('scene') ||
    k.includes('prompt')
  );
}

/**
 * Scans string for all balanced top-level {...} JSON objects, handling quotes and escapes.
 */
function extractJsonObjects(text) {
  if (!text || typeof text !== 'string') return [];

  const objects = [];
  let depth = 0;
  let start = -1;
  let inStr = false;
  let esc = false;

  for (let i = 0; i < text.length; i++) {
    const ch = text[i];

    if (inStr) {
      if (esc) {
        esc = false;
      } else if (ch === '\\') {
        esc = true;
      } else if (ch === '"') {
        inStr = false;
      }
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
        const rawSlice = text.slice(start, i + 1);
        start = -1;

        let parsed = null;
        try {
          parsed = JSON.parse(rawSlice);
        } catch (e1) {
          // Attempt light repair
          try {
            parsed = JSON.parse(repairJsonString(rawSlice));
          } catch (e2) {
            // Keep raw string as fallback
            parsed = rawSlice;
          }
        }

        if (parsed) {
          if (typeof parsed === 'object') {
            if (hasMotionKeys(parsed) || Object.keys(parsed).length >= 2) {
              objects.push(parsed);
            }
          } else if (typeof parsed === 'string') {
            objects.push(parsed);
          }
        }
      }
    }
  }

  return objects;
}

/**
 * Validates extracted motion objects. Requires exactly or at least 3 objects.
 */
function validateMotionObjects(objects) {
  if (!Array.isArray(objects) || objects.length < 3) {
    return {
      success: false,
      count: objects ? objects.length : 0,
      error: `Không đủ 3 object JSON chuyển động (chỉ có ${objects ? objects.length : 0}/3).`,
      scenes: []
    };
  }

  const scenes = objects.slice(0, 3).map((obj, idx) => {
    const promptString = typeof obj === 'string' ? obj : JSON.stringify(obj, null, 2);
    return {
      index: idx + 1,
      raw: obj,
      promptText: promptString
    };
  });

  return {
    success: true,
    count: scenes.length,
    scenes
  };
}

module.exports = {
  parseContentParts,
  repairJsonString,
  hasMotionKeys,
  extractJsonObjects,
  validateMotionObjects
};
