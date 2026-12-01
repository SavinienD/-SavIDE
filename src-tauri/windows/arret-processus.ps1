# Arret des processus lances depuis le dossier de l'appli, avant d'installer ou de desinstaller.
# Appele par windows/hooks.nsh (NSIS_HOOK_PREINSTALL / NSIS_HOOK_PREUNINSTALL) et par
# src-tauri/src/updater.rs (mise a jour depuis l'appli). Fichier ASCII (Windows PowerShell 5.1
# lit un .ps1 sans BOM en ANSI).
#
# Pourquoi (bug des mises a jour Windows) : l'installeur NSIS est un exe 32 bits ; le PowerShell
# qu'il lance est donc celui de SysWOW64 (32 bits), et dans ce PowerShell Get-Process .Path
# ($this.MainModule.FileName) est VIDE pour tout exe 64 bits. L'ancien hook ne trouvait donc
# rien ; le KillProcess de Tauri ne tue que l'appli par son nom, sans ses enfants : les noyaux
# python.exe restaient et gardaient leurs .pyd ouverts (erreur d'ouverture en ecriture).
#
# Ici :
# - chemin de l'exe lu par Win32_Process.ExecutablePath (service WMI) : fiable en 32 comme en 64 bits ;
# - jamais soi-meme ni l'appelant direct (installeur, desinstalleur, appli qui se met a jour) ;
#   un ancetre de l'appelant est arrete sans son arbre (pour ne pas tuer l'installeur avec lui) ;
# - d'abord un arret propre : demon (<exe> --daemon shutdown --force), cua-driver stop ;
# - puis arret force, exe d'abord (ils relanceraient leurs noyaux), python.exe ensuite ;
# - on ne sort qu'apres 3 controles vides de suite, puis on attend que python.exe, python3*.dll
#   et cua-driver.exe s'ouvrent en ecriture exclusive (plus aucun processus ne les charge).
# Code de sortie : 0 = plus rien ne tourne depuis le dossier ; 1 = il reste des processus.
# Journal : %TEMP%\axe-arret-processus.log
param(
  [Parameter(Mandatory = $true)][string]$Dossier,
  [int]$Secondes = 30
)
$ErrorActionPreference = 'SilentlyContinue'

$d = $Dossier.Trim().Trim('"').TrimEnd('\')
if ($d.StartsWith('\\?\')) { $d = $d.Substring(4) }
$d = $d + '\'
$journal = Join-Path $env:TEMP 'axe-arret-processus.log'
function Note([string]$t) {
  try { Add-Content -LiteralPath $journal -Value ((Get-Date -Format 'yyyy-MM-dd HH:mm:ss') + " [$PID] " + $t) -Encoding UTF8 } catch {}
}
function Chemin($p) {
  if (-not $p) { return $null }
  $c = [string]$p.ExecutablePath
  if (-not $c) { return $null }
  if ($c.StartsWith('\\?\')) { $c = $c.Substring(4) }
  return $c
}
function Liste {
  $l = @(Get-CimInstance -ClassName Win32_Process)
  if ($l.Count -eq 0) { $l = @(Get-WmiObject -Class Win32_Process) }
  return $l
}
function Du-Dossier($tous) {
  return @($tous | Where-Object {
    $c = Chemin $_
    $c -and $c.StartsWith($d, [System.StringComparison]::OrdinalIgnoreCase) -and $_.ProcessId -ne $PID -and $_.ProcessId -ne $script:appelant
  })
}
function Est-Python($p) { return ([string]$p.Name) -match '^pythonw?(\.exe)?$' }
function Lancer([string]$fichier, [string[]]$arguments, [int]$ms) {
  try {
    $q = Start-Process -FilePath $fichier -ArgumentList $arguments -WindowStyle Hidden -PassThru
    if ($q -and -not $q.WaitForExit($ms)) { Stop-Process -Id $q.Id -Force }
  } catch { Note ("echec du lancement de " + $fichier + " : " + $_) }
}

$tous = Liste
$moi = $tous | Where-Object { $_.ProcessId -eq $PID } | Select-Object -First 1
$script:appelant = if ($moi) { [int]$moi.ParentProcessId } else { 0 }
# Ancetres de l'appelant : arretes sans leur arbre (taskkill /T tuerait aussi l'appelant).
$ancetres = @()
$x = $tous | Where-Object { $_.ProcessId -eq $script:appelant } | Select-Object -First 1
while ($x -and $ancetres.Count -lt 16) {
  $pp = [int]$x.ParentProcessId
  if ($pp -le 4 -or $ancetres -contains $pp) { break }
  $ancetres += $pp
  $x = $tous | Where-Object { $_.ProcessId -eq $pp } | Select-Object -First 1
}

$cibles = @(Du-Dossier $tous)
Note ("PowerShell " + ([IntPtr]::Size * 8) + " bits ; dossier " + $d + " ; appelant " + $script:appelant + " ; " + $cibles.Count + " processus : " + (($cibles | ForEach-Object { [string]$_.ProcessId + ' ' + $_.Name }) -join ', '))
if ($cibles.Count -gt 0) {
  # 1) Arret propre du demon (il arrete ses noyaux Python) : <exe> --daemon shutdown --force --data-dir <dossier>.
  foreach ($p in $cibles) {
    $ligne = [string]$p.CommandLine
    if ($ligne -match '--daemon' -and $ligne -match '\sserve(\s|$)') {
      $argsArret = @('--daemon', 'shutdown', '--force')
      if ($ligne -match '--data-dir\s+(?:"([^"]+)"|(\S+))') {
        $dd = if ($Matches[1]) { $Matches[1] } else { $Matches[2] }
        $argsArret += @('--data-dir', ('"' + $dd + '"'))
      }
      Note ("arret propre du demon " + $p.ProcessId)
      Lancer (Chemin $p) $argsArret 8000
    }
  }
  # 2) Arret propre de cua-driver (son demon serve).
  $cua = Join-Path $d 'cua-driver\cua-driver.exe'
  if ((Test-Path -LiteralPath $cua) -and @($cibles | Where-Object { $_.Name -like 'cua-*' }).Count -gt 0) {
    Note "cua-driver stop"
    Lancer $cua @('stop') 5000
  }
}

# 3) Arret force de ce qui reste, jusqu'a 3 controles vides de suite.
$vides = 0
$tours = [Math]::Max(6, $Secondes * 2)
for ($i = 0; $i -lt $tours; $i++) {
  $reste = @(Du-Dossier (Liste))
  if ($reste.Count -eq 0) {
    $vides++
    if ($vides -ge 3) { break }
  } else {
    $vides = 0
    foreach ($p in @($reste | Sort-Object { Est-Python $_ })) {
      $id = [int]$p.ProcessId
      Note ("arret force " + $id + " " + $p.Name)
      if ($ancetres -contains $id) {
        Stop-Process -Id $id -Force
      } else {
        & "$env:SystemRoot\System32\taskkill.exe" /F /T /PID $id 2>&1 | Out-Null
        Stop-Process -Id $id -Force
      }
    }
  }
  Start-Sleep -Milliseconds 500
}

# 4) Attente que les fichiers soient libres (un exe ou une DLL charges ne s'ouvrent pas en ecriture).
$fichiers = @()
$fichiers += @(Get-ChildItem -LiteralPath (Join-Path $d 'python-runtime') -Filter 'python*' -File | ForEach-Object { $_.FullName })
$fichiers += @((Join-Path $d 'cua-driver\cua-driver.exe') | Where-Object { Test-Path -LiteralPath $_ })
for ($i = 0; $i -lt 20; $i++) {
  $occupes = @($fichiers | Where-Object {
    try { $f = [System.IO.File]::Open($_, 'Open', 'ReadWrite', 'None'); $f.Close(); $false } catch { $true }
  })
  if ($occupes.Count -eq 0) { break }
  if ($i -eq 0) { Note ("fichiers encore ouverts : " + ($occupes -join ', ')) }
  Start-Sleep -Milliseconds 500
}

$fin = @(Du-Dossier (Liste))
if ($fin.Count -gt 0) {
  Note ("RESTE " + (($fin | ForEach-Object { [string]$_.ProcessId + ' ' + $_.Name }) -join ', '))
  exit 1
}
Note "dossier libre"
exit 0
