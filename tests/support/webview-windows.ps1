# Read-only sampler for Windows PowerShell 5.1. No input, window changes or
# message injection. Only inspect the host and WebView2 process family.
if (-not ('DragonBotWindowProbe' -as [type])) {
Add-Type -TypeDefinition @'
using System;
using System.Collections.Generic;
using System.ComponentModel;
using System.Runtime.InteropServices;
using System.Text;

public static class DragonBotWindowProbe {
    [StructLayout(LayoutKind.Sequential, CharSet=CharSet.Unicode)]
    struct Entry {
        public int size, usage, pid;
        public UIntPtr heap;
        public int module, threads, parent, priority, flags;
        [MarshalAs(UnmanagedType.ByValTStr, SizeConst=260)] public string exe;
    }
    [StructLayout(LayoutKind.Sequential)] struct Point { public int x,y; }
    [StructLayout(LayoutKind.Sequential)] public struct Rect { public int left,top,right,bottom; }
    [StructLayout(LayoutKind.Sequential)] struct Monitor { public int size; public Rect bounds,work; public int flags; }
    [StructLayout(LayoutKind.Sequential)] struct Placement {
        public int size,flags,show;
        public Point min,max;
        public Rect normal;
    }
    [StructLayout(LayoutKind.Sequential)] struct Counters {
        public int size,faults;
        public UIntPtr peakWorking,working,peakPaged,paged,peakNonpaged,nonpaged,file,peakFile,privateBytes;
    }
    delegate bool Visit(IntPtr h,IntPtr data);
    delegate bool Display(IntPtr h,IntPtr dc,IntPtr rect,IntPtr data);
    [DllImport("kernel32.dll",SetLastError=true)] static extern IntPtr CreateToolhelp32Snapshot(int flags,int pid);
    [DllImport("kernel32.dll",CharSet=CharSet.Unicode,SetLastError=true)] static extern bool Process32First(IntPtr snapshot,ref Entry e);
    [DllImport("kernel32.dll",CharSet=CharSet.Unicode)] static extern bool Process32Next(IntPtr snapshot,ref Entry e);
    [DllImport("kernel32.dll")] static extern bool CloseHandle(IntPtr h);
    [DllImport("kernel32.dll",SetLastError=true)] static extern IntPtr OpenProcess(int access,bool inherit,int pid);
    [DllImport("kernel32.dll",SetLastError=true)] static extern bool GetProcessHandleCount(IntPtr h,out int count);
    [DllImport("kernel32.dll",SetLastError=true)] static extern bool K32GetProcessMemoryInfo(IntPtr h,ref Counters info,int size);
    [DllImport("user32.dll")] static extern bool EnumWindows(Visit visit,IntPtr data);
    [DllImport("user32.dll")] static extern bool EnumChildWindows(IntPtr parent,Visit visit,IntPtr data);
    [DllImport("user32.dll")] static extern bool EnumDisplayMonitors(IntPtr dc,IntPtr clip,Display visit,IntPtr data);
    [DllImport("user32.dll")] static extern bool GetMonitorInfo(IntPtr h,ref Monitor m);
    [DllImport("user32.dll")] static extern IntPtr SetThreadDpiAwarenessContext(IntPtr context);
    [DllImport("user32.dll")] static extern int GetWindowThreadProcessId(IntPtr h,out int pid);
    [DllImport("user32.dll",CharSet=CharSet.Unicode)] static extern int GetClassName(IntPtr h,StringBuilder name,int max);
    [DllImport("user32.dll")] static extern bool GetWindowRect(IntPtr h,out Rect r);
    [DllImport("user32.dll")] static extern bool GetWindowPlacement(IntPtr h,ref Placement p);
    [DllImport("user32.dll")] static extern bool GetLayeredWindowAttributes(IntPtr h,out uint key,out byte alpha,out uint flags);
    [DllImport("user32.dll")] static extern bool IsWindowVisible(IntPtr h);
    [DllImport("user32.dll")] static extern bool IsIconic(IntPtr h);
    [DllImport("user32.dll")] static extern IntPtr GetWindow(IntPtr h,int command);
    [DllImport("user32.dll")] static extern IntPtr GetAncestor(IntPtr h,int flags);
    [DllImport("user32.dll")] static extern uint GetWindowLong(IntPtr h,int index);
    [DllImport("user32.dll")] static extern uint GetDpiForWindow(IntPtr h);
    [DllImport("user32.dll")] static extern IntPtr WindowFromPhysicalPoint(Point p);
    [DllImport("user32.dll")] static extern bool GetPhysicalCursorPos(out Point p);
    [DllImport("dwmapi.dll")] static extern int DwmGetWindowAttribute(IntPtr h,int attribute,out int flags,int bytes);
    static string Hex(IntPtr h) { return "0x"+h.ToInt64().ToString("X"); }
    static string ClassOf(IntPtr h) {
        var s=new StringBuilder(256);
        GetClassName(h,s,s.Capacity);
        return s.ToString();
    }
    static int PidOf(IntPtr h) { int id; GetWindowThreadProcessId(h,out id); return id; }

    static Dictionary<int,Entry> Family(int host,int[] known) {
        var selected=new Dictionary<int,Entry>();
        var browsers=new List<Entry>();
        IntPtr snapshot=CreateToolhelp32Snapshot(2,0); // TH32CS_SNAPPROCESS
        if(snapshot==new IntPtr(-1)) throw new Win32Exception();
        try {
            var e=new Entry {size=Marshal.SizeOf(typeof(Entry))};
            if(!Process32First(snapshot,ref e)) throw new Win32Exception();
            do {
                if(e.pid==host) selected.Add(host,e);
                else if(String.Equals(e.exe,"msedgewebview2.exe",StringComparison.OrdinalIgnoreCase)) browsers.Add(e);
            } while(Process32Next(snapshot,ref e));
        } finally { CloseHandle(snapshot); }
        if(!selected.ContainsKey(host)) throw new ArgumentException("Host PID not running");
        int count;
        do {
            count=selected.Count;
            foreach(var e in browsers)
                if(selected.ContainsKey(e.parent) || Array.IndexOf(known,e.pid)>=0) selected[e.pid]=e;
        } while(selected.Count>count);
        return selected;
    }

    public static object Sample(int rootPid,int[] known) {
        string utc=DateTime.UtcNow.ToString("o");
        var family=Family(rootPid,known ?? new int[0]);
        var processes=new List<object>();
        foreach(var entry in family.Values) {
            // Query only the selected processes. Process.GetProcessById() on
            // .NET Framework repeatedly refreshes the full system process list.
            IntPtr p=OpenProcess(0x1000,false,entry.pid); // PROCESS_QUERY_LIMITED_INFORMATION
            try {
                int handles;
                var counters=new Counters {size=Marshal.SizeOf(typeof(Counters))};
                if(p==IntPtr.Zero || !GetProcessHandleCount(p,out handles) || !K32GetProcessMemoryInfo(p,ref counters,counters.size))
                    processes.Add(new {pid=entry.pid,parentPid=entry.parent,name=entry.exe,isBrowser=entry.pid!=rootPid,error=Marshal.GetLastWin32Error()});
                else
                    processes.Add(new {pid=entry.pid,parentPid=entry.parent,name=entry.exe,isBrowser=entry.pid!=rootPid,handles=handles,
                        workingSet=counters.working.ToUInt64(),privateBytes=counters.privateBytes.ToUInt64()});
            } finally { if(p!=IntPtr.Zero) CloseHandle(p); }
        }
        var screens=new List<object>();
        var bounds=new List<Rect>();
        var windows=new List<object>();
        var hits=new List<object>();
        var points=new List<Point> {new Point{x=175,y=583}};
        int blockedCount=0,z=0;
        // GetWindowRect is DPI-virtualized. Use physical pixels only while sampling.
        IntPtr previous=SetThreadDpiAwarenessContext(new IntPtr(-4));
        if(previous==IntPtr.Zero) throw new InvalidOperationException("Cannot sample with per-monitor DPI awareness");
        try {
            Point cursor;
            if(GetPhysicalCursorPos(out cursor)) points.Add(cursor);
            if(!EnumDisplayMonitors(IntPtr.Zero,IntPtr.Zero,delegate(IntPtr h,IntPtr dc,IntPtr r,IntPtr data) {
                var m=new Monitor {size=Marshal.SizeOf(typeof(Monitor))};
                if(!GetMonitorInfo(h,ref m)) return false;
                screens.Add(new {primary=(m.flags&1)!=0,bounds=m.bounds,work=m.work});
                bounds.Add(m.bounds);
                foreach(int n in new[]{1,3}) points.Add(new Point {
                    x=m.work.left+n*(m.work.right-m.work.left)/4,y=(m.work.top+m.work.bottom)/2});
                return true;
            },IntPtr.Zero)) throw new InvalidOperationException("Cannot read monitor layout");
            Visit record=delegate(IntPtr h,IntPtr data) {
                int pid=PidOf(h);
                Rect rect;
                if(!family.ContainsKey(pid) || !GetWindowRect(h,out rect)) return true;
                IntPtr root=GetAncestor(h,2);
                bool top=root==h,visible=IsWindowVisible(h),browser=pid!=rootPid;
                bool onScreen=rect.right>rect.left && rect.bottom>rect.top && bounds.Exists(m =>
                    rect.right>m.left && rect.left<m.right && rect.bottom>m.top && rect.top<m.bottom);
                object placement=null,layered=null;
                uint ex=GetWindowLong(h,-20),key,flags;
                byte alpha;
                var p=new Placement {size=Marshal.SizeOf(typeof(Placement))};
                if(top && GetWindowPlacement(h,ref p)) placement=new {show=p.show,flags=p.flags,normal=p.normal};
                // Per-pixel layered windows need not expose a constant alpha.
                if((ex&0x80000)!=0 && GetLayeredWindowAttributes(h,out key,out alpha,out flags))
                    layered=new {flags=flags,alpha=alpha,key=key};
                int cloak;
                if(!top || DwmGetWindowAttribute(h,14,out cloak,4)!=0) cloak=-1;
                windows.Add(new {pid=pid,hwnd=Hex(h),className=ClassOf(h),isBrowser=browser,isTop=top,root=Hex(root),
                    parent=Hex(top?IntPtr.Zero:GetAncestor(h,1)),owner=Hex(GetWindow(h,4)),rect=rect,visible=visible,
                    minimized=IsIconic(h),cloak=cloak,z=z,dpi=GetDpiForWindow(h),style="0x"+GetWindowLong(h,-16).ToString("X8"),
                    exStyle="0x"+ex.ToString("X8"),onScreen=onScreen,placement=placement,layered=layered});
                if(browser && visible && onScreen) {
                    foreach(int n in new[]{1,2,3}) {
                        var point=new Point {x=rect.left+n*(rect.right-rect.left)/4,y=(rect.top+rect.bottom)/2};
                        if(!points.Contains(point)) points.Add(point);
                    }
                }
                return true;
            };
            if(!EnumWindows(delegate(IntPtr h,IntPtr data) {
                z++;
                if(family.ContainsKey(PidOf(h))) {
                    record(h,data);
                    EnumChildWindows(h,record,IntPtr.Zero);
                }
                return true;
            },IntPtr.Zero)) throw new InvalidOperationException("Cannot enumerate desktop windows");
            foreach(var point in points) {
                IntPtr hit=WindowFromPhysicalPoint(point),root=GetAncestor(hit,2);
                int owner=PidOf(root);
                bool intercepted=owner!=rootPid && family.ContainsKey(owner);
                if(intercepted) blockedCount++;
                hits.Add(new {x=point.x,y=point.y,pid=PidOf(hit),hwnd=Hex(hit),className=ClassOf(hit),root=Hex(root),
                    rootPid=owner,rootClassName=ClassOf(root),blocked=intercepted});
            }
        } finally { SetThreadDpiAwarenessContext(previous); }
        return new {utc=utc,rootPid=rootPid,processes=processes,windows=windows,screens=screens,hits=hits,
            blocked=blockedCount>0,blockedCount=blockedCount};
    }
}
'@
}

function Get-WebViewWindowSample {
    param([Parameter(Mandatory)][int]$RootPid,[int[]]$BrowserPids=@())
    [DragonBotWindowProbe]::Sample($RootPid,$BrowserPids)
}
