import { randomBytes } from 'node:crypto';
import { createServer } from 'node:http';

export async function receiveGoogleSignIn(
  launch: (callbackUrl: string) => Promise<void>,
  complete: (code: string) => Promise<void>,
  signal: AbortSignal,
): Promise<void> {
  const callbackPath = `/auth/callback/${randomBytes(24).toString('hex')}`;
  let origin: URL | undefined;
  let consumed = false;
  let resolveCompletion!: () => void;
  let rejectCompletion!: (error: unknown) => void;
  const completion = new Promise<void>((resolve, reject) => {
    resolveCompletion = resolve;
    rejectCompletion = reject;
  });
  // The browser can respond or the attempt can be cancelled while launch is still pending.
  void completion.catch(() => undefined);
  const onAbort = () => rejectCompletion(new Error('Sign-in cancelled'));
  const server = createServer((request, response) => {
    response.setHeader('Content-Type', 'text/plain; charset=utf-8');
    response.setHeader('Cache-Control', 'no-store');
    response.setHeader('Referrer-Policy', 'no-referrer');
    response.setHeader('X-Content-Type-Options', 'nosniff');
    const target = request.url?.startsWith('/') && origin ? URL.parse(request.url, origin) : null;
    if (request.method !== 'GET' || !origin || !target || request.headers.host !== origin.host || target.origin !== origin.origin || target.pathname !== callbackPath) {
      response.writeHead(404).end();
      return;
    }
    if (consumed || signal.aborted) { response.writeHead(409).end(); return; }
    if (target.searchParams.has('error')) {
      response.writeHead(400).end('Google sign-in was cancelled or declined. Return to Easy LaTeX to try again.');
      rejectCompletion(new Error('Google sign-in was cancelled or declined.'));
      return;
    }
    const codes = target.searchParams.getAll('code');
    const code = codes.length === 1 ? codes[0]! : '';
    if (!/^[A-Za-z0-9_-]{1,256}$/.test(code)) { response.writeHead(400).end('Invalid sign-in response.'); return; }
    consumed = true;
    void complete(code).then(() => {
      response.end('Signed in. You can return to Easy LaTeX.');
      resolveCompletion();
    }).catch(error => {
      response.writeHead(400).end('Sign-in could not be completed. Return to Easy LaTeX to try again.');
      rejectCompletion(error);
    });
  });
  const timeout = setTimeout(() => rejectCompletion(new Error('Google sign-in timed out. Try again.')), 5 * 60_000);
  timeout.unref();
  signal.addEventListener('abort', onAbort, {once: true});
  try {
    if (signal.aborted) throw new Error('Sign-in cancelled');
    await new Promise<void>((resolve, reject) => {
      server.once('error', reject);
      server.listen(0, '127.0.0.1', resolve);
    });
    if (signal.aborted) throw new Error('Sign-in cancelled');
    const address = server.address();
    if (!address || typeof address === 'string') throw new Error('Could not open the Google sign-in callback.');
    origin = new URL(`http://127.0.0.1:${address.port}`);
    await Promise.all([launch(new URL(callbackPath, origin).href), completion]);
  } finally {
    clearTimeout(timeout);
    signal.removeEventListener('abort', onAbort);
    server.close();
  }
}
