Option Explicit

Dim hostName, validator, appUrl, shell
hostName = Trim(InputBox("Enter the server computer IP address or host name (port 3003).", "SmartStorePro Cashier Client"))
If hostName = "" Then WScript.Quit

Set validator = New RegExp
validator.Pattern = "^[A-Za-z0-9][A-Za-z0-9.-]{0,252}[A-Za-z0-9]$"
If Not validator.Test(hostName) Or InStr(hostName, "..") > 0 Then
    MsgBox "Enter only a server IP address or host name, without http:// or a port.", vbExclamation, "Invalid server address"
    WScript.Quit 1
End If

appUrl = "http://" & hostName & ":3003/login.html"
Set shell = CreateObject("WScript.Shell")
shell.Run """" & appUrl & """", 1, False
