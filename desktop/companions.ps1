# Per-user settings and process isolation. Only this desktop process can
# select a profile, accept a QR binding, or start a new QQ connection.
$script:bookFile=Join-Path $dir 'companions.dpapi'
$script:primaryArt=$uiArt.Source
$script:slots=@{}
$script:activeId='astra'
$script:bookFault=$false
$script:profileDirty=$false
$script:replaying=$false
$script:profilePanel=''
# One private speech session per running panel. Keep the key off disk, out
# of process arguments, and separate from every account and memory key.
$script:speechSession=& {
    $bytes=[byte[]]::new(32)
    $rng=[Security.Cryptography.RandomNumberGenerator]::Create()
    try{
        $rng.GetBytes($bytes)
        [BitConverter]::ToString($bytes).Replace('-','').ToLowerInvariant()
    }finally{$rng.Dispose()}
}
$script:speechHost=$null

function Stop-SpeechHost {
    $proc=$script:speechHost
    $script:speechHost=$null
    if(!$proc){return}
    try{
        $proc.StandardInput.Close()
        if(!$proc.WaitForExit(1600)){$proc.Kill()}
    }catch{}finally{$proc.Dispose()}
}
function Start-SpeechHost {
    if($script:quitting -or ($script:speechHost -and !$script:speechHost.HasExited)){return}
    Stop-SpeechHost
    try{
        $exe=Find-Runtime
        if(!$exe){return}
        $script:speechHost=New-BridgeProcess $exe -SpeechOnly
        $script:speechHost.StandardInput.WriteLine($script:speechSession)
        $script:speechHost.StandardInput.Flush()
    }catch{Stop-SpeechHost}
}

function New-CompanionRecord([string]$id,[string]$name){
    return [pscustomobject]@{
        id=$id;name=$name;personality='';voiceStyle='';enabled=$true;avatar=''
        preset='';greeting='';promptVersion=1
        model='gpt-6.3-astra';protocol='openai';endpoint='';window=0
        chatSource='api';callSource='api';auxSource='';localAsr=$false
        apiVoiceModel='gpt-live-1.2';apiAuxModel='';apiChatEffort='';apiVoiceEffort='';apiCallEffort=''
        subscriptionChatModel='';subscriptionVoiceModel='@live';subscriptionCallModel='';subscriptionWindow=0
        subscriptionChatEffort='low';subscriptionVoiceEffort='low';subscriptionCallEffort='low'
        deepseekChatModel='deepseek-flash';deepseekVoiceModel='deepseek-flash';deepseekAuxModel='deepseek-flash'
        deepseekChatEffort='none';deepseekVoiceEffort='none';deepseekAuxEffort='none';deepseekWindow=0
        customProtocol='responses';customModel='';customVoiceModel='';customAuxModel='';customWindow=0
        openaiKey='';customKey='';useEnv=(!$script:isPortable);deepseekKey='';useDeepLocal=(!$script:isPortable)
    }
}
function New-WhaleCompanionRecord {
    $entry=New-CompanionRecord ([Guid]::NewGuid().ToString('N')) '大肥鱼'
    $entry.preset='whale'
    foreach($file in (Get-CompanionPromptFiles $entry).Values){[void](Read-CompanionPrompt $file)}
    $entry.avatar='whale'
    $entry.chatSource='deepseek'
    $entry.callSource='deepseek'
    $entry.auxSource='deepseek'
    $entry.localAsr=$true
    return $entry
}
function Update-WhaleDefaultText($entry){
    # Old books embedded the shipped text. Migrate exact copies only if the
    # corresponding file is usable, without writing the book on startup.
    $files=Get-CompanionPromptFiles $entry
    $old=@{
        personality=@('28ace0abf2cfc6b3a3f9912f5c63429e50e67515005694f8af9578ec42863519',
                      'bed081df104e66638a799309a3c7e4d084ac337a8fe13a6c1b91261ae261293b')
        voiceStyle=@('237ddfb2eea2d7bb9c8510b1c4f9ae550deca74270fcee61efb8fb8957ac1d56',
                     '9470b9bbce3410b081c52f00234241e8bb61022a5e2f451dfa576caee928cb43')
    }
    $sha=[Security.Cryptography.SHA256]::Create()
    try{
        foreach($field in $old.Keys){
            $text=([string]$entry.$field).Trim().Replace("`r`n","`n")
            $hash=[BitConverter]::ToString($sha.ComputeHash([Text.Encoding]::UTF8.GetBytes($text))).Replace('-','')
            if($hash -notin $old[$field]){continue}
            try{[void](Read-CompanionPrompt $files[$field])}catch{continue}
            $entry.$field=''
        }
    }finally{$sha.Dispose()}
}
function Get-CompanionPromptFiles($entry,[string]$name=$entry.name){
    if($entry.id -ceq 'astra'){
        if($name -ceq 'Astra'){return @{personality='人格设定.md';voiceStyle='语音人格.md'}}
    }elseif($entry.preset -ceq 'whale'){
        return @{personality='大肥鱼.md';voiceStyle='大肥鱼语音.md'}
    }
}
function Read-CompanionPrompt([string]$file){
    # Match the worker's promptFile() without making a copy just to preview it.
    $path=Join-Path $localRoot ('prompts\'+$file)
    if(![IO.File]::Exists($path)){$path=Join-Path $repo ('prompts\'+$file)}
    $text=[IO.File]::ReadAllText($path).Trim()
    if(!$text){throw 'empty prompt'}
    if($file -in '语音人格.md','大肥鱼语音.md'){
        if($text.Contains([char]0) -or $text.Contains([char]0xFFFD)){throw 'invalid voice prompt'}
        if($text.Length -gt 3200){$text=$text.Substring(0,3200)}
    }
    return $text
}
function Get-DefaultCompanionGreeting($entry,[string]$name=$entry.name){
    if($entry.preset -eq 'whale'){return '我饿了~要吃白饭~'}
    if($entry.id -ceq 'astra' -and $name -ceq 'Astra'){return '靠窗的位置，给你留着呢。'}
    return '我在呢，想聊就叫我。'
}
function Get-CompanionGreeting($entry){
    $text=([string]$entry.greeting).Trim()
    if($text){return $text}
    return Get-DefaultCompanionGreeting $entry
}
function Get-CompanionHome([string]$id){
    if($id -ceq 'astra'){return $dir}
    if($id -cnotmatch '^[a-f0-9]{32}$'){throw 'Invalid profile'}
    return (Join-Path $dir "companions\$id")
}
function Get-Companion([string]$id=$script:activeId){
    return ($script:book | Where-Object {$_.id -ceq $id}|Select-Object -First 1)
}
function Get-CompanionLoginPath([string]$id){
    return Join-Path (Get-CompanionHome $id) 'qq.dpapi'
}
function Read-CompanionBook {
    $script:book=@(New-CompanionRecord 'astra' 'Astra')
    if(![IO.File]::Exists($script:bookFile)){
        # Older single-companion installs have no book. Leave their roster alone.
        foreach($marker in 'qq.dpapi','memory-key.dpapi','companions'){
            if(Test-Path -LiteralPath (Join-Path $dir $marker)){return}
        }
        try{
            # Persist the generated ID before a worker can create a memory vault.
            Save-CompanionBook ($script:book + (New-WhaleCompanionRecord))
        }catch{
            # Keep Astra usable. The preset can still be added in the editor.
            Write-Warning '大肥鱼预设未保存，请检查安装文件和数据目录权限，在伙伴管理中重新添加。'
        }
        return
    }
    try{
        $stored=Read-Login $script:bookFile
        if($stored.version -ne 1 -or $stored.profiles[0].id -cne 'astra'){throw 'book'}
        $ids=@{}
        foreach($entry in $stored.profiles){
            [void](Get-CompanionHome $entry.id)
            if($ids.ContainsKey($entry.id) -or !$entry.name -or $entry.protocol -notin @('openai','responses','chat')){throw 'record'}
            $oldVoice=!$entry.PSObject.Properties['subscriptionVoiceModel']
            $oldPrompts=!$entry.PSObject.Properties['promptVersion']
            $oldWhale=!$entry.PSObject.Properties['preset'] -and $entry.name -ceq '大肥鱼' -and $entry.avatar -ceq 'whale'
            foreach($prop in $script:book[0].PSObject.Properties){
                if(!$entry.PSObject.Properties[$prop.Name]){$entry|Add-Member -NotePropertyName $prop.Name -NotePropertyValue $prop.Value}
            }
            if($oldWhale){$entry.preset='whale'}
            if($oldPrompts -and $entry.id -cne 'astra' -and $entry.preset -ceq 'whale'){Update-WhaleDefaultText $entry}
            foreach($source in 'chatSource','callSource'){
                if($entry.$source -cnotin @('api','subscription','deepseek','custom')){throw 'source'}
            }
            # Older versions stored the compatible endpoint in the OpenAI slot.
            # Do not switch its existing, separately selected call connection.
            if($entry.protocol -in @('chat','responses')){
                $entry.customProtocol=$entry.protocol;$entry.customModel=$entry.model;$entry.customWindow=$entry.window
                if($entry.chatSource -eq 'api'){$entry.chatSource='custom'}
                $entry.protocol='openai';$entry.model='gpt-6.3-astra';$entry.window=0
            }
            if($entry.auxSource -cnotin @('','api','subscription','deepseek','custom')){throw 'auxSource'}
            if($entry.localAsr -isnot [bool]){throw 'localAsr'}
            if($oldVoice -and $entry.localAsr -and $entry.callSource -eq 'subscription'){
                $entry.subscriptionVoiceModel=if($entry.subscriptionChatModel){$entry.subscriptionChatModel}else{'@default'}
                $entry.subscriptionVoiceEffort=$entry.subscriptionChatEffort
            }
            $ids[$entry.id]=$true
        }
        $script:book=@($stored.profiles)
        $script:bookFault=$false
    }catch{$script:bookFault=$true}
}
function Save-CompanionBook($profiles){
    if($script:bookFault){throw 'book locked'}
    Save-Login @{version=1;profiles=@($profiles)} $script:bookFile
    $script:book=@($profiles)
}
function Get-OpenAIKeyFor($entry){
    if($entry.openaiKey){return $entry.openaiKey}
    if($entry.useEnv){return [Environment]::GetEnvironmentVariable('OPENAI_API_KEY','User')}
    return ''
}
function Get-LocalDeepSeekKey {
    $file=Join-Path $dir 'deepseek.dpapi'
    if([IO.File]::Exists($file)){
        try{
            $saved=Read-Login $file
            if($saved.version -eq 1 -and $saved.key){return [string]$saved.key}
        }catch{}
        return ''
    }
    return [string][Environment]::GetEnvironmentVariable('DEEPSEEK_API_KEY','User')
}
function Get-DeepSeekKeyFor($entry){
    if($entry.deepseekKey){return [string]$entry.deepseekKey}
    if($entry.useDeepLocal){return Get-LocalDeepSeekKey}
    return ''
}
function Get-AuxSource($entry){
    if($entry.auxSource){return $entry.auxSource}
    if($entry.callSource -eq 'api'){return $entry.chatSource}
    return $entry.callSource
}
function Get-CompanionPublicSettings($entry){
    # Send only the selected route and public options. No provider's saved
    # password, inactive endpoint or other companion crosses this boundary.
    $profile=@{}
    if($entry.id -cne 'astra' -and $entry.preset -ceq 'whale'){$profile.promptPreset='whale'}
    foreach($key in 'id','name','personality','voiceStyle','avatar','chatSource','callSource','localAsr',
        'subscriptionChatModel','subscriptionCallModel','subscriptionWindow',
        'subscriptionChatEffort','subscriptionCallEffort','apiChatEffort','apiCallEffort'){
        $profile[$key]=$entry.$key
    }
    $aux=Get-AuxSource $entry
    if($entry.auxSource){$profile.auxSource=$aux}
    if($entry.callSource -eq 'custom' -or $aux -eq 'custom'){
        $profile.customProtocol=$entry.customProtocol;$profile.customEndpoint=$entry.endpoint
    }
    $profile.model=$entry.model;$profile.protocol='openai';$profile.window=$entry.window
    switch($entry.chatSource){
        'custom' {
            $profile.protocol=$entry.customProtocol;$profile.endpoint=$entry.endpoint
            $profile.model=$entry.customModel;$profile.window=$entry.customWindow
        }
        'deepseek' {
            $profile.protocol='deepseek';$profile.model=$entry.deepseekChatModel
            $profile.window=$entry.deepseekWindow;$profile.apiChatEffort=$entry.deepseekChatEffort
        }
    }
    switch($entry.callSource){
        'api' {
            if($entry.localAsr){$profile.voiceModel=$entry.apiVoiceModel;$profile.voiceEffort=$entry.apiVoiceEffort}
        }
        'subscription' {
            if($entry.localAsr){
                $profile.voiceModel=if($entry.subscriptionVoiceModel -eq '@default'){''}else{$entry.subscriptionVoiceModel}
                $profile.voiceEffort=$entry.subscriptionVoiceEffort
            }
        }
        'deepseek' {
            $profile.voiceModel=$entry.deepseekVoiceModel;$profile.voiceEffort=$entry.deepseekVoiceEffort
        }
        'custom' {
            $profile.voiceModel=if($entry.customVoiceModel){$entry.customVoiceModel}else{$entry.customModel}
        }
    }
    switch($aux){
        'api' {$profile.auxModel=$entry.apiAuxModel}
        'deepseek' {
            $profile.auxModel=$entry.deepseekAuxModel;$profile.apiCallEffort=$entry.deepseekAuxEffort
        }
        'custom' {
            $profile.auxModel=if($entry.customAuxModel){$entry.customAuxModel}else{$entry.customModel}
        }
    }
    return $profile
}
function ConvertTo-BridgeLine($record){
    return [regex]::Replace(($record|ConvertTo-Json -Depth 8 -Compress),'[^\x00-\x7F]',{param($m) '\u{0:x4}' -f [int][char]$m.Value})
}
# Save only completed pairs. Each QQ target belongs to the worker that heard the code.
$script:groupFile=Join-Path $dir 'group-pairs.dpapi'
$script:groupSaved=@{}
$script:groupFault=''
$script:groupPeers=@{}
$script:groupRooms=@{}
$script:groupPending=''
$script:groupCode=''
$script:groupState=@{}
function Read-GroupPairs {
    if(![IO.File]::Exists($script:groupFile)){return}
    try{
        $pairs=Read-Login $script:groupFile
        if($pairs.version -ne 1 -or $pairs.rooms -isnot [array]){throw 'invalid group file'}
        foreach($pair in $pairs.rooms){
            if($null -eq $pair.mode){$pair|Add-Member NoteProperty mode 'both'}
            if($pair.room -cnotmatch '^[a-f0-9]{32}$' -or $pair.peers.Count -notin 1,2 -or
                $pair.mode -cnotin 'both','astra','whale' -or
                ($pair.mode -ne 'whale' -and 'astra' -cnotin $pair.peers.id) -or
                ($pair.mode -ne 'astra' -and !@($pair.peers | Where-Object {$_.id -cne 'astra'}).Count) -or
                $pair.proactive -isnot [bool] -or $pair.waiting -isnot [bool]){throw 'invalid room'}
            if($null -eq $pair.quietMinutes){$pair|Add-Member NoteProperty quietMinutes 45}
            if($null -eq $pair.dailyLimit){$pair|Add-Member NoteProperty dailyLimit 1}
            if($null -eq $pair.attempts){$pair|Add-Member NoteProperty attempts ([int][bool]$pair.day)}
            if($null -eq $pair.repeat){$pair|Add-Member NoteProperty repeat $false}
            if($null -eq $pair.whaleNext){$pair|Add-Member NoteProperty whaleNext ([bool]$pair.day)}
            if($null -eq $pair.groupName){$pair|Add-Member NoteProperty groupName ''}
            if($null -eq $pair.remark){$pair|Add-Member NoteProperty remark ''}
            if($pair.quietMinutes -notin 1..1440 -or $pair.dailyLimit -notin 1..660 -or $pair.attempts -notin 0..660 -or
                $pair.repeat -isnot [bool] -or $pair.whaleNext -isnot [bool]){throw 'invalid schedule'}
            foreach($who in $pair.peers){
                if(!$who.id -or !$who.appId -or !$who.owner -or !$who.target){throw 'incomplete group'}
            }
            $script:groupSaved.Add($pair.room,$pair)
        }
    }catch{
        $script:groupSaved.Clear()
        $script:groupFault='无法读取群配对，已暂停群聊。请检查 Windows 账户和文件权限。'
    }
}
function Save-GroupPairs {
    try{
        if($script:groupSaved.Count){
            Save-Login @{version=1;rooms=@($script:groupSaved.Values)} $script:groupFile
        }else{[IO.File]::Delete($script:groupFile)}
        $script:groupFault=''
    }catch{
        $script:groupFault='无法保存群配对，已暂停群聊。重启可能恢复旧记录，请检查文件权限后重试。'
        Suspend-GroupPairs
    }
}
function Get-GroupPeers($mode='both',$pair=$null){
    $peers=@()
    if($mode -cnotin 'both','astra','whale'){return}
    if($mode -ne 'whale'){
        if(!(Get-Companion 'astra').enabled){return}
        $peers+=$script:slots.astra
    }
    if($mode -ne 'astra'){
        $fish=@($script:book|Where-Object {$_.enabled -and $_.id -cne 'astra' -and $_.preset -ceq 'whale'})
        if($fish.Count -ne 1){return}
        $peers+=$script:slots[$fish[0].id]
    }
    foreach($peer in $peers){
        if(!$peer.worker -or $peer.worker.HasExited -or !$peer.appId -or !$peer.owner -or
            $peer.groupOffline -or $peer.report.qqState -ne 'online'){return}
        if($pair){
            $who=$pair.peers|Where-Object {$_.id -ceq $peer.id}
            if(!$who -or $who.appId -cne $peer.appId -or $who.owner -cne $peer.owner){return}
        }
    }
    return $peers
}
function Disconnect-GroupRoom($room){
    foreach($peer in $script:groupPeers[$room]){
        try{
            $peer.worker.StandardInput.WriteLine((ConvertTo-BridgeLine @{type='groupStop';room=$room}))
            $peer.worker.StandardInput.Flush()
        }catch{$peer.groupOffline=$true}
    }
    $script:groupPeers.Remove($room)
    $script:groupRooms.Remove($room)
    if($room -ceq $script:groupPending){
        $script:groupPending=''
        $script:groupCode=''
    }
}
function Restore-GroupPairs {
    foreach($room in @($script:groupRooms.Keys)){
        $pair=$script:groupRooms[$room]
        $peers=@(Get-GroupPeers $pair.mode $pair)
        $prior=$script:groupPeers[$room]
        if(!$peers.Count -or $peers.Count -ne $prior.Count -or $peers[0] -ne $prior[0] -or $peers[1] -ne $prior[1]){
            Disconnect-GroupRoom $room
            foreach($worker in $prior){$script:groupState.Remove($worker.id)}
        }
    }
    foreach($pair in $script:groupSaved.Values){
        if($script:groupRooms.ContainsKey($pair.room)){continue}
        $peers=@(Get-GroupPeers $pair.mode $pair)
        if(!$peers.Count){continue}
        $script:groupPeers[$pair.room]=$peers
        $script:groupRooms[$pair.room]=$pair
        foreach($peer in $peers){
            $who=$pair.peers|Where-Object {$_.id -ceq $peer.id}
            $script:groupState[$peer.id]='正在恢复'
            $line=ConvertTo-BridgeLine @{type='groupRestore';room=$pair.room;target=$who.target;mode=$pair.mode
                quietMinutes=$pair.quietMinutes;dailyLimit=$pair.dailyLimit;attempts=$pair.attempts
                proactive=$pair.proactive;day=$pair.day;waiting=$pair.waiting;repeat=$pair.repeat;whaleNext=$pair.whaleNext}
            try{
                $peer.worker.StandardInput.WriteLine($line)
                $peer.worker.StandardInput.Flush()
            }catch{
                $peer.groupOffline=$true
                Disconnect-GroupRoom $pair.room
                break
            }
        }
    }
}
function Set-GroupOpening($row,[switch]$schedule){
    $room=$row.Children[0].Tag
    $pair=$script:groupRooms[$room]
    if(!$pair -or !$script:groupSaved.ContainsKey($room)){return}
    if($schedule){
        $minutes=$row.FindName('QuietMinutes').Text.Trim()
        $limit=$row.FindName('DailyLimit').Text.Trim()
        $feedback=$row.FindName('OpeningFeedback')
        if($minutes -notmatch '^[0-9]{1,4}$' -or [int]$minutes -notin 1..1440 -or
           $limit -notmatch '^[0-9]{1,3}$' -or [int]$limit -notin 1..660){
            $feedback.Text='未保存。请输入整数，间隔 1–1440 分钟，每天 1–660 次。'
            return
        }
        $pair.quietMinutes=[int]$minutes
        $pair.dailyLimit=[int]$limit
        $pair.repeat=[bool]$row.FindName('RepeatOpening').IsChecked
    }else{
        $pair.proactive=[bool]$row.Children[0].IsChecked
    }
    Save-GroupPairs
    if(!$script:groupFault){
        if($schedule){$feedback.Text="已保存。安静 $($pair.quietMinutes) 分钟后可开场，每天最多 $($pair.dailyLimit) 次。"}
        $line=ConvertTo-BridgeLine @{type='groupProactive';room=$room;proactive=$pair.proactive
            quietMinutes=$pair.quietMinutes;dailyLimit=$pair.dailyLimit;repeat=$pair.repeat}
        foreach($peer in $script:groupPeers[$room]){
            try{
                $peer.worker.StandardInput.WriteLine($line)
                $peer.worker.StandardInput.Flush()
            }catch{$peer.groupOffline=$true;break}
        }
    }
    Update-GroupControls
}
function Get-GroupTitle($room){
    $pair=$script:groupSaved[$room]
    if($pair.remark){return $pair.remark}
    if($pair.groupName){return $pair.groupName}
    if($script:groupRooms.ContainsKey($room)){return '已配对群'}
    return '已保存群'
}
function Edit-GroupRemark($row,$action){
    $pair=$script:groupSaved[$row.Children[0].Tag]
    if(!$pair){return}
    $field=$row.FindName('GroupRemark')
    if($action -eq 'EditRemark'){
        $field.Text=$pair.remark
        $row.FindName('GroupHeading').Visibility='Collapsed'
        $row.FindName('RemarkEditor').Visibility='Visible'
        [void]$field.Focus()
        $field.SelectAll()
        return
    }
    $row.FindName('GroupHeading').Visibility='Visible'
    $row.FindName('RemarkEditor').Visibility='Collapsed'
    if($action -eq 'SaveRemark'){
        $pair.remark=($field.Text -replace '[\p{Cc}\p{Zl}\p{Zp}]+',' ').Trim()
        Save-GroupPairs
        Update-GroupControls
    }
}
function Confirm-GroupRemoval($room){
    $message=if($room){"解除「$(Get-GroupTitle $room) · $($room.Substring(0,6))」的配对？伙伴将停止在这个群回复和主动开场。其他群不受影响。"}
        else{'停止所有群聊，清除本机所有群配对和待配对口令？'}
    return [Windows.MessageBox]::Show($window,"$message 恢复聊天需重新配对。",'DragonBot','YesNo','Question','No') -eq 'Yes'
}
function Remove-GroupPair($room){
    if(!$script:groupSaved.ContainsKey($room)){return}
    if($script:groupPending -and $script:groupRooms[$script:groupPending].extend -ceq $room){
        Disconnect-GroupRoom $script:groupPending
    }
    $script:groupSaved.Remove($room)
    if($script:groupRooms.ContainsKey($room)){
        $script:groupRooms.Remove($room)
        $line=ConvertTo-BridgeLine @{type='groupRelay';room=$room;action='leave'}
        foreach($peer in $script:groupPeers[$room]){
            try{
                $peer.worker.StandardInput.WriteLine($line)
                $peer.worker.StandardInput.Flush()
            }catch{$peer.groupOffline=$true}
        }
        $script:groupPeers.Remove($room)
        if(!$script:groupPending){$script:groupState.Clear()}
    }
    Save-GroupPairs
    Update-GroupControls
}
function Set-GroupMode($room,$mode){
    $pair=$script:groupSaved[$room]
    if(!$pair -or $mode -cnotin 'both','astra','whale' -or $pair.mode -ceq $mode){return}
    if($pair.peers.Count -eq 1){
        # QQ assigns different group IDs to each bot. Recheck the same group before adding a new participant.
        if(!$script:groupPending -and $script:groupRooms.ContainsKey($room) -and @(Get-GroupPeers 'both').Count -eq 2){
            Start-GroupPair $false 'both' $room $mode
        }elseif($uiGroupHint){
            $uiGroupHint.Text='首次加入另一位伙伴时，请让原伙伴和新伙伴都连接 QQ 并加入这个群，再切换。'
        }
        return
    }
    if($script:groupRooms.ContainsKey($room)){Disconnect-GroupRoom $room}
    $pair.mode=$mode
    Save-GroupPairs
    Update-GroupControls
}
function Update-GroupControls {
    if(!$script:groupFault){Restore-GroupPairs}
    if(!$uiGroupPair){return}
    $mode=$uiGroupNewMode.SelectedItem.Tag
    $peers=@(Get-GroupPeers $mode)
    $uiGroupNewMode.IsEnabled=!$script:groupPending -and !$script:groupFault
    $uiGroupPair.IsEnabled=$peers.Count -gt 0 -and $uiGroupNewMode.IsEnabled
    $uiGroupProactive.IsEnabled=$uiGroupPair.IsEnabled
    $rooms=@($script:groupRooms.Keys | Where-Object {$_ -cne $script:groupPending} | Sort-Object)
    $offline=@($script:groupSaved.Keys | Where-Object {!$script:groupRooms.ContainsKey($_)} | Sort-Object)
    $layout=($rooms -join ',')+'|'+($offline -join ',')
    if($uiGroupOpenings.Tag -cne $layout){
        $uiGroupOpenings.Tag=$layout
        # Keep unsaved frequency edits in other connected groups.
        $existing=@{}
        foreach($row in $uiGroupOpenings.Children){
            $toggle=$row.Children[0]
            if($toggle.Visibility -eq 'Visible'){$existing[$toggle.Tag]=$row}
        }
        $uiGroupOpenings.Children.Clear()
        foreach($room in ($rooms+$offline)){
            $active=$script:groupRooms.ContainsKey($room)
            if($active -and $existing.ContainsKey($room)){
                [void]$uiGroupOpenings.Children.Add($existing[$room])
                continue
            }
            $row=$window.FindResource('GroupOpeningRow').LoadContent()
            foreach($button in 'EditRemark','SaveRemark','CancelRemark'){
                $row.FindName($button).Add_Click({Edit-GroupRemark $this.Parent.Parent.Parent $this.Name})
            }
            $toggle=$row.Children[0]
            $toggle.Tag=$room
            $picker=$row.FindName('RoomMode')
            $picker.Tag=$room
            $picker.SelectedValue=$script:groupSaved[$room].mode
            $picker.Add_SelectionChanged({
                $pair=$script:groupSaved[$this.Tag]
                $choice=$this.SelectedItem.Tag
                if($pair -and $choice -and $choice -cne $pair.mode){
                    Set-GroupMode $this.Tag $choice
                    if($choice -cne $pair.mode){$this.SelectedValue=$pair.mode}
                }
            })
            $remove=$row.FindName('RemovePair')
            $remove.Tag=$room
            $remove.Add_Click({
                $target=$this.Tag
                if(Confirm-GroupRemoval $target){Remove-GroupPair $target}
            })
            [void]$uiGroupOpenings.Children.Add($row)
            if(!$active){
                foreach($child in $row.Children){
                    if($child -ne $remove -and $child -ne $row.Children[1] -and $child -ne $picker){$child.Visibility='Collapsed'}
                }
                [Windows.Controls.Grid]::SetRow($remove,0)
                continue
            }
            $toggle.Add_Click({Set-GroupOpening $this.Parent})
            $row.FindName('QuietMinutes').Text=$script:groupRooms[$room].quietMinutes
            $row.FindName('DailyLimit').Text=$script:groupRooms[$room].dailyLimit
            $row.FindName('RepeatOpening').IsChecked=$script:groupRooms[$room].repeat
            $edited={$this.FindName('OpeningFeedback').Text='尚未保存，请点「保存」应用到这个群。'}
            $row.FindName('QuietMinutes').Add_TextChanged($edited)
            $row.FindName('DailyLimit').Add_TextChanged($edited)
            $row.FindName('RepeatOpening').Add_Click($edited)
            $row.FindName('ApplyOpening').Add_Click({Set-GroupOpening $this.Parent.Parent -schedule})
        }
    }
    foreach($row in $uiGroupOpenings.Children){
        $toggle=$row.Children[0]
        $room=$toggle.Tag
        $active=$script:groupRooms.ContainsKey($room)
        if($active){$toggle.IsChecked=$script:groupRooms[$room].proactive}
        $title=$row.FindName('GroupTitle')
        $title.Text=Get-GroupTitle $room
        $title.ToolTip=if($script:groupSaved[$room].groupName){$script:groupSaved[$room].groupName}else{$title.Text}
        $code=$room.Substring(0,6)
        $row.FindName('GroupCode').Text=if($active){$code}else{"$code · 离线"}
        $picker=$row.FindName('RoomMode')
        $picker.IsEnabled=!$script:groupPending -and !$script:groupFault
        if($picker.SelectedItem.Tag -cne $script:groupSaved[$room].mode){$picker.SelectedValue=$script:groupSaved[$room].mode}
        [Windows.Automation.AutomationProperties]::SetName($picker,"$($title.Text) $code 参与伙伴")
        [Windows.Automation.AutomationProperties]::SetName($toggle,"$($title.Text) $code 允许主动开场")
        [Windows.Automation.AutomationProperties]::SetName($row.FindName('RemovePair'),"$($title.Text) $code 解除配对")
    }
    $uiGroupStop.IsEnabled=[bool]($script:groupPending -or $script:groupSaved.Count -or $script:groupFault)
    $count=$rooms.Count
    $uiGroupCount.Text=if($script:groupFault){'已暂停'}
        elseif(!$count -and $script:groupSaved.Count){"已保存 $($script:groupSaved.Count) 个群"}
        else{"已启用 $count 个群"}
    $pending=$script:groupRooms[$script:groupPending]
    if($pending){$peers=$script:groupPeers[$script:groupPending]}
    $uiGroupHint.Text=if($script:groupFault){$script:groupFault}
        elseif($pending.extend){"让两位都加入「$(Get-GroupTitle $pending.extend)」，5 分钟内在原群发「$script:groupCode」，不用 @。两位都收到后切换。"}
        elseif($pending.mode -eq 'both'){"5 分钟内在目标群发「$script:groupCode」，不用 @。没反应时分别 @ 两位加口令查权限，@ 不会配对。"}
        elseif($pending){"5 分钟内在目标群发「$script:groupCode」，不用 @。只有所选伙伴需要收到口令。"}
        elseif(!$peers.Count){'配对新群前，请先让下方所选的伙伴连接 QQ。单人模式只需一位在线。'}
        elseif($count){'10:00–21:00 可主动开场。单人每次发一条，双人每轮各最多 5 条。切换伙伴即时生效，频率设置需保存。'}
        else{'先把想邀请的伙伴加入 QQ 群，再在下方选择伙伴，点「配对新群」。'}
    $uiGroupState.Text=@(foreach($peer in $peers){
        $name=if($peer.id -ceq 'astra'){'银龙'}else{'大肥鱼'}
        $state=if($script:groupState[$peer.id]){$script:groupState[$peer.id]}else{'在线'}
        "$name · $state"
    }) -join '　'
}
function Suspend-GroupPairs {
    foreach($room in @($script:groupRooms.Keys)){Disconnect-GroupRoom $room}
    $script:groupPending=''
    $script:groupCode=''
    $script:groupState.Clear()
    if($uiGroupProactive){$uiGroupProactive.IsChecked=$false}
}
function Stop-GroupPairs {
    Suspend-GroupPairs
    $script:groupSaved.Clear()
    Save-GroupPairs
    Update-GroupControls
}
function Start-GroupPair([bool]$proactive,$mode='both',$extend='',$nextMode=''){
    Update-GroupControls
    $peers=@(Get-GroupPeers $mode)
    if(!$peers.Count -or $script:groupPending -or $script:groupFault){return}
    $script:groupPending=[guid]::NewGuid().ToString('N')
    $script:groupCode=[guid]::NewGuid().ToString('N').Substring(0,8)
    $script:groupPeers[$script:groupPending]=$peers
    $script:groupRooms[$script:groupPending]=@{room=$script:groupPending;groupName='';remark='';proactive=$proactive;day='';waiting=$false
        mode=$mode;quietMinutes=45;dailyLimit=1;attempts=0;repeat=$false;whaleNext=$false
        peers=@(foreach($peer in $peers){@{id=$peer.id;appId=$peer.appId;owner=$peer.owner;target=''}})}
    $pending=$script:groupRooms[$script:groupPending]
    if($extend){$pending.extend=$extend;$pending.nextMode=$nextMode}
    try{
        foreach($peer in $peers){
            $setup=@{type='groupSetup';room=$script:groupPending;code=$script:groupCode;proactive=$proactive;mode=$mode}
            if($extend){
                $setup.verifyOnly=$true
                $anchor=$script:groupSaved[$extend].peers[0]
                if($peer.id -ceq $anchor.id){$setup.expectedTarget=$anchor.target}
            }
            $script:groupState[$peer.id]='等待口令'
            $peer.worker.StandardInput.WriteLine((ConvertTo-BridgeLine $setup))
            $peer.worker.StandardInput.Flush()
        }
    }catch{$peer.groupOffline=$true;Disconnect-GroupRoom $script:groupPending}
    Update-GroupControls
}
function Receive-GroupEvent($slot,$item){
    if($script:slots[$slot.id] -ne $slot){return}
    if($item.type -eq 'groupStatus' -and $item.state -eq 'reset'){
        $slot.groupOffline=$true
        Update-GroupControls
        return
    }
    $room=$item.room
    if($room -isnot [string] -or $room -cnotmatch '^[a-f0-9]{32}$' -or !$script:groupRooms.ContainsKey($room)){return}
    $peers=$script:groupPeers[$room]
    if($peers -notcontains $slot){return}
    $pair=$script:groupRooms[$room]
    if($item.type -eq 'groupRelay'){
        if($peers.Count -ne 2 -or $pair.extend){return}
        $peer=if($slot.id -ceq 'astra'){$peers[1]}else{$peers[0]}
        if($peer -ne $script:slots[$peer.id]){Update-GroupControls;return}
        try{
            $peer.worker.StandardInput.WriteLine((ConvertTo-BridgeLine $item))
            $peer.worker.StandardInput.Flush()
        }catch{$peer.groupOffline=$true;Update-GroupControls}
        return
    }
    if($item.state -in 'ready','verified'){
        if($room -cne $script:groupPending -or $item.target -isnot [string] -or !$item.target -or
           $item.target.Length -gt 256 -or [bool]$pair.extend -ne ($item.state -eq 'verified')){return}
        $who=$pair.peers|Where-Object {$_.id -ceq $slot.id}
        # A disabled participant still belongs to the saved pair.
        foreach($saved in $script:groupSaved.Values){
            if($saved.room -ceq $pair.extend){continue}
            $match=$saved.peers|Where-Object {$_.appId -ceq $who.appId -and $_.owner -ceq $who.owner -and $_.target -ceq $item.target}
            if($match){
                Disconnect-GroupRoom $room
                $script:groupState[$slot.id]='已配对'
                Update-GroupControls
                if($uiGroupHint){$uiGroupHint.Text="这个群已配对，请在「$(Get-GroupTitle $saved.room) · $($saved.room.Substring(0,6))」切换伙伴。"}
                return
            }
        }
        if($pair.extend){
            $original=$script:groupSaved[$pair.extend]
            if(!$original -or $item.at -isnot [long] -and $item.at -isnot [int]){return}
            $anchor=$original.peers[0]
            if($who.id -ceq $anchor.id -and $item.target -cne $anchor.target){return}
            $who.target=$item.target
            $who.at=$item.at
            $script:groupState[$slot.id]='收到口令'
            if($pair.peers[0].target -and $pair.peers[1].target){
                if($pair.peers[0].at -eq $pair.peers[1].at){
                    foreach($person in $pair.peers){$person.Remove('at')}
                    $original.peers=$pair.peers
                    Disconnect-GroupRoom $room
                    Set-GroupMode $pair.extend $pair.nextMode
                    return
                }
                $script:groupState[$slot.id]='两边口令时间不符'
            }
            Update-GroupControls
            return
        }
    }
    if($item.state -eq 'name'){
        $name=$item.groupName
        if($name -isnot [string] -or !$name.Trim() -or $name.Length -gt 256 -or $pair.groupName -ceq $name){return}
        $pair.groupName=$name
        # The other worker may still be confirming a new pair.
        if($script:groupSaved.ContainsKey($room)){
            Save-GroupPairs
            Update-GroupControls
        }
        return
    }
    if($item.state -eq 'schedule'){
        if($slot -eq $peers[0] -and $script:groupSaved.ContainsKey($room) -and
            $item.day -is [string] -and $item.day -cmatch '^([A-Za-z]{3} [A-Za-z]{3} \d{2} \d{4})?$' -and
            $item.waiting -is [bool] -and $item.attempts -in 0..660 -and $item.whaleNext -is [bool]){
            $pair.day=$item.day
            $pair.waiting=$item.waiting
            $pair.attempts=[int]$item.attempts
            $pair.whaleNext=$item.whaleNext
            Save-GroupPairs
            if($script:groupFault){Update-GroupControls}
        }
        return
    }
    $label=switch($item.state){
        'heard' {'收到口令'}
        'mention' {'只收到 @'}
        'scopeAll' {'允许接收全部消息'}
        'scopeMention' {'只收 @，请改为全部'}
        'scopeContext' {'接收 @ 和上下文，请改为全部'}
        'scopeUnknown' {'收到 @，无法查询权限'}
        'mismatch' {'口令不符'}
        'invalid' {'消息异常或延迟'}
        'different' {'两边口令时间不符'}
        'ready' {'已配对'}
        'restored' {'已恢复'}
        'reply' {'已回复'}
        'push' {'已主动发言'}
        'failed' {'生成或回复失败'}
        'blocked' {'主动发言未确认或受限'}
        'left' {'已停止此群'}
        'expired' {'口令已过期'}
        default {return}
    }
    $ended=$item.state -in 'expired','left'
    if($item.state -eq 'ready'){
        if($item.proactive -isnot [bool]){return}
        $who.target=$item.target
        $pair.proactive=$pair.proactive -and $item.proactive
        if(!@($pair.peers|Where-Object {!$_.target}).Count){
            $script:groupSaved[$room]=$pair
            Save-GroupPairs
        }
    }elseif($item.state -eq 'blocked' -and $pair.proactive){
        $pair.proactive=$false
        if($script:groupSaved.ContainsKey($room)){Save-GroupPairs}
    }elseif($ended){
        if($item.state -eq 'expired' -and $room -cne $script:groupPending){return}
        $script:groupRooms.Remove($room)
        $script:groupPeers.Remove($room)
        if($script:groupPending -and $script:groupRooms[$script:groupPending].extend -ceq $room){
            Disconnect-GroupRoom $script:groupPending
        }
        if($script:groupSaved.ContainsKey($room)){
            $script:groupSaved.Remove($room)
            Save-GroupPairs
        }
    }
    if($script:groupFault){Update-GroupControls;return}
    if(!$script:groupPending -or $room -ceq $script:groupPending){
        if($script:groupRooms.Count -gt 1 -and $item.state -in 'ready','reply','push','failed','blocked'){
            $label=$room.Substring(0,6)+' · '+$label
        }
        $script:groupState[$slot.id]=$label
        if($ended){foreach($peer in $peers){$script:groupState[$peer.id]=$label}}
    }
    if($room -ceq $script:groupPending -and ($ended -or $script:groupSaved.ContainsKey($room))){
        $script:groupCode=''
        $script:groupPending=''
        if($uiGroupProactive){$uiGroupProactive.IsChecked=$false}
    }
    Update-GroupControls
}
Read-GroupPairs
if($uiGroupPair){
    $uiGroupNewMode.Add_SelectionChanged({Update-GroupControls})
    $uiGroupPair.Add_Click({Start-GroupPair ([bool]$uiGroupProactive.IsChecked) $uiGroupNewMode.SelectedValue})
    $uiGroupStop.Add_Click({if(Confirm-GroupRemoval){Stop-GroupPairs}})
    Update-GroupControls
}
function Test-ReservedBinding([string]$id,[string]$appId){
    if(!$appId){return $true}
    foreach($other in $script:book){
        if($other.id -ceq $id){continue}
        $live=$script:slots[$other.id]
        if($live.appId -and $live.appId -ceq $appId){return $true}
        $file=Get-CompanionLoginPath $other.id
        if([IO.File]::Exists($file)){
            try{if((Read-Login $file).appId -ceq $appId){return $true}}catch{throw 'bad vault'}
        }
    }
    return $false
}
function Test-CompanionBusy($slot){
    return ($slot -and ($slot.phase -in $script:working -or $slot.live.phase -in @('opening','ready','connecting','active') -or
        $slot.bili.phase -in @('qr','checking','opening','scanned') -or $slot.phase -eq 'binding'))
}
function Test-PeerBusy {
    foreach($slot in $script:slots.Values){
        if($slot.id -ne $script:activeId -and (Test-CompanionBusy $slot)){return $true}
    }
    return $false
}
function Stop-CompanionWorker([string]$id){
    $slot=$script:slots[$id]
    if(!$slot){return}
    $script:slots.Remove($id)
    Update-GroupControls
    $proc=$slot.worker
    if($proc){
        try{$proc.StandardInput.Close();if(!$proc.WaitForExit(1600)){$proc.Kill()}}catch{}
        $proc.Dispose()
    }
    if($id -eq $script:activeId){$script:worker=$null}
}
function Set-CompanionPhase($slot,[string]$phase){
    $slot.phase=$phase
    $slot.last=@{type=$phase}
    if($slot.id -ceq $script:activeId){Receive-State $slot.last}
}
function Start-CompanionWorker($entry,[bool]$fresh=$false,[bool]$allowScan=$false){
    $id=$entry.id
    if($script:slots.ContainsKey($id)){throw 'worker exists'}
    $slot=@{id=$id;phase='loading';last=@{type='loading'}}
    $script:slots[$id]=$slot
    if($script:bookFault){Set-CompanionPhase $slot 'invalidProfile';return}
    if(!$entry.enabled){Set-CompanionPhase $slot 'paused';return}
    try{
        $folder=Get-CompanionHome $id
        [void][IO.Directory]::CreateDirectory($folder)
        $sources=@($entry.chatSource,$entry.callSource,(Get-AuxSource $entry))
        $token=if('api' -in $sources){Get-OpenAIKeyFor $entry}else{''}
        $deep=if('deepseek' -in $sources){Get-DeepSeekKeyFor $entry}else{''}
        if((!$token -and $entry.chatSource -eq 'api' -and $entry.callSource -eq 'api') -or
           (!$deep -and 'deepseek' -in $sources)){Set-CompanionPhase $slot 'noKey';return}
        $file=Get-CompanionLoginPath $id
        $account=$null
        if(!$fresh){
            try{
                $account=Read-Login $file
                if($account -and (Test-ReservedBinding $id $account.appId)){
                    Set-CompanionPhase $slot 'duplicateBot';return
                }
            }catch{Set-CompanionPhase $slot 'badVault';return}
        }
        # A QQ scan is always explicit. The private profile and its memory
        # key also exist for people who only ever use the call centre.
        if($account -and !$account.userOpenid){$account=$null}
        $slot.scanning=(!$account -and $allowScan)
        try{$memoryKey=Get-MemoryKey $folder}catch{Set-CompanionPhase $slot 'memoryError';return}
        $exe=Find-Runtime
        if(!$exe){Set-CompanionPhase $slot 'noNode';return}
        foreach($package in 'qrcode-terminal','ws','undici','https-proxy-agent'){
            if(![IO.File]::Exists((Join-Path $repo "node_modules\$package\package.json"))){Set-CompanionPhase $slot 'noDeps';return}
        }
        $legacy=$entry.id -ceq 'astra'
        $config=@{
            login=$account;memoryKey=$memoryKey;confirmBinding=$true;scan=$slot.scanning
            speechSession=$script:speechSession
            testOnce=($legacy -and $script:testOnce);liveOnce=($legacy -and $script:liveOnce)
            profile=(Get-CompanionPublicSettings $entry);openaiKey=[string]$token
            customKey=$(if('custom' -in $sources){[string]$entry.customKey}else{''})
            deepseekKey=[string]$deep
        }
        try{
            $usage=Read-Login (Join-Path $folder 'voice-usage.dpapi')
            if($usage.changes){$config.voiceChanges=$usage.changes}
        }catch{}
        $slot.worker=New-BridgeProcess $exe
        $slot.appId=$account.appId
        $slot.owner=$account.userOpenid
        if($id -ceq $script:activeId){$script:worker=$slot.worker}
        if($legacy){$script:testOnce=$false;$script:liveOnce=$false}
        $slot.worker.StandardInput.WriteLine((ConvertTo-BridgeLine $config))
        $slot.worker.StandardInput.Flush()
        $slot.read=$slot.worker.StandardOutput.ReadLineAsync()
    }catch{
        Stop-CompanionWorker $id
        $slot=@{id=$id};$script:slots[$id]=$slot
        Set-CompanionPhase $slot 'failed'
    }
}
function Show-BotChoices($apps){
    $uiBindBot.Items.Clear()
    $hasChoice=$false
    foreach($appId in $apps){
        $choice=[Windows.Controls.ComboBoxItem]::new()
        $choice.Tag=[string]$appId
        $choice.Content="AppID  $appId"
        try{$reserved=Test-ReservedBinding $script:activeId $appId}catch{$reserved=$true}
        if($reserved){
            $choice.Content+='  ·  已占用'
            $choice.IsEnabled=$false
        }else{$hasChoice=$true}
        [void]$uiBindBot.Items.Add($choice)
    }
    $uiBindConfirm.IsEnabled=$false
    $hint=if($hasChoice){'QQ 返回了多个机器人。请核对 AppID，选定要绑定的机器人。'}else{'这些机器人已有伙伴在用，请用其他机器人重新扫码。'}
    Set-Display '选择 QQ 机器人' $hint
    if(!$hasChoice){$uiRepair.Visibility='Visible'}
}
$uiBindBot.Add_SelectionChanged({
    $uiBindConfirm.IsEnabled=$script:state -eq 'chooseBot' -and $uiBindBot.SelectedItem -and $uiBindBot.SelectedItem.IsEnabled
})
$uiBindConfirm.Add_Click({
    if($script:state -ne 'chooseBot' -or !$uiBindConfirm.IsEnabled){return}
    $uiBindConfirm.IsEnabled=$false
    try{
        $script:worker.StandardInput.WriteLine((ConvertTo-BridgeLine @{type='selectBot';appId=[string]$uiBindBot.SelectedItem.Tag}))
        $script:worker.StandardInput.Flush()
    }catch{Show-Feedback '选择失败，请重新扫码。' $true}
})
function Accept-CompanionBinding($slot,$login){
    $accepted=$false
    try{
        if(!$login.appId -or !$login.appSecret){throw 'bad binding'}
        if(Test-ReservedBinding $slot.id $login.appId){
            Set-CompanionPhase $slot 'duplicateBot'
        }else{
            # A PIN challenge may still be pending. Don't replace the
            # previous login until we know which private user paired.
            if($login.userOpenid){
                Save-Login $login (Get-CompanionLoginPath $slot.id)
                $slot.scanning=$false
            }
            $slot.appId=$login.appId
            $slot.owner=$login.userOpenid
            $slot.phase='binding'
            $accepted=$true
        }
    }catch{Set-CompanionPhase $slot 'badVault'}
    $slot.worker.StandardInput.WriteLine((@{type='confirmBinding';accepted=$accepted}|ConvertTo-Json -Compress))
    $slot.worker.StandardInput.Flush()
}
# Keep the four IDs for the removal notice, including while a companion is
# paused. Running workers publish the authoritative choices after each edit.
function Save-VoiceUsage($slot,$report){
    if($null -eq $report.ttsJa -or $null -eq $report.ttsZh){return}
    $ids=@{}
    foreach($key in 'ttsZh','ttsJa','qqTtsZh','qqTtsJa'){$ids[$key]=[string]$report.$key}
    $signature=$ids.ttsZh+'|'+$ids.ttsJa+'|'+$ids.qqTtsZh+'|'+$ids.qqTtsJa
    if($signature -ceq $slot.voiceSignature){return}
    try{
        $file=Join-Path (Get-CompanionHome $slot.id) 'voice-usage.dpapi'
        Save-Login $ids $file
        $slot.voiceSignature=$signature
    }catch{$slot.voiceSignature=''}
}
function Get-FirstVoice($voices,[string]$language,[string]$exclude=''){
    foreach($clip in $voices){
        if($clip.id -and $clip.id -cne $exclude -and (!$clip.language -or $clip.language -eq $language)){return $clip}
    }
}
function Save-PausedVoiceChanges($entry,$item){
    # Never open another companion's memory vault. A paused worker will apply
    # only matching replacements at startup, even if a voice was restored.
    $file=Join-Path (Get-CompanionHome $entry.id) 'voice-usage.dpapi'
    $report=Read-Login $file
    if(!$report){return}
    $changes=@{}
    $updated=$false
    $remaining=$item.voices | Where-Object { $_.id -ceq $item.removed } | Select-Object -First 1
    foreach($key in 'ttsZh','ttsJa','qqTtsZh','qqTtsJa'){
        if($report.changes.$key){$changes[$key]=$report.changes.$key}
        if($report.$key -cne $item.removed){continue}
        $lang=if($key -like '*Ja'){'ja'}else{'zh'}
        if($remaining -and (!$remaining.language -or $remaining.language -eq $lang)){continue}
        $from=if($changes[$key]){$changes[$key].from}else{$report.$key}
        $next=Get-FirstVoice $item.voices $lang
        $report.$key=[string]$next.id
        $changes[$key]=@{from=$from;to=$report.$key}
        $updated=$true
    }
    if($updated){
        $report|Add-Member -MemberType NoteProperty -Name changes -Value $changes -Force
        Save-Login $report $file
    }
}
function Get-VoiceUsageNotice([string]$voiceId,[bool]$confirm=$false,[string]$retainedLanguage=''){
    $used=@()
    $unknown=$false
    $talking=$false
    $zh=$false
    $ja=$false
    foreach($entry in $script:book){
        $slot=$script:slots[$entry.id]
        $report=$slot.report
        if($null -eq $report.ttsJa){
            $homeDir=Get-CompanionHome $entry.id
            try{
                $report=Read-Login (Join-Path $homeDir 'voice-usage.dpapi')
                if(!$report -and [IO.File]::Exists((Join-Path $homeDir 'memory-key.dpapi'))){$unknown=$true}
            }catch{$unknown=$true;continue}
        }
        $targets=@()
        if($retainedLanguage -ne 'zh' -and $report.ttsZh -ceq $voiceId){$targets+='中文通话';$zh=$true}
        if($retainedLanguage -ne 'ja' -and $report.ttsJa -ceq $voiceId){$targets+='日语通话';$ja=$true}
        if($targets.Count -and $slot.live.phase -in @('connecting','active')){$talking=$true}
        if($retainedLanguage -ne 'zh' -and $report.qqTtsZh -ceq $voiceId){$targets+='QQ 中文';$zh=$true}
        if($retainedLanguage -ne 'ja' -and $report.qqTtsJa -ceq $voiceId){$targets+='QQ 日语';$ja=$true}
        if($targets.Count){$used+="「$($entry.name)」"+'（'+($targets -join '、')+'）'}
    }
    $lines=@()
    if($used.Count){
        $lines+=($used -join '、')+'正在使用这条声线。'
        if($confirm){
            $voices=$script:slots[$script:activeId].menu.voices
            $replacements=[ordered]@{}
            if($zh){$replacements['中文']=Get-FirstVoice $voices 'zh' $voiceId}
            if($ja){$replacements['日语']=Get-FirstVoice $voices 'ja' $voiceId}
            if($zh -and $ja -and $replacements['中文'].id -ceq $replacements['日语'].id){
                $replacements=[ordered]@{'中文和日语'=$replacements['中文']}
            }
            foreach($label in $replacements.Keys){
                $next=$replacements[$label]
                if($next){$lines+=$label+'改用「'+$next.name+'」。'}
                else{$lines+=$label+'暂无其他声线，相关 QQ 回复暂用文字。'}
            }
            if($talking){$lines+='已接通的电话沿用当前声音。'}
        }
    }
    if($unknown){$lines+='部分伙伴的选择暂时无法核对。'}
    return ($lines -join [Environment]::NewLine)
}
function Receive-CompanionEvent($slot,$item){
    $selected=$slot.id -ceq $script:activeId
    $type=$item.type
    # Cache only the display state necessary to reattach the panel. A memory
    # result, a credential or a one-time studio URL is never replayed.
    switch($type){
        'groupRelay' {Receive-GroupEvent $slot $item;return}
        'groupStatus' {Receive-GroupEvent $slot $item;return}
        'speechHost' {Start-SpeechHost;return}
        'binding' {Accept-CompanionBinding $slot $item.login;return}
        'vault' {
            try{
                if(!$slot.appId -or $slot.appId -cne $item.login.appId -or !$item.login.userOpenid){throw 'identity'}
                Save-Login $item.login (Get-CompanionLoginPath $slot.id)
                $slot.owner=$item.login.userOpenid
                $slot.scanning=$false
            }catch{if($selected){Show-Feedback '无法保存当前伙伴的 QQ 绑定。' $true}}
            return
        }
        'nativeMenu' {
            $slot.nativeMenu=$item
            if($selected){Set-NativeMenu $item}
            return
        }
        'nativeResult' {if($selected){Receive-NativeResult $item};return}
        'nativeProgress' {if($selected){Receive-NativeProgress $item};return}
        'auditionResult' {if($selected){Receive-Audition $item};return}
        'importResult' {if($selected){Receive-FileImport $item};return}
        'voiceMenu' {
            if($slot.menu){
                $slot.menu.voices=$item.voices
                $slot.menu.hiddenVoices=$item.hiddenVoices
                $slot.menu.voiceRevision=$item.voiceRevision
                if($selected){Set-CallChoices $slot.menu}
            }
            if($item.changed){
                # Each worker reloads the same files with its own revision.
                # A reload notification must never broadcast another reload.
                $reload=ConvertTo-BridgeLine @{type='refreshVoices';removed=$item.removed}
                if($item.removed){
                    foreach($entry in $script:book){
                        if($entry.id -ceq $slot.id -or $script:slots[$entry.id].report){continue}
                        try{Save-PausedVoiceChanges $entry $item}catch{Show-Feedback '部分暂停中的伙伴未能同步声线，请在启动后检查。' $true}
                    }
                }
                foreach($peer in $script:slots.Values){
                    if($peer.id -ceq $slot.id -or !$peer.worker){continue}
                    try{
                        $peer.worker.StandardInput.WriteLine($reload)
                        $peer.worker.StandardInput.Flush()
                    }catch{}
                }
            }
            return
        }
        'memoryResult' {if($selected){Receive-State $item};return}
        'avatarStudio' {if($selected){Receive-State $item};return}
        'preferenceError' {if($selected){Receive-State $item};return}
        'inviteDeclined' {$slot.pendingCall=$false;return}
        'desktopDeclined' {
            $slot.pendingCall=$false
            if($item.wake -or $item.pet){Receive-PetCall $slot $item;return}
            if($selected){Receive-State $item};return
        }
        'callMenu' {$slot.menu=$item}
        'rvcMenu' {if($slot.menu){$slot.menu.rvc=$item.rvc}}
        'liveStatus' {
            $slot.pendingCall=$false
            $slot.live=$item
            if($item.wake -or $item.pet){Receive-PetCall $slot $item}
            if($item.desktop -and $item.localUrl){
                if($selected){Receive-State $item}
                $item.localUrl=$null
                return
            }
            if($item.phase -in @('opening','idle')){$slot.delivery=$null}
        }
        'liveDelivery' {$slot.delivery=$item}
        'qqSpeech' {$slot.speech=$item}
        'biliState' {$slot.bili=$item}
        'phoneTunnel' {
            if($item.result -in @('ready','saved','cleared') -or $item.mode -eq 'unavailable'){$slot.phone=$item}
        }
        'sources' {$slot.sources=$item}
        'preferences' {$slot.report=$item}
        default {
            if($null -ne $item.calls){$slot.report=$item}
            $slot.phase=$type
            $slot.last=$item
            if($type -in $script:needsConnection){$slot.sources=$null;$slot.report=$null;$slot.pendingCall=$false}
        }
    }
    if($item.qqState -eq 'online'){$slot.groupOffline=$false}
    if($item.qqState -or $type -in $script:needsConnection){Update-GroupControls}
    if($null -ne $item.ttsJa -and $null -ne $item.ttsZh){Save-VoiceUsage $slot $item}
    if($selected){Receive-State $item}
    else{Write-State $script:state}
    if($script:tab -eq 'Companions'){Update-CompanionList}
}
function Read-CompanionWorkers {
    foreach($slot in @($script:slots.Values)){
        try{
            for($i=0;$i -lt 12 -and $slot.read -and $slot.read.IsCompleted;$i++){
                $line=$slot.read.Result
                if($null -eq $line){
                    $slot.read=$null
                    if($slot.phase -notin @('noKey','badLogin','blocked','failed','badScan','duplicateBot','badVault','invalidProfile')){
                        Receive-CompanionEvent $slot @{type='disconnected'}
                    }
                    break
                }
                $slot.read=$slot.worker.StandardOutput.ReadLineAsync()
                Receive-CompanionEvent $slot ($line|ConvertFrom-Json)
                $line=$null
            }
        }catch{
            Stop-CompanionWorker $slot.id
            $failed=@{id=$slot.id};$script:slots[$slot.id]=$failed
            Set-CompanionPhase $failed 'failed'
        }
    }
}

function Set-ActiveCompanion([string]$id){
    $entry=Get-Companion $id
    if(!$entry){throw 'missing profile'}
    $script:activeId=$id
    $script:subscriptionCall=$entry.callSource -eq 'subscription'
    $script:localAsrCall=$entry.localAsr
    $script:localAsrLabel=switch($entry.callSource){'deepseek'{'DeepSeek'}'api'{'OpenAI API'}'custom'{'兼容接口'}default{'订阅'}}
    $script:vault=Get-CompanionLoginPath $id
    $uiArt.Source=if($id -eq 'astra' -and $entry.name -ceq 'Astra'){$script:primaryArt}else{$null}
    $uiWordmark.Text=$entry.name
    $uiWordmark.ToolTip=$entry.name
    $sub=$entry.chatSource -eq 'subscription'
    $uiChatModelName.Text=if($sub -and $entry.subscriptionChatModel){$entry.subscriptionChatModel}
        elseif($sub){'ChatGPT 订阅'}elseif($entry.chatSource -eq 'deepseek'){$entry.deepseekChatModel}
        elseif($entry.chatSource -eq 'custom'){$entry.customModel}
        elseif($entry.model -eq 'gpt-6.3-astra'){'GPT-6.3 Astra'}else{$entry.model}
    $uiChatModelName.ToolTip=if($sub -and $entry.subscriptionChatModel){'ChatGPT 订阅 · '+$entry.subscriptionChatModel}else{$uiChatModelName.Text}
    $uiCompanionHubLabel.Text=if($script:book.Count -gt 1){"伙伴管理 · $($script:book.Count)"}else{'伙伴管理'}
    $uiMemoryReplyLabelText.Text=$entry.name
    $window.Title='DragonBot · '+$entry.name
    if($script:petReady){Sync-PetControls}
}
function Select-InitialCompanion([string]$preferred=''){
    # A one-time return to the open companion must not change the next launch.
    if($preferred){
        $match=Get-Companion $preferred
        if($match.enabled){Set-ActiveCompanion $match.id;return}
    }
    $enabled=@($script:book|Where-Object {$_.enabled})
    $chosen=$enabled|Where-Object {
        $sources=@($_.chatSource,$_.callSource,(Get-AuxSource $_))
        ('deepseek' -notin $sources -or (Get-DeepSeekKeyFor $_)) -and
          ($_.chatSource -ne 'api' -or $_.callSource -ne 'api' -or (Get-OpenAIKeyFor $_))
    }|Select-Object -First 1
    if(!$chosen){$chosen=if($enabled.Count){$enabled[0]}else{$script:book[0]}}
    Set-ActiveCompanion $chosen.id
}
function Show-CompanionPanel([string]$id,[bool]$restart=$false){
    if($script:nativeRequest -or $script:pendingUpdate -or $script:phoneAction -or $script:pendingDesktop -or $script:memoryFlight -or $script:importPanel){
        Show-Feedback '正在处理上一项操作，请稍后切换。' $true
        return
    }
    Show-View 'Home'
    if($script:tab -ne 'Home'){return}
    Set-ActiveCompanion $id
    $slot=$script:slots[$id]
    if($restart -or !$slot){
        Invoke-Start $false
        return
    }
    # Reattach to the running process. A switch never disconnects other bots
    # or opens an old call link again.
    $script:replaying=$true
    try{
        Initialize-BridgeDisplay
        $script:worker=$slot.worker
        if($slot.menu){Receive-State $slot.menu}
        if($slot.nativeMenu){Set-NativeMenu $slot.nativeMenu}
        if($slot.phone){Receive-State $slot.phone}
        if($slot.report){
            $snapshot=$slot.report.psobject.Copy()
            $snapshot.type=if($slot.phase -in $script:needsConnection){'online'}else{$slot.phase}
            Receive-State $snapshot
        }
        if(!$slot.report -or $slot.phase -in $script:needsConnection){
            if($slot.last -and $slot.last.type -ne 'loading'){Receive-State $slot.last}
        }
        foreach($part in @($slot.bili,$slot.sources,$slot.speech,$slot.live,$slot.delivery)){
            if($part){Receive-State $part}
        }
        Write-State $script:state
    }finally{$script:replaying=$false}
}
function Get-CompanionStatus($entry){
    $slot=$script:slots[$entry.id]
    $label=if(!$entry.enabled){'已暂停'}
        elseif($slot.live.phase -eq 'active'){'通话中'}
        elseif($slot.live.phase -in @('opening','ready','connecting')){'通话邀请'}
        elseif($slot.phase -in @('qr','pair','refresh','binding','chooseBot')){'绑定中'}
        elseif($slot.phase -eq 'noKey'){'待配密钥'}
        elseif($slot.phase -in @('loading','connecting','retry')){'连接中'}
        elseif(!$slot -or $slot.phase -in $script:needsConnection){'未连接'}
        elseif($slot.phase -in $script:working){'回复中'}
        elseif($slot.report.qqState -eq 'unbound'){'已就绪'}
        elseif($slot.report.qqState -eq 'paused'){'QQ 已暂停'}
        elseif($slot.phase -eq 'local'){'QQ 离线'}
        else{'QQ 在线'}
    $color=if($label -in @('通话中','回复中','已就绪','QQ 在线','通话邀请')){'#18AC83'}elseif($label -in @('已暂停','QQ 已暂停')){'#999BB5'}else{'#CA9133'}
    if($entry.id -eq $script:activeId){$label+=' · 当前'}
    return [pscustomobject]@{Id=$entry.id;Title=$entry.name;Status=$label;Color=$color}
}
function Update-CompanionList {
    $before=$script:profileSync
    $script:profileSync=$true
    try{
        $rows=@(foreach($entry in $script:book){Get-CompanionStatus $entry})
        $same=$rows.Count -eq $uiCompanionList.Items.Count
        $index=-1
        for($i=0;$i -lt $rows.Count;$i++){
            $row=$rows[$i]
            if($row.id -eq $script:profilePanel){$index=$i}
            if($same){
                $existing=$uiCompanionList.Items[$i]
                if($row.Status -ne $existing.Status -or $row.Title -cne $existing.Title -or $row.Id -cne $existing.Id){$same=$false}
            }
        }
        if(!$same){
            $uiCompanionList.Items.Clear()
            foreach($row in $rows){[void]$uiCompanionList.Items.Add($row)}
        }
        $uiCompanionList.SelectedIndex=$index
        $uiCompanionWhale.Visibility=if($script:bookFault -or '大肥鱼' -in $script:book.name){'Collapsed'}else{'Visible'}
        $uiCompanionCount.Text="我的伙伴 · $($rows.Count)"
    }finally{$script:profileSync=$before}
}
