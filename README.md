# Super Tool TikTok — Video Sale + Video Review

Gộp **tool-ai-sale** và **tool-ai-review** vào 1 ứng dụng. Video tạo bằng **Muse AI nhiều tài khoản** (cách của multi-muse-ai)
hoặc bằng **Google Flow (Veo)** như tool cũ: chọn riêng cho từng tính năng.

| Tính năng | Các bước |
|---|---|
| **Video Sale** | Content (ChatGPT) → Ảnh nhân vật (Google Flow) → Motion (ChatGPT) → 3 video cảnh (Muse AI / Google Flow) → Ghép |
| **Video Review** | Kịch bản 3 cảnh + B-roll (ChatGPT) → Ảnh (Google Flow) → Video cảnh (Muse AI / Google Flow) → Ghép UGC |

- ChatGPT và Google Flow chạy qua Chrome Extension **Super Tool TikTok Bridge**, mỗi job một cửa sổ riêng không chiếm focus (chạy nền).
- Video Muse do server tạo trực tiếp trên muse.ai bằng Playwright (ẩn), mỗi sản phẩm một tài khoản Muse.
  Video Google Flow chạy qua extension như tool cũ.
- **Chạy được cả 2 tính năng cùng lúc.** Trong mỗi tính năng các sản phẩm **gối đầu** nhau (sản phẩm sau viết content/làm ảnh
  trong lúc sản phẩm trước đang làm video). `Cài đặt → Số sản phẩm gối đầu` = N → làm cùng lúc tối đa N + 1 sản phẩm (N từ 0 đến 9;
  0 = tuần tự hẳn). Các bước ChatGPT / tạo ảnh / ghép: mỗi bước 1 sản phẩm một lúc.
- **Video Muse chạy song song:** mọi sản phẩm gối đầu tới bước video đều tạo video **cùng lúc**, mỗi sản phẩm 1 tài khoản Muse
  riêng (3 cảnh của 1 sản phẩm làm trên cùng tài khoản đó). Nhiều sản phẩm hơn số tài khoản rảnh → sản phẩm sau **chờ**, có tài
  khoản được trả là lấy ngay (chờ trước được trước); thẻ sản phẩm hiện *chờ tài khoản Muse rảnh*. Video Google Flow vẫn 1 sản phẩm một lúc.
- Mỗi sản phẩm hiện các bước + % tiến trình; làm dở thì chạy lại tiếp từ bước dang dở (kết quả lưu trên đĩa).

## Cài đặt lần đầu

1. Cài Node.js 20+.
2. Chạy `setup_chrome.bat` (1 lần mỗi máy): chọn profile Chrome đã đăng nhập ChatGPT + Google Flow, thêm cờ để cửa sổ bị che vẫn chạy.
3. Chrome → `chrome://extensions` → bật *Developer mode* → **Load unpacked** → chọn thư mục `super-tool-tiktok/chrome_extension`.
   Nên **tắt** extension cũ của tool-ai-sale và tool-ai-review.
4. Chạy `start_tool.bat` (lần đầu tự `npm install` và tải Chromium cho Playwright). Dashboard: http://localhost:3300

## Chọn công cụ tạo video

Ô **🎬 Tạo video bằng** ở đầu tab Video Sale / Video Review (hoặc tab Cài đặt). Chỉ đổi được khi tính năng đang nghỉ;
mỗi lượt chạy giữ nguyên công cụ đã chọn lúc bấm Chạy.

| Tính năng | Lựa chọn | Ghi chú |
|---|---|---|
| Video Sale | **Muse AI** (mặc định) | 10 giây/clip, cần tài khoản Muse |
| | **Google Flow (Veo)** | 8 giây/clip, 3 cảnh trong cùng dự án Flow từ ảnh nhân vật, chọn model Veo. Không cần tài khoản Muse |
| | **MTP Video API** | Qua API MTP Video Studio (trừ Credits), 3 cảnh gửi cùng lúc. Cần API key |
| Video Review | **Flow tạo ảnh + Muse AI tạo video** (mặc định) | 10 giây/cảnh, 1 ảnh base dùng chung 3 cảnh thoại |
| | **Google Flow tạo ảnh + video** | 8 giây/cảnh, mỗi cảnh 1 ảnh riêng, chọn model Veo. Không cần tài khoản Muse |
| | **Flow tạo ảnh + MTP Video API tạo video** | 1 ảnh base dùng chung 3 cảnh thoại, các cảnh gửi cùng lúc qua API. Cần API key |

Độ dài lời thoại ChatGPT viết tự chỉnh theo độ dài clip của công cụ đã chọn.

**Cài đặt Google Flow** (cạnh ô chọn, khớp bảng cài đặt video của Flow):

| Cài đặt | Giá trị | Ghi chú |
|---|---|---|
| Model | Veo 3.1 - Lite, Omni 1.2 Flash | Flow đổi model thì sửa danh sách `available_video_models` (Sale) / `available_models` (Review) trong `config/settings.json` |
| Chế độ | Khung hình / Thành phần | Khung hình: ảnh làm khung bắt đầu. Thành phần: ảnh đính kèm làm thành phần |
| Độ phân giải | 720p / 360p | Chỉ hiện với model có lựa chọn này (Omni) |
| Độ dài | số giây | Chỉ hiện với Omni; Veo 3.1 - Lite luôn 8 giây. Flow chỉ cho trong khoảng của thanh trượt, ngoài khoảng thì lấy mức gần nhất và ghi cảnh báo vào log |

Tỉ lệ luôn 9:16 (theo ảnh, để ghép video không lệch) và số lượng luôn x1 (mỗi cảnh đúng 1 video).

**MTP Video API** (API bên thứ 3 [MTP Video Studio](https://studio.mtpbox.site/api-docs), dùng ví Credits trên web).
Endpoint, tham số, bảng model + giá và phần tool chưa dùng tới: [docs/mtp-video-api.md](docs/mtp-video-api.md).

- Cài đặt → **MTP Video API**: dán **API key** (`mtp_live_...`, tạo tại studio.mtpbox.site → 🔑 API Key), bấm
  **Kiểm tra kết nối** (xem số dư, không tốn Credits) rồi **Lưu cài đặt**. **Số video render cùng lúc** tính cho cả tool
  (Video Sale + Video Review); để 0 = tự động theo luồng tối đa của tài khoản. Tool cũng giữ giới hạn 15 lệnh tạo / phút của API.
- Cạnh ô chọn: **Model** (muse-2, muse-2-turbo, muse-2-pro, muse-2-sv5, gemini-omni-1.2, veo-3-lite, veo-3.1, grok-1.5, minimax-h3), **Độ dài** (tự làm tròn
  về độ dài model hỗ trợ, vd veo-3.1 tối đa 8 giây; lời thoại ChatGPT viết vừa độ dài này), **Độ phân giải** (model có 1080p).
  API còn các model khác (muse-2-vip, veo-3.1-fast, minimax-h3-multi…) và độ dài tới 30 giây; tool chưa đưa vào ô chọn.
- **Các cảnh render cùng lúc, không chờ nhau** (khác Muse / Flow): tải mọi ảnh lên MTP cùng lúc → gửi lệnh tạo cho cả 3 cảnh
  (Review: cả B-roll) ngay → cảnh nào xong tải về ngay, cảnh lỗi gửi lại riêng. Các sản phẩm gối đầu cũng render cùng lúc, quá
  số luồng thì cảnh sau chờ luồng trống. Thẻ sản phẩm hiện tiến độ từng cảnh (vd *Cảnh 1/3: render 60% · Cảnh 2/3: xếp hàng*).
- Mỗi cảnh: ảnh khung đầu (ảnh Flow của B2) + ảnh sản phẩm gốc làm ảnh tham chiếu `@Ảnh 1` (chỉ với model nhận ảnh tham
  chiếu: các model muse-2, gemini-omni-1.2) + **prompt gọn riêng cho MTP** (`mtp/mtpPrompt.js`). MTP giới hạn prompt
  8.000 ký tự kể cả thẻ tệp tham chiếu nó tự gắn, nên tin nhắn Muse (11-15 nghìn ký tự) không dùng được. Prompt MTP tối đa
  ~6.000 ký tự: khung đầu + tỉ lệ + thời lượng, mô tả cảnh của ChatGPT (dài thì bỏ bớt câu tả người / bối cảnh / sản phẩm và
  câu luật trùng, luôn giữ các mốc thời gian và lời thoại), rồi lời thoại nguyên văn + luật ngắn (giữ sản phẩm, giọng, không
  logo / chữ). MTP vẫn báo "Mô tả quá dài" → tự rút còn ~70% và gửi lại. Tin nhắn Muse / Flow không đổi. Các phần khác của
  2 tính năng (kịch bản, ảnh Flow, ghép video) giữ nguyên.
- Tác vụ lỗi (MTP tự hoàn Credits) hoặc quá **Thời gian chờ 1 video** → gửi lại cảnh đó, tối đa 3 lần. Gặp 429 / máy chủ
  bận, hoặc MTP báo *tạm bảo trì / quá tải* (kể cả khi trả mã 402) → chờ rồi gửi lại. Sai key, hết Credits, sai tham số → lỗi tạo video, tính năng dừng (cảnh đang render vẫn được chờ
  xong và lưu). Bấm **Dừng** khi đang render: tool thôi chờ nhưng video trên MTP vẫn tính Credits.
- Mã: `mtp/mtpClient.js` (gọi API, giới hạn luồng), `mtp/mtpVideo.js` (tạo video các cảnh), `core/mtpVideoOptions.js`
  (lựa chọn dùng chung 2 tính năng).

## Tài khoản Muse

Tab **Tài khoản Muse**:
- **Đăng nhập tài khoản mới**: mở cửa sổ muse.ai, bạn tự đăng nhập, tool lưu cookie. Hoặc **Thêm bằng cookie**, hoặc **Nhập từ multi-muse-ai**.
- Mỗi tài khoản hiện: còn dùng được không, % hạn mức tuần đã dùng, ngày đặt lại, số video đã làm trong tuần, lịch sử.
- Trước khi làm video tool kiểm tra tài khoản còn vào được Muse; tài khoản bị đăng xuất → chuyển tài khoản khác và báo lỗi tài khoản đó.
- **Tái sử dụng**: tài khoản hết hạn mức tuần bị tạm khoá tới ngày đặt lại; cứ 20 phút tool kiểm tra, tới ngày thì tự kiểm tra lại và dùng tiếp.
  Tài khoản bị "không hỗ trợ quốc gia" khoá tới khi bạn bấm **Bỏ khoá**. Cookie hết hạn → **Đăng nhập lại**.
- Mỗi tài khoản chỉ làm cho 1 sản phẩm một lúc: các sản phẩm đang tạo video cùng lúc (gối đầu, cả Video Sale lẫn Video Review)
  luôn dùng các tài khoản khác nhau. Thẻ tài khoản đang bận hiện đang làm cho sản phẩm nào.

### Mạng cho Muse: VPN ngoài hoặc proxy có sẵn

Cài đặt → **Mạng cho Muse**:
- **VPN ngoài** (ExpressVPN, NordVPN… bật trên Windows): tool bỏ qua mọi proxy, Muse đi qua mạng của máy, mọi tài khoản dùng chung IP của VPN.
  Muốn chỉ Muse đi VPN còn ChatGPT/Flow giữ mạng thường: ExpressVPN → Cài đặt → **Split tunneling** → "Chỉ cho phép ứng dụng
  đã chọn dùng VPN" → thêm trình duyệt Muse của tool (đường dẫn hiện ngay dưới ô cài đặt, dạng
  `%LOCALAPPDATA%\ms-playwright\chromium-XXXX\chrome-win64\chrome.exe`).
- **Proxy có sẵn**: mỗi tài khoản một proxy riêng hoặc dùng proxy chung (xem bên dưới).
- **Quốc gia cho phép** (`muse_countries`, vd `US` hoặc `US, JP`): trước mỗi video tool xem Muse ra Internet từ nước nào.
  Sai nước / không có mạng (VPN chưa bật, VPN rớt, proxy sai nước) → **không gửi video cho Muse** (tránh bị Muse khoá vì
  "không hỗ trợ quốc gia"), tài khoản chuyển trạng thái *mạng sai quốc gia*, 1 phút sau tự thử lại. Ở chế độ VPN ngoài,
  lỗi này dừng tính năng và báo lỗi (đổi tài khoản không giúp gì vì mọi tài khoản cùng mạng); ở chế độ proxy, tool đổi sang tài khoản khác.

### Proxy cho từng tài khoản (đổi vùng thay cho VPN)

Muse không hỗ trợ một số quốc gia. Không cần bật VPN cho từng Chrome: mỗi tài khoản Muse chạy trong một phiên trình duyệt
riêng của tool, và **mỗi phiên đi Internet qua proxy riêng** — ChatGPT, Google Flow và cả máy tính không bị ảnh hưởng.

- **Proxy chung**: tab Cài đặt → `Proxy Muse mặc định` (`muse_proxy`) — dùng cho mọi tài khoản không đặt proxy riêng.
- **Proxy riêng**: nút **Proxy** trên thẻ tài khoản (để trống = dùng proxy chung, gõ `direct` = không proxy).
  Có thể nhập proxy ngay khi **Đăng nhập tài khoản mới** / **Thêm bằng cookie** — bước đăng nhập cũng đi qua proxy đó.
- Định dạng: `http://user:pass@host:port`, `https://…`, `socks5://host:port` (SOCKS không hỗ trợ user/pass), `host:port`, `host:port:user:pass`.
- Mỗi lần kiểm tra, thẻ tài khoản hiện **🌐 Muse thấy: quốc gia + IP** để biết proxy đổi vùng đúng chưa. Mật khẩu proxy luôn được che.
- Proxy hỏng → tài khoản chuyển trạng thái *proxy*, tool dùng tài khoản khác, 10 phút sau tự kiểm tra lại.
- Đổi proxy của tài khoản đang bị khoá "không hỗ trợ quốc gia" sẽ tự bỏ khoá và kiểm tra lại.
- Nên dùng proxy residential/ISP cố định (sticky) ở quốc gia Muse hỗ trợ (vd. Mỹ), mỗi tài khoản một IP riêng.
  Dịch vụ VPN có cổng HTTP/SOCKS5 cũng dùng được. Bật VPN cho cả máy thì mọi thứ (cả ChatGPT, Flow) đều đổi vùng.

## Prompt tạo ảnh nhân vật (nhiều prompt, chọn theo sản phẩm)

Cài đặt → **Prompt tạo ảnh nhân vật**: tạo nhiều prompt, mỗi prompt là 1 prompt **đầy đủ** (bối cảnh, nhân vật, trang phục,
ánh sáng, cách cầm sản phẩm…). **+ Thêm từ prompt gốc** tạo 1 prompt mới bắt đầu từ `config/image_prompt.txt` để sửa;
**Nhân bản** để làm biến thể.

- **Video Sale**: prompt được chọn **thay hẳn** prompt gửi Google Flow tạo ảnh nhân vật. Không chọn → prompt gốc.
- **Video Review**: prompt được chọn gửi cho ChatGPT làm mô tả nhân vật + bối cảnh **bắt buộc** khi viết kịch bản; ChatGPT
  viết prompt ảnh / video 3 cảnh theo đúng prompt đó (mỗi cảnh chỉ đổi tư thế, cử chỉ). Không chọn → ChatGPT tự viết như cũ.
- Mỗi tính năng có **Prompt ảnh nhân vật mặc định**: prompt gốc / 1 prompt / **xoay vòng** các prompt theo thứ tự sản phẩm.
- Thẻ sản phẩm có ô **Prompt ảnh** để chọn riêng. **Gán hàng loạt**: tích ô ở góc thẻ (Shift + bấm = chọn cả đoạn, hoặc
  **Chọn tất cả**) → chọn prompt trên thanh phía trên danh sách → **Gán cho N sản phẩm đã chọn**.
- Sản phẩm đã qua bước dùng prompt cần "Chạy lại từ…" để áp dụng prompt mới: Video Sale → **B2: Ảnh Flow**,
  Video Review → **B1: Kịch bản**. Mã chung ở `core/imagePromptLibrary.js`.

## Model nhân vật — Video Review (nhiều ảnh người mẫu, chọn theo sản phẩm)

Cài đặt → **Model nhân vật (Video Review)**: **+ Tải ảnh model** (chọn được nhiều ảnh một lần, PNG / JPG / WEBP), mỗi ảnh là
1 model, tên lấy theo tên file. Đổi tên (sửa ô tên rồi Enter), **Đổi ảnh**, **Xoá** được lưu ngay, không cần bấm Lưu cài đặt.
Ảnh lưu ở `uploads/reviewers/`.

- Ảnh model được gửi kèm (`ugc_ref_reviewer`) cho ChatGPT khi viết kịch bản (B1) và cho Google Flow khi tạo ảnh (B2) / video
  Flow, để giữ đúng 1 nhân vật xuyên suốt các cảnh. Video Muse lấy nhân vật từ ảnh base của B2.
- **Model nhân vật mặc định** (thẻ Video Review, bấm Lưu cài đặt): *ảnh người mẫu trong thư mục sản phẩm* (như cũ: file tên có
  `reviewer`, `mau`, `nguoimau`; không có thì không gửi ảnh người mẫu) / 1 model / **xoay vòng** các model theo thứ tự sản phẩm.
- Thẻ sản phẩm có ô **Model** (kèm ảnh nhỏ của model đang dùng): *Mặc định*, *Ảnh trong thư mục sản phẩm* (bỏ qua model mặc
  định), hoặc 1 model. **Gán hàng loạt**: tích ô ở góc thẻ → chọn trên thanh **Model nhân vật** → **Gán cho N sản phẩm đã chọn**.
- Xoá 1 model: sản phẩm đang chọn nó về *Mặc định*; nếu đó là model mặc định thì mặc định về *ảnh trong thư mục sản phẩm*.
- Sản phẩm đã có kịch bản cần **Chạy lại từ… → B1: Kịch bản** để áp dụng model mới (viết lại kịch bản, tạo lại ảnh và video).
- Cài đặt cũ **Dùng 1 người review cho mọi sản phẩm** + **Ảnh người review** được tự chuyển (1 lần, khi khởi động server) thành
  model "Người review chung" và đặt làm model mặc định: kết quả giống như trước. Mã ở `features/review/reviewerModels.js`.

## Lỗi khi tạo video

**Muse AI — tự đổi tài khoản:** tài khoản đang dùng bị lỗi (hết hạn mức, không hỗ trợ quốc gia, cookie hết hạn, proxy lỗi,
Muse từ chối, quá thời gian, video hỏng…) → ghi lỗi vào lịch sử tài khoản đó (khoá nếu hết lượt / sai quốc gia / cookie hỏng)
rồi **chuyển sang tài khoản tiếp theo** làm tiếp các cảnh còn thiếu (cảnh đã xong được giữ). Mỗi tài khoản chỉ thử 1 lần cho
mỗi sản phẩm. Tài khoản còn lại đang bận cho sản phẩm khác → chờ nó rảnh. Chỉ khi **đã thử hết tài khoản dùng được** mới dừng
tính năng, kèm danh sách lỗi của từng tài khoản. Riêng chế độ VPN ngoài mà VPN rớt / sai nước → dừng (mọi tài khoản chung mạng).

**Dừng khi đang có sản phẩm khác tạo video:** tính năng chuyển sang *Đang dừng…* — không bắt đầu sản phẩm / bước / cảnh mới,
các sản phẩm đang tạo video làm xong **cảnh đang dở** (video được lưu, không mất lượt Muse) rồi mới dừng hẳn. Muốn dừng ngay: bấm **Dừng**.

**Muse AI — nhận video:** mỗi tin nhắn gửi Muse có thêm 1 mã riêng ở cuối (vd `[#a1b2c3]`). Muse vẽ lại khung chat mỗi khi
có tin nhắn mới và hay nhắc lại prompt / mã trong câu trả lời, nên ở mỗi lần kiểm tra tool tìm lại tin nhắn mang mã đó (bản
đầu tiên, trong bong bóng có cả phần đầu prompt) rồi lấy video nằm sau nó. Video chưa tải (trình phát `preload="none"`, nằm
ngoài màn hình) được cho tải / cuộn tới; thẻ xem trước video được bấm mở. Muse ngừng trả lời 2 phút mà vẫn chưa nhận ra video,
hoặc hết giờ → lưu ảnh màn hình + HTML + mô tả các thẻ video vào `output/<tính năng>/_debug/` (tên file có sản phẩm, cảnh,
tài khoản) để kiểm tra.

**Google Flow:** lỗi ở bước video (vi phạm chính sách, quá tải, không lấy được video…) → không thử lại, dừng tính năng đó.

Khi dừng: cảnh báo trên Dashboard + thông báo Windows; clip làm xong trước lỗi vẫn giữ, chạy lại chỉ làm clip còn thiếu.
Tính năng còn lại vẫn chạy bình thường. Các bước ChatGPT/Flow tạo ảnh vẫn được thử lại theo `Số lần thử lại mỗi bước`.

## Thư mục

| | Video Sale | Video Review |
|---|---|---|
| Đầu vào | `input/sale/content` + `input/sale/product` (ghép cặp theo tên file) | `input/review` (mỗi thư mục con hoặc mỗi ảnh = 1 sản phẩm) |
| Kết quả | `output/sale/<sản phẩm>/` | `output/review/<sản phẩm>/`, video cuối gom vào `output/review/_VIDEO_TONG_HOP` |

Cài đặt: `config/settings.json` (sửa trong tab **Cài đặt**). Nhật ký: `logs/`, và `run.log` trong thư mục từng sản phẩm.
Ảnh chụp màn hình khi job Chrome lỗi, và ảnh + HTML trang Muse khi chưa nhận ra video: `output/<tính năng>/_debug/`.

## Cấu trúc mã

```
server.js                 HTTP + WebSocket (extension, dashboard), API
core/                     featureRunner (gối đầu, stage song song, dừng/tạm dừng/dừng khi xong việc dở), stepFeature (bước + %), extensionBridge (ACK/đánh thức), logger, notify
  videoEngines.js         CÔNG CỤ tạo video dùng chung (Muse AI, Google Flow) + điều kiện chạy của từng công cụ
  videoChoice.js          LÕI chọn công cụ tạo video cho mọi tính năng (đọc cài đặt, khoá theo lượt, kiểm tra, dừng khi lỗi, mô tả cho giao diện)
  flowVideoOptions.js     lựa chọn "Google Flow" dùng chung (model, chế độ, độ phân giải, độ dài)
chrome_extension/flow_video_settings.js   đặt chế độ / độ phân giải / độ dài trên bảng cài đặt video của Flow (Sale + Review dùng chung)
features/sale/            Video Sale (prompt, ghép cặp file, ghép video)
features/review/          Video Review (prompt kịch bản, B-roll, ghép UGC, reviewerModels.js: model nhân vật)
mtp/                      mtpClient.js (REST API MTP Video Studio), mtpVideo.js (tạo video các cảnh qua API), mtpPrompt.js (prompt gọn ≤ 8.000 ký tự)
muse/                     muse.js (Playwright), accountPool.js (nhiều tài khoản, hạn mức tuần, khoá/tái sử dụng), museVideo.js, museErrors.js
chrome_extension/         Super Tool TikTok Bridge (background gộp + content script của 2 tool)
docs/                     mtp-video-api.md (tóm tắt API MTP Video Studio)
tests/                    npm test
```

## Mở rộng: chọn công cụ tạo video là phần lõi

Ô **Tạo video bằng** không ghi cứng ở giao diện hay server: nó được vẽ từ khai báo `VIDEO_OPTIONS` của từng tính năng
(`core/videoChoice.js`). Server gửi các lựa chọn trong `/api/state`, đổi lựa chọn qua `POST /api/<tính năng>/video { id, model }`.

**Thêm 1 công cụ tạo video mới** (ví dụ Kling):
1. `core/videoEngines.js`: `registerEngine({ id: 'kling', label: 'Kling', needs: ['extension'], clipSeconds: 5 })`.
   `needs` là điều kiện kiểm tra khi bấm Chạy (`museAccount`, `extension`; thêm điều kiện mới ở `NEED_CHECKS`).
   `parallel: true` nếu công cụ tự giới hạn được số việc cùng lúc (như Muse: mỗi sản phẩm 1 tài khoản) → bước video của các
   sản phẩm gối đầu chạy cùng lúc; mặc định `false` = mỗi lúc 1 sản phẩm tạo video.
2. Trong tính năng muốn dùng: thêm 1 mục vào `VIDEO_OPTIONS`:
   `{ id: 'kling', engine: 'kling', label: 'Kling', hint: '5 giây/cảnh', model: { key, listKey, defaults }, settings: [...], run(product, runId) {...} }`.
   `settings` là các cài đặt riêng của công cụ (ô chọn / ô số, có thể chỉ hiện với 1 số model qua `showIf`): giao diện tự vẽ, server tự kiểm tra.
   `run()` tạo các clip còn thiếu của sản phẩm rồi lưu ra đĩa.

**Thêm 1 loại content mới** (tính năng mới): kế thừa `StepFeature`, khai báo `STEPS`, `STEP_STAGE`, `VIDEO_STEP`, `VIDEO_OPTIONS`;
trong `validateStart()` gọi `this.checkVideoReady()`, trong `startBatch()` gọi `this.lockVideoChoice()` trước `this.start()`,
và bước video gọi `this.runVideo(product, runId)`. Gối đầu, %, dừng khi lỗi tạo video, nhãn bước và ô chọn công cụ tự có.
