# Super Tool — Video Sale + Video Review

Gộp **tool-ai-sale** và **tool-ai-review** vào 1 ứng dụng, video tạo bằng **Muse AI nhiều tài khoản** (cách của multi-muse-ai).

| Tính năng | Các bước |
|---|---|
| **Video Sale** | Content (ChatGPT) → Ảnh nhân vật (Google Flow) → Motion (ChatGPT) → 3 video cảnh (Muse AI) → Ghép |
| **Video Review** | Kịch bản 3 cảnh + B-roll (ChatGPT) → Ảnh (Google Flow) → Video cảnh (Muse AI) → Ghép UGC |

- ChatGPT và Google Flow chạy qua Chrome Extension **Super Tool Bridge**, mỗi job một cửa sổ riêng không chiếm focus (chạy nền).
- Video do server tạo trực tiếp trên muse.ai bằng Playwright (ẩn), mỗi sản phẩm một tài khoản Muse.
- **Chạy được cả 2 tính năng cùng lúc.** Trong mỗi tính năng: mỗi bước chỉ 1 sản phẩm một lúc, các sản phẩm **gối đầu** nhau
  (sản phẩm sau viết content/làm ảnh trong lúc sản phẩm trước đang làm video). `Cài đặt → Số sản phẩm gối đầu = 0` để chạy tuần tự hẳn.
- Mỗi sản phẩm hiện các bước + % tiến trình; làm dở thì chạy lại tiếp từ bước dang dở (kết quả lưu trên đĩa).

## Cài đặt lần đầu

1. Cài Node.js 20+.
2. Chạy `setup_chrome.bat` (1 lần mỗi máy): chọn profile Chrome đã đăng nhập ChatGPT + Google Flow, thêm cờ để cửa sổ bị che vẫn chạy.
3. Chrome → `chrome://extensions` → bật *Developer mode* → **Load unpacked** → chọn thư mục `super-tool/chrome_extension`.
   Nên **tắt** extension cũ của tool-ai-sale và tool-ai-review.
4. Chạy `start_tool.bat` (lần đầu tự `npm install` và tải Chromium cho Playwright). Dashboard: http://localhost:3300

## Tài khoản Muse

Tab **Tài khoản Muse**:
- **Đăng nhập tài khoản mới**: mở cửa sổ muse.ai, bạn tự đăng nhập, tool lưu cookie. Hoặc **Thêm bằng cookie**, hoặc **Nhập từ multi-muse-ai**.
- Mỗi tài khoản hiện: còn dùng được không, % hạn mức tuần đã dùng, ngày đặt lại, số video đã làm trong tuần, lịch sử.
- Trước khi làm video tool kiểm tra tài khoản còn vào được Muse; tài khoản bị đăng xuất → chuyển tài khoản khác và báo lỗi tài khoản đó.
- **Tái sử dụng**: tài khoản hết hạn mức tuần bị tạm khoá tới ngày đặt lại; cứ 20 phút tool kiểm tra, tới ngày thì tự kiểm tra lại và dùng tiếp.
  Tài khoản bị "không hỗ trợ quốc gia" khoá tới khi bạn bấm **Bỏ khoá**. Cookie hết hạn → **Đăng nhập lại**.
- Video Sale và Video Review chạy cùng lúc luôn dùng 2 tài khoản khác nhau.

## Lỗi khi tạo video → dừng

Bất kỳ lỗi nào ở bước video Muse (hết hạn mức, không hỗ trợ quốc gia, cookie hết hạn, Muse từ chối, quá thời gian, video hỏng,
hết tài khoản dùng được…) → **không thử lại**, dừng tính năng đó, hiện cảnh báo trên Dashboard + thông báo Windows.
Tính năng còn lại vẫn chạy bình thường. Các bước ChatGPT/Flow vẫn được thử lại theo `Số lần thử lại mỗi bước`.

## Thư mục

| | Video Sale | Video Review |
|---|---|---|
| Đầu vào | `input/sale/content` + `input/sale/product` (ghép cặp theo tên file) | `input/review` (mỗi thư mục con hoặc mỗi ảnh = 1 sản phẩm) |
| Kết quả | `output/sale/<sản phẩm>/` | `output/review/<sản phẩm>/`, video cuối gom vào `output/review/_VIDEO_TONG_HOP` |

Cài đặt: `config/settings.json` (sửa trong tab **Cài đặt**). Nhật ký: `logs/`, và `run.log` trong thư mục từng sản phẩm.
Ảnh chụp màn hình khi job Chrome lỗi: `output/<tính năng>/_debug/`.

## Cấu trúc mã

```
server.js                 HTTP + WebSocket (extension, dashboard), API
core/                     featureRunner (gối đầu, dừng/tạm dừng), stepFeature (bước + %), extensionBridge (ACK/đánh thức), logger, notify
features/sale/            Video Sale (prompt, ghép cặp file, ghép video)
features/review/          Video Review (prompt kịch bản, B-roll, ghép UGC)
muse/                     muse.js (Playwright), accountPool.js (nhiều tài khoản, hạn mức tuần, khoá/tái sử dụng), museVideo.js, museErrors.js
chrome_extension/         Super Tool Bridge (background gộp + content script của 2 tool)
tests/                    npm test
```
