import { config } from 'dotenv';
import { createApplication } from './server.js';

// pnpm runs this package from apps/api; also load the workspace-level file documented in README.
config({ path: ['.env', '../../.env'], quiet: true });

const port = Number(process.env.PORT ?? 4000);
const { httpServer } = createApplication();

httpServer.listen(port, () => {
  console.log(`Blank Desk API listening on http://localhost:${port}`);
});
