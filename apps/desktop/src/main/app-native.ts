/**
 * Looks at and operates a native window (Rust, .NET, Qt and the like) through Windows' accessibility interface.
 * One Windows PowerShell script does the work, so nothing native has to be compiled or packaged with KAI.
 */
import { spawn } from 'node:child_process';
import { promises as fs } from 'node:fs';
import path from 'node:path';

export interface NativeWindow { handle: string; title: string; pid: number; width: number; height: number }
export interface NativeElement {
  runtimeId: string;
  role: string;
  name: string;
  x: number;
  y: number;
  width: number;
  height: number;
  value?: string;
  disabled?: boolean;
  checked?: boolean;
}

export type NativeRequest =
  | { op: 'windows'; pids: number[]; since: number }
  | { op: 'screenshot'; handle: string }
  | { op: 'snapshot'; handle: string }
  | { op: 'invoke'; handle: string; runtimeId: string }
  | { op: 'setValue'; handle: string; runtimeId: string; text: string }
  | { op: 'close'; handle: string }
  | { op: 'mouse'; handle: string; x: number; y: number; double?: boolean; right?: boolean }
  | { op: 'wheel'; handle: string; x: number; y: number; delta: number }
  | { op: 'text'; handle: string; text: string }
  | { op: 'key'; handle: string; vk: number; modifiers: number[] };

export type NativeDriver = (request: NativeRequest) => Promise<any>;

export const NATIVE_SCRIPT = String.raw`
$ErrorActionPreference = 'Stop'
[Console]::OutputEncoding = [Text.Encoding]::UTF8
[Console]::InputEncoding = [Text.Encoding]::UTF8
Add-Type -AssemblyName System.Drawing, UIAutomationClient, UIAutomationTypes, UIAutomationClientsideProviders, WindowsBase
Add-Type @'
using System;
using System.Collections.Generic;
using System.Runtime.InteropServices;
using System.Text;
public static class KaiWin {
  [StructLayout(LayoutKind.Sequential)] public struct RECT { public int Left, Top, Right, Bottom; }
  [StructLayout(LayoutKind.Sequential)] public struct POINT { public int X, Y; }
  public delegate bool EnumProc(IntPtr h, IntPtr l);
  [DllImport("user32.dll")] public static extern bool EnumWindows(EnumProc f, IntPtr l);
  [DllImport("user32.dll")] public static extern bool IsWindowVisible(IntPtr h);
  [DllImport("user32.dll")] public static extern uint GetWindowThreadProcessId(IntPtr h, out uint pid);
  [DllImport("user32.dll", CharSet = CharSet.Unicode)] public static extern int GetWindowText(IntPtr h, StringBuilder s, int n);
  [DllImport("user32.dll")] public static extern bool GetWindowRect(IntPtr h, out RECT r);
  [DllImport("user32.dll")] public static extern bool PrintWindow(IntPtr h, IntPtr dc, uint flags);
  [DllImport("user32.dll")] public static extern bool ShowWindow(IntPtr h, int cmd);
  [DllImport("user32.dll")] public static extern bool IsIconic(IntPtr h);
  [DllImport("user32.dll")] public static extern bool SetForegroundWindow(IntPtr h);
  [DllImport("user32.dll")] public static extern IntPtr GetForegroundWindow();
  [DllImport("user32.dll")] public static extern bool PostMessage(IntPtr h, uint msg, IntPtr w, IntPtr l);
  [DllImport("user32.dll")] public static extern bool SetCursorPos(int x, int y);
  [DllImport("user32.dll")] public static extern bool GetCursorPos(out POINT p);
  [DllImport("user32.dll")] public static extern void mouse_event(uint flags, int dx, int dy, int data, UIntPtr extra);
  [DllImport("user32.dll")] public static extern void keybd_event(byte vk, byte scan, uint flags, UIntPtr extra);
  [DllImport("user32.dll")] public static extern bool SetProcessDPIAware();
  [DllImport("user32.dll")] public static extern IntPtr GetWindowDpiAwarenessContext(IntPtr h);
  [DllImport("user32.dll")] public static extern int GetAwarenessFromDpiAwarenessContext(IntPtr c);
  [DllImport("user32.dll")] public static extern uint GetDpiForSystem();
  public static List<IntPtr> Top() {
    var list = new List<IntPtr>();
    EnumWindows(delegate(IntPtr h, IntPtr l) { if (IsWindowVisible(h)) list.Add(h); return true; }, IntPtr.Zero);
    return list;
  }
}
'@
[void][KaiWin]::SetProcessDPIAware()
$req = [Console]::In.ReadToEnd() | ConvertFrom-Json

function Get-Rect($h) { $r = New-Object KaiWin+RECT; [void][KaiWin]::GetWindowRect($h, [ref]$r); $r }

# Without these, WinForms and other classic controls all report as nameless panes. Registering only works once the
# accessibility client has been used, hence the look at the desktop first.
function Register-Providers {
  $null = [Windows.Automation.AutomationElement]::RootElement.Current.Name
  [Windows.Automation.ClientSettings]::RegisterClientSideProviderAssembly([Reflection.Assembly]::LoadWithPartialName('UIAutomationClientsideProviders').GetName())
}

# Window pixels per screenshot pixel. An app that does not handle display scaling draws itself smaller than its
# window on screen and is stretched; a wide window is narrowed to 1280. Positions are given in screenshot pixels.
function Get-Scale($h, $width) {
  $stretch = 1.0
  if ([KaiWin]::GetAwarenessFromDpiAwarenessContext([KaiWin]::GetWindowDpiAwarenessContext($h)) -eq 0) { $stretch = [KaiWin]::GetDpiForSystem() / 96.0 }
  $stretch * [Math]::Max(1.0, $width / $stretch / 1280.0)
}

function Find-Element($h, $runtimeId) {
  Register-Providers
  $root = [Windows.Automation.AutomationElement]::FromHandle($h)
  foreach ($e in $root.FindAll([Windows.Automation.TreeScope]::Subtree, [Windows.Automation.Condition]::TrueCondition)) {
    if (($e.GetRuntimeId() -join '.') -eq $runtimeId) { return $e }
  }
  throw 'That control is gone. Take a fresh app_snapshot.'
}

function Set-Front($h) {
  if ([KaiWin]::IsIconic($h)) { [void][KaiWin]::ShowWindow($h, 9) }
  # Windows only lets a background process take the front after it has sent input of its own.
  [KaiWin]::keybd_event(0x12, 0, 0, [UIntPtr]::Zero); [KaiWin]::keybd_event(0x12, 0, 2, [UIntPtr]::Zero)
  [void][KaiWin]::SetForegroundWindow($h)
  Start-Sleep -Milliseconds 150
  if ([KaiWin]::GetForegroundWindow() -ne $h) { throw 'Windows did not bring the app to the front, so nothing was sent to it.' }
}

function Invoke-Request {
  if ($req.op -eq 'windows') {
    $since = [DateTimeOffset]::FromUnixTimeMilliseconds([long]$req.since).LocalDateTime.AddSeconds(-5)
    $all = @(Get-CimInstance Win32_Process -Property ProcessId, ParentProcessId, CreationDate)
    $tree = @{}
    foreach ($p in $req.pids) { $tree[[int]$p] = $true }
    do {
      $grew = $false
      foreach ($p in $all) {
        if (-not $tree.ContainsKey([int]$p.ProcessId) -and $tree.ContainsKey([int]$p.ParentProcessId) -and $p.CreationDate -ge $since) { $tree[[int]$p.ProcessId] = $true; $grew = $true }
      }
    } while ($grew)
    $windows = @()
    foreach ($h in [KaiWin]::Top()) {
      $owner = [uint32]0
      [void][KaiWin]::GetWindowThreadProcessId($h, [ref]$owner)
      if (-not $tree.ContainsKey([int]$owner)) { continue }
      $r = Get-Rect $h
      $title = New-Object Text.StringBuilder 300
      [void][KaiWin]::GetWindowText($h, $title, 300)
      $iconic = [KaiWin]::IsIconic($h)
      if (-not $iconic -and (($r.Right - $r.Left) -lt 60 -or ($r.Bottom - $r.Top) -lt 60)) { continue }
      $windows += @{ handle = "$($h.ToInt64())"; title = "$title"; pid = [int]$owner; width = $r.Right - $r.Left; height = $r.Bottom - $r.Top }
    }
    $alive = @($all | Where-Object { $tree.ContainsKey([int]$_.ProcessId) -and $_.CreationDate -ge $since } | ForEach-Object { [int]$_.ProcessId })
    return @{ windows = @($windows); pids = $alive }
  }

  $h = [IntPtr][long]$req.handle
  if ($req.op -eq 'close') { [void][KaiWin]::PostMessage($h, 0x10, [IntPtr]::Zero, [IntPtr]::Zero); return @{ done = $true } }
  if ([KaiWin]::IsIconic($h)) { [void][KaiWin]::ShowWindow($h, 4); Start-Sleep -Milliseconds 300 }
  $r = Get-Rect $h
  $w = $r.Right - $r.Left; $ht = $r.Bottom - $r.Top

  if ($req.op -eq 'screenshot') {
    $stretch = 1.0
    if ([KaiWin]::GetAwarenessFromDpiAwarenessContext([KaiWin]::GetWindowDpiAwarenessContext($h)) -eq 0) { $stretch = [KaiWin]::GetDpiForSystem() / 96.0 }
    $bmp = New-Object Drawing.Bitmap ([int]($w / $stretch)), ([int]($ht / $stretch))
    $g = [Drawing.Graphics]::FromImage($bmp)
    $dc = $g.GetHdc()
    $ok = [KaiWin]::PrintWindow($h, $dc, 2)
    $g.ReleaseHdc($dc); $g.Dispose()
    if (-not $ok) { throw 'Windows could not capture that window.' }
    if ($bmp.Width -gt 1280) { $small = New-Object Drawing.Bitmap $bmp, 1280, ([int]($bmp.Height * 1280 / $bmp.Width)); $bmp.Dispose(); $bmp = $small }
    $stream = New-Object IO.MemoryStream
    $bmp.Save($stream, [Drawing.Imaging.ImageFormat]::Png)
    return @{ png = [Convert]::ToBase64String($stream.ToArray()); width = $bmp.Width; height = $bmp.Height; scale = (Get-Scale $h $w) }
  }

  if ($req.op -eq 'snapshot') {
    Register-Providers
    $root = [Windows.Automation.AutomationElement]::FromHandle($h)
    $elements = @()
    $scale = Get-Scale $h $w
    foreach ($e in $root.FindAll([Windows.Automation.TreeScope]::Descendants, [Windows.Automation.Condition]::TrueCondition)) {
      if ($elements.Count -ge 250) { break }
      try {
        $c = $e.Current
        $b = $c.BoundingRectangle
        # The window's own title bar and system menu are not part of the app.
        if (($c.ControlType -eq [Windows.Automation.ControlType]::TitleBar) -or ($c.Name -like 'System*' -and (@([Windows.Automation.ControlType]::MenuBar, [Windows.Automation.ControlType]::MenuItem) -contains $c.ControlType))) { continue }
        if ($c.IsOffscreen -or $b.IsEmpty -or $b.Width -lt 2 -or $b.Height -lt 2) { continue }
        $role = $c.ControlType.ProgrammaticName -replace '^ControlType\.', ''
        if (-not $c.Name -and @('Pane', 'Group', 'Custom', 'Window', 'TitleBar') -contains $role) { continue }
        $item = @{ runtimeId = ($e.GetRuntimeId() -join '.'); role = $role.ToLower(); name = "$($c.Name)"; x = [int](($b.X - $r.Left) / $scale); y = [int](($b.Y - $r.Top) / $scale); width = [int]($b.Width / $scale); height = [int]($b.Height / $scale) }
        if (-not $c.IsEnabled) { $item.disabled = $true }
        $p = $null
        if (-not $c.IsPassword -and $e.TryGetCurrentPattern([Windows.Automation.ValuePattern]::Pattern, [ref]$p) -and $p.Current.Value -and $p.Current.Value -cne $c.Name) { $item.value = "$($p.Current.Value)" }
        if ($e.TryGetCurrentPattern([Windows.Automation.TogglePattern]::Pattern, [ref]$p)) { $item.checked = ($p.Current.ToggleState -eq 'On') }
        $elements += $item
      } catch { continue }
    }
    return @{ elements = @($elements); scale = $scale }
  }

  if ($req.op -eq 'invoke') {
    $e = Find-Element $h $req.runtimeId
    $p = $null
    if ($e.TryGetCurrentPattern([Windows.Automation.InvokePattern]::Pattern, [ref]$p)) { $p.Invoke(); return @{ done = $true } }
    if ($e.TryGetCurrentPattern([Windows.Automation.TogglePattern]::Pattern, [ref]$p)) { $p.Toggle(); return @{ done = $true } }
    if ($e.TryGetCurrentPattern([Windows.Automation.SelectionItemPattern]::Pattern, [ref]$p)) { $p.Select(); return @{ done = $true } }
    if ($e.TryGetCurrentPattern([Windows.Automation.ExpandCollapsePattern]::Pattern, [ref]$p)) {
      if ($p.Current.ExpandCollapseState -eq 'Collapsed') { $p.Expand() } else { $p.Collapse() }
      return @{ done = $true }
    }
    return @{ done = $false }
  }

  if ($req.op -eq 'setValue') {
    $e = Find-Element $h $req.runtimeId
    $p = $null
    if ($e.TryGetCurrentPattern([Windows.Automation.ValuePattern]::Pattern, [ref]$p) -and -not $p.Current.IsReadOnly) {
      $p.SetValue([string]$req.text)
      # Some toolkits (egui among them) accept this and change nothing, so the field is read back before it counts.
      Start-Sleep -Milliseconds 300
      $again = (Find-Element $h $req.runtimeId).GetCurrentPattern([Windows.Automation.ValuePattern]::Pattern)
      return @{ done = ($e.Current.IsPassword -or ($again.Current.Value -replace '\r') -ceq ([string]$req.text -replace '\r')) }
    }
    return @{ done = $false }
  }

  Set-Front $h
  if ($req.op -eq 'mouse' -or $req.op -eq 'wheel') {
    if ($req.x -lt 0 -or $req.y -lt 0 -or $req.x -ge $w -or $req.y -ge $ht) { throw 'That point is outside the app window.' }
    $old = New-Object KaiWin+POINT
    [void][KaiWin]::GetCursorPos([ref]$old)
    [void][KaiWin]::SetCursorPos($r.Left + [int]$req.x, $r.Top + [int]$req.y)
    Start-Sleep -Milliseconds 80
    if ($req.op -eq 'wheel') {
      [KaiWin]::mouse_event(0x800, 0, 0, [int](-$req.delta), [UIntPtr]::Zero)
    } else {
      $down = 0x2; $up = 0x4
      if ($req.right) { $down = 0x8; $up = 0x10 }
      $times = 1; if ($req.double) { $times = 2 }
      for ($i = 0; $i -lt $times; $i++) { [KaiWin]::mouse_event($down, 0, 0, 0, [UIntPtr]::Zero); Start-Sleep -Milliseconds 40; [KaiWin]::mouse_event($up, 0, 0, 0, [UIntPtr]::Zero); Start-Sleep -Milliseconds 60 }
    }
    Start-Sleep -Milliseconds 150
    [void][KaiWin]::SetCursorPos($old.X, $old.Y)
    return @{ done = $true }
  }
  if ($req.op -eq 'text') {
    Add-Type -AssemblyName System.Windows.Forms
    $escaped = [regex]::Replace([string]$req.text, '[+^%~(){}\[\]]', '{$0}') -replace '\r?\n', '~'
    [Windows.Forms.SendKeys]::SendWait($escaped)
    return @{ done = $true }
  }
  if ($req.op -eq 'key') {
    foreach ($m in $req.modifiers) { [KaiWin]::keybd_event([byte]$m, 0, 0, [UIntPtr]::Zero) }
    [KaiWin]::keybd_event([byte]$req.vk, 0, 0, [UIntPtr]::Zero)
    [KaiWin]::keybd_event([byte]$req.vk, 0, 2, [UIntPtr]::Zero)
    foreach ($m in $req.modifiers) { [KaiWin]::keybd_event([byte]$m, 0, 2, [UIntPtr]::Zero) }
    return @{ done = $true }
  }
  throw "Unknown request $($req.op)."
}

try { ConvertTo-Json -InputObject (Invoke-Request) -Depth 5 -Compress }
catch { ConvertTo-Json -InputObject @{ error = "$($_.Exception.Message)" } -Compress }
`;

/** Runs the script once per request, writing it to `directory` on first use. */
export function powershellDriver(directory: string): NativeDriver {
  let script: Promise<string> | null = null;
  const prepare = async (): Promise<string> => {
    await fs.mkdir(directory, { recursive: true });
    const file = path.join(directory, 'app-native.ps1');
    await fs.writeFile(file, NATIVE_SCRIPT, 'utf8');
    return file;
  };
  return async (request) => {
    if (process.platform !== 'win32') throw new Error('Driving native app windows works on Windows only.');
    script ??= prepare();
    const file = await script;
    const output = await new Promise<string>((resolve, reject) => {
      const child = spawn('powershell.exe', ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', file], { windowsHide: true, timeout: 60_000 });
      const out: Buffer[] = [];
      const errors: Buffer[] = [];
      child.stdout.on('data', (chunk: Buffer) => out.push(chunk));
      child.stderr.on('data', (chunk: Buffer) => errors.push(chunk));
      child.once('error', reject);
      child.once('close', () => {
        const text = Buffer.concat(out).toString('utf8').trim();
        if (text) resolve(text);
        else reject(new Error(Buffer.concat(errors).toString('utf8').trim().slice(0, 1_000) || 'The window helper gave no answer.'));
      });
      child.stdin.end(JSON.stringify(request), 'utf8');
    });
    const answer = JSON.parse(output.replace(/^\uFEFF/, '')) as { error?: string };
    if (answer.error) throw new Error(answer.error);
    return answer;
  };
}
