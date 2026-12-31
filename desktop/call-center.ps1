# Call and QQ selectors share the catalog, not the selected voice.
$script:centerSync=$false
$script:centerPreview=$null
$script:retiringViews=[Collections.ArrayList]::new()
$script:surfaceSerial=0

function Set-CallVoiceCatalog($clips){
    $script:voiceClips=@{}
    $script:ttsChoices=@{ttsZh=@();ttsJa=@()}
    foreach($clip in $clips){
        if($clip.id -cnotmatch '^[a-z][a-z0-9_-]{0,30}$' -or $clip.sha256 -notmatch '^[0-9a-f]{64}$'){continue}
        if($clip.language -and $clip.language -notin @('zh','ja')){continue}
        $script:voiceClips[$clip.id]=$clip
        $item=[pscustomobject]@{Tag=$clip.id;Content=$clip.name}
        if($clip.language -ne 'ja'){$script:ttsChoices.ttsZh+=$item}
        if($clip.language -ne 'zh'){$script:ttsChoices.ttsJa+=$item}
    }
}
Set-CallVoiceCatalog @()
function Get-CallVoiceName([string]$key){
    $selected=Get-EditorValue $key
    foreach($item in $script:ttsChoices[$key]){
        if($item.Tag -ceq $selected){return $item.Content}
    }
}

function Set-CenterChoices($box,$items,[string]$selected){
    # Do not close a dropdown or reset focus when a new status arrives.
    $replace=$box.Items.Count -ne $items.Count
    for($i=0;!$replace -and $i -lt $items.Count;$i++){
        $replace=$box.Items[$i].Tag -cne $items[$i].Tag -or $box.Items[$i].Content -cne $items[$i].Content
    }
    if($replace){
        $box.Items.Clear()
        foreach($item in $items){
            Add-CallChoice $box $item.Tag $item.Content
            $option=$box.Items[$box.Items.Count-1]
            $option.ToolTip=$item.Content
            $option.ContentTemplate=$window.FindResource('RvcChoiceName')
            [Windows.Automation.AutomationProperties]::SetName($option,$item.Content)
        }
    }
    # WPF can retain a pending SelectedValue even with no items after deletion.
    if(!$box.Items.Count){$box.SelectedValue=$null}
    elseif($box.SelectedValue -cne $selected){$box.SelectedValue=$selected}
    $box.ToolTip=[string]$box.SelectedItem.Content
}
$script:voiceModelChoices=@{
    zh=@('breeze-int4','breeze','voxcpm')
    ja=@('irodori','voxcpm')
}
function Get-VoiceModel($clip,[string]$language){
    if(!$script:voiceModelChoices[$language]){return ''}
    if($clip.ttsModels.$language){return [string]$clip.ttsModels.$language}
    # Untagged existing voices used VoxCPM for Mandarin. Never migrate one on rename.
    if($clip -and (!$clip.language -or $clip.language -eq $language)){
        if($language -eq 'ja'){return 'irodori'}
        return 'voxcpm'
    }
    # Only a new voice or newly enabled language uses the first installed model.
    $choices=$script:voiceModelChoices[$language]
    foreach($id in $choices){
        if($script:speechEngines.models.$id){return $id}
    }
    return $choices[0]
}
function Get-VoiceModelName([string]$model){
    switch($model){'irodori'{'Irodori'}'voxcpm'{'VoxCPM 2'}'breeze'{'Breeze TTS 2'}'breeze-int4'{'Breeze TTS 2 INT4'}default{'本机配音'}}
}
function Get-SelectedModel([string]$voiceId,[string]$language){
    $clip=if($voiceId -and $script:voiceClips){$script:voiceClips[$voiceId]}
    return Get-VoiceModel $clip $language
}
function Test-SelectedModel([string]$voiceId,[string]$language){
    if(!$script:speechEngines.models){return [bool]$script:speechEngines.$language}
    $model=Get-SelectedModel $voiceId $language
    return [bool]$script:speechEngines.models.$model
}

$script:asrChoices=[ordered]@{
    'sensevoice'=@{engine='asr';name='SenseVoice';label='SenseVoice · CPU';install=10;hint='识别速度快，适合日常通话。'}
    'qwen3-asr-0.6b-int8'=@{engine='qwenAsr';name='Qwen3-ASR';label='Qwen3-ASR 0.6B INT8 · CPU';install=4;hint='只用 CPU，不占显存。开口前可能要多等一会儿。'}
}
function Set-AsrChoices {
    $uiAsrModel.Items.Clear()
    foreach($id in $script:asrChoices.Keys){
        $choice=$script:asrChoices[$id]
        $engine=$choice.engine
        if($script:speechEngines.$engine){
            Add-CallChoice $uiAsrModel $id $choice.label $choice.hint
        }else{
            $hint="在「安装环境.cmd」选 $($choice.install) 安装 $($choice.name)，完成后重启 DragonBot。"
            Add-CallChoice $uiAsrModel $id "$($choice.name) · 未安装（选 $($choice.install)）" $hint
            $item=$uiAsrModel.Items[$uiAsrModel.Items.Count-1]
            $item.IsEnabled=$false
            $item.Foreground=$window.FindResource('Muted')
            [Windows.Controls.ToolTipService]::SetShowOnDisabled($item,$true)
        }
    }
}

function Set-CaptionChoices($choices){
    $uiCaptionSettings.IsEnabled=!$script:localAsrCall
    $uiCaptionModel.Items.Clear()
    $script:captionPlaceholder=$null
    $uiCaptionMethod.Visibility=if($script:localAsrCall){'Collapsed'}else{'Visible'}
    if($script:localAsrCall){
        Add-CallChoice $uiCaptionModel 'auto' '通话模型' '翻译任务由通话模型完成'
        $uiCaptionModel.SelectedIndex=0
        return
    }
    $usage=if($script:subscriptionCall){'日语配音'}else{'日语配音和原生变声'}
    $uiCaptionMethod.Text="用于$($usage)的中文字幕。中文配音直接显示原文，不调用翻译模型。"
    foreach($entry in $choices){
        Add-CallChoice $uiCaptionModel $entry.id $entry.name $entry.hint
    }
}
function Clear-CaptionPlaceholder {
    if(!$script:captionPlaceholder){return}
    $uiCaptionModel.Items.Remove($script:captionPlaceholder)
    $script:captionPlaceholder=$null
}
function Sync-CaptionModel {
    if($script:localAsrCall -or !$uiCaptionModel.Items.Count){return}
    $id=Get-EditorValue 'captionModel'
    if(!$id -or $id -ceq 'auto'){$id=$uiCaptionModel.Items[0].Tag}
    if($uiCaptionModel.SelectedItem.Tag -ceq $id){return}
    Clear-CaptionPlaceholder
    $uiCaptionModel.SelectedValue=$id
    if($uiCaptionModel.SelectedIndex -ge 0){return}
    # A previously selected service may be absent from this account's menu.
    # Keep its ID until the user explicitly selects an available alternative.
    Add-CallChoice $uiCaptionModel $id '原模型不可用' '请重新选择翻译模型，暂不调用其他服务。'
    $script:captionPlaceholder=$uiCaptionModel.Items[$uiCaptionModel.Items.Count-1]
    $script:captionPlaceholder.IsEnabled=$false
    [Windows.Controls.ToolTipService]::SetShowOnDisabled($script:captionPlaceholder,$true)
    $uiCaptionModel.SelectedItem=$script:captionPlaceholder
}

# Reuse the language-filtered call catalog. The reserved @call entry follows
# future call changes; a concrete ID pins just this companion's QQ speaker.
function Sync-QQVoicePicker {
    $zh=$script:stats.qqVoiceLanguage -eq 'zh'
    $source=if($zh){'ttsZh'}else{'ttsJa'}
    $key=if($zh){'qqTtsZh'}else{'qqTtsJa'}
    $selected=$script:stats[$key]
    if($null -eq $selected){$selected='@call'}
    $name=Get-CallVoiceName $source
    $label=if($name){'跟随通话 · '+$name}else{'跟随通话 · 未配置'}
    $options=@([pscustomobject]@{Tag='@call';Content=$label})+$script:ttsChoices[$source]
    $script:syncQQPicker=$true
    try{
        $uiQQVoiceZh.IsChecked=$zh
        $uiQQVoiceJa.IsChecked=!$zh
        $uiQQVoicePicker.Tag=$key
        Set-CenterChoices $uiQQVoicePicker $options $selected
        $uiQQVoiceEmpty.Visibility=if($uiQQVoicePicker.SelectedIndex -lt 0){'Visible'}else{'Collapsed'}
        $uiQQVoiceEmpty.Text='原声线不可用，请重新选择'
    }finally{$script:syncQQPicker=$false}
}
foreach($option in $uiQQVoiceLanguages.Children){
    $option.Add_Click({
        param($sender,$e)
        if($script:syncQQPicker -or !$script:hasReport -or !$sender.IsEnabled){return}
        Stop-VoiceSample
        Send-Preference 'qqVoiceLanguage' $sender.Tag
    })
}
$uiQQVoicePicker.Add_SelectionChanged({
    param($sender,$e)
    if($script:syncQQPicker -or $script:updatingPickers -or !$script:hasReport -or !$sender.IsEnabled -or !$sender.SelectedItem){return}
    Stop-VoiceSample
    Send-Preference $sender.Tag $sender.SelectedItem.Tag
})
$uiQQVoiceImport.Add_Click({Open-VoiceEditor $script:stats.qqVoiceId})
function Sync-CallCenter([bool]$busy,[bool]$preview){
    if($script:centerSync){return}
    $script:centerSync=$true
    try{
        $sound=Get-EditorValue 'callSound'
        $subscribed=$script:subscriptionCall
        if($subscribed -and $sound -eq 'vc'){$sound='native'}
        $localAsr=$script:localAsrCall
        # Reflect a changed call mode even before its worker sends the menu.
        if($uiCaptionSettings.IsEnabled -eq [bool]$localAsr){Set-CaptionChoices $null}
        $uiAsrSettings.Visibility=if($localAsr){'Visible'}else{'Collapsed'}
        $uiModelStreamingRow.Visibility=$uiAsrSettings.Visibility
        $asrId=Get-EditorValue 'asrModel'
        $uiSenseLanguageRow.Visibility=if($localAsr -and $asrId -eq 'sensevoice'){'Visible'}else{'Collapsed'}
        $asr=$script:asrChoices[$asrId]
        $asrEngine=$asr.engine
        $uiSoundNative.Visibility=if($localAsr){'Collapsed'}else{'Visible'}
        if($localAsr -and $sound -notin @('zh','ja')){
            $sound=if((Get-CallVoiceName 'ttsZh') -and (Test-SelectedModel (Get-EditorValue 'ttsZh') 'zh')){'zh'}else{'ja'}
        }
        $apiVisibility=if($subscribed -or $localAsr){'Collapsed'}else{'Visible'}
        $uiSubscriptionSightOptions.Visibility=if($subscribed -or $localAsr){'Visible'}else{'Collapsed'}
        $uiSoundVc.Visibility=$apiVisibility
        $uiRvcSection.Visibility=$apiVisibility
        $uiNativeSettings.Visibility=$apiVisibility
        $uiSoundNative.Content=if($subscribed){'订阅原声'}else{'原生'}
        if($sound -notin @('ja','zh','native','vc')){$sound='ja'}
        $tts=$sound -in @('ja','zh')
        $vc=$sound -eq 'vc'
        $canChoose=$script:connected -and $script:hasReport -and !$script:pendingUpdate
        $uiCenterSounds.IsEnabled=$canChoose
        foreach($tab in $uiCenterSounds.Children){$tab.IsChecked=$sound -eq $tab.Tag}
        $uiCenterRvcGroup.Visibility=if($vc){'Visible'}else{'Collapsed'}
        $uiCenterImport.Visibility=if($tts){'Visible'}else{'Collapsed'}
        $uiCenterImport.IsEnabled=$canChoose
        $uiCenterTune.Visibility=if($tts -or $subscribed){'Collapsed'}else{'Visible'}
        $uiCenterListen.Visibility=if(!$tts -and $subscribed){'Collapsed'}else{'Visible'}
        $uiCenterTune.IsEnabled=$script:connected -and $script:hasReport
        $uiCenterVoiceLabel.Text=switch($sound){'ja'{'日语声线'}'zh'{'中文声线'}'vc'{'原声'}default{'原生声线'}}
        if($tts){
            $key=if($sound -eq 'ja'){'ttsJa'}else{'ttsZh'}
            $uiCenterVoice.Tag=$key
            Set-CenterChoices $uiCenterVoice $script:ttsChoices[$key] (Get-EditorValue $key)
            $uiCenterVoice.IsEnabled=$canChoose -and $script:state -notin $script:working -and $uiCenterVoice.Items.Count -gt 0
            $uiCenterListen.IsEnabled=$preview -and $null -ne $uiCenterVoice.SelectedItem
            $uiCenterListen.ToolTip='播放本机参考音，合成时语气可能略有不同'
        }elseif($subscribed){
            $uiCenterVoice.Tag='subscription'
            Set-CenterChoices $uiCenterVoice @(@{Tag='subscription';Content='Codex 默认声线'}) 'subscription'
            $uiCenterVoice.IsEnabled=$false
            $uiCenterListen.IsEnabled=$false
        }else{
            $uiCenterVoice.Tag='voiceChoice'
            $choice=Get-EditorValue 'voiceChoice'
            Set-CenterChoices $uiCenterVoice $script:nativeChoices $choice
            $uiCenterVoice.IsEnabled=$uiNativePicker.IsEnabled
            $uiCenterListen.IsEnabled=if($vc){$uiNativeConvert.IsEnabled}else{$uiVoiceSample.IsEnabled}
            $uiCenterListen.ToolTip=if($vc){$uiNativeConvert.ToolTip}else{$uiVoiceSample.ToolTip}
        }
        if(!$script:sample -or $script:trialStream){$uiCenterListenText.Text=Get-SampleLabel}
        $uiCenterVoiceEmpty.Visibility=if($uiCenterVoice.SelectedIndex -lt 0){'Visible'}else{'Collapsed'}
        Set-CenterChoices $uiCenterRvc $uiRvcModel.Items (Get-EditorValue 'rvcModel')
        $uiCenterRvc.IsEnabled=$uiRvcModel.IsEnabled
        $uiCenterRvcEmpty.Visibility=if($uiCenterRvc.SelectedIndex -lt 0){'Visible'}else{'Collapsed'}
        $uiCenterRvcEmpty.Text=$uiRvcModelPlaceholder.Text
        $uiLiveBadge.Visibility=if($busy){'Visible'}else{'Collapsed'}
        $notice=$busy -or $script:callPhase -in @('expired','failed') -or $script:launchFailed -or ($script:hasReport -and $script:stats.callAvailable -eq $false)
        $uiCenterTrialBar.Visibility=if(!$busy -and ($tts -or !$subscribed)){'Visible'}else{'Collapsed'}
        $uiCenterTrial.Visibility=if($tts){'Visible'}else{'Collapsed'}
        $uiCenterTrialInfo.Margin=if($tts){'10,0,0,0'}else{'0,0,0,0'}
        $hasEngine=$tts -and (Test-SelectedModel $uiCenterVoice.SelectedItem.Tag $sound)
        $engineId=if($tts){Get-SelectedModel $uiCenterVoice.SelectedItem.Tag $sound}
        $engineName=if($tts){Get-VoiceModelName $engineId}
        $uiCenterTrial.IsEnabled=$script:trialStream -or $script:audition -or
            ($tts -and !$busy -and $uiCenterVoice.IsEnabled -and $uiCenterVoice.SelectedItem -and $hasEngine)
        Update-TrialLabel
        $uiLiveHint.Visibility=if($notice){'Visible'}else{'Collapsed'}
        $uiCenterHint.Visibility=if($notice){'Collapsed'}else{'Visible'}
        $uiCenterDescription.Text=if($notice){
            if($busy){'当前通话'}elseif($script:callPhase -eq 'expired'){'邀请已过期'}else{'通话提示'}
        }elseif($localAsr){
            "$($asr.name) + $script:localAsrLabel  ·  $engineName"
        }elseif($subscribed){
            if($tts){"GPT-Live 订阅  ·  $engineName"}else{'GPT-Live 订阅'}
        }else{
            switch($sound){'ja'{"日语配音  ·  $engineName"}'zh'{"中文配音  ·  $engineName"}'vc'{'实时变声  ·  RVC'}default{'原生对话  ·  GPT-Live'}}
        }
        $uiCenterHint.Text=if($localAsr -and !$script:speechEngines.$asrEngine){
            "在「安装环境.cmd」选 $($asr.install) 安装 $($asr.name)，或到「通话设置」更换语音识别模型。"
        }elseif($localAsr -and $uiCenterVoice.SelectedIndex -lt 0){
            '请选择已安装的本机配音，并为该语言选好声线。'
        }elseif($tts -and $uiCenterVoice.SelectedIndex -lt 0){
            '请先导入参考音并配置本机合成组件。不可用时可在接听页选原生。'
        }elseif($tts -and !$hasEngine -and $engineId -eq 'voxcpm'){
            '这条声线原用的 VoxCPM 2 不可用。请在「编辑声线」中改选其他模型。'
        }elseif($tts -and !$hasEngine){
            "未安装 $engineName，请在编辑声线中改选可用模型，或安装后重启。"
        }elseif($vc -and !$script:stats.rvcReady){
            '请先在「调节变声」里配置可用模型。准备好之前，接听时会用原声。'
        }elseif($subscribed -and !$tts){
            '沿用伙伴的人格和记忆。开启镜头或共享后按变化抽帧，看图会稍慢一些。'
        }else{
            switch($sound){
                'ja' {'你说中文，她说日语，配中文字幕。'}
                'zh' {'用所选声线说中文，同步显示字幕。'}
                'vc' {'保留原生对话，替换音色。接听后可随时切回原声。'}
                default {'GPT-Live 直接听和说，语言随对话切换。你也可以在通话中开启变声。'}
            }
        }
        if($script:callPhase -eq 'idle'){$uiLiveTitle.Text=$uiWordmark.Text}
    }finally{$script:centerSync=$false}
}

foreach($option in $uiCenterSounds.Children){
    $option.Add_Click({
        param($sender,$e)
        if($script:centerSync -or !$sender.IsEnabled -or !$script:hasReport){return}
        Stop-VoiceSample
        Send-Preference 'callSound' $sender.Tag
    })
}
foreach($box in $uiCenterVoice,$uiCenterRvc){
    $box.Add_SelectionChanged({
        param($sender,$e)
        if($script:centerSync -or !$script:hasReport -or !$sender.IsEnabled -or !$sender.SelectedItem){return}
        Stop-VoiceSample
        Send-Preference $sender.Tag $sender.SelectedItem.Tag
    })
}
$uiCenterListen.Add_Click({
    if($uiCenterVoice.Tag -eq 'voiceChoice'){
        if($uiSoundVc.IsChecked){Start-NativeTrial 'vc'}else{Start-NativeTrial 'native'}
    }else{Invoke-VoiceSample $uiCenterVoice.Tag}
})
$uiCenterTune.Add_Click({Show-CallSection $uiNativeSettings})
$uiCenterImport.Add_Click({Open-VoiceEditor $uiCenterVoice.SelectedItem.Tag})
$uiCenterRvcSettings.Add_Click({Show-CallSection $uiRvcSection})

$script:auditionSerial=0
$script:audition=$null
$script:trialStream=$null
function Get-SampleLabel {
    if($uiCenterVoice.Tag -in @('ttsJa','ttsZh')){return '参考音'}
    if($script:sampleKind -eq 'voiceChoice'){
        if($script:audition){return '取消试听'}
        if($script:trialStream){return '停止播放'}
    }
    if($uiSoundVc.IsChecked){return '试听变声'}
    return '试听原生'
}
function Update-TrialLabel {
    $qq=$script:sampleKind -eq 'qqVoiceId'
    $uiQQTrialLabel.Text=if($qq -and $script:audition){'取消试听'}elseif($qq -and $script:trialStream){'停止'}else{'试听'}
    $uiQQTrialGlyph.Data=if($qq -and ($script:audition -or $script:trialStream)){'M2 1 H14 V13 H2 Z'}else{'M2 1 L12 7 L2 13 Z'}
    $uiCenterTrial.Content=if($script:audition){'取消试听'}elseif($script:trialStream){'停止播放'}else{'合成试听'}
    if($uiCenterVoice.Tag -eq 'voiceChoice'){Update-NativeTrial;return}
    if($uiCenterVoice.Tag -eq 'subscription'){$uiCenterTrialInfo.Text='';return}
    $trialLang=if($uiCenterVoice.Tag -eq 'ttsJa'){'ja'}else{'zh'}
    $uiCenterTrialInfo.Text=if($script:audition){'正在准备本机声线…'}
        elseif($script:trialStream){'正在播放问候语'}
        elseif($uiCenterVoice.SelectedIndex -lt 0){'请先选择声线'}
        elseif(!(Test-SelectedModel $uiCenterVoice.SelectedItem.Tag $trialLang)){'尚未配置所选模型'}
        else{'用当前声线说句问候'}
}
function Stop-LocalTrial {
    $job=$script:audition
    $script:audition=$null
    if($job){
        try{
            if($job.native){$job.worker.StandardInput.WriteLine('{"type":"nativeVoice","action":"cancel"}')}
            else{$job.worker.StandardInput.WriteLine('{"type":"audition","cancel":true}')}
            $job.worker.StandardInput.Flush()
        }catch{}
    }
    if($script:trialStream){$script:trialStream.Dispose();$script:trialStream=$null}
    if($job -and !$script:quitting){Write-State $script:state}
    if($script:centerPreview.phase -eq 'ready'){
        try{$script:centerPreview.view.CoreWebView2.PostWebMessageAsJson('[]')}catch{}
    }
    Update-TrialLabel
}
# Send only the mouth opening for each 40 ms of PCM to the local portrait.
# It never gets the audio file, its location or any other message contents.
function Send-VoiceEnvelope([byte[]]$wav){
    if($script:centerPreview.phase -ne 'ready' -or $wav.Length -lt 46 -or
       [Text.Encoding]::ASCII.GetString($wav,0,4) -ne 'RIFF' -or
       [BitConverter]::ToUInt16($wav,20) -ne 1 -or [BitConverter]::ToUInt16($wav,34) -ne 16){return}
    $rate=[BitConverter]::ToUInt32($wav,28)
    if($rate -lt 16000 -or $rate -gt 384000){return}
    $index=12
    while($index+8 -lt $wav.Length -and [Text.Encoding]::ASCII.GetString($wav,$index,4) -cne 'data'){
        $size=[BitConverter]::ToUInt32($wav,$index+4)
        $index+=8+$size+($size%2)
    }
    if($index+8 -ge $wav.Length){return}
    $end=[Math]::Min([double]$wav.Length,$index+8.0+[BitConverter]::ToUInt32($wav,$index+4))
    $step=[int]($rate/50)*2
    $stride=[Math]::Max(2,[int]($step/28)*2)
    $levels=[Collections.Generic.List[int]]::new()
    for($pos=$index+8;$pos -lt $end -and $levels.Count -lt 1500;$pos+=$step){
        $power=0.0
        for($k=$pos;$k -lt $pos+$step -and $k+1 -lt $end;$k+=$stride){
            $v=[int][BitConverter]::ToInt16($wav,$k)
            $power+=$v*$v
        }
        $levels.Add([int][Math]::Min(98.0,[Math]::Max(0.0,([Math]::Sqrt($power/14)-80)/48)))
    }
    $script:centerPreview.view.CoreWebView2.PostWebMessageAsJson('['+($levels -join ',')+']')
}
function Start-LocalTrial {
    if($script:audition -or $script:trialStream){Stop-VoiceSample;return}
    if(!$script:connected){return}
    if($script:tab -eq 'QQ' -and $uiQQVoiceTrial.IsEnabled){
        $choice=$script:stats.qqVoiceId
        $kind='qqVoiceId'
        $language=$script:stats.qqVoiceLanguage
    }elseif($script:tab -eq 'Live' -and $uiCenterTrial.IsEnabled){
        $choice=$uiCenterVoice.SelectedItem.Tag
        $kind=$uiCenterVoice.Tag
        $language=if($uiSoundZh.IsChecked){'zh'}else{'ja'}
    }else{return}
    if(!$choice -or $language -notin @('ja','zh')){return}
    Stop-VoiceSample
    $script:auditionSerial++
    $script:sampleKind=$kind
    $script:sampleChoice=$choice
    $script:sampleLanguage=$language
    $script:audition=@{request=$script:auditionSerial;id=$script:activeId;worker=$script:worker;tab=$script:tab;until=[datetime]::UtcNow.AddSeconds(85)}
    Update-TrialLabel
    Write-State $script:state
    try{
        $req=@{type='audition';request=$script:auditionSerial;voiceId=$choice;language=$language}
        $script:worker.StandardInput.WriteLine((ConvertTo-BridgeLine $req))
        $script:worker.StandardInput.Flush()
    }catch{Stop-VoiceSample;Show-Feedback '试听没有启动，请检查连接。' $true}
}
function Receive-Audition($item){
    $job=$script:audition
    if(!$job -or $job.request -ne $item.request -or $job.worker -ne $script:worker -or $job.id -cne $script:activeId){return}
    $script:audition=$null
    Write-State $script:state
    if($script:tab -ne $job.tab -or !$script:connected -or $script:callPhase -in @('opening','ready','connecting','active')){
        Stop-VoiceSample
        return
    }
    if($item.result -ne 'ok'){
        Stop-VoiceSample
        $why=switch($item.result){
            'cancelled' {'已优先处理通话或 QQ 回复。'}
            'busy' {'正在使用声线，请稍后再试。'}
            'missing' {'请检查本地声线文件和合成组件。'}
            default {'本机合成失败，请检查显存和模型文件。'}
        }
        Show-Feedback $why $true
        return
    }
    try{
        $bytes=[Convert]::FromBase64String($item.sound)
        if(!$bytes.Length -or $bytes.Length -gt 2400000 -or $item.duration -lt 200 -or $item.duration -gt 25000){throw 'clip'}
        $script:trialStream=[IO.MemoryStream]::new($bytes,$false)
        $script:sample=[System.Media.SoundPlayer]::new($script:trialStream)
        $script:sample.Load()
        try{Send-VoiceEnvelope $bytes}catch{}
        $script:sample.Play()
        $script:sampleUntil=[datetime]::UtcNow.AddMilliseconds(150+$item.duration)
        Update-TrialLabel
        if($job.native){Update-NativeTrial}
    }catch{Stop-VoiceSample;Show-Feedback '无法播放试听音频，请检查声音输出。' $true}
}
$uiCenterTrial.Add_Click({Start-LocalTrial})
$uiQQVoiceTrial.Add_Click({Start-LocalTrial})

# The hidden Windows PowerShell launcher may inherit a different module path.
# Use .NET for the same SHA-256 checks on preview DLLs and voice samples.
function Get-PanelSha256([string]$path){
    $sha=[Security.Cryptography.SHA256]::Create()
    try{
        $file=[IO.File]::OpenRead($path)
        try{return [BitConverter]::ToString($sha.ComputeHash($file)).Replace('-','')}
        finally{$file.Dispose()}
    }finally{$sha.Dispose()}
}

# Only a verified WPF SDK is loaded, on demand. Do not depend on the user's
# normal browser profile. This surface cannot dial, access devices or edit.
function Initialize-PreviewRuntime {
    if($script:centerSdk){return}
    if(![Environment]::Is64BitProcess){throw 'SDK'}
    $sdkRoot=if($script:isPortable){$localRoot}else{$dir}
    $sdk=Join-Path $sdkRoot 'components\webview2\1.0.4443.33'
    $hashes=[ordered]@{
        'Microsoft.Web.WebView2.Core.dll'='93698A7F03AD4EB61E011223BB705E3C1A2A8B8D0585208B0DB3FB09C6367816'
        'Microsoft.Web.WebView2.Wpf.dll'='9A33CB7ACDB47E2A507807E975BB19390C82731DA231E66328856933297128D8'
        'WebView2Loader.dll'='DD047A017443D2464760E48A135908E95A87D4B2A08E12E2B60CE54D94596044'
    }
    foreach($name in $hashes.Keys){
        $path=Join-Path $sdk $name
        if(![IO.File]::Exists($path)){throw 'SDK'}
        if((Get-PanelSha256 $path) -cne $hashes[$name]){throw 'SDK_HASH'}
    }
    [void][Reflection.Assembly]::LoadFrom((Join-Path $sdk 'Microsoft.Web.WebView2.Core.dll'))
    [void][Reflection.Assembly]::LoadFrom((Join-Path $sdk 'Microsoft.Web.WebView2.Wpf.dll'))
    [Microsoft.Web.WebView2.Core.CoreWebView2Environment]::SetLoaderDllFolderPath($sdk)
    $script:centerSdk=$true
}
function Write-AvatarTrace($p,[string]$event,[string]$problem=''){
    if($env:ASTRA_PREVIEW_TRACE -ne 'yes' -and !$problem){return}
    try{
        # Never log a navigation URL, profile, model path or exception message.
        $path=Join-Path $dir 'preview-lifecycle.jsonl'
        if([IO.File]::Exists($path) -and [IO.FileInfo]::new($path).Length -gt 2097152){
            [IO.File]::Copy($path,$path+'.1',$true)
            [IO.File]::Delete($path)
        }
        $row=[ordered]@{utc=[datetime]::UtcNow.ToString('o');pid=$PID;serial=$p.serial;pet=[bool]$p.id
            event=$event;phase=$p.phase;task=[string]$p.ready.Status;browser=$p.browser;problem=$problem}
        [IO.File]::AppendAllText($path,($row|ConvertTo-Json -Compress)+[Environment]::NewLine,$utf8)
    }catch{[Diagnostics.Trace]::TraceWarning('Cannot write preview lifecycle log')}
}
function Stop-PreviewHelper($preview){
    $child=$preview.helper.process
    if($child){
        $preview.helper=$null
        try{$child.StandardInput.Close()}catch{Write-AvatarTrace $preview 'helper-input' $_.Exception.GetType().Name}
        try{if(!$child.HasExited){$child.Kill()}}catch{Write-AvatarTrace $preview 'helper-stop' $_.Exception.GetType().Name}
        try{$child.Dispose()}catch{Write-AvatarTrace $preview 'helper-dispose' $_.Exception.GetType().Name}
    }
}
# EnsureCoreWebView2Async has no cancellation token. Disposing before it
# returns can leave a composition controller created *after* Dispose.
# Retire on the same STA dispatcher, with the original host still attached.
function Complete-AvatarRelease($p){
    if($p.released -or ($p.ready -and !$p.ready.IsCompleted)){return}
    if($p.ready.IsFaulted){[void]$p.ready.Exception}
    $view=$p.view
    if($view){
        foreach($name in @($p.handlers.Keys)){
            if(!$name){continue}
            $remove='remove_'+$name
            try{$view.CoreWebView2.$remove($p.handlers[$name])}
            catch{Write-AvatarTrace $p 'unsubscribe' $_.Exception.GetType().Name}
        }
        $p.handlers=$null
        try{$view.Dispose()}
        catch{Write-AvatarTrace $p 'dispose-error' $_.Exception.GetType().Name;return}
        if($view.Parent){$view.Parent.Children.Remove($view)}
        $p.view=$null
    }
    if($p.win){
        $p.win.Close()
        $p.win=$null
    }
    Write-AvatarTrace $p 'released'
    $p.ready=$null
    $p.released=$true
}
function Stop-AvatarSurface($p){
    if(!$p -or $p.stopping){return}
    $p.stopping=$true
    $p.url=''
    Write-AvatarTrace $p 'stop'
    [void]$script:retiringViews.Add($p)
    Stop-PreviewHelper $p
    if($p.view){
        try{$p.view.Visibility='Collapsed'}catch{Write-AvatarTrace $p 'collapse' $_.Exception.GetType().Name}
    }
    if($p.win){
        try{$p.win.ReleaseMouseCapture()}catch{Write-AvatarTrace $p 'capture' $_.Exception.GetType().Name}
        try{if($p.win.ContextMenu){$p.win.ContextMenu.IsOpen=$false}}
        catch{Write-AvatarTrace $p 'menu' $_.Exception.GetType().Name}
        try{$p.win.Hide()}catch{Write-AvatarTrace $p 'hide' $_.Exception.GetType().Name}
    }
    Update-AvatarReleases
}
function Update-AvatarReleases {
    foreach($item in $script:retiringViews.ToArray()){
        try{Complete-AvatarRelease $item}
        catch{Write-AvatarTrace $item 'release-error' $_.Exception.GetType().Name}
        if($item.released){$script:retiringViews.Remove($item)}
    }
}
function Wait-AvatarReleases {
    if(!$script:retiringViews.Count){return}
    # The panel frame has ended. Pump pending UI completions at exit only,
    # with a hard deadline in case the runtime no longer responds.
    $drain=[Windows.Threading.DispatcherFrame]::new()
    $deadline=[datetime]::UtcNow.AddSeconds(3)
    $pulse=[Windows.Threading.DispatcherTimer]::new()
    $pulse.Interval=[TimeSpan]::FromMilliseconds(25)
    $pulse.Add_Tick({
        Update-AvatarReleases
        if(!$script:retiringViews.Count -or [datetime]::UtcNow -ge $deadline){$drain.Continue=$false}
    })
    $pulse.Start()
    try{[Windows.Threading.Dispatcher]::PushFrame($drain)}finally{$pulse.Stop()}
    foreach($item in $script:retiringViews){Write-AvatarTrace $item 'exit-pending' 'timeout'}
}
function Stop-CenterPreview {
    $current=$script:centerPreview
    if(!$current){return}
    $script:centerPreview=$null
    $uiCenterStage.Opacity=0
    $uiStageLight.Fill='#9187C7'
    $uiStageEngine.Text='Live2D'
    if($current.view -or $current.helper){Stop-AvatarSurface $current}
    if($uiLiveQr.Visibility -ne 'Visible'){$uiLivePicture.Visibility='Visible'}
    if(!$script:quitting){Write-State $script:state}
}
function Show-StagePlaceholder($mark,[string]$message){
    Stop-CenterPreview
    $script:centerPreview=@{mark=$mark;phase='static';next=[datetime]::UtcNow.AddSeconds(1)}
    $uiStageEngine.Text='形象'
    $uiLiveArtHint.Text=$message
    Write-State $script:state
}
function Start-AvatarSurface($current,$entry,$stage){
    $current.serial=++$script:surfaceSerial
    $current.phase='starting'
    $current.until=[datetime]::UtcNow.AddSeconds(40)
    Initialize-PreviewRuntime
    $current.helper=Start-CompanionHelper @{action='preview';avatar=[string]$entry.avatar}
    $view=$current.view=[Microsoft.Web.WebView2.Wpf.WebView2CompositionControl]::new()
    $properties=[Microsoft.Web.WebView2.Wpf.CoreWebView2CreationProperties]::new()
    $properties.UserDataFolder=Join-Path $dir 'preview-cache'
    $properties.IsInPrivateModeEnabled=$true
    $properties.AreBrowserExtensionsEnabled=$false
    $properties.AdditionalBrowserArguments='--disable-background-networking --no-first-run --no-default-browser-check'
    $view.CreationProperties=$properties
    $view.DefaultBackgroundColor=[Drawing.Color]::Transparent
    $view.Focusable=$false
    $view.AllowExternalDrop=$false
    $view.IsHitTestVisible=$false
    [void]$stage.Children.Add($view)
    Write-AvatarTrace $current 'attached'
}
function Update-AvatarSurface($p,$now){
    if($p.stopping){return}
    if($now -ge $p.until){throw 'timeout'}
    if($p.failed){throw 'runtime'}
    if($p.phase -eq 'starting'){
        if(!$p.ready){
            # A view removed before Loaded may never acquire its HWND.
            if(!$p.view.IsLoaded -or !$p.view.IsVisible){return}
            $p.ready=$p.view.EnsureCoreWebView2Async($null)
            Write-AvatarTrace $p 'initialize'
        }
        if($p.ready.IsFaulted -or $p.ready.IsCanceled){throw 'runtime'}
        if(!$p.helper.task.IsCompleted){return}
        $result=$p.helper.task.Result|ConvertFrom-Json
        if($result.error -eq 'missing'){throw 'missing'}
        if($result.url -cnotmatch '^http://127\.0\.0\.1:[1-9][0-9]{0,4}/#[0-9a-f]{48}$'){throw 'origin'}
        if(!$p.ready.IsCompleted){return}
        if($p.ready.Status -ne 'RanToCompletion'){throw 'runtime'}
        $core=$p.view.CoreWebView2
        $p.browser=$core.BrowserProcessId
        Write-AvatarTrace $p 'initialized'
        $core.Settings.AreDevToolsEnabled=$false
        $core.Settings.AreDefaultContextMenusEnabled=$false
        $core.Settings.AreHostObjectsAllowed=$false
        $core.Settings.IsWebMessageEnabled=$true
        $core.Settings.IsZoomControlEnabled=$false
        $core.Settings.IsStatusBarEnabled=$false
        $core.IsMuted=$true
        $events=@{
            PermissionRequested={param($sender,$evt) $evt.State='Deny'}
            NewWindowRequested={param($sender,$evt) $evt.Handled=$true}
            DownloadStarting={param($sender,$evt) $evt.Cancel=$true}
            NavigationStarting={param($sender,$evt)
                if($p.stopping -or !$p.url -or $evt.Uri -cne $p.url){$evt.Cancel=$true}
            }.GetNewClosure()
            ProcessFailed={param($sender,$evt)
                if(!$p.stopping -and $evt.ProcessFailedKind -in @('BrowserProcessExited','RenderProcessExited')){
                    $p.failed=$true
                }
            }.GetNewClosure()
        }
        $p.handlers=@{}
        foreach($name in $events.Keys){
            $type=$core.GetType().GetEvent($name).EventHandlerType
            $handler=[Management.Automation.LanguagePrimitives]::ConvertTo($events[$name],$type)
            $add='add_'+$name
            $core.$add($handler)
            $p.handlers[$name]=$handler
        }
        $p.url=$result.url
        $p.phase='loading'
        $core.Navigate($p.url)
        return
    }
    $title=$p.view.CoreWebView2.DocumentTitle
    if($title -eq 'failed'){throw 'WebGL'}
    if($title -cin @('LangCore','Cubism')){
        Stop-PreviewHelper $p
        $p.url=''
        $p.phase='ready'
        $p.engine=$title
    }
}
function Start-CenterPreview($mark,$entry){
    Stop-CenterPreview
    if($entry.avatar -eq 'off'){Show-StagePlaceholder $mark '这位伙伴已关闭 Live2D';return}
    $uiLiveArtHint.Text='正在加载形象…'
    $current=$script:centerPreview=@{mark=$mark;phase='starting';until=[datetime]::UtcNow.AddSeconds(40)}
    try{
        Start-AvatarSurface $current $entry $uiCenterStage
    }catch{
        $hint=switch($_.Exception.Message){
            'SDK' {'未安装本机预览组件'}
            'SDK_HASH' {'预览组件校验失败，请重新安装'}
            default {'暂时无法显示动态形象'}
        }
        Show-StagePlaceholder $mark $hint
    }
}
function Update-CenterPreview {
    if(!$window.IsVisible -or $window.WindowState -eq 'Minimized' -or $script:tab -ne 'Live' -or $script:quitting -or
       $script:callPhase -in @('opening','ready','connecting','active')){
        Stop-CenterPreview
        return
    }
    $now=[datetime]::UtcNow
    $p=$script:centerPreview
    if($p.next -and $now -lt $p.next){return}
    $entry=Get-Companion
    $catalog=Join-Path $localRoot 'avatar\characters\characters.json'
    $mark=$script:activeId+'/'+[string]$entry.avatar+'/'+[IO.File]::GetLastWriteTimeUtc($catalog).Ticks
    if(!$p -or $p.mark -cne $mark){Start-CenterPreview $mark $entry;return}
    if($p.failed){Show-StagePlaceholder $mark '预览已中断，重新进入通话中心可重试';return}
    if($p.phase -in @('static','ready')){
        $p.next=$now.AddSeconds(1)
        return
    }
    try{
        Update-AvatarSurface $p $now
        if($p.phase -eq 'ready'){
            $uiLivePicture.Visibility='Collapsed'
            $uiCenterStage.Opacity=1
            $uiStageEngine.Text=$p.engine
            $uiStageLight.Fill='#319F88'
            Write-State $script:state
        }
    }catch{
        $hint=if($_.Exception.Message -ne 'missing'){'预览未加载，可在形象设置中检查'}
            elseif($entry.avatar -eq 'whale'){'在「安装环境」选 11 安装蓝鲸女仆'}else{'在「形象设置」中添加模型'}
        Show-StagePlaceholder $mark $hint
    }
}
