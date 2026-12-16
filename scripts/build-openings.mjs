// Turns lichess-org/chess-openings (CC0, data/*.tsv) into src/openings.json: position -> "ECO Name".
// Keyed by position so transpositions still find their name.
import { readFileSync, writeFileSync } from 'node:fs';
import { Chess } from 'chessops/chess';
import { makeFen } from 'chessops/fen';
import { parseSan } from 'chessops/san';

const out = {};
for (const file of ['a', 'b', 'c', 'd', 'e']) {
  for (const line of readFileSync(`data/${file}.tsv`, 'utf8').trim().split('\n').slice(1)) {
    const [eco, name, pgn] = line.split('\t');
    const pos = Chess.default();
    for (const san of pgn.split(' ').filter((t) => !/^\d+\.$/.test(t))) pos.play(parseSan(pos, san));
    out[makeFen(pos.toSetup()).split(' ').slice(0, 4).join(' ')] = `${eco} ${name}`;
  }
}
writeFileSync('src/openings.json', JSON.stringify(out));
console.log(Object.keys(out).length, 'positions');
