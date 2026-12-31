# Bootstrap only. Read as UTF-8 by the adjacent launcher, including on Windows PowerShell 5.1.
$ErrorActionPreference='Stop'
$root=$env:DRAGONBOT_ROOT
if(!$root){$root=Split-Path -Parent $PSScriptRoot}
Set-Location -LiteralPath $root
$mode=$env:DRAGONBOT_MODE
$sources=@('auto','cn','official','offline')
if($mode -in $sources){$env:DRAGONBOT_SOURCE=$mode;$mode=''}
if(!$env:DRAGONBOT_SOURCE){
    $env:DRAGONBOT_SOURCE=if([IO.File]::Exists((Join-Path $root 'offline\bundle.json'))){'offline'}else{'cn'}
}
if($env:DRAGONBOT_SOURCE -notin $sources){throw '下载源可选 auto、cn、official 或 offline。'}
if($mode -notin @($null,'','default','basic','check')){throw '可双击安装环境.cmd，或指定 default 默认安装、basic 仅基础环境、check 仅检查。'}
if([Environment]::OSVersion.Platform -ne 'Win32NT' -or !$([Environment]::Is64BitOperatingSystem) -or
   ($env:PROCESSOR_ARCHITECTURE -ne 'AMD64' -and $env:PROCESSOR_ARCHITEW6432 -ne 'AMD64')){throw '需要 Windows x64。'}
$local=Join-Path $root 'local'
$version='24.24.0'
$package="node-v$version-win-x64"
$zipHash='97cde0e6f2bfc44422cdb37ea507ca06f257b8bd70852ee532d44684e46561fc'
$nodeHash='48d1892809ac34d21aed7b21b3fbf6d6a4273b34a6637215e02f2d8fcefcb38e'
$tools=Join-Path $local 'tools'
$bin=Join-Path $tools $package
$portable=Join-Path $bin 'node.exe'
$portableNpm=Join-Path $bin 'node_modules\npm\bin\npm-cli.js'
function Get-SetupDigest([string]$path) {
    $hash=[Security.Cryptography.SHA256]::Create()
    $stream=[IO.File]::OpenRead($path)
    try{return [BitConverter]::ToString($hash.ComputeHash($stream)).Replace('-','')}
    finally{$stream.Dispose();$hash.Dispose()}
}
function Get-SetupPin([string]$file) {
    $path=Join-Path $local $file
    if([IO.File]::Exists($path)){return [IO.File]::ReadAllText($path).Trim()}
}
function Test-SetupNode([string]$path) {
    if(!$path -or ![IO.File]::Exists($path)){return $false}
    if($path -eq $portable -and (Get-SetupDigest $path) -ne $nodeHash){return $false}
    return [Diagnostics.FileVersionInfo]::GetVersionInfo($path).FileMajorPart -ge 22
}
function Install-SetupNode {
    if(Test-Path -LiteralPath $bin){throw "已有便携版不完整或校验失败。请移走 local\tools\$package 后重试。"}
    $cache=Join-Path $local 'downloads'
    [void][IO.Directory]::CreateDirectory($cache)
    [void][IO.Directory]::CreateDirectory($tools)
    $archive=Join-Path $cache "$package.zip"
    if(![IO.File]::Exists($archive)){
        $part=Join-Path $cache ([guid]::NewGuid().ToString()+'.part')
        try {
            if($env:DRAGONBOT_SOURCE -eq 'offline'){
                $packed=Join-Path $root ('offline\files\'+$zipHash)
                if(![IO.File]::Exists($packed)){throw '本机缺少 Node.js 安装文件。可运行「安装环境.cmd cn」联网安装。'}
                Write-Host "读取离线 Node.js $version…"
                [IO.File]::Copy($packed,$part)
            }else{
                $curl=Join-Path $env:SystemRoot 'System32\curl.exe'
                if(![IO.File]::Exists($curl)){throw '缺少系统 curl.exe，请先安装 Node.js 22 或更高版本（含 npm）。'}
                $official="https://nodejs.org/dist/v$version/$package.zip"
                $mirrors=@("https://cdn.npmmirror.com/binaries/node/v$version/$package.zip","https://npmmirror.com/mirrors/node/v$version/$package.zip")
                $targets=@($official)
                if($env:DRAGONBOT_SOURCE -eq 'cn'){$targets=$mirrors+@($official)}
                if($env:DRAGONBOT_SOURCE -eq 'auto'){$targets+=$mirrors}
                foreach($url in $targets){
                    Write-Host "下载便携 Node.js $version · $(([Uri]$url).Host) · 约 38 MB"
                    $speed=if($url -eq $targets[-1]){@('--speed-limit','2048','--speed-time','20')}else{@('--speed-limit','65536','--speed-time','8')}
                    & $curl -q -fL --progress-bar --proto '=https' --proto-redir '=https' --connect-timeout 8 @speed --max-time 300 -o $part $url
                    if($LASTEXITCODE -eq 0 -and [IO.File]::Exists($part) -and (Get-SetupDigest $part) -eq $zipHash){break}
                    if([IO.File]::Exists($part)){[IO.File]::Delete($part)}
                    if($url -ne $targets[-1]){Write-Host '该源过慢或不可用，正在切换下载源…' -ForegroundColor Yellow}
                }
            }
            if(![IO.File]::Exists($part) -or (Get-SetupDigest $part) -ne $zipHash){throw 'Node.js 安装包下载或校验失败。请换源重试，或自行安装 Node.js 22 以上版本。'}
            [IO.File]::Move($part,$archive)
        }finally{if([IO.File]::Exists($part)){[IO.File]::Delete($part)}}
    }
    if((Get-SetupDigest $archive) -ne $zipHash){throw "缓存校验失败，请移走 local\downloads\$package.zip 后重试。"}
    Write-Host '安装包校验通过，正在解压 Node.js …'
    $stage=Join-Path $tools ('.unpack-'+[guid]::NewGuid().ToString())
    try{
        # Windows PowerShell 5.1's ZIP reader can hit MAX_PATH inside npm.
        # Use the system extractor only after the pinned archive hash matches.
        $tar=Join-Path $env:SystemRoot 'System32\tar.exe'
        if([IO.File]::Exists($tar)){
            [void][IO.Directory]::CreateDirectory($stage)
            & $tar -xf $archive -C $stage
            if($LASTEXITCODE -ne 0){throw '便携 Node.js 解压失败。请检查磁盘空间，或将 DragonBot 解压到更短的目录后重试。'}
        }else{
            Add-Type -AssemblyName System.IO.Compression.FileSystem
            try{[IO.Compression.ZipFile]::ExtractToDirectory($archive,$stage)}
            catch [IO.PathTooLongException]{throw '安装路径太长。请将 DragonBot 完整解压到较短的目录（例如 D:\DragonBot）后重试。'}
        }
        $src=Join-Path $stage $package
        if((Get-SetupDigest (Join-Path $src 'node.exe')) -ne $nodeHash -or
           ![IO.File]::Exists((Join-Path $src 'node_modules\npm\bin\npm-cli.js'))){throw '便携 Node.js 解压不完整。'}
        [IO.Directory]::Move($src,$bin)
    }finally{
        if([IO.Directory]::Exists($stage) -and [IO.Path]::GetDirectoryName($stage) -eq [IO.Path]::GetFullPath($tools) -and
           [IO.Path]::GetFileName($stage) -match '^\.unpack-[0-9a-f-]+$'){Remove-Item -LiteralPath $stage -Force -Recurse}
    }
}
Write-Host 'DragonBot  ·  Windows 环境配置' -ForegroundColor Cyan
$installed=Get-Command node.exe -CommandType Application -ErrorAction SilentlyContinue | Select-Object -First 1
$pinnedNode=Get-SetupPin 'node-path.txt'
$pinnedNpm=Get-SetupPin 'npm-path.txt'
$node=$null
$npm=$null
foreach($candidate in @($pinnedNode,$installed.Source,$portable)){
    if(!(Test-SetupNode $candidate)){continue}
    if($mode -eq 'check'){$node=$candidate;break}
    $cli=Join-Path (Split-Path -Parent $candidate) 'node_modules\npm\bin\npm-cli.js'
    if($candidate -eq $pinnedNode -and $pinnedNpm -match '[\\/]npm-cli\.js$' -and [IO.File]::Exists($pinnedNpm)){$cli=$pinnedNpm}
    if([IO.File]::Exists($cli)){$node=$candidate;$npm=$cli;break}
}
if(!$node){
    if($mode -eq 'check'){throw '未找到 Node.js 22 或更高版本。双击安装环境.cmd 即可配置。'}
    if(!$mode){
        Write-Host "未找到完整的 Node.js 22+ 与 npm。可在项目 local\ 下安装便携 Node.js $version，不改系统 PATH。"
        $sourceName=@{cn='国内镜像优先';auto='自动选源';offline='仅离线文件';official='仅官方源'}[$env:DRAGONBOT_SOURCE]
        Write-Host "本次来源 $sourceName。自动选源和国内优先可能使用第三方镜像，下载后校验。"
        $choice=Read-Host '回车继续，M 切换下载源，N 退出'
        if($choice -eq 'm'){
            $number=Read-Host '1 自动选源  2 国内镜像优先  3 仅官方源  4 仅离线文件'
            if($number -notmatch '^[1-4]$'){throw '请选择 1–4。'}
            $env:DRAGONBOT_SOURCE=$sources[[int]$number-1]
            $choice=''
        }
        if($choice -and $choice -notin @('y','yes')){exit 0}
    }
    Install-SetupNode
    $node=$portable
    $npm=$portableNpm
}
$env:Path=(Split-Path -Parent $node)+';'+$env:Path
$env:npm_execpath=$npm
$env:ASTRA_QQ_LOCAL=$null
$env:NODE_OPTIONS=$null
$env:NODE_PATH=$null
$env:OPENAI_API_KEY=$null
$arguments=@()
if($mode){$arguments+=('--'+$mode.ToLowerInvariant())}else{$arguments+='--menu'}
& $node (Join-Path $root 'scripts\setup.mjs') @arguments
exit $LASTEXITCODE
