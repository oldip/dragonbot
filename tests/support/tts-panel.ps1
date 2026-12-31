. ([ScriptBlock]::Create([IO.File]::ReadAllText((Resolve-Path 'tests/support/tts-fixture.ps1').Path)))
$script:importPanel=@{kind='voice';worker=$script:worker;id='astra';file='示例声线.wav';ready=$false;request=10}
$uiImportTitle.Text='导入声线'
$uiImportFile.Text='示例声线.wav'
$uiImportShade.Visibility='Visible'
Set-VoiceModels 'voice' $null
if(($uiImportModelZh.Items.Tag -join ',') -ne 'breeze-int4,breeze' -or $uiImportModelZh.SelectedValue -ne 'breeze-int4' -or
   $uiImportModelJa.Items.Count -ne 1 -or $uiImportModelJa.SelectedValue -ne 'irodori'){throw 'legacy model offered on fresh install'}
if($uiImportModelZh.Items[0].ToolTip -notmatch '8 GB 及以下推荐 INT4'){throw 'missing low VRAM recommendation'}
$script:speechEngines.models.voxcpm=$true
Set-VoiceModels 'voice' $null
if($uiImportModelZh.SelectedValue -ne 'voxcpm' -or $uiImportModelJa.SelectedValue -ne 'voxcpm'){throw 'VoxCPM-only installation'}
$script:speechEngines.models=@{voxcpm=$false;breeze=$true;'breeze-int4'=$false;irodori=$true}
Set-VoiceModels 'voice' $null
if($uiImportModelZh.SelectedValue -ne 'breeze'){throw 'BF16-only installation'}
$script:speechEngines.models=@{voxcpm=$false;breeze=$false;'breeze-int4'=$true;irodori=$true}
Set-VoiceModels 'voice' $null
if($uiImportModelZh.SelectedValue -ne 'breeze-int4'){throw 'INT4-only installation'}
$script:speechEngines.models=@{voxcpm=$true;breeze=$true;'breeze-int4'=$true;irodori=$true}
Set-VoiceModels 'voice' $null
Receive-FileImport @{request=10;result='preview';info=@{seconds=6.3;rate=24000;bits=16;channels=1};revision='r1'}
if($uiImportConfirm.IsEnabled -or $uiImportTranscriptField.Visibility -ne 'Visible' -or
    $uiImportModelZh.SelectedValue -ne 'breeze-int4' -or $uiImportModelJa.SelectedValue -ne 'irodori'){throw 'initial import'}
if(($uiImportModelZh.Items.Tag -join ',') -ne 'breeze-int4,breeze,voxcpm' -or ($uiImportModelJa.Items.Tag -join ',') -ne 'irodori,voxcpm'){throw 'wrong model list'}
$script:importPanel.request=11
Receive-FileImport @{request=11;result='preview';info=@{seconds=6.3;rate=24000;bits=16;channels=1};revision='r2';suggestedText='核对原文。'}
$zhInputs=$script:voiceForms.voice.styles.zh
$jaInputs=$script:voiceForms.voice.styles.ja
$clean=(Get-VoiceDraft 'voice').voiceStyles
foreach($lang in 'zh','ja'){
    $cfg=$clean[$lang]
    if(!$cfg -or $cfg.dynamic -or $cfg.prompt -or $cfg.temperature -or ($cfg.tones.Values -join '')){throw 'new voice acquired a prompt'}
}
if($zhInputs.sampling.Visibility -ne 'Visible' -or $jaInputs.sampling.Visibility -ne 'Collapsed' -or
   $zhInputs.restore.Visibility -ne 'Collapsed'){throw 'wrong style controls'}
$zhInputs.body.IsExpanded=$true
$zhInputs.prompt.Text='轻巧自然'
$zhInputs.dynamic.IsChecked=$true
$zhInputs.bright.Text='雀跃'
$jaInputs.body.IsExpanded=$true
$jaInputs.prompt.Text='穏やかに'
$jaInputs.dynamic.IsChecked=$true
$jaInputs.tease.Text='からかうように'
if($zhInputs.tones.Visibility -ne 'Visible' -or $jaInputs.tones.Visibility -ne 'Visible'){throw 'missing tone fields'}
foreach($bad in 'abc','NaN','0','0.09','2.01','9,5'){
    $zhInputs.temperature.Text=$bad
    if($uiImportConfirm.IsEnabled -or $zhInputs.summary.Text -notmatch '采样温度'){throw 'bad temperature'}
}
foreach($valid in '0.1','2','','0.65'){
    $zhInputs.temperature.Text=$valid
    if(!$uiImportConfirm.IsEnabled){throw 'valid temperature refused'}
}
$zhInputs.dynamic.IsChecked=$false
if($zhInputs.tones.Visibility -ne 'Collapsed' -or $zhInputs.bright.Text -ne '雀跃'){throw 'lost tone draft'}
$zhInputs.dynamic.IsChecked=$true
$uiImportLanguages.SelectedIndex=2
$jaDraft=Get-VoiceDraft 'voice'
if($jaDraft.voiceStyles.zh -or $jaDraft.voiceStyles.ja.temperature -or $jaDraft.voiceStyles.ja.prompt -ne '穏やかに' -or
   $jaDraft.voiceStyles.ja.tones.tease -ne 'からかうように'){throw 'wrong Japanese style'}
$uiImportLanguages.SelectedIndex=0
$uiImportModelZh.SelectedValue='breeze'
$uiImportModelJa.SelectedValue='voxcpm'
if($jaInputs.card.Visibility -ne 'Collapsed' -or (Get-VoiceDraft 'voice').voiceStyles.ja){throw 'VoxCPM inherited style settings'}
$uiImportModelJa.SelectedValue='irodori'
if((Get-VoiceDraft 'voice').voiceStyles.ja.prompt -ne '穏やかに'){throw 'lost Irodori draft'}
$uiImportModelJa.SelectedValue='voxcpm'
if(!$uiImportConfirm.IsEnabled -or $uiImportRefText.Text -ne '核对原文。'){throw 'missing local suggestion'}
if($window.FindName('ImportBreezeStreaming') -or $window.FindName('VoiceEditBreezeStreaming')){throw 'streaming is not a voice setting'}
$uiImportModelZh.SelectedValue='breeze-int4'
$int4=Get-VoiceDraft 'voice'
if($int4.ttsModels.zh -ne 'breeze-int4' -or $int4.refText -ne '核对原文。' -or $int4.ContainsKey('breezeStreaming') -or
    $uiImportModelWarning.Visibility -ne 'Collapsed'){throw 'INT4 import draft'}
$uiImportRefText.Text=''
if($uiImportConfirm.IsEnabled -or $uiImportTranscriptField.Visibility -ne 'Visible'){throw 'require transcript'}
$uiImportRefText.Text='  '
if($uiImportConfirm.IsEnabled){throw 'whitespace'}
$uiImportRefText.Text='回来了呀！我还想着，等你回来一起吃蛋糕呢。'
if(!$uiImportConfirm.IsEnabled){throw 'cannot import'}
$uiImportLanguages.SelectedIndex=2
if($uiImportZhField.Visibility -ne 'Collapsed' -or $uiImportTranscriptField.Visibility -ne 'Collapsed' -or
    $uiImportJaField.Visibility -ne 'Visible' -or (Get-VoiceDraft 'voice').refText -or
    (Get-VoiceDraft 'voice').ContainsKey('breezeStreaming')){throw 'cannot restrict to Japanese'}
$uiImportLanguages.SelectedIndex=1
if($uiImportJaField.Visibility -ne 'Collapsed' -or (Get-VoiceDraft 'voice').ttsModels.ja){throw 'cannot restrict to Mandarin'}
$uiImportLanguages.SelectedIndex=0
$uiImportConfirm.RaiseEvent([Windows.RoutedEventArgs]::new([Windows.Controls.Primitives.ButtonBase]::ClickEvent))
$sent=$script:worker.StandardInput.ToString()|ConvertFrom-Json
if($sent.ttsModels.zh -ne 'breeze-int4' -or $sent.ttsModels.ja -ne 'voxcpm' -or $sent.refText -ne $uiImportRefText.Text){throw 'missing fields on import'}
if($sent.PSObject.Properties['breezeStreaming']){throw 'voice import sent a playback preference'}
if($sent.voiceStyles.zh.temperature -ne 0.65 -or !$sent.voiceStyles.zh.dynamic -or $sent.voiceStyles.zh.tones.bright -ne '雀跃' -or
    $sent.voiceStyles.zh.prompt -ne '轻巧自然' -or $sent.voiceStyles.ja){throw 'incorrect import style'}
Receive-FileImport @{request=$sent.request;result='transcript'}
if(!$uiImportConfirm.IsEnabled -or !$uiImportRefText.Text -or !$uiImportWarning.Text){throw 'lost rejected draft'}
$script:worker.StandardInput=[IO.StringWriter]::new()
$sent.ttsModels.zh='breeze'
$clip=[pscustomobject]@{id='u123';name='示例声线';ttsModels=$sent.ttsModels;refText=$sent.refText;imported=$true}
$script:voiceClips=@{u123=$clip}
$quiet=[pscustomobject]@{id='u456';name='另一条声线';ttsModels=$sent.ttsModels;refText=$sent.refText;breezeStreaming=$false}
$script:slots.astra.menu.voices=@($clip,$quiet)
$script:slots.astra.menu.voiceRevision='r2'
$edited=$script:voiceForms.voiceEdit.styles.zh
$styled=[pscustomobject]@{id='test';name='试用';ttsModels=@{zh='breeze-int4';ja='voxcpm'};refText=$sent.refText;voiceStyles=$sent.voiceStyles;presetStyles=$sent.voiceStyles}
$script:slots.astra.menu.voices+=@($styled)
Open-VoiceEditor 'test'
# The top of the modal overlaps the draggable header. Check the inherited
# chrome setting because raising Click directly bypasses native hit testing.
if(![Windows.Shell.WindowChrome]::GetIsHitTestVisibleInChrome($uiVoiceEditAdd)){
    throw 'The draggable caption intercepts the voice import button'
}
if($uiVoiceEditModelZh.SelectedValue -ne 'breeze-int4' -or $edited.card.Visibility -ne 'Visible'){throw 'INT4 settings unavailable'}
$uiVoiceEditModelZh.SelectedValue='breeze'
if(!$uiVoiceEditSave.IsEnabled -or (Get-VoiceDraft 'voiceEdit').voiceStyles.zh.tones.bright -ne '雀跃'){throw 'lost INT4 style switching to BF16'}
$uiVoiceEditModelZh.SelectedValue='breeze-int4'
if($uiVoiceEditSave.IsEnabled -or $edited.prompt.Text -ne '轻巧自然' -or $edited.bright.Text -ne '雀跃' -or
   $edited.temperature.Text -ne '0.65' -or $edited.restore.Visibility -ne 'Visible'){throw 'style not restored'}
$edited.body.IsExpanded=$true
$edited.temperature.Text='2.5'
if($uiVoiceEditSave.IsEnabled){throw 'invalid temperature allowed'}
$edited.temperature.Text='0.65'
$edited.clear.RaiseEvent([Windows.RoutedEventArgs]::new([Windows.Controls.Primitives.ButtonBase]::ClickEvent))
$plain=(Get-VoiceDraft 'voiceEdit').voiceStyles.zh
if(!$uiVoiceEditSave.IsEnabled -or $plain.dynamic -or $plain.prompt -or $plain.temperature -or ($plain.tones.Values -join '') -or
    $uiVoiceEditRefText.Text -ne $sent.refText){throw 'did not clear only voice settings'}
$edited.restore.RaiseEvent([Windows.RoutedEventArgs]::new([Windows.Controls.Primitives.ButtonBase]::ClickEvent))
if($uiVoiceEditSave.IsEnabled -or (Get-VoiceDraft 'voiceEdit').voiceStyles.zh.tones.bright -ne '雀跃'){throw 'restore preset'}
$edited.soft.Text='特别轻柔'
if(!$uiVoiceEditSave.IsEnabled){throw 'tone-only edit'}
$uiVoiceEditSave.RaiseEvent([Windows.RoutedEventArgs]::new([Windows.Controls.Primitives.ButtonBase]::ClickEvent))
$patch=$script:worker.StandardInput.ToString()|ConvertFrom-Json
if($patch.PSObject.Properties['breezeStreaming']){throw 'voice editor sent a playback preference'}
if($patch.voiceStyles.zh.tones.soft -ne '特别轻柔' -or $patch.voiceStyles.zh.temperature -ne 0.65){throw 'edit style omitted'}
Receive-FileImport @{request=$patch.request;result='style'}
if(!$uiVoiceEditSave.IsEnabled -or $uiVoiceEditStatus.Text -notmatch '风格' -or $edited.soft.Text -ne '特别轻柔'){throw 'did not retain invalid draft'}
$script:worker.StandardInput=[IO.StringWriter]::new()
$script:speechEngines.models.voxcpm=$false
$legacy=[pscustomobject]@{id='u789';name='旧录音';imported=$true}
$onlyJa=[pscustomobject]@{id='u999';name='日语旧录音';language='ja';imported=$true}
$script:slots.astra.menu.voices+=@($legacy,$onlyJa)
Open-VoiceEditor 'u789'
if($edited.prompt.Text -or $edited.prompt.CanUndo -or $edited.restore.Visibility -ne 'Collapsed'){throw 'style leaked across voices'}
if($uiVoiceEditModelZh.SelectedItem.IsEnabled -or (Get-VoiceDraft 'voiceEdit').ttsModels.zh -ne 'voxcpm' -or
    $uiVoiceEditSave.IsEnabled -or $uiVoiceEditModelWarning.Text -notmatch '原声线'){throw 'legacy voice silently changed'}
$uiVoiceEditName.Text='只改名字'
if(!$uiVoiceEditSave.IsEnabled -or (Get-VoiceDraft 'voiceEdit').ttsModels.zh -ne 'voxcpm'){throw 'rename lost old voice'}
$uiVoiceEditModelZh.SelectedValue='breeze'
if($uiVoiceEditSave.IsEnabled -or $uiVoiceEditTranscriptField.Visibility -ne 'Visible'){throw 'switch to Breeze without transcript'}
$uiVoiceEditList.SelectedValue='u999'
$uiVoiceEditLanguages.SelectedValue='both'
if($uiVoiceEditModelZh.Items.Count -ne 2 -or $uiVoiceEditModelZh.SelectedValue -ne 'breeze-int4' -or
    $uiVoiceEditModelJa.Items.Count -ne 1 -or $uiVoiceEditModelJa.SelectedValue -ne 'irodori'){throw 'legacy option leaked to other voice'}
$uiVoiceEditList.SelectedValue='u123'
if($uiVoiceEditModelJa.SelectedItem.IsEnabled -or (Get-VoiceDraft 'voiceEdit').ttsModels.ja -ne 'voxcpm' -or
    $uiVoiceEditModelZh.Items.Count -ne 2){throw 'explicit legacy Japanese mapping lost'}
$script:speechEngines.models.voxcpm=$true
Open-VoiceEditor 'u123'
if($uiVoiceEditSave.IsEnabled -or $uiVoiceEditModelZh.SelectedValue -ne 'breeze' -or
    $uiVoiceEditModelJa.SelectedValue -ne 'voxcpm' -or $uiVoiceEditRefText.Text -ne $sent.refText){throw 'reopen'}
$uiVoiceEditList.SelectedValue='u456'
if($uiVoiceEditSave.IsEnabled -or (Get-VoiceDraft 'voiceEdit').ContainsKey('breezeStreaming')){throw 'old playback field leaked into voice editor'}
$uiVoiceEditModelZh.SelectedValue='breeze-int4'
$int4=Get-VoiceDraft 'voiceEdit'
if(!$uiVoiceEditSave.IsEnabled -or $int4.ttsModels.zh -ne 'breeze-int4' -or $int4.refText -ne $sent.refText -or
    $int4.ContainsKey('breezeStreaming') -or $uiVoiceEditTranscriptField.Visibility -ne 'Visible'){throw 'INT4 edit'}
$uiVoiceEditModelZh.SelectedValue='breeze'
if($uiVoiceEditSave.IsEnabled){throw 'Breeze variant restored'}
Open-VoiceEditor 'u123'
$uiVoiceEditRefText.Text=''
if($uiVoiceEditSave.IsEnabled){throw 'accepted empty transcript'}
$uiVoiceEditRefText.Text='修改原声逐字稿。'
if(!$uiVoiceEditSave.IsEnabled){throw 'transcript only edit'}
$uiVoiceEditRefText.Text=$sent.refText
$uiVoiceEditModelJa.SelectedValue='irodori'
if(!$uiVoiceEditSave.IsEnabled){throw 'model only edit'}
$script:speechEngines.models.breeze=$false
if((Test-SelectedModel 'u123' 'zh') -or !(Test-SelectedModel 'u123' 'ja')){throw 'availability'}
$uiVoiceEditModelZh.SelectedValue='voxcpm'
if($uiVoiceEditTranscriptField.Visibility -ne 'Collapsed' -or !$uiVoiceEditSave.IsEnabled){throw 'switched off Breeze'}
$uiVoiceEditSave.RaiseEvent([Windows.RoutedEventArgs]::new([Windows.Controls.Primitives.ButtonBase]::ClickEvent))
$edit=$script:worker.StandardInput.ToString()|ConvertFrom-Json
if($edit.operation -ne 'update' -or $edit.ttsModels.zh -ne 'voxcpm' -or $edit.ttsModels.ja -ne 'irodori' -or
    $edit.PSObject.Properties['refText'] -or $edit.PSObject.Properties['breezeStreaming']){throw 'stale Breeze fields'}

# A language can have multiple installed engines. The selected voice, not
# general language availability, determines trial readiness and the label.
function Get-EditorValue([string]$key){return $script:stats[$key]}
$script:hasReport=$true
$script:state='online'
$script:stats=@{callAvailable=$true;callSound='zh';ttsZh='u123';ttsJa='u123';asrModel='sensevoice'}
$script:speechEngines.asr=$true
$script:localAsrLabel='DeepSeek'
$script:localAsrCall=$true
$clip | Add-Member -NotePropertyName sha256 -NotePropertyValue ('a'*64)
Set-CallVoiceCatalog @($clip)
Sync-CallCenter $false $true
if($uiCenterTrial.IsEnabled -or $uiCenterHint.Text -notmatch '未安装 Breeze TTS 2'){throw 'missing selected engine'}
$clip.ttsModels.zh='breeze-int4'
Sync-CallCenter $false $true
if(!$uiCenterTrial.IsEnabled -or $uiCenterDescription.Text -notmatch 'Breeze TTS 2 INT4'){throw 'INT4 trial'}
$script:speechEngines.models['breeze-int4']=$false
Sync-CallCenter $false $true
if($uiCenterTrial.IsEnabled -or $uiCenterHint.Text -notmatch '未安装 Breeze TTS 2 INT4'){throw 'missing INT4 model'}
$script:speechEngines.models['breeze-int4']=$true
$clip.ttsModels.zh='breeze'
Sync-CallCenter $false $true
if($uiAsrSettings.Visibility -ne 'Visible' -or $uiSenseLanguageRow.Visibility -ne 'Visible'){throw 'missing SenseVoice settings'}
if($uiModelStreamingRow.Visibility -ne 'Visible' -or $uiModelStreaming.IsChecked -or !$uiAudioStreaming.IsChecked){throw 'local streaming defaults'}
$script:stats.callSound='native'
Sync-CallCenter $false $true
if($uiCenterVoice.Tag -ne 'ttsJa' -or !$uiCenterTrial.IsEnabled -or $uiCenterDescription.Text -notmatch 'DeepSeek.*VoxCPM 2'){throw 'Japanese fallback'}
$script:speechEngines.models.breeze=$true
Sync-CallCenter $false $true
if($uiCenterVoice.Tag -ne 'ttsZh' -or !$uiCenterTrial.IsEnabled -or $uiCenterDescription.Text -notmatch 'DeepSeek.*Breeze TTS 2'){throw 'local speech model'}
$script:stats.asrModel='qwen3-asr-0.6b-int8'
Sync-CallCenter $false $true
if($uiCenterHint.Text -notmatch '选 4 安装 Qwen3-ASR'){throw 'missing Qwen ASR installation hint'}
$script:speechEngines.asr=$false
$script:speechEngines.qwenAsr=$true
Sync-CallCenter $false $true
if($uiCenterHint.Text -match '安装' -or $uiCenterDescription.Text -notmatch 'Qwen3-ASR.*DeepSeek.*Breeze TTS 2'){throw 'wrong ASR availability'}
if($uiAsrSettings.Visibility -ne 'Visible' -or $uiSenseLanguageRow.Visibility -ne 'Collapsed'){throw 'Qwen language or pause controls'}
$script:localAsrCall=$false
$script:subscriptionCall=$true
$script:stats.callSound='zh'
Sync-CallCenter $false $true
if($uiCenterDescription.Text -notmatch '订阅.*Breeze TTS 2' -or !$uiCenterTrial.IsEnabled){throw 'subscription dubbing'}
if($uiAsrSettings.Visibility -ne 'Collapsed'){throw 'local ASR controls in realtime subscription'}
if($uiModelStreamingRow.Visibility -ne 'Collapsed' -or $uiAudioStreaming.Visibility -ne 'Visible'){throw 'realtime subscription streaming controls'}
$script:stats.callSound='native'
Sync-CallCenter $false $true
if($uiCenterTrialBar.Visibility -ne 'Collapsed' -or $uiCenterDescription.Text -ne 'GPT-Live 订阅'){throw 'native subscription'}
$script:subscriptionCall=$false
$script:stats.callSound='ja'
Sync-CallCenter $false $true
if($uiCenterDescription.Text -notmatch '日语配音.*VoxCPM 2' -or !$uiCenterTrial.IsEnabled){throw 'API dubbing'}
if($uiAsrSettings.Visibility -ne 'Collapsed'){throw 'local ASR controls in realtime API'}
if($uiModelStreamingRow.Visibility -ne 'Collapsed' -or $uiAudioStreaming.Visibility -ne 'Visible'){throw 'realtime API streaming controls'}

# Opening import on QQ must follow the private-chat language, independently
# of the call center. Use the fake worker and never open a file picker.
function Get-ImportFile {return 'qq-voice.wav'}
[void](Close-FileImport $true)
$script:tab='QQ'
foreach($language in 'zh','ja'){
    $uiQQVoiceZh.IsChecked=$language -eq 'zh'
    $uiQQVoiceJa.IsChecked=$language -eq 'ja'
    [void]$script:worker.StandardInput.GetStringBuilder().Clear()
    Open-FileImport 'voice'
    if($zhInputs.prompt.Text -or $jaInputs.prompt.Text -or $zhInputs.dynamic.IsChecked -or $jaInputs.body.IsExpanded){throw 'stale style on new voice'}
    $request=$script:worker.StandardInput.ToString()|ConvertFrom-Json
    if($request.action -ne 'preview' -or $request.kind -ne 'voice' -or
        $uiImportLanguages.SelectedItem.Tag -ne $language){throw 'QQ import language'}
    [void](Close-FileImport $true)
}
# Fully populated non-ASCII prompts are escaped on the private bridge.
$script:tab='Live'
[void]$script:worker.StandardInput.GetStringBuilder().Clear()
Open-FileImport 'voice'
Receive-FileImport @{request=$script:importPanel.request;result='preview';info=@{seconds=6.3;rate=24000;bits=16;channels=1};revision='r3'}
[void]$script:worker.StandardInput.GetStringBuilder().Clear()
$uiImportLanguages.SelectedIndex=0
$uiImportRefText.Text='声'*1000
foreach($fields in $zhInputs,$jaInputs){
    $fields.body.IsExpanded=$true
    $fields.prompt.Text='柔'*240
    $fields.dynamic.IsChecked=$true
    foreach($tone in $script:voiceTones){$fields[$tone].Text='轻'*160}
}
$size=[Windows.Size]::new($window.Width,$window.Height)
$window.Content.Measure($size)
$window.Content.Arrange([Windows.Rect]::new($size))
$window.Content.UpdateLayout()
if($uiImportBody.ScrollableHeight -le 0 -or $uiImportBody.ViewportHeight -lt 150 -or
    $uiImportCard.ActualHeight -gt $size.Height){throw 'expanded settings cannot scroll'}
$uiImportConfirm.RaiseEvent([Windows.RoutedEventArgs]::new([Windows.Controls.Primitives.ButtonBase]::ClickEvent))
$line=$script:worker.StandardInput.ToString()
$record=$line|ConvertFrom-Json
if($line.Length -le 8192 -or $line.Length -gt 32768 -or
    $record.voiceStyles.ja.tones.bright.Length -ne 160 -or $record.voiceStyles.zh.prompt.Length -ne 240){throw 'long style payload lost'}
[void](Close-FileImport $true)
$window.Close()
Write-Output 'tts-ui-ok'
