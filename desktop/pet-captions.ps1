# Only display preferences belong to the per-pet settings.
# Text, the dispatcher timer and the HWND live for one desktop call.
function Get-PetCaptionLines($value){
    if(($value -is [int] -or $value -is [long]) -and $value -ge 1 -and $value -le 8){return [int]$value}
    return 2
}

function Import-PetCaptionOptions($opt,$row){
    $opt.captionLines=Get-PetCaptionLines $row.captionLines
    $opt.captionAutoHide=$row.captionAutoHide -isnot [bool] -or $row.captionAutoHide
    if($row.captionWidth -is [ValueType] -and $row.captionWidth -ge 84 -and $row.captionWidth -le 32768){$opt.captionWidth=[int]$row.captionWidth}
    if($row.captionSize -is [ValueType] -and $row.captionSize -ge 14 -and $row.captionSize -le 42){$opt.captionSize=[int]$row.captionSize}
    if($row.captionShade -is [ValueType] -and $row.captionShade -ge 20 -and $row.captionShade -le 100){$opt.captionShade=[int]$row.captionShade}
    if($row.captionScreen -is [string] -and $row.captionScreen.Length -le 100 -and
        $row.captionX -is [ValueType] -and $row.captionX -ge 0 -and $row.captionX -le 1 -and
        $row.captionY -is [ValueType] -and $row.captionY -ge 0 -and $row.captionY -le 1){
        $opt.captionScreen=$row.captionScreen
        $opt.captionX=[double]$row.captionX
        $opt.captionY=[double]$row.captionY
    }
}

function Get-PetCaptionOffset([double]$offset,[double]$travel,$previous){
    # A full-width caption gives no information about horizontal placement.
    if($travel -le 1){if($null -ne $previous){return $previous};return .5}
    $snap=[Math]::Min(6.0,$travel/4)
    if($offset -le $snap){return 0.0}
    if($offset -ge $travel-$snap){return 1.0}
    return $offset/$travel
}

function Set-PetCaptionBounds($c,[bool]$moved=$false,[double]$resizeWidth=0){
    $w=$c.win;$opt=$c.session.pet.opt
    $screen=$null
    if($moved){
        $screen=[Windows.Forms.Screen]::FromHandle([Windows.Interop.WindowInteropHelper]::new($w).Handle)
    }elseif($opt.captionScreen){
        foreach($candidate in [Windows.Forms.Screen]::AllScreens){
            if($candidate.DeviceName -eq $opt.captionScreen){$screen=$candidate;break}
        }
    }
    # On first use or if a monitor was unplugged, use the call's own monitor.
    $x=.5;$y=.88
    if(!$screen){
        $screen=[Windows.Forms.Screen]::FromHandle([Windows.Interop.WindowInteropHelper]::new($c.session.win).Handle)
    }elseif(!$moved){
        $x=$opt.captionX;$y=$opt.captionY
    }
    $area=$screen.WorkingArea
    $handle=[Windows.Interop.WindowInteropHelper]::new($w).Handle
    $matrix=[Windows.Interop.HwndSource]::FromHwnd($handle).CompositionTarget.TransformFromDevice
    $origin=$matrix.Transform([Windows.Point]::new($area.Left,$area.Top))
    $end=$matrix.Transform([Windows.Point]::new($area.Right,$area.Bottom))
    $width=$end.X-$origin.X
    $height=$end.Y-$origin.Y
    if($moved){
        # DragMove may have received new speech while dragging. Read the
        # position against the size the user dragged, before measuring again.
        $opt.captionScreen=$screen.DeviceName
        $opt.captionX=$x=Get-PetCaptionOffset ($w.Left-$origin.X) ($width-$w.Width) $opt.captionX
        $opt.captionY=$y=Get-PetCaptionOffset ($w.Top-$origin.Y) ($height-$w.Height) $opt.captionY
    }
    if($c.resize -and $resizeWidth -gt 0){
        # Hold the opposite edge still, even across a series of drag deltas.
        $anchor=$c.resize.anchor
        $limit=if($c.resize.left){$anchor-$origin.X}else{$end.X-$anchor}
        if($limit -lt 84){return}
        $opt.captionWidth=[int][Math]::Min([Math]::Floor($limit),[Math]::Max(84.0,[Math]::Round($resizeWidth)))
        $left=if($c.resize.left){$anchor-$opt.captionWidth}else{$anchor}
        $opt.captionX=$x=[Math]::Min(1.0,[Math]::Max(0.0,($left-$origin.X)/[Math]::Max(1.0,$width-$opt.captionWidth)))
        $opt.captionY=$y
        $opt.captionScreen=$screen.DeviceName
    }
    $size=if($opt.captionSize){$opt.captionSize}else{22}
    $shade=if($opt.captionShade){$opt.captionShade}else{70}
    $c.words.FontSize=$size
    $c.words.LineHeight=[Math]::Ceiling(1.45*$size)
    # Drop older entries before measuring so a hidden reply cannot determine
    # the auto width. Wrapped lines still scroll to the newest text below.
    $pad=$c.scroll.Margin
    $fit=[Math]::Max(1.0,[Math]::Floor(($height-$pad.Top-$pad.Bottom)/$c.words.LineHeight))
    $lines=[int][Math]::Min($fit,(Get-PetCaptionLines $opt.captionLines))
    $c.scroll.MaxHeight=$lines*$c.words.LineHeight
    $parts=$c.latest -split '\r?\n'
    if($parts.Count -gt $lines){$parts=$parts[(-$lines)..-1]}
    $c.words.Text=$parts -join [Environment]::NewLine
    if($c.shade -ne $shade){
        $c.card.Background=[Windows.Media.SolidColorBrush]::new([Windows.Media.Color]::FromArgb([byte](2.55*$shade),19,18,36))
        $c.shade=$shade
    }
    # Fit whole lines, shrink for short replies and grow away from the edge.
    $maxWidth=if($opt.captionWidth){[Math]::Min([double]$opt.captionWidth,$width)}else{[Math]::Min(32*$size+40.0,$width)}
    $maxHeight=[Math]::Min($c.scroll.MaxHeight+$pad.Top+$pad.Bottom,$height)
    $inner=[Math]::Max(1.0,$maxWidth-$pad.Left-$pad.Right)
    $c.words.Measure([Windows.Size]::new($inner,[double]::PositiveInfinity))
    $w.Width=if($opt.captionWidth){$maxWidth}else{[Math]::Min($maxWidth,[Math]::Ceiling($c.words.DesiredSize.Width+$pad.Left+$pad.Right))}
    $w.Height=[Math]::Min($maxHeight,[Math]::Ceiling($c.words.DesiredSize.Height+$pad.Top+$pad.Bottom))
    $w.Left=$origin.X+($width-$w.Width)*$x
    $w.Top=$origin.Y+($height-$w.Height)*$y
    $c.scroll.ScrollToEnd()
}

function New-PetCaptionGrip($c,[string]$side,$template){
    $grip=[Windows.Controls.Primitives.Thumb]::new()
    $grip.Tag=$c;$grip.Template=$template
    $grip.HorizontalAlignment=$side;$grip.Width=15;$grip.Cursor='SizeWE'
    $grip.Focusable=$false
    [Windows.Automation.AutomationProperties]::SetName($grip,$(if($side -eq 'Left'){'拖动字幕左边缘'}else{'拖动字幕右边缘'}))
    $grip.Add_DragStarted({
        param($sender,$evt)
        $view=$sender.Tag;$w=$view.win
        $left=$sender.HorizontalAlignment -eq 'Left'
        $anchor=if($left){$w.Left+$w.Width}else{$w.Left}
        $view.resize=@{left=$left;anchor=$anchor}
    })
    $grip.Add_DragDelta({
        param($sender,$evt)
        $view=$sender.Tag
        if(!$view.resize -or !$evt.HorizontalChange){return}
        $delta=if($view.resize.left){-$evt.HorizontalChange}else{$evt.HorizontalChange}
        Set-PetCaptionBounds $view -resizeWidth ([Math]::Max(1.0,$view.win.Width+$delta))
    })
    $grip.Add_DragCompleted({
        param($sender,$evt)
        $view=$sender.Tag
        $view.resize=$null
        if(!$view.session -or !$view.win.IsVisible){return}
        Set-PetCaptionBounds $view
        Request-PetSave
    })
    return $grip
}

function Reset-PetCaptionPosition($session){
    $opt=$session.pet.opt
    foreach($key in @('captionScreen','captionX','captionY')){$opt.Remove($key)}
    if($session.caption){Set-PetCaptionBounds $session.caption}
    Request-PetSave
}

function Update-PetCaptionStyle($c,[int]$step,[bool]$background){
    $opt=$c.session.pet.opt
    if($background){
        $level=if($opt.captionShade){$opt.captionShade}else{70}
        $opt.captionShade=[Math]::Min(100,[Math]::Max(20,$level+10*$step))
    }else{
        $opt.captionSize=[Math]::Min(42,[Math]::Max(14,[int]$c.words.FontSize+2*$step))
    }
    Set-PetCaptionBounds $c
    Request-PetSave
}

function New-PetCaptionLineMenu($session,[string]$title){
    $lines=[Windows.Controls.MenuItem]::new()
    $lines.Header=$title;$lines.Padding='8,5,16,5';$lines.Tag=$session
    $selected=Get-PetCaptionLines $session.pet.opt.captionLines
    foreach($count in 1..8){
        $option=[Windows.Controls.MenuItem]::new()
        $option.Header="$count 行";$option.Tag=$count
        $option.IsCheckable=$true;$option.IsChecked=$count -eq $selected
        $option.Add_Click({
            param($sender,$evt)
            $menu=$sender.Parent
            $call=$menu.Tag
            if($call.closing){return}
            foreach($choice in $menu.Items){$choice.IsChecked=$choice -eq $sender}
            $call.pet.opt.captionLines=$sender.Tag
            if($call.caption -and $call.caption.win.IsVisible){Set-PetCaptionBounds $call.caption}
            Request-PetSave
        })
        [void]$lines.Items.Add($option)
    }
    $lines.Add_SubmenuOpened({
        param($sender,$evt)
        $selected=Get-PetCaptionLines $sender.Tag.pet.opt.captionLines
        foreach($choice in $sender.Items){$choice.IsChecked=$choice.Tag -eq $selected}
    })
    return $lines
}

function Update-PetCaptionTimer($c){
    # A preference change can arrive in the middle of the fade. Remove the
    # animation as well as its timer, without restoring dismissed captions.
    $c.clock.Stop()
    $c.fading=$false
    $c.win.BeginAnimation([Windows.UIElement]::OpacityProperty,$null)
    if(!$c.latest -or !$c.win.IsVisible -or $c.session.pet.opt.captionAutoHide -eq $false){return}
    $c.clock.Interval=[TimeSpan]::FromSeconds([Math]::Min(12.0,5+$c.latest.Length/10.0))
    $c.clock.Start()
}

function New-PetCaptionAutoHideItem($session){
    $item=[Windows.Controls.MenuItem]::new()
    $item.Header='字幕自动隐藏';$item.Padding='8,5,16,5'
    $item.ToolTip='关闭后，字幕会一直显示，直到你隐藏字幕或挂断'
    $item.IsCheckable=$true
    $item.IsChecked=$session.pet.opt.captionAutoHide -ne $false
    $item.Tag=$session
    $item.Add_Click({
        param($sender,$evt)
        $call=$sender.Tag
        if($call.closing){return}
        $enabled=[bool]$sender.IsChecked
        $call.pet.opt.captionAutoHide=$enabled
        if($call.autoHideItem){$call.autoHideItem.IsChecked=$enabled}
        if($call.caption){
            $call.caption.autoHideItem.IsChecked=$enabled
            Update-PetCaptionTimer $call.caption
        }
        Request-PetSave
    })
    return $item
}

function New-PetCaptions($session){
    $c=$session.caption=@{session=$session}
    $w=$c.win=[Windows.Window]::new()
    $w.Title='DragonBot · 通话字幕'
    $w.WindowStyle='None';$w.AllowsTransparency=$true;$w.ResizeMode='NoResize'
    $w.WindowStartupLocation='Manual';$w.ShowActivated=$false;$w.ShowInTaskbar=$false
    $w.Topmost=$true;$w.Focusable=$false;$w.Background='Transparent';$w.UseLayoutRounding=$true
    $w.Tag=$c
    $card=$c.card=[Windows.Controls.Border]::new()
    $card.CornerRadius='14';$card.Cursor='SizeAll'
    $layout=$card.Child=[Windows.Controls.Grid]::new()
    $scroll=$c.scroll=[Windows.Controls.ScrollViewer]::new()
    $scroll.Margin='18,8'
    $scroll.HorizontalScrollBarVisibility='Disabled';$scroll.VerticalScrollBarVisibility='Hidden'
    $scroll.Focusable=$false
    $words=$c.words=[Windows.Controls.TextBlock]::new()
    $words.FontFamily='Microsoft YaHei UI';$words.FontWeight='SemiBold'
    $words.Foreground='White';$words.TextAlignment='Center';$words.TextWrapping='Wrap'
    $words.LineStackingStrategy='BlockLineHeight'
    $scroll.Content=$words;$w.Content=$card
    [void]$layout.Children.Add($scroll)
    $template=[Windows.Markup.XamlReader]::Parse(@'
<ControlTemplate xmlns="http://schemas.microsoft.com/winfx/2006/xaml/presentation" TargetType="Thumb">
  <Border Background="Transparent">
    <Border Name="bar" Background="White" Width="3" Height="16" CornerRadius="1.5" Opacity="0"/>
  </Border>
  <ControlTemplate.Triggers>
    <Trigger Property="IsMouseOver" Value="True"><Setter TargetName="bar" Property="Opacity" Value="0.6"/></Trigger>
    <Trigger Property="IsDragging" Value="True"><Setter TargetName="bar" Property="Opacity" Value="1"/></Trigger>
  </ControlTemplate.Triggers>
</ControlTemplate>
'@)
    foreach($side in 'Left','Right'){[void]$layout.Children.Add((New-PetCaptionGrip $c $side $template))}
    $popup=$w.ContextMenu=[Windows.Controls.ContextMenu]::new()
    $popup.FontFamily='Microsoft YaHei UI';$popup.FontSize=13
    [void]$popup.Items.Add((New-PetCaptionLineMenu $session '最多显示'))
    $c.autoHideItem=New-PetCaptionAutoHideItem $session
    [void]$popup.Items.Add($c.autoHideItem)
    foreach($row in @(
        @('放大字幕',1,$false,'滚轮 ↑'),@('缩小字幕',-1,$false,'滚轮 ↓'),
        @('加深背景',1,$true,'Shift + 滚轮 ↑'),@('减淡背景',-1,$true,'Shift + 滚轮 ↓'),
        @('恢复自动宽度',0,$false,'','auto'),@('恢复字幕位置',0,$false,'')
    )){
        $item=[Windows.Controls.MenuItem]::new()
        $item.Header=$row[0];$item.InputGestureText=$row[3];$item.Padding='8,5,16,5'
        $item.Tag=@{c=$c;step=$row[1];background=$row[2];action=$row[4]}
        if($row[4] -eq 'auto'){$c.autoWidth=$item}
        $item.Add_Click({
            param($sender,$evt)
            $action=$sender.Tag
            if($action.step){Update-PetCaptionStyle $action.c $action.step $action.background}
            elseif($action.action -eq 'auto'){
                $action.c.session.pet.opt.Remove('captionWidth')
                Set-PetCaptionBounds $action.c
                Request-PetSave
            }else{Reset-PetCaptionPosition $action.c.session}
        })
        [void]$popup.Items.Add($item)
    }
    $popup.Tag=$c
    $popup.Add_Opened({param($sender,$evt) $sender.Tag.autoWidth.IsEnabled=[bool]$sender.Tag.session.pet.opt.captionWidth})
    $w.Add_PreviewMouseWheel({
        param($sender,$evt)
        $shift=[bool]([Windows.Input.Keyboard]::Modifiers -band [Windows.Input.ModifierKeys]::Shift)
        Update-PetCaptionStyle $sender.Tag ([Math]::Sign($evt.Delta)) $shift
        $evt.Handled=$true
    })
    $w.Add_MouseLeftButtonDown({
        param($sender,$evt)
        $view=$sender.Tag
        if($view.resize -or $evt.LeftButton -ne 'Pressed'){return}
        $view.dragging=$true
        try{$sender.DragMove()}finally{$view.dragging=$false}
        if($sender.IsVisible){Set-PetCaptionBounds $view $true;Request-PetSave}
        $evt.Handled=$true
    })
    $w.Add_Closing({
        param($sender,$evt)
        if($sender.Tag){$evt.Cancel=$true;Set-PetCaptionText $sender.Tag.session ''}
    })
    $clock=$c.clock=[Windows.Threading.DispatcherTimer]::new()
    $clock.Tag=$c
    $clock.Add_Tick({
        param($sender,$evt)
        $view=$sender.Tag
        if(!$view){return}
        if(!$view.latest -or $view.session.pet.opt.captionAutoHide -eq $false){$sender.Stop();return}
        if($view.dragging -or $view.resize -or $view.win.ContextMenu.IsOpen){
            $sender.Interval=[TimeSpan]::FromSeconds(2)
        }elseif(!$view.fading){
            $view.fading=$true
            $fade=[Windows.Media.Animation.DoubleAnimation]::new(1.0,0.0,[TimeSpan]::FromMilliseconds(360))
            $view.win.BeginAnimation([Windows.UIElement]::OpacityProperty,$fade)
            $sender.Interval=[TimeSpan]::FromMilliseconds(380)
        }else{
            Set-PetCaptionText $view.session ''
        }
    })
    [void][Windows.Interop.WindowInteropHelper]::new($w).EnsureHandle()
}

function Set-PetCaptionLocked($session,[bool]$locked){
    $session.locked=$locked
    if($session.caption){Set-PetWindowPassThrough $session.caption.win $locked}
}

function Set-PetCaptionText($session,[string]$text){
    if([string]::IsNullOrWhiteSpace($text)){
        $c=$session.caption
        if($c){
            $c.clock.Stop()
            $c.win.ContextMenu.IsOpen=$false
            $c.win.Hide()
            $c.latest=$null
            $c.words.Text=''
        }
        return
    }
    if(!$session.caption){New-PetCaptions $session}
    $c=$session.caption
    $c.latest=$text.Trim()
    if(!$c.dragging -and !$c.resize){Set-PetCaptionBounds $c}
    if(!$c.win.IsVisible){
        $c.win.Show()
        Set-PetCaptionLocked $session ([bool]$session.locked)
    }
    $c.scroll.ScrollToEnd()
    Update-PetCaptionTimer $c
}

function Close-PetCaptions($session){
    $c=$session.caption
    if(!$c){return}
    $session.caption=$null
    $c.clock.Stop();$c.clock.Tag=$null
    $c.win.ContextMenu.IsOpen=$false
    $c.win.Tag=$null
    $c.latest=$null
    $c.words.Text=''
    $c.win.Close()
    $c.session=$null
}
