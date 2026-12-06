Option Explicit
Dim fso, shell, scriptsDir, repoDir, entryScript, nodeExe, cmd
Set fso = CreateObject("Scripting.FileSystemObject")
Set shell = CreateObject("WScript.Shell")
scriptsDir = fso.GetParentFolderName(WScript.ScriptFullName)
repoDir = fso.GetParentFolderName(scriptsDir)
entryScript = scriptsDir & "\start-service.mjs"
nodeExe = "C:\Program Files\nodejs\node.exe"
If Not fso.FileExists(nodeExe) Then
  nodeExe = "node.exe"
End If
shell.CurrentDirectory = repoDir
cmd = """" & nodeExe & """ """ & entryScript & """"
shell.Run cmd, 0, False
