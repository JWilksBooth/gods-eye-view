/**
 * Local MCP server over stdio for agents such as Claude Code and Codex.
 *
 *   npm run mcp -- [--api-base http://localhost:4173] [--edition poseidon]
 *
 * Reads newline-delimited JSON-RPC from stdin and writes responses to stdout.
 * Tools read data from a running Osiris server (`npm run dev` or
 * `npm run preview`) at the API base. Diagnostics go to stderr.
 *
 * `--edition` serves another edition's tools under its name, reading that
 * edition's app (`npm run poseidon`, on port 4180 or POSEIDON_PORT) unless an
 * API base is given.
 */

import { readFileSync } from 'node:fs';
import { createInterface } from 'node:readline';
import { fileURLToPath } from 'node:url';
import { parseEnv } from 'node:util';
import { EDITIONS, activeEdition } from '../../src/edition/index.js';
import { parseErrorResponse } from '../../src/tools/mcp/index.js';
import { sharedPanelKey } from './panelKey.js';

/**
 * A one-line description of a request for the diagnostic log: its method,
 * and the tool or resource it names. Arguments and data are never logged.
 */
export function describeRequest(message) {
  const method = typeof message?.method === 'string' ? message.method : null;
  if (!method) return null;
  const subject =
    method === 'tools/call'
      ? message.params?.name
      : method === 'resources/read'
        ? message.params?.uri
        : null;
  return typeof subject === 'string' ? `${method} ${subject}` : method;
}

/**
 * Serve newline-delimited JSON-RPC until `input` ends. A client's
 * `notifications/cancelled` aborts the named request, which then gets no
 * response, as the protocol asks.
 */
export async function serveStdio(server, { input, output, log = () => {} }) {
  const lines = createInterface({ input, crlfDelay: Infinity });
  const pending = new Set();
  const running = new Map();
  for await (const line of lines) {
    if (!line.trim()) continue;
    const work = respond(server, line, log, running).then((response) => {
      if (response) output.write(`${JSON.stringify(response)}\n`);
    });
    pending.add(work);
    work.finally(() => pending.delete(work));
  }
  await Promise.all(pending);
}

async function respond(server, line, log, running) {
  let message;
  try {
    message = JSON.parse(line);
  } catch {
    return parseErrorResponse();
  }
  if (message?.method === 'notifications/cancelled') {
    running.get(message.params?.requestId)?.abort();
    return null;
  }
  const described = describeRequest(message);
  if (described) log(described);
  const id = message?.id;
  const cancellable = id !== undefined && id !== null && !running.has(id);
  const controller = new AbortController();
  if (cancellable) running.set(id, controller);
  let response;
  try {
    response = await server.handle(message, { signal: controller.signal });
  } finally {
    if (cancellable) running.delete(id);
  }
  if (controller.signal.aborted) return null;
  // A failed tool call answers the client, not the log; say why here too.
  if (response?.result?.isError)
    log(`   ${described} failed: ${response.result.content?.[0]?.text}`);
  return response;
}

/**
 * Read `--api-base <url>` and `--edition <id>` from command-line arguments.
 * An edition that does not exist is refused rather than served as the
 * default one, so a mistyped name cannot quietly offer another product's
 * tools.
 */
export function parseArgs(argv) {
  const options = {};
  for (let index = 0; index < argv.length; index += 1) {
    if (argv[index] === '--api-base' && argv[index + 1])
      options.apiBase = argv[(index += 1)];
    else if (argv[index] === '--edition' && argv[index + 1]) {
      const id = argv[(index += 1)].toLowerCase();
      if (!Object.hasOwn(EDITIONS, id))
        throw new Error(
          `Unknown edition: ${id} (known: ${Object.keys(EDITIONS).join(', ')})`,
        );
      options.edition = id;
    } else throw new Error(`Unknown argument: ${argv[index]}`);
  }
  return options;
}

/** This checkout's settings file, which the app reads as it starts. */
const DOTENV = new URL('../../.env', import.meta.url);

/**
 * The port the sea edition's app was moved to, found where that app finds it:
 * in the environment, else in the settings file. The rest of that file, the
 * app's keys, is not for this process and is dropped.
 * @returns {string|undefined}
 */
export function poseidonPort(env = process.env, file = DOTENV) {
  if (env.POSEIDON_PORT !== undefined) return env.POSEIDON_PORT;
  try {
    return parseEnv(readFileSync(file, 'utf8')).POSEIDON_PORT;
  } catch {
    // No settings file: nothing was moved.
    return undefined;
  }
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  try {
    const { edition, ...options } = parseArgs(process.argv.slice(2));
    // The server's modules read the edition and its port as they load (the
    // layers a view may name, the default API base), so both are set before
    // any of them is loaded, which is why they are not imported at the top of
    // this file.
    if (edition) process.env.GEV_EDITION = edition;
    if (activeEdition().seaOnly && !options.apiBase) {
      const port = poseidonPort();
      if (port !== undefined) process.env.POSEIDON_PORT = port;
    }
    const { createLocalMcpServer } = await import('./server.js');
    const { DEFAULT_API_BASE } = await import('./services.js');
    console.error(
      `${activeEdition().name} MCP server reading ${options.apiBase || DEFAULT_API_BASE}`,
    );
    // A client may start several of these for one connection; they share
    // the install's panel key so the panel works whichever one it reaches.
    const panelKey = sharedPanelKey({ log: (line) => console.error(line) });
    await serveStdio(createLocalMcpServer({ ...options, panelKey }), {
      input: process.stdin,
      output: process.stdout,
      log: (line) => console.error(`<- ${line}`),
    });
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}
