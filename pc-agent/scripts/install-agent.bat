@echo off
REM Cai pc-agent tu chay khi user dang nhap Windows (Task Scheduler).
REM Chay file nay bang quyen Administrator.
REM Agent chay voi quyen cao nhat (HIGHEST) de tu cai va cau hinh Sunshine.
REM
REM pc-agent.exe da duoc build voi TOKEN bake san (xem build.sh, bien PC_TOKEN),
REM nen khong can truyen -token o day.
REM
REM -server truyen rieng o dong /TR duoi day (khong bake vao exe) vi server moi
REM chuyen sang wss://...:8443/ws qua Caddy (TLS) tu 2026-12 - xem CLAUDE.md
REM muc "Quyet dinh thiet ke". Doi dia chi server thi chi can sua dong /TR nay,
REM khong can build lai exe.

set DIR=C:\pc-agent

if not exist "%DIR%" mkdir "%DIR%"
copy /Y "%~dp0pc-agent.exe" "%DIR%\pc-agent.exe" >nul
REM Dung tray dang chay truoc khi chep de file khong bi khoa.
schtasks /End /TN "pc-cloud-tray" >nul 2>&1
taskkill /IM pc-cloud-tray.exe /F >nul 2>&1
if exist "%~dp0pc-cloud-tray.exe" copy /Y "%~dp0pc-cloud-tray.exe" "%DIR%\pc-cloud-tray.exe" >nul
if exist "%~dp0Sunshine-pc-cloud-pilot-Windows-AMD64.msi" copy /Y "%~dp0Sunshine-pc-cloud-pilot-Windows-AMD64.msi" "%DIR%\Sunshine-pc-cloud-pilot-Windows-AMD64.msi" >nul

schtasks /Create /F /TN "pc-agent" /SC ONLOGON /RL HIGHEST ^
  /TR "\"%DIR%\pc-agent.exe\" -server \"wss://server.pc-cloud.vsharp.net:8443/ws\""

schtasks /Run /TN "pc-agent"

REM Tray (icon khay he thong): chay quyen user thuong (LIMITED), doc trang thai agent ghi ra
REM %DIR%\pilot-status\state.json. Thoat tray khong anh huong agent. Giong task pc-agent, tray
REM chay duoi tai khoan da chay file .bat nay - hay chay bang chinh tai khoan dang dung desktop.
if exist "%DIR%\pc-cloud-tray.exe" (
  schtasks /Create /F /TN "pc-cloud-tray" /SC ONLOGON /RL LIMITED /TR "\"%DIR%\pc-cloud-tray.exe\""
  schtasks /Run /TN "pc-cloud-tray"
)
echo Da cai xong. Log: %DIR%\agent.log
pause
