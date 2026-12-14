import { request } from 'node:http';
import { message, UserError } from './common.ts';
import { serviceHome, socketFile } from './system.ts';

/** Asks the service on this computer, through the socket only this user can open. */
export const control = <T>(
  method: string,
  path: string,
  body?: object,
  timeout = 60_000
): Promise<T> =>
  new Promise((resolve, reject) => {
    const call = request(
      {
        socketPath: socketFile(serviceHome()),
        method,
        path: `/api/v1/${path}`,
        timeout,
      },
      (res) => {
        let text = '';
        res.on('data', (part) => (text += part));
        res.on('end', () => {
          const value = JSON.parse(text || '{}') as T & { error?: string };
          if (res.statusCode === 200) resolve(value);
          else reject(new UserError(value.error ?? `${res.statusCode}`));
        });
      }
    );
    call.on('timeout', () => call.destroy(new Error('It took too long.')));
    call.on('error', (error) =>
      reject(
        /ENOENT|ECONNREFUSED/.test(message(error))
          ? new UserError('The service is not running on this machine.', 503)
          : error
      )
    );
    call.end(body && JSON.stringify(body));
  });
