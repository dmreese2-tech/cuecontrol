' CueControl launcher. Starts the tray app with no command window.
' Double-click this file for the desktop window, or use the CueControl Desktop / CueControl Web icons on the desktop (created the first time).
' Command line: wscript CueControl.vbs web   opens in the web browser instead.
Option Explicit
Dim sh, fso, here, mode
Set sh = CreateObject("WScript.Shell")
Set fso = CreateObject("Scripting.FileSystemObject")
here = fso.GetParentFolderName(WScript.ScriptFullName)
mode = "Desktop"
If WScript.Arguments.Count > 0 Then
  If LCase(WScript.Arguments(0)) = "web" Then mode = "Web"
End If
If Not fso.FileExists(here & "\src\server.js") Then
  MsgBox "CueControl cannot find its files next to this launcher." & vbCrLf & vbCrLf & _
    "Right-click the zip, choose Extract All, and run CueControl.vbs from inside the extracted folder (not from inside the zip).", 48, "CueControl"
  WScript.Quit 1
End If
sh.CurrentDirectory = here
sh.Run "powershell.exe -NoProfile -ExecutionPolicy Bypass -WindowStyle Hidden -File """ & here & "\CueControl-Tray.ps1"" -Mode " & mode, 0, False
