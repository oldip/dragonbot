# A live call owns a separate WebView. The silent, permission-free pet
# preview never navigates to a call and never acquires any device grant.
$script:petCallWindow=$null

function Initialize-PetOverlay {
    if('DragonBot.PetOverlay' -as [type]){return}
    Add-Type -TypeDefinition @'
using System;
using System.Runtime.InteropServices;
namespace DragonBot {
    public static class PetOverlay {
        [DllImport("user32.dll")] static extern int GetWindowLong(IntPtr handle, int index);
        [DllImport("user32.dll")] static extern int SetWindowLong(IntPtr handle, int index, int value);
        [DllImport("user32.dll")] static extern bool ReleaseCapture();
        [DllImport("user32.dll")] static extern bool PostMessage(IntPtr handle, uint msg, IntPtr w, IntPtr l);
        [DllImport("user32.dll")] static extern short GetAsyncKeyState(int key);
        public static void Transparent(IntPtr handle, bool on) {
            const int EXSTYLE=-20, TRANSPARENT=0x20;
            int style=GetWindowLong(handle,EXSTYLE);
            SetWindowLong(handle,EXSTYLE,on ? style|TRANSPARENT : style&~TRANSPARENT);
        }
        public static void Drag(IntPtr handle) {
            // Schedule the non-client move outside WebView's message callback.
            if(GetAsyncKeyState(1)>=0) return;
            ReleaseCapture();
            PostMessage(handle,0x0112,new IntPtr(0xf012),IntPtr.Zero);
        }
    }
}
'@
}

function Set-PetWindowPassThrough($win,[bool]$locked){
    $handle=[Windows.Interop.WindowInteropHelper]::new($win).Handle
    if($handle -ne [IntPtr]::Zero){[DragonBot.PetOverlay]::Transparent($handle,$locked)}
}
function Set-PetCallLocked($session,[bool]$locked){
    if(!$session -or $session.closing -or $session.picker){return}
    Set-PetWindowPassThrough $session.win $locked
    Set-PetCaptionLocked $session $locked
    if($locked -and $tray.Visible){
        $tray.ShowBalloonTip(2600,'已开启鼠标穿透','右键 DragonBot 托盘图标，在「桌宠」里解锁或挂断。',[Windows.Forms.ToolTipIcon]::Info)
    }
}
function Get-PetCallArea($w,$source){
    $screen=[Windows.Forms.Screen]::FromHandle([Windows.Interop.WindowInteropHelper]::new($source).Handle)
    $area=$screen.WorkingArea
    $matrix=[Windows.PresentationSource]::FromVisual($w).CompositionTarget.TransformFromDevice
    $origin=$matrix.Transform([Windows.Point]::new($area.Left,$area.Top))
    $end=$matrix.Transform([Windows.Point]::new($area.Right,$area.Bottom))
    return [Windows.Rect]::new($origin,$end)
}
function Set-PetCallBounds($session){
    $w=$session.win;$pet=$session.pet
    $area=Get-PetCallArea $w $pet.win
    $session.baseHeight=$w.Height=[Math]::Min([Math]::Max(390.0,$pet.win.Height+84),$area.Height)
    $w.Width=[Math]::Min([Math]::Max(294.0,$pet.win.Width),$area.Width)
    $w.Left=[Math]::Round([Math]::Max($area.Left,[Math]::Min($area.Right-$w.Width,$pet.win.Left+($pet.win.Width-$w.Width)/2)))
    $w.Top=[Math]::Round([Math]::Max($area.Top,[Math]::Min($area.Bottom-$w.Height,$pet.win.Top+$pet.win.Height-$w.Height)))
}
function Sync-PetCallOpacity($s){
    $opacity=[int]$s.pet.opt.opacity
    if($s.stageOpacity -eq $opacity){return}
    $message=@{type='pet-command';action='stage-opacity';opacity=$opacity}
    $s.view.CoreWebView2.PostWebMessageAsJson(($message|ConvertTo-Json -Compress))
    $s.stageOpacity=$opacity
}
function Set-PetDockHeight($s,[int]$height){
    $w=$s.win
    $area=Get-PetCallArea $w $w
    # Only undo a previous edge adjustment if the user hasn't dragged
    # the expanded window somewhere else in the meantime.
    if($null -eq $s.dockTop -or [Math]::Abs($w.Top-$s.dockTop) -gt 1){$s.anchorTop=$w.Top}
    # The pickup UI has a minimum size. Once connected, use the same canvas
    # as the idle pet, without scaling the dock or changing the monitor.
    $idle=$s.pet.win
    if($idle -and ($s.stageHeight -ne $idle.Height -or $s.stageWidth -ne $idle.Width)){
        $s.stageHeight=$idle.Height
        $s.stageWidth=$idle.Width
        $base=$idle.Height+44.0
        $s.anchorTop=[Math]::Max($area.Top,[Math]::Min($area.Bottom-$base,$s.anchorTop+$s.baseHeight-$base))
        $s.baseHeight=$base
        $center=$w.Left+$w.Width/2
        $w.Width=[Math]::Min($area.Width,[Math]::Max(294.0,$idle.Width+10.0))
        $w.Left=[Math]::Max($area.Left,[Math]::Min($area.Right-$w.Width,$center-$w.Width/2))
        $message=@{type='pet-command';action='stage-size';width=$idle.Width;height=$idle.Height;portrait=[bool]$s.pet.opt.portrait}
        $s.view.CoreWebView2.PostWebMessageAsJson(($message|ConvertTo-Json -Compress))
    }
    $s.dockSpace=$height
    $w.Height=[Math]::Min($area.Height,$s.baseHeight+$height-44.0)
    $w.Top=[Math]::Max($area.Top,[Math]::Min($area.Bottom-$w.Height,$s.anchorTop))
    $s.dockTop=$w.Top
}

function Close-PetPicker($s){
    $p=$s.picker
    $s.picker=$null
    if($p.defer){
        try{$p.event.Cancel=$true}finally{$p.defer.Complete()}
    }
    if($s.closing){return}
    if($p.bounds){
        $w=$s.win
        $w.Width=$p.bounds.Width;$w.Height=$p.bounds.Height
        $w.Left=$p.bounds.Left;$w.Top=$p.bounds.Top
        $w.UpdateLayout()
        if($s.caption){$s.caption.card.Visibility='Visible'}
    }
    # A synchronous denial can skip ScreenCaptureStarting entirely.
    $s.view.CoreWebView2.PostWebMessageAsJson('{"type":"pet-command","action":"picker-restored"}')
}
function Update-PetPicker($s){
    $p=$s.picker
    if($s.pickerClosed -or ($p -and $s.mode -ne 'active')){
        $s.pickerClosed=$false
        Close-PetPicker $s
    }elseif($p.defer){
        # WebView2 lays its picker out inside the host. Give the compositor
        # a full dispatcher turn at the larger size before releasing it.
        if(!$p.bounds){
            $w=$s.win
            $area=Get-PetCallArea $w $w
            $p.bounds=[Windows.Rect]::new($w.Left,$w.Top,$w.Width,$w.Height)
            if($s.caption){$s.caption.card.Visibility='Hidden'}
            $w.Width=[Math]::Min(960.0,$area.Width)
            $w.Height=[Math]::Min(720.0,$area.Height)
            $w.Left=$area.Left+($area.Width-$w.Width)/2
            $w.Top=$area.Top+($area.Height-$w.Height)/2
            $w.UpdateLayout()
        }else{
            $defer=$p.defer
            $p.defer=$p.event=$null
            $defer.Complete()
        }
    }
}
function Start-PetCallWindow($pet,$worker,[string]$url,[bool]$wake){
    if($script:petCallWindow -or $url -cnotmatch '\Ahttp://127\.0\.0\.1:5200/#[0-9a-f]{48}\z'){throw 'Invalid desktop call'}
    Initialize-PreviewRuntime
    Initialize-PetOverlay
    $s=$script:petCallWindow=@{pet=$pet;worker=$worker;url=$url;wake=$wake;locked=$false;dockSpace=44
        phase='starting';mode='checking';until=[datetime]::UtcNow.AddSeconds(45)}
    try{
        $w=$s.win=[Windows.Window]::new()
        $w.Title='DragonBot · 桌宠通话 · '+(Get-Companion $pet.id).name
        $w.WindowStyle='None';$w.AllowsTransparency=$true;$w.ResizeMode='NoResize'
        $w.ShowActivated=$false;$w.Topmost=[bool]$pet.opt.top;$w.ShowInTaskbar=$false
        $w.Background='Transparent';$w.UseLayoutRounding=$true
        $w.WindowStartupLocation='Manual';$w.Left=$pet.win.Left;$w.Top=$pet.win.Top
        $w.Width=294;$w.Height=420;$w.Tag=$s
        $w.Add_Closing({
            param($sender,$evt)
            if(!$sender.Tag.closing){$evt.Cancel=$true;$sender.Tag.cancel=$true}
        })
        $v=$s.view=[Microsoft.Web.WebView2.Wpf.WebView2CompositionControl]::new()
        $props=[Microsoft.Web.WebView2.Wpf.CoreWebView2CreationProperties]::new()
        $props.UserDataFolder=Join-Path $dir 'pet-call-cache'
        $props.IsInPrivateModeEnabled=$true
        $props.AreBrowserExtensionsEnabled=$false
        $props.AdditionalBrowserArguments='--disable-background-networking --no-first-run --no-default-browser-check'
        $v.CreationProperties=$props
        $v.DefaultBackgroundColor=[Drawing.Color]::Transparent
        $v.AllowExternalDrop=$false
        $w.Content=$v
        $w.Opacity=0
        $w.Show()
        Set-PetCallBounds $s
        Set-PetIndicator $pet '正在准备通话…'
        $s.ready=$v.EnsureCoreWebView2Async($null)
    }catch{Stop-PetCallWindow $false;throw}
}

function Connect-PetCallView($s){
    $core=$s.view.CoreWebView2
    $core.Settings.AreDevToolsEnabled=$false
    $core.Settings.AreDefaultContextMenusEnabled=$false
    $core.Settings.AreHostObjectsAllowed=$false
    $core.Settings.IsWebMessageEnabled=$true
    $core.Settings.IsZoomControlEnabled=$false
    $core.Settings.AreBrowserAcceleratorKeysEnabled=$false
    $core.Settings.IsStatusBarEnabled=$false
    $core.Add_NewWindowRequested({param($sender,$evt) $evt.Handled=$true})
    $core.Add_DownloadStarting({param($sender,$evt) $evt.Cancel=$true})
    $core.Add_NavigationStarting({param($sender,$evt)
        # Only the original capability URL can navigate. The page erases its
        # fragment with replaceState, which does not reload the document.
        if($s.closing -or !$s.url -or $evt.Uri -cne $s.url){$evt.Cancel=$true;return}
        $s.url=$null
    }.GetNewClosure())
    $core.Add_NavigationCompleted({param($sender,$evt)
        if(!$evt.IsSuccess -and !$s.closing){$s.failed=$true}
    }.GetNewClosure())
    $core.Add_ProcessFailed({param($sender,$evt)
        if($evt.ProcessFailedKind -in @('BrowserProcessExited','RenderProcessExited')){$s.failed=$true}
    }.GetNewClosure())
    $core.Add_PermissionRequested({param($sender,$evt)
        $evt.State='Deny'
        $evt.SavesInProfile=$false
        if($s.closing -or $s.cancel -or $s.failed -or $s.url -or
           $evt.Uri -cnotmatch '\Ahttp://127\.0\.0\.1:5200/?\z' -or $sender.Source -cne 'http://127.0.0.1:5200/'){return}
        # Wake-up may start audio without a click. Only the user's gesture
        # during an active call may open the camera, even on the same origin.
        if($evt.PermissionKind -eq 'Microphone' -or
           ($evt.PermissionKind -eq 'Camera' -and $evt.IsUserInitiated -and
            $s.mode -eq 'active' -and !$s.locked -and !$s.picker)){
            $evt.State='Allow'
        }
    }.GetNewClosure())
    # Never choose a source on behalf of the user. A normal WebView2 picker
    # follows a click on the in-page share button during a live conversation.
    $core.Add_ScreenCaptureStarting({param($sender,$evt)
        if($s.closing -or $s.failed -or $s.locked -or $s.picker -or $s.mode -ne 'active' -or
           $sender.Source -cne 'http://127.0.0.1:5200/'){$evt.Cancel=$true;return}
        try{$s.picker=@{event=$evt;defer=$evt.GetDeferral()}}catch{$evt.Cancel=$true}
    }.GetNewClosure())
    $s.handle=[Windows.Interop.WindowInteropHelper]::new($s.win).Handle
    $core.Add_WebMessageReceived({param($sender,$evt)
        if($s.closing -or $s.failed -or $evt.Source -cnotmatch '\Ahttp://127\.0\.0\.1:5200/(?:#[0-9a-f]{48})?\z'){return}
        try{
            $json=$evt.WebMessageAsJson
            if(!$json -or $json.Length -gt 8192){return}
            $msg=$json|ConvertFrom-Json
            switch -CaseSensitive ($msg.type){
                'pet-state' {
                    if($msg.mode -cnotin @('checking','ready','connecting','active','ended','error')){return}
                    $s.mode=$msg.mode;$s.muted=$msg.muted -eq $true;$s.sharing=$msg.sharing -eq $true
                    $s.camera=$s.mode -eq 'active' -and $msg.camera -eq $true
                    $s.captions=$msg.captions -eq $true
                    if(!$s.captions -or $s.mode -ne 'active'){$s.nextText=''}
                    $s.loaded=$true
                }
                'pet-caption' {
                    if($s.captions -and $s.mode -eq 'active' -and $msg.text -is [string] -and $msg.text.Length -le 1024){
                        $s.nextText=$msg.text
                    }
                }
                'pet-dock' {
                    if($s.mode -eq 'active' -and $msg.height -is [ValueType] -and $msg.height -ge 44 -and $msg.height -le 328){
                        $s.dockHeight=[int]$msg.height
                    }
                }
                {$_ -cin 'pet-zoom','pet-opacity'} {
                    if($s.mode -eq 'active' -and !$s.locked -and !$s.picker -and
                       ($msg.steps -is [double] -or $msg.steps -is [decimal] -or $msg.steps -is [int] -or $msg.steps -is [long]) -and
                       [Math]::Abs([double]$msg.steps) -le 4){
                        $key=if($msg.type -ceq 'pet-opacity'){'opacitySteps'}else{'zoomSteps'}
                        $s[$key]=[Math]::Max(-12.0,[Math]::Min(12.0,([double]$s[$key]+[double]$msg.steps)))
                    }
                }
                'pet-picker-closed' {$s.pickerClosed=$true}
                'pet-menu' {
                    if($s.mode -eq 'active' -and !$s.locked -and !$s.picker){$s.openMenu=$true}
                }
                'pet-drag' {if(!$s.locked -and !$s.picker){[DragonBot.PetOverlay]::Drag($s.handle)}}
                'pet-lock' {if(!$s.picker -and $s.mode -eq 'active'){$s.toggleLock=$true}}
                'pet-close' {$s.cancel=$true}
            }
        }catch{}
    }.GetNewClosure())
    $portrait=if($s.pet.opt.portrait){'true'}else{'false'}
    $s.stageOpacity=[int]$s.pet.opt.opacity
    $s.init=$core.AddScriptToExecuteOnDocumentCreatedAsync("if(window===top&&location.origin==='http://127.0.0.1:5200'){window.__dragonPet=true;window.__dragonPortrait=$portrait;window.__dragonOpacity=$($s.stageOpacity);}")
    $s.phase='injecting'
}

function Send-PetCallCommand([string]$action){
    $s=$script:petCallWindow
    if(!$s -or $action -notin @('hangup','mute','captions','stop-share','stop-camera')){return}
    if($action -eq 'hangup'){$s.cancel=$true;return}
    if($s.mode -eq 'active'){
        try{$s.view.CoreWebView2.PostWebMessageAsJson((@{type='pet-command';action=$action}|ConvertTo-Json -Compress))}catch{}
    }
}
function Add-PetCallTrayItems($menu,$session){
    $label=(Get-Companion $session.pet.id).name.Replace('&','&&')
    $heading=$menu.MenuItems.Add("桌宠通话 · $label")
    $heading.Enabled=$false
    if($session.sharing){$heading.Text+=' · 正在共享'}
    if($session.camera){$heading.Text+=' · 镜头已开'}
    $actions=[ordered]@{}
    if($session.mode -eq 'active'){
        $actions.lock=if($session.locked){'解除鼠标穿透'}else{'开启鼠标穿透'}
        $actions.mute=if($session.muted){'取消静音'}else{'静音'}
        if($session.sharing){$actions['stop-share']='停止共享'}
        if($session.camera){$actions['stop-camera']='关闭镜头'}
        $actions.captions=if($session.captions){'隐藏字幕'}else{'显示字幕'}
        $actions.reset='恢复字幕位置'
    }
    $actions.hangup='挂断桌宠通话'
    foreach($action in $actions.Keys){
        $item=$menu.MenuItems.Add($actions[$action])
        $item.Tag=@{action=$action;session=$session}
        $item.Add_Click({
            param($sender,$evt)
            $s=$sender.Tag.session
            if(!$s -or $s -ne $script:petCallWindow){return}
            switch($sender.Tag.action){
                'lock' {Set-PetCallLocked $s (!$s.locked)}
                'reset' {Reset-PetCaptionPosition $s}
                default {Send-PetCallCommand $sender.Tag.action}
            }
        })
    }
    [void]$menu.MenuItems.Add('-')
}
function Stop-PetCallWindow([bool]$notify=$true){
    $s=$script:petCallWindow
    if(!$s -or $s.closing){return}
    $s.closing=$true
    $script:petCallWindow=$null
    $s.url=$s.nextText=$null
    $p=$s.pet
    $slot=$script:slots[$p.id]
    # The local server may already have processed the client's end beacon.
    # Never terminate an unrelated call, even if the active panel changed.
    if($notify -and $slot.worker -eq $s.worker -and ($slot.live.pet -or $slot.live.wake) -and
       $slot.live.phase -in $script:petBusyPhases){
        try{
            $s.worker.StandardInput.WriteLine((ConvertTo-BridgeLine @{type='call';action='end'}))
            $s.worker.StandardInput.Flush()
        }catch{}
    }
    if($s.menu){$s.menu.IsOpen=$false;$s.menu=$null}
    if($s.picker){try{Close-PetPicker $s}catch{}}
    try{Close-PetCaptions $s}catch{}
    try{$s.view.Dispose()}catch{}
    try{$s.win.Close()}catch{}
    if(!$script:quitting -and $script:pets[$p.id] -eq $p -and $p.win -and $p.opt.show){
        Set-PetIndicator $p
        if(!$p.win.IsVisible){$p.win.Show()}
    }
    $script:petAfter=[datetime]::UtcNow.AddSeconds(2)
}
function Update-PetCallWindow([datetime]$now){
    $s=$script:petCallWindow
    if(!$s){return}
    $slot=$script:slots[$s.pet.id]
    try{
        if($s.cancel -or $slot.worker -ne $s.worker -or $s.worker.HasExited -or $script:pets[$s.pet.id] -ne $s.pet){
            Stop-PetCallWindow
            return
        }
        if($s.failed -or ($s.phase -ne 'visible' -and $now -gt $s.until)){throw 'view'}
        if($slot.live.phase -in @('ended','expired','idle','failed')){
            if($s.mode -eq 'error'){
                if($s.locked){Set-PetCallLocked $s $false}
            }elseif($slot.live.phase -ne 'failed' -or ($s.failedAt -and $now -gt $s.failedAt)){
                Stop-PetCallWindow $false
                return
            }elseif(!$s.failedAt){$s.failedAt=$now.AddSeconds(1)}
        }
        if($s.phase -eq 'starting'){
            if(!$s.ready.IsCompleted){return}
            if($s.ready.Status -ne 'RanToCompletion'){throw 'runtime'}
            Connect-PetCallView $s
        }
        if($s.phase -eq 'injecting'){
            if(!$s.init.IsCompleted){return}
            if($s.init.Status -ne 'RanToCompletion'){throw 'script'}
            $s.phase='loading'
            $s.view.CoreWebView2.Navigate($s.url)
        }
        if($s.loaded -and $s.phase -eq 'loading'){
            $s.phase='visible'
            $s.pet.win.Hide()
            Sync-PetCallOpacity $s
            $s.win.Opacity=1
        }
        if($s.picker -or $s.pickerClosed){Update-PetPicker $s}
        if($s.zoomSteps -or $s.opacitySteps){
            $steps=$s.zoomSteps;$fade=$s.opacitySteps
            $s.zoomSteps=$s.opacitySteps=0
            if($s.mode -eq 'active' -and !$s.locked -and !$s.picker -and !$s.toggleLock){
                if($fade){Step-PetOpacity $s.pet $fade}
                if($steps){
                    Resize-Pet $s.pet ([Math]::Pow(1.095,$steps))
                    if(!$s.dockHeight){$s.dockHeight=if($s.dockSpace){$s.dockSpace}else{44}}
                }
            }
        }
        if($s.dockHeight -and !$s.picker){
            Set-PetDockHeight $s $s.dockHeight
            $s.dockHeight=$null
        }
        if($s.toggleLock){
            $s.toggleLock=$false
            Set-PetCallLocked $s (!$s.locked)
        }
        if($s.openMenu){
            $s.openMenu=$false
            if($s.mode -eq 'active' -and !$s.locked -and !$s.picker){
                if(!$s.menu){
                    $s.menu=New-PetMenu $s.pet $s
                    $s.menu.PlacementTarget=$s.win
                    $s.menu.Placement='MousePoint'
                }
                $s.menu.IsOpen=$true
            }
        }
        if($null -ne $s.nextText -and !$s.picker){
            Set-PetCaptionText $s $s.nextText
            $s.nextText=$null
        }
    }catch{
        Stop-PetCallWindow
        Show-PetIssue '桌宠通话窗口出了点问题，已停止通话。请检查 WebView2 或用网页通话。'
    }
}
