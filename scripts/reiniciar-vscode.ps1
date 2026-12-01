# reiniciar-vscode.ps1 - Rescata un VS Code "fantasma" (procesos Code.exe vivos y ninguna ventana) u oculto.
#
#   powershell -ExecutionPolicy Bypass -File scripts\reiniciar-vscode.ps1 [-Mostrar] [-Force] [-NoStart]
#
#   (sin opciones)  cierra todos los Code.exe y vuelve a abrir VS Code, solo si no hay una ventana sana
#                   (visible, en pantalla y sin minimizar). Con -Force lo reinicia igual.
#   -Mostrar        no cierra nada: hace visibles, restaura y trae al frente las ventanas de VS Code
#
# Las conversaciones de Claude Code se retoman desde su historial (un turno en curso se corta).
# Misma logica que el boton «VS Code» del panel y que `claude-sessions vscode` (src/vscode.ps1).
# Ver docs/problemas-conocidos.md.
param([switch]$Mostrar, [switch]$Force, [switch]$NoStart)

$script = Join-Path (Split-Path -Parent $PSScriptRoot) "src\vscode.ps1"
$a = @("-NoProfile", "-ExecutionPolicy", "Bypass", "-File", $script, "-Accion", $(if ($Mostrar) { "Mostrar" } else { "Reiniciar" }))
if ($Force) { $a += "-Force" }
if ($NoStart) { $a += "-NoStart" }
$r = (& powershell.exe @a | Select-Object -Last 1) | ConvertFrom-Json

$n = @($r.ventanas).Count
if ($Mostrar) {
    if ($r.ok) { Write-Host "  VS Code a la vista." -ForegroundColor Green }
    elseif ($r.reason -eq "sin_vscode") { Write-Host "  VS Code no esta corriendo." -ForegroundColor DarkGray }
    elseif ($r.reason -eq "otro_escritorio") { Write-Host "  La ventana esta en otro escritorio virtual: buscala con Win+Tab." -ForegroundColor Yellow }
    else { Write-Host "  No se pudo mostrar ($($r.reason)). Corre este script sin -Mostrar para reiniciarlo." -ForegroundColor Yellow; exit 1 }
    exit 0
}
if ($r.ok) {
    if ($r.abierto) { Write-Host ("  VS Code reiniciado: {0} procesos cerrados, {1} ventana(s) abierta(s)." -f $r.cerrados, $n) -ForegroundColor Green }
    else { Write-Host ("  VS Code cerrado ({0} procesos)." -f $r.cerrados) -ForegroundColor Green }
    exit 0
}
switch ($r.reason) {
    "sana" { Write-Host "  VS Code tiene una ventana visible: no se toca. Usa -Force si igual quieres reiniciarlo." -ForegroundColor Yellow; exit 0 }
    "no_cerro" { Write-Host "  Quedaron $($r.quedan) procesos: cierralos desde el Administrador de tareas." -ForegroundColor Red; exit 1 }
    "sin_ventana_tras_abrir" { Write-Host "  VS Code se cerro, pero la ventana nueva no aparecio en 20 s. Abrelo a mano." -ForegroundColor Yellow; exit 1 }
    default { Write-Host "  No se pudo reiniciar ($($r.reason))." -ForegroundColor Red; exit 1 }
}
