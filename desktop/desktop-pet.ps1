# One small, non-activating window per companion. Settings are device-only
# and kept outside the companion book (no API keys or chat records here).
. ([scriptblock]::Create([IO.File]::ReadAllText((Join-Path $root 'pet-captions.ps1'))))
. ([scriptblock]::Create([IO.File]::ReadAllText((Join-Path $root 'pet-call.ps1'))))
$script:pets=@{}
$script:petPrefs=@{}
$script:petFile=Join-Path $dir 'desktop-pets.dpapi'
$script:petNext=[datetime]::MinValue
$script:petSaveAt=$null
$script:petUiId=''
$script:petReady=$false
$script:petBusyPhases=@('opening','ready','connecting','active')

function Get-PetWordKey([string]$word){
    $word=$word.Normalize([Text.NormalizationForm]::FormKC).ToLowerInvariant() -replace '[\s\p{P}]',''
    return [regex]::Replace($word,'[零一二三四五六七八九](?=号)',{param($m) [string]'零一二三四五六七八九'.IndexOf($m.Value)})
}
function Get-PetOptions($entry){
    if(!$script:petPrefs[$entry.id]){
        $name=if($entry.name -ceq 'Astra'){'银龙'}else{$entry.name -replace '[\s\p{P}]',''}
        if($name -notmatch '^[\p{L}\p{N}]{1,18}$'){$name='小伙伴'}
        $script:petPrefs[$entry.id]=@{id=$entry.id;show=$false;listen=$false;word="你好$name"
            top=$true;portrait=$false;x=$null;y=$null;size=336;opacity=100;captionAutoHide=$true}
    }
    return $script:petPrefs[$entry.id]
}
function Read-PetOptions {
    try{
        $data=Read-Login $script:petFile
        if(!$data -or $data.version -ne 1){return}
        $seen=@{}
        foreach($row in $data.pets){
            $entry=Get-Companion ([string]$row.id)
            if(!$entry -or $seen[$entry.id]){continue}
            $seen[$entry.id]=$true
            $opt=Get-PetOptions $entry
            $opt.show=$row.show -is [bool] -and $row.show
            $opt.portrait=$row.portrait -is [bool] -and $row.portrait
            $opt.top=$row.top -isnot [bool] -or $row.top
            if(($row.opacity -is [int] -or $row.opacity -is [long]) -and
               $row.opacity -ge 20 -and $row.opacity -le 100 -and $row.opacity%10 -eq 0){
                $opt.opacity=[int]$row.opacity
            }
            Import-PetCaptionOptions $opt $row
            if($row.size -ge 140 -and $row.size -le 920){$opt.size=[double]$row.size}
            if($null -ne $row.x -and $null -ne $row.y -and [Math]::Abs([double]$row.x) -lt 100000 -and [Math]::Abs([double]$row.y) -lt 100000){
                $opt.x=[double]$row.x;$opt.y=[double]$row.y
            }
            if($row.word -is [string] -and $row.word.Length -le 20 -and (Get-PetWordKey $row.word) -match '^[\p{L}\p{N}]{3,20}$'){
                $opt.word=$row.word
                $opt.listen=$opt.show -and $row.listen -is [bool] -and $row.listen
            }
        }
    }catch{
        $script:petPrefs=@{}
        Show-Feedback '桌宠设置未能读取，已暂停语音唤醒。' $true
    }
}
function Save-PetOptions {
    $script:petSaveAt=$null
    if($script:bookFault){throw 'book'}
    $rows=@(foreach($entry in $script:book){if($script:petPrefs[$entry.id]){$script:petPrefs[$entry.id]}})
    Save-Login @{version=1;pets=$rows} $script:petFile
}
function Request-PetSave {
    $script:petSaveAt=[datetime]::UtcNow.AddMilliseconds(500)
}
function Show-PetIssue([string]$message){
    if($window.IsVisible -and $window.WindowState -ne 'Minimized'){Show-Feedback $message $true}
    elseif($tray.Visible){$tray.ShowBalloonTip(3200,'DragonBot',$message,[Windows.Forms.ToolTipIcon]::Info)}
}
function Send-PetMotion($pet,[string]$action,[double]$x=0,[double]$y=0){
    if($pet.phase -ne 'ready'){return}
    $view=if($pet.opt.portrait){'portrait'}else{'full'}
    $data=@{type='pet';action=$action;view=$view}
    if($action -eq 'look'){$data.x=[Math]::Round($x,3);$data.y=[Math]::Round($y,3)}
    $pet.view.CoreWebView2.PostWebMessageAsJson(($data|ConvertTo-Json -Compress))
}
function Set-PetBounds($pet,[bool]$reset=$false){
    $w=$pet.win;$opt=$pet.opt
    $transform=[Windows.PresentationSource]::FromVisual($w).CompositionTarget.TransformFromDevice
    $point=[Windows.Point]::new([double]$opt.x,[double]$opt.y)
    $screen=if(!$reset -and $null -ne $opt.x){
        $toDevice=[Windows.PresentationSource]::FromVisual($w).CompositionTarget.TransformToDevice
        $pt=$toDevice.Transform($point)
        [Windows.Forms.Screen]::FromPoint([Drawing.Point]::new([int]$pt.X,[int]$pt.Y))
    }else{[Windows.Forms.Screen]::PrimaryScreen}
    $area=$screen.WorkingArea
    $origin=$transform.Transform([Windows.Point]::new($area.Left,$area.Top))
    $end=$transform.Transform([Windows.Point]::new($area.Right,$area.Bottom))
    $aspect=if($opt.portrait){.94}else{.77}
    if($reset){$opt.size=336}
    $w.Height=[Math]::Round([Math]::Min([double]$opt.size,[Math]::Min($end.Y-$origin.Y,($end.X-$origin.X)/$aspect)))
    $w.Width=[Math]::Round($w.Height*$aspect)
    if($reset -or $null -eq $opt.x){
        $x=$end.X-$w.Width-16
        $y=$end.Y-$w.Height-4
        foreach($other in $script:pets.Values){
            if(!$other.win -or $other.id -eq $pet.id){continue}
            if([Math]::Abs($other.win.Top-$y) -lt $w.Height*.75 -and [Math]::Abs($other.win.Left-$x) -lt $w.Width*.75){$x-=$w.Width*.8}
        }
    }else{$x=$point.X;$y=$point.Y}
    $opt.x=$w.Left=[Math]::Round([Math]::Max($origin.X,[Math]::Min($end.X-$w.Width,$x)))
    $opt.y=$w.Top=[Math]::Round([Math]::Max($origin.Y,[Math]::Min($end.Y-$w.Height,$y)))
}
function Resize-Pet($pet,[double]$factor){
    $opt=$pet.opt
    $w=$pet.win
    $size=[Math]::Max(140.0,[Math]::Min(920.0,[Math]::Round($w.Height*$factor)))
    $aspect=if($opt.portrait){.94}else{.77}
    $opt.x=$w.Left+($w.Width-$size*$aspect)/2
    $opt.y=$w.Top+$w.Height-$size
    $opt.size=$size
    Set-PetBounds $pet
    Request-PetSave
}
function Set-PetOpacity($pet,[int]$value){
    $level=[Math]::Max(20,[Math]::Min(100,$value))
    if($level -eq $pet.opt.opacity){return}
    $pet.opt.opacity=$level
    # WebView2CompositionControl shadows the WPF Opacity setter. Target the
    # view's dependency property directly, leaving the wake badge unchanged.
    if($pet.view){$pet.view.SetValue([Windows.UIElement]::OpacityProperty,($level/100.0))}
    Request-PetSave
    $s=$script:petCallWindow
    if($s -and $s.pet -eq $pet -and !$s.closing -and ($s.loaded -or $s.mode -eq 'active')){
        Sync-PetCallOpacity $s
    }
}
function Step-PetOpacity($pet,[double]$steps){
    # Accumulate small touchpad deltas without changing the saved zoom.
    $total=[double]$pet.opacityRemainder+$steps
    $ticks=[int][Math]::Truncate($total)
    $pet.opacityRemainder=$total-$ticks
    if($ticks){Set-PetOpacity $pet ($pet.opt.opacity+10*$ticks)}
}
function New-PetOpacityMenu($pet,$call){
    $menu=[Windows.Controls.MenuItem]::new()
    $menu.Header='形象不透明度';$menu.Padding='8,5,16,5'
    $menu.InputGestureText='Shift + 滚轮'
    $menu.Tag=@{pet=$pet;call=$call;action='opacity'}
    foreach($index in 10..2){
        $item=[Windows.Controls.MenuItem]::new()
        $item.Tag=10*$index
        $item.Header="$($item.Tag)%"
        $item.IsCheckable=$true;$item.IsChecked=$item.Tag -eq $pet.opt.opacity
        $item.Add_Click({
            param($sender,$evt)
            $target=$sender.Parent.Tag
            $s=$target.call
            if($target.pet.closing -or ($s -and ($s -ne $script:petCallWindow -or $s.closing -or $s.picker))){return}
            $target.pet.opacityRemainder=0
            Set-PetOpacity $target.pet $sender.Tag
        })
        [void]$menu.Items.Add($item)
    }
    $menu.Add_SubmenuOpened({
        param($sender,$evt)
        foreach($choice in $sender.Items){$choice.IsChecked=$choice.Tag -eq $sender.Tag.pet.opt.opacity}
    })
    return $menu
}
function Close-PetSurface($pet){
    if(!$pet -or $pet.closing){return}
    $pet.closing=$true
    if($script:petCallWindow.pet -eq $pet){Stop-PetCallWindow}
    if($pet.opt.listen){Stop-PetListener}
    if($script:pets[$pet.id] -eq $pet){$script:pets.Remove($pet.id)}
    if($pet.win -or $pet.view -or $pet.helper){Stop-AvatarSurface $pet}
    if(!$script:quitting){Write-State $script:state}
}
function Show-PetTab([string]$id,[string]$tab){
    Show-AstraPanel
    if($id -cne $script:activeId){Show-CompanionPanel $id}
    if($id -ceq $script:activeId){Show-View $tab}
}
function New-PetMenu($pet,$call=$null){
    $popup=[Windows.Controls.ContextMenu]::new()
    $popup.FontFamily='Microsoft YaHei UI'
    $popup.FontSize=13
    $popup.Foreground='#34344F'
    foreach($row in @(
        @('dial','桌宠通话'),@('-'),
        @('call','通话中心'),@('settings','桌宠设置'),@('mute','关闭语音唤醒'),@('-'),
        @('portrait','近景显示'),@('opacity'),@('top','保持置顶'),@('reset','恢复默认'),@('-'),
        @('lines','字幕行数'),@('hide','收起桌宠'),@('end','挂断桌宠通话')
    )){
        if($call -and $row[0] -in 'dial','hide'){continue}
        if(!$call -and $row[0] -in 'lines','end'){continue}
        if($row[0] -eq 'opacity'){
            [void]$popup.Items.Add((New-PetOpacityMenu $pet $call))
            continue
        }
        if($row[0] -eq 'lines'){
            [void]$popup.Items.Add((New-PetCaptionLineMenu $call $row[1]))
            $call.autoHideItem=New-PetCaptionAutoHideItem $call
            [void]$popup.Items.Add($call.autoHideItem)
            [void]$popup.Items.Add([Windows.Controls.Separator]::new())
            continue
        }
        if($call -and $row[0] -eq '-' -and !$popup.Items.Count){continue}
        if($row[0] -eq '-') {[void]$popup.Items.Add([Windows.Controls.Separator]::new());continue}
        $item=[Windows.Controls.MenuItem]::new()
        $item.Header=$row[1];$item.Padding='8,5,16,5'
        $item.Tag=@{pet=$pet;action=$row[0];call=$call}
        if($row[0] -eq 'reset'){$item.ToolTip='恢复这位桌宠的位置、大小和不透明度'}
        if($row[0] -in @('top','portrait')){$item.IsCheckable=$true;$item.IsChecked=$pet.opt[$row[0]]}
        if($row[0] -eq 'mute' -and !$call){$pet.muteItem=$item;$item.Visibility='Collapsed'}
        $item.Add_Click({
            param($sender,$evt)
            $p=$sender.Tag.pet
            $s=$sender.Tag.call
            if($s -and ($s -ne $script:petCallWindow -or $s.closing -or $s.picker)){return}
            switch($sender.Tag.action){
                'dial' {Start-PetCall $p.id $false}
                'call' {Show-PetTab $p.id 'Live'}
                'settings' {Show-PetTab $p.id 'Settings'}
                'mute' {Set-PetListen $p.id $false}
                'top' {
                    $p.opt.top=$p.win.Topmost=[bool]$sender.IsChecked
                    if($s){$s.win.Topmost=$p.opt.top}
                    Request-PetSave
                }
                'portrait' {
                    $p.opt.portrait=[bool]$sender.IsChecked
                    Resize-Pet $p 1
                    Send-PetMotion $p 'greet'
                    if($s){Set-PetDockHeight $s $s.dockSpace}
                }
                'reset' {Reset-PetAppearance $p}
                'hide' {Set-PetVisible $p.id $false}
                'end' {Send-PetCallCommand 'hangup'}
            }
        })
        [void]$popup.Items.Add($item)
    }
    $popup.Add_Opened({
        param($sender,$evt)
        foreach($item in $sender.Items){
            if($item.Tag.action -in 'top','portrait'){$item.IsChecked=$item.Tag.pet.opt[$item.Tag.action]}
            if($item.Tag.action -eq 'mute'){$item.Visibility=if($item.Tag.pet.opt.listen){'Visible'}else{'Collapsed'}}
        }
    })
    return $popup
}

function Reset-PetAppearance($pet){
    Set-PetBounds $pet $true
    $pet.opacityRemainder=0
    Set-PetOpacity $pet 100
    $s=$script:petCallWindow
    if($s -and $s.pet -eq $pet -and !$s.picker){
        $s.zoomSteps=$s.opacitySteps=0
        Set-PetCallBounds $s
        $s.dockTop=$s.stageHeight=$null
        if($s.mode -eq 'active'){Set-PetDockHeight $s $s.dockSpace}
    }
    Request-PetSave
}

function New-PetSurface($entry,$opt,$mark){
    $pet=@{id=$entry.id;mark=$mark;opt=$opt;phase='starting'}
    $script:pets[$entry.id]=$pet
    try{
        $w=$pet.win=[Windows.Window]::new()
        $w.Title='DragonBot · 桌宠 · '+$entry.name
        $w.WindowStyle='None';$w.AllowsTransparency=$true;$w.ResizeMode='NoResize'
        $w.ShowInTaskbar=$false;$w.ShowActivated=$false;$w.Topmost=$opt.top
        $w.Background='Transparent';$w.UseLayoutRounding=$true;$w.Focusable=$false
        $w.WindowStartupLocation='Manual';$w.Width=240;$w.Height=320
        $w.Tag=$pet
        $surface=[Windows.Controls.Grid]::new()
        $surface.Background='Transparent'
        $w.Content=$surface
        $w.ContextMenu=New-PetMenu $pet
        $w.Add_Closing({
            param($sender,$evt)
            if(!$sender.Tag.closing -and !$script:quitting){
                $evt.Cancel=$true
                $sender.Tag.hide=$true
            }
        })
        $w.Add_MouseLeftButtonDown({
            param($sender,$evt)
            $sender.Tag.drag=@{origin=$evt.GetPosition($sender);moved=$false}
            [void]$sender.CaptureMouse()
            $evt.Handled=$true
        })
        $w.Add_MouseMove({
            param($sender,$evt)
            $drag=$sender.Tag.drag
            if(!$drag -or $evt.LeftButton -ne 'Pressed'){return}
            $pt=$evt.GetPosition($sender)
            $dx=$pt.X-$drag.origin.X;$dy=$pt.Y-$drag.origin.Y
            if(!$drag.moved -and [Math]::Abs($dx)+[Math]::Abs($dy) -lt 5){return}
            $drag.moved=$true
            $sender.Left+=$dx;$sender.Top+=$dy
        })
        $w.Add_MouseLeftButtonUp({
            param($sender,$evt)
            $p=$sender.Tag
            $drag=$p.drag;$p.drag=$null
            $sender.ReleaseMouseCapture()
            if(!$drag){return}
            if($drag.moved){
                $p.opt.x=$sender.Left;$p.opt.y=$sender.Top
                Set-PetBounds $p
                Request-PetSave
            }else{
                $part=$drag.origin.Y/$sender.Height
                $cut=if($p.opt.portrait){.53}else{.3}
                $action=if($part -lt $cut){'pat'}elseif($part -gt .68){'tickle'}else{'tap'}
                Send-PetMotion $p $action
            }
            $evt.Handled=$true
        })
        $w.Add_LostMouseCapture({param($sender,$evt) $sender.Tag.drag=$null})
        $w.Add_PreviewMouseWheel({
            param($sender,$evt)
            if(!$sender.Tag.drag){
                $steps=$evt.Delta/120.0
                if([Windows.Input.Keyboard]::Modifiers -band [Windows.Input.ModifierKeys]::Shift){
                    Step-PetOpacity $sender.Tag $steps
                }else{Resize-Pet $sender.Tag ([Math]::Pow(1.095,$steps))}
            }
            $evt.Handled=$true
        })
        # Set bounds after the composition target (and its DPI) exists.
        $w.Opacity=0
        $w.Show()
        Set-PetBounds $pet
        Start-AvatarSurface $pet $entry $surface
        $pet.view.SetValue([Windows.UIElement]::OpacityProperty,($opt.opacity/100.0))
        $badge=$pet.badge=[Windows.Controls.Border]::new()
        $badge.Background='#ED302E4E';$badge.CornerRadius='12';$badge.Padding='10,4'
        $badge.HorizontalAlignment='Center';$badge.VerticalAlignment='Bottom'
        $badge.Margin='3,0,3,3';$badge.IsHitTestVisible=$false;$badge.Visibility='Collapsed'
        $label=$pet.label=[Windows.Controls.TextBlock]::new()
        $label.FontFamily='Microsoft YaHei UI';$label.Foreground='White';$label.FontSize=12
        $label.TextTrimming='CharacterEllipsis'
        $badge.Child=$label
        [void]$surface.Children.Add($badge)
    }catch{Disable-BrokenPet $pet $_.Exception.Message}
}
function Disable-BrokenPet($pet,[string]$reason){
    Close-PetSurface $pet
    $pet.opt.show=$false;$pet.opt.listen=$false
    Stop-PetListener
    Request-PetSave
    $hint=switch($reason){
        'SDK' {'请先在「安装环境」里安装面板动态预览。'}
        'SDK_HASH' {'预览组件校验失败，请重新安装。'}
        'missing' {'还没有这个 Live2D 模型，请先到通话中心设置形象。'}
        default {'形象暂时无法显示，请在通话中心检查预览。'}
    }
    Show-PetIssue $hint
    Sync-PetControls
}
function Set-PetVisible([string]$id,[bool]$value){
    $entry=Get-Companion $id
    if(!$entry){return}
    if(!$value -and ($script:petCallWindow.pet.id -ceq $id -or $script:petDial.id -ceq $id)){
        Show-PetIssue '请先挂断这位伙伴的桌宠通话，再收起桌宠。'
        Sync-PetControls
        return
    }
    $opt=Get-PetOptions $entry
    if($value -and (!$entry.enabled -or $entry.avatar -eq 'off')){
        Show-PetIssue '请先启用伙伴并选择通话形象。'
        Sync-PetControls
        return
    }
    $opt.show=$value
    if(!$value){
        if($opt.listen){Stop-PetListener}
        $opt.listen=$false
        Close-PetSurface $script:pets[$id]
    }
    try{Save-PetOptions}catch{Request-PetSave;Show-PetIssue '桌宠设置暂时没能保存。'}
    $script:petNext=[datetime]::MinValue
    Sync-PetControls
}
function Sync-PetControls([bool]$refreshWord=$false){
    if(!$script:petReady){return}
    $entry=Get-Companion
    if(!$entry){return}
    $opt=Get-PetOptions $entry
    $available=$entry.enabled -and $entry.avatar -ne 'off' -and !$script:bookFault
    $show=$available -and $opt.show
    $uiPetEnabled.IsEnabled=$uiPetQuick.IsEnabled=$available
    $uiPetEnabled.IsChecked=$show
    $uiPetQuick.Content=if($show){'收起桌宠'}else{'放到桌面'}
    $uiPetHint.Text=if(!$available){'请先在伙伴管理中启用伙伴并选择通话形象'}
        elseif($show){'右键通话，滚轮缩放，Shift + 滚轮调不透明度'}
        else{"让 $($entry.name) 待在桌面上，也可以同时显示多位伙伴"}
    $uiPetOptions.Visibility=$uiPetReset.Visibility=if($show){'Visible'}else{'Collapsed'}
    if($refreshWord -or $script:petUiId -cne $entry.id){
        $script:petUiId=$entry.id
        $uiPetPhrase.Text=$opt.word
        $uiPetPhraseHint.Text='建议用四到六个好辨认的字'
    }
    $uiPetSave.IsEnabled=$uiPetPhrase.Text.Trim() -cne $opt.word
    $uiPetListen.IsChecked=$show -and $opt.listen
    $uiPetListen.IsEnabled=$show -and ($opt.listen -or $script:pets[$entry.id].phase -eq 'ready')
    $uiPetStatus.Text=if(!$show -or !$opt.listen){'已关闭'}
        elseif($script:petListener.mic){'本机正在监听'}
        elseif($script:petListener){'正在准备识别'}
        else{'已暂停'}
}
function Update-PetList {
    $catalog=Join-Path $localRoot 'avatar\characters\characters.json'
    $revision=[IO.File]::GetLastWriteTimeUtc($catalog).Ticks
    $active=@{}
    foreach($entry in $script:book){
        $opt=Get-PetOptions $entry
        if(!$opt.show -or $script:bookFault -or !$entry.enabled -or $entry.avatar -eq 'off'){continue}
        $active[$entry.id]=$true
        $p=$script:pets[$entry.id]
        $mark=[string]$entry.avatar+'/'+$revision
        if($p -and ($p.mark -ceq $mark -or $script:petCallWindow.pet -eq $p)){
            $p.win.Title='DragonBot · 桌宠 · '+$entry.name
            continue
        }
        if($p){Close-PetSurface $p}
        New-PetSurface $entry $opt $mark
    }
    foreach($id in @($script:pets.Keys)){
        if(!$active[$id]){Close-PetSurface $script:pets[$id]}
    }
    foreach($id in @($script:petPrefs.Keys)){
        if(!(Get-Companion $id)){$script:petPrefs.Remove($id);Request-PetSave}
    }
    Sync-PetControls
}
function Update-DesktopPets {
    if(!$script:petReady -or $script:quitting){return}
    $now=[datetime]::UtcNow
    Update-PetCallWindow $now
    if($now -ge $script:petNext){
        $script:petNext=$now.AddSeconds(1)
        Update-PetList
    }
    if($script:petSaveAt -and $now -ge $script:petSaveAt){
        try{Save-PetOptions}catch{Show-PetIssue '桌宠设置未能保存。'}
    }
    foreach($p in @($script:pets.Values)){
        try{
            if($script:petCallWindow.pet -eq $p){continue}
            if($p.hide){Set-PetVisible $p.id $false;continue}
            if($p.phase -ne 'ready'){
                Update-AvatarSurface $p $now
                if($p.phase -ne 'ready'){continue}
                Send-PetMotion $p 'greet'
                $p.win.Opacity=1
                Sync-PetControls
                Write-State $script:state
            }
            if($p.failed -or $p.view.CoreWebView2.DocumentTitle -eq 'failed'){throw 'render'}
            $p.muteItem.Visibility=if($p.opt.listen){'Visible'}else{'Collapsed'}
            $point=[Windows.Forms.Cursor]::Position
            if($p.drag -or !$p.win.IsVisible -or $p.lastPoint -eq $point){continue}
            $p.lastPoint=$point
            $pos=$p.win.PointFromScreen([Windows.Point]::new($point.X,$point.Y))
            $level=if($p.opt.portrait){.36}else{.18}
            $dx=($pos.X-$p.win.Width*.5)/($p.win.Width*1.5)
            $dy=($p.win.Height*$level-$pos.Y)/$p.win.Height
            Send-PetMotion $p 'look' $dx $dy
        }catch{Disable-BrokenPet $p $_.Exception.Message}
    }
    Update-PetListener $now
}

function Initialize-DesktopPets {
    Read-PetOptions
    $uiPetQuick.Add_Click({
        $opt=Get-PetOptions (Get-Companion)
        Set-PetVisible $script:activeId (!$opt.show)
    })
    $uiPetEnabled.Add_Click({Set-PetVisible $script:activeId ([bool]$uiPetEnabled.IsChecked)})
    $uiPetReset.Add_Click({
        $p=$script:pets[$script:activeId]
        if($p.win){Reset-PetAppearance $p}
    })
    $uiPetPhrase.Add_TextChanged({
        if($script:petUiId -eq $script:activeId){
            $uiPetSave.IsEnabled=$uiPetPhrase.Text.Trim() -cne $script:petPrefs[$script:activeId].word
            $uiPetPhraseHint.Text=if($uiPetSave.IsEnabled){'按回车或点保存生效'}else{'建议用四到六个好辨认的字'}
        }
    })
    $uiPetPhrase.Add_KeyDown({
        param($sender,$evt)
        if($evt.Key -eq 'Return'){$evt.Handled=$true;Save-PetWord}
        if($evt.Key -eq 'Escape'){$evt.Handled=$true;Sync-PetControls $true}
    })
    $uiPetSave.Add_Click({Save-PetWord})
    $uiPetListen.Add_Click({Set-PetListen $script:activeId ([bool]$uiPetListen.IsChecked)})
    # WinForms only dispatches Popup for an item that has a submenu.
    [void]$petMenu.MenuItems.Add('桌宠设置')
    $petMenu.Add_Popup({
        while($petMenu.MenuItems.Count){$petMenu.MenuItems[0].Dispose()}
        if($script:petCallWindow){Add-PetCallTrayItems $petMenu $script:petCallWindow}
        foreach($entry in $script:book){
            if(!$entry.enabled){continue}
            $item=$petMenu.MenuItems.Add($entry.name.Replace('&','&&'))
            $item.Enabled=$entry.avatar -ne 'off'
            $item.Checked=$item.Enabled -and (Get-PetOptions $entry).show
            $item.Tag=$entry.id
            $item.Add_Click({param($sender,$evt) Set-PetVisible $sender.Tag (!$sender.Checked)})
        }
        [void]$petMenu.MenuItems.Add('-')
        $prefs=$petMenu.MenuItems.Add('桌宠设置')
        $prefs.Add_Click({Show-PetTab $script:activeId 'Settings'})
        $mute=$petMenu.MenuItems.Add('关闭全部语音唤醒')
        $mute.Enabled=@($script:petPrefs.Values|Where-Object {$_.listen}).Count -gt 0
        $mute.Add_Click({Disable-PetListening})
    })
    $script:petReady=$true
    Sync-PetControls
}
function Stop-DesktopPets {
    $script:petReady=$false
    Stop-PetCallWindow
    Stop-PetListener
    foreach($pet in @($script:pets.Values)){Close-PetSurface $pet}
    if($script:petSaveAt){try{Save-PetOptions}catch{}}
}
