<p align="center">
  <img src="docs/assets/banner.png" alt="PaselSub — AI Subtitle & Dubbing Studio" width="100%" />
</p>

<p align="center">
  <strong>Studio phụ đề, dịch thuật AI và lồng tiếng video tự động — chạy thuần Python backend + React frontend.</strong>
</p>

<p align="center">
  <img src="https://img.shields.io/badge/version-1.0.0-E8B84B?style=flat-square&labelColor=181818" alt="Version" />
  <img src="https://img.shields.io/badge/Python-3.12+-3776AB?style=flat-square&logo=python&logoColor=white&labelColor=181818" alt="Python" />
  <img src="https://img.shields.io/badge/FastAPI-Backend-009688?style=flat-square&logo=fastapi&logoColor=white&labelColor=181818" alt="FastAPI" />
  <img src="https://img.shields.io/badge/React-19-61DAFB?style=flat-square&logo=react&logoColor=white&labelColor=181818" alt="React 19" />
  <img src="https://img.shields.io/badge/FFmpeg-Export-007808?style=flat-square&logo=ffmpeg&logoColor=white&labelColor=181818" alt="FFmpeg" />
  <img src="https://img.shields.io/badge/Platform-Windows-0078D6?style=flat-square&logo=windows&logoColor=white&labelColor=181818" alt="Windows" />
</p>

---

## Tổng quan

**PaselSub** là ứng dụng desktop/web hỗ trợ toàn bộ quy trình làm phụ đề và thuyết minh/lồng tiếng video tự động: từ nhận dạng giọng nói (ASR) hoặc quét phụ đề cứng (OCR), phân tách người nói, dịch thuật bằng AI theo ngữ cảnh, tạo giọng đọc (TTS) khớp timing, cho đến tùy biến kiểu chữ và xuất video hoàn chỉnh bằng FFmpeg.

<p align="center">
  <img src="docs/assets/screenshot-main.png" alt="Giao diện chính của PaselSub Studio" width="100%" />
</p>

<p align="center">
  <img src="docs/assets/paselsub.avif" alt="Demo PaselSub Studio" width="100%" />
</p>

---

## Tính năng nổi bật

- **Nhận dạng giọng nói (ASR) đa nguồn** — tự động chọn hoặc chỉ định engine:
  - BCut, CapCut (CN), CapCut Quốc tế (`capcut_intl`)
  - Groq Whisper (Cloud) và Whisper Turbo (Local)
- **Quét phụ đề cứng (OCR)** — hỗ trợ `RapidOCR` chạy local và chế độ Vision AI, kèm tự động phát hiện mốc thời gian hiển thị và dịch tự động.
- **Phân tách người nói & giọng nền** — diarization để nhận diện người nói, phân biệt nam/nữ (`gender_classifier`) và tách giọng nói/nhạc nền (`vocal_separation`).
- **Dịch thuật AI theo ngữ cảnh** — hỗ trợ nhiều nhà cung cấp: Gemini, OpenAI (ChatGPT), DeepSeek, Groq, Grok và Custom OpenAI-compatible endpoint.
  - Dịch song song, pass làm mượt (`polish pass`)
  - Bảng thuật ngữ (Glossary / Lore Bible), phân tích nhân vật (`cast_analysis`), preset theo thể loại phim/video
  - Chuẩn hóa số sang cách đọc tiếng Việt tự nhiên cho TTS
- **Lồng tiếng & tạo giọng nói (TTS) phong phú**:
  - Cloud / API: CapCut, CapCut Intl, Edge TTS, FPT.AI, Vbee, Zalo AI, ElevenLabs, MiniMax, SiliconFlow
  - Local: **VieNeu-TTS** (hỗ trợ GPU/CPU, quản lý cài đặt trực tiếp từ giao diện)
  - Chế độ căn chỉnh timing tự nhiên (`natural_flow`), kiểm soát tốc độ đọc và âm lượng gốc/lồng tiếng
- **Kho mẫu giọng & Tạo giọng nói độc lập** — quản lý giọng yêu thích, thêm giọng tùy chỉnh từ audio mẫu (`user_voices`), và lưu lịch sử sinh giọng.
- **Trình biên tập trực quan & Timeline** — xem trước video, công cụ overlay/làm mờ vùng phụ đề cứng (`BlurOverlayPreview`), kiểm tra chất lượng phụ đề (Subtitle QC), nhật ký tiến trình realtime qua WebSocket và chế độ xử lý hàng loạt (**Batch Mode**).
- **Kiểu phụ đề (Style Presets) & Xuất file linh hoạt**:
  - 4 preset tích hợp sẵn: *TikTok Vàng Nổi*, *Karaoke Shorts*, *Điện Ảnh Tối Giản*, *Hộp Đen Cổ Điển* (có thể lưu preset riêng)
  - Hỗ trợ hiệu ứng karaoke (`highlight` / `fill`), tùy chỉnh font, viền, đổ bóng, nền
  - Xuất phụ đề `.srt`, `.vtt`, `.ass` (giữ style) cho cả bản gốc và bản dịch
  - Render/xuất video hoàn chỉnh qua FFmpeg

---

## Cấu trúc dự án

```text
PaselSub/
├── run_app.py                  # Trình khởi chạy desktop (pywebview + splash screen / fallback trình duyệt)
├── splash.html                 # Màn hình chờ khi khởi động ứng dụng desktop
├── requirements.txt            # Danh sách thư viện Python
├── PaselSub.spec               # Cấu hình đóng gói PyInstaller
├── PaselSub.iss                # Cấu hình tạo bộ cài Windows (Inno Setup)
├── backend/
│   ├── main.py                 # FastAPI server & static frontend host
│   ├── settings.example.json   # File cấu hình mẫu
│   ├── core/                   # WebSocket manager, action runner, storage
│   ├── engine/                 # Các mô-đun lõi: asr, diarization, timing, translation, tts, video
│   ├── router/                 # API endpoints (pipeline, batch, ocr, export, settings, ...)
│   ├── service/                # Dịch vụ xử lý media, project store, OCR, VieNeu worker, Whisper models
│   └── tests/                  # Unit tests backend
├── frontend/
│   ├── index.html
│   ├── package.json            # React 19 + TypeScript + Vite 6 + Tailwind 4 + Ant Design 5
│   ├── public/                 # Logo, icon và font cục bộ
│   └── src/
│       ├── components/         # TopBar, LeftPanel, RightPanel, PreviewCanvas, TimelinePanel, Modals...
│       ├── api.ts
│       ├── useBackendWs.ts
│       └── useOcrTool.ts
└── docs/
    └── assets/                 # Banner và ảnh chụp màn hình dùng cho README
```

---

## Yêu cầu hệ thống

- **Hệ điều hành:** Windows 10/11 (khuyến nghị)
- **Python:** 3.12 trở lên
- **Node.js:** 18+ (chỉ cần khi phát triển hoặc build lại frontend)
- **FFmpeg:** đã cài sẵn trong `PATH` hoặc đặt tại `tools/ffmpeg/`
- **Tùy chọn:**
  - `pywebview>=5.0` để mở cửa sổ desktop riêng khi chạy `run_app.py` (nếu chưa cài, app sẽ tự mở trên trình duyệt)
  - `vieneu` và GPU NVIDIA (CUDA) nếu dùng TTS local VieNeu-TTS

---

## Cài đặt & Chạy ứng dụng

### 1. Cài đặt backend (Python)

```bash
cd PaselSub
python -m venv .venv
.venv\Scripts\activate
pip install -r requirements.txt
```

Nếu muốn chạy dưới dạng cửa sổ desktop:

```bash
pip install pywebview>=5.0
```

### 2. Build frontend (nếu chưa có `frontend/dist`)

```bash
cd frontend
npm install
npm run build
cd ..
```

### 3. Cấu hình API keys (tùy chọn)

Sao chép `backend/settings.example.json` thành `backend/settings.json`, hoặc cấu hình trực tiếp trong nút **Cài đặt** trên giao diện ứng dụng:

```bash
copy backend\settings.example.json backend\settings.json
```

> **Lưu ý:** `backend/settings.json`, `backend/user_voices.json`, `backend/voice_gen_history.json` và thư mục `projects/` đã được đưa vào `.gitignore` để tránh lộ API key và dữ liệu cá nhân.

### 4. Khởi chạy

**Cách 1 — Trình khởi chạy ứng dụng (khuyến nghị):**

```bash
python run_app.py
```

`run_app.py` tự động tìm cổng trống (ưu tiên `8000`), hiển thị splash screen, khởi động FastAPI backend ở nền và mở giao diện studio.

**Cách 2 — Chạy trực tiếp API Server (phục vụ sẵn `frontend/dist`):**

```bash
python backend/main.py --host 127.0.0.1 --port 8000
```

- Giao diện web: `http://127.0.0.1:8000`
- Tài liệu API (Swagger UI): `http://127.0.0.1:8000/docs`

**Cách 3 — Chế độ phát triển frontend (Hot Reload):**

```bash
cd frontend
npm run dev
```

---

## Kiểm thử

Các bài unit test backend nằm trong `backend/tests/`:

```bash
python -m pytest backend/tests
```

---

## Đóng gói bộ cài Windows

Dự án đi kèm cấu hình đóng gói bằng **PyInstaller** (`PaselSub.spec`) và **Inno Setup** (`PaselSub.iss`):

1. Build frontend: `cd frontend && npm run build`
2. Build executable bằng PyInstaller với `PaselSub.spec` (xuất ra `dist\PaselSub\`)
3. Đảm bảo `tools\uv.exe` và `tools\ffmpeg\` đã sẵn sàng
4. Biên dịch `PaselSub.iss` bằng Inno Setup để tạo bộ cài `installer\PaselSub-Setup.exe`
