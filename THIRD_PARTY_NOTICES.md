# Third-Party Notices

This project incorporates open-source components licensed under their respective licenses. This document summarizes key third-party dependencies adopted across the TGrid workspace (`apps/desktop`, `apps/web`, `crates/tg-core`, `crates/tg-dsp`).

---

## Weak Copyleft Component (MPL-2.0)

### Symphonia (`symphonia`)
- **Version**: 0.5.x
- **License**: Mozilla Public License 2.0 (MPL-2.0)
- **Repository**: https://github.com/pdeljanov/Symphonia
- **Usage**: Native audio container probing and metadata duration extraction in `apps/desktop/src-tauri` (MP3, FLAC, OGG/Vorbis, AAC, MP4/M4A, PCM/WAV).
- **Notice**: `symphonia` is used unmodified as a library dependency. Under the terms of MPL-2.0 (a weak file-level copyleft license), modifications to MPL-2.0-covered source files must remain available under MPL-2.0, while larger works combining unmodified MPL-2.0 files may be distributed under their own license (MIT for TGrid). Full MPL-2.0 license text is available at https://www.mozilla.org/en-US/MPL/2.0/.

---

## Permissive Rust Crates (MIT / Apache-2.0 / ISC)

| Crate | License | Usage | Repository |
| --- | --- | --- | --- |
| `arboard` | MIT OR Apache-2.0 | Cross-platform system clipboard access (`apps/desktop/src-tauri`) | https://github.com/1Password/arboard |
| `tauri-plugin-opener` | MIT OR Apache-2.0 | OS file-manager reveal and external URL opening (`apps/desktop/src-tauri`) | https://github.com/tauri-apps/plugins-workspace |
| `tempfile` | MIT OR Apache-2.0 | Crash-safe atomic temporary file creation & persistence (`apps/desktop/src-tauri`) | https://github.com/Stebalien/tempfile |
| `hound` | Apache-2.0 | WAV container header & sample reader/writer (`crates/tg-dsp`, `apps/desktop/src-tauri`) | https://github.com/ruuda/hound |
| `crc32fast` | MIT OR Apache-2.0 | Fast CRC-32 checksum computation (`crates/tg-core`) | https://github.com/srijs/rust-crc32fast |
| `zip` | MIT | ZIP archive assembly (`crates/tg-core`) | https://github.com/zip-rs/zip2 |
| `rustfft` | MIT OR Apache-2.0 | Complex FFT computation (`crates/tg-core`, `crates/tg-dsp`) | https://github.com/ejmahler/RustFFT |
| `realfft` | MIT OR Apache-2.0 | Real-valued FFT optimization (`crates/tg-core`, `crates/tg-dsp`) | https://github.com/HEnquist/realfft |
| `encoding_rs` | (Apache-2.0 OR MIT) | Legacy CJK character encoding decoding (GB18030, Big5, Shift_JIS, EUC-KR) (`crates/tg-core`) | https://github.com/hsivonen/encoding_rs |
| `chardetng` | Apache-2.0 OR MIT | Heuristic character encoding detection (`crates/tg-core`) | https://github.com/hsivonen/chardetng |

---

## Permissive Web Packages (ISC / MIT)

| Package | License | Usage | Repository |
| --- | --- | --- | --- |
| `idb` | ISC | IndexedDB promise wrapper (`apps/web`) | https://github.com/jakearchibald/idb |
| `fflate` | MIT | High-performance DEFLATE/ZIP compression and decompression in browser (`apps/web`) | https://github.com/101arrowz/fflate |
