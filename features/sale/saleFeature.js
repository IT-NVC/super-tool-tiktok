// Tính năng VIDEO SALE (từ tool-ai-sale).
// B1 Content (ChatGPT, ảnh giá) → B2 Ảnh nhân vật (Google Flow) → B3 Motion (ChatGPT, ảnh Flow + content)
// → B4 Video 3 cảnh (chọn được: Muse AI nhiều tài khoản qua Playwright, hoặc Google Flow qua extension) → B5 Ghép (FFmpeg).
// Mỗi bước lưu kết quả ra đĩa: chạy lại sẽ bỏ qua bước đã xong (resume theo đĩa).
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { StepFeature } = require('../../core/stepFeature');
const { scanAndMatchFiles, assignRoundRobinUrls } = require('./fileMatcher');
const { parseContentParts, validateMotionObjects } = require('./chatgptParser');
const { inspectProductDiskState } = require('./resumeLogic');
const { spellNumbersVi } = require('./viNumber');
const { SaleMuseScene, videoMessage } = require('./museScene');
const { runMuseScenes } = require('../../muse/museVideo');
const { flowVideoOption, flowVideoPayload } = require('../../core/flowVideoOptions');
const { mtpVideoOption, mtpRequest } = require('../../core/mtpVideoOptions');
const { runMtpScenes, apiPrompt, modelInfo } = require('../../mtp/mtpVideo');
const { mtpSalePrompt } = require('../../mtp/mtpPrompt');
const { MuseError } = require('../../muse/museErrors');

// Các bước và % tiến trình (cách hiển thị của tool-ai-sale)
const STEPS = [
  { key: 'CONTENT', label: 'Content', tool: 'ChatGPT', start: 10, done: 20 },
  { key: 'IMAGE', label: 'Ảnh nhân vật', tool: 'Google Flow', start: 30, done: 40 },
  { key: 'MOTION', label: 'Motion', tool: 'ChatGPT', start: 45, done: 55 },
  { key: 'VIDEO', label: 'Video 3 cảnh', tool: 'Muse AI', start: 60, done: 80 }, // tool đổi theo công cụ tạo video
  { key: 'STITCHING', label: 'Ghép video', tool: 'FFmpeg', start: 85, done: 100 }
];
const STEP_STAGE = { CONTENT: 'chatgpt', IMAGE: 'images', MOTION: 'chatgpt', VIDEO: 'video', STITCHING: 'stitch' };

// Các lựa chọn tạo 3 video của B4 (ảnh B2 luôn do Google Flow tạo). Lõi chọn công cụ: core/videoChoice.js.
// Thêm công cụ mới: đăng ký engine ở core/videoEngines.js rồi thêm 1 lựa chọn ở đây với hàm run().
const VIDEO_OPTIONS = [
  {
    id: 'museai', engine: 'muse', label: 'Muse AI (nhiều tài khoản)',
    hint: 'Clip 10 giây; cần tài khoản Muse (tab "Tài khoản Muse").',
    clipSeconds: cfg => Number(cfg.museai_clip_seconds) || 10,
    run(product, runId) { return this.step4MuseVideo(product, runId); }
  },
  flowVideoOption({
    label: 'Google Flow',
    hint: '3 cảnh trong cùng dự án Flow từ ảnh nhân vật.',
    modelKey: 'flow_video_model', listKey: 'available_video_models',
    run(product, runId) { return this.step4FlowVideo(product, runId); }
  }),
  mtpVideoOption({
    label: 'MTP Video API',
    run(product, runId) { return this.step4MtpVideo(product, runId); }
  })
];

const mimeOf = file => {
  const ext = path.extname(file).toLowerCase();
  return ext === '.png' ? 'image/png' : ext === '.webp' ? 'image/webp' : 'image/jpeg';
};

class SaleFeature extends StepFeature {
  constructor({ root, logger, bridge, pool, stitcher, getConfig, getSettings, notify }) {
    super('sale', logger);
    this.title = 'Video Sale';
    this.STEPS = STEPS;
    this.STEP_STAGE = STEP_STAGE;
    this.VIDEO_STEP = 'VIDEO';
    this.VIDEO_OPTIONS = VIDEO_OPTIONS;
    this.root = root;
    this.bridge = bridge;
    this.pool = pool;
    this.videoStitcher = stitcher;
    this.getConfig = getConfig;
    this.getSettings = getSettings;
    this.notify = notify || (() => {});
    this.unmatchedContent = [];
    this.unmatchedProduct = [];
  }

  get config() { return this.getConfig(); }
  resolve(p) { return path.resolve(this.root, p || ''); }
  outBase() { return this.resolve(this.config.output_dir || 'output/sale'); }
  productDir(product) { return path.join(this.outBase(), product.slug); }
  stateFile() { return path.join(this.outBase(), '_state.json'); }

  // ------------------------------------------------------------------------------------------------------------------
  // Trạng thái hiển thị
  // ------------------------------------------------------------------------------------------------------------------
  stepsFromDisk(disk) {
    const s = {};
    s.CONTENT = disk.hasContent ? 'done' : 'pending';
    s.IMAGE = disk.hasBaseImage ? 'done' : 'pending';
    s.MOTION = disk.hasMotion && disk.hasBaseImage ? 'done' : 'pending';
    s.VIDEO = disk.missingClipIndices.length === 0 ? 'done' : 'pending';
    s.STITCHING = disk.hasFinalVideo ? 'done' : 'pending';
    return s;
  }

  saveState() {
    try {
      fs.mkdirSync(this.outBase(), { recursive: true });
      const data = {
        updatedAt: new Date().toISOString(),
        queue: this.queue.map(p => ({ id: p.id, slug: p.slug, assignedChatUrl: p.assignedChatUrl, status: p.status, error: p.error, failedStep: p.failedStep }))
      };
      fs.writeFileSync(this.stateFile(), JSON.stringify(data, null, 2), 'utf8');
    } catch (e) {}
  }

  loadSavedState() {
    try { return JSON.parse(fs.readFileSync(this.stateFile(), 'utf8')); } catch (e) { return null; }
  }

  // ------------------------------------------------------------------------------------------------------------------
  // Quét đầu vào
  // ------------------------------------------------------------------------------------------------------------------
  scan() {
    if (this.isRunning) throw new Error('Video Sale đang chạy: dừng trước khi quét lại.');
    const cDir = this.resolve(this.config.content_dir || 'input/sale/content');
    const pDir = this.resolve(this.config.product_dir || 'input/sale/product');
    fs.mkdirSync(cDir, { recursive: true });
    fs.mkdirSync(pDir, { recursive: true });
    const match = scanAndMatchFiles(cDir, pDir);
    this.unmatchedContent = match.unmatchedContent;
    this.unmatchedProduct = match.unmatchedProduct;
    const saved = new Map(((this.loadSavedState() || {}).queue || []).map(x => [x.slug, x]));
    const products = match.matched.map(item => {
      const old = saved.get(item.slug);
      const disk = inspectProductDiskState(this.outBase(), item.slug);
      return {
        id: (old && old.id) || `sale_${crypto.randomUUID().slice(0, 8)}`,
        name: item.name,
        slug: item.slug,
        contentFileName: item.contentFileName,
        contentImagePath: item.contentImagePath,
        productFileName: item.productFileName,
        productImagePath: item.productImagePath,
        assignedChatUrl: '',
        status: disk.status,
        progress: disk.progress,
        steps: this.stepsFromDisk(disk),
        error: null,
        failedStep: null,
        outputDir: disk.productDir,
        finalVideoPath: disk.finalVideoFile,
        museAccount: null
      };
    });
    const urls = Array.isArray(this.config.chatgpt_content_urls) ? this.config.chatgpt_content_urls : [];
    this.queue = assignRoundRobinUrls(products, urls);
    this.saveState();
    this.emit('queue');
    return { products: this.queue, unmatchedContent: this.unmatchedContent, unmatchedProduct: this.unmatchedProduct };
  }

  // ------------------------------------------------------------------------------------------------------------------
  // Chạy
  // ------------------------------------------------------------------------------------------------------------------
  validateStart() {
    if (!this.bridge.isConnected()) throw new Error('Chrome Extension chưa kết nối! Cài và bật extension "Super Tool TikTok Bridge" trên Chrome trước.');
    const urls = this.config.chatgpt_content_urls || [];
    if (!urls.length) throw new Error('Chưa nhập ChatGPT Content URLs (ít nhất 1 URL).');
    for (const u of urls) if (!/^https:\/\/chatgpt\.com\//.test(u)) throw new Error(`ChatGPT Content URL không hợp lệ: "${u}"`);
    if (!/^https:\/\/chatgpt\.com\//.test(this.config.chatgpt_motion_url || '')) throw new Error('ChatGPT Motion URL không hợp lệ (phải là https://chatgpt.com/...).');
    this.checkVideoReady();
    if (!this.queue.length) this.scan();
    if (!this.queue.some(p => p.status !== 'COMPLETED')) throw new Error('Không có sản phẩm nào cần làm (tất cả đã hoàn thành hoặc chưa có ảnh đầu vào).');
  }

  startBatch() {
    this.validateStart();
    this.lockVideoChoice();
    this.log(`🚀 BẮT ĐẦU VIDEO SALE — video tạo bằng ${this.videoDescription()}; ${this.pipelineDescription()}.`);
    this.start(async runId => {
      await this.runPipeline((p, rid) => this.runProduct(p, rid), this.pipelineAhead());
      this.finishSummary(runId);
    });
  }

  async runProduct(product, runId) {
    product.error = null;
    product.failedStep = null;
    product.outputDir = this.productDir(product);
    fs.mkdirSync(product.outputDir, { recursive: true });
    try {
      await this.doStep(product, runId, 'CONTENT', () => this.step1Content(product, runId));
      await this.doStep(product, runId, 'IMAGE', () => this.step2FlowImage(product, runId));
      await this.doStep(product, runId, 'MOTION', () => this.step3Motion(product, runId));
      await this.doStep(product, runId, 'VIDEO', () => this.step4Video(product, runId), { retry: false });
      await this.doStep(product, runId, 'STITCHING', () => this.step5Stitch(product));
      this.markCompleted(product);
    } catch (err) {
      this.handleProductError(product, err, runId);
    }
  }

  onRetry(product, key) {
    if (key === 'IMAGE' || key === 'VIDEO') this.bridge.send('CLEAR_FLOW_CACHE', { jobId: null }, { feature: 'sale', attempts: 1 }).catch(() => {});
  }

  isStepDone(product, key) {
    const dir = this.productDir(product);
    const has = f => { try { return fs.statSync(f).size > 0; } catch (e) { return false; } };
    if (key === 'CONTENT') return has(path.join(dir, 'content.txt'));
    if (key === 'IMAGE') return has(path.join(dir, 'assets', 'base_image.png'));
    if (key === 'MOTION') return has(path.join(dir, 'motion.json'));
    if (key === 'VIDEO') return [1, 2, 3].every(i => has(path.join(dir, 'raw_clips', `clip_0${i}.mp4`)));
    if (key === 'STITCHING') return has(path.join(dir, `${product.slug}_FINAL.mp4`)) || this.config.merge_video === false;
    return false;
  }

  findDuplicateOwner(product, fileName, content) {
    const wanted = String(content || '').trim();
    if (!wanted) return null;
    for (const other of this.queue) {
      if (other.slug === product.slug) continue;
      try {
        const f = path.join(this.outBase(), other.slug, fileName);
        if (fs.existsSync(f) && fs.readFileSync(f, 'utf8').trim() === wanted) return other;
      } catch (e) {}
    }
    return null;
  }

  resolveImage(product, which) {
    const pathKey = which === 'content' ? 'contentImagePath' : 'productImagePath';
    const nameKey = which === 'content' ? 'contentFileName' : 'productFileName';
    const dir = this.resolve(which === 'content' ? (this.config.content_dir || 'input/sale/content') : (this.config.product_dir || 'input/sale/product'));
    if (!product[pathKey] || !fs.existsSync(product[pathKey])) {
      const p = product[nameKey] && path.join(dir, product[nameKey]);
      if (p && fs.existsSync(p)) product[pathKey] = p;
    }
    return product[pathKey] && fs.existsSync(product[pathKey]) ? product[pathKey] : null;
  }

  // ------------------------------------------------------------------------------------------------------------------
  // B1: Content (ChatGPT)
  // ------------------------------------------------------------------------------------------------------------------
  contentLengthLimit() {
    const seconds = this.videoClipSeconds();
    const configured = this.config.content_max_syllables;
    const maxSyllables = configured !== undefined && configured !== null && configured !== '' ? Number(configured) || 0 : Math.floor((seconds - 0.5) * 6);
    return { maxSyllables, seconds };
  }

  contentLengthInstruction() {
    const { maxSyllables, seconds } = this.contentLengthLimit();
    if (!maxSyllables) return '';
    return `GIỚI HẠN ĐỘ DÀI (bắt buộc): mỗi đoạn Json1, Json2, Json3 là lời thoại của 1 video chỉ dài ${seconds} giây, ` +
      `nên mỗi đoạn TỐI ĐA ${maxSyllables} âm tiết (tức khoảng ${maxSyllables} chữ tiếng Việt; con số đọc thành chữ cũng tính, ví dụ "150 ka" là 4 âm tiết). ` +
      'Viết ngắn gọn, giữ ý chính: câu mở đầu gây chú ý, tên sản phẩm ngắn gọn, mốc giá, lời kêu gọi bấm giỏ hàng. ' +
      'Bỏ phần mô tả dài dòng và các câu lặp lại. Vẫn giữ đúng định dạng Json1:, Json2:, Json3:.';
  }

  async step1Content(product, runId) {
    const dir = this.productDir(product);
    const img = this.resolveImage(product, 'content');
    if (!img) throw new Error(`Không tìm thấy ảnh giá "${product.contentFileName}"`);
    const jobId = `sale_content_${product.id}_${Date.now()}`;
    this.log(`[B1] "${product.name}": mở chat content và gửi ảnh giá...`, dir);
    const result = await this.extJob('RUN_CHATGPT_CONTENT', {
      jobId, productId: product.id, productName: product.name, chatUrl: product.assignedChatUrl,
      promptText: [this.config.content_prompt || 'Viết cho tôi sản phẩm này, lưu ý là không phải tạo hình ảnh.', this.contentLengthInstruction()].filter(Boolean).join('\n\n'),
      image: { name: product.contentFileName, base64: fs.readFileSync(img).toString('base64'), mimeType: mimeOf(img) }
    }, 'CONTENT_COMPLETED', 'CONTENT_FAILED', this.config.timeouts?.chatgpt_ms || 600000, runId);
    const { rawText, formatted } = result.data || {};
    if (!formatted) throw new Error('ChatGPT không trả về định dạng Json1, Json2, Json3 hợp lệ.');
    const dup = this.findDuplicateOwner(product, 'content.txt', formatted);
    if (dup) throw new Error(`Content trùng hệt sản phẩm "${dup.name}" (nghi đọc nhầm phản hồi cũ trong chat), không lưu.`);
    fs.writeFileSync(path.join(dir, 'content.txt'), formatted, 'utf8');
    if (rawText) fs.writeFileSync(path.join(dir, 'content_raw.txt'), rawText, 'utf8');
    const { maxSyllables, seconds } = this.contentLengthLimit();
    const parts = parseContentParts(formatted);
    if (parts.success && maxSyllables) {
      const sc = new SaleMuseScene(this.config);
      [1, 2, 3].forEach(n => {
        const count = sc.countSyllables(spellNumbersVi(parts.parts[`json${n}`] || ''));
        if (count > maxSyllables * 1.1) this.warn(`Json${n} của "${product.name}" dài ~${count} âm tiết (giới hạn ${maxSyllables} cho video ${seconds}s): có thể bị đọc dồn hoặc cắt lời.`, dir);
      });
    }
    this.success(`[B1] Đã viết content cho "${product.name}"`, dir);
  }

  // Prompt gốc của ảnh nhân vật (file config/image_prompt.txt)
  defaultImagePrompt() {
    const file = this.resolve(this.config.image_prompt_file || 'config/image_prompt.txt');
    return fs.existsSync(file) ? fs.readFileSync(file, 'utf8').trim() : 'Bối cảnh là một showroom bán lẻ lớn tại Việt Nam...';
  }

  // Prompt gửi Google Flow: prompt ảnh nhân vật chọn cho sản phẩm (Cài đặt → Prompt tạo ảnh nhân vật), chưa chọn thì
  // prompt gốc
  imagePromptText(product = null) {
    const chosen = this.imagePromptFor(product);
    return chosen ? chosen.prompt : this.defaultImagePrompt();
  }

  // ------------------------------------------------------------------------------------------------------------------
  // B2: Ảnh nhân vật (Google Flow)
  // ------------------------------------------------------------------------------------------------------------------
  async step2FlowImage(product, runId) {
    const dir = this.productDir(product);
    const assets = path.join(dir, 'assets');
    fs.mkdirSync(assets, { recursive: true });
    const baseImageFile = path.join(assets, 'base_image.png');
    const img = this.resolveImage(product, 'product');
    if (!img) throw new Error(`Không tìm thấy ảnh sản phẩm "${product.productFileName}"`);
    const promptText = this.imagePromptText(product);
    const chosen = this.imagePromptFor(product);
    this.log(`[B2] "${product.name}": prompt ảnh nhân vật "${chosen ? chosen.name : 'prompt gốc'}"`, dir);
    const jobId = `sale_flowimg_${product.id}_${Date.now()}`;
    this.log(`[B2] "${product.name}": mở Google Flow, tạo ảnh nhân vật cầm sản phẩm...`, dir);
    const result = await this.extJob('RUN_FLOW_IMAGE', {
      jobId, productId: product.id, productName: product.name, slug: product.slug,
      flowUrl: this.config.flow_url || 'https://labs.google/fx/tools/flow',
      imageModel: this.config.flow_image_model || '',
      aspectRatio: this.config.aspect_ratio || '9:16',
      promptText,
      referenceImage: { name: `sale_ref_${product.slug}.png`, base64: fs.readFileSync(img).toString('base64'), mimeType: mimeOf(img), path: path.resolve(img) }
    }, 'FLOW_IMAGE_COMPLETED', 'FLOW_IMAGE_FAILED', this.config.timeouts?.flow_job_ms || 1800000, runId);
    const { base64, url } = result.data || {};
    if (base64) fs.writeFileSync(baseImageFile, Buffer.from(base64, 'base64'));
    else if (url) fs.writeFileSync(baseImageFile, Buffer.from(await (await fetch(url)).arrayBuffer()));
    else if (!fs.existsSync(baseImageFile)) throw new Error('Google Flow không trả về ảnh base_image.png.');
    if ((this.config.aspect_ratio || '9:16') === '9:16' && this.videoStitcher.probeClip) {
      const { width, height } = await this.videoStitcher.probeClip(baseImageFile);
      if (width && height && width / height > 0.75) {
        try { fs.unlinkSync(baseImageFile); } catch (e) {}
        throw new Error(`Ảnh lấy về từ Flow là ${width}x${height}, không phải ảnh dọc 9:16 (có thể là ảnh tham chiếu). Đã bỏ, cần tạo lại.`);
      }
      if (width) this.log(`[B2] Ảnh Flow: ${width}x${height}`, dir);
    }
    this.success(`[B2] Đã tạo ảnh nhân vật cho "${product.name}"`, dir);
  }

  // ------------------------------------------------------------------------------------------------------------------
  // B3: Motion (ChatGPT, gửi ảnh Flow + 3 đoạn content)
  // ------------------------------------------------------------------------------------------------------------------
  async step3Motion(product, runId) {
    const dir = this.productDir(product);
    const contentFile = path.join(dir, 'content.txt');
    const baseImageFile = path.join(dir, 'assets', 'base_image.png');
    if (!fs.existsSync(contentFile)) throw new Error('Thiếu content.txt (bước 1).');
    if (!fs.existsSync(baseImageFile)) throw new Error('Thiếu base_image.png (bước 2).');
    const promptText = [this.config.motion_prompt_prefix || '', fs.readFileSync(contentFile, 'utf8'), this.config.motion_prompt_suffix || ''].filter(Boolean).join('\n\n');
    const jobId = `sale_motion_${product.id}_${Date.now()}`;
    this.log(`[B3] "${product.name}": mở chat motion, gửi ảnh Flow + 3 đoạn content...`, dir);
    const result = await this.extJob('RUN_CHATGPT_MOTION', {
      jobId, productId: product.id, productName: product.name, chatUrl: this.config.chatgpt_motion_url, promptText,
      image: { name: `base_image_${product.slug}.png`, base64: fs.readFileSync(baseImageFile).toString('base64'), mimeType: 'image/png' }
    }, 'MOTION_COMPLETED', 'MOTION_FAILED', this.config.timeouts?.chatgpt_ms || 600000, runId);
    const { rawText, motionObjects } = result.data || {};
    const v = validateMotionObjects(motionObjects);
    if (!v.success) throw new Error(`ChatGPT không trả đủ 3 object JSON chuyển động: ${v.error}`);
    const motionJson = JSON.stringify(v.scenes.map(s => s.raw), null, 2);
    const dup = this.findDuplicateOwner(product, 'motion.json', motionJson);
    if (dup) throw new Error(`Motion trùng hệt sản phẩm "${dup.name}" (nghi đọc nhầm phản hồi cũ), không lưu.`);
    fs.writeFileSync(path.join(dir, 'motion.json'), motionJson, 'utf8');
    if (rawText) fs.writeFileSync(path.join(dir, 'motion_raw.txt'), rawText, 'utf8');
    this.success(`[B3] Đã tạo 3 prompt chuyển động cho "${product.name}"`, dir);
  }

  // ------------------------------------------------------------------------------------------------------------------
  // B4: Video 3 cảnh bằng công cụ đã chọn (VIDEO_OPTIONS). Lỗi tạo video → dừng chương trình (tính năng này).
  // ------------------------------------------------------------------------------------------------------------------
  async step4Video(product, runId) {
    await this.runVideo(product, runId);
    this.checkClips(product);
    this.success(`[B4] Đủ 3 clip video cho "${product.name}"`, this.productDir(product));
  }

  // 3 clip phải đủ và không trùng nhau
  checkClips(product) {
    const rawClips = path.join(this.productDir(product), 'raw_clips');
    const tool = this.videoEngine().label;
    const hashes = new Map();
    for (let idx = 1; idx <= 3; idx++) {
      const clip = path.join(rawClips, `clip_0${idx}.mp4`);
      if (!fs.existsSync(clip) || !fs.statSync(clip).size) throw videoError(`Chưa có clip_0${idx}.mp4 sau khi chạy ${tool}.`);
      const st = fs.statSync(clip);
      const buf = Buffer.alloc(Math.min(st.size, 1048576));
      const fd = fs.openSync(clip, 'r');
      fs.readSync(fd, buf, 0, buf.length, 0);
      fs.closeSync(fd);
      const h = `${st.size}_${crypto.createHash('md5').update(buf).digest('hex')}`;
      if (hashes.has(h)) {
        try { fs.unlinkSync(clip); } catch (e) {}
        throw videoError(`clip_0${idx}.mp4 trùng nội dung với clip_0${hashes.get(h)}.mp4 (đã xoá clip trùng).`);
      }
      hashes.set(h, idx);
    }
  }

  // Google Flow: các cảnh trong cùng 1 dự án Flow, khung đầu là ảnh B2. Extension lưu từng clip về server
  // (POST /api/sale/upload-clip) ngay khi có, nên lỗi giữa chừng vẫn giữ các clip đã xong.
  async step4FlowVideo(product, runId) {
    const dir = this.productDir(product);
    const rawClips = path.join(dir, 'raw_clips');
    fs.mkdirSync(rawClips, { recursive: true });
    const baseImageFile = path.join(dir, 'assets', 'base_image.png');
    const motionFile = path.join(dir, 'motion.json');
    if (!fs.existsSync(baseImageFile)) throw new Error('Thiếu base_image.png để tạo video.');
    if (!fs.existsSync(motionFile)) throw new Error('Thiếu motion.json để tạo video.');
    const motion = JSON.parse(fs.readFileSync(motionFile, 'utf8'));
    const promptOf = p => (typeof p === 'string' ? p : JSON.stringify(p, null, 2));
    const hasClip = i => { try { return fs.statSync(path.join(rawClips, `clip_0${i}.mp4`)).size > 0; } catch (e) { return false; } };
    const missingScenes = () => [1, 2, 3].filter(i => !hasClip(i)).map(i => ({ index: i, promptText: promptOf(motion[i - 1]) }));
    const model = this.videoModel();
    // Flow hay báo "Không thành công" (vd "Không tạo được âm thanh") cho 1 lượt: extension đã xoá cache / localStorage /
    // sessionStorage / cookie (trừ đăng nhập) của Flow → mở dự án mới, tạo lại các cảnh còn thiếu. Flow hoàn lượt lỗi.
    const retries = Math.max(0, Number(this.config.flow_video_retries ?? 2));
    for (let attempt = 0; ; attempt++) {
      const scenes = missingScenes();
      if (!scenes.length) return;
      try {
        await this.runFlowVideoJob(product, runId, { dir, rawClips, baseImageFile, motion, promptOf, scenes, model, hasClip });
        if (!missingScenes().length) return;
        throw videoError(`Google Flow chưa trả đủ video (còn thiếu cảnh ${missingScenes().map(s => s.index).join(', ')}).`);
      } catch (e) {
        if (e.stopped || !this.isCurrent(runId)) throw e;
        const fatal = /vi phạm chính sách|policy|không nhận lệnh|chưa kết nối|chưa được đăng nhập|trùng nội dung/i.test(e.message);
        if (fatal || attempt >= retries) throw e;
        const left = missingScenes().map(s => s.index).join(', ');
        this.warn(`🧹 [B4] "${product.name}": ${e.message.replace(/^Google Flow lỗi khi tạo video: /, '')} → đã xoá cache, localStorage, sessionStorage, cookie của Flow; tạo lại cảnh ${left} trong dự án mới (lần ${attempt + 1}/${retries})...`, dir);
        this.bridge.send('CLEAR_FLOW_CACHE', { jobId: null }, { feature: 'sale', attempts: 1 }).catch(() => {});
        await new Promise(r => setTimeout(r, 5000));
      }
    }
  }

  async runFlowVideoJob(product, runId, { dir, rawClips, baseImageFile, motion, promptOf, scenes, model, hasClip }) {
    this.log(`[B4] "${product.name}": Google Flow (${model}) tạo ${scenes.length} video (cảnh ${scenes.map(s => s.index).join(', ')}) từ ảnh nhân vật, từng video một...`, dir);
    const jobId = `sale_flowvid_${product.id}_${Date.now()}`;
    let result;
    try {
      result = await this.extJob('RUN_FLOW_VIDEO', {
        jobId, productId: product.id, productName: product.name, slug: product.slug,
        flowUrl: this.config.flow_url || 'https://labs.google/fx/tools/flow',
        parallel: false, // Google Flow: tạo từng video một (render xong, lưu xong cảnh này mới gửi cảnh sau)
        videoModel: model,
        videoSettings: flowVideoPayload(this),
        aspectRatio: this.config.aspect_ratio || '9:16',
        baseImage: { name: 'base_image.png', base64: fs.readFileSync(baseImageFile).toString('base64'), mimeType: 'image/png', path: path.resolve(baseImageFile) },
        scenes,
        allScenes: motion.map((p, i) => ({ index: i + 1, promptText: promptOf(p) })),
        usedVideoKeys: usedVideoKeys(rawClips)
      }, 'FLOW_VIDEO_COMPLETED', 'FLOW_VIDEO_FAILED', this.config.timeouts?.flow_video_ms || 3600000, runId);
    } catch (e) {
      if (e.stopped) throw e;
      throw videoError(`Google Flow lỗi khi tạo video: ${e.message}`);
    }
    for (const v of (result.data && Array.isArray(result.data.videos) ? result.data.videos : [])) {
      if (v.base64 && !hasClip(v.index)) fs.writeFileSync(path.join(rawClips, `clip_0${v.index}.mp4`), Buffer.from(v.base64, 'base64'));
    }
  }

  async step4MuseVideo(product, runId) {
    const dir = this.productDir(product);
    const rawClips = path.join(dir, 'raw_clips');
    fs.mkdirSync(rawClips, { recursive: true });
    const baseImageFile = path.join(dir, 'assets', 'base_image.png');
    const motionFile = path.join(dir, 'motion.json');
    if (!fs.existsSync(baseImageFile)) throw new Error('Thiếu base_image.png để tạo video.');
    if (!fs.existsSync(motionFile)) throw new Error('Thiếu motion.json để tạo video.');
    const productImg = this.resolveImage(product, 'product');
    if (!productImg) throw new Error(`Không tìm thấy ảnh sản phẩm gốc "${product.productFileName}" để gửi kèm cho Muse.`);
    const motion = JSON.parse(fs.readFileSync(motionFile, 'utf8'));
    const builder = new SaleMuseScene(this.config);
    const ext = ['.png', '.webp'].includes(path.extname(productImg).toLowerCase()) ? path.extname(productImg).toLowerCase() : '.jpg';
    const scenes = [];
    for (let idx = 1; idx <= 3; idx++) {
      const target = path.join(rawClips, `clip_0${idx}.mp4`);
      if (fs.existsSync(target) && fs.statSync(target).size > 0) continue;
      const p = motion[idx - 1];
      const ms = builder.buildMuseScene(idx, typeof p === 'string' ? p : JSON.stringify(p, null, 2));
      if (!ms.dialogue) this.warn(`Cảnh ${idx}/3: không có lời thoại (loi_thoai) trong motion.json, gửi nguyên prompt cho Muse.`, dir);
      else if (ms.tooLong) this.warn(`Cảnh ${idx}/3: lời thoại ~${ms.syllables} âm tiết, video ${ms.targetSeconds}s có thể bị cắt lời.`, dir);
      scenes.push({
        index: idx,
        name: `Cảnh ${idx}/3`,
        message: videoMessage(ms, { totalScenes: 3, aspectRatio: this.config.aspect_ratio || '9:16', model: this.config.museai_model || '', productImage: true }).replace(/\s*[\r\n]+\s*/g, ' '),
        attachments: [{ src: baseImageFile, as: 'khung_hinh_dau.png' }, { src: productImg, as: `san_pham_goc${ext}` }],
        target,
        ignoreTexts: [ms.dialogue],
        maxSeconds: ms.maxSeconds
      });
    }
    if (!scenes.length) return;
    this.log(`[B4] "${product.name}": Muse AI tạo ${scenes.length} video (cảnh ${scenes.map(s => s.index).join(', ')})...`, dir);
    await runMuseScenes({
      pool: this.pool, runner: this, runId, label: product.name, scenes,
      sceneTimeoutMs: (Number(this.getSettings().muse_scene_timeout_min) || 20) * 60000,
      log: m => this.log(`[B4] ${m}`, dir),
      debugDir: path.join(this.outBase(), '_debug'),
      onAccount: acc => { product.museAccount = acc.name; this.emitProduct(product); },
      onWaiting: w => { product.museWaiting = w; this.emitProduct(product); },
      validate: async (file, scene) => {
        const d = await this.videoStitcher.getDuration(file);
        if (d > scene.maxSeconds) throw new MuseError('bad_video', `Muse trả về video dài ${Math.round(d)}s cho ${scene.name} (video ghép nhiều cảnh, không phải video cảnh)`);
      },
      onSaved: async (scene, file) => {
        product.progress = Math.min(78, (product.progress || 60) + 6);
        this.emitProduct(product);
        if (this.videoStitcher.firstFrameSimilarity) {
          const sim = await Promise.resolve(this.videoStitcher.firstFrameSimilarity(baseImageFile, file)).catch(() => 1);
          if (sim < 0.45) this.warn(`${scene.name} của "${product.name}": Muse không dùng ảnh Flow làm khung đầu (độ giống ${sim.toFixed(2)}), nên làm lại cảnh này.`, dir);
        }
      }
    });
  }

  // MTP Video API: 3 cảnh gửi cùng lúc, khung đầu là ảnh B2, ảnh sản phẩm gốc làm ảnh tham chiếu (model nhận ảnh tham
  // chiếu). Prompt gọn riêng cho MTP (mtp/mtpPrompt.js, không dùng tin nhắn Muse), độ dài cảnh theo cài đặt MTP.
  async step4MtpVideo(product, runId) {
    const dir = this.productDir(product);
    const rawClips = path.join(dir, 'raw_clips');
    fs.mkdirSync(rawClips, { recursive: true });
    const baseImageFile = path.join(dir, 'assets', 'base_image.png');
    const motionFile = path.join(dir, 'motion.json');
    if (!fs.existsSync(baseImageFile)) throw new Error('Thiếu base_image.png để tạo video.');
    if (!fs.existsSync(motionFile)) throw new Error('Thiếu motion.json để tạo video.');
    const request = mtpRequest(this, this.config.aspect_ratio || '9:16');
    const productImg = modelInfo(request.model).refs ? this.resolveImage(product, 'product') : null;
    const motion = JSON.parse(fs.readFileSync(motionFile, 'utf8'));
    const builder = new SaleMuseScene({ ...this.config, museai_clip_seconds: request.duration });
    const scenes = [];
    for (let idx = 1; idx <= 3; idx++) {
      const target = path.join(rawClips, `clip_0${idx}.mp4`);
      if (fs.existsSync(target) && fs.statSync(target).size > 0) continue;
      const p = motion[idx - 1];
      const ms = builder.buildMuseScene(idx, typeof p === 'string' ? p : JSON.stringify(p, null, 2));
      if (ms.tooLong) this.warn(`Cảnh ${idx}/3: lời thoại ~${ms.syllables} âm tiết, video ${ms.targetSeconds}s có thể bị cắt lời.`, dir);
      scenes.push({
        index: idx, name: `Cảnh ${idx}/3`, target, maxSeconds: ms.maxSeconds,
        // Prompt gọn riêng cho MTP (≤ 8.000 ký tự kể cả thẻ tệp MTP tự gắn); budget nhỏ dần nếu MTP vẫn báo quá dài
        prompt: budget => mtpSalePrompt({
          ...ms,
          promptText: apiPrompt(ms.promptText, { first: ['khung_hinh_dau'], refs: productImg ? ['san_pham_goc'] : [] })
        }, { seconds: request.duration, total: 3, ratio: request.aspect_ratio, withRef: !!productImg, budget }),
        firstFrame: baseImageFile,
        refs: productImg ? [productImg] : []
      });
    }
    if (!scenes.length) return;
    this.log(`[B4] "${product.name}": MTP Video API (${request.model}, ${request.duration}s) tạo ${scenes.length} video (cảnh ${scenes.map(s => s.index).join(', ')}) cùng lúc...`, dir);
    product.videoBoard = null;
    await runMtpScenes({
      client: this.mtpClient(), runner: this, runId, label: product.name, scenes, request,
      timeoutMs: (Number(this.getSettings().mtp_scene_timeout_min) || 20) * 60000,
      log: m => this.log(`[B4] ${m}`, dir),
      onBoard: b => { product.videoBoard = b; this.emitProduct(product); },
      validate: async (file, scene) => {
        const d = await this.videoStitcher.getDuration(file);
        if (d > scene.maxSeconds) throw new Error(`MTP trả về video dài ${Math.round(d)}s cho ${scene.name} (dài hơn cảnh ${request.duration}s)`);
      },
      onSaved: () => {
        product.progress = Math.min(78, (product.progress || 60) + 6);
        this.emitProduct(product);
      }
    });
  }

  // ------------------------------------------------------------------------------------------------------------------
  // B5: Ghép video
  // ------------------------------------------------------------------------------------------------------------------
  async step5Stitch(product) {
    const dir = this.productDir(product);
    const finalPath = path.join(dir, `${product.slug}_FINAL.mp4`);
    const clips = [1, 2, 3].map(i => path.join(dir, 'raw_clips', `clip_0${i}.mp4`));
    await this.videoStitcher.stitchVideos(clips, finalPath, !!this.config.normalize_output, this.outBase(), product.slug);
    product.finalVideoPath = finalPath;
    this.emit('final', product);
  }

  // ------------------------------------------------------------------------------------------------------------------
  // Chạy lại từ 1 bước
  // ------------------------------------------------------------------------------------------------------------------
  rerunProduct(productId, fromStep) {
    const product = this.queue.find(p => p.id === productId);
    if (!product) throw new Error('Không tìm thấy sản phẩm.');
    if (this.isRunning && /RUNNING$/.test(product.status)) throw new Error('Sản phẩm đang chạy một bước, chờ xong hoặc dừng trước.');
    const dir = this.productDir(product);
    const rm = (...p) => { try { fs.unlinkSync(path.join(dir, ...p)); } catch (e) {} };
    const rmClips = () => [1, 2, 3].forEach(i => rm('raw_clips', `clip_0${i}.mp4`));
    const rmFinal = () => rm(`${product.slug}_FINAL.mp4`);
    if (fromStep === 'CONTENT') { rm('content.txt'); rm('motion.json'); rm('assets', 'base_image.png'); rmClips(); rmFinal(); }
    else if (fromStep === 'IMAGE') { rm('assets', 'base_image.png'); rm('motion.json'); rmClips(); rmFinal(); }
    else if (fromStep === 'MOTION') { rm('motion.json'); rmClips(); rmFinal(); }
    else if (fromStep === 'VIDEO') { rmFinal(); }
    else if (/^VIDEO_[123]$/.test(fromStep)) { rejectClipSource(path.join(dir, 'raw_clips'), fromStep.slice(-1)); rm('raw_clips', `clip_0${fromStep.slice(-1)}.mp4`); rmFinal(); }
    else if (fromStep === 'VIDEO_ALL') { [1, 2, 3].forEach(i => rejectClipSource(path.join(dir, 'raw_clips'), i)); rmClips(); rmFinal(); }
    else if (fromStep === 'STITCHING') { rmFinal(); }
    else throw new Error(`Bước không hợp lệ: ${fromStep}`);
    const disk = inspectProductDiskState(this.outBase(), product.slug);
    Object.assign(product, { status: disk.status, progress: disk.progress, steps: this.stepsFromDisk(disk), error: null, failedStep: null, finalVideoPath: disk.finalVideoFile });
    this.log(`↻ "${product.name}": chạy lại từ bước ${fromStep}.`);
    this.emitProduct(product);
    this.saveState();
    if (!this.isRunning) this.startBatch();
  }

  rerunFailed() {
    const failed = this.queue.filter(p => p.status === 'FAILED' || p.status === 'STOPPED');
    for (const p of failed) {
      p.status = 'PENDING';
      p.error = null;
    }
    if (!failed.length) throw new Error('Không có sản phẩm lỗi.');
    if (!this.isRunning) this.startBatch();
  }

  details(productId) {
    const product = this.queue.find(p => p.id === productId);
    if (!product) throw new Error('Không tìm thấy sản phẩm.');
    const dir = this.productDir(product);
    const rel = f => `/files/sale/${encodeURIComponent(product.slug)}/${f.split('/').map(encodeURIComponent).join('/')}`;
    const read = f => { try { return fs.readFileSync(path.join(dir, f), 'utf8'); } catch (e) { return ''; } };
    const exists = f => fs.existsSync(path.join(dir, f));
    let motion = null;
    try { motion = JSON.parse(read('motion.json')); } catch (e) {}
    return {
      name: product.name,
      outputDir: dir,
      finalVideoUrl: exists(`${product.slug}_FINAL.mp4`) ? rel(`${product.slug}_FINAL.mp4`) : null,
      images: exists('assets/base_image.png') ? [{ label: 'Ảnh nhân vật (base_image)', url: rel('assets/base_image.png') }] : [],
      texts: [{ label: 'Content (Json1-3)', text: read('content.txt') }],
      json: motion ? [{ label: 'Motion 3 cảnh', data: motion }] : [],
      clips: [1, 2, 3].filter(i => exists(`raw_clips/clip_0${i}.mp4`)).map(i => ({ label: `Clip 0${i}`, url: rel(`raw_clips/clip_0${i}.mp4`) }))
    };
  }
}

// Lỗi tạo video Flow: như lỗi Muse, không thử lại và dừng tính năng
function videoError(message) {
  const e = new Error(message);
  e.videoError = true;
  return e;
}

// raw_clips/clips_source.json (server ghi khi nhận clip Flow): video Flow của từng clip + video đã bị loại khi
// "Tạo lại clip N". Gửi kèm job để Flow không lấy lại chúng cho cảnh khác.
function readClipSources(rawClips) {
  try { return JSON.parse(fs.readFileSync(path.join(rawClips, 'clips_source.json'), 'utf8')) || {}; } catch (e) { return {}; }
}
function usedVideoKeys(rawClips) {
  const map = readClipSources(rawClips);
  const inUse = Object.keys(map).filter(i => /^[123]$/.test(i) && fs.existsSync(path.join(rawClips, `clip_0${i}.mp4`))).map(i => map[i]);
  return [...new Set([...inUse, ...(Array.isArray(map._rejected) ? map._rejected : [])])].filter(Boolean);
}
function rejectClipSource(rawClips, idx) {
  const map = readClipSources(rawClips);
  if (!map[idx]) return;
  map._rejected = [...new Set([...(Array.isArray(map._rejected) ? map._rejected : []), map[idx]])];
  delete map[idx];
  try { fs.writeFileSync(path.join(rawClips, 'clips_source.json'), JSON.stringify(map, null, 2), 'utf8'); } catch (e) {}
}

const RERUN_OPTIONS = [
  { value: 'CONTENT', label: 'B1: Content', desc: 'xoá content, ảnh, motion và CẢ 3 clip, làm lại từ đầu' },
  { value: 'IMAGE', label: 'B2: Ảnh Flow', desc: 'tạo lại ảnh Flow (xoá ảnh, motion và cả 3 clip)' },
  { value: 'MOTION', label: 'B3: Motion', desc: 'giữ ảnh, viết lại motion và tạo lại cả 3 clip' },
  { value: 'VIDEO', label: 'B4: Video (clip thiếu)', desc: 'chỉ tạo các clip còn thiếu' },
  { value: 'VIDEO_1', label: 'B4: Tạo lại clip 1', desc: 'chỉ tạo lại clip 1 (1 lượt tạo video)' },
  { value: 'VIDEO_2', label: 'B4: Tạo lại clip 2', desc: 'chỉ tạo lại clip 2 (1 lượt tạo video)' },
  { value: 'VIDEO_3', label: 'B4: Tạo lại clip 3', desc: 'chỉ tạo lại clip 3 (1 lượt tạo video)' },
  { value: 'VIDEO_ALL', label: 'B4: Làm lại cả 3 clip', desc: 'xoá cả 3 clip, tạo lại (3 lượt tạo video)' },
  { value: 'STITCHING', label: 'B5: Ghép lại', desc: 'chỉ ghép lại video cuối' }
];

module.exports = { SaleFeature, STEPS, RERUN_OPTIONS, VIDEO_OPTIONS, readClipSources };
