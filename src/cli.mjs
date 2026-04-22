#!/usr/bin/env node
import { spawn, spawnSync } from 'node:child_process';
import { createWriteStream, existsSync } from 'node:fs';
import { mkdir } from 'node:fs/promises';
import { join, dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { writeState, readState, clearState, isAlive, paths } from './lifecycle.mjs';

const __dirname = dirname(fileURLToPath(import.meta.url));
const PLUGIN_ROOT = resolve(__dirname, '..');
const SERVER_PATH = join(__dirname, 'server.mjs');
const LOG_FILE = join(paths.STATE_DIR, 'server.log');
const SDK_MARKER = join(PLUGIN_ROOT, 'node_modules', '@anthropic-ai', 'claude-agent-sdk', 'package.json');

function ensureDependencies() {
  if (existsSync(SDK_MARKER)) return;
  console.log('First run — installing plugin dependencies (this happens once)...');
  const npmCmd = process.platform === 'win32' ? 'npm.cmd' : 'npm';
  const result = spawnSync(npmCmd, ['install', '--omit=dev', '--no-audit', '--no-fund', '--loglevel=error'], {
    cwd: PLUGIN_ROOT,
    stdio: 'inherit',
    shell: process.platform === 'win32'
  });
  if (result.status !== 0) {
    throw new Error(`npm install failed (exit ${result.status}). Run \`npm install\` manually in ${PLUGIN_ROOT}.`);
  }
  if (!existsSync(SDK_MARKER)) {
    throw new Error(`Installed but SDK not found at ${SDK_MARKER}. Check ${PLUGIN_ROOT}/package.json.`);
  }
  console.log('Dependencies installed.');
}

async function startCommand() {
  const existing = await readState();
  if (existing && isAlive(existing.pid)) {
    console.log(`Already running on port ${existing.port} (pid ${existing.pid}).`);
    printExports(existing.port);
    return 0;
  }
  if (existing) await clearState();

  ensureDependencies();
  await mkdir(paths.STATE_DIR, { recursive: true });
  const logStream = createWriteStream(LOG_FILE, { flags: 'a' });
  await new Promise((r) => logStream.write(`\n--- start ${new Date().toISOString()} ---\n`, r));

  const child = spawn(process.execPath, [SERVER_PATH], {
    detached: true,
    stdio: ['ignore', 'pipe', logStream],
    windowsHide: true
  });

  const readyLine = await new Promise((resolve, reject) => {
    let buf = '';
    const timeout = setTimeout(() => reject(new Error('Server did not report ready within 10s')), 10000);
    child.stdout.setEncoding('utf8');
    child.stdout.on('data', (chunk) => {
      buf += chunk;
      const nl = buf.indexOf('\n');
      if (nl >= 0) {
        clearTimeout(timeout);
        resolve(buf.slice(0, nl));
      }
    });
    child.on('exit', (code) => {
      clearTimeout(timeout);
      reject(new Error(`Server exited early with code ${code}. See ${LOG_FILE}`));
    });
  });

  let info;
  try {
    info = JSON.parse(readyLine);
  } catch {
    throw new Error(`Bad ready line from server: ${readyLine}`);
  }
  if (!info.ready) throw new Error(`Server failed to start: ${info.error ?? 'unknown'}`);

  child.stdout.removeAllListeners('data');
  child.unref();

  await writeState({ pid: info.pid, port: info.port, startedAt: new Date().toISOString() });
  console.log(`claude-fake-api started on port ${info.port} (pid ${info.pid}).`);
  console.log(`Log file: ${LOG_FILE}`);
  printExports(info.port);
  return 0;
}

function printExports(port) {
  console.log('');
  console.log('Set these in the terminal where your app runs:');
  console.log(`  export ANTHROPIC_BASE_URL=http://localhost:${port}`);
  console.log(`  export ANTHROPIC_API_KEY=sk-fake-any-value`);
}

async function stopCommand() {
  const state = await readState();
  if (!state) {
    console.log('Not running (no state file).');
    return 0;
  }
  if (!isAlive(state.pid)) {
    console.log(`Stale state — process ${state.pid} not alive. Cleaning up.`);
    await clearState();
    return 0;
  }
  try {
    process.kill(state.pid, 'SIGTERM');
  } catch (err) {
    console.error(`Failed to signal pid ${state.pid}: ${err.message}`);
    return 1;
  }
  await clearState();
  console.log(`Stopped (pid ${state.pid}, port ${state.port}).`);
  return 0;
}

async function statusCommand() {
  const state = await readState();
  if (!state) {
    console.log('Not running.');
    return 0;
  }
  const alive = isAlive(state.pid);
  console.log(`Status: ${alive ? 'running' : 'DEAD (stale state)'}`);
  console.log(`  pid:       ${state.pid}`);
  console.log(`  port:      ${state.port}`);
  console.log(`  startedAt: ${state.startedAt}`);
  if (alive) printExports(state.port);
  return alive ? 0 : 2;
}

async function main() {
  const cmd = process.argv[2] || 'status';
  try {
    if (cmd === 'start') return await startCommand();
    if (cmd === 'stop') return await stopCommand();
    if (cmd === 'status') return await statusCommand();
    console.error(`Unknown command: ${cmd}`);
    console.error('Usage: claude-fake-api [start|stop|status]');
    return 1;
  } catch (err) {
    console.error(`Error: ${err.message}`);
    return 1;
  }
}

main().then((code) => process.exit(code));
