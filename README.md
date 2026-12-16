<div align="center">

<p align="center">
  <img src="public/favicon.png" alt="wustite logo" width="120">
</p>

# Wustite web

[![License: GPL v3](https://shieldcn.dev/github/license/wustite-chess/wustite-web.svg)](LICENSE)

</div>

Play chess against [Wustite](https://github.com/wustite-chess/wustite) in your browser at **https://wustite-chess.github.io/wustite-web/**.

Wustite is a UCI chess engine written in Rust. Here it is compiled to WebAssembly and runs in a Web Worker on your own machine, on one thread, with no server. Syzygy tablebases are left out of the browser build.

## Running it locally

You need Node 24 or newer, Rust with the `wasm32-unknown-unknown` target, and `wasm-bindgen-cli` 0.2.130.

```sh
rustup target add wasm32-unknown-unknown
cargo install wasm-bindgen-cli --version 0.2.130 --locked
npm install
npm run engine
npm run dev
```

`npm run engine` compiles the engine to WebAssembly in `src/pkg`. The browser bindings aren't in the engine repo yet, so the script checks out the engine commit named in `engine/COMMIT` into `.engine/` and applies the patches in `engine/` before building. To build from your own engine checkout instead, set `WUSTITE_DIR` to its path.

Other scripts:

- `npm run build` builds the site into `dist/`
- `npm run openings` rebuilds `src/openings.json` from the opening lists in `data/`
- `python scripts/make-sounds.py` rebuilds the move sounds (needs numpy and ffmpeg)

Every push to `main` builds the engine and the site and publishes them to GitHub Pages.

## Credits

- [chessground](https://github.com/lichess-org/chessground) for the board and [chessops](https://github.com/niklasf/chessops) for the rules, both GPL-3.0
- Piece set cburnett by Colin M.L. Burnett, CC BY-SA 3.0, from chessground
- Opening names from [lichess-org/chess-openings](https://github.com/lichess-org/chess-openings), CC0
- IBM Plex Sans and IBM Plex Mono, SIL Open Font License, through Fontsource
- The move sounds were made for this project by `scripts/make-sounds.py`

## License

Wustite web is licensed under the [GNU General Public License v3.0](LICENSE), the same as the engine.
