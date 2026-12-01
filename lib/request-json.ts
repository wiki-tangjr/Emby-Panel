import { NextResponse } from 'next/server';

/**
 * 读 JSON 请求体，并把「请求体不是合法 JSON」与「服务端自己出错」分开。
 *
 * 为什么不能直接 `await request.json()` 然后交给 handler 的兜底 catch：那样一个
 * 坏掉的请求体会被记成 **500**。这不只是语义洁癖 —— 500 会进错误监控、会让调用方
 * 判定「服务端故障，重试即可」，而真实原因是**客户端发来的字节不完整**。
 *
 * dev 下这尤其常见：webpack 在请求飞行中重建路由模块时会把请求体截断成空串，
 * handler 于是抛 `SyntaxError: Unexpected end of JSON input`。dev 日志里出现过
 * 18 次，每一次紧随其后的 500 耗时都 ≈ 它自己的 compile 耗时（871ms/859ms、
 * 5.5s/5.5s、1521ms/1507ms），且重试立刻 200 —— 证明请求是被重建吃掉的，
 * 而不是 handler 逻辑真的失败。
 *
 * 约定：解析失败一律 **400** + `error: 'Invalid JSON body'`，让调用方能明确区分
 * 「我发的东西不对」与「服务器炸了」。注意 400/403 的鉴权短路仍应先于本函数：
 * 未授权请求不该拿到关于请求体格式的任何信息。
 */
export type JsonBodyResult<T> =
  | { ok: true; body: T }
  | { ok: false; response: NextResponse };

export async function readJsonBody<T = Record<string, unknown>>(
  request: Request,
): Promise<JsonBodyResult<T>> {
  let raw: string;
  try {
    raw = await request.text();
  } catch {
    return {
      ok: false,
      response: NextResponse.json({ error: 'Unreadable request body' }, { status: 400 }),
    };
  }

  if (!raw.trim()) {
    return {
      ok: false,
      response: NextResponse.json({ error: 'Invalid JSON body' }, { status: 400 }),
    };
  }

  try {
    return { ok: true, body: JSON.parse(raw) as T };
  } catch {
    return {
      ok: false,
      response: NextResponse.json({ error: 'Invalid JSON body' }, { status: 400 }),
    };
  }
}
