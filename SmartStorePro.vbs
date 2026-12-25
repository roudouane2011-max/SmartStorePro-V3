' SMART STORE PRO v3 - Silent Launcher (EL GOLEA DEV)
' Launches server with SW_HIDE (no command prompt) and opens native app window
Set WshShell = CreateObject("WScript.Shell")
Set FSO = CreateObject("Scripting.FileSystemObject")
appDir = FSO.GetParentFolderName(WScript.ScriptFullName)
WshShell.CurrentDirectory = appDir

' 1. Check if server is already running on port 3003
Dim http, isRunning
isRunning = False
On Error Resume Next
Set http = CreateObject("MSXML2.ServerXMLHTTP.6.0")
http.open "GET", "http://127.0.0.1:3003/api/licence/status", False
http.setTimeouts 600, 600, 600, 600
http.send
If Err.Number = 0 And http.status > 0 Then
    isRunning = True
End If
Err.Clear

' 2. If not running, start node server.js completely hidden (0 = SW_HIDE)
If Not isRunning Then
    Dim nodePath
    nodePath = FSO.BuildPath(appDir, "runtime\node.exe")
    If Not FSO.FileExists(nodePath) Then nodePath = "node.exe"
    WshShell.Run """" & nodePath & """ server.js", 0, False
    Dim i
    For i = 1 To 30
        WScript.Sleep 150
        http.open "GET", "http://127.0.0.1:3003/api/licence/status", False
        http.send
        If Err.Number = 0 And http.status > 0 Then
            isRunning = True
            Exit For
        End If
        Err.Clear
    Next
End If
On Error GoTo 0

' 3. Locate Chrome or Edge for dedicated App Mode window
Dim chromePath, edgePath, appUrl
appUrl = "http://localhost:3003"

chromePath = WshShell.ExpandEnvironmentStrings("%ProgramFiles%") & "\Google\Chrome\Application\chrome.exe"
If Not FSO.FileExists(chromePath) Then
    chromePath = WshShell.ExpandEnvironmentStrings("%ProgramFiles(x86)%") & "\Google\Chrome\Application\chrome.exe"
End If
If Not FSO.FileExists(chromePath) Then
    chromePath = WshShell.ExpandEnvironmentStrings("%LocalAppData%") & "\Google\Chrome\Application\chrome.exe"
End If

edgePath = WshShell.ExpandEnvironmentStrings("%ProgramFiles(x86)%") & "\Microsoft\Edge\Application\msedge.exe"
If Not FSO.FileExists(edgePath) Then
    edgePath = WshShell.ExpandEnvironmentStrings("%ProgramFiles%") & "\Microsoft\Edge\Application\msedge.exe"
End If

If FSO.FileExists(chromePath) Then
    WshShell.Run """" & chromePath & """ --app=" & appUrl, 1, False
ElseIf FSO.FileExists(edgePath) Then
    WshShell.Run """" & edgePath & """ --app=" & appUrl, 1, False
Else
    WshShell.Run appUrl, 1, False
End If
