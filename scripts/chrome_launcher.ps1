# Starts the user's own Chrome (own profile, own logins) with the flags that keep covered windows running, and opens
# the tool's Dashboard in the profile named by "chrome_profile" in config/settings.json.
# Without the flags Chrome pauses a ChatGPT / Flow / Muse window as soon as another window covers it (Alt+Tab).
# The flags only count when Chrome starts, and they cover every profile of that Chrome.
#
# Used by start_tool.bat and setup_chrome.bat:
#   -Mode status   exit 0: Chrome not running, 1: running with the flags, 2: running without them
#   -Mode launch   open the Dashboard (starts Chrome with the flags when it is not running)
#   -Mode restart  close Chrome completely (also when it runs in the background), start it again with the flags and
#                  the last session restored, then check that the flags took
#   -Mode patch    add the flags to Chrome's "start with Windows" entry and to the Chrome shortcuts, so Chrome always
#                  starts with them
#   -Mode choose   list the Chrome profiles of this machine, ask which one the tool uses and save it as
#                  "chrome_profile" in config/settings.json (Enter keeps the current one)
# Exit code 3: the profile in "chrome_profile" does not exist.
param(
  [ValidateSet('status', 'launch', 'restart', 'patch', 'choose')][string]$Mode = 'status',
  # restart only: bring back the last session without opening the Dashboard (setup_chrome.bat: the server is not running)
  [switch]$NoDashboard
)

$ErrorActionPreference = 'Stop'
$root = Split-Path -Parent $PSScriptRoot
$Flags = @(
  '--disable-background-timer-throttling',
  '--disable-renderer-backgrounding',
  '--disable-backgrounding-occluded-windows',
  '--disable-features=CalculateNativeWinOcclusion'
)
$MarkerFlag = '--disable-backgrounding-occluded-windows'

function Read-Config {
  foreach ($name in 'settings.json', 'settings.example.json') {
    $file = Join-Path $root "config\$name"
    if (Test-Path $file) { return Get-Content $file -Raw -Encoding UTF8 | ConvertFrom-Json }
  }
  return [pscustomobject]@{}
}

$config = Read-Config
$chrome = if ($config.chrome_path -and (Test-Path $config.chrome_path)) { $config.chrome_path } else { 'C:\Program Files\Google\Chrome\Application\chrome.exe' }
$port = if ($config.port) { $config.port } else { 3300 }
$dashboard = "http://localhost:$port"

# The profiles of this machine's Chrome: Dir is the folder (Default, Profile 1, ...), Name the name shown in Chrome
function Get-ChromeProfiles {
  $localState = Join-Path $env:LOCALAPPDATA 'Google\Chrome\User Data\Local State'
  if (-not (Test-Path $localState)) { return @() }
  $state = Get-Content $localState -Raw -Encoding UTF8 | ConvertFrom-Json
  return @($state.profile.info_cache.PSObject.Properties | ForEach-Object { [pscustomobject]@{ Dir = $_.Name; Name = $_.Value.name } } |
    Sort-Object { if ($_.Dir -eq 'Default') { 0 } else { 1 } }, { [int]("0" + ($_.Dir -replace '\D', '')) })
}

# Ask which profile the tool uses and save it in config/settings.json (made from the template when missing).
# Saved with node, which the tool needs anyway: it keeps the file's layout and any non-ASCII profile name intact.
function Select-ChromeProfile {
  $profiles = Get-ChromeProfiles
  if (-not $profiles.Count) {
    Write-Host 'Khong doc duoc danh sach profile Chrome, giu nguyen cau hinh.'
    return
  }
  $current = "$($config.chrome_profile)".Trim()
  Write-Host 'Cac profile Chrome tren may nay:'
  for ($i = 0; $i -lt $profiles.Count; $i++) {
    $p = $profiles[$i]
    $mark = if ($current -and ($p.Dir -ieq $current -or $p.Name -ieq $current)) { '   <- dang dung' } else { '' }
    Write-Host ("  {0}. {1}  ({2}){3}" -f ($i + 1), $p.Name, $p.Dir, $mark)
  }
  while ($true) {
    $answer = (Read-Host "Chon profile cho tool (1-$($profiles.Count), Enter = giu nguyen)").Trim()
    if (-not $answer) { Write-Host 'Giu nguyen profile hien tai.'; return }
    $n = 0
    if ([int]::TryParse($answer, [ref]$n) -and $n -ge 1 -and $n -le $profiles.Count) { break }
    Write-Host "Hay nhap mot so tu 1 den $($profiles.Count)."
  }
  $chosen = $profiles[$n - 1]
  $configFile = Join-Path $root 'config\settings.json'
  if (-not (Test-Path $configFile)) { Copy-Item (Join-Path $root 'config\settings.example.json') $configFile }
  $env:TOOL_CONFIG_FILE = $configFile
  $env:TOOL_CHROME_PROFILE = $chosen.Name
  & node -e "const fs=require('fs');const f=process.env.TOOL_CONFIG_FILE;const c=JSON.parse(fs.readFileSync(f,'utf8'));c.chrome_profile=process.env.TOOL_CHROME_PROFILE;fs.writeFileSync(f,JSON.stringify(c,null,2)+'\n')"
  if ($LASTEXITCODE -ne 0) { Write-Host '[LOI] Khong luu duoc config (can cai Node.js).'; exit 6 }
  Write-Host "[OK] Tool se dung profile '$($chosen.Name)' ($($chosen.Dir))."
}

# "chrome_profile" may be the name shown in Chrome (e.g. Chuong) or the profile folder (e.g. Profile 1)
function Resolve-ProfileDir {
  $wanted = "$($config.chrome_profile)".Trim()
  if (-not $wanted) { return $null }
  $profiles = Get-ChromeProfiles
  $match = $profiles | Where-Object { $_.Dir -ieq $wanted -or $_.Name -ieq $wanted } | Select-Object -First 1
  if ($match) { return $match.Dir }
  Write-Host "Khong tim thay profile Chrome '$wanted' (chrome_profile trong config/settings.json)."
  Write-Host 'Cac profile co tren may nay:'
  $profiles | ForEach-Object { Write-Host "  - $($_.Name)  (thu muc: $($_.Dir))" }
  exit 3
}

# The browser process of Chrome (not its tab / GPU / utility processes, which carry --type=)
function Get-ChromeMain {
  Get-CimInstance Win32_Process -Filter "Name='chrome.exe'" | Where-Object { $_.CommandLine -and $_.CommandLine -notmatch '--type=' }
}

function Get-Status {
  $main = @(Get-ChromeMain)
  if (-not $main.Count) { return 0 }
  if ($main | Where-Object { $_.CommandLine -match [regex]::Escape($MarkerFlag) }) { return 1 }
  return 2
}

function Start-Dashboard([switch]$Restore, [switch]$SessionOnly) {
  $profileDir = Resolve-ProfileDir
  $chromeArgs = @() + $Flags
  if ($profileDir) { $chromeArgs += "--profile-directory=`"$profileDir`"" }
  if ($Restore) { $chromeArgs += '--restore-last-session' }
  if (-not $SessionOnly) { $chromeArgs += $dashboard }
  Start-Process -FilePath $chrome -ArgumentList $chromeArgs
  if ($profileDir -and -not $SessionOnly) { Write-Host "Da mo Dashboard trong profile Chrome '$($config.chrome_profile)' ($profileDir)." }
}

function Stop-Chrome {
  if (-not @(Get-ChromeMain).Count) { return $true }
  # A normal close first (Chrome saves the session), then a forced one: Chrome left running in the background
  # ("Continue running background apps") ignores the normal close
  # Through cmd: taskkill reports the processes it could not close on stderr (normal for Chrome's child processes),
  # which Windows PowerShell 5.1 turns into a terminating error under $ErrorActionPreference = 'Stop'
  cmd /c 'taskkill /IM chrome.exe >nul 2>&1'
  for ($i = 0; $i -lt 8; $i++) {
    if (-not (Get-Process chrome -ErrorAction SilentlyContinue)) { return $true }
    Start-Sleep -Seconds 1
  }
  cmd /c 'taskkill /F /T /IM chrome.exe >nul 2>&1'
  for ($i = 0; $i -lt 10; $i++) {
    if (-not (Get-Process chrome -ErrorAction SilentlyContinue)) { return $true }
    Start-Sleep -Seconds 1
  }
  return $false
}

function Add-Flags([string]$arguments) {
  $missing = $Flags | Where-Object { $arguments -notmatch [regex]::Escape($_) }
  if (-not $missing) { return $null }
  return ("$arguments " + ($missing -join ' ')).Trim()
}

function Set-ChromeFlagsEverywhere {
  # 1. Chrome's own "start with Windows" entry (GoogleChromeAutoLaunch_...)
  $runKey = 'HKCU:\Software\Microsoft\Windows\CurrentVersion\Run'
  $run = Get-ItemProperty $runKey -ErrorAction SilentlyContinue
  if ($run) {
    foreach ($entry in $run.PSObject.Properties | Where-Object { $_.Name -like 'GoogleChromeAutoLaunch*' }) {
      $updated = Add-Flags $entry.Value
      if ($updated) {
        Set-ItemProperty -Path $runKey -Name $entry.Name -Value $updated
        Write-Host "[OK] Them co vao muc Chrome khoi dong cung Windows"
      } else {
        Write-Host "[OK] Muc Chrome khoi dong cung Windows da co co"
      }
    }
  }

  # 2. Chrome shortcuts: desktop, Start menu, taskbar
  $folders = @(
    [Environment]::GetFolderPath('Desktop'),
    "$env:PUBLIC\Desktop",
    "$env:APPDATA\Microsoft\Windows\Start Menu\Programs",
    "$env:ProgramData\Microsoft\Windows\Start Menu\Programs",
    "$env:APPDATA\Microsoft\Internet Explorer\Quick Launch\User Pinned\TaskBar"
  )
  $shell = New-Object -ComObject WScript.Shell
  $needAdmin = $false
  foreach ($folder in $folders | Where-Object { Test-Path $_ }) {
    foreach ($file in Get-ChildItem $folder -Filter '*.lnk' -Recurse -Depth 2 -ErrorAction SilentlyContinue) {
      $link = $shell.CreateShortcut($file.FullName)
      if ($link.TargetPath -notmatch '\\chrome(_proxy)?\.exe$') { continue }
      # App shortcuts (chrome_proxy.exe --app-id=...) are not the browser
      if ($link.Arguments -match '--app-id=') { continue }
      $updated = Add-Flags $link.Arguments
      if (-not $updated) { Write-Host "[OK] Shortcut da co co: $($file.Name)"; continue }
      try {
        $link.Arguments = $updated
        $link.Save()
        Write-Host "[OK] Them co vao shortcut: $($file.FullName)"
      } catch {
        Write-Host "[--] Shortcut chung cho moi nguoi dung, can quyen Administrator: $($file.FullName)"
        $needAdmin = $true
      }
    }
  }

  # The shortcuts shared by every Windows user (Public desktop, ProgramData Start menu) need admin rights: run this
  # step again elevated, Windows asks for permission (UAC). Declining it leaves those two shortcuts as they are.
  $isAdmin = ([Security.Principal.WindowsPrincipal][Security.Principal.WindowsIdentity]::GetCurrent()).IsInRole(
    [Security.Principal.WindowsBuiltInRole]::Administrator)
  if ($needAdmin -and -not $isAdmin) {
    Write-Host 'Windows se hoi quyen Administrator de sua cac shortcut tren (chon Yes)...'
    try {
      $p = Start-Process powershell -Verb RunAs -Wait -PassThru -WindowStyle Hidden `
        -ArgumentList "-NoProfile -ExecutionPolicy Bypass -File `"$PSCommandPath`" -Mode patch"
      if ($p.ExitCode -eq 0) { Write-Host '[OK] Da sua cac shortcut chung.' }
      else { Write-Host '[--] Chua sua duoc cac shortcut chung.' }
    } catch {
      Write-Host '[--] Ban da tu choi quyen Administrator: cac shortcut chung giu nguyen (muc khoi dong cung Windows van co co).'
    }
  }
}

switch ($Mode) {
  'status' { exit (Get-Status) }
  'launch' {
    Start-Dashboard
    exit 0
  }
  'restart' {
    [void](Resolve-ProfileDir)
    if (-not (Stop-Chrome)) {
      Write-Host 'Chrome chua dong han. Mo Task Manager, ket thuc het tien trinh "Google Chrome" roi chay lai.'
      exit 4
    }
    Start-Dashboard -Restore -SessionOnly:$NoDashboard
    for ($i = 0; $i -lt 15 -and (Get-Status) -eq 0; $i++) { Start-Sleep -Seconds 1 }
    if ((Get-Status) -eq 1) {
      Write-Host '[OK] Chrome da chay voi co: cua so bi che van tiep tuc chay.'
      exit 0
    }
    Write-Host '[LOI] Chrome mo lai nhung khong nhan co.'
    exit 5
  }
  'patch' {
    Set-ChromeFlagsEverywhere
    exit 0
  }
  'choose' {
    Select-ChromeProfile
    exit 0
  }
}
