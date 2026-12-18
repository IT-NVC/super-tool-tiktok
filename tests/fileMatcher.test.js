const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const os = require('os');
const { normalizeName, naturalCompare, scanAndMatchFiles, slugify } = require('../features/sale/fileMatcher');

test('normalizeName - handles extensions, case, and Unicode NFC', () => {
  // Vietnamese word with precomposed (NFC) vs decomposed (NFD)
  const nfc = 'áo_hoodie.PNG';
  const nfd = 'a\u0301o_hoodie.png'; // decomposed 'á'

  assert.equal(normalizeName(nfc), 'áo_hoodie');
  assert.equal(normalizeName(nfd), 'áo_hoodie');
  assert.equal(normalizeName('SP-01.JPEG'), 'sp-01');
});

test('naturalCompare - sorts naturally so sp2 comes before sp10', () => {
  const list = ['sp10', 'sp1', 'sp2', 'sp20', 'sp3'];
  list.sort(naturalCompare);
  assert.deepEqual(list, ['sp1', 'sp2', 'sp3', 'sp10', 'sp20']);
});

test('slugify - creates clean safe slug from Vietnamese filename', () => {
  const slug = slugify('Áo Hoodie Nữ 2026!');
  assert.equal(slug, 'Áo_Hoodie_Nữ_2026_');
});

test('scanAndMatchFiles - matches pairs and collects unmatched files', () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'sale-test-'));
  const contentDir = path.join(tmpDir, 'content');
  const productDir = path.join(tmpDir, 'product');
  fs.mkdirSync(contentDir);
  fs.mkdirSync(productDir);

  // Matched pairs with different extensions and cases
  fs.writeFileSync(path.join(contentDir, 'sp10.jpg'), 'c10');
  fs.writeFileSync(path.join(productDir, 'sp10.PNG'), 'p10');

  fs.writeFileSync(path.join(contentDir, 'sp2.webp'), 'c2');
  fs.writeFileSync(path.join(productDir, 'sp2.jpg'), 'p2');

  // Unmatched files
  fs.writeFileSync(path.join(contentDir, 'orphan_content.png'), 'oc');
  fs.writeFileSync(path.join(productDir, 'orphan_product.jpg'), 'op');

  const res = scanAndMatchFiles(contentDir, productDir);

  // Verify matched
  assert.equal(res.matched.length, 2);
  // sp2 must come before sp10 due to natural sorting
  assert.equal(res.matched[0].name, 'sp2');
  assert.equal(res.matched[1].name, 'sp10');

  // Verify unmatched
  assert.equal(res.unmatchedContent.length, 1);
  assert.equal(res.unmatchedContent[0].fileName, 'orphan_content.png');

  assert.equal(res.unmatchedProduct.length, 1);
  assert.equal(res.unmatchedProduct[0].fileName, 'orphan_product.jpg');

  // Cleanup
  fs.rmSync(tmpDir, { recursive: true, force: true });
});
