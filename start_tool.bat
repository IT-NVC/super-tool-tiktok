@echo off
chcp 65001 >nul
title Super Tool TikTok - Video Sale + Video Review
cd /d "%~dp0"
echo ===================================================================
echo     SUPER TOOL TIKTOK: VIDEO SALE + VIDEO REVIEW (Muse AI nhiều tài khoản)
echo ===================================================================
echo.

if not exist node_modules (
  echo Cài thư viện lần đầu...
  call npm install
  if errorlevel 1 (
    echo [LỖI] npm install thất bại.
    pause
    exit /b 1
  )
)
if not exist config\settings.json copy config\settings.example.json config\settings.json >nul

rem Chrome phải chạy với cờ giữ cửa sổ bị che vẫn chạy (xem scripts\chrome_launcher.ps1, setup_chrome.bat)
set "LAUNCHER=powershell -NoProfile -ExecutionPolicy Bypass -File "%~dp0scripts\chrome_launcher.ps1""

%LAUNCHER% -Mode status
if errorlevel 3 goto profile_error
if errorlevel 2 goto no_flags
goto open_chrome

:no_flags
echo Chrome đang chạy nhưng thiếu cờ giữ cửa sổ chạy khi bị che: ChatGPT/Flow sẽ đứng im
echo mỗi khi bạn Alt+Tab sang cửa sổ khác. Chạy setup_chrome.bat một lần để sửa hẳn.
echo Hoặc đóng Chrome rồi mở lại ngay bây giờ (các tab được khôi phục, không phải đăng nhập lại).
choice /C YN /M "Khởi động lại Chrome ngay bây giờ"
if errorlevel 2 goto open_chrome
%LAUNCHER% -Mode restart
if errorlevel 3 goto profile_error
goto start_server

:open_chrome
echo [1/2] Mở Dashboard trên Chrome của bạn...
%LAUNCHER% -Mode launch
if errorlevel 3 goto profile_error

:start_server
echo.
echo [2/2] Khởi chạy máy chủ...
node server.js
pause
exit /b 0

:profile_error
echo Sửa "chrome_profile" trong config\settings.json rồi chạy lại.
pause
exit /b 1
