@echo off
REM Cai pc-agent tu chay khi user dang nhap Windows (Task Scheduler).
REM Chay file nay bang quyen Administrator.
REM Agent chay voi quyen cao nhat (HIGHEST) de tu cai va cau hinh Sunshine.
REM
REM pc-agent.exe da duoc build voi SERVER/TOKEN bake san (xem build.sh,
REM bien PC_SERVER/PC_TOKEN), nen khong can truyen -server/-token o day.
REM Neu dung ban exe build khong bake (default rong), can them flag
REM "-server ws://..." "-token ..." vao dong /TR duoi day.

set DIR=C:\pc-agent

if not exist "%DIR%" mkdir "%DIR%"
copy /Y "%~dp0pc-agent.exe" "%DIR%\pc-agent.exe" >nul
if exist "%~dp0Sunshine-Windows-AMD64-installer.msi" copy /Y "%~dp0Sunshine-Windows-AMD64-installer.msi" "%DIR%\Sunshine-Windows-AMD64-installer.msi" >nul

schtasks /Create /F /TN "pc-agent" /SC ONLOGON /RL HIGHEST ^
  /TR "\"%DIR%\pc-agent.exe\""

schtasks /Run /TN "pc-agent"
echo Da cai xong. Log: %DIR%\agent.log
pause
