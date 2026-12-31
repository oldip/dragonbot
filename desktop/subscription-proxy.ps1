# This draft belongs to the installation, independent of the selected companion.
$script:proxyJob=$null
$script:proxyDirty=$false
$script:proxySync=$false
$script:proxyServices=@{
    subscription=$uiProxySubscription;api=$uiProxyApi;deepseek=$uiProxyDeepSeek;custom=$uiProxyCustom
}

function Set-ProxyStatus([string]$message,[bool]$problem=$false){
    $script:proxyTestShown=$script:proxyJob.action -eq 'proxyTest'
    $uiProxyStatus.Text=$message
    $uiProxyStatus.Foreground=if($problem){'#AA4051'}else{'#6553B5'}
}
function Update-ProxyNotice {
    # WPF may update SelectedValue only after SelectionChanged has fired.
    $target=$uiProxyTarget.SelectedItem.Tag
    if($target -notin 'subscription','api'){return}
    $prefix=if($uiProxyOff.IsChecked -or !$script:proxyServices[$target].IsChecked){'本次在应用内直连。'}else{''}
    if($target -eq 'api'){
        $uiProxyNotice.Text=$prefix+'仅检测 HTTPS 连接，不发送密钥、不调用模型，也不会保存设置。'
        $uiProxyTest.ToolTip='使用当前设置检查 OpenAI API 是否可达，不发送密钥。'
    }else{
        if($script:codexRemote){$prefix='远程 Codex 通过 SSH 连接，忽略本机代理。'}
        $uiProxyNotice.Text=$prefix+'检测会发送固定短句，消耗少量订阅额度。'
        $uiProxyTest.ToolTip='使用当前设置向 Codex 发送「请只回复 OK」'
    }
}
function Test-ProxyAddress([string]$address){
    # Never send credentials to the helper or render them from a malformed reply.
    if($address.Length -gt 300 -or $address -notmatch '^(?:https?://)?(?:\[[a-f0-9:.]+\]|[a-z0-9.-]+):([0-9]{1,5})$'){return $false}
    $port=[int]$Matches[1]
    return $port -ge 1 -and $port -le 65535
}
function Edit-SubscriptionProxy {
    $uiProxyField.Visibility=if($uiProxyManual.IsChecked){'Visible'}else{'Collapsed'}
    $uiProxyScope.IsEnabled=!$uiProxyOff.IsChecked
    Update-ProxyNotice
    if($script:proxySync){return}
    $script:proxyDirty=$true
    if($script:proxyJob){
        $script:proxyJob.edited=$true
        Set-ProxyStatus '设置已修改，上一项操作结束后即可保存。'
    }else{Set-ProxyStatus '设置已修改，尚未保存。'}
}
function Read-SubscriptionProxy {
    if(!$script:proxyDirty){Start-SubscriptionProxy 'proxyRead'}
}
function Start-SubscriptionProxy([string]$action){
    if($script:proxyJob -or $script:quitting){return}
    $request=@{action=$action}
    if($action -ne 'proxyRead'){
        $mode=if($uiProxyManual.IsChecked){'manual'}elseif($uiProxyOff.IsChecked){'off'}else{'auto'}
        $address=if($mode -eq 'manual'){$uiProxyAddress.Text.Trim()}else{''}
        if($mode -eq 'manual' -and !(Test-ProxyAddress $address)){
            Set-ProxyStatus '请填写带端口的 HTTP(S) 代理地址，不含账号和密码。' $true
            return
        }
        $services=@{}
        foreach($key in $script:proxyServices.Keys){$services[$key]=[bool]$script:proxyServices[$key].IsChecked}
        $request.proxy=@{mode=$mode;address=$address;services=$services}
        if($action -eq 'proxyTest'){
            $request.target=[string]$uiProxyTarget.SelectedItem.Tag
            if($request.target -notin 'subscription','api'){Set-ProxyStatus '请先选择检测目标。' $true;return}
        }
    }
    try{
        $job=Start-CompanionHelper $request
    }catch{
        if($_.Exception.Message -eq 'runtime'){Set-ProxyStatus '未找到 Node.js，请先安装基础环境。' $true}
        else{Set-ProxyStatus '无法启动代理设置工具，请检查安装文件。' $true}
        return
    }
    $script:proxyJob=$job
    $job.action=$action
    if($action -eq 'proxyTest'){
        $job.target=$request.target
        $job.until=[datetime]::UtcNow.AddSeconds(35)
        $uiProxyTarget.IsEnabled=$false
    }
    $uiProxySave.IsEnabled=$false
    $uiProxyTest.IsEnabled=$false
    $label=switch($action){
        'proxyRead' {'正在读取代理设置…'}
        'proxySave' {'正在保存代理设置…'}
        'proxyTest' {"正在检测 $($uiProxyTarget.SelectedItem.Content) 连接…"}
    }
    Set-ProxyStatus $label
}
function Stop-SubscriptionProxy {
    $job=$script:proxyJob
    $script:proxyJob=$null
    if(!$job){return}
    try{if(!$job.process.HasExited){$job.process.Kill()}}catch{}
    $job.process.Dispose()
    $uiProxyTarget.IsEnabled=$true
    $uiProxySave.IsEnabled=$true
    $uiProxyTest.IsEnabled=$true
}
function Complete-SubscriptionProxy {
    $job=$script:proxyJob
    if(!$job -or (!$job.task.IsCompleted -and [datetime]::UtcNow -lt $job.until)){return}
    try{
        # Editing during a read, save or test invalidates its result, even if
        # the user has since switched back to the same mode.
        if($job.edited){
            if($script:proxyDirty){Set-ProxyStatus '设置已修改，尚未保存。'}
            else{Set-ProxyStatus '检测目标已更改，请重新检测。'}
            return
        }
        if(!$job.task.IsCompleted){Set-ProxyStatus '操作超时，请稍后重试。' $true;return}
        $result=$job.task.Result|ConvertFrom-Json
        $route=switch($result.source){
            'ssh' {'远程 SSH'}
            'system' {'系统代理'}
            'env' {'环境变量代理'}
            'manual' {'手动代理'}
            'direct' {if($job.action -eq 'proxyTest'){'应用直连'}else{'未检测到应用代理，沿用系统网络'}}
            'off' {if($job.action -eq 'proxyTest'){'应用直连'}else{'代理已关闭，所有服务在应用内直连'}}
            'unsupported' {'未能识别系统代理，可手动填写 HTTP(S) 地址'}
        }
        if($result.ok -isnot [bool] -or !$result.ok){
            $errorText=switch($result.reason){
                'invalid' {'请检查代理地址和端口，不支持账号和密码。'}
                'storage' {'无法读写代理设置，请检查数据目录权限。'}
                'missing' {'未找到 Codex，请先安装并登录。'}
                'login' {'请用 ChatGPT 账号登录 Codex 后重试。'}
                'quota' {'当前订阅额度不足，请稍后重试。'}
                'access' {'OpenAI API 拒绝访问，请检查当前网络出口和服务可用性。'}
                'limit' {'OpenAI API 当前限流，请稍后再试。'}
                'service' {'OpenAI API 暂时无法正常响应，请稍后再试。'}
                'connection' {'连接失败，请检查网络和代理设置。'}
                'timeout' {'连接超时，请检查网络和代理设置。'}
                'unsupported' {'Codex 不支持这项请求，请检查版本与订阅权限。'}
                'model' {'检测模型不可用，请检查订阅的模型权限。'}
                'format' {'未收到有效的 Codex 回复，请稍后重试。'}
                default {'无法读取代理设置或检测结果，请检查安装文件。'}
            }
            if($route -and $result.reason -in 'connection','timeout'){$errorText="$route · $errorText"}
            Set-ProxyStatus $errorText $true
            return
        }
        if(!$route){throw 'format'}
        if($job.action -eq 'proxyTest'){
            $message=if($job.target -eq 'api'){"OpenAI API 网络可达 · 未验证密钥 · $route"}else{"Codex 订阅连接成功 · $route"}
            if($result.ms -is [long] -or $result.ms -is [int]){$message+=" · $($result.ms) 毫秒"}
            if($script:proxyDirty){$message+=' · 尚未保存'}
            Set-ProxyStatus $message
            return
        }
        $mode=$result.proxy.mode
        if($mode -notin 'auto','manual','off'){throw 'format'}
        $address=if($mode -eq 'manual'){[string]$result.proxy.address}else{''}
        if($mode -eq 'manual' -and !(Test-ProxyAddress $address)){throw 'format'}
        $services=$result.proxy.services
        if(!$result.proxy.PSObject.Properties['services']){
            $services=@{subscription=$true;api=$true;deepseek=$false;custom=$false}
        }
        foreach($key in $script:proxyServices.Keys){if($services.$key -isnot [bool]){throw 'format'}}
        $script:proxySync=$true
        $uiProxyAddress.Text=$address
        foreach($key in $script:proxyServices.Keys){$script:proxyServices[$key].IsChecked=$services.$key}
        $button=switch($mode){'manual' {$uiProxyManual} 'off' {$uiProxyOff} 'auto' {$uiProxyAuto}}
        $button.IsChecked=$true
        $script:proxyDirty=$false
        if($mode -ne 'off' -and $true -notin $script:proxyServices.Values.IsChecked){$route='未勾选服务，全部在应用内直连'}
        if($job.action -eq 'proxySave'){$route="已保存 · $route"}
        Set-ProxyStatus $route ($result.source -eq 'unsupported')
    }catch{
        Set-ProxyStatus '未收到有效结果，请检查安装文件后重试。' $true
    }finally{
        $script:proxySync=$false
        Stop-SubscriptionProxy
    }
}
foreach($button in $uiProxyAuto,$uiProxyManual,$uiProxyOff){$button.Add_Checked({Edit-SubscriptionProxy})}
foreach($box in $script:proxyServices.Values){
    $box.Add_Checked({Edit-SubscriptionProxy})
    $box.Add_Unchecked({Edit-SubscriptionProxy})
}
$uiProxyTarget.Add_SelectionChanged({
    Update-ProxyNotice
    # The test target is transient. Changing it never edits the saved scope.
    if($script:proxyJob.action -eq 'proxyTest'){$script:proxyJob.edited=$true}
    elseif($script:proxyTestShown){
        if($script:proxyDirty){Set-ProxyStatus '设置已修改，尚未保存。'}
        else{Set-ProxyStatus ''}
    }
})
Update-ProxyNotice
$uiProxyAddress.Add_TextChanged({Edit-SubscriptionProxy})
$uiProxySave.Add_Click({Start-SubscriptionProxy 'proxySave'})
$uiProxyTest.Add_Click({Start-SubscriptionProxy 'proxyTest'})
