# Liga, troca ou desliga a trava da tela de bloqueio (ADR 0042, decisao 1). Roda com elevacao (UAC) e com o console
# oculto: a unica coisa na tela e a janela deste script.
#
# Ligar ou trocar as chaves: -Lock on -Device <identificador do PC> -Keys <base64>[,<base64>]
#   Os valores chegam por um caminho sem confianca e sao so candidatos. A pessoa digita na janela o codigo que o app
#   mostra no celular; o arquivo so e gravado, com exatamente os valores conferidos, se o codigo for o destes candidatos.
# Desligar: -Lock off, sem nenhum valor.
# O acesso antes do logon (ADR 0046): -Lock prelogon-on, com os mesmos candidatos, a credencial (-Prelogon*) e a mesma
#   janela, ou -Lock prelogon-off, sem valor nem janela. Ligar e tudo ou nada (Invoke-PrelogonSwitch).
#
# O codigo digitado so entra pelo teclado, nesta janela. Nunca criar outra entrada para ele (parametro, variavel de
# ambiente, arquivo ou area de transferencia) nem grava-lo no log: quem o escolhe escolhe os valores.
#
# Saida: 0 mudou; 2 a pessoa desistiu ou errou $UnlockMaxWrong vezes e nada mudou; 1 falhou (o motivo fica em
# %ProgramData%\UniOver\desktop-unlock.log); 6 a volta ou o desligamento do acesso ficou pela metade.
[CmdletBinding()]
param(
    [Parameter(Mandatory = $true)][ValidateSet('on', 'off', 'prelogon-on', 'prelogon-off')][string]$Lock,
    [string]$Device = '',
    [string]$Keys = '',
    # O pipe com a credencial cifrada e a quem ela pertence, como em install-desktop.ps1; e as faixas de uma VPN roteada.
    [string]$PrelogonHandoff = '',
    [string]$PrelogonApi = '',
    [string]$PrelogonAgent = '',
    [string]$PrelogonRanges = '',
    [int]$ServiceWaitSeconds = 30
)

# Antes de qualquer comando: so as pastas de modulos do Windows PowerShell (o motivo esta em install-presence.ps1).
$env:PSModulePath = $PSHOME + '\Modules;' + [Environment]::GetFolderPath('ProgramFiles') + '\WindowsPowerShell\Modules'

Set-StrictMode -Version Latest
$ErrorActionPreference = 'Stop'

# Na primeira instalacao quem abre a janela e install-desktop.ps1, ja carregado: as funcoes e as pastas sao as dele.
if (-not (Test-Path -LiteralPath 'Function:\Edit-UnlockFile')) {
    # Ele tem parametros com os nomes -Prelogon* e os esvaziaria.
    . (Join-Path $PSScriptRoot 'install-desktop.ps1') -Action install -ServiceWaitSeconds $ServiceWaitSeconds -PrelogonHandoff $PrelogonHandoff -PrelogonApi $PrelogonApi -PrelogonAgent $PrelogonAgent
}

$InstallLogName = 'desktop-unlock.log'
$UnlockTrustDomain = 'uniover-unlock-trust-v1'
$Crockford = '0123456789ABCDEFGHJKMNPQRSTVWXYZ'
$UnlockCodeLength = 16
$UnlockMaxWrong = 5
$PrelogonLeftExit = 6  # EXIT_LEFT em secure_desktop_prelogon.py
# O validador da propria peca, antes de a janela abrir. Sem aspas duplas ($UnlockCheck).
$RangesCheck = 'import sys; from uniover_agent.adapters import prelogon_channel as c; c._ranges(sys.argv[1].split(chr(44)))'
# A instalacao troca por "Agora nao".
$UnlockCancelText = 'Cancelar'

# --- Calculo e decisao, sem janela ---

function Get-CheckedKeys([string[]]$Candidates) {
    # Sem repeticao e em ordem ordinal, como a API as escreve no codigo. Base64 tem mais de uma escrita para os mesmos
    # bytes: so vale a canonica.
    $ordered = New-Object 'System.Collections.Generic.SortedSet[string]' ([StringComparer]::Ordinal)
    foreach ($key in $Candidates) {
        $bytes = [byte[]]@()
        try { $bytes = [Convert]::FromBase64String($key) } catch { throw 'chave publica fora do formato' }
        if ($bytes.Length -ne 32 -or -not [string]::Equals([Convert]::ToBase64String($bytes), $key, [StringComparison]::Ordinal)) {
            throw 'chave publica fora do formato'
        }
        [void]$ordered.Add($key)
    }
    if ($ordered.Count -lt 1 -or $ordered.Count -gt 2) { throw 'sao uma ou duas chaves publicas' }
    return @($ordered)
}

function Get-UnlockTrustCode([string]$Device, [string[]]$Keys) {
    # Os primeiros 80 bits do SHA-256, em base32 de Crockford e sem os hifens. O mesmo valor da API: os dois lados sao
    # testados contra contracts/agent/secure-desktop/vectors/unlock-trust.v1.json.
    $text = [string]::Join("`n", [string[]](@($UnlockTrustDomain, $Device) + $Keys))
    $sha = New-Object System.Security.Cryptography.SHA256CryptoServiceProvider
    try { $hash = $sha.ComputeHash([Text.Encoding]::ASCII.GetBytes($text)) } finally { $sha.Dispose() }
    $code = ''
    for ($bit = 0; $bit -lt $UnlockCodeLength * 5; $bit += 5) {
        # Cinco bits podem atravessar dois bytes.
        $at = $bit -shr 3
        $pair = ([int]$hash[$at] -shl 8) -bor [int]$hash[$at + 1]
        $code += $Crockford[($pair -shr (11 - $bit % 8)) -band 31]
    }
    return $code
}

function New-UnlockAttempt([string]$Device, [string[]]$Candidates) {
    # Confere os candidatos antes de calcular: fora do formato, um valor poderia conter o separador, e dois conjuntos
    # diferentes teriam o mesmo codigo. A regra do identificador e a da API (AgentSlug).
    if ($Device -cnotmatch '\A[a-z0-9][a-z0-9-]{1,38}[a-z0-9]\z') { throw 'identificador do PC fora do formato' }
    $checked = @(Get-CheckedKeys $Candidates)
    return @{ Device = $Device; Keys = $checked; Code = (Get-UnlockTrustCode $Device $checked); Wrong = 0; Accepted = $false }
}

function ConvertTo-UnlockCode([string]$Typed) {
    return $Typed.ToUpperInvariant().Replace('-', '').Replace(' ', '').Replace('O', '0').Replace('I', '1').Replace('L', '1')
}

function Submit-UnlockCode($Attempt, [string]$Typed) {
    # Depois do ultimo erro nem o codigo certo vale: e preciso abrir a janela de novo.
    if (-not $Attempt.Code) { throw 'nao ha codigo para conferir' }
    if ($Attempt.Accepted -or $Attempt.Wrong -ge $UnlockMaxWrong) { return }
    # Ordinal: a comparacao do PowerShell ignora caracteres invisiveis.
    if ([string]::Equals((ConvertTo-UnlockCode $Typed), $Attempt.Code, [StringComparison]::Ordinal)) {
        $Attempt.Accepted = $true
    } else {
        $Attempt.Wrong++
    }
}

# --- Janela ---

function Expand-UnlockText([string]$Text) {
    # Este arquivo e ASCII: \uXXXX vira o caractere e \n vira quebra de linha.
    return [regex]::Unescape($Text)
}

function Add-UnlockLabel($Panel, [string]$Text) {
    $label = New-Object System.Windows.Forms.Label
    $label.AutoSize = $true
    $label.UseMnemonic = $false
    $label.MaximumSize = New-Object System.Drawing.Size(420, 0)
    $label.Margin = New-Object System.Windows.Forms.Padding(3, 3, 3, 9)
    $label.Text = $Text
    $Panel.Controls.Add($label)
    return $label
}

function New-UnlockWindow($Attempt) {
    # $Attempt nulo: a janela de desligar, que so pede a confirmacao. Nada aqui compila C# (Add-Type com codigo): os
    # arquivos sairiam na pasta temporaria, que o usuario grava.
    Add-Type -AssemblyName System.Windows.Forms
    Add-Type -AssemblyName System.Drawing
    [System.Windows.Forms.Application]::EnableVisualStyles()
    $form = New-Object System.Windows.Forms.Form
    $prelogon = $Lock -eq 'prelogon-on'
    $form.Text = Expand-UnlockText $(if ($prelogon) { 'uniover - acesso antes de entrar no Windows' } else { 'uniover - prote\u00e7\u00e3o da tela de bloqueio' })
    $form.Font = [System.Drawing.SystemFonts]::MessageBoxFont
    $form.FormBorderStyle = 'FixedDialog'
    $form.MaximizeBox = $false
    $form.MinimizeBox = $false
    $form.StartPosition = 'CenterScreen'
    $form.TopMost = $true
    $form.AutoSize = $true
    $form.AutoSizeMode = 'GrowAndShrink'
    $panel = New-Object System.Windows.Forms.FlowLayoutPanel
    $panel.FlowDirection = 'TopDown'
    $panel.WrapContents = $false
    $panel.AutoSize = $true
    $panel.Padding = New-Object System.Windows.Forms.Padding(12)
    $form.Controls.Add($panel)

    $ok = New-Object System.Windows.Forms.Button
    $cancel = New-Object System.Windows.Forms.Button
    $cancel.Text = $UnlockCancelText
    $cancel.DialogResult = 'Cancel'
    $window = @{ Form = $form; Attempt = $Attempt; Field = $null; Status = $null; Confirm = $ok; Confirmed = $false }
    $form.Tag = $window
    if ($null -eq $Attempt) {
        [void](Add-UnlockLabel $panel (Expand-UnlockText 'A prote\u00e7\u00e3o da tela de bloqueio deste PC vai ser desligada.\n\nDepois disso, o UniOver volta a ver e controlar a tela de bloqueio sem pedir a sua aprova\u00e7\u00e3o com a passkey.'))
        $ok.Text = Expand-UnlockText 'Desligar prote\u00e7\u00e3o'
        $ok.Add_Click({
            $form = $this.FindForm()
            $form.Tag.Confirmed = $true
            $form.Close()
        })
    } else {
        $what = if ($prelogon) { 'o acesso antes de entrar no Windows' } else { 'a prote\u00e7\u00e3o da tela de bloqueio' }
        [void](Add-UnlockLabel $panel ((Expand-UnlockText "Ligar $what neste PC:\n") + $Attempt.Device))
        if ($prelogon) {
            [void](Add-UnlockLabel $panel (Expand-UnlockText 'A partir de agora, este PC aceita, antes de algu\u00e9m entrar no Windows, uma conex\u00e3o confirmada no celular. Toda conta do Windows deste PC deve ter uma senha.\n\nA prote\u00e7\u00e3o da tela de bloqueio tamb\u00e9m fica ligada.'))
        }
        [void](Add-UnlockLabel $panel (Expand-UnlockText 'Abra o UniOver no celular, confira se o PC \u00e9 este e digite aqui o c\u00f3digo que o celular mostra. N\u00e3o use um c\u00f3digo que apare\u00e7a neste computador.'))
        $field = New-Object System.Windows.Forms.TextBox
        $field.Width = 260
        $field.MaxLength = 40
        $field.AccessibleName = Expand-UnlockText 'C\u00f3digo mostrado no celular'
        # Sem colar (Ctrl+V, Shift+Insert e o menu): o codigo so entra pelo teclado.
        $field.ShortcutsEnabled = $false
        $panel.Controls.Add($field)
        $window.Field = $field
        $window.Status = Add-UnlockLabel $panel (Expand-UnlockText 'S\u00e3o 16 letras e n\u00fameros. Hifens e mai\u00fasculas n\u00e3o importam.')
        $ok.Text = Expand-UnlockText $(if ($prelogon) { 'Ligar acesso' } else { 'Ligar prote\u00e7\u00e3o' })
        $ok.Enabled = $false
        $form.AcceptButton = $ok
        # Um codigo incompleto nao gasta tentativa.
        $field.Add_TextChanged({
            $this.FindForm().Tag.Confirm.Enabled = (ConvertTo-UnlockCode $this.Text).Length -eq $UnlockCodeLength
        })
        $ok.Add_Click({
            $form = $this.FindForm()
            $window = $form.Tag
            Submit-UnlockCode $window.Attempt $window.Field.Text
            $left = $UnlockMaxWrong - $window.Attempt.Wrong
            if ($window.Attempt.Accepted) {
                $window.Confirmed = $true
                $form.Close()
            } elseif ($left -le 0) {
                $form.Close()
            } else {
                $window.Status.Text = (Expand-UnlockText 'O c\u00f3digo n\u00e3o confere. Veja de novo no celular. Tentativas que restam: ') + $left
                [void]$window.Field.Focus()
            }
        })
    }
    $ok.AutoSize = $true
    $cancel.AutoSize = $true
    $buttons = New-Object System.Windows.Forms.FlowLayoutPanel
    $buttons.AutoSize = $true
    $buttons.Controls.Add($ok)
    $buttons.Controls.Add($cancel)
    $panel.Controls.Add($buttons)
    $form.CancelButton = $cancel
    # Desligar nunca e a resposta de um Enter distraido.
    if ($null -eq $Attempt) { $form.ActiveControl = $cancel } else { $form.ActiveControl = $window.Field }
    return $window
}

function Show-UnlockWindow($Window) {
    try { [void]$Window.Form.ShowDialog() } finally { $Window.Form.Dispose() }
}

function Show-UnlockMessage([string]$Text) {
    Add-Type -AssemblyName System.Windows.Forms
    [void][System.Windows.Forms.MessageBox]::Show($Text, 'uniover')
}

function Show-UnlockFailure([string]$Reason) {
    try { Show-UnlockMessage ((Expand-UnlockText 'N\u00e3o deu certo: ') + $Reason) } catch { Write-Log 'sem janela para o aviso' }
}

# --- Passo ---

function Invoke-UnlockTrust {
    # Devolve o codigo de saida. Tudo que da para recusar e recusado antes de a janela abrir.
    if (-not (Test-Elevated)) { throw 'este passo so roda com elevacao' }
    Get-ServicePython | Out-Null
    $attempt = $null
    $prelogon = $Lock -eq 'prelogon-on'
    if ($prelogon -or $Lock -eq 'on') {
        $attempt = New-UnlockAttempt $Device ($Keys -split ',')
        if ($prelogon) {
            # Sem -PrelogonHandoff a API ja tem uma em uso: liga com a guardada, que enable confere.
            if ($PrelogonHandoff -and $PrelogonAgent -cne $attempt.Device) { throw 'a credencial e de outro PC' }
            if ($PrelogonRanges) { Invoke-ServicePython 'confere as faixas extras' $RangesCheck @($PrelogonRanges) }
        }
    } elseif ($Device -or $Keys) {
        throw 'desligar nao recebe nenhum valor'
    }
    $window = New-UnlockWindow $attempt
    Show-UnlockWindow $window
    if (-not $window.Confirmed) {
        Write-Log 'trava da tela de bloqueio: sem confirmacao na janela, nada mudou'
        if ($null -ne $attempt -and $attempt.Wrong -ge $UnlockMaxWrong) {
            $end = if ($prelogon) { 'o acesso n\u00e3o foi ligado' } else { 'nada mudou' }
            Show-UnlockMessage (Expand-UnlockText "O c\u00f3digo n\u00e3o conferiu e $end. Para tentar de novo, abra esta janela outra vez.")
        }
        return 2
    }
    if ($Lock -eq 'off') {
        Clear-UnlockFile | Out-Null
        $left = Close-Prelogon
        Show-UnlockMessage (Expand-UnlockText ('A prote\u00e7\u00e3o da tela de bloqueio foi desligada.' + $left))
        return 0
    }
    if (-not $attempt.Accepted) { throw 'o codigo nao foi conferido' }
    $open = if ($prelogon) { {
            $values = @{ ExtraRanges = $PrelogonRanges }
            if ($PrelogonHandoff) { $values += @{ Handoff = $PrelogonHandoff; ApiUrl = $PrelogonApi; AgentId = $PrelogonAgent } }
            Invoke-PrelogonScript 'install' $values
            Invoke-PrelogonScript 'enable'
        } }
    Set-UnlockFile $attempt.Device $attempt.Keys $open | Out-Null
    if ($prelogon) { return 0 }
    $left = Close-Prelogon
    Show-UnlockMessage (Expand-UnlockText ('A prote\u00e7\u00e3o da tela de bloqueio est\u00e1 ligada.' + $left))
    return 0
}

function Invoke-PrelogonSwitch {
    # Quem desiste na janela (2) nao muda nada: o acesso fica como estava, ligado ou nao. Fora isso, ligar e tudo ou nada:
    # com uma falha Invoke-UnlockTrust devolve o arquivo da trava, e o acesso termina desligado, mesmo se estava ligado
    # antes. Desligar roda sempre, tambem sem o servico (uma regra pode ter sobrado), e quem decide e o estado no fim.
    # Repetir nao muda nada, e a falha de uma metade nao segura a outra.
    if (-not (Test-Elevated)) { throw 'este passo so roda com elevacao' }
    $code = 0
    $said = @()
    if ($Lock -eq 'prelogon-on') {
        try { $code = Invoke-UnlockTrust } catch { $code = 1; $said += $_.Exception.Message }
        if ($code -eq 0) {
            try { Show-UnlockMessage (Expand-UnlockText 'O acesso antes de entrar no Windows est\u00e1 ligado.') } catch { Write-Log 'sem janela para o aviso' }
            return 0
        }
        if ($code -eq 2) { return $code }
    }
    $left = @(
        try { Invoke-PrelogonScript 'disable' } catch { $_.Exception.Message }
        try { Clear-PrelogonField } catch { $_.Exception.Message }
        if ($UnlockProblem) { $UnlockProblem }
    )
    if ($left) { $code = $PrelogonLeftExit }
    $said = @($said + $left | Select-Object -Unique) -join '; '
    Write-Log ('acesso antes do logon: ' + $(if ($left) { 'NAO voltou ou nao foi desligado por inteiro' } else { 'ficou desligado' }) + $(if ($said) { ": $said" }))
    if ($said) { Show-UnlockFailure $said }
    return $code
}

if ($MyInvocation.InvocationName -eq '.') { return }

try {
    Assert-ProgramPaths
    if (Test-Elevated) { Initialize-InstallLog }
    Write-Log "inicio: trava da tela de bloqueio ($Lock)"
    $exit = if ($Lock -like 'prelogon-*') { Invoke-PrelogonSwitch } else { Invoke-UnlockTrust }
    Write-Log "fim: trava da tela de bloqueio ($Lock), codigo $exit"
    exit $exit
} catch {
    $reason = $_.Exception.Message
    Write-Log "falhou: $reason"
    Show-UnlockFailure $reason
    exit 1
}
