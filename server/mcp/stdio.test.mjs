import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { parseArgs, poseidonPort } from './stdio.js';

const ENTRY = fileURLToPath(new URL('./stdio.js', import.meta.url));

/**
 * Run the entry as a client would, with no edition in its environment, send
 * it requests and close its input. The port is named, if only as empty, so
 * the entry does not look for it in the settings file of this checkout.
 * @returns {Promise<{code: number, responses: object[], stderr: string}>}
 */
function runEntry(args, requests = [], { port = '' } = {}) {
  const { GEV_EDITION: _unset, ...env } = process.env;
  const child = spawn(process.execPath, [ENTRY, ...args], {
    env: { ...env, POSEIDON_PORT: port },
  });
  let stdout = '';
  let stderr = '';
  child.stdout.on('data', (chunk) => (stdout += chunk));
  child.stderr.on('data', (chunk) => (stderr += chunk));
  // An entry that stops before reading its input closes the pipe under us.
  child.stdin.on('error', () => {});
  child.stdin.end(
    requests.map((request) => `${JSON.stringify(request)}\n`).join(''),
  );
  return new Promise((resolve, reject) => {
    child.on('error', reject);
    child.on('close', (code) =>
      resolve({
        code,
        stderr,
        responses: stdout
          .split('\n')
          .filter(Boolean)
          .map((line) => JSON.parse(line)),
      }),
    );
  });
}
const request = (id, method, params) => ({
  jsonrpc: '2.0',
  id,
  method,
  params,
});
const START = request(1, 'initialize', { protocolVersion: '2025-06-18' });

test('the entry takes an API base and an edition, in either order', () => {
  assert.deepEqual(parseArgs([]), {});
  assert.deepEqual(parseArgs(['--api-base', 'http://localhost:5173']), {
    apiBase: 'http://localhost:5173',
  });
  assert.deepEqual(parseArgs(['--edition', 'poseidon']), {
    edition: 'poseidon',
  });
  assert.deepEqual(parseArgs(['--edition', 'osiris']), { edition: 'osiris' });
  // An edition is named as it is typed, in any case.
  assert.deepEqual(parseArgs(['--edition', 'Poseidon']), {
    edition: 'poseidon',
  });
  const both = { apiBase: 'http://localhost:5173', edition: 'poseidon' };
  assert.deepEqual(
    parseArgs(['--edition', 'poseidon', '--api-base', both.apiBase]),
    both,
  );
  assert.deepEqual(
    parseArgs(['--api-base', both.apiBase, '--edition', 'poseidon']),
    both,
  );
});

test('an edition that does not exist, a flag without its value and an unknown flag are refused', () => {
  assert.throws(
    () => parseArgs(['--edition', 'atlantis']),
    /^Error: Unknown edition: atlantis \(known: osiris, poseidon\)$/,
  );
  assert.throws(() => parseArgs(['--edition']), /Unknown argument: --edition/);
  assert.throws(
    () => parseArgs(['--api-base']),
    /Unknown argument: --api-base/,
  );
  assert.throws(() => parseArgs(['--port', '1']), /Unknown argument: --port/);
  assert.throws(() => parseArgs(['poseidon']), /Unknown argument: poseidon/);
});

test('--edition poseidon starts the sea server, with the edition set before the layers load', async () => {
  const { code, responses, stderr } = await runEntry(
    ['--edition', 'poseidon'],
    [
      START,
      request(2, 'tools/list'),
      request(3, 'tools/call', {
        name: 'show_in_poseidon',
        arguments: { area: { bbox: [0, 52, 6, 58] }, layers: ['sea-ports'] },
      }),
    ],
  );
  assert.equal(code, 0, stderr);
  assert.match(
    stderr,
    /^Poseidon MCP server reading http:\/\/localhost:4180\r?\n/,
  );
  const byId = new Map(responses.map((response) => [response.id, response]));
  assert.equal(byId.get(1).result.serverInfo.name, 'poseidon');
  assert.match(byId.get(1).result.instructions, /show_in_poseidon/);
  const tools = byId.get(2).result.tools;
  const names = tools.map((tool) => tool.name);
  assert.ok(names.includes('find_ports'));
  assert.ok(names.includes('get_sea_conditions'));
  assert.ok(!names.includes('aircraft_in_area'));
  assert.ok(!names.includes('show_in_osiris'));
  // Sea layers are registered only in a process that was the sea edition
  // when the layer registry loaded: the flag was applied in time.
  const show = tools.find((tool) => tool.name === 'show_in_poseidon');
  assert.ok(
    show.inputSchema.properties.layers.items.enum.includes('sea-ports'),
  );
  const shown = byId.get(3).result;
  assert.equal(shown.isError, false);
  assert.deepEqual(shown.structuredContent.view.layers, ['sea-ports']);
  assert.ok(shown.structuredContent.url.startsWith('http://localhost:4180/#'));
});

test('the sea server follows its app to another port', async () => {
  const moved = await runEntry(
    ['--edition', 'poseidon'],
    [
      START,
      request(2, 'tools/call', {
        name: 'show_in_poseidon',
        arguments: { area: { bbox: [0, 52, 6, 58] } },
      }),
    ],
    { port: '5180' },
  );
  assert.match(
    moved.stderr,
    /^Poseidon MCP server reading http:\/\/localhost:5180\r?\n/,
  );
  const shown = moved.responses.find(({ id }) => id === 2).result;
  assert.ok(
    shown.structuredContent.url.startsWith('http://localhost:5180/#'),
    shown.structuredContent.url,
  );

  // An address given on the command line is the one that counts.
  const given = await runEntry(
    ['--edition', 'poseidon', '--api-base', 'http://127.0.0.1:5999'],
    [START],
    { port: '5180' },
  );
  assert.match(
    given.stderr,
    /^Poseidon MCP server reading http:\/\/127\.0\.0\.1:5999\r?\n/,
  );
});

test("the sea edition's port is found where its app finds it", (t) => {
  const folder = mkdtempSync(path.join(tmpdir(), 'poseidon-port-'));
  t.after(() => rmSync(folder, { recursive: true, force: true }));
  const file = path.join(folder, '.env');
  writeFileSync(file, 'SOME_KEY="kept to the app"\nPOSEIDON_PORT=5180\n');
  const before = { ...process.env };

  assert.equal(poseidonPort({}, file), '5180');
  // The environment counts first, even when it only clears the setting.
  assert.equal(poseidonPort({ POSEIDON_PORT: '5190' }, file), '5190');
  assert.equal(poseidonPort({ POSEIDON_PORT: '' }, file), '');
  // Nothing from the file is left in this process.
  assert.deepEqual({ ...process.env }, before);

  writeFileSync(file, 'SOME_KEY=only\n');
  assert.equal(poseidonPort({}, file), undefined);
  assert.equal(poseidonPort({}, path.join(folder, 'missing')), undefined);
});

test('with no edition named the entry serves the default one, at the API base it is given', async () => {
  const { code, responses, stderr } = await runEntry(
    ['--api-base', 'http://127.0.0.1:5999'],
    [START, request(2, 'tools/list')],
  );
  assert.equal(code, 0, stderr);
  assert.match(
    stderr,
    /^Osiris MCP server reading http:\/\/127\.0\.0\.1:5999\r?\n/,
  );
  const byId = new Map(responses.map((response) => [response.id, response]));
  assert.equal(byId.get(1).result.serverInfo.name, 'osiris');
  const names = byId.get(2).result.tools.map((tool) => tool.name);
  assert.ok(names.includes('show_in_osiris'));
  assert.ok(!names.includes('find_ports'));
});

test('a mistyped edition stops the entry before it serves anything', async () => {
  const { code, responses, stderr } = await runEntry(
    ['--edition', 'atlantis'],
    [START],
  );
  assert.equal(code, 1);
  assert.deepEqual(responses, []);
  assert.match(
    stderr,
    /^Unknown edition: atlantis \(known: osiris, poseidon\)/,
  );
});
