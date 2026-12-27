// Tính năng VIDEO REVIEW (từ tool-ai-review). Chọn được công cụ tạo video (cài đặt review.video_provider):
//  - 'flow_museai' (mặc định): Google Flow tạo ảnh, Muse AI tạo video (10 giây/cảnh, nhiều tài khoản, Playwright)
//  - 'flow': Google Flow tạo cả ảnh và video (Veo, 8 giây/cảnh) qua extension
// B1 Kịch bản 3 cảnh + B-roll (ChatGPT, Master Agent) → B2 Ảnh (Google Flow; Flow+Muse: 1 ảnh base cho 3 cảnh thoại,
// Flow: mỗi cảnh 1 ảnh; + ảnh B-roll) → B3 Video cảnh → B4 Ghép video UGC (FFmpeg, chèn B-roll lên giọng nói).
// Mỗi bước lưu ra đĩa (prompts.json, assets/scene_0N.png, raw_clips/scene_0N.mp4, *_FINAL_*.mp4): chạy lại tiếp từ
// bước dang dở.
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { StepFeature } = require('../../core/stepFeature');
const P = require('./reviewPrompts');
const { buildReviewMessages } = require('./museMessage');
const { runMuseScenes } = require('../../muse/museVideo');
const { flowVideoOption, flowVideoPayload } = require('../../core/flowVideoOptions');
const { mtpVideoOption, mtpRequest } = require('../../core/mtpVideoOptions');
const { runMtpScenes, apiPrompt, modelInfo } = require('../../mtp/mtpVideo');
const { mtpReviewPrompt } = require('../../mtp/mtpPrompt');
const { MuseError } = require('../../muse/museErrors');
const { withReviewerModels } = require('./reviewerModels');

const { SCENE_COUNT } = P;
// Các lựa chọn tạo VIDEO cảnh (ảnh luôn do Google Flow tạo). Lõi chọn công cụ: core/videoChoice.js.
// Thêm công cụ mới: đăng ký engine ở core/videoEngines.js rồi thêm 1 lựa chọn ở đây với hàm run().
// sharedBaseImage: 1 ảnh base dùng chung 3 cảnh thoại (true) hay mỗi cảnh 1 ảnh riêng (false).
// tools: tên công cụ ghi trong prompt ChatGPT.
const VIDEO_OPTIONS = [
  {
    id: 'flow_museai', engine: 'muse', label: 'Flow tạo ảnh + Muse AI tạo video',
    hint: '10 giây/cảnh, 1 ảnh base dùng chung 3 cảnh thoại; cần tài khoản Muse.',
    sharedBaseImage: true, tools: 'Google Flow (tạo ảnh) và Muse AI (tạo video)',
    run(product, runId) { return this.step3MuseVideo(product, runId); }
  },
  flowVideoOption({
    label: 'Google Flow tạo ảnh + video',
    hint: 'Mỗi cảnh 1 ảnh riêng.',
    modelKey: 'flow_model', listKey: 'available_models',
    sharedBaseImage: false, tools: 'Google Flow',
    run(product, runId) { return this.step3FlowVideo(product, runId); }
  }),
  mtpVideoOption({
    id: 'flow_mtp', label: 'Flow tạo ảnh + MTP Video API tạo video',
    hint: '1 ảnh base dùng chung 3 cảnh thoại; video qua API MTP (trừ Credits), cần API key ở Cài đặt → MTP Video API.',
    sharedBaseImage: true, tools: 'Google Flow (tạo ảnh) và MTP Video API (tạo video)',
    run(product, runId) { return this.step3MtpVideo(product, runId); }
  })
];

const STEPS = [
  { key: 'SCRIPT', label: 'Kịch bản', tool: 'ChatGPT', start: 10, done: 25 },
  { key: 'IMAGES', label: 'Ảnh cảnh', tool: 'Google Flow', start: 30, done: 45 },
  { key: 'VIDEO', label: 'Video cảnh', tool: 'Muse AI', start: 50, done: 85 },
  { key: 'STITCH', label: 'Ghép video', tool: 'FFmpeg', start: 88, done: 100 }
];
const STEP_STAGE = { SCRIPT: 'chatgpt', IMAGES: 'images', VIDEO: 'video', STITCH: 'stitch' };

const mimeOf = file => {
  const ext = path.extname(file).toLowerCase();
  return ext === '.png' ? 'image/png' : ext === '.webp' ? 'image/webp' : 'image/jpeg';
};
const hasFile = f => { try { return fs.statSync(f).size > 0; } catch (e) { return false; } };
const slugOf = name => String(name).replace(/[^a-zA-Z0-9_\-À-ɏẠ-ỹ]/g, '_');

class ReviewFeature extends StepFeature {
  constructor({ root, logger, bridge, pool, stitcher, getConfig, getSettings, notify }) {
    super('review', logger);
    this.title = 'Video Review';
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
    this.hookStyleIndex = Math.floor(Math.random() * P.HOOK_STYLES.length);
    this.nextPriceOpener = P.rotation(P.PRICE_OPENERS);
    try { this.masterAgent = JSON.parse(fs.readFileSync(path.join(root, 'config', 'master_agent.json'), 'utf8')); } catch (e) { this.masterAgent = null; }
  }

  // Cài đặt + công cụ tạo video đang dùng (khoá theo lượt chạy) cho prompt kịch bản
  get config() {
    const opt = this.videoOption();
    return { ...this.getConfig(), video_provider: opt.id, scene_seconds: this.videoClipSeconds(), video_tools: opt.tools };
  }
  sharedBaseImage() { return this.videoOption().sharedBaseImage !== false; }
  sceneSeconds() { return this.videoClipSeconds(); }
  resolve(p) { return path.resolve(this.root, p || ''); }
  outBase() { return this.resolve(this.config.output_dir || 'output/review'); }
  productDir(product) { return path.join(this.outBase(), product.slug); }
  stateFile() { return path.join(this.outBase(), '_state.json'); }
  sceneClip(dir, i) { return path.join(dir, 'raw_clips', `scene_0${i}.mp4`); }
  sceneImage(dir, i) { return path.join(dir, 'assets', `scene_0${i}.png`); }
  sceneName(i) { return i > SCENE_COUNT ? `B-roll ${i - SCENE_COUNT}` : `Cảnh ${i}/${SCENE_COUNT}`; }
  brollInScene() { return this.config.broll_enabled !== false && this.config.broll_mode === 'in_scene'; }
  brollWanted() { return this.config.merge_video !== false && this.config.broll_enabled !== false && !this.brollInScene(); }
  finalPath(product) {
    const total = P.sceneTiming(this.sceneSeconds()).seconds * SCENE_COUNT;
    return path.join(this.productDir(product), `${product.slug}_FINAL_${total}s.mp4`);
  }

  saveState() {
    try {
      fs.mkdirSync(this.outBase(), { recursive: true });
      fs.writeFileSync(this.stateFile(), JSON.stringify({
        updatedAt: new Date().toISOString(),
        queue: this.queue.map(p => ({ id: p.id, name: p.name, status: p.status, error: p.error, failedStep: p.failedStep }))
      }, null, 2), 'utf8');
    } catch (e) {}
  }

  loadSavedState() {
    try { return JSON.parse(fs.readFileSync(this.stateFile(), 'utf8')); } catch (e) { return null; }
  }

  // ------------------------------------------------------------------------------------------------------------------
  // Quét đầu vào: mỗi thư mục con hoặc mỗi ảnh lẻ trong thư mục input là 1 sản phẩm
  // ------------------------------------------------------------------------------------------------------------------
  scan() {
    if (this.isRunning) throw new Error('Video Review đang chạy: dừng trước khi quét lại.');
    const inputDir = this.resolve(this.config.input_dir || 'input/review');
    fs.mkdirSync(inputDir, { recursive: true });
    const saved = new Map(((this.loadSavedState() || {}).queue || []).map(x => [x.name, x]));
    const items = fs.readdirSync(inputDir, { withFileTypes: true });
    const products = [];
    const add = (name, folder, imagePath, reviewerPath, infoText) => {
      const old = saved.get(name);
      const p = {
        id: (old && old.id) || `review_${crypto.randomUUID().slice(0, 8)}`,
        name, slug: slugOf(name), folder, imagePath, reviewerPath, infoText,
        status: 'PENDING', progress: 0, error: null, failedStep: null, museAccount: null
      };
      p.outputDir = this.productDir(p);
      this.refreshFromDisk(p);
      products.push(p);
    };
    for (const it of items) {
      if (!it.isDirectory()) continue;
      const folder = path.join(inputDir, it.name);
      const files = fs.readdirSync(folder);
      const img = files.find(f => /\.(jpe?g|png|webp)$/i.test(f) && !/reviewer/i.test(f));
      const reviewer = files.find(f => /reviewer|mau|nguoimau/i.test(f) && /\.(jpe?g|png|webp)$/i.test(f));
      const txt = files.find(f => /\.txt$/i.test(f));
      let info = '';
      if (txt) { try { info = fs.readFileSync(path.join(folder, txt), 'utf8'); } catch (e) {} }
      add(it.name, folder, img ? path.join(folder, img) : null, reviewer ? path.join(folder, reviewer) : null, info);
    }
    for (const it of items) {
      if (!it.isFile() || !/\.(jpe?g|png|webp)$/i.test(it.name)) continue;
      const name = path.parse(it.name).name;
      if (!products.some(p => p.name === name)) add(name, inputDir, path.join(inputDir, it.name), null, '');
    }
    products.sort((a, b) => a.name.localeCompare(b.name, 'vi', { numeric: true }));
    this.queue = products;
    this.saveState();
    this.emit('queue');
    return { products: this.queue };
  }

  refreshFromDisk(p) {
    const s = {};
    for (const st of STEPS) s[st.key] = this.isStepDone(p, st.key) ? 'done' : 'pending';
    p.steps = s;
    const doneKeys = STEPS.filter(st => s[st.key] === 'done');
    const last = doneKeys[doneKeys.length - 1];
    p.progress = last ? last.done : 0;
    p.status = s.STITCH === 'done' ? 'COMPLETED' : last ? `${last.key}_DONE` : 'PENDING';
    p.finalVideoPath = hasFile(this.finalPath(p)) ? this.finalPath(p) : null;
  }

  loadScenePlans(dir) {
    try {
      const plans = JSON.parse(fs.readFileSync(path.join(dir, 'prompts.json'), 'utf8'));
      if (Array.isArray(plans) && plans.length === SCENE_COUNT && plans.every(x => x && x.image_prompt && x.video_prompt)) return plans;
    } catch (e) {}
    return null;
  }

  loadBrollPlans(dir) {
    try {
      const plans = JSON.parse(fs.readFileSync(path.join(dir, 'broll.json'), 'utf8'));
      if (Array.isArray(plans)) return plans.filter(x => x && x.image_prompt && x.video_prompt);
    } catch (e) {}
    return [];
  }

  isStepDone(product, key) {
    const dir = this.productDir(product);
    if (key === 'SCRIPT') return !!this.loadScenePlans(dir);
    if (key === 'IMAGES') {
      if (this.sharedBaseImage()) return hasFile(this.sceneImage(dir, 1)) || this.talkingIdx().every(i => hasFile(this.sceneClip(dir, i)));
      // Flow: mỗi cảnh thoại có ảnh riêng (cảnh đã có video thì không cần ảnh)
      return this.talkingIdx().every(i => hasFile(this.sceneImage(dir, i)) || hasFile(this.sceneClip(dir, i)));
    }
    if (key === 'VIDEO') {
      const talking = Array.from({ length: SCENE_COUNT }, (_, i) => i + 1).every(i => hasFile(this.sceneClip(dir, i)));
      if (!talking) return false;
      if (!this.brollWanted()) return true;
      // B-roll có ảnh thì phải có video
      return P.BROLL_SLOTS.every(s => !hasFile(this.sceneImage(dir, s.index)) || hasFile(this.sceneClip(dir, s.index)));
    }
    if (key === 'STITCH') return this.config.merge_video === false ? this.isStepDone(product, 'VIDEO') : hasFile(this.finalPath(product));
    return false;
  }

  talkingIdx() { return Array.from({ length: SCENE_COUNT }, (_, i) => i + 1); }

  saveProgress(dir, patch) {
    const file = path.join(dir, 'progress.json');
    let cur = {};
    try { cur = JSON.parse(fs.readFileSync(file, 'utf8')); } catch (e) {}
    try { fs.writeFileSync(file, JSON.stringify({ ...cur, ...patch, updated_at: new Date().toISOString() }, null, 2), 'utf8'); } catch (e) {}
  }

  // ------------------------------------------------------------------------------------------------------------------
  // Chạy
  // ------------------------------------------------------------------------------------------------------------------
  validateStart() {
    if (!this.bridge.isConnected()) throw new Error('Chrome Extension chưa kết nối! Cài và bật extension "Super Tool TikTok Bridge" trên Chrome trước.');
    this.checkVideoReady();
    if (!this.queue.length) this.scan();
    if (!this.queue.some(p => p.status !== 'COMPLETED')) throw new Error('Không có sản phẩm nào cần làm (tất cả đã hoàn thành hoặc thư mục đầu vào trống).');
    const noImg = this.queue.filter(p => p.status !== 'COMPLETED' && !(p.imagePath && fs.existsSync(p.imagePath)));
    if (noImg.length) this.warn(`Sản phẩm không có ảnh: ${noImg.map(p => p.name).join(', ')} (sẽ lỗi ở bước kịch bản).`);
  }

  startBatch() {
    this.validateStart();
    this.lockVideoChoice();
    this.log(`🚀 BẮT ĐẦU VIDEO REVIEW — ảnh bằng Google Flow, video bằng ${this.videoDescription()}, ${this.sceneSeconds()} giây/cảnh; ${this.pipelineDescription()}.`);
    this.start(async runId => {
      await this.runPipeline((p, rid) => this.runProduct(p, rid), this.pipelineAhead());
      this.finishSummary(runId);
    });
  }

  // Ảnh gửi kèm ChatGPT / Flow: ảnh sản phẩm + ảnh người mẫu (model nhân vật chọn riêng / mặc định / xoay vòng, hoặc ảnh
  // người mẫu trong thư mục sản phẩm — reviewerModels.js)
  referenceFiles(product) {
    const files = [];
    const add = (kind, file) => files.push({ kind, name: path.basename(file), base64: fs.readFileSync(file).toString('base64'), mimeType: mimeOf(file) });
    if (product.imagePath && fs.existsSync(product.imagePath)) add('product', product.imagePath);
    const rv = this.reviewerFor(product);
    if (rv && fs.existsSync(rv.path)) add('reviewer', rv.path);
    else if (rv) this.warn(`"${product.name}": không thấy ảnh model nhân vật "${rv.name}" (${rv.path}), làm tiếp không có ảnh người mẫu.`, this.productDir(product));
    return files;
  }

  async runProduct(product, runId) {
    product.error = null;
    product.failedStep = null;
    const dir = this.productDir(product);
    product.outputDir = dir;
    for (const sub of ['assets', 'raw_clips']) fs.mkdirSync(path.join(dir, sub), { recursive: true });
    try {
      if (!product.imagePath || !fs.existsSync(product.imagePath)) throw new Error(`Không tìm thấy ảnh sản phẩm của "${product.name}"`);
      const files = this.referenceFiles(product);
      await this.doStep(product, runId, 'SCRIPT', () => this.step1Script(product, runId, files));
      await this.doStep(product, runId, 'IMAGES', () => this.step2Images(product, runId, files));
      await this.doStep(product, runId, 'VIDEO', () => this.step3Video(product, runId), { retry: false });
      await this.doStep(product, runId, 'STITCH', () => this.step4Stitch(product));
      this.saveProgress(dir, { failed_step: null, error: null, completed: true });
      this.markCompleted(product);
    } catch (err) {
      if (!err.stopped) this.saveProgress(dir, { failed_step: product.currentStep, error: err.message, completed: false });
      this.handleProductError(product, err, runId);
    }
  }

  // Kịch bản đã chuẩn hoá: lời thoại cảnh 2/3 theo mẫu cố định (kịch bản cũ chưa có thì sửa lại)
  scenePlansFixed(dir) {
    let plans = this.loadScenePlans(dir);
    const fixed = plans && P.fixedDialogues(plans[1].dialogue, plans[2].dialogue, null);
    if (fixed) plans = plans.map((x, i) => (i === 1 ? P.withExactDialogue(x, fixed.priceAnchor) : i === 2 ? P.withExactDialogue(x, fixed.cta) : x));
    return plans;
  }

  // Cảnh thoại + B-roll với prompt đầy đủ (lấy từ processProductWithExtension của tool-ai-review)
  // mtp: thêm basePrompt (prompt cảnh gốc, chưa gắn các luật dài) cho prompt gọn của MTP Video API; Muse / Flow không nhận trường này
  // product: có chọn prompt ảnh riêng thì bối cảnh theo prompt đó, không gắn câu tả showroom mặc định
  buildScenes(dir, { mtp = false, product = null } = {}) {
    const framing = this.imagePromptFor(product) ? P.FRAMING_CUSTOM_SCENE_INSTRUCTION : P.FRAMING_INSTRUCTION;
    const plans = this.scenePlansFixed(dir);
    const timing = P.sceneTiming(this.sceneSeconds());
    const dialogueRule = P.fullDialogueInstruction(timing);
    const productLock = (plans.find(x => x && x.product_lock) || {}).product_lock;
    const productText = productLock ? `PRODUCT (as in the product photo): ${P.stripUiMentions(productLock)} ` : '';
    const productTextFor = prompt => (productLock && (String(prompt).includes(productLock) || String(prompt).includes(P.stripUiMentions(productLock))) ? '' : productText);
    const inScene = this.brollInScene();
    const talking = plans.slice(0, SCENE_COUNT).map((plan, i) => {
      const imagePrompt = P.stripUiMentions(plan.image_prompt);
      const videoPrompt = P.stripUiMentions(plan.video_prompt);
      const brollWindow = inScene ? P.inSceneBrollWindow(i + 1, timing.seconds) : null;
      return {
        index: i + 1,
        dialogue: plan.dialogue || '',
        ...(brollWindow ? { brollWindow } : {}),
        ...(mtp ? { basePrompt: `${videoPrompt} ${productTextFor(videoPrompt)}` } : {}),
        imagePrompt: `${imagePrompt} ${productTextFor(imagePrompt)}${P.PRODUCT_IMAGE_INSTRUCTION} ${P.SAFE_PERSON_INSTRUCTION} ${framing} ${P.EYE_CONTACT_INSTRUCTION} ${P.NO_LOGO_INSTRUCTION}`,
        videoPrompt: `${videoPrompt} ${productTextFor(videoPrompt)}${P.PRODUCT_VIDEO_INSTRUCTION} ${P.SAFE_PERSON_INSTRUCTION} ${framing} ${P.EYE_CONTACT_INSTRUCTION} ${P.DELIVERY_INSTRUCTION} ${dialogueRule} ${P.NO_LAUGH_INSTRUCTION} ${P.NO_LOGO_INSTRUCTION}` +
          (brollWindow ? ` ${P.inSceneBrollInstruction(brollWindow, timing.seconds)}` : '')
      };
    });
    let brolls = [];
    if (this.brollWanted()) {
      const bplans = this.loadBrollPlans(dir);
      brolls = P.BROLL_SLOTS.map((slot, i) => {
        const plan = bplans.find(x => String(x.phan_canh || '').toUpperCase().includes(slot.phase)) || bplans[i];
        if (!plan) return null;
        return {
          index: slot.index, kind: 'broll', dialogue: '',
          ...(mtp ? { basePrompt: `${P.stripUiMentions(plan.video_prompt)} ${productTextFor(plan.video_prompt)}` } : {}),
          imagePrompt: `${P.stripUiMentions(plan.image_prompt)} ${productTextFor(plan.image_prompt)}${P.PRODUCT_IMAGE_INSTRUCTION} ${P.BROLL_IMAGE_INSTRUCTION} ${P.NO_LOGO_INSTRUCTION}`,
          videoPrompt: `${P.stripUiMentions(plan.video_prompt)} ${productTextFor(plan.video_prompt)}${P.BROLL_VIDEO_INSTRUCTION} ${P.NO_LOGO_INSTRUCTION}`
        };
      }).filter(Boolean);
    }
    return { talking, brolls };
  }

  // ------------------------------------------------------------------------------------------------------------------
  // B1: Kịch bản (ChatGPT)
  // ------------------------------------------------------------------------------------------------------------------
  async step1Script(product, runId, files) {
    const dir = this.productDir(product);
    const hookStyle = P.HOOK_STYLES[this.hookStyleIndex++ % P.HOOK_STYLES.length];
    const priceOpener = this.nextPriceOpener();
    const reviewerAttached = files.some(f => f.kind === 'reviewer');
    const reviewer = reviewerAttached ? this.reviewerFor(product) : null;
    const promptText = P.buildScriptPrompt({
      product, config: this.config, masterAgent: this.masterAgent, hookStyle, priceOpener, characterPrompt: this.imagePromptFor(product),
      brollInScene: this.brollInScene(), reviewerAttached
    });
    const jobId = `review_chatgpt_${product.id}_${Date.now()}`;
    const chosen = this.imagePromptFor(product);
    this.log(`[B1] "${product.name}": ChatGPT viết kịch bản 3 cảnh (hook: ${hookStyle}${chosen ? `, prompt ảnh nhân vật "${chosen.name}"` : ''}${reviewer ? `, model nhân vật "${reviewer.name}"` : ', không có ảnh người mẫu'})...`, dir);
    const result = await this.extJob('PROCESS_CHATGPT', { jobId, productId: jobId, productName: product.name, promptText, files },
      'CHATGPT_COMPLETED', 'CHATGPT_FAILED', 2700000, runId);
    const returned = result.data && result.data.prompts;
    let plans = Array.isArray(returned) ? returned.filter(x => !P.isBrollPlan(x)).slice(0, SCENE_COUNT) : null;
    const brollPlans = Array.isArray(returned) ? returned.filter(x => P.isBrollPlan(x) && x.image_prompt && x.video_prompt) : [];
    if (!plans || plans.length < SCENE_COUNT || plans.some(x => !x || !x.image_prompt || !x.video_prompt)) {
      throw new Error(`ChatGPT không trả đủ ${SCENE_COUNT} khối JSON có image_prompt và flow_prompt_text.`);
    }
    const fixed = P.fixedDialogues(plans[1].dialogue, plans[2].dialogue, priceOpener);
    if (!fixed) throw new Error(`Lời thoại cảnh 2 không đủ 3 mốc giá theo mẫu NEO GIÁ ("${plans[1].dialogue}").`);
    plans = plans.map((x, i) => (i === 1 ? P.withExactDialogue(x, fixed.priceAnchor) : i === 2 ? P.withExactDialogue(x, fixed.cta) : x));
    this.log(`💬 "${product.name}": 3 mốc giá ${fixed.levels.m1} / ${fixed.levels.m2} / ${fixed.levels.close}.`, dir);
    if (result.data.fullScript) fs.writeFileSync(path.join(dir, 'script.txt'), result.data.fullScript, 'utf8');
    fs.writeFileSync(path.join(dir, 'prompts.json'), JSON.stringify(plans, null, 2), 'utf8');
    fs.writeFileSync(path.join(dir, 'broll.json'), JSON.stringify(brollPlans, null, 2), 'utf8');
    this.saveProgress(dir, { chatgpt: 'done', reviewer_model: reviewer ? reviewer.name : null });
    this.success(`[B1] Kịch bản "${product.name}": ${plans.length} cảnh thoại + ${brollPlans.length} B-roll`, dir);
  }

  // ------------------------------------------------------------------------------------------------------------------
  // B2: Ảnh (Google Flow) + ảnh riêng cho từng B-roll. Flow+Muse: 1 ảnh base dùng chung cho 3 cảnh thoại;
  // Flow: mỗi cảnh thoại 1 ảnh (khung đầu của video Flow cảnh đó).
  // ------------------------------------------------------------------------------------------------------------------
  async step2Images(product, runId, files) {
    const dir = this.productDir(product);
    const { talking, brolls } = this.buildScenes(dir, { product });
    const shared = this.sharedBaseImage();
    const jobs = [];
    if (shared) {
      if (!hasFile(this.sceneImage(dir, 1))) jobs.push(talking[0]);
    } else {
      for (const t of talking) if (!hasFile(this.sceneImage(dir, t.index)) && !hasFile(this.sceneClip(dir, t.index))) jobs.push(t);
    }
    for (const b of brolls) if (!hasFile(this.sceneImage(dir, b.index)) && !hasFile(this.sceneClip(dir, b.index))) jobs.push(b);
    if (!jobs.length) return;
    // Có ảnh người mẫu: nói rõ ảnh nào là người mẫu để Flow giữ gương mặt + tóc theo ảnh (B-roll không có người mẫu)
    const hasReviewer = files.some(f => f.kind === 'reviewer');
    const promptOf = s => (hasReviewer && s.kind !== 'broll' ? `${P.REVIEWER_REF_INSTRUCTION} ${s.imagePrompt}` : s.imagePrompt);
    const jobId = `review_flow_${product.id}_${Date.now()}`;
    const what = jobs.map(s => (shared && s.index === 1 ? `ảnh base (dùng chung ${SCENE_COUNT} cảnh thoại)` : `ảnh ${this.sceneName(s.index)}`)).join(', ');
    this.log(`[B2] "${product.name}": Google Flow tạo ${what}...`, dir);
    const saves = [];
    const onImage = msg => {
      const d = msg.data || {};
      saves.push(this.writeMedia(d.image, this.sceneImage(dir, d.index)).then(ok => {
        if (ok) this.log(`💾 Đã lưu ảnh ${this.sceneName(d.index)} của "${product.name}"`, dir);
      }).catch(e => this.warn(`Không lưu được ảnh ${d.index}: ${e.message}`, dir)));
    };
    this.bridge.on(`${jobId}:FLOW_IMAGE_DONE`, onImage);
    let flowErr = null;
    try {
      await this.extJob('PROCESS_FLOW', {
        jobId, productId: jobId, productName: product.name, flowUrl: this.config.flow_url || 'https://flow.google.com', model: '', imageModel: this.config.flow_image_model || '',
        imagesOnly: true,
        references: files.map(f => ({ name: `ugc_ref_${f.kind}${path.extname(f.name) || '.png'}`, base64: f.base64, mimeType: f.mimeType })),
        scenes: jobs.map(({ startImage, ...s }) => ({ ...s, imagePrompt: promptOf(s) }))
      }, 'FLOW_COMPLETED', 'FLOW_FAILED', jobs.length * 300000 + 120000, runId);
    } catch (e) {
      if (e.stopped) throw e;
      flowErr = e;
    } finally {
      this.bridge.removeListener(`${jobId}:FLOW_IMAGE_DONE`, onImage);
      await Promise.all(saves);
    }
    if (shared && !hasFile(this.sceneImage(dir, 1))) {
      throw new Error(`Google Flow chưa tạo được ảnh base cho các cảnh thoại${flowErr ? ` (${flowErr.message})` : ''}.`);
    }
    const noImage = shared ? [] : talking.filter(t => !hasFile(this.sceneImage(dir, t.index)) && !hasFile(this.sceneClip(dir, t.index)));
    if (noImage.length) {
      throw new Error(`Google Flow chưa tạo được ảnh ${noImage.map(t => this.sceneName(t.index)).join(', ')}${flowErr ? ` (${flowErr.message})` : ''}. Chạy lại để tiếp tục cảnh còn thiếu.`);
    }
    const missingBroll = brolls.filter(b => !hasFile(this.sceneImage(dir, b.index)) && !hasFile(this.sceneClip(dir, b.index)));
    if (missingBroll.length) this.warn(`"${product.name}": chưa có ảnh ${missingBroll.map(b => this.sceneName(b.index)).join(', ')}${flowErr ? ` (${flowErr.message})` : ''} — B-roll đó sẽ dùng ảnh tĩnh khi ghép.`, dir);
    this.saveProgress(dir, { images: 'done' });
  }

  async writeMedia(media, file) {
    if (!media) return false;
    if (media.base64) { fs.writeFileSync(file, Buffer.from(media.base64, 'base64')); return true; }
    if (media.url) {
      const r = await fetch(media.url);
      if (!r.ok) throw new Error(`HTTP ${r.status}`);
      fs.writeFileSync(file, Buffer.from(await r.arrayBuffer()));
      return true;
    }
    return false;
  }

  // ------------------------------------------------------------------------------------------------------------------
  // B3: Video cảnh bằng công cụ đã chọn (VIDEO_OPTIONS). Lỗi tạo video → dừng chương trình (tính năng này).
  // ------------------------------------------------------------------------------------------------------------------
  step3Video(product, runId) {
    return this.runVideo(product, runId);
  }

  // Muse AI (đa tài khoản): video mỗi cảnh từ ảnh base + ảnh sản phẩm
  async step3MuseVideo(product, runId) {
    const dir = this.productDir(product);
    const { talking, brolls } = this.buildScenes(dir, { product });
    const base = this.sceneImage(dir, 1);
    if (!hasFile(base)) throw new Error('Thiếu ảnh base (assets/scene_01.png) để tạo video.');
    const ext = ['.png', '.webp'].includes(path.extname(product.imagePath).toLowerCase()) ? path.extname(product.imagePath).toLowerCase() : '.jpg';
    const msg = buildReviewMessages(P.sceneTiming(this.sceneSeconds()).seconds);
    const payload = { model: this.config.museai_model || '' };
    const todo = [
      ...talking.map(s => ({ ...s, image: base })),
      ...brolls.map(s => ({ ...s, image: this.sceneImage(dir, s.index) })).filter(s => hasFile(s.image))
    ].filter(s => !hasFile(this.sceneClip(dir, s.index)));
    if (!todo.length) return;
    const scenes = todo.map(s => ({
      index: s.index,
      name: this.sceneName(s.index),
      message: msg.videoOnlyMessage(s, payload, true).replace(/\s*[\r\n]+\s*/g, ' '),
      attachments: [{ src: s.image, as: `scene_0${s.index}_khung_dau.png` }, { src: product.imagePath, as: `ugc_ref_product${ext}` }],
      target: this.sceneClip(dir, s.index),
      ignoreTexts: s.dialogue ? [s.dialogue] : []
    }));
    this.log(`[B3] "${product.name}": Muse AI tạo video ${scenes.map(s => s.name).join(', ')}...`, dir);
    const per = Math.max(1, Math.round((STEPS[2].done - STEPS[2].start) / (SCENE_COUNT + brolls.length || 1)));
    await runMuseScenes({
      pool: this.pool, runner: this, runId, label: product.name, scenes,
      sceneTimeoutMs: (Number(this.getSettings().muse_scene_timeout_min) || 20) * 60000,
      log: m => this.log(`[B3] ${m}`, dir),
      debugDir: path.join(this.outBase(), '_debug'),
      onAccount: acc => { product.museAccount = acc.name; this.emitProduct(product); },
      onWaiting: w => { product.museWaiting = w; this.emitProduct(product); },
      validate: async (file, scene) => {
        const d = await this.videoStitcher.getDuration(file);
        if (d > P.MAX_SCENE_SECONDS) throw new MuseError('bad_video', `Muse trả về video dài ${Math.round(d)}s cho ${scene.name} (video ghép nhiều cảnh, không phải video cảnh)`);
      },
      onSaved: scene => {
        this.saveProgress(dir, { [`scene_0${scene.index}`]: 'done' });
        product.progress = Math.min(STEPS[2].done - 1, (product.progress || STEPS[2].start) + per);
        this.emitProduct(product);
      }
    });
  }

  // MTP Video API: các cảnh gửi cùng lúc; cảnh thoại dùng ảnh base làm khung đầu, B-roll dùng ảnh riêng; ảnh sản phẩm
  // làm ảnh tham chiếu (model nhận ảnh tham chiếu). Prompt gọn riêng cho MTP (mtp/mtpPrompt.js), không dùng tin nhắn Muse.
  async step3MtpVideo(product, runId) {
    const dir = this.productDir(product);
    const { talking, brolls } = this.buildScenes(dir, { mtp: true, product });
    const base = this.sceneImage(dir, 1);
    if (!hasFile(base)) throw new Error('Thiếu ảnh base (assets/scene_01.png) để tạo video.');
    const request = mtpRequest(this, '9:16');
    const withRef = modelInfo(request.model).refs > 0 && product.imagePath && fs.existsSync(product.imagePath);
    const todo = [
      ...talking.map(s => ({ ...s, image: base })),
      ...brolls.map(s => ({ ...s, image: this.sceneImage(dir, s.index) })).filter(s => hasFile(s.image))
    ].filter(s => !hasFile(this.sceneClip(dir, s.index)));
    if (!todo.length) return;
    const scenes = todo.map(s => ({
      index: s.index,
      name: this.sceneName(s.index),
      target: this.sceneClip(dir, s.index),
      // Prompt gọn riêng cho MTP (≤ 8.000 ký tự kể cả thẻ tệp MTP tự gắn); budget nhỏ dần nếu MTP vẫn báo quá dài
      prompt: budget => mtpReviewPrompt({
        ...s,
        basePrompt: apiPrompt(s.basePrompt, { first: [`scene_0${s.index}_khung_dau`], ...(withRef ? { refs: ['ugc_ref_product'] } : { dropped: ['ugc_ref_product'] }) })
      }, { seconds: request.duration, total: SCENE_COUNT, withRef: !!withRef, budget }),
      firstFrame: s.image,
      refs: withRef ? [product.imagePath] : []
    }));
    this.log(`[B3] "${product.name}": MTP Video API (${request.model}, ${request.duration}s) tạo video ${scenes.map(s => s.name).join(', ')} cùng lúc...`, dir);
    const per = Math.max(1, Math.round((STEPS[2].done - STEPS[2].start) / (SCENE_COUNT + brolls.length || 1)));
    product.videoBoard = null;
    await runMtpScenes({
      client: this.mtpClient(), runner: this, runId, label: product.name, scenes, request,
      timeoutMs: (Number(this.getSettings().mtp_scene_timeout_min) || 20) * 60000,
      log: m => this.log(`[B3] ${m}`, dir),
      onBoard: b => { product.videoBoard = b; this.emitProduct(product); },
      validate: async (file, scene) => {
        const d = await this.videoStitcher.getDuration(file);
        if (d > P.MAX_SCENE_SECONDS) throw new Error(`MTP trả về video dài ${Math.round(d)}s cho ${scene.name}`);
      },
      onSaved: scene => {
        this.saveProgress(dir, { [`scene_0${scene.index}`]: 'done' });
        product.progress = Math.min(STEPS[2].done - 1, (product.progress || STEPS[2].start) + per);
        this.emitProduct(product);
      }
    });
  }

  // Google Flow (Veo, 8 giây/cảnh): mỗi cảnh làm video từ ảnh của nó trong cùng dự án Flow; mỗi video lưu ngay khi có
  async step3FlowVideo(product, runId) {
    const dir = this.productDir(product);
    const { talking, brolls } = this.buildScenes(dir, { product });
    const loadImage = i => {
      const f = this.sceneImage(dir, i);
      if (!hasFile(f)) return null;
      const buf = fs.readFileSync(f);
      const mimeType = buf[0] === 0xff && buf[1] === 0xd8 ? 'image/jpeg' : buf.slice(0, 4).toString() === 'RIFF' ? 'image/webp' : 'image/png';
      return { base64: buf.toString('base64'), mimeType };
    };
    const todo = [...talking, ...brolls]
      .filter(s => !hasFile(this.sceneClip(dir, s.index)))
      .map(s => ({ ...s, startImage: loadImage(s.index) }))
      .filter(s => s.startImage || s.kind !== 'broll'); // B-roll chưa có ảnh: dùng ảnh tĩnh khi ghép
    if (!todo.length) return;
    const missingImage = todo.filter(s => !s.startImage);
    if (missingImage.length) throw new Error(`Thiếu ảnh ${missingImage.map(s => this.sceneName(s.index)).join(', ')} (bước 2) để tạo video.`);
    const model = this.videoModel();
    this.log(`[B3] "${product.name}": Google Flow (${model}) tạo video ${todo.map(s => this.sceneName(s.index)).join(', ')}...`, dir);
    const jobId = `review_flowvid_${product.id}_${Date.now()}`;
    const per = Math.max(1, Math.round((STEPS[2].done - STEPS[2].start) / (todo.length || 1)));
    const saves = [];
    const onScene = m => {
      const d = m.data || {};
      if (!d.index || !d.video) return;
      const target = this.sceneClip(dir, d.index);
      saves.push(this.writeMedia(d.video, target).then(async ok => {
        if (!ok) return;
        const sec = await this.videoStitcher.getDuration(target).catch(() => NaN);
        if (sec > P.MAX_SCENE_SECONDS) {
          try { fs.unlinkSync(target); } catch (e) {}
          this.warn(`Video nhận về cho ${this.sceneName(d.index)} dài ${Math.round(sec)}s (không phải video cảnh): đã bỏ.`, dir);
          return;
        }
        this.saveProgress(dir, { [`scene_0${d.index}`]: 'done' });
        this.log(`💾 Đã lưu video ${this.sceneName(d.index)} của "${product.name}"`, dir);
        product.progress = Math.min(STEPS[2].done - 1, (product.progress || STEPS[2].start) + per);
        this.emitProduct(product);
      }).catch(e => this.warn(`Không lưu được video ${this.sceneName(d.index)}: ${e.message}`, dir)));
    };
    this.bridge.on(`${jobId}:FLOW_SCENE_DONE`, onScene);
    let flowErr = null;
    try {
      await this.extJob('PROCESS_FLOW', {
        jobId, productId: jobId, productName: product.name, flowUrl: this.config.flow_url || 'https://flow.google.com',
        model, imageModel: this.config.flow_image_model || '', imagesOnly: false,
        videoSettings: flowVideoPayload(this),
        references: this.referenceFiles(product).map(f => ({ name: `ugc_ref_${f.kind}${path.extname(f.name) || '.png'}`, base64: f.base64, mimeType: f.mimeType })),
        scenes: todo
      }, 'FLOW_COMPLETED', 'FLOW_FAILED', todo.length * 675000 + 120000, runId);
    } catch (e) {
      if (e.stopped) throw e;
      flowErr = e;
    } finally {
      this.bridge.removeListener(`${jobId}:FLOW_SCENE_DONE`, onScene);
      await Promise.all(saves);
    }
    const missing = talking.filter(t => !hasFile(this.sceneClip(dir, t.index)));
    if (flowErr || missing.length) {
      const e = new Error(`Google Flow lỗi khi tạo video${missing.length ? ` (còn thiếu ${missing.map(t => this.sceneName(t.index)).join(', ')})` : ''}: ${flowErr ? flowErr.message : 'không nhận được video'}`);
      e.videoError = true;
      throw e;
    }
  }

  // ------------------------------------------------------------------------------------------------------------------
  // B4: Ghép video UGC (B-roll chèn lên giọng của cảnh thoại)
  // ------------------------------------------------------------------------------------------------------------------
  async step4Stitch(product) {
    if (this.config.merge_video === false) return;
    const dir = this.productDir(product);
    const clips = Array.from({ length: SCENE_COUNT }, (_, i) => this.sceneClip(dir, i + 1));
    const missing = clips.filter(c => !hasFile(c));
    if (missing.length) throw new Error(`Còn thiếu video cảnh: ${missing.map(c => path.basename(c)).join(', ')}`);
    const out = this.finalPath(product);
    if (this.config.broll_enabled === false) {
      await this.videoStitcher.stitchVideos(clips, out);
    } else if (this.brollInScene()) {
      await this.videoStitcher.composeUgc(clips, {}, out);
    } else {
      const brolls = {};
      const seconds = P.sceneTiming(this.sceneSeconds()).seconds * 0.6 + 0.5;
      for (const slot of P.BROLL_SLOTS) {
        const clip = this.sceneClip(dir, slot.index);
        if (hasFile(clip)) { brolls[slot.over] = clip; continue; }
        const still = [this.sceneImage(dir, slot.index), product.imagePath].find(f => f && hasFile(f));
        if (!still) continue;
        const fallback = path.join(dir, 'raw_clips', `broll_tinh_0${slot.index}.mp4`);
        try {
          await this.videoStitcher.makeKenBurnsClip(still, seconds, fallback);
          brolls[slot.over] = fallback;
          this.log(`🖼️ "${product.name}": ${this.sceneName(slot.index)} dùng ảnh tĩnh.`, dir);
        } catch (e) {
          this.warn(`"${product.name}": không tạo được B-roll ảnh tĩnh: ${e.message}`, dir);
        }
      }
      await this.videoStitcher.composeUgc(clips, brolls, out);
    }
    product.finalVideoPath = out;
    this.saveProgress(dir, { stitch: 'done' });
    this.syncFinalVideos();
    this.emit('final', product);
  }

  // Gom video final của mọi sản phẩm vào <output>/_VIDEO_TONG_HOP
  syncFinalVideos() {
    const base = this.outBase();
    const collect = path.join(base, P.FINAL_COLLECTION_DIR);
    fs.mkdirSync(collect, { recursive: true });
    for (const e of fs.readdirSync(base, { withFileTypes: true })) {
      if (!e.isDirectory() || e.name === P.FINAL_COLLECTION_DIR) continue;
      for (const f of fs.readdirSync(path.join(base, e.name))) {
        if (!/_FINAL_.*\.mp4$/i.test(f)) continue;
        const src = path.join(base, e.name, f), dest = path.join(collect, f);
        try {
          const a = fs.statSync(src);
          let b = null;
          try { b = fs.statSync(dest); } catch (x) {}
          if (a.size && !(b && b.size === a.size && b.mtimeMs >= a.mtimeMs)) fs.copyFileSync(src, dest);
        } catch (x) {}
      }
    }
    return collect;
  }

  // ------------------------------------------------------------------------------------------------------------------
  // Chạy lại từ 1 bước
  // ------------------------------------------------------------------------------------------------------------------
  rerunProduct(productId, fromStep) {
    const product = this.queue.find(p => p.id === productId);
    if (!product) throw new Error('Không tìm thấy sản phẩm.');
    if (this.isRunning && /RUNNING$/.test(product.status)) throw new Error('Sản phẩm đang chạy một bước, chờ xong hoặc dừng trước.');
    const dir = this.productDir(product);
    const rm = f => { try { fs.unlinkSync(f); } catch (e) {} };
    const all = Array.from({ length: SCENE_COUNT + P.BROLL_SLOTS.length }, (_, i) => i + 1);
    const rmClips = list => list.forEach(i => { rm(this.sceneClip(dir, i)); rm(path.join(dir, 'raw_clips', `broll_tinh_0${i}.mp4`)); });
    const rmImages = list => list.forEach(i => rm(this.sceneImage(dir, i)));
    const rmFinal = () => rm(this.finalPath(product));
    if (fromStep === 'SCRIPT') { ['prompts.json', 'broll.json', 'script.txt'].forEach(f => rm(path.join(dir, f))); rmImages(all); rmClips(all); rmFinal(); }
    else if (fromStep === 'IMAGES') { rmImages(all); rmClips(all); rmFinal(); }
    else if (fromStep === 'VIDEO') rmFinal();
    else if (/^VIDEO_[123]$/.test(fromStep)) { rmClips([+fromStep.slice(-1)]); rmFinal(); }
    else if (fromStep === 'VIDEO_BROLL') { rmClips(P.BROLL_SLOTS.map(s => s.index)); rmFinal(); }
    else if (fromStep === 'VIDEO_ALL') { rmClips(all); rmFinal(); }
    else if (fromStep === 'STITCH') { rmFinal(); rmClips([]); }
    else throw new Error(`Bước không hợp lệ: ${fromStep}`);
    this.refreshFromDisk(product);
    product.error = null;
    product.failedStep = null;
    this.log(`↻ "${product.name}": chạy lại từ bước ${fromStep}.`);
    this.emitProduct(product);
    this.saveState();
    if (!this.isRunning) this.startBatch();
  }

  rerunFailed() {
    const failed = this.queue.filter(p => p.status === 'FAILED' || p.status === 'STOPPED');
    if (!failed.length) throw new Error('Không có sản phẩm lỗi.');
    failed.forEach(p => { this.refreshFromDisk(p); p.error = null; });
    if (!this.isRunning) this.startBatch();
  }

  details(productId) {
    const product = this.queue.find(p => p.id === productId);
    if (!product) throw new Error('Không tìm thấy sản phẩm.');
    const dir = this.productDir(product);
    const rel = f => `/files/review/${encodeURIComponent(product.slug)}/${f.split('/').map(encodeURIComponent).join('/')}`;
    const exists = f => hasFile(path.join(dir, f));
    let plans = null;
    try { plans = JSON.parse(fs.readFileSync(path.join(dir, 'prompts.json'), 'utf8')); } catch (e) {}
    let script = '';
    try { script = fs.readFileSync(path.join(dir, 'script.txt'), 'utf8'); } catch (e) {}
    const idx = Array.from({ length: SCENE_COUNT + P.BROLL_SLOTS.length }, (_, i) => i + 1);
    const finalName = path.basename(this.finalPath(product));
    return {
      name: product.name,
      outputDir: dir,
      finalVideoUrl: exists(finalName) ? rel(finalName) : null,
      images: idx.filter(i => exists(`assets/scene_0${i}.png`)).map(i => ({ label: i === 1 && this.sharedBaseImage() ? 'Ảnh base (3 cảnh thoại)' : this.sceneName(i), url: rel(`assets/scene_0${i}.png`) })),
      texts: [{ label: 'Kịch bản (lời thoại)', text: plans ? plans.map((x, i) => `Cảnh ${i + 1}: ${x.dialogue || ''}`).join('\n\n') : script }],
      json: plans ? [{ label: 'Prompt 3 cảnh', data: plans }] : [],
      clips: idx.filter(i => exists(`raw_clips/scene_0${i}.mp4`)).map(i => ({ label: this.sceneName(i), url: rel(`raw_clips/scene_0${i}.mp4`) }))
    };
  }
}

const RERUN_OPTIONS = [
  { value: 'SCRIPT', label: 'B1: Kịch bản', desc: 'viết lại kịch bản, xoá ảnh và mọi video cảnh' },
  { value: 'IMAGES', label: 'B2: Ảnh Flow', desc: 'giữ kịch bản, tạo lại ảnh và mọi video cảnh' },
  { value: 'VIDEO', label: 'B3: Video (cảnh thiếu)', desc: 'chỉ tạo các video cảnh còn thiếu' },
  { value: 'VIDEO_1', label: 'B3: Tạo lại cảnh 1', desc: 'chỉ tạo lại video cảnh 1' },
  { value: 'VIDEO_2', label: 'B3: Tạo lại cảnh 2', desc: 'chỉ tạo lại video cảnh 2' },
  { value: 'VIDEO_3', label: 'B3: Tạo lại cảnh 3', desc: 'chỉ tạo lại video cảnh 3' },
  { value: 'VIDEO_BROLL', label: 'B3: Tạo lại B-roll', desc: 'chỉ tạo lại 2 video B-roll' },
  { value: 'VIDEO_ALL', label: 'B3: Làm lại mọi video', desc: 'xoá mọi video cảnh, tạo lại hết' },
  { value: 'STITCH', label: 'B4: Ghép lại', desc: 'chỉ ghép lại video cuối' }
];

withReviewerModels(ReviewFeature);

module.exports = { ReviewFeature, STEPS, RERUN_OPTIONS, VIDEO_OPTIONS };
