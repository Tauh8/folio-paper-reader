; Folio Windows Installer (Inno Setup 6)
; Defaults to non-admin per-user install (%LOCALAPPDATA%\Programs\Folio),
; preserves user data in %LOCALAPPDATA%\Folio across upgrades/uninstalls,
; registers optional "Open with Folio" for .pdf and `folio://` deep links.

#ifndef AppVersion
  #define AppVersion "1.0.1"
#endif
#ifndef Arch
  #define Arch "x64"
#endif
#ifndef SourceDir
  #define SourceDir "..\..\build\Folio-win-x64"
#endif
#ifndef OutputDir
  #define OutputDir "..\..\build"
#endif
#ifndef OutputBaseFilename
  #define OutputBaseFilename "Folio-v" + AppVersion + "-win-" + Arch + "-setup"
#endif
#ifndef IconPath
  #define IconPath "..\Resources\Folio.ico"
#endif

[Setup]
AppId={{B87B3B2E-5A3D-4D69-9E93-7B8C5F11A921}
AppName=Folio
AppVersion={#AppVersion}
AppVerName=Folio {#AppVersion}
AppPublisher=Folio Contributors
AppPublisherURL=https://github.com/Tauh8/folio-paper-reader
AppSupportURL=https://github.com/Tauh8/folio-paper-reader/issues
DefaultDirName={autopf}\Folio
DefaultGroupName=Folio
PrivilegesRequired=lowest
PrivilegesRequiredOverridesAllowed=dialog
#if Arch == "arm64"
ArchitecturesAllowed=arm64
ArchitecturesInstallIn64BitMode=arm64
#else
ArchitecturesAllowed=x64compatible
ArchitecturesInstallIn64BitMode=x64compatible
#endif
OutputDir={#OutputDir}
OutputBaseFilename={#OutputBaseFilename}
SetupIconFile={#IconPath}
UninstallDisplayIcon={app}\Folio.exe
Compression=lzma2/max
SolidCompression=yes
WizardStyle=modern
CloseApplications=yes
RestartApplications=no
ChangesAssociations=yes

[Languages]
Name: "default"; MessagesFile: "compiler:Default.isl"

[Tasks]
Name: "desktopicon"; Description: "创建桌面快捷方式"; GroupDescription: "附加任务:"; Flags: unchecked

[Files]
Source: "{#SourceDir}\*"; DestDir: "{app}"; Flags: ignoreversion recursesubdirs createallsubdirs

[Icons]
Name: "{group}\Folio"; Filename: "{app}\Folio.exe"
Name: "{group}\卸载 Folio"; Filename: "{uninstallexe}"
Name: "{autodesktop}\Folio"; Filename: "{app}\Folio.exe"; Tasks: desktopicon

[Registry]
; Register "Open with Folio" for .pdf without hijacking the user's default PDF app.
Root: HKA; Subkey: "Software\Classes\Folio.PDF"; ValueType: string; ValueName: ""; ValueData: "PDF Document (Folio)"; Flags: uninsdeletekey
Root: HKA; Subkey: "Software\Classes\Folio.PDF\DefaultIcon"; ValueType: string; ValueName: ""; ValueData: "{app}\Folio.exe,0"
Root: HKA; Subkey: "Software\Classes\Folio.PDF\shell\open\command"; ValueType: string; ValueName: ""; ValueData: """{app}\Folio.exe"" ""%1"""
Root: HKA; Subkey: "Software\Classes\.pdf\OpenWithProgids"; ValueType: string; ValueName: "Folio.PDF"; ValueData: ""; Flags: uninsdeletevalue

; Register `folio://` custom URL protocol for paper deep links.
Root: HKA; Subkey: "Software\Classes\folio"; ValueType: string; ValueName: ""; ValueData: "URL:Folio Protocol"; Flags: uninsdeletekey
Root: HKA; Subkey: "Software\Classes\folio"; ValueType: string; ValueName: "URL Protocol"; ValueData: ""
Root: HKA; Subkey: "Software\Classes\folio\DefaultIcon"; ValueType: string; ValueName: ""; ValueData: "{app}\Folio.exe,0"
Root: HKA; Subkey: "Software\Classes\folio\shell\open\command"; ValueType: string; ValueName: ""; ValueData: """{app}\Folio.exe"" ""%1"""

[Run]
Filename: "{app}\Folio.exe"; Description: "启动 Folio"; Flags: nowait postinstall skipifsilent
Filename: "{app}\Folio.exe"; Flags: nowait postinstall; Check: ShouldAutoLaunchAfterUpdate

[Code]
function ShouldAutoLaunchAfterUpdate(): Boolean;
var
  I: Integer;
begin
  Result := False;
  for I := 1 to ParamCount do
  begin
    if CompareText(ParamStr(I), '/LAUNCHAFTERUPDATE') = 0 then
    begin
      Result := True;
      Exit;
    end;
  end;
end;
function HasWebView2Runtime(): Boolean;
var
  Ver: String;
begin
  Result :=
    RegQueryStringValue(HKLM, 'SOFTWARE\WOW6432Node\Microsoft\EdgeUpdate\Clients\{F3017226-FE2A-4295-8BDF-00C3A9A7E4C5}', 'pv', Ver) and (Ver <> '') and (Ver <> '0.0.0.0') or
    RegQueryStringValue(HKLM, 'SOFTWARE\Microsoft\EdgeUpdate\Clients\{F3017226-FE2A-4295-8BDF-00C3A9A7E4C5}', 'pv', Ver) and (Ver <> '') and (Ver <> '0.0.0.0') or
    RegQueryStringValue(HKCU, 'Software\Microsoft\EdgeUpdate\Clients\{F3017226-FE2A-4295-8BDF-00C3A9A7E4C5}', 'pv', Ver) and (Ver <> '') and (Ver <> '0.0.0.0');
end;

procedure CurStepChanged(CurStep: TSetupStep);
var
  ErrCode: Integer;
begin
  if (CurStep = ssPostInstall) and (not WizardSilent()) and (not HasWebView2Runtime()) then
  begin
    if MsgBox(
      '检测到当前系统尚未安装 Microsoft Edge WebView2 运行时。' + #13#10 +
      'Folio 需要该组件渲染阅读界面。是否现在打开微软官方页面下载安装？',
      mbInformation, MB_YESNO) = IDYES then
    begin
      ShellExec('open', 'https://developer.microsoft.com/microsoft-edge/webview2/', '', '', SW_SHOWNORMAL, ewNoWait, ErrCode);
    end;
  end;
end;
