@echo off
rem 计划任务入口（每两分钟一次）。真正判断「要不要起」的是 dev-up.mjs 自己
rem （它先看端口，在跑就立刻退出），这里只负责把输出落到日志，方便排查。
cd /d "%~dp0.."
echo [%DATE% %TIME%] ensure: start >> ".tmp-dev-up.log"
"C:\Program Files\nodejs\node.exe" "%~dp0dev-up.mjs" "%~dp0.." >> ".tmp-dev-up.log" 2>&1
echo [%DATE% %TIME%] ensure: node exited %ERRORLEVEL% >> ".tmp-dev-up.log"
