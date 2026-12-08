# A scripted "music player" for tests: publishes a Windows media session (SMTC) with a title, a timeline and a
# play/pause state, with no audio. Steps come from a schedule; usage: fakeplayer.ps1 -Schedule <json file>
param([string]$Schedule)
$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName System.Runtime.WindowsRuntime
$null = [Windows.Media.Playback.MediaPlayer, Windows.Media.Playback, ContentType = WindowsRuntime]
$null = [Windows.Media.SystemMediaTransportControlsTimelineProperties, Windows.Media, ContentType = WindowsRuntime]
$player = New-Object Windows.Media.Playback.MediaPlayer
$player.CommandManager.IsEnabled = $false
$smtc = $player.SystemMediaTransportControls
$smtc.IsEnabled = $true; $smtc.IsPlayEnabled = $true; $smtc.IsPauseEnabled = $true
function Set-Track($title, $artist) {
    $u = $smtc.DisplayUpdater; $u.Type = [Windows.Media.MediaPlaybackType]::Music
    $u.MusicProperties.Title = $title; $u.MusicProperties.Artist = $artist; $u.Update()
}
function Set-Timeline($pos, $dur) {
    $t = New-Object Windows.Media.SystemMediaTransportControlsTimelineProperties
    $t.StartTime = [TimeSpan]::Zero; $t.EndTime = [TimeSpan]::FromSeconds($dur)
    $t.MinSeekTime = [TimeSpan]::Zero; $t.MaxSeekTime = [TimeSpan]::FromSeconds($dur)
    $t.Position = [TimeSpan]::FromSeconds($pos)
    $smtc.UpdateTimelineProperties($t)
}
$steps = Get-Content $Schedule -Raw | ConvertFrom-Json
$pos = 0.0; $dur = 1.0; $playing = $false; $last = [DateTime]::UtcNow
foreach ($s in $steps) {
    if ($s.title) { Set-Track $s.title $s.artist; $dur = [double]$s.duration }
    if ($null -ne $s.position) { $pos = [double]$s.position }
    if ($null -ne $s.playing) { $playing = [bool]$s.playing }
    $smtc.PlaybackStatus = if ($playing) { 'Playing' } else { 'Paused' }
    Set-Timeline $pos $dur
    "{0:HH:mm:ss.fff} step: {1}" -f (Get-Date), ($s | ConvertTo-Json -Compress)
    # Hold this step; a playing track's position moves on (reported every second, as players do).
    $until = (Get-Date).AddSeconds([double]$s.hold)
    while ((Get-Date) -lt $until) {
        Start-Sleep -Milliseconds 1000
        if ($playing) { $pos += 1.0; Set-Timeline $pos $dur }
    }
}
$smtc.PlaybackStatus = 'Stopped'; $smtc.IsEnabled = $false
"{0:HH:mm:ss.fff} done" -f (Get-Date)
