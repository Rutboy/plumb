param([int]$RootProcess)
$ErrorActionPreference = 'Stop'
$processes = Get-CimInstance Win32_Process -Property ProcessId,ParentProcessId,WorkingSetSize,PrivatePageCount,KernelModeTime,UserModeTime,ReadTransferCount,WriteTransferCount,Name,CommandLine
$ids = @($RootProcess)
do {
    $children = @($processes | Where-Object { $_.ParentProcessId -in $ids -and $_.ProcessId -notin $ids })
    $ids += @($children | ForEach-Object ProcessId)
} while ($children.Count)
$processes | Where-Object { $_.ProcessId -in $ids } | Select-Object ProcessId,Name,WorkingSetSize,PrivatePageCount,KernelModeTime,UserModeTime,ReadTransferCount,WriteTransferCount,@{Name='Role';Expression={if ($_.CommandLine -match '--type=([a-z-]+)') {$Matches[1]}}} | ConvertTo-Json -Compress
