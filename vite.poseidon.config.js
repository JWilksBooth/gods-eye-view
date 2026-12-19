/**
 * Poseidon, the sea edition: the same server, providers and build as
 * `vite.config.js`, started with GEV_EDITION=poseidon (src/edition/index.js).
 *
 *   npm run poseidon            dev server on http://localhost:4180
 *   npm run poseidon:build      production build into dist-poseidon/
 *   npm run poseidon:preview    serve that build on http://localhost:4180
 *
 * The edition is set before the base configuration is imported, so anything
 * that reads it while loading sees it. POSEIDON_PORT moves the port; PORT is
 * left to the default edition so both can run side by side from one `.env`.
 */
process.env.GEV_EDITION = 'poseidon';

const { default: baseConfig } =
  await import('./server/standalone/vite.config.js');

const POSEIDON_PORT = 4180;

export default (env) => {
  const config = baseConfig(env);
  const port = parseInt(process.env.POSEIDON_PORT, 10) || POSEIDON_PORT;
  return {
    ...config,
    server: { ...config.server, port },
    preview: { ...config.preview, port },
  };
};
