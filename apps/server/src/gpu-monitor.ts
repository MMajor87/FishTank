// Runs only in the optional utility-only container, without app secrets or the Docker socket.
import { execFile } from 'node:child_process';
import { createServer } from 'node:http';
import { promisify } from 'node:util';

const run = promisify(execFile);
let pending: Promise<string> | undefined;
createServer(async (req, res) => {
  if (req.method !== 'GET' || req.url !== '/sample') return res.writeHead(404).end();
  try {
    pending ??= run('nvidia-smi', [
      '--id=0', '--query-gpu=utilization.gpu,memory.used,memory.total,encoder.stats.sessionCount,utilization.encoder',
      '--format=csv,noheader,nounits',
    ], { timeout: 1200, maxBuffer: 1024 }).then(r => r.stdout).finally(() => { pending = undefined; });
    res.end(await pending);
  } catch {
    res.writeHead(503).end();
  }
}).listen(9187, '0.0.0.0');
