import { NextResponse } from 'next/server';
import fs from 'fs';
import path from 'path';
import { randomUUID } from 'crypto';
import { resolveSuperAdminActor } from '@/lib/admin-security';
import { readJsonBody } from '@/lib/request-json';

// Same runtime config directory as lib/uhd.ts: deployed builds may be read-only.
const RUNTIME_ROOT = process.env.PANEL_PROJECT_ROOT
  ? path.resolve(process.env.PANEL_PROJECT_ROOT)
  : process.cwd();
const CONFIG_DIR = process.env.PANEL_CONFIG_DIR
  ? path.resolve(process.env.PANEL_CONFIG_DIR)
  : path.join(RUNTIME_ROOT, 'config');
const CONFIG_PATH = path.join(CONFIG_DIR, 'uhd.json');
const API_KEYS = ['uhd_api_url', 'uhd_traffic_api_url', 'uhd_username', 'uhd_password', 'uhd_admin_id'] as const;

// Helper to ensure config dir exists
function ensureConfigDir() {
  const dir = path.dirname(CONFIG_PATH);
  if (!fs.existsSync(dir)) {
    fs.mkdirSync(dir, { recursive: true });
  }
}

export async function GET() {
  const auth = await resolveSuperAdminActor();
  if (auth.response) return auth.response;

  try {
    if (fs.existsSync(CONFIG_PATH)) {
      const content = fs.readFileSync(CONFIG_PATH, 'utf-8');
      return NextResponse.json(JSON.parse(content));
    }
    return NextResponse.json({});
  } catch (error) {
    console.error('Failed to read upstream config:', error);
    return NextResponse.json({}, { status: 500 });
  }
}

export async function POST(request: Request) {
  const auth = await resolveSuperAdminActor();
  if (auth.response) return auth.response;

  try {
    // 请求体必须**先于** ensureConfigDir()/writeFileSync 校验通过：本 handler 是
    // 全量覆盖（把整个 config/uhd.json 重写一遍），所以一个解析失败的请求体若
    // 落进下面的兜底 catch，虽然不会写文件，但也分不清是「客户端发了空 body」
    // 还是「服务端写盘失败」—— 两者都报 500，运营者无从判断凭据是否还安全。
    // 用 readJsonBody 把它明确成 400，并且**在任何写盘动作之前**返回。
    const parsed = await readJsonBody<Record<string, string>>(request);
    if (!parsed.ok) return parsed.response;
    const body = parsed.body;
    // An incomplete authenticated request must never silently clear saved credentials.
    // Empty strings are valid when the administrator explicitly clears a field.
    if (!body || typeof body !== 'object' || !API_KEYS.every((key) => typeof body[key] === 'string')) {
      return NextResponse.json({ error: '完整的上游配置字段均为必填（值可以为空字符串）' }, { status: 400 });
    }

    const config = {
      uhd_api_url: body.uhd_api_url || '',
      uhd_traffic_api_url: body.uhd_traffic_api_url || '',
      uhd_username: body.uhd_username || '',
      uhd_password: body.uhd_password || '',
      uhd_admin_id: body.uhd_admin_id || ''
    };

    // Unrelated site settings auto-save may submit unchanged upstream fields. Preserve
    // credentials byte-for-byte; an empty installation must not gain a blank config.
    const existing = fs.existsSync(CONFIG_PATH) ? JSON.parse(fs.readFileSync(CONFIG_PATH, 'utf-8')) : null;
    // Missing keys in an empty installation are semantically the same as the
    // empty strings submitted by the settings form. Treat that representation
    // as unchanged so an unrelated auto-save cannot materialize a new blank
    // upstream config file. Non-empty values still require an explicit rewrite,
    // including the deliberate action of clearing saved credentials.
    const unchanged = existing && typeof existing === 'object' && !Array.isArray(existing)
      && API_KEYS.every((key) => String(existing[key] ?? '') === config[key]);
    if (!unchanged && (existing !== null || API_KEYS.some((key) => config[key] !== ''))) {
      ensureConfigDir();
      const temporary = `${CONFIG_PATH}.${process.pid}.${randomUUID()}.tmp`;
      try {
        fs.writeFileSync(temporary, JSON.stringify(config, null, 2), { flag: 'wx', mode: 0o600 });
        fs.renameSync(temporary, CONFIG_PATH);
      } finally {
        if (fs.existsSync(temporary)) fs.unlinkSync(temporary);
      }
    }
    return NextResponse.json({ success: true });
  } catch (error) {
    console.error('Failed to save upstream config:', error);
    return NextResponse.json({ error: 'Failed to save config' }, { status: 500 });
  }
}
