# Only the desktop chooses a destination. Both the tray and the panel render
# this snapshot, and every new worker/helper inherits it explicitly.
$script:codexFile=Join-Path $localRoot 'codex-route.txt'
$script:codexServerFile=Join-Path $localRoot 'codex-ssh.txt'

function Read-CodexSetting([string]$file,[string]$missing){
    try{$attributes=[IO.File]::GetAttributes($file)}
    catch [IO.FileNotFoundException],[IO.DirectoryNotFoundException]{return $missing}
    if($attributes -band ([IO.FileAttributes]::ReparsePoint -bor [IO.FileAttributes]::Directory)){throw 'file'}
    if([IO.FileInfo]::new($file).Length -gt 4096){throw 'size'}
    $buffer=[IO.File]::ReadAllBytes($file)
    if($buffer.Length -gt 4096){throw 'size'}
    $skip=0
    $enc=[Text.UTF8Encoding]::new($false,$true)
    if($buffer[0] -eq 255 -and $buffer[1] -eq 254){
        $skip=2
        $enc=[Text.UnicodeEncoding]::new($false,$true,$true)
    }elseif($buffer[0] -eq 254 -and $buffer[1] -eq 255){
        $skip=2
        $enc=[Text.UnicodeEncoding]::new($true,$true,$true)
    }elseif($buffer[0] -eq 239 -and $buffer[1] -eq 187 -and $buffer[2] -eq 191){$skip=3}
    try{$value=$enc.GetString($buffer,$skip,$buffer.Length-$skip).Trim()}
    catch{throw 'encoding'}
    if($value.Contains([char]0)){throw 'encoding'}
    return $value
}
function Get-CodexFileError([string]$name,[string]$reason){
    switch($reason){
        'encoding' {"$name 编码异常，请另存为 UTF-8 或带 BOM 的 UTF-16 后重启。"}
        'size' {"$name 超过 4 KB，请检查内容后重启。"}
        default {"无法读取 $name，请检查文件后重启。"}
    }
}
function Initialize-CodexLocation {
    $script:codexModeError=''
    $script:codexServerError=''
    $script:codexServer=''
    try{
        $mode=Read-CodexSetting $script:codexFile 'local'
        if($mode -cnotin 'local','remote'){$script:codexModeError='codex-route.txt 内容异常，请重新选择连接方式。'}
    }catch{$script:codexModeError=Get-CodexFileError 'codex-route.txt' $_.Exception.Message}
    if($script:codexModeError){$mode='invalid'}
    try{
        $server=Read-CodexSetting $script:codexServerFile ''
        if($server -cmatch '^(?:[A-Za-z0-9_][A-Za-z0-9_.-]{0,62}@)?[A-Za-z0-9][A-Za-z0-9_.-]{0,127}$'){
            $script:codexServer=$server
        }else{$script:codexServerError='请在 local\codex-ssh.txt 中填写有效的 SSH 主机别名后重启。'}
    }catch{$script:codexServerError=Get-CodexFileError 'codex-ssh.txt' $_.Exception.Message}
    $codexMenu.Visible=$mode -cne 'local' -or [IO.File]::Exists($script:codexServerFile) -or [bool]$script:codexServer
    $uiCodexHostBar.Visibility=if($codexMenu.Visible){'Visible'}else{'Collapsed'}
    Sync-CodexLocation $mode
}
function Sync-CodexLocation([string]$mode){
    $server=$script:codexServer
    $script:codexRemote=($mode -ceq 'remote' -and [bool]$server)
    $script:codexRouteSnapshot=if($mode -ceq 'local'){'local'}elseif($script:codexRemote){"remote:$server"}else{'invalid'}
    $codexLocalItem.Checked=$mode -ceq 'local'
    $codexRemoteItem.Checked=$script:codexRemote
    $codexRemoteItem.Enabled=[bool]$server
    $codexRemoteItem.Text=if($server){"远程 SSH · $server"}else{'远程 SSH · 未配置'}
    $label=if($codexLocalItem.Checked){'本机'}elseif($script:codexRemote){"远程 · $server"}else{'配置异常'}
    $codexMenu.Text="Codex 订阅 · $label"
    $uiCodexLocation.Text=if($script:codexRemote){'Codex 订阅 · 远程 SSH'}else{$codexMenu.Text}
    $uiCodexSwitch.Content=if($codexLocalItem.Checked){'切换到远程'}else{'切换到本机'}
    $uiCodexSwitch.IsEnabled=[bool]$server -or !$codexLocalItem.Checked
    $uiCodexScope.Text=if($script:codexModeError){$script:codexModeError}
        elseif($script:codexServerError){$script:codexServerError}
        else{"所有伙伴共用。远程模式会将相关消息、记忆和画面经 SSH 发送至 $server。修改主机后请重启。"}
    Update-ProxyNotice
}
function Show-CodexProblem([string]$message){
    Show-Feedback $message $true
    if(!$window.IsVisible -and $tray.Visible){
        $tray.ShowBalloonTip(4000,'Codex 订阅',$message,[Windows.Forms.ToolTipIcon]::Warning)
    }
}
function Set-CodexLocation([bool]$remote){
    $mode=if($remote){'remote'}else{'local'}
    if(($remote -and (!$script:codexServer -or $script:codexRemote)) -or (!$remote -and $codexLocalItem.Checked)){return}
    # Drain notifications that arrived since the last UI tick. Check *every*
    # companion, even if only a subset needs its subscription client replaced.
    Read-CompanionWorkers
    if((Test-PetCallBusy) -or $script:slots.Values.pendingCall -contains $true){
        Show-CodexProblem '请先结束所有通话和通话邀请，再切换 Codex 连接方式。'
        return
    }
    $restart=@()
    $busy=$script:proxyJob -or $script:quitting
    foreach($slot in $script:slots.Values){
        if(!$slot.worker){continue}
        $entry=Get-Companion $slot.id
        if('subscription' -notin @($entry.chatSource,$entry.callSource,(Get-AuxSource $entry))){continue}
        if($slot.scanning -or (Test-CompanionBusy $slot)){$busy=$true}
        $restart+=$entry
    }
    $active=$restart.id -contains $script:activeId
    if($busy -or ($active -and ($script:nativeRequest -or $script:nativeChanged -or $script:pendingUpdate -or
        $script:phoneAction -or $script:memoryDirty -or $script:memoryFlight -or $script:importPanel -or $script:audition))){
        Show-CodexProblem '请先完成当前操作，再切换 Codex 连接方式。'
        return
    }
    $tmp=$script:codexFile+'.'+[guid]::NewGuid().ToString('N')
    try{
        [IO.File]::WriteAllText($tmp,$mode,[Text.Encoding]::ASCII)
        if([IO.File]::Exists($script:codexFile)){[IO.File]::Replace($tmp,$script:codexFile,[NullString]::Value)}
        else{[IO.File]::Move($tmp,$script:codexFile)}
    }catch{
        try{[IO.File]::Delete($tmp)}catch{}
        Show-CodexProblem '无法保存 Codex 连接设置，请检查安装目录写入权限。'
        return
    }
    # The bridge caches its own caption models and chat context budget.
    foreach($entry in $restart){Stop-CompanionWorker $entry.id}
    $script:codexModeError=''
    Sync-CodexLocation $mode
    if($script:proxyTestShown){Set-ProxyStatus ''}
    if($active){
        Initialize-BridgeDisplay
        $uiHistorySize.Text='正在读取上下文信息…'
        $uiHistoryHint.Text=''
        Update-Meter
    }
    foreach($entry in $restart){Start-CompanionWorker $entry}
    Reset-SubscriptionCatalog
}
$uiCodexSwitch.Add_Click({Set-CodexLocation $codexLocalItem.Checked})
$codexLocalItem.Add_Click({Set-CodexLocation $false})
$codexRemoteItem.Add_Click({Set-CodexLocation $true})
Initialize-CodexLocation
