import test from 'node:test';
import assert from 'node:assert/strict';
import { inspectMailTestSink } from '../scripts/lib/mail-test-sink.mjs';

const readNone = () => null;
const capture = {
  PANEL_SMTP_CAPTURE: '1', PANEL_SERVER_NODE_ENV: 'production',
  SMTP_HOST: '127.0.0.1', SMTP_PORT: '25255', SMTP_USER: 'fixture',
  SMTP_PASS: 'local-only', SMTP_FROM: 'fixture@t.local', SMTP_ENCRYPTION: 'none',
};

test('production accepts explicit local SMTP capture, not app-level spool', () => {
  assert.deepEqual(inspectMailTestSink(readNone, capture).mode, 'capture');
  assert.equal(inspectMailTestSink(readNone, { ...capture, MAIL_SPOOL: '1' }).safe, false);
});
test('external or database-overridden relay is rejected', () => {
  assert.equal(inspectMailTestSink(readNone, { ...capture, SMTP_HOST: 'mail.example.test' }).safe, false);
  assert.equal(inspectMailTestSink(readNone, { ...capture, SMTP_HOST: 'localhost' }).safe, false);
  assert.equal(inspectMailTestSink((key) => key === 'smtp_host' ? 'mail.example.test' : null, capture).safe, false);
  assert.equal(inspectMailTestSink((key) => key === 'smtp_port' ? '587' : null, capture).safe, false);
  assert.equal(inspectMailTestSink(readNone, { ...capture, SMTP_ENCRYPTION: 'starttls' }).safe, false);
});
test('development spool remains available but production never silently uses it', () => {
  assert.equal(inspectMailTestSink(readNone, {}).mode, 'spool');
  assert.equal(inspectMailTestSink(readNone, { PANEL_SERVER_NODE_ENV: 'production' }).safe, false);
  assert.equal(inspectMailTestSink(readNone, { NODE_ENV: 'production' }).safe, false);
  assert.equal(inspectMailTestSink(readNone, { SMTP_HOST: '127.0.0.1' }).safe, false);
});
