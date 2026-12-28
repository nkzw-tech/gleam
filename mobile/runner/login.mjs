import { setTimeout as wait } from 'node:timers/promises';
import { runner } from '../../codex/runner.ts';
import { AppServer } from '../../codex/transport.ts';

if (!runner) {
  throw Error('Set GLEAM_RUNNER_PROFILE to a private profile first.');
}

function connect() {
  const event = Promise.withResolvers();
  const server = new AppServer({
    onClose: () => event.resolve(null),
    onMessage: ({ method, params }) => {
      if (method === 'account/login/completed') {
        event.resolve(params);
      }
    },
  });
  return { event: event.promise, server };
}

/** @param {AppServer} server */
async function signedIn(server) {
  /** @type {{account:unknown}} */
  const { account } = await server.request('account/read', { refreshToken: false });
  return Boolean(account);
}

let connection = connect();
try {
  await connection.server.start();
  if (await signedIn(connection.server)) {
    process.stdout.write('Already signed in.\n');
  } else {
    /** @type {{verificationUrl:string,userCode:string,loginId:string}} */
    const { loginId, userCode, verificationUrl } = await connection.server.request(
      'account/login/start',
      { type: 'chatgptDeviceCode' },
    );
    process.stdout.write('Sign in at ' + verificationUrl + ' with code ' + userCode + '\n');
    // A lost socket can miss the login event. Check the same runner without
    // restarting the device flow or asking the user to authorize a second code.
    const deadline = Date.now() + 15 * 60_000;
    for (;;) {
      const result = await Promise.race([
        connection.event,
        wait(30_000, undefined, { ref: false }),
      ]);
      if (result?.loginId === loginId && !result.success) {
        throw Error('Sign-in did not complete.');
      }
      if (Date.now() >= deadline) {
        throw Error('Timed out waiting for the runner to sign in.');
      }
      if (result === null) {
        connection.server.close();
        connection = connect();
        await connection.server.start();
      }
      if (await signedIn(connection.server)) {
        break;
      }
      if (result) {
        throw Error('Could not confirm the account on this runner.');
      }
    }
    process.stdout.write('Signed in.\n');
  }
} finally {
  connection.server.close();
}
