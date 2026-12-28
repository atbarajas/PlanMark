# Third-party software in PlanMark

PlanMark is licensed under the GPL-3.0 ([LICENSE](LICENSE)). It includes the following outside software,
each under its own license. All of these licenses allow PlanMark's use and work with the GPL-3.0.

| Software | Used for | License | License file |
|---|---|---|---|
| [PDF.js](https://github.com/mozilla/pdf.js) (Mozilla) | Reading and showing PDFs in the web app | Apache-2.0 | `vendor/LICENSE-pdfjs.txt` |
| [pdf-lib](https://github.com/Hopding/pdf-lib) | Writing PDFs | MIT | `vendor/LICENSE-pdf-lib.txt` |
| [fontkit](https://github.com/Hopding/fontkit) (@pdf-lib/fontkit) | Embedding fonts | MIT | `vendor/LICENSE-fontkit.txt` |
| [polygon-clipping](https://github.com/mfogel/polygon-clipping) | Shape math (union, cut-outs) | MIT | `vendor/LICENSE-polygon-clipping.txt` |
| [Tabler Icons](https://github.com/tabler/tabler-icons) | Generic interface icons (`src/icons.js`) | MIT | `vendor/LICENSE-tabler.txt` |
| [redcolumn](https://github.com/ColbyGallagher/redcolumn) | Parts adapted, listed in its NOTICE | Apache-2.0 | `vendor/LICENSE-redcolumn.txt`, `vendor/NOTICE-redcolumn.txt` |
| [nspell](https://github.com/wooorm/nspell) | Spell check for markup text | MIT | `vendor/LICENSE-nspell.txt` |
| en_US Hunspell dictionary ([SCOWL](http://wordlist.aspell.net/)) | The spell check word list | SCOWL license (BSD/MIT-style, free to use and share) | `vendor/dict/LICENSE-en_US.txt` |
| Arimo, Tinos and Cousine fonts (Google Fonts) | Fonts embedded in saved markups | SIL Open Font License 1.1 | `vendor/fonts/LICENSE-*.txt` |
| [PDFium](https://pdfium.googlesource.com/pdfium/) | Drawing and printing pages (Mac and Windows apps) | BSD-3-Clause, plus the open-source licenses of its bundled parts | `mac/vendor/LICENSE-pdfium.txt`, `win/LICENSE-pdfium.txt` |
| [bblanchon/pdfium-binaries](https://github.com/bblanchon/pdfium-binaries) | Ready-built PDFium for Windows (NuGet) | MIT packaging of PDFium | `win/LICENSE-pdfium.txt` |
| Microsoft WebView2 SDK (NuGet `Microsoft.Web.WebView2`) | Hosting the app window on Windows | Microsoft WebView2 SDK license (redistributable) | shipped by Microsoft with the package |
| System.Security.Cryptography.Pkcs (NuGet, .NET) | Digital signatures on Windows | MIT | shipped with the package |

The Mac app also uses Apple's own system frameworks (Cocoa, WebKit, Vision, Network), and the Windows app
uses .NET and Windows Forms, which are part of the operating system or its runtime and are not included
in this repository.
