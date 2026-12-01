#!/usr/bin/env node
/**
 * Disposable, loopback-only SMTP sink for production-mode release E2E.
 * It writes the existing test scripts' JSON observation format, but it is a
 * separate process: the production app still sends via SMTP and never spools.
 * Run only against a disposable database/project; use dummy SMTP credentials.
 */
import net from 'node:net';
import fs from 'node:fs/promises';
import path from 'node:path';

const port = Number(process.env.SMTP_PORT);
const directory = process.env.MAIL_SPOOL_DIR;
if (!Number.isInteger(port) || port < 1024 || port > 65535 || !path.isAbsolute(directory || '')) {
  throw new Error('SMTP_PORT and absolute MAIL_SPOOL_DIR are required');
}
const safeRecipient = (to) => to.replace(/[^a-zA-Z0-9._@-]/g, '_');
let delivered = 0;
const sockets = new Set();

function unfold(headers) {
  return headers.replace(/\r?\n[\t ]+/g, ' ');
}
function header(raw, name) {
  const match = new RegExp(`^${name}:\\s*(.*)$`, 'im').exec(unfold(raw));
  return match?.[1] || '';
}
function decodeMimeWords(text) {
  // RFC 2047: folding whitespace between two encoded-words is not display text.
  return text.replace(/(=\?utf-8\?[bq]\?[^?]+\?=)\s+(?==\?utf-8\?[bq]\?)/gi, '$1')
    .replace(/=\?utf-8\?([bq])\?([^?]+)\?=/gi, (_, encoding, value) => {
    if (encoding.toLowerCase() === 'b') return Buffer.from(value, 'base64').toString('utf8');
    return Buffer.from(value.replace(/_/g, ' ').replace(/=([0-9a-f]{2})/gi, (_, hex) => String.fromCharCode(parseInt(hex, 16))), 'binary').toString('utf8');
  });
}
function decodeBody(body, encoding) {
  if (/base64/i.test(encoding)) return Buffer.from(body.replace(/\s+/g, ''), 'base64').toString('utf8');
  if (/quoted-printable/i.test(encoding)) {
    return Buffer.from(body.replace(/=\r?\n/g, '').replace(/=([0-9a-f]{2})/gi, (_, hex) => String.fromCharCode(parseInt(hex, 16))), 'binary').toString('utf8');
  }
  return body;
}
function parseMessage(raw) {
  const divider = /\r?\n\r?\n/.exec(raw);
  if (!divider) throw new Error('SMTP message has no header/body divider');
  const headers = raw.slice(0, divider.index);
  const body = raw.slice(divider.index + divider[0].length);
  if (!/^text\/html\b/i.test(header(headers, 'content-type'))) {
    throw new Error('SMTP capture expects a single HTML part');
  }
  return { subject: decodeMimeWords(header(headers, 'subject')), html: decodeBody(body, header(headers, 'content-transfer-encoding')) };
}

async function store(raw, recipients) {
  const { subject, html } = parseMessage(raw);
  await fs.mkdir(directory, { recursive: true, mode: 0o700 });
  for (const to of recipients) {
    delivered += 1;
    const name = `${Date.now()}-${String(delivered).padStart(8, '0')}-${safeRecipient(to)}.json`;
    await fs.writeFile(path.join(directory, name), JSON.stringify({ to, subject, html, createdAt: new Date().toISOString() }, null, 2), { mode: 0o600, flag: 'wx' });
  }
}

const server = net.createServer((socket) => {
  sockets.add(socket);
  socket.on('close', () => sockets.delete(socket));
  socket.setTimeout(20000, () => socket.destroy());
  // Nodemailer may close a connection while a queued capture is still being
  // processed (for example after a test timeout). Treat that client reset as
  // a normal disposable-fixture event instead of letting an unhandled socket
  // error terminate the SMTP sink and turn every later mail assertion into a
  // false product failure.
  socket.on('error', () => sockets.delete(socket));
  socket.write('220 local-capture ESMTP\r\n');
  let buffer = '';
  let auth = '';
  let authenticated = false;
  let inData = false;
  let bytes = 0;
  let lines = [];
  let recipients = [];
  let processing = Promise.resolve();
  const respond = (message) => { if (!socket.destroyed) socket.write(message + '\r\n'); };
  socket.on('data', (chunk) => {
    buffer += chunk.toString('utf8');
    if (buffer.length > 3_000_000) { respond('552 message too large'); socket.destroy(); return; }
    let eol;
    while ((eol = buffer.indexOf('\r\n')) !== -1) {
      const line = buffer.slice(0, eol);
      buffer = buffer.slice(eol + 2);
      if (inData) {
        if (line === '.') {
          inData = false;
          const message = lines.join('\r\n');
          const to = [...recipients];
          lines = []; recipients = []; bytes = 0;
          processing = processing.then(() => store(message, to)).then(
            () => respond('250 queued locally'),
            () => respond('554 invalid captured message'),
          );
        } else {
          bytes += line.length + 2;
          if (bytes > 2_000_000) { respond('552 message too large'); socket.destroy(); return; }
          lines.push(line.startsWith('..') ? line.slice(1) : line);
        }
        continue;
      }
      if (auth) {
        if (auth === 'user') { auth = 'pass'; respond('334 UGFzc3dvcmQ6'); }
        else { auth = ''; authenticated = true; respond('235 authenticated'); }
        continue;
      }
      const [verb, ...parts] = line.split(/\s+/);
      switch (verb?.toUpperCase()) {
        case 'EHLO': respond('250-local-capture\r\n250-AUTH PLAIN LOGIN\r\n250 SIZE 2000000'); break;
        case 'HELO': respond('250 local-capture'); break;
        case 'AUTH':
          if (parts[0]?.toUpperCase() === 'PLAIN' && parts[1]) { authenticated = true; respond('235 authenticated'); }
          else if (parts[0]?.toUpperCase() === 'LOGIN') { auth = 'user'; respond('334 VXNlcm5hbWU6'); }
          else respond('504 authentication method not supported');
          break;
        case 'MAIL': if (authenticated) { recipients = []; respond('250 sender accepted'); } else respond('530 authentication required'); break;
        case 'RCPT': {
          const match = /^TO:<([^>]+)>/i.exec(parts.join(' '));
          if (!authenticated || !match) respond('550 invalid recipient');
          else { recipients.push(match[1].toLowerCase()); respond('250 recipient accepted'); }
          break;
        }
        case 'DATA': if (recipients.length) { inData = true; respond('354 end with <CRLF>.<CRLF>'); } else respond('503 no recipients'); break;
        case 'RSET': recipients = []; lines = []; inData = false; respond('250 reset'); break;
        case 'NOOP': respond('250 ok'); break;
        case 'QUIT': respond('221 goodbye'); socket.end(); break;
        default: respond('502 command not implemented');
      }
    }
  });
});
server.listen(port, '127.0.0.1', () => console.log(`smtp_capture_listening=127.0.0.1:${port}`));
process.on('SIGTERM', () => {
  console.log(`smtp_capture_delivered=${delivered}`);
  for (const socket of sockets) socket.destroy();
  server.close();
});
