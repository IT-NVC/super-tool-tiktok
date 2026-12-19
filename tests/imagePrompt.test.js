// Prompt tạo ảnh tự sửa / thêm trong Cài đặt (Video Sale + Video Review).
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { SaleFeature } = require('../features/sale/saleFeature');
const { ReviewFeature } = require('../features/review/reviewFeature');

const quiet = { log() {}, warn() {}, error() {}, success() {} };
const pool = { hasCandidate: () => false, describeUnavailable: () => '' };
const make = (Cls, cfg) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'st-imgp-'));
  fs.mkdirSync(path.join(root, 'config'));
  fs.writeFileSync(path.join(root, 'config', 'image_prompt.txt'), 'PROMPT MẶC ĐỊNH\n');
  return new Cls({ root, logger: quiet, bridge: { isConnected: () => true }, pool, stitcher: {}, getConfig: () => cfg, getSettings: () => ({}) });
};

test('Video Sale: prompt ảnh = đầu + (tự sửa hoặc mặc định) + cuối', () => {
  const cfg = {};
  const sale = make(SaleFeature, cfg);
  assert.strictEqual(sale.defaultImagePrompt(), 'PROMPT MẶC ĐỊNH');
  assert.strictEqual(sale.imagePromptText(), 'PROMPT MẶC ĐỊNH');
  Object.assign(cfg, { image_prompt_prefix: 'ĐẦU', image_prompt_suffix: 'CUỐI' });
  assert.strictEqual(sale.imagePromptText(), 'ĐẦU\n\nPROMPT MẶC ĐỊNH\n\nCUỐI');
  cfg.image_prompt = 'PROMPT CỦA TÔI';
  assert.strictEqual(sale.imagePromptText(), 'ĐẦU\n\nPROMPT CỦA TÔI\n\nCUỐI');
});

test('Video Review: thêm prompt vào ảnh mọi cảnh, không đụng prompt video', () => {
  const cfg = { image_prompt_prefix: 'STYLE-ĐẦU', image_prompt_suffix: 'STYLE-CUỐI', broll_enabled: false };
  const review = make(ReviewFeature, cfg);
  review.scenePlansFixed = () => [1, 2, 3].map(i => ({ image_prompt: `img ${i}`, video_prompt: `vid ${i}`, dialogue: 'xin chào' }));
  const { talking } = review.buildScenes('x');
  assert.strictEqual(talking.length, 3);
  for (const s of talking) {
    assert.ok(s.imagePrompt.startsWith(`STYLE-ĐẦU img ${s.index}`));
    assert.ok(s.imagePrompt.endsWith('STYLE-CUỐI'));
    assert.ok(!s.videoPrompt.includes('STYLE'));
  }
});
