'use strict';
// Client HTTP vers le moteur Python (FastAPI sur 127.0.0.1). Timeouts + erreurs structurées.

class EngineError extends Error {
  constructor(message, { status = 0, code = 'engine_unreachable', details = [] } = {}) {
    super(message); this.name = 'EngineError'; this.status = status; this.code = code; this.details = details;
  }
}

class Engine {
  constructor({ baseUrl, token = '', fetchImpl = fetch, timeoutMs = 20_000 }) {
    this.baseUrl = baseUrl; this.token = token; this.fetch = fetchImpl; this.timeoutMs = timeoutMs;
  }

  async request(method, path, { query, body, timeoutMs } = {}) {
    const url = new URL(this.baseUrl + path);
    for (const [k, v] of Object.entries(query || {})) url.searchParams.set(k, String(v));
    const headers = { Accept: 'application/json' };
    if (body !== undefined) headers['Content-Type'] = 'application/json';
    if (this.token) headers['X-Internal-Token'] = this.token;
    let res; let data;
    try {
      res = await this.fetch(url, { method, headers, body: body === undefined ? undefined : JSON.stringify(body), signal: AbortSignal.timeout(timeoutMs || this.timeoutMs) });
      data = await res.json();
    } catch (e) {
      throw new EngineError(`moteur injoignable (${e.name})`, { code: e.name === 'TimeoutError' ? 'engine_timeout' : 'engine_unreachable' });
    }
    if (!res.ok || data.ok === false) {
      const err = data.error || {};
      throw new EngineError(`moteur : ${err.code || res.status}`, { status: res.status, code: err.code || 'engine_error', details: err.details || [] });
    }
    return data;
  }

  predict(payload) { return this.request('POST', '/predict', { body: payload, timeoutMs: 60_000 }); }
  history(tid, page, pageSize = 5) { return this.request('GET', '/history', { query: { telegram_id: tid, page, page_size: pageSize } }); }
  historyItem(tid, id) { return this.request('GET', `/history/${id}`, { query: { telegram_id: tid } }); }
  setResult(tid, id, hg, ag) { return this.request('POST', `/history/${id}/result`, { body: { telegram_id: tid, home_goals: hg, away_goals: ag } }); }
  deleteHistory(tid) { return this.request('DELETE', '/history', { query: { telegram_id: tid } }); }
  stats(tid) { return this.request('GET', '/stats', { query: { telegram_id: tid } }); }
  async sessionGet(tid) {
    try { return await this.request('GET', `/sessions/${tid}`); } catch (e) { if (e.status === 404) return null; throw e; }
  }
  sessionPut(tid, data) { return this.request('PUT', `/sessions/${tid}`, { body: data }); }
  sessionDelete(tid) { return this.request('DELETE', `/sessions/${tid}`); }
  health() { return this.request('GET', '/health', { timeoutMs: 3000 }); }
}

module.exports = { Engine, EngineError };
