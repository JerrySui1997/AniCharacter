@echo off
setlocal
set "HAIR_BLENDER=%ANICHARACTER_BLENDER%"
if not defined HAIR_BLENDER for %%I in (blender.exe) do set "HAIR_BLENDER=%%~$PATH:I"
if not defined HAIR_BLENDER set "HAIR_BLENDER=D:\Program Files\Blender Foundation\Blender 5.2\blender.exe"
if not exist "%HAIR_BLENDER%" (
    echo Set ANICHARACTER_BLENDER to the full path to blender.exe and open this launcher again.
    pause
    exit /b 1
)
if not "%~1"=="" (
    set "HAIR_SCENE=%~f1"
    goto open_scene
)
choice /C SKT /N /M "Open [S]trand Authoring, [K]estern or [T]elimia? "
if errorlevel 3 (
    set "HAIR_SCENE=%~dp0..\..\assets\local\polygon-hair\v2\Telimia\Telimia-guides.blend"
) else if errorlevel 2 (
    set "HAIR_SCENE=%~dp0..\..\assets\local\polygon-hair\v2\Kestern\Kestern-guides.blend"
) else (
    set "HAIR_SCENE=%~dp0..\..\assets\local\polygon-hair\Strand Authoring\Strand Authoring.blend"
)
:open_scene
if not exist "%HAIR_SCENE%" (
    echo Could not find the guide scene "%HAIR_SCENE%".
    pause
    exit /b 1
)
start "" "%HAIR_BLENDER%" --disable-autoexec "%HAIR_SCENE%" --python "%~dp0open_workspace.py"
