@echo off
chcp 65001 >nul
title Cài đặt Chrome cho Super Tool TikTok
set "LAUNCHER=powershell -NoProfile -ExecutionPolicy Bypass -File "%~dp0scripts\chrome_launcher.ps1""
echo ===================================================================
echo   CÀI ĐẶT CHROME CHO TOOL (chạy 1 lần trên mỗi máy)
echo ===================================================================
echo.
echo Việc này giúp tool vẫn chạy khi cửa sổ Chrome bị cửa sổ khác che (Alt+Tab).
echo Vẫn là Chrome và profile hiện tại của bạn: không phải đăng nhập lại.
echo Chrome đang mở KHÔNG bị đóng, trừ khi bạn chọn khởi động lại ở bước cuối.
echo.
echo  1. Chọn profile Chrome mà tool sẽ dùng (profile đã đăng nhập ChatGPT và Google Flow)
echo  2. Thêm cờ vào mục Chrome tự khởi động cùng Windows và các shortcut Chrome
echo  3. (Tùy chọn) Khởi động lại Chrome ngay để cờ có hiệu lực luôn
echo.

echo [1/3] Chọn profile Chrome cho tool...
%LAUNCHER% -Mode choose
if errorlevel 1 (
  pause
  exit /b 1
)

echo.
echo [2/3] Thêm cờ cho Chrome...
%LAUNCHER% -Mode patch

echo.
echo [3/3] Kiểm tra Chrome đang chạy...
%LAUNCHER% -Mode status
if errorlevel 2 goto ask_restart
echo Chrome chưa mở hoặc đã có cờ: không cần khởi động lại.
goto done

:ask_restart
rem Every profile runs in the same Chrome process and the flags only count when it starts: a restart closes the
rem windows of all profiles, so it is left to the user
echo Chrome đang chạy chưa có cờ. Cờ sẽ tự có hiệu lực lần tới Chrome khởi động
echo (khi bật lại máy, hoặc khi bạn thoát hẳn Chrome rồi mở lại).
echo Khởi động lại ngay sẽ đóng cửa sổ của TẤT CẢ profile Chrome (kể cả profile bạn đang làm việc):
echo chỉ các tab của profile tool được mở lại, profile khác mở lại bằng Ctrl+Shift+T trong profile đó.
choice /C YN /M "Khởi động lại Chrome ngay bây giờ"
if errorlevel 2 goto later
%LAUNCHER% -Mode restart -NoDashboard
if errorlevel 1 (
  echo.
  echo Chưa khởi động lại được Chrome, xem thông báo ở trên.
  goto end
)
goto done

:later
echo.
echo Đã lưu cài đặt. Khi nào tiện, thoát hẳn Chrome (menu Chrome ^> Thoát, hoặc chuột phải
echo biểu tượng Chrome ở khay hệ thống ^> Thoát) rồi mở lại, hoặc chỉ cần bật lại máy.
goto end

:done
echo.
echo Xong. Từ giờ mở Chrome bằng cách nào cũng có cờ. Chỉ cần chạy lại file này nếu
echo bạn bật/tắt "chạy Chrome khi khởi động máy" trong cài đặt Chrome.

:end
pause
