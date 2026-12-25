@echo off
chcp 65001 >nul
setlocal EnableDelayedExpansion
cd /d "%~dp0"

rem Chinese names come from runtime enumeration, never from this file's literals.
set "APE="
for %%F in (starter\bin\*.com) do if not defined APE set "APE=%%F"
if not defined APE (
  echo [pack] no starter\bin\*.com found, build the starter first
  exit /b 1
)
set "OUT="
for %%A in ("%APE%") do set "OUT=%~dp0%%~nxA"
copy /Y "%APE%" "%OUT%" >nul
if errorlevel 1 ( echo [pack] copy APE failed & exit /b 1 )

rem ---- locate zipalign: ZIPALIGN -> PATH -> COSMOCC toolchain ----
set "ZA="
if defined ZIPALIGN set "ZA=%ZIPALIGN:"=%"
if defined ZA if not exist "%ZA%" set "ZA="
if not defined ZA for %%P in (zipalign.exe zipalign.com zipalign) do if not defined ZA if not "%%~$PATH:P"=="" set "ZA=%%~$PATH:P"
if not defined ZA if defined COSMOCC (
  set "C=%COSMOCC:"=%"
  if exist "!C!\bin\zipalign" set "ZA=!C!\bin\zipalign"
  if not defined ZA if exist "!C!\zipalign" set "ZA=!C!\zipalign"
)
if not defined ZA if exist "C:\ProgramData\cosmocc\bin\zipalign" set "ZA=C:\ProgramData\cosmocc\bin\zipalign"
if not defined ZA (
  echo [pack] zipalign not found: set ZIPALIGN or COSMOCC, or add it to PATH
  exit /b 1
)

rem ---- extensionless fat APE: copy an .exe next to it so CreateProcess accepts it ----
set "ZX="
for %%A in ("%ZA%") do set "ZX=%%~xA"
if "%ZX%"=="" (
  if not exist "%ZA%.exe" copy /Y "%ZA%" "%ZA%.exe" >nul
  set "ZA=%ZA%.exe"
)

rem ---- gather web/ relative paths (slash form); append-only tool needs them all at once ----
set "PFX=%~dp0web"
set "ARGS="
for /r "%PFX%" %%F in (*) do (
  set "L=%%F"
  set "L=!L:%PFX%\=!"
  set "L=!L:\=/!"
  set ARGS=!ARGS! "!L!"
)
if "!ARGS!"=="" ( echo [pack] web/ is empty & exit /b 1 )

pushd "%PFX%"
"%ZA%" -0 -a 4096 "%OUT%" !ARGS!
set "RC=!ERRORLEVEL!"
popd
if not "!RC!"=="0" (
  echo [pack] zipalign failed ^(!RC!^).
  echo        If it says "not a valid Win32 application", zipalign is a sh script:
  echo        run it from Git Bash as /c/ProgramData/cosmocc/bin/zipalign instead.
  exit /b 1
)
echo [pack] done: final .com in project root with web appended
exit /b 0
