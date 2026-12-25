Set WshShell = CreateObject("WScript.Shell")
Set FSO = CreateObject("Scripting.FileSystemObject")
appDir = FSO.GetParentFolderName(FSO.GetParentFolderName(WScript.ScriptFullName))
WshShell.CurrentDirectory = appDir
nodePath = FSO.BuildPath(appDir, "runtime\node.exe")
If Not FSO.FileExists(nodePath) Then nodePath = "node.exe"
WshShell.Run """" & nodePath & """ server.js", 0, False
