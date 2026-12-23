# CueControl tray launcher (Upstage Systems).
# Runs with no window: starts the CueControl server in the background, puts an icon in the system tray,
# keeps the Windows Firewall set up for Companion and crew phones, and makes the desktop icon.
param([string]$Mode = 'Desktop')   # Desktop = own app window, Web = your normal web browser
$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName System.Windows.Forms
Add-Type -AssemblyName System.Drawing

$Root     = $PSScriptRoot
$Port     = 3000
if ($env:PORT -match '^\d+$') { $Port = [int]$env:PORT }
$OscPort  = 8002            # Neo console OSC (UDP). Change it here if you use another port in Setup.
$Url      = "http://localhost:$Port"
$LogDir   = Join-Path $Root 'logs'
$LogFile  = Join-Path $LogDir 'cuecontrol.log'
$ErrFile  = Join-Path $LogDir 'cuecontrol-error.log'
$IconFile = Join-Path $Root 'public\brand\cuecontrol.ico'
$AppProfile = Join-Path $Root 'window-profile'
if ($Mode -ne 'Web') { $Mode = 'Desktop' }
$script:proc = $null
$script:quitting = $false
$script:warnedStopped = $false
New-Item -ItemType Directory -Force -Path $LogDir | Out-Null

function Say($text, $icon = 'Information') {
  [void][System.Windows.Forms.MessageBox]::Show($text, 'CueControl', 'OK', $icon)
}
# Desktop window: Edge (built into Windows) or Chrome in app mode, which is a window of its own with no tabs or address bar,
# its own taskbar button, and its own profile so it never mixes with the operator's web browser.
function Find-AppBrowser {
  $c = @(
    "${env:ProgramFiles(x86)}\Microsoft\Edge\Application\msedge.exe",
    "$env:ProgramFiles\Microsoft\Edge\Application\msedge.exe",
    "$env:ProgramFiles\Google\Chrome\Application\chrome.exe",
    "${env:ProgramFiles(x86)}\Google\Chrome\Application\chrome.exe",
    "$env:LOCALAPPDATA\Google\Chrome\Application\chrome.exe")
  foreach ($p in $c) { if ($p -and (Test-Path $p)) { return $p } }
  return $null
}
function Open-Ui($how) {
  if ($how -eq 'Web') { Start-Process $Url; return }
  $b = Find-AppBrowser
  if (-not $b) {
    Say "The desktop window needs Microsoft Edge or Google Chrome, and neither was found. CueControl will open in your web browser instead." 'Warning'
    Start-Process $Url; return
  }
  $a = "--app=$Url --user-data-dir=`"$AppProfile`" --window-size=1400,900 --no-first-run --no-default-browser-check --disable-features=msEdgeSidebarV2"
  Start-Process -FilePath $b -ArgumentList $a
}
function Ask($text) {
  return ([System.Windows.Forms.MessageBox]::Show($text, 'CueControl', 'YesNo', 'Question') -eq 'Yes')
}

try {
  # One copy only: a second start just opens the booth page.
  $created = $false
  $mutex = New-Object System.Threading.Mutex($true, 'Local\CueControlTray', [ref]$created)
  if (-not $created) { Open-Ui $Mode; exit 0 }

  $node = (Get-Command node -ErrorAction SilentlyContinue).Source
  if (-not $node) {
    Say "CueControl needs Node.js 22 or newer, and it is not installed on this computer.`n`nInstall the LTS version from https://nodejs.org, then start CueControl again." 'Warning'
    exit 1
  }
  $major = [int](& $node -p "process.versions.node.split('.')[0]")
  if ($major -lt 22) {
    Say "CueControl needs Node.js 22 or newer. This computer has Node.js $major.`n`nInstall the current LTS version from https://nodejs.org, then start CueControl again." 'Warning'
    exit 1
  }
  if (-not (Test-Path (Join-Path $Root 'node_modules'))) {
    Say "First start: CueControl will install its parts now. This needs internet once and can take a minute." 'Information'
    $npm = (Get-Command npm.cmd -ErrorAction SilentlyContinue).Source
    if (-not $npm) { Say 'npm was not found. Reinstall Node.js from https://nodejs.org.' 'Warning'; exit 1 }
    Start-Process -FilePath $npm -ArgumentList 'install', '--omit=dev', '--prefix', "`"$Root`"" -WorkingDirectory $Root -WindowStyle Hidden -Wait
  }

  # Something already answers on the port (for example Start-CueControl.bat is running): do not start a second one.
  $busy = Get-NetTCPConnection -LocalPort $Port -State Listen -ErrorAction SilentlyContinue
  if ($busy) {
    Say "Something is already running on port $Port, so CueControl will not start a second copy.`n`nIf that is CueControl, it will open now." 'Information'
    Open-Ui $Mode
    exit 0
  }

  # ---------- Windows Firewall: Companion and phones connect in over the network ----------
  function Test-Firewall {
    try {
      $t = Get-NetFirewallRule -DisplayName 'CueControl-TCP' -ErrorAction Stop | Get-NetFirewallPortFilter
      $u = Get-NetFirewallRule -DisplayName 'CueControl-UDP' -ErrorAction Stop | Get-NetFirewallPortFilter
      return (($t.LocalPort -contains "$Port") -and ($u.LocalPort -contains "$OscPort"))
    } catch { return $false }
  }
  function Add-Firewall {
    $cmd = "netsh advfirewall firewall delete rule name=CueControl-TCP; netsh advfirewall firewall delete rule name=CueControl-UDP; " +
           "netsh advfirewall firewall add rule name=CueControl-TCP dir=in action=allow protocol=TCP localport=$Port profile=any; " +
           "netsh advfirewall firewall add rule name=CueControl-UDP dir=in action=allow protocol=UDP localport=$OscPort profile=any"
    try {
      Start-Process powershell.exe -Verb RunAs -WindowStyle Hidden -Wait -ArgumentList "-NoProfile -ExecutionPolicy Bypass -Command `"$cmd`""
    } catch { return $false }
    return (Test-Firewall)
  }
  function Ensure-Firewall($askAgain) {
    if (Test-Firewall) { return }
    $declined = Join-Path $LogDir "firewall-declined-$Port"
    if ((-not $askAgain) -and (Test-Path $declined)) { return }
    $q = "Windows Firewall is blocking other devices from reaching CueControl, so Companion calls and crew phones will not connect.`n`n" +
         "Allow CueControl through the firewall now?`n(TCP port $Port, and UDP port $OscPort for the Neo console. Windows will ask for administrator approval.)"
    if (Ask $q) {
      Remove-Item $declined -ErrorAction SilentlyContinue
      if (Add-Firewall) { Say 'Done. Companion and crew phones can now reach CueControl.' }
      else { Say 'The firewall was not changed (administrator approval was not given). Use the tray menu, Allow through Windows Firewall, to try again.' 'Warning' }
    } else {
      Set-Content -Path $declined -Value 'declined'
    }
  }

  # ---------- Desktop icon: always points at the folder this was unzipped to ----------
  function Ensure-Shortcut {
    try {
      $desk = [Environment]::GetFolderPath('Desktop')
      $vbs  = Join-Path $Root 'CueControl.vbs'
      $ws = New-Object -ComObject WScript.Shell
      # The single icon from earlier versions is replaced by the two below.
      $old = Join-Path $desk 'CueControl.lnk'
      if (Test-Path $old) { if ($ws.CreateShortcut($old).Arguments -eq "`"$vbs`"") { Remove-Item $old -ErrorAction SilentlyContinue } }
      foreach ($def in @(@('CueControl Desktop', 'desktop', 'CueControl in its own window'), @('CueControl Web', 'web', 'CueControl in your web browser'))) {
        $lnk = Join-Path $desk ($def[0] + '.lnk')
        $lnkArgs = "`"$vbs`" $($def[1])"
        if (Test-Path $lnk) {
          $s = $ws.CreateShortcut($lnk)
          if (($s.Arguments -eq $lnkArgs) -and ($s.WorkingDirectory -eq $Root) -and ($s.IconLocation -like "$IconFile*")) { continue }
        }
        $s = $ws.CreateShortcut($lnk)
        $s.TargetPath       = Join-Path $env:WINDIR 'System32\wscript.exe'
        $s.Arguments        = $lnkArgs
        $s.WorkingDirectory = $Root
        $s.IconLocation     = "$IconFile,0"
        $s.Description      = $def[2] + ' (Upstage Systems)'
        $s.Save()
      }
    } catch { }
  }

  # ---------- The server ----------
  function Start-Server {
    if (Test-Path $LogFile) { Move-Item $LogFile "$LogFile.old" -Force -ErrorAction SilentlyContinue }
    if (Test-Path $ErrFile) { Move-Item $ErrFile "$ErrFile.old" -Force -ErrorAction SilentlyContinue }
    $env:PORT = "$Port"
    $env:CUECONTROL_TRAY = '1'
    $script:proc = Start-Process -FilePath $node -ArgumentList 'src\server.js' -WorkingDirectory $Root -WindowStyle Hidden `
      -RedirectStandardOutput $LogFile -RedirectStandardError $ErrFile -PassThru
    $script:warnedStopped = $false
  }
  function Wait-Server {
    for ($i = 0; $i -lt 40; $i++) {
      if ($script:proc.HasExited) { return $false }
      try { Invoke-WebRequest -Uri "http://127.0.0.1:$Port/api/node" -UseBasicParsing -TimeoutSec 1 | Out-Null; return $true } catch { Start-Sleep -Milliseconds 500 }
    }
    return $false
  }
  function Stop-Server {
    if ($script:proc -and -not $script:proc.HasExited) {
      try { Invoke-WebRequest -Uri "http://127.0.0.1:$Port/api/quit" -Method Post -UseBasicParsing -TimeoutSec 3 | Out-Null } catch { }
      if (-not $script:proc.WaitForExit(5000)) { & taskkill.exe /PID $script:proc.Id /T /F | Out-Null }
    }
  }

  Start-Server
  if (-not (Wait-Server)) {
    $why = ''
    if (Test-Path $ErrFile) { $why = (Get-Content $ErrFile -Tail 8 -ErrorAction SilentlyContinue) -join "`n" }
    Say "CueControl did not start.`n`n$why`n`nThe log is in: $LogDir" 'Error'
    exit 1
  }

  # ---------- Tray icon ----------
  $ni = New-Object System.Windows.Forms.NotifyIcon
  if (Test-Path $IconFile) { $ni.Icon = New-Object System.Drawing.Icon($IconFile) } else { $ni.Icon = [System.Drawing.SystemIcons]::Application }
  $ni.Text = 'CueControl is running'
  $menu = New-Object System.Windows.Forms.ContextMenuStrip
  $miOpen = $menu.Items.Add('Open desktop window')
  $miOpen.Font = New-Object System.Drawing.Font($miOpen.Font, [System.Drawing.FontStyle]::Bold)
  $miWeb  = $menu.Items.Add('Open in web browser')
  $miLog  = $menu.Items.Add('View log')
  $miRestart = $menu.Items.Add('Restart CueControl')
  [void]$menu.Items.Add('-')
  $miFw   = $menu.Items.Add('Allow through Windows Firewall...')
  $miLnk  = $menu.Items.Add('Create desktop icons')
  [void]$menu.Items.Add('-')
  $miQuit = $menu.Items.Add('Quit CueControl')
  $ni.ContextMenuStrip = $menu

  $miOpen.add_Click({ Open-Ui 'Desktop' })
  $miWeb.add_Click({ Open-Ui 'Web' })
  $ni.add_DoubleClick({ Open-Ui $Mode })
  $miLog.add_Click({ Start-Process notepad.exe $LogFile })
  $miFw.add_Click({ Ensure-Firewall $true })
  $miLnk.add_Click({ Ensure-Shortcut; Say 'The CueControl Desktop and CueControl Web icons are on your desktop.' })
  $miRestart.add_Click({
    $ni.Text = 'CueControl is restarting...'
    Stop-Server
    Start-Server
    if (Wait-Server) { $ni.Text = 'CueControl is running' } else { $ni.Text = 'CueControl stopped'; Say 'CueControl did not restart. Open the log from the tray menu.' 'Warning' }
  })
  $miQuit.add_Click({
    if (Ask 'Stop CueControl? Nobody can call cues, and Companion and crew phones will disconnect, until it is started again.') {
      $script:quitting = $true
      $ni.Text = 'CueControl is stopping...'
      Stop-Server
      $ni.Visible = $false
      [System.Windows.Forms.Application]::Exit()
    }
  })

  # Tell the operator if the server stops by itself.
  $timer = New-Object System.Windows.Forms.Timer
  $timer.Interval = 3000
  $timer.add_Tick({
    if ($script:quitting) { return }
    if ($script:proc -and $script:proc.HasExited -and -not $script:warnedStopped) {
      $script:warnedStopped = $true
      $ni.Text = 'CueControl stopped'
      $ni.ShowBalloonTip(8000, 'CueControl stopped', 'The server is not running. Right-click the tray icon and choose Restart CueControl.', 'Error')
    }
  })
  $timer.Start()

  $ni.Visible = $true
  Ensure-Shortcut
  Open-Ui $Mode
  $ni.ShowBalloonTip(3000, 'CueControl is running', 'Right-click this icon for the menu.', 'Info')
  Ensure-Firewall $false

  [System.Windows.Forms.Application]::Run()

  $timer.Stop()
  $ni.Visible = $false
  $ni.Dispose()
  try { $mutex.ReleaseMutex() } catch { }
} catch {
  try { Add-Content -Path (Join-Path $LogDir 'tray-error.log') -Value ("{0}  {1}" -f (Get-Date), $_ | Out-String) } catch { }
  Say ("CueControl hit a problem:`n`n" + $_.Exception.Message + "`n`nDetails are in: $LogDir") 'Error'
  exit 1
}
