import { execFileSync } from 'node:child_process';
import { resolve } from 'node:path';

// Compiles the wasm/ crate, which pulls the engine from GitHub at the commit pinned in wasm/Cargo.toml
const wasm = resolve('wasm');
const run = (cmd, args) => execFileSync(cmd, args, { cwd: wasm, stdio: 'inherit' });

run('cargo', ['build', '--release']);
run('wasm-bindgen', ['--target', 'web', '--out-dir', resolve('src/pkg'), 'target/wasm32-unknown-unknown/release/wustite_web.wasm']);
