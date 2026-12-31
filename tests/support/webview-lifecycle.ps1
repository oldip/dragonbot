# Windows PowerShell 5.1 -STA. Requires the installed preview SDK and models.
# Use a disposable profile, the real WPF controls and the loopback-only
# preview helper. Never start the panel/QQ workers or read profile settings.
param(
    [ValidateRange(0,1000)][int]$Cycles=100,
    [ValidateRange(0,86400)][int]$ObserveSeconds=60,
    [switch]$Faults,
    [switch]$RaceOnly,
    [switch]$CloseDuringInit,
    [switch]$ShowDesktop,
    [string]$DesktopRoot
)
$ErrorActionPreference='Stop'
$repo=Split-Path -Parent (Split-Path -Parent $PSScriptRoot)
$root=Join-Path $repo 'desktop'
if(!$DesktopRoot){$DesktopRoot=$root}
$localRoot=Join-Path $repo 'local'
$utf8=[Text.UTF8Encoding]::new($false)
$out=Join-Path $repo ('outputs\webview-rca\run-'+(Get-Date -Format 'yyyyMMdd-HHmmss')+'-'+$PID)
[void][IO.Directory]::CreateDirectory($out)
Write-Host $out
$dir=Join-Path ([IO.Path]::GetTempPath()) ('dragon-preview-'+[guid]::NewGuid().ToString('N'))
[void][IO.Directory]::CreateDirectory($dir)
$env:ASTRA_PREVIEW_TRACE='yes'
Add-Type -AssemblyName PresentationFramework,System.Windows.Forms,System.Drawing
. (Join-Path $PSScriptRoot 'webview-windows.ps1')
$markup=[IO.File]::ReadAllText((Join-Path $root 'panel.xaml'))
$window=[Windows.Markup.XamlReader]::Parse($markup)
foreach($node in ([xml]$markup).SelectNodes('//*[@Name]')){
    $name=$node.GetAttribute('Name')
    Set-Variable -Name ('ui'+$name) -Value $window.FindName($name)
}
foreach($part in 'companions','companion-editor','call-center','desktop-pet'){
    $base=if($part -in 'call-center','desktop-pet'){$DesktopRoot}else{$root}
    . ([scriptblock]::Create([IO.File]::ReadAllText((Join-Path $base ($part+'.ps1')))))
}
$panel=[IO.File]::ReadAllText((Join-Path $DesktopRoot 'panel.ps1'))
$tree=[Management.Automation.Language.Parser]::ParseInput($panel,[ref]$null,[ref]$null)
foreach($fn in $tree.FindAll({param($n) $n -is [Management.Automation.Language.FunctionDefinitionAst] -and
        $n.Name -in 'Initialize-PanelChrome','Fit-WorkArea','Fit-Panel','Show-View','Hide-AstraPanel','Find-Runtime'},$false)){
    . ([scriptblock]::Create($fn.Extent.Text))
}
$onState=$tree.Find({param($n) $n -is [Management.Automation.Language.InvokeMemberExpressionAst] -and
    $n.Member.Value -eq 'Add_StateChanged'},$false)
. ([scriptblock]::Create($onState.Extent.Text))
function Write-State {}
function Stop-VoiceSample {}
function Save-Login {}
function Stop-PetListener {}
function Update-PetListener {}
function Show-Feedback($message){throw $message}
function Load-TestSdk {
    $dir=Join-Path $env:LOCALAPPDATA 'AstraQQ'
    Initialize-PreviewRuntime
}
Load-TestSdk
$runtime=[Microsoft.Web.WebView2.Core.CoreWebView2Environment]::GetAvailableBrowserVersionString()
$script:book=@((New-CompanionRecord 'astra' 'Astra'),(New-CompanionRecord 'whale' 'Whale'))
$book[1].avatar='whale'
$script:connected=$true
$script:callPhase='idle'
$script:petReady=$true
$script:activeId='astra'
$script:state='online'
Initialize-PanelChrome
$window.WindowStartupLocation='Manual'
$window.ShowInTaskbar=[bool]$ShowDesktop
$window.ShowActivated=$false
$left=([Windows.Forms.Screen]::AllScreens | Sort-Object {$_.WorkingArea.Left} | Select-Object -First 1).WorkingArea.Left
$window.Left=$left+24
$window.Top=100
foreach($entry in $book){
    $o=Get-PetOptions $entry
    $o.top=$false
    $o.x=if($entry.id -eq 'astra'){$left+885}else{1635}
    $o.y=485
}
[Threading.SynchronizationContext]::SetSynchronizationContext([Windows.Threading.DispatcherSynchronizationContext]::new($window.Dispatcher))
$legacy=!(Get-Command Update-AvatarReleases -ErrorAction SilentlyContinue)
if($legacy -and !$RaceOnly){throw 'Old panel: use -RaceOnly'}
$refs=[Collections.ArrayList]::new()
function Step-UI([int]$ms=25){
    $f=[Windows.Threading.DispatcherFrame]::new()
    $t=[Windows.Threading.DispatcherTimer]::new()
    $t.Interval=[timespan]::FromMilliseconds($ms)
    $t.Add_Tick({$t.Stop();$f.Continue=$false})
    $t.Start()
    [Windows.Threading.Dispatcher]::PushFrame($f)
    if(!$legacy){Update-AvatarReleases}
}
function Record-Step([string]$step,[bool]$idle=$false,$detail=$null){
    $s=Get-WebViewWindowSample -RootPid $PID
    $roots=@($s.windows|Where-Object {$_.isBrowser -and $_.isTop -and $_.className -eq 'Chrome_WidgetWin_1'})
    $risk=@($roots|Where-Object {$_.visible -and $_.onScreen -and !$_.minimized -and $_.cloak -eq 0})
    $views=@($script:pets.Values)+@($script:centerPreview)+@($script:retiringViews)
    $row=[ordered]@{step=$step;runtime=$runtime;idle=$idle;detail=$detail
        instances=@($views|Where-Object {$_.view}).Count;pending=$script:retiringViews.Count
        liveRefs=@($refs|Where-Object {$_.IsAlive}).Count;created=$refs.Count
        stageChildren=$uiCenterStage.Children.Count;roots=$roots.Count;risk=$risk.Count;sample=$s}
    [IO.File]::AppendAllText((Join-Path $out 'windows.jsonl'),($row|ConvertTo-Json -Depth 9 -Compress)+[Environment]::NewLine,$utf8)
    if($idle -and !$legacy -and ($row.instances -or $row.pending -or $row.stageChildren -or $roots.Count -or $s.blocked)){
        throw "Residual WebView at $step"
    }
}
function Track-View($p){
    if(!$p.view){throw 'No WebView'}
    [void]$refs.Add([WeakReference]::new($p.view))
}
function Wait-Idle([string]$where){
    $until=[datetime]::UtcNow.AddSeconds(12)
    do{
        Step-UI 100
        if(!$script:retiringViews.Count){
            $s=Get-WebViewWindowSample -RootPid $PID
            if(!@($s.windows|Where-Object {$_.isBrowser -and $_.className -eq 'Chrome_WidgetWin_1'}).Count){break}
        }
    }while([datetime]::UtcNow -lt $until)
    Record-Step $where $true
}
function Wait-Ready {
    $until=[datetime]::UtcNow.AddSeconds(45)
    do{
        Step-UI 60
        Update-CenterPreview
        Update-DesktopPets
        if($script:centerPreview.phase -eq 'static'){throw 'Live2D failed'}
        if([datetime]::UtcNow -gt $until){throw 'Live2D timeout'}
    }while($script:centerPreview.phase -ne 'ready' -or @($script:pets.Values|Where-Object {$_.phase -ne 'ready'}).Count)
}
function Start-TestCenter {
    Show-View 'Live'
    if(!$window.IsVisible){$window.Show()}
    Update-CenterPreview
    Track-View $script:centerPreview
}
function Test-EarlyClose([int]$delay){
    Start-TestCenter
    $p=$script:centerPreview
    Step-UI 25
    if(!$legacy){Update-CenterPreview}
    $task=$p.ready
    if(!$task){throw 'Initialization did not start'}
    if($delay){Step-UI $delay}
    $detail=@{delay=$delay;initial=[string]$task.Status;width=$p.view.ActualWidth;height=$p.view.ActualHeight}
    Hide-AstraPanel
    Stop-CenterPreview
    for($j=0;$j -lt 120;$j++){
        Step-UI 100
        if($j -ge 15 -and ($legacy -or $p.released)){break}
    }
    $detail.final=[string]$task.Status
    if($task.IsFaulted){$detail.error=$task.Exception.GetBaseException().GetType().Name}
    Record-Step "close-$delay" $true $detail
    if(!$legacy -and (!$p.released -or $task.Status -ne 'RanToCompletion')){throw 'Early close interrupted initialization'}
}
function Test-DesktopSwitch {
    # Opt-in only. Ask Explorer to perform the same Show Desktop operation
    # as Win+D. Always toggle back before opening a second application.
    $shell=New-Object -ComObject Shell.Application
    Show-View 'Home'
    $window.Show()
    [void]$window.Activate()
    Step-UI 400
    Record-Step 'before-desktop' $true
    $shell.ToggleDesktop()
    try{
        for($i=0;$i -lt 15;$i++){
            Step-UI 150
            $hit=(Get-WebViewWindowSample -RootPid $PID).hits[0]
            if($hit.className -eq 'SysListView32' -and $hit.rootClassName -in 'WorkerW','Progman'){break}
        }
        Record-Step 'desktop-shown' $true @{state=[string]$window.WindowState;className=$hit.className}
    }finally{$shell.ToggleDesktop();Step-UI 700;Hide-AstraPanel}
    $demo=@'
Add-Type -AssemblyName PresentationFramework
$w=[Windows.Window]::new()
$w.Title='Desktop test'
$w.Width=180;$w.Height=90;$w.Left=1500;$w.Top=80
$w.WindowStartupLocation='Manual'
$timer=[Windows.Threading.DispatcherTimer]::new()
$timer.Interval=[timespan]::FromSeconds(2)
$timer.Add_Tick({$timer.Stop();$w.Close()})
$timer.Start()
[void]$w.ShowDialog()
'@
    $encoded=[Convert]::ToBase64String([Text.Encoding]::Unicode.GetBytes($demo))
    $other=Start-Process powershell.exe -WindowStyle Hidden -PassThru -ArgumentList @(
        '-NoProfile','-STA','-NonInteractive','-EncodedCommand',$encoded)
    try{
        for($k=0;$k -lt 100 -and $other.MainWindowHandle -eq [IntPtr]::Zero -and !$other.HasExited;$k++){
            Step-UI 100
            $other.Refresh()
        }
        if($other.MainWindowHandle -eq [IntPtr]::Zero){throw 'Test application did not open'}
        Step-UI 300
        Record-Step 'another-window' $true @{otherPid=$other.Id;otherHwnd=$other.MainWindowHandle.ToInt64()}
        if(!$other.WaitForExit(5000)){throw 'Test application did not exit'}
    }finally{$other.Dispose()}
    if($hit.className -ne 'SysListView32' -or $hit.rootClassName -notin 'WorkerW','Progman'){
        throw 'Desktop point (175,583) was obscured, inspect the recorded hit'
    }
}
try{
    Record-Step 'start' $true
    Test-EarlyClose 120
    Test-EarlyClose 15
    Test-EarlyClose 0
    if($ShowDesktop){Test-DesktopSwitch}
    if($RaceOnly){return}
    Start-TestCenter
    Show-View 'Home'
    Wait-Idle 'before-loaded'
    Start-TestCenter
    Step-UI
    Update-CenterPreview
    $window.WindowState='Minimized'
    Step-UI 100
    if($script:centerPreview){throw 'Minimize left center active'}
    Wait-Idle 'minimized'
    $window.WindowState='Normal'
    Step-UI
    Update-CenterPreview
    Track-View $script:centerPreview
    Wait-Ready
    Record-Step 'restored'
    Hide-AstraPanel
    Wait-Idle 'tray'
    Start-TestCenter
    foreach($i in 1..12){
        Step-UI 20
        Update-CenterPreview
        $script:activeId=if($i%2){'whale'}else{'astra'}
        if($i%3 -eq 0){Show-View 'Home';Show-View 'Live'}
        Update-CenterPreview
        Track-View $script:centerPreview
    }
    Wait-Ready
    Record-Step 'switched'
    Show-View 'Home'
    Wait-Idle 'after-switch'
    for($i=1;$i -le $Cycles;$i++){
        $script:activeId=if($i%2){'astra'}else{'whale'}
        Start-TestCenter
        Set-PetVisible 'astra' $true
        if($i -eq 1 -or $i%10 -eq 0){Set-PetVisible 'whale' $true}
        Update-DesktopPets
        foreach($pet in $script:pets.Values){Track-View $pet}
        if($CloseDuringInit){
            Step-UI
            Update-CenterPreview
            Update-DesktopPets
            if(!$script:centerPreview.ready -or !$script:pets.astra.ready){throw 'Expected active initialization'}
            $detail=@{center=[string]$script:centerPreview.ready.Status;pet=[string]$script:pets.astra.ready.Status}
            Show-View 'Home'
            Set-PetVisible 'astra' $false
            if($script:pets.whale){Set-PetVisible 'whale' $false}
            Record-Step "stopping-$i" $false $detail
            Wait-Idle "cancelled-$i"
            continue
        }
        Wait-Ready
        if(!$script:pets.astra -or (($i -eq 1 -or $i%10 -eq 0) -and !$script:pets.whale)){throw 'Pet missing'}
        Record-Step "ready-$i"
        Show-View 'Home'
        if(!$script:pets.astra.view.CoreWebView2.DocumentTitle){throw 'Shared pet lost'}
        Set-PetVisible 'astra' $false
        if($script:pets.whale){Set-PetVisible 'whale' $false}
        if($i%10 -eq 0){[GC]::Collect();[GC]::WaitForPendingFinalizers();[GC]::Collect()}
        Wait-Idle "closed-$i"
        if($i%10 -eq 0){Write-Host "cycles $i / $Cycles"}
    }
    if($Faults){
        Set-PetVisible 'whale' $true
        Update-DesktopPets
        $closing=$script:pets.whale
        Track-View $closing
        Step-UI
        Update-DesktopPets
        $oldTask=$closing.ready
        Set-PetVisible 'whale' $false
        Close-PetSurface $closing
        Set-PetVisible 'whale' $true
        Update-DesktopPets
        Track-View $script:pets.whale
        Close-PetSurface $closing
        if(!$script:pets.whale -or $script:pets.whale -eq $closing){throw 'Replaced pet lost'}
        Set-PetVisible 'whale' $false
        Wait-Idle 'pet-replaced'
        if(!$oldTask.IsCompleted -or !$closing.released){throw 'Pet not released'}

        Start-TestCenter
        Step-UI
        Update-CenterPreview
        $timed=$script:centerPreview
        $timed.until=[datetime]::UtcNow.AddSeconds(-1)
        Update-CenterPreview
        if($script:centerPreview.phase -ne 'static'){throw 'Timeout not handled'}
        Wait-Idle 'timeout'
        if(!$timed.released){throw 'Expired view not released'}
        Show-View 'Home'

        Start-TestCenter
        $broken=$script:centerPreview
        $broken.view.CreationProperties.BrowserExecutableFolder=Join-Path $dir 'missing-runtime'
        for($j=0;$j -lt 100 -and $script:centerPreview.phase -ne 'static';$j++){
            Step-UI 50
            Update-CenterPreview
        }
        if($script:centerPreview.phase -ne 'static'){throw 'Missing runtime did not fail'}
        Wait-Idle 'initialization-failed'
        if(!$broken.released){throw 'Faulted view not released'}
        Show-View 'Home'

        Start-TestCenter
        Wait-Ready
        $crashed=$script:centerPreview
        # Crash only the disposable local test page, never a shared browser.
        $core=$crashed.view.CoreWebView2
        if($core.Environment.UserDataFolder.TrimEnd('\') -ne (Join-Path $dir 'preview-cache') -or
           $core.Source -notmatch '^http://127\.0\.0\.1:'){throw 'Not an isolated test renderer'}
        $crash=$core.CallDevToolsProtocolMethodAsync('Page.crash','{}')
        for($j=0;$j -lt 200 -and $script:centerPreview.phase -ne 'static';$j++){
            Step-UI 50
            Update-CenterPreview
        }
        if($crash.IsFaulted){[void]$crash.Exception}
        if(!$crashed.failed -or $script:centerPreview.phase -ne 'static'){throw 'Renderer exit not detected'}
        Wait-Idle 'renderer-exit'
        Show-View 'Home'
        Start-TestCenter
        Wait-Ready
        Record-Step 'recovered'
        Show-View 'Home'
        Wait-Idle 'recovered-close'

        Start-TestCenter
        Step-UI
        Update-CenterPreview
        Stop-CenterPreview
        Wait-AvatarReleases
        if($script:retiringViews.Count){throw 'Exit drain timeout'}
        Wait-Idle 'exit-drain'
    }
    Hide-AstraPanel
    [GC]::Collect();[GC]::WaitForPendingFinalizers();[GC]::Collect()
    for($i=0;$i -lt $ObserveSeconds;$i++){
        Step-UI 1000
        if($i%10 -eq 0){Record-Step "observe-$i" $true}
    }
    Wait-Idle 'final'
    Write-Host 'PASS'
}catch{
    Record-Step 'failure' $false $_.ScriptStackTrace
    throw
}finally{
    $script:quitting=$true
    Stop-DesktopPets
    Stop-CenterPreview
    if(!$legacy){Wait-AvatarReleases}
    $window.Close()
    $log=Join-Path $dir 'preview-lifecycle.jsonl'
    if(Test-Path -LiteralPath $log){Copy-Item -LiteralPath $log -Destination $out}
    $target=[IO.Path]::GetFullPath($dir)
    if([IO.Path]::GetDirectoryName($target) -eq [IO.Path]::GetTempPath().TrimEnd('\') -and
       [IO.Path]::GetFileName($target) -match '^dragon-preview-[a-f0-9]{32}$'){
        for($j=0;$j -lt 10 -and (Test-Path -LiteralPath $target);$j++){
            Start-Sleep -Milliseconds 250
            try{Remove-Item -LiteralPath $target -Recurse -Force}catch{if($j -eq 9){Write-Warning 'Test cache still in use'}}
        }
    }
}
