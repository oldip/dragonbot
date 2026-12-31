# Exercise the actual XAML, selectors, hint updates and save handlers. Everything
# below uses synthetic profiles and a fake login result. No tray, vault, QQ or CLI.
$ErrorActionPreference='Stop'
$repo=(Get-Location).Path
$dir=Join-Path $repo 'tests\fixture-only'
$localRoot=$dir
. ([ScriptBlock]::Create([IO.File]::ReadAllText((Join-Path $repo 'tests\support\native-panel.ps1'))))
. ([ScriptBlock]::Create([IO.File]::ReadAllText((Join-Path $root 'memory-editor.ps1'))))
. ([ScriptBlock]::Create([IO.File]::ReadAllText((Join-Path $root 'companions.ps1'))))
. ([ScriptBlock]::Create([IO.File]::ReadAllText((Join-Path $root 'companion-editor.ps1'))))
function Invoke-LocalCompanionCheck($request){
    if($request.action -eq 'avatars'){return @{models=@()}}
    if($request.action -ne 'validate' -or $request.profile.ContainsKey('openaiKey') -or
        $request.profile.ContainsKey('deepseekKey') -or
        $request.profile.ContainsKey('customKey')){throw 'validation'}
    return @{ok=$true;endpoint=$(if($request.profile.customEndpoint){$request.profile.customEndpoint}else{$request.profile.endpoint})}
}
function Get-LocalDeepSeekKey {return 'local-fixture'}
function Confirm-ProviderSwitch {return $true}
function Start-CompanionHelper($request){
    if($request.action -eq 'subscription'){
        if($request.Count -ne 1){throw 'extra login data'}
        $script:checks++
        return @{task=@{IsCompleted=!$script:holdLookups;Result=$script:subscriptionReply};until=[datetime]::UtcNow.AddSeconds(30)}
    }
    if($request.protocol -eq 'deepseek'){
        if($request.credential -notin @('local-fixture','separate-fixture') -or $request.endpoint){$script:credentialError=$true}
        $script:deepRequests++
        return @{task=@{IsCompleted=$true;Result='{"models":[{"id":"deepseek-flash","label":"DeepSeek Flash","images":true},{"id":"deepseek-v4-pro","label":"DeepSeek V4 Pro","images":false}]}'}}
    }
    $script:catalogRequests++
    if($script:holdLookups){
        if($request.action -ne 'models' -or $request.credential -cne 'stored-primary'){throw 'wrong API credential'}
        return @{task=@{IsCompleted=$false;Result='{"ids":["only-api"],"chatCount":1}'};until=[datetime]::UtcNow.AddSeconds(30)}
    }
    if($request.protocol -ne 'openai' -or $request.credential -cne 'stored-primary'){$script:credentialError=$true}
    return @{task=@{IsCompleted=$true;Result='{"ids":["example-model","gpt-6-luna"],"chatCount":2}'}}
}
function Save-Login($data,$target){$script:lastSaved=$data}
function Show-CompanionPanel([string]$id,[bool]$restart=$false){
    if(!$restart){throw 'stale'}
    Set-ActiveCompanion $id
    Update-LiveButtons
}
function Show-Feedback {}
# The offline window is never shown, so IsVisible is false even for an
# orphaned card. Check the visual tree as well as the selected route.
foreach($part in @($uiRvcModel,$uiRvcIndex,$uiRvcIndexRate,$uiRvcPitch,$uiRvcFoot)){
    if(!$part -or !$uiRvcSection.IsAncestorOf($part)){throw "RVC control outside its section: $($part.Name)"}
}
function Assert-RvcControls([string]$expected){
    foreach($part in @($uiRvcSection,$uiSoundVc)){
        if($part.Visibility -ne $expected){throw "Expected $($part.Name) to be $expected"}
    }
    if($expected -eq 'Collapsed' -and $uiCenterRvcGroup.Visibility -ne 'Collapsed'){throw 'RVC picker leaked into a non-native call'}
}
$script:checks=0;$script:catalogRequests=0
Reset-SubscriptionCatalog
if($script:checks){throw 'tray switch opened a closed editor'}
$script:subscriptionReply='{"ok":true,"realtime":true,"defaultModel":"chat-a","models":[{"id":"chat-a","label":"Chat A","images":true,"window":272000,"maxWindow":872000,"efforts":["low","medium","high","ultra"]},{"id":"call-b","label":"Call B","images":true,"window":500000,"maxWindow":872000,"efforts":["low","medium"]},{"id":"text-c","label":"Text C","images":false}]}'
$primary=New-CompanionRecord 'astra' 'Astra'
$primary.useEnv=$false
$primary.openaiKey='stored-primary'
$primary.model='example-model'
$primary.window=65000
$secondary=New-CompanionRecord ('a'*32) '小满'
$secondary.useEnv=$false
$script:book=@($primary,$secondary)
$script:stats.callSound='vc'
Set-ActiveCompanion 'astra'
Open-CompanionEditor 'astra' $true
Complete-CompanionLookup
foreach($field in $script:fields.Values){
    if($field.source.SelectedValue -ne 'openai' -or $field.source.Items.Count -ne 4){throw 'default selection'}
}
if($uiCompanionChatEffort.SelectedIndex -ne 0 -or $uiCompanionAuxEffort.SelectedIndex -ne 0 -or
   $uiCompanionVoiceEffort.Visibility -ne 'Collapsed' -or $uiCompanionVoiceModel.Text -ne 'gpt-live-1.2'){throw 'API defaults'}
$uiCompanionChatSource.SelectedValue='subscription'
$uiCompanionCallSource.SelectedValue='subscription'
$uiCompanionAuxSource.SelectedValue='subscription'
if(!$script:profileDirty -or $uiCompanionChatEdit.Visibility -ne 'Collapsed' -or
   $uiCompanionChatChoice.Visibility -ne 'Visible' -or $uiCompanionOpenCredentials.Visibility -ne 'Collapsed'){throw 'visibility'}
Complete-CompanionLookup
if($script:checks -ne 1 -or $uiCompanionCatalogHint.Text -notlike '*支持实时语音*'){throw 'check'}
if($uiCompanionChatChoice.Items.Count -ne 4 -or $uiCompanionAuxChoice.Items.Count -ne 4 -or
   $uiCompanionVoiceChoice.Items.Count -ne 5 -or $uiCompanionVoiceChoice.SelectedValue -ne '@live' -or
   $uiCompanionChatChoice.SelectedIndex -ne 0 -or $uiCompanionAuxChoice.SelectedIndex -ne 0){throw 'subscription catalog'}
if($uiCompanionChatEffort.SelectedValue -ne 'low' -or $uiCompanionAuxEffort.SelectedValue -ne 'low' -or
   $uiCompanionWindowTip.Text -notlike '*272*' -or $uiCompanionWindow.Text -or
   $uiCompanionWindowLine.Visibility -ne 'Visible'){throw 'subscription defaults'}
$uiCompanionChatChoice.SelectedValue='call-b'
if($uiCompanionChatChoice.SelectedItem.Info.window -ne 500000 -or $uiCompanionChatEffort.Items.Count -ne 2){throw 'model change'}
$uiCompanionChatChoice.SelectedValue='chat-a'
$uiCompanionAuxChoice.SelectedValue='call-b'
if($uiCompanionChatEffort.Items.Count -ne 4 -or $uiCompanionAuxEffort.Items.Count -ne 2){throw 'per-model choices'}
$uiCompanionChatEffort.SelectedValue='ultra'
$uiCompanionAuxEffort.SelectedValue='medium'
$uiCompanionChatChoice.SelectedValue='call-b'
if(!$uiCompanionChatEffort.SelectedItem.Unavailable){throw 'incompatible level was silently replaced'}
Invoke-Button $uiCompanionSave
if($script:lastSaved){throw 'saved an unsupported effort'}
$uiCompanionChatChoice.SelectedValue='chat-a'
foreach($bad in @('0','8191','-10000','872001','900000000000000','three')){
    $uiCompanionWindow.Text=$bad
    Invoke-Button $uiCompanionSave
    if($script:lastSaved){throw 'saved a bad budget'}
}
Invoke-Button $uiCompanionWindowAuto
if($uiCompanionWindow.Text -or $uiCompanionWindowAuto.IsEnabled){throw 'automatic reset'}
$uiCompanionWindow.Text='426000'
Invoke-Button $uiCompanionFetch
Complete-CompanionLookup
if($script:checks -ne 2 -or $uiCompanionChatChoice.SelectedValue -ne 'chat-a' -or
   $uiCompanionAuxChoice.SelectedValue -ne 'call-b'){throw 'refresh changed draft'}
Invoke-Button $uiCompanionSave
$stored=Get-Companion 'astra'
if($stored.subscriptionChatModel -cne 'chat-a' -or $stored.subscriptionCallModel -cne 'call-b'){throw 'subscription models not saved'}
if($stored.subscriptionChatEffort -ne 'ultra' -or $stored.subscriptionCallEffort -ne 'medium' -or
    $stored.subscriptionWindow -ne 426000 -or $stored.apiChatEffort -or $stored.apiCallEffort){throw 'effort or budget lost'}
if($stored.openaiKey -cne 'stored-primary' -or $stored.model -cne 'example-model' -or
   $stored.window -ne 65000 -or $stored.chatSource -cne 'subscription' -or $stored.callSource -cne 'subscription'){
    throw 'hidden fields modified'
}
if(!$script:subscriptionCall -or $uiSoundVc.Visibility -ne 'Collapsed' -or
   $uiNativeSettings.Visibility -ne 'Collapsed' -or $uiCenterListen.Visibility -ne 'Collapsed' -or
   $uiCenterVoice.IsEnabled -or $uiCenterVoice.SelectedValue -ne 'subscription' -or
   $uiNativeDesignOpen.IsEnabled -or $script:stats.callSound -ne 'vc'){throw 'native subscription controls'}
if($uiSubscriptionSightOptions.Visibility -ne 'Visible'){throw 'missing subscription picture options'}
Assert-RvcControls 'Collapsed'
if($uiAsrSettings.Visibility -ne 'Collapsed'){throw 'local speech recognition in realtime subscription'}
$script:rvcRanges=@{}
$script:timeRanges=@{
    sightActive=@{min=1;max=300;decimals=1};sightIdle=@{min=1;max=300;decimals=1};topicQuiet=@{min=1;max=300}
    sightCameraEdge=@{min=320;max=1728;unit='像素'};sightScreenEdge=@{min=320;max=1728;unit='像素'}
}
$script:stats.sightActive=2.5
$script:stats.sightIdle=6
$script:stats.sightCameraEdge=720
$script:stats.sightScreenEdge=1728
$script:stats.topicQuiet=6
# Measure a narrow card with the focused range visible, without showing a window.
foreach($field in $uiSightActive,$uiSightIdle,$uiSightCameraEdge,$uiSightScreenEdge){
    if(!$uiSubscriptionSightOptions.IsAncestorOf($field)){throw 'sight control outside its section'}
    $range=$script:timeRanges[$field.Tag]
    $field.Text=[string](Get-EditorValue $field.Tag)
    [Windows.Automation.AutomationProperties]::SetHelpText($field,"$($range.min)–$($range.max)")
    [void]$field.ApplyTemplate()
    $unit=if($range.unit){$range.unit}else{'秒'}
    if($field.Template.FindName('Unit',$field).Text -ne $unit){throw "wrong unit on $($field.Name)"}
    $field.Template.FindName('Range',$field).Visibility='Visible'
}
$uiSubscriptionSightOptions.Measure([Windows.Size]::new(460,[double]::PositiveInfinity))
$uiSubscriptionSightOptions.Arrange([Windows.Rect]::new(0,0,460,$uiSubscriptionSightOptions.DesiredSize.Height))
foreach($field in $uiSightCameraEdge,$uiSightScreenEdge){
    if($field.Template.FindName('PART_ContentHost',$field).ActualWidth -lt 45){throw 'sight size clipped'}
}
$uiSightCameraEdge.Text='１７２８'
Save-CallNumber $uiSightCameraEdge
$uiSightScreenEdge.Text='320'
Save-CallNumber $uiSightScreenEdge
foreach($field in $uiSightCameraEdge,$uiSightScreenEdge){
    foreach($bad in '319','1729','1080.5','720px',''){
        $field.Text=$bad
        Save-CallNumber $field
        if($uiSightCameraEdge.Text -ne '1728' -or $uiSightScreenEdge.Text -ne '320'){throw 'sight size not restored'}
    }
}
if($script:stats.sightCameraEdge -ne 1728 -or $script:stats.sightScreenEdge -ne 320 -or
   $script:stats.sightActive -ne 2.5 -or $script:stats.sightIdle -ne 6){throw 'sight sizes and timing must save separately'}
foreach($value in '2','2.3','１．５'){
    $uiSightActive.Text=$value
    Save-CallNumber $uiSightActive
    if($script:stats.sightActive -ne [double]$value.Normalize([Text.NormalizationForm]::FormKC)){throw 'decimal interval not saved'}
}
$uiSightIdle.Text='300'
Save-CallNumber $uiSightIdle
foreach($value in '1.05','0','301','1e1','1,5','1.',''){
    $uiSightActive.Text=$value
    Save-CallNumber $uiSightActive
    if($uiSightActive.Text -ne '1.5' -or $script:stats.sightActive -ne 1.5 -or $script:stats.sightIdle -ne 300){throw 'invalid interval accepted'}
}
$uiTopicQuiet.Text='6.3'
Save-CallNumber $uiTopicQuiet
if($uiTopicQuiet.Text -ne '6' -or $script:stats.topicQuiet -ne 6){throw 'integer input accepted fractions'}
$before=$script:catalogRequests
Open-CompanionEditor 'astra' $true
Request-CompanionModels $true
Complete-CompanionLookup
if($script:profileDirty -or $uiCompanionChatChoice.SelectedValue -ne 'chat-a' -or
   $uiCompanionAuxChoice.SelectedValue -ne 'call-b'){throw 'login check lost settings or dirtied profile'}
if($uiCompanionChatEffort.SelectedValue -ne 'ultra' -or $uiCompanionAuxEffort.SelectedValue -ne 'medium' -or
    $uiCompanionWindow.Text -ne '426000'){throw 'did not restore subscription preferences'}

# Changing the shared Codex route must invalidate A before B replies, including
# model metadata behind the automatic choices. Keep explicit choices as drafts.
$hostA=$script:subscriptionReply
$script:codexRemote=$true
$script:holdLookups=$true
$script:subscriptionReply='{"ok":false,"reason":"connection"}'
Reset-SubscriptionCatalog
if(!$script:catalogs.subscription.job -or $script:catalogs.subscription.rows.Count -or
   $uiCompanionCatalogHint.Text -match 'chat-a' -or $script:profileDirty){throw 'switch did not immediately reset the catalog'}
if($uiCompanionChatChoice.Items.Count -ne 2 -or $uiCompanionVoiceChoice.Items.Count -ne 2 -or
   $uiCompanionAuxChoice.Items.Count -ne 2 -or $uiCompanionChatChoice.SelectedItem.Info -or
   !$uiCompanionChatChoice.SelectedItem.Unavailable -or $uiCompanionChatChoice.Items[0].Hint -match 'chat-a' -or
   $uiCompanionChatEffort.IsEnabled -or $uiCompanionChatEffort.Items.Count -ne 1 -or
   $uiCompanionWindowTip.Text -match '272' -or $uiCompanionWindowHint.Text -match '872'){throw 'stale local models or capabilities'}
$script:catalogs.subscription.job.task.IsCompleted=$true
Complete-CompanionLookup
if($uiCompanionCatalogHint.Text -notmatch 'SSH' -or $uiCompanionChatChoice.SelectedValue -cne 'chat-a' -or
   $uiCompanionAuxChoice.SelectedValue -cne 'call-b' -or $script:profileDirty){throw 'failed route lost saved selections'}
$copy=$stored.PSObject.Copy()
if(!(Save-RouteSettings $copy) -or $copy.subscriptionChatModel -cne 'chat-a' -or $copy.subscriptionChatEffort -ne 'ultra' -or
   $copy.subscriptionWindow -ne 426000 -or $copy.subscriptionCallModel -cne 'call-b' -or
   $copy.subscriptionCallEffort -ne 'medium'){throw 'unrelated save replaced unavailable preferences'}
$script:holdLookups=$false
$script:subscriptionReply='{"ok":true,"models":[]}'
Invoke-Button $uiCompanionFetch
Complete-CompanionLookup
if($script:catalogs.subscription.loaded -or $uiCompanionCatalogHint.Text -notmatch '未返回可用模型'){throw 'empty remote catalog reported success'}
$script:subscriptionReply='{"ok":true,"defaultModel":"only-b","models":[{"id":"only-b","label":"Remote B","window":32000,"maxWindow":64000,"efforts":["low","medium"]}]}'
Invoke-Button $uiCompanionFetch
Complete-CompanionLookup
if($script:profileDirty -or !$uiCompanionChatChoice.SelectedItem.Unavailable -or
   $uiCompanionChatChoice.Items[0].Info.window -ne 32000 -or 'text-c' -in $uiCompanionChatChoice.Items.Id){throw 'remote catalog reused local metadata'}
# The same ID may also have different limits on B. Flag the mismatch without
# changing a saved level or budget when saving another field.
$script:subscriptionReply='{"ok":true,"defaultModel":"only-b","models":[{"id":"only-b","label":"Remote B","window":32000,"maxWindow":64000,"efforts":["low","medium"]},{"id":"chat-a","label":"Remote A","window":16000,"maxWindow":32000,"efforts":["low"]}]}'
Invoke-Button $uiCompanionFetch
Complete-CompanionLookup
if(!$uiCompanionChatEffort.SelectedItem.Unavailable -or $uiCompanionChatEffort.Items.Count -ne 2 -or
   $uiCompanionWindowHint.Text -notmatch '32' -or $uiCompanionWindowTip.Text -notmatch '16'){throw 'reused capabilities for same model ID'}
$copy=$stored.PSObject.Copy()
if(!(Save-RouteSettings $copy) -or $copy.subscriptionChatEffort -ne 'ultra' -or $copy.subscriptionWindow -ne 426000){throw 'lost prior settings on smaller remote catalog'}
$uiCompanionChatChoice.SelectedValue='only-b'
if(!$uiCompanionChatEffort.IsEnabled -or !$uiCompanionChatEffort.SelectedItem.Unavailable -or
   $uiCompanionWindowHint.Text -notmatch '64'){throw 'wrong remote budget or reasoning levels'}
$uiCompanionChatEffort.SelectedValue='medium'
$uiCompanionWindow.Text='28000'
$uiCompanionVoiceChoice.SelectedValue='@default'
$script:holdLookups=$true
Invoke-Button $uiCompanionFetch
$staleRemote=$script:catalogs.subscription.job
$script:subscriptionReply=$hostA
$script:codexRemote=$false
Reset-SubscriptionCatalog
$staleRemote.task.IsCompleted=$true
Complete-CompanionLookup
if($script:catalogs.subscription.loaded -or !$script:catalogs.subscription.job){throw 'late remote catalog replaced the local request'}
$script:catalogs.subscription.job.task.IsCompleted=$true
Complete-CompanionLookup
if(!$script:profileDirty -or $uiCompanionChatChoice.SelectedValue -cne 'only-b' -or !$uiCompanionChatChoice.SelectedItem.Unavailable -or
   $uiCompanionChatEffort.SelectedValue -ne 'medium' -or $uiCompanionWindow.Text -ne '28000' -or
   $uiCompanionVoiceChoice.SelectedValue -ne '@default' -or $uiCompanionVoiceChoice.SelectedItem.Info.window -ne 272000){throw 'switch discarded a draft'}
$priorSave=$script:lastSaved
Invoke-Button $uiCompanionSave
if($script:lastSaved -ne $priorSave -or !$script:profileDirty){throw 'saved an unavailable draft model'}
$script:holdLookups=$false
Invoke-Button $uiCompanionCancel
Complete-CompanionLookup
if($script:profileDirty -or $uiCompanionChatChoice.SelectedValue -ne 'chat-a' -or
   $uiCompanionChatEffort.SelectedValue -ne 'ultra' -or $uiCompanionWindow.Text -ne '426000'){throw 'lost original choices after route switch'}

$script:subscriptionReply='{"ok":false,"reason":"login"}'
Invoke-Button $uiCompanionFetch
Complete-CompanionLookup
if($uiCompanionAuxChoice.SelectedValue -ne 'call-b' -or $script:profileDirty){throw 'login failure lost settings'}
$script:subscriptionReply='{"ok":true,"realtime":true,"models":[{"id":"chat-a","label":"Chat A","images":true}]}'
Invoke-Button $uiCompanionFetch
Complete-CompanionLookup
if($uiCompanionAuxChoice.SelectedValue -ne 'call-b' -or $uiCompanionAuxChoice.SelectedItem.Label -notlike '*列表外*' -or $script:profileDirty){throw 'unavailable choice lost'}
if($before -ne $script:catalogRequests){throw 'silent model fetch'}
$uiCompanionChatSource.SelectedValue='openai'
if($uiCompanionChatChoice.Visibility -ne 'Collapsed' -or $uiCompanionAuxChoice.Visibility -ne 'Visible'){throw 'subscription call alone'}
if($uiCompanionOpenCredentials.Visibility -ne 'Visible' -or $uiCompanionVoiceChoice.SelectedValue -ne '@live'){throw 'mixed chat'}
if($uiCompanionChatEffort.Visibility -ne 'Visible' -or $uiCompanionAuxEffort.SelectedValue -ne 'medium' -or
   $uiCompanionWindow.Text -ne '65000'){throw 'mixed API reasoning'}
$uiCompanionChatEffort.SelectedValue='high'
Invoke-Button $uiCompanionSave
if((Get-Companion).chatSource -cne 'api' -or (Get-Companion).callSource -cne 'subscription'){throw 'independent sources'}
Open-CompanionEditor 'astra' $true
$uiCompanionCallSource.SelectedValue='openai'
$uiCompanionAuxSource.SelectedValue='openai'
if($uiCompanionChatEffort.SelectedValue -ne 'high'){throw 'chat effort lost'}
$uiCompanionAuxEffort.SelectedValue='medium'
Invoke-Button $uiCompanionSave
if((Get-Companion).apiChatEffort -ne 'high' -or (Get-Companion).apiCallEffort -ne 'medium' -or
    (Get-Companion).subscriptionChatEffort -ne 'ultra' -or (Get-Companion).subscriptionCallEffort -ne 'medium' -or
    (Get-Companion).subscriptionWindow -ne 426000){throw 'lost independent preferences'}
if($script:subscriptionCall -or $uiNativeSettings.Visibility -ne 'Visible' -or
   !$uiSoundVc.IsChecked -or $uiSoundVc.Visibility -ne 'Visible' -or
   (Get-Companion).model -cne 'example-model' -or (Get-Companion).openaiKey -cne 'stored-primary'){throw 'lost API settings'}
if($uiSubscriptionSightOptions.Visibility -ne 'Collapsed'){throw 'subscription sight controls in API mode'}
Assert-RvcControls 'Visible'
if($uiCenterRvcGroup.Visibility -ne 'Visible'){throw 'saved API voice conversion picker was not restored'}
if((Get-Companion).subscriptionChatModel -ne 'chat-a' -or (Get-Companion).subscriptionCallModel -ne 'call-b' -or
    $uiCompanionAuxChoice.Visibility -ne 'Collapsed'){throw 'switch to API discarded subscription choices'}
Open-CompanionEditor $secondary.id $true
if($uiCompanionChatEffort.SelectedIndex -ne 0 -or $uiCompanionAuxEffort.SelectedIndex -ne 0){throw 'effort leaked across companions'}
$uiCompanionChatSource.SelectedValue='subscription'
Complete-CompanionLookup
if($uiCompanionAuxChoice.Visibility -ne 'Collapsed' -or $uiCompanionChatChoice.Visibility -ne 'Visible' -or
    $uiCompanionChatChoice.SelectedIndex -ne 0 -or $uiCompanionChatEffort.SelectedValue -ne 'low'){throw 'leaked selection'}
if($uiCompanionOpenCredentials.Visibility -ne 'Visible' -or $uiCompanionVoiceEdit.Visibility -ne 'Visible'){throw 'mixed voice'}
$uiCompanionCallSource.SelectedValue='subscription'
$uiCompanionAuxSource.SelectedValue='subscription'
Invoke-Button $uiCompanionSave
if((Get-Companion).id -cne $secondary.id -or (Get-Companion).openaiKey -or
   (Get-Companion).callSource -cne 'subscription' -or (Get-Companion 'astra').chatSource -cne 'api'){throw 'no key or isolation'}
if($script:worker.StandardInput.ToString()){throw 'unexpected voice command'}
Open-CompanionEditor $secondary.id $true
if($uiCompanionVoiceChoice.SelectedValue -ne '@live' -or (Get-Companion).localAsr){throw 'legacy subscription migration'}
Complete-CompanionLookup
$uiCompanionVoiceChoice.SelectedValue='chat-a'
$uiCompanionVoiceEffort.SelectedValue='high'
if($uiCompanionVoiceEffort.Visibility -ne 'Visible' -or $uiCompanionOpenCredentials.Visibility -ne 'Collapsed'){throw 'local call fields'}
Invoke-Button $uiCompanionSave
if(!(Get-Companion).localAsr -or !$script:localAsrCall -or !$script:subscriptionCall -or
    $uiSoundNative.Visibility -ne 'Collapsed' -or $uiSoundVc.Visibility -ne 'Collapsed' -or
    (!$uiSoundZh.IsChecked -and !$uiSoundJa.IsChecked) -or (Get-Companion 'astra').localAsr){throw 'local call controls'}
if($uiAsrSettings.Visibility -ne 'Visible'){throw 'missing speech recognition in local subscription'}
Assert-RvcControls 'Collapsed'
Open-CompanionEditor $secondary.id $true
if($uiCompanionVoiceChoice.SelectedValue -ne 'chat-a' -or $uiCompanionVoiceEffort.SelectedValue -ne 'high'){throw 'local call preference not restored'}
$uiCompanionChatSource.SelectedValue='openai'
if($uiCompanionVoiceChoice.Visibility -ne 'Visible' -or $uiCompanionChatChoice.Visibility -ne 'Collapsed'){throw 'mixed call only'}
$uiCompanionChatSource.SelectedValue='subscription'
if($uiCompanionVoiceChoice.SelectedValue -ne 'chat-a'){throw 'lost local route'}
$uiCompanionVoiceChoice.SelectedValue='@live'
Invoke-Button $uiCompanionSave
if((Get-Companion).localAsr -or $script:localAsrCall -or $uiSoundNative.Visibility -ne 'Visible' -or
    $uiAsrSettings.Visibility -ne 'Collapsed'){throw 'did not restore realtime'}
Open-CompanionEditor $secondary.id $true
Complete-CompanionLookup
$uiCompanionChatChoice.SelectedValue='chat-a'
if(!$script:profileDirty -or !$uiCompanionSave.IsEnabled){throw 'picker change should enable save'}
Invoke-Button $uiCompanionCancel
Complete-CompanionLookup
if($uiCompanionChatChoice.SelectedIndex -ne 0 -or $script:profileDirty){throw 'restore lost default'}

# Returning to a specific companion is a single launch choice only.
$other=Get-Companion $secondary.id
$other.avatar='silver'
Select-InitialCompanion
if($script:activeId -ne 'astra'){throw 'initial API selection'}
Select-InitialCompanion $other.id
if(!$script:subscriptionCall -or (Get-Companion).avatar -ne 'silver'){throw 'preview companion'}
$other.enabled=$false
Select-InitialCompanion $other.id
if($script:activeId -ne 'astra'){throw 'disabled companion selected'}
$other.enabled=$true
Select-InitialCompanion ('b'*32)
if($script:activeId -ne 'astra' -or (Get-Companion).avatar){throw 'invalid companion fallback'}

# Both lists may be in flight in a mixed profile. Completing one must not
# cancel the other. A delayed response cannot land in the next editor.
$script:holdLookups=$true
Open-CompanionEditor 'astra' $true
$uiCompanionCallSource.SelectedValue='subscription'
if(!$script:catalogs.openai.job -or !$script:catalogs.subscription.job){throw 'lookups should coexist'}
$script:catalogs.openai.job.task.IsCompleted=$true
Complete-CompanionLookup
if(!$script:catalogs.subscription.job -or $script:catalogs.openai.ids[0] -ne 'only-api'){throw 'lost subscription lookup'}
$script:catalogs.subscription.job.task.IsCompleted=$true
Complete-CompanionLookup
if($script:catalogs.openai.ids[0] -ne 'only-api' -or $uiCompanionVoiceChoice.Items[2].Id -ne 'chat-a'){throw 'catalog cross-over'}
Invoke-Button $uiCompanionFetch
$stale=$script:catalogs.subscription.job
Set-CompanionSection $false
Set-CompanionSection $true
if(!$script:catalogs.subscription.job -or $script:catalogs.subscription.job -eq $stale){throw 'cancelled refresh stuck'}
$script:subscriptionReply='{"ok":true,"realtime":true,"models":[{"id":"new","label":"New","images":true}]}'
Open-CompanionEditor $secondary.id $true
$stale.task.IsCompleted=$true
$script:catalogs.subscription.job.task.IsCompleted=$true
Complete-CompanionLookup
if($uiCompanionChatChoice.Items.Count -ne 2 -or $uiCompanionChatChoice.Items[1].Id -ne 'new' -or
   $uiCompanionAuxChoice.SelectedIndex -ne 0 -or $script:profileDirty){throw 'stale lookup touched second companion'}
# Pick three different providers and ensure that only the configured role changes.
$script:holdLookups=$false
$script:deepRequests=0
Open-CompanionEditor 'astra' $true
$uiCompanionChatSource.SelectedValue='deepseek'
$uiCompanionCallSource.SelectedValue='subscription'
$uiCompanionAuxSource.SelectedValue='openai'
Complete-CompanionLookup
$uiCompanionChatChoice.SelectedValue='deepseek-v4-pro'
$uiCompanionChatEffort.SelectedValue='max'
$uiCompanionWindow.Text='1048577'
$uiCompanionVoiceChoice.SelectedValue='new'
$uiCompanionVoiceEffort.SelectedValue='high'
$uiCompanionAuxModel.Text='gpt-6-luna'
$uiCompanionAuxEffort.SelectedValue='none'
$before=$script:lastSaved
Invoke-Button $uiCompanionSave
if($script:lastSaved -ne $before -or (Get-Companion 'astra').chatSource -ne 'api'){throw 'invalid DeepSeek budget changed settings'}
$uiCompanionWindow.Text='900000'
$uiCompanionChatSource.SelectedValue='openai'
if($uiCompanionModel.Text -ne 'example-model' -or $uiCompanionWindow.Text -ne '65000'){throw 'API draft not restored'}
$uiCompanionChatSource.SelectedValue='deepseek'
if($uiCompanionChatChoice.SelectedValue -ne 'deepseek-v4-pro' -or $uiCompanionChatEffort.SelectedValue -ne 'max' -or
    $uiCompanionWindow.Text -ne '900000' -or $uiCompanionAuxModel.Text -ne 'gpt-6-luna'){throw 'lost separate drafts'}
Invoke-Button $uiCompanionSave
$cfg=Get-Companion 'astra'
$p=Get-CompanionPublicSettings $cfg
if($p.chatSource -ne 'deepseek' -or $p.callSource -ne 'subscription' -or $p.auxSource -ne 'api' -or !$p.localAsr -or
    $p.model -ne 'deepseek-v4-pro' -or $p.voiceModel -ne 'new' -or $p.auxModel -ne 'gpt-6-luna' -or
    $p.apiChatEffort -ne 'max' -or $p.voiceEffort -ne 'high' -or $p.apiCallEffort -ne 'none'){throw 'mixed model routing'}
if($cfg.deepseekKey -or (Get-DeepSeekKeyFor $cfg) -ne 'local-fixture' -or $cfg.openaiKey -ne 'stored-primary'){throw 'shared secret copied into profile'}
if(($p|ConvertTo-Json -Compress) -match 'fixture|stored-primary|Key"'){throw 'public settings contained a credential'}
if($script:credentialError -or $script:deepRequests -ne 1){throw 'wrong catalog or credential'}
Open-CompanionEditor 'astra' $true
$uiCompanionCallSource.SelectedValue='deepseek'
$uiCompanionAuxSource.SelectedValue='deepseek'
Complete-CompanionLookup
if($script:deepRequests -ne 2 -or $uiCompanionDeepCredentials.Visibility -ne 'Visible' -or
    $uiCompanionOpenCredentials.Visibility -ne 'Collapsed'){throw 'should share a single model inventory and key'}
$uiCompanionDeepKey.Password='separate-fixture'
$uiCompanionVoiceChoice.SelectedValue='deepseek-v4-pro'
$uiCompanionVoiceEffort.SelectedValue='low'
$uiCompanionAuxChoice.SelectedValue='deepseek-flash'
$uiCompanionAuxEffort.SelectedValue='none'
Invoke-Button $uiCompanionSave
$cfg=Get-Companion 'astra'
if(!$script:localAsrCall -or $script:subscriptionCall -or $uiSoundNative.Visibility -ne 'Collapsed' -or
    $uiAsrSettings.Visibility -ne 'Visible' -or
    $uiSubscriptionSightOptions.Visibility -ne 'Visible' -or $uiNativeSettings.Visibility -ne 'Collapsed'){throw 'DeepSeek voice controls'}
Assert-RvcControls 'Collapsed'
if((Get-DeepSeekKeyFor $cfg) -ne 'separate-fixture' -or $cfg.deepseekVoiceEffort -ne 'low' -or $cfg.deepseekAuxEffort -ne 'none' -or
    $cfg.deepseekVoiceModel -ne 'deepseek-v4-pro' -or $cfg.deepseekAuxModel -ne 'deepseek-flash'){throw 'DeepSeek role choices'}
Open-CompanionEditor 'astra' $true
Complete-CompanionLookup
if($uiCompanionDeepKey.Password -or $uiCompanionOpenKey.Password){throw 'restored raw secret in UI'}
$uiCompanionDeepClear.IsChecked=$true
$uiCompanionCallSource.SelectedValue='openai'
$uiCompanionVoiceModel.Text='gpt-6-luna'
$uiCompanionVoiceEffort.SelectedValue='low'
$uiCompanionAuxSource.SelectedValue='custom'
$uiCompanionEndpoint.Text='http://localhost:11434/v1'
$uiCompanionAuxModel.Text='custom-vision'
$uiCompanionCustomKey.Password='custom-fixture'
Invoke-Button $uiCompanionSave
$cfg=Get-Companion 'astra'
$p=Get-CompanionPublicSettings $cfg
if($p.chatSource -ne 'deepseek' -or $p.callSource -ne 'api' -or !$p.localAsr -or $p.voiceModel -ne 'gpt-6-luna' -or
   $p.auxSource -ne 'custom' -or $p.customEndpoint -ne 'http://localhost:11434/v1' -or $p.auxModel -ne 'custom-vision' -or
   $p.customProtocol -ne 'responses' -or $cfg.deepseekKey -or $cfg.customKey -ne 'custom-fixture' -or
   $cfg.openaiKey -ne 'stored-primary' -or $script:credentialError){throw 'dedicated custom auxiliary'}
Open-CompanionEditor $secondary.id $true
if($uiCompanionDeepKey.Password -or $uiCompanionCustomKey.Password -or $uiCompanionChatSource.SelectedValue -ne 'subscription' -or
   $uiCompanionCallSource.SelectedValue -ne 'subscription' -or $uiCompanionAuxSource.SelectedValue -ne 'subscription'){throw 'cross-companion edits'}
# A user can configure only chat. No inactive OpenAI credential is required
# to save a working DeepSeek chat while leaving Live unconfigured.
Open-CompanionEditor '' $true
$uiCompanionUseEnv.IsChecked=$false
$uiCompanionName.Text='小霁'
$uiCompanionChatSource.SelectedValue='deepseek'
Complete-CompanionLookup
Invoke-Button $uiCompanionSave
$chatOnly=Get-Companion
if($chatOnly.name -ne '小霁' -or $chatOnly.chatSource -ne 'deepseek' -or
   $chatOnly.callSource -ne 'api' -or $chatOnly.openaiKey -or $chatOnly.deepseekKey){throw 'chat-only save'}
Open-CompanionEditor $chatOnly.id
$uiCompanionName.Text='小霁二号'
Invoke-Button $uiCompanionSave
if((Get-Companion).name -ne '小霁二号' -or (Get-Companion).callSource -ne 'api'){throw 'identity edit touched routes'}
Open-CompanionEditor $chatOnly.id
$uiCompanionApi.IsChecked=$true
Complete-CompanionLookup
if($uiCompanionApiForm.Visibility -ne 'Visible' -or $script:profileDirty){throw 'keyboard section selection'}
$uiCompanionIdentity.IsChecked=$true
if($uiCompanionApiForm.Visibility -ne 'Collapsed'){throw 'identity selection'}
Stop-CompanionLookup

# Exercise both prompt locations without using the installed local directory.
function Assert-PersonaFields([string]$chat,[string]$voice){
    if((Get-MemoryDraft $uiCompanionPersona.Text) -cne $chat -or
       (Get-MemoryDraft $uiCompanionVoiceStyle.Text) -cne $voice){throw 'wrong chat or voice persona in editor'}
    if($script:profileDirty -or $uiCompanionPersona.CanUndo -or $uiCompanionVoiceStyle.CanUndo){throw 'persona draft leaked across opens'}
}
function Assert-PromptButtons([string]$chat,[string]$voice){
    $visibility=if($chat){'Visible'}else{'Collapsed'}
    if($uiCompanionFile.Visibility -ne $visibility -or $uiCompanionVoiceFile.Visibility -ne $visibility -or
       [string]$uiCompanionFile.Tag -cne $chat -or [string]$uiCompanionVoiceFile.Tag -cne $voice){throw 'wrong source file buttons'}
}
function Save-PersonaFields([string]$chat,[string]$voice){
    $id=$script:profilePanel
    Invoke-Button $uiCompanionSave
    $saved=Get-Companion $id
    if(!$saved -or $script:profileDirty -or $saved.personality -cne $chat -or $saved.voiceStyle -cne $voice){throw 'incorrect persona overrides saved'}
    Open-CompanionEditor $id
}
$project=$repo
$fixture=Join-Path ([IO.Path]::GetTempPath()) ('astra-persona-'+[Guid]::NewGuid().ToString('N'))
$repo=$fixture
$localRoot=Join-Path $repo 'local'
try{
    [void][IO.Directory]::CreateDirectory((Join-Path $repo 'prompts'))
    [IO.File]::WriteAllText((Join-Path $repo 'prompts\人格设定.md'),'内置聊天')
    # File-based voice styles can exceed the editor's 2,400-character limit.
    $templateVoice='内置语音'+('啊'*2500)
    [IO.File]::WriteAllText((Join-Path $repo 'prompts\语音人格.md'),$templateVoice)
    Open-CompanionEditor 'astra'
    Assert-PersonaFields '内置聊天' $templateVoice
    Assert-PromptButtons '人格设定.md' '语音人格.md'
    if([IO.Directory]::Exists($localRoot)){throw 'preview created a personal copy'}
    [void][IO.Directory]::CreateDirectory((Join-Path $localRoot 'prompts'))
    $chatFile=Join-Path $localRoot 'prompts\人格设定.md'
    $voiceFile=Join-Path $localRoot 'prompts\语音人格.md'
    [IO.File]::WriteAllText($chatFile,"个人聊天`r`n第二行")
    Open-CompanionEditor 'astra'
    Assert-PersonaFields "个人聊天`n第二行" $templateVoice
    [IO.File]::WriteAllText($voiceFile,'个人语音')
    Open-CompanionEditor 'astra'
    Assert-PersonaFields "个人聊天`n第二行" '个人语音'
    $uiCompanionGreeting.Text='你好，银龙。'
    if(!(Test-GreetingOnlyEdit)){throw 'file previews blocked a greeting-only edit'}
    Save-PersonaFields '' ''
    if($script:activeId -ne $chatOnly.id -or (Get-Companion 'astra').greeting -cne '你好，银龙。'){throw 'greeting restarted Astra'}
    # Changes on disk after opening must not turn the old preview into a saved override.
    [IO.File]::WriteAllText($chatFile,'更新后的聊天')
    $uiCompanionAvatar.SelectedValue='off'
    Save-PersonaFields '' ''
    if((Get-Companion 'astra').avatar -ne 'off'){throw 'unrelated setting was not saved'}
    Assert-PersonaFields '更新后的聊天' '个人语音'
    $uiCompanionPersona.Text='未保存的聊天草稿'
    $uiCompanionVoiceStyle.Text='未保存的语音草稿'
    Invoke-Button $uiCompanionCancel
    Assert-PersonaFields '更新后的聊天' '个人语音'
    $uiCompanionVoiceStyle.Text='单独指定语音'
    Save-PersonaFields '' '单独指定语音'
    Assert-PersonaFields '更新后的聊天' '单独指定语音'
    # An explicit override stays explicit even if the file later matches it.
    [IO.File]::WriteAllText($voiceFile,'单独指定语音')
    Open-CompanionEditor 'astra'
    $uiCompanionAvatar.SelectedIndex=0
    Save-PersonaFields '' '单独指定语音'
    [IO.File]::WriteAllText($voiceFile,'个人语音')
    $uiCompanionVoiceStyle.Clear()
    Save-PersonaFields '' ''
    Assert-PersonaFields '更新后的聊天' '个人语音'
    $uiCompanionPersona.Text='单独指定聊天'
    Save-PersonaFields '单独指定聊天' ''
    Assert-PersonaFields '单独指定聊天' '个人语音'
    $uiCompanionVoiceStyle.Text='自定义配音'
    Save-PersonaFields '单独指定聊天' '自定义配音'
    Assert-PersonaFields '单独指定聊天' '自定义配音'
    $uiCompanionList.SelectedIndex=$uiCompanionList.Items.Count-1
    if($script:profilePanel -ne $chatOnly.id){throw 'failed to switch companion'}
    Assert-PersonaFields '' ''
    Assert-PromptButtons '' ''
    $uiCompanionList.SelectedIndex=0
    Assert-PersonaFields '单独指定聊天' '自定义配音'
    $uiCompanionPersona.Clear()
    $uiCompanionVoiceStyle.Clear()
    Save-PersonaFields '' ''
    Assert-PersonaFields '更新后的聊天' '个人语音'
    $uiCompanionName.Text='改名后的伙伴'
    Save-PersonaFields '' ''
    Assert-PersonaFields '' ''
    Assert-PromptButtons '' ''
    $uiCompanionName.Text='Astra'
    Save-PersonaFields '' ''
    Assert-PersonaFields '更新后的聊天' '个人语音'

    # The whale preset follows its own pair of files, including after a rename.
    [IO.File]::WriteAllText((Join-Path $repo 'prompts\大肥鱼.md'),'内置大肥鱼聊天')
    [IO.File]::WriteAllText((Join-Path $repo 'prompts\大肥鱼语音.md'),'内置大肥鱼语音')
    Invoke-Button $uiCompanionWhale
    if(!$script:profileNew -or $script:profileDraft.preset -ne 'whale'){throw 'whale preset was not created'}
    Assert-PersonaFields '内置大肥鱼聊天' '内置大肥鱼语音'
    Save-PersonaFields '' ''
    Assert-PersonaFields '内置大肥鱼聊天' '内置大肥鱼语音'
    $whale=Get-Companion $script:profilePanel
    $whaleChat=Join-Path $localRoot 'prompts\大肥鱼.md'
    $whaleVoice=Join-Path $localRoot 'prompts\大肥鱼语音.md'
    [IO.File]::WriteAllText($whaleChat,'本机大肥鱼聊天')
    [IO.File]::WriteAllText($whaleVoice,'本机大肥鱼语音')
    Open-CompanionEditor $whale.id
    Assert-PersonaFields '本机大肥鱼聊天' '本机大肥鱼语音'
    Assert-PromptButtons '大肥鱼.md' '大肥鱼语音.md'
    $uiCompanionName.Text='小蓝'
    $uiCompanionPersona.Text='自定大肥鱼聊天'
    Save-PersonaFields '自定大肥鱼聊天' ''
    Assert-PersonaFields '自定大肥鱼聊天' '本机大肥鱼语音'
    $uiCompanionVoiceStyle.Text='自定大肥鱼语音'
    Save-PersonaFields '自定大肥鱼聊天' '自定大肥鱼语音'
    $uiCompanionList.SelectedIndex=0
    Assert-PersonaFields '更新后的聊天' '个人语音'
    Assert-PromptButtons '人格设定.md' '语音人格.md'
    $uiCompanionList.SelectedIndex=$uiCompanionList.Items.Count-1
    Assert-PersonaFields '自定大肥鱼聊天' '自定大肥鱼语音'
    Assert-PromptButtons '大肥鱼.md' '大肥鱼语音.md'
    $uiCompanionPersona.Clear()
    Save-PersonaFields '' '自定大肥鱼语音'
    Assert-PersonaFields '本机大肥鱼聊天' '自定大肥鱼语音'
    $uiCompanionVoiceStyle.Clear()
    $uiCompanionName.Text='大肥鱼'
    Save-PersonaFields '' ''
    Assert-PersonaFields '本机大肥鱼聊天' '本机大肥鱼语音'
    if([IO.File]::ReadAllText($whaleChat) -cne '本机大肥鱼聊天' -or [IO.File]::ReadAllText($whaleVoice) -cne '本机大肥鱼语音'){throw 'editor overwrote a whale file'}
    if([IO.File]::ReadAllText($chatFile) -cne '更新后的聊天' -or [IO.File]::ReadAllText($voiceFile) -cne '个人语音'){throw 'editor overwrote a personal file'}
}finally{
    $repo=$project
    $localRoot=$dir
    if([IO.Directory]::Exists($fixture) -and (Resolve-Path -LiteralPath $fixture).Path -ceq $fixture){
        Remove-Item -LiteralPath $fixture -Recurse -Force
    }
}

# A local greeting should not reconnect QQ, switch the active companion or
# overwrite a transient status such as "thinking".
function Show-CompanionPanel {throw 'greeting edit restarted a worker'}
function Invoke-LocalCompanionCheck($request){
    if($request.action -eq 'avatars'){return @{models=@()}}
    throw 'greeting edit triggered provider validation'
}
Set-ActiveCompanion $whale.id
$script:state='local'
Update-LiveButtons
Assert-RvcControls 'Collapsed'
Open-CompanionEditor $whale.id
if($uiCompanionGreetingTip.Text -cne '我饿了~要吃白饭~' -or $uiCompanionGreeting.Text){throw 'whale greeting placeholder'}
$uiCompanionGreeting.Text='  今天有锅巴吗？  '
if(!$script:profileDirty -or $uiCompanionGreetingTip.Visibility -ne 'Collapsed'){throw 'greeting draft'}
Invoke-Button $uiCompanionSave
if($uiGreeting.Text -cne '今天有锅巴吗？' -or (Get-Companion).greeting -cne $uiGreeting.Text -or $script:profileDirty){throw 'local greeting save'}
Open-CompanionEditor $chatOnly.id
if($uiCompanionGreeting.Text -or $uiCompanionGreeting.CanUndo){throw 'greeting leaked across companions'}
$uiCompanionGreeting.Text='你好呀！'
Invoke-Button $uiCompanionSave
if($script:activeId -ne $whale.id -or $uiGreeting.Text -cne '今天有锅巴吗？'){throw 'inactive greeting changed header'}
Open-CompanionEditor $whale.id
$script:state='thinking'
$uiGreeting.Text='等一下，让我想想。'
$uiCompanionGreeting.Clear()
Invoke-Button $uiCompanionSave
if($uiGreeting.Text -cne '等一下，让我想想。' -or (Get-Companion).greeting -or
    $uiCompanionGreetingTip.Visibility -ne 'Visible' -or $script:profileDirty){throw 'cleared greeting replaced status'}
