# Third-party notices

Folio's original code and the original demonstration paper and recordings in this repository are licensed under the [MIT License](LICENSE). Keep third-party licenses and copyright notices when redistributing source, wheels, fonts, models, or a compiled application.

| Distributed material | Source and terms |
| --- | --- |
| PP-DocLayout-S ONNX weights | PaddlePaddle, Apache-2.0. The model card, conversion source and SHA-256 are recorded in [vendor/layout](vendor/layout/README.md). [License](vendor/layout/LICENSE). |
| ONNX Runtime Web | Microsoft, MIT. The build copies the [runtime license](vendor/layout/LICENSE-onnxruntime) alongside its WASM files. The distribution also includes [the third-party notices from the matching 1.23.2 release](vendor/layout/ThirdPartyNotices-onnxruntime.txt). |
| PDF.js and companion assets | Mozilla, Apache-2.0. The build copies the upstream license and the licenses distributed in the standard font, CMap and WASM directories. Liberation fonts carry the SIL Open Font License. [PDF.js](https://github.com/mozilla/pdf.js). |
| Flowcharts and diagrams | [dagre-d3-es](https://github.com/tbo47/dagre-es) and [Mermaid](https://github.com/mermaid-js/mermaid) use MIT. Mermaid's elkjs dependency offers EPL-2.0 or GPL-3.0-or-later. Retain the [elkjs license](https://github.com/kieler/elkjs/blob/master/LICENSE.md) when distributing its code. |
| PDF label font | Noto Sans SC, SIL Open Font License 1.1, Copyright 2014–2021 Adobe. Folio bundles a regular-weight instance and embeds subsets in label appearances. [License](vendor/fonts/OFL-NotoSansSC.txt), [source and build details](vendor/fonts/README.md). |
| Native PDF processing | [pypdf](https://github.com/py-pdf/pypdf) uses BSD-3-Clause. [ReportLab](https://www.reportlab.com/dev/opensource/) uses a BSD license. [pypdfium2 and PDFium](https://pypdfium2.readthedocs.io/en/stable/readme.html#licensing) include their own and bundled component notices in the distributed wheels. |
| Rust desktop service | Cargo.lock pins the Rust dependencies. The desktop bundle includes their license notices, PDFium licenses and the Noto Sans SC OFL. |
| macOS updates | [Sparkle](https://github.com/sparkle-project/Sparkle) and its bundled components carry their own notices. The [macOS build](desktop/macos/Scripts/build.sh) copies the SDK license to `Contents/Resources/Sparkle-LICENSE.txt`. |
| Model provider marks | [Lobe Icons](https://github.com/lobehub/lobe-icons), `@lobehub/icons-static-svg` 1.107.0, [MIT license](public/art/providers/LICENSE.txt). Provider names and marks belong to their respective owners. |
| UI and build tooling | Preserve the [shadcn license](vendor/shadcn-tailwind-4.13.0.LICENSE.md), [build plugin license](scripts/vite/sites-vite-plugin.LICENSE), and individual package notices. The JS dependency versions are recorded in package-lock.json. |
| BERT sample paper and text | Jacob Devlin, Ming-Wei Chang, Kenton Lee and Kristina Toutanova, NAACL 2019. The extracted text accompanies the PDF. [Paper and attribution](https://aclanthology.org/N19-1423/), [ACL copyright policy](https://aclanthology.org/faq/copyright/), [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/). |

The remaining sample entries link to their original publications. Papers imported into a library retain their authors' rights.
