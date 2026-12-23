import { Chessground } from '@lichess-org/chessground';
import { Chess, castlingSide, normalizeMove } from 'chessops/chess';
import { chessgroundDests } from 'chessops/compat';
import { makeFen, parseFen } from 'chessops/fen';
import { parsePgn, startingPosition } from 'chessops/pgn';
import { makeSanAndPlay, parseSan } from 'chessops/san';
import { kingCastlesTo, makeSquare, parseSquare, parseUci, roleToChar } from 'chessops/util';
import '@lichess-org/chessground/assets/chessground.base.css';
import '@lichess-org/chessground/assets/chessground.cburnett.css';
import '@fontsource/ibm-plex-sans/latin-400.css';
import '@fontsource/ibm-plex-sans/latin-500.css';
import '@fontsource/ibm-plex-sans/latin-600.css';
import '@fontsource/ibm-plex-mono/latin-400.css';
import './figurines.css';
import './style.css';
import { playSound } from './sound.js';
import { enPassantSquares, positionProblem } from './positions.js';

const $ = (id) => document.getElementById(id);
const statusEl = $('status');
const movesEl = $('moves');
const graphEl = $('graph');
const tipEl = $('graph-tip');
const openingEl = $('opening');

let worker;
function spawnWorker() {
  worker?.terminate();
  engineReady = false;
  worker = new Worker(new URL('./engine.worker.js', import.meta.url), { type: 'module' });
  worker.onmessage = onWorkerMessage;
}

// Settings chosen before a game, and display toggles kept between visits
const settings = { color: 'white', clock: '5+3', mode: 'move', think: '1000', eclock: 'same', fen: null };
const prefs = { evalbar: true, graph: true, search: false, opening: true, notation: true, coords: true, sound: true, ...JSON.parse(localStorage.getItem('wustite-prefs') ?? '{}') };

// The game is a tree of moves. `next` is a node's main continuation; other children are variations.
let nodes = new Map();
let nextId = 0;
let root;
let cur; // the node on the board
let started = false;
let engineReady = false;
let thinking = false;
let searchId = 0;
let ended = null; // { by: 'time' | 'resign' | 'draw', loser }, for games that stop without a final position
let drawOffer = null; // { node, declined }: your last draw offer and the position it was made in
let clocks = null; // { white, black: ms left, spec: { white, black: { base, inc } | null }, running, since }
let engineError = null;
let watchdog;
let openings = null;
let startFen = null; // null is the standard start
let editing = false;

const newNode = (parent, fields = {}) => {
  const node = { id: nextId++, parent, children: [], next: null, ply: parent ? parent.ply + 1 : 0, ...fields };
  nodes.set(node.id, node);
  return node;
};

function reset(fen = null) {
  startFen = fen;
  if (started) cg.cancelPremove();
  nodes = new Map();
  root = newNode(null);
  cur = root;
  ended = null;
}

const engineColor = () => (settings.color === 'white' ? 'black' : 'white');
const pathTo = (node) => {
  const path = [];
  for (let n = node; n.parent; n = n.parent) path.unshift(n);
  return path;
};
const ucisTo = (node) => pathTo(node).map((n) => n.uci);
const mainEnd = () => {
  let n = root;
  while (n.next) n = n.next;
  return n;
};
const isMain = (node) => !node.parent || (node.parent.next === node && isMain(node.parent));
const mainLine = () => {
  const line = [];
  for (let n = root.next; n; n = n.next) line.push(n);
  return line;
};

const startPos = () => (startFen ? Chess.fromSetup(parseFen(startFen).unwrap()).unwrap() : Chess.default());

function positionAt(node) {
  const pos = startPos();
  for (const uci of ucisTo(node)) pos.play(normalizeMove(pos, parseUci(uci)));
  return pos;
}

const key = (pos) => makeFen(pos.toSetup()).split(' ').slice(0, 4).join(' ');

function resultAt(node) {
  if (ended && node === mainEnd()) {
    if (ended.by === 'draw') return 'Draw by agreement';
    if (ended.by === 'resign') return 'You resigned, Wustite wins';
    return ended.loser === settings.color ? 'You ran out of time, Wustite wins' : 'Wustite ran out of time, you win';
  }
  const pos = positionAt(node);
  const outcome = pos.outcome();
  if (outcome) {
    if (outcome.winner) return `Checkmate, ${outcome.winner === settings.color ? 'you win' : 'Wustite wins'}`;
    if (pos.isStalemate()) return 'Draw by stalemate';
    return 'Draw by insufficient material';
  }
  if (pos.halfmoves >= 100) return 'Draw by the 50-move rule';
  const replay = startPos();
  const seen = new Map([[key(replay), 1]]);
  for (const uci of ucisTo(node)) {
    replay.play(normalizeMove(replay, parseUci(uci)));
    const k = key(replay);
    seen.set(k, (seen.get(k) ?? 0) + 1);
    if (seen.get(k) >= 3) return 'Draw by threefold repetition';
  }
  return null;
}

// Adds a move below `parent`, or reuses the child that already has it
function addMove(parent, move, fields = {}) {
  const pos = positionAt(parent);
  const side = castlingSide(pos, move);
  const uci = side
    ? makeSquare(move.from) + makeSquare(kingCastlesTo(pos.turn, side))
    : makeSquare(move.from) + makeSquare(move.to) + (move.promotion ? roleToChar(move.promotion) : '');
  let child = parent.children.find((c) => c.uci === uci);
  if (!child) {
    const turn = pos.turn;
    child = newNode(parent, { uci, turn, san: makeSanAndPlay(pos, move) });
    parent.children.push(child);
  }
  Object.assign(child, fields);
  return child;
}

/* Clocks */

function parseClock(value, prefix = '') {
  if (!value) return null;
  const [min, inc] = value === 'custom' ? [Number($(`${prefix}custom-min`).value) || 1, Number($(`${prefix}custom-inc`).value) || 0] : value.split('+').map(Number);
  return { base: Math.max(0.25, min) * 60000, inc: Math.max(0, inc) * 1000 };
}

const thinkMs = () => (settings.think === 'custom' ? Math.max(50, Math.round((Number($('custom-think').value) || 1) * 1000)) : Number(settings.think));
const seconds = (ms) => `${Number((ms / 1000).toFixed(2))} s`;

const engineClock = () => (settings.mode !== 'game' ? null : settings.eclock === 'same' ? parseClock(settings.clock) : parseClock(settings.eclock, 'e'));
const hasClock = (color) => !!clocks?.spec[color];

function timeLeft(color) {
  if (!clocks) return Infinity;
  const spent = clocks.running === color ? performance.now() - clocks.since : 0;
  return clocks[color] - spent;
}

// Called whenever the side to move on the main line changes
function switchClock(moved) {
  if (!clocks) return;
  const now = performance.now();
  if (moved && clocks.running === moved) {
    clocks[moved] -= now - clocks.since;
    if (hasClock(moved)) clocks[moved] += clocks.spec[moved].inc;
  }
  const end = mainEnd();
  const turn = positionAt(end).turn;
  clocks.running = started && !ended && !resultAt(end) && hasClock(turn) ? turn : null;
  clocks.since = now;
}

const fmt = (ms) => {
  if (ms < 10000) return `0:0${(Math.max(0, ms) / 1000).toFixed(1)}`;
  const s = Math.ceil(ms / 1000);
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
};

// Stops the live game where it stands
function endGame(how) {
  if (clocks?.running) clocks[clocks.running] = Math.max(0, timeLeft(clocks.running));
  ended = how;
  searchId++;
  thinking = false;
  switchClock();
  render();
}

// Player rows: name, what they are doing, clock
function drawPlayers() {
  const end = mainEnd();
  const result = resultAt(end);
  const turn = positionAt(end).turn;
  const row = (el, color, say, fallback) => {
    const time = el.querySelector('time');
    time.textContent = hasClock(color) ? fmt(timeLeft(color)) : fallback;
    time.parentElement.hidden = !time.textContent;
    time.classList.toggle('none', !hasClock(color));
    el.querySelector('.say').textContent = say;
    el.classList.toggle('to-move', started && !result && turn === color);
    el.classList.toggle('low', hasClock(color) && timeLeft(color) < 20000);
  };
  const engineSay = engineError ? 'Engine error' : !engineReady ? 'Loading' : thinking ? 'Thinking' : drawOffer?.node === end && !result ? (drawOffer.declined ? 'Draw declined' : 'Considering') : '';
  $('row-engine').classList.toggle('busy', !engineError && (!engineReady || thinking));
  row($('row-you'), settings.color, '', '');
  row($('row-engine'), engineColor(), engineSay, seconds(thinkMs()));
}

// Lichess-style material: each side shows the pieces it is up, and the side ahead shows +points
const VALUES = { queen: 9, rook: 5, bishop: 3, knight: 3, pawn: 1 };
function drawMaterial(pos) {
  const up = (color, role) => pos.board.pieces(color, role).size() - pos.board.pieces(color === 'white' ? 'black' : 'white', role).size();
  for (const [id, color] of [['row-you', settings.color], ['row-engine', engineColor()]]) {
    const figs = Object.keys(VALUES).flatMap((role) =>
      Array.from({ length: Math.max(0, up(color, role)) }, () => {
        const fig = document.createElement('i');
        fig.className = `fig ${roleToChar(role)}`;
        return fig;
      }),
    );
    const points = Object.entries(VALUES).reduce((sum, [role, v]) => sum + v * up(color, role), 0);
    const el = document.querySelector(`#${id} .material`);
    el.replaceChildren(...figs);
    if (points > 0) el.append(Object.assign(document.createElement('span'), { textContent: `+${points}` }));
  }
}

// Braille spinner while Wustite loads or thinks
const SPIN = '⠋⠙⠹⠸⠼⠴⠦⠧⠇⠏';
let spinFrame = 0;
setInterval(() => {
  if (engineReady && !thinking) return;
  spinFrame = (spinFrame + 1) % SPIN.length;
  document.querySelector('#row-engine .spinner').textContent = SPIN[spinFrame];
}, 80);

setInterval(() => {
  if (!clocks?.running) return;
  if (timeLeft(clocks.running) <= 0) {
    endGame({ by: 'time', loser: clocks.running });
  }
  drawPlayers();
}, 100);

/* Board */

const cg = Chessground($('board'), {
  movable: { free: false, showDests: true, events: { after: onBoardMove } },
  premovable: { enabled: true },
  coordinates: true,
  animation: { duration: 150 },
  events: { change: () => editing && drawEditor() },
});

function canMoveAt(node) {
  if (!started) return engineReady && positionAt(node).turn === settings.color;
  if (!engineReady) return false;
  if (node !== mainEnd() || resultAt(node)) return true; // exploring or analysing
  return !thinking && positionAt(node).turn === settings.color;
}

function onBoardMove(orig, dest, meta) {
  if (editing) return;
  const pos = positionAt(cur);
  if (!started) startGame(); // moving a piece on the setup screen starts the game with those settings
  const from = parseSquare(orig);
  const to = parseSquare(dest);
  const piece = pos.board.get(from);
  if (piece?.role === 'pawn' && (dest[1] === '8' || dest[1] === '1')) {
    if (meta?.premove) return userMove(normalizeMove(pos, { from, to, promotion: 'queen' }));
    choosePromotion(dest, pos.turn).then((role) => {
      if (role) userMove(normalizeMove(pos, { from, to, promotion: role }));
      else render();
    });
    return;
  }
  userMove(normalizeMove(pos, { from, to }));
}

function userMove(move) {
  // Your move in an earlier position, on your turn, takes the game back to there
  if (cur !== mainEnd() && !thinking && !ended && positionAt(cur).turn === settings.color) makeMain(cur);
  const parent = cur;
  const gameMove = parent === mainEnd() && !resultAt(parent);
  const child = addMove(parent, move);
  if (gameMove) {
    parent.next = child;
    child.next = null; // replaying a taken-back move: its old continuation stays as a variation
  } else if (parent !== mainEnd()) parent.next ??= child;
  cur = child;
  if (prefs.sound) playSound(child.san, true);
  if (gameMove) {
    switchClock(child.turn);
    engineMove();
  }
  render();
}

function choosePromotion(dest, color) {
  return new Promise((resolve) => {
    const overlay = document.createElement('div');
    overlay.className = 'promotion cg-wrap';
    const file = dest.charCodeAt(0) - 97;
    const column = settings.color === 'white' ? file : 7 - file;
    const fromTop = color === settings.color;
    const finish = (role) => {
      overlay.remove();
      resolve(role);
    };
    ['queen', 'knight', 'rook', 'bishop'].forEach((role, i) => {
      const button = document.createElement('button');
      button.type = 'button';
      button.setAttribute('aria-label', `Promote to ${role}`);
      button.style.left = `${column * 12.5}%`;
      button.style.top = `${(fromTop ? i : 7 - i) * 12.5}%`;
      const piece = document.createElement('piece');
      piece.className = `${role} ${color}`;
      button.append(piece);
      button.addEventListener('click', (event) => {
        event.stopPropagation();
        finish(role);
      });
      overlay.append(button);
    });
    overlay.addEventListener('click', () => finish(null));
    document.querySelector('.board-wrap').append(overlay);
  });
}

const closePromotion = () => document.querySelector('.promotion')?.click();

/* Engine */

function engineMove() {
  const end = mainEnd();
  if (!started || !engineReady || resultAt(end) || positionAt(end).turn === settings.color) return;
  let movetime = thinkMs();
  if (hasClock(engineColor())) {
    // Whole-game time: a slice of what is left plus most of the increment
    const left = timeLeft(engineColor());
    movetime = Math.max(50, Math.min(left / 2, left / 30 + clocks.spec[engineColor()].inc * 0.75));
  }
  thinking = true;
  engineError = null;
  const id = ++searchId;
  const job = { fen: startFen ?? undefined, moves: ucisTo(end) };
  // A short search first scores your move for the eval bar, then the real search picks Wustite's reply
  const quick = Math.max(10, Math.min(150, movetime / 5));
  if (end !== root) worker.postMessage({ ...job, id: -id, movetime: Math.round(quick) });
  worker.postMessage({ ...job, id, movetime: Math.round(end !== root ? movetime - quick : movetime) });
  // Every search has a time limit, so a reply that never comes means the worker died: restart it
  clearTimeout(watchdog);
  watchdog = setTimeout(() => {
    if (!thinking || id !== searchId) return;
    thinking = false;
    spawnWorker();
    render();
  }, movetime + 15000);
}

// Engine scores are from the side to move (Wustite); shown from White's side like Lichess
function whiteEval(score, mover) {
  if (!score) return undefined;
  const [kind, raw] = score.split(' ');
  const value = Number(raw) * (mover === 'white' ? 1 : -1);
  return kind === 'mate' ? { mate: value } : { cp: value };
}

// Wustite takes a draw when it is a pawn or more down, or when a long or simplified game is level
function answerDraw(data) {
  const end = mainEnd();
  if (drawOffer?.node !== end || ended) return;
  const pos = positionAt(end);
  const score = evalPawns(whiteEval(data.score, pos.turn)) * (engineColor() === 'white' ? 1 : -1);
  const late = end.ply >= 40 || pos.board.occupied.size() <= 12;
  if (!data.error && (score <= -1 || (late && score <= 0.2))) return endGame({ by: 'draw' });
  drawOffer.declined = true;
  render();
}

function onWorkerMessage({ data }) {
  if (data.type === 'ready') {
    engineReady = true;
    engineMove();
    render();
    return;
  }
  if (data.id === `draw-${searchId}`) return answerDraw(data);
  if (data.id === -searchId) {
    const end = mainEnd();
    if (!data.error && !end.eval) Object.assign(end, { eval: whiteEval(data.score, positionAt(end).turn), depth: data.depth, nodes: data.nodes });
    render();
    return;
  }
  if (data.id !== searchId) return;
  thinking = false;
  clearTimeout(watchdog);
  if (data.error) {
    engineError = data.error;
    console.error('Wustite:', data.error);
    render();
    return;
  }
  const end = mainEnd();
  const pos = positionAt(end);
  const child = addMove(end, normalizeMove(pos, parseUci(data.move)), {
    eval: whiteEval(data.score, pos.turn),
    depth: data.depth,
    nodes: data.nodes,
  });
  end.next = child;
  child.next = null;
  if (cur === end) cur = child;
  if (prefs.sound) playSound(child.san, false);
  switchClock(child.turn);
  render();
  if (cur === child) cg.playPremove();
}

/* Sidebar */

const evalText = (e) => (!e ? '–' : e.mate !== undefined ? `#${e.mate}` : `${e.cp >= 0 ? '+' : ''}${(e.cp / 100).toFixed(2)}`);
const evalPawns = (e) => (!e ? 0 : e.mate !== undefined ? Math.sign(e.mate) * 10 : e.cp / 100);
const lastEval = (node) => {
  for (let n = node; n; n = n.parent) if (n.eval) return n;
  return null;
};

function figurine(node) {
  const s = document.createElement('button');
  s.type = 'button';
  s.className = 'mv';
  s.dataset.id = node.id;
  s.classList.toggle('current', node === cur);
  // Piece letters become figurines, for the moving piece and for a promotion
  for (const part of node.san.split(/([KQRBN])/)) {
    if (!/[KQRBN]/.test(part)) {
      s.append(part);
      continue;
    }
    const fig = document.createElement('i');
    fig.className = `fig ${part.toLowerCase()}`;
    fig.setAttribute('aria-hidden', 'true');
    s.append(fig);
  }
  s.setAttribute('aria-label', node.san);
  return s;
}

// Move numbers count from the starting position's full-move number
const moveNo = (node) => {
  const start = startFen ? parseFen(startFen).unwrap() : null;
  const offset = start ? (start.fullmoves - 1) * 2 + (start.turn === 'black' ? 1 : 0) : 0;
  return Math.ceil((node.ply + offset) / 2);
};

// One variation inline: 12… ♘f6 13. e5 (13. d4 d5) ♘d5
function variation(first) {
  const span = document.createElement('span');
  span.className = 'var';
  let needNo = true;
  for (let n = first; n; n = n.next ?? n.children[0]) {
    if (n.turn === 'white') span.append(`${moveNo(n)}. `);
    else if (needNo) span.append(`${moveNo(n)}… `);
    span.append(figurine(n), ' ');
    needNo = false;
    if (n === first) continue;
    for (const alt of n.parent.children.filter((c) => c !== n)) {
      span.append('(', variation(alt), ') ');
      needNo = true;
    }
  }
  return span;
}

const SHEET_ROWS = 12;

function renderSheet() {
  const rows = [];
  let row = null;
  const newRow = (n) => {
    row = document.createElement('div');
    row.className = 'row';
    row.setAttribute('role', 'listitem');
    const num = document.createElement('span');
    num.className = 'num';
    num.textContent = `${n}.`;
    row.append(num);
    rows.push(row);
  };
  const filler = () => {
    const s = document.createElement('span');
    s.className = 'mv gap';
    s.textContent = '…';
    return s;
  };
  for (const node of mainLine()) {
    if (node.turn === 'white') newRow(moveNo(node));
    else if (!row || row.children.length === 3) {
      newRow(moveNo(node));
      row.append(filler());
    }
    row.append(figurine(node));
    const alts = node.parent.children.filter((c) => c !== node);
    if (alts.length) {
      if (node.turn === 'white') row.append(filler());
      const box = document.createElement('div');
      box.className = 'vars';
      for (const alt of alts) box.append(variation(alt));
      rows.push(box);
      row = null;
    }
  }
  const tail = mainEnd().children;
  if (tail.length) {
    const box = document.createElement('div');
    box.className = 'vars';
    for (const alt of tail) box.append(variation(alt));
    rows.push(box);
  }
  const result = resultAt(mainEnd());
  if (result) {
    const line = document.createElement('div');
    line.className = 'result';
    line.textContent = `${pgnResult()}  ${result}`;
    rows.push(line);
  }
  const used = rows.filter((r) => r.className === 'row').length;
  const last = rows.length;
  const end = mainEnd();
  let no = end === root ? moveNo({ ply: 1 }) : moveNo(end) + 1;
  for (let i = used; i < SHEET_ROWS; i++) {
    newRow(no++);
    row.classList.add('blank');
  }
  movesEl.replaceChildren(...rows);
  // A finished game shows its result line, which sits below the last move
  const current = (cur === end && movesEl.querySelector('.result')) || (movesEl.querySelector('.current') ?? rows[last - 1]);
  if (current) {
    const top = current.offsetTop;
    if (top < movesEl.scrollTop || top + current.offsetHeight > movesEl.scrollTop + movesEl.clientHeight) {
      movesEl.scrollTop = Math.max(0, top + (current.offsetHeight - movesEl.clientHeight) / 2);
    }
  }
}

// Eval over the main line, clamped to ±4 pawns, White up
const GRAPH = { w: 280, h: 48 };
const graphX = (ply, span) => (ply / span) * GRAPH.w;
const graphY = (v) => GRAPH.h / 2 - (Math.max(-4, Math.min(4, v)) / 4) * (GRAPH.h / 2 - 3);

function drawGraph() {
  const points = mainLine().filter((n) => n.eval);
  const span = Math.max(mainEnd().ply, 40);
  const pts = points.map((n) => [graphX(n.ply, span), graphY(evalPawns(n.eval))]);
  const markNode = lastEval(cur);
  const mark = markNode && isMain(markNode) ? [graphX(markNode.ply, span), graphY(evalPawns(markNode.eval))] : null;
  graphEl.innerHTML =
    `<line class="axis" x1="0" y1="${GRAPH.h / 2}" x2="${GRAPH.w}" y2="${GRAPH.h / 2}" />` +
    (pts.length > 1 ? `<polyline class="eval" points="${pts.map((p) => p.map((v) => v.toFixed(1)).join(',')).join(' ')}" />` : '') +
    (mark ? `<circle class="now" cx="${mark[0].toFixed(1)}" cy="${mark[1].toFixed(1)}" r="3" />` : '') +
    `<line class="hover" x1="0" y1="0" x2="0" y2="${GRAPH.h}" visibility="hidden" />`;
}

function graphNodeAt(event) {
  const points = mainLine().filter((n) => n.eval);
  if (!points.length) return null;
  const rect = graphEl.getBoundingClientRect();
  const span = Math.max(mainEnd().ply, 40);
  const ply = ((event.clientX - rect.left) / rect.width) * span;
  return points.reduce((a, b) => (Math.abs(b.ply - ply) < Math.abs(a.ply - ply) ? b : a));
}

graphEl.addEventListener('pointermove', (event) => {
  const node = graphNodeAt(event);
  const hover = graphEl.querySelector('.hover');
  if (!node) return;
  const x = graphX(node.ply, Math.max(mainEnd().ply, 40));
  hover.setAttribute('x1', x);
  hover.setAttribute('x2', x);
  hover.setAttribute('visibility', 'visible');
  tipEl.hidden = false;
  tipEl.replaceChildren(`${moveNo(node)}${node.turn === 'white' ? '.' : '…'} `, figurine(node), `  ${evalText(node.eval)}`);
  const left = (x / GRAPH.w) * graphEl.clientWidth;
  tipEl.style.left = `${Math.min(Math.max(left, 40), graphEl.clientWidth - 40)}px`;
});
graphEl.addEventListener('pointerleave', () => {
  tipEl.hidden = true;
  graphEl.querySelector('.hover')?.setAttribute('visibility', 'hidden');
});
graphEl.addEventListener('click', (event) => {
  const node = graphNodeAt(event);
  if (node) go(node);
});

function drawOpening() {
  openingEl.hidden = !!startFen;
  if (!prefs.opening || !started || startFen) return;
  if (!openings) {
    import('./openings.json').then((m) => {
      openings = m.default;
      drawOpening();
    });
    return;
  }
  let name = null;
  const pos = Chess.default();
  for (const uci of ucisTo(cur)) {
    pos.play(normalizeMove(pos, parseUci(uci)));
    name = openings[key(pos)] ?? name;
  }
  openingEl.textContent = name ?? 'Starting position';
  // Lichess opening pages use the name without the ECO code, accents or punctuation
  const slug = name
    ?.replace(/^[A-E]\d\d /, '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/\s+/g, '_')
    .replace(/[^\w-]+/g, '');
  if (slug) openingEl.href = `https://lichess.org/opening/${slug}`;
  else openingEl.removeAttribute('href');
}

function render() {
  for (const [name, on] of Object.entries(prefs)) {
    document.body.classList.toggle(`hide-${name}`, !on);
    const box = document.querySelector(`[data-pref="${name}"]`);
    if (box) box.checked = on;
  }
  document.body.classList.toggle('editing', editing);
  $('editor').hidden = !editing;
  $('setup').hidden = started || editing;
  $('game').hidden = !started;
  if (editing) return drawEditor();

  const pos = positionAt(cur);
  const end = mainEnd();
  const movable = canMoveAt(cur);
  cg.set({
    fen: makeFen(pos.toSetup()),
    orientation: settings.color,
    turnColor: pos.turn,
    lastMove: cur.uci ? [cur.uci.slice(0, 2), cur.uci.slice(2, 4)] : undefined,
    check: pos.isCheck() ? pos.turn : false,
    // While Wustite thinks on the live position you can queue a premove
    movable:
      cur === end && thinking
        ? { color: settings.color, dests: new Map() }
        : { color: movable ? pos.turn : undefined, dests: movable ? chessgroundDests(pos) : new Map() },
  });

  document.body.classList.toggle('pre', !started);

  const result = resultAt(end);
  statusEl.textContent = !engineReady ? 'Loading engine' : result ?? (thinking ? 'Wustite is thinking' : drawOffer?.node === end && drawOffer.declined ? 'Wustite declined the draw' : 'Your move');

  const shown = lastEval(cur);
  $('depth').textContent = shown?.depth ?? '–';
  $('eval').textContent = evalText(shown?.eval);
  $('nodes').textContent = shown?.nodes === undefined ? '–' : Intl.NumberFormat('en', { notation: 'compact' }).format(shown.nodes);

  // Eval bar: White's share. Only a found mate fills it; otherwise it stops at 5% and 95%
  const mated = pos.isCheckmate() ? pos.turn : null;
  const e = mated ? { mate: mated === 'white' ? -0 : 0, over: true } : shown?.eval;
  const drawn = !!resultAt(cur)?.startsWith('Draw');
  const white = drawn ? 50 : mated ? (mated === 'white' ? 0 : 100) : e?.mate !== undefined ? (e.mate > 0 ? 100 : 0) : 50 + 45 * Math.tanh(evalPawns(e) / 3);
  const bar = $('evalbar');
  bar.querySelector('.white').style.height = `${white}%`;
  bar.classList.toggle('flipped', settings.color === 'black');
  const score = bar.querySelector('.score');
  bar.classList.toggle('drawn', drawn);
  score.textContent = drawn ? '½' : !e ? '' : e.over ? (mated === 'white' ? '0-1' : '1-0') : e.mate !== undefined ? `M${Math.abs(e.mate)}` : (Math.abs(e.cp) >= 1000 ? Math.round(Math.abs(e.cp) / 100) : Math.abs(e.cp / 100).toFixed(1));
  score.classList.toggle('on-white', white >= 50);
  bar.dataset.tip = drawn ? 'Draw' : !e ? '' : e.over ? (mated === 'white' ? 'Black wins' : 'White wins') : `${evalText(e)}${shown?.depth ? `  depth ${shown.depth}` : ''}`;
  if (!$('bar-tip').hidden) $('bar-tip').textContent = bar.dataset.tip || '–';

  // FEN and PGN boxes follow the board unless you are typing in them
  if (document.activeElement !== $('fen')) $('fen').value = makeFen(pos.toSetup());
  if (document.activeElement !== $('pgn')) $('pgn').value = makePgn().split('\n\n')[1].trim(); // moves only; copy and download add the tags

  renderSheet();
  drawGraph();
  drawOpening();
  drawMaterial(pos);
  drawPlayers();

  const away = cur !== end;
  $('to-game').hidden = !away;
  $('play-here').hidden = !away || thinking || !!ended;
  $('first').disabled = $('prev').disabled = cur === root;
  $('last').disabled = $('next').disabled = !(cur.next ?? cur.children[0]);
  const back = positionAt(end).turn === settings.color ? 2 : 1;
  $('takeback').disabled = thinking || !!ended || end.ply < back;
  $('resign').disabled = !!result;
  $('draw').disabled = !!result || !engineReady || thinking || drawOffer?.node === end;
}

/* Navigation and game actions */

function go(node) {
  if (!node) return;
  closePromotion();
  cg.cancelPremove();
  cur = node;
  render();
}

movesEl.addEventListener('click', (event) => {
  const id = event.target.closest('.mv[data-id]')?.dataset.id;
  if (id !== undefined) go(nodes.get(Number(id)));
});
// End of the line being viewed, following variations like the down arrow
function goLineEnd() {
  let n = cur;
  while (n.next ?? n.children[0]) n = n.next ?? n.children[0];
  go(n);
}
$('first').addEventListener('click', () => go(root));
$('last').addEventListener('click', goLineEnd);
$('prev').addEventListener('click', () => go(cur.parent));
$('next').addEventListener('click', () => go(cur.next ?? cur.children[0]));
$('to-game').addEventListener('click', () => go(mainEnd()));

// Makes the line to `node` the game; the moves after it stay as a variation
function makeMain(node) {
  for (const n of pathTo(node)) n.parent.next = n;
  node.next = null;
  ended = null;
}

// Makes the line to the current position the game, then lets Wustite answer
function playHere() {
  makeMain(cur);
  searchId++;
  thinking = false;
  switchClock();
  engineMove();
  render();
}
$('play-here').addEventListener('click', playHere);

// Removes `node` and everything after it
function deleteFrom(node) {
  const parent = node.parent;
  const main = isMain(node);
  parent.children = parent.children.filter((c) => c !== node);
  // On the game line this works like a takeback to `parent`; in a variation the next sideline moves up
  if (parent.next === node) parent.next = main ? null : (parent.children[0] ?? null);
  const drop = (n) => {
    nodes.delete(n.id);
    n.children.forEach(drop);
  };
  drop(node);
  if (main) {
    cg.cancelPremove();
    ended = null;
    searchId++;
    thinking = false;
    switchClock();
    engineMove();
  }
  if (!nodes.has(cur.id)) go(parent);
  else render();
}

// Right-click a move for tools
const icon = (body) => `<svg class="ic" viewBox="0 0 24 24" width="16" height="16" aria-hidden="true">${body}</svg>`;
const ICONS = { play: icon('<path d="M7 4l13 8-13 8z" />'), trash: icon('<path d="M3 6h18M19 6v14a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V6M8 6V4a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2M10 11v6M14 11v6" />') };
const ctxMenu = Object.assign(document.createElement('div'), { className: 'menu context', hidden: true });
ctxMenu.setAttribute('role', 'menu');
document.body.append(ctxMenu);
const closeCtx = () => (ctxMenu.hidden = true);

movesEl.addEventListener('contextmenu', (event) => {
  const button = event.target.closest('.mv[data-id]');
  const node = button && nodes.get(Number(button.dataset.id));
  if (!node) return;
  event.preventDefault();
  const main = isMain(node);
  let first = node; // where this variation leaves its parent line
  while (!main && first.parent.next === first) first = first.parent;
  const items = [
    ['Play from here', node !== mainEnd(), () => (go(node), playHere()), ICONS.play],
    ['Delete from here', main || node !== first, () => deleteFrom(node), ICONS.trash, 'danger'],
    ['Delete variation', !main, () => deleteFrom(first), ICONS.trash, 'danger'],
  ];
  ctxMenu.replaceChildren(
    ...items
      .filter(([, show]) => show)
      .map(([label, , act, icon, kind]) => {
        const b = Object.assign(document.createElement('button'), { type: 'button', className: kind ?? '' });
        b.innerHTML = icon;
        b.append(label);
        b.setAttribute('role', 'menuitem');
        b.addEventListener('click', () => {
          closeCtx();
          act();
        });
        return b;
      }),
  );
  ctxMenu.hidden = false;
  // The keyboard menu key reports no pointer position, so fall back to the move itself
  const r = button.getBoundingClientRect();
  const x = event.clientX || r.left;
  const y = event.clientY || r.bottom;
  ctxMenu.style.left = `${Math.min(x, innerWidth - ctxMenu.offsetWidth - 8)}px`;
  ctxMenu.style.top = `${Math.min(y, innerHeight - ctxMenu.offsetHeight - 8)}px`;
  ctxMenu.querySelector('button').focus();
});
document.addEventListener('pointerdown', (event) => {
  if (!ctxMenu.contains(event.target)) closeCtx();
});
document.addEventListener('keydown', (event) => event.key === 'Escape' && closeCtx());
movesEl.addEventListener('scroll', closeCtx);
window.addEventListener('blur', closeCtx);

document.addEventListener('keydown', (event) => {
  if (!started || event.target.closest('input, select, textarea')) return;
  if (event.key === 'ArrowLeft') go(cur.parent);
  else if (event.key === 'ArrowRight') go(cur.next ?? cur.children[0]);
  else if (event.key === 'Home' || event.key === 'ArrowUp') go(root);
  else if (event.key === 'End') go(mainEnd());
  else if (event.key === 'ArrowDown') goLineEnd();
  else return;
  event.preventDefault();
});

function takeBack() {
  closePromotion();
  cg.cancelPremove();
  let end = mainEnd();
  const back = positionAt(end).turn === settings.color ? 2 : 1;
  for (let i = 0; i < back && end.parent; i++) end = end.parent;
  end.next = null; // the taken-back moves stay in the sheet as a variation
  cur = end;
  switchClock();
  render();
}

function startGame(fen = settings.fen) {
  if (editing) closeEditor();
  if (engineError) {
    engineError = null;
    spawnWorker();
  }
  reset(fen);
  const spec = { [settings.color]: parseClock(settings.clock), [engineColor()]: engineClock() };
  clocks = spec.white || spec.black ? { white: spec.white?.base ?? 0, black: spec.black?.base ?? 0, spec, running: null, since: 0 } : null;
  started = true;
  thinking = false;
  searchId++;
  worker.postMessage({ type: 'new-game' });
  switchClock();
  engineMove();
  render();
}

function toSetup() {
  closePromotion();
  searchId++;
  thinking = false;
  started = false;
  clocks = null;
  reset(settings.fen);
  render();
}

// Setup choices
function pick(attr, value) {
  document.querySelectorAll(`[data-${attr}]`).forEach((b) => b.setAttribute('aria-pressed', String(b.dataset[attr] === value)));
}

function syncSetup() {
  if (!settings.clock && settings.eclock === 'same') settings.eclock = '5+3';
  pick('color', settings.color);
  pick('clock', settings.clock);
  pick('mode', settings.mode);
  pick('think', settings.think);
  pick('eclock', settings.eclock);
  const game = settings.mode === 'game';
  document.querySelector('[data-eclock="same"]').disabled = !settings.clock;
  $('clock-custom').hidden = settings.clock !== 'custom';
  $('think-move').hidden = game;
  $('think-custom').hidden = game || settings.think !== 'custom';
  $('think-game').hidden = !game;
  $('eclock-custom').hidden = !game || settings.eclock !== 'custom';
  render();
}

document.querySelectorAll('[data-color]').forEach((b) =>
  b.addEventListener('click', () => {
    settings.color = b.dataset.color;
    syncSetup();
  }),
);
document.querySelectorAll('[data-clock]').forEach((b) =>
  b.addEventListener('click', () => {
    settings.clock = b.dataset.clock;
    syncSetup();
  }),
);
for (const attr of ['mode', 'eclock']) {
  document.querySelectorAll(`[data-${attr}]`).forEach((b) =>
    b.addEventListener('click', () => {
      settings[attr] = b.dataset[attr];
      syncSetup();
    }),
  );
}
document.querySelectorAll('[data-think]').forEach((b) =>
  b.addEventListener('click', () => {
    settings.think = b.dataset.think;
    syncSetup();
  }),
);
$('start').addEventListener('click', () => startGame());
$('new-game').addEventListener('click', toSetup);
['custom-min', 'custom-inc', 'custom-think', 'ecustom-min', 'ecustom-inc'].forEach((id) => $(id).addEventListener('input', syncSetup));
$('takeback').addEventListener('click', takeBack);

// Draw and resign ask first; the answer only counts if the game is still going
const confirmEl = $('confirm');
let onConfirm;
function ask(question, label, act) {
  $('confirm-text').textContent = question;
  $('confirm-yes').textContent = label;
  onConfirm = act;
  confirmEl.returnValue = '';
  confirmEl.showModal();
}
confirmEl.addEventListener('close', () => confirmEl.returnValue === 'yes' && started && !resultAt(mainEnd()) && onConfirm());
$('resign').addEventListener('click', () => ask('Resign this game?', 'Resign', () => endGame({ by: 'resign', loser: settings.color })));
$('draw').addEventListener('click', () =>
  ask('Offer Wustite a draw?', 'Offer draw', () => {
    if (thinking) return;
    drawOffer = { node: mainEnd() };
    worker.postMessage({ fen: startFen ?? undefined, moves: ucisTo(mainEnd()), id: `draw-${++searchId}`, movetime: 500 });
    render();
  }),
);

/* Board editor */

const START_FEN = makeFen(Chess.default().toSetup());
const castleBoxes = [...document.querySelectorAll('[data-castle]')];
let tool = ''; // '' drags pieces around, 'bin' removes them, 'white queen' places one
let editTurn = 'w';
let editEp = '-'; // the square a pawn just skipped, or '-'

const toolPiece = (name) => {
  const [color, role] = name.split(' ');
  return role && { color, role };
};
const editedFen = () => {
  const rights = castleBoxes.filter((b) => b.checked && !b.disabled).map((b) => b.dataset.castle);
  return `${cg.getFen()} ${editTurn} ${rights.join('') || '-'} ${editEp} 0 1`;
};

function openEditor(fen) {
  const [, turn = 'w', rights = '-', ep = '-'] = fen.split(/\s+/);
  editing = true;
  editTurn = turn;
  editEp = ep;
  castleBoxes.forEach((b) => (b.checked = rights.includes(b.dataset.castle)));
  cg.set({
    fen,
    lastMove: undefined,
    check: false,
    autoCastle: false,
    movable: { free: true, color: 'both', dests: undefined },
    premovable: { enabled: false },
    draggable: { deleteOnDropOff: true },
    highlight: { lastMove: false },
  });
  render();
}

function closeEditor() {
  editing = false;
  cg.cancelMove();
  cg.set({ autoCastle: true, movable: { free: false }, premovable: { enabled: true }, draggable: { deleteOnDropOff: false }, highlight: { lastMove: true } });
}

function drawEditor() {
  const has = (square, color, role) => {
    const piece = cg.state.pieces.get(square);
    return piece?.color === color && piece.role === role;
  };
  for (const box of castleBoxes) {
    const right = box.dataset.castle;
    const [color, rank] = right < 'a' ? ['white', 1] : ['black', 8];
    box.disabled = !has(`e${rank}`, color, 'king') || !has(`${right.toLowerCase() === 'k' ? 'h' : 'a'}${rank}`, color, 'rook');
  }
  const squares = ['-', ...enPassantSquares(editedFen())];
  if (!squares.includes(editEp)) editEp = '-';
  $('en-passant').replaceChildren(...squares.map((square) => new Option(square === '-' ? 'None' : square, square, false, square === editEp)));
  $('en-passant').disabled = squares.length === 1;
  pick('tool', tool);
  pick('turn', editTurn);
  const problem = positionProblem(editedFen());
  $('edit-problem').textContent = problem;
  $('edit-done').disabled = !!problem;
  if (document.activeElement !== $('fen')) $('fen').value = editedFen();
}

// With a piece or the bin picked, a press on the board places or removes, and dragging repeats it
let brush = null; // { piece } while pressed; no piece means erase
const pointAt = (event) => {
  const { clientX, clientY } = event.touches?.[0] ?? event;
  return [clientX, clientY];
};
function paint(event) {
  const square = cg.getKeyAtDomPos(pointAt(event));
  if (!square) return;
  const { piece } = brush;
  const changes = new Map([[square, piece]]);
  // A side has one king, so placing it again moves it
  if (piece?.role === 'king') for (const [k, p] of cg.state.pieces) if (k !== square && p.role === 'king' && p.color === piece.color) changes.set(k, undefined);
  cg.setPieces(changes);
  drawEditor();
}
for (const type of ['mousedown', 'touchstart']) {
  $('board').addEventListener(
    type,
    (event) => {
      if (!editing || !tool || event.button > 0) return;
      event.preventDefault();
      event.stopPropagation();
      const piece = toolPiece(tool);
      const there = cg.state.pieces.get(cg.getKeyAtDomPos(pointAt(event)));
      brush = { piece: piece && there?.role === piece.role && there.color === piece.color ? undefined : piece };
      paint(event);
    },
    { capture: true, passive: false },
  );
}
for (const type of ['mousemove', 'touchmove']) document.addEventListener(type, (event) => brush && paint(event));
for (const type of ['mouseup', 'touchend', 'touchcancel']) document.addEventListener(type, () => (brush = null));

document.querySelectorAll('[data-tool]').forEach((b) => {
  const choose = () => {
    tool = b.dataset.tool;
    drawEditor();
  };
  const piece = toolPiece(b.dataset.tool);
  // Drag a piece straight onto the board, or tap it and then tap squares
  if (piece) for (const type of ['mousedown', 'touchstart']) b.addEventListener(type, (event) => !(event.button > 0) && cg.dragNewPiece(piece, event, true), { passive: true });
  // Chessground cancels the click after a touch drag, so a tap is read from the pointer; click covers the keyboard
  b.addEventListener('pointerup', (event) => b.contains(document.elementFromPoint(event.clientX, event.clientY)) && choose());
  b.addEventListener('click', choose);
});
document.querySelectorAll('[data-turn]').forEach((b) =>
  b.addEventListener('click', () => {
    editTurn = b.dataset.turn;
    drawEditor();
  }),
);
castleBoxes.forEach((b) => b.addEventListener('change', drawEditor));
$('en-passant').addEventListener('change', (event) => {
  editEp = event.target.value;
  drawEditor();
});
$('edit-board').addEventListener('click', () => openEditor(settings.fen ?? START_FEN));
$('edit-reset').addEventListener('click', () => openEditor(START_FEN));
$('edit-clear').addEventListener('click', () => openEditor('8/8/8/8/8/8/8/8 w - - 0 1'));
$('edit-cancel').addEventListener('click', () => {
  closeEditor();
  render();
});
$('edit-done').addEventListener('click', () => {
  const fen = editedFen();
  settings.fen = fen === START_FEN ? null : fen;
  closeEditor();
  reset(settings.fen);
  render();
});

/* FEN and PGN */

function pgnResult() {
  const end = mainEnd();
  const result = resultAt(end);
  if (!result) return '*';
  if (result.startsWith('Draw')) return '1/2-1/2';
  const loser = ended?.loser ?? (positionAt(end).isCheckmate() ? positionAt(end).turn : null);
  return loser === 'white' ? '0-1' : '1-0';
}

// Movetext with variations in brackets, like the sheet
function pgnMoves(first, withAlts) {
  const out = [];
  let needNo = true;
  for (let n = first; n; n = n.next ?? n.children[0]) {
    if (n.turn === 'white') out.push(`${moveNo(n)}.`);
    else if (needNo) out.push(`${moveNo(n)}...`);
    out.push(n.san);
    needNo = false;
    if (n === first && !withAlts) continue;
    for (const alt of n.parent.children.filter((c) => c !== n)) {
      out.push(`(${pgnMoves(alt, false)})`);
      needNo = true;
    }
  }
  return out.join(' ');
}

function makePgn() {
  const d = new Date();
  const date = `${d.getFullYear()}.${String(d.getMonth() + 1).padStart(2, '0')}.${String(d.getDate()).padStart(2, '0')}`;
  const you = settings.color === 'white';
  const clock = parseClock(settings.clock);
  const tags = [
    ['Event', 'Casual game'],
    ['Site', 'Wustite web'],
    ['Date', date],
    ['White', you ? 'You' : 'Wustite'],
    ['Black', you ? 'Wustite' : 'You'],
    ['Result', pgnResult()],
    ['TimeControl', clock ? `${clock.base / 1000}+${clock.inc / 1000}` : '-'],
    ...(startFen ? [['SetUp', '1'], ['FEN', startFen]] : []),
  ];
  const moves = root.next ? `${pgnMoves(root.next, true)} ` : '';
  return `${tags.map(([k, v]) => `[${k} "${v}"]`).join('\n')}\n\n${moves}${pgnResult()}\n`;
}

const say = (text) => {
  $('notation-msg').textContent = text;
  clearTimeout(say.timer);
  say.timer = setTimeout(() => ($('notation-msg').textContent = ''), 2500);
};

function loadFen(text) {
  const fen = text.trim();
  const setup = parseFen(fen);
  if (editing && setup.isOk) return openEditor(fen);
  if (setup.isErr || Chess.fromSetup(setup.value).isErr) return say('That FEN is not a legal position');
  startGame(fen === makeFen(Chess.default().toSetup()) ? null : fen);
  say('Position loaded');
}

function loadPgn(text) {
  const game = parsePgn(text)[0];
  const start = game && startingPosition(game.headers);
  if (!game || start.isErr) return say('Could not read that PGN');
  const fen = game.headers.get('FEN');
  startGame(fen && fen !== makeFen(Chess.default().toSetup()) ? fen : null);
  searchId++; // startGame may have asked Wustite for a move from the empty game
  thinking = false;
  const walk = (from, into, pos) => {
    from.children.forEach((c, i) => {
      const move = parseSan(pos, c.data.san);
      if (!move) return;
      const child = addMove(into, move);
      if (i === 0) into.next = child;
      const after = pos.clone();
      after.play(move);
      walk(c, child, after);
    });
  };
  walk(game.moves, root, start.value);
  cur = mainEnd();
  switchClock();
  engineMove();
  render();
  say(`Loaded ${mainEnd().ply} ${mainEnd().ply === 1 ? 'move' : 'moves'}`);
}

const load = { fen: loadFen, pgn: loadPgn };
const current = { fen: () => (editing ? editedFen() : makeFen(positionAt(cur).toSetup())), pgn: makePgn };

document.querySelectorAll('[data-copy]').forEach((b) =>
  b.addEventListener('click', () =>
    navigator.clipboard.writeText(current[b.dataset.copy]()).then(
      () => say('Copied'),
      () => say('Your browser blocked copying'),
    ),
  ),
);
document.querySelectorAll('[data-paste]').forEach((b) =>
  b.addEventListener('click', () =>
    navigator.clipboard.readText().then(load[b.dataset.paste], () => {
      $(b.dataset.paste).focus();
      say('Your browser blocked pasting. Press Ctrl+V (Cmd+V on a Mac)');
    }),
  ),
);
document.querySelectorAll('[data-download]').forEach((b) =>
  b.addEventListener('click', () => {
    const kind = b.dataset.download;
    const url = URL.createObjectURL(new Blob([current[kind]()], { type: 'text/plain' }));
    const a = Object.assign(document.createElement('a'), { href: url, download: `wustite-${new Date().toISOString().slice(0, 10)}.${kind}` });
    a.click();
    URL.revokeObjectURL(url);
  }),
);
for (const kind of ['fen', 'pgn']) {
  $(kind).addEventListener('paste', (event) => {
    event.preventDefault();
    load[kind](event.clipboardData.getData('text'));
    $(kind).blur();
  });
}
$('fen').addEventListener('keydown', (event) => {
  if (event.key === 'Enter') loadFen($('fen').value);
  if (event.key === 'Escape') $('fen').blur();
});
$('fen').addEventListener('blur', render);
$('pgn').addEventListener('blur', render);

// Display menu
const viewBtn = $('view-btn');
const viewMenu = $('view-menu');
const setMenu = (open) => {
  viewMenu.hidden = !open;
  viewBtn.setAttribute('aria-expanded', String(open));
};
viewBtn.addEventListener('click', (event) => {
  event.stopPropagation();
  setMenu(viewMenu.hidden);
});
document.addEventListener('click', (event) => {
  if (!viewMenu.hidden && !viewMenu.contains(event.target)) setMenu(false);
});
viewMenu.addEventListener('change', (event) => {
  prefs[event.target.dataset.pref] = event.target.checked;
  localStorage.setItem('wustite-prefs', JSON.stringify(prefs));
  render();
});

window.addEventListener('resize', () => cg.redrawAll());

spawnWorker();
reset();
syncSetup();

// Hover the eval bar for the exact score
const barEl = $('evalbar');
const barTip = $('bar-tip');
let barTimer;
const showBarTip = (event) => {
  barTip.textContent = barEl.dataset.tip || '–';
  barTip.hidden = false;
  const box = barEl.getBoundingClientRect();
  barTip.style.top = `${Math.min(Math.max(event.clientY - box.top, 16), box.height - 16)}px`;
  // A tap has no hover, so the readout stays up for a moment
  clearTimeout(barTimer);
  if (event.pointerType !== 'mouse') barTimer = setTimeout(() => (barTip.hidden = true), 2500);
};
barEl.addEventListener('pointerdown', showBarTip);
barEl.addEventListener('pointermove', showBarTip);
barEl.addEventListener('pointerleave', (event) => {
  if (event.pointerType === 'mouse') barTip.hidden = true;
});

// Mute button next to the display menu, remembered with the other display prefs
const soundBtn = $('sound-btn');
const drawSound = () => {
  soundBtn.setAttribute('aria-pressed', String(prefs.sound));
  soundBtn.title = prefs.sound ? 'Mute' : 'Unmute';
  soundBtn.setAttribute('aria-label', soundBtn.title);
};
soundBtn.addEventListener('click', () => {
  prefs.sound = !prefs.sound;
  localStorage.setItem('wustite-prefs', JSON.stringify(prefs));
  drawSound();
});
drawSound();
