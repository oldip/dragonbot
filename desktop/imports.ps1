# Local-only file chooser. The private pipe carries the selection, not the
# contents. The worker reads and verifies the source again on confirmation.
$script:importPanel=$null
$script:importSerial=0

# Per-language model selectors are shared by import and edit. A saved voice
# with no routing fields keeps the historical Mandarin / Japanese engines.
$script:voiceForms=@{
    voice=@{language=$uiImportLanguages;zh=$uiImportModelZh;ja=$uiImportModelJa
        zhField=$uiImportZhField;jaField=$uiImportJaField;refField=$uiImportTranscriptField
        text=$uiImportRefText;warning=$uiImportModelWarning;stylePanel=$uiImportStyles;scroll=$uiImportBody;styles=@{}}
    voiceEdit=@{language=$uiVoiceEditLanguages;zh=$uiVoiceEditModelZh;ja=$uiVoiceEditModelJa
        zhField=$uiVoiceEditZhField;jaField=$uiVoiceEditJaField;refField=$uiVoiceEditTranscriptField
        text=$uiVoiceEditRefText;warning=$uiVoiceEditModelWarning;stylePanel=$uiVoiceEditStyles;scroll=$uiVoiceEditBody;styles=@{}}
}
$script:voiceTones='quiet','warm','tease','bright','soft'
function Set-VoiceStyleFields($fields,$value){
    $script:settingVoiceStyle=$true
    try{
        Set-MemoryField $fields.prompt ([string]$value.prompt)
        Set-MemoryField $fields.temperature ([string]$value.temperature)
        $fields.dynamic.IsChecked=[bool]$value.dynamic
        foreach($tone in $script:voiceTones){Set-MemoryField $fields[$tone] ([string]$value.tones.$tone)}
    }finally{$script:settingVoiceStyle=$false}
}
function Update-VoiceStyleButtons {
    if($script:settingVoiceStyle){return}
    if($script:importPanel.kind -eq 'voiceEdit'){
        Set-VoiceEditStatus ''
        Update-VoiceEditButtons
    }elseif($script:importPanel.kind -eq 'voice'){
        Update-VoiceImportButtons
    }
}
# No single shared input buffer: switching between models or languages must keep
# both drafts, and the editor must never reuse fields from the import dialog.
foreach($form in $script:voiceForms.Values){
    foreach($lang in 'zh','ja'){
        $card=$window.FindResource('VoiceStyleEditor').LoadContent()
        [void]$form.stylePanel.Children.Add($card)
        $fields=@{card=$card}
        foreach($name in @('Body','Heading','Summary','Prompt','Dynamic','Tones','Sampling','Temperature','Range','Restore','Clear')+$script:voiceTones){
            $fields[$name]=$card.FindName($name.Substring(0,1).ToUpperInvariant()+$name.Substring(1))
        }
        $form.styles[$lang]=$fields
        $fields.heading.Text=if($lang -eq 'zh'){'中文风格 · Breeze'}else{'日语风格 · Irodori'}
        if($lang -ne 'zh'){$fields.sampling.Visibility='Collapsed'}
        foreach($field in @('prompt','temperature')+$script:voiceTones){
            $fields[$field].Add_TextChanged({Update-VoiceStyleButtons})
        }
        $fields.dynamic.Add_Checked({Update-VoiceStyleButtons})
        $fields.dynamic.Add_Unchecked({Update-VoiceStyleButtons})
        $fields.clear.Tag=$lang
        $fields.restore.Tag=$lang
        $fields.clear.Add_Click({
            $current=$script:voiceForms[$script:importPanel.kind].styles[$this.Tag]
            Set-VoiceStyleFields $current $null
            Update-VoiceStyleButtons
        })
        $fields.restore.Add_Click({
            $current=$script:voiceForms[$script:importPanel.kind].styles[$this.Tag]
            Set-VoiceStyleFields $current $current.preset
            Update-VoiceStyleButtons
        })
        $fields.body.Tag=$form.scroll
        $fields.body.Add_Expanded({
            $this.UpdateLayout()
            $scroll=$this.Tag
            $top=$this.TranslatePoint([Windows.Point]::new(0,0),$scroll).Y
            $scroll.ScrollToVerticalOffset($scroll.VerticalOffset+$top-10)
        })
    }
}
function Get-VoiceStyleDraft($fields,$lang){
    $value=@{prompt=$fields.prompt.Text.Trim();dynamic=[bool]$fields.dynamic.IsChecked;tones=@{}}
    foreach($tone in $script:voiceTones){$value.tones[$tone]=$fields[$tone].Text.Trim()}
    $temperature=$fields.temperature.Text.Trim()
    if($lang -eq 'zh' -and $temperature){
        $number=0.0
        $valid=[double]::TryParse($temperature,[Globalization.NumberStyles]::AllowDecimalPoint,
            [Globalization.CultureInfo]::InvariantCulture,[ref]$number)
        if(!$valid -or [double]::IsNaN($number) -or $number -lt 0.1 -or $number -gt 2){return $null}
        $value.temperature=$number
    }
    return $value
}
function Test-VoiceStyleChanged($value,$saved){
    if(!$value){return $false}
    if($value.prompt -cne [string]$saved.prompt -or $value.dynamic -ne [bool]$saved.dynamic -or
       $value.temperature -ne $saved.temperature){return $true}
    foreach($tone in $script:voiceTones){
        if($value.tones[$tone] -cne [string]$saved.tones.$tone){return $true}
    }
    return $false
}
function Test-BreezeModel([string]$model){
    return $model -in 'breeze','breeze-int4'
}
function Set-VoiceModels([string]$kind,$clip){
    $form=$script:voiceForms[$kind]
    $form.scroll.ScrollToTop()
    foreach($lang in 'zh','ja'){
        $fields=$form.styles[$lang]
        $fields.body.IsExpanded=$false
        $fields.preset=$clip.presetStyles.$lang
        $fields.restore.Content=if($lang -eq 'ja' -and $clip.id -ne 'iro'){'使用银龙预设'}else{'恢复预设'}
        $fields.restore.Visibility=if($fields.preset){'Visible'}else{'Collapsed'}
        Set-VoiceStyleFields $fields $clip.voiceStyles.$lang
        $box=$form[$lang]
        $chosen=Get-VoiceModel $clip $lang
        $installed=$script:speechEngines.models
        $box.Items.Clear()
        foreach($id in $script:voiceModelChoices[$lang]){
            $legacyMissing=$id -eq 'voxcpm' -and !$installed.voxcpm
            if($legacyMissing -and $chosen -ne $id){continue}
            # Keep a missing legacy route intact until the owner explicitly changes it.
            $item=[Windows.Controls.ComboBoxItem]::new()
            $item.Tag=$id
            if($id -eq 'breeze-int4'){$item.ToolTip='显存 8 GB 及以下推荐 INT4，可与原版共用 Python 环境。'}
            if($id -eq 'breeze'){$item.ToolTip='原版 Breeze TTS 2（BF16）'}
            $item.IsEnabled=!$legacyMissing
            $item.Content=if($legacyMissing){'原模型不可用'}else{Get-VoiceModelName $id}
            if(!$legacyMissing -and $installed -and !$installed.$id){$item.Content+='（未安装）'}
            [void]$box.Items.Add($item)
        }
        $box.SelectedValue=$chosen
    }
    $transcript=if($clip.refText){$clip.refText}else{$clip.suggestedText}
    Set-MemoryField $form.text ([string]$transcript)
}
function Get-VoiceDraft([string]$kind){
    $form=$script:voiceForms[$kind]
    $language=$form.language.SelectedItem.Tag
    $models=@{}
    if($language -in 'zh','both'){$models.zh=$form.zh.SelectedItem.Tag}
    if($language -in 'ja','both'){$models.ja=$form.ja.SelectedItem.Tag}
    $draft=@{ttsModels=$models}
    if(Test-BreezeModel $models.zh){
        $draft.refText=$form.text.Text.Trim()
    }
    $styles=@{}
    foreach($lang in $models.Keys){
        if($models[$lang] -eq 'irodori' -or (Test-BreezeModel $models[$lang])){$styles[$lang]=Get-VoiceStyleDraft $form.styles[$lang] $lang}
    }
    if($styles.Count){$draft.voiceStyles=$styles}
    return $draft
}
function Update-VoiceModels([string]$kind,$draft){
    $form=$script:voiceForms[$kind]
    $models=$draft.ttsModels
    $form.zhField.Visibility=if($models.zh){'Visible'}else{'Collapsed'}
    $form.jaField.Visibility=if($models.ja){'Visible'}else{'Collapsed'}
    $form.refField.Visibility=if(Test-BreezeModel $models.zh){'Visible'}else{'Collapsed'}
    $valid=$true
    foreach($lang in 'zh','ja'){
        $fields=$form.styles[$lang]
        $show=$models[$lang] -eq 'irodori' -or (Test-BreezeModel $models[$lang])
        $fields.card.Visibility=if($show){'Visible'}else{'Collapsed'}
        if(!$show){continue}
        $style=$draft.voiceStyles[$lang]
        $fields.tones.Visibility=if($fields.dynamic.IsChecked){'Visible'}else{'Collapsed'}
        $fields.summary.Text=if(!$style){'请检查采样温度'}elseif($style.dynamic){'动态情绪'}
            elseif($style.prompt){'使用基础提示词'}else{'仅用参考音'}
        $fields.range.Foreground=$fields.summary.Foreground=if($style){$window.FindResource('Muted')}else{'#A6403D'}
        if(!$style){$valid=$false}
    }
    $missing=@(foreach($id in $models.Values){
        if($id -and $script:speechEngines.models -and !$script:speechEngines.models.$id){Get-VoiceModelName $id}
    })
    $form.warning.Visibility=if($missing.Count){'Visible'}else{'Collapsed'}
    $form.warning.Text=if($missing -contains 'VoxCPM 2'){'原声线使用的 VoxCPM 2 不可用。可以保留原设置，或改选其他模型后保存。'}
        elseif($missing.Count){(($missing | Select-Object -Unique) -join '、')+' 尚未安装。可以先保存，安装后才能合成。'}else{''}
    return ($valid -and $models.Count -gt 0 -and $null -notin $models.Values -and (!(Test-BreezeModel $models.zh) -or [bool]$draft.refText))
}
function Update-VoiceImportButtons {
    $pending=$script:importPanel
    if($pending.kind -ne 'voice' -or $pending.request -or $pending.sync){return}
    $valid=Update-VoiceModels 'voice' (Get-VoiceDraft 'voice')
    $uiImportConfirm.IsEnabled=$pending.ready -and $valid -and [bool]$uiImportName.Text.Trim()
}
foreach($box in $uiImportLanguages,$uiImportModelZh,$uiImportModelJa){
    $box.Add_SelectionChanged({Update-VoiceImportButtons})
}
foreach($box in $uiImportName,$uiImportRefText){$box.Add_TextChanged({Update-VoiceImportButtons})}
foreach($box in $uiVoiceEditModelZh,$uiVoiceEditModelJa){
    $box.Add_SelectionChanged({Update-VoiceLanguageNotice})
}
$uiVoiceEditRefText.Add_TextChanged({Set-VoiceEditStatus '';Update-VoiceEditButtons})

function Set-VoiceEditStatus([string]$text,[bool]$problem=$false){
    $uiVoiceEditStatus.Text=$text
    $uiVoiceEditStatus.Foreground=if($problem){'#A6403D'}else{'#357567'}
    $uiVoiceEditStatus.Visibility=if($text){'Visible'}else{'Collapsed'}
}
function Update-VoiceEditButtons {
    $edit=$script:importPanel
    if($edit.kind -ne 'voiceEdit' -or $edit.sync){return}
    $clip=$edit.clip
    $ready=!$edit.request
    $canEdit=$ready -and $edit.revision -and $clip
    $uiVoiceEditFields.IsEnabled=$ready
    $uiVoiceEditClose.IsEnabled=$ready
    $uiVoiceEditAdd.IsEnabled=$ready -and [bool]$edit.revision
    $uiVoiceEditHidden.IsEnabled=$ready
    $uiVoiceEditRemove.IsEnabled=$canEdit
    $name=$uiVoiceEditName.Text.Trim()
    # WPF may raise SelectionChanged before SelectedValue is committed.
    $language=$uiVoiceEditLanguages.SelectedItem.Tag
    $draft=Get-VoiceDraft 'voiceEdit'
    $valid=Update-VoiceModels 'voiceEdit' $draft
    $changed=$name -cne $clip.name -or $language -cne $edit.language
    foreach($lang in $draft.ttsModels.Keys){
        if($draft.ttsModels[$lang] -cne (Get-VoiceModel $clip $lang)){$changed=$true}
        if(Test-VoiceStyleChanged $draft.voiceStyles.$lang $clip.voiceStyles.$lang){$changed=$true}
    }
    if((Test-BreezeModel $draft.ttsModels.zh) -and $draft.refText -cne $clip.refText){$changed=$true}
    $uiVoiceEditSave.IsEnabled=$canEdit -and ($edit.operation -ne 'update' -or ($name -and $language -and $valid -and $changed))
    $uiVoiceEditReset.Visibility=if($clip.originalName -and $name -cne $clip.originalName){'Visible'}else{'Collapsed'}
}
function Update-VoiceLanguageNotice {
    $edit=$script:importPanel
    if($edit.kind -ne 'voiceEdit' -or $edit.operation -ne 'update' -or !$edit.clip -or $edit.sync -or !$edit.revision){return}
    $language=$uiVoiceEditLanguages.SelectedItem.Tag
    $changed=$language -cne $edit.language
    $warning=if($changed -and $language -in @('zh','ja')){Get-VoiceUsageNotice $edit.clip.id $true $language}
    $uiVoiceEditHint.Text=if($warning){$warning}
        elseif(!$changed){$edit.defaultHint}
        elseif($language -eq 'both'){'保存后，这条声线会同时出现在中文和日语列表里。'}
        elseif($language -eq 'zh'){'保存后，这条声线只会出现在中文列表里。'}
        else{'保存后，这条声线只会出现在日语列表里。'}
    $uiVoiceEditSave.Content=if($warning){'确认修改'}else{'保存修改'}
    $uiVoiceEditNote.Background=if($warning){'#FFF6E9'}else{'#F5F4FC'}
    $uiVoiceEditHint.Foreground=if($warning){'#884B12'}else{'#554A88'}
    $uiVoiceEditScroll.ScrollToTop()
    Set-VoiceEditStatus ''
    Update-VoiceEditButtons
}
function Show-VoiceEditSelection([bool]$confirm=$false){
    $edit=$script:importPanel
    if($edit.kind -ne 'voiceEdit' -or $edit.request -or $edit.sync){return}
    $clip=$edit.clips[[string]$uiVoiceEditList.SelectedItem.Tag]
    $edit.clip=$clip
    $edit.operation=if($confirm){'remove'}elseif($clip.hidden){'restore'}else{'update'}
    $edit.language=if($clip.language){$clip.language}else{'both'}
    $usage=if($clip -and !$clip.hidden){Get-VoiceUsageNotice $clip.id $confirm}else{''}
    $uiVoiceEditList.ToolTip=$clip.name
    $uiVoiceEditList.IsEnabled=!$confirm
    $uiVoiceEditAdd.Visibility=if($confirm){'Collapsed'}else{'Visible'}
    $uiVoiceEditHidden.Visibility=if(!$confirm -and $edit.hiddenCount){'Visible'}else{'Collapsed'}
    $uiVoiceEditHidden.Content=if($edit.archived){'返回声线库'}else{"已移出 ($($edit.hiddenCount))"}
    $uiVoiceEditFields.Visibility=if($clip){'Visible'}else{'Collapsed'}
    $uiVoiceEditOptions.Visibility=if($edit.operation -eq 'update'){'Visible'}else{'Collapsed'}
    $uiVoiceEditRemove.Content=if($clip.imported){'删除声线'}else{'从列表删除'}
    $uiVoiceEditRemove.Visibility=if($clip -and $edit.operation -eq 'update'){'Visible'}else{'Collapsed'}
    $uiVoiceEditClose.Content=if($confirm){'取消'}else{'关闭'}
    $uiVoiceEditSave.Visibility=if($clip){'Visible'}else{'Collapsed'}
    $uiVoiceEditSave.Content=if($confirm){'确认删除'}elseif($clip.hidden){'恢复声线'}else{'保存修改'}
    $uiVoiceEditSave.Background=if($confirm){'#B64054'}else{'#6957B7'}
    $uiVoiceEditSave.BorderBrush=$uiVoiceEditSave.Background
    $uiVoiceEditNote.Background=if($confirm){'#FFF1F3'}else{'#F5F4FC'}
    $uiVoiceEditHint.Foreground=if($confirm){'#9C3548'}else{'#554A88'}
    $language=switch($clip.language){'ja'{'仅日语'}'zh'{'仅中文'}default{'中文和日语'}}
    $origin=if($clip.imported){'本机导入'}elseif($clip.legacy){'旧版参考音'}else{'本机配置'}
    $uiVoiceEditDetail.Text=if($edit.operation -eq 'update'){$origin}else{"$language  ·  $origin"}
    $uiVoiceEditHint.Text=if(!$edit.revision){'声线库暂时无法读取，请检查本机声线库文件。'}
        elseif(!$clip -and $edit.hiddenCount){'当前列表为空。点「已移出」恢复声线，或导入新的 WAV 参考音。'}
        elseif(!$clip){'还没有本地声线。点「导入声线」，选择一段有权使用的 WAV 参考音。'}
        elseif($confirm -and $clip.imported){"从所有伙伴的声线库删除「$($clip.name)」？只删除库内副本，原始 WAV 会保留。"}
        elseif($confirm){"将「$($clip.name)」从所有伙伴的列表移出？参考音和配置文件会保留，可在「已移出」中恢复。"}
        elseif($clip.hidden){'已从所有伙伴的列表移出。恢复后可重新选用，不会替换现有选择。'}
        elseif($usage){$usage}
        else{'修改名称、语言或模型会保留参考音。已接通的电话沿用原来的声音。'}
    if($confirm -and $usage){$uiVoiceEditHint.Text+=[Environment]::NewLine+$usage}
    $uiVoiceEditScroll.ScrollToTop()
    $edit.defaultHint=$uiVoiceEditHint.Text
    $edit.sync=$true
    try{
        Set-MemoryField $uiVoiceEditName $clip.name
        $uiVoiceEditLanguages.SelectedValue=$edit.language
        Set-VoiceModels 'voiceEdit' $clip
    }finally{$edit.sync=$false}
    Set-VoiceEditStatus ''
    Update-VoiceEditButtons
    if($confirm){[void]$uiVoiceEditClose.Focus()}
}
function Open-VoiceEditor([string]$chosen='',[bool]$archived=$false){
    if($script:importPanel.request -or $script:memoryFlight -or !$script:connected -or $script:pendingUpdate){return}
    Stop-VoiceSample
    $menu=$script:slots[$script:activeId].menu
    $edit=@{kind='voiceEdit';id=$script:activeId;worker=$script:worker;revision=$menu.voiceRevision;ready=$true;sync=$true;clips=@{}}
    $script:importPanel=$edit
    $edit.hiddenCount=$menu.hiddenVoices.Count
    $edit.archived=$archived -and $edit.hiddenCount
    $entries=if($edit.archived){$menu.hiddenVoices}else{$menu.voices}
    $choices=@(foreach($clip in $entries){
        if(!$clip.id){continue}
        $edit.clips[$clip.id]=$clip
        $suffix=if($clip.hidden){'  ·  已移出'}elseif($clip.language -eq 'ja'){'  ·  日语'}elseif($clip.language -eq 'zh'){'  ·  中文'}else{''}
        [pscustomobject]@{Tag=$clip.id;Content=($clip.name+$suffix)}
    })
    if(!$edit.clips.ContainsKey($chosen) -and $choices.Count){$chosen=$choices[0].Tag}
    Set-CenterChoices $uiVoiceEditList $choices $chosen
    $edit.sync=$false
    $uiImportCard.Visibility='Collapsed'
    $uiVoiceEditor.Visibility='Visible'
    $uiImportShade.Visibility='Visible'
    Show-VoiceEditSelection
    if($choices.Count){[void]$uiVoiceEditList.Focus()}else{[void]$uiVoiceEditAdd.Focus()}
    Write-State $script:state
}
function Receive-VoiceEdit($pending,$item){
    $clip=$pending.clip
    if($item.result -in @('ok','conflict')){
        $nextId=if($pending.operation -eq 'remove' -and $item.result -eq 'ok'){''}else{$clip.id}
        Open-VoiceEditor $nextId
        if($item.result -eq 'conflict'){Set-VoiceEditStatus '声线列表有变化，已刷新，请核对后再操作。' $true;return}
        $verb=if($pending.operation -eq 'remove'){if($clip.imported){'已删除'}else{'已移出'}}elseif($pending.operation -eq 'restore'){'已恢复'}else{'已保存'}
        Set-VoiceEditStatus "$verb「$($item.name)」。"
        return
    }
    if($pending.operation -eq 'update'){Update-VoiceEditButtons}else{Show-VoiceEditSelection}
    $message=switch($item.result){
        'name' {'请以文字或数字开头，最多 40 个字，避免特殊符号。'}
        'language' {'请选择可用语言。'}
        'model' {'请选择该语言支持的 TTS 模型。'}
        'transcript' {'请按原声填写逐字稿，最多 1000 字，避免密钥或登录信息。'}
        'style' {'请检查风格提示词和采样温度，避免填写密钥或登录信息。'}
        'sameName' {'已有同名声线，请换一个名字。'}
        'busy' {'正在处理其他任务，请稍后重试。'}
        'library' {'声线库索引异常，已停止写入。'}
        'timeout' {'暂时没收到确认，请重新打开编辑窗口核对。'}
        default {'未能修改声线，请检查文件是否被占用。'}
    }
    Set-VoiceEditStatus $message $true
}
$uiVoiceEditList.Add_SelectionChanged({Show-VoiceEditSelection})
$uiVoiceEditLanguages.Add_SelectionChanged({Update-VoiceLanguageNotice})
$uiVoiceEditName.Add_TextChanged({Set-VoiceEditStatus '';Update-VoiceEditButtons})
$uiVoiceEditReset.Add_Click({$uiVoiceEditName.Text=$script:importPanel.clip.originalName})
$uiVoiceEditRemove.Add_Click({Show-VoiceEditSelection $true})
$uiVoiceEditClose.Add_Click({
    if($script:importPanel.operation -eq 'remove'){Show-VoiceEditSelection}
    else{[void](Close-FileImport)}
})
$uiVoiceEditAdd.Add_Click({Open-FileImport 'voice'})
$uiVoiceEditHidden.Add_Click({Open-VoiceEditor '' (!$script:importPanel.archived)})
$uiVoiceEditSave.Add_Click({
    $pending=$script:importPanel
    if($pending.kind -ne 'voiceEdit' -or !$pending.clip -or !$uiVoiceEditSave.IsEnabled){return}
    Send-FileImport 'apply'
})

function Close-FileImport([bool]$force=$false){
    if(!$force -and $script:importPanel.request -and $script:importPanel.action -eq 'apply'){return $false}
    $was=$script:importPanel
    $script:importPanel=$null
    $uiImportShade.Visibility='Collapsed'
    $uiVoiceEditor.Visibility='Collapsed'
    $uiImportCard.Visibility='Visible'
    $uiVoiceEditList.Items.Clear()
    Set-MemoryField $uiVoiceEditName ''
    Set-MemoryField $uiVoiceEditRefText ''
    Set-MemoryField $uiImportRefText ''
    foreach($form in $script:voiceForms.Values){
        foreach($fields in $form.styles.Values){
            $fields.preset=$null
            Set-VoiceStyleFields $fields $null
        }
    }
    $uiExportFields.Visibility='Collapsed'
    $uiImportChoose.Visibility='Visible'
    $uiImportChoose.Content='重新选择'
    $uiImportChoose.IsEnabled=$true
    $uiImportCancel.IsEnabled=$true
    foreach($field in $uiImportTitle,$uiImportFile,$uiImportSample,$uiImportHint,$uiImportSummary,$uiImportDetail,$uiImportWarning){$field.Text=''}
    Set-MemoryField $uiImportName ''
    $uiImportLanguages.SelectedIndex=0
    if($was){
        if($was.kind -eq 'export'){[void]$uiMemoryExport.Focus()}
        elseif($was.kind -eq 'memory'){[void]$uiMemoryImport.Focus()}
        elseif($script:tab -eq 'QQ'){[void]$uiQQVoiceImport.Focus()}
        else{[void]$uiCenterImport.Focus()}
        Write-State $script:state
    }
    return $true
}
function Get-ImportFile([string]$kind){
    $picker=New-Object Microsoft.Win32.OpenFileDialog
    $picker.Multiselect=$false
    $picker.CheckFileExists=$true
    if($kind -eq 'memory'){
        $picker.Title='导入记忆 · Astra v2 或每行一条的文本'
        $picker.Filter='记忆文件 (*.json, *.txt, *.md)|*.json;*.txt;*.md|Astra v2 (*.json)|*.json|纯文本 (*.txt, *.md)|*.txt;*.md'
    }else{
        $picker.Title='导入声线 · 选择有权使用的 WAV 参考音'
        $picker.Filter='WAV 参考音 (*.wav)|*.wav'
    }
    if($picker.ShowDialog($window) -eq $true){return $picker.FileName}
}
function Open-FileImport([string]$kind){
    if($script:importPanel.request -or $script:memoryFlight -or !$script:connected -or $script:pendingUpdate){return}
    if($kind -eq 'memory' -and !(Confirm-MemoryDiscard)){return}
    $target=$script:activeId
    $worker=$script:worker
    try{$file=Get-ImportFile $kind}catch{Show-Feedback '无法打开文件选择窗口。' $true;return}
    if(!$file -or !$script:connected -or $target -ne $script:activeId -or $worker -ne $script:worker){return}
    Stop-VoiceSample
    $entry=Get-Companion
    $script:importPanel=@{kind=$kind;file=$file;id=$target;worker=$worker;revision='';ready=$false}
    $uiVoiceEditor.Visibility='Collapsed'
    $uiImportCard.Visibility='Visible'
    $uiImportTitle.Text=if($kind -eq 'memory'){'导入记忆 · '+$entry.name}else{'导入声线'}
    $uiImportFile.Text=[IO.Path]::GetFileName($file)
    $uiImportSummary.Text='正在检查文件…'
    $uiImportSample.Text=''
    $uiImportSample.Visibility='Collapsed'
    $uiImportDetail.Text=''
    $uiImportWarning.Text=''
    $uiImportFields.Visibility='Collapsed'
    $uiImportHint.Text=if($kind -eq 'memory'){'预览不会写入记忆。'}else{'仅在本机读取 WAV 文件。'}
    $uiImportLanguages.SelectedIndex=if($kind -eq 'voice' -and $script:tab -eq 'Live'){
        if($uiSoundJa.IsChecked){2}else{1}
    }elseif($kind -eq 'voice' -and $script:tab -eq 'QQ'){
        if($uiQQVoiceZh.IsChecked){1}else{2}
    }else{0}
    if($kind -eq 'voice'){Set-VoiceModels 'voice' $null}
    $uiImportShade.Visibility='Visible'
    $uiImportConfirm.Content=if($kind -eq 'memory'){'确认合并'}else{'加入声线库'}
    [void]$uiImportCancel.Focus()
    Write-State $script:state
    Send-FileImport 'preview'
}
function Send-FileImport([string]$action){
    $pending=$script:importPanel
    if(!$pending -or $pending.request -or ($action -eq 'apply' -and !$pending.ready)){return}
    if(!$script:connected -or $pending.id -ne $script:activeId -or $pending.worker -ne $script:worker){
        [void](Close-FileImport $true)
        Show-Feedback '连接已变化，请重新选择文件。' $true
        return
    }
    $script:importSerial++
    $pending.request=$script:importSerial
    $pending.action=$action
    $pending.until=[datetime]::UtcNow.AddSeconds(25)
    $uiImportConfirm.IsEnabled=$false
    $uiImportChoose.IsEnabled=$false
    $uiImportCancel.IsEnabled=$action -ne 'apply'
    $uiImportFields.IsEnabled=$false
    $uiImportWarning.Text=''
    $req=@{type='import';kind=$pending.kind;request=$pending.request;action=$action;file=$pending.file;revision=$pending.revision}
    if($pending.kind -eq 'voiceEdit'){
        $req=@{type='import';kind='voiceEdit';request=$pending.request;action=$action;revision=$pending.revision;voiceId=$pending.clip.id;operation=$pending.operation}
        if($pending.operation -eq 'update'){
            $req.name=$uiVoiceEditName.Text.Trim()
            $req.language=$uiVoiceEditLanguages.SelectedItem.Tag
            $req+=Get-VoiceDraft 'voiceEdit'
        }
        Set-VoiceEditStatus ''
        Update-VoiceEditButtons
    }
    if($pending.kind -eq 'export'){
        $req=@{type='export';kind='memory';request=$pending.request;action=$action;revision=$pending.revision;sections=$pending.sections}
        $uiExportFields.IsEnabled=$false
    }
    if($pending.kind -eq 'voice' -and $action -eq 'apply'){
        $req.name=$uiImportName.Text.Trim()
        $req.language=$uiImportLanguages.SelectedItem.Tag
        $req+=Get-VoiceDraft 'voice'
    }
    try{
        $line=ConvertTo-BridgeLine $req
        # The private pipe escapes non-ASCII text, including both sets of prompts.
        $limit=if($pending.kind -in 'voice','voiceEdit'){32768}else{8192}
        if($line.Length -gt $limit){throw 'long path'}
        $pending.worker.StandardInput.WriteLine($line)
        $pending.worker.StandardInput.Flush()
    }catch{Receive-FileImport @{request=$pending.request;result='file'}}
}
function Get-ImportNotePosition($position){
    $label="第 $($position.noteNumber) 条记忆"
    if($position.lineNumber){$label+="（文件第 $($position.lineNumber) 行）"}
    return $label
}
function Receive-FileImport($item){
    $pending=$script:importPanel
    if(!$pending -or !$pending.request -or $item.request -ne $pending.request -or
        $pending.id -ne $script:activeId -or $pending.worker -ne $script:worker){return}
    $pending.request=0
    $voice=$pending.kind -eq 'voice'
    $uiImportChoose.IsEnabled=$true
    $uiImportCancel.IsEnabled=$true
    $uiImportFields.IsEnabled=$true
    if($pending.kind -eq 'voiceEdit'){Receive-VoiceEdit $pending $item;return}
    if($pending.kind -eq 'export'){Receive-MemoryExport $pending $item;return}
    $counts=$item.counts
    if($item.result -eq 'ok'){
        [void](Close-FileImport)
        if($voice){
            Open-VoiceEditor $item.id
            Set-VoiceEditStatus "已添加「$($item.name)」。关闭后可在通话或 QQ 中选用。"
        }else{
            $script:memoryDirty=$false
            $section=if($counts.notes){'notes'}elseif($counts.turns){'turns'}else{'summaries'}
            Open-MemorySection $section
            Show-Feedback "已合并 $($counts.notes) 条记忆、$($counts.turns) 轮对话和 $($counts.summaries) 份摘要。"
        }
        return
    }
    if($item.result -in @('preview','unchanged')){
        if($voice){
            $duration=[Math]::Round($item.info.seconds,1)
            $channels=if($item.info.channels -eq 1){'单声道'}else{'双声道'}
            $uiImportSummary.Text="WAV  ·  $duration 秒  ·  $channels"
            $uiImportDetail.Text="$($item.info.rate) Hz  ·  $($item.info.bits) 位"
            $name=[IO.Path]::GetFileNameWithoutExtension($pending.file)
            $name=($name -replace '[^\p{L}\p{N} _·.\-()（）]','').Trim()
            $name=$name -replace '^[^\p{L}\p{N}]+',''
            Set-MemoryField $uiImportName ($name.Substring(0,[Math]::Min(40,$name.Length)).TrimEnd('.',' '))
            Set-MemoryField $uiImportRefText ([string]$item.suggestedText)
            $uiImportFields.Visibility='Visible'
            $uiImportHint.Text='请只导入你有权使用的声音。参考音会复制到本机声线库，所有伙伴都能选用，当前选择保持不变。'
            [void]$uiImportName.Focus()
            $uiImportName.SelectAll()
        }else{
            $uiImportSummary.Text="新增 $($counts.notes) 条记忆、$($counts.turns) 轮对话和 $($counts.summaries) 份摘要"
            $uiImportDetail.Text="其中 $($counts.pinned) 条固定  ·  去重 $($counts.duplicates) 条  ·  跳过 $($counts.skipped) 条  ·  保留原摘要 $($counts.kept) 份"
            $uiImportSample.Text=[string]$item.sample
            if($item.sample){$uiImportSample.Visibility='Visible'}
            $uiImportHint.Text='只合并新内容。导入的对话排在本机对话之前，过长或敏感的内容会跳过。确认后会参与这位伙伴的聊天。'
        }
        $pending.revision=$item.revision
        $pending.ready=$item.result -eq 'preview'
        $uiImportWarning.Text=if($pending.ready){''}else{'没有可新增的内容。'}
        if(!$voice -and $item.longNotes){
            $labels=@($item.longNotes | ForEach-Object {Get-ImportNotePosition $_})
            $where=$labels -join '、'
            if($item.longNoteCount -gt $labels.Count){$where+="等 $($item.longNoteCount) 条记忆"}
            $uiImportWarning.Text+="$($where)超过 80 字，已跳过。如需导入，请拆成每条 2 到 80 字。"
        }
    }else{
        $uiImportWarning.Text=switch($item.result){
            'busy' {'正在回复消息，请稍后再试。'}
            'review' {'通话回忆还在整理中，请稍后再试。'}
            'calling' {'请在通话结束后合并记忆。'}
            'offline' {'请等这位伙伴启动完成后重试。'}
            'conflict' {'文件或本地内容有变化，请重新选择并预览。'}
            'secret' {'内容疑似含有密钥或登录信息，请移除后重试。'}
            'noteTooLong' {"$(Get-ImportNotePosition $item)太长，无法预览整个文件。请拆成每条 2 到 80 字后重试。"}
            'format' {'请用 UTF-8 编码，JSON 须为 Astra v2 格式，TXT 或 Markdown 每行写一条记忆。'}
            'tooLarge' {if($voice){'WAV 不能超过 32 MB。'}else{'记忆文件不能超过 4 MB。'}}
            'storage' {'记忆没有写入，请检查本机存储。'}
            'library' {'声线库索引异常，已停止写入。'}
            'wav' {'请选择 1–60 秒、8–96 kHz 的单声道或双声道 WAV，支持 PCM 或 32 位浮点。'}
            'model' {'请选择该语言支持的 TTS 模型。'}
            'transcript' {'请按原声填写逐字稿，最多 1000 字，避免密钥或登录信息。'}
            'style' {'请检查风格提示词和采样温度，避免填写密钥或登录信息。'}
            'duplicate' {"已导入为「$($item.name)」。请返回编辑声线，直接修改它的模型。"}
            'hidden' {"「$($item.name)」已从列表移出，可在编辑声线中恢复。"}
            'name' {'请用字母、汉字或数字开头，名称不超过 40 个字。'}
            'sameName' {'声线名称已存在，请换一个名字。'}
            'full' {'本机声线库已导入 64 条，请先删除不再使用的声线。'}
            'timeout' {'暂时没收到确认，请刷新后核对结果。'}
            default {'无法读取或保存文件。请选择本机文件，并检查文件权限。'}
        }
        if(!$pending.ready){
            $uiImportSummary.Text='没有导入'
            $uiImportDetail.Text=if($item.result -eq 'noteTooLong'){'修改并保存后，请重新选择这个文件。'}else{'可以重新选择一个文件。'}
        }
        if($item.result -notin @('busy','name','sameName','review','calling','model','transcript')){$pending.ready=$false}
    }
    $uiImportConfirm.IsEnabled=$pending.ready
    if($voice){Update-VoiceImportButtons}
}
$uiImportCancel.Add_Click({
    $back=$script:importPanel.kind -eq 'voice'
    if((Close-FileImport) -and $back){Open-VoiceEditor}
})
$uiImportChoose.Add_Click({
    if($script:importPanel.kind -eq 'export'){Open-MemoryExport}else{Open-FileImport $script:importPanel.kind}
})
$uiImportConfirm.Add_Click({
    if($script:importPanel.kind -eq 'export'){Save-MemoryExport}else{Send-FileImport 'apply'}
})
$uiMemoryImport.Add_Click({Open-FileImport 'memory'})

# A counts-only snapshot precedes the Save dialog. The worker never learns
# the destination. Discard the request on any account, process or data change.
function Open-MemoryExport {
    if($script:memoryDirty){Show-Feedback '先保存或还原当前修改，再导出记忆。' $true;return}
    if(!$script:connected -or $script:memoryFlight -or $script:importPanel.request){return}
    $script:importPanel=@{kind='export';id=$script:activeId;worker=$script:worker;revision='';ready=$false}
    $uiImportTitle.Text='导出记忆 · '+(Get-Companion).name
    $uiImportFile.Text='Astra v2  ·  适用于 DragonBot 和 AstraLink'
    $uiImportSummary.Text='正在统计可导出的内容…'
    $uiImportDetail.Text='按所选分类导出全部已保存内容，不受当前搜索和分页影响。'
    $uiImportSample.Visibility='Collapsed'
    $uiImportFields.Visibility='Collapsed'
    $uiExportFields.Visibility='Collapsed'
    $uiImportHint.Text='JSON 文件未加密，可能含有私人对话，请妥善保管。账号、密钥、向量索引和待跟进事项不在导出范围内。'
    $uiImportChoose.Content='重新统计'
    $uiImportConfirm.Content='另存为 JSON'
    $uiImportShade.Visibility='Visible'
    [void]$uiImportCancel.Focus()
    Write-State $script:state
    Send-FileImport 'preview'
}
function Update-ExportSelection {
    $picked=@($uiExportFields.Children|Where-Object {$_.IsEnabled -and $_.IsChecked})
    $uiImportConfirm.IsEnabled=$script:importPanel.ready -and !$script:importPanel.request -and $picked.Count -gt 0
}
function Get-ExportFile {
    $picker=New-Object Microsoft.Win32.SaveFileDialog
    $picker.Title='导出记忆 · 明文 JSON'
    $picker.Filter='Astra v2 (*.json)|*.json'
    $picker.DefaultExt='.json'
    $picker.OverwritePrompt=$true
    $picker.FileName='DragonBot-记忆-'+(Get-Date -Format 'yyyyMMdd-HHmmss')+'.json'
    if($picker.ShowDialog($window) -eq $true){return $picker.FileName}
}
function Save-MemoryExport {
    $pending=$script:importPanel
    if(!$pending.ready -or $pending.request -or $pending.kind -ne 'export'){return}
    $pending.sections=@($uiExportFields.Children|Where-Object {$_.IsEnabled -and $_.IsChecked}|ForEach-Object {$_.Tag})
    if(!$pending.sections.Count){return}
    try{
        $file=Get-ExportFile
        if(!$file -or $script:importPanel -ne $pending){return}
        if($file -notmatch '^[A-Za-z]:\\[^:]+\.json$'){throw 'Invalid file'}
        $pending.file=$file
        $pending.existed=[IO.File]::Exists($file)
    }catch{$uiImportWarning.Text='请选择本机上的 .json 文件。';return}
    Send-FileImport 'apply'
}
function Write-ExportFile($pending,[string]$payload){
    $bytes=[Convert]::FromBase64String($payload)
    $temp=$null
    try{
        if(!$bytes.Length -or $bytes.Length -gt 4194304){throw 'Size'}
        $file=$pending.file
        $candidate=Join-Path ([IO.Path]::GetDirectoryName($file)) ([IO.Path]::GetRandomFileName())
        $stream=[IO.File]::Open($candidate,'CreateNew','Write','None')
        $temp=$candidate
        try{$stream.Write($bytes,0,$bytes.Length);$stream.Flush($true)}finally{$stream.Dispose()}
        if($pending.existed){
            # Windows PowerShell otherwise coerces $null into an empty backup path.
            [IO.File]::Replace($temp,$file,[NullString]::Value)
        }else{[IO.File]::Move($temp,$file)}
        $temp=$null
    }finally{
        [Array]::Clear($bytes,0,$bytes.Length)
        if($temp){[IO.File]::Delete($temp)}
    }
}
function Receive-MemoryExport($pending,$item){
    $uiExportFields.IsEnabled=$true
    if($item.result -eq 'preview' -and $item.revision){
        $c=$item.counts
        $uiExportNotes.Content="长期记忆  ·  $($c.notes) 条"
        $uiExportTurns.Content="近期对话  ·  $($c.turns) 轮"
        foreach($box in $uiExportFields.Children){
            $box.IsEnabled=$c.($box.Tag) -gt 0
            $box.IsChecked=$box.IsEnabled -and $box.Tag -eq 'notes'
        }
        $uiExportFields.Visibility='Visible'
        $pending.revision=$item.revision
        $pending.ready=$uiExportFields.Children.IsEnabled -contains $true
        $uiImportSummary.Text=if($pending.ready){'选择要带走的内容'}else{'暂无可导出的内容'}
        if($c.skipped){$uiImportWarning.Text="已跳过 $($c.skipped) 项可能含链接、敏感信息或格式异常的内容。"}
    }elseif($item.result -eq 'ok' -and $pending.action -eq 'apply' -and $pending.file){
        try{
            Write-ExportFile $pending $item.payload
            [void](Close-FileImport)
            Show-Feedback '已保存明文 JSON，请妥善保管。'
            return
        }catch{$uiImportWarning.Text='保存失败，请换一个文件名或目录再试。'}
    }else{
        $pending.ready=$item.result -eq 'tooLarge'
        $uiImportWarning.Text=switch($item.result){
            'conflict' {'记忆有更新，请重新统计后再导出。'}
            'tooLarge' {'每份文件最多 4 MB，每类最多 4096 条。请分开选择分类。'}
            default {'未能导出，请检查连接后重新统计。'}
        }
    }
    Update-ExportSelection
}
foreach($option in $uiExportFields.Children){$option.Add_Click({Update-ExportSelection})}
$uiMemoryExport.Add_Click({Open-MemoryExport})
