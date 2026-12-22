// Nhận video Muse trong trang thật (Playwright + trang Muse giả): Muse trả nhiều tin nhắn chữ + 1 video, vẽ lại cả khung
// chat mỗi khi có tin nhắn mới (đánh dấu trên phần tử cũ mất theo), nhắc lại prompt / mã sau video, video chưa tải sẵn.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFileSync } = require('child_process');
const { chromium } = require('playwright');
const ffmpeg = require('ffmpeg-static');
const { MuseSession } = require('../muse/muse');

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'st-detect-'));
const OLD = path.join(tmp, 'old.mp4'); // video của cảnh trước, đã có sẵn trong khung chat
const NEW = path.join(tmp, 'new.mp4'); // video Muse vừa tạo cho cảnh này
const makeVideo = (file, src, seconds) => execFileSync(ffmpeg, ['-y', '-loglevel', 'error', '-f', 'lavfi', '-i', `${src}=size=288x512:rate=24`, '-t', String(seconds), '-c:v', 'libx264', '-pix_fmt', 'yuv420p', file]);

const PAGE = `<!doctype html><html><head><meta charset="utf-8"></head><body>
<div id="side"><div>Side chats</div><div id="preview"></div></div>
<main><div id="chat"></div><form onsubmit="return false"><textarea placeholder="Nhắn tin cho Muse"></textarea></form></main>
<script>
  const chat = document.getElementById('chat');
  const ta = document.querySelector('textarea');
  window.msgs = [];
  // Muse vẽ lại CẢ khung chat: mọi phần tử được tạo mới
  window.render = () => {
    chat.innerHTML = '';
    for (const m of msgs) {
      const d = document.createElement('div');
      d.className = 'msg ' + m.who;
      if (m.video) {
        const v = document.createElement('video');
        v.preload = m.preload || 'metadata';
        v.src = m.video;
        v.style.cssText = 'width:288px;height:512px;display:block';
        d.appendChild(v);
      } else if (m.wrap) {
        // Thẻ xem trước video: chỉ dựng <video> trong hộp thoại khi bấm vào
        const w = document.createElement('div');
        w.setAttribute('role', 'button');
        w.setAttribute('data-hatch-video-wrapper', 'true');
        w.style.cssText = 'width:288px;height:512px;background:#333';
        w.onclick = () => {
          const dlg = document.createElement('div');
          dlg.setAttribute('role', 'dialog');
          const v = document.createElement('video');
          v.preload = 'none';
          v.src = m.wrap;
          dlg.appendChild(v);
          document.body.appendChild(dlg);
        };
        d.appendChild(w);
      } else {
        const p = document.createElement('p');
        p.textContent = m.text;
        d.appendChild(p);
      }
      chat.appendChild(d);
    }
  };
  ta.addEventListener('keydown', e => {
    if (e.key !== 'Enter') return;
    e.preventDefault();
    const text = ta.value;
    ta.value = '';
    msgs.push({ who: 'user', text });
    render();
    if (window.onSent) window.onSent(text);
  });
</script></body></html>`;

let browser;
test.before(async () => {
  makeVideo(OLD, 'testsrc', 3);
  makeVideo(NEW, 'testsrc2', 3);
  browser = await chromium.launch();
});
test.after(async () => {
  if (browser) await browser.close();
  fs.rmSync(tmp, { recursive: true, force: true });
});

// Trang Muse giả, đã có sẵn cảnh trước (tin nhắn + video cũ). script(sent) chạy trong trang sau khi gửi tin nhắn.
async function museSession(script) {
  const context = await browser.newContext({ viewport: { width: 1440, height: 900 } });
  const page = await context.newPage();
  await page.route('https://muse.test/**', route => {
    const url = route.request().url();
    if (url.endsWith('/old.mp4')) return route.fulfill({ body: fs.readFileSync(OLD), contentType: 'video/mp4' });
    if (url.endsWith('/new.mp4')) return route.fulfill({ body: fs.readFileSync(NEW), contentType: 'video/mp4' });
    return route.fulfill({ body: PAGE, contentType: 'text/html; charset=utf-8' });
  });
  await page.goto('https://muse.test/');
  await page.evaluate(() => {
    msgs.push({ who: 'user', text: '[Cảnh 1/3] Ảnh đính kèm khung_hinh_dau ... cảnh trước' }, { who: 'muse', text: 'Xong cảnh 1' }, { who: 'muse', video: '/old.mp4' });
    render();
  });
  await page.evaluate(src => { window.onSent = new Function('sent', src); }, script);
  const s = new MuseSession({ name: 'test', cookie: '' }, { headless: true });
  s.context = context;
  s.page = page;
  return s;
}

const PROMPT = '[Cảnh 2/3] Ảnh đính kèm khung_hinh_dau là khung hình đầu đã có sẵn của video. ' + 'Mô tả cảnh rất dài. '.repeat(60) + 'Không hỏi lại: tạo luôn video.';

function gen(s, extra = {}) {
  const out = fs.mkdtempSync(path.join(tmp, 'out-'));
  const logs = [];
  return s.generate({ prompt: PROMPT, images: [], outDir: out, fileBase: 'video_2', timeoutMs: 20000, pollMs: 200, log: m => logs.push(m), ...extra })
    .then(r => ({ ...r, logs }), e => { e.logs = logs; throw e; });
}

test('Muse trả nhiều tin nhắn chữ + 1 video, vẽ lại khung chat mỗi tin nhắn, nhắc lại prompt sau video → vẫn nhận đúng video mới', async () => {
  const s = await museSession(`
    const steps = [
      () => msgs.push({ who: 'muse', text: 'Mình nhận được yêu cầu, đang tạo video cảnh 2…' }),
      () => msgs.push({ who: 'muse', text: 'Đang dựng khung hình đầu theo ảnh bạn gửi.' }),
      () => msgs.push({ who: 'muse', video: '/new.mp4', preload: 'none' }),
      () => msgs.push({ who: 'muse', text: sent }), // Muse nhắc lại NGUYÊN prompt (kèm mã) sau video
      () => msgs.push({ who: 'muse', text: 'Cảnh 2 xong rồi nhé. Bạn muốn mình làm tiếp cảnh 3 không?' })
    ];
    steps.forEach((f, i) => setTimeout(() => { f(); render(); }, 300 * (i + 1)));
    for (let k = 0; k < 20; k++) setTimeout(render, 2000 + k * 250); // Muse tiếp tục vẽ lại khung chat
  `);
  const r = await gen(s);
  assert.deepStrictEqual(fs.readFileSync(r.file), fs.readFileSync(NEW), 'lưu đúng video mới, không phải video cảnh trước');
});

test('Video chỉ hiện dạng thẻ xem trước (không ảnh poster) → bấm mở, lấy video trong hộp thoại', async () => {
  const s = await museSession(`
    setTimeout(() => { msgs.push({ who: 'muse', text: 'Đây là video cảnh 2:' }); render(); }, 300);
    setTimeout(() => { msgs.push({ who: 'muse', wrap: '/new.mp4' }); render(); }, 600);
    setTimeout(() => { msgs.push({ who: 'muse', text: 'Chúc bạn bán đắt hàng!' }); render(); }, 900);
  `);
  const r = await gen(s);
  assert.deepStrictEqual(fs.readFileSync(r.file), fs.readFileSync(NEW));
});

test('Mã của tin nhắn xuất hiện ở chỗ khác (ô xem trước bên cạnh) → không lấy nhầm làm mốc', async () => {
  const s = await museSession(`
    // Ô xem trước tin nhắn cuối ở thanh bên (nằm TRƯỚC khung chat): có mã nhưng không có phần đầu prompt
    document.getElementById('preview').textContent = '… ' + sent.slice(-50);
    setTimeout(() => { msgs.push({ who: 'muse', text: 'Đang tạo video…' }); render(); }, 300);
    setTimeout(() => { msgs.push({ who: 'muse', video: '/new.mp4' }); render(); }, 1500);
  `);
  const r = await gen(s);
  assert.deepStrictEqual(fs.readFileSync(r.file), fs.readFileSync(NEW), 'mốc sai thì đã lấy video cũ của cảnh trước');
});

test('Muse chỉ trả chữ, không có video → hết giờ báo timeout, lưu ảnh + HTML để kiểm tra', async () => {
  const s = await museSession(`
    setTimeout(() => { msgs.push({ who: 'muse', text: 'Đây là video cảnh 2 của bạn!' }); render(); }, 300);
  `);
  const debugDir = path.join(tmp, '_debug');
  await assert.rejects(gen(s, { timeoutMs: 2500, debugDir, debugName: 'sp1_canh2' }), e => e.museKind === 'timeout');
  const files = fs.readdirSync(debugDir);
  assert.ok(files.some(f => /sp1_canh2.*\.png$/.test(f)), 'có ảnh chụp màn hình');
  assert.ok(files.some(f => /sp1_canh2.*\.html$/.test(f)), 'có HTML trang');
  const info = JSON.parse(fs.readFileSync(path.join(debugDir, files.find(f => f.endsWith('.json'))), 'utf8'));
  assert.strictEqual(info.anchor, true, 'vẫn tìm thấy tin nhắn đã gửi');
});
