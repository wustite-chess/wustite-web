import { execFileSync } from 'node:child_process';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';

// Builds the engine to src/pkg. Uses WUSTITE_DIR if set, otherwise checks out the
// engine commit in engine/COMMIT into .engine/ and applies the patches in engine/.
const run = (cmd, args, cwd) => execFileSync(cmd, args, { cwd, stdio: 'inherit' });

let engine = process.env.WUSTITE_DIR && resolve(process.env.WUSTITE_DIR);
if (!engine) {
  engine = resolve('.engine');
  const commit = readFileSync('engine/COMMIT', 'utf8').trim();
  if (!existsSync(engine)) {
    run('git', ['init', '-q', engine]);
    run('git', ['remote', 'add', 'origin', 'https://github.com/wustite-chess/wustite'], engine);
  }
  run('git', ['fetch', '-q', '--depth', '1', 'origin', commit], engine);
  run('git', ['checkout', '-q', '--force', commit], engine);
  const patches = readdirSync('engine').filter((f) => f.endsWith('.patch')).sort().map((f) => resolve('engine', f));
  run('git', ['-c', 'user.name=build', '-c', 'user.email=build@localhost', 'am', '-q', ...patches], engine);
}

const wasm = resolve(engine, 'wasm');
run('cargo', ['build', '--release'], wasm);
run('wasm-bindgen', ['--target', 'web', '--out-dir', resolve('src/pkg'), 'target/wasm32-unknown-unknown/release/wustite_web.wasm'], wasm);
