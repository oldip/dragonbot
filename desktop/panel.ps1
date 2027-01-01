param([switch]$ShowCalls,[switch]$Background)
if($env:ASTRA_QQ_BACKGROUND -eq 'yes'){$Background=$true}
Remove-Item -LiteralPath Env:ASTRA_QQ_BACKGROUND -ErrorAction SilentlyContinue
$ErrorActionPreference='Stop'
Add-Type -AssemblyName PresentationFramework
Add-Type -AssemblyName System.Security
Add-Type -AssemblyName System.Windows.Forms
Add-Type -AssemblyName System.Drawing
$script:biliOnce=($env:ASTRA_BILI_LOGIN_ONCE -eq 'yes')
Remove-Item -LiteralPath Env:ASTRA_BILI_LOGIN_ONCE -ErrorAction SilentlyContinue
$script:biliPhase='idle'
$script:biliSigned=$false
$script:voiceOnce=$env:ASTRA_VOICE_ONCE
Remove-Item -LiteralPath Env:ASTRA_VOICE_ONCE -ErrorAction SilentlyContinue
$script:liveOnce=($env:ASTRA_LIVE_INVITE_ONCE -eq 'yes')
Remove-Item -LiteralPath Env:ASTRA_LIVE_INVITE_ONCE -ErrorAction SilentlyContinue
# Opening a companion's call center must never create a call or invitation.
$initialCompanionId=$env:ASTRA_CALL_CENTER_ONCE
Remove-Item -LiteralPath Env:ASTRA_CALL_CENTER_ONCE -ErrorAction SilentlyContinue
if($initialCompanionId){$ShowCalls=$true}
$script:callPhase='idle'
$script:inviteUntil=0
$script:callDesktop=$false
$script:pendingDesktop=''
$script:avatarRequestUntil=[datetime]::MinValue
$script:launchFailed=$false
$script:callDelivery=''
$script:sample=$null
$script:sampleUntil=[datetime]::MinValue
$script:testOnce=($env:ASTRA_QQ_TEST_ONCE -eq 'yes')
Remove-Item -LiteralPath Env:ASTRA_QQ_TEST_ONCE -ErrorAction SilentlyContinue
$root=$env:ASTRA_QQ_DIR
if(!$root){$root=$PSScriptRoot}
$repo=Split-Path -Parent $root
$localRoot=Join-Path $repo 'local'
$script:isPortable=[IO.File]::Exists((Join-Path $repo 'runtime\portable.json'))
$launchRoot=if($script:isPortable){Split-Path -Parent $repo}else{$repo}
$localAssets=Join-Path $localRoot 'assets'
$dir=if($script:isPortable){Join-Path $launchRoot '用户数据'}else{Join-Path $env:LOCALAPPDATA 'AstraQQ'}
[void][IO.Directory]::CreateDirectory($dir)
$vault=Join-Path $dir 'qq.dpapi'
$info=Join-Path $dir 'status.json'
$utf8=[Text.UTF8Encoding]::new($false)
# A portable copy must never forward a launch to a different installation.
$instance=''
if($script:isPortable){
    $digest=[Security.Cryptography.SHA256]::Create()
    try{
        $identity=$utf8.GetBytes([IO.Path]::GetFullPath($dir).ToUpperInvariant())
        $instance='_'+[BitConverter]::ToString($digest.ComputeHash($identity)).Replace('-','')
    }finally{$digest.Dispose()}
}
$showRequest=[Threading.EventWaitHandle]::new($false,[Threading.EventResetMode]::AutoReset,('Local\AstraQQ_Open_v1'+$instance))
$mutex=[Threading.Mutex]::new($false,('Local\AstraQQ_Private_v1'+$instance))
try {$locked=$mutex.WaitOne(0)} catch [Threading.AbandonedMutexException] {$locked=$true}
if(!$locked){
    if(!$Background){[void]$showRequest.Set()}
    $showRequest.Dispose()
    $mutex.Dispose()
    return
}
$markup=[IO.File]::ReadAllText((Join-Path $root 'panel.xaml'))
$window=[Windows.Markup.XamlReader]::Parse($markup)
foreach($node in ([xml]$markup).SelectNodes('//*[@Name]')){
    $n=$node.GetAttribute('Name')
    $part=$window.FindName($n)
    if($null -ne $part){Set-Variable -Name "ui$n" -Value $part}
}
# Load the fixed, packaged UI code the same way the launcher loads this panel.
. ([ScriptBlock]::Create([IO.File]::ReadAllText((Join-Path $root 'memory-editor.ps1'))))
$artPath=Join-Path $localAssets 'astra-ns.jpg'
if([IO.File]::Exists($artPath)){
    try {
        $picture=New-Object Windows.Media.Imaging.BitmapImage
        $picture.BeginInit()
        $picture.CacheOption='OnLoad'
        $picture.UriSource=[uri]::new($artPath)
        $picture.EndInit()
        $picture.Freeze()
        $uiArt.Source=$picture
    } catch {} # Background remains legible without local illustration.
}
$script:worker=$null
$script:readNext=$null
$script:state='loading'
$script:stats=@{handled=0;bubbles=0;calls=0;tokens=0}
$frame=New-Object Windows.Threading.DispatcherFrame
$script:quitting=$false
$script:allowAutoOpen=!$Background
$iconPath=Join-Path $repo 'assets\astra.ico'
$icon=if([IO.File]::Exists($iconPath)){
    $window.Icon=[Windows.Media.Imaging.BitmapFrame]::Create([Uri]::new($iconPath))
    [Drawing.Icon]::new($iconPath,[Windows.Forms.SystemInformation]::SmallIconSize)
}else{
    [Drawing.SystemIcons]::Application.Clone()
}
$tray=New-Object Windows.Forms.NotifyIcon
$tray.Icon=$icon
$tray.Text='DragonBot · 正在连接'
$menu=New-Object Windows.Forms.ContextMenu
$trayStatus=$menu.MenuItems.Add('正在连接')
$trayStatus.Enabled=$false
[void]$menu.MenuItems.Add('-')
$openItem=$menu.MenuItems.Add('打开 DragonBot')
$openItem.DefaultItem=$true
$liveItem=$menu.MenuItems.Add('通话中心')
$petMenu=$menu.MenuItems.Add('桌宠')
$codexMenu=$menu.MenuItems.Add('Codex 订阅')
$codexLocalItem=$codexMenu.MenuItems.Add('本机')
$codexRemoteItem=$codexMenu.MenuItems.Add('远程 SSH')
$qqItem=$menu.MenuItems.Add('QQ')
$biliItem=$menu.MenuItems.Add('B 站')
$prefsItem=$menu.MenuItems.Add('偏好设置')
[void]$menu.MenuItems.Add('-')
$exitItem=$menu.MenuItems.Add('停止并退出')
$tray.ContextMenu=$menu

function Show-AstraPanel {
    if($script:quitting){return}
    if($window.WindowState -ne 'Normal'){$window.WindowState='Normal'}
    Fit-WorkArea
    if($script:tab -eq 'Settings'){Read-AutoStart}
    if(!$window.IsVisible){$window.Show()}
    [void]$window.Activate()
    Write-State $script:state
}
function Hide-AstraPanel {
    if($script:importPanel -and !(Close-FileImport)){return}
    if($script:quitting){return}
    if($script:tab -in @('Memory','Companions')){
        Show-View 'Home'
        if($script:tab -in @('Memory','Companions')){return}
    }
    $script:allowAutoOpen=$false
    Stop-VoiceSample
    Stop-CenterPreview
    $window.Hide()
    Write-State $script:state
}
function Exit-AstraPanel {
    $script:quitting=$true
    $frame.Continue=$false
}
$openItem.Add_Click({Show-AstraPanel})
$liveItem.Add_Click({Show-View 'Live';Show-AstraPanel})
$qqItem.Add_Click({Show-View 'QQ';Show-AstraPanel})
$biliItem.Add_Click({Show-View 'Bili';Show-AstraPanel})
$prefsItem.Add_Click({Show-View 'Settings';Show-AstraPanel})
$exitItem.Add_Click({if((Confirm-MemoryDiscard) -and (Confirm-CompanionDiscard) -and (Confirm-OtherWork)){Exit-AstraPanel}})
$tray.Add_MouseClick({
    param($sender,$mouse)
    if($mouse.Button -eq [Windows.Forms.MouseButtons]::Left){Show-AstraPanel}
})
$window.Add_Closing({
    param($sender,$eventArgs)
    if(!$script:quitting){
        $eventArgs.Cancel=$true
        Hide-AstraPanel
    }
})
$window.Add_StateChanged({
    if($window.WindowState -eq 'Minimized'){
        $script:allowAutoOpen=$false
        Stop-CenterPreview
    }
})
$window.Add_Closed({Exit-AstraPanel})
function Write-State([string]$phase) {
    $script:state=$phase
    try {
        $childPid=if($script:worker -and !$script:worker.HasExited){$script:worker.Id}else{0}
        $record=@{phase=$phase;pid=$PID;bridgePid=$childPid;busy=[bool]($script:pendingUpdate -or $script:phoneAction -or $script:memoryDirty -or $script:memoryFlight -or $script:profileDirty -or $script:importPanel -or $script:audition -or $script:nativeRequest -or (Test-PeerBusy));updated=[DateTime]::UtcNow.ToString('o');counts=$script:stats;callPhase=$script:callPhase;callDesktop=$script:callDesktop;callDelivery=$script:callDelivery;biliPhase=$script:biliPhase;biliSigned=$script:biliSigned;panel=$window.IsVisible;tray=$tray.Visible}
        # Keep the preview URL, model path and companion identity out of status.
        if($script:centerPreview){$record.avatarPreview=$script:centerPreview.phase}
        if($script:petReady){
            $record.pets=@($script:pets.Values|Where-Object {$_.phase -eq 'ready'}).Count
            $record.listening=[bool]$script:petListener.mic
        }
        [IO.File]::WriteAllText($info,($record | ConvertTo-Json -Compress),$utf8)
    } catch {}
}
$script:statNames='handled','bubbles','multiReply','webMode','searches','searchEngine','exaCalls','webCalls','calls','tokens','notes','turns','contextTurns','contextChars','contextWindow','contextTrigger','estimatedHistory','summaryTurns','compressions','lastInput','lastCached','lastWritten','lastTurns','lastMode','allInput','allCached','allWritten','temporary','summaryFailed','retrieval','hits','proactive','waiting','pushed','pushLimit','browsed','browseLimit','browseEnabled','result','code','browsePreference','voiceChoice','callMode','cameraMode','autoRecord','hasSilver','hasFrost','hasSugar','biliEnabled','biliSharing','biliReplies','biliComments','biliCount'
$script:statNames+=@('qqState','chatModel','callAvailable','callMinutes','inviteMinutes','callTiming','modelStreaming','audioStreaming','sightActive','sightIdle','sightCameraEdge','sightScreenEdge','topicsEnabled','topicIdeas','topicQuiet','topicInterval','topicCooldown','callSound','captionModel','ttsZh','ttsJa')
$script:rvcStatNames=@('rvcModel','rvcIndex','rvcIndexRate','rvcPitch','rvcReady')
$script:statNames+=$script:rvcStatNames
$script:statNames+=@('chatSource','callSource','auxSource','localAsr','asrModel','asrPauseMs','senseLanguage')
$script:statNames+=@('qqVoice','qqVoiceReady','qqVoiceResident','qqVoiceCaption','qqVoiceIssue','qqVoiceSource','qqVoicePhase','qqVoiceLanguage','qqVoiceId','qqTtsJa','qqTtsZh')
# Keep the usual Windows caption behavior while drawing the header into the title bar.
function Initialize-PanelChrome {
    $script:chrome=[Windows.Shell.WindowChrome]::new()
    $chrome.GlassFrameThickness='0'
    $chrome.ResizeBorderThickness='0'
    $chrome.UseAeroCaptionButtons=$false
    $chrome.CornerRadius='0'
    [Windows.Shell.WindowChrome]::SetWindowChrome($window,$chrome)
    [Windows.Shell.WindowChrome]::SetIsHitTestVisibleInChrome($uiCaps,$true)
    [Windows.Shell.WindowChrome]::SetIsHitTestVisibleInChrome($uiCompanionHub,$true)
}
Initialize-PanelChrome
function Fit-Panel([double]$width,[double]$height){
    $scale=[Math]::Min(1.0,[Math]::Max(0.4,($width-16)/752.0))
    $window.Width=[Math]::Round(752*$scale)
    $window.Height=[Math]::Min([Math]::Round(716*$scale),[Math]::Max(310.0,$height-24))
    $uiCanvasRoot.LayoutTransform=[Windows.Media.ScaleTransform]::new($scale,$scale)
    $hero=[Math]::Min(238.0,[Math]::Max(140.0,[Math]::Floor($window.Height/$scale-478)))
    if($script:state -in @('qr','refresh')){$hero=[Math]::Min(165.0,$hero)}
    $dense=$script:tab -in @('Live','LiveOptions','QQ','Settings','Memory','Companions')
    if($dense){$hero=[Math]::Min(140.0,$hero)}
    if($script:tab -eq 'Companions'){
        $uiCompanionsView.Height=[Math]::Max(236.0,[Math]::Min(432.0,[Math]::Floor($window.Height/$scale-$hero-138)))
    }
    if($script:tab -eq 'Memory'){
        # Leave the page controls in view. The list and long messages scroll independently.
        $heightForEditor=[Math]::Max(344.0,[Math]::Min(428.0,[Math]::Floor($window.Height/$scale-$hero-138)))
        $uiMemoryView.Height=$heightForEditor
        $uiMemoryReplyBox.Height=[Math]::Floor(($heightForEditor-246)/2)
    }
    $uiHeroRow.Height=[Windows.GridLength]::new($hero)
    $chrome.CaptionHeight=$hero*$scale
    $compact=$window.Height/$scale -lt 620
    $uiMetricsRow.Height=if($compact){76}else{90}
    foreach($row in @($uiQuickRow1,$uiQuickRow2,$uiQuickRow3)){$row.MinHeight=if($compact){62}else{69}}
    $uiViewPadding.Margin=if($dense){'24,10,24,10'}elseif($compact){'22,12,22,12'}else{'24,18,24,18'}
    $uiMeta.Visibility=if($hero -lt 183){'Collapsed'}else{'Visible'}
    $uiWordmark.MaxWidth=if($hero -ge 208 -and $uiArt.Source){148}else{235}
    $uiWordmark.FontSize=if($hero -lt 184){35}else{46}
    # Keep the optional banner at its original aspect ratio in compact layouts.
    $uiCapBase.Background=if($hero -lt 234){'#E8F8F7FB'}else{'Transparent'}
    $uiArt.Height=$hero
    $uiArt.Width=$hero*(1179.0/491.0)
    $uiIntro.Margin=if($hero -lt 184){'25,36,0,0'}else{'26,21,0,0'}
    $uiGreeting.MaxWidth=if($uiArt.Source){[Math]::Max(202.0,700.0-$uiArt.Width*0.88)}else{365}
}
function Fit-WorkArea {
    $area=[Windows.SystemParameters]::WorkArea
    Fit-Panel $area.Width $area.Height
}
$script:tab='Home'
$script:back='Home'
$script:connected=$false
$script:pendingUpdate=$null
$script:pendingName=''
$script:pendingValue=$null
$script:queuedPreferences=[ordered]@{}
$script:feedbackUntil=[datetime]::MinValue
$script:hasReport=$false
$script:timeInputs=@($uiCallMinutes,$uiInviteMinutes,$uiAsrPauseMs,$uiSightActive,$uiSightIdle,$uiSightCameraEdge,$uiSightScreenEdge,$uiTopicQuiet,$uiTopicInterval,$uiTopicCooldown)
$script:timeRanges=@{}
$script:rvcPickers=@($uiRvcModel,$uiRvcIndex)
$script:allCallPickers=@($uiCaptionModel,$uiAsrModel,$uiSenseLanguage)+$script:rvcPickers
$script:rvcInputs=@($uiRvcIndexRate,$uiRvcPitch)
$script:rvcRanges=@{
    rvcIndexRate=@{min=0;max=100;unit='%'}
    rvcPitch=@{min=-24;max=24;unit='半音'}
}
$script:numberInputs=$script:timeInputs+$script:rvcInputs
$script:updatingPickers=$false
$script:sampleKind=''
$script:preferences=@($uiProactive,$uiMulti,$uiWebAuto,$uiWebManual,$uiWebOff,$uiEngineExa,$uiEngineOpen,$uiBrowse,$uiCameraOn,$uiCameraInvite,$uiCameraOff,$uiRecordOff,$uiRecordAudio,$uiRecordVideo,$uiBiliEnable,$uiBiliShare,$uiBiliReply,$uiBiliPost)
# "connected" means the selected companion's local worker is usable. The
# optional QQ transport has its own state and can be suspended independently.
$script:needsConnection=@('invalidProfile','paused','duplicateBot','loading','qr','refresh','pair','chooseBot','noKey','badLogin','badScan','badVault','blocked','failed','noNode','noDeps','disconnected','memoryError','retry','connecting')
$script:errorStates=@('pictureError','pushError','browseBlocked','webError','apiError','sendError','noSources')
$script:working=@('thinking','searching','reading','compressing','viewing','typing','speaking','considering','biliReading')
function Show-Feedback([string]$text,[bool]$problem=$false){
    $uiFooterText.Text=$text
    $uiFooterText.Foreground=if($problem){'#A73E34'}else{'#16715E'}
    $script:feedbackUntil=[datetime]::UtcNow.AddSeconds(5)
}
function Clear-Feedback {
    $script:feedbackUntil=[datetime]::MinValue
    $uiFooterText.Foreground='#61718A'
    $uiFooterText.Text=if($script:connected){'记忆已在本机加密保存'}else{'关闭窗口后继续在托盘运行'}
}
function Show-View([string]$name,[bool]$reset=$true){
    if($script:importPanel -and $name -ne $script:tab -and !(Close-FileImport)){return}
    if($name -eq 'Memory' -and !$script:connected){$name='Home'}
    if($script:tab -eq 'Companions' -and $name -ne 'Companions'){
        if(!(Confirm-CompanionDiscard)){
            foreach($key in 'Home','Usage','Settings','Memory','Live','QQ','Bili'){$window.FindName($key+'Tab').IsChecked=$false}
            return
        }
        Clear-CompanionEditor
    }
    if($script:tab -eq 'Memory' -and $name -ne 'Memory'){
        if(!(Confirm-MemoryDiscard)){$uiMemoryTab.IsChecked=$true;return}
        Clear-MemoryView
        Write-State $script:state
    }
    if($name -eq 'Help' -and $script:tab -ne 'Help'){$script:back=$script:tab}
    if($script:tab -ne $name -and ($script:sample -or $script:audition)){Stop-VoiceSample}
    $refit=$name -ne $script:tab
    $script:tab=$name
    if($name -ne 'Live'){Stop-CenterPreview}
    if($refit){Fit-WorkArea}
    $uiHomeTab.IsChecked=$name -eq 'Home'
    $uiMemoryTab.IsChecked=$name -eq 'Memory'
    $uiUsageTab.IsChecked=$name -eq 'Usage'
    $uiSettingsTab.IsChecked=$name -eq 'Settings'
    $uiLiveTab.IsChecked=$name -in @('Live','LiveOptions')
    $uiQQTab.IsChecked=$name -eq 'QQ'
    $uiBiliTab.IsChecked=$name -eq 'Bili'
    $uiHelp.Foreground=if($name -eq 'Help'){'#6756BC'}else{'#536584'}
    $page=if($name -in @('Home','Usage','QQ') -and !$script:connected){'Connect'}else{$name}
    foreach($key in @('Home','Memory','Usage','Settings','Live','LiveOptions','QQ','Bili','Help','Connect','Companions')){
        $control=$window.FindName($key+'View')
        $control.Visibility=if($key -eq $page){'Visible'}else{'Collapsed'}
    }
    $uiCallSettingsBar.Visibility=$uiLiveOptionsView.Visibility
    $uiNotice.Visibility=if($name -eq 'Companions'){'Collapsed'}elseif($script:state -in $script:errorStates -or
      ($script:state -eq 'answered' -and $script:stats.temporary) -or
      ($page -ne 'Connect' -and !$script:connected -and $name -ne 'Help')){'Visible'}else{'Collapsed'}
    if($reset){$uiViewport.ScrollToTop()}
    if($name -eq 'Companions' -and $refit){Open-CompanionEditor $script:activeId}
    if($name -eq 'Memory' -and $refit){Clear-Feedback;Open-MemorySection 'notes'}
    if($name -eq 'Settings' -and $reset){
        Read-AutoStart
        Read-SubscriptionProxy
    }
    if($script:petReady -and $name -in @('Live','Settings')){Sync-PetControls}
}
function Show-CallSection($section){
    if($script:tab -ne 'LiveOptions'){Show-View 'LiveOptions' $false}
    $uiViewport.UpdateLayout()
    $offset=$section.TranslatePoint([Windows.Point]::new(0,0),$uiViewPadding).Y
    $uiViewport.ScrollToVerticalOffset($offset)
}
function Update-QQControls([bool]$canEdit) {
    $qq=$script:stats.qqState
    $online=$qq -eq 'online'
    $bound=$qq -and $qq -ne 'unbound'
    $scanning=$script:slots[$script:activeId].scanning
    $uiQQChatOptions.IsEnabled=$online
    $uiQQVoiceCard.IsEnabled=$online
    $uiPrivacyBadge.Text=if($online){'私聊限本人'}else{'记忆本机加密'}
    $uiCancelBinding.Visibility=if($scanning){'Visible'}else{'Collapsed'}
    $uiRebind.Visibility=if($bound -and $script:connected){'Visible'}else{'Collapsed'}
    $uiRebind.IsEnabled=$canEdit -and !$script:pendingUpdate
    $uiLocalCallHint.Text=if($script:stats.callAvailable){'在电脑上拨号，或用手机扫码接听'}else{'在「伙伴管理」配置通话模型'}
    $uiLocalCalls.Content=if($script:stats.callAvailable){'打开通话中心'}else{'设置密钥'}
    $hint=switch($qq){
        'online' {'已连接。暂停后保留绑定和记忆，通话不受影响。'}
        'unbound' {'绑定后可设置私聊和语音回复。电脑和手机通话无需绑定。'}
        'paused' {'QQ 已暂停，原来的绑定和记忆都保留着。'}
        'connecting' {'正在连接 QQ，可以先打电话。'}
        'retry' {'QQ 正在重连，通话不受影响。'}
        'blocked' {'QQ 拒绝连接。请检查机器人的上线或沙箱状态。'}
        'badLogin' {'QQ 登录失败。请检查网络，或重新扫码。'}
        'disconnected' {'QQ 已离线，仍可使用记忆和通话。'}
        default {'伙伴启动后可以选择绑定 QQ。'}
    }
    $uiLocalQQHint.Text=if($online){'已连接，可设置主动聊天、视频推荐和语音回复'}elseif($qq -eq 'unbound'){'尚未绑定，扫码后即可用 QQ 私聊'}else{$hint}
    $uiQQConnectionHint.Text=$hint
    $action=switch($qq){
        'unbound' {'绑定 QQ'}
        'paused' {'启用 QQ'}
        'disconnected' {'重连 QQ'}
        'badLogin' {'重连 QQ'}
        'blocked' {'重连 QQ'}
        default {if($bound){'暂停 QQ'}else{'绑定 QQ'}}
    }
    $uiQQConnection.Content=$action
    $uiQQConnection.IsEnabled=$canEdit -and !$script:pendingUpdate -and !$scanning
    $uiQQConnection.Style=if($online){$window.FindResource('Tool')}else{$window.FindResource('Primary')}
}
function Set-Available {
    # Tab and clicks can move straight from a number field to another control
    # before the worker acknowledges the first value.
    $savingNumber=$script:pendingUpdate -and ($script:timeRanges.ContainsKey($script:pendingName) -or $script:rvcRanges.ContainsKey($script:pendingName))
    $canEdit=$script:connected -and $script:hasReport -and (!$script:pendingUpdate -or $savingNumber) -and $script:state -notin $script:working
    foreach($control in $script:preferences){$control.IsEnabled=$canEdit}
    $uiTopicsEnabled.IsEnabled=$canEdit
    $uiCallTiming.IsEnabled=$canEdit
    $uiModelStreaming.IsEnabled=$canEdit -and $script:localAsrCall
    $uiAudioStreaming.IsEnabled=$canEdit
    $uiMemoryTab.IsEnabled=$script:connected -and $script:hasReport
    $uiMemoryImport.IsEnabled=$canEdit
    $uiMemoryExport.IsEnabled=$canEdit
    $uiEngineOpen.IsEnabled=$canEdit -and (Get-Companion).chatSource -eq 'api'
    $uiOpenAvatarStudio.IsEnabled=$script:connected
    $uiTopicIdeas.IsEnabled=$canEdit
    $uiCaptionModel.IsEnabled=$canEdit -and !$script:localAsrCall -and $uiCaptionModel.Items.Count -gt 0
    $uiAsrModel.IsEnabled=$canEdit -and $script:localAsrCall -and $uiAsrModel.Items.Count -gt 0
    $uiSenseLanguage.IsEnabled=$canEdit -and $script:localAsrCall -and (Get-EditorValue 'asrModel') -eq 'sensevoice'
    # Never send edits made against the previous model after a queued switch.
    $canTune=$canEdit -and $uiRvcModel.Items.Count -gt 0 -and
        !$script:queuedPreferences.Contains('rvcModel') -and !$script:queuedPreferences.Contains('rvcIndex')
    $uiRvcModel.IsEnabled=$canTune
    $uiRvcPitch.IsEnabled=$canTune -and $uiRvcModel.SelectedIndex -ge 0
    $uiRvcIndex.IsEnabled=$uiRvcPitch.IsEnabled -and $uiRvcIndex.Items.Count -gt 1
    $uiRvcIndexRate.IsEnabled=$uiRvcIndex.IsEnabled -and $uiRvcIndex.SelectedIndex -gt 0
    $uiRefreshRvc.IsEnabled=$canEdit -and !$script:pendingUpdate
    $uiRefreshRvcText.Text=if($script:pendingUpdate -and $script:pendingName -eq 'refreshRvc'){'刷新中…'}else{'刷新列表'}
    foreach($box in $script:timeInputs){
        $box.IsEnabled=$canEdit -and $script:timeRanges.ContainsKey($box.Tag) -and
            ($box.Tag -ne 'asrPauseMs' -or $script:localAsrCall) -and
            ($box.Tag -notlike 'sight*' -or $script:subscriptionCall -or $script:localAsrCall) -and
            ($box.Tag -notlike 'topic*' -or [bool]$uiTopicsEnabled.IsChecked)
    }
    Update-QQControls $canEdit
    $uiBrowse.IsEnabled=$canEdit -and $script:stats.proactive -and $script:stats.webMode -eq 'auto'
    $uiQQVoice.IsEnabled=$canEdit -and ($script:stats.qqVoiceReady -or $script:stats.qqVoice)
    $uiQQVoiceResident.IsEnabled=$canEdit
    $uiQQVoiceCaption.IsEnabled=$canEdit -and [bool]$script:stats.qqVoice
    $uiQQVoiceLanguages.IsEnabled=$canEdit -and !$script:pendingUpdate
    $uiQQVoicePicker.IsEnabled=$uiQQVoiceLanguages.IsEnabled -and ($uiQQVoicePicker.Items.Count -gt 1 -or ($uiQQVoicePicker.Items.Count -and !$uiQQVoicePicker.SelectedItem))
    $uiQQVoiceImport.IsEnabled=$script:connected -and $script:hasReport -and !$script:pendingUpdate
    $uiUsageTab.IsEnabled=$script:connected
    $uiGoLinks.IsEnabled=$script:connected
    $uiReconnect.IsEnabled=$script:state -notin @('loading','connecting') -and !$script:pendingUpdate
    Update-LiveButtons
    Update-BiliButtons
}
function Format-Count($v){
    if($null -eq $v){return '—'}
    return ([long]$v).ToString('N0',[Globalization.CultureInfo]::InvariantCulture)
}
function Update-Meter {
    $fraction=if($script:stats.contextWindow -gt 0){[double]$script:stats.estimatedHistory/$script:stats.contextWindow}else{0.0}
    $uiFill.Width=[Math]::Round($uiMeter.ActualWidth*[Math]::Min(1.0,[Math]::Max(0.0,$fraction)),1)
    $uiHistoryPercent.Text=if($fraction -gt 0 -and $fraction -lt 0.001){'< 0.1%'}else{'{0:0.#}%' -f ($fraction*100)}
}
$uiMeter.Add_SizeChanged({Update-Meter})
function Sync-Statistics {
    $s=$script:stats
    $uiTurns.Text=Format-Count $s.turns
    $uiNotes.Text=Format-Count $s.notes
    if($s.qqState -eq 'online'){
        $uiMetricLabel.Text='今日主动'
        $uiPushed.Text=Format-Count $s.pushed
        $uiLimit.Text='/ '+$s.pushLimit
        $uiMetricUnit.Text='次'
        $uiThirdMetric.ToolTip='本地时间今天已主动发出的次数与上限。'
    }else{
        $uiMetricLabel.Text='最长通话'
        $uiPushed.Text=Format-Count $s.callMinutes
        $uiLimit.Text=''
        $uiMetricUnit.Text='分钟'
        $uiThirdMetric.ToolTip='可以在通话设置中调整单次通话时间。'
    }
    $uiBiliEnable.IsChecked=[bool]$s.biliEnabled
    $uiBiliShare.IsChecked=[bool]$s.biliSharing
    $uiBiliReply.IsChecked=[bool]$s.biliReplies
    $uiBiliPost.IsChecked=[bool]$s.biliComments
    $uiProactive.IsChecked=[bool]$s.proactive
    $uiMulti.IsChecked=[bool]$s.multiReply
    $script:syncPreferenceSwitches=$true
    try{
        $uiQQVoice.IsChecked=[bool]$s.qqVoice
        $uiQQVoiceResident.IsChecked=$s.qqVoiceResident -ne $false
        $uiQQVoiceCaption.IsChecked=$s.qqVoiceCaption -ne $false
        $uiTopicIdeas.IsChecked=[object]::Equals($s.topicIdeas,$true)
        $uiCallTiming.IsChecked=[object]::Equals($s.callTiming,$true)
        $uiModelStreaming.IsChecked=[object]::Equals($s.modelStreaming,$true)
        $uiAudioStreaming.IsChecked=$s.audioStreaming -ne $false
    }finally{$script:syncPreferenceSwitches=$false}
    $uiBrowse.IsChecked=if($null -eq $s.browsePreference){[bool]$s.browseEnabled}else{[bool]$s.browsePreference}
    $uiWebAuto.IsChecked=$s.webMode -eq 'auto'
    $uiWebManual.IsChecked=$s.webMode -eq 'manual'
    $uiWebOff.IsChecked=$s.webMode -eq 'off'
    $uiEngineExa.IsChecked=$s.searchEngine -eq 'Exa'
    $uiEngineOpen.IsChecked=$s.searchEngine -eq 'OpenAI'
    if(($script:sample -or $script:audition) -and ($script:sampleChoice -ne $s[$script:sampleKind] -or
       ($script:sampleKind -eq 'qqVoiceId' -and $script:sampleLanguage -ne $s.qqVoiceLanguage))){Stop-VoiceSample}
    $uiCameraOn.IsChecked=$null -eq $s.cameraMode -or $s.cameraMode -ceq 'on'
    $uiCameraInvite.IsChecked=$s.cameraMode -ceq 'invite'
    $uiCameraOff.IsChecked=!$uiCameraOn.IsChecked -and !$uiCameraInvite.IsChecked
    $uiRecordOff.IsChecked=$s.autoRecord -cnotin @('audio','video')
    $uiRecordAudio.IsChecked=$s.autoRecord -ceq 'audio'
    $uiRecordVideo.IsChecked=$s.autoRecord -ceq 'video'
    Sync-CallOptions
    $uiProactiveHint.Text=if($s.qqState -ne 'online'){'连接 QQ 后可在每天 09:00–23:00 主动发消息'}elseif(!$s.proactive){'已暂停，只在你发消息时回复'}elseif($s.waiting){'正在等你回话，收到回复前不会追发'}else{'每天 09:00–23:00，没收到回复就不追发'}
    $uiMultiHint.Text=if($s.multiReply){'闲聊时可以分成 1–3 条发，你接话她就停'}else{'尽量合成一条回复，内容太长时才分条'}
    $uiWebHint.Text=switch($s.webMode){
        'off' {'聊天搜索和主动联网都已暂停'}
        'manual' {"发 /搜索 加问题时才会使用 $($s.searchEngine)"}
        default {"需要查新消息时，用 $($s.searchEngine) 搜索公开资料"}
    }
    $uiEngineHint.Text=if($s.searchEngine -eq 'Exa'){'只发送公开检索词和日期，想看链接可以问她'}else{'用 OpenAI 内置搜索，回复附原文链接，可能额外计费'}
    $uiBrowseHint.Text=if($s.qqState -ne 'online'){'主动聊天时偶尔看看公开话题'}elseif(!$s.proactive){'已随主动聊天暂停，保留当前选择'}elseif($s.webMode -ne 'auto'){'在「偏好设置」将联网搜索切换到「按需」后生效'}elseif(!$uiBrowse.IsChecked){'已关闭，主动聊天时不查网页'}else{"偶尔逛逛公开话题，今天已查 $($s.browsed) / $($s.browseLimit) 次"}
    $uiHistorySize.Text="历史约 $(Format-Count $s.estimatedHistory)  /  $(Format-Count $s.contextWindow) tokens"
    $uiHistoryHint.Text="原话 $(Format-Count $s.contextChars) 字符   ·   输入约 $(Format-Count $s.contextTrigger) tokens 时整理旧对话   ·   已整理 $($s.compressions) 次"
    if($s.summaryFailed){$uiHistoryHint.Text='上次整理未成功，下次聊天时再试。早期原文仍保留在本机。'}
    $uiReplyCount.Text="$(Format-Count $s.handled) 轮  /  $(Format-Count $s.bubbles) 条"
    $uiRequests.Text="$(Format-Count $s.calls) 次"
    $uiTokenTotal.Text="$(Format-Count $s.tokens) tokens"
    $uiTokenTotal.ToolTip="本次连接累计输入 $(Format-Count $s.allInput) tokens，含字幕翻译。`n其中缓存命中 $(Format-Count $s.allCached)，缓存写入 $(Format-Count $s.allWritten)。`n实时通话按时长另外计费。"
    $uiSearchCount.Text="$(Format-Count $s.searches) / $(Format-Count $s.webCalls) 次"
    $uiExaCount.Text="$(Format-Count $s.exaCalls) 次"
    $uiTodayBrowse.Text="$($s.browsed) / $($s.browseLimit) 次"
    $uiInput.Text=if($s.lastInput){"$(Format-Count $s.lastInput) tokens"}else{'—'}
    $uiCached.Text=if($s.lastInput){"$(Format-Count $s.lastCached) tokens"}else{'—'}
    $uiWritten.Text=if($s.lastInput){"$(Format-Count $s.lastWritten) tokens"}else{'—'}
    $uiSummary.Text="$(Format-Count $s.summaryTurns) 轮"
    $uiRetrieval.Text=$s.retrieval
    $uiHits.Text="$(Format-Count $s.hits) 条"
    Update-Meter
}
function Send-Preference([string]$name,$value){
    if(!$script:connected -or !$script:worker){
        if($script:hasReport){Sync-Statistics}
        return
    }
    if($script:pendingUpdate){
        $script:queuedPreferences[$name]=$value
        return
    }
    $old=switch($name){
        'browsePreference' {$script:stats.browsePreference}
        default {$script:stats[$name]}
    }
    if($name -in @('sightActive','sightIdle')){$old=[double]$old}
    if($old -eq $value){return}
    try{
        $script:pendingName=$name
        $script:pendingValue=$value
        $script:pendingUpdate=[datetime]::UtcNow.AddSeconds(12)
        Set-Available
        Show-Feedback '正在保存设置…'
        $msg=@{type='preference';name=$name;value=$value}|ConvertTo-Json -Compress
        $script:worker.StandardInput.WriteLine($msg)
        $script:worker.StandardInput.Flush()
    }catch{Reject-Update 'unavailable'}
}
function Reset-PendingPreferences {
    $script:pendingUpdate=$null
    $script:pendingName=''
    $script:pendingValue=$null
    $script:queuedPreferences.Clear()
}
function Reject-Update([string]$why){
    $rejected=$script:pendingName
    Reset-PendingPreferences
    foreach($box in $script:numberInputs){
        if($box.Tag -eq $rejected){$box.Text=[string]$script:stats[$box.Tag]}
    }
    if($script:hasReport){Sync-Statistics}
    Set-Available
    $feedback=switch($why){
        'busy' {'她还在忙，等这条聊完再改吧。'}
        'storage' {'本机未能保存设置，请检查磁盘。'}
        'timeout' {'尚未确认保存，请重新连接后核对。'}
        default {'暂时改不了设置，请重新连接。'}
    }
    Show-Feedback $feedback $true
}
. ([ScriptBlock]::Create([IO.File]::ReadAllText((Join-Path $root 'shortcuts.ps1'))))
function Open-AstraDocument([string]$file){
    if($file -notin @('人格设定.md','语音人格.md','大肥鱼.md','大肥鱼语音.md','使用说明.md')){return}
    try{
        if($file -eq '使用说明.md'){
            $path=Join-Path $repo 'docs\使用说明.md'
        }else{
            # Personal edits stay outside the tracked prompt templates.
            $prompts=Join-Path $localRoot 'prompts'
            [void][IO.Directory]::CreateDirectory($prompts)
            $path=Join-Path $prompts $file
            if(![IO.File]::Exists($path)){
                [IO.File]::Copy((Join-Path (Join-Path $repo 'prompts') $file),$path,$false)
            }
        }
        if(![IO.File]::Exists($path)){throw 'Not found'}
        Start-Process -FilePath (Join-Path $env:WINDIR 'System32\notepad.exe') -ArgumentList ('"'+$path+'"') -WindowStyle Normal -ErrorAction Stop
    }catch{Show-Feedback '未找到文件或无法打开记事本。' $true}
}
function Set-Display($title,$detail){
    $phase=$script:state
    $script:connected=$phase -notin $script:needsConnection
    $title=$title.Replace('Astra 正在',($uiWordmark.Text+' 正在'))
    $uiBindChoices.Visibility=if($phase -eq 'chooseBot'){'Visible'}else{'Collapsed'}
    if($phase -ne 'chooseBot'){$uiBindBot.Items.Clear()}
    $uiDetail.Text=$detail
    $uiConnectGlyph.Visibility=if($phase -eq 'qr'){'Collapsed'}else{'Visible'}
    $uiConnectTitle.Text=$title
    $uiConnectHint.Text=$detail
    $uiSetupCompanion.Visibility=if($phase -in @('noKey','invalidProfile','paused')){'Visible'}else{'Collapsed'}
    $uiSetupCompanion.Content=if($phase -eq 'paused'){'管理伙伴'}else{'设置模型与密钥'}
    $uiRepair.Visibility=if($phase -in @('badVault','badLogin','badScan','blocked','duplicateBot')){'Visible'}else{'Collapsed'}
    $uiHead.Text=if($script:connected){
        switch($script:stats.qqState){
            'online' {'QQ 在线'}
            'paused' {'QQ 已暂停'}
            'unbound' {'已就绪'}
            'retry' {'QQ 重连中'}
            'connecting' {'QQ 连接中'}
            default {'QQ 离线'}
        }
    }elseif($phase -in @('qr','refresh','pair','chooseBot')){'待绑定'}elseif($phase -in @('loading','connecting','retry')){'连接中'}else{'需处理'}
    $uiDot.Fill=if($script:connected){'#16AD7B'}elseif($phase -in @('qr','refresh','pair','chooseBot','loading','connecting','retry')){'#C6832B'}else{'#D04A5A'}
    $uiGreeting.Text=switch($phase){
        'local' {Get-CompanionGreeting (Get-Companion)}
        'online' {if($script:stats.waiting){'还等着你接话呢。'}else{Get-CompanionGreeting (Get-Companion)}}
        'answered' {if($script:stats.temporary){'这回只带了近期对话。'}else{'回好啦。还有什么新鲜事？'}}
        'thinking' {'等一下，让我想想。'}
        'searching' {'我去翻翻最近的消息。'}
        'viewing' {'让我看看，这次又是什么图？'}
        'biliReading' {'我去翻翻 B 站。'}
        'reading' {'正读着呢，别催。'}
        'retry' {'网络开了个小差，正在重新连接。'}
        'badLogin' {'我还没连回 QQ。'}
        'apiError' {'先看一眼模型连接吧。'}
        'typing' {$detail.Split('。')[0]+'…'}
        'speaking' {'等一下，正在给你准备语音。'}
        'considering' {'在想今天跟你聊点什么。'}
        'compressing' {'旧星图有点多，我整理一下。'}
        'sent' {'刚给你发了消息，等你回我。'}
        'qr' {'用手机 QQ 扫一下，来找我。'}
        default {$title}
    }
    $tip='DragonBot · '+$uiWordmark.Text+' · '+$title
    $tray.Text=$tip.Substring(0,[Math]::Min(63,$tip.Length))
    $trayStatus.Text=$title
    if(!$script:connected){
        Reset-PendingPreferences
        if($phase -notin @('connecting','loading')){Set-SourceLinks @()}
    }
    Fit-WorkArea
    $binding=$phase -in @('qr','refresh','pair','chooseBot','badScan','badLogin','badVault','blocked','duplicateBot')
    $setup=$phase -in @('failed','noKey','noNode','noDeps','memoryError')
    if($binding -and $script:tab -ne 'Companions'){Show-View 'QQ'}
    elseif(($setup -and $script:tab -ne 'Companions') -or ($script:tab -eq 'Usage' -and !$script:connected)){Show-View 'Home'}
    else{Show-View $script:tab $false}
    if([datetime]::UtcNow -ge $script:feedbackUntil){Clear-Feedback}
    Set-Available
}
function Paint-QR($rows,[bool]$live=$false,[bool]$bili=$false) {
    $side=$rows.Count
    if ($side -lt 21 -or $side -gt 177) {throw 'QR'}
    $size = $side+8
    $pixels=[byte[]]::new($size*$size)
    for($i=0;$i -lt $pixels.Length;$i++){$pixels[$i]=255}
    for($y=0;$y -lt $side;$y++){
        for($x=0;$x -lt $side;$x++){
            if($rows[$y][$x] -eq '1'){$pixels[($y+4)*$size+$x+4]=0}
        }
    }
    $bitmap=[Windows.Media.Imaging.BitmapSource]::Create($size,$size,96,96,[Windows.Media.PixelFormats]::Gray8,$null,$pixels,$size)
    $bitmap.Freeze()
    if($bili){
        $uiBiliQr.Source=$bitmap
        $uiBiliQr.Width=$size*[Math]::Max(1,[Math]::Floor(206.0/$size))
        $uiBiliQr.Height=$uiBiliQr.Width
        return
    }
    if($live){
        $uiLiveQr.Source=$bitmap
        $uiLiveQr.Width=$size*[Math]::Max(1,[Math]::Floor(212.0/$size))
        $uiLiveQr.Height=$uiLiveQr.Width
        $uiLiveQr.Visibility='Visible'
        return
    }
    $uiQr.Source=$bitmap
    $qrMax=[Math]::Min(260.0,[Math]::Max(182.0,$window.Height-433))
    $uiQr.Width=$size*[Math]::Max(1,[Math]::Floor($qrMax/$size))
    $uiQr.Height=$uiQr.Width
    $uiQr.Visibility='Visible'
}
function Get-MemoryKey([string]$folder=$dir){
    $path=Join-Path $folder 'memory-key.dpapi'
    $scope=[Security.Cryptography.DataProtectionScope]::CurrentUser
    if([IO.File]::Exists($path)){
        $bytes=[Security.Cryptography.ProtectedData]::Unprotect([IO.File]::ReadAllBytes($path),$null,$scope)
    } else {
        if([IO.Directory]::GetFiles($folder,'memory-*.enc').Length -gt 0 -or [IO.File]::Exists((Join-Path $folder 'companion-link.enc'))){throw 'Missing key'}
        $bytes=[byte[]]::new(32)
        $rng=[Security.Cryptography.RandomNumberGenerator]::Create()
        try{$rng.GetBytes($bytes)}finally{$rng.Dispose()}
        $sealed=[Security.Cryptography.ProtectedData]::Protect($bytes,$null,$scope)
        [IO.File]::WriteAllBytes($path+'.tmp',$sealed)
        [IO.File]::Move($path+'.tmp',$path)
    }
    try{
        if($bytes.Length -ne 32){throw 'Invalid key'}
        return [Convert]::ToBase64String($bytes)
    } finally {[Array]::Clear($bytes,0,$bytes.Length)}
}
function Read-Login([string]$file=$vault){
    if(!(Test-Path -LiteralPath $file)){return $null}
    $payload=[Security.Cryptography.ProtectedData]::Unprotect([IO.File]::ReadAllBytes($file),$null,[Security.Cryptography.DataProtectionScope]::CurrentUser)
    try { return ($utf8.GetString($payload) | ConvertFrom-Json) } finally {[Array]::Clear($payload,0,$payload.Length)}
}
function Save-Login($data,[string]$file=$vault){
    $payload=$utf8.GetBytes(($data | ConvertTo-Json -Depth 8 -Compress))
    try {
        $sealed=[Security.Cryptography.ProtectedData]::Protect($payload,$null,[Security.Cryptography.DataProtectionScope]::CurrentUser)
        $temp=$file+'.tmp'
        [IO.File]::WriteAllBytes($temp,$sealed)
        if([IO.File]::Exists($file)){[IO.File]::Replace($temp,$file,[NullString]::Value)}
        else{[IO.File]::Move($temp,$file)}
    } finally {[Array]::Clear($payload,0,$payload.Length)}
}
function Set-SourceLinks($links) {
    $uiSources.Children.Clear()
    $uiSourceCard.Visibility='Collapsed'
    $uiGoLinks.Visibility='Collapsed'
    $n=0
    foreach($entry in @($links)){
        if($n -ge 3){break}
        $uri=$null
        if(!$entry -or ![Uri]::TryCreate([string]$entry.url,[UriKind]::Absolute,[ref]$uri)){continue}
        if($uri.Scheme -notin @('https','http') -or $uri.IsLoopback -or !$uri.IsDefaultPort -or $uri.UserInfo -or $uri.HostNameType -ne [UriHostNameType]::Dns){continue}
        if($uri.Host -notmatch '\.' -or $uri.Host -match '(?i)(^|\.)(localhost|local|lan|internal|home|onion|intranet|invalid)\.?$'){continue}
        $n++
        if($n -eq 1){
            $heading=New-Object Windows.Controls.TextBlock
            $heading.Text='最近的搜索来源  ·  点击打开原文'
            $heading.FontSize=13
            $heading.Foreground='#536481'
            $heading.Margin='0,0,0,4'
            [void]$uiSources.Children.Add($heading)
        }
        $caption=New-Object Windows.Controls.TextBlock
        $caption.Text=($uri.IdnHost+'  ·  '+[string]$entry.title)
        $caption.TextTrimming='CharacterEllipsis'
        $caption.FontSize=13
        $caption.Foreground='#3859BA'
        $button=New-Object Windows.Controls.Button
        $button.Style=$window.Resources['Tool']
        $button.HorizontalContentAlignment='Stretch'
        $button.Background='#F0F5FF'
        $button.BorderThickness='0'
        $button.Padding='10,8'
        $button.Margin='0,3,0,0'
        $button.Cursor='Hand'
        $button.Content=$caption
        $button.ToolTip=$uri.AbsoluteUri
        $button.Tag=$uri
        $button.Add_Click({
            param($sender,$args)
            $target=$sender.Tag
            if($target -isnot [Uri] -or $target.Scheme -notin @('http','https') -or $target.IsLoopback -or $target.UserInfo){return}
            try {
                $open=New-Object Diagnostics.ProcessStartInfo
                $open.FileName=$target.AbsoluteUri
                $open.UseShellExecute=$true
                [void][Diagnostics.Process]::Start($open)
            } catch {
                $uiWarning.Text='未能用默认浏览器打开来源。'
                $uiWarning.Visibility='Visible'
            }
        })
        [void]$uiSources.Children.Add($button)
    }
    if($n -gt 0){$uiSourceCard.Visibility='Visible';$uiGoLinks.Visibility='Visible'}
}
function Format-CallSeconds([int]$seconds){
    if($seconds -eq 0){return '不额外等待'}
    if($seconds -ge 60 -and $seconds%60 -eq 0){return "$($seconds/60) 分钟"}
    return "$seconds 秒"
}
function Get-EditorValue([string]$name){
    if($script:queuedPreferences.Contains($name)){return $script:queuedPreferences[$name]}
    if($script:pendingUpdate -and $script:pendingName -eq $name){return $script:pendingValue}
    if($name -eq 'asrModel' -and !$script:stats[$name]){return 'sensevoice'}
    if($name -eq 'senseLanguage' -and !$script:stats[$name]){return 'zh'}
    if($name -eq 'asrPauseMs' -and $null -eq $script:stats[$name]){return 600}
    return $script:stats[$name]
}
function Save-CallNumber($box){
    $key=[string]$box.Tag
    $range=if($script:rvcRanges.ContainsKey($key)){$script:rvcRanges[$key]}else{$script:timeRanges[$key]}
    if(!$range -or !$script:hasReport){return}
    $old=Get-EditorValue $key
    if(!$box.IsEnabled -or !$script:connected){
        $box.Text=[string]$old
        return
    }
    # Validate the whole pasted value. A length cap could turn 6000 into 600.
    $text=$box.Text.Trim()
    $digits='^[0-9]+$'
    if($key -eq 'rvcPitch'){
        $digits='^[+-]?[0-9]+$'
        $text=$text.Replace('−','-').Replace('－','-').Replace('＋','+')
    }
    if($text -cmatch '^[+-]?[0-9０-９]+$'){$text=$text.Normalize([Text.NormalizationForm]::FormKC)}
    if($range.decimals -eq 1){
        $text=$text.Normalize([Text.NormalizationForm]::FormKC)
        $value=[double]0
        $old=[double]$old
        $valid=$text -cmatch '^[0-9]+(?:\.[0-9])?$' -and
            [double]::TryParse($text,[Globalization.NumberStyles]::AllowDecimalPoint,[Globalization.CultureInfo]::InvariantCulture,[ref]$value)
    }else{
        $value=0
        $valid=$text -cmatch $digits -and [int]::TryParse($text,[ref]$value)
    }
    if(!$valid -or $value -lt $range.min -or $value -gt $range.max){
        $box.Text=[string]$old
        $unit=if($range.unit){$range.unit}elseif($key -in @('callMinutes','inviteMinutes')){'分钟'}else{'秒'}
        $label=[Windows.Automation.AutomationProperties]::GetName($box)
        $rule=if($range.decimals -eq 1){'，最多一位小数'}else{' 的整数'}
        Show-Feedback "「$label」请填 $($range.min) 到 $($range.max)$rule，已保留 $old $unit" $true
        return
    }
    $box.Text=[string]$value
    if($old -ne $value){Send-Preference $key $value}
}
function Add-CallChoice($picker,$key,[string]$text,[string]$hint){
    $option=[Windows.Controls.ComboBoxItem]::new()
    $option.Tag=$key
    $option.Content=$text
    if($hint){$option.ToolTip=$hint}
    if($picker -in $script:rvcPickers -or $picker -eq $uiCaptionModel){
        if(!$hint){$option.ToolTip=$text}
        $option.ContentTemplate=$window.FindResource('RvcChoiceName')
        [Windows.Automation.AutomationProperties]::SetName($option,$text)
    }
    [void]$picker.Items.Add($option)
}
function Set-RvcChoices($catalog){
    $uiRvcModel.Items.Clear()
    $uiRvcIndex.Items.Clear()
    Add-CallChoice $uiRvcIndex 'none' '关闭'
    foreach($entry in $catalog.models){
        if($entry.id -cmatch '^m[0-9a-f]{16}$' -and $entry.name -is [string] -and $entry.name.Trim()){
            Add-CallChoice $uiRvcModel $entry.id $entry.name
        }
    }
    foreach($entry in $catalog.indices){
        if($entry.id -cmatch '^i[0-9a-f]{16}$' -and $entry.name -is [string] -and $entry.name.Trim()){
            Add-CallChoice $uiRvcIndex $entry.id $entry.name
        }
    }
}
function Request-RvcRefresh {
    if(!$uiRefreshRvc.IsEnabled -or $script:pendingUpdate -or !$script:worker){return}
    try{
        $script:pendingName='refreshRvc'
        $script:pendingUpdate=[datetime]::UtcNow.AddSeconds(12)
        Set-Available
        $script:worker.StandardInput.WriteLine('{"type":"refreshRvc"}')
        $script:worker.StandardInput.Flush()
    }catch{Reject-Update 'unavailable'}
}
function Set-CallChoices($menu){
    $script:speechEngines=$menu.engines
    $script:updatingPickers=$true
    try{
        Set-RvcChoices $menu.rvc
        $script:timeRanges=@{}
        foreach($box in $script:timeInputs){
            $key=[string]$box.Tag
            $range=$menu.ranges.$key
            if($null -eq $range.min -or $null -eq $range.max){continue}
            $script:timeRanges[$key]=$range
            $help="$($range.min)–$($range.max)"
            [Windows.Automation.AutomationProperties]::SetHelpText($box,$help)
        }
        Set-AsrChoices
        Set-CaptionChoices $menu.captionModels
        Set-CallVoiceCatalog $menu.voices
    }finally{$script:updatingPickers=$false}
    if($script:hasReport){Sync-CallOptions}
    Set-Available
}
function Update-RvcHint {
    $model=$uiRvcModel.SelectedItem
    $hasModels=$uiRvcModel.Items.Count -gt 0
    if(!$model){foreach($box in $script:rvcInputs){$box.Text=''}}
    $uiRvcModelPlaceholder.Visibility=if($model){'Collapsed'}else{'Visible'}
    $uiRvcModelPlaceholder.Text=if($hasModels){'请选择变声模型'}else{'尚无可用模型'}
    $uiRvcStatus.Text=if(!$hasModels){'未配置'}elseif(!$model){'待选择'}elseif($script:stats.rvcReady){'可用'}else{'暂不可用'}
    $uiRvcHint.Text=if(!$hasModels){'在本机添加 RVC 模型后，点「刷新列表」即可选择。'}
        elseif($model -and !$script:stats.rvcReady){'请检查变声组件和模型。若索引不兼容，可更换或关闭索引。'}
        else{'沿用上方的原生声线和人格，只改变音色。'}
    $uiRvcRateHint.Text=if($uiRvcIndex.SelectedIndex -le 0){'选定索引后即可调整强度。'}
        elseif([int]$script:stats.rvcIndexRate -eq 0){'已保留索引。填入大于 0 的数值即可启用。'}
        else{'数值越高，越多地参考索引音色。填 0 关闭检索。'}
}
function Update-QQVoiceHint {
    $s=$script:stats
    $lang=if($s.qqVoiceLanguage -eq 'zh'){'中文'}else{'日语'}
    $engine=Get-VoiceModelName (Get-SelectedModel $s.qqVoiceId $s.qqVoiceLanguage)
    $issue=if($s.qqVoice -and $s.qqVoiceReady){$s.qqVoiceIssue}
    $phase=if($s.qqVoice -and $s.qqVoiceReady){$s.qqVoicePhase}
    $uiQQVoiceHint.Text=if($s.qqState -ne 'online'){'连接 QQ 后可为短消息设置语音回复。'}
        elseif($phase -eq 'paused' -and $script:audition){'正在合成试听，QQ 语音回复会优先处理。'}
        elseif($phase -eq 'paused'){'通话期间先用文字回复，挂断后自动恢复。'}
        elseif($phase -eq 'loading'){"正在加载$($lang)声线，请稍候。"}
        elseif($phase -eq 'failed'){'本机声线加载失败，下次回复时会重试。'}
        elseif($issue -eq 'speech'){'语音合成失败，已改用文字。'}
        elseif($issue -in @('upload','rejected')){'QQ 未接收语音，已改用文字。'}
        elseif($phase -eq 'ready'){"$engine 已就绪，简短私聊用$($lang)语音回复。"}
        elseif($s.qqVoiceReady -and $s.qqVoiceResident -eq $false){"需要发$($lang)语音时才加载 $engine。"}
        elseif($s.qqVoiceReady){"用$($lang)语音回复短消息，开启后会预加载 $engine。"}
        elseif(!(Test-SelectedModel $s.qqVoiceId $s.qqVoiceLanguage)){"本机尚未配置 $engine，暂用文字回复。"}
        else{"请选择或导入可用的$($lang)声线，暂用文字回复。"}
    $uiQQVoiceResidentHint.Text=if($s.qqVoiceResident -eq $false){'按需加载，合成后释放，其他伙伴仍在用时会保留'}else{'回复更快，会占用内存和显存。同模型、同声线可共用'}
    $uiQQVoiceCaptionHint.Text=if($lang -eq '中文'){'语音后另发一条中文原文'}else{'语音后另发一条中文译文'}
    $warn=$s.qqState -eq 'online' -and ($phase -eq 'failed' -or ($phase -notin @('paused','loading') -and $issue -in @('speech','upload','rejected')))
    $uiQQVoiceHint.Foreground=if($warn){'#975814'}else{$window.FindResource('Muted')}
}
function Sync-CallOptions([bool]$rvcOnly=$false){
    $s=$script:stats
    $script:updatingPickers=$true
    try{
        if(!$rvcOnly){$uiTopicsEnabled.IsChecked=$s.topicsEnabled -ne $false}
        foreach($box in $script:numberInputs){
            if($rvcOnly -and $box -notin $script:rvcInputs){continue}
            if(!$box.IsKeyboardFocused){
                $box.Text=[string](Get-EditorValue $box.Tag)
            }
        }
        foreach($picker in $script:allCallPickers){
            if($rvcOnly -and $picker -notin $script:rvcPickers){continue}
            if($picker -eq $uiCaptionModel){Sync-CaptionModel;continue}
            $value=Get-EditorValue $picker.Tag
            if($picker.SelectedItem -and $picker.SelectedItem.Tag -ceq $value){continue}
            $index=if($picker -eq $uiRvcIndex){0}else{-1}
            for($i=0;$i -lt $picker.Items.Count;$i++){
                if($picker.Items[$i].Tag -ceq $value){$index=$i;break}
            }
            $picker.SelectedIndex=$index
        }
        Update-RvcHint
    }finally{$script:updatingPickers=$false}
    if($rvcOnly){return}
    $camera=if($uiCameraOn.IsChecked){'手机默认开前摄'}elseif($uiCameraInvite.IsChecked){'仅视频邀请开前摄'}else{'手机默认关镜头'}
    $record=if($uiRecordVideo.IsChecked){'自动录视频'}elseif($uiRecordAudio.IsChecked){'自动录音'}else{'不自动录制'}
    $uiLiveDefaults.Text="$camera   ·   $record"
    $native=if($script:subscriptionCall){'GPT-Live 订阅'}else{Get-NativeName $s.voiceChoice}
    Sync-NativePicker
    $zh=Get-CallVoiceName 'ttsZh'
    $ja=Get-CallVoiceName 'ttsJa'
    if(!$zh){$zh='未配置'}
    if(!$ja){$ja='未配置'}
    Sync-QQVoicePicker
    Update-QQVoiceHint
    $uiLiveVoices.Text=if($script:localAsrCall){"本地识别 + $script:localAsrLabel   ·   中文  $zh   ·   日语  $ja"}else{"中文  $zh   ·   日语  $ja   ·   原生  $native"}
    $uiTopicHint.Text=if($uiTopicsEnabled.IsChecked){'不开镜头也能接着聊，你没接话时她会慢下来。'}else{'默认关闭。通话中可随时打开。'}
    $uiLivePacing.Text=if(!$uiTopicsEnabled.IsChecked){'默认关闭，通话中可随时打开'}else{
        $gap=if($s.topicCooldown){"说完冷却 $(Format-CallSeconds $s.topicCooldown)"}else{'说完不额外等待'}
        "安静 $(Format-CallSeconds $s.topicQuiet) 后，判断至少间隔 $(Format-CallSeconds $s.topicInterval)，$gap"
    }
}
function Stop-VoiceSample {
    if($script:sample){
        try{$script:sample.Stop();$script:sample.Dispose()}catch{}
        $script:sample=$null
    }
    Stop-LocalTrial
    foreach($glyph in @($uiPreviewGlyph,$uiCenterGlyph)){$glyph.Data='M2 1 L12 7 L2 13 Z'}
    $uiPreviewText.Text='试听'
    $script:sampleKind=''
    $uiCenterListenText.Text=Get-SampleLabel
    Update-NativeTrial
}
function Invoke-VoiceSample([string]$kind) {
    if($kind -notin @('ttsJa','ttsZh')){return}
    if($script:sample -or $script:audition){
        $same=!$script:trialStream -and !$script:audition -and $kind -eq $script:sampleKind
        Stop-VoiceSample
        if($same){return}
    }
    if($script:callPhase -in @('connecting','active') -or !$script:hasReport -or $script:pendingUpdate){return}
    $script:sampleKind=$kind
    $script:sampleChoice=$script:stats[$kind]
    try{
        $clip=$script:voiceClips[$script:sampleChoice]
        $path=$clip.file
        if(!$path -or [IO.Path]::GetFileName($path) -cne ($clip.id+'.wav') -or
           (Get-PanelSha256 $path) -ne $clip.sha256){throw 'Reference changed'}
        $recording=Get-Item -LiteralPath $path -ErrorAction Stop
        # The reference clips use both 24 kHz and 48 kHz PCM.
        $reader=[IO.BinaryReader]::new([IO.File]::OpenRead($path))
        try{
            $reader.BaseStream.Position=28
            $byteRate=$reader.ReadUInt32()
            if($byteRate -lt 8000 -or $byteRate -gt 3072000){throw 'Preview rate'}
        }finally{$reader.Dispose()}
        $script:sample=[System.Media.SoundPlayer]::new($path)
        $script:sample.Load()
        if($script:centerPreview.phase -eq 'ready' -and $recording.Length -lt 8388608){
            try{Send-VoiceEnvelope ([IO.File]::ReadAllBytes($path))}catch{}
        }
        $script:sample.Play()
        $script:sampleUntil=[datetime]::UtcNow.AddSeconds(0.15+$recording.Length/$byteRate)
        $uiCenterGlyph.Data='M2 1 H14 V13 H2 Z'
        $uiCenterListenText.Text='停止'
    }catch{
        Stop-VoiceSample
        Show-Feedback '无法播放本地示例，请检查试听文件和声音输出。' $true
    }
}
# Phone routes are local settings. No hostname or credential is copied to
# the status file, preference counters, browser launch arguments or QR state.
$script:phoneMenu=$null
$script:phoneAction=''
$script:phoneLoading=$false
function Set-PhoneNotice([string]$text,[bool]$problem=$false){
    $uiPhoneMessage.Text=$text
    $uiPhoneMessage.Foreground=if($problem){'#A23C55'}else{'#62539E'}
    $uiPhoneMessage.Visibility=if($text){'Visible'}else{'Collapsed'}
}
function Get-PhonePort {
    $value=$uiPhonePort.Text.Trim()
    if($value -cmatch '^[1-9][0-9]{3,4}$' -and [int]$value -ge 1024 -and [int]$value -le 65535 -and [int]$value -ne 5200){
        return [int]$value
    }
    return 0
}
function Get-PhoneTokenLength {
    $copy=$uiPhoneToken.SecurePassword
    try{return $copy.Length}finally{$copy.Dispose()}
}
function Update-PhoneEditor {
    if($script:phoneLoading){return}
    $menu=$script:phoneMenu
    $fixed=[bool]$uiPhoneFixed.IsChecked
    $own=[bool]$uiPhoneExternal.IsChecked
    $port=Get-PhonePort
    $hasInput=(Get-PhoneTokenLength) -gt 0
    $locked=$menu.mode -eq 'unavailable'
    $checking=$script:phoneAction -in @('test','cancel')
    $enabled=$script:connected -and $null -ne $menu -and !$script:phoneAction
    $saved=$menu.mode -eq 'fixed'
    $dirty=$fixed -ne $saved -or ($fixed -and ($port -ne $menu.port -or $own -ne [bool]$menu.external -or
        $uiPhoneHost.Text.Trim() -cne $menu.hostname -or (!$own -and $hasInput)))
    $uiPhoneCurrent.Text=if($locked){'配置不可用'}elseif(!$menu){'Cloudflare'}elseif($saved){'当前使用固定隧道'}else{'当前使用临时隧道'}
    $uiPhoneIntro.Text=if($locked){'无法读取已保存的配置。清除后可以重新设置。'}
        elseif($fixed){'每次使用同一域名，接听仍需要新的邀请。请为 Astra 单独设置一个子域名。'}
        elseif($saved){'切回临时隧道会保留固定配置，之后可以随时换回来。'}
        else{'每次邀请由 Cloudflare 分配临时网址，挂断或超时后关闭。'}
    $uiPhoneChoices.IsEnabled=$uiPhoneFields.IsEnabled=$enabled -and !$locked
    $uiPhoneFields.Visibility=if($fixed -and !$locked){'Visible'}else{'Collapsed'}
    $uiPhoneActions.Visibility=if($fixed -or $saved -or $locked -or $menu.hostname){'Visible'}else{'Collapsed'}
    $uiPhoneHostHint.Visibility=if($uiPhoneHost.Text){'Collapsed'}else{'Visible'}
    $uiPhoneService.Text=if($port){"http://127.0.0.1:$port"}else{'请填写有效的端口'}
    $uiPhoneCredential.Visibility=if($own){'Collapsed'}else{'Visible'}
    $uiPhoneTokenHint.Visibility=if($hasInput){'Collapsed'}else{'Visible'}
    $uiPhoneTokenHint.Text=if($menu.hasToken){'已加密保存，留空沿用原令牌'}else{'只粘贴隧道令牌，无需安装命令'}
    $uiPhoneExplain.Text=if($own){'请将已有连接器指向上方服务地址，并为 Astra 保留该端口。挂断后连接器仍由你管理。'}
        else{'令牌在本机加密保存。Astra 会在检测或邀请时启动 cloudflared，结束后关闭。'}
    $uiPhoneClear.Visibility=if($menu.hostname -or $locked){'Visible'}else{'Collapsed'}
    $uiPhoneClear.IsEnabled=$enabled
    $uiPhoneSave.Visibility=if($locked -or (!$saved -and !$fixed)){'Collapsed'}else{'Visible'}
    $uiPhoneSave.Content=if($fixed){'保存并启用'}else{'切回临时隧道'}
    $uiPhoneSave.IsEnabled=$enabled -and $dirty -and !$locked
    $uiPhoneTest.Visibility=if($fixed -and !$locked){'Visible'}else{'Collapsed'}
    $uiPhoneTest.Content=if($checking){'取消检测'}else{'检测连接'}
    $uiPhoneTest.IsEnabled=$script:phoneAction -eq 'test' -or ($enabled -and $saved -and !$dirty -and
        $script:callPhase -notin @('opening','ready','connecting','active'))
    $uiPhoneTest.ToolTip=if($checking){'停止本次检测'}elseif($dirty){'请先保存固定隧道'}
        elseif($script:callPhase -in @('opening','ready','connecting','active')){'请先结束当前通话或邀请'}
        else{'只检查连接，不发邀请，不启动通话'}
}
function Edit-PhoneSettings {
    if($script:phoneLoading){return}
    Set-PhoneNotice ''
    Update-PhoneEditor
}
function Send-PhoneSettings([string]$action){
    if(!$script:worker -or ($script:phoneAction -and $action -ne 'cancel')){return}
    $request=@{type='phoneTunnel';action=$action}
    if($action -eq 'save'){
        $request.mode=if($uiPhoneFixed.IsChecked){'fixed'}else{'quick'}
        if($request.mode -eq 'fixed'){
            $request.hostname=$uiPhoneHost.Text.Trim()
            if(!$request.hostname -or $request.hostname.Length -gt 270 -or $request.hostname -match '[^\x21-\x7E]'){
                Set-PhoneNotice '请填写通话域名，例如 call.example.com。' $true
                return
            }
            $request.port=Get-PhonePort
            if(!$request.port){Set-PhoneNotice '请输入 1024 到 65535 之间的端口，5200 已留给电脑通话。' $true;return}
            $request.external=[bool]$uiPhoneExternal.IsChecked
            $request.token=''
            if(!$request.external){
                if((Get-PhoneTokenLength) -gt 4096){Set-PhoneNotice '请只粘贴隧道令牌。' $true;return}
                $request.token=$uiPhoneToken.Password.Trim()
                if((!$request.token -and !$script:phoneMenu.hasToken) -or $request.token -cmatch '[^a-zA-Z0-9+/=]'){
                    Set-PhoneNotice '请只粘贴 Cloudflare 隧道令牌，已有连接器可勾选自行管理。' $true
                    return
                }
            }
        }
    }
    try{
        $script:phoneAction=$action
        Update-LiveButtons
        $script:worker.StandardInput.WriteLine(($request|ConvertTo-Json -Compress))
        $script:worker.StandardInput.Flush()
        Write-State $script:state
    }catch{
        $script:phoneAction=''
        Update-LiveButtons
        Set-PhoneNotice '暂时无法连接伙伴，请稍后重试。' $true
    }finally{$request.Remove('token')}
}
function Receive-PhoneSettings($item){
    $running=$item.result -in @('connecting','verifying')
    if(!$running){$script:phoneAction=''}
    if($item.result -in @('ready','saved','cleared') -or $item.mode -eq 'unavailable'){
        $script:phoneLoading=$true
        try{
            $script:phoneMenu=$item
            $uiPhoneFixed.IsChecked=$item.mode -eq 'fixed'
            $uiPhoneQuick.IsChecked=!$uiPhoneFixed.IsChecked
            $uiPhoneHost.Text=[string]$item.hostname
            $uiPhonePort.Text=[string]$item.port
            $uiPhoneExternal.IsChecked=[bool]$item.external
            $uiPhoneToken.Clear()
        }finally{$script:phoneLoading=$false}
    }
    $notice=switch($item.result){
        'ready' {''}
        'saved' {if($item.mode -eq 'fixed'){'已保存，下次手机邀请使用固定域名。可以先检测连接。'}else{'已切换到临时隧道。'}}
        'cleared' {'固定配置已清除，现在使用临时隧道。'}
        'connecting' {'正在启动连接器…'}
        'verifying' {'正在确认固定域名能否连回这台电脑…'}
        'verified' {'连接正常，手机通话可以使用此域名。'}
        'cancelled' {'已取消检测。'}
        'busy' {'请在本次通话或邀请结束后检测。'}
        'hostname' {'请填写固定域名，例如 call.example.com，不要包含路径、端口或临时域名。'}
        'port' {'请检查端口。5200 已留给电脑通话。'}
        'token' {'令牌格式不正确。请粘贴隧道安装命令中单独的令牌。'}
        'occupied' {'本机端口不可用。请释放端口或同时修改这里和 Cloudflare 的服务地址。'}
        'connector' {'连接器未能启动或连接中断。请检查 cloudflared 版本、隧道令牌和网络。'}
        'route' {'未收到本机响应。请检查域名、服务地址、连接器和访问规则。'}
        'storage' {'无法读取或保存本机隧道设置，请检查 Windows 账户和磁盘。'}
        default {'未能应用设置，请稍后重试。'}
    }
    Set-PhoneNotice $notice ($item.result -notin @('ready','saved','cleared','verified','cancelled','connecting','verifying'))
    Update-LiveButtons
    Write-State $script:state
}
function Update-LiveButtons {
    Update-PhoneEditor
    $preview=$script:hasReport -and !$script:pendingUpdate -and $script:callPhase -notin @('connecting','active')
    if(($script:sample -or $script:audition) -and !$preview){Stop-VoiceSample}
    $busy=$script:callPhase -in @('opening','ready','connecting','active')
    $uiQQVoiceTrial.IsEnabled=$preview -and !$busy -and $script:connected -and $script:stats.qqVoiceReady -and $script:stats.qqVoiceId
    $uiQQVoiceTrial.ToolTip=if($busy){'通话结束后可试听'}elseif(!$script:stats.qqVoiceReady){'请先配置本机合成器并选择声线'}else{'用所选声线在本机合成一句问候，不会发到 QQ。首次加载可能较慢。'}
    $uiLiveOverviewTitle.Text=if($busy){'下次通话声音'}else{'通话声音'}
    if(!$busy -and $script:stats.callMinutes){$uiLiveLimit.Text="最长 $($script:stats.callMinutes) 分钟"}
    $uiCallSettingsHint.Text=if($busy){'新设置从下次通话生效'}else{'调音和隧道需单独保存'}
    foreach($button in @($uiDesktopVoice,$uiDesktopVideo,$uiLiveStart)){
        $button.Visibility=if($busy){'Collapsed'}else{'Visible'}
        $button.IsEnabled=$script:connected -and !$busy -and $script:hasReport -and !$script:pendingDesktop -and !$script:pendingUpdate
    }
    if($script:stats.callAvailable -eq $false -and $script:hasReport){
        foreach($button in @($uiDesktopVoice,$uiDesktopVideo,$uiLiveStart)){$button.IsEnabled=$false}
        if(!$busy){$uiLiveHint.Text='在「伙伴管理 → 模型与密钥」设置通话模型后即可拨号。'}
    }
    if($script:phoneAction){$uiLiveStart.IsEnabled=$false}
    $uiLiveStart.ToolTip=if($script:phoneAction -in @('test','cancel')){'正在检测固定隧道'}elseif($script:phoneMenu.mode -eq 'fixed'){'用固定域名生成一次性通话码'}else{'生成一次性通话码，用手机相机扫码接听'}
    $uiLiveEnd.Visibility=if($busy){'Visible'}else{'Collapsed'}
    $uiLiveEnd.Content=if($script:callPhase -in @('connecting','active')){'挂断电话'}elseif($script:callDesktop){'取消通话'}else{'取消邀请'}
    Update-NativeControls
    Sync-CallCenter $busy $preview
}
function Update-InviteClock {
    if($script:callPhase -ne 'ready' -or !$script:inviteUntil){return}
    $ms=$script:inviteUntil-[DateTimeOffset]::UtcNow.ToUnixTimeMilliseconds()
    $s=[int][Math]::Ceiling([Math]::Max(0.0,[double]$ms)/1000)
    $uiLiveLimit.Text=if($s -ge 3600){
        '邀请剩余 {0:00}:{1:00}:{2:00}' -f [Math]::Floor($s/3600),([Math]::Floor($s/60)%60),($s%60)
    }else{'邀请剩余 {0:00}:{1:00}' -f [Math]::Floor($s/60),($s%60)}
}
function Update-LiveView([string]$phase,$rows=$null,[bool]$desktop=$false,[bool]$video=$false,[long]$expiresAt=0){
    if($phase -notin @('idle','opening','ready','connecting','active','expired','ended','failed')){return}
    if($phase -eq 'opening'){$script:activeLimit=$script:stats.callMinutes}
    $script:callPhase=$phase
    $script:inviteUntil=if($phase -eq 'ready'){$expiresAt}else{0}
    if($script:activeLimit){$uiLiveLimit.Text="最长 $($script:activeLimit) 分钟"}
    Update-InviteClock
    $busy=$phase -in @('opening','ready','connecting','active')
    $script:callDesktop=$desktop -and $busy
    if($busy){Stop-CenterPreview;Stop-VoiceSample}
    if(!$busy){$script:pendingDesktop=''}
    if($phase -in @('opening','idle')){$script:callDelivery='';$script:launchFailed=$false}
    $uiLiveQr.Source=$null
    $uiLiveQr.Visibility='Collapsed'
    if(!$script:centerPreview){
        $uiLivePicture.Visibility='Visible'
        $uiLiveArtHint.Text='通话形象'
    }
    $uiLiveFoot.Text='请保持电脑唤醒'
    $uiLiveBadge.Text=if(!$busy){'电脑与手机'}elseif(!$desktop){'手机通话'}elseif($video){'电脑视频'}else{'电脑语音'}
    $uiLiveTitle.Text=switch($phase){
        'opening' {if($desktop){'正在打开通话页…'}else{'正在准备通话链接…'}}
        'ready' {if($desktop){'在浏览器中开始通话'}else{'用手机相机扫码'}}
        'connecting' {'正在接通…'}
        'active' {'正在和 '+$uiWordmark.Text+' 通话'}
        'expired' {if($desktop){'通话页已过期'}else{'邀请已过期'}}
        'ended' {if($desktop -and $script:launchFailed){'无法打开通话页'}else{'通话已结束'}}
        'failed' {'这次没能接通'}
        default {$uiWordmark.Text}
    }
    $uiLiveHint.Text=switch($phase){
        'opening' {if($desktop){'正在这台电脑上准备通话。'}else{'正在检查临时网址能否打开，通常需要一分钟。邀请会从准备好时开始计时。'}}
        'ready' {
            if(!$desktop){'用 Safari 或 Chrome 选好声音，再点接听。通话码仅用一次，请勿转发。'}
            elseif($video){'选好通话模式，点「开始视频通话」。请允许浏览器使用麦克风和摄像头。'}
            else{'选好通话模式，点「开始语音通话」。请允许浏览器使用麦克风，接通后也能打开镜头。'}
        }
        'connecting' {if($script:localAsrCall){'正在准备本地识别和配音。接通后就可以说话了。'}else{'正在建立实时语音连接。接通后就可以说话了。'}}
        'active' {if($desktop){'切到后台仍在通话。可在浏览器中关闭镜头、停止共享或挂断。'}else{"可在手机上开关镜头、静音、看字幕或挂断。`n切到后台仍在通话，手机系统可能暂停镜头或录制。"}}
        'expired' {if($desktop){'通话页已过期，请重新选择语音或视频通话。'}else{'这次的链接和二维码已过期，可以重新生成。'}}
        'ended' {if($desktop -and $script:launchFailed){'请检查 Windows 的默认浏览器设置，然后重新拨打。'}else{'想再聊一会儿，选语音或视频通话就好。手机也可以扫码接听。'}}
        'failed' {if($desktop){'请检查浏览器权限、网络和 API 额度，再试一次。'}else{'手机临时网址可能暂时无法访问。也可以在这台电脑上直接通话。'}}
        default {"语音和视频会在电脑浏览器中打开。`n想用手机，点「手机通话码」扫码接听。"}
    }
    if($phase -eq 'ready' -and !$desktop -and $rows){
        Paint-QR $rows $true
        $uiLivePicture.Visibility='Collapsed'
    }
    if($desktop -and $phase -eq 'ready'){$uiLiveArtHint.Text='请在倒计时结束前开始'}
    if($phase -eq 'active'){$uiLiveArtHint.Text='通话中'}
    if(!$desktop -and $phase -eq 'opening'){$uiLiveArtHint.Text='正在确认公网连接'}
    Update-LiveButtons
}
function Send-LiveAction([string]$action) {
    if(!$script:worker -or $action -notin @('new','end','desktop-voice','desktop-video')){return}
    if($action -ne 'end' -and ($script:petDial -or $script:petCallWindow)){
        Show-Feedback '请先结束桌宠通话。' $true
        return
    }
    if($action -in @('desktop-voice','desktop-video')){
        if(!$script:connected -or !$script:hasReport -or $script:pendingDesktop -or $script:callPhase -in @('opening','ready','connecting','active')){return}
        $script:pendingDesktop=$action
        Update-LiveButtons
    }
    if($action -eq 'end'){$script:pendingDesktop=''}
    try{
        $msg=@{type='call';action=$action}|ConvertTo-Json -Compress
        $script:worker.StandardInput.WriteLine($msg)
        if($action -ne 'end'){$script:slots[$script:activeId].pendingCall=$true}
    }catch{Update-LiveView 'failed' $null ($script:callDesktop -or $action.StartsWith('desktop-'))}
}
function Start-AstraBrowser([string]$link){
    $info=[Diagnostics.ProcessStartInfo]::new()
    $info.FileName=$link
    $info.UseShellExecute=$true
    $info.WindowStyle='Normal'
    [void][Diagnostics.Process]::Start($info)
}
function Open-DesktopCall([string]$link,[bool]$video){
    # Only the explicitly requested launch may open an exact loopback URL.
    $expected=if($video){'desktop-video'}else{'desktop-voice'}
    $requested=$script:pendingDesktop
    $script:pendingDesktop=''
    if(!$requested){return}
    try{
        if($requested -cne $expected -or $link -cnotmatch '\Ahttp://127\.0\.0\.1:5200/#[0-9a-f]{48}\z'){throw 'Invalid local call'}
        Start-AstraBrowser $link
    }catch{
        $script:launchFailed=$true
        Send-LiveAction 'end'
    }
}
function Send-BiliAction([string]$action) {
    if(!$script:worker -or !$script:connected -or $action -notin @('login','cancel','logout','resume')){return}
    try{
        $msg=@{type='bili';action=$action}|ConvertTo-Json -Compress
        $script:worker.StandardInput.WriteLine($msg)
        $script:worker.StandardInput.Flush()
    }catch{Show-Feedback 'B 站连接中断，请在面板中点「重新连接」。' $true}
}
function Update-BiliButtons {
    $ok=$script:connected -and $script:hasReport -and !$script:pendingUpdate
    $uiBiliSign.IsEnabled=$ok -and $script:biliPhase -ne 'storage'
    $uiBiliCancel.IsEnabled=$ok
    $uiBiliExit.IsEnabled=$ok
    $uiBiliResume.IsEnabled=$ok
    $canBrowse=$script:stats.biliEnabled -and $script:stats.webMode -eq 'auto'
    $uiBiliShareHint.Text=if($script:stats.qqState -ne 'online'){'连接 QQ 后可接收视频推荐'}
        elseif(!$script:stats.biliEnabled){'在「B 站」页打开「刷 B 站」后生效'}
        elseif($script:stats.webMode -ne 'auto'){'在「偏好设置」将联网搜索切换到「按需」后生效'}
        elseif(!$script:stats.browseEnabled){'开启主动聊天和主动联网后生效'}
        else{'在 QQ 私聊分享视频，没回复不追发'}
    $uiBiliShareSummary.Text=if(!$script:hasReport){'在 QQ 页管理视频推荐'}
        elseif(!$script:stats.biliSharing){'已关闭，可在 QQ 页开启'}
        elseif($script:stats.qqState -eq 'online' -and $canBrowse -and $script:stats.browseEnabled){'已开启，私聊分享视频，没回复不追发'}
        else{$uiBiliShareHint.Text}
    $uiBiliReplyHint.Text=if(!$canBrowse){'自动联网或 B 站暂停中'}elseif(!$script:biliSigned){'小号登录后生效，仅回复新的互动'}else{'只回新 @ 和直接回复，会标注 AI'}
    $uiBiliPostHint.Text=if(!$canBrowse){'自动联网或 B 站暂停中'}elseif(!$script:stats.biliComments){'不在视频下主动发言'}else{'仅发有内容的评论，每天最多一条'}
    if(!$script:biliSigned -and !$script:stats.biliComments){$uiBiliPost.IsEnabled=$false}
    $qqOnline=$script:stats.qqState -eq 'online'
    $uiBiliEnableHint.Text=if(!$script:stats.biliEnabled){'已暂停浏览、分享和公开互动'}elseif($script:stats.webMode -eq 'off'){'随联网设置暂停'}elseif(!$qqOnline){'通过 QQ 选片和接收分享需要先连接 QQ'}elseif($script:stats.webMode -eq 'manual'){'手动模式，发 /B站 加分区或链接'}else{'发 /B站 选片，或直接发视频给她'}
    $uiBiliSummary.Text=if($qqOnline){'AI 科技、数学科普、二次元、游戏、搞笑鬼畜轮着看。发 /B站 最近 查看本地片单。'}else{'B 站可以单独登录。公开互动由下方开关控制，暂停 QQ 不会暂停 B 站。'}
}
function Receive-Bili($item){
    $script:biliPhase=$item.phase
    $script:biliSigned=[bool]$item.signed
    $scanning=$item.phase -in @('starting','qr','scanned','checking')
    $uiBiliWelcome.Visibility=if($scanning){'Collapsed'}else{'Visible'}
    $uiBiliScan.Visibility=if($scanning){'Visible'}else{'Collapsed'}
    $uiBiliSign.Visibility=if($item.signed){'Collapsed'}else{'Visible'}
    $uiBiliExit.Visibility=if($item.signed){'Visible'}else{'Collapsed'}
    $uiBiliResume.Visibility=if($item.signed -and $item.paused){'Visible'}else{'Collapsed'}
    if($item.phase -eq 'qr' -and $item.matrix){Paint-QR $item.matrix $false $true}
    elseif($item.phase -notin @('qr')){$uiBiliQr.Source=$null}
    $uiBiliScanHint.Text=switch($item.phase){
        'starting' {'正在申请 B 站登录码…'}
        'scanned' {'已扫码，请核对小号并在手机上确认'}
        'checking' {'正在确认登录状态…'}
        default {'用哔哩哔哩 App 扫码，请先切到专用小号'}
    }
    $uiBiliName.Text=if($item.signed){'已登录 · '+$item.name}else{$uiWordmark.Text+' 的 B 站小号'}
    $uiBiliStatus.Text=switch($item.phase){
        'signed' {'登录信息已在本机加密。QQ 私聊不会带到评论区。'}
        'listening' {'已检查新 @ 和直接回复。登录前的留言不会补回。'}
        'partial' {'有一类通知暂时读不到，稍后会再检查。'}
        'replied' {'刚刚回复了一条公开留言。'}
        'posted' {'刚刚发了一条视频评论。'}
        'expiredLogin' {'小号登录已过期，扫码后继续。'}
        'expired' {'二维码已过期，请重新申请。'}
        'limited' {'B 站暂时限制访问，休息 30 分钟再看。'}
        'paused' {'公开发言未获确认，已暂停。请核对 B 站消息后再恢复。'}
        'error' {'暂时没能检查 B 站消息，稍后再试。'}
        'storage' {'小号存储异常，已停止公开互动。'}
        'loginError' {'这次登录没成功。请核对手机提示，稍后再扫码。'}
        default {'游客也能看公开视频。登录后，她可以用专用小号回复别人。'}
    }
    $uiBiliCounts.Text=if($item.signed){'今日已回复 '+[int]$item.replyCount+' 条 · 主动评论 '+[int]$item.commentCount+' 条'}else{'不会读取浏览器的登录信息'}
    Update-BiliButtons
    if($script:connected){Set-Available}
}
function Receive-State($item) {
    $phase=$item.type
    if($phase -eq 'memoryResult'){Receive-MemoryResult $item;return}
    if($phase -eq 'phoneTunnel'){Receive-PhoneSettings $item;return}
    if($phase -eq 'avatarStudio'){
        if([datetime]::UtcNow -gt $script:avatarRequestUntil){return}
        $script:avatarRequestUntil=[datetime]::MinValue
        try{
            $url=[string]$item.localUrl
            if($url -cnotmatch '\Ahttp://127\.0\.0\.1:([1-9][0-9]{3,4})/#[0-9a-f]{48}\z' -or [int]$Matches[1] -gt 65535){throw 'Invalid studio'}
            Start-AstraBrowser $url
            Clear-Feedback
        }catch{Show-Feedback '形象设置没有打开，请稍后再试' $true}
        return
    }
    if($phase -eq 'rvcMenu'){
        if($script:pendingName -ne 'refreshRvc' -or !$script:connected){return}
        Reset-PendingPreferences
        foreach($key in $script:rvcStatNames){$script:stats[$key]=$item.$key}
        $script:updatingPickers=$true
        try{Set-RvcChoices $item.rvc}finally{$script:updatingPickers=$false}
        Sync-CallOptions $true
        Set-Available
        Show-Feedback "已刷新，找到 $($uiRvcModel.Items.Count) 个模型和 $($uiRvcIndex.Items.Count-1) 个索引"
        Write-State $script:state
        return
    }
    if($phase -eq 'qqSpeech'){
        $script:stats.qqVoicePhase=$item.phase
        Update-QQVoiceHint
        Write-State $script:state
        return
    }
    if($phase -eq 'callMenu'){
        Set-CallChoices $item
        return
    }
    if($phase -eq 'biliState'){
        Receive-Bili $item
        Write-State $script:state
        return
    }
    if($phase -eq 'desktopDeclined'){
        if($script:pendingDesktop){
            $script:pendingDesktop=''
            Update-LiveButtons
            $uiLiveFoot.Text='请稍后再试'
        }
        return
    }
    if($phase -eq 'liveStatus'){
        $desktop=$item.desktop -eq $true
        Update-LiveView $item.phase $item.matrix $desktop ([bool]$item.video) ([long]$item.expiresAt)
        if(!$desktop -and $item.fixed){
            $uiLiveBadge.Text='手机通话 · 固定隧道'
            if($item.phase -eq 'opening'){$uiLiveHint.Text='正在确认固定域名可以接听。邀请会从准备好时开始计时。'}
            if($item.phase -eq 'failed'){
                $uiLiveHint.Text=switch($item.phoneIssue){
                    'testing' {'固定隧道正在检测中。请在「通话设置」里取消检测或等待完成。'}
                    'settings' {'固定配置不可用。请在「通话设置」里重新设置手机通话隧道。'}
                    'occupied' {'固定隧道的本机端口不可用。请检查端口占用，或在通话设置里更换。'}
                    'connector' {'连接器未能启动或连接中断。请在「通话设置」里检查隧道令牌和连接。'}
                    'route' {'固定域名未能连回本机。请在「通话设置」里检测连接，检查域名和服务地址。'}
                    default {'请检查手机浏览器权限、网络和 API 额度，再试一次。'}
                }
            }
        }
        if($desktop -and $item.phase -eq 'failed' -and $item.portUnavailable){
            $uiLiveTitle.Text='电脑通话端口暂不可用'
            $uiLiveHint.Text='请检查本机端口 5200 是否被其他程序占用，释放后再拨打。'
        }
        if($desktop -and ($item.wake -or $item.pet) -and $item.phase -in $script:petBusyPhases){
            $uiLiveBadge.Text='桌宠通话'
            if($item.phase -eq 'opening'){$uiLiveTitle.Text='正在准备桌宠通话…'}
            if($item.phase -eq 'ready'){
                $uiLiveTitle.Text=if($item.wake){'桌宠正在接听…'}else{'在桌宠旁开始通话'}
                $uiLiveHint.Text='接通后可在桌宠旁点「共享屏幕」，选择要给她看的窗口。'
            }
            if($item.phase -eq 'active'){$uiLiveHint.Text='在桌宠旁静音、共享屏幕或挂断。鼠标穿透时，可右键托盘图标打开「桌宠」。'}
        }elseif(!$script:replaying -and $desktop -and $item.phase -eq 'ready' -and !$item.wake -and !$item.pet){
            Open-DesktopCall $item.localUrl ([bool]$item.video)
        }
        Write-State $script:state
        return
    }
    if($phase -eq 'liveDelivery'){
        if($item.delivery -in @('sent','unconfirmed','rejected','unavailable')){$script:callDelivery=$item.delivery}
        if(!$script:callDesktop -and $script:callPhase -eq 'ready'){
            $uiLiveFoot.Text=if($item.delivery -eq 'sent'){'QQ 已接受邀请 · 也可以直接扫码'}else{'QQ 外链未确认 · 请直接扫码'}
        }
        Write-State $script:state
        return
    }
    if($phase -in @('disconnected','failed','badLogin','memoryError') -and ($script:pendingDesktop -or $script:callPhase -in @('opening','ready','connecting','active'))){
        Update-LiveView 'failed' $null ($script:callDesktop -or [bool]$script:pendingDesktop)
    }
    if($phase -eq 'sources'){Set-SourceLinks $item.items;return}
    if($phase -eq 'vault'){
        try{Save-Login $item.login}
        catch{$uiWarning.Text='未能保存 QQ 凭据，下次打开需要再次扫码。';$uiWarning.Visibility='Visible'}
        return
    }
    if($phase -eq 'preferenceError'){Reject-Update $item.reason;return}
    if($null -ne $item.calls){
        $script:stats=@{}
        foreach($n in $script:statNames){$script:stats[$n]=$item.$n}
        $script:hasReport=$true
        Sync-Statistics
    }
    if($phase -eq 'preferences'){
        $script:pendingUpdate=$null
        Set-Available
        if($script:pendingName -eq 'voiceChoice'){Show-Feedback '声线已保存，下次原生通话生效'}
        elseif($script:pendingName -eq 'qqVoiceResident'){Show-Feedback 'QQ 语音模型常驻设置已保存'}
        elseif($script:pendingName -eq 'cameraMode'){Show-Feedback '镜头设置已保存，下次打开通话邀请时生效'}
        elseif($script:pendingName -eq 'autoRecord'){Show-Feedback '录制设置已保存，下次打开通话邀请时生效'}
        elseif($script:pendingName -in $script:rvcStatNames){Show-Feedback '变声设置已保存，下次新建通话时生效'}
        elseif($script:pendingName -in @('callMinutes','inviteMinutes','callTiming','modelStreaming','audioStreaming','sightActive','sightIdle','sightCameraEdge','sightScreenEdge','topicsEnabled','topicIdeas','topicQuiet','topicInterval','topicCooldown','callSound','captionModel','asrModel','asrPauseMs','senseLanguage','ttsZh','ttsJa')){Show-Feedback '通话设置已保存，下次拨打时生效'}
        else{Show-Feedback '设置已保存，下一条消息生效'}
        $script:pendingName=''
        $script:pendingValue=$null
        while($script:queuedPreferences.Count -and !$script:pendingUpdate){
            $key=@($script:queuedPreferences.Keys)[0]
            $value=$script:queuedPreferences[$key]
            $script:queuedPreferences.Remove($key)
            Send-Preference $key $value
        }
        Write-State $script:state
        return
    }
    $uiQr.Visibility='Collapsed'
    $uiQr.Source=$null
    $engine=$script:stats.searchEngine
    $script:state=$phase

    switch($phase){
        'chooseBot' {Show-BotChoices $item.apps}
        'qr' {Paint-QR $item.matrix;Set-Display '用手机 QQ 扫码' '在手机上确认绑定 QQ 机器人。页面可能显示「第三方机器人」。二维码过期后会自动更新。'}
        'refresh' {Set-Display '正在刷新二维码' '请稍等片刻。'}
        'connecting' {Set-Display '正在连接 QQ' '正在建立机器人长连接。'}
        'retry' {Set-Display '正在重新连接' 'QQ 连接中断，程序会自动重试。'}
        'pair' {Set-Display '确认你的 QQ 账号' ("用你的 QQ 私聊机器人，发送「绑定 "+$item.pin+"」。不要把这条口令发到群里。")}
        'online' {Set-Display '已连接 QQ' '重启后会恢复最近的对话。发 /回忆 加主题搜索记忆，/记忆 查看全部。'}
        'local' {Set-Display '伙伴已就绪' '打开通话中心即可拨号。想在 QQ 私聊，可随时绑定机器人。'}
        'memoryError' {Set-Display '无法读写加密记忆' '已暂停聊天。请检查磁盘空间、Windows 账户和本机记忆文件后重新连接。'}
        'considering' {Set-Display 'Astra 正在想话题' '她有时会选择保持安静。'}
        'sent' {Set-Display '主动私聊已发出' 'QQ 已接受消息。收到你下一条普通私聊前，她不会再次主动发送。'}
        'testSent' {Set-Display '主动私聊测试已发出' 'QQ 已接受测试消息。试发不计入每日额度，等你回一句再继续。'}
        'browseBlocked' {Set-Display 'QQ 拒收了网址' '已暂停主动联网，其他消息照常。发 /主动联网 开 可恢复。'}
        'pushError' {Set-Display '主动发送未获确认' ("已暂停主动聊天，私聊回复仍可用。请核对 QQ 权限后发 /主动 开。代码 "+$item.code)}
        'biliReading' {Set-Display '正在看 B 站' '正在查看视频简介、公开分镜和可用字幕。'}
        'viewing' {Set-Display 'Astra 正在看图' '只处理你私聊发来的附件，图片不会存入长期记忆。'}
        'pictureError' {Set-Display '图片没能打开' '可以换成 JPG、PNG 或 GIF，从相册重新发送。'}
        'typing' {Set-Display 'Astra 正在打字' ("已发送 "+$item.done+" / "+$item.total+" 条。你现在接话，她会停下来听你说。")}
        'speaking' {Set-Display 'Astra 正在准备语音' '正在本机为这条 QQ 回复合成语音。'}
        'searching' {Set-Display 'Astra 正在联网搜索' ("正在用 "+$engine+" 查公开资料。发 /搜索引擎 查看或切换。")}
        'reading' {Set-Display 'Astra 正在读资料' '正在核对 Exa 返回的内容和原文。'}
        'noSources' {Set-Display '暂时没有可核对的来源' '未能取得有出处的结果。可以换个关键词再试。'}
        'webError' {Set-Display '联网查询未完成' ("检查网络或 API 权限。状态码 "+$item.http+"（0 表示未取得响应）。")}
        'compressing' {Set-Display 'Astra 正在整理旧对话' '保留近期原话，整理更早的内容。摘要确认后才会替换旧记录。'}
        'thinking' {Set-Display 'Astra 正在思考' '已收到你的私聊，正在等待模型返回。'}
        'answered' {
            if($item.temporary){Set-Display '已回复 · 临时缩短上下文' '这次只带了近期对话，旧原文仍保存在本机。发 /上下文 查看详情。'}
            else{Set-Display '已回复 · 在线' '发 /上下文 查看用量，发 /摘要 查看整理过的旧对话。'}
        }
        'apiError' {
            if($item.subscription -eq 'quota'){Set-Display '订阅额度暂时用完' '请稍后再试，或在「伙伴管理」里切换聊天接口。'}
            elseif($item.subscription -eq 'model'){Set-Display '订阅模型暂不可用' '到「伙伴管理 → 模型与密钥」刷新模型，换一个或选「跟随 Codex」。'}
            elseif($item.subscription -eq 'timeout'){Set-Display '订阅回复超时' '请在「偏好设置 → 网络代理」检测订阅连接。'}
            elseif($item.subscription -eq 'connection'){Set-Display '订阅连接失败' '请在「偏好设置 → 网络代理」检测订阅连接。'}
            elseif($item.subscription){Set-Display '订阅请求未完成' '请在「伙伴管理 → 模型与密钥」检查 Codex 登录状态和网络。'}
            elseif($item.network -eq 'timeout'){Set-Display 'API 回复超时' '请检查模型响应速度和「偏好设置 → 网络代理」。'}
            elseif($item.network -eq 'connection'){Set-Display 'API 连接失败' '请检查服务地址和「偏好设置 → 网络代理」。'}
            else{Set-Display '模型请求未完成' ("请检查网络或 API 账单。状态码 "+$item.http+"（0 表示未取得响应）。")}
        }
        'sendError' {Set-Display 'QQ 回复失败' '请尝试发送 /状态 检查连接。若仍然失败，请重新连接。'}
        'noKey' {Set-Display '选择连接方式' '可使用 ChatGPT 订阅或 API。打电话无需绑定 QQ，聊天也可以选本地模型。'}
        'invalidProfile' {
            if($script:bookFault){Set-Display '无法读取伙伴配置' '请切回原来的 Windows 账户。为了保留原数据，已暂停所有连接和保存。'}
            else{Set-Display '伙伴配置有误' '请在「伙伴管理」检查模型、地址和人格设置。'}
        }
        'paused' {Set-Display '已暂停' '在「伙伴管理」中开启这位伙伴，就能继续聊天。'}
        'duplicateBot' {Set-Display '这个 QQ 机器人已有伙伴在用' '原绑定没有变动。请重新扫码，选择另一个独立的 QQ 机器人。'}
        'badLogin' {Set-Display 'QQ 登录失败' '检查网络后重新连接。若原凭据已失效，请重新扫码。'}
        'badScan' {Set-Display '暂时无法取得二维码' '请确认能连接 q.qq.com，稍后点击重新扫码。'}
        'blocked' {Set-Display 'QQ 拒绝连接' '请在 QQ 开放平台检查机器人是否已上线或处于沙箱模式。'}
        'badVault' {Set-Display '无法读取原绑定' '请用原来的 Windows 账户打开，或点击重新扫码绑定。'}
        'noDeps' {
            if($script:isPortable){Set-Display '运行组件不完整' '请重新完整解压绿色版。'}
            else{Set-Display '尚未安装依赖' '请双击「安装环境.cmd」安装基础组件，再重新连接。'}
        }
        'noNode' {Set-Display '未找到 Node.js' '请安装 Node.js 22 或更新版本，再重新连接。'}
        default {Set-Display '连接已停止' '点击重新连接即可重试。'}
    }
    if($script:allowAutoOpen -and $phase -in @('qr','pair','chooseBot','noKey','badLogin','badScan','badVault','blocked','failed','memoryError','noNode','noDeps','disconnected')){
        if(!$window.IsVisible){Show-AstraPanel}
    }
    Write-State $phase
    if($phase -in @('online','local') -and $script:biliOnce -and $script:activeId -eq 'astra'){
        $script:biliOnce=$false
        Show-View 'Bili'
        Show-AstraPanel
        Send-BiliAction 'login'
    }
    # Apply a local launch choice once through the normal preference path.
    if($phase -in @('online','local') -and $initialCompanionId -and $script:activeId -ceq $initialCompanionId -and
        $script:voiceOnce -cmatch '^ttsZh:([a-z][a-z0-9_-]{0,30})$'){
        $requestedVoice=$Matches[1]
        $script:voiceOnce=$null
        if($requestedVoice -cin $script:ttsChoices.ttsZh.Tag){Send-Preference 'ttsZh' $requestedVoice}
    }elseif($phase -in @('online','local') -and $script:voiceOnce -and $script:activeId -eq 'astra'){
        $requestedVoice=$script:voiceOnce
        $script:voiceOnce=$null
        if($requestedVoice -cin $script:nativeChoices.Tag -and $requestedVoice -cmatch '^[a-z]+$'){Send-Preference 'voiceChoice' $requestedVoice}
    }
}
function Clear-BridgeDisplay {
   Stop-CenterPreview
   if($script:importPanel){[void](Close-FileImport $true)}
   if($script:tab -eq 'Memory'){Clear-MemoryView;Show-View 'Home'}
   $script:speechEngines=$null
   $script:phoneAction=''
   $script:phoneMenu=$null
   $uiPhoneToken.Clear()
   Set-MemoryField $uiPhoneHost ''
   $uiPhoneQuick.IsChecked=$true
   $uiPhonePort.Text='5201'
   $uiPhoneExternal.IsChecked=$false
   Set-PhoneNotice ''
   Receive-Bili @{phase='idle';signed=$false}
   Stop-VoiceSample
    Clear-NativeEditor
   $script:updatingPickers=$true
   try{
       Set-CallVoiceCatalog @()
       Set-CaptionChoices $null
       $uiAsrModel.Items.Clear()
       $uiSenseLanguage.SelectedIndex=-1
       $uiQQVoicePicker.Items.Clear()
       $uiQQVoiceEmpty.Visibility='Visible'
   }finally{$script:updatingPickers=$false}
   Update-LiveView 'idle'
   Set-SourceLinks @()
   $script:pendingDesktop=''
   $script:avatarRequestUntil=[datetime]::MinValue
   $script:worker=$null
}
function Stop-Bridge {
   Stop-CompanionWorker $script:activeId
   Clear-BridgeDisplay
}
function Find-Runtime {
   if($script:isPortable){
       $bundled=Join-Path $repo 'runtime\node.exe'
       if([IO.File]::Exists($bundled)){return $bundled}
       return
   }
   $installed = Get-Command node.exe -ErrorAction SilentlyContinue | Select-Object -First 1
   $candidates=@()
   $location=Join-Path $localRoot 'node-path.txt'
   if(Test-Path -LiteralPath $location){$candidates+=[IO.File]::ReadAllText($location).Trim()}
   if($installed){$candidates+=$installed.Source}
   foreach($candidate in $candidates){if([IO.File]::Exists($candidate) -and [Diagnostics.FileVersionInfo]::GetVersionInfo($candidate).FileMajorPart -ge 22){return $candidate}}
}
function Initialize-BridgeDisplay {
  Clear-BridgeDisplay
  $uiWarning.Visibility='Collapsed'
  Reset-PendingPreferences
  $script:hasReport=$false
  $script:timeRanges=@{}
  foreach($box in $script:numberInputs){$box.Text=''}
  Set-RvcChoices $null
  Update-RvcHint
  $script:feedbackUntil=[datetime]::MinValue
  foreach($choice in $script:preferences){$choice.IsChecked=$false}
  $uiQQVoice.IsChecked=$false
  $uiQQVoiceResident.IsChecked=$true
  $uiQQVoiceCaption.IsChecked=$true
  $uiQQVoiceJa.IsChecked=$true
  $uiQQVoiceHint.Text='连接后可设置 QQ 语音回复'
  $uiQQVoiceResidentHint.Text='回复更快，会占用内存和显存。同模型、同声线可共用'
  $uiQQVoiceCaptionHint.Text='语音后另发一条中文消息'
  $uiQQVoiceHint.Foreground=$window.FindResource('Muted')
  $uiBrowseHint.Text='连接后可用'
  $uiEngineHint.Text='连接后可用'
  $uiQr.Visibility='Collapsed'
  $script:stats=@{handled=0;bubbles=0;calls=0;tokens=0}
  Write-State 'loading'
  Set-Display '正在启动' '正在准备通话和记忆…'
}
function Start-Bridge([bool]$fresh) {
  Stop-CompanionWorker $script:activeId
  Initialize-BridgeDisplay
  Start-CompanionWorker (Get-Companion) $fresh $fresh
}
function New-BridgeProcess([string]$exe,[switch]$SpeechOnly){
  $config=New-Object Diagnostics.ProcessStartInfo
  $config.FileName=$exe
  $config.Arguments='bridge.mjs'
  $config.WorkingDirectory=Join-Path $repo 'src'
  $config.UseShellExecute=$false
  $config.RedirectStandardInput=$true
  $config.RedirectStandardOutput=$true
  $config.RedirectStandardError=$true
  $config.StandardOutputEncoding=$utf8
  $config.CreateNoWindow=$true
  $config.EnvironmentVariables.Remove('OPENAI_API_KEY')
  $config.EnvironmentVariables.Remove('DEEPSEEK_API_KEY')
  $config.EnvironmentVariables.Remove('CODEX_API_KEY')
  $config.EnvironmentVariables['ASTRA_QQ_LOCAL']=$localRoot
  $config.EnvironmentVariables['ASTRA_CODEX_ROUTE']=if($script:codexRouteSnapshot){$script:codexRouteSnapshot}else{'local'}
  $config.EnvironmentVariables.Remove('ASTRA_FFMPEG')
  $ffmpeg=Get-Command ffmpeg.exe -CommandType Application -ErrorAction SilentlyContinue | Select-Object -First 1
  if($script:isPortable){$config.EnvironmentVariables['ASTRA_FFMPEG']=Join-Path $localRoot 'bin\ffmpeg.exe'}
  elseif($ffmpeg){$config.EnvironmentVariables['ASTRA_FFMPEG']=$ffmpeg.Source}
  elseif([IO.File]::Exists((Join-Path $localRoot 'bin\ffmpeg.exe'))){$config.EnvironmentVariables['ASTRA_FFMPEG']=Join-Path $localRoot 'bin\ffmpeg.exe'}
  $config.EnvironmentVariables.Remove('NODE_OPTIONS')
  $config.EnvironmentVariables.Remove('NODE_DEBUG')
  if($SpeechOnly){
      $config.Arguments='speech-host.mjs'
      foreach($name in @($config.EnvironmentVariables.Keys)){
          if($name -notmatch '^(localappdata|appdata|userprofile|windir|systemroot|systemdrive|homedrive|homepath|temp|tmp|comspec|processor_architecture|number_of_processors|pathext|path|programdata|programfiles(\(x86\))?|commonprogramfiles(\(x86\))?|public|os|lang|cuda_path|cuda_visible_devices|astra_qq_local|astra_ffmpeg)$'){
              $config.EnvironmentVariables.Remove($name)
          }
      }
  }
  $proc=[Diagnostics.Process]::Start($config)
  $proc.BeginErrorReadLine()
  return $proc
}
function Invoke-Start([bool]$fresh) {
   try{Start-Bridge $fresh}catch{Stop-Bridge; Receive-State @{type='failed'}}
}
$timer=New-Object Windows.Threading.DispatcherTimer
$timer.Interval=[TimeSpan]::FromMilliseconds(180)
$timer.Add_Tick({
    try{
       Complete-SubscriptionProxy
       Update-InviteClock
       Watch-NativeRequest
       if($script:sample -and [datetime]::UtcNow -ge $script:sampleUntil){Stop-VoiceSample}
       if($script:audition -and [datetime]::UtcNow -gt $script:audition.until){
           Stop-VoiceSample
           Show-Feedback '试听超时，已停止。' $true
       }
       if($showRequest.WaitOne(0)){Show-AstraPanel}
       if($script:memoryFlight -and [datetime]::UtcNow -gt $script:memoryFlight.until){
           Receive-MemoryResult @{request=$script:memoryFlight.request;result='timeout'}
       }
       if($script:pendingUpdate -and [datetime]::UtcNow -gt $script:pendingUpdate){Reject-Update 'timeout'}
       if($script:feedbackUntil -ne [datetime]::MinValue -and [datetime]::UtcNow -gt $script:feedbackUntil){Clear-Feedback}
       if($script:importPanel.request -and [datetime]::UtcNow -ge $script:importPanel.until){
           Receive-FileImport @{request=$script:importPanel.request;result='timeout'}
       }
       Read-CompanionWorkers
       Complete-CompanionLookup
       Update-CenterPreview
    }catch{Show-Feedback '面板暂时无法更新，请重试。' $true}
    if($script:retiringViews.Count){Update-AvatarReleases}
    try{Update-DesktopPets}catch{
        Stop-PetListener
        Show-Feedback '桌宠暂时无法更新，已暂停语音唤醒。' $true
    }
})
$uiHomeTab.Add_Checked({if($script:tab -ne 'Home'){Show-View 'Home'}})
$uiQQTab.Add_Checked({if($script:tab -ne 'QQ'){Show-View 'QQ'}})
$uiSettingsTab.Add_Checked({if($script:tab -ne 'Settings'){Show-View 'Settings'}})
$uiMemoryTab.Add_Checked({if($script:tab -ne 'Memory'){Show-View 'Memory'}})
$uiUsageTab.Add_Checked({if($script:tab -ne 'Usage'){Show-View 'Usage'}})
$uiBiliTab.Add_Checked({if($script:tab -ne 'Bili'){Show-View 'Bili'}})
$uiBiliEnable.Add_Click({Send-Preference 'biliEnabled' ([bool]$uiBiliEnable.IsChecked)})
$uiBiliShare.Add_Click({Send-Preference 'biliSharing' ([bool]$uiBiliShare.IsChecked)})
$uiBiliReply.Add_Click({Send-Preference 'biliReplies' ([bool]$uiBiliReply.IsChecked)})
$uiBiliPost.Add_Click({Send-Preference 'biliComments' ([bool]$uiBiliPost.IsChecked)})
$uiBiliSign.Add_Click({Send-BiliAction 'login'})
$uiBiliCancel.Add_Click({Send-BiliAction 'cancel'})
$uiBiliExit.Add_Click({Send-BiliAction 'logout'})
$uiBiliResume.Add_Click({Send-BiliAction 'resume'})
$uiLiveTab.Add_Checked({if($script:tab -notin @('Live','LiveOptions')){Show-View 'Live'}})
$uiLiveTab.Add_Click({if($script:tab -eq 'LiveOptions'){Show-View 'Live'}})
$uiOpenCallSettings.Add_Click({Show-View 'LiveOptions'})
$uiPhoneQuick.Add_Checked({if(!$script:phoneLoading){$uiPhoneToken.Clear();Edit-PhoneSettings}})
$uiPhoneFixed.Add_Checked({
    if($script:phoneLoading){return}
    Edit-PhoneSettings
    if($script:tab -eq 'LiveOptions'){Show-CallSection $uiPhoneCard}
})
$uiPhoneExternal.Add_Checked({if(!$script:phoneLoading){$uiPhoneToken.Clear();Edit-PhoneSettings}})
$uiPhoneExternal.Add_Unchecked({Edit-PhoneSettings})
$uiPhoneHost.Add_TextChanged({Edit-PhoneSettings})
$uiPhonePort.Add_TextChanged({Edit-PhoneSettings})
$uiPhoneToken.Add_PasswordChanged({Edit-PhoneSettings})
$uiPhoneSave.Add_Click({Send-PhoneSettings 'save'})
$uiPhoneTest.Add_Click({
    if($script:phoneAction -eq 'test'){Send-PhoneSettings 'cancel'}else{Send-PhoneSettings 'test'}
})
$uiPhoneClear.Add_Click({
    if([Windows.MessageBox]::Show($window,'清除本机保存的域名、端口和令牌，并切回临时隧道？Cloudflare 中的隧道会保留。','清除固定配置','YesNo','Question','No') -eq 'Yes'){
        Send-PhoneSettings 'clear'
    }
})
$uiOpenAvatarStudio.Add_Click({
    if(!$script:worker -or !$script:connected -or [datetime]::UtcNow -lt $script:avatarRequestUntil){return}
    try{
        $script:avatarRequestUntil=[datetime]::UtcNow.AddSeconds(12)
        $script:worker.StandardInput.WriteLine('{"type":"avatarStudio"}')
        $script:worker.StandardInput.Flush()
    }catch{
        $script:avatarRequestUntil=[datetime]::MinValue
        Show-Feedback '请等这位伙伴上线后再打开形象设置' $true
    }
})
$uiBackToCall.Add_Click({Show-View 'Live'})
$uiRefreshRvc.Add_Click({Request-RvcRefresh})
$uiTopicsEnabled.Add_Click({Send-Preference 'topicsEnabled' ([bool]$uiTopicsEnabled.IsChecked)})
$window.Add_PreviewMouseDown({
    $current=[Windows.Input.Keyboard]::FocusedElement
    if($current -in $script:numberInputs -and !$current.IsMouseOver){[Windows.Input.Keyboard]::ClearFocus()}
})
foreach($box in $script:numberInputs){
    $box.Add_PreviewMouseLeftButtonDown({
        param($sender,$e)
        if(!$sender.IsKeyboardFocused){
            $e.Handled=$true
            [void]$sender.Focus()
        }
    })
    $box.Add_GotKeyboardFocus({param($sender,$e) $sender.SelectAll()})
    $box.Add_LostKeyboardFocus({param($sender,$e) Save-CallNumber $sender})
    $box.Add_PreviewKeyDown({
        param($sender,$e)
        if($e.Key -eq [Windows.Input.Key]::Escape){
            $e.Handled=$true
            $sender.Text=[string](Get-EditorValue $sender.Tag)
            $sender.SelectAll()
        }elseif($e.Key -eq [Windows.Input.Key]::Return){
            $e.Handled=$true
            Save-CallNumber $sender
            $sender.SelectAll()
        }
    })
}
# A closed picker or a numeric text editor must not eat the page's wheel.
# A dropdown that's open keeps standard list and keyboard navigation.
$window.Add_PreviewMouseWheel({
    param($sender,$e)
    if($script:importPanel -or $script:tab -ne 'LiveOptions' -or $script:allCallPickers.IsDropDownOpen -contains $true -or $uiNativePicker.IsDropDownOpen -or $uiNativeTone.IsDropDownOpen){return}
    $e.Handled=$true
    $uiViewport.ScrollToVerticalOffset($uiViewport.VerticalOffset-$e.Delta*0.6)
})
$window.Add_PreviewKeyDown({
    param($sender,$e)
    if($script:importPanel -or $script:tab -ne 'LiveOptions' -or $script:allCallPickers.IsDropDownOpen -contains $true -or $uiNativePicker.IsDropDownOpen -or $uiNativeTone.IsDropDownOpen){return}
    if($e.Key -eq [Windows.Input.Key]::PageDown){$e.Handled=$true;$uiViewport.PageDown()}
    elseif($e.Key -eq [Windows.Input.Key]::PageUp){$e.Handled=$true;$uiViewport.PageUp()}
})
foreach($picker in $script:allCallPickers){
    $picker.Add_SelectionChanged({
        param($sender,$e)
        if($script:updatingPickers -or !$script:hasReport -or !$sender.IsEnabled -or $null -eq $sender.SelectedItem){return}
        if($sender -eq $uiCaptionModel){
            if($script:localAsrCall -or $sender.SelectedItem -eq $script:captionPlaceholder){return}
            Clear-CaptionPlaceholder
        }
        if($sender -in $script:rvcPickers){Stop-VoiceSample}
        Send-Preference $sender.Tag $sender.SelectedItem.Tag
        if($script:queuedPreferences.Contains($sender.Tag)){Set-Available}
    })
}
$uiDesktopVoice.Add_Click({Send-LiveAction 'desktop-voice'})
$uiDesktopVideo.Add_Click({Send-LiveAction 'desktop-video'})
$uiLiveStart.Add_Click({Send-LiveAction 'new'})
$uiLiveEnd.Add_Click({Send-LiveAction 'end'})
$uiCameraOn.Add_Click({Send-Preference 'cameraMode' 'on'})
$uiCameraInvite.Add_Click({Send-Preference 'cameraMode' 'invite'})
$uiCameraOff.Add_Click({Send-Preference 'cameraMode' 'off'})
$uiRecordOff.Add_Click({Send-Preference 'autoRecord' 'off'})
$uiRecordAudio.Add_Click({Send-Preference 'autoRecord' 'audio'})
$uiRecordVideo.Add_Click({Send-Preference 'autoRecord' 'video'})
$uiHelp.Add_Click({if($script:tab -eq 'Help'){Show-View $script:back}else{Show-View 'Help'}})
$uiBack.Add_Click({Show-View $script:back})
$uiGoLinks.Add_Click({Show-View 'Usage';$uiViewport.UpdateLayout();$uiSourceCard.BringIntoView();$uiViewport.ScrollToBottom()})
$uiClose.Add_Click({Hide-AstraPanel})
$uiMinimize.Add_Click({$window.WindowState='Minimized'})
$uiHide.Add_Click({Hide-AstraPanel})
# Let editors cancel an edit and open pickers close before hiding the window.
$window.Add_KeyDown({
    param($sender,$evt)
    if($evt.Key -eq 'Escape'){
        $evt.Handled=$true
        if($script:importPanel){[void](Close-FileImport);return}
        if($script:tab -eq 'Help'){Show-View $script:back}else{Hide-AstraPanel}
    }
})
$uiProactive.Add_Click({Send-Preference 'proactive' ([bool]$uiProactive.IsChecked)})
$uiBrowse.Add_Click({Send-Preference 'browsePreference' ([bool]$uiBrowse.IsChecked)})
$uiMulti.Add_Click({Send-Preference 'multiReply' ([bool]$uiMulti.IsChecked)})
# The WPF accessibility toggle changes IsChecked without raising Click.
# Handle both input paths once, excluding refreshes and failed-write rollback.
function Set-PreferenceSwitch($sender){
    if($script:syncPreferenceSwitches -or !$script:hasReport -or !$sender.IsEnabled){return}
    $name=switch($sender.Name){
        'QQVoice' {'qqVoice'}
        'QQVoiceResident' {'qqVoiceResident'}
        'QQVoiceCaption' {'qqVoiceCaption'}
        'TopicIdeas' {'topicIdeas'}
        'CallTiming' {'callTiming'}
        'ModelStreaming' {'modelStreaming'}
        'AudioStreaming' {'audioStreaming'}
        default {return}
    }
    Send-Preference $name ([bool]$sender.IsChecked)
}
foreach($field in @($uiQQVoice,$uiQQVoiceResident,$uiQQVoiceCaption,$uiTopicIdeas,$uiCallTiming,$uiModelStreaming,$uiAudioStreaming)){
    $field.Add_Checked({param($sender,$e) Set-PreferenceSwitch $sender})
    $field.Add_Unchecked({param($sender,$e) Set-PreferenceSwitch $sender})
}
$uiWebAuto.Add_Click({Send-Preference 'webMode' 'auto'})
$uiWebManual.Add_Click({Send-Preference 'webMode' 'manual'})
$uiWebOff.Add_Click({Send-Preference 'webMode' 'off'})
$uiEngineExa.Add_Click({Send-Preference 'searchEngine' 'Exa'})
$uiEngineOpen.Add_Click({Send-Preference 'searchEngine' 'OpenAI'})
$uiStartup.Add_Click({Change-AutoStart})
$uiManual.Add_Click({Open-AstraDocument '使用说明.md'})
function Confirm-Interrupt {
    if($script:nativeRequest){Show-Feedback '正在保存声线设置，请稍候。' $true;return $false}
    if($script:callPhase -in @('opening','ready','connecting','active')){
        return [Windows.MessageBox]::Show($window,'继续会结束当前通话或使邀请失效。要继续吗？','DragonBot','YesNo','Question','No') -eq 'Yes'
    }
    if($script:state -notin $script:working){return $true}
    return [Windows.MessageBox]::Show($window,'当前伙伴正在处理消息，继续会打断这次回复。要继续吗？','DragonBot','YesNo','Question','No') -eq 'Yes'
}
function Request-Rebind {
    if($script:pendingDesktop -or $script:phoneAction -or (Test-CompanionBusy $script:slots[$script:activeId])){
        Show-Feedback '请先结束通话或等待当前任务完成，再扫码绑定。' $true
        return
    }
    if((Test-Path -LiteralPath $script:vault) -and [Windows.MessageBox]::Show($window,'重新扫码会暂时断开 QQ。换机器人或私聊账号会使用独立记忆，取消扫码会恢复原绑定。要继续吗？','重新扫码','YesNo','Question','No') -ne 'Yes'){return}
    Show-View 'QQ'
    if($script:tab -eq 'QQ'){Invoke-Start $true}
}
function Switch-QQConnection {
    if(!$script:worker -or !$script:connected -or !$script:hasReport){return}
    if($script:stats.qqState -eq 'unbound'){Request-Rebind;return}
    $enable=$script:stats.qqState -in @('paused','disconnected','badLogin','blocked')
    try{
        $account=Read-Login $script:vault
        if(!$account.userOpenid -or $account.appId -cne $script:slots[$script:activeId].appId){throw 'identity'}
        $account|Add-Member -NotePropertyName paused -NotePropertyValue (!$enable) -Force
        Save-Login $account $script:vault
        $script:worker.StandardInput.WriteLine((ConvertTo-BridgeLine @{type='qqConnection';enabled=$enable}))
        $script:worker.StandardInput.Flush()
    }catch{Show-Feedback '未能切换 QQ 连接，请核对账号后重试。' $true}
}
$uiQQConnection.Add_Click({Switch-QQConnection})
$uiLocalQQ.Add_Click({Show-View 'QQ'})
$uiBiliOpenQQ.Add_Click({Show-View 'QQ'})
$uiLocalSearch.Add_Click({
    Show-View 'Settings'
    if($script:tab -eq 'Settings'){
        $uiViewport.UpdateLayout()
        $uiViewport.ScrollToVerticalOffset($uiSearchCard.TranslatePoint([Windows.Point]::new(0,0),$uiViewPadding).Y)
    }
})
$uiLocalCalls.Add_Click({
    if($script:stats.callAvailable){Show-View 'Live'}
    else{Show-View 'Companions';Set-CompanionSection $true}
})
$uiCancelBinding.Add_Click({
    if($script:slots[$script:activeId].scanning){Show-View 'QQ';Invoke-Start $false}
})
$uiQuit.Add_Click({if((Confirm-Interrupt) -and (Confirm-MemoryDiscard) -and (Confirm-CompanionDiscard) -and (Confirm-OtherWork)){Exit-AstraPanel}})
$uiReconnect.Add_Click({
    if(!(Confirm-Interrupt)){return}
    $target=if($script:tab -eq 'QQ'){'QQ'}else{'Home'}
    Show-View $target
    if($script:tab -eq $target){Invoke-Start $false}
})
$uiRebind.Add_Click({Request-Rebind})
$uiRepair.Add_Click({Request-Rebind})
. ([ScriptBlock]::Create([IO.File]::ReadAllText((Join-Path $root 'companions.ps1'))))
. ([ScriptBlock]::Create([IO.File]::ReadAllText((Join-Path $root 'companion-editor.ps1'))))
. ([ScriptBlock]::Create([IO.File]::ReadAllText((Join-Path $root 'subscription-proxy.ps1'))))
. ([ScriptBlock]::Create([IO.File]::ReadAllText((Join-Path $root 'imports.ps1'))))
. ([ScriptBlock]::Create([IO.File]::ReadAllText((Join-Path $root 'call-center.ps1'))))
. ([ScriptBlock]::Create([IO.File]::ReadAllText((Join-Path $root 'native-voice.ps1'))))
. ([ScriptBlock]::Create([IO.File]::ReadAllText((Join-Path $root 'pet-wake.ps1'))))
. ([ScriptBlock]::Create([IO.File]::ReadAllText((Join-Path $root 'desktop-pet.ps1'))))
. ([ScriptBlock]::Create([IO.File]::ReadAllText((Join-Path $root 'codex-route.ps1'))))
Read-CompanionBook
Select-InitialCompanion $initialCompanionId
Initialize-DesktopPets
Fit-WorkArea
Show-View 'Home'
Set-Available

# ShowDialog ends when a WPF window hides. A separate dispatcher frame
# keeps tray events, the QQ pipe and the reconnect timer alive until explicit exit.
try {
  $tray.Visible=$true
  if($ShowCalls){
      Show-View 'Live'
      $window.ShowActivated=$false
      $window.Show()
      $window.ShowActivated=$true
  }
  elseif(!$Background){Show-AstraPanel}
  Invoke-Start $false
  foreach($peer in $script:book){
      if($peer.id -cne $script:activeId){Start-CompanionWorker $peer}
  }
  $timer.Start()
  [Windows.Threading.Dispatcher]::PushFrame($frame)
} finally {
  $script:quitting=$true
  $timer.Stop()
  Stop-SubscriptionProxy
  Stop-DesktopPets
  $tray.Visible=$false
  Stop-Bridge
  foreach($id in @($script:slots.Keys)){Stop-CompanionWorker $id}
  Stop-SpeechHost
  Stop-CompanionLookup
  Stop-CenterPreview
  Wait-AvatarReleases
  $window.Close()
  Write-State 'stopped'
  $tray.Dispose()
  $menu.Dispose()
  $icon.Dispose()
  $showRequest.Dispose()
  $mutex.ReleaseMutex()
  $mutex.Dispose()
}
