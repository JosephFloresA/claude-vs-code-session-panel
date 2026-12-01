# vscode.ps1 - Estado de las ventanas de VS Code, traerlas a la vista o reiniciar VS Code (Windows PowerShell 5.1+).
#
#   powershell -NoProfile -ExecutionPolicy Bypass -File src\vscode.ps1 -Accion Estado|Mostrar|Reiniciar [-Exe <Code.exe>] [-Force] [-NoStart]
#
#   Estado     procesos Code.exe y sus ventanas: visible, minimizada, fuera de pantalla, en otro escritorio (cloaked)
#   Mostrar    hace visible, restaura y mete en pantalla cada ventana de VS Code y trae la primera al frente
#   Reiniciar  cierra todos los Code.exe y vuelve a abrir VS Code. Se niega si hay una ventana sana (visible, en
#              pantalla y sin minimizar), salvo con -Force. Las conversaciones de Claude Code se retoman desde su
#              historial, pero un turno en curso se corta.
#
# Escribe una sola linea JSON en la salida (la ultima). La usan src/vscode.mjs (panel y CLI) y scripts\reiniciar-vscode.ps1.
# Ver docs/problemas-conocidos.md («VS Code fantasma»). Desde SSH o un servicio Windows no deja ver las ventanas de otra
# sesion: el estado tiene sentido solo en el escritorio de la persona (la tarea programada del panel corre ahi).
param(
    [ValidateSet("Estado", "Mostrar", "Reiniciar")]
    [string]$Accion = "Estado",
    [string]$Exe = "",
    [switch]$Force,
    [switch]$NoStart
)

$ErrorActionPreference = "Stop"
try { [Console]::OutputEncoding = [System.Text.Encoding]::UTF8 } catch {}

function Out-Json($obj) { Write-Output (ConvertTo-Json -InputObject $obj -Depth 5 -Compress); exit 0 }

Add-Type -TypeDefinition @"
using System; using System.Collections.Generic; using System.Runtime.InteropServices; using System.Text;
public static class VsWin {
  public delegate bool EnumProc(IntPtr h, IntPtr l);
  [StructLayout(LayoutKind.Sequential)] public struct RECT { public int L, T, R, B; }
  [DllImport("user32.dll")] static extern bool EnumWindows(EnumProc cb, IntPtr l);
  [DllImport("user32.dll", CharSet = CharSet.Unicode)] static extern int GetWindowText(IntPtr h, StringBuilder s, int n);
  [DllImport("user32.dll", CharSet = CharSet.Unicode)] static extern int GetClassName(IntPtr h, StringBuilder s, int n);
  [DllImport("user32.dll")] public static extern uint GetWindowThreadProcessId(IntPtr h, out uint pid);
  [DllImport("user32.dll")] public static extern bool IsWindowVisible(IntPtr h);
  [DllImport("user32.dll")] public static extern bool IsIconic(IntPtr h);
  [DllImport("user32.dll")] public static extern bool GetWindowRect(IntPtr h, out RECT r);
  [DllImport("user32.dll")] public static extern bool ShowWindow(IntPtr h, int cmd);
  [DllImport("user32.dll")] public static extern bool SetWindowPos(IntPtr h, IntPtr after, int x, int y, int cx, int cy, uint flags);
  [DllImport("user32.dll")] public static extern int GetSystemMetrics(int i);
  [DllImport("user32.dll")] public static extern IntPtr GetForegroundWindow();
  [DllImport("user32.dll")] public static extern bool SetForegroundWindow(IntPtr h);
  [DllImport("user32.dll")] public static extern bool BringWindowToTop(IntPtr h);
  [DllImport("user32.dll")] public static extern bool AttachThreadInput(uint a, uint b, bool attach);
  [DllImport("kernel32.dll")] public static extern uint GetCurrentThreadId();
  [DllImport("dwmapi.dll")] static extern int DwmGetWindowAttribute(IntPtr h, int attr, out int val, int size);

  public static string Title(IntPtr h) { var sb = new StringBuilder(512); GetWindowText(h, sb, 512); return sb.ToString(); }
  public static string Cls(IntPtr h) { var sb = new StringBuilder(256); GetClassName(h, sb, 256); return sb.ToString(); }
  public static bool Cloaked(IntPtr h) { int v; return DwmGetWindowAttribute(h, 14, out v, 4) == 0 && v != 0; }  // DWMWA_CLOAKED

  /** Ventanas de nivel superior con titulo de los procesos dados (incluidas las ocultas). */
  public static List<IntPtr> Of(uint[] pids) {
    var set = new HashSet<uint>(pids); var list = new List<IntPtr>();
    EnumWindows((h, l) => {
      uint p; GetWindowThreadProcessId(h, out p);
      if (set.Contains(p) && Cls(h) == "Chrome_WidgetWin_1" && Title(h).Length > 0) list.Add(h);
      return true;
    }, IntPtr.Zero);
    return list;
  }

  /**
   * Pide el frente SIN AttachThreadInput: el 2026-11-29 la version con AttachThreadInput + BringWindowToTop +
   * ShowWindow, aplicada a un VS Code que ya estaba al frente, lo dejo invisible y termino en un VS Code «fantasma».
   * Si Windows no concede el frente, la ventana parpadea en la barra de tareas; ya quedo visible y en pantalla.
   */
  public static void Front(IntPtr h) {
    if (GetForegroundWindow() == h) return;
    SetForegroundWindow(h);
  }
}
"@

# Pantalla virtual (todos los monitores juntos): SM_X/Y/CX/CYVIRTUALSCREEN.
function Get-Screen {
    $x = [VsWin]::GetSystemMetrics(76); $y = [VsWin]::GetSystemMetrics(77)
    return @{ x = $x; y = $y; w = [VsWin]::GetSystemMetrics(78); h = [VsWin]::GetSystemMetrics(79) }
}

function Get-CodeProcs {
    $all = @(Get-Process -Name Code -ErrorAction SilentlyContinue)
    if ($Exe -and $all.Count) {
        $mine = @($all | Where-Object { try { $_.Path -and ($_.Path -ieq $Exe) } catch { $false } })
        if ($mine.Count) { return , $mine }
    }
    return , $all
}

function Get-State {
    $procs = Get-CodeProcs
    $scr = Get-Screen
    $wins = @()
    if ($procs.Count) {
        $pids = [uint32[]]@($procs | ForEach-Object { [uint32]$_.Id })
        foreach ($h in [VsWin]::Of($pids)) {
            $r = New-Object VsWin+RECT
            [void][VsWin]::GetWindowRect($h, [ref]$r)
            $p = [uint32]0; [void][VsWin]::GetWindowThreadProcessId($h, [ref]$p)
            # Fuera de pantalla: menos de 50 px de la ventana caen dentro de la pantalla virtual (cualquier monitor).
            $ix = [Math]::Min($r.R, $scr.x + $scr.w) - [Math]::Max($r.L, $scr.x)
            $iy = [Math]::Min($r.B, $scr.y + $scr.h) - [Math]::Max($r.T, $scr.y)
            $iconic = [VsWin]::IsIconic($h)
            $wins += @{
                hwnd = $h.ToInt64(); pid = [int]$p; titulo = [VsWin]::Title($h)
                visible = [VsWin]::IsWindowVisible($h); minimizada = $iconic; cloaked = [VsWin]::Cloaked($h)
                fuera_pantalla = (-not $iconic) -and ($ix -lt 50 -or $iy -lt 50)
                rect = @($r.L, $r.T, $r.R, $r.B)
            }
        }
    }
    return @{ ok = $true; procesos = $procs.Count; ventanas = @($wins); pantalla = $scr }
}

function Test-Sana($w) { return $w.visible -and -not $w.minimizada -and -not $w.cloaked -and -not $w.fuera_pantalla }

if ($Accion -eq "Estado") { Out-Json (Get-State) }

if ($Accion -eq "Mostrar") {
    $st = Get-State
    if ($st.ventanas.Count -eq 0) { $st.ok = $false; $st.reason = $(if ($st.procesos) { "sin_ventanas" } else { "sin_vscode" }); Out-Json $st }
    # Una ventana sana no se toca (ver VsWin.Front): solo se informa.
    if (@($st.ventanas | Where-Object { Test-Sana $_ }).Count -gt 0) { $st.hechos = @(); $st.reason = "ya_visible"; Out-Json $st }
    $scr = $st.pantalla
    $hechos = @()
    foreach ($w in $st.ventanas) {
        if ($w.cloaked) { continue }   # otro escritorio virtual: no se mueve desde aqui
        $h = [IntPtr]$w.hwnd
        if (-not $w.visible) { [void][VsWin]::ShowWindow($h, 5); $hechos += "mostrada" }          # SW_SHOW
        if ($w.minimizada) { [void][VsWin]::ShowWindow($h, 9); $hechos += "restaurada" }         # SW_RESTORE
        if ($w.fuera_pantalla) {
            # A la esquina del monitor principal, con un tamano que quepa. SWP_NOZORDER | SWP_NOACTIVATE.
            $cx = [Math]::Min($w.rect[2] - $w.rect[0], [VsWin]::GetSystemMetrics(0) - 80)
            $cy = [Math]::Min($w.rect[3] - $w.rect[1], [VsWin]::GetSystemMetrics(1) - 80)
            if ($cx -lt 400) { $cx = 1200 }; if ($cy -lt 300) { $cy = 800 }
            [void][VsWin]::SetWindowPos($h, [IntPtr]::Zero, 40, 40, $cx, $cy, 0x0014); $hechos += "movida"
        }
    }
    [VsWin]::Front([IntPtr]$st.ventanas[0].hwnd)
    Start-Sleep -Milliseconds 400
    $after = Get-State
    $after.hechos = @($hechos | Select-Object -Unique)
    $after.ok = @($after.ventanas | Where-Object { Test-Sana $_ }).Count -gt 0
    if (-not $after.ok) { $after.reason = $(if (@($after.ventanas | Where-Object { $_.cloaked }).Count) { "otro_escritorio" } else { "sigue_oculta" }) }
    Out-Json $after
}

# Reiniciar
$st = Get-State
$sanas = @($st.ventanas | Where-Object { Test-Sana $_ }).Count
if ($sanas -gt 0 -and -not $Force) { $st.ok = $false; $st.reason = "sana"; Out-Json $st }
$cerrados = 0
if ($st.procesos -gt 0) {
    $procs = Get-CodeProcs
    $cerrados = $procs.Count
    $procs | Stop-Process -Force -ErrorAction SilentlyContinue
    $deadline = (Get-Date).AddSeconds(10)
    while ((Get-CodeProcs).Count -gt 0 -and (Get-Date) -lt $deadline) { Start-Sleep -Milliseconds 300 }
    $left = (Get-CodeProcs).Count
    if ($left) { Out-Json @{ ok = $false; reason = "no_cerro"; quedan = $left; cerrados = $cerrados } }
}
if ($NoStart) { Out-Json @{ ok = $true; cerrados = $cerrados; abierto = $false } }

$path = $Exe
if (-not $path -or -not (Test-Path -LiteralPath $path)) {
    $path = Join-Path $env:LOCALAPPDATA "Programs\Microsoft VS Code\Code.exe"
    if (-not (Test-Path -LiteralPath $path)) { $cmd = Get-Command code -ErrorAction SilentlyContinue; if ($cmd) { $path = $cmd.Source } else { $path = "" } }
}
if (-not $path) { Out-Json @{ ok = $false; reason = "sin_exe"; cerrados = $cerrados } }
# Sin las variables VSCODE_*/ELECTRON_* que hereda una terminal de VS Code (si no, Code.exe arranca como proceso interno).
Get-ChildItem Env: | Where-Object { $_.Name -match '^(VSCODE_|ELECTRON_)' } | ForEach-Object { Remove-Item "Env:$($_.Name)" }
# Si este proceso esta elevado (panel arrancado desde una consola de administrador), Start-Process abriria VS Code
# como «[Administrator]» y con el sus terminales y chats. explorer.exe lo abre con el token normal de la sesion.
$elevado = ([Security.Principal.WindowsPrincipal]::new([Security.Principal.WindowsIdentity]::GetCurrent())).IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)
$sinElevar = $false
if ($elevado -and (Get-Process explorer -ErrorAction SilentlyContinue)) {
    Start-Process -FilePath (Join-Path $env:WINDIR "explorer.exe") -ArgumentList "`"$path`""
    $sinElevar = $true
} else { Start-Process -FilePath $path }
# Espera la ventana nueva (VS Code restaura las ventanas y conversaciones de la ultima vez).
$deadline = (Get-Date).AddSeconds(20)
do { Start-Sleep -Milliseconds 700; $now = Get-State } while ($now.ventanas.Count -eq 0 -and (Get-Date) -lt $deadline)
$now.cerrados = $cerrados
$now.abierto = $true
$now.elevado = $elevado
$now.abierto_sin_elevar = $sinElevar
$now.ok = $now.ventanas.Count -gt 0
if (-not $now.ok) { $now.reason = "sin_ventana_tras_abrir" }
Out-Json $now
