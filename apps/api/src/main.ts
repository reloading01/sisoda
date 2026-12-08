import cluster, { type Worker } from 'node:cluster';
import { env } from './env.ts';

if (cluster.isWorker) {
  await import('./server.ts');
} else {
  let stopping = false;

  const stop = (code: number) => {
    if (stopping) return;
    stopping = true;
    process.exitCode = code;
    for (const worker of Object.values(cluster.workers ?? {})) worker?.process.kill('SIGTERM');
    // Like Docker's stop timeout: requests still running after this are cut off.
    setTimeout(() => {
      for (const worker of Object.values(cluster.workers ?? {})) worker?.process.kill('SIGKILL');
    }, 10_000).unref();
  };

  // Workers share state that only a full start rebuilds (presence, voice, queues), so one that dies
  // takes the others down and Docker restarts the container, as it did the single process.
  const fork = (slot: number): Worker => {
    const worker = cluster.fork({ API_WORKER_SLOT: String(slot) });
    worker.on('exit', (code, signal) => {
      if (!stopping) console.error(JSON.stringify({ msg: 'api worker exited', slot, code, signal }));
      stop(code || 1);
      if (Object.keys(cluster.workers ?? {}).length === 0) process.exit();
    });
    return worker;
  };

  // Worker 0 resets and rebuilds shared state while starting; the others start once it serves.
  fork(0).on('listening', (address) => {
    if (address.port !== env.PORT) return;
    for (let slot = 1; slot < env.API_WORKERS; slot++) fork(slot);
  });

  for (const signal of ['SIGTERM', 'SIGINT'] as const) process.once(signal, () => stop(0));
}
