// Read-only NeteaseCloudMusicApi adapter. Cookie-bearing requests use a POST body.
// APK-observed upstream routes are already mapped by the installed API library:
// /api/artist/albums/:id, /api/v1/album/:id, /api/v3/song/detail.
class NcmReadClient {
  constructor({
    base,
    cookie = '',
    timeout = 15000,
    maxAttempts = 3,
    albumCacheSize = 8192,
    fetchImpl = fetch,
    sleep = ms => new Promise(r => setTimeout(r, ms))
  }) {
    this.base = String(base).replace(/\/$/, '');
    this.cookie = cookie && !cookie.includes('=') ? 'MUSIC_U=' + cookie : cookie;
    this.timeout = timeout;
    this.maxAttempts = Math.max(1, Number(maxAttempts) || 3);
    this.albumCacheSize = Math.max(256, Number(albumCacheSize) || 8192);
    this.fetch = fetchImpl;
    this.sleep = sleep;
    this.albumPending = new Map();
    this.albumCache = new Map();
    this._latencies = [];
    this.stats = { requests: 0, failed: 0, albumCacheHits: 0, coalesced: 0, retries: 0, totalMs: 0 };
  }

  _recordLatency(ms) {
    this.stats.totalMs += ms;
    if (this._latencies.length < 4000) {
      this._latencies.push(ms);
    } else {
      const idx = Math.floor(Math.random() * this.stats.requests);
      if (idx < 4000) this._latencies[idx] = ms;
    }
  }

  getLatencySummary() {
    if (!this._latencies.length) return { avgMs: 0, p50Ms: 0, p95Ms: 0 };
    const sorted = this._latencies.slice().sort((a, b) => a - b);
    const avgMs = Math.round((this.stats.totalMs / Math.max(1, this.stats.requests)) * 10) / 10;
    const p50Ms = sorted[Math.floor(sorted.length * 0.5)] || 0;
    const p95Ms = sorted[Math.min(sorted.length - 1, Math.floor(sorted.length * 0.95))] || 0;
    return { avgMs, p50Ms, p95Ms };
  }

  async read(route, params = {}) {
    if (!['/artist/album', '/artist/songs', '/album', '/song/detail'].includes(route)) {
      throw new Error('Unsupported read-only route');
    }
    const maxAttempts = this.maxAttempts;
    for (let attempt = 0; attempt < maxAttempts; attempt++) {
      const url = new URL(this.base + route);
      const data = new URLSearchParams(Object.entries(params).map(([k, v]) => [k, String(v)]));
      const headers = { 'X-Apicache-Bypass': 'true' };
      const options = { redirect: 'error', signal: AbortSignal.timeout(this.timeout), headers };
      if (this.cookie) {
        data.set('cookie', this.cookie);
        options.method = 'POST';
        headers['Content-Type'] = 'application/x-www-form-urlencoded';
        options.body = data.toString();
      } else {
        url.search = data.toString();
      }
      let wait = 500 * (2 ** attempt) + Math.floor(Math.random() * 200);
      const startedAt = Date.now();
      try {
        this.stats.requests++;
        const res = await this.fetch(url, options);
        const body = await res.json();
        this._recordLatency(Date.now() - startedAt);
        const code = Number(body?.code || res.status);
        if (res.ok && code === 200) return body;
        const retryable = [405, 406, 429, 502, 503, 504].includes(res.status)
          || [405, 406, 429, 502, 503, 504].includes(code);
        const error = new Error('NCM ' + route + ' HTTP ' + res.status + ' code=' + code);
        error.permanent = !retryable;
        const retryAfter = res.headers.get('retry-after');
        const retryMs = /^\d+$/.test(retryAfter || '')
          ? Number(retryAfter) * 1000 : Date.parse(retryAfter) - Date.now();
        if (Number.isFinite(retryMs) && retryMs > 0) {
          wait = Math.max(500 * (2 ** attempt), Math.min(30000, retryMs));
        }
        throw error;
      } catch (error) {
        if (error.permanent || attempt === maxAttempts - 1) {
          this.stats.failed++;
          // Do not include response bodies or URLs that might echo account data.
          throw new Error('NCM ' + route + ' request failed (' + (error.permanent ? 'rejected' : 'unavailable') + ')');
        }
      }
      this.stats.retries++;
      await this.sleep(wait);
    }
  }

  async album(id) {
    id = Number(id);
    if (!Number.isSafeInteger(id) || id <= 0) throw new Error('Invalid album ID');
    if (this.albumCache.has(id)) {
      this.stats.albumCacheHits++;
      return this.albumCache.get(id);
    }
    if (this.albumPending.has(id)) {
      this.stats.coalesced++;
      return this.albumPending.get(id);
    }
    const pending = this.read('/album', { id }).then(json => {
      const album = json.album;
      if (!album || !Number.isFinite(Number(album.publishTime)) || Number(album.publishTime) <= 0) throw new Error('Invalid album metadata');
      const meta = {
        publishTime: Number(album.publishTime),
        company: String(album.company || '').trim(),
        artists: (Array.isArray(album.artists) ? album.artists : []).map(a => String(a?.name || '').trim()).filter(Boolean)
      };
      if (this.albumCache.size >= this.albumCacheSize) this.albumCache.delete(this.albumCache.keys().next().value);
      this.albumCache.set(id, meta);
      return meta;
    }).finally(() => this.albumPending.delete(id));
    this.albumPending.set(id, pending);
    return pending;
  }
}
module.exports = { NcmReadClient };
