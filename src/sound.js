// Our own wooden board sounds, made by scripts/make-sounds.py
// Imported so the build gives each file a content hash: a changed sound never comes from the cache
import moveUrl from './sounds/move.mp3';
import captureUrl from './sounds/capture.mp3';
import checkUrl from './sounds/check.mp3';
import castleUrl from './sounds/castle.mp3';
import mateUrl from './sounds/mate.mp3';

const urls = { move: moveUrl, capture: captureUrl, check: checkUrl, castle: castleUrl, mate: mateUrl };
let sounds = null;
const unlock = () => {
  sounds ??= Object.fromEntries(Object.entries(urls).map(([n, url]) => [n, new Audio(url)]));
};
addEventListener('pointerdown', unlock, { capture: true });
addEventListener('keydown', unlock, { capture: true });

const play = (name) => {
  const audio = sounds[name];
  audio.currentTime = 0;
  audio.play().catch(() => {});
};

// Picks the sound from the move's SAN: mate, then check, then castling, capture or a plain move
export function playSound(san) {
  if (!sounds || !san) return;
  if (san.includes('#')) play('mate');
  else if (san.includes('+')) play('check');
  else if (san.startsWith('O-O')) play('castle');
  else if (san.includes('x')) play('capture');
  else play('move');
}
