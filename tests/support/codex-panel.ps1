# Run inside the offline multi-worker harness. The mock catalog differs on
# server-a and will fail immediately if it sees any other SSH destination.
Add-Type -AssemblyName System.Windows.Forms
$codexMenu=[Windows.Forms.MenuItem]::new()
$codexLocalItem=$codexMenu.MenuItems.Add('本机')
$codexRemoteItem=$codexMenu.MenuItems.Add('远程 SSH')
$uiCodexHostBar=[Windows.Controls.Border]::new()
$uiCodexSwitch=[Windows.Controls.Button]::new()
$uiCodexLocation=[Windows.Controls.TextBlock]::new()
$uiCodexScope=[Windows.Controls.TextBlock]::new()
$uiHistorySize=[Windows.Controls.TextBlock]::new()
$uiHistoryHint=[Windows.Controls.TextBlock]::new()
$script:petBusyPhases=@('opening','ready','connecting','active')
$script:reloads=0
function Update-ProxyNotice {}
function Set-ProxyStatus($text){$script:testStatus=$text}
function Reset-SubscriptionCatalog {$script:reloads++}
function Show-Feedback($message){$script:feedback=$message}
function Initialize-BridgeDisplay {$script:displayCleared=$true}
function Update-Meter {}
. ([ScriptBlock]::Create([IO.File]::ReadAllText((Join-Path $repo 'desktop/pet-wake.ps1'))))
. ([ScriptBlock]::Create([IO.File]::ReadAllText((Join-Path $repo 'desktop/codex-route.ps1'))))
if($codexMenu.Visible -or $script:codexRouteSnapshot -cne 'local'){throw 'fresh install should stay local'}
[void][IO.Directory]::CreateDirectory($localRoot)
foreach($enc in $utf8,[Text.Encoding]::UTF8,[Text.Encoding]::Unicode,[Text.Encoding]::BigEndianUnicode){
    [IO.File]::WriteAllText($script:codexServerFile,' server-a ',$enc)
    [IO.File]::WriteAllText($script:codexFile,'remote',$enc)
    Initialize-CodexLocation
    if($script:codexRouteSnapshot -cne 'remote:server-a' -or !$codexRemoteItem.Checked -or
        !$codexMenu.Text.Contains('server-a') -or !$uiCodexScope.Text.Contains('server-a')){throw 'encoding mismatch'}
}
foreach($bad in @(@(255,254,97),@(115,0,115,0),@(195,40))){
    [IO.File]::WriteAllBytes($script:codexServerFile,$bad)
    Initialize-CodexLocation
    if($script:codexRouteSnapshot -ne 'invalid' -or $codexRemoteItem.Enabled -or
       !$uiCodexScope.Text.Contains('编码')){throw 'invalid encoding accepted'}
}
[IO.File]::WriteAllText($script:codexServerFile,'bad host',$utf8)
Initialize-CodexLocation
if($script:codexRouteSnapshot -ne 'invalid' -or !$uiCodexSwitch.IsEnabled){throw 'invalid host recovery'}
[IO.File]::WriteAllText($script:codexFile,'broken',$utf8)
[IO.File]::WriteAllText($script:codexServerFile,'server-a',$utf8)
Initialize-CodexLocation
if($script:codexRouteSnapshot -ne 'invalid' -or $codexLocalItem.Checked){throw 'invalid route fallback'}
[IO.File]::WriteAllText($script:codexFile,'local',$utf8)
Initialize-CodexLocation
[IO.File]::WriteAllText($script:codexServerFile,'server-b',$utf8)
$apiWorker=$script:slots.astra.worker
$script:activeId=$sub.id
foreach($phase in $script:petBusyPhases){
    $script:slots.astra.live=@{phase=$phase}
    $script:feedback=''
    $codexRemoteItem.PerformClick()
    if($script:feedback -notlike '*结束所有通话*'){throw "unprotected peer $phase"}
}
$script:slots.astra.live=$null
$script:slots.astra.pendingCall=$true
Set-CodexLocation $true
Receive-CompanionEvent $script:slots.astra @{type='inviteDeclined'}
$script:pendingDesktop='desktop-video'
Set-CodexLocation $true
$script:pendingDesktop=''
$script:petDial=@{id='astra'}
Set-CodexLocation $true
$script:petDial=$null
if($script:reloads -or $script:slots[$sub.id].worker -ne $isolated.worker -or
   [IO.File]::ReadAllText($script:codexFile) -cne 'local'){throw 'changed while calling'}
$script:proxyTestShown=$true
$script:testStatus='previous'
$uiCodexSwitch.RaiseEvent([Windows.RoutedEventArgs]::new([Windows.Controls.Button]::ClickEvent))
if($script:codexRouteSnapshot -cne 'remote:server-a' -or !$script:displayCleared -or
    $script:testStatus -or $script:reloads -ne 1 -or [IO.File]::ReadAllText($script:codexFile) -cne 'remote'){
    throw "route switch failed $script:feedback $script:codexRouteSnapshot"
}
Wait-TestState {$script:slots[$sub.id].phase -eq 'local'}
$viaSSH=$script:slots[$sub.id]
if($viaSSH.report.contextWindow -ne 128000 -or $viaSSH.menu.captionModels.id -notcontains 'subscription:ssh-only' -or
    $viaSSH.menu.captionModels.id -contains 'subscription:fixture-vision' -or
    $viaSSH.report.captionModel -cne 'subscription:fixture-chat'){throw 'stale subscription metadata'}
$codexLocalItem.PerformClick()
Wait-TestState {$script:slots[$sub.id].phase -eq 'local'}
$back=$script:slots[$sub.id]
if($back.report.contextWindow -ne 272000 -or $back.menu.captionModels.id -contains 'subscription:ssh-only' -or
    $back.menu.captionModels.id -notcontains 'subscription:fixture-vision' -or $script:reloads -ne 2 -or
    $script:slots.astra.worker -ne $apiWorker){throw 'failed to restore local or restarted API peer'}
Initialize-CodexLocation
if(!$uiCodexScope.Text.Contains('server-b')){throw 'new startup did not read edited host'}
$script:activeId='astra'
$codexMenu.Dispose()
