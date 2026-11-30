param(
  [string]$OutputDirectory = (Join-Path $PSScriptRoot '..\assets\tabbar'),
  [string[]]$IconNames = @()
)

Add-Type -AssemblyName System.Drawing

$fontPath = 'C:\Windows\Fonts\segmdl2.ttf'
if (-not (Test-Path -LiteralPath $fontPath)) {
  throw "Segoe MDL2 Assets font was not found: $fontPath"
}

$fontCollection = [System.Drawing.Text.PrivateFontCollection]::new()
$fontCollection.AddFontFile($fontPath)
$fontFamily = $fontCollection.Families[0]

$icons = [ordered]@{
  family = 0xE716
  recommend = 0xE80F
  menu = 0xE8FD
  history = 0xE81C
  settings = 0xE713
}

$states = [ordered]@{
  default = '#8D817B'
  selected = '#FF6B35'
}

New-Item -ItemType Directory -Force -Path $OutputDirectory | Out-Null

foreach ($icon in $icons.GetEnumerator()) {
  if ($IconNames.Count -gt 0 -and $icon.Key -notin $IconNames) { continue }
  foreach ($state in $states.GetEnumerator()) {
    $bitmap = [System.Drawing.Bitmap]::new(81, 81, [System.Drawing.Imaging.PixelFormat]::Format32bppArgb)
    $graphics = [System.Drawing.Graphics]::FromImage($bitmap)
    $font = [System.Drawing.Font]::new($fontFamily, 46, [System.Drawing.FontStyle]::Regular, [System.Drawing.GraphicsUnit]::Pixel)
    $brush = [System.Drawing.SolidBrush]::new([System.Drawing.ColorTranslator]::FromHtml($state.Value))
    try {
      $graphics.Clear([System.Drawing.Color]::Transparent)
      $graphics.SmoothingMode = [System.Drawing.Drawing2D.SmoothingMode]::AntiAlias
      $graphics.TextRenderingHint = [System.Drawing.Text.TextRenderingHint]::AntiAliasGridFit
      $glyph = [System.Char]::ConvertFromUtf32($icon.Value)
      $size = $graphics.MeasureString($glyph, $font)
      $x = (81 - $size.Width) / 2
      $y = (81 - $size.Height) / 2 - 1
      $graphics.DrawString($glyph, $font, $brush, $x, $y)
      $fileName = if ($state.Key -eq 'selected') {
        "$($icon.Key)-selected.png"
      } else {
        "$($icon.Key).png"
      }
      $outputPath = Join-Path $OutputDirectory $fileName
      $bitmap.Save($outputPath, [System.Drawing.Imaging.ImageFormat]::Png)
    } finally {
      $brush.Dispose()
      $font.Dispose()
      $graphics.Dispose()
      $bitmap.Dispose()
    }
  }
}

$fontCollection.Dispose()
