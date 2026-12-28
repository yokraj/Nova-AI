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
        "export { validateSwarmPlan, MAX_PLAN_TASKS, MAX_TASK_DEPENDENCIES } from './src/features/swarm/planner/swarmPlanValidator.ts';",
        "export { SwarmLlmPlanner } from './src/features/swarm/planner/swarmLlmPlanner.ts';",
        "export { SwarmAgentSelector } from './src/features/swarm/planner/swarmAgentSelector.ts';",
        "export { SwarmContextStore } from './src/features/swarm/context/swarmContextStore.ts';",
        "export { SwarmTraceCollector, redactTraceString, redactTraceValue } from './src/features/swarm/observability/swarmTrace.ts';",
        "export { SwarmCommunicator } from './src/features/swarm/coordination/swarmCommunicator.ts';",
        "export { SwarmScheduler } from './src/features/swarm/scheduler/swarmScheduler.ts';",
        "export { SwarmMemoryBridge } from './src/features/swarm/context/swarmMemoryBridge.ts';",
        "export { verifySwarmTaskResult } from './src/features/swarm/verification/swarmResultVerifier.ts';",
        "export { NativeBridgeServer, computeNativeBridgeArgsHash, parseTasklistCsv, runBoundedProcessEnumeration, PROCESS_ENUMERATION_DEFAULT_TIMEOUT_MS } from './src/features/native-bridge/server/nativeBridgeServer.ts';",
        "export { NativeBridgeClient } from './src/features/native-bridge/client/nativeBridgeClient.ts';",
        "export { ToolExecutor } from './src/features/ai-runtime/tool-router/toolExecutor.ts';",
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
