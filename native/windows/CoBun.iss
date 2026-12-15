#define Desktop "runtime\desktop\CoBun.exe"
#define RuntimeKey "Software\Microsoft\EdgeUpdate\Clients\{F3017226-FE2A-4295-8BDF-00C3A9A7E4C5}"

[Setup]
AppId=CoBun.Oven.Desktop
AppName=CoBun
AppVersion={#Version}
AppPublisher=CoBun Oven
AppPublisherURL=https://github.com/CoBun-Oven/CoBun
Uninstallable=not StagingUpdate
CreateUninstallRegKey=not StagingUpdate
DefaultDirName={localappdata}\Programs\CoBun
DisableDirPage=yes
DisableProgramGroupPage=yes
PrivilegesRequired=lowest
#if Architecture == "arm64"
ArchitecturesAllowed=arm64
ArchitecturesInstallIn64BitMode=arm64
#else
ArchitecturesAllowed=x64os
ArchitecturesInstallIn64BitMode=x64os
#endif
MinVersion=10.0.26100
WizardStyle=modern
SetupIconFile=..\cobun-desktop\CoBun.ico
UninstallDisplayIcon={app}\{#Desktop}
OutputDir={#Destination}
OutputBaseFilename=CoBun-{#Version}-Windows-{#Architecture}-Setup
Compression=lzma2/normal
SolidCompression=yes
VersionInfoVersion={#Version}
CloseApplications=no

[Tasks]
Name: "desktopicon"; Description: "{cm:CreateDesktopIcon}"; GroupDescription: "{cm:AdditionalIcons}"

[Files]
Source: "{#SourceRoot}\MicrosoftEdgeWebview2Setup.exe"; Flags: dontcopy
Source: "{#SourceRoot}\CoBun\*"; DestDir: "{app}"; Flags: ignoreversion recursesubdirs createallsubdirs

[Icons]
Name: "{autoprograms}\CoBun"; Filename: "{app}\{#Desktop}"; WorkingDir: "{app}"; Check: not StagingUpdate
Name: "{autodesktop}\CoBun"; Filename: "{app}\{#Desktop}"; WorkingDir: "{app}"; Check: not StagingUpdate; Tasks: desktopicon

[Run]
Filename: "{app}\{#Desktop}"; Description: "{cm:LaunchProgram,CoBun}"; Flags: nowait postinstall skipifsilent

[UninstallDelete]
Type: filesandordirs; Name: "{app}\.cobun-updates\a"; Check: ManagedSlot('a')
Type: filesandordirs; Name: "{app}\.cobun-updates\b"; Check: ManagedSlot('b')
Type: files; Name: "{app}\.cobun-updates\active"
Type: files; Name: "{app}\.cobun-updates\automatic"
Type: files; Name: "{app}\.cobun-updates\install.sqlite"
Type: dirifempty; Name: "{app}\.cobun-updates"

[Code]
function StagingUpdate(): Boolean;
begin
  Result := ExpandConstant('{param:COBUNSTAGE|0}') = '1';
end;

function InitializeSetup(): Boolean;
var
  OS: TWindowsVersion;
begin
  GetWindowsVersionEx(OS);
  { Server 2025 is the native CI host. Workstations require 25H2. }
  Result := (OS.ProductType <> VER_NT_WORKSTATION) or (OS.Build >= 26200);
  if not Result then
    SuppressibleMsgBox('CoBun requires Windows 11 25H2 or newer.', mbError, MB_OK, IDOK);
end;

function ManagedSlot(Slot: String): Boolean;
begin
  Result := FileExists(ExpandConstant('{app}\.cobun-updates\') + Slot + '\.managed');
end;

function HasRuntime(Root: Integer): Boolean;
var
  VersionString: String;
begin
  Result := RegQueryStringValue(Root, '{#RuntimeKey}', 'pv', VersionString)
    and (VersionString <> '') and (VersionString <> '0.0.0.0');
end;

function PrepareToInstall(var NeedsRestart: Boolean): String;
var
  ExitCode: Integer;
begin
  Result := '';
  if StagingUpdate then begin
    if (not WizardSilent) or
       (CompareText(ExtractFileName(ExtractFileDir(WizardDirValue)), '.cobun-updates') <> 0) or
       (Pos('stage-', ExtractFileName(WizardDirValue)) <> 1) or
       DirExists(AddBackslash(WizardDirValue) + 'runtime') then
      Result := 'Invalid CoBun update destination.';
    exit;
  end;
  if CheckForMutexes('Local\CoBun.Desktop') then begin
    Result := 'Quit CoBun before installing.';
    exit;
  end;
  if HasRuntime(HKLM32) or HasRuntime(HKCU32) then exit;
  ExtractTemporaryFile('MicrosoftEdgeWebview2Setup.exe');
  if not Exec(ExpandConstant('{tmp}\MicrosoftEdgeWebview2Setup.exe'), '/silent /install',
              '', SW_HIDE, ewWaitUntilTerminated, ExitCode)
     or not (HasRuntime(HKLM32) or HasRuntime(HKCU32)) then
    Result := 'CoBun needs Microsoft WebView2 Runtime. Check your internet connection and try again.';
end;

procedure CurStepChanged(Step: TSetupStep);
begin
  // Only a completed reinstall supersedes the previous in-app update.
  if (Step = ssPostInstall) and not StagingUpdate then DeleteFile(ExpandConstant('{app}\.cobun-updates\active'));
end;
