import { NextResponse } from 'next/server';
import { uhdClient } from '@/lib/uhd';
import { resolveSuperAdminActor } from '@/lib/admin-security';

// 检测多个上游 API 接口的状态。
// 上游可能没有单独的健康检查端点，因此这里使用轻量级只读请求推断可用性。
// Probe budgets must exceed a real upstream round-trip (~1.0-1.5s measured) or
// healthy endpoints get reported as outages whenever the network is merely slow.
const MEMBER_PROBE_TIMEOUT_MS = 7000;
const MEMBER_FETCH_TIMEOUT_MS = 6000;
const TRAFFIC_PROBE_TIMEOUT_MS = 15000;
const TOKEN_WARMUP_TIMEOUT_MS = 14000;

async function checkEndpoint(name: string, checkFn: () => Promise<any>, timeoutMs = MEMBER_PROBE_TIMEOUT_MS) {
  const start = Date.now();
  try {
    const data = await Promise.race([
      checkFn(),
      new Promise((_, reject) => setTimeout(() => reject(new Error('request timeout')), timeoutMs)),
    ]);
    const latency = Date.now() - start;
    return { name, status: 'online', latency, rawData: data };
  } catch (error: any) {
    console.error(`API Check Failed [${name}]:`, error.message);
    return { name, status: 'offline', latency: 0, error: '上游接口不可用' };
  }
}

export async function GET() {
  const auth = await resolveSuperAdminActor();
  if (auth.response) return auth.response;

  try {
    // Warm the shared token first. A cold login costs ~1.4s and would otherwise
    // be charged against the probe budgets, so the first status check after a
    // restart or an idle period used to report every endpoint as offline.
    let tokenReady = true;
    let tokenError = '';
    try {
      await Promise.race([
        uhdClient.warmUpToken(),
        new Promise((_, reject) => setTimeout(() => reject(new Error('token warm-up timeout')), TOKEN_WARMUP_TIMEOUT_MS)),
      ]);
    } catch (warmUpError: unknown) {
      tokenReady = false;
      tokenError = '上游登录接口不可用';
      console.error('Upstream token warm-up failed:', warmUpError);
    }

    if (!tokenReady) {
      // Login is the gate for every owner API; report the real reason instead of
      // making each probe burn its own timeout.
      return NextResponse.json({
        status: 'offline',
        trafficStatus: 'offline',
        endpoints: [
          { name: '登录接口', status: 'offline', latency: 0, error: tokenError },
          { name: '流量查询', status: 'offline', latency: 0, error: tokenError },
          { name: '获取下级用户', status: 'offline', latency: 0, error: tokenError },
          { name: '添加下级用户', status: 'offline', latency: 0, error: tokenError },
          { name: '删除下级用户', status: 'offline', latency: 0, error: tokenError },
          { name: '修改下级用户', status: 'offline', latency: 0, error: tokenError }
        ],
        traffic: null,
        error: tokenError
      });
    }

    // Perform actual checks on safe endpoints
    const [memberListCheck, trafficCheck] = await Promise.all([
      checkEndpoint('获取下级用户接口', () => uhdClient.getMembers(1, 1, undefined, undefined, MEMBER_FETCH_TIMEOUT_MS), MEMBER_PROBE_TIMEOUT_MS),
      // getTeamTraffic aggregates every member page, so it needs a much larger
      // budget than a single list call (it also caches for 5 minutes).
      checkEndpoint('流量查询接口', () => uhdClient.getTeamTraffic(), TRAFFIC_PROBE_TIMEOUT_MS)
    ]);

    // A successful member-list request proves login, token auth, and the owner/member
    // API are reachable. Traffic is a separate upstream host and should not make
    // member create/update/delete look broken when only quota lookup is unavailable.
    const memberApiHealthy = memberListCheck.status === 'online';
    
    // Extract traffic data if available
    let trafficData = null;
    if (trafficCheck.status === 'online' && trafficCheck.rawData && trafficCheck.rawData.data) {
        trafficData = trafficCheck.rawData.data;
    }

    const results = [
      { name: '登录接口', status: memberApiHealthy ? 'online' : 'offline', latency: memberListCheck.latency },
      { name: '流量查询', status: trafficCheck.status, latency: trafficCheck.latency },
      { name: '获取下级用户', status: memberListCheck.status, latency: memberListCheck.latency },
      { name: '添加下级用户', status: memberApiHealthy ? 'online' : 'offline', latency: memberListCheck.latency }, // Inferred
      { name: '删除下级用户', status: memberApiHealthy ? 'online' : 'offline', latency: memberListCheck.latency }, // Inferred
      { name: '修改下级用户', status: memberApiHealthy ? 'online' : 'offline', latency: memberListCheck.latency }  // Inferred
    ];

    return NextResponse.json({ 
      status: memberApiHealthy ? 'online' : 'offline',
      trafficStatus: trafficCheck.status,
      endpoints: results,
      traffic: trafficData
    });
  } catch (error: any) {
    return NextResponse.json({ 
      status: 'offline', 
      endpoints: [
        { name: '登录接口', status: 'offline', latency: 0 },
        { name: '流量查询', status: 'offline', latency: 0 },
        { name: '获取下级用户', status: 'offline', latency: 0 },
        { name: '添加下级用户', status: 'offline', latency: 0 },
        { name: '删除下级用户', status: 'offline', latency: 0 },
        { name: '修改下级用户', status: 'offline', latency: 0 }
      ],
      error: '上游状态检查失败'
    }, { status: 500 });
  }
}
