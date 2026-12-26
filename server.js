// SUPER TOOL — gộp tool-ai-sale (Video Sale) và tool-ai-review (Video Review) vào 1 ứng dụng.
// - Mỗi tính năng có runner riêng → chạy được cả 2 cùng lúc. Trong 1 tính năng: mỗi bước 1 sản phẩm, gối đầu.
// - ChatGPT + Google Flow qua Chrome Extension (chrome_extension/), video qua Muse AI bằng Playwright (muse/),
//   nhiều tài khoản Muse, theo dõi hạn mức tuần và tự dùng lại tài khoản khi hạn mức được đặt lại.
// - Lỗi khi tạo video (hết hạn mức, quốc gia không hỗ trợ, cookie hết hạn...) → dừng tính năng đó + thông báo.
const express = require('express');
const http = require('http');
const path = require('path');
const fs = require('fs');
const multer = require('multer');
const { WebSocketServer } = require('ws');

const Logger = require('./core/logger');
const ExtensionBridge = require('./core/extensionBridge');
const { systemNotify, revealPath, openBrowser } = require('./core/notify');
const { MuseAccountPool } = require('./muse/accountPool');
const { normalizePrompts, listPrompts, ROTATE } = require('./core/imagePromptLibrary');
const RM = require('./features/review/reviewerModels');
const museLib = require('./muse/muse');
const { SaleFeature, RERUN_OPTIONS: SALE_RERUN, readClipSources } = require('./features/sale/saleFeature');
const { ReviewFeature, RERUN_OPTIONS: REVIEW_RERUN } = require('./features/review/reviewFeature');
const SaleStitcher = require('./features/sale/videoStitcher');
const ReviewStitcher = require('./features/review/videoStitcher');

const ROOT = __dirname;
const SETTINGS_FILE = path.join(ROOT, 'config', 'settings.json');
const EXAMPLE_FILE = path.join(ROOT, 'config', 'settings.example.json');

// ---------------------------------------------------------------------------------------------------------------------
// Cài đặt
// ---------------------------------------------------------------------------------------------------------------------
function readJson(file) { try { return JSON.parse(fs.readFileSync(file, 'utf8')); } catch (e) { return null; } }
function mergeDeep(base, extra) {
  const out = { ...base };
  for (const [k, v] of Object.entries(extra || {})) {
    out[k] = v && typeof v === 'object' && !Array.isArray(v) && base[k] && typeof base[k] === 'object' && !Array.isArray(base[k]) ? mergeDeep(base[k], v) : v;
  }
  return out;
}
let settings = mergeDeep(readJson(EXAMPLE_FILE) || {}, readJson(SETTINGS_FILE) || {});
if (!fs.existsSync(SETTINGS_FILE)) fs.writeFileSync(SETTINGS_FILE, JSON.stringify(settings, null, 2));
// Cài đặt cũ "Dùng 1 người review cho mọi sản phẩm" → 1 model nhân vật trong thư viện, làm model mặc định (1 lần)
const reviewerMigration = RM.migrateLegacyReviewer(settings.review, ROOT);
if (reviewerMigration) {
  settings = mergeDeep(settings, { review: reviewerMigration });
  fs.writeFileSync(SETTINGS_FILE, JSON.stringify(settings, null, 2));
}
function saveSettings(patch) {
  settings = mergeDeep(settings, patch);
  fs.writeFileSync(SETTINGS_FILE, JSON.stringify(settings, null, 2));
  broadcast('settings', settings);
}
const getSettings = () => settings;
const PORT = Number(process.env.PORT) || Number(settings.port) || 3300;

// ---------------------------------------------------------------------------------------------------------------------
// Dịch vụ
// ---------------------------------------------------------------------------------------------------------------------
const dashboards = new Set();
function broadcast(type, data) {
  const msg = JSON.stringify({ type, data });
  for (const ws of dashboards) { if (ws.readyState === 1) { try { ws.send(msg); } catch (e) {} } }
}

const logger = new Logger(path.join(ROOT, 'logs'), broadcast);
const sysLog = logger.scoped('system');
const bridge = new ExtensionBridge(sysLog);
const notify = (title, msg) => { if (settings.notify !== false) systemNotify(title, msg, 'Super Tool TikTok'); };

const pool = new MuseAccountPool({ dataDir: path.join(ROOT, 'data'), logger: logger.scoped('muse'), getSettings });

const features = {
  sale: new SaleFeature({
    root: ROOT, logger: logger.scoped('sale'), bridge, pool,
    stitcher: new SaleStitcher(m => logger.write('sale', m)),
    getConfig: () => settings.sale || {}, getSettings, notify
  }),
  review: new ReviewFeature({
    root: ROOT, logger: logger.scoped('review'), bridge, pool,
    stitcher: new ReviewStitcher(m => logger.write('review', m)),
    getConfig: () => settings.review || {}, getSettings, notify
  })
};
const RERUN = { sale: SALE_RERUN, review: REVIEW_RERUN };

// Sản phẩm gửi giao diện (kèm bối cảnh đang dùng: chọn riêng / mặc định / xoay vòng)
const publicProduct = (p, f) => {
  const { contentText, ...rest } = p;
  if (f) {
    const ip = f.imagePromptFor(p);
    rest.imagePrompt = { choice: f.productImagePromptChoice(p), name: ip ? ip.name : '', source: ip ? ip.source : '' };
    if (f.publicReviewer) rest.reviewer = f.publicReviewer(p); // model nhân vật (Video Review)
  }
  return rest;
};
const publicProducts = f => f.queue.map(p => publicProduct(p, f));
// Trạng thái chạy + các bước + lựa chọn công cụ tạo video (giao diện vẽ ô chọn từ đây, không cứng trong app.js)
function featureStatus(name) {
  const f = features[name];
  return { ...f.status(), steps: f.steps(), video: f.videoState(), imagePrompts: f.imagePromptState() };
}
function broadcastFeatureStatus() {
  for (const name of Object.keys(features)) broadcast('status', { feature: name, ...featureStatus(name) });
}
function featureState(name) {
  const f = features[name];
  return {
    ...featureStatus(name),
    title: f.title,
    rerunOptions: RERUN[name],
    products: publicProducts(f),
    logs: logger.recent[name] || []
  };
}
function accountsState() { return { list: pool.list(), summary: pool.summary() }; }

for (const [name, f] of Object.entries(features)) {
  f.on('product', p => broadcast('product', { feature: name, product: publicProduct(p, f) }));
  f.on('queue', () => broadcast('queue', { feature: name, products: publicProducts(f) }));
  f.on('status', () => broadcast('status', { feature: name, ...featureStatus(name) }));
  f.on('finished', ({ stoppedByError, reason }) => {
    if (stoppedByError) broadcast('alert', { feature: name, title: `${f.title} đã DỪNG`, message: reason });
  });
}
let accountsTimer = null;
pool.on('changed', () => {
  if (accountsTimer) return;
  accountsTimer = setTimeout(() => { accountsTimer = null; broadcast('accounts', accountsState()); }, 300);
});
pool.on('alert', ({ title, message }) => {
  notify(title, message);
  broadcast('alert', { feature: 'muse', title, message });
});
bridge.on('connection', connected => broadcast('extension', { connected, version: bridge.version }));
bridge.on('wake', () => broadcast('wake', {}));

// ---------------------------------------------------------------------------------------------------------------------
// HTTP
// ---------------------------------------------------------------------------------------------------------------------
const app = express();
app.use(express.json({ limit: '20mb' }));
app.use(express.static(path.join(ROOT, 'public')));
const upload = multer({ storage: multer.memoryStorage(), limits: { fileSize: 300 * 1024 * 1024 } });

// File kết quả: /files/sale/... và /files/review/... (thư mục output lấy theo cài đặt hiện tại)
app.use('/files/:feature', (req, res, next) => {
  const f = features[req.params.feature];
  if (!f) return next();
  express.static(f.outBase())(req, res, () => res.status(404).end());
});

const wrap = fn => async (req, res) => {
  try {
    const out = await fn(req, res);
    if (!res.headersSent) res.json(out === undefined ? { ok: true } : out);
  } catch (e) {
    if (!res.headersSent) res.status(400).json({ error: e.message });
  }
};
const featureOf = req => {
  const f = features[req.params.feature];
  if (!f) throw new Error('Tính năng không tồn tại');
  return f;
};

// Trình duyệt Playwright mà Muse dùng (để thêm vào Split tunneling của VPN)
function museBrowserPath() {
  try { return require('playwright').chromium.executablePath(); } catch (e) { return ''; }
}

app.get('/api/state', wrap(() => ({
  port: PORT,
  settings,
  extension: { connected: bridge.isConnected(), version: bridge.version },
  features: { sale: featureState('sale'), review: featureState('review') },
  accounts: accountsState(),
  museBrowser: museBrowserPath(),
  defaults: { builtinImagePrompt: features.sale.defaultImagePrompt() },
  systemLogs: logger.recent.system || [],
  museLogs: logger.recent.muse || []
})));

app.get('/api/settings', wrap(() => settings));
app.post('/api/settings', wrap(req => {
  const patch = req.body || {};
  if (patch.port !== undefined && Number(patch.port) !== PORT) sysLog.warn('Đổi cổng cần khởi động lại server.');
  if (patch.muse_proxy !== undefined) require('./muse/proxy').parseProxy(patch.muse_proxy); // sai định dạng → báo lỗi, không lưu
  if (patch.image_prompts !== undefined) patch.image_prompts = normalizePrompts(patch.image_prompts);
  for (const name of Object.keys(features)) {
    const d = patch[name] && patch[name].default_image_prompt;
    if (d && d !== ROTATE && !(patch.image_prompts || listPrompts(settings)).some(c => c.id === d)) throw new Error('Prompt ảnh mặc định không tồn tại');
  }
  if (patch.review) {
    delete patch.review.reviewer_models; // thư viện model nhân vật chỉ sửa qua /api/review/reviewer-models
    const d = patch.review.default_reviewer_model;
    if (d && d !== RM.ROTATE && !RM.listModels(settings.review).some(m => m.id === d)) throw new Error('Model nhân vật mặc định không tồn tại');
  }
  if (patch.muse_network !== undefined && !['proxy', 'vpn'].includes(patch.muse_network)) throw new Error('Mạng cho Muse chỉ là "proxy" hoặc "vpn"');
  if (patch.muse_countries !== undefined) {
    const bad = String(patch.muse_countries).split(/[\s,;]+/).filter(s => s && !/^[a-z]{2}$/i.test(s));
    if (bad.length) throw new Error(`Quốc gia cho phép phải là mã 2 chữ cái (vd US, JP): sai "${bad.join(', ')}"`);
    patch.muse_countries = String(patch.muse_countries).toUpperCase();
  }
  // Lựa chọn công cụ tạo video sửa qua đây cũng phải hợp lệ (và không đổi khi đang chạy)
  for (const [name, f] of Object.entries(features)) {
    const want = patch[name] && patch[name].video_provider;
    if (want) f.videoChoicePatch({ id: want });
  }
  saveSettings(patch);
  broadcastFeatureStatus();
  if (patch.muse_proxy !== undefined || patch.muse_network !== undefined) pool.emit('changed'); // thẻ tài khoản hiện lại mạng đang dùng
  for (const f of Object.values(features)) f.emit('queue'); // bối cảnh hiện trên thẻ sản phẩm có thể đã đổi
  return settings;
}));

// Chọn prompt ảnh nhân vật cho 1 hoặc nhiều sản phẩm: { productIds: [...], choice: '' (theo mặc định) | 'builtin' | id }
// Video Sale dùng prompt ở bước ảnh; Video Review đưa prompt cho ChatGPT ở bước kịch bản.
const PROMPT_STEP = { sale: 'IMAGE', review: 'SCRIPT' };
app.post('/api/:feature/image-prompt', wrap(req => {
  const name = req.params.feature;
  const f = featureOf(req);
  const body = req.body || {};
  const { products, patch } = f.productImagePromptPatch(body.productIds || body.productId, body.choice);
  saveSettings({ [name]: patch });
  if (products.length > 1) f.emit('queue'); else f.emit('product', products[0]);
  const step = PROMPT_STEP[name];
  const opt = (RERUN[name] || []).find(o => o.value === step);
  return {
    count: products.length,
    // Sản phẩm đã qua bước dùng prompt: cần "Chạy lại từ…" bước đó để áp dụng prompt mới
    done: products.filter(p => f.isStepDone(p, step)).map(p => p.name),
    rerunLabel: opt ? opt.label : step
  };
}));

// Chọn công cụ tạo video (và model) của 1 tính năng: { id, model }
app.post('/api/:feature/video', wrap(req => {
  const name = req.params.feature;
  const f = featureOf(req);
  saveSettings({ [name]: f.videoChoicePatch(req.body || {}) });
  broadcastFeatureStatus();
  return { settings, video: f.videoState(), steps: f.steps() };
}));

app.post('/api/:feature/scan', wrap(req => {
  const f = featureOf(req);
  const out = f.scan();
  return { ...out, products: publicProducts(f) };
}));
app.post('/api/:feature/start', wrap(req => { featureOf(req).startBatch(); }));
app.post('/api/:feature/pause', wrap(req => { featureOf(req).pause(); }));
app.post('/api/:feature/resume', wrap(req => { featureOf(req).resume(); }));
app.post('/api/:feature/stop', wrap(req => { featureOf(req).stop(); }));
app.post('/api/:feature/rerun', wrap(req => { featureOf(req).rerunProduct(req.body.productId, req.body.step); }));
app.post('/api/:feature/rerun-failed', wrap(req => { featureOf(req).rerunFailed(); }));
app.get('/api/:feature/details/:id', wrap(req => featureOf(req).details(req.params.id)));
app.post('/api/:feature/open-folder', wrap(req => {
  const f = featureOf(req);
  const which = (req.body && req.body.which) || 'output';
  let target = f.outBase();
  if (which === 'product' && req.body.productId) {
    const p = f.queue.find(x => x.id === req.body.productId);
    if (p) target = f.productDir(p);
  } else if (which !== 'output') {
    const cfg = f.config;
    const key = { content: 'content_dir', product: 'product_dir', input: 'input_dir' }[which];
    if (key && cfg[key]) target = f.resolve(cfg[key]);
  }
  fs.mkdirSync(target, { recursive: true });
  revealPath(target);
}));

// Ảnh base của Flow (Video Sale) gửi thẳng qua HTTP từ extension
app.post('/api/sale/upload-image', upload.single('image'), wrap(req => {
  const { slug, kind } = req.body || {};
  if (!req.file || !slug) throw new Error('Thiếu file ảnh hoặc slug.');
  const safeSlug = path.basename(String(slug));
  const safeKind = String(kind || 'base_image').replace(/[^a-z0-9_]/gi, '');
  const dir = path.join(features.sale.outBase(), safeSlug, 'assets');
  fs.mkdirSync(dir, { recursive: true });
  const dest = path.join(dir, `${safeKind}.png`);
  fs.writeFileSync(dest, req.file.buffer);
  logger.write('sale', `✓ Đã nhận ${safeKind}.png cho "${safeSlug}"`);
  return { success: true };
}));

// Clip video Google Flow (Video Sale, công cụ tạo video = Google Flow) gửi thẳng qua HTTP từ extension.
// raw_clips/clips_source.json nhớ video Flow của từng clip: 1 video không bao giờ được lưu cho 2 cảnh.
app.post('/api/sale/upload-clip', upload.single('clip'), (req, res) => {
  const { slug, index, videoKey } = req.body || {};
  if (!req.file || !slug || !/^[123]$/.test(String(index))) return res.status(400).json({ error: 'Thiếu file clip, slug hoặc số cảnh (1-3).' });
  const safeSlug = path.basename(String(slug));
  const rawClips = path.join(features.sale.outBase(), safeSlug, 'raw_clips');
  fs.mkdirSync(rawClips, { recursive: true });
  const sources = readClipSources(rawClips);
  if (videoKey) {
    const owner = Object.keys(sources).find(i => i !== String(index) && sources[i] === videoKey && fs.existsSync(path.join(rawClips, `clip_0${i}.mp4`)));
    if (owner) {
      logger.write('sale', `⚠️ Từ chối lưu clip_0${index}.mp4 cho "${safeSlug}": video này đã là clip_0${owner}.mp4.`);
      return res.status(409).json({ error: `Video này đã được lưu cho cảnh ${owner}, không dùng lại cho cảnh ${index}.` });
    }
    if (Array.isArray(sources._rejected) && sources._rejected.includes(videoKey)) {
      return res.status(409).json({ error: 'Video này đã bị loại khi tạo lại clip, cần tạo video mới.' });
    }
  }
  fs.writeFileSync(path.join(rawClips, `clip_0${index}.mp4`), req.file.buffer);
  if (videoKey) {
    sources[String(index)] = videoKey;
    fs.writeFileSync(path.join(rawClips, 'clips_source.json'), JSON.stringify(sources, null, 2), 'utf8');
  }
  logger.write('sale', `💾 Đã lưu clip_0${index}.mp4 cho "${safeSlug}" (${(req.file.size / 1048576).toFixed(2)} MB)`);
  res.json({ success: true });
});

// ---- Model nhân vật (Video Review): thư viện ảnh người mẫu tải lên trong Cài đặt, mỗi sản phẩm chọn 1 ----
// Tên file tiếng Việt: multer mặc định đọc tên file theo latin1 → đọc theo utf8
const imageUpload = multer({ storage: multer.memoryStorage(), limits: { fileSize: 20 * 1024 * 1024, files: 30 }, defParamCharset: 'utf8' });
const acceptImages = mw => (req, res, next) => mw(req, res, err => {
  if (!err) return next();
  res.status(400).json({ error: err.code === 'LIMIT_FILE_SIZE' ? 'Ảnh quá lớn (tối đa 20 MB mỗi ảnh)' : err.code === 'LIMIT_FILE_COUNT' ? 'Tối đa 30 ảnh mỗi lần' : err.message });
});
const reviewerModelList = () => RM.listModels(settings.review);
const reviewerModelOf = id => {
  const m = reviewerModelList().find(x => x.id === id);
  if (!m) throw new Error('Không tìm thấy model nhân vật');
  return m;
};
function checkReviewerImage(file) {
  if (!RM.imageExt(file.originalname, file.mimetype)) throw new Error(`"${file.originalname}" không phải ảnh PNG, JPG hoặc WEBP`);
}
function writeReviewerImage(file, id) {
  const rel = `${RM.UPLOAD_DIR}/${id}_${Date.now().toString(36)}${RM.imageExt(file.originalname, file.mimetype)}`;
  fs.mkdirSync(path.join(ROOT, RM.UPLOAD_DIR), { recursive: true });
  fs.writeFileSync(path.join(ROOT, rel), file.buffer);
  return rel;
}
// Chỉ xoá ảnh tool đã lưu trong uploads/reviewers (ảnh cũ chuyển từ cài đặt trước để nguyên)
function removeReviewerImage(rel) {
  const file = path.resolve(ROOT, rel || '');
  if (path.dirname(file) === path.resolve(ROOT, RM.UPLOAD_DIR)) fs.rm(file, { force: true }, () => {});
}
function reviewerModelsChanged() {
  features.review.emit('queue'); // thẻ sản phẩm vẽ lại ô chọn model
  return { settings, models: reviewerModelList() };
}
app.get('/api/review/reviewer-models/:id/image', (req, res) => {
  const m = reviewerModelList().find(x => x.id === req.params.id);
  const file = m && path.resolve(ROOT, m.path);
  if (!file || !fs.existsSync(file)) return res.status(404).end();
  res.sendFile(file);
});
// Tải lên 1 hoặc nhiều ảnh: mỗi ảnh thành 1 model, tên lấy theo tên file (đổi được sau)
app.post('/api/review/reviewer-models', acceptImages(imageUpload.array('images', 30)), wrap(req => {
  const files = req.files || [];
  if (!files.length) throw new Error('Chưa chọn ảnh.');
  files.forEach(checkReviewerImage);
  const list = reviewerModelList();
  const added = [];
  for (const file of files) {
    const id = RM.newModelId([...list, ...added].map(m => m.id));
    added.push({ id, name: RM.nameFromFile(file.originalname), path: writeReviewerImage(file, id) });
  }
  saveSettings({ review: { reviewer_models: [...list, ...added] } });
  logger.write('review', `🧑 Đã thêm ${added.length} model nhân vật: ${added.map(m => m.name).join(', ')}`);
  return { ...reviewerModelsChanged(), added: added.map(m => m.id) };
}));
// Đổi ảnh của 1 model (giữ tên và các sản phẩm đang chọn nó)
app.post('/api/review/reviewer-models/:id/image', acceptImages(imageUpload.single('image')), wrap(req => {
  const m = reviewerModelOf(req.params.id);
  if (!req.file) throw new Error('Chưa chọn ảnh.');
  checkReviewerImage(req.file);
  const rel = writeReviewerImage(req.file, m.id);
  saveSettings({ review: { reviewer_models: reviewerModelList().map(x => (x.id === m.id ? { ...x, path: rel } : x)) } });
  removeReviewerImage(m.path);
  return reviewerModelsChanged();
}));
// Đổi tên: { name }
app.post('/api/review/reviewer-models/:id', wrap(req => {
  const m = reviewerModelOf(req.params.id);
  const name = String((req.body || {}).name || '').trim().slice(0, 60);
  if (!name) throw new Error('Tên model nhân vật không được để trống');
  saveSettings({ review: { reviewer_models: reviewerModelList().map(x => (x.id === m.id ? { ...x, name } : x)) } });
  return reviewerModelsChanged();
}));
// Xoá: sản phẩm đang chọn model này về "theo mặc định"; model mặc định bị xoá → ảnh trong thư mục sản phẩm
app.delete('/api/review/reviewer-models/:id', wrap(req => {
  const m = reviewerModelOf(req.params.id);
  const cfg = settings.review || {};
  const users = Object.keys(cfg.product_reviewer_models || {}).filter(slug => cfg.product_reviewer_models[slug] === m.id);
  saveSettings({ review: {
    reviewer_models: reviewerModelList().filter(x => x.id !== m.id),
    ...(cfg.default_reviewer_model === m.id ? { default_reviewer_model: '' } : {}),
    product_reviewer_models: Object.fromEntries(users.map(slug => [slug, '']))
  } });
  removeReviewerImage(m.path);
  logger.write('review', `🗑 Đã xoá model nhân vật "${m.name}"`);
  return reviewerModelsChanged();
}));
// Chọn model nhân vật cho 1 hoặc nhiều sản phẩm: { productIds: [...], choice: '' (theo mặc định) | 'folder' | id }
app.post('/api/review/reviewer-model', wrap(req => {
  const f = features.review;
  const body = req.body || {};
  const { products, patch } = f.productReviewerPatch(body.productIds || body.productId, body.choice);
  saveSettings({ review: patch });
  if (products.length > 1) f.emit('queue'); else f.emit('product', products[0]);
  const opt = REVIEW_RERUN.find(o => o.value === 'SCRIPT');
  return {
    count: products.length,
    // Ảnh người mẫu gửi cho ChatGPT (B1) và Flow (B2): sản phẩm đã có kịch bản cần "Chạy lại từ B1" để áp dụng
    done: products.filter(p => f.isStepDone(p, 'SCRIPT')).map(p => p.name),
    rerunLabel: opt ? opt.label : 'SCRIPT'
  };
}));

// ---- MTP Video API: kiểm tra key + số dư (key chưa lưu gửi kèm để thử trước khi lưu) ----
app.post('/api/mtp/check', wrap(async req => {
  const body = req.body || {};
  const over = { api_key: body.api_key || undefined, base_url: body.base_url || undefined };
  return { account: await features.sale.mtpClient().account(over) };
}));

// ---- Tài khoản Muse ----
const accountOf = req => {
  const acc = pool.get(req.params.id);
  if (!acc) throw new Error('Không tìm thấy tài khoản');
  return acc;
};
app.get('/api/accounts', wrap(() => accountsState()));
app.post('/api/accounts', wrap(req => {
  const acc = pool.add(req.body || {});
  return pool.publicAccount(acc);
}));
app.post('/api/accounts/login', wrap(async req => pool.publicAccount(await pool.login(req.body || {}))));
app.post('/api/accounts/check-all', wrap(() => { pool.checkAll().catch(() => {}); }));
app.post('/api/accounts/import', wrap(req => {
  const file = (req.body && req.body.file) || path.join(ROOT, '..', 'multi-muse-ai', 'data', 'accounts.json');
  if (!fs.existsSync(file)) throw new Error(`Không thấy file ${file}`);
  return { added: pool.importFrom(file) };
}));
app.patch('/api/accounts/:id', wrap(async req => pool.publicAccount(await pool.update(req.params.id, req.body || {}))));
app.delete('/api/accounts/:id', wrap(async req => { await pool.remove(req.params.id); }));
app.post('/api/accounts/:id/check', wrap(async req => {
  const acc = accountOf(req);
  await pool.check(acc);
  return pool.publicAccount(acc);
}));
app.post('/api/accounts/:id/unblock', wrap(req => pool.publicAccount(pool.unblock(req.params.id))));
app.post('/api/accounts/:id/browser', wrap(req => { pool.openBrowser(req.params.id); }));

// ---------------------------------------------------------------------------------------------------------------------
// WebSocket: /extension (Chrome Extension), /ws (giao diện)
// ---------------------------------------------------------------------------------------------------------------------
const server = http.createServer(app);
const wssExt = new WebSocketServer({ noServer: true, maxPayload: 200 * 1024 * 1024 });
const wssUi = new WebSocketServer({ noServer: true });
server.on('upgrade', (req, socket, head) => {
  const url = (req.url || '').split('?')[0];
  if (url === '/extension') wssExt.handleUpgrade(req, socket, head, ws => wssExt.emit('connection', ws, req));
  else if (url === '/ws') wssUi.handleUpgrade(req, socket, head, ws => wssUi.emit('connection', ws, req));
  else socket.destroy();
});

wssUi.on('connection', ws => {
  dashboards.add(ws);
  ws.on('close', () => dashboards.delete(ws));
  ws.on('error', () => {});
});

function saveDebugScreenshot(msg) {
  if (!msg.base64) return;
  const feature = msg.feature || bridge.featureOf(msg.jobId) || 'system';
  const base = features[feature] ? features[feature].outBase() : path.join(ROOT, 'output');
  const dir = path.join(base, '_debug');
  fs.mkdirSync(dir, { recursive: true });
  const name = `${new Date().toISOString().replace(/[:.]/g, '-')}_${String(msg.jobId || 'job').replace(/[^\w-]/g, '')}_${String(msg.name || 'shot').replace(/[^\w-]/g, '')}.png`;
  fs.writeFile(path.join(dir, name), Buffer.from(msg.base64, 'base64'), () => {});
  logger.write(feature in features ? feature : 'system', `📸 Ảnh chụp màn hình lỗi: ${path.join(path.relative(ROOT, dir), name)}`);
}

// Chỉ nhận extension đúng phiên bản trong thư mục chrome_extension: 1 bản cũ (cài ở profile / thư mục khác) cũng kết
// nối vào đây sẽ nhận lệnh, chạy trùng job (tốn lượt Flow) và báo lỗi thay cho bản đúng.
const EXPECTED_EXT_VERSION = (() => {
  try { return JSON.parse(fs.readFileSync(path.join(ROOT, 'chrome_extension', 'manifest.json'), 'utf8')).version; } catch (e) { return null; }
})();
const extOk = version => !EXPECTED_EXT_VERSION || version === EXPECTED_EXT_VERSION;

wssExt.on('connection', ws => {
  ws.accepted = false;
  ws.isAlive = true;
  ws.on('pong', () => { ws.isAlive = true; });
  ws.on('message', raw => {
    let msg;
    try { msg = JSON.parse(raw.toString()); } catch (e) { return; }
    ws.isAlive = true;
    if (msg.type === 'EXTENSION_REGISTER') {
      if (!extOk(msg.version)) {
        if (!ws.warned) {
          ws.warned = true;
          sysLog.warn(`⚠️ Có 1 Chrome Extension KHÁC PHIÊN BẢN (v${msg.version || '?'}, cần v${EXPECTED_EXT_VERSION}) đang kết nối: đã bỏ qua, không gửi việc cho nó. ` +
            'Mở chrome://extensions ở mọi profile Chrome, gỡ bản cũ của "Super Tool TikTok Bridge" (hoặc bấm Tải lại bản trong thư mục super-tool-tiktok/chrome_extension).');
        }
        return;
      }
      const others = [...wssExt.clients].filter(c => c !== ws && c.accepted && c.readyState === 1).length;
      ws.accepted = true;
      bridge.setSocket(ws, msg.version);
      sysLog.success(`Chrome Extension v${msg.version} đã kết nối.`);
      if (others) sysLog.warn(`⚠️ Đang có ${others + 1} Chrome Extension cùng kết nối (nhiều profile Chrome?). Chỉ nên bật extension ở 1 profile, nếu không 1 job có thể bị chạy 2 lần.`);
      return;
    }
    if (msg.type === 'HEARTBEAT') { try { ws.send(JSON.stringify({ type: 'HEARTBEAT_ACK' })); } catch (e) {} return; }
    if (msg.type === 'PONG') return;
    // Extension chưa đăng ký / sai phiên bản: bỏ qua mọi tin (log, kết quả job) của nó
    if (!ws.accepted) return;
    if (msg.type === 'LOG') {
      const feature = msg.feature || bridge.featureOf(msg.jobId);
      if (msg.message) logger.write(features[feature] ? feature : 'system', `[Chrome] ${msg.message}`);
      return;
    }
    if (msg.type === 'DEBUG_SCREENSHOT') { saveDebugScreenshot(msg); return; }
    bridge.handleMessage(msg, ws);
  });
  ws.on('close', () => {
    if (bridge.socket === ws) {
      const other = [...wssExt.clients].find(c => c !== ws && c.accepted && c.readyState === 1);
      bridge.setSocket(other || null);
      if (!other) sysLog.warn('Chrome Extension mất kết nối (đang chờ kết nối lại).');
    }
  });
  ws.on('error', () => {});
});

// Ping extension mỗi 20s: kết nối chết thì đóng để extension nối lại
setInterval(() => {
  for (const ws of wssExt.clients) {
    if (!ws.isAlive) { try { ws.terminate(); } catch (e) {} continue; }
    ws.isAlive = false;
    try { ws.ping(); } catch (e) {}
  }
}, 20000);

// ---------------------------------------------------------------------------------------------------------------------
server.on('error', err => {
  if (err.code === 'EADDRINUSE') {
    console.error(`[LỖI] Cổng ${PORT} đang được dùng (Super Tool TikTok đã chạy rồi?). Đổi "port" trong config/settings.json.`);
    process.exit(1);
  }
  throw err;
});
server.listen(PORT, () => {
  sysLog.success(`Super Tool TikTok đang chạy: http://localhost:${PORT}`);
  const s = pool.summary();
  sysLog.log(`Tài khoản Muse: ${s.total || 0} tài khoản, ${s.usable || 0} dùng được.`);
  if (process.argv.includes('--open')) openBrowser(`http://localhost:${PORT}`);
  // Nạp sẵn danh sách sản phẩm của 2 tính năng (trạng thái lấy từ đĩa)
  for (const f of Object.values(features)) { try { f.scan(); } catch (e) { f.warn(`Không quét được đầu vào: ${e.message}`); } }
});

let shuttingDown = false;
async function shutdown() {
  if (shuttingDown) return;
  shuttingDown = true;
  sysLog.log('Đang tắt Super Tool TikTok...');
  for (const f of Object.values(features)) { try { if (f.isRunning) f.stop(); } catch (e) {} }
  try { await pool.shutdown(); } catch (e) {}
  try { await museLib.shutdown(); } catch (e) {}
  process.exit(0);
}
process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);
process.on('unhandledRejection', err => sysLog.error(`Lỗi chưa xử lý: ${err && err.message ? err.message : err}`));
