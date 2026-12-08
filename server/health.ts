import type { EndpointHealth } from '../shared/types.js';
import { validateLocalEndpointUrl } from './security.js';

export async function checkLocalEndpoint(rawUrl: string): Promise<EndpointHealth> {
  const checkedAt = Date.now();
  const validated = validateLocalEndpointUrl(rawUrl);
  if (!validated.ok) {
    return {
      url: rawUrl,
      ok: false,
      status: null,
      statusText: 'BLOCKED',
      latencyMs: 0,
      checkedAt,
      error: validated.error,
    };
  }

  const start = performance.now();
  try {
    const res = await fetch(validated.url, {
      method: 'GET',
      redirect: 'manual',
      signal: AbortSignal.timeout(3000),
      headers: { 'user-agent': 'ProjectHub-HealthCheck/0.1' },
    });
    const latencyMs = Math.round(performance.now() - start);
    return {
      url: validated.url,
      ok: res.status >= 200 && res.status < 400,
      status: res.status,
      statusText: res.statusText || String(res.status),
      latencyMs,
      checkedAt,
    };
  } catch (err) {
    const latencyMs = Math.round(performance.now() - start);
    const cause = err instanceof Error && 'cause' in err ? (err.cause as { code?: string } | undefined) : undefined;
    const code = cause?.code || (err instanceof Error && err.name === 'TimeoutError' ? 'TIMEOUT' : 'ERR_CONN');
    return {
      url: validated.url,
      ok: false,
      status: null,
      statusText: code,
      latencyMs,
      checkedAt,
      error: code === 'ECONNREFUSED' ? '포트 연결 거부됨 (서버 꺼짐)' : code === 'TIMEOUT' ? '응답 시간 초과 (3s)' : String(code),
    };
  }
}
