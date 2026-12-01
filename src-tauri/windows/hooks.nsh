; Hooks NSIS de SavIDE (bundle.windows.nsis.installerHooks).
; Avant de copier les fichiers (installation, mise a jour) et avant de les effacer
; (desinstallation) : arret de TOUT processus lance depuis le dossier de l'appli (appli,
; demon --daemon, noyaux python.exe de python-runtime, cua-driver et son demon serve...),
; sinon « Erreur lors de l'ouverture du fichier en ecriture : ...\python-runtime\...\*.pyd ».
;
; Le travail est fait par arret-processus.ps1 (meme dossier, lu aussi par updater.rs) :
; voir ses commentaires. Deux pieges evites ici :
; - l'installeur NSIS est 32 bits : « powershell » y designe celui de SysWOW64 (32 bits),
;   dont Get-Process .Path est vide pour les exe 64 bits (l'ancien hook ne tuait RIEN).
;   On lance donc le PowerShell 64 bits ($WINDIR\Sysnative\...) et le script lit le chemin
;   des exe par Win32_Process (juste aussi en 32 bits) ;
; - une commande nsExec est limitee a 1024 caracteres (NSIS_MAX_STRLEN) : le script est
;   un fichier extrait dans $PLUGINSDIR, pas une longue ligne -Command.
; Secours si PowerShell ne repond pas : taskkill /T par le nom de l'exe de l'appli.
!ifndef AXE_HOOKS_DIR
  !define AXE_HOOKS_DIR "${__FILEDIR__}"
!endif

!macro AXE_ARRET_PROCESSUS
  Push $0
  Push $1
  InitPluginsDir
  File "/oname=$PLUGINSDIR\arret-processus.ps1" "${AXE_HOOKS_DIR}\arret-processus.ps1"
  StrCpy $1 "$WINDIR\System32\WindowsPowerShell\v1.0\powershell.exe"
  ${If} ${FileExists} "$WINDIR\Sysnative\WindowsPowerShell\v1.0\powershell.exe"
    StrCpy $1 "$WINDIR\Sysnative\WindowsPowerShell\v1.0\powershell.exe"
  ${EndIf}
  nsExec::Exec `"$1" -NoProfile -NonInteractive -ExecutionPolicy Bypass -File "$PLUGINSDIR\arret-processus.ps1" -Dossier "$INSTDIR"`
  Pop $0
  ${If} $0 != 0
    nsExec::Exec `"$SYSDIR\taskkill.exe" /F /T /IM "${MAINBINARYNAME}.exe"`
    Pop $0
    Sleep 1500
  ${EndIf}
  Pop $1
  Pop $0
!macroend

!macro NSIS_HOOK_PREINSTALL
  !insertmacro AXE_ARRET_PROCESSUS
!macroend

!macro NSIS_HOOK_PREUNINSTALL
  !insertmacro AXE_ARRET_PROCESSUS
!macroend
