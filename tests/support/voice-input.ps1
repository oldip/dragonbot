param([switch]$Click)
. ([ScriptBlock]::Create([IO.File]::ReadAllText((Resolve-Path 'tests/support/tts-fixture.ps1').Path)))

# Use the product's chrome and layout, without its tray, login or bridge.
$tokens=$null
$errors=$null
$ast=[Management.Automation.Language.Parser]::ParseFile((Resolve-Path 'desktop/panel.ps1').Path,[ref]$tokens,[ref]$errors)
if($errors){throw $errors[0].Message}
foreach($name in 'Initialize-PanelChrome','Fit-Panel'){
    $fn=$ast.Find({param($n) $n -is [Management.Automation.Language.FunctionDefinitionAst] -and $n.Name -eq $name},$false)
    . ([ScriptBlock]::Create($fn.Extent.Text))
}
Initialize-PanelChrome
$script:tab='Live'
$menu=$script:slots.astra.menu
$menu.voiceRevision='r1'
$menu.voices=@([pscustomobject]@{id='test';name='Fixture';ttsModels=@{zh='breeze-int4';ja='irodori'};refText='test'})
$menu.hiddenVoices=@([pscustomobject]@{id='archived';name='Archived';hidden=$true})
function Get-ImportFile([string]$kind){
    if($kind -ne 'voice'){throw 'Unexpected file picker'}
    return 'mouse-test.wav'
}
function Show-Feedback($message){throw $message}

Add-Type -TypeDefinition @'
using System;
using System.Runtime.InteropServices;
public static class PanelInput {
    [StructLayout(LayoutKind.Sequential)] public struct Point { public int x,y; }
    [StructLayout(LayoutKind.Sequential)] struct Mouse {
        public int dx,dy;
        public uint data,flags,time;
        public UIntPtr extra;
    }
    [StructLayout(LayoutKind.Sequential)] struct Input { public uint type; public Mouse mouse; }
    [DllImport("user32.dll")] static extern IntPtr SendMessage(IntPtr h, uint msg, IntPtr w, IntPtr l);
    [DllImport("user32.dll")] static extern IntPtr WindowFromPoint(Point point);
    [DllImport("user32.dll")] static extern bool GetCursorPos(out Point point);
    [DllImport("user32.dll")] static extern bool SetCursorPos(int x,int y);
    [DllImport("user32.dll")] static extern short GetAsyncKeyState(int key);
    [DllImport("user32.dll")] static extern uint SendInput(uint n,Input[] events,int size);
    public static int Hit(IntPtr h,int x,int y) {
        // WM_NCHITTEST takes signed screen pixels, including negative monitor origins.
        return SendMessage(h,0x84,IntPtr.Zero,(IntPtr)((y<<16)|(x&65535))).ToInt32();
    }
    public static Point Move(IntPtr h,int x,int y) {
        Point before;
        // A topmost test window may not have keyboard focus. Inspect the actual
        // recipient of a mouse click, both before and after moving the cursor.
        if (!GetCursorPos(out before) || WindowFromPoint(new Point{x=x,y=y})!=h || Hit(h,x,y)!=1)
            throw new Exception("Test button must be visible and unobstructed");
        foreach(int key in new[]{1,2,4,16,17,18})
            if(GetAsyncKeyState(key)<0) throw new Exception("Release mouse and modifier keys before testing");
        if(!SetCursorPos(x,y)) throw new Exception("Cannot move the test pointer");
        return before;
    }
    public static void Click(IntPtr h,int x,int y) {
        Point now;
        if(!GetCursorPos(out now) || now.x!=x || now.y!=y ||
            WindowFromPoint(now)!=h || Hit(h,x,y)!=1)
            throw new Exception("Pointer is not on the test window");
        var events=new[]{new Input{mouse=new Mouse{flags=2}},new Input{mouse=new Mouse{flags=4}}};
        if(SendInput(2,events,Marshal.SizeOf(typeof(Input)))!=2) throw new Exception("Mouse input failed");
    }
    public static void Restore(Point before,int x,int y) {
        Point now;
        if(GetCursorPos(out now) && now.x==x && now.y==y) SetCursorPos(before.x,before.y);
    }
}
'@

function Update-TestWindow {
    $window.UpdateLayout()
    [void]$window.Dispatcher.Invoke([Windows.Threading.DispatcherPriority]::ApplicationIdle,[Action]{})
}
function Test-ButtonPoint($button){
    if(!$button.IsEnabled -or !$button.IsVisible){throw "Unavailable button $($button.Name)"}
    $center=[Windows.Point]::new($button.ActualWidth/2,$button.ActualHeight/2)
    $point=$button.PointToScreen($center)
    $element=$window.InputHitTest($window.PointFromScreen($point))
    if(!$element -or ($element -ne $button -and !$button.IsAncestorOf($element))){throw "Obscured button $($button.Name)"}
    $hit=[PanelInput]::Hit($hwnd,$point.X,$point.Y)
    if($hit -ne 1){throw "$($button.Name) at $($window.Width)x$($window.Height) returned $hit instead of HTCLIENT"}
    return $point
}
try{
    $window.WindowStartupLocation='Manual'
    $window.ShowInTaskbar=$false
    $window.ShowActivated=[bool]$Click
    $window.Top=0
    $window.Left=if($Click){0}else{[Windows.SystemParameters]::VirtualScreenLeft-1200}
    $window.Topmost=[bool]$Click
    $window.Show()
    $hwnd=[Windows.Interop.WindowInteropHelper]::new($window).Handle
    if($Click){[void]$window.Activate()}
    # Check an actual drag point as well as the overlaid buttons. Disabling
    # the entire caption must not accidentally turn this regression green.
    Fit-Panel 1366 768
    Update-TestWindow
    $drag=$window.PointToScreen([Windows.Point]::new(375,16))
    if([PanelInput]::Hit($hwnd,$drag.X,$drag.Y) -ne 2){throw 'Expected HTCAPTION outside the buttons'}
    foreach($button in $uiCompanionHub,$uiMinimize,$uiClose){[void](Test-ButtonPoint $button)}
    Open-VoiceEditor 'test'
    foreach($size in @(1366,768),@(1024,644),@(1024,574),@(640,480)){
        Fit-Panel $size[0] $size[1]
        Update-TestWindow
        $target=Test-ButtonPoint $uiVoiceEditAdd
        [void](Test-ButtonPoint $uiVoiceEditHidden)
        if($window.PointFromScreen($target).Y -ge $chrome.CaptionHeight){throw 'Fixture no longer exercises the draggable header'}
    }
    if($Click){
        $area=[Windows.SystemParameters]::WorkArea
        $window.Left=$area.Left
        $window.Top=$area.Top
        Fit-Panel $area.Width $area.Height
        Update-TestWindow
        $target=Test-ButtonPoint $uiVoiceEditAdd
        # Let WPF observe the move, then keep the pointer over the control
        # until the dispatcher has processed the mouse-up and click handler.
        $before=[PanelInput]::Move($hwnd,$target.X,$target.Y)
        try{
            $timer=[Diagnostics.Stopwatch]::StartNew()
            do{
                Update-TestWindow
                if($uiVoiceEditAdd.IsMouseOver){break}
                Start-Sleep -Milliseconds 15
            }while($timer.ElapsedMilliseconds -lt 1200)
            if(!$uiVoiceEditAdd.IsMouseOver){throw 'WPF did not receive the mouse move'}
            [PanelInput]::Click($hwnd,$target.X,$target.Y)
            $timer.Restart()
            do{
                Update-TestWindow
                if($script:worker.StandardInput.ToString()){break}
                Start-Sleep -Milliseconds 15
            }while($timer.ElapsedMilliseconds -lt 2200)
        }finally{[PanelInput]::Restore($before,$target.X,$target.Y)}
        $request=$script:worker.StandardInput.ToString()|ConvertFrom-Json
        if($request.action -ne 'preview' -or $request.kind -ne 'voice' -or $request.file -ne 'mouse-test.wav'){
            throw 'Native click did not request the expected WAV preview'
        }
        'mouse-preview-ok'
    }else{'native-hit-ok'}
}finally{$window.Close()}
