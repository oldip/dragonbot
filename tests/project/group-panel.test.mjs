import test from 'node:test';
import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';
import {mkdtempSync,rmSync,writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {projectRoot} from '../../src/paths.mjs';

test('QQ group pairing only relays the selected rooms between the two live workers', {
  skip:process.platform!=='win32'
},t=>{
  const root=mkdtempSync(join(tmpdir(),'qq-pairs-'));
  t.after(()=>rmSync(root,{recursive:true,force:true,maxRetries:4}));
  const script=String.raw`
$ErrorActionPreference='Stop'
Add-Type -AssemblyName PresentationFramework,System.Security
$dir=$env:LOCALAPPDATA
if((Split-Path $dir -Leaf) -notlike 'qq-pairs-*'){throw 'isolated test directory required'}
$file=Join-Path $dir 'group-pairs.dpapi'
$utf8=[Text.UTF8Encoding]::new($false)
$tokens=$null;$errors=$null
$tree=[System.Management.Automation.Language.Parser]::ParseFile((Resolve-Path 'desktop/panel.ps1').Path,[ref]$tokens,[ref]$errors)
foreach($fn in $tree.FindAll({param($n) $n -is [System.Management.Automation.Language.FunctionDefinitionAst] -and $n.Name -in 'Read-Login','Save-Login'},$false)){
    . ([scriptblock]::Create($fn.Extent.Text))
}
$markup=[IO.File]::ReadAllText((Resolve-Path 'desktop/panel.xaml').Path)
$window=[Windows.Markup.XamlReader]::Parse($markup)
foreach($node in ([xml]$markup).SelectNodes('//*[@Name]')){
    $name=$node.GetAttribute('Name')
    Set-Variable -Name ('ui'+$name) -Value $window.FindName($name)
}
if(!$uiGroupPair -or $uiGroupProactive.IsChecked -or $uiGroupStop.IsEnabled){throw 'initial group controls'}
$companions=[scriptblock]::Create([IO.File]::ReadAllText((Resolve-Path 'desktop/companions.ps1').Path))
. $companions
function Write-State {throw 'group data reached state file'}
function Receive-State {throw 'group data reached private panel'}
function New-TestSlot($id){
    return @{id=$id;appId="app-$id";owner="owner-$id";worker=@{StandardInput=[IO.StringWriter]::new()};report=@{qqState='online'}}
}
function Read-TestPipe($slot){
    $pipe=$slot.worker.StandardInput
    $text=$pipe.ToString()
    [void]$pipe.GetStringBuilder().Clear()
    if($text){return ($text|ConvertFrom-Json)}
}
function Read-TestLines($slot){
    $pipe=$slot.worker.StandardInput
    $text=$pipe.ToString()
    [void]$pipe.GetStringBuilder().Clear()
    foreach($line in $text.Split([char]10)){if($line.Trim()){$line|ConvertFrom-Json}}
}
function Send-TestStatus($slot,$state,$room,[bool]$proactive=$false){
    Receive-CompanionEvent $slot @{type='groupStatus';state=$state;room=$room;target="target-$($slot.id)-$room";proactive=$proactive}
}
$a=New-TestSlot 'astra'
$b=New-TestSlot 'fish'
$other=New-TestSlot 'other'
$script:slots=@{astra=$a;fish=$b;other=$other}
$script:book=@((New-CompanionRecord 'astra' '银龙'),(New-CompanionRecord 'fish' '小鱼'),(New-CompanionRecord 'other' '其他'))
$script:book[1].preset='whale'
$script:book[2].preset='whale'
Start-GroupPair $false
if($script:groupCode){throw 'ambiguous whale'}
$script:book[2].preset=''
$b.report.qqState='paused'
Start-GroupPair $false
if($script:groupCode -or $uiGroupPair.IsEnabled){throw 'offline whale'}
$b.report.qqState='online'
Update-GroupControls
if(!$uiGroupPair.IsEnabled -or $uiGroupState.Text -notmatch '在线'){throw 'pair disabled or unclear'}
$uiGroupPair.RaiseEvent([Windows.RoutedEventArgs]::new([Windows.Controls.Button]::ClickEvent))
$setup=Read-TestPipe $a
$peer=Read-TestPipe $b
$room=$setup.room
if($setup.type -ne 'groupSetup' -or $room -cnotmatch '^[a-f0-9]{32}$' -or $room -cne $peer.room -or
    $script:groupCode -cnotmatch '^[a-f0-9]{8}$' -or $peer.code -cne $script:groupCode -or $setup.code -cne $peer.code -or
    $setup.proactive -or $uiGroupPair.IsEnabled -or !$uiGroupStop.IsEnabled){throw 'setup'}
$instructions=$uiGroupHint.Text
$hints=@{scopeAll='允许接收全部消息';scopeMention='只收 @，请改为全部';scopeContext='接收 @ 和上下文，请改为全部'
    scopeUnknown='收到 @，无法查询权限';mismatch='口令不符';invalid='消息异常或延迟';different='两边口令时间不符'}
foreach($hint in $hints.Keys){
    Send-TestStatus $a $hint $room
    if(!$uiGroupState.Text.Contains($hints[$hint]) -or $script:groupCode -ne $setup.code -or [IO.File]::Exists($file)){throw "group hint $hint"}
}
Start-GroupPair $true
if((Read-TestPipe $a) -or (Read-TestPipe $b)){throw 'two pending setups'}
$relay=@{type='groupRelay';room=$room;action='pair'}
Receive-CompanionEvent $a $relay
if((Read-TestPipe $b).action -ne 'pair'){throw 'pair relay'}
Send-TestStatus $a 'heard' $room
Send-TestStatus $b 'mention' $room
if($uiGroupState.Text -notmatch '银龙.*收到口令.*大肥鱼.*只收到 @'){throw 'unclear pairing status'}
Send-TestStatus $a 'ready' $room
Send-TestStatus $a 'ready' $room
Receive-CompanionEvent $a @{type='groupStatus';state='name';room=$room;groupName='夜讀會'}
if(!$script:groupCode -or [IO.File]::Exists($file)){throw 'single worker cannot confirm'}
Send-TestStatus $b 'ready' $room
if($script:groupCode -or $uiGroupHint.Text.Contains($setup.code) -or !$uiGroupPair.IsEnabled){throw 'code retained'}
if((Read-Login $file).rooms.Count -ne 1 -or $utf8.GetString([IO.File]::ReadAllBytes($file)) -match 'owner-astra|app-fish|target-'){throw 'sealed group required'}
if($uiGroupOpenings.Children.Count -ne 1){throw 'missing active group switch after pairing'}
if($uiGroupNewMode.SelectedValue -cne 'both' -or $uiGroupOpenings.Children[0].FindName('RoomMode').SelectedValue -cne 'both'){throw 'missing participant selectors'}
$switch=$uiGroupOpenings.Children[0].Children[0]
if($switch.IsChecked -or $switch.Tag -cne $room){throw 'incorrect active group'}
if($switch.Parent.FindName('GroupTitle').Text -cne '夜讀會'){throw 'group name lost during pairing'}
$uiGroupProactive.IsChecked=$true
Update-GroupControls
if($switch.IsChecked -or (Read-Login $file).rooms[0].proactive){throw 'new group option changed an existing pair'}
$switch.IsChecked=$true
$switch.RaiseEvent([Windows.RoutedEventArgs]::new([Windows.Controls.CheckBox]::ClickEvent))
foreach($slot in $a,$b){
    $change=Read-TestPipe $slot
    if($change.type -ne 'groupProactive' -or !$change.proactive -or $change.room -cne $room){throw 'worker not updated'}
}
if(!(Read-Login $file).rooms[0].proactive -or !$script:groupRooms[$room].proactive){throw 'existing pair not enabled'}
if(!$instructions.Contains($setup.code) -or $instructions -match '同聊' -or $instructions -notmatch '分别 @ 两位加口令查权限，@ 不会配对'){throw 'pairing instructions'}
$script:activeId='other'
$relay=@{type='groupRelay';room=$room;action='post';turn='turn1';step=2;text='魚🐟'}
Receive-CompanionEvent $other $relay
Receive-CompanionEvent (New-TestSlot 'fish') $relay
Receive-CompanionEvent $a @{type='groupRelay';action='post';room=('e'*32)}
if((Read-TestPipe $a) -or (Read-TestPipe $b)){throw 'unexpected source or room'}
Receive-CompanionEvent $b $relay
$copy=Read-TestPipe $a
if($copy.text -cne $relay.text -or $copy.turn -ne 'turn1' -or $copy.step -ne 2 -or $a.last -or $b.last){throw 'relay'}
Start-GroupPair $true
$second=Read-TestPipe $a
if(!$second.proactive -or $second.room -ceq $room -or (Read-TestPipe $b).room -cne $second.room){throw 'second room'}
Send-TestStatus $a 'expired' $second.room
if($uiGroupState.Text -notmatch '已过期' -or $uiGroupState.Text -match '等待口令'){throw 'stale pairing status'}
Receive-CompanionEvent $a $relay
if((Read-TestPipe $b).room -cne $room -or $script:groupCode -or $script:groupRooms.Count -ne 1){throw 'expiration isolation'}
$uiGroupProactive.IsChecked=$true
$uiGroupPair.RaiseEvent([Windows.RoutedEventArgs]::new([Windows.Controls.Button]::ClickEvent))
$nextSetup=Read-TestPipe $b
if(!$nextSetup.proactive){throw 'new group toggle not applied'}
$next=$nextSetup.room
$null=Read-TestPipe $a
Send-TestStatus $b 'ready' $next $true
Send-TestStatus $a 'ready' $next $true
if($uiGroupCount.Text -notmatch '2 个群'){throw 'two live rooms'}
if($uiGroupOpenings.Children.Count -ne 2 -or $uiGroupProactive.IsChecked){throw 'paired and new switches not separate'}
$switch=$uiGroupOpenings.Children | ForEach-Object {$_.Children[0]} | Where-Object {$_.Tag -ceq $room}
if(!$switch.IsChecked){throw 'first group switch lost'}
$switch.IsChecked=$false
$switch.RaiseEvent([Windows.RoutedEventArgs]::new([Windows.Controls.CheckBox]::ClickEvent))
foreach($slot in $a,$b){
    $change=Read-TestPipe $slot
    if($change.room -cne $room -or $change.proactive -ne $false){throw 'wrong room disabled'}
}
$enabled=@((Read-Login $file).rooms | Where-Object proactive)
if($enabled.Count -ne 1 -or $enabled[0].room -cne $next){throw 'second group changed'}
$row=$uiGroupOpenings.Children | Where-Object {$_.Children[0].Tag -ceq $next}
function Invoke-RemarkButton($row,$button){
    $row.FindName($button).RaiseEvent([Windows.RoutedEventArgs]::new([Windows.Controls.Button]::ClickEvent))
}
if($row.FindName('GroupTitle').Text -cne '已配对群'){throw 'missing fallback'}
Invoke-RemarkButton $row 'EditRemark'
$row.FindName('GroupRemark').Text='  香港朋友  '
Receive-CompanionEvent $b @{type='groupStatus';state='name';room=$next;groupName='夜讀會'}
if($row.FindName('GroupTitle').Text -cne '夜讀會' -or $row.FindName('GroupRemark').Text -cne '  香港朋友  ' -or
    $row.FindName('GroupCode').Text -eq $switch.Parent.FindName('GroupCode').Text){throw 'incoming name lost draft or duplicate names ambiguous'}
Invoke-RemarkButton $row 'SaveRemark'
Receive-CompanionEvent $a @{type='groupStatus';state='name';room=$next;groupName='新群名'}
Invoke-RemarkButton $row 'EditRemark'
$row.FindName('GroupRemark').Text='不保存'
Invoke-RemarkButton $row 'CancelRemark'
if($row.FindName('GroupTitle').Text -cne '香港朋友' -or $row.FindName('GroupTitle').ToolTip -cne '新群名' -or
   $switch.Parent.FindName('GroupTitle').Text -cne '夜讀會' -or (Read-TestPipe $a) -or (Read-TestPipe $b)){throw 'remark scope or precedence'}
$minutes=$row.FindName('QuietMinutes')
$limit=$row.FindName('DailyLimit')
$repeat=$row.FindName('RepeatOpening')
$apply=$row.FindName('ApplyOpening')
if($minutes.Text -ne '45' -or $limit.Text -ne '1' -or !$apply){throw 'missing per-room schedule editor'}
if(!$repeat -or $repeat.IsChecked){throw 'new groups must wait for a human by default'}
function Save-TestOpening {$apply.RaiseEvent([Windows.RoutedEventArgs]::new([Windows.Controls.Button]::ClickEvent))}
foreach($bad in '0','-2','1441','1.5',''){
    $minutes.Text=$bad
    Save-TestOpening
}
$minutes.Text='17'
foreach($bad in '0','x','661','1.5',''){
    $limit.Text=$bad
    Save-TestOpening
}
if((Read-TestPipe $a) -or (Read-TestPipe $b) -or $row.FindName('OpeningFeedback').Text -notmatch '整数'){throw 'invalid schedule accepted'}
$limit.Text='6'
$repeat.IsChecked=$true
if($row.FindName('OpeningFeedback').Text -notmatch '尚未保存'){throw 'stale feedback after editing a schedule'}
Update-GroupControls
Save-TestOpening
foreach($slot in $a,$b){
    $change=Read-TestPipe $slot
    if($change.type -ne 'groupProactive' -or $change.room -cne $next -or !$change.proactive -or
        $change.quietMinutes -ne 17 -or $change.dailyLimit -ne 6 -or !$change.repeat){throw 'live schedule not delivered to both workers'}
}
$untouched=(Read-Login $file).rooms | Where-Object room -ceq $room
if($untouched.quietMinutes -ne 45 -or $untouched.dailyLimit -ne 1 -or $untouched.proactive -or $untouched.repeat){throw 'affected a different group'}
$picker=$row.FindName('RoomMode')
$picker.SelectedValue='whale'
$paused=Read-TestPipe $a
$moved=@(Read-TestLines $b)
if($paused.type -ne 'groupStop' -or $paused.room -cne $next -or $moved.Count -ne 2 -or
   $moved[0].room -cne $next -or $moved[1].mode -cne 'whale' -or $moved[1].target -cne "target-fish-$next" -or
   $moved[1].quietMinutes -ne 17 -or !$moved[1].repeat){throw 'switch was not scoped to a single group'}
Receive-CompanionEvent $a @{type='groupStatus';state='left';room=$next}
Receive-CompanionEvent $a @{type='groupRelay';action='post';room=$next}
Receive-CompanionEvent $b @{type='groupStatus';state='schedule';room=$next;day='Wed Dec 30 2026';waiting=$true;attempts=2;whaleNext=$true}
$single=(Read-Login $file).rooms | Where-Object room -ceq $next
if($single.mode -cne 'whale' -or $single.peers.Count -ne 2 -or $single.attempts -ne 2 -or
    $single.remark -cne '香港朋友' -or (Read-TestPipe $b)){throw 'inactive worker or lost whale schedule'}
Start-GroupPair $false 'astra'
$duplicate=(Read-TestPipe $a).room
Receive-CompanionEvent $a @{type='groupStatus';state='ready';room=$duplicate;target="target-astra-$next";proactive=$false}
if($script:groupCode -or $script:groupSaved.Count -ne 2 -or (Read-TestPipe $a).room -cne $duplicate -or
    $script:groupSaved[$next].mode -ne 'whale' -or !$uiGroupHint.Text.Contains($next.Substring(0,6))){throw 'hidden peer was paired twice'}
$a.report.qqState='paused'
Update-GroupControls
if($script:groupRooms.Count -ne 1 -or !$script:groupRooms.ContainsKey($next) -or
    (Read-TestPipe $a).room -cne $room -or (Read-TestPipe $b).room -cne $room){throw 'other bot offline interrupted solo chat'}
$a.report.qqState='online'
Update-GroupControls
if((Read-TestPipe $a).room -cne $room -or (Read-TestPipe $b).room -cne $room){throw 'wrong room resumed'}
$switch=($uiGroupOpenings.Children | Where-Object {$_.Children[0].Tag -ceq $room}).Children[0]
$picker.SelectedValue='both'
$again=Read-TestPipe $a
$back=@(Read-TestLines $b)
if($again.mode -ne 'both' -or $again.attempts -ne 2 -or !$again.whaleNext -or $back[1].mode -ne 'both' -or
    $script:groupCode -or $script:groupSaved[$room].mode -ne 'both'){throw 'lost dual pairing after switching'}
function Confirm-GroupRemoval($room){$script:confirmed=$room;return $script:allowRemoval}
$minutes.Text='29'
$remove=$switch.Parent.FindName('RemovePair')
if(!$remove -or $remove.Content -cne '解除配对'){throw 'missing per-group action'}
$script:allowRemoval=$false
$remove.RaiseEvent([Windows.RoutedEventArgs]::new([Windows.Controls.Button]::ClickEvent))
if($script:confirmed -cne $room -or (Read-TestPipe $a) -or (Read-TestPipe $b) -or
    (Read-Login $file).rooms.Count -ne 2){throw 'unpair cancellation'}
$script:allowRemoval=$true
$remove.RaiseEvent([Windows.RoutedEventArgs]::new([Windows.Controls.Button]::ClickEvent))
foreach($slot in $a,$b){
    $stop=Read-TestPipe $slot
    if($stop.type -ne 'groupRelay' -or $stop.action -ne 'leave' -or $stop.room -cne $room){throw 'wrong group stopped'}
}
if($uiGroupOpenings.Children.Count -ne 1 -or $uiGroupOpenings.Children[0].Children[0].Tag -cne $next){throw 'wrong row removed'}
if($uiGroupOpenings.Children[0].FindName('QuietMinutes').Text -ne '29' -or
    (Read-Login $file).rooms[0].quietMinutes -ne 17){throw 'pending edit in other group lost or saved'}
Receive-CompanionEvent $b $relay
if((Read-TestPipe $a) -or $script:groupRooms.Count -ne 1){throw 'left room'}
Receive-CompanionEvent $a @{type='groupStatus';state='schedule';room=$next;day='Wed Dec 30 2026';waiting=$true;attempts=3;whaleNext=$true}
$saved=Read-Login $file
if($saved.rooms[0].remark -cne '香港朋友' -or $saved.rooms[0].groupName -cne '新群名'){throw 'missing saved names'}
if($saved.rooms.Count -ne 1 -or $saved.rooms[0].room -ne $next -or ($saved|ConvertTo-Json -Depth 8) -match '"(code|text|appSecret|history)"'){throw 'saved too much'}
# Reload the actual panel helper with fresh workers, never a real panel or a QQ connection.
$uiGroupStop.IsEnabled=$false
. $companions
if(!$uiGroupStop.IsEnabled){throw 'saved rooms cannot be forgotten until QQ starts'}
$a=New-TestSlot 'astra'
$b=New-TestSlot 'fish'
$script:slots=@{astra=$a;fish=$b;other=$other}
foreach($key in 'owner','appId'){
    $prior=$b[$key]
    $b[$key]='changed'
    Update-GroupControls
    if((Read-TestPipe $a) -or (Read-TestPipe $b)){throw 'binding mismatch'}
    $b[$key]=$prior
}
Update-GroupControls
Update-GroupControls
$left=Read-TestPipe $a
$right=Read-TestPipe $b
if($uiGroupOpenings.Children[0].FindName('GroupTitle').Text -cne '香港朋友' -or
   (@($left,$right)|ConvertTo-Json) -match '香港朋友|新群名'){throw 'remark lost or sent to worker'}
if($left.type -ne 'groupRestore' -or $left.room -ne $next -or $left.target -ne "target-astra-$next" -or
    $left.quietMinutes -ne 17 -or $right.dailyLimit -ne 6 -or $left.attempts -ne 3 -or $right.attempts -ne 3 -or
    !$left.repeat -or !$right.whaleNext -or !$uiGroupOpenings.Children[0].FindName('RepeatOpening').IsChecked -or
    $right.target -ne "target-fish-$next" -or !$right.proactive -or !$right.waiting -or $left.day -ne 'Wed Dec 30 2026' -or
    ($left|ConvertTo-Json) -match 'fish|owner-|app-'){throw 'restore scope or schedule'}
Send-TestStatus $a 'restored' $next
Send-TestStatus $b 'restored' $next
if(!$uiGroupOpenings.Children[0].Children[0].IsChecked){throw 'restored status not shown'}
if($uiGroupOpenings.Children[0].FindName('QuietMinutes').Text -ne '17' -or
   $uiGroupOpenings.Children[0].FindName('DailyLimit').Text -ne '6'){throw 'restored schedule not shown'}
Receive-CompanionEvent $b @{type='groupStatus';state='schedule';room=$next;day='';waiting=$false}
if(!(Read-Login $file).rooms[0].waiting){throw 'wrong scheduler'}
Send-TestStatus $b 'blocked' $next
if($uiGroupOpenings.Children[0].Children[0].IsChecked){throw 'blocked group still shows enabled'}
$b.report.qqState='paused'
Update-GroupControls
if($uiGroupOpenings.Children.Count -ne 1 -or
    $uiGroupOpenings.Children[0].Children[0].Visibility -ne 'Collapsed' -or
    $uiGroupOpenings.Children[0].FindName('RemovePair').Visibility -ne 'Visible'){throw 'offline removal controls'}
if((Read-TestPipe $a).type -ne 'groupStop' -or (Read-TestPipe $b).type -ne 'groupStop' -or !$uiGroupStop.IsEnabled){throw 'suspend'}
$offlineRow=$uiGroupOpenings.Children[0]
Invoke-RemarkButton $offlineRow 'EditRemark'
if($offlineRow.FindName('GroupRemark').Text -cne '香港朋友'){throw 'offline remark unavailable'}
$offlineRow.FindName('GroupRemark').Text=''
Invoke-RemarkButton $offlineRow 'SaveRemark'
if($offlineRow.FindName('GroupTitle').Text -cne '新群名' -or (Read-Login $file).rooms[0].remark){throw 'clear did not restore QQ name'}
$b.report.qqState='online'
Update-GroupControls
if((Read-TestPipe $a).proactive -or (Read-TestPipe $b).type -ne 'groupRestore'){throw 'blocked push resumed'}
$b.report.qqState='paused'
Update-GroupControls
$null=Read-TestPipe $a
$null=Read-TestPipe $b
function Confirm-GroupRemoval($room){$script:confirmed=$room;return $true}
$uiGroupOpenings.Children[0].FindName('RemovePair').RaiseEvent([Windows.RoutedEventArgs]::new([Windows.Controls.Button]::ClickEvent))
if($script:confirmed -cne $next -or (Read-TestPipe $a) -or (Read-TestPipe $b)){throw 'offline unpair scope'}
if([IO.File]::Exists($file) -or $script:groupRooms.Count){throw 'stop while offline'}
$b.report.qqState='online'
Update-GroupControls
if((Read-TestPipe $a) -or (Read-TestPipe $b)){throw 'forgotten room restored'}
Start-GroupPair $false
$null=Read-TestPipe $a
$null=Read-TestPipe $b
Send-TestStatus $other 'reset' $null
if(!$script:groupCode){throw 'unrelated reset'}
Send-TestStatus $b 'reset' $null
if((Read-TestPipe $a).type -ne 'groupStop' -or (Read-TestPipe $b).type -ne 'groupStop' -or $script:groupCode){throw 'reset'}
$script:slots.fish=$b=New-TestSlot 'fish'
Start-GroupPair $false
$null=Read-TestPipe $a
$null=Read-TestPipe $b
$uiGroupStop.RaiseEvent([Windows.RoutedEventArgs]::new([Windows.Controls.Button]::ClickEvent))
if($script:confirmed -or $script:groupCode -or (Read-TestPipe $a).type -ne 'groupStop' -or
    (Read-TestPipe $b).type -ne 'groupStop'){throw 'stop all from panel'}
Start-GroupPair $false
$null=Read-TestPipe $b
$a.worker=$null
Stop-CompanionWorker 'astra'
if((Read-TestPipe $b).type -ne 'groupStop' -or $script:groupRooms.Count -or (Read-TestPipe $other)){throw 'worker shutdown'}
$a=New-TestSlot 'astra'
$script:slots.astra=$a
$a.report.qqState='paused'
$uiGroupNewMode.SelectedValue='whale'
if(!$uiGroupPair.IsEnabled){throw 'solo whale needs astra'}
$uiGroupPair.RaiseEvent([Windows.RoutedEventArgs]::new([Windows.Controls.Button]::ClickEvent))
$soloSetup=Read-TestPipe $b
$solo=$soloSetup.room
if($soloSetup.mode -ne 'whale' -or (Read-TestPipe $a)){throw 'solo setup reached other worker'}
Send-TestStatus $b 'ready' $solo
if($script:groupPending -or (Read-Login $file).rooms[0].peers.Count -ne 1){throw 'solo did not pair'}
. $companions
$script:slots=@{astra=$a;fish=$b;other=$other}
Update-GroupControls
if((Read-TestPipe $b).mode -cne 'whale' -or (Read-TestPipe $a) -or $script:groupRooms.Count -ne 1 -or
    $uiGroupOpenings.Children[0].FindName('RoomMode').SelectedValue -cne 'whale'){throw 'solo restore depends on absent peer'}
$uiGroupOpenings.Children[0].FindName('RoomMode').SelectedValue='astra'
if($script:groupPending -or $script:groupSaved[$solo].mode -ne 'whale' -or
    $uiGroupOpenings.Children[0].FindName('RoomMode').SelectedItem.Tag -cne 'whale'){throw 'offline addition changed existing selection'}
$a.report.qqState='online'
Update-GroupControls
$uiGroupOpenings.Children[0].FindName('RoomMode').SelectedValue='both'
$check=Read-TestPipe $a
$anchor=Read-TestPipe $b
if(!$check.verifyOnly -or !$anchor.verifyOnly -or $anchor.expectedTarget -cne "target-fish-$solo" -or $check.expectedTarget -or
   $check.room -eq $solo -or !$script:groupCode){throw 'adding a new participant requires linked verification'}
Receive-CompanionEvent $a @{type='groupStatus';state='verified';target='added';room=$check.room;at=1000}
Receive-CompanionEvent $b @{type='groupStatus';state='verified';target='wrong';room=$check.room;at=1000}
Receive-CompanionEvent $b @{type='groupStatus';state='verified';target=$anchor.expectedTarget;room=$check.room;at=2000}
if($script:groupSaved[$solo].mode -ne 'whale' -or !$script:groupCode){throw 'changed without matching verification'}
Receive-CompanionEvent $a @{type='groupStatus';state='verified';target='added';room=$check.room;at=2000}
$restoredA=@(Read-TestLines $a)
$restoredB=@(Read-TestLines $b)
if($script:groupCode -or $script:groupSaved.Count -ne 1 -or $script:groupSaved[$solo].peers.Count -ne 2 -or
   $restoredA[-1].mode -cne 'both' -or $restoredA[-1].target -cne 'added' -or $restoredB[-1].target -cne $anchor.expectedTarget){throw 'verified new participant not activated'}
Stop-GroupPairs
$null=Read-TestLines $a
$null=Read-TestLines $b
$script:groupFile=Join-Path $dir 'missing\group-pairs.dpapi'
Start-GroupPair $true
$failed=(Read-TestPipe $a).room
$null=Read-TestPipe $b
Send-TestStatus $a 'ready' $failed $true
Send-TestStatus $b 'ready' $failed $true
if($uiGroupPair.IsEnabled -or $uiGroupHint.Text -notmatch '保存' -or $uiGroupCount.Text -match '已保存' -or $script:groupRooms.Count -or
    (Read-TestPipe $a).type -ne 'groupStop' -or (Read-TestPipe $b).type -ne 'groupStop'){throw 'write failure'}
foreach($key in 'quietMinutes','dailyLimit','attempts','repeat','whaleNext','groupName','remark','mode'){$saved.rooms[0].PSObject.Properties.Remove($key)}
Save-Login $saved $file
. $companions
$legacy=$script:groupSaved[$next]
if($legacy.mode -cne 'both'){throw 'old pairs must keep both participants'}
if($legacy.groupName -cne '' -or $legacy.remark -cne ''){throw 'missing legacy name defaults'}
if($legacy.quietMinutes -ne 45 -or $legacy.dailyLimit -ne 1 -or $legacy.attempts -ne 1 -or
    $legacy.repeat -or !$legacy.proactive -or !$legacy.waiting){throw 'legacy group lost its limits'}
[IO.File]::WriteAllText($file,'not a sealed fixture')
. $companions
$script:slots=@{astra=(New-TestSlot 'astra');fish=(New-TestSlot 'fish')}
Update-GroupControls
if($uiGroupPair.IsEnabled -or $uiGroupHint.Text -notmatch '读取' -or [IO.File]::ReadAllText($file) -ne 'not a sealed fixture'){throw 'corrupt group file'}
`;
  const fixture=join(root,'group-panel.ps1');
  writeFileSync(fixture,'\ufeff'+script);
  const result=spawnSync('powershell.exe',['-NoLogo','-NoProfile','-NonInteractive','-STA','-File',fixture],
    {cwd:projectRoot,env:{SystemRoot:process.env.SystemRoot,LOCALAPPDATA:root},windowsHide:true,encoding:'utf8',timeout:20000});
  if(result.error)throw result.error;
  assert.equal(result.status,0,result.stderr);
});
