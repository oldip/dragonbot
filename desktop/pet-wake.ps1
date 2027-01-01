# A single local detector shared by visible pets. No audio leaves this
# computer before a whole, configured wake phrase has been recognized.
$script:petListener=$null
$script:petDial=$null
$script:petAfter=[datetime]::MinValue
$script:petInputPaused=$false

function Test-PetWord([string]$id,[string]$word){
    $key=Get-PetWordKey $word
    if($word.Length -gt 20 -or $key -notmatch '^[\p{L}\p{N}]{3,20}$'){
        $uiPetPhraseHint.Text='请用 3 到 20 个字，尽量用中文'
        return $false
    }
    foreach($other in $script:petPrefs.Values){
        if($other.id -ne $id -and $other.listen -and (Get-PetWordKey $other.word) -ceq $key){
            $uiPetPhraseHint.Text='另一位伙伴在用这个唤醒词，请换一个'
            return $false
        }
    }
    return $true
}
function Save-PetWord {
    $id=$script:activeId;$opt=$script:petPrefs[$id]
    $word=$uiPetPhrase.Text.Trim()
    if(!(Test-PetWord $id $word)){return}
    $previous=$opt.word
    $opt.word=$word
    try{Save-PetOptions}catch{
        $opt.word=$previous
        $uiPetPhraseHint.Text='暂时无法保存，请重试'
        return
    }
    if($opt.listen){Stop-PetListener}
    Sync-PetControls $true
    $uiPetPhraseHint.Text='已保存，单独说出这句话就好'
}
function Set-PetListen([string]$id,[bool]$enable){
    $p=$script:pets[$id];$opt=$script:petPrefs[$id]
    if(!$opt){return}
    if($enable){
        if($id -cne $script:activeId -or $p.phase -ne 'ready' -or !$opt.show){Sync-PetControls;return}
        if(!$script:slots[$id].report.callAvailable){
            $uiPetPhraseHint.Text='请先为这位伙伴配置通话模型'
            Sync-PetControls
            return
        }
        if(![IO.File]::Exists((Join-Path $localRoot 'asr\model.int8.onnx'))){
            $uiPetPhraseHint.Text='请先在安装环境中安装 SenseVoice'
            Sync-PetControls
            return
        }
        $word=$uiPetPhrase.Text.Trim()
        if(!(Test-PetWord $id $word)){Sync-PetControls;return}
        $opt.word=$word
    }
    Stop-PetListener
    $opt.listen=$enable
    try{Save-PetOptions}catch{
        $opt.listen=$false;Request-PetSave
        Show-PetIssue '语音唤醒设置未能保存，本次已停止监听。'
    }
    Sync-PetControls $true
}
function Disable-PetListening([string]$reason=''){
    Stop-PetListener
    foreach($opt in $script:petPrefs.Values){$opt.listen=$false}
    try{Save-PetOptions}catch{Request-PetSave;Show-PetIssue '已停止监听，但暂时无法保存设置。'}
    Sync-PetControls
    if($reason){$uiPetPhraseHint.Text=$reason;Show-PetIssue $reason}
}
function Test-PetCallBusy {
    if($script:pendingDesktop -or $script:petDial -or $script:petCallWindow -or $script:callPhase -in $script:petBusyPhases){return $true}
    foreach($slot in $script:slots.Values){
        if($slot.pendingCall -or $slot.live.phase -in $script:petBusyPhases){return $true}
    }
    return $false
}
function Set-PetIndicator($p,[string]$text=''){
    if(!$p.badge){return}
    $p.label.Text=$text
    $p.badge.Visibility=if($text){'Visible'}else{'Collapsed'}
}
function Start-PetListener($entries,[string]$signature){
    $exe=Find-Runtime
    if(!$exe){throw 'runtime'}
    $opts=[Diagnostics.ProcessStartInfo]::new()
    $opts.FileName=$exe
    $opts.WorkingDirectory=Join-Path $localRoot 'asr'
    $opts.Arguments='"'+(Join-Path $repo 'src\desktop-wake.mjs')+'"'
    $opts.UseShellExecute=$false
    $opts.CreateNoWindow=$true
    $opts.RedirectStandardInput=$true
    $opts.RedirectStandardOutput=$true
    $opts.RedirectStandardError=$true
    $opts.StandardOutputEncoding=$utf8
    $opts.EnvironmentVariables.Clear()
    foreach($key in 'SystemRoot','WINDIR','TMP','TEMP'){
        $value=[Environment]::GetEnvironmentVariable($key)
        if($value){$opts.EnvironmentVariables[$key]=$value}
    }
    $child=[Diagnostics.Process]::Start($opts)
    $job=$script:petListener=@{process=$child;ids=@($entries.id);signature=$signature;until=[datetime]::UtcNow.AddSeconds(30)}
    $child.BeginErrorReadLine()
    $job.read=$child.StandardOutput.ReadLineAsync()
    $line=ConvertTo-BridgeLine @{words=@(foreach($e in $entries){$e.opt.word})}
    $child.StandardInput.WriteLine($line)
    $child.StandardInput.Flush()
    Sync-PetControls
}
function Stop-PetListener {
    $job=$script:petListener
    if(!$job){return}
    $script:petListener=$null
    if($job.mic){try{$job.mic.Dispose()}catch{}}
    $child=$job.process
    if($child){
        try{if(!$child.HasExited){$child.Kill()}}catch{}
        try{$child.StandardInput.Close()}catch{}
        $child.Dispose()
    }
    foreach($id in $job.ids){Set-PetIndicator $script:pets[$id]}
    Sync-PetControls
    if(!$script:quitting){Write-State $script:state}
}
function Start-PetCall([string]$id,[bool]$wake=$true){
    $p=$script:pets[$id]
    $slot=$script:slots[$id]
    if(($wake -and !$p.opt.listen) -or !$p.opt.show -or $p.phase -ne 'ready' -or !(Get-Companion $id).enabled){return}
    if(!$slot.report.callAvailable -or !$slot.worker -or $slot.worker.HasExited){
        if(!$wake){Show-PetIssue '请先为这位伙伴配置通话模型，并确认她已就绪。'}
        return
    }
    if(Test-PetCallBusy){
        if(!$wake){Show-PetIssue '请先结束当前通话或邀请。'}
        return
    }
    # Release WinMM before asking WebView2 for the input device. Only
    # this companion's own worker receives an audio-only launch request.
    Stop-PetListener
    $script:petAfter=[datetime]::UtcNow.AddSeconds(4)
    $script:petDial=@{id=$id;pet=$p;wake=$wake;worker=$slot.worker;until=[datetime]::UtcNow.AddSeconds(35)}
    try{
        Send-PetMotion $p 'wake'
        Set-PetIndicator $p '正在接通…'
        $action=if($wake){'desktop-wake'}else{'desktop-pet'}
        $slot.worker.StandardInput.WriteLine((ConvertTo-BridgeLine @{type='call';action=$action}))
        $slot.worker.StandardInput.Flush()
    }catch{
        $script:petDial=$null
        Set-PetIndicator $p
        Show-PetIssue '电脑语音未能接通，请在通话中心检查。'
    }
}
function Receive-PetCall($slot,$item){
    $request=$script:petDial
    # Consume the private URL here, never in the selected partner's replay.
    $url=[string]$item.localUrl
    if($url){$item.localUrl=$null}
    if(!$request -or $request.id -cne $slot.id -or $request.worker -ne $slot.worker -or
       $request.wake -ne [bool]$item.wake -or $request.wake -eq [bool]$item.pet){return}
    if($item.phase -eq 'opening'){return}
    $p=$script:pets[$request.id]
    $script:petDial=$null
    Set-PetIndicator $p
    if($item.phase -ne 'ready'){
        Show-PetIssue '桌宠通话未能接通，请在通话中心检查。'
        return
    }
    try{
        if($request.pet -ne $p -or !$p.opt.show -or !$item.desktop -or $item.video -or
            [datetime]::UtcNow -gt $request.until -or
            ($request.wake -and (!$p.opt.listen -or ![DragonBot.PetMicrophone]::Unlocked())) -or
            $url -cnotmatch '\Ahttp://127\.0\.0\.1:5200/#[0-9a-f]{48}\z'){throw 'stale'}
        Start-PetCallWindow $p $slot.worker $url $request.wake
    }catch{
        try{$slot.worker.StandardInput.WriteLine((ConvertTo-BridgeLine @{type='call';action='end'}))}catch{}
        Show-PetIssue '桌宠通话未能打开，已取消。也可以在通话中心使用网页通话。'
    }
}

function Update-PetListener([datetime]$now){
    $request=$script:petDial
    if($request -and ($now -gt $request.until -or $script:slots[$request.id].worker -ne $request.worker)){
        Set-PetIndicator $script:pets[$request.id]
        $script:petDial=$null
        Show-PetIssue '桌宠通话准备超时，请重试。'
    }
    $entries=@(foreach($e in $script:book){
        $p=$script:pets[$e.id]
        if($e.enabled -and $p.opt.listen -and $p.opt.show -and $p.phase -eq 'ready' -and
            $script:slots[$e.id].report.callAvailable){$p}
    })
    if(!$entries.Count){Stop-PetListener;return}
    if((Test-PetCallBusy) -or $script:sample -or $script:audition){
        Stop-PetListener
        $script:petAfter=$now.AddSeconds(2)
        return
    }
    if($now -lt $script:petAfter){return}
    try{
        if(!('DragonBot.PetMicrophone' -as [type])){
            . ([scriptblock]::Create([IO.File]::ReadAllText((Join-Path $root 'pet-microphone.ps1'))))
            Initialize-PetMicrophone
        }
        if(![DragonBot.PetMicrophone]::Unlocked()){
            Stop-PetListener
            $script:petAfter=$now.AddSeconds(2)
            return
        }
        $signature=(@(foreach($e in $entries){$e.id+'='+(Get-PetWordKey $e.opt.word)}) -join ',')
        $job=$script:petListener
        if(!$job -or $job.signature -cne $signature){
            Stop-PetListener
            Start-PetListener $entries $signature
            return
        }
        # Discard pre-sleep and backlogged audio, even if a match is pending.
        if($job.last -and ($now-$job.last).TotalSeconds -gt 1){
            Stop-PetListener
            return
        }
        if(!$job.mic){
            if($now -gt $job.until){throw 'engine'}
            if(!$job.read.IsCompleted){return}
            if($job.read.Result -cne 'ready'){throw 'engine'}
            $job.read=$job.process.StandardOutput.ReadLineAsync()
            try{$job.mic=[DragonBot.PetMicrophone]::new()}catch{throw 'microphone'}
            $job.last=$job.audio=[datetime]::UtcNow
            foreach($p in $entries){Set-PetIndicator $p ('●  '+$p.opt.word)}
            Sync-PetControls
            Write-State $script:state
            return
        }
        if($job.read.IsCompleted){
            if($job.read.Result -cnotmatch '^wake ([0-9]{1,2})$' -or [int]$Matches[1] -ge $job.ids.Count){throw 'engine'}
            $id=$job.ids[[int]$Matches[1]]
            Stop-PetListener
            Start-PetCall $id
            return
        }
        if($job.write -and !$job.write.IsCompleted){
            if(($now-$job.audio).TotalMilliseconds -gt 840){Stop-PetListener}
            return
        }
        if($job.write -and $job.write.IsFaulted){throw 'engine'}
        $job.last=$now
        $pcm=$job.mic.Drain()
        if(!$pcm.Length){
            if(($now-$job.audio).TotalSeconds -gt 2){throw 'microphone'}
            return
        }
        $job.audio=$now
        $job.write=$job.process.StandardInput.BaseStream.WriteAsync($pcm,0,$pcm.Length)
    }catch{
        $reason=if($_.Exception.Message -eq 'engine'){'请检查 SenseVoice 和本地识别组件，语音唤醒已关闭。'}
            else{'请检查默认麦克风和 Windows 麦克风权限，语音唤醒已关闭。'}
        Disable-PetListening $reason
    }
}
