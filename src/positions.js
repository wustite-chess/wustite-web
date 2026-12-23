import { Chess } from 'chessops/chess';
import { parseFen } from 'chessops/fen';
import { makeSquare } from 'chessops/util';

// Says why an edited position can't be played, or returns ''
export function positionProblem(fen) {
  const { board, turn, ...rest } = parseFen(fen).unwrap();
  for (const [color, name] of [['white', 'White'], ['black', 'Black']]) {
    const count = (role) => board.pieces(color, role).size();
    if (!count('king')) return `${name} needs a king`;
    if (count('king') > 1) return `${name} can only have one king`;
  }
  for (const square of board.pawn) if (square < 8 || square > 55) return "Pawns can't be on the first or last rank";
  const waiting = turn === 'white' ? 'Black' : 'White';
  const pos = Chess.fromSetup({ board, turn, ...rest });
  if (pos.isErr) return `${waiting} is in check, so it must be ${waiting}'s move`;
  if (pos.value.isCheckmate()) return "It's already checkmate";
  if (pos.value.isStalemate()) return "It's already stalemate";
  if (pos.value.isInsufficientMaterial()) return 'Neither side has enough pieces to win';
  return '';
}

// Squares where the side to move could legally capture en passant
export function enPassantSquares(fen) {
  const setup = parseFen(fen).unwrap();
  const { board, turn } = setup;
  const up = turn === 'white' ? 8 : -8;
  const rank = turn === 'white' ? 40 : 16;
  return Array.from({ length: 8 }, (_, file) => rank + file)
    .filter((square) => {
      const passed = board.get(square - up);
      if (passed?.role !== 'pawn' || passed.color === turn || board.occupied.has(square) || board.occupied.has(square + up)) return false;
      const pos = Chess.fromSetup({ ...setup, epSquare: square });
      return pos.isOk && [...board.pieces(turn, 'pawn')].some((pawn) => pawn % 8 !== square % 8 && pos.value.dests(pawn).has(square));
    })
    .map(makeSquare);
}
