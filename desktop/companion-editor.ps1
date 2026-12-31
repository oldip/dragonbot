# Local companion editor. PasswordBox values go only to DPAPI or the selected
# provider over a private pipe. They are never displayed, logged or passed as arguments.
$script:profileSync=$false
$script:profileDraft=$null
$script:catalogs=@{}
$script:routes=@{}
$script:routeDrafts=@{}
$script:pickRole='chat'
$script:roleNames=@{chat='聊天';voice='通话';aux='通话辅助'}
$script:providerNames=@{openai='OpenAI API';subscription='OpenAI 订阅';deepseek='DeepSeek API';custom='其他 API'}
$script:fields=@{
    chat=@{source=$uiCompanionChatSource;box=$uiCompanionModel;edit=$uiCompanionChatEdit;tip=$uiCompanionChatTip;choice=$uiCompanionChatChoice;effort=$uiCompanionChatEffort;auto=$uiCompanionChatAuto}
    voice=@{source=$uiCompanionCallSource;box=$uiCompanionVoiceModel;edit=$uiCompanionVoiceEdit;tip=$uiCompanionVoiceModelTip;choice=$uiCompanionVoiceChoice;effort=$uiCompanionVoiceEffort;auto=$uiCompanionVoiceAuto}
    aux=@{source=$uiCompanionAuxSource;box=$uiCompanionAuxModel;edit=$uiCompanionAuxEdit;tip=$uiCompanionAuxTip;choice=$uiCompanionAuxChoice;effort=$uiCompanionAuxEffort;auto=$uiCompanionAuxAuto}
}
$script:loginFields=@{
    openai=@{block=$uiCompanionOpenCredentials;box=$uiCompanionOpenKey;tip=$uiCompanionOpenTip;clear=$uiCompanionOpenClear;key='openaiKey'}
    deepseek=@{block=$uiCompanionDeepCredentials;box=$uiCompanionDeepKey;tip=$uiCompanionDeepTip;clear=$uiCompanionDeepClear;key='deepseekKey'}
    custom=@{block=$uiCompanionCustomCredentials;box=$uiCompanionCustomKey;tip=$uiCompanionCustomTip;clear=$uiCompanionCustomClear;key='customKey'}
}
$script:voiceLive='gpt-live-1.2'
$script:profileAvatars=@()
function Set-CompanionMessage([string]$text,[bool]$problem=$false){
    $uiCompanionMessage.Text=$text
    $uiCompanionMessage.Foreground=if($problem){'#AA4051'}else{'#626580'}
}
function Confirm-CompanionDiscard {
    if(!$script:profileDirty){return $true}
    return [Windows.MessageBox]::Show($window,'这位伙伴还有未保存的设置。要放弃修改吗？','伙伴管理','YesNo','Question','No') -eq 'Yes'
}
function Confirm-OtherWork {
    if($script:nativeRequest.action -eq 'create' -and [Windows.MessageBox]::Show($window,'正在创建项目声线。现在退出，已创建的声线可能来不及保存到本机。确定退出吗？','设计声线','YesNo','Question','No') -ne 'Yes'){return $false}
    if(!(Test-PeerBusy)){return $true}
    return [Windows.MessageBox]::Show($window,'其他伙伴还有通话或任务正在进行。退出会一起中断，确定退出吗？','伙伴管理','YesNo','Question','No') -eq 'Yes'
}
function Stop-CompanionLookup([string]$only=''){
    foreach($route in @($script:catalogs.Keys)){
        if($only -and $route -ne $only){continue}
        $catalog=$script:catalogs[$route]
        $job=$catalog.job
        $catalog.job=$null
        $catalog.due=$null
        if($job -and !$job.task.IsCompleted){$catalog.loaded=$false}
        if($job.process){
            try{if(!$job.process.HasExited){$job.process.Kill()}}catch{}
            $job.process.Dispose()
        }
    }
}
function Start-CompanionHelper($request){
    $exe=Find-Runtime
    if(!$exe){throw 'runtime'}
    $opts=[Diagnostics.ProcessStartInfo]::new()
    $opts.FileName=$exe
    $opts.Arguments='companion-tools.mjs'
    $opts.WorkingDirectory=Join-Path $repo 'src'
    $opts.UseShellExecute=$false
    $opts.CreateNoWindow=$true
    $opts.RedirectStandardInput=$true
    $opts.RedirectStandardOutput=$true
    $opts.RedirectStandardError=$true
    $opts.StandardOutputEncoding=$utf8
    foreach($key in 'NODE_OPTIONS','NODE_DEBUG','OPENAI_API_KEY','CODEX_API_KEY','DEEPSEEK_API_KEY'){$opts.EnvironmentVariables.Remove($key)}
    $opts.EnvironmentVariables['ASTRA_QQ_LOCAL']=$localRoot
    $opts.EnvironmentVariables['ASTRA_CODEX_ROUTE']=if($script:codexRouteSnapshot){[string]$script:codexRouteSnapshot}else{'local'}
    $proc=[Diagnostics.Process]::Start($opts)
    try{
        $proc.BeginErrorReadLine()
        $task=$proc.StandardOutput.ReadLineAsync()
        $proc.StandardInput.WriteLine((ConvertTo-BridgeLine $request))
        if($request.action -ne 'preview'){$proc.StandardInput.Close()}
        return @{process=$proc;task=$task;until=[datetime]::UtcNow.AddSeconds(16)}
    }catch{
        try{$proc.Kill()}catch{}
        $proc.Dispose()
        throw 'helper'
    }
}
function Invoke-LocalCompanionCheck($request){
    $job=Start-CompanionHelper $request
    try{
        if(!$job.task.Wait(4500) -or !$job.task.Result){throw 'helper'}
        return ($job.task.Result|ConvertFrom-Json)
    }finally{
        try{if(!$job.process.WaitForExit(400)){$job.process.Kill()}}catch{}
        $job.process.Dispose()
    }
}
$script:effortNames=@{none='关闭';minimal='极低';low='低';medium='中';high='高';xhigh='很高';max='最高';ultra='超高';persistent='持续推理'}
function Set-ReasoningLevels($box,$levels,[string]$chosen,[string]$automatic='',[switch]$pending){
    $before=$script:profileSync
    $script:profileSync=$true
    try{
        $box.Items.Clear()
        $box.IsEnabled=!$pending
        if($pending){
            [void]$box.Items.Add([pscustomobject]@{Id=$chosen;Label='待确认';Hint='已保留原档位，读取当前 Codex 模型后可调整。'})
            $box.SelectedIndex=0
            return
        }
        if($automatic){
            [void]$box.Items.Add([pscustomobject]@{Id='';Label=$automatic;Hint='沿用当前任务的默认推理强度。'})
        }elseif(!$levels){
            $levels=@('low','medium','high')
        }
        foreach($id in $levels){
            if(!$script:effortNames.ContainsKey($id)){continue}
            $label=$script:effortNames[$id]+' · '+$id
            # A pipeline can wrap strings in PSObject. WPF matches the actual
            # CLR type in SelectedValuePath, so store a plain string every time.
            [void]$box.Items.Add([pscustomobject]@{Id="$id";Label=$script:effortNames[$id];Hint=$label})
        }
        if($chosen -and $chosen -notin $levels){
            [void]$box.Items.Add([pscustomobject]@{Id=$chosen;Label='请重选';Hint='当前模型不支持这个档位，请重新选择。';Unavailable=$true})
        }
        $box.SelectedValue=$chosen
        if($box.SelectedIndex -lt 0){$box.SelectedIndex=0}
    }finally{$script:profileSync=$before}
}
function Get-ApiEfforts([string]$model){
    $standard=@('low','medium','high')
    $full=$standard+@('xhigh','max')
    if($model -match '^gpt-(6-luna|6\.1-terra|6-sol|5\.6-luna)(-|$)'){return @('none')+$full}
    if($model -match '^gpt-6([.-]|$)'){return $full}
    if($model -match '^gpt-5\.[2-5](-|$)'){return @('none')+$standard+@('xhigh')}
    if($model -match '^gpt-5\.1(-|$)'){return @('none')+$standard}
    if($model -match '^gpt-5(-|$)'){return @('minimal')+$standard}
    if($model -notmatch '^(gpt-4|chatgpt-|gpt-3)'){return $standard}
}
function Get-ModelDrafts($entry){
    return @{
        openai=@{chat=$entry.model;voice=$entry.apiVoiceModel;aux=$entry.apiAuxModel;window=$entry.window
            chatLevel=$entry.apiChatEffort;voiceLevel=$entry.apiVoiceEffort;auxLevel=$entry.apiCallEffort}
        subscription=@{chat=$entry.subscriptionChatModel;voice=$entry.subscriptionVoiceModel;aux=$entry.subscriptionCallModel;window=$entry.subscriptionWindow
            chatLevel=$entry.subscriptionChatEffort;voiceLevel=$entry.subscriptionVoiceEffort;auxLevel=$entry.subscriptionCallEffort}
        deepseek=@{chat=$entry.deepseekChatModel;voice=$entry.deepseekVoiceModel;aux=$entry.deepseekAuxModel;window=$entry.deepseekWindow
            chatLevel=$entry.deepseekChatEffort;voiceLevel=$entry.deepseekVoiceEffort;auxLevel=$entry.deepseekAuxEffort}
        custom=@{chat=$entry.customModel;voice=$entry.customVoiceModel;aux=$entry.customAuxModel;window=$entry.customWindow}
    }
}
function Get-RoleModel([string]$role){
    $field=$script:fields[$role]
    if($script:routes[$role] -in @('subscription','deepseek')){return [string]$field.choice.SelectedItem.Id}
    return $field.box.Text.Trim()
}
function Test-LiveModel {
    $id=Get-RoleModel voice
    return (($script:routes.voice -eq 'openai' -and $id -ceq $script:voiceLive) -or
        ($script:routes.voice -eq 'subscription' -and $id -eq '@live'))
}
# A source change affects exactly one row. Cache its draft, including the
# chat window, so switching back before Save never loses work.
function Save-RouteDraft([string]$role){
    $route=$script:routes[$role]
    if(!$route){return}
    $draft=$script:routeDrafts[$route]
    $draft[$role]=Get-RoleModel $role
    if($script:fields[$role].effort.Visibility -eq 'Visible'){
        $draft[$role+'Level']=[string]$script:fields[$role].effort.SelectedItem.Id
    }
    if($role -eq 'chat'){$draft.window=$uiCompanionWindow.Text.Trim()}
}
function Set-RoleEffort([string]$role,[string]$chosen){
    $field=$script:fields[$role]
    $id=Get-RoleModel $role
    $hide=($script:routes[$role] -eq 'custom' -or ($role -eq 'voice' -and (Test-LiveModel)))
    $field.auto.Visibility=if($hide){'Visible'}else{'Collapsed'}
    $field.effort.Visibility=if($hide){'Collapsed'}else{'Visible'}
    switch($script:routes[$role]){
        'openai' {
            $levels=if($role -eq 'aux' -and !$id){@('low','medium','high','xhigh','max')}else{Get-ApiEfforts $id}
            Set-ReasoningLevels $field.effort $levels $chosen '自动'
        }
        'subscription' {
            $choice=$field.choice.SelectedItem
            $pending=$choice.Unavailable -or !$script:catalogs.subscription.rows.Count
            Set-ReasoningLevels $field.effort $choice.Info.efforts $chosen -pending:$pending
        }
        'deepseek' {Set-ReasoningLevels $field.effort @('none','low','high','max') $chosen}
    }
}
function Set-ModelChoices([string]$role){
    $route=$script:routes[$role]
    $draft=$script:routeDrafts[$route]
    $catalog=$script:catalogs[$route]
    $default=$catalog.rows|Where-Object {$_.id -ceq $catalog.defaultModel}|Select-Object -First 1
    $fixed=$route -in @('deepseek','subscription')
    $field=$script:fields[$role]
    $field.choice.Visibility=if($fixed){'Visible'}else{'Collapsed'}
    $field.edit.Visibility=if($fixed){'Collapsed'}else{'Visible'}
    $box=$field.choice
    $box.Items.Clear()
    $selected=[string]$draft[$role]
    if(!$fixed){
        Set-MemoryField $field.box $selected
    }else{
        if($route -eq 'subscription'){
            $defaultId=''
            if($role -eq 'voice'){
                [void]$box.Items.Add([pscustomobject]@{Id='@live';Label='GPT-Live 订阅';Hint='原生实时语音，使用订阅的实时语音模型。'})
                $defaultId='@default'
            }
            $hint=if($catalog.defaultModel){'Codex 默认 · '+$catalog.defaultModel}else{'跟随所选 Codex 默认模型'}
            [void]$box.Items.Add([pscustomobject]@{Id=$defaultId;Label='跟随 Codex';Hint=$hint;Info=$default})
        }
        foreach($item in $catalog.rows){
            if(!$item.id){continue}
            $label=if($item.images -eq $false -and $route -eq 'subscription'){$item.label+'（仅文字）'}else{$item.label}
            [void]$box.Items.Add([pscustomobject]@{Id=[string]$item.id;Label=$label;Hint=$item.id;Info=$item})
        }
        $box.SelectedValue=$selected
        if($box.SelectedIndex -lt 0 -and $selected){
            if($route -eq 'subscription'){
                $box.SelectedIndex=$box.Items.Add([pscustomobject]@{Id=$selected;Label="不可用 · $selected（列表外）"
                    Hint="当前 Codex 尚未列出 $selected，已保留原选择。";Unavailable=$true})
            }else{
                $box.SelectedIndex=$box.Items.Add([pscustomobject]@{Id=$selected;Label=$selected+'（列表外）';Hint='保留原来的选择'})
            }
        }
        if($box.SelectedIndex -lt 0){$box.SelectedIndex=0}
    }
    Set-RoleEffort $role $draft[$role+'Level']
    if($role -eq 'chat'){
        $length=if($draft.window){[string]$draft.window}else{''}
        Set-MemoryField $uiCompanionWindow $length
    }
}
function Get-ChatCapacity {
    if($script:routes.chat -eq 'deepseek'){return 1048576}
    if($script:routes.chat -eq 'subscription' -and $uiCompanionChatChoice.SelectedItem.Info.maxWindow){
        return $uiCompanionChatChoice.SelectedItem.Info.maxWindow
    }
    return 2000000
}
function Update-ModelBudget {
    $length=$uiCompanionWindow.Text.Trim()
    $max=Get-ChatCapacity
    $normal=if($script:routes.chat -eq 'deepseek'){1048576}
        elseif($script:routes.chat -eq 'subscription'){$uiCompanionChatChoice.SelectedItem.Info.window}
        elseif($script:routes.chat -eq 'custom' -or $uiCompanionModel.Text.Trim() -ne 'gpt-6.3-astra'){32768}
    $uiCompanionWindowTip.Visibility=if($length){'Collapsed'}else{'Visible'}
    $uiCompanionWindowTip.Text=if($normal){'自动 · {0:N0}' -f $normal}else{'自动'}
    $uiCompanionWindowAuto.IsEnabled=[bool]$length
    $uiCompanionWindowHint.Foreground='#666784'
    if($script:routes.chat -eq 'subscription' -and !$uiCompanionChatChoice.SelectedItem.Info){
        $uiCompanionWindowHint.Text='当前 Codex 模型的预算范围尚未确认，手填值会保留。'
        return
    }
    $uiCompanionWindowHint.Text='可填 8,192 至 {0:N0} tokens，留空使用自动预算。' -f $max
    if($length -and ($length -notmatch '^[0-9]{4,7}$' -or [int]$length -lt 8192 -or [int]$length -gt $max)){
        $uiCompanionWindowHint.Foreground='#AA4051'
    }
}
function Get-CompanionEndpoint {
    $value=$uiCompanionEndpoint.Text.Trim().TrimEnd('/')
    if($value -notmatch '^https?://[^/]' -or $value -match '[\s\\#?@]' -or $value -match '(?:sk-[\w-]{20,}|[a-z]+_?key=)'){throw 'endpoint'}
    $uri=[uri]$value
    if(!$uri.IsAbsoluteUri -or $uri.UserInfo -or !$uri.Host -or ($uri.Scheme -ne 'https' -and
        ($uri.Scheme -ne 'http' -or $uri.Host -notin @('localhost','127.0.0.1','[::1]')))){throw 'endpoint'}
    return $value
}
function Get-ProviderSecret([string]$route){
    $field=$script:loginFields[$route]
    if(!$field -or $field.clear.IsChecked){return ''}
    if($field.box.Password){return $field.box.Password.Trim()}
    if($route -eq 'custom' -and $script:profileDraft.endpoint -cne $uiCompanionEndpoint.Text.Trim().TrimEnd('/')){return ''}
    return [string]$script:profileDraft.($field.key)
}
function Get-RolePresets {
    if($script:routes[$script:pickRole] -eq 'custom'){return @()}
    if($script:pickRole -eq 'voice'){return @($script:voiceLive)}
    if($script:pickRole -eq 'aux'){return @('gpt-6-luna','gpt-6.1-terra','gpt-6.3-astra')}
    return @()
}
function Update-CompanionModels {
    $term=$uiCompanionSearch.Text.Trim()
    $uiCompanionSearchHint.Visibility=if($term){'Collapsed'}else{'Visible'}
    $catalog=$script:catalogs[$script:routes[$script:pickRole]]
    $count=$catalog.ids.Count
    $group=$catalog.chatCount -gt 0 -and $catalog.chatCount -lt $count
    $uiCompanionAllModels.Visibility=if($group){'Visible'}else{'Collapsed'}
    $uiCompanionAllModels.IsEnabled=!$term
    if($group -and !$uiCompanionAllModels.IsChecked -and !$term){$count=$catalog.chatCount}
    $uiCompanionModels.Items.Clear()
    $items=@(Get-RolePresets)
    if($count){$items+=@($catalog.ids[0..($count-1)])}
    $used=@{}
    foreach($model in $items){
        if(!$model -or $used.ContainsKey($model)){continue}
        if(!$term -or $model.IndexOf($term,[StringComparison]::OrdinalIgnoreCase) -ge 0){
            [void]$uiCompanionModels.Items.Add($model)
            $used[$model]=$true
        }
    }
    $uiCompanionNoModels.Visibility=if($uiCompanionModels.Items.Count){'Collapsed'}else{'Visible'}
}
function Close-ModelChoices {
    $uiCompanionModelChoices.Visibility='Collapsed'
    Set-MemoryField $uiCompanionSearch ''
    $uiCompanionModels.Items.Clear()
}
function Show-CompanionModels {
    $route=$script:routes[$script:pickRole]
    if($route -notin @('openai','custom')){return}
    if(!$script:catalogs[$route].ids.Count){
        Request-CompanionModels $false $route $true
        if(!@(Get-RolePresets).Count){return}
    }
    $uiCompanionModelChoices.Visibility='Collapsed'
    Set-MemoryField $uiCompanionSearch ''
    $uiCompanionAllModels.IsChecked=$false
    Update-CompanionModels
    $uiCompanionModelChoices.Visibility='Visible'
    $uiCompanionModelChoices.UpdateLayout()
    $uiCompanionModelChoices.BringIntoView()
    [void]$uiCompanionSearch.Focus()
}
function Get-ActiveProviders {
    foreach($route in 'openai','subscription','deepseek','custom'){
        if($route -in $script:routes.Values){$route}
    }
}
function Reset-ProviderModels([string]$route){
    Stop-CompanionLookup $route
    if($script:routes[$script:pickRole] -eq $route){Close-ModelChoices}
    $catalog=@{rows=@();ids=@();chatCount=0;loaded=$false;defaultModel='';label='';problem='';job=$null;due=$null}
    if($route -eq 'deepseek'){
        $catalog.rows=@(
            @{id='deepseek-flash';label='DeepSeek Flash';images=$true;window=1048576}
            @{id='deepseek-v4-pro';label='DeepSeek V4 Pro';images=$false;window=1048576})
    }
    $script:catalogs[$route]=$catalog
}
function Sync-ProviderChoices([string]$route){
    $before=$script:profileSync
    try{
        $script:profileSync=$true
        foreach($role in 'chat','voice','aux'){
            if($script:routes[$role] -ne $route){continue}
            Save-RouteDraft $role
            Set-ModelChoices $role
        }
        Update-ProfileHints
    }finally{$script:profileSync=$before}
}
function Reset-SubscriptionCatalog {
    if(!$script:catalogs.subscription){return}
    Reset-ProviderModels 'subscription'
    if(!$script:profileDraft -or 'subscription' -notin $script:routes.Values){return}
    # Drop the old host's metadata before starting any asynchronous lookup.
    Sync-ProviderChoices 'subscription'
    Update-CatalogStatus
    Request-CompanionModels $true 'subscription'
}
function Update-CatalogStatus {
    $working=$false
    $problems=@()
    $details=@()
    foreach($route in Get-ActiveProviders){
        $catalog=$script:catalogs[$route]
        $name=$script:providerNames[$route]
        if($catalog.job){$working=$true;$details+="$name 读取中…"}
        elseif($catalog.problem){$problems+="$name · $($catalog.problem)"}
        elseif($catalog.label){$details+="$name · $($catalog.label)"}
        elseif($route -eq 'subscription'){$details+=$uiCodexLocation.Text}
        elseif($route -eq 'deepseek'){$details+='DeepSeek 提供 Flash 和 Pro'}
        elseif($route -eq 'custom'){$details+='填写地址后可刷新其他 API'}
        else{$details+='可直接填写模型 ID'}
    }
    $uiCompanionFetch.Content=if($working){'读取中…'}else{'刷新模型'}
    $uiCompanionFetch.IsEnabled=!$working
    $uiCompanionCatalogHint.Foreground=if($problems.Count){'#A94455'}else{'#666784'}
    $uiCompanionCatalogHint.Text=if($problems.Count){$problems -join '。'}
        elseif($details.Count -gt 1 -and !$working){
            $ready=@(Get-ActiveProviders|Where-Object {$script:catalogs[$_].loaded}).Count
            if($ready -eq $details.Count){"已读取 $ready 个服务的模型列表"}else{'各行独立选择，同一服务共用密钥。'}
        }else{$details -join '  /  '}
    $uiCompanionCatalogHint.ToolTip=($problems+$details) -join [Environment]::NewLine
}
function Get-ApiCatalogProblem([string]$route,$result){
    # Only use known categories and numeric statuses, never the service's raw text.
    $status=if([string]$result.status -cmatch '^[45][0-9]{2}$'){"（HTTP $($result.status)）"}else{''}
    $hint=switch([string]$result.error){
        'auth'       {'密钥验证失败，请检查 API Key'}
        'permission' {'无权读取模型列表，请检查账号和密钥权限'}
        'quota'      {'余额或额度不足，请检查账单'}
        'limit'      {'请求过于频繁，请稍后重试'}
        'server'     {'服务端异常，请稍后重试'}
        'missing'    {
            if($route -eq 'custom'){'请检查接口地址和 /models 支持情况，也可手填模型 ID'}
            else{'模型列表接口不可用，请稍后重试'}
        }
        'http'       {'模型列表请求被拒绝，请检查接口设置'}
        'timeout'    {'请求超时，请检查网络代理'}
        'connection' {
            if($result.status -eq 407){'代理要求身份验证，请检查代理设置'}
            else{'连接失败，请检查网络代理'}
        }
        'endpoint'   {'接口地址无效，请检查地址和协议'}
        'credential' {'密钥格式有误，请检查是否有多余字符'}
        'empty'      {'服务返回的模型列表为空，请检查账号权限'}
        'unsupported'{'未识别到支持的模型，请检查 Flash 或 V4 Pro 是否可用'}
        'format'     {'模型列表格式异常，请检查接口返回内容'}
        'size'       {'模型列表过大，无法读取'}
        default      {'模型查询失败，请重试'}
    }
    return $hint+$status
}
function Request-CompanionModels([bool]$automatic=$false,[string]$only='',[bool]$expand=$false){
    if(!$script:profileDraft -or $script:bookFault -or !$uiCompanionApi.IsChecked){return}
    foreach($route in Get-ActiveProviders){
        if($only -and $only -ne $route){continue}
        $catalog=$script:catalogs[$route]
        $catalog.due=$null
        if($catalog.job){
            if($expand){$catalog.job.expand=$script:pickRole}
            continue
        }
        if($automatic -and ($catalog.loaded -or $route -eq 'custom')){continue}
        $catalog.problem=''
        if($route -eq 'subscription'){
            if($catalog.loaded){
                Reset-ProviderModels $route
                $catalog=$script:catalogs[$route]
                Sync-ProviderChoices $route
            }
            $request=@{action='subscription'}
        }else{
            # Keep the last choices until a new catalog is valid, but allow another lookup after failure.
            $catalog.loaded=$false
            $catalog.label=''
            $protocol=$route
            $url=''
            if($route -eq 'custom'){
                $protocol=$uiCompanionCustomProtocol.SelectedItem.Tag
                try{$url=Get-CompanionEndpoint}catch{
                    $catalog.problem=if($uiCompanionEndpoint.Text.Trim()){'接口地址无效，请检查地址和协议'}else{'请先在下方填写接口地址'}
                    continue
                }
            }
            $credential=Get-ProviderSecret $route
            if(!$credential -and $route -eq 'openai' -and $uiCompanionUseEnv.IsChecked){$credential=[Environment]::GetEnvironmentVariable('OPENAI_API_KEY','User')}
            if(!$credential -and $route -eq 'deepseek' -and $uiCompanionUseDeepLocal.IsChecked){$credential=Get-LocalDeepSeekKey}
            if($route -ne 'custom' -and !$credential){
                if(!$automatic){$catalog.problem='请先填写密钥'}
                continue
            }
            if($route -eq 'deepseek' -and $credential -match '^sk-(proj|svcacct|admin)-'){
                $catalog.problem='请检查密钥是否来自 DeepSeek';continue
            }
            if($automatic -and $script:loginFields[$route].box.SecurePassword.Length -and $credential -cnotmatch '^sk-[A-Za-z0-9_-]{20,}$'){continue}
            $request=@{action='models';protocol=$protocol;endpoint=$url;credential=$credential}
        }
        try{
            $catalog.job=Start-CompanionHelper $request
            $catalog.job.owner=$script:profilePanel
            if($expand){$catalog.job.expand=$script:pickRole}
        }catch{
            $catalog.problem=if($route -eq 'subscription'){'无法启动 Codex 模型查询，请检查安装文件。'}
                elseif($_.Exception.Message -eq 'runtime'){'未找到 Node.js，请先安装基础环境'}
                else{'无法启动模型查询工具，请检查安装文件'}
        }
    }
    Update-CatalogStatus
}
function Complete-CompanionLookup {
    foreach($route in @($script:catalogs.Keys)){
        $catalog=$script:catalogs[$route]
        if($catalog.due -and [datetime]::UtcNow -ge $catalog.due){Request-CompanionModels $true $route}
        $job=$catalog.job
        if(!$job -or (!$job.task.IsCompleted -and [datetime]::UtcNow -lt $job.until)){continue}
        try{
            if($job.owner -ne $script:profilePanel -or $route -notin $script:routes.Values){continue}
            if(!$job.task.IsCompleted){
                $catalog.problem=if($route -eq 'subscription' -and $script:codexRemote){'远程连接超时，请检查 SSH 和服务器上的 Codex'}else{'请求超时，请检查网络代理'}
                continue
            }
            if(!$job.task.Result){throw 'helper'}
            $result=$job.task.Result|ConvertFrom-Json -ErrorAction Stop
            if($route -ne 'subscription' -and $result.error){
                $catalog.problem=Get-ApiCatalogProblem $route $result
                continue
            }
            if($result.error -eq 'auth'){$catalog.problem='密钥或权限有误';continue}
            if($route -eq 'subscription' -and $script:codexRemote -and ($result.reason -in 'connection','timeout','missing' -or $result.error -in 'connection','timeout')){
                $catalog.problem='远程连接失败，请检查 SSH 和服务器上的 Codex'
                continue
            }
            if($result.error -eq 'timeout' -or $result.reason -eq 'timeout'){$catalog.problem='请求超时，请检查网络代理';continue}
            if($result.error -eq 'connection' -or $result.reason -eq 'connection'){$catalog.problem='连接失败，请检查网络代理';continue}
            if($route -in @('subscription','deepseek')){
                $rows=@($result.models|Where-Object {$_.id})
                if($route -eq 'subscription' -and (!$result.ok -or !$rows.Count)){
                    $catalog.problem=switch($result.reason){
                        'missing'{'未找到 Codex，请安装并登录'}
                        'login'{'请用 ChatGPT 账号登录 Codex'}
                        default{if($result.ok){'当前 Codex 未返回可用模型，请刷新重试。'}else{'未能读取当前 Codex 模型，请刷新重试。'}}
                    }
                    continue
                }
                if(!$rows.Count){
                    $catalog.problem=if($null -eq $result.models){'模型查询工具返回异常，请检查安装文件'}else{'未返回可用模型，请检查账号权限'}
                    continue
                }
                $catalog.rows=$rows
                $catalog.defaultModel=[string]$result.defaultModel
                Sync-ProviderChoices $route
                $catalog.label=if($route -eq 'subscription'){
                    $status=if($result.realtime){'支持实时语音'}else{'未检测到实时语音权限'}
                    $status+$(if($result.defaultModel){' · 默认 '+$result.defaultModel})
                }else{[string]$catalog.rows.Count+' 个模型'}
            }else{
                if(!$result.ids){
                    $catalog.problem=if($null -eq $result.ids){'模型查询工具返回异常，请检查安装文件'}else{'服务返回的模型列表为空，请检查账号权限'}
                    continue
                }
                $catalog.ids=@($result.ids)
                $catalog.chatCount=[int]$result.chatCount
                $catalog.label=[string]$catalog.ids.Count+' 个模型'
                if($script:routes[$script:pickRole] -eq $route){
                    if($uiCompanionModelChoices.Visibility -eq 'Visible'){Update-CompanionModels}
                    elseif($job.expand -eq $script:pickRole){Show-CompanionModels}
                }
            }
            $catalog.loaded=$true
        }catch{
            $catalog.problem=if($route -eq 'subscription'){'无法读取当前 Codex 模型，请刷新重试。'}
                elseif($_.Exception.Message -eq 'helper'){'模型查询工具未返回结果，请检查安装文件'}
                else{'模型查询结果处理失败，请重试'}
        }
        finally{
            Stop-CompanionLookup $route
            Update-CatalogStatus
        }
    }
}
function Update-CompanionAvatars([string]$chosen){
    $before=$script:profileSync
    $script:profileSync=$true
    try{
        $uiCompanionAvatar.Items.Clear()
        $entries=@([pscustomobject]@{Id='';Label='跟随形象库'},[pscustomobject]@{Id='off';Label='关闭动态形象'})
        try{
            $result=Invoke-LocalCompanionCheck @{action='avatars'}
            foreach($model in $result.models){
                if($model.id -and $model.label){$entries+=[pscustomobject]@{Id=$model.id;Label=$model.label}}
            }
        }catch{}
        if($chosen -and $chosen -notin $entries.Id){
            $label=if($chosen -eq 'whale'){'蓝鲸女仆 · 请安装组件 10'}else{'原形象暂不可用'}
            $entries+=[pscustomobject]@{Id=$chosen;Label=$label}
        }
        foreach($entry in $entries){[void]$uiCompanionAvatar.Items.Add($entry)}
        $uiCompanionAvatar.SelectedValue=$chosen
        if($uiCompanionAvatar.SelectedIndex -lt 0){$uiCompanionAvatar.SelectedIndex=0}
    }finally{$script:profileSync=$before}
}
function Show-ProviderFields {
    $uiCompanionCustomBlock.Visibility=if('custom' -in $script:routes.Values){'Visible'}else{'Collapsed'}
    foreach($route in $script:loginFields.Keys){
        $field=$script:loginFields[$route]
        $field.block.Visibility=if($route -in $script:routes.Values){'Visible'}else{'Collapsed'}
    }
    $uiCompanionPrivacy.Text=if($script:routes.Values -notcontains 'subscription' -or (Get-ActiveProviders).Count -gt 1){
        '每个服务只用自己的密钥，由 Windows 加密保存。所选服务会收到对应任务所需的对话、相关记忆或画面。'
    }else{'使用所选 Codex 登录的 ChatGPT 账号。订阅额度用完不会自动切换到 API。'}
    Update-CatalogStatus
}
function Set-CompanionRoute([string]$role,[string]$route){
    $before=$script:profileSync
    try{
        $script:profileSync=$true
        $old=$script:routes[$role]
        if($old){Save-RouteDraft $role}
        Close-ModelChoices
        $script:routes[$role]=$route
        if($old -and $old -notin $script:routes.Values){Stop-CompanionLookup $old}
        $script:fields[$role].source.SelectedValue=$route
        Set-ModelChoices $role
    }finally{$script:profileSync=$before}
}
function Set-CompanionSection([bool]$api){
    $script:settingSection=$true
    try{
        $uiCompanionApi.IsChecked=$api
        $uiCompanionIdentity.IsChecked=!$api
    }finally{$script:settingSection=$false}
    $uiCompanionIdentityForm.Visibility=if($api){'Collapsed'}else{'Visible'}
    $uiCompanionApiForm.Visibility=if($api){'Visible'}else{'Collapsed'}
    $uiCompanionScroll.ScrollToTop()
    if($api){Request-CompanionModels $true}
    else{Stop-CompanionLookup;Close-ModelChoices}
}
# An untouched file preview must stay an empty override. Compare with the text
# shown on open, not with a file the user may have edited in the meantime.
function Get-CompanionOverride($box){
    $text=(Get-MemoryDraft $box.Text).Trim()
    if([string]::Equals($text,$box.Tag)){return ''}
    return $text
}
function Sync-CompanionPromptFile($box,[string]$file){
    if(!$file){
        if($null -ne $box.Tag -and !(Get-CompanionOverride $box)){Set-MemoryField $box ''}
        $box.Tag=$null
        return
    }
    if($null -ne $box.Tag -or $box.Text){return}
    try{$text=Read-CompanionPrompt $file}catch{return}
    $box.Tag=(Get-MemoryDraft $text).Trim()
    Set-MemoryField $box $text
}
function Update-CompanionPromptFiles {
    $before=$script:profileSync
    try{
        $script:profileSync=$true
        $files=Get-CompanionPromptFiles $script:profileDraft $uiCompanionName.Text.Trim()
        $uiCompanionFile.Tag=$files.personality
        $uiCompanionVoiceFile.Tag=$files.voiceStyle
        Sync-CompanionPromptFile $uiCompanionPersona $files.personality
        Sync-CompanionPromptFile $uiCompanionVoiceStyle $files.voiceStyle
    }finally{$script:profileSync=$before}
}
function Update-ProfileHints {
    $entry=$script:profileDraft
    if(!$entry){return}
    $who=$uiCompanionName.Text.Trim()
    $uiCompanionEditTarget.Text=if(!$who){'新伙伴'}elseif($script:profileNew){'新建 · '+$who}else{$who}
    $uiCompanionEditTarget.ToolTip=$uiCompanionEditTarget.Text
    $uiCompanionGreetingTip.Text=Get-DefaultCompanionGreeting $entry $who
    $uiCompanionGreetingTip.Visibility=if($uiCompanionGreeting.Text){'Collapsed'}else{'Visible'}
    $uiCompanionChatTip.Text='填写模型 ID'
    $uiCompanionVoiceModelTip.Text=if($script:routes.voice -eq 'custom' -and $script:routes.chat -eq 'custom'){'跟随聊天模型'}else{'填写模型 ID'}
    $uiCompanionAuxTip.Text=if($script:routes.aux -eq 'custom'){
        if($script:routes.chat -eq 'custom'){'跟随聊天模型'}else{'填写模型 ID'}
    }else{'自动'}
    foreach($field in $script:fields.Values){
        $field.tip.Visibility=if($field.box.Text){'Collapsed'}else{'Visible'}
        $field.box.ToolTip=$field.box.Text
        $field.choice.ToolTip=$field.choice.SelectedItem.Hint
    }
    $live=Test-LiveModel
    $hint=if(!$live){
        '通话用本地识别和配音，通话模型负责回复，辅助模型负责看图、表情动作和通话整理。'
    }elseif($script:routes.voice -eq 'subscription'){
        'GPT-Live 订阅实时回答，辅助模型负责看图、表情动作、委托和通话整理。'
    }else{'GPT-Live 直接听和看，辅助模型负责委托和通话整理。'}
    if($live){$hint+=' 翻译模型可在「通话设置」中选择。'}
    if(($script:routes.chat -eq 'deepseek' -and (Get-RoleModel chat) -eq 'deepseek-v4-pro') -or
       ($script:routes.aux -eq 'deepseek' -and (Get-RoleModel aux) -eq 'deepseek-v4-pro')){
        $hint+=' 图片交给 DeepSeek 时使用 Flash。'
    }
    if($script:routes.aux -eq 'subscription' -and $uiCompanionAuxChoice.SelectedItem.Info.images -eq $false){
        $hint+=' 当前辅助模型仅支持文字。'
    }
    $uiCompanionRoleHint.Text=$hint
    Update-ModelBudget
    $uiCompanionFile.Visibility=if($uiCompanionFile.Tag){'Visible'}else{'Collapsed'}
    $uiCompanionVoiceFile.Visibility=$uiCompanionFile.Visibility
    $uiCompanionPersonaTip.Text=if($uiCompanionFile.Tag){"留空时使用「$($uiCompanionFile.Tag)」。"}else{'写下她的身份、性格和说话习惯。留空时使用通用的伙伴设定。'}
    $uiCompanionVoiceTip.Text=if($uiCompanionVoiceFile.Tag){"留空时使用「$($uiCompanionVoiceFile.Tag)」。"}else{'留空时沿用聊天人格。可补充语速和说话习惯。'}
    $uiCompanionPersonaTip.Visibility=if($uiCompanionPersona.Text){'Collapsed'}else{'Visible'}
    $uiCompanionVoiceTip.Visibility=if($uiCompanionVoiceStyle.Text){'Collapsed'}else{'Visible'}
    $uiCompanionEndpointTip.Visibility=if($uiCompanionEndpoint.Text){'Collapsed'}else{'Visible'}
    foreach($route in $script:loginFields.Keys){
        $field=$script:loginFields[$route]
        $saved=$entry.($field.key)
        $field.clear.Visibility=if($saved){'Visible'}else{'Collapsed'}
        $field.box.IsEnabled=!$field.clear.IsChecked
        $field.tip.Visibility=if($field.box.SecurePassword.Length){'Collapsed'}else{'Visible'}
        $field.tip.Text=if($field.clear.IsChecked){'保存后清除这位伙伴的专用密钥'}
            elseif($route -eq 'custom' -and $saved -and $entry.endpoint -cne $uiCompanionEndpoint.Text.Trim().TrimEnd('/')){'地址已更改，原密钥不会发往新地址'}
            elseif($saved){'已加密保存 · 输入新密钥即可更换'}
            elseif($route -eq 'openai' -and $uiCompanionUseEnv.IsChecked -and [Environment]::GetEnvironmentVariable('OPENAI_API_KEY','User')){'正在使用 OPENAI_API_KEY'}
            elseif($route -eq 'deepseek' -and $uiCompanionUseDeepLocal.IsChecked -and $script:hasDeepKey){'使用本机 DeepSeek 密钥 · 可单独填写'}
            elseif($route -eq 'custom'){'本地服务无需密钥时可留空'}
            else{'粘贴当前服务的 API Key'}
    }
    $uiCompanionSave.IsEnabled=!$script:bookFault -and ($script:profileDirty -or $script:profileNew)
    $uiCompanionSave.Content=if(!$uiCompanionEnabled.IsChecked){'保存并暂停'}else{'保存并应用'}
    $uiCompanionCancel.Content=if($script:profileNew){'取消'}else{'还原'}
    $uiCompanionCancel.IsEnabled=$script:profileNew -or $script:profileDirty
    $uiCompanionUse.Visibility=if($script:profileNew){'Collapsed'}else{'Visible'}
    $uiCompanionUse.Content=if($entry.id -eq $script:activeId){'返回面板'}else{'切换到她'}
}
function Test-GreetingOnlyEdit {
    $draft=$script:profileDraft
    return (!$script:profileNew -and !$script:routeDirty -and
        $uiCompanionGreeting.Text -cne $draft.greeting -and
        $uiCompanionName.Text -ceq $draft.name -and $uiCompanionEnabled.IsChecked -eq $draft.enabled -and
        [string]$uiCompanionAvatar.SelectedValue -ceq $draft.avatar -and
        (Get-CompanionOverride $uiCompanionPersona) -ceq (Get-MemoryDraft $draft.personality).Trim() -and
        (Get-CompanionOverride $uiCompanionVoiceStyle) -ceq (Get-MemoryDraft $draft.voiceStyle).Trim())
}
function Set-CompanionDirty([bool]$routeChanged=$false){
    if($script:profileSync -or !$script:profileDraft){return}
    if($routeChanged){$script:routeDirty=$true}
    if(!$script:profileDirty){
        $script:profileDirty=$true
        Write-State $script:state
    }
    Update-ProfileHints
    if($script:profileNew){Set-CompanionMessage '保存后即可使用。想在 QQ 私聊，稍后到「QQ」页绑定。'}
    elseif(Test-GreetingOnlyEdit){Set-CompanionMessage '问候语只在面板上显示。清空后保存可恢复默认。'}
    else{Set-CompanionMessage '保存后只重启这位伙伴，其他伙伴继续运行。'}
}
function Clear-CompanionEditor {
    $script:profileSync=$true
    try{
        Stop-CompanionLookup
        $script:profilePanel=''
        $script:profileDraft=$null
        $uiCompanionPersona.Tag=$uiCompanionVoiceStyle.Tag=$null
        $script:profileDirty=$false
        $script:profileNew=$false
        $script:routeDrafts=@{};$script:routes=@{};$script:catalogs=@{}
        Close-ModelChoices
        foreach($field in $script:loginFields.Values){$field.box.Clear()}
        foreach($field in $script:fields.Values){$field.choice.Items.Clear();Set-MemoryField $field.box ''}
        foreach($field in @($uiCompanionName,$uiCompanionGreeting,$uiCompanionPersona,$uiCompanionVoiceStyle,$uiCompanionEndpoint,$uiCompanionWindow)){
            Set-MemoryField $field ''
        }
        $uiCompanionList.Items.Clear()
        $uiCompanionEditTarget.Text=''
        $uiCompanionEditTarget.ToolTip=$null
        Write-State $script:state
    }finally{$script:profileSync=$false}
}
function Open-CompanionEditor([string]$id,[bool]$api=$false,[bool]$whale=$false){
    Stop-CompanionLookup
    $script:profileSync=$true
    try{
        $script:profileNew=!$id
        $entry=if($id){Get-Companion $id}elseif($whale){New-WhaleCompanionRecord}else{New-CompanionRecord ([Guid]::NewGuid().ToString('N')) ''}
        if(!$entry){throw 'profile missing'}
        $script:profilePanel=$entry.id
        $script:profileDraft=$entry
        $script:profileDirty=$false
        $script:routeDirty=$false
        Update-CompanionList
        foreach($field in $script:loginFields.Values){$field.box.Clear();$field.clear.IsChecked=$false}
        $uiCompanionUseEnv.IsChecked=[bool]$entry.useEnv
        $uiCompanionUseDeepLocal.IsChecked=[bool]$entry.useDeepLocal
        $script:hasDeepKey=[IO.File]::Exists((Join-Path $dir 'deepseek.dpapi')) -or [bool][Environment]::GetEnvironmentVariable('DEEPSEEK_API_KEY','User')
        $uiCompanionEnabled.IsChecked=[bool]$entry.enabled
        $script:routeDrafts=Get-ModelDrafts $entry
        $script:routes=@{}
        $script:catalogs=@{}
        $script:pickRole='chat'
        foreach($provider in $script:providerNames.Keys){Reset-ProviderModels $provider}
        $services=@{chat=$entry.chatSource;voice=$entry.callSource;aux=(Get-AuxSource $entry)}
        $uiCompanionCustomProtocol.SelectedValue=$entry.customProtocol
        Set-MemoryField $uiCompanionName $entry.name
        Set-MemoryField $uiCompanionGreeting $entry.greeting
        $uiCompanionPersona.Tag=$uiCompanionVoiceStyle.Tag=$null
        Set-MemoryField $uiCompanionPersona $entry.personality
        Set-MemoryField $uiCompanionVoiceStyle $entry.voiceStyle
        Update-CompanionPromptFiles
        Set-MemoryField $uiCompanionEndpoint $entry.endpoint
        foreach($role in 'chat','voice','aux'){
            $route=if($services[$role] -eq 'api'){'openai'}else{$services[$role]}
            Set-CompanionRoute $role $route
        }
        Show-ProviderFields
        Update-CompanionAvatars $entry.avatar
        Set-CompanionSection $api
        Update-ProfileHints
        if($script:bookFault){Set-CompanionMessage '无法解密伙伴配置。已停止保存，请用原 Windows 账户打开。' $true}
        elseif($whale){Set-CompanionMessage '预选 DeepSeek Flash，暂时没有密钥可以关掉「启用」再保存。形象请在「安装环境」选 11。'}
        elseif($script:profileNew){Set-CompanionMessage '每位伙伴都有独立记忆。QQ 可选，在「模型与密钥」选择服务。'}
        else{Set-CompanionMessage '切换面板不会中断其他伙伴。每位伙伴都可以单独绑定 QQ。'}
        Write-State $script:state
    }finally{$script:profileSync=$false}
}
function Confirm-ProviderSwitch($entry){
    $was=$script:profileDraft
    $roles=@()
    if($entry.chatSource -eq 'custom' -and ($was.chatSource -ne 'custom' -or $was.endpoint -cne $entry.endpoint)){$roles+='聊天'}
    if($entry.callSource -eq 'custom' -and ($was.callSource -ne 'custom' -or $was.endpoint -cne $entry.endpoint)){$roles+='通话'}
    if($entry.auxSource -eq 'custom' -and ((Get-AuxSource $was) -ne 'custom' -or $was.endpoint -cne $entry.endpoint)){$roles+='通话辅助'}
    if(!$roles.Count){return $true}
    $address=$entry.endpoint
    return [Windows.MessageBox]::Show($window,"确认使用 $address 处理$($roles -join '、')吗？相关对话、记忆、图片或转写可能发往该服务。其他服务的密钥不会发往此地址。",'确认兼容接口','YesNo','Question','No') -eq 'Yes'
}
function Set-RouteError([string]$text,$control){
    Set-CompanionSection $true
    if($control){$control.BringIntoView()}
    Set-CompanionMessage $text $true
    return $false
}
function Save-RouteSettings($next){
    $was=$script:profileDraft
    $properties=@{
        openai=@{chat='model';voice='apiVoiceModel';aux='apiAuxModel';window='window';chatLevel='apiChatEffort';voiceLevel='apiVoiceEffort';auxLevel='apiCallEffort'}
        subscription=@{chat='subscriptionChatModel';voice='subscriptionVoiceModel';aux='subscriptionCallModel';window='subscriptionWindow';chatLevel='subscriptionChatEffort';voiceLevel='subscriptionVoiceEffort';auxLevel='subscriptionCallEffort'}
        deepseek=@{chat='deepseekChatModel';voice='deepseekVoiceModel';aux='deepseekAuxModel';window='deepseekWindow';chatLevel='deepseekChatEffort';voiceLevel='deepseekVoiceEffort';auxLevel='deepseekAuxEffort'}
        custom=@{chat='customModel';voice='customVoiceModel';aux='customAuxModel';window='customWindow'}
    }
    $next.localAsr=!(Test-LiveModel)
    $sources=@{chat='chatSource';voice='callSource';aux='auxSource'}
    foreach($role in 'chat','voice','aux'){
        Save-RouteDraft $role
        $route=$script:routes[$role]
        $draft=$script:routeDrafts[$route]
        $field=$script:fields[$role]
        $props=$properties[$route]
        if(!$props){return Set-RouteError '请选择接入方式。' $field.source}
        # An unrelated edit may keep a previously saved preference. A new
        # choice from another host must be checked against the current list.
        $keepModel=$false
        if($route -eq 'subscription'){
            $source=if($role -eq 'aux'){Get-AuxSource $was}else{$was.($sources[$role])}
            $keepModel=$source -eq 'subscription' -and $draft[$role] -ceq $was.($props[$role])
            if(!$field.choice.SelectedItem -or ($field.choice.SelectedItem.Unavailable -and !$keepModel)){
                return Set-RouteError '请刷新并选择当前 Codex 可用的模型。' $field.choice
            }
        }
        $next.($sources[$role])=if($route -eq 'openai'){'api'}else{$route}
        if($field.effort.Visibility -eq 'Visible'){
            $keepLevel=$keepModel -and $draft[$role+'Level'] -ceq $was.($props[$role+'Level'])
            $unavailable=$field.effort.SelectedItem.Unavailable -or ($route -eq 'subscription' -and $field.choice.SelectedItem.Unavailable)
            if(!$field.effort.SelectedItem -or ($unavailable -and !$keepLevel)){
                return Set-RouteError '所选模型不支持当前推理档位，请重新选择。' $field.effort
            }
            $next.($props[$role+'Level'])=$draft[$role+'Level']
        }
        if($route -in @('openai','custom')){
            if($draft[$role] -and $draft[$role] -notmatch '^[\p{L}\p{N}_.:@/+~-]+$'){
                return Set-RouteError '请填入有效的模型 ID。' $field.box
            }
            $optional=($role -eq 'aux' -and $route -eq 'openai') -or
                ($role -ne 'chat' -and $route -eq 'custom' -and $script:routes.chat -eq 'custom')
            if(!$optional -and !$draft[$role]){
                return Set-RouteError ('请选择或填写'+$script:roleNames[$role]+'模型。') $field.box
            }
            if($route -eq 'openai' -and $draft[$role] -match '^gpt-live' -and ($role -ne 'voice' -or $next.localAsr)){
                return Set-RouteError '实时语音仅用于通话，请在通话一行选择 gpt-live-1.2。' $field.box
            }
        }
        $next.($props[$role])=[string]$draft[$role]
        if($role -eq 'chat'){
            $limit=Get-ChatCapacity
            $keepBudget=$keepModel -and $was.subscriptionWindow -gt 0 -and $draft.window -ceq [string]$was.subscriptionWindow
            if($draft.window -and !$keepBudget -and ($draft.window -notmatch '^[0-9]{4,7}$' -or [int]$draft.window -lt 8192 -or [int]$draft.window -gt $limit)){
                return Set-RouteError ("聊天预算可留空，或填入 8,192 至 {0:N0} 的整数。" -f $limit) $uiCompanionWindow
            }
            $next.($props.window)=[int]$draft.window
        }
    }
    foreach($route in Get-ActiveProviders){
        if($route -eq 'subscription'){continue}
        $secret=Get-ProviderSecret $route
        $field=$script:loginFields[$route]
        if($secret -and $secret -cnotmatch '^[\x21-\x7E]{1,4096}$'){return Set-RouteError '请检查密钥，不能包含空格或换行。' $field.box}
        $next.($field.key)=$secret
        if($route -eq 'openai'){
            $next.useEnv=[bool]$uiCompanionUseEnv.IsChecked
            # Allow a chat-only profile without Live credentials, and a call-only
            # profile without chat credentials. Never borrow a different key.
            if($next.enabled -and !(Get-OpenAIKeyFor $next) -and
               (($next.callSource -eq 'api' -and $next.chatSource -eq 'api') -or
                ($next.callSource -ne 'api' -and $next.auxSource -eq 'api'))){
                return Set-RouteError '请填写 OpenAI 密钥或为通话和辅助选择其他服务。' $uiCompanionOpenKey
            }
        }elseif($route -eq 'deepseek'){
            $next.useDeepLocal=[bool]$uiCompanionUseDeepLocal.IsChecked
            $resolved=Get-DeepSeekKeyFor $next
            if($next.enabled -and !$resolved){return Set-RouteError '请填写 DeepSeek 密钥或启用本机密钥。' $uiCompanionDeepKey}
            if($resolved -match '^sk-(proj|svcacct|admin)-'){return Set-RouteError '请检查密钥是否来自 DeepSeek。' $uiCompanionDeepKey}
        }else{
            try{$next.endpoint=Get-CompanionEndpoint}catch{
                return Set-RouteError '请填写 HTTPS 地址，本机可用 http://127.0.0.1:端口/v1。' $uiCompanionEndpoint
            }
            $next.customProtocol=[string]$uiCompanionCustomProtocol.SelectedItem.Tag
        }
    }
    return $true
}
function Save-CompanionEditor {
    $was=$script:profileDraft
    if(!$was -or $script:bookFault){return}
    if((Test-CompanionBusy $script:slots[$was.id]) -or $script:nativeRequest -or $script:pendingUpdate -or $script:pendingDesktop -or $script:phoneAction -or $script:memoryFlight){
        Set-CompanionMessage '请等当前任务完成，或先结束这位伙伴的通话和邀请，再保存。' $true
        return
    }
    $name=$uiCompanionName.Text.Trim()
    if(!$name -or $name -eq '你' -or @($script:book|Where-Object {$_.id -ne $was.id -and $_.name -eq $name}).Count){
        Set-CompanionSection $false
        Set-CompanionMessage '请填写不重复的名字，不能用「你」。' $true
        return
    }
    $next=$was.PSObject.Copy()
    $next.greeting=$uiCompanionGreeting.Text.Trim()
    if(Test-GreetingOnlyEdit){
        # This field belongs to the panel. Leave the active worker and its state alone.
        try{Save-CompanionBook @(foreach($entry in $script:book){if($entry.id -eq $next.id){$next}else{$entry}})}
        catch{Set-CompanionMessage '问候语保存失败，原设置已保留。' $true;return}
        $script:profileDraft=$next
        $script:profileDirty=$false
        if($next.id -eq $script:activeId -and ($script:state -eq 'local' -or ($script:state -eq 'online' -and !$script:stats.waiting))){
            $uiGreeting.Text=Get-CompanionGreeting $next
        }
        $script:profileSync=$true
        try{Set-MemoryField $uiCompanionGreeting $next.greeting}
        finally{$script:profileSync=$false}
        Update-ProfileHints
        Set-CompanionMessage '面板问候语已保存。'
        Write-State $script:state
        return
    }
    $next.name=$name
    $next.enabled=[bool]$uiCompanionEnabled.IsChecked
    $next.avatar=[string]$uiCompanionAvatar.SelectedValue
    $next.personality=Get-CompanionOverride $uiCompanionPersona
    $next.voiceStyle=Get-CompanionOverride $uiCompanionVoiceStyle
    if(($script:routeDirty -or $script:profileNew -or ($next.enabled -and !$was.enabled)) -and !(Save-RouteSettings $next)){return}
    try{
        $test=Invoke-LocalCompanionCheck @{action='validate';profile=(Get-CompanionPublicSettings $next)}
        if(!$test.ok){throw 'invalid'}
        if('custom' -in $script:routes.Values){$next.endpoint=$test.endpoint}
    }catch{Set-CompanionMessage '检查名字、人格、模型和接口地址。请不要把密钥写进这些字段。' $true;return}
    if(!(Confirm-ProviderSwitch $next)){return}
    # A task can start while the provider confirmation dialog is open.
    if(Test-CompanionBusy $script:slots[$was.id]){
        Set-CompanionMessage '这位伙伴刚刚开始处理新任务，请稍后再保存。' $true
        return
    }
    $profiles=@(foreach($entry in $script:book){if($entry.id -eq $next.id){$next}else{$entry}})
    if($script:profileNew){$profiles+=$next}
    try{Save-CompanionBook $profiles}
    catch{Set-CompanionMessage '保存失败，请检查 Windows 账户或磁盘。原设置保留。' $true;return}
    $script:profileDirty=$false
    Show-CompanionPanel $next.id $true
    Show-Feedback '伙伴配置已在本机加密保存。'
}

$uiSetupCompanion.Add_Click({
    Show-View 'Companions'
    if($script:tab -eq 'Companions'){
        Set-CompanionSection ($script:state -ne 'paused')
        if($script:state -eq 'noKey'){
            Set-CompanionMessage '请选择接入方式，再设置这位伙伴使用的模型。'
            [void]$uiCompanionChatSource.Focus()
            $uiCompanionScroll.ScrollToTop()
        }
    }
})
$uiCompanionHub.Add_Click({
    if($script:tab -eq 'Companions'){Show-View 'Home'}else{Show-View 'Companions'}
})
$uiCompanionIdentity.Add_Checked({if(!$script:settingSection){Set-CompanionSection $false}})
$uiCompanionApi.Add_Checked({if(!$script:settingSection){Set-CompanionSection $true}})
$uiCompanionList.Add_SelectionChanged({
    if($script:profileSync -or !$uiCompanionList.SelectedItem){return}
    $chosen=$uiCompanionList.SelectedItem.Id
    if($chosen -eq $script:profilePanel){return}
    if(Confirm-CompanionDiscard){Open-CompanionEditor $chosen}
    else{Update-CompanionList}
})
$uiCompanionNew.Add_Click({if(Confirm-CompanionDiscard){Open-CompanionEditor ''}})
$uiCompanionWhale.Add_Click({
    if(!(Confirm-CompanionDiscard)){return}
    try{Open-CompanionEditor '' $false $true}
    catch{Set-CompanionMessage '无法读取大肥鱼预设，请检查 prompts 目录下的两份大肥鱼设定。' $true}
})
$uiCompanionCancel.Add_Click({
    if($script:profileNew){Open-CompanionEditor $script:activeId}
    else{Open-CompanionEditor $script:profilePanel $uiCompanionApi.IsChecked}
})
$uiCompanionUse.Add_Click({if(!$script:profileNew){Show-CompanionPanel $script:profilePanel}})
$uiCompanionSave.Add_Click({Save-CompanionEditor})
$uiCompanionFile.Add_Click({Open-AstraDocument $uiCompanionFile.Tag})
$uiCompanionVoiceFile.Add_Click({Open-AstraDocument $uiCompanionVoiceFile.Tag})
$uiCompanionReloadAvatar.Add_Click({Update-CompanionAvatars ([string]$uiCompanionAvatar.SelectedValue)})
$uiCompanionAvatar.Add_SelectionChanged({Set-CompanionDirty})
function Change-RoleProvider($sender){
    if($script:profileSync -or !$script:profileDraft -or !$sender.SelectedItem){return}
    foreach($role in 'chat','voice','aux'){
        if($script:fields[$role].source -ne $sender){continue}
        $route=[string]$sender.SelectedItem.Tag
        Set-CompanionRoute $role $route
        Show-ProviderFields
        Request-CompanionModels $true $route
        Set-CompanionDirty $true
        break
    }
}
function Update-RoleSelection($sender){
    if($script:profileSync -or !$script:profileDraft){return}
    foreach($role in 'chat','voice','aux'){
        $field=$script:fields[$role]
        if($sender -eq $field.choice -or $sender -eq $field.box){
            Set-RoleEffort $role $field.effort.SelectedItem.Id
            Set-CompanionDirty $true
            return
        }
    }
}
foreach($field in $script:fields.Values){
    $field.source.Add_SelectionChanged({param($sender,$e) Change-RoleProvider $sender})
    $field.choice.Add_SelectionChanged({param($sender,$e) Update-RoleSelection $sender})
    $field.box.Add_TextChanged({param($sender,$e) Update-RoleSelection $sender})
    $field.effort.Add_SelectionChanged({Set-CompanionDirty $true})
}
$uiCompanionWindowAuto.Add_Click({$uiCompanionWindow.Clear()})
$uiCompanionCustomProtocol.Add_SelectionChanged({
    if($script:profileSync){return}
    Reset-ProviderModels custom
    Update-CatalogStatus
    Set-CompanionDirty $true
})
$uiCompanionEndpoint.Add_TextChanged({
    if($script:profileSync){return}
    Reset-ProviderModels custom
    Update-CatalogStatus
    if($uiCompanionCustomKey.SecurePassword.Length){
        $uiCompanionCustomKey.Clear()
        Set-CompanionMessage '地址已改变，请重新填写兼容接口密钥。'
    }
    Set-CompanionDirty $true
})
foreach($field in @($uiCompanionName,$uiCompanionGreeting,$uiCompanionPersona,$uiCompanionVoiceStyle)){
    $field.Add_TextChanged({
        if($script:profileSync){return}
        if($this -eq $uiCompanionName -and $script:profileDraft.id -ceq 'astra'){Update-CompanionPromptFiles}
        Set-CompanionDirty
    })
}
$uiCompanionWindow.Add_TextChanged({Set-CompanionDirty $true})
function Update-CatalogCredential($sender){
    if($script:profileSync -or !$script:profileDraft){return}
    Set-CompanionDirty $true
    foreach($route in $script:loginFields.Keys){
        $field=$script:loginFields[$route]
        if($sender -ne $field.box -and $sender -ne $field.clear -and
           !($route -eq 'openai' -and $sender -eq $uiCompanionUseEnv) -and
           !($route -eq 'deepseek' -and $sender -eq $uiCompanionUseDeepLocal)){continue}
        Reset-ProviderModels $route
        Update-CatalogStatus
        if($route -in @('openai','deepseek') -and $route -in $script:routes.Values -and $uiCompanionApi.IsChecked){
            $script:catalogs[$route].due=[datetime]::UtcNow.AddMilliseconds(850)
        }
        break
    }
}
foreach($field in $script:loginFields.Values){
    $field.box.Add_PasswordChanged({param($sender,$e) Update-CatalogCredential $sender})
}
$uiCompanionEnabled.Add_Checked({Set-CompanionDirty})
$uiCompanionEnabled.Add_Unchecked({Set-CompanionDirty})
foreach($field in @($uiCompanionUseEnv,$uiCompanionUseDeepLocal,$uiCompanionOpenClear,$uiCompanionCustomClear,$uiCompanionDeepClear)){
    $field.Add_Checked({param($sender,$e) Update-CatalogCredential $sender})
    $field.Add_Unchecked({param($sender,$e) Update-CatalogCredential $sender})
}
$uiCompanionSearch.Add_TextChanged({if($uiCompanionModelChoices.Visibility -eq 'Visible'){Update-CompanionModels}})
$uiCompanionAllModels.Add_Click({Update-CompanionModels})
$uiCompanionFetch.Add_Click({Request-CompanionModels})
foreach($pick in @($uiCompanionPick,$uiCompanionVoicePick,$uiCompanionAuxPick)){
    $pick.Add_Click({
        param($sender,$e)
        $role=if($sender -eq $uiCompanionVoicePick){'voice'}elseif($sender -eq $uiCompanionAuxPick){'aux'}else{'chat'}
        if($uiCompanionModelChoices.Visibility -eq 'Visible' -and $role -eq $script:pickRole){$uiCompanionModelChoices.Visibility='Collapsed'}
        else{$script:pickRole=$role;Show-CompanionModels}
    })
}
$uiCompanionModels.Add_SelectionChanged({
    if($uiCompanionModels.SelectedItem){
        $field=$script:fields[$script:pickRole]
        $field.box.Text=[string]$uiCompanionModels.SelectedItem
        $uiCompanionModelChoices.Visibility='Collapsed'
        $field.box.BringIntoView()
    }
})
