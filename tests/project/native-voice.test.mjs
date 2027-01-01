import {test} from 'node:test';
import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';
import {projectRoot} from '../../src/paths.mjs';
import {nativeMenu} from '../../src/calls/native-voice.mjs';

test('call center owns local voice and avatar controls and shares its catalog with QQ',
  {skip:process.platform!=='win32'},()=>{
    const test=String.raw`
$ErrorActionPreference='Stop'
$menu='${JSON.stringify(nativeMenu({},[]))}'|ConvertFrom-Json
. ([ScriptBlock]::Create([IO.File]::ReadAllText((Resolve-Path -LiteralPath 'tests/support/native-panel.ps1').Path)))
foreach($name in 'VoiceSettings','TtsJa','TtsZh','VoiceImport','EditAvatar'){
    if($window.FindName($name)){throw "duplicate control $name"}
}
if(!$uiOpenAvatarStudio -or !$uiNativeSettings -or !$uiRvcSection){throw 'missing controls'}
function Open-VoiceEditor([string]$id){$script:edited=$id}
function Invoke-VoiceSample([string]$kind){$script:sampled=$kind}
$script:tab='Live'
$script:speechEngines=@{zh=$true;ja=$true}
$script:stats.ttsZh='yun'
$script:stats.ttsJa='iro'
$script:stats.qqVoiceLanguage='ja'
Set-CallVoiceCatalog @(
    @{id='iro';name='Iro';language='ja';sha256=('a'*64)}
    @{id='yun';name='Yun';language='zh';sha256=('b'*64)}
    @{id='both';name='Both';sha256=('c'*64)}
    @{id='broken';name='Bad';sha256=''}
)
Invoke-Button $uiSoundJa
Sync-QQVoicePicker
if(($uiCenterVoice.Items.Tag -join ',') -ne 'iro,both' -or $uiCenterVoice.SelectedValue -ne 'iro'){throw 'Japanese'}
if($uiQQVoicePicker.SelectedValue -ne '@call' -or $uiQQVoicePicker.SelectedItem.Content -notmatch 'Iro'){throw 'QQ follow'}
Invoke-Button $uiCenterListen
Invoke-Button $uiCenterImport
if($script:sampled -ne 'ttsJa' -or $script:edited -ne 'iro'){throw 'preview/editor target'}
$uiCenterVoice.SelectedValue='both'
Sync-QQVoicePicker
if($script:stats.ttsJa -ne 'both' -or $uiQQVoicePicker.SelectedItem.Content -notmatch 'Both'){throw 'voice change'}
$script:tab='QQ'
$uiQQVoicePicker.SelectedValue='iro'
$script:tab='Live'
Invoke-Button $uiSoundZh
Sync-QQVoicePicker
if(($uiCenterVoice.Items.Tag -join ',') -ne 'yun,both' -or $uiCenterVoice.SelectedValue -ne 'yun' -or
    $script:stats.ttsJa -ne 'both' -or $uiQQVoicePicker.SelectedValue -ne 'iro'){throw 'independent choices'}
$script:callPhase='active'
Update-LiveButtons
if($uiCenterListen.IsEnabled -or $uiCenterTrial.IsEnabled){throw 'preview during call'}
$script:callPhase='idle'
Set-CallVoiceCatalog @()
Update-LiveButtons
if($uiCenterVoice.Items.Count -or $uiCenterListen.IsEnabled -or $uiCenterVoice.IsEnabled -or !$uiCenterImport.IsEnabled){throw 'empty catalog'}
Invoke-Button $uiCenterImport
if($script:edited){throw 'stale voice'}
$window.Close()
Write-Output 'catalog-ok'
`;
    const r=spawnSync('powershell.exe',['-NoLogo','-NoProfile','-NonInteractive','-STA','-Command',test],
      {cwd:projectRoot,windowsHide:true,timeout:25000,encoding:'utf8'});
    assert.equal(r.status,0,r.stderr);
    assert.match(r.stdout,/catalog-ok/);
  });

test('QQ page owns private-chat settings and previews its selected voice independently of the call center',
  {skip:process.platform!=='win32'},()=>{
    const script=String.raw`
$ErrorActionPreference='Stop'
$menu='${JSON.stringify(nativeMenu({},[]))}'|ConvertFrom-Json
. ([ScriptBlock]::Create([IO.File]::ReadAllText((Resolve-Path 'tests/support/native-panel.ps1').Path)))
function Assert-Owner($owner,$names){
    if(!$owner){throw 'missing page'}
    foreach($name in $names){
        $part=$window.FindName($name)
        while($part -and $part -ne $owner){$part=[Windows.LogicalTreeHelper]::GetParent($part)}
        if(!$part){throw "$name should belong to $($owner.Name)"}
    }
}
if(!$uiQQTab -or $uiQQTab.GroupName -ne $uiHomeTab.GroupName){throw 'QQ navigation'}
Assert-Owner $uiQQView @('QQConnection','QQConnectionHint','Rebind','Proactive','ProactiveHint','Multi','MultiHint',
    'Browse','BrowseHint','QQVoiceCard','BiliShare','BiliShareHint')
Assert-Owner $uiQQVoiceCard @('QQVoice','QQVoiceHint','QQVoiceImport','QQVoiceLanguages','QQVoiceJa','QQVoiceZh',
    'QQVoicePicker','QQVoiceEmpty','QQVoiceTrial','QQVoiceResident','QQVoiceResidentHint','QQVoiceCaption','QQVoiceCaptionHint')
Assert-Owner $uiSettingsView @('WebAuto','WebManual','WebOff','EngineExa','EngineOpen')
Assert-Owner $uiBiliView @('BiliEnable','BiliReply','BiliPost')

$script:tab='QQ'
$script:stats.qqState='online'
$script:stats.qqVoice=$true
$script:stats.qqVoiceLanguage='ja'
$script:stats.qqVoiceId='chat'
$script:stats.qqTtsJa='chat'
$script:stats.ttsJa='call'
$script:stats.callSound='ja'
$script:speechEngines=@{ja=$true;zh=$true}
Set-CallVoiceCatalog @(
    @{id='call';name='Call';language='ja';sha256=('a'*64)}
    @{id='chat';name='Chat';language='ja';sha256=('b'*64)}
)
Sync-QQVoicePicker
$script:stats.qqVoiceReady=$false
Update-LiveButtons
if($uiQQVoiceTrial.IsEnabled){throw 'preview without synthesis'}
$script:stats.qqVoiceReady=$true
Update-LiveButtons
if($uiQQVoicePicker.SelectedValue -ne 'chat' -or $uiCenterVoice.SelectedValue -ne 'call' -or (Read-Commands)){throw 'initial QQ selection'}
function Open-VoiceEditor([string]$id){$script:edited=$id}
Invoke-Button $uiQQVoiceImport
if($script:edited -ne 'chat'){throw 'QQ editor target'}
Invoke-Button $uiQQVoiceTrial
$trial=Read-Commands
if(@($trial).Count -ne 1 -or $trial.type -ne 'audition' -or $trial.voiceId -ne 'chat' -or $trial.language -ne 'ja' -or
    $script:audition.tab -ne 'QQ' -or $uiQQTrialLabel.Text -ne '取消试听'){throw 'QQ preview request'}
Invoke-Button $uiQQVoiceTrial
$cancel=Read-Commands
if($cancel.type -ne 'audition' -or !$cancel.cancel -or $script:audition -or $uiQQTrialLabel.Text -ne '试听'){throw 'cancel preview'}
$script:tab='Settings'
Start-LocalTrial
if((Read-Commands)){throw 'general settings must not start a QQ preview'}
$script:tab='QQ'
$script:callPhase='active'
Update-LiveButtons
if($uiQQVoiceTrial.IsEnabled){throw 'QQ preview during call'}
$script:callPhase='idle'
$script:connected=$false
Update-LiveButtons
if($uiQQVoiceTrial.IsEnabled){throw 'QQ preview without a local worker'}
$window.Close()
Write-Output 'qq-panel-ok'
`;
    const r=spawnSync('powershell.exe',['-NoLogo','-NoProfile','-NonInteractive','-STA','-Command',script],
      {cwd:projectRoot,windowsHide:true,timeout:25000,encoding:'utf8'});
    assert.equal(r.status,0,r.stderr);
    assert.match(r.stdout,/qq-panel-ok/);
  });

test('Windows native controls issue only deliberate requests, gate new clips and discard stale audio',
  {skip:process.platform!=='win32'},()=>{
    const menu=nativeMenu({},[{key:'silver',name:'银月',group:'本机预设'}]);
    const test=String.raw`
$ErrorActionPreference='Stop'
$menu='${JSON.stringify(menu)}'|ConvertFrom-Json
. ([ScriptBlock]::Create([IO.File]::ReadAllText((Resolve-Path -LiteralPath 'tests/support/native-panel.ps1').Path)))
if($uiNativePicker.Items.Count -ne 49 -or $uiCenterVoice.Items.Count -ne 49 -or
    $uiNativePicker.SelectedValue -cne 'bailin' -or $uiNativeSave.IsEnabled){throw 'load'}
$uiNativeSearch.Text='普通话'
if($uiNativePicker.Items.Count -ne 2){throw 'language'}
$uiNativeSearch.Text='nothing'
if($uiNativePicker.Items.Count -or $script:stats.voiceChoice -ne 'bailin'){throw 'no matches'}
$uiNativeSearch.Text='Vesper'
$uiNativePicker.SelectedIndex=0
if($uiNativeSearch.Text -or $script:stats.voiceChoice -ne 'vesper' -or $uiCenterVoice.SelectedValue -ne 'vesper'){throw 'select'}
$uiNativeGain.Value=-5
$uiNativePace.Value=1
$uiNativeTone.SelectedValue='calm'
$uiNativePitch.Value=-1
$uiNativeStyle.Text='微笑'
$uiNativeHigh.IsChecked=$true
Invoke-Button $uiNativeHigh
Invoke-Button $uiNativeJa
Set-NativeMenu $menu
if(!$uiNativeSave.IsEnabled -or $uiNativeLine.Text -notmatch 'おかえり' -or $uiNativeStyle.Text -ne '微笑'){throw 'draft'}
if((Read-Commands)){throw 'automatic request'}
$uiLiveOptionsView.Visibility='Visible'
$uiHomeView.Visibility='Collapsed'
$uiNotice.Visibility='Collapsed'
$uiCallSettingsBar.Visibility='Visible'
$bounds=[Windows.Size]::new($window.Width,$window.Height)
$window.Content.Measure($bounds)
$window.Content.Arrange([Windows.Rect]::new(0,0,$bounds.Width,$bounds.Height))
$window.Content.UpdateLayout()
if($uiNativeSettings.ActualHeight+12 -gt $uiViewport.ViewportHeight -or !$uiNativeSettings.ActualWidth){throw 'layout'}
Invoke-Button $uiVoiceSample
$p=Read-Commands
if($p.action -ne 'preview' -or $p.mode -ne 'native' -or $p.confirmed -ne $false -or
   $p.choice -ne 'vesper' -or $p.tuning.style -cne '微笑' -or $p.tuning.gain -ne -5 -or
   $p.tuning.eagerness -ne 'high' -or $p.tuning.pace -ne 1 -or $p.tuning.pitch -ne -1 -or
   $p.tuning.tone -ne 'calm' -or $p.text -cne $uiNativeLine.Text){throw 'payload'}
$script:approval=$false
Receive-NativeResult @{request=$p.request;result='confirm'}
if((Read-Commands).action -ne 'cancel' -or $script:audition){throw 'decline'}
Invoke-Button $uiNativeConvert
$a=Read-Commands
if($a.mode -ne 'vc' -or $a.rvc.rvcPitch -ne -2 -or $a.confirmed){throw 'vc'}
$script:approval=$true
Receive-NativeResult @{request=$a.request;result='confirm'}
$b=Read-Commands
if(!$b.confirmed -or $b.request -ne $a.request -or $b.mode -ne 'vc'){throw 'approval'}
Receive-NativeProgress @{request=$a.request;stage='converting'}
if($uiNativeTrialInfo.Text -notmatch '本机变声'){throw 'progress'}
$uiNativePitch.Value=1
if((Read-Commands).action -ne 'cancel' -or $script:audition){throw 'edit must cancel'}
Receive-NativeResult @{request=$a.request;result='ok';sound='late'}
if($script:played){throw 'stale clip'}
Invoke-Button $uiNativeSave
$s=Read-Commands
if($s.action -ne 'save' -or $s.tuning.pitch -ne 1){throw 'save'}
$menu.tuning=$s.tuning
Set-NativeMenu $menu
Receive-NativeResult @{request=$s.request;result='ok'}
if($script:nativeChanged -or $uiNativeSave.IsEnabled){throw 'saved'}
Invoke-Button $uiNativeReset
if(!$script:nativeChanged -or $uiNativeGain.Value -ne 0 -or $uiNativeTone.SelectedValue -ne 'auto'){throw 'reset'}
Invoke-Button $uiNativeDesignOpen
if($uiNativeDesignPanel.Visibility -ne 'Visible'){throw 'open'}
$uiNativeExisting.IsChecked=$true
Invoke-Button $uiNativeExisting
$uiNativeId.Text='voice_fixture1234'
$uiNativeName.Text='测试声音'
Invoke-Button $uiNativeDesignSubmit
$d=Read-Commands
if($d.action -ne 'link' -or $d.voiceId -ne 'voice_fixture1234' -or !$d.confirmed){throw 'link'}
Receive-NativeResult @{request=$d.request;result='ok'}
if($uiNativeId.Text -or $uiNativeDesignPanel.Visibility -ne 'Collapsed'){throw 'clear'}
$script:tab='Live'
Send-Preference 'callSound' 'vc'
Invoke-Button $uiCenterListen
$c=Read-Commands
if($c.mode -ne 'vc' -or $c.confirmed){throw 'center vc'}
Receive-NativeResult @{request=$c.request;result='ok';sound='converted';cached=$true}
if($script:played -ne 'converted' -or (Read-Commands)){throw 'cache'}
Invoke-Button $uiCenterListen
if($script:trialStream -or (Read-Commands)){throw 'stop'}
if($uiNativeFresh.Visibility -ne 'Visible'){throw 'no re-read option'}
$script:tab='LiveOptions'
Invoke-Button $uiNativeFresh
$fresh=Read-Commands
if(!$fresh.fresh -or $fresh.confirmed -or $fresh.mode -ne 'vc'){throw 'unconfirmed re-read'}
Stop-VoiceSample
[void](Read-Commands)
$script:tab='Live'
Send-Preference 'callSound' 'native'
Invoke-Button $uiCenterListen
$c=Read-Commands
if($c.mode -ne 'native' -or $c.confirmed){throw 'center native'}
Receive-NativeResult @{request=$c.request;result='silent'}
if($uiNativeTrialInfo.Text -notmatch 'Live' -or $script:audition){throw 'error'}
[void](Read-Commands)
$script:stats.rvcReady=$false
Update-LiveButtons
if($uiNativeConvert.IsEnabled -or !$uiVoiceSample.IsEnabled){throw 'no rvc'}
$script:callPhase='active'
Update-LiveButtons
if($uiVoiceSample.IsEnabled -or $uiNativeConvert.IsEnabled -or $uiCenterListen.IsEnabled){throw 'during call'}
$script:callPhase='idle'
$script:stats.callAvailable=$false
Update-LiveButtons
if($uiVoiceSample.IsEnabled -or $uiNativeConvert.IsEnabled -or $uiCenterListen.IsEnabled){throw 'missing key'}
Clear-NativeEditor
if($uiNativeStyle.Text -or $uiNativePicker.Items.Count -or $script:nativeSaved -or (Read-Commands)){throw 'switch'}
$window.Close()
Write-Output 'native-panel-ok'
`;
    const r=spawnSync('powershell.exe',['-NoLogo','-NoProfile','-NonInteractive','-STA','-Command',test],
      {cwd:projectRoot,windowsHide:true,timeout:25000,encoding:'utf8'});
    assert.equal(r.status,0,r.stderr);
    assert.match(r.stdout,/native-panel-ok/);
  });
