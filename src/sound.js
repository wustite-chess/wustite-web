// Our own wooden board sounds, made by scripts/make-sounds.py
// Imported so the build gives each file a content hash: a changed sound never comes from the cache
import moveUrl from './sounds/move.mp3';
import captureUrl from './sounds/capture.mp3';
import notifyUrl from './sounds/notify.mp3';

const urls = { move: moveUrl, capture: captureUrl, notify: notifyUrl };
let sounds = null;
const unlock = () => {
  sounds ??= Object.fromEntries(Object.entries(urls).map(([n, url]) => [n, new Audio(url)]));
};
addEventListener('pointerdown', unlock, { capture: true });
addEventListener('keydown', unlock, { capture: true });

const play = (name, delay = 0) =>
  setTimeout(() => {
    const audio = sounds[name];
    audio.currentTime = 0;
    audio.play().catch(() => {});
  }, delay);

// Like Lichess: checks and castling use the move or capture sound, and mate adds a game-over chime
export function playSound(san) {
  if (!sounds || !san) return;
  play(san.includes('x') ? 'capture' : 'move');
  if (san.includes('#')) play('notify', 150);
}
