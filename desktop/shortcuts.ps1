# Startup always points to the launcher next to this installation.
function Get-DragonLauncher {
    $launch=Join-Path $launchRoot '启动 DragonBot.cmd'
    if(![IO.File]::Exists($launch) -or ([IO.File]::GetAttributes($launch) -band [IO.FileAttributes]::ReparsePoint)){
        throw 'Missing launcher'
    }
    # Windows Shell expands 8.3 aliases (for example, a shortened TEMP).
    # Compare the same absolute spelling when verifying the saved launcher.
    return [IO.Path]::GetFullPath($launch)
}
# WScript.Shell can lose characters outside the Windows ANSI code page.
# Load the Unicode shell interface only when a shortcut must be read/written.
function New-DragonShellLink {
    if(!('DragonBot.ShellLink' -as [type])){
        Add-Type -TypeDefinition @'
using System;
using System.Text;
using System.Runtime.InteropServices;
using System.Runtime.InteropServices.ComTypes;

namespace DragonBot {
    [ComImport, Guid("00021401-0000-0000-C000-000000000046")]
    class ShellLinkObject {}
    [ComImport, Guid("000214F9-0000-0000-C000-000000000046"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
    interface IShellLinkW {
        void GetPath([Out, MarshalAs(UnmanagedType.LPWStr)] StringBuilder path, int size, IntPtr findData, uint flags);
        void GetIDList(out IntPtr list);
        void SetIDList(IntPtr list);
        void GetDescription([Out, MarshalAs(UnmanagedType.LPWStr)] StringBuilder text, int size);
        void SetDescription([MarshalAs(UnmanagedType.LPWStr)] string text);
        void GetWorkingDirectory([Out, MarshalAs(UnmanagedType.LPWStr)] StringBuilder dir, int size);
        void SetWorkingDirectory([MarshalAs(UnmanagedType.LPWStr)] string dir);
        void GetArguments([Out, MarshalAs(UnmanagedType.LPWStr)] StringBuilder args, int size);
        void SetArguments([MarshalAs(UnmanagedType.LPWStr)] string args);
        void GetHotkey(out short key);
        void SetHotkey(short key);
        void GetShowCmd(out int cmd);
        void SetShowCmd(int cmd);
        void GetIconLocation([Out, MarshalAs(UnmanagedType.LPWStr)] StringBuilder path, int size, out int index);
        void SetIconLocation([MarshalAs(UnmanagedType.LPWStr)] string path, int index);
        void SetRelativePath([MarshalAs(UnmanagedType.LPWStr)] string path, uint reserved);
        void Resolve(IntPtr hwnd, uint flags);
        void SetPath([MarshalAs(UnmanagedType.LPWStr)] string path);
    }
    public sealed class ShellLink : IDisposable {
        readonly IShellLinkW link = (IShellLinkW)new ShellLinkObject();
        public void Dispose() { Marshal.ReleaseComObject(link); }
        public string[] Read(string file) {
            ((IPersistFile)link).Load(file, 0);
            var path = new StringBuilder(32768);
            var args = new StringBuilder(32768);
            link.GetPath(path, path.Capacity, IntPtr.Zero, 4); // SLGP_RAWPATH, no interactive resolution
            link.GetArguments(args, args.Capacity);
            return new[]{path.ToString(),args.ToString()};
        }
        public void Save(string file,string target,string args,string icon,string description) {
            link.SetPath(target);
            link.SetWorkingDirectory(System.IO.Path.GetDirectoryName(target));
            link.SetArguments(args);
            link.SetIconLocation(icon,0);
            link.SetDescription(description);
            link.SetShowCmd(7);
            ((IPersistFile)link).Save(file,true);
        }
    }
}
'@
    }
    return [DragonBot.ShellLink]::new()
}
function Get-DragonShortcut([string]$path) {
    if(![IO.File]::Exists($path)){return $null}
    if(([IO.File]::GetAttributes($path) -band [IO.FileAttributes]::ReparsePoint)){throw 'Conflict'}
    $link=New-DragonShellLink
    try{$entry=$link.Read($path)}finally{$link.Dispose()}
    return [pscustomobject]@{target=$entry[0];args=$entry[1];path=$path}
}
function New-DragonShortcut([string]$path,[string]$launch,[bool]$background=$false) {
    if(![IO.File]::Exists($launch) -or [IO.Path]::GetFileName($launch) -ne '启动 DragonBot.cmd' -or
       [IO.Path]::GetExtension($path) -ne '.lnk' -or [IO.File]::Exists($path)){throw 'Invalid shortcut'}
    $folder=[IO.Path]::GetDirectoryName($path)
    $temp=Join-Path $folder ('.dragonbot-'+[guid]::NewGuid().ToString('N')+'.lnk')
    try{
        $arguments=if($background){'--background'}else{''}
        $description=if($background){'登录 Windows 后在系统托盘运行 DragonBot'}else{'打开 DragonBot'}
        $link=New-DragonShellLink
        try{$link.Save($temp,$launch,$arguments,$iconPath,$description)}finally{$link.Dispose()}
        $saved=Get-DragonShortcut $temp
        if($saved.target -ne $launch -or $saved.args -ne $arguments){throw 'Shortcut verification'}
        [IO.File]::Move($temp,$path)
    }finally{
        if([IO.File]::Exists($temp)){[IO.File]::Delete($temp)}
    }
}
function Test-DragonStartupDisabled([string]$name) {
    foreach($hive in 'HKEY_CURRENT_USER','HKEY_LOCAL_MACHINE'){
        $reg=$hive+'\Software\Microsoft\Windows\CurrentVersion\Explorer\StartupApproved\StartupFolder'
        $approved=[Microsoft.Win32.Registry]::GetValue($reg,$name,$null)
        if($approved -and $approved[0] -in @(3,7)){return $true}
    }
    return $false
}
function Get-DragonStartup([string]$folder,[string]$launch) {
    if(![IO.File]::Exists($launch) -or ![IO.Directory]::Exists($folder)){throw 'Missing launcher'}
    $found=$null
    foreach($name in 'DragonBot.lnk','Astra QQ.lnk'){
        $item=Get-DragonShortcut (Join-Path $folder $name)
        if(!$item){continue}
        if($found -or $item.target -ne $launch -or $item.args -notin @('','--background')){throw 'Conflict'}
        $found=$item
    }
    return $found
}
function Read-AutoStart {
    $uiStartup.IsEnabled=$false
    try{
        $launch=Get-DragonLauncher
        $folder=[Environment]::GetFolderPath('Startup')
        $item=Get-DragonStartup $folder $launch
        $name=if($item){[IO.Path]::GetFileName($item.path)}else{'DragonBot.lnk'}
        if(Test-DragonStartupDisabled $name){
            $uiStartup.IsChecked=$false
            $uiStartupHint.Text='已被系统禁用，可在任务管理器的启动应用中启用'
            return
        }
        $uiStartupHint.Text='登录当前 Windows 账户后在托盘运行'
        $uiStartup.IsChecked=$null -ne $item
        $uiStartup.IsEnabled=$true
    }catch{
        $uiStartup.IsChecked=$false
        $uiStartupHint.Text=if($_.Exception.Message -eq 'Conflict'){'启动快捷方式有冲突，未改动'}else{'未找到启动脚本或无法读取启动文件夹'}
    }
}
function Change-AutoStart {
    $wanted=$uiStartup.IsChecked
    Read-AutoStart
    if(!$uiStartup.IsEnabled -or $wanted -eq $uiStartup.IsChecked){return}
    try{
        $launch=Get-DragonLauncher
        $folder=[Environment]::GetFolderPath('Startup')
        $item=Get-DragonStartup $folder $launch
        if($wanted){
            if($item){throw 'Conflict'}
            New-DragonShortcut (Join-Path $folder 'DragonBot.lnk') $launch $true
        }else{
            if(!$item){throw 'Missing shortcut'}
            Remove-Item -LiteralPath $item.path -ErrorAction Stop
        }
        Read-AutoStart
        if(!$uiStartup.IsEnabled -or $uiStartup.IsChecked -ne $wanted){throw 'Not applied'}
        Show-Feedback '启动设置已保存'
    }catch{
        Read-AutoStart
        Show-Feedback '无法更新启动设置，请检查启动文件夹。' $true
    }
}
