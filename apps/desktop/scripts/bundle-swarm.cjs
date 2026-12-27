const fs = require('node:fs');
const path = require('node:path');

const esbuild = require(require.resolve('esbuild', {
  paths: [
    path.resolve(__dirname, '../../frontend/node_modules'),
    path.resolve(__dirname, '../../../node_modules/.pnpm/esbuild@0.28.2/node_modules'),
  ],
}));

const frontendDir = path.resolve(__dirname, '../../frontend');
const outDir = path.resolve(__dirname, '../dist');
const outFile = path.join(outDir, 'swarmRuntime.cjs');

fs.mkdirSync(outDir, { recursive: true });

esbuild
  .build({
    stdin: {
      contents: [
        "export { SwarmOrchestrator, getSwarmToolRiskLevel, SWARM_TOOL_RISK_POLICY } from './src/features/swarm/runtime/swarmOrchestrator.ts';",
        "export { NativeBridgeServer, computeNativeBridgeArgsHash } from './src/features/native-bridge/server/nativeBridgeServer.ts';",
      ].join('\n'),
      resolveDir: frontendDir,
      loader: 'ts',
    },
    bundle: true,
    platform: 'node',
    format: 'cjs',
    target: 'node20',
    external: ['electron'],
    outfile: outFile,
    logLevel: 'info',
  })
  .then(() => {
    console.log(`Bundled Swarm runtime to ${outFile}`);
  })
  .catch((err) => {
    console.error('Failed to bundle Swarm runtime:', err);
    process.exit(1);
  });
