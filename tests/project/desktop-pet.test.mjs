import {test} from 'node:test';
import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';
import {projectRoot} from '../../src/paths.mjs';
import {wakeMatcher,voiceGate} from '../../src/desktop-wake.mjs';
import {createPet} from '../../web/studio/pet.js';

test('wake phrases match one complete utterance, including SenseVoice number formatting',()=>{
  const match=wakeMatcher(['你好银龙','你好大肥鱼','你好银龙二号']);
  assert.equal(match('你好，银龙！'),0);
  assert.equal(match('你好 大肥鱼。'),1);
  assert.equal(match('你好，银龙２号。'),2);
  for(const words of ['你好','刚才有人说你好大肥鱼吗','你好银龙看看这个','大肥鱼','你好银龙你好银龙',''])assert.equal(match(words),-1);
  for(const bad of [[],['你好'],['你好，银龙','你好银龙'],['你好银龙二号','你好银龙2号']])assert.throws(()=>wakeMatcher(bad));
});

test('the streaming gate skips silence, handles split PCM and recovers quiet opening syllables',()=>{
  let frames=0,segment,decodes=0,expected;
  class Vad{
    acceptWaveform(frame){
      assert.equal(frame.length,512);
      frames++;
      if([280,375,470].includes(frames))segment={start:(frames-30)*512,samples:new Float32Array(20*512)};
    }
    isEmpty(){return !segment;}
    front(){return segment;}
    pop(){segment=null;}
  }
  const recognizer={
    createStream(){return {acceptWaveform({samples}){
      // Check the pre-roll across a wrap of the circular buffer. An odd
      // byte boundary must not reverse sign or change the sample count.
      assert.equal(samples.length,12000+20*512+1600);
      assert.equal(samples[0],expected);
    }};},
    decode(){decodes++;},
    getResult(){return {text:decodes===1?'她说你好银龙':'<|zh|>你好大肥鱼。'};}
  };
  const input=voiceGate({sherpa:{Vad},recognizer,sampleRate:16000},wakeMatcher(['你好银龙','你好大肥鱼']));
  assert.equal(input(Buffer.alloc(210*1024)),-1);
  assert.equal(decodes,0);
  for(const [count,pcm,index] of [[70,-12345,-1],[95,1234,1],[95,-2123,1]]){
    const data=Buffer.alloc(count*1024);
    data.writeInt16LE(pcm,((count-30)*512-12000)*2);
    expected=pcm/32768;
    if(decodes===0){
      assert.equal(input(data.subarray(0,1)),-1);
      assert.equal(input(data.subarray(1)),index);
    }else if(decodes===1){
      // Simulate a successful match followed by the first byte of the
      // next 16-bit sample, which is silence at the start of this fixture.
      assert.equal(input(Buffer.concat([data,Buffer.alloc(1)])),index);
    }else assert.equal(input(data.subarray(1)),index);
  }
  assert.equal(decodes,3);
});

test('silent desktop poses follow the pointer, relax and keep shot choice per window',()=>{
  const a=createPet(),b=createPet();
  a.input({action:'look',x:-4,y:2,view:'portrait'},100);
  assert.equal(a.view,'portrait');assert.equal(b.view,'full');
  for(let i=0;i<16;i++)a.pose(100+i*50,.05);
  const pose=a.pose(1000,.05);
  assert.ok(pose.lookX<-.8&&pose.lookX>=-1&&pose.lookY>.8&&pose.lookY<=1);
  assert.equal(b.pose(1000,.05).lookX,0);
  for(let i=0;i<24;i++)a.pose(3800+i*50,.05);
  assert.ok(Math.abs(a.pose(5100,.05).lookY)<.01);
  a.input({action:'pat'},5300);
  assert.equal(a.pose(5600,.05).gesture,'nod');
  assert.equal(a.pose(7400,.05).expression,'neutral');
  a.input({action:'wake'},8000);
  const reaction=a.pose(8350,.05);
  assert.equal(reaction.listen,true);assert.equal(reaction.talking,false);
});

test('desktop camera needs a gesture in the active call and can be stopped from the tray while locked',{
  skip:process.platform!=='win32'
},()=>{
  const script=String.raw`
$ErrorActionPreference='Stop'
Add-Type -AssemblyName PresentationFramework,System.Windows.Forms
. ([scriptblock]::Create([IO.File]::ReadAllText((Resolve-Path 'desktop/pet-call.ps1'))))
$origin='http://127.0.0.1:5200/'
$core=[pscustomobject]@{Source=$origin;Settings=@{};last=$null;permission=$null;message=$null}
foreach($event in 'NewWindowRequested','DownloadStarting','NavigationStarting','NavigationCompleted','ProcessFailed','ScreenCaptureStarting'){
    $core|Add-Member ScriptMethod ('Add_'+$event) {}
}
$core|Add-Member ScriptMethod Add_PermissionRequested {param($cb)$this.permission=$cb}
$core|Add-Member ScriptMethod Add_WebMessageReceived {param($cb)$this.message=$cb}
$core|Add-Member ScriptMethod AddScriptToExecuteOnDocumentCreatedAsync {}
$core|Add-Member ScriptMethod PostWebMessageAsJson {param($json)$this.last=$json|ConvertFrom-Json}
$s=$script:petCallWindow=@{pet=@{id='demo'};win=[Windows.Window]::new();view=@{CoreWebView2=$core};wake=$true;mode='connecting'}
function Get-Companion {return @{name='测试'}}
function Check-Grant($kind,$gesture,$expected,$uri=$origin){
    $evt=@{Uri=$uri;PermissionKind=$kind;IsUserInitiated=$gesture;State='Default';SavesInProfile=$true}
    & $core.permission $core $evt
    if($evt.State -ne $expected -or $evt.SavesInProfile){throw "unexpected permission $kind $gesture $($s.mode) $($evt.State)"}
}
function Send-State($phase,$camera){
    $msg=@{type='pet-state';mode=$phase;camera=$camera}
    & $core.message $core @{Source=$origin;WebMessageAsJson=($msg|ConvertTo-Json -Compress)}
}
$menu=[Windows.Forms.ContextMenu]::new()
try{
    Connect-PetCallView $s
    Check-Grant Microphone $false Allow
    Check-Grant Camera $true Deny
    Send-State active $false
    Check-Grant Camera $false Deny
    Check-Grant Camera $true Allow
    foreach($step in @(-0.5,-0.5,'1',55)){
        $msg=@{type='pet-opacity';steps=$step}
        & $core.message $core @{Source=$origin;WebMessageAsJson=($msg|ConvertTo-Json -Compress)}
    }
    if($s.opacitySteps -ne -1 -or $s.zoomSteps){throw 'fractional opacity input or range check'}
    & $core.message $core @{Source=$origin;WebMessageAsJson='{"type":"pet-zoom","steps":0.5}'}
    if($s.opacitySteps -ne -1 -or $s.zoomSteps -ne .5){throw 'zoom mixed with opacity'}
    Check-Grant Geolocation $true Deny
    Check-Grant Camera $true Deny 'http://127.0.0.1:5201/'
    $core.Source=$origin+'other'
    Check-Grant Camera $true Deny
    $core.Source=$origin
    foreach($flag in 'locked','picker','url','failed','cancel','closing'){
        $s[$flag]=$true
        Check-Grant Camera $true Deny
        $s[$flag]=$false
    }
    Send-State active $true
    $s.locked=$true
    Add-PetCallTrayItems $menu $s
    $stop=$menu.MenuItems|Where-Object {$_.Tag.action -eq 'stop-camera'}
    if(!$stop -or $menu.MenuItems[0].Text -notmatch '镜头已开'){throw 'missing camera controls'}
    $stop.PerformClick()
    if($core.last.action -ne 'stop-camera'){throw 'tray failed to stop camera'}
    Send-State ended $false
    if($s.camera){throw 'stale camera state'}
}finally{$menu.Dispose();$s.win.Close()}
Write-Output 'passed'
`;
  const result=spawnSync('powershell.exe',['-NoProfile','-NonInteractive','-STA','-EncodedCommand',Buffer.from(script,'utf16le').toString('base64')],
    {cwd:projectRoot,encoding:'utf8',windowsHide:true,timeout:15000});
  assert.equal(result.status,0,result.stderr);
  assert.match(result.stdout,/passed/);
});

test('desktop pet folds back to its anchor and defers capture until the picker is full size',{
  skip:process.platform!=='win32'
},()=>{
  const script=String.raw`
$ErrorActionPreference='Stop'
Add-Type -AssemblyName PresentationFramework
. ([scriptblock]::Create([IO.File]::ReadAllText((Resolve-Path 'desktop/pet-call.ps1'))))
function Get-PetCallArea($w,$source){return [Windows.Rect]::new(-900.0,20.0,880.0,680.0)}
$w=[Windows.Window]::new()
$w.Left=-350;$w.Top=280;$w.Width=294;$w.Height=420
$core=[pscustomobject]@{restores=0}
$core|Add-Member ScriptMethod PostWebMessageAsJson {param($json)
    if(($json|ConvertFrom-Json).action -ne 'picker-restored'){throw 'unexpected host command'}
    $this.restores++
}
$s=@{win=$w;mode='active';baseHeight=420.0;view=@{CoreWebView2=$core};caption=@{card=@{Visibility='Visible'}}}
Set-PetDockHeight $s 166
if($w.Top -ne 158 -or $w.Height -ne 542){throw 'lower edge'}
Set-PetDockHeight $s 44
if($w.Top -ne 280 -or $w.Height -ne 420){throw 'lost collapsed anchor'}
Set-PetDockHeight $s 166
$w.Top=98;$w.Left=-710
$d=[pscustomobject]@{calls=0}
$d|Add-Member ScriptMethod Complete {$this.calls++}
$s.picker=@{defer=$d;event=@{Cancel=$false}}
Update-PetPicker $s
if($w.Width -ne 880 -or $w.Height -ne 680 -or $w.Top -ne 20 -or $w.Left -ne -900 -or $d.calls -or $s.caption.card.Visibility -ne 'Hidden'){throw 'picker not ready'}
Update-PetPicker $s
Update-PetPicker $s
if($d.calls -ne 1){throw 'complete exactly once'}
$s.pickerClosed=$true
Update-PetPicker $s
if($w.Width -ne 294 -or $w.Height -ne 542 -or $w.Left -ne -710 -or $w.Top -ne 98 -or $s.picker -or $s.caption.card.Visibility -ne 'Visible'){throw 'picker restore'}
Set-PetDockHeight $s 44
if($w.Top -ne 98){throw 'drag after lift'}
$s.pickerClosed=$true
Update-PetPicker $s
if($core.restores -ne 2){throw 'synchronous denial'}
$evt=@{Cancel=$false}
$s.picker=@{defer=$d;event=$evt}
$s.closing=$true
Close-PetPicker $s
if(!$evt.Cancel -or $d.calls -ne 2 -or $core.restores -ne 2){throw 'pending request on hangup'}
$w.Close()
Write-Output 'passed'
`;
  const result=spawnSync('powershell.exe',['-NoProfile','-NonInteractive','-STA','-EncodedCommand',Buffer.from(script,'utf16le').toString('base64')],
    {cwd:projectRoot,encoding:'utf8',windowsHide:true,timeout:15000});
  assert.equal(result.status,0,result.stderr);
  assert.match(result.stdout,/passed/);
});

test('the desktop call menu changes only the calling pet and shares zoom and framing with idle',{
  skip:process.platform!=='win32'
},()=>{
  const script=String.raw`
$ErrorActionPreference='Stop'
Add-Type -AssemblyName PresentationFramework,System.Windows.Forms
$root=(Resolve-Path 'desktop').Path
$dir=$root
. ([scriptblock]::Create([IO.File]::ReadAllText((Join-Path $root 'desktop-pet.ps1'))))
function Show-PetTab($id,$tab){$script:opened=$id+'/'+$tab}
function Request-PetSave {$script:saved=$true}
function Send-PetMotion {}
$w=[Windows.Window]::new()
$idle=[Windows.Window]::new()
$core=[pscustomobject]@{last=$null}
$core|Add-Member ScriptMethod PostWebMessageAsJson {param($json)$this.last=$json|ConvertFrom-Json}
foreach($win in @($w,$idle)){
    $win.Opacity=0;$win.ShowActivated=$false;$win.ShowInTaskbar=$false
    $win.WindowStyle='None';$win.ResizeMode='NoResize';$win.Topmost=$true
    $win.Left=0;$win.Top=0;$win.Height=420;$win.Width=294
    $win.Show()
}
$idle.Hide()
$p=@{id='demo';win=$idle;view=[Windows.Controls.Grid]::new();opt=@{portrait=$false;top=$true;size=200;x=0;y=0;opacity=100;captionShade=40;listen=$true}}
$script:pets=@{demo=$p}
$call=$script:petCallWindow=@{pet=$p;mode='active';win=$w;view=@{CoreWebView2=$core};dockSpace=44}
function Choose-Item($name){
    $item=$menu.Items|Where-Object {$_.Tag.action -eq $name}
    if(!$item){throw "no item $name"}
    if($item.IsCheckable){$item.IsChecked=!$item.IsChecked}
    $item.RaiseEvent([Windows.RoutedEventArgs]::new([Windows.Controls.MenuItem]::ClickEvent))
}
try{
    Set-PetBounds $p
    Set-PetCallBounds $call
    Set-PetDockHeight $call 44
    if([Math]::Abs($core.last.height-200) -gt 1 -or [Math]::Abs($w.Height-244) -gt 1){throw 'small pet forced into pickup dimensions'}
    $idleMenu=New-PetMenu $p
    $mute=$p.muteItem
    $menu=New-PetMenu $p $call
    $fade=$menu.Items|Where-Object {$_.Header -eq '形象不透明度'}
    if($fade.Items.Count -ne 9 -or !($idleMenu.Items|Where-Object {$_.Header -eq '形象不透明度'})){throw 'opacity menu unavailable'}
    $fade.Items[4].RaiseEvent([Windows.RoutedEventArgs]::new([Windows.Controls.MenuItem]::ClickEvent))
    if($core.last.action -ne 'stage-opacity' -or $core.last.opacity -ne 60 -or $p.view.Opacity -ne .6){throw 'opacity not synchronized'}
    Step-PetOpacity $p -.5
    if($p.opt.opacity -ne 60){throw 'small wheel delta rounded up'}
    Step-PetOpacity $p -.5
    if($p.opt.opacity -ne 50 -or $core.last.opacity -ne 50){throw 'fractional scroll not accumulated'}
    Step-PetOpacity $p -8
    if($p.opt.opacity -ne 20 -or $p.opt.size -ne 200 -or $p.opt.captionShade -ne 40){throw 'lower bound or unrelated setting'}
    if($p.muteItem -ne $mute -or ($menu.Items|Where-Object {$_.Tag.action -in 'dial','hide'})){throw 'idle action leaked'}
    Choose-Item settings
    if($script:opened -ne 'demo/Settings'){throw 'wrong settings'}
    Choose-Item call
    if($script:opened -ne 'demo/Live'){throw 'wrong call center'}
    Choose-Item portrait
    if(!$p.opt.portrait -or !$core.last.portrait){throw 'portrait not synchronized'}
    Choose-Item top
    if($w.Topmost -or $idle.Topmost -or $p.opt.top){throw 'topmost not synchronized'}
    $lines=$menu.Items|Where-Object {$_.Header -eq '字幕行数'}
    $lines.Items[5].RaiseEvent([Windows.RoutedEventArgs]::new([Windows.Controls.MenuItem]::ClickEvent))
    if($p.opt.captionLines -ne 6 -or $call.caption){throw 'setting lines should not require an open caption'}
    Resize-Pet $p 1.095
    Set-PetDockHeight $call 155
    if([Math]::Abs($p.opt.size-219) -gt 1 -or [Math]::Abs($core.last.height-$idle.Height) -gt 1 -or !$script:saved){throw 'lost zoom'}
    if(!($menu.Items|Where-Object {$_.Header -eq '恢复默认'})){throw 'missing reset'}
    $call.opacitySteps=-3
    Choose-Item reset
    if([Math]::Abs($p.opt.size-336) -gt 1 -or [Math]::Abs($core.last.height-$idle.Height) -gt 1){throw 'reset failed'}
    if($p.opt.opacity -ne 100 -or $p.view.Opacity -ne 1 -or $call.stageOpacity -ne 100 -or $call.opacitySteps){throw 'opacity not reset'}
    if(!$p.opt.portrait -or !$p.opt.listen -or $p.opt.top -or $p.opt.captionLines -ne 6 -or $p.opt.captionShade -ne 40){throw 'reset changed unrelated preferences'}
    $script:petCallWindow=$null
    $fade.Items[6].RaiseEvent([Windows.RoutedEventArgs]::new([Windows.Controls.MenuItem]::ClickEvent))
    if($p.opt.opacity -ne 100){throw 'stale call opacity menu'}
    Choose-Item top
    if($w.Topmost){throw 'stale menu'}
}finally{$w.Close();$idle.Close()}
Write-Output 'passed'
`;
  const result=spawnSync('powershell.exe',['-NoProfile','-NonInteractive','-STA','-EncodedCommand',Buffer.from(script,'utf16le').toString('base64')],
    {cwd:projectRoot,encoding:'utf8',windowsHide:true,timeout:15000});
  assert.equal(result.status,0,result.stderr);
  assert.match(result.stdout,/passed/);
});

test('desktop auto-hide can be toggled from either menu without reviving dismissed text',{
  skip:process.platform!=='win32'
},()=>{
  const script=String.raw`
$ErrorActionPreference='Stop'
Add-Type -AssemblyName PresentationFramework,System.Windows.Forms
$root=(Resolve-Path 'desktop').Path
$dir=$root
. ([scriptblock]::Create([IO.File]::ReadAllText((Join-Path $root 'desktop-pet.ps1'))))
function Set-PetWindowPassThrough {}
function Request-PetSave {$script:saves++}
function Toggle-Hide($item){
    $item.IsChecked=!$item.IsChecked
    $item.RaiseEvent([Windows.RoutedEventArgs]::new([Windows.Controls.MenuItem]::ClickEvent))
}
$script:saves=0
$s=$script:petCallWindow=@{win=[Windows.Window]::new();pet=@{opt=@{}};mode='active';captions=$true}
try{
    [void][Windows.Interop.WindowInteropHelper]::new($s.win).EnsureHandle()
    $menu=New-PetMenu $s.pet $s
    $item=$menu.Items|Where-Object {$_.Header -eq '字幕自动隐藏'}
    if(!$item.IsChecked -or !$item.IsCheckable){throw 'missing default in call menu'}
    Toggle-Hide $item
    if($s.caption -or $s.pet.opt.captionAutoHide -ne $false){throw 'no text yet'}
    New-PetCaptions $s
    $c=$s.caption
    $c.win.Opacity=0;$c.win.IsHitTestVisible=$false
    $popup=$c.win.ContextMenu.Items|Where-Object {$_.Header -eq '字幕自动隐藏'}
    Set-PetCaptionText $s '还在吗？'
    if(!$popup.IsCheckable -or $popup.IsChecked -or $c.clock.IsEnabled){throw 'second menu did not inherit choice'}
    Toggle-Hide $popup
    if(!$item.IsChecked -or !$c.clock.IsEnabled -or $c.clock.Interval.TotalMilliseconds -ne 5400){throw 'timer not rearmed'}
    $c.fading=$true
    Toggle-Hide $item
    if($popup.IsChecked -or $c.clock.IsEnabled -or $c.fading -or !$c.win.IsVisible){throw 'fade not cancelled'}
    Set-PetCaptionText $s '在呢。'
    if($c.clock.IsEnabled -or $c.words.Text -ne '在呢。'){throw 'pinned text stopped updating'}
    Set-PetCaptionText $s ''
    Toggle-Hide $item
    if($c.clock.IsEnabled -or $c.win.IsVisible -or $c.latest -or $c.words.Text){throw 'dismissed text restored'}
    Set-PetCaptionText $s ('久等了。'*20)
    if(!$c.clock.IsEnabled -or $c.clock.Interval.TotalSeconds -ne 12){throw 'long caption timer'}
    Toggle-Hide $popup
    if($script:saves -ne 5 -or !$s.captions){throw 'toggle changed visibility or failed to save'}
}finally{Close-PetCaptions $s;$s.win.Close()}
if($c.latest -or $c.words.Text -or $c.clock.IsEnabled -or $c.clock.Tag){throw 'caption not cleared'}
Write-Output 'passed'
`;
  const result=spawnSync('powershell.exe',['-NoProfile','-NonInteractive','-STA','-EncodedCommand',Buffer.from(script,'utf16le').toString('base64')],
    {cwd:projectRoot,encoding:'utf8',windowsHide:true,timeout:15000});
  assert.equal(result.status,0,result.stderr);
  assert.match(result.stdout,/passed/);
});

test('desktop captions stay flush with screen edges in auto and fixed width modes',{
  skip:process.platform!=='win32'
},()=>{
  const script=String.raw`
$ErrorActionPreference='Stop'
Add-Type -AssemblyName PresentationFramework,System.Windows.Forms
. ([scriptblock]::Create([IO.File]::ReadAllText((Resolve-Path 'desktop/pet-captions.ps1'))))
$script:saveCount=0
function Request-PetSave {$script:saveCount++}
function Set-PetWindowPassThrough($win,$locked) {}
$s=@{pet=@{opt=@{captionWidth=0}};win=[Windows.Window]::new()}
$s.win.WindowStartupLocation='Manual';$s.win.Left=100;$s.win.Top=100
$handle=[Windows.Interop.WindowInteropHelper]::new($s.win).EnsureHandle()
$area=[Windows.Forms.Screen]::FromHandle($handle).WorkingArea
$matrix=[Windows.Interop.HwndSource]::FromHwnd($handle).CompositionTarget.TransformFromDevice
$origin=$matrix.Transform([Windows.Point]::new($area.Left,$area.Top))
$end=$matrix.Transform([Windows.Point]::new($area.Right,$area.Bottom))
function Get-CardRect {
    $c.win.UpdateLayout()
    $p=$c.card.TranslatePoint([Windows.Point]::new(0,0),$c.win)
    return [Windows.Rect]::new($c.win.Left+$p.X,$c.win.Top+$p.Y,$c.card.ActualWidth,$c.card.ActualHeight)
}
function Assert-CardEdge($horizontal,$vertical) {
    $r=Get-CardRect
    $x=if($horizontal -eq 'left'){$r.Left-$origin.X}else{$end.X-$r.Right}
    $y=if($vertical -eq 'top'){$r.Top-$origin.Y}else{$end.Y-$r.Bottom}
    if($r.Width -le 0 -or $r.Height -le 0 -or [Math]::Abs($x) -gt 2 -or [Math]::Abs($y) -gt 2){
        throw "caption card missed $horizontal/$vertical by $x/$y"
    }
}
function Assert-FixedCaption([int]$lines) {
    Assert-CardEdge right bottom
    $r=Get-CardRect
    $width=[Math]::Min(480.0,$end.X-$origin.X)
    if([Math]::Abs($r.Width-$width) -gt 2){throw "fixed width changed to $($r.Width)"}
    if([Math]::Abs($c.scroll.ActualHeight-$lines*$c.words.LineHeight) -gt 2){
        throw "expected $lines visible lines, got $($c.scroll.ActualHeight) DIP"
    }
}
function Select-CaptionLines([int]$lines) {
    $before=$script:saveCount
    $item=$lineMenu.Items[$lines-1]
    $item.RaiseEvent([Windows.RoutedEventArgs]::new([Windows.Controls.MenuItem]::ClickEvent))
    if(!$item.IsChecked -or @($lineMenu.Items | Where-Object IsChecked).Count -ne 1){throw 'line selection not exclusive'}
    if($s.pet.opt.captionLines -ne $lines -or $script:saveCount -le $before){throw 'line preference not saved'}
}
function Resize-Card([string]$side,[double]$delta) {
    $grip=$c.card.Child.Children | Where-Object {$_ -is [Windows.Controls.Primitives.Thumb] -and $_.HorizontalAlignment -eq $side}
    if(!$grip -or $grip.ActualWidth -lt 1){throw "missing $side grip"}
    $grip.RaiseEvent([Windows.Controls.Primitives.DragStartedEventArgs]::new(6,12))
    $grip.RaiseEvent([Windows.Controls.Primitives.DragDeltaEventArgs]::new($delta,0))
    $grip.RaiseEvent([Windows.Controls.Primitives.DragCompletedEventArgs]::new($delta,0,$false))
    $c.win.UpdateLayout()
}
try{
    New-PetCaptions $s
    $c=$s.caption
    $c.win.Opacity=0;$c.win.IsHitTestVisible=$false
    $lineMenu=$c.win.ContextMenu.Items | Where-Object {$_.Header -eq '最多显示'}
    if($lineMenu.Items.Count -ne 8 -or !$lineMenu.Items[1].IsChecked){throw 'missing menu or wrong line default'}
    foreach($invalid in @($null,'4',0,9,3.5,$true)){
        $fallback=@{}
        Import-PetCaptionOptions $fallback @{captionLines=$invalid}
        if($fallback.captionLines -ne 2){throw 'invalid line preference'}
    }
    Set-PetCaptionText $s '好呀'
    $c.win.Left=$origin.X;$c.win.Top=$origin.Y
    Set-PetCaptionBounds $c $true
    Assert-CardEdge left top
    $c.win.Left=$end.X-$c.win.Width;$c.win.Top=$end.Y-$c.win.Height
    Set-PetCaptionBounds $c $true
    Assert-CardEdge right bottom
    $short=Get-CardRect
    Set-PetCaptionText $s ('下一关我们一起试试。'*8)
    Assert-CardEdge right bottom
    if((Get-CardRect).Width -le $short.Width){throw 'longer text should expand the caption'}
    Set-PetCaptionText $s '嗯'
    Assert-CardEdge right bottom
    Update-PetCaptionStyle $c 1 $false
    Assert-CardEdge right bottom
    Set-PetCaptionText $s ''
    $opt=@{}
    Import-PetCaptionOptions $opt $s.pet.opt
    $s.pet.opt=$opt
    Set-PetCaptionText $s '我回来啦'
    Assert-CardEdge right bottom
    Resize-Card Left ($c.win.Width-480)
    if($s.pet.opt.captionWidth -ne 480){throw 'left grip did not save width'}
    Set-PetCaptionText $s '好'
    Assert-FixedCaption 1
    Set-PetCaptionText $s ('下一关你来选角色，我跟在你后面。'*6)
    Assert-FixedCaption 2
    Select-CaptionLines 1
    Assert-FixedCaption 1
    if($c.scroll.ScrollableHeight -le 0 -or ($c.scroll.ScrollableHeight-$c.scroll.VerticalOffset) -gt 2){throw 'wrapped text not following last line'}
    $rows=@('一','二','三','四','五','六','七','八')
    Set-PetCaptionText $s ($rows -join [Environment]::NewLine)
    if($c.words.Text -ne '八'){throw 'expected last entry only'}
    Select-CaptionLines 8
    $fit=[Math]::Min(8.0,[Math]::Floor(($end.Y-$origin.Y-16)/$c.words.LineHeight))
    Assert-FixedCaption $fit
    if(($c.words.Text -split '\r?\n').Count -ne $fit -or $c.win.Top -lt $origin.Y-2){throw 'line count not fitted to work area'}
    Select-CaptionLines 3
    Assert-FixedCaption 3
    if($c.words.Text -ne ($rows[-3..-1] -join [Environment]::NewLine)){throw 'in-place change lost recent entries'}
    Update-PetCaptionStyle $c 1 $false
    Assert-FixedCaption 3
    Set-PetCaptionText $s '走吧'
    Assert-FixedCaption 1
    Set-PetCaptionText $s ''
    if($c.latest -or $c.words.Text){throw 'text retained while hidden'}
    $restored=@{}
    Import-PetCaptionOptions $restored ($s.pet.opt|ConvertTo-Json|ConvertFrom-Json)
    if($restored.captionWidth -ne 480 -or $restored.captionLines -ne 3){throw 'lost line or width preference'}
    $s.pet.opt=$restored
    Set-PetCaptionText $s '继续'
    Assert-FixedCaption 1
    Reset-PetCaptionPosition $s
    $r=Get-CardRect
    if([Math]::Abs(($r.Left+$r.Right-$origin.X-$end.X)/2) -gt 2){throw 'caption reset not centered'}
    Resize-Card Right -120
    if($s.pet.opt.captionWidth -ne 360 -or [Math]::Abs((Get-CardRect).Left-$r.Left) -gt 2){throw 'right grip moved left edge'}
    $c.win.ContextMenu.RaiseEvent([Windows.RoutedEventArgs]::new([Windows.Controls.ContextMenu]::OpenedEvent))
    if(!$c.autoWidth.IsEnabled){throw 'automatic width unavailable'}
    $c.autoWidth.RaiseEvent([Windows.RoutedEventArgs]::new([Windows.Controls.MenuItem]::ClickEvent))
    if($s.pet.opt.captionWidth -or (Get-CardRect).Width -ge 360){throw 'menu did not restore automatic width'}
    $shortWidth=(Get-CardRect).Width
    Set-PetCaptionText $s (('较早的对白'*10)+[char]10+'好'+[char]10+'行'+[char]10+'继续')
    if((Get-CardRect).Width -gt $shortWidth+2){throw 'older text inflated auto width'}
}finally{
    Close-PetCaptions $s
    $s.win.Close()
}
if($c.latest -or $c.words.Text){throw 'text retained after closing'}
Write-Output 'passed'
`;
  const result=spawnSync('powershell.exe',['-NoProfile','-NonInteractive','-STA','-EncodedCommand',Buffer.from(script,'utf16le').toString('base64')],
    {cwd:projectRoot,encoding:'utf8',windowsHide:true,timeout:15000});
  assert.equal(result.status,0,result.stderr);
  assert.match(result.stdout,/passed/);
});

test('panel keeps pets independent, never opens the mic by default and routes a wake to its own worker',{
  skip:process.platform!=='win32'
},()=>{
  const script=String.raw`
$ErrorActionPreference='Stop'
Add-Type -AssemblyName PresentationFramework,System.Windows.Forms
$root=(Resolve-Path 'desktop').Path
$dir=$root
$markup=[IO.File]::ReadAllText((Join-Path $root 'panel.xaml'))
$window=[Windows.Markup.XamlReader]::Parse($markup)
foreach($node in ([xml]$markup).SelectNodes('//*[@Name]')){
    $name=$node.GetAttribute('Name')
    Set-Variable -Name ('ui'+$name) -Value $window.FindName($name)
}
$menu=New-Object Windows.Forms.ContextMenu
$petMenu=$menu.MenuItems.Add('test')
. ([scriptblock]::Create([IO.File]::ReadAllText((Join-Path $root 'companions.ps1'))))
. ([scriptblock]::Create([IO.File]::ReadAllText((Join-Path $root 'desktop-pet.ps1'))))
. ([scriptblock]::Create([IO.File]::ReadAllText((Join-Path $root 'pet-wake.ps1'))))
function Write-State($phase){}
function Stop-PreviewHelper($p){if($p.helper){throw 'unexpected process'}}
function Read-Login($path){if($saved){return ($saved|ConvertFrom-Json)}}
function Save-Login($data,$path){$script:saved=$data|ConvertTo-Json -Depth 5 -Compress}
function Show-Feedback($message){throw $message}
function Send-PetMotion($pet,$action){if($action -ne 'wake'){throw 'wrong response'}}
$second='d'*32
$script:book=@((New-CompanionRecord 'astra' 'Astra'),(New-CompanionRecord $second '大肥鱼'))
Initialize-DesktopPets
if(!$petMenu.IsParent -or $uiPetEnabled.IsChecked -or $uiPetListen.IsChecked){throw 'initial switches'}
Update-PetListener ([datetime]::UtcNow)
if($script:petListener -or ('DragonBot.PetMicrophone' -as [type])){throw 'microphone on by default'}
foreach($id in @('astra',$second)){
    Set-PetVisible $id $true
    $script:pets[$id]=@{id=$id;opt=$script:petPrefs[$id];phase='ready'}
    $script:slots[$id]=@{id=$id;worker=@{StandardInput=[IO.StringWriter]::new();HasExited=$false};report=@{callAvailable=$true}}
}
if($script:petPrefs['astra'].listen -or $script:petPrefs[$second].listen){throw 'display must not imply consent'}
if($script:petPrefs['astra'].opacity -ne 100 -or $script:petPrefs[$second].opacity -ne 100){throw 'unexpected opacity default'}
Step-PetOpacity $script:pets[$second] -3
$script:petPrefs[$second].size=405
$script:petPrefs[$second].listen=$true
if(Test-PetWord 'astra' '你好，大肥鱼！'){throw 'duplicate phrases'}
if((Get-PetWordKey '你好银龙二号') -cne '你好银龙2号'){throw 'numbers'}
$script:slots['astra'].live=@{phase='active'}
Start-PetCall $second
if($script:petDial){throw 'busy'}
$script:slots['astra'].live=$null
Start-PetCall $second
if($script:petDial.id -cne $second -or $script:slots['astra'].worker.StandardInput.ToString()){throw 'crossed companions'}
if(($script:slots[$second].worker.StandardInput.ToString()|ConvertFrom-Json).action -ne 'desktop-wake'){throw 'wrong action'}
$script:petDial=$null
$script:petPrefs[$second].listen=$false
$slot=$script:slots[$second]
$slot.worker.StandardInput=[IO.StringWriter]::new()
function Start-PetCallWindow($pet,$worker,$url,$wake){
    if($wake -or $pet.id -cne $second -or $worker -ne $slot.worker){throw 'misrouted'}
    $script:opened=$true
}
function Start-AstraBrowser {throw 'must not launch browser'}
function Receive-State($item){if($item.localUrl){throw 'leaked ticket'}}
Start-PetCall $second $false
if(($slot.worker.StandardInput.ToString()|ConvertFrom-Json).action -cne 'desktop-pet'){throw 'must not auto-answer'}
$ticket='http://127.0.0.1:5200/#'+('a'*48)
$ready=@{type='liveStatus';phase='ready';pet=$true;desktop=$true;video=$false;localUrl=$ticket}
Receive-CompanionEvent $script:slots.astra ($ready.Clone())
if($script:opened -or !$script:petDial){throw 'wrong worker'}
Receive-CompanionEvent $slot $ready
if(!$script:opened -or $script:petDial -or $slot.live.localUrl -or $script:slots.astra.live.localUrl){throw 'manual pickup'}
$script:opened=$false
Receive-CompanionEvent $slot $ready
if($script:opened){throw 'replay'}
Import-PetCaptionOptions $script:petPrefs[$second] @{captionSize=30;captionShade=50;captionScreen='mock';captionX=.1;captionY=.7;captionAutoHide=$false}
Set-PetVisible $second $false
if($script:petPrefs[$second].listen -or $script:pets.Count -ne 1 -or !$script:petPrefs['astra'].show){throw 'hide'}
$script:petPrefs=@{}
Read-PetOptions
if(!$script:petPrefs['astra'].show -or $script:petPrefs[$second].show -or $script:petPrefs[$second].size -ne 405){throw 'restore'}
if($script:petPrefs.astra.opacity -ne 100 -or $script:petPrefs[$second].opacity -ne 70){throw 'opacity restore or isolation failed'}
if(!$script:petPrefs.astra.captionAutoHide -or $script:petPrefs[$second].captionAutoHide -ne $false){throw 'auto-hide restore or isolation failed'}
if($script:petPrefs.astra.captionSize -or $script:petPrefs[$second].captionSize -ne 30 -or $script:petPrefs[$second].captionY -ne .7){throw 'caption separation'}
if($saved -match 'worker|key|secret|token|memory|localUrl|personality'){throw 'unrelated settings'}
$script:saved=@{version=1;pets=@(@{id='astra';size=444},@{id=$second;opacity=0})}|ConvertTo-Json -Depth 5
$script:petPrefs=@{}
Read-PetOptions
if($script:petPrefs.astra.size -ne 444 -or $script:petPrefs.astra.opacity -ne 100 -or $script:petPrefs[$second].opacity -ne 100){throw 'unexpected migration'}
if(!$script:petPrefs.astra.captionAutoHide){throw 'legacy captions should still fade by default'}
Stop-DesktopPets
$menu.Dispose()
$window.Close()
Write-Output 'passed'
`;
  const result=spawnSync('powershell.exe',['-NoProfile','-NonInteractive','-STA','-EncodedCommand',Buffer.from(script,'utf16le').toString('base64')],
    {cwd:projectRoot,encoding:'utf8',windowsHide:true,timeout:25000});
  assert.equal(result.status,0,result.stderr);
  assert.match(result.stdout,/passed/);
});
