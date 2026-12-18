const fs = require('fs');
const path = require('path');

const VALID_IMAGE_EXTS = new Set(['.jpg', '.jpeg', '.png', '.webp']);

function normalizeName(filename) {
  if (!filename) return '';
  const parsed = path.parse(filename);
  return parsed.name.normalize('NFC').trim().toLowerCase();
}

function slugify(name) {
  if (!name) return 'prod_' + Date.now();
  return name.replace(/[^a-zA-Z0-9_\-\u00C0-\u024F\u1EA0-\u1EF9]/g, '_');
}

function naturalCompare(a, b) {
  return a.localeCompare(b, undefined, { numeric: true, sensitivity: 'base' });
}

/**
 * Scans contentDir and productDir, matches files by filename (extension-agnostic, NFC normalized, case-insensitive)
 * Natural sorts matching items and collects unmatched files.
 */
function scanAndMatchFiles(contentDir, productDir) {
  const result = {
    matched: [],
    unmatchedContent: [],
    unmatchedProduct: []
  };

  const contentFiles = fs.existsSync(contentDir)
    ? fs.readdirSync(contentDir).filter(f => VALID_IMAGE_EXTS.has(path.extname(f).toLowerCase()))
    : [];

  const productFiles = fs.existsSync(productDir)
    ? fs.readdirSync(productDir).filter(f => VALID_IMAGE_EXTS.has(path.extname(f).toLowerCase()))
    : [];

  // Map product files by normalized base name
  const productMap = new Map();
  for (const pf of productFiles) {
    const key = normalizeName(pf);
    if (!productMap.has(key)) {
      productMap.set(key, pf);
    }
  }

  const matchedProductKeys = new Set();

  for (const cf of contentFiles) {
    const key = normalizeName(cf);
    if (productMap.has(key)) {
      const pf = productMap.get(key);
      matchedProductKeys.add(key);

      const baseName = path.parse(cf).name;
      result.matched.push({
        name: baseName,
        slug: slugify(baseName),
        contentFileName: cf,
        contentImagePath: path.resolve(contentDir, cf),
        productFileName: pf,
        productImagePath: path.resolve(productDir, pf)
      });
    } else {
      result.unmatchedContent.push({
        fileName: cf,
        filePath: path.resolve(contentDir, cf)
      });
    }
  }

  for (const pf of productFiles) {
    const key = normalizeName(pf);
    if (!matchedProductKeys.has(key)) {
      result.unmatchedProduct.push({
        fileName: pf,
        filePath: path.resolve(productDir, pf)
      });
    }
  }

  // Sort matched products using natural comparison on name
  result.matched.sort((a, b) => naturalCompare(a.name, b.name));

  return result;
}

/**
 * Assigns ChatGPT Content URLs in a round-robin fashion to products
 */
function assignRoundRobinUrls(products, urls) {
  if (!urls || urls.length === 0) {
    return products.map(p => ({
      ...p,
      assignedChatUrl: p.assignedChatUrl || ''
    }));
  }

  return products.map((p, index) => {
    // If product already has an assigned URL from saved state, preserve it
    const assigned = p.assignedChatUrl && urls.includes(p.assignedChatUrl)
      ? p.assignedChatUrl
      : urls[index % urls.length];
    return {
      ...p,
      assignedChatUrl: assigned
    };
  });
}

module.exports = {
  VALID_IMAGE_EXTS,
  normalizeName,
  slugify,
  naturalCompare,
  scanAndMatchFiles,
  assignRoundRobinUrls
};
