# Exercise real WPF controls against a private in-memory bridge.
$ErrorActionPreference='Stop'
$dir=Join-Path ([IO.Path]::GetTempPath()) ([Guid]::NewGuid().ToString('N'))
Add-Type -AssemblyName PresentationFramework
$markup=[IO.File]::ReadAllText((Resolve-Path 'desktop/panel.xaml').Path)
$window=[Windows.Markup.XamlReader]::Parse($markup)
foreach($node in ([xml]$markup).SelectNodes('//*[@Name]')){
    $n=$node.GetAttribute('Name')
    $control=$window.FindName($n)
    if($control){Set-Variable -Name "ui$n" -Value $control}
}
foreach($file in 'companions','memory-editor','imports','call-center'){
    . ([ScriptBlock]::Create([IO.File]::ReadAllText((Resolve-Path "desktop/$file.ps1").Path)))
}
function Add-CallChoice($box,$id,$label){
    $option=[Windows.Controls.ComboBoxItem]::new()
    $option.Tag=$id
    $option.Content=$label
    [void]$box.Items.Add($option)
}
function Stop-VoiceSample {}
function Write-State {}
$script:worker=[pscustomobject]@{StandardInput=[IO.StringWriter]::new()}
$script:connected=$true
$script:book=@(@{id='astra';name='Astra'})
$script:slots.astra=@{menu=@{voices=@()};report=@{ttsJa='';ttsZh='';qqTtsJa='@call';qqTtsZh='@call'}}
$script:speechEngines=@{zh=$true;ja=$true;models=@{voxcpm=$false;irodori=$false;breeze=$false;'breeze-int4'=$false}}
