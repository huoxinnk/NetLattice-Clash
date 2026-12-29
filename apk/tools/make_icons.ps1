<#
.SYNOPSIS
  Regenerates the launcher icon in apk/res from the project's source artwork.

.DESCRIPTION
  Source (read-only, never modified):
    launcher icon : research/icon-candidates/shortcut-full-noborder.png
                    (borderless, white background, full NetLattice Clash artwork)

  Output:
    res/mipmap-{mdpi,hdpi,xhdpi,xxhdpi,xxxhdpi}/ic_launcher.png  (48/72/96/144/192 px)

  If a source image is missing, an existing generated file is kept; if neither
  exists the script fails. This lets the apk/ folder build on its own.
#>
[CmdletBinding()]
param(
    [Parameter(Mandatory = $true)][string]$ProjectRoot,
    [Parameter(Mandatory = $true)][string]$ResDir
)

$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName System.Drawing

$launcherSource = Join-Path $ProjectRoot 'research\icon-candidates\shortcut-full-noborder.png'

$mipmapSizes = [ordered]@{
    'mdpi'    = 48
    'hdpi'    = 72
    'xhdpi'   = 96
    'xxhdpi'  = 144
    'xxxhdpi' = 192
}

function Resize-PngOnce {
    param(
        [Parameter(Mandatory = $true)][string]$Source,
        [Parameter(Mandatory = $true)][string]$Destination,
        [Parameter(Mandatory = $true)][int]$Size
    )
    $img = [System.Drawing.Image]::FromFile($Source)
    try {
        $bmp = New-Object System.Drawing.Bitmap($Size, $Size, [System.Drawing.Imaging.PixelFormat]::Format32bppArgb)
        $graphics = [System.Drawing.Graphics]::FromImage($bmp)
        $attributes = New-Object System.Drawing.Imaging.ImageAttributes
        try {
            $graphics.Clear([System.Drawing.Color]::Transparent)
            $graphics.CompositingMode = [System.Drawing.Drawing2D.CompositingMode]::SourceCopy
            $graphics.CompositingQuality = [System.Drawing.Drawing2D.CompositingQuality]::HighQuality
            $graphics.InterpolationMode = [System.Drawing.Drawing2D.InterpolationMode]::HighQualityBicubic
            $graphics.PixelOffsetMode = [System.Drawing.Drawing2D.PixelOffsetMode]::HighQuality
            $graphics.SmoothingMode = [System.Drawing.Drawing2D.SmoothingMode]::HighQuality
            $attributes.SetWrapMode([System.Drawing.Drawing2D.WrapMode]::TileFlipXY)
            $rect = New-Object System.Drawing.Rectangle(0, 0, $Size, $Size)
            $graphics.DrawImage($img, $rect, 0, 0, $img.Width, $img.Height, [System.Drawing.GraphicsUnit]::Pixel, $attributes)
        } finally {
            $attributes.Dispose()
            $graphics.Dispose()
        }
        try {
            $bmp.Save($Destination, [System.Drawing.Imaging.ImageFormat]::Png)
        } finally {
            $bmp.Dispose()
        }
    } finally {
        $img.Dispose()
    }
}

# Downscale in halving steps first so a 512px source keeps crisp edges at 48-96px.
function Resize-Png {
    param(
        [Parameter(Mandatory = $true)][string]$Source,
        [Parameter(Mandatory = $true)][string]$Destination,
        [Parameter(Mandatory = $true)][int]$Size
    )
    $img = [System.Drawing.Image]::FromFile($Source)
    try {
        $width = $img.Width
        $height = $img.Height
    } finally {
        $img.Dispose()
    }
    if ($width -ne $height) {
        throw "图标源文件必须是正方形：$Source（$width x $height）"
    }
    $tempFiles = New-Object 'System.Collections.Generic.List[string]'
    try {
        $stage = $Source
        $dimension = $width
        while ($dimension -gt ($Size * 2)) {
            $next = [int]($dimension / 2)
            $temp = Join-Path ([System.IO.Path]::GetTempPath()) ('nlclash-icon-' + [Guid]::NewGuid().ToString('N') + '.png')
            Resize-PngOnce -Source $stage -Destination $temp -Size $next
            $tempFiles.Add($temp)
            $stage = $temp
            $dimension = $next
        }
        Resize-PngOnce -Source $stage -Destination $Destination -Size $Size
    } finally {
        foreach ($temp in $tempFiles) {
            Remove-Item -LiteralPath $temp -Force -ErrorAction SilentlyContinue
        }
    }
}

Write-Host "icons: project root = $ProjectRoot"

# ---- default launcher / application icon ----------------------------------
$launcherTarget = Join-Path $ResDir 'mipmap-xxxhdpi\ic_launcher.png'
if (Test-Path -LiteralPath $launcherSource) {
    foreach ($density in $mipmapSizes.Keys) {
        $dir = Join-Path $ResDir "mipmap-$density"
        New-Item -ItemType Directory -Force -Path $dir | Out-Null
        $target = Join-Path $dir 'ic_launcher.png'
        Resize-Png -Source $launcherSource -Destination $target -Size $mipmapSizes[$density]
        Write-Host ("  launcher  {0,-8} {1,3}px  <- {2}" -f $density, $mipmapSizes[$density], $launcherSource)
    }
} elseif (Test-Path -LiteralPath $launcherTarget) {
    Write-Warning "launcher icon source missing ($launcherSource); keeping committed mipmaps"
} else {
    throw "launcher icon source missing and no committed mipmaps exist: $launcherSource"
}

Write-Host 'icons: done'
