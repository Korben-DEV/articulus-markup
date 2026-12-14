param(
    [Parameter(Mandatory=$true)][string]$JobDirectory,
    [Parameter(Mandatory=$true)][string]$SelectionJson
)
$ErrorActionPreference = 'Stop'
[Console]::OutputEncoding = New-Object Text.UTF8Encoding($false)
$owned = [System.IO.Path]::GetFullPath($JobDirectory)
$cancelFile = Join-Path $owned 'cancel'
$results = New-Object 'System.Collections.Generic.List[object]'

function Send-Event($object) {
    $payload = $object | ConvertTo-Json -Compress -Depth 8
    [Console]::Out.WriteLine($payload)
}

function Find-PdfDirectory($parent, $names) {
    $index = 1
    while ($true) {
        $name = if ($index -eq 1) { 'PDF' } else { "PDF ($index)" }
        $target = Join-Path $parent $name
        if (!(Test-Path -LiteralPath $target)) {
            [void][IO.Directory]::CreateDirectory($target)
            return $target
        }
        $existing = Get-Item -LiteralPath $target
        $reparse = ($existing.Attributes -band [IO.FileAttributes]::ReparsePoint) -ne 0
        if ($existing.PSIsContainer -and !$reparse) {
            $collides = $false
            foreach ($fileName in $names) {
                if (Test-Path -LiteralPath (Join-Path $target $fileName)) { $collides = $true; break }
            }
            if (!$collides) { return $target }
        }
        $index++
    }
}

$word = $null
$updateLinks = $null
try {
    if (!(Test-Path -LiteralPath $owned -PathType Container)) { throw 'Папка локальной операции не создана.' }
    $selection = Get-Content -LiteralPath $SelectionJson -Encoding UTF8 -Raw | ConvertFrom-Json
    $sources = @($selection | Where-Object { $_ } | ForEach-Object { [IO.Path]::GetFullPath([string]$_) } | Sort-Object -Unique)
    if (!$sources.Count -or (Test-Path -LiteralPath $cancelFile)) {
        Send-Event @{type='done';cancelled=$true;results=@()}
        exit 0
    }

    $plan = foreach ($source in $sources) {
        $item = Get-Item -LiteralPath $source
        if ($item.PSIsContainer -or $item.Extension -notmatch '^\.(doc|docx)$' -or $item.Name.StartsWith('~$')) {
            throw "Выбран неподдерживаемый файл: $($item.Name)"
        }
        [pscustomobject]@{ source=$item.FullName; parent=$item.DirectoryName
            name=$item.Name; basename=$item.BaseName; extension=$item.Extension
            pdf=($item.BaseName + '.pdf'); output=$null }
    }
    foreach ($group in ($plan | Group-Object -Property parent)) {
        foreach ($duplicates in ($group.Group | Group-Object -Property pdf | Where-Object Count -gt 1)) {
            foreach ($entry in $duplicates.Group) {
                $entry.pdf = $entry.basename + ' (' + $entry.extension.Substring(1).ToUpperInvariant() + ').pdf'
            }
        }
        if (($group.Group | Group-Object -Property pdf | Where-Object Count -gt 1)) {
            throw "Имена выходных файлов в папке совпадают после преобразования: $($group.Name)"
        }
        $output = Find-PdfDirectory $group.Name $group.Group.pdf
        foreach ($entry in $group.Group) { $entry.output = Join-Path $output $entry.pdf }
    }

    $word = New-Object -ComObject Word.Application
    $word.Visible = $false
    $word.DisplayAlerts = 0
    $word.AutomationSecurity = 3
    $updateLinks = $word.Options.UpdateLinksAtOpen
    $word.Options.UpdateLinksAtOpen = $false
    $i = 0
    foreach ($entry in $plan) {
        if (Test-Path -LiteralPath $cancelFile) { break }
        $i++
        Send-Event @{type='progress';index=$i;total=$plan.Count;name=$entry.name}
        $tag = [Guid]::NewGuid().ToString('N')
        $copy = Join-Path $owned ($tag + $entry.extension)
        $pdf = Join-Path $owned ($tag + '.pdf')
        $partial = Join-Path ([IO.Path]::GetDirectoryName($entry.output)) ('.articulus-' + $tag + '.tmp')
        $partialOwned = $false
        $document = $null
        try {
            $before = (Get-FileHash -LiteralPath $entry.source -Algorithm SHA256).Hash
            [IO.File]::Copy($entry.source,$copy,$false)
            if ((Get-FileHash -LiteralPath $copy -Algorithm SHA256).Hash -cne $before) {
                throw 'Исходник изменился во время копирования.'
            }
            $document = $word.Documents.Open($copy, $false, $true, $false)
            try {
                $document.ExportAsFixedFormat($pdf, 17, $false)
            } finally {
                $document.Close(0)
                $document = $null
            }
            if ((Get-FileHash -LiteralPath $entry.source -Algorithm SHA256).Hash -cne $before) {
                throw 'Исходник изменился во время преобразования. PDF не опубликован.'
            }
            if (![IO.File]::Exists($pdf) -or ([IO.FileInfo]::new($pdf)).Length -le 5) { throw 'Word не создал PDF.' }
            [IO.File]::Copy($pdf,$partial,$false)
            $partialOwned = $true
            [IO.File]::Move($partial,$entry.output)
            $partialOwned = $false
            $results.Add(@{ok=$true;name=$entry.pdf;source=$entry.name;output=$entry.output})
        } catch {
            $results.Add(@{ok=$false;source=$entry.name;error=$_.Exception.Message})
        } finally {
            if ($document) { try { $document.Close(0) } catch {} }
            foreach ($temporary in @($copy,$pdf)) {
                if ([IO.File]::Exists($temporary)) { [IO.File]::Delete($temporary) }
            }
            if ($partialOwned -and [IO.File]::Exists($partial)) { [IO.File]::Delete($partial) }
        }
    }
    Send-Event @{type='done';cancelled=(Test-Path -LiteralPath $cancelFile);results=$results.ToArray()}
} catch {
    Send-Event @{type='error';error=$_.Exception.Message}
    exit 1
} finally {
    if ($word) {
        if ($null -ne $updateLinks) { try { $word.Options.UpdateLinksAtOpen = $updateLinks } catch {} }
        $word.Quit(0)
        [void][Runtime.InteropServices.Marshal]::FinalReleaseComObject($word)
    }
}


