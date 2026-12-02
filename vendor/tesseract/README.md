# Tesseract.js (OCR for receipts), served from this site

Copied unchanged from npm so the app loads no code from a CDN:

- `tesseract.min.js`, `worker.min.js` — tesseract.js 5.1.1 (`dist/`), Apache-2.0 (`LICENSE.md`)
- `core/tesseract-core-lstm.wasm.js`, `core/tesseract-core-simd-lstm.wasm.js` — tesseract.js-core 5.1.1, Apache-2.0 (`core/LICENSE`)
- `lang/por.traineddata.gz` — @tesseract.js-data/por 1.0.0, `4.0.0_best_int` model (Tesseract tessdata, Apache-2.0)

To update: `npm pack` the same packages and copy the same files. The app picks the SIMD core when the browser supports it.
