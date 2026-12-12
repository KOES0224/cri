import test from 'node:test';
import assert from 'node:assert/strict';
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import { sendEmail } from '../src/lib/notify';

/**
 * What the site concludes from the mail service's answer (src/lib/notify.ts). The acceptance letter depends on it: a
 * clear refusal means nothing reached the family (the letter's record is removed), anything else means it may have
 * arrived (the record stays as "not confirmed"). A local server plays the mail service; nothing is sent anywhere.
 */
const read = (request: IncomingMessage) => new Promise<string>((resolve) => { let body = ''; request.on('data', (chunk) => { body += chunk; }); request.on('end', () => resolve(body)); });

test('a refusal is certain; no answer, a broken answer or a server error is not', async () => {
  const server = createServer(async (request: IncomingMessage, response: ServerResponse) => {
    const subject = String(JSON.parse(await read(request) || '{}').subject ?? '');
    const json = (status: number, body: unknown) => { response.writeHead(status, { 'content-type': 'application/json' }); response.end(JSON.stringify(body)); };
    if (subject === 'accepted') return json(200, { id: 're-test-1' });
    if (subject === 'refused') return json(403, { statusCode: 403, name: 'validation_error', message: 'The example.test domain is not verified.' });
    if (subject === 'quota') return json(429, { statusCode: 429, name: 'daily_quota_exceeded', message: 'You have reached your daily email sending quota.' });
    if (subject === 'server error') return json(500, { statusCode: 500, name: 'internal_server_error', message: 'Something went wrong.' });
    if (subject === 'not json') { response.writeHead(502, { 'content-type': 'text/html' }); return response.end('<html>Bad gateway</html>'); }
    if (subject === 'same key twice') return json(409, { statusCode: 409, name: 'concurrent_idempotent_requests', message: 'Same idempotency key used while original request is still in progress.' });
    request.socket.destroy(); // "cut off": the connection ends without an answer
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const before = { key: process.env.RESEND_API_KEY, from: process.env.AUTH_EMAIL_FROM, base: process.env.RESEND_BASE_URL };
  const quiet = { error: console.error };
  console.error = () => {};
  try {
    process.env.RESEND_API_KEY = 're_test_key';
    process.env.AUTH_EMAIL_FROM = ' CRI Admissions <admissions@example.test>\n';
    process.env.RESEND_BASE_URL = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    const send = (subject: string) => sendEmail({ to: 'family@example.test', subject, text: 'test' });

    assert.deepEqual(await send('accepted'), { sent: true, id: 're-test-1' });
    // The mail service said no: certain, nothing went out.
    assert.deepEqual(await send('refused'), { sent: false, error: 'The example.test domain is not verified.' });
    assert.deepEqual(await send('quota'), { sent: false, error: 'You have reached your daily email sending quota.' });
    // Everything else may have gone out.
    for (const subject of ['server error', 'not json', 'same key twice', 'cut off']) {
      const result = await send(subject);
      assert.equal(result.sent, false, subject);
      assert.equal(result.uncertain, true, subject);
    }
    // Nothing listening at all (the port of a server that was just closed).
    await new Promise<void>((resolve) => server.close(() => resolve()));
    const nobody = await send('accepted');
    assert.deepEqual({ sent: nobody.sent, uncertain: nobody.uncertain }, { sent: false, uncertain: true });
  } finally {
    console.error = quiet.error;
    if (server.listening) await new Promise<void>((resolve) => server.close(() => resolve()));
    for (const [name, value] of [['RESEND_API_KEY', before.key], ['AUTH_EMAIL_FROM', before.from], ['RESEND_BASE_URL', before.base]] as const) {
      if (value === undefined) delete process.env[name]; else process.env[name] = value;
    }
  }
});
