import init, { Engine } from './pkg/wustite_web.js';

const ready = init().then(() => new Engine(32));

self.onmessage = async ({ data }) => {
  const engine = await ready;
  if (data.type === 'new-game') {
    engine.newGame();
    return;
  }
  try {
    const move = engine.bestMove(data.fen ?? 'startpos', data.moves.join(' '), data.movetime, 0);
    self.postMessage({ id: data.id, move, depth: engine.lastDepth, score: engine.lastScore, nodes: engine.lastNodes });
  } catch (error) {
    self.postMessage({ id: data.id, error: String(error) });
  }
};

ready.then(() => self.postMessage({ type: 'ready' }));
