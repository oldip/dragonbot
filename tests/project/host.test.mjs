import {test} from 'node:test';
import assert from 'node:assert/strict';
import {mkdirSync, mkdtempSync, rmSync, writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {spawnSync} from 'node:child_process';
import {projectRoot} from '../../src/paths.mjs';


// No GUI process, QQ connection, native build, or real startup folder.
test('Only the current installation can change its own Windows startup shortcut',
  {skip:process.platform !== 'win32'}, t => {
    const folder = mkdtempSync(join(tmpdir(), 'DragonBot 快捷方式 🐉 & (links)! '));
    t.after(() => rmSync(folder,{recursive:true,force:true,maxRetries:3}));
    mkdirSync(join(folder,'links'));
    const launch = join(folder,'启动 DragonBot.cmd');
    writeFileSync(launch, '@rem Test target; never executed.\r\n');
    const script = String.raw`
$ErrorActionPreference='Stop'
$launchRoot=$env:DB_TEST_PROFILE
$folder=Join-Path $launchRoot 'links'
$iconPath=(Resolve-Path -LiteralPath 'assets/astra.ico').Path
$source=[IO.File]::ReadAllText((Resolve-Path -LiteralPath 'desktop/shortcuts.ps1').Path)
if(!$source.Contains("[Environment]::GetFolderPath('Startup')")){throw 'test isolation'}
$source=$source.Replace("[Environment]::GetFolderPath('Startup')",'$env:DB_TEST_LINKS')
. ([scriptblock]::Create($source))
function Test-DragonStartupDisabled([string]$name){return $script:disabled}
function Show-Feedback {}
$uiStartup=[pscustomobject]@{IsChecked=$false; IsEnabled=$false}
$uiStartupHint=[pscustomobject]@{Text=''}
$launch=Get-DragonLauncher
$short=(New-Object -ComObject Scripting.FileSystemObject).GetFolder($launchRoot).ShortPath
if($short){
    $launchRoot=$short
    if((Get-DragonLauncher) -ne $launch){throw '8.3 alias changed the launcher identity'}
}
Read-AutoStart
if(!$uiStartup.IsEnabled -or $uiStartup.IsChecked){throw 'clean profile'}
$uiStartup.IsChecked=$true
Change-AutoStart
$link=Get-DragonStartup $folder $launch
if(!$uiStartup.IsChecked -or !$link -or $link.target -ne $launch -or $link.args -ne '--background'){
    throw "startup link verification failed (created=$([bool]$link), correct target=$($link.target -eq $launch), background=$($link.args -eq '--background'))"
}
$script:disabled=$true
Read-AutoStart
if($uiStartup.IsEnabled -or $uiStartup.IsChecked){throw 'disabled by Windows'}
$script:disabled=$false
Read-AutoStart
$uiStartup.IsChecked=$false
Change-AutoStart
if(!$uiStartup.IsEnabled -or $uiStartup.IsChecked -or [IO.File]::Exists($link.path)){throw 'disable'}
$old=Join-Path $folder 'Astra QQ.lnk'
New-DragonShortcut $old $launch $false
Read-AutoStart
if(!$uiStartup.IsChecked -or !$uiStartup.IsEnabled){throw 'legacy'}
New-DragonShortcut (Join-Path $folder 'DragonBot.lnk') $launch $true
Read-AutoStart
if($uiStartup.IsEnabled -or ![IO.File]::Exists($old)){throw 'conflict'}
$other=New-DragonShellLink
try{$other.Save($old,$iconPath,'',$iconPath,'Unrelated')}finally{$other.Dispose()}
[IO.File]::Delete($link.path)
$uiStartup.IsChecked=$false
Change-AutoStart
if($uiStartup.IsEnabled -or (Get-DragonShortcut $old).target -ne $iconPath){throw 'unrelated link'}
Write-Output 'shortcuts-ok'
`;
    const result=spawnSync('powershell.exe',['-NoProfile','-NoLogo','-NonInteractive','-Command',script],
      {cwd:projectRoot,env:{...process.env,DB_TEST_PROFILE:folder,DB_TEST_LINKS:join(folder,'links')},windowsHide:true,encoding:'utf8',timeout:15000});
    assert.equal(result.status,0,result.stderr);
    assert.match(result.stdout,/shortcuts-ok/);
  });

test('Show, minimise, restore, close and quit have distinct effects', {skip:process.platform !== 'win32'}, () => {
  const script = String.raw`
$ErrorActionPreference='Stop'
$src=[IO.File]::ReadAllText((Resolve-Path -LiteralPath 'desktop/panel.ps1').Path)
$tokens=$null
$errors=$null
$tree=[System.Management.Automation.Language.Parser]::ParseInput($src,[ref]$tokens,[ref]$errors)
if($errors){throw $errors[0].Message}
$functions=$tree.FindAll({param($item) $item -is [System.Management.Automation.Language.FunctionDefinitionAst] -and $item.Name -in @('Show-AstraPanel','Hide-AstraPanel','Exit-AstraPanel')},$false)
if($functions.Count -ne 3){throw 'Expected exactly three panel functions'}
foreach($item in $functions){. ([scriptblock]::Create($item.Extent.Text))}
function Fit-WorkArea {}
function Stop-VoiceSample {}
function Stop-CenterPreview {$script:stops++}
function Write-State {}
$window=[pscustomobject]@{WindowState='Normal';IsVisible=$false;Activations=0}
$window | Add-Member ScriptMethod Show {$this.IsVisible=$true}
$window | Add-Member ScriptMethod Hide {$this.IsVisible=$false}
$window | Add-Member ScriptMethod Activate {$this.Activations++}
$frame=[pscustomobject]@{Continue=$true}
$script:tab='Home'
$script:stops=0
$script:quitting=$false
$script:allowAutoOpen=$true
function Invoke-Handler([string]$handler) {
    $matchesFound=$tree.FindAll({param($item) $item -is [System.Management.Automation.Language.InvokeMemberExpressionAst] -and ($item.Expression.Extent.Text+'.'+$item.Member.Value -eq $handler)},$false)
    if($matchesFound.Count -ne 1){throw $handler}
    $body=$matchesFound[0].Arguments[0].ScriptBlock.GetScriptBlock()
    & $body $window $cancelArgs
}
Invoke-Handler '$openItem.Add_Click'
if(!$window.IsVisible -or $window.Activations -ne 1){throw 'open'}
Invoke-Handler '$uiMinimize.Add_Click'
Invoke-Handler '$window.Add_StateChanged'
if(!$window.IsVisible -or $window.WindowState -ne 'Minimized' -or $script:allowAutoOpen -or $script:stops -ne 1){throw 'minimize'}
Invoke-Handler '$openItem.Add_Click'
if(!$window.IsVisible -or $window.WindowState -ne 'Normal' -or $window.Activations -ne 2){throw 'restore'}
Invoke-Handler '$uiClose.Add_Click'
if($window.IsVisible -or $script:quitting -or !$frame.Continue){throw 'close'}
Show-AstraPanel
$cancelArgs=[pscustomobject]@{Cancel=$false}
Invoke-Handler '$window.Add_Closing'
if(!$cancelArgs.Cancel -or $window.IsVisible -or $script:quitting){throw 'system close'}
Exit-AstraPanel
$cancelArgs.Cancel=$false
Invoke-Handler '$window.Add_Closing'
Show-AstraPanel
if(!$script:quitting -or $frame.Continue -or $cancelArgs.Cancel -or $window.IsVisible){throw 'quit'}
Write-Output 'events-ok'
`;
  const result=spawnSync('powershell.exe',['-NoProfile','-NoLogo','-NonInteractive','-STA','-Command',script],
    {cwd:projectRoot,windowsHide:true,encoding:'utf8',timeout:20000});
  assert.equal(result.status,0,result.stderr);
  assert.match(result.stdout,/events-ok/);
});
