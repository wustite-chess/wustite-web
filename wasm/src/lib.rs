//! WebAssembly bindings for running Wustite in a browser Web Worker.
//!
//! Search is single-threaded and always bounded by time or depth, because a
//! browser worker cannot receive a `stop` while it is searching.

use wasm_bindgen::prelude::*;
use wustite::Position;
use wustite::movegen::parse_move;
use wustite::search::{Heuristics, Params, SearchResult, SharedState, format_score, think};
use wustite::time::{GoParams, Instant, build_limits};
use wustite::tt::TranspositionTable;

/// A single-threaded engine instance that keeps its hash table between moves.
#[wasm_bindgen]
pub struct Engine {
    tt: TranspositionTable,
    heuristics: Vec<Box<Heuristics>>,
    last: SearchResult,
}

#[wasm_bindgen]
impl Engine {
    /// Create an engine with a transposition table of `hash_mb` MiB.
    #[wasm_bindgen(constructor)]
    pub fn new(hash_mb: usize) -> Engine {
        Engine {
            tt: TranspositionTable::new(hash_mb.max(1)),
            heuristics: vec![Heuristics::new()],
            last: SearchResult::default(),
        }
    }

    /// Forget everything learned in the previous game.
    #[wasm_bindgen(js_name = newGame)]
    pub fn new_game(&mut self) {
        self.tt.clear();
        self.heuristics[0].clear();
    }

    /// Return the best move in UCI notation for `fen` (or `"startpos"`) after
    /// the space-separated UCI `moves`.
    ///
    /// At least one of `movetime_ms` and `depth` must be non-zero.
    #[wasm_bindgen(js_name = bestMove)]
    pub fn best_move(
        &mut self,
        fen: &str,
        moves: &str,
        movetime_ms: u32,
        depth: i32,
    ) -> Result<String, JsError> {
        if movetime_ms == 0 && depth <= 0 {
            return Err(JsError::new("give a movetime or a depth"));
        }
        let mut position = if fen == "startpos" {
            Position::startpos()
        } else {
            Position::from_fen(fen).map_err(|e| JsError::new(&e.to_string()))?
        };
        let mut history = vec![position.hash()];
        for uci_move in moves.split_whitespace() {
            let chess_move = parse_move(&position, uci_move)
                .ok_or_else(|| JsError::new(&format!("illegal move {uci_move}")))?;
            position = position.make_move(chess_move);
            history.push(position.hash());
        }

        let go = GoParams {
            movetime: (movetime_ms > 0).then_some(u64::from(movetime_ms)),
            depth: (depth > 0).then_some(depth),
            ..GoParams::default()
        };
        let limits = build_limits(&go, position.side_to_move(), 0, Instant::now());
        self.tt.new_search();
        let result = think(
            &position,
            &history,
            &limits,
            &self.tt,
            &SharedState::new(),
            Params::default(),
            &mut self.heuristics,
            false,
        );
        if result.best_move.is_none() {
            return Err(JsError::new("no legal moves"));
        }
        let best = result.best_move.to_string();
        self.last = result;
        Ok(best)
    }

    /// Depth of the last completed iteration of the previous [`Engine::best_move`].
    #[wasm_bindgen(getter, js_name = lastDepth)]
    pub fn last_depth(&self) -> i32 {
        self.last.depth
    }

    /// Score of the previous search from the mover's side, as `"cp 23"` or `"mate 3"`.
    #[wasm_bindgen(getter, js_name = lastScore)]
    pub fn last_score(&self) -> String {
        format_score(self.last.score)
    }

    /// Nodes searched by the previous search.
    #[wasm_bindgen(getter, js_name = lastNodes)]
    pub fn last_nodes(&self) -> f64 {
        self.last.nodes as f64
    }
}
