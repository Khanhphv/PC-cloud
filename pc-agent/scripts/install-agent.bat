@echo off
REM Cai pc-agent tu chay khi user dang nhap Windows (Task Scheduler).
REM Chay file nay bang quyen Administrator. Sua SERVER va TOKEN truoc khi chay.
REM Agent chay voi quyen cao nhat (HIGHEST) de tu cai va cau hinh Sunshine.

set SERVER=ws://YOUR-SERVER-ADDRESS/ws
set TOKEN=doi-token-nay
set DIR=C:\pc-agent

if not exist "%DIR%" mkdir "%DIR%"
copy /Y "%~dp0pc-agent.exe" "%DIR%\pc-agent.exe" >nul

schtasks /Create /F /TN "pc-agent" /SC ONLOGON /RL HIGHEST ^
  /TR "\"%DIR%\pc-agent.exe\" -server %SERVER% -token %TOKEN%"

schtasks /Run /TN "pc-agent"
echo Da cai xong. Log: %DIR%\agent.log
pause
