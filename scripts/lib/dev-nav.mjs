/**
 * 抗 dev-server 自动重启的导航。
 *
 * 为什么需要：Next dev 自带内存看门狗（`start-server.js`：每个请求结束后若
 * `used_heap_size > 0.8 * heap_size_limit` 就打印
 * `Server is approaching the used memory threshold, restarting...` 并自杀重启，
 * 只在 dev 生效）。任何长跑脚本（theme/responsive/locale sweep 都是 250-500 次
 * 页面加载）必然撞上，表现为在途导航被掐断：
 *   `page.goto: net::ERR_EMPTY_RESPONSE` 或 `net::ERR_ABORTED`
 * 这不是被测页面的 bug，而是服务器进程换了个身位——2026-09-18 的 locale-sweep
 * 全量跑就这样在 `/admin/users`、`/admin/products` 两次崩掉，把 870 条断言的
 * 结果全部丢掉（脚本崩溃后 cleanup 仍会跑，但已测部分不再输出汇总）。
 *
 * 处理原则：**只有连接层错误才重试**。HTTP 500、超时、hydration 失败都要照原样
 * 抛出去，否则会把真故障洗成"网络抖动"。
 */

/** 连接层错误：进程正在重启或还没起来。断言级失败不在其中。 */
const RETRYABLE = /ERR_EMPTY_RESPONSE|ERR_ABORTED|ERR_CONNECTION_REFUSED|ERR_CONNECTION_RESET|ERR_SOCKET_NOT_CONNECTED|ERR_NETWORK_CHANGED/;
/** 写请求只在这些错误上重试：TCP 尚未建立，服务端不可能收到请求体。 */
const WRITE_RETRYABLE = /ERR_CONNECTION_REFUSED|ERR_SOCKET_NOT_CONNECTED/;

async function ping(base, timeoutMs) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const res = await fetch(`${base}/api/ping`, { signal: controller.signal, redirect: 'manual' });
    return res.ok;
  } catch {
    return false;
  } finally {
    clearTimeout(timer);
  }
}

/** 等 dev server 重新 ready（重启窗口通常 3-5s，冷编译会更久）。 */
export async function waitForDevServer(base, { timeoutMs = 120000, onWait } = {}) {
  const deadline = Date.now() + timeoutMs;
  let ticks = 0;
  while (Date.now() < deadline) {
    if (await ping(base, 4000)) return true;
    ticks += 1;
    if (onWait && ticks % 5 === 0) onWait(ticks);
    await new Promise((r) => setTimeout(r, 1000));
  }
  return false;
}

/**
 * `page.goto` 的重试包装。用法与 goto 一致，额外返回是否重试过。
 * 重试前先确认服务器真的回来了，避免在重启窗口里连打三次都失败。
 */
export async function gotoResilient(page, url, options = {}, { base, attempts = 3, log } = {}) {
  const root = base || new URL(url).origin;
  let lastError;
  for (let attempt = 1; attempt <= attempts; attempt += 1) {
    try {
      await page.goto(url, options);
      return { attempts: attempt };
    } catch (error) {
      lastError = error;
      const message = String(error && error.message ? error.message : error);
      const retryable = attempt < attempts && RETRYABLE.test(message);
      if (!retryable) throw error;
      if (log) log(`导航被 dev-server 重启打断（第 ${attempt} 次），等它回来：${url}`);
      const back = await waitForDevServer(root);
      if (!back) throw lastError;
    }
  }
  throw lastError;
}

/**
 * `fetch(url).json()` 的重试包装，专治 dev 惰性编译把 500 HTML 页喂给 `res.json()`。
 *
 * 为什么这是**可重试**的、而 `gotoResilient` 却刻意不重试 HTTP 500：
 * 两者的 500 来源不同。`page.goto` 拿到的 500 是**被测页面自己**渲染失败（hydration
 * 崩、handler 抛），那是真故障。而直接 `fetch` 一个 API 时，Next dev 还可能在
 * **路由编译产物**上炸：重编译会非原子地重写 `.next/dev/*manifest.json`（写入前先截成
 * 0 字节），读取端 `JSON.parse(await readFile(...))` 撞上就抛
 * `SyntaxError: Unexpected end of JSON input`，路由回一个 **HTML** 500 页
 * （`next.config.ts` 的 `onDemandEntries` 注释里记录了这整族间歇性 500）。
 * 此时 `res.json()` 抛 `Unexpected token '<'`，脚本整个崩掉，已测的几百条断言
 * 全部丢失（2026-09-20 的 app-downloads-e2e 注入轮就是这样）。
 *
 * 鉴别口径：**看响应体是不是 JSON**，不看状态码。
 * - 非 2xx + body 以 `<` 开头 → Next 的编译竞态错误页，重试。
 * - 非 2xx + body 是 JSON → 路由**自己的** `try/catch` 产出的业务错误
 *   （例如 `/api/public/config` 的 `{"error":"Failed to fetch config"}`），
 *   这是真故障，立刻抛，绝不重试。
 * - 连接层错误（dev server 正在重启）→ 等它回来再重试，与 gotoResilient 同口径。
 *
 * @param {string} url 绝对地址
 * @param {object} [options]
 * @param {RequestInit} [options.init] 透传给 fetch（method/headers/body 等）
 * @param {number} [options.attempts] 总尝试次数，默认 4
 * @param {string} [options.base] 连接层重试前用来 ping 的 origin，默认取 url 的 origin
 * @param {(msg:string)=>void} [options.log] 每次重试打一行，便于事后看出"这里抖过"
 * @returns {Promise<any>} 解析后的 JSON
 */
export async function fetchJsonResilient(url, { init, attempts = 4, base, log } = {}) {
  const root = base || new URL(url).origin;
  let lastError;

  for (let attempt = 1; attempt <= attempts; attempt += 1) {
    let res;
    try {
      res = await fetch(url, { cache: 'no-store', ...init });
    } catch (error) {
      lastError = error;
      const message = String(error && error.message ? error.message : error);
      // 连接层失败 = 服务器进程正在换身位（内存看门狗自杀重启），等它回来。
      if (attempt >= attempts || !RETRYABLE.test(message)) throw error;
      if (log) log(`请求被 dev-server 重启打断（第 ${attempt} 次）：${url}`);
      if (!(await waitForDevServer(root))) throw lastError;
      continue;
    }

    const text = await res.text();

    if (res.ok) {
      try {
        return JSON.parse(text);
      } catch (error) {
        // 2xx 却解析不出 JSON：同样可能是竞态把 HTML 塞进来了。
        if (attempt < attempts && /^\s*</.test(text)) {
          lastError = error;
          if (log) log(`2xx 响应体不是 JSON，按编译竞态重试（第 ${attempt} 次）：${url}`);
          await new Promise((r) => setTimeout(r, 400 * attempt));
          continue;
        }
        throw new Error(`${url} 返回 ${res.status} 但响应体不是 JSON：${text.slice(0, 200)}`);
      }
    }

    if (/^\s*</.test(text)) {
      lastError = new Error(`${url} 返回 ${res.status}（HTML 错误页，疑似 dev 编译竞态）`);
      if (attempt >= attempts) throw lastError;
      if (log) log(`HTTP ${res.status} + HTML 错误页，按编译竞态重试（第 ${attempt} 次）：${url}`);
      // 退避要给重编译留出时间；顺手确认服务器还活着。
      await waitForDevServer(root, { timeoutMs: 30000 }).catch(() => undefined);
      await new Promise((r) => setTimeout(r, 500 * attempt));
      continue;
    }

    // JSON 形态的失败是路由自己抛出来的业务错误 —— 真故障，原样报出去。
    throw new Error(`${url} 返回 ${res.status}：${text.slice(0, 300)}`);
  }

  throw lastError;
}

/**
 * `page.request` / `context.request` 版本的上游重试包装。
 *
 * 不能直接改用 `fetchJsonResilient`：Playwright APIRequestContext 会自动带上
 * 当前 context 的 cookie，而后台、团队等接口必须依赖登录态；Node 的全局
 * `fetch` 看不到浏览器 cookie，直接替换会把已登录请求变成 401。
 *
 * 与 `fetchJsonResilient` 采用同一判据：连接层错误和 HTML 编译错误页才重试；
 * 非 2xx 的 JSON 响应是接口自己返回的业务错误，原样返回给调用方，不重试。
 *
 * 返回一个轻量响应快照，保留调用方需要的 `status`/`body`/`text`：
 *   const { status, body } = await requestJsonResilient(page.request, url);
 *
 * @param {{fetch: (url: string, options?: object) => Promise<any>}} request Playwright APIRequestContext
 * @param {string} url 绝对地址
 * @param {object} [options] 透传给 request.fetch（method/data/headers 等）
 * @param {object} [retry]
 * @param {number} [retry.attempts] 总尝试次数，默认 4
 * @param {string} [retry.base] 连接层重试前用来 ping 的 origin，默认取 url 的 origin
 * @param {(msg:string)=>void} [retry.log] 每次重试打一行，便于事后看出"这里抖过"
 */
export async function requestJsonResilient(request, url, options = {}, { attempts = 4, base, log } = {}) {
  const root = base || new URL(url).origin;
  const method = String(options.method || 'GET').toUpperCase();
  const write = !['GET', 'HEAD', 'OPTIONS'].includes(method);
  let lastError;

  for (let attempt = 1; attempt <= attempts; attempt += 1) {
    let response;
    try {
      response = await request.fetch(url, options);
    } catch (error) {
      lastError = error;
      const message = String(error && error.message ? error.message : error);
      const retryable = write ? WRITE_RETRYABLE.test(message) : RETRYABLE.test(message);
      if (attempt >= attempts || !retryable) throw error;
      if (log) log(`请求被 dev-server 重启打断（第 ${attempt} 次）：${url}`);
      if (!(await waitForDevServer(root))) throw lastError;
      continue;
    }

    const text = await response.text();
    const snapshot = {
      status: response.status(),
      ok: response.ok(),
      text,
      response,
    };

    // HTML 响应只可能来自 Next dev 的编译错误页；无论状态码多少都重试。
    if (/^\s*</.test(text)) {
      lastError = new Error(`${url} 返回 ${response.status()}（HTML 错误页，疑似 dev 编译竞态）`);
      if (attempt >= attempts) throw lastError;
      if (log) log(`HTTP ${response.status()} + HTML 错误页，按编译竞态重试（第 ${attempt} 次）：${url}`);
      await waitForDevServer(root, { timeoutMs: 30000 }).catch(() => undefined);
      await new Promise((r) => setTimeout(r, 500 * attempt));
      continue;
    }

    if (text.length === 0) return { ...snapshot, body: null };

    try {
      return { ...snapshot, body: JSON.parse(text) };
    } catch (error) {
      // JSON 形态的失败是路由自己抛出来的业务错误；非 JSON 的 2xx 则说明接口
      // 契约坏了。两者都不重试，避免把真故障洗成网络抖动。
      throw new Error(`${url} 返回 ${response.status()} 但响应体不是 JSON：${text.slice(0, 200)}`, { cause: error });
    }
  }

  throw lastError;
}
