/**
 * 后台「加密方式」(smtp_encryption) 的线路级验证 —— 不依赖 dev server、不写库。
 *
 * 为什么需要它：这个开关长期是「只写不读」的死配置，`lib/mail.ts` 只按端口
 * 推断 `secure`，于是运营选了「无」仍可能被机会性升级、选了「STARTTLS」在
 * 中继不支持时会静默降级明文。修复后必须证明**真实线路**行为随之改变，
 * 而 SMTP 线路没法靠读代码断言，只能对打一个假中继观测实际发出的命令。
 *
 * 做法：用 jiti 加载真实的 `lib/mail.ts`（不复制其逻辑），把导出的
 * `smtpTransportOptions()` 结果原样喂给 nodemailer，连本地假 SMTP 服务器，
 * 检查：
 *   A 组 决策函数：ssl / starttls / none / 未设置(465) / 未设置(587) 五种映射。
 *   B 组 线路行为：明文不发 STARTTLS、STARTTLS 强制升级且在 TLS 内继续投递、
 *        中继不支持时硬失败不降级、隐式 TLS 可投递、打到明文端口时无 SMTP 会话。
 *
 * 进程内 NODE_TLS_REJECT_UNAUTHORIZED=0 只豁免本进程对自签证书的校验。
 * 证书现场用 openssl 生成到 config/.smtp-check-*.pem（2 天有效，git 忽略）；
 * 没有 openssl 且无可用缓存时，TLS 场景如实跳过而不是假红/假绿。
 *
 * 运行：nice -n 15 node scripts/smtp-encryption-check.mjs
 */
import net from 'node:net';
import tls from 'node:tls';
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';

const execFileAsync = promisify(execFile);
process.env.NODE_TLS_REJECT_UNAUTHORIZED = '0';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
let pass = 0, fail = 0, skipped = 0;

const check = (name, ok, detail = '') => {
  if (ok) { pass++; console.log(`  ok   ${name}`); }
  else { fail++; console.log(`  FAIL ${name}${detail ? ' :: ' + detail : ''}`); }
};

/** 证书还有一分钟以上有效期才算可用，避免跑一半过期。 */
function certStillValid(pem) {
  try {
    return new Date(new crypto.X509Certificate(pem).validTo).getTime() - Date.now() > 60_000;
  } catch {
    return false;
  }
}

/** 现场自签一对 localhost 证书；拿不到 openssl 就退回缓存，都没有则返回 null。 */
async function selfSignedPair() {
  const dir = path.join(ROOT, 'config');
  const certFile = path.join(dir, '.smtp-check-cert.pem');
  const keyFile = path.join(dir, '.smtp-check-key.pem');
  if (fs.existsSync(certFile) && fs.existsSync(keyFile)) {
    const pem = fs.readFileSync(certFile, 'utf8');
    if (certStillValid(pem)) return { cert: fs.readFileSync(certFile), key: fs.readFileSync(keyFile), source: 'cached' };
  }
  try {
    await fs.promises.mkdir(dir, { recursive: true });
    await execFileAsync('openssl', [
      'req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-days', '2',
      '-subj', '/CN=localhost', '-keyout', keyFile, '-out', certFile,
    ]);
    return { cert: fs.readFileSync(certFile), key: fs.readFileSync(keyFile), source: 'openssl' };
  } catch {
    return { cert: null, key: null, source: 'unavailable' };
  }
}

const pair = await selfSignedPair();
const CERT = pair.cert;
const KEY = pair.key;

const { createJiti } = await import(path.join(ROOT, 'node_modules/jiti/lib/jiti.mjs'));
const jiti = createJiti(path.join(ROOT, 'package.json'), { alias: { '@': ROOT }, moduleCache: false });
const { smtpTransportOptions } = await jiti.import(path.join(ROOT, 'lib/mail.ts'));
const nodemailer = (await import(path.join(ROOT, 'node_modules/nodemailer/lib/nodemailer.js'))).default;

/**
 * 把一条 socket 接上 SMTP 会话。明文与 STARTTLS 升级后**共用同一个处理器**：
 * 升级后若没人应答，nodemailer 会永久等待，脚本表现为挂死而不是失败。
 * 同理 `greet=false`，因为升级后不能再发一次 220，否则响应流错位。
 */
function attachSession(sock, cmds, opts, tag = '', greet = true) {
  const say = (s) => { try { sock.write(s); } catch {} };
  if (greet) say(`220 ${tag}fake ESMTP\r\n`);
  sock.on('data', (buf) => {
    for (const line of String(buf).split(/\r?\n/)) {
      const cmd = line.trim();
      if (!cmd) continue;
      cmds.push(tag + cmd);
      const verb = cmd.split(/\s+/)[0].toUpperCase();
      if (verb === 'EHLO' || verb === 'HELO') {
        say(`250-${tag}fake\r\n250-${opts.advertiseStarttls ? 'STARTTLS' : '8BITMIME'}\r\n250 AUTH PLAIN LOGIN\r\n`);
      } else if (verb === 'STARTTLS') {
        if (!opts.advertiseStarttls) { say('502 not implemented\r\n'); continue; }
        say('220 ready\r\n');
        const secure = new tls.TLSSocket(sock, { isServer: true, key: KEY, cert: CERT });
        secure.on('error', () => {});
        attachSession(secure, cmds, { ...opts, advertiseStarttls: false }, '[tls] ', false);
      } else if (verb === 'AUTH') say('235 ok\r\n');
      else if (verb === 'MAIL') say('250 ok\r\n');
      else if (verb === 'RCPT') say('250 ok\r\n');
      else if (verb === 'DATA') say('354 go\r\n');
      else if (cmd === '.') say('250 accepted\r\n');
      else if (verb === 'QUIT') { say('221 bye\r\n'); sock.end(); }
      else say('250 ok\r\n');
    }
  });
  sock.on('error', () => {});
}

function startPlainSmtp(port, advertiseStarttls) {
  const cmds = [];
  const server = net.createServer((sock) => attachSession(sock, cmds, { advertiseStarttls }));
  return new Promise((r) => server.listen(port, '127.0.0.1', () => r({ server, cmds })));
}

/** 隐式 TLS（465 式）：连接一建立就是 TLS。 */
function startImplicitTlsSmtp(port) {
  const cmds = [];
  const server = tls.createServer({ key: KEY, cert: CERT }, (sock) => attachSession(sock, cmds, { advertiseStarttls: false }));
  return new Promise((r) => server.listen(port, '127.0.0.1', () => r({ server, cmds })));
}

async function sendAgainst(port, encryption) {
  const transport = nodemailer.createTransport({
    host: '127.0.0.1', port, auth: { user: 'u', pass: 'p' },
    tls: { rejectUnauthorized: false }, connectionTimeout: 8000, greetingTimeout: 8000,
    ...smtpTransportOptions({ port, encryption }),   // 被测函数的产物，不手抄
  });
  try {
    await transport.sendMail({ from: 'u@fake', to: 'r@fake', subject: 's', text: 'b' });
    return { ok: true, err: '' };
  } catch (e) { return { ok: false, err: String(e.message).slice(0, 110) }; }
}

/** 证书不可用时如实跳过，不让环境缺失误报成产品失败。 */
async function tlsScenario(label, fn) {
  if (!CERT) { skipped++; console.log(`  skip ${label}（本机没有 openssl，也无可用缓存证书）`); return; }
  await fn();
}

const brief = (cmds) => cmds.join('|').slice(0, 160);

console.log('\n=== A. 真实决策函数 smtpTransportOptions ===');
const cases = [
  [{ port: 465, encryption: 'ssl' }, { secure: true }, 'ssl -> 隐式 TLS'],
  [{ port: 587, encryption: 'starttls' }, { secure: false, requireTLS: true }, 'starttls -> 强制 STARTTLS'],
  [{ port: 587, encryption: 'none' }, { secure: false, ignoreTLS: true }, 'none -> 真明文（拒绝升级）'],
  [{ port: 465, encryption: undefined }, { secure: true }, '未设置 + 465 -> 沿用旧的端口推断（无回归）'],
  [{ port: 587, encryption: undefined }, { secure: false }, '未设置 + 587 -> 机会性升级（旧行为）'],
];
for (const [cfg, want, label] of cases) {
  const got = smtpTransportOptions(cfg);
  check(label, JSON.stringify(got) === JSON.stringify(want), `got=${JSON.stringify(got)} want=${JSON.stringify(want)}`);
}

console.log('\n=== B. 真实线路行为（假 SMTP 服务器 + 真实选项） ===');
{
  const { server, cmds } = await startPlainSmtp(2587, true);
  const r = await sendAgainst(2587, 'none');
  check('none: 投递成功', r.ok, r.err);
  check('none: 收到 EHLO（明文线路）', cmds.some((c) => c.toUpperCase().startsWith('EHLO')), brief(cmds));
  check('none: 没有发出 STARTTLS（选「无」即真明文）', !cmds.some((c) => c.toUpperCase().startsWith('STARTTLS')), brief(cmds));
  check('none: 明文线路完成 MAIL FROM', cmds.some((c) => c.toUpperCase().startsWith('MAIL')), brief(cmds));
  server.close();
}
await tlsScenario('starttls: 中继支持', async () => {
  const { server, cmds } = await startPlainSmtp(2588, true);
  const r = await sendAgainst(2588, 'starttls');
  check('starttls: 中继支持时投递成功', r.ok, r.err);
  check('starttls: 客户端发出 STARTTLS', cmds.some((c) => c.toUpperCase().startsWith('STARTTLS')), brief(cmds));
  check('starttls: 升级后在 TLS 内继续', cmds.some((c) => c.startsWith('[tls]')), brief(cmds));
  check('starttls: TLS 内完成 MAIL FROM', cmds.some((c) => c.startsWith('[tls] MAIL')), brief(cmds));
  server.close();
});
await tlsScenario('starttls: 中继不支持', async () => {
  const { server, cmds } = await startPlainSmtp(2589, false);
  const r = await sendAgainst(2589, 'starttls');
  check('starttls: 中继不支持时硬失败（不静默降级）', !r.ok, '竟然成功了');
  check('starttls: 失败信息提到 STARTTLS', /STARTTLS/i.test(r.err), r.err);
  check('starttls: 拒绝明文投递（无 MAIL FROM）', !cmds.some((c) => c.toUpperCase().startsWith('MAIL')), brief(cmds));
  server.close();
});
await tlsScenario('ssl: 隐式 TLS', async () => {
  const { server, cmds } = await startImplicitTlsSmtp(2465);
  const r = await sendAgainst(2465, 'ssl');
  check('ssl: 隐式 TLS 投递成功', r.ok, r.err);
  check('ssl: 服务器在 TLS 内收到 EHLO', cmds.some((c) => c.toUpperCase().startsWith('EHLO')), brief(cmds));
  check('ssl: TLS 内完成 MAIL FROM', cmds.some((c) => c.toUpperCase().startsWith('MAIL')), brief(cmds));
  server.close();
});
await tlsScenario('ssl: 打到明文端口', async () => {
  const { server, cmds } = await startPlainSmtp(2590, true);
  const r = await sendAgainst(2590, 'ssl');
  check('ssl: 打到明文端口时失败（secure:true 生效）', !r.ok, '竟然成功了');
  // 客户端确实连上了，但只发出 TLS 握手字节：明文端口上不存在任何可解析的 SMTP 命令
  check('ssl: 明文端口上没有 SMTP 会话（只有 TLS 握手字节）',
    !cmds.some((c) => /^(EHLO|HELO|MAIL|STARTTLS)/i.test(c.trim())), brief(cmds).slice(0, 60));
  server.close();
});

console.log(`\n${pass}/${pass + fail} passed${fail ? `  (${fail} FAIL)` : ''}${skipped ? `  (${skipped} 个场景跳过)` : ''}`);
console.log(`NOTE 证书来源: ${pair.source}`);
process.exit(fail ? 1 : 0);
