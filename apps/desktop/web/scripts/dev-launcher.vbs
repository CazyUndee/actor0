' actor0 dev launcher.
'
' The Start Menu shortcut that scripts/register-app.mjs creates points here, so
' that typing "actor0" into Windows search starts the working copy the same way
' `node scripts/run.mjs --window` does — no console window, because wscript runs
' this silently and node inherits nothing visible.
'
' Three things this has to get right that a bare .lnk to run.mjs would not:
'
'   * the working directory, because run.mjs resolves resources relative to the
'     web root and a shortcut's default working directory is wherever the shell
'     happens to be;
'   * node itself, found rather than assumed: a Start Menu launch is not the
'     terminal you installed node from, and a shortcut that dies on a PATH that
'     does not include it is a shortcut that silently does nothing;
'   * one instance. Two copies would each start an agent and overwrite
'     resources\app\agent-port.json, so the second window would talk to the first
'     window's agent.
Option Explicit

Dim sh, fso, here, nodeExe, command
Set sh = CreateObject("WScript.Shell")
Set fso = CreateObject("Scripting.FileSystemObject")
here = fso.GetParentFolderName(WScript.ScriptFullName)

' --- already running? ------------------------------------------------------

Dim svc, running
Set svc = GetObject("winmgmts:\\.\root\cimv2")
running = svc.ExecQuery("SELECT ProcessId FROM Win32_Process WHERE Name='neutralino-win_x64.exe'").Count
If running > 0 Then
  WScript.Quit 0
End If

' --- where is node ---------------------------------------------------------

Function FindOnPath(name)
  Dim exec, line
  FindOnPath = ""
  On Error Resume Next
  Set exec = sh.Exec("cmd /c where " & name)
  If Err.Number = 0 Then
    line = exec.StdOut.ReadLine()
    If Not IsEmpty(line) And Len(Trim(line)) > 0 Then FindOnPath = Trim(line)
  End If
  On Error GoTo 0
End Function

nodeExe = FindOnPath("node.exe")
If nodeExe = "" Then
  If fso.FileExists(sh.ExpandEnvironmentStrings("%ProgramFiles%\nodejs\node.exe")) Then
    nodeExe = sh.ExpandEnvironmentStrings("%ProgramFiles%\nodejs\node.exe")
  End If
End If
If nodeExe = "" Then
  MsgBox "actor0: node.exe was not found on PATH, so the dev copy cannot start." & vbCrLf & _
         "Install Node, or run `node scripts/run.mjs --window` from the project.", 16, "actor0"
  WScript.Quit 1
End If

' --- start it --------------------------------------------------------------

command = """" & nodeExe & """ """ & here & "\run.mjs"" --window"
sh.CurrentDirectory = fso.GetParentFolderName(here)
' 0 = hidden, False = do not wait: run.mjs stays alive as the agent for as long
' as the window is open, and a shortcut that waits would keep a process around
' for the whole session.
sh.Run command, 0, False
