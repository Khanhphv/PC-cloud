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
if exist "%~dp0Sunshine-Windows-AMD64-installer.msi" copy /Y "%~dp0Sunshine-Windows-AMD64-installer.msi" "%DIR%\Sunshine-Windows-AMD64-installer.msi" >nul

schtasks /Create /F /TN "pc-agent" /SC ONLOGON /RL HIGHEST ^
  /TR "\"%DIR%\pc-agent.exe\" -server \"wss://server.pc-cloud.vsharp.net:8443/ws\""

schtasks /Run /TN "pc-agent"
echo Da cai xong. Log: %DIR%\agent.log
pause
