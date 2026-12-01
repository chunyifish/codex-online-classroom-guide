const REALTIME_BASE = 'https://rtc.live.cloudflare.com/v1';

export function realtimeEnabled(env) {
  return Boolean(env?.CF_REALTIME_APP_ID && env?.CF_REALTIME_APP_SECRET);
}

async function realtimeFetch(env, path, method, body) {
  const appId = String(env.CF_REALTIME_APP_ID ?? '').trim();
  const secret = String(env.CF_REALTIME_APP_SECRET ?? '').trim();
  const headers = { Authorization: `Bearer ${secret}` };
  if (body !== undefined) headers['Content-Type'] = 'application/json';
  const response = await fetch(`${REALTIME_BASE}/apps/${encodeURIComponent(appId)}${path}`, {
    method,
    headers,
    body: body !== undefined ? JSON.stringify(body) : undefined,
    signal: AbortSignal.timeout(10000),
  });
  const text = await response.text();
  let data = null;
  try {
    data = text ? JSON.parse(text) : null;
  } catch {
    data = null;
  }
  if (!response.ok) {
    const detail = data?.errorDescription || data?.error || `HTTP ${response.status}`;
    const error = new Error(`Cloudflare Realtime 失敗：${detail}`);
    error.status = response.status;
    throw error;
  }
  return data;
}

export async function createRealtimeSession(env) {
  const data = await realtimeFetch(env, '/sessions/new', 'POST');
  if (!data?.sessionId) throw new Error('Cloudflare Realtime 未回傳 sessionId。');
  return data.sessionId;
}

export async function publishRealtimeTracks(env, sessionId, offer, tracks) {
  return realtimeFetch(env, `/sessions/${encodeURIComponent(sessionId)}/tracks/new`, 'POST', {
    sessionDescription: { type: offer.type, sdp: offer.sdp },
    tracks,
  });
}

export async function subscribeRealtimeTracks(env, sessionId, tracks) {
  return realtimeFetch(env, `/sessions/${encodeURIComponent(sessionId)}/tracks/new`, 'POST', {
    tracks,
  });
}

export async function renegotiateRealtimeSession(env, sessionId, answer) {
  return realtimeFetch(env, `/sessions/${encodeURIComponent(sessionId)}/renegotiate`, 'PUT', {
    sessionDescription: { type: answer.type, sdp: answer.sdp },
  });
}

export async function closeRealtimeTracks(env, sessionId, mids, force = true) {
  if (!sessionId || !mids?.length) return;
  await realtimeFetch(env, `/sessions/${encodeURIComponent(sessionId)}/tracks/close`, 'PUT', {
    tracks: mids.map(mid => ({ mid })),
    force,
  });
}

function stripPort53(servers) {
  if (!Array.isArray(servers)) return [];
  return servers.map(server => {
    const urls = Array.isArray(server.urls) ? server.urls : server.urls ? [server.urls] : [];
    const filtered = urls.filter(url => !/:53(?:\?|$)/.test(url));
    return filtered.length ? { ...server, urls: filtered } : null;
  }).filter(Boolean);
}

export async function generateIceServers(env) {
  const iceTransportPolicy = env?.MEETING_ICE_POLICY === 'relay' ? 'relay' : 'all';
  if (env?.CF_TURN_KEY_ID && env?.CF_TURN_API_TOKEN) {
    try {
      const response = await fetch(
        `${REALTIME_BASE}/turn/keys/${encodeURIComponent(String(env.CF_TURN_KEY_ID).trim())}/credentials/generate-ice-servers`,
        {
          method: 'POST',
          headers: {
            Authorization: `Bearer ${String(env.CF_TURN_API_TOKEN).trim()}`,
            'Content-Type': 'application/json',
          },
          body: JSON.stringify({ ttl: 86400 }),
          signal: AbortSignal.timeout(5000),
        },
      );
      if (response.ok) {
        const data = await response.json();
        const iceServers = stripPort53(data.iceServers);
        if (iceServers.length) return { iceServers, iceTransportPolicy };
      }
    } catch {
      // Fallback to Cloudflare STUN if TURN token API is temporarily unreachable.
    }
  }
  return {
    iceServers: [{ urls: 'stun:stun.cloudflare.com:3478' }],
    iceTransportPolicy: 'all',
  };
}
