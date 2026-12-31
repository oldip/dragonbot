# Start two private pipes, never the real panel, tray or a QQ network client.
$ErrorActionPreference='Stop'
Add-Type -AssemblyName PresentationFramework
Add-Type -AssemblyName System.Security
$repo=(Get-Location).Path
$localRoot=Join-Path $env:LOCALAPPDATA 'local'
$dir=Join-Path $env:LOCALAPPDATA 'AstraQQ'
if((Split-Path $env:LOCALAPPDATA -Leaf) -notlike 'qq-workers-*'){throw 'test directory required'}
[void][IO.Directory]::CreateDirectory($dir)
$utf8=[Text.UTF8Encoding]::new($false)
$tokens=$null
$errors=$null
$ast=[System.Management.Automation.Language.Parser]::ParseFile((Join-Path $repo 'desktop\panel.ps1'),[ref]$tokens,[ref]$errors)
if($errors){throw 'parse'}
foreach($name in 'Read-Login','Save-Login','Get-MemoryKey','New-BridgeProcess'){
    $part=$ast.Find({param($node) $node -is [System.Management.Automation.Language.FunctionDefinitionAst] -and $node.Name -eq $name},$false)
    $source=$part.Extent.Text
    if($name -eq 'New-BridgeProcess'){
        $source=$source.Replace('$config.Arguments=''bridge.mjs''','$config.Arguments=''../tests/support/offline-bridge.mjs''')
        if(!$source.Contains('$config.Arguments=''../tests/support/offline-bridge.mjs''')){throw 'no test transport'}
    }
    . ([ScriptBlock]::Create($source))
}
$uiBindBot=[Windows.Controls.ComboBox]::new()
$uiBindConfirm=[Windows.Controls.Button]::new()
function Find-Runtime {return $env:TEST_NODE}
function Receive-State($item){$script:state=$item.type}
function Receive-FileImport($item){$script:importAnswer=$item}
function Set-CallChoices($menu){}
function Set-NativeMenu($menu){$script:selectedNative=$menu}
function Receive-NativeResult($item){$script:nativeResponse=$item}
function Receive-NativeProgress($item){throw 'no Live session expected'}
function Send-FixtureRequest($item){
    $script:worker.StandardInput.WriteLine((ConvertTo-BridgeLine $item))
    $script:worker.StandardInput.Flush()
}
function Send-FixtureGroup($tag,$content){
    $line=ConvertTo-BridgeLine @{type='fixtureGroup';tag=$tag;content=$content;timestamp=[datetime]::UtcNow.ToString('o')}
    foreach($slot in $script:slots.Values){
        $slot.worker.StandardInput.WriteLine($line)
        $slot.worker.StandardInput.Flush()
    }
    if($tag -in 'chat','again','astra','whale'){
        Wait-TestState {
            ($tag -eq 'whale' -or [IO.File]::Exists((Join-Path $env:LOCALAPPDATA "$tag-first.group"))) -and
            ($tag -eq 'astra' -or [IO.File]::Exists((Join-Path $env:LOCALAPPDATA "$tag-second.group")))
        } "group $tag"
    }
}
function Test-SightPreferences($report,$active,$idle,$camera,$screen){
    return $report.sightActive -eq $active -and $report.sightIdle -eq $idle -and
        $report.sightCameraEdge -eq $camera -and $report.sightScreenEdge -eq $screen
}
function Write-State($phase){}
$script:working=@('thinking')
$script:needsConnection=@('chooseBot','failed','loading','disconnected')
. ([ScriptBlock]::Create([IO.File]::ReadAllText((Join-Path $repo 'desktop\companions.ps1'))))
function Wait-TestState($done,$label){
    # Preserve the last checkpoint even if the outer process timeout terminates PowerShell.
    if(!$label){$label=($done.ToString().Trim() -split '\r?\n')[0]}
    [Console]::Out.WriteLine("Wait-TestState line $($MyInvocation.ScriptLineNumber) - $label")
    $until=[datetime]::UtcNow.AddSeconds(15)
    do{
        Read-CompanionWorkers
        if((& $done)){return}
        if([datetime]::UtcNow -gt $until){throw "timeout $($script:slots.astra.phase) $($script:slots[$id].phase)"}
        Start-Sleep -Milliseconds 20
    }while($true)
}
try{
    Read-CompanionBook
    $primary=$script:book[0]
    $primary.useEnv=$false
    $primary.openaiKey='primary'
    $id=[Guid]::NewGuid().ToString('N')
    $second=New-CompanionRecord $id '小满'
    $second.preset='whale'
    $second.protocol='chat'
    $second.endpoint='http://localhost:11434/v1'
    $second.useEnv=$false
    $second.model='fixture:latest'
    $second.customKey='alternate'
    # The primary entry was written by an older version.
    $primary.PSObject.Properties.Remove('chatSource')
    $primary.PSObject.Properties.Remove('callSource')
    $primary.PSObject.Properties.Remove('subscriptionChatModel')
    $primary.PSObject.Properties.Remove('subscriptionCallModel')
    foreach($key in 'subscriptionWindow','subscriptionChatEffort','subscriptionCallEffort','apiChatEffort','apiCallEffort'){
        $primary.PSObject.Properties.Remove($key)
    }
    Save-CompanionBook @($primary,$second)
    Read-CompanionBook
    $primary=Get-Companion 'astra'
    if($primary.chatSource -cne 'api' -or $primary.callSource -cne 'api'){throw 'legacy provider migration'}
    if($primary.subscriptionChatModel -cne '' -or $primary.subscriptionCallModel -cne ''){throw 'legacy subscription models'}
    if($primary.subscriptionWindow -ne 0 -or $primary.apiChatEffort -cne '' -or $primary.apiCallEffort -cne '' -or
        $primary.subscriptionChatEffort -cne 'low' -or $primary.subscriptionCallEffort -cne 'low'){throw 'legacy reasoning defaults'}
    $second=Get-Companion $id
    if($script:book.Count -ne 2 -or $second.customKey -ne 'alternate'){throw 'vault'}
    if($second.chatSource -ne 'custom' -or $second.customProtocol -ne 'chat' -or
       $second.customModel -ne 'fixture:latest' -or $second.callSource -ne 'api' -or
       (Get-AuxSource $second) -ne 'custom' -or $second.localAsr){throw 'compatible endpoint migration'}
    Save-Login @{appId='first';appSecret='mock';userOpenid='owner'} (Get-CompanionLoginPath 'astra')
    Start-CompanionWorker $primary
    # A profile without a login must not open the QQ SDK or start a scan.
    Start-CompanionWorker $second
    Wait-TestState {$script:slots[$id].phase -eq 'local'}
    $firstLocal=$script:slots[$id]
    if($firstLocal.report.qqState -ne 'unbound' -or $firstLocal.scanning -or
        (Test-Path -LiteralPath (Get-CompanionLoginPath $id)) -or
        (Test-Path -LiteralPath (Join-Path $env:LOCALAPPDATA ($firstLocal.worker.Id.ToString()+'.sdk')))){throw 'implicit QQ login'}
    $firstLocal.worker.StandardInput.WriteLine((ConvertTo-BridgeLine @{type='preference';name='callMinutes';value=31}))
    $firstLocal.worker.StandardInput.Flush()
    Wait-TestState {$script:slots[$id].report.callMinutes -eq 31}
    Stop-CompanionWorker $id
    Start-CompanionWorker $second $false $true
    Wait-TestState {$script:slots[$id].phase -eq 'chooseBot'}
    if(!(Test-ReservedBinding $id 'first') -or (Test-ReservedBinding $id 'second')){throw 'reservations'}
    $script:activeId=$id
    $script:worker=$script:slots[$id].worker
    $script:state='chooseBot'
    $uiBindBot.Items.Add([Windows.Controls.ComboBoxItem]@{Tag='second'})|Out-Null
    $uiBindBot.SelectedIndex=0
    $uiBindConfirm.RaiseEvent([Windows.RoutedEventArgs]::new([Windows.Controls.Button]::ClickEvent))
    Wait-TestState {$script:slots[$id].phase -eq 'answered' -and $script:slots.astra.phase -eq 'answered'}
    if((Read-Login (Get-CompanionLoginPath $id)).appId -ne 'second'){throw 'wrong account'}
    if($script:slots[$id].report.callMinutes -ne 31){throw 'first binding lost local preferences'}
    $firstWorker=$script:slots.astra.worker
    if($firstWorker.Id -eq $script:worker.Id){throw 'shared process'}
    if((Get-MemoryKey (Get-CompanionHome $id)) -eq (Get-MemoryKey $dir)){throw 'shared vault key'}
    Start-GroupPair $false
    if(!$script:groupCode){throw 'no group code'}
    $pairCode=$script:groupCode
    Send-FixtureGroup 'pair' $pairCode
    Wait-TestState {!$script:groupCode -and $script:groupRooms.Count -eq 1}
    Send-FixtureGroup 'chat' '来聊布丁吧'
    if($script:slots.astra.report.turns -ne 1 -or $script:slots[$id].report.turns -ne 1){throw 'group entered private history'}
    $pairFile=Join-Path $dir 'group-pairs.dpapi'
    $saved=Read-Login $pairFile
    if($saved.version -ne 1 -or $saved.rooms.Count -ne 1){throw 'paired group not saved'}
    if($saved.rooms[0].groupName -cne '測試群名'){throw 'group name not saved'}
    if($utf8.GetString([IO.File]::ReadAllBytes($pairFile)) -match 'room-first|room-second|owner|測試群名'){throw 'unsealed group'}
    if(($saved|ConvertTo-Json -Depth 8) -match "$pairCode|布丁|焦糖|guest-|chat-|不存[進进]去"){throw 'unexpected group data saved'}
    Stop-CompanionWorker $id
    if($firstWorker.HasExited){throw 'stopped other worker'}
    Start-CompanionWorker $second
    Wait-TestState {$script:slots[$id].phase -eq 'answered' -and $script:groupRooms.Count -eq 1 -and
        $script:groupState.astra -eq '已恢复' -and $script:groupState[$id] -eq '已恢复'}
    $room=$saved.rooms[0].room
    foreach($mode in 'astra','whale','both'){
        Set-GroupMode $room $mode
        $pair=(Read-Login $pairFile).rooms[0]
        if($pair.mode -cne $mode -or $pair.peers.Count -ne 2 -or
            ($pair.peers.target -join ',') -cne ($saved.rooms[0].peers.target -join ',')){throw 'lost group peers or mode'}
        foreach($field in 'room','groupName','remark','proactive','quietMinutes','dailyLimit','repeat','attempts','day','waiting','whaleNext'){
            if($pair.$field -cne $saved.rooms[0].$field){throw "group mode changed $field"}
        }
        if($mode -eq 'astra'){Send-FixtureGroup $mode '布丁要冷藏吗'}
        if($mode -eq 'whale'){Send-FixtureGroup $mode '布丁配什么酱'}
    }
    Send-FixtureGroup 'stop' '停止群聊'
    Send-FixtureGroup 'stop-period' '停止群聊。'
    Send-FixtureGroup 'stop-slash' '/stop'
    Send-FixtureGroup 'again' '今晚看星星吧'
    if(!$script:groupRooms.ContainsKey($room) -or (Read-Login $pairFile).rooms[0].room -cne $room){throw 'group member removed pairing'}
    Remove-GroupPair $room
    Wait-TestState {!$script:groupRooms.Count}
    if((Read-Login $pairFile).rooms.Count){throw 'stopped group retained'}
    if($script:slots[$id].report.turns -ne 2 -or $script:slots.astra.report.turns -ne 1){throw 'mixed context'}
    if($script:slots[$id].report.webMode -ne 'off'){throw 'implicit search'}
    if($script:slots[$id].report.callAvailable -or !$script:slots.astra.report.callAvailable){throw 'shared key'}
    # No OpenAI key on the second profile. Local settings persist, the
    # primary's key is never borrowed and a quote cannot start a session.
    $script:worker=$script:slots[$id].worker
    if($script:selectedNative.choices.Count -ne 48){throw 'catalog not loaded'}
    $settings=@{gain=-2;eagerness='low';tone='calm';pace=1;pitch=0;style='本地风格'}
    Send-FixtureRequest @{type='nativeVoice';action='save';request=901;tuning=$settings}
    Wait-TestState {$script:nativeResponse.request -eq 901}
    if($script:nativeResponse.result -ne 'ok' -or $script:slots[$id].nativeMenu.tuning.style -ne '本地风格' -or
        $script:slots.astra.nativeMenu.tuning.style){throw 'tuning scope'}
    Send-FixtureRequest @{type='nativeVoice';action='preview';request=902;mode='native';tuning=$settings;choice=$script:slots[$id].report.voiceChoice;text='试音';confirmed=$false}
    Wait-TestState {$script:nativeResponse.request -eq 902}
    if($script:nativeResponse.result -ne 'noKey'){throw 'voice crossed profiles'}
    # Import through the secondary worker, then ensure the primary sees the
    # same library but never inherits another companion's voice selection.
    $script:worker=$script:slots[$id].worker
    $file=Join-Path $env:LOCALAPPDATA 'demo.wav'
    Send-FixtureRequest @{type='import';kind='voice';action='preview';request=1;file=$file}
    Wait-TestState {$script:importAnswer.request -eq 1}
    if($script:importAnswer.result -ne 'preview'){throw 'no WAV preview'}
    Send-FixtureRequest @{type='import';kind='voice';action='apply';request=2;file=$file;revision=$script:importAnswer.revision;name='微光';language='both'}
    Wait-TestState {$script:importAnswer.request -eq 2 -and $script:slots.astra.menu.voices.Count -eq 1}
    $voiceId=$script:importAnswer.id
    if(!$voiceId -or $script:slots.astra.menu.voices[0].id -ne $voiceId){throw 'voice menu not shared'}
    Send-FixtureRequest @{type='preference';name='qqTtsZh';value=$voiceId}
    Wait-TestState {$script:slots[$id].report.qqTtsZh -eq $voiceId}
    if($script:slots.astra.report.qqTtsZh -ne '@call' -or (Get-VoiceUsageNotice $voiceId) -notmatch '小满'){throw 'shared choice'}
    Send-FixtureRequest @{type='import';kind='voiceEdit';action='apply';request=3;voiceId=$voiceId;revision=$script:slots[$id].menu.voiceRevision;operation='rename';name='薄荷'}
    Wait-TestState {$script:importAnswer.request -eq 3 -and $script:slots.astra.menu.voices[0].name -eq '薄荷'}
    $nextFile=Join-Path $env:LOCALAPPDATA 'next.wav'
    $wave=[IO.File]::ReadAllBytes($file)
    $wave[44]=12
    [IO.File]::WriteAllBytes($nextFile,$wave)
    Send-FixtureRequest @{type='import';kind='voice';action='preview';request=4;file=$nextFile}
    Wait-TestState {$script:importAnswer.request -eq 4}
    Send-FixtureRequest @{type='import';kind='voice';action='apply';request=5;file=$nextFile;revision=$script:importAnswer.revision;name='新月';language='zh'}
    Wait-TestState {$script:importAnswer.request -eq 5 -and $script:slots.astra.menu.voices.Count -eq 2}
    $replacement=$script:importAnswer.id
    Send-FixtureRequest @{type='preference';name='ttsJa';value=$voiceId}
    Wait-TestState {$script:slots[$id].report.ttsJa -eq $voiceId}
    $firstWorker.StandardInput.WriteLine((ConvertTo-BridgeLine @{type='preference';name='ttsZh';value=$voiceId}))
    $firstWorker.StandardInput.Flush()
    Wait-TestState {$script:slots.astra.report.ttsZh -eq $voiceId}
    $notice=Get-VoiceUsageNotice $voiceId $true
    if($notice -notmatch '小满' -or $notice -notmatch 'Astra' -or $notice -notmatch '新月' -or $notice -notmatch '日语暂无'){throw 'missing warning'}
    # Keep Japanese on the same ID while removing it only from Chinese menus.
    $notice=Get-VoiceUsageNotice $voiceId $true 'ja'
    if($notice -match '日语' -or $notice -notmatch 'QQ 中文' -or $notice -notmatch '中文改用「新月」'){throw 'incorrect language warning'}
    Send-FixtureRequest @{type='import';kind='voiceEdit';action='apply';request=51;voiceId=$voiceId;revision=$script:slots[$id].menu.voiceRevision;operation='update';name='薄荷';language='ja'}
    Wait-TestState {$script:importAnswer.request -eq 51 -and $script:slots.astra.report.ttsZh -eq $replacement}
    if($script:slots[$id].report.ttsJa -ne $voiceId -or $script:slots[$id].report.qqTtsZh -ne $replacement -or
       $script:slots.astra.report.qqTtsZh -ne '@call'){throw 'wrong language replacement'}
    Send-FixtureRequest @{type='import';kind='voiceEdit';action='apply';request=52;voiceId=$voiceId;revision=$script:slots[$id].menu.voiceRevision;operation='update';name='薄荷';language='both'}
    Wait-TestState {$script:importAnswer.request -eq 52 -and !$script:slots.astra.menu.voices[0].language}
    if($script:slots[$id].report.qqTtsZh -ne $replacement -or $script:slots.astra.report.ttsZh -ne $replacement){throw 'voice expansion replaced existing choices'}
    Send-FixtureRequest @{type='preference';name='qqTtsZh';value=$voiceId}
    $firstWorker.StandardInput.WriteLine((ConvertTo-BridgeLine @{type='preference';name='ttsZh';value=$voiceId}))
    $firstWorker.StandardInput.Flush()
    Wait-TestState {$script:slots[$id].report.qqTtsZh -eq $voiceId -and $script:slots.astra.report.ttsZh -eq $voiceId}
    Send-FixtureRequest @{type='import';kind='voiceEdit';action='apply';request=6;voiceId=$voiceId;revision=$script:slots[$id].menu.voiceRevision;operation='remove'}
    Wait-TestState {$script:importAnswer.request -eq 6 -and $script:slots.astra.report.ttsZh -eq $replacement}
    if($script:importAnswer.result -ne 'ok' -or $script:slots[$id].report.qqTtsZh -ne $replacement -or
       $script:slots[$id].report.ttsJa -ne '' -or $script:slots.astra.report.qqTtsZh -ne '@call'){throw 'wrong voice replacement'}
    Stop-CompanionWorker $id
    if((Get-VoiceUsageNotice $replacement) -notmatch '小满'){throw 'paused voice missing from notice'}
    $script:activeId='astra'
    $script:worker=$firstWorker
    Send-FixtureRequest @{type='import';kind='voiceEdit';action='apply';request=7;voiceId=$replacement;revision=$script:slots.astra.menu.voiceRevision;operation='remove'}
    Wait-TestState {$script:importAnswer.request -eq 7}
    $usageFile=Join-Path (Get-CompanionHome $id) 'voice-usage.dpapi'
    $queued=(Read-Login $usageFile).changes.qqTtsZh
    if($script:importAnswer.result -ne 'ok' -or $queued.from -ne $replacement -or $queued.to -ne ''){throw 'paused replacement was not queued'}
    $script:activeId=$id
    Start-CompanionWorker $second
    Wait-TestState {$script:slots[$id].phase -eq 'answered'}
    if($script:slots[$id].report.qqTtsZh -ne '' -or (Read-Login $usageFile).changes){throw 'paused replacement not applied on resume'}
    if($script:slots[$id].nativeMenu.tuning.gain -ne -2){throw 'lost voice preferences'}
    Stop-CompanionWorker $id
    Start-CompanionWorker $second $true $true
    Wait-TestState {$script:slots[$id].phase -eq 'chooseBot'}
    $script:worker.StandardInput.WriteLine((ConvertTo-BridgeLine @{type='selectBot';appId='first'}))
    $script:worker.StandardInput.Flush()
    Wait-TestState {$script:slots[$id].phase -eq 'duplicateBot'}
    if((Read-Login (Get-CompanionLoginPath $id)).appId -ne 'second'){throw 'login replaced'}
    Stop-CompanionWorker $id
    Stop-CompanionWorker 'astra'
    Save-Login @{appId='first';appSecret='mock';userOpenid='owner';paused=$true} (Get-CompanionLoginPath 'astra')
    Start-CompanionWorker $primary
    Wait-TestState {$script:slots.astra.report.qqState -eq 'paused'}
    $paused=$script:slots.astra
    $script:activeId='astra'
    $script:worker=$paused.worker
    Send-FixtureRequest @{type='nativeVoice';action='preview';request=903;mode='native';tuning=$paused.nativeMenu.tuning;choice=$paused.report.voiceChoice;text='只查缓存';confirmed=$false}
    Wait-TestState {$script:nativeResponse.request -eq 903}
    if($script:nativeResponse.result -ne 'confirm' -or $script:nativeResponse.sound){throw 'unexpected automatic generation'}
    if($paused.report.turns -ne 1 -or !$paused.report.callAvailable -or
        (Test-Path -LiteralPath (Join-Path $env:LOCALAPPDATA ($paused.worker.Id.ToString()+'.sdk')))){throw 'paused profile not local'}
    $paused.worker.StandardInput.WriteLine((ConvertTo-BridgeLine @{type='qqConnection';enabled=$true}))
    $paused.worker.StandardInput.Flush()
    Wait-TestState {$script:slots.astra.phase -eq 'answered'}
    if($paused.report.turns -ne 2 -or $paused.report.qqState -ne 'online'){throw 'resume identity'}
    $paused.worker.StandardInput.WriteLine((ConvertTo-BridgeLine @{type='qqConnection';enabled=$false}))
    $paused.worker.StandardInput.Flush()
    Wait-TestState {$script:slots.astra.report.qqState -eq 'paused'}
    if(!$paused.report.callAvailable -or $paused.report.turns -ne 2){throw 'lost state on pause'}
    Stop-CompanionWorker 'astra'
    Save-Login @{appId='blocked';appSecret='mock';userOpenid='owner'} (Get-CompanionLoginPath 'astra')
    Start-CompanionWorker $primary
    Wait-TestState {$script:slots.astra.report.qqState -eq 'blocked'}
    if($script:slots.astra.phase -ne 'local' -or !$script:slots.astra.report.callAvailable -or
       $script:slots.astra.report.turns -ne 0){throw 'gateway failure blocked calls or exposed a previous account'}
    $third=New-CompanionRecord ([Guid]::NewGuid().ToString('N')) '小雨'
    $third.useEnv=$false
    $third.callSource='subscription'
    Start-CompanionWorker $third
    Wait-TestState {$script:slots[$third.id].phase -eq 'local'}
    $phone=$script:slots[$third.id].report
    if(!$phone.callAvailable -or $phone.chatSource -ne 'api' -or $phone.callSource -ne 'subscription'){
        throw 'phone-only subscription should work without a chat API key'
    }
    $ranges=$script:slots[$third.id].menu.ranges
    if(!(Test-SightPreferences $phone 2.5 6 720 1728) -or $ranges.sightActive.decimals -ne 1){throw 'subscription sight menu'}
    foreach($edge in $ranges.sightCameraEdge,$ranges.sightScreenEdge){
        if($edge.min -ne 320 -or $edge.max -ne 1728 -or $edge.decimals){throw 'sight pixel ranges'}
    }
    $script:worker=$script:slots[$third.id].worker
    if($phone.asrModel -ne 'sensevoice' -or $script:slots[$third.id].menu.engines.qwenAsr -ne $false){throw 'default ASR menu'}
    if($phone.asrPauseMs -ne 600 -or $phone.senseLanguage -ne 'zh' -or
        $script:slots[$third.id].menu.ranges.asrPauseMs.unit -ne '毫秒'){throw 'ASR defaults'}
    if($phone.callTiming -ne $false){throw 'timing should be opt-in'}
    if($phone.modelStreaming -ne $false -or $phone.audioStreaming -ne $true){throw 'streaming defaults'}
    Send-FixtureRequest @{type='preference';name='callTiming';value=$true}
    Send-FixtureRequest @{type='preference';name='modelStreaming';value=$true}
    Send-FixtureRequest @{type='preference';name='audioStreaming';value=$false}
    Send-FixtureRequest @{type='preference';name='asrPauseMs';value=420}
    Send-FixtureRequest @{type='preference';name='senseLanguage';value='auto'}
    Send-FixtureRequest @{type='preference';name='asrModel';value='qwen3-asr-0.6b-int8'}
    Send-FixtureRequest @{type='preference';name='sightActive';value=1.2}
    Send-FixtureRequest @{type='preference';name='sightIdle';value=25.7}
    Send-FixtureRequest @{type='preference';name='sightCameraEdge';value=1080}
    Send-FixtureRequest @{type='preference';name='sightScreenEdge';value=1440}
    Wait-TestState {Test-SightPreferences $script:slots[$third.id].report 1.2 25.7 1080 1440}
    if(!(Test-SightPreferences $script:slots.astra.report 2.5 6 720 1728)){throw 'shared sight preferences'}
    if($script:slots[$third.id].report.asrModel -ne 'qwen3-asr-0.6b-int8' -or $script:slots.astra.report.asrModel -ne 'sensevoice'){throw 'ASR not isolated'}
    if($script:slots.astra.report.asrPauseMs -ne 600 -or $script:slots.astra.report.senseLanguage -ne 'zh'){throw 'shared ASR options'}
    if(!$script:slots[$third.id].report.callTiming -or $script:slots.astra.report.callTiming -ne $false){throw 'shared timing preference'}
    if(!$script:slots[$third.id].report.modelStreaming -or $script:slots[$third.id].report.audioStreaming -ne $false -or
       $script:slots.astra.report.modelStreaming -ne $false -or !$script:slots.astra.report.audioStreaming){throw 'shared streaming preferences'}
    Stop-CompanionWorker $third.id
    $third.chatSource='subscription'
    $third.subscriptionChatModel='fixture-chat'
    $third.subscriptionCallModel='fixture-vision'
    $third.subscriptionChatEffort='high'
    $third.subscriptionCallEffort='medium'
    Save-CompanionBook @($primary,$second,$third)
    Read-CompanionBook
    $sub=Get-Companion $third.id
    if($sub.subscriptionChatModel -cne 'fixture-chat' -or $sub.subscriptionCallModel -cne 'fixture-vision'){throw 'saved subscription models'}
    Start-CompanionWorker $sub
    Wait-TestState {$script:slots[$sub.id].phase -eq 'local'}
    $isolated=$script:slots[$sub.id]
    if(!(Test-SightPreferences $isolated.report 1.2 25.7 1080 1440)){throw 'lost sight preferences on restart'}
    if($isolated.report.asrModel -ne 'qwen3-asr-0.6b-int8'){throw 'lost ASR preference on restart'}
    if($isolated.report.asrPauseMs -ne 420 -or $isolated.report.senseLanguage -ne 'auto'){throw 'lost ASR options on restart'}
    if(!$isolated.report.callTiming){throw 'lost timing preference on restart'}
    if(!$isolated.report.modelStreaming -or $isolated.report.audioStreaming -ne $false){throw 'lost streaming preferences on restart'}
    if($isolated.report.contextWindow -ne 272000 -or $isolated.report.contextTrigger -ne 223040){throw 'automatic subscription window'}
    if(!$isolated.report.callAvailable -or $isolated.report.webMode -ne 'off' -or
       $isolated.report.qqState -ne 'unbound' -or $isolated.report.chatModel -ne 'ChatGPT 订阅 · fixture-chat' -or
       $isolated.report.captionModel -cne 'subscription:gpt-6-luna' -or
       $isolated.menu.captionModels.id -notcontains 'subscription:gpt-6-luna' -or
       $isolated.menu.captionModels.id -notcontains 'subscription:fixture-chat' -or
       $isolated.menu.captionModels.id -notcontains 'subscription:fixture-vision' -or
       @($isolated.menu.captionModels|Where-Object {$_.id -notlike 'subscription:*'}).Count){throw 'keyless phone-only mode'}
    $script:worker=$isolated.worker
    Send-FixtureRequest @{type='preference';name='captionModel';value='subscription:fixture-chat'}
    Wait-TestState {$script:slots[$sub.id].report.captionModel -ceq 'subscription:fixture-chat'}
    if($sub.subscriptionCallModel -ne 'fixture-vision'){throw 'caption selection changed call assistance'}
    . ([ScriptBlock]::Create([IO.File]::ReadAllText((Join-Path $repo 'tests/support/codex-panel.ps1'))))
    Stop-CompanionWorker $sub.id
    $sub.subscriptionWindow=360000
    Save-CompanionBook @($primary,$second,$sub)
    Read-CompanionBook
    $sub=Get-Companion $third.id
    if($sub.subscriptionWindow -ne 360000 -or $sub.subscriptionCallEffort -cne 'medium'){throw 'subscription budget or effort not restored'}
    Save-Login @{appId='subscriber';appSecret='mock';userOpenid='owner'} (Get-CompanionLoginPath $sub.id)
    foreach($count in 1,2){
        Start-CompanionWorker $sub
        Wait-TestState {$script:slots[$sub.id].phase -eq 'answered'}
        if($script:slots[$sub.id].report.contextWindow -ne 360000){throw 'manual subscription window'}
        if($count -eq 1){
            if(!(Test-SightPreferences $script:slots[$sub.id].report 1.2 25.7 1080 1440)){throw 'lost sight preferences on QQ binding'}
            $script:worker=$script:slots[$sub.id].worker
            Send-FixtureRequest @{type='preference';name='sightCameraEdge';value=1728}
            Send-FixtureRequest @{type='preference';name='sightScreenEdge';value=320}
            Wait-TestState {Test-SightPreferences $script:slots[$sub.id].report 1.2 25.7 1728 320}
        }elseif(!(Test-SightPreferences $script:slots[$sub.id].report 1.2 25.7 1728 320)){throw 'lost bound sight preferences on restart'}
        $login=Read-Login (Get-CompanionLoginPath $sub.id)
        if($login.appId -ne 'subscriber' -or $login.userOpenid -ne 'owner'){throw 'sight changes replaced QQ binding'}
        if($script:slots[$sub.id].report.turns -ne $count -or !$script:slots[$sub.id].report.callAvailable){throw 'keyless QQ state'}
        Stop-CompanionWorker $sub.id
    }
}finally{
    foreach($key in @($script:slots.Keys)){Stop-CompanionWorker $key}
}
