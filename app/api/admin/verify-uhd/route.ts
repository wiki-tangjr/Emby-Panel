import { NextResponse } from 'next/server';
import axios from 'axios';
import https from 'https';
import { resolveSuperAdminActor } from '@/lib/admin-security';

const agent = new https.Agent({  
  rejectUnauthorized: false
});

export async function POST(request: Request) {
  const auth = await resolveSuperAdminActor();
  if (auth.response) {
    return NextResponse.json(
      { success: false, error: auth.response.status === 401 ? 'Unauthorized' : 'Forbidden' },
      { status: auth.response.status },
    );
  }

  try {
    const { url, type } = await request.json();
    
    if (!url) {
      return NextResponse.json({ success: false, error: 'URL is required' }, { status: 400 });
    }

    const start = Date.now();
    let checkUrl = url;
    let method = 'GET';
    let data = null;

    // Remove trailing slash
    const cleanUrl = url.replace(/\/$/, '');

    if (type === 'api') {
      // Check auth endpoint - likely POST
      // We don't have credentials here, so we expect 400 or 401, which means network is OK
      checkUrl = `${cleanUrl}/auth/login`;
      method = 'POST';
      data = { username: 'ping', password: 'ping' };
    } else if (type === 'traffic') {
      // Check traffic endpoint - likely GET
      checkUrl = `${cleanUrl}/user/traffic`;
      method = 'GET';
    }

    try {
      await axios({
        method,
        url: checkUrl,
        data,
        timeout: 5000, // 5s timeout
        httpsAgent: agent,
        validateStatus: (status) => {
          // Accept any status code as "reachable" except 0 (network error)
          // 404 might mean wrong URL path, but server is reachable. 
          // 401/403 means auth failed but server reachable.
          // 500 means server error but reachable.
          return status < 600; 
        }
      });
      
      const latency = Date.now() - start;
      return NextResponse.json({ success: true, latency });
      
    } catch (error: any) {
      // Axios throws for network errors or timeout
      const latency = Date.now() - start;
      const isTimeout = error.code === 'ECONNABORTED' || error.message?.includes('timeout');
      
      return NextResponse.json({ 
        success: false, 
        latency,
        error: isTimeout ? '连接超时' : '连接失败'
      });
    }

  } catch (error: any) {
    console.error('UHD verification failed:', error);
    return NextResponse.json({ success: false, error: '上游连接检查失败' }, { status: 500 });
  }
}
