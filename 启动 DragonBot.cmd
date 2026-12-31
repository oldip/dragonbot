@echo off
setlocal DisableDelayedExpansion
set "NODE_OPTIONS="
set "NODE_PATH="
set "NODE_USE_SYSTEM_CA=1"
set "ASTRA_QQ_DIR=%~dp0desktop"
set "ASTRA_QQ_BACKGROUND="
if /i "%~1"=="--background" set "ASTRA_QQ_BACKGROUND=yes"
start "" /min "%SystemRoot%\System32\WindowsPowerShell\v1.0\powershell.exe" -NoLogo -NoProfile -STA -WindowStyle Hidden -Command "try { & ([ScriptBlock]::Create([IO.File]::ReadAllText((Join-Path $env:ASTRA_QQ_DIR 'panel.ps1')))) } catch {Add-Type -AssemblyName PresentationFramework; [void][Windows.MessageBox]::Show('Could not open DragonBot. Please keep the launcher beside the desktop folder.','DragonBot')}"
