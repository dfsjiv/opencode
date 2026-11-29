@echo off
setlocal EnableExtensions DisableDelayedExpansion

set "FREECODE_ROOT=%~dp0"
set "FREECODE_BUN=%FREECODE_ROOT%tmp\tools\bun.exe"
set "FREECODE_NODE=%FREECODE_ROOT%tmp\tools\node\node-v24.18.0-win-x64"

if not exist "%FREECODE_BUN%" (
    echo FreeCode could not find the project's Bun executable.
    echo Expected: "%FREECODE_BUN%"
    goto failed
)
if not exist "%FREECODE_NODE%\node.exe" (
    echo FreeCode could not find the project's Node executable.
    echo Expected: "%FREECODE_NODE%\node.exe"
    goto failed
)
if not exist "%FREECODE_ROOT%packages\desktop\script\dev.ts" (
    echo Put this launcher in the root of the FreeCode checkout.
    goto failed
)

rem Keep the developer profile and its background service separate from installed builds.
set "Path=%FREECODE_ROOT%tmp\tools;%FREECODE_NODE%;%Path%"
set "OPENCODE_DESKTOP_TEST_ROOT=%FREECODE_ROOT%tmp\desktop-preview"
set "OPENCODE_DESKTOP_ISOLATED_SERVER=1"
set "OPENCODE_DESKTOP_REUSE_SERVER=0"
set "OPENCODE_DESKTOP_DEV_PORT="
set "OPENCODE_TEST_ONBOARDING="
if not defined OPENCODE_DESKTOP_SKIP_WEB_UI (
    set "OPENCODE_DESKTOP_SKIP_WEB_UI=1"
)

set "BUN_INSTALL_CACHE_DIR=%FREECODE_ROOT%tmp\cache\bun"
set "electron_config_cache=%FREECODE_ROOT%tmp\cache\electron"
set "BUN_RUNTIME_TRANSPILER_CACHE_PATH=%OPENCODE_DESKTOP_TEST_ROOT%\transpiler"
set "NODE_COMPILE_CACHE=%OPENCODE_DESKTOP_TEST_ROOT%\node-compile-cache"
set "TEMP=%OPENCODE_DESKTOP_TEST_ROOT%\temp"
set "TMP=%TEMP%"
if not exist "%TEMP%\." (
    mkdir "%TEMP%" || goto failed
)

if defined NO_PROXY (
    set "NO_PROXY=localhost,127.0.0.1,::1,%NO_PROXY%"
) else (
    set "NO_PROXY=localhost,127.0.0.1,::1"
)

pushd "%FREECODE_ROOT%packages\desktop" || goto failed
title FreeCode - Developer Mode
echo Starting FreeCode in developer mode...
echo Profile: "%OPENCODE_DESKTOP_TEST_ROOT%"
"%FREECODE_BUN%" run script/dev.ts --build-server
set "FREECODE_EXIT_CODE=%ERRORLEVEL%"
popd

if not "%FREECODE_EXIT_CODE%"=="0" (
    echo.
    echo FreeCode exited with code %FREECODE_EXIT_CODE%.
    pause
)
exit /b %FREECODE_EXIT_CODE%

:failed
echo.
pause
exit /b 1
