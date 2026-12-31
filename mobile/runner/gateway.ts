import { Buffer } from 'node:buffer';
import { timingSafeEqual } from 'node:crypto';
import type { getSandbox } from 'void/sandbox';

type Config = {
  GLEAM_ANTHROPIC_API_KEY?: string;
  GLEAM_CLONE_TOKEN?: string;
  GLEAM_PHONE_AGENT?: string;
  GLEAM_PHONE_KEY: string;
  GLEAM_PHONE_TOKEN: string;
  GLEAM_REPOSITORY?: string;
  GLEAM_RUNNER_TOKEN: string;
};
type Sandbox = Pick<Awaited<ReturnType<typeof getSandbox>>, 'fetch' | 'exec'>;
function matches(request: Request, token: string) {
  const bytes = Buffer.from(request.headers.get('authorization') ?? '');
  const expected = Buffer.from('Bearer ' + token);
  return bytes.length === expected.length && timingSafeEqual(bytes, expected);
}

async function ready(box: Sandbox) {
  try {
    // A pooled HTTP probe on the WebSocket port breaks the next upgrade in workerd.
    const response = await box.fetch(5751, new Request('http://runner/ready'));
    await response.body?.cancel();
    return response.status === 204;
  } catch {
    return false;
  }
}

export async function gateway(request: Request, config: Config, open: () => Promise<Sandbox>) {
  const { GLEAM_PHONE_KEY: key, GLEAM_PHONE_TOKEN: phone, GLEAM_RUNNER_TOKEN: admin } = config;
  const { pathname } = new URL(request.url);
  const anthropic = config.GLEAM_ANTHROPIC_API_KEY?.trim();
  const desktop = pathname === '/codex' || pathname === '/claude';
  const phoneAgent = config.GLEAM_PHONE_AGENT ?? 'codex';
  const upgrade = request.headers.get('upgrade')?.toLowerCase() === 'websocket';
  if (
    !['codex', 'claude'].includes(phoneAgent) ||
    (phoneAgent === 'claude' && !anthropic) ||
    !admin ||
    !phone ||
    admin === phone ||
    admin.length < 32 ||
    phone.length < 32 ||
    !key ||
    Buffer.from(key, 'base64').length !== 32 ||
    key === admin ||
    key === phone
  ) {
    return new Response(null, { status: 503 });
  }
  // Capability checks must never start a container or return credentials.
  if (
    pathname === '/agents' &&
    request.method === 'GET' &&
    !upgrade &&
    !request.headers.has('origin')
  ) {
    if (!matches(request, admin)) {
      return new Response(null, { status: 401 });
    }
    return Response.json({ claude: !!anthropic }, { headers: { 'Cache-Control': 'no-store' } });
  }
  if (pathname === '/claude' && !anthropic) {
    return new Response(null, { status: 404 });
  }
  if (
    desktop
      ? !upgrade || request.method !== 'GET' || request.headers.has('origin')
      : upgrade || !pathname.startsWith('/v1/') || pathname === '/v1/pair'
  ) {
    return new Response(null, { status: 404 });
  }
  if (!matches(request, desktop ? admin : phone)) {
    return new Response(null, { status: 401 });
  }
  const box = await open();
  if (!(await ready(box))) {
    // Concurrent cold starts share the lock. Never retry a user's request.
    await box.exec(['flock', '-n', '/tmp/gleam.lock', 'node', '/opt/gleam/host.mjs'], {
      env: { GLEAM_BIND: '0.0.0.0', HOME: '/home/node' },
      stderr: 'ignore',
      stdin: new Response(
        JSON.stringify({
          anthropic,
          key,
          PHONE: phone,
          phoneAgent,
          repo: config.GLEAM_REPOSITORY,
          token: config.GLEAM_CLONE_TOKEN,
        }),
      ).body!,
      stdout: 'ignore',
      user: 'node',
    });
    for (let attempt = 0; !(await ready(box)); attempt++) {
      if (attempt >= 119) {
        return new Response(null, { status: 503 });
      }
      await new Promise((resolve) => setTimeout(resolve, 500));
    }
  }
  const headers = new Headers(request.headers);
  if (desktop) {
    headers.delete('authorization');
  }
  // TLS terminates at the Worker. Cloudflare's private container port accepts HTTP only.
  const internal = new URL(request.url);
  internal.protocol = 'http:';
  internal.host = 'runner';
  internal.port = '';
  return box.fetch(
    desktop ? 5750 : 5746,
    new Request(internal, {
      body: request.body,
      headers,
      method: request.method,
      redirect: 'manual',
      ...(request.body ? { duplex: 'half' as const } : null),
    }),
  );
}
