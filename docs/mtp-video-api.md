# MTP Video Studio — REST API v1

Bản tóm tắt tài liệu API của MTP Video Studio và cách tool này dùng nó.

- Nguồn: <https://studio.mtpbox.site/api-docs> và `GET https://studio.mtpbox.site/v1/models`
- Cập nhật lần cuối: **31/12/2026**. Model và giá có thể đổi bất cứ lúc nào, bản đúng nhất luôn là `GET /v1/models`.

## 1. Địa chỉ và xác thực

- Base URL: `https://studio.mtpbox.site/v1`
- Tạo key tại studio.mtpbox.site → **🔑 API Key**, dạng `mtp_live_...`. Gửi bằng 1 trong 2 header:
  - `Authorization: Bearer mtp_live_...` (khuyên dùng, tool dùng cách này)
  - `X-API-Key: mtp_live_...`
- Giới hạn: 15 lệnh tạo / phút. Số luồng song song mặc định: trang tài liệu ghi 10, `GET /v1/models` trả
  `default_max_concurrency: 15`. Mức của từng tài khoản xem ở `GET /v1/account`.
- Giá API bằng giá web: 10đ = 1 Credit, dùng chung ví.

## 2. Endpoint

| Endpoint | Chức năng |
|---|---|
| `GET /account` | Số dư VNĐ / Credits, số luồng tối đa, số tác vụ đang chạy |
| `GET /models` | Danh sách model và giá hiện hành (không cần key) |
| `POST /uploads` | Tải tệp tham chiếu (`multipart/form-data`, trường `file`), trả `url: "mtp_file_..."`, hiệu lực 24 giờ |
| `POST /generations` | Gửi lệnh tạo video / ảnh, trả ngay `id` và `poll_url` |
| `GET /generations/{id}` | Tiến độ, nên gọi mỗi 8–10 giây. `completed` thì có `output_url` và `download_url` |
| `GET /generations` | 20–50 tác vụ gần nhất (`?limit=20&status=running\|completed\|failed`) |
| `GET /media/{id}` | Tải file MP4 / PNG (link `output_url` đã ký 24 giờ, hoặc gửi kèm key) |

Giới hạn tệp tải lên: ảnh ≤ 10 MB; video MP4 / MOV / WEBM ≤ 20 MB; âm thanh MP3 / WAV / M4A / OGG / FLAC ≤ 30 MB.

## 3. Model và giá

Cột **Tool**: ✅ = đang có trong ô chọn Model của tool.

### Muse 2

| Model | Tool | Độ dài (giây) | Độ phân giải | Tham chiếu tối đa (ảnh / video / âm thanh) | Credits / video |
|---|---|---|---|---|---|
| `muse-2` (mặc định) | ✅ | 5, 8, 10, 15, 20, 25, 30 | 720p | 20 / 5 / 5 | 5s: 25 · 8–10s: 30 · 15–20s: 45 · 25–30s: 55 |
| `muse-2-turbo` | ✅ | `"auto"`, 5, 8, 10, 15, 20, 25, 30 | 720p, 1080p | 20 / 5 / 5 | auto, 5–10s: 30 · 15–20s: 45 · 25–30s: 55 |
| `muse-2-pro` (SV 2) | ✅ | 5, 8, 10, 15, 20, 25, 30 | 720p | 20 / 5 / 5 | 5s: 20 · 8–10s: 30 · 15–20s: 45 · 25–30s: 55 |
| `muse-2-sv3` (SV 3) | | 5, 10, 15, 20, 30 | 720p | 10 / 3 / 3, tổng ≤ 10 tệp | 5s: 25 · 10s: 35 · 15s: 45 · 20s: 50 · 30s: 65 |
| `muse-2-vip` (SV 4) | | 5, 8, 10, 15, 20, 25, 30 | 720p, 1080p, 2k, 4k (đồng giá) | 10 / 5 / 5, tổng ≤ 10 tệp | 5s: 30 · 8s: 35 · 10s: 40 · 15s: 55 · 20s: 75 · 25s: 90 · 30s: 100 |
| `muse-2-sv5` (SV 5, ~2 phút) | ✅ | 5–30 (từng giây) | 720p | 15 / 3 / 3 | 5s: 20 · 8s: 25 · 10s: 30 · 15s: 40 · 20s: 50 · 25s: 55 · 30s: 60 |

- `muse-2` tự chọn máy chủ: 5–15 giây với ≤ 2 ảnh chạy SV 1 (nhanh, MTP công bố tỷ lệ ra video 99%); 20–30 giây, hoặc từ 3 ảnh,
  hoặc có video / âm thanh thì chuyển sang SV 2.
- `muse-2-sv1` ép chạy SV 1 ở mọi độ dài: 5s: 25 · 8–10s: 30 · 15s: 45 · 20s: 75 · 25s: 95 · 30s: 115. Model này có trong
  tài liệu nhưng không có mục riêng trong `GET /models`.
- Với `muse-2` và `muse-2-turbo`, `duration` từ 15 giây trở lên (hoặc auto) là mức **tối đa**: video thật có thể ngắn hơn
  (khoảng 10–20 giây) và không được hoàn Credits.

### Veo, Gemini Omni, Grok

| Model | Tool | Độ dài (giây) | Độ phân giải | Ảnh tối đa | Credits / video |
|---|---|---|---|---|---|
| `veo-3-lite` (SV 1) | ✅ | 5, 8, 10 | 720p | 1 | 25 |
| `veo-3.1` (SV 2) | ✅ | 4, 6, 8 | 720p | 3 | 45 |
| `veo-3.1-fast` (SV 3, ~2,5 phút) | | 4, 6, 8 | 720p | 3 | 75 |
| `gemini-omni-sv1` (SV 1) | | 3, 5, 8, 10, 15 | 720p | 3 | 70 |
| `gemini-omni-1.2` (SV 2, ~1–1,5 phút) | ✅ | 3–15 (từng giây) | 720p, 1080p | 5 | 720p: 90 · 1080p: 110 |
| `grok-1.5` | ✅ | 6, 8, 10, 15 | 720p, 1080p | 5 | 720p: 45 · 1080p: 55 |

### Minimax H3 và ảnh

| Model | Tool | Độ dài (giây) | Độ phân giải | Tham chiếu tối đa (ảnh / video / âm thanh) | Credits / lượt |
|---|---|---|---|---|---|
| `minimax-h3` | ✅ | 10 | 720p, 1080p | 2 ảnh (khung đầu + khung cuối) | 55 |
| `minimax-h3-multi` | | 4, 5, 6, 8, 10, 12, 15 | 720p, 1080p | 9 / 3 / 3 | 145 |
| `minimax-h3-ref` | | 2–8 (từng giây) | 720p, 1080p | 8 / 3 / 3 | 200 |
| `minimax-h3-lipsync` | | theo file âm thanh: tới 60s (1080p: tới 30s) | 720p, 1080p, 2k, 4k | đúng 1 ảnh mặt + 1 âm thanh MP3 / WAV | 230 |
| `muse-image` (ảnh) | | — | — | có nhận ảnh tham chiếu | 10 |

### Tỉ lệ khung hình

| Model | Tỉ lệ |
|---|---|
| Muse 2 (trừ SV 5) | 16:9, 9:16, 1:1, 4:3, 3:4, 21:9 |
| `muse-2-sv5`, `minimax-h3`, `minimax-h3-multi`, `minimax-h3-ref` | 16:9, 9:16, 1:1, 4:3, 3:4 |
| `minimax-h3-lipsync` | auto (theo ảnh) |
| `grok-1.5` | 16:9, 9:16, 1:1 |
| Gemini Omni, Veo | 16:9, 9:16 |
| `muse-image` | 16:9, 9:16, 1:1, 4:3, 3:4, 3:2, 2:3 |

## 4. Tham số `POST /generations`

| Trường | Kiểu | Mô tả |
|---|---|---|
| `model` | string | Mặc định `muse-2` |
| `prompt` | string | **Bắt buộc** (tùy chọn với `minimax-h3-lipsync`), tối đa 8.000 ký tự. Gọi tệp bằng `@Ảnh 1`, `@Video 1`, `@Âm thanh 1` theo thứ tự đã truyền |
| `duration` | number / string | Số giây, theo bảng model |
| `aspect_ratio` | string | Theo bảng tỉ lệ |
| `resolution` | string | `720p`, `1080p`, `2k`, `4k` theo bảng model |
| `image_url` | string | Ảnh khung đầu: link `https://`, Base64 Data URL hoặc `mtp_file_...` |
| `last_frame_url` | string | Ảnh khung cuối, dùng cùng `image_url` |
| `reference_images` | string[] | Ảnh tham chiếu (tên khác: `image_urls`) |
| `image_mode` | string | Cho `gemini-omni-1.2`, `veo-3.1`, `grok-1.5`. `auto` (mặc định); `ref` / `reference` = ảnh tham chiếu nhân vật, bối cảnh; `i2v` / `frames` = khung đầu / đầu–cuối. Với Omni 1.2 và Veo 3.1, chỉ gửi `reference_images` mà không có `image_url` thì API tự hiểu là `ref` |
| `ref_type` | string | Chỉ `muse-2`: `image` (phong cách), `face` (giữ mặt), `product` (giữ sản phẩm / logo) |
| `video_urls` | string[] | Video tham chiếu cho Muse 2, `minimax-h3-multi`, `minimax-h3-ref` (tên khác: `video_url`) |
| `audio_urls` | string[] | Âm thanh tham chiếu cho Muse 2 và Minimax H3 đa tệp / tham chiếu / khớp môi (tên khác: `audio_url`). Bắt buộc 1 tệp với `minimax-h3-lipsync` |
| `audio_mode` | string | Chỉ `minimax-h3-multi`: `native` (mặc định), `lock_source` (nhép môi theo âm thanh gốc), `remix_source`, `reference_only` (lấy màu giọng). Dùng `drive_audio_url` hoặc tệp đầu của `audio_urls` |
| `video_rhythm` | string | Đi kèm `audio_mode`: `"auto"` để bám nhịp video mẫu |
| `negative_prompt` | string | Muse 2: thứ cần tránh, tối đa 1.000 ký tự |
| `style` | string | Muse 2: phong cách, tối đa 500 ký tự |

Ví dụ:

```bash
curl -s -X POST https://studio.mtpbox.site/v1/generations \
  -H "Authorization: Bearer mtp_live_KEY_CUA_BAN" \
  -H "Content-Type: application/json" \
  -d '{
    "model": "muse-2",
    "prompt": "Người mẫu cầm @Ảnh 1 giới thiệu sản phẩm",
    "duration": 10,
    "aspect_ratio": "9:16",
    "reference_images": ["mtp_file_..."],
    "ref_type": "product"
  }'
```

Các trường trả về thấy trong code mẫu của MTP:

- Lệnh tạo: `ok`, `id`, `cost_credits`, `balance_credits`, `error`.
- Tiến độ: `status` (`queued` / `running` / `completed` / `failed`), `progress`, `download_url`, `output_url`, `error`, `refunded`.

## 5. Mã lỗi

| HTTP | Ý nghĩa theo tài liệu | Tool xử lý |
|---|---|---|
| 200 | Thành công | Đọc `status` |
| 400 | Sai tham số, không trừ tiền | Báo lỗi và dừng; riêng lỗi prompt quá dài thì rút gọn rồi gửi lại |
| 401 / 403 | Key sai, đã thu hồi hoặc tài khoản bị khóa | Báo lỗi và dừng |
| 402 | Không đủ số dư | Báo lỗi và dừng; nếu nội dung báo bảo trì / quá tải / thử lại thì chờ rồi gửi lại |
| 429 | Chạm giới hạn luồng hoặc 15 lệnh / phút | Chờ 15 giây rồi gửi lại |
| 502 / 503 | Máy chủ AI bận, đã hoàn 100% Credits (`refunded: true`) | Chờ 10 giây rồi gửi lại |

Chính sách: tác vụ lỗi được tự động hoàn 100% Credits; Credits không hết hạn và không đổi lại thành tiền mặt; link tải chỉ
giữ 24 giờ nên cần tải về ngay khi xong (tool đã làm việc này).

## 6. Tool đang dùng tới đâu

Khai báo model ở `MTP_MODELS` trong [mtp/mtpVideo.js](../mtp/mtpVideo.js). So với API hiện tại:

| Phần | API hỗ trợ | Tool hiện tại |
|---|---|---|
| Model | 16 model video trong `GET /models` | 9 model có dấu ✅ |
| Độ dài | Muse 2 tới 30 giây | Tối đa 15 giây |
| `gemini-omni-1.2` | Từng giây 3–15, 5 ảnh | Các mốc 3 / 5 / 8 / 10 / 15, 3 ảnh tham chiếu |
| `muse-2-sv5` | Từng giây 5–30, 15 ảnh | Các mốc 5 / 8 / 10 / 15, khung đầu + tối đa 14 ảnh tham chiếu |
| `veo-3.1`, `grok-1.5` | Ảnh tham chiếu qua `image_mode: "ref"` (3 và 5 ảnh) | Chỉ gửi khung đầu, không gửi ảnh sản phẩm |
| Tham số khác | `last_frame_url`, `image_mode`, `video_urls`, `audio_urls`, `audio_mode`, `negative_prompt`, `style` | Chưa gửi |

Các trường tool đang gửi: `model`, `prompt`, `duration`, `aspect_ratio` (mặc định 9:16), `resolution` (model có nhiều lựa chọn),
`image_url` (khung đầu), `reference_images` (ảnh sản phẩm) và `ref_type: "product"` (chỉ `muse-2`).
