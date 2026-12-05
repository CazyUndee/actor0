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

' Do not use AppActivate by title: a terminal or browser named actor0 can
' match it. run.mjs owns the instance and can restore its actual shell child.
Dim logFile, log, t0, q
logFile = fso.GetSpecialFolder(2).Path & "\actor0-launch.log"
q = Chr(34)
Set log = fso.CreateTextFile(logFile, True)
t0 = Timer
log.WriteLine "t=0ms launcher start"

' --- where is node ---------------------------------------------------------
'
' The well-known install locations first. `where` is correct and costs a cmd
' process (and, on a cold start, a PATH search over every directory in it); the
' default installer path is where node is on the machine that has the shortcut,
' so it answers in a file-exists check — and a file-exists check does not flash a
' console the way Exec does.
Function FindOnPath(name)
  Dim candidates, i
  candidates = Array( _
    sh.ExpandEnvironmentStrings("%ProgramFiles%\nodejs\" & name), _
    sh.ExpandEnvironmentStrings("%ProgramW6432%\nodejs\" & name), _
    sh.ExpandEnvironmentStrings("%LOCALAPPDATA%\Programs\nodejs\" & name), _
    sh.ExpandEnvironmentStrings("%APPDATA%\npm\" & name) )
  FindOnPath = ""
  For i = 0 To UBound(candidates)
    If fso.FileExists(candidates(i)) Then
      FindOnPath = candidates(i)
      Exit Function
    End If
  Next
  Dim outFile, exec, line
  outFile = fso.GetSpecialFolder(2).Path & "\actor0-where.txt"
  On Error Resume Next
  sh.Run "cmd /c where " & name & " > " & q & outFile & q, 0, True
  If fso.FileExists(outFile) Then
    Set exec = fso.OpenTextFile(outFile, 1, False)
    If Not exec.AtEndOfStream Then line = exec.ReadLine()
    exec.Close
    fso.DeleteFile outFile, True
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
  log.WriteLine "t=" & Int((Timer - t0) * 1000) & "ms node not found"
  log.Close
  MsgBox "actor0: node.exe was not found on PATH, so the dev copy cannot start." & vbCrLf & _
         "Install Node, or run `node scripts/run.mjs --window` from the project.", 16, "actor0"
  WScript.Quit 1
End If
log.WriteLine "t=" & Int((Timer - t0) * 1000) & "ms node=" & nodeExe

' --- start it --------------------------------------------------------------

command = """" & nodeExe & """ """ & here & "\run.mjs"" --window"
sh.CurrentDirectory = fso.GetParentFolderName(here)
' 0 = hidden, False = do not wait: run.mjs stays alive as the agent for as long
' as the window is open, and a shortcut that waits would keep a process around
' for the whole session.
sh.Run command, 0, False
log.WriteLine "t=" & Int((Timer - t0) * 1000) & "ms run.mjs started"
' The launcher's own job ends here: run.mjs starts the agent and the window, so
' anything after this line in the log is run.mjs' report, not this file's.
log.Close
