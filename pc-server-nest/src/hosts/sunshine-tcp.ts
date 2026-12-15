import { createConnection } from 'node:net';
import type { ProbeSunshine } from './update-host-status.use-case';

export const probeSunshine: ProbeSunshine = (host, port, signal) => {
  if (signal.aborted) return Promise.resolve(false);
  return new Promise((resolve) => {
    const socket = createConnection({ host, port, signal });
    const done = (open: boolean) => {
      socket.destroy();
      resolve(open);
    };
    socket.setTimeout(4000, () => done(false));
    socket.once('error', () => done(false));
    socket.once('connect', () => done(true));
  });
};
