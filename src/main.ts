import { fileURLToPath } from 'node:url';
import { ServerOptions, cli } from '@livekit/agents';
import { missingSettings, settings } from './settings.ts';

const SCORING_LIMIT_MS = 240_000;

const missing = missingSettings();
if (missing.length) {
  console.error(`Fill in ${missing.join(', ')} in jobiri/.env first. You find the LiveKit values at cloud.livekit.io, under Settings, API keys.`);
  process.exit(1);
}

cli.runApp(
  new ServerOptions({
    agent: fileURLToPath(new URL('./agent.ts', import.meta.url)),
    agentName: settings.agentName,
    // LiveKit's own health check. Its default port, 8081, is often taken by a backend.
    host: settings.healthAddress,
    port: settings.healthPort,
    numIdleProcesses: 1,
    shutdownProcessTimeout: SCORING_LIMIT_MS,
  }),
);
