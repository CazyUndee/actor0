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
'
' A shell process is not the same thing as a window. A launch killed halfway
' leaves `neutralino-win_x64.exe` running with no window at all, and a check that
' asks "is the process there?" then answers "already running" and quits silently
' — so the next clicks on the shortcut do nothing. That is what "it just does not
' appear" is.
'
' So the question is asked about the *window*: `AppActivate` looks for a window
' whose title starts with ours, which is a single window-message call and costs
' nothing. When it finds one, this is a second launch and the window is brought
' forward, which is also what a person clicking the shortcut a second time wants.
' When it does not, the app starts — no process list, no kill, and nothing that
' can mistake a windowless leftover for a running app.
'
' It deliberately does not clean up the leftover: matching `neutralino-win_x64`
' by image name also matches any *other* Neutralino app on the machine, and our
' own shell can appear as more than one row, so a "kill the windowless ones" rule
' is a rule that can kill the window somebody is waiting for.
Dim logFile, log, t0, q
logFile = fso.GetSpecialFolder(2).Path & "\actor0-launch.log"
q = Chr(34)
Set log = fso.CreateTextFile(logFile, True)
t0 = Timer
log.WriteLine "t=0ms launcher start"

Dim alreadyOpen, listOut
On Error Resume Next
alreadyOpen = sh.AppActivate("actor0")
If Err.Number <> 0 Then alreadyOpen = False
On Error GoTo 0
log.WriteLine "t=" & Int((Timer - t0) * 1000) & "ms appActivate=" & alreadyOpen
If alreadyOpen Then
  sh.Run "powershell.exe -NoProfile -ExecutionPolicy Bypass -WindowStyle Hidden -File " & q & here & "\win-frameless.ps1" & q & " -Restore", 0, False
  log.Close
  WScript.Quit 0
End If

' AppActivate answers False for a *minimized* window, so the check above is not
' the whole question: a minimized app would look absent and this file would start
' a second instance beside it, with a second agent. The launcher's own port file
' is the cheap second opinion — run.mjs deletes it when the window closes, so its
' presence means an app is (or just was) running, and the pid inside says whether
' that is still true.
Dim portFile2, agentAlive, portText, pidMatch, pidFound, pidText, pidFile
portFile2 = here & "\..\resources\app\agent-port.json"
agentAlive = False
On Error Resume Next
If fso.FileExists(portFile2) Then
  Set listOut = fso.OpenTextFile(portFile2, 1, False)
  portText = listOut.ReadAll()
  listOut.Close
  Set pidMatch = New RegExp
  pidMatch.Pattern = """pid""" & "\s*:\s*(\d+)"
  If pidMatch.Test(portText) Then
    Set pidFound = pidMatch.Execute(portText)
    pidText = pidFound.Item(0).SubMatches.Item(0)
    pidFile = fso.GetSpecialFolder(2).Path & "\actor0-pid.txt"
    fso.DeleteFile pidFile, True
    sh.Run "cmd /c tasklist /fi " & q & "pid eq " & pidText & q & " /nh > " & q & pidFile & q, 0, True
    Set listOut = fso.OpenTextFile(pidFile, 1, False)
    If InStr(listOut.ReadAll(), "node.exe") > 0 Then agentAlive = True
    listOut.Close
    fso.DeleteFile pidFile, True
  End If
End If
On Error GoTo 0
log.WriteLine "t=" & Int((Timer - t0) * 1000) & "ms live agent record=" & agentAlive
If agentAlive Then
  sh.Run "powershell.exe -NoProfile -ExecutionPolicy Bypass -WindowStyle Hidden -File " & q & here & "\win-frameless.ps1" & q & " -Restore", 0, False
  log.Close
  WScript.Quit 0
End If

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
