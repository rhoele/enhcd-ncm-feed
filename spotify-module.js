(function () {
  'use strict';

  const Catalog = window.NAFSpotifyCatalog;
  if (!Catalog) {
    console.error('[SpotifyModule] Missing NAFSpotifyCatalog.');
    return;
  }

  const STORE = window.NAF_STORAGE || localStorage;
  const SP_PROXY = 'http://127.0.0.1:8012';
  const SP_ALBUM_META_CACHE_KEY = 'spotify-album-meta-cache-v1';
  const SP_LABEL_SCAN_CACHE_KEY = 'spotify-label-scan-cache-v2';
  const SP_HEATMAP_LIVE_KEY = 'spotify-label-heatmap-live-v1';
  const SP_LABEL_CACHE_TTL_MS = 12 * 3600 * 1000;
  const SP_EMPTY_CACHE_TTL_MS = 15 * 60 * 1000;
  const SP_FETCH_TIMEOUT_MS = 15000;
  const SP_MAX_SCAN_CACHE_BUCKETS = 3;
  const SP_MAX_ALBUM_META_ENTRIES = 1200;
  const WEEKDAY_LABELS = ['周日', '周一', '周二', '周三', '周四', '周五', '周六'];
  const DISPLAY_DOW_ORDER = [1, 2, 3, 4, 5, 6, 0];

  let spAccessToken = null;
  let spIsSearching = false;
  let spResults = [];
  let spRenderedIds = new Set();
  let spRateLimitUntil = 0;
  let spLastRateLimitLogAt = 0;
  const spActiveAbortControllers = new Set();
  let spActiveCacheFlush = null;
  let spActiveScanDayKey = '';
  let spNcmCacheSaveTimer = null;
  let spBackendScanCache = {};
  let spHeatmapData = { version: 1, labels: {} };
  let spLiveHeatmapStore = { version: 1, labels: {}, seen: {} };
  let spActiveCategory = 'all';
  let spFilterKeyword = '';
  let spScanMode = 'smart';
  let spHeatmapVisible = false;
  let spCurrentDateRangeText = '';
  let spPendingNcmQueue = [];
  let spNcmMatchTimer = null;
  let spNcmMatchedCount = 0;
  let spScanStartedAt = 0;
  let spStaticActiveDay = '';
  let spAutoPublishPending = false;
  let spHeatmapTierFilter = 'all'; // 'all' | 'hot' | 'warm' | 'cold'
  let spHeatmapScale = 'prob'; // 'prob' | 'count'

  function getEl(id) { return document.getElementById(id); }

  function getBeijingTodayStr() {
    return new Date(Date.now() + 8 * 3600 * 1000).toISOString().slice(0, 10);
  }

  function getSelectedSpMarket() {
    const selVal = String(getEl('spScanMarket')?.value || '').trim().toUpperCase();
    if (/^[A-Z]{2}$/.test(selVal)) return selVal;
    const saved = String(STORE.getItem('sp_scan_market') || '').trim().toUpperCase();
    if (/^[A-Z]{2}$/.test(saved)) return saved;
    const cfgMarket = String(getSettingsObj()?.spotifyMarket || '').trim().toUpperCase();
    if (/^[A-Z]{2}$/.test(cfgMarket) && cfgMarket !== 'US') return cfgMarket;
    return 'NZ';
  }

  function hasScanBackend() {
    return !window.NAF_PUBLIC_MODE || Boolean(window.NAF_PERSONAL_MODE);
  }

  function isPublicReadOnly() {
    return !hasScanBackend();
  }

  function useLocalCorsProxy() {
    if (window.NAF_PUBLIC_MODE) return false;
    return ['127.0.0.1', 'localhost'].includes(location.hostname);
  }

  function notifySpotifyUpdated() {
    try {
      window.dispatchEvent(new CustomEvent('naf:spotify-updated', { detail: { count: spResults.length } }));
    } catch {}
  }

  function getSettingsObj() {
    if (window.__NAF_CARD_API__ && typeof window.__NAF_CARD_API__.loadSettings === 'function') {
      try { return window.__NAF_CARD_API__.loadSettings(); } catch {}
    }
    return loadJsonStore('netease-feed-settings-v1');
  }

  function getScanBackendUrl(rel) {
    const p = rel.startsWith('/') ? rel : '/' + rel;
    const s = getSettingsObj();
    const base = String(s?.scanBackendBase || '').trim().replace(/\/+$/, '');
    if (base) return base + p;
    if (['127.0.0.1', 'localhost'].includes(location.hostname)) return p;
    return p;
  }

  function escapeHtml(s) {
    return String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  }
  function escapeAttr(s) { return escapeHtml(s); }

  function encodeTrackListAttr(tracks) {
    try {
      const normalized = (Array.isArray(tracks) ? tracks : []).map((t, index) => ({
        id: Number(t?.id) || 0,
        name: String(t?.name || '').trim(),
        artists: String(t?.artists || '').trim(),
        link: String(t?.link || ''),
        index
      })).filter(t => Number.isFinite(t.id) && t.id > 0);
      return escapeAttr(encodeURIComponent(JSON.stringify(normalized)));
    } catch {
      return '';
    }
  }

  function loadJsonStore(key) {
    try {
      const raw = STORE.getItem(key);
      if (!raw) return {};
      const parsed = JSON.parse(raw);
      return (parsed && typeof parsed === 'object') ? parsed : {};
    } catch {
      return {};
    }
  }

  function isQuotaExceededError(err) {
    if (!err) return false;
    return err.name === 'QuotaExceededError'
      || err.name === 'NS_ERROR_DOM_QUOTA_REACHED'
      || err.code === 22
      || err.code === 1014
      || /quota/i.test(String(err.message || ''));
  }

  function slimNcmMatch(ncm, opts = {}) {
    if (!ncm || typeof ncm !== 'object') return undefined;
    const slim = {
      matched: Boolean(ncm.matched),
      ncmAlbumId: Number(ncm.ncmAlbumId || 0) || 0,
      ncmAlbumLink: String(ncm.ncmAlbumLink || ''),
      ncmArtistId: Number(ncm.ncmArtistId || 0) || 0,
      ncmPicUrl: String(ncm.ncmPicUrl || ''),
      searchFallbackLink: String(ncm.searchFallbackLink || ''),
      trackCount: Number(ncm.trackCount || (Array.isArray(ncm.tracks) ? ncm.tracks.length : 0)) || 0
    };
    if (!opts.stripTracks && Array.isArray(ncm.tracks) && ncm.tracks.length > 0) {
      slim.tracks = ncm.tracks.slice(0, 50).map(t => ({
        id: Number(t?.id || 0) || 0,
        name: String(t?.name || '').trim(),
        artists: String(t?.artists || '').trim(),
        link: String(t?.link || '')
      })).filter(t => t.id > 0 || t.name);
    }
    return slim;
  }

  function slimSpotifyItem(item, opts = {}) {
    if (!item || typeof item !== 'object') return null;
    const coverUrl = String(
      item.picUrl
      || (Array.isArray(item.images) ? (item.images.find(img => img && img.url)?.url || '') : '')
      || item.ncmMatch?.ncmPicUrl
      || ''
    ).trim();
    const artists = Array.isArray(item.artists)
      ? item.artists.map(a => ({
        name: String(typeof a === 'string' ? a : (a?.name || '')).trim()
      })).filter(a => a.name)
      : (item.artistName ? [{ name: String(item.artistName).trim() }] : []);
    const spotifyLink = String(item.external_urls?.spotify || item.link || '').trim();
    const out = {
      id: String(item.id || '').trim(),
      name: String(item.name || '').trim(),
      artists,
      release_date: String(item.release_date || '').trim(),
      album_type: String(item.album_type || 'single').toLowerCase(),
      total_tracks: Number(item.total_tracks || 1) || 1,
      label: String(item.label || item.matchedLabel || '').trim(),
      matchedLabel: String(item.matchedLabel || item.label || '').trim(),
      category: String(item.category || '').trim() || undefined
    };
    if (item.release_date_precision) out.release_date_precision = String(item.release_date_precision);
    if (Number(item.publishTime) > 0) out.publishTime = Number(item.publishTime);
    if (coverUrl) {
      out.picUrl = coverUrl;
      out.images = [{ url: coverUrl }];
    } else {
      out.images = [];
    }
    if (spotifyLink) {
      out.external_urls = { spotify: spotifyLink };
    }
    const slimMatch = slimNcmMatch(item.ncmMatch, opts);
    if (slimMatch) {
      out.ncmMatch = slimMatch;
    }
    if (!out.category) delete out.category;
    return out;
  }

  function slimAlbumMeta(meta) {
    if (!meta || typeof meta !== 'object') return null;
    const id = String(meta.id || '').trim();
    if (!id) return null;
    return {
      id,
      label: String(meta.label || '').trim(),
      album_type: String(meta.album_type || ''),
      total_tracks: Number(meta.total_tracks || 0) || 0,
      release_date: String(meta.release_date || ''),
      ts: Number(meta.ts || Date.now()) || Date.now()
    };
  }

  function getScanBucketFreshness(bucketKey, bucketObj) {
    let maxTs = 0;
    if (bucketObj && typeof bucketObj === 'object') {
      for (const entry of Object.values(bucketObj)) {
        const ts = Number(entry?.ts || 0);
        if (ts > maxTs) maxTs = ts;
      }
    }
    const m = String(bucketKey || '').match(/^(\d{4}-\d{2}-\d{2})/);
    const dateTs = m ? (Date.parse(`${m[1]}T00:00:00Z`) || 0) : 0;
    return { maxTs, dateTs };
  }

  function pruneScanCacheBuckets(scanCacheAll, maxBuckets = SP_MAX_SCAN_CACHE_BUCKETS, opts = {}) {
    if (!scanCacheAll || typeof scanCacheAll !== 'object') return {};
    const keys = Object.keys(scanCacheAll);
    const ranked = [];
    for (const k of keys) {
      const bucket = scanCacheAll[k];
      if (!bucket || typeof bucket !== 'object' || Array.isArray(bucket)) {
        delete scanCacheAll[k];
        continue;
      }
      const { maxTs, dateTs } = getScanBucketFreshness(k, bucket);
      const isCurrent = Boolean(spActiveScanDayKey && k === spActiveScanDayKey);
      ranked.push({ key: k, isCurrent, maxTs, dateTs });
    }
    ranked.sort((a, b) => {
      if (a.isCurrent !== b.isCurrent) return a.isCurrent ? -1 : 1;
      if (b.maxTs !== a.maxTs) return b.maxTs - a.maxTs;
      if (b.dateTs !== a.dateTs) return b.dateTs - a.dateTs;
      return b.key.localeCompare(a.key);
    });
    const keepSet = new Set(ranked.slice(0, Math.max(1, maxBuckets)).map(x => x.key));
    for (const k of Object.keys(scanCacheAll)) {
      if (!keepSet.has(k)) {
        delete scanCacheAll[k];
        continue;
      }
      const bucket = scanCacheAll[k];
      for (const [label, entry] of Object.entries(bucket)) {
        if (!entry || typeof entry !== 'object') {
          delete bucket[label];
          continue;
        }
        const items = Array.isArray(entry.items)
          ? entry.items.map(it => slimSpotifyItem(it, opts)).filter(it => it && it.id)
          : [];
        bucket[label] = {
          ts: Number(entry.ts || Date.now()) || Date.now(),
          mode: String(entry.mode || 'smart'),
          items
        };
      }
    }
    return scanCacheAll;
  }

  function pruneAlbumMetaCache(metaCache, maxEntries = SP_MAX_ALBUM_META_ENTRIES) {
    if (!metaCache || typeof metaCache !== 'object') return {};
    const now = Date.now();
    const ttl = 7 * 24 * 3600 * 1000;
    const kept = [];
    for (const [id, raw] of Object.entries(metaCache)) {
      const slim = slimAlbumMeta(raw && raw.id ? raw : { ...raw, id });
      if (!slim || (now - slim.ts) > ttl) {
        delete metaCache[id];
        continue;
      }
      metaCache[id] = slim;
      kept.push([id, slim.ts]);
    }
    if (kept.length > maxEntries) {
      kept.sort((a, b) => b[1] - a[1]);
      const dropIds = kept.slice(maxEntries);
      for (const [id] of dropIds) delete metaCache[id];
    }
    return metaCache;
  }

  function saveJsonStore(key, obj, opts = {}) {
    const payload = (obj && typeof obj === 'object') ? obj : {};
    if (key === SP_LABEL_SCAN_CACHE_KEY) {
      pruneScanCacheBuckets(payload, SP_MAX_SCAN_CACHE_BUCKETS);
    } else if (key === SP_ALBUM_META_CACHE_KEY) {
      pruneAlbumMetaCache(payload, SP_MAX_ALBUM_META_ENTRIES);
    }

    const trySet = () => {
      STORE.setItem(key, JSON.stringify(payload));
      return true;
    };

    try {
      return trySet();
    } catch (err) {
      if (!isQuotaExceededError(err)) {
        console.warn('[SpotifyEnhanced] saveJsonStore failed:', key, err);
        return false;
      }

      // QuotaExceededError recovery pass 1: evict older scan cache buckets
      try {
        if (key === SP_LABEL_SCAN_CACHE_KEY) {
          pruneScanCacheBuckets(payload, 2);
          try { return trySet(); } catch {}
          pruneScanCacheBuckets(payload, 1);
          try { return trySet(); } catch {}
        } else {
          const existingScan = loadJsonStore(SP_LABEL_SCAN_CACHE_KEY);
          if (Object.keys(existingScan).length > 1) {
            pruneScanCacheBuckets(existingScan, 1);
            try { STORE.setItem(SP_LABEL_SCAN_CACHE_KEY, JSON.stringify(existingScan)); } catch {}
            try { return trySet(); } catch {}
          }
        }
      } catch {}

      // QuotaExceededError recovery pass 2: evict or shrink albumMetaCache
      try {
        if (key === SP_ALBUM_META_CACHE_KEY) {
          pruneAlbumMetaCache(payload, 200);
          try { return trySet(); } catch {}
        } else {
          STORE.removeItem(SP_ALBUM_META_CACHE_KEY);
          try { return trySet(); } catch {}
        }
      } catch {}

      // QuotaExceededError recovery pass 3: strip track arrays from newest scan bucket
      if (key === SP_LABEL_SCAN_CACHE_KEY) {
        try {
          pruneScanCacheBuckets(payload, 1, { stripTracks: true });
          return trySet();
        } catch {}
      }

      console.warn('[SpotifyEnhanced] localStorage quota exceeded even after eviction for key:', key, err);
      if (!opts.suppressQuotaStatus) {
        logStatus('⚠️ 本地缓存空间不足（localStorage 已满），部分缓存写入失败，可点击“清空缓存”释放空间。');
      }
      return false;
    }
  }

  function mergeScanBucketMaps(baseMap, overlayMap) {
    const out = {};
    const addFrom = (src) => {
      if (!src || typeof src !== 'object') return;
      for (const [bKey, bVal] of Object.entries(src)) {
        if (!bVal || typeof bVal !== 'object') continue;
        if (!out[bKey]) out[bKey] = {};
        for (const [lbl, entry] of Object.entries(bVal)) {
          if (!entry || typeof entry !== 'object') continue;
          const prev = out[bKey][lbl];
          if (!prev || Number(entry.ts || 0) >= Number(prev.ts || 0)) {
            out[bKey][lbl] = entry;
          }
        }
      }
    };
    addFrom(baseMap);
    addFrom(overlayMap);
    return out;
  }

  async function loadBackendScanCache() {
    if (!hasScanBackend()) return spBackendScanCache;
    try {
      const res = await fetch(getScanBackendUrl('/api/spotify-scan-cache'), { cache: 'no-store' });
      if (res && res.ok) {
        const body = await res.json().catch(() => null);
        if (body && body.buckets && typeof body.buckets === 'object') {
          spBackendScanCache = body.buckets;
        }
      }
    } catch {}
    return spBackendScanCache;
  }

  function loadLocalScanCacheAll() {
    const lsData = loadJsonStore(SP_LABEL_SCAN_CACHE_KEY);
    return mergeScanBucketMaps(spBackendScanCache, lsData);
  }

  async function persistScanCacheBuckets(scanCacheAll) {
    const nextBuckets = pruneScanCacheBuckets({ ...(scanCacheAll || {}) }, 7);
    spBackendScanCache = nextBuckets;
    let backendSaved = false;
    if (hasScanBackend()) {
      try {
        const res = await fetch(getScanBackendUrl('/api/spotify-scan-cache'), {
          method: 'POST',
          credentials: 'include',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ buckets: nextBuckets })
        });
        if (res && res.ok) backendSaved = true;
      } catch (e) {
        console.warn('[SpotifyEnhanced] Backend scan cache save failed:', e);
      }
    }
    let lsCopy = {};
    try { lsCopy = JSON.parse(JSON.stringify(nextBuckets)); } catch { lsCopy = { ...nextBuckets }; }
    saveJsonStore(SP_LABEL_SCAN_CACHE_KEY, lsCopy, { suppressQuotaStatus: backendSaved });
    return backendSaved;
  }

  function logStatus(msg) {
    const el = getEl('spBatchStatus');
    if (el) el.textContent = msg;
    console.log('[SpotifyEnhanced]', msg);
  }

  function formatSpIdPrefix(id) {
    const clean = String(id || '').replace(/[^a-zA-Z0-9]/g, '');
    return clean ? `${clean.slice(0, 8)}...` : '未配置';
  }

  function getConfiguredSpClientId() {
    const s = getSettingsObj();
    return String(
      getEl('spClientId')?.value
      || s.spClientId
      || s.spotifyClientId
      || ''
    ).replace(/[^a-zA-Z0-9]/g, '');
  }

  function formatSpDiagnosticError(err, activeClientId, activeMode) {
    const msg = String(err?.message || err || '未知错误');
    const prefix = formatSpIdPrefix(activeClientId || STORE.getItem('spotify_token_client_id') || '');
    const modeText = activeMode || STORE.getItem('spotify_token_mode') || 'pkce';
    if (Number(err?.status) === 403 && /active premium subscription required/i.test(msg)) {
      return `${msg}\n当前使用凭证：Client ID=${prefix} · 模式=${modeText}\n请确认该 Client ID 所属 App Owner 为有效独立 Premium 或 Family/Duo 主账号（Plan Manager）。`;
    }
    if (Number(err?.status) === 400 && /invalid_client|redirect_uri/i.test(msg)) {
      return `${msg}\n请检查 Spotify Developer Dashboard 的 Redirect URIs 是否已添加：${getSpRedirectUri()}`;
    }
    return `${msg}（Client ID=${prefix} · 模式=${modeText}）`;
  }

  function getSpRedirectUri() {
    let p = window.location.pathname || '/';
    if (!window.NAF_PUBLIC_MODE && (p === '/' || p === '')) p = '/index-enhanced.html';
    const host = (window.location.hostname === 'localhost' || window.location.hostname === '127.0.0.1')
      ? `http://127.0.0.1${window.location.port ? `:${window.location.port}` : ''}`
      : window.location.origin;
    return `${host}${p}`;
  }

  function setSpTokenUi(text, color, showLoginBtn) {
    const st = getEl('spTokenStatus');
    const btn = getEl('btnSpLogin');
    if (st) { st.textContent = text; st.style.color = color || '#85858f'; }
    if (btn) {
      btn.style.display = 'inline-block';
      btn.textContent = showLoginBtn ? '登录 / 获取 Token' : '重新登录 / 刷新 Token';
    }
  }

  function saveSpTokens(data, clientId = '', mode = '') {
    if (!data || !data.access_token) return;
    spAccessToken = data.access_token;
    STORE.setItem('spotify_user_token', data.access_token);
    STORE.setItem('__spotifyToken', data.access_token);
    const cleanId = String(clientId || getConfiguredSpClientId() || '').replace(/[^a-zA-Z0-9]/g, '');
    if (cleanId) STORE.setItem('spotify_token_client_id', cleanId);
    if (mode) STORE.setItem('spotify_token_mode', mode);
    if (data.expires_in) {
      STORE.setItem('spotify_user_token_expiry', String(Date.now() + Number(data.expires_in) * 1000));
    }
    if (data.refresh_token) {
      STORE.setItem('spotify_refresh_token', data.refresh_token);
    }
  }

  function parseSpotifyErrorText(txt, status) {
    if (!txt) return `HTTP ${status}`;
    try {
      const j = JSON.parse(txt);
      if (j && j.error && typeof j.error === 'object' && j.error.message) {
        return `${j.error.status || status}: ${j.error.message}`;
      }
      if (j && typeof j.error_description === 'string' && j.error_description) {
        return `${j.error || status}: ${j.error_description}`;
      }
      if (j && typeof j.error === 'string' && j.error) {
        return `${status}: ${j.error}`;
      }
      if (j && typeof j.message === 'string' && j.message) {
        return `${status}: ${j.message}`;
      }
    } catch {}
    return `HTTP ${status}: ${String(txt).slice(0, 200)}`;
  }

  window.toggleSpAuthMode = function () {
    const mode = document.querySelector('input[name="spAuthMode"]:checked')?.value || 'pkce';
    const box = getEl('spSecretBox');
    if (box) box.style.display = (mode === 'client') ? 'block' : 'none';
  };

  window.handleSpLogin = function () {
    if (isPublicReadOnly()) return;
    const mode = document.querySelector('input[name="spAuthMode"]:checked')?.value || 'pkce';
    const clientId = getConfiguredSpClientId();
    if (!clientId) {
      return alert('请输入 Spotify Client ID');
    }
    try {
      const s = loadJsonStore('netease-feed-settings-v1');
      s.spClientId = clientId;
      s.spotifyClientId = clientId;
      s.spAuthMode = mode;
      if (mode === 'client') {
        const secret = (getEl('spClientSecret')?.value || '').replace(/[^a-zA-Z0-9]/g, '');
        if (!secret) return alert('请输入 Client Secret');
        s.spClientSecret = secret;
        s.spotifyClientSecret = secret;
        STORE.setItem('netease-feed-settings-v1', JSON.stringify(s));
        loginClientCredentials(clientId, secret, { silent: false });
      } else {
        STORE.setItem('netease-feed-settings-v1', JSON.stringify(s));
        loginPKCE(clientId);
      }
    } catch (e) { console.error(e); }
  };

  window.clearSpToken = function () {
    spAccessToken = null;
    ['spotify_user_token', '__spotifyToken', 'spotify_user_token_expiry', 'spotify_refresh_token', 'spotify_token_client_id', 'spotify_token_mode']
      .forEach(k => { try { STORE.removeItem(k); } catch {} });
    setSpTokenUi('未获取', '#85858f', true);
    alert('Token 已清除');
  };

  window.clearSpScanCache = function () {
    spBackendScanCache = {};
    try {
      STORE.removeItem(SP_ALBUM_META_CACHE_KEY);
      STORE.removeItem(SP_LABEL_SCAN_CACHE_KEY);
      STORE.removeItem(SP_HEATMAP_LIVE_KEY);
      spLiveHeatmapStore = { version: 1, labels: {}, seen: {} };
    } catch {}
    if (hasScanBackend()) {
      fetch(getScanBackendUrl('/api/spotify-scan-cache'), {
        method: 'POST',
        credentials: 'include',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ clear: true })
      }).catch(() => {});
    }
    spResults = [];
    spRenderedIds.clear();
    spNcmMatchedCount = 0;
    spAutoPublishPending = hasScanBackend() && Boolean(getEl('spAutoPublishCloud')?.checked);
    if (getEl('btnSpBatchExport')) getEl('btnSpBatchExport').disabled = true;
    if (getEl('btnSpExportSnapshot')) getEl('btnSpExportSnapshot').disabled = true;
    renderFilteredSpotifyResults();
    updateSpStats();
    logStatus('已清空 Spotify 专辑缓存、磁盘扫描缓存与实时观察统计。');
  };

  async function loginClientCredentials(id, secret, opts = {}) {
    if (!opts.silent) logStatus('正在获取 Client Credentials Token...');
    try {
      const creds = btoa(`${id}:${secret}`);
      const res = await fetch(`${SP_PROXY}/spotify-token`, {
        method: 'POST',
        headers: {
          'Authorization': `Basic ${creds}`,
          'Content-Type': 'application/x-www-form-urlencoded'
        },
        body: 'grant_type=client_credentials'
      });
      const txt = await res.text();
      if (!res.ok) throw new Error(parseSpotifyErrorText(txt, res.status));
      const data = JSON.parse(txt);
      if (data.access_token) {
        saveSpTokens(data, id, 'client');
        setSpTokenUi(`✅ App Token 已获取 (${formatSpIdPrefix(id)})`, '#2dd4bf', false);
        if (!opts.silent) alert('App Token 获取成功 (Client Credentials 模式)!');
        return data.access_token;
      }
      throw new Error('No access_token in response');
    } catch (e) {
      logStatus(`登录失败: ${e.message}`);
      if (!opts.silent) alert(`登录失败: ${e.message}\n请检查 Client ID / Secret 及代理 (8012) 是否正常。`);
      return null;
    }
  }

  function generateRandomString(length) {
    const possible = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789';
    let text = '';
    for (let i = 0; i < length; i++) text += possible.charAt(Math.floor(Math.random() * possible.length));
    return text;
  }

  async function generateCodeChallenge(codeVerifier) {
    const encoder = new TextEncoder();
    const digest = await window.crypto.subtle.digest('SHA-256', encoder.encode(codeVerifier));
    return btoa(String.fromCharCode(...new Uint8Array(digest))).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
  }

  function loginPKCE(clientId) {
    const verifier = generateRandomString(128);
    generateCodeChallenge(verifier).then(challenge => {
      sessionStorage.setItem('sp_pkce_verifier', verifier);
      sessionStorage.setItem('sp_pkce_mode', 'true');
      sessionStorage.setItem('sp_pkce_client_id', clientId);
      STORE.setItem('spotify_pkce_verifier', verifier);
      STORE.setItem('spotify_client_id_temp', clientId);

      const args = new URLSearchParams({
        response_type: 'code',
        client_id: clientId,
        scope: 'user-read-private user-read-email',
        redirect_uri: getSpRedirectUri(),
        code_challenge_method: 'S256',
        code_challenge: challenge
      });
      window.location.href = 'https://accounts.spotify.com/authorize?' + args.toString();
    });
  }

  async function postSpotifyTokenExchange(bodyParams) {
    const bodyStr = bodyParams.toString();
    if (useLocalCorsProxy()) {
      try {
        const res = await fetch(`${SP_PROXY}/spotify-token`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
          body: bodyStr
        });
        if (res.status !== 502 && res.status !== 404) return res;
      } catch {}
    }
    return fetch('https://accounts.spotify.com/api/token', {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: bodyStr
    });
  }

  async function checkPKCECallback() {
    if (isPublicReadOnly()) return;
    const params = new URLSearchParams(window.location.search);
    const code = params.get('code');
    const pkceError = params.get('error');
    const isPkce = sessionStorage.getItem('sp_pkce_mode') === 'true' || Boolean(STORE.getItem('spotify_pkce_verifier'));

    if (pkceError) {
      sessionStorage.removeItem('sp_pkce_mode');
      window.history.replaceState({}, document.title, window.location.pathname);
      logStatus(`Spotify 授权取消或失败: ${pkceError}`);
      return;
    }
    if (!code || !isPkce) return;

    sessionStorage.removeItem('sp_pkce_mode');
    window.history.replaceState({}, document.title, window.location.pathname);

    const verifier = sessionStorage.getItem('sp_pkce_verifier') || STORE.getItem('spotify_pkce_verifier');
    const s = getSettingsObj();
    const clientId = sessionStorage.getItem('sp_pkce_client_id')
      || STORE.getItem('spotify_client_id_temp')
      || s.spClientId
      || s.spotifyClientId
      || (getEl('spClientId')?.value || '').trim();
    if (!clientId || !verifier) {
      logStatus('PKCE 回调缺少 Client ID 或 code_verifier，请重试登录。');
      return;
    }

    logStatus('正在交换 PKCE Token...');
    try {
      const body = new URLSearchParams({
        client_id: clientId,
        grant_type: 'authorization_code',
        code,
        redirect_uri: getSpRedirectUri(),
        code_verifier: verifier
      });
      const res = await postSpotifyTokenExchange(body);
      const txt = await res.text();
      if (!res.ok) throw new Error(parseSpotifyErrorText(txt, res.status));
      const data = JSON.parse(txt);
      if (data.access_token) {
        saveSpTokens(data, clientId, 'pkce');
        sessionStorage.removeItem('sp_pkce_verifier');
        sessionStorage.removeItem('sp_pkce_client_id');
        STORE.removeItem('spotify_pkce_verifier');
        STORE.removeItem('spotify_client_id_temp');
        setSpTokenUi(`✅ User Token 已配置 (PKCE · ${formatSpIdPrefix(clientId)})`, '#2dd4bf', false);
        logStatus(`Spotify PKCE 登录成功，User Token 已就绪 (Client ID=${formatSpIdPrefix(clientId)})。`);
        alert('User Token 获取成功 (PKCE 模式)!');
        if (!isPublicReadOnly()) {
          const dlg = getEl('settingsDialog');
          if (dlg && !dlg.open) dlg.showModal();
        }
      }
    } catch (e) {
      console.error(e);
      setSpTokenUi('❌ Token 交换失败', '#fb7185', true);
      logStatus(`Token 交换失败: ${e.message}`);
      alert('Token 交换失败: ' + e.message);
    }
  }

  async function ensureValidSpToken() {
    const s = getSettingsObj();
    const clientId = getConfiguredSpClientId();
    const clientSecret = (getEl('spClientSecret')?.value || s.spClientSecret || s.spotifyClientSecret || '').replace(/[^a-zA-Z0-9]/g, '');
    const mode = isPublicReadOnly() ? 'pkce' : (document.querySelector('input[name="spAuthMode"]:checked')?.value || s.spAuthMode || 'pkce');

    const storedToken = spAccessToken || STORE.getItem('spotify_user_token') || STORE.getItem('__spotifyToken');
    const expiry = Number(STORE.getItem('spotify_user_token_expiry') || '0');
    const tokenClientId = String(STORE.getItem('spotify_token_client_id') || '').replace(/[^a-zA-Z0-9]/g, '');
    const tokenMatchesClient = Boolean(clientId && tokenClientId === clientId);

    if (storedToken && clientId && !tokenMatchesClient) {
      spAccessToken = null;
      ['spotify_user_token', '__spotifyToken', 'spotify_user_token_expiry', 'spotify_refresh_token', 'spotify_token_client_id', 'spotify_token_mode']
        .forEach(k => { try { STORE.removeItem(k); } catch {} });
      setSpTokenUi(`⚠️ 原 Token 与 Client ID (${formatSpIdPrefix(clientId)}) 不匹配，请重新登录`, '#f59e0b', true);
    } else if (storedToken && (!expiry || (expiry - Date.now()) > 60000) && (!clientId || tokenMatchesClient)) {
      spAccessToken = storedToken;
      return storedToken;
    }

    const refreshToken = STORE.getItem('spotify_refresh_token');
    if (refreshToken && clientId && tokenClientId === clientId) {
      try {
        const res = await postSpotifyTokenExchange(new URLSearchParams({
          grant_type: 'refresh_token',
          refresh_token: refreshToken,
          client_id: clientId
        }));
        if (res.ok) {
          const data = await res.json();
          if (data.access_token) {
            saveSpTokens(data, clientId, 'pkce');
            setSpTokenUi(`✅ User Token 已自动续期 (${formatSpIdPrefix(clientId)})`, '#2dd4bf', false);
            return data.access_token;
          }
        }
      } catch {}
    }
    if (mode === 'client' && clientId && clientSecret) {
      return loginClientCredentials(clientId, clientSecret, { silent: true });
    }
    return null;
  }

  async function waitRateLimitBarrier(allowWhenNotBatch = false) {
    while (spRateLimitUntil > Date.now()) {
      if (!spIsSearching && !allowWhenNotBatch) throw new Error('Stopped by user');
      const remainingMs = spRateLimitUntil - Date.now();
      const remainingSec = Math.max(1, Math.ceil(remainingMs / 1000));
      const now = Date.now();
      if (now - spLastRateLimitLogAt >= 900) {
        spLastRateLimitLogAt = now;
        logStatus(`⏳ 触发 Spotify 429 限流，全局冷却剩余 ${remainingSec}s 后继续...`);
      }
      const waitMs = Math.min(1000, remainingMs);
      if (waitMs > 0) await new Promise(r => setTimeout(r, waitMs));
    }
  }

  async function sleepWithStopCheck(ms, allowWhenIdle = false) {
    let remaining = Math.max(0, Number(ms || 0));
    while (remaining > 0) {
      if (!spIsSearching && !allowWhenIdle) throw new Error('Stopped by user');
      const slice = Math.min(250, remaining);
      await new Promise(r => setTimeout(r, slice));
      remaining -= slice;
    }
  }

  async function fetchSpotifyWithRetry(url, token, opts = {}) {
    let retries = 0;
    const maxRetries = Number(opts.maxRetries ?? 4);
    const timeoutMs = Math.max(1000, Number(opts.timeoutMs || SP_FETCH_TIMEOUT_MS));
    const allowWhenIdle = Boolean(opts.allowWhenIdle);
    const targetUrl = (useLocalCorsProxy() && url.includes('api.spotify.com/v1/'))
      ? url.replace('https://api.spotify.com/v1/', `${SP_PROXY}/spotify-api/`)
      : url;

    while (retries <= maxRetries) {
      await waitRateLimitBarrier(allowWhenIdle);
      if (!spIsSearching && !allowWhenIdle) throw new Error('Stopped by user');

      const controller = typeof AbortController === 'function' ? new AbortController() : null;
      if (controller && !allowWhenIdle) spActiveAbortControllers.add(controller);
      let timedOut = false;
      const timer = controller
        ? setTimeout(() => {
          timedOut = true;
          try { controller.abort(); } catch {}
        }, timeoutMs)
        : null;

      try {
        const res = await fetch(targetUrl, {
          headers: { 'Authorization': `Bearer ${token}` },
          ...(controller ? { signal: controller.signal } : {})
        });

        if (res.status === 429) {
          let retryAfter = parseInt(res.headers.get('Retry-After') || '0', 10);
          if (!Number.isFinite(retryAfter) || retryAfter <= 0) retryAfter = 5 + retries * 6;
          const backoff = Math.min(90000, (retryAfter * 1000) + Math.pow(2, retries) * 1000);
          spRateLimitUntil = Math.max(spRateLimitUntil, Date.now() + backoff);
          spLastRateLimitLogAt = Date.now();
          logStatus(`⏳ 触发 Spotify 429 限流，全局冷却剩余 ${Math.ceil(backoff / 1000)}s 后继续...`);
          if (timer) clearTimeout(timer);
          await waitRateLimitBarrier(allowWhenIdle);
          retries++;
          continue;
        }

        if (!res.ok) {
          const txt = await res.text();
          const detail = parseSpotifyErrorText(txt, res.status);
          if ((res.status >= 500 || res.status === 408) && retries < maxRetries) {
            if (timer) clearTimeout(timer);
            const waitMs = Math.min(3000, 1000 * Math.pow(2, retries));
            await sleepWithStopCheck(waitMs, allowWhenIdle);
            retries++;
            continue;
          }
          const err = new Error(detail);
          err.status = res.status;
          throw err;
        }

        return await res.json();
      } catch (err) {
        if (!spIsSearching && !allowWhenIdle) {
          throw new Error('Stopped by user');
        }
        if (err && err.status && err.status < 500 && err.status !== 408 && err.status !== 429) {
          throw err;
        }
        const isAbortOrTimeout = timedOut
          || err?.name === 'AbortError'
          || /abort|timeout/i.test(String(err?.message || ''));
        const isTransient = isAbortOrTimeout || !err?.status;
        if (isTransient && retries < maxRetries) {
          const waitMs = Math.min(3000, 1000 * Math.pow(2, retries));
          console.warn(
            `[SpotifyEnhanced] ${timedOut ? '请求超时' : '网络瞬态错误'}，${waitMs}ms 后重试 (${retries + 1}/${maxRetries}):`,
            err?.message || err
          );
          if (timer) clearTimeout(timer);
          await sleepWithStopCheck(waitMs, allowWhenIdle);
          retries++;
          continue;
        }
        if (timedOut) {
          const timeoutErr = new Error(`Spotify 请求超时 (${Math.round(timeoutMs / 1000)}s)`);
          timeoutErr.status = 504;
          throw timeoutErr;
        }
        throw err;
      } finally {
        if (timer) clearTimeout(timer);
        if (controller) spActiveAbortControllers.delete(controller);
      }
    }
    throw new Error('Rate limit retries exhausted');
  }

  async function fetchSingleAlbumMeta(albumId, token, albumMetaCache, opts = {}) {
    const id = String(albumId || '').trim();
    if (!id) return null;
    const cached = albumMetaCache[id];
    if (cached && cached.ts && (Date.now() - cached.ts) < 7 * 24 * 3600 * 1000) {
      return cached;
    }
    const market = String(opts.market || getSelectedSpMarket()).trim().toUpperCase() || 'NZ';
    const dUrl = `https://api.spotify.com/v1/albums/${encodeURIComponent(id)}?market=${encodeURIComponent(market)}`;
    try {
      const d = await fetchSpotifyWithRetry(dUrl, token, {
        maxRetries: 2,
        timeoutMs: SP_FETCH_TIMEOUT_MS,
        allowWhenIdle: opts.allowWhenIdle
      });
      if (d && d.id) {
        const meta = slimAlbumMeta({
          id: d.id,
          label: String(d.label || '').trim(),
          album_type: d.album_type || '',
          total_tracks: Number(d.total_tracks || 0),
          release_date: d.release_date || '',
          ts: Date.now()
        });
        if (meta) {
          albumMetaCache[id] = meta;
          return meta;
        }
      }
    } catch (e) {
      if (e && (e.message === 'Stopped by user' || e.status === 401 || e.status === 403)) throw e;
      console.warn('[SpotifyEnhanced] fetchSingleAlbumMeta failed cleanly for', id, e?.message || e);
    }
    return null;
  }

  function formatElapsed(ms) {
    const s = Math.max(0, Math.floor(ms / 1000));
    const mm = String(Math.floor(s / 60)).padStart(2, '0');
    const ss = String(s % 60).padStart(2, '0');
    return `${mm}:${ss}`;
  }

  function getTargetWeekday(dateStr) {
    if (dateStr && /^\d{4}-\d{2}-\d{2}$/.test(dateStr)) {
      return Catalog.beijingWeekday(dateStr);
    }
    return Catalog.beijingWeekday(Date.now());
  }

  function loadHeatmapBaselineSync() {
    spLiveHeatmapStore = loadJsonStore(SP_HEATMAP_LIVE_KEY);
    if (!spLiveHeatmapStore.labels) spLiveHeatmapStore = { version: 1, labels: {}, seen: {} };
    return spLiveHeatmapStore;
  }

  async function loadHeatmapBaseline() {
    loadHeatmapBaselineSync();

    let baseline = { version: 1, labels: {} };
    try {
      const url = isPublicReadOnly()
        ? `data/mobile/spotify/heatmap.json?_t=${Date.now()}`
        : getScanBackendUrl('/api/spotify-heatmap');
      const res = await fetch(url, { cache: 'no-store' }).catch(() => null);
      if (res && res.ok) {
        const body = await res.json().catch(() => null);
        if (body && body.labels) baseline = body;
      }
    } catch {}
    spHeatmapData = Catalog.mergeHeatmapSources(baseline, spLiveHeatmapStore);
    renderHeatmapDrawer();
  }

  function flushObservedHeatmap() {
    saveJsonStore(SP_HEATMAP_LIVE_KEY, spLiveHeatmapStore);
    spHeatmapData = Catalog.mergeHeatmapSources(spHeatmapData, spLiveHeatmapStore);
    renderHeatmapDrawer();
    if (!isPublicReadOnly()) {
      fetch(getScanBackendUrl('/api/spotify-heatmap/merge'), {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ labels: spLiveHeatmapStore.labels })
      }).catch(() => {});
    }
  }

  function renderGenrePills() {
    const container = getEl('spGenrePills');
    if (!container) return;
    const counts = { all: spResults.length };
    for (const item of spResults) {
      const cat = item.category || Catalog.findCatalogEntry(item.matchedLabel)?.category || 'indie-electronic';
      counts[cat] = (counts[cat] || 0) + 1;
    }
    container.innerHTML = Catalog.CATEGORY_META.map(meta => {
      const active = spActiveCategory === meta.id;
      const cnt = Number(counts[meta.id] || 0);
      return `<button type="button" class="sp-genre-pill${active ? ' is-active' : ''}" data-sp-cat="${escapeAttr(meta.id)}">${escapeHtml(meta.label)}${cnt > 0 ? `<span class="sp-pill-cnt">${cnt}</span>` : ''}</button>`;
    }).join('');
  }

  function updateSpStats(progressObj = null) {
    const dow = getTargetWeekday(getEl('spBatchDate')?.value || '');
    const planned = Catalog.planLabelScanOrder(Catalog.LABEL_CATALOG, dow, spHeatmapData, spActiveCategory);
    const hotCount = planned.filter(x => x.heat.tier === 'hot').length;
    const elTotal = getEl('spStatLabels');
    const elHot = getEl('spStatHot');
    const elHits = getEl('spStatHits');
    const elNcm = getEl('spStatNcm');
    const elTime = getEl('spStatElapsed');

    if (elTotal) {
      elTotal.textContent = progressObj ? `${progressObj.done}/${progressObj.total}` : String(planned.length);
    }
    if (elHot) elHot.textContent = `${hotCount} (${WEEKDAY_LABELS[dow]})`;
    if (elHits) elHits.textContent = String(spResults.length);
    if (elNcm) elNcm.textContent = String(spResults.filter(x => x.ncmMatch?.matched).length);
    if (elTime) {
      elTime.textContent = spScanStartedAt ? formatElapsed(Date.now() - spScanStartedAt) : '00:00';
    }
  }

  function buildHeatmapGridHtml() {
    const dow = getTargetWeekday(getEl('spBatchDate')?.value || '');
    const kw = String(getEl('spHeatmapSearch')?.value || '').trim().toLowerCase();
    const plannedAll = Catalog.planLabelScanOrder(Catalog.LABEL_CATALOG, dow, spHeatmapData, spActiveCategory)
      .filter(p => !kw || p.entry.name.toLowerCase().includes(kw) || p.entry.aliases.some(a => a.toLowerCase().includes(kw)));

    const dowSampleTotals = [0, 0, 0, 0, 0, 0, 0];
    let hotCount = 0;
    let totalSamples = 0;
    for (const { heat } of plannedAll) {
      if (heat.tier === 'hot') hotCount++;
      totalSamples += heat.realSamples;
      for (let d = 0; d < 7; d++) {
        dowSampleTotals[d] += (heat.ncm[d] || 0) + (heat.spo[d] || 0);
      }
    }
    let peakDow = dow;
    let peakSamples = dowSampleTotals[dow] || 0;
    for (let d = 0; d < 7; d++) {
      if (dowSampleTotals[d] > peakSamples) {
        peakSamples = dowSampleTotals[d];
        peakDow = d;
      }
    }

    const filteredByTier = spHeatmapTierFilter === 'all'
      ? plannedAll
      : plannedAll.filter(p => p.heat.tier === spHeatmapTierFilter);
    const topRows = filteredByTier.slice(0, 90);
    const maxCellCount = Math.max(
      1,
      ...topRows.flatMap(({ heat }) => DISPLAY_DOW_ORDER.map(d => (heat.ncm[d] || 0) + (heat.spo[d] || 0)))
    );

    const tierBadge = (t) => t === 'hot'
      ? '<span class="sp-heat-tag is-hot">高热</span>'
      : (t === 'cold' ? '<span class="sp-heat-tag is-cold">低频</span>' : '<span class="sp-heat-tag is-warm">常规</span>');

    return `
      <div class="sp-heat-kpis" aria-label="热力总览指标">
        <div class="sp-heat-kpi">
          <span class="sp-heat-kpi-label">${WEEKDAY_LABELS[dow]}高热厂牌</span>
          <strong class="sp-heat-kpi-val">${hotCount} / ${plannedAll.length}</strong>
        </div>
        <div class="sp-heat-kpi">
          <span class="sp-heat-kpi-label">全库峰值星期</span>
          <strong class="sp-heat-kpi-val">${WEEKDAY_LABELS[peakDow]}${peakSamples > 0 ? ` (${peakSamples} 条)` : ''}</strong>
        </div>
        <div class="sp-heat-kpi">
          <span class="sp-heat-kpi-label">累计实测样本</span>
          <strong class="sp-heat-kpi-val">${totalSamples}</strong>
        </div>
      </div>
      <div class="sp-heat-controls">
        <div class="sp-heat-tier-pills" role="group" aria-label="热力分层过滤">
          ${[
            ['all', `全部 (${plannedAll.length})`],
            ['hot', `高热 (${hotCount})`],
            ['warm', '常规'],
            ['cold', '低频']
          ].map(([id, text]) => `<button type="button" class="sp-genre-pill${spHeatmapTierFilter === id ? ' is-active' : ''}" data-heat-tier="${id}">${text}</button>`).join('')}
        </div>
        <div class="sp-heat-tier-pills" role="group" aria-label="色阶模式">
          <button type="button" class="sp-genre-pill${spHeatmapScale === 'prob' ? ' is-active' : ''}" data-heat-scale="prob">概率分布</button>
          <button type="button" class="sp-genre-pill${spHeatmapScale === 'count' ? ' is-active' : ''}" data-heat-scale="count">实测数量 (对数)</button>
        </div>
      </div>
      <div class="sp-heat-meta">
        <span>按${WEEKDAY_LABELS[dow]}活跃度排序，展示 ${topRows.length}/${filteredByTier.length} 个厂牌（点击厂牌筛选卡片，点击“汇总”跳转厂牌汇总）</span>
        <div class="sp-heat-legend">
          <span>低</span>
          <i class="sp-heat-cell lvl-0"></i>
          <i class="sp-heat-cell lvl-1"></i>
          <i class="sp-heat-cell lvl-2"></i>
          <i class="sp-heat-cell lvl-3"></i>
          <i class="sp-heat-cell lvl-4"></i>
          <span>高 · 金框=目标日(${WEEKDAY_LABELS[dow]})</span>
        </div>
      </div>
      <div class="sp-heat-table">
        <div class="sp-heat-head">
          <span>厂牌名称 / 样本数</span>
          <div class="sp-heat-weekdays">
            ${DISPLAY_DOW_ORDER.map(d => `<span class="${d === dow ? 'is-today' : ''}">${WEEKDAY_LABELS[d].replace('周', '')}</span>`).join('')}
          </div>
        </div>
        <div class="sp-heat-list">
          ${topRows.map(({ entry, heat }) => `
            <div class="sp-heat-row">
              <div class="sp-heat-label" title="${escapeAttr(entry.name)} · 历史样本 ${heat.realSamples}">
                ${tierBadge(heat.tier)}
                <button type="button" class="sp-heat-name-btn" data-heat-filter-label="${escapeAttr(entry.name)}" title="在 Spotify 结果中筛选 ${escapeAttr(entry.name)}">${escapeHtml(entry.name)}</button>
                <span class="sp-heat-sample">${heat.realSamples > 0 ? `${heat.realSamples}条` : '先验'}</span>
                <button type="button" class="sp-heat-jump-btn" data-sp-to-summary="${escapeAttr(entry.name)}" title="在“厂牌汇总”标签页查看">汇总 →</button>
              </div>
              <div class="sp-heat-cells">
                ${DISPLAY_DOW_ORDER.map(d => {
                  const p = heat.probs[d] || 0;
                  const rawCnt = (heat.ncm[d] || 0) + (heat.spo[d] || 0);
                  let level = 0;
                  if (spHeatmapScale === 'count') {
                    const ratio = rawCnt > 0 ? Math.log1p(rawCnt) / Math.log1p(maxCellCount) : 0;
                    level = ratio >= 0.78 ? 4 : (ratio >= 0.52 ? 3 : (ratio >= 0.28 ? 2 : (rawCnt > 0 ? 1 : 0)));
                  } else {
                    level = p >= 0.35 ? 4 : (p >= 0.22 ? 3 : (p >= 0.12 ? 2 : (p >= 0.05 ? 1 : 0)));
                  }
                  const dayShort = WEEKDAY_LABELS[d].replace('周', '');
                  const tip = `${entry.name} · ${WEEKDAY_LABELS[d]}：概率 ${(p * 100).toFixed(0)}%，实测 ${rawCnt}（网易云 ${heat.ncm[d] || 0} / Spotify ${heat.spo[d] || 0}）`;
                  return `<span class="sp-heat-cell lvl-${level}${d === dow ? ' is-today' : ''}" data-day="${dayShort}" title="${escapeAttr(tip)}">${rawCnt > 0 ? rawCnt : ''}</span>`;
                }).join('')}
              </div>
            </div>
          `).join('')}
        </div>
      </div>
    `;
  }

  function renderHeatmapDrawer() {
    const drawer = getEl('spHeatmapDrawer');
    if (!drawer) return;
    drawer.hidden = !spHeatmapVisible;
    const grid = getEl('spHeatmapGrid');
    if (grid && spHeatmapVisible) {
      grid.innerHTML = buildHeatmapGridHtml();
    }
    const btn = getEl('btnSpHeatmap');
    if (btn) btn.classList.toggle('is-active', spHeatmapVisible);
  }

  window.toggleSpHeatmap = function () {
    spHeatmapVisible = !spHeatmapVisible;
    renderHeatmapDrawer();
  };

  function getItemPublishTs(item) {
    if (Number(item?.publishTime) > 0) return Number(item.publishTime);
    const rel = String(item?.release_date || '').trim();
    if (/^\d{4}-\d{2}-\d{2}$/.test(rel)) return Date.parse(rel + 'T00:00:00Z') || Date.now();
    return Date.now();
  }

  function getAlbumTypeRank(item) {
    const t = String(item?.album_type || '').toLowerCase();
    if (t === 'compilation') return 3;
    if (t === 'album') return 2;
    return 1;
  }

  function getAlbumTypeBadgeInfo(item) {
    const t = String(item?.album_type || 'release').toLowerCase();
    if (t === 'compilation') return { text: '合辑', cls: 'is-comp' };
    if (t === 'album') return { text: '专辑', cls: 'is-album' };
    if (t === 'single') return { text: '单曲/EP', cls: 'is-single' };
    return { text: t.toUpperCase(), cls: 'is-single' };
  }

  function compareSpotifyItems(a, b) {
    if (typeof Catalog.compareReleasePriority === 'function') {
      return Catalog.compareReleasePriority(a, b);
    }
    const da = String(a?.release_date || '');
    const db = String(b?.release_date || '');
    if (da && db && da !== db) return db.localeCompare(da);
    const rankDiff = getAlbumTypeRank(b) - getAlbumTypeRank(a);
    if (rankDiff !== 0) return rankDiff;
    const trackDiff = Number(b?.total_tracks || 0) - Number(a?.total_tracks || 0);
    if (trackDiff !== 0) return trackDiff;
    return getItemPublishTs(b) - getItemPublishTs(a);
  }

  function buildSpotifyCardInnerHTML(item) {
    const artistsStr = (Array.isArray(item.artists) ? item.artists.map(a => a.name).join(' / ') : '') || String(item.artistName || '未知艺人');
    const imgUrl = item.picUrl || (item.images && item.images[0]?.url) || item.ncmMatch?.ncmPicUrl || '';
    const labelText = item.label || item.matchedLabel || '未知厂牌';
    const ncm = item.ncmMatch || {};
    const tracks = Array.isArray(ncm.tracks) ? ncm.tracks : [];
    const matched = Boolean(ncm.matched && ncm.ncmAlbumId);
    const ncmAlbumId = Number(ncm.ncmAlbumId || 0);
    const ncmAlbumLink = ncm.ncmAlbumLink || (ncmAlbumId ? `https://music.163.com/#/album?id=${ncmAlbumId}` : '');
    const ncmArtistId = Number(ncm.ncmArtistId || 0);
    const fallbackSearch = ncm.searchFallbackLink || `https://music.163.com/#/search/m/?s=${encodeURIComponent(`${item.name || ''} ${(item.artists?.[0]?.name || '')}`.trim())}&type=10`;
    const spotifyUrl = item.external_urls?.spotify || item.link || '#';

    const dow = Catalog.beijingWeekday(item.release_date || getItemPublishTs(item));
    const heat = dow >= 0 ? Catalog.computeDayHeat(item.matchedLabel || labelText, dow, spHeatmapData) : null;
    const heatTag = heat
      ? `<span class="sp-card-heat is-${heat.tier}" title="${WEEKDAY_LABELS[dow]}发布规律概率 ${(heat.prob * 100).toFixed(0)}%">${heat.tier === 'hot' ? '🔥 ' : ''}${WEEKDAY_LABELS[dow]} ${(heat.prob * 100).toFixed(0)}%</span>`
      : '';
    const typeInfo = getAlbumTypeBadgeInfo(item);
    const ncmBtnLabel = hasScanBackend() ? '' : ' style="display:none"';

    const tracksHTML = tracks.length > 0 ? `
      <details class="tracks">
        <summary>曲目（${tracks.length}）</summary>
        <ol>
          ${tracks.map((t, index) => `
            <li>
              <div class="track-main">
                <a href="${escapeAttr(t.link || `https://music.163.com/#/song?id=${t.id}`)}" target="_blank" rel="noopener">${escapeHtml(t.name)}</a>
                ${t.artists ? `<span class="feat"> · ${escapeHtml(t.artists)}</span>` : ''}
              </div>
              <div class="track-actions sp-local-only">
                <button type="button" class="pill track-mini-btn track-preview-btn" data-track-index="${index}" data-track-id="${escapeAttr(String(t.id))}" data-track-name="${escapeAttr(t.name)}" data-track-artists="${escapeAttr(t.artists)}">试听</button>
                <button type="button" class="pill track-mini-btn track-collect-btn" data-track-id="${escapeAttr(String(t.id))}" data-track-name="${escapeAttr(t.name)}" data-track-artists="${escapeAttr(t.artists)}">收藏</button>
                <button type="button" class="pill track-mini-btn track-comment-btn" data-comment-type="song" data-resource-id="${escapeAttr(String(t.id))}" data-resource-name="${escapeAttr(t.name)}" data-resource-subtitle="${escapeAttr(`${artistsStr} · Spotify`)}">评论</button>
              </div>
            </li>
          `).join('')}
        </ol>
      </details>
    ` : '';

    const first = tracks[0] || {};
    const previewHTML = (matched && tracks.length > 0) ? `
      <div class="preview-controls">
        <div class="preview-current">当前试听：未播放</div>
        <div class="preview-actions">
          <button class="pill preview-pill preview-prev" title="上一首">上一首</button>
          <button class="pill preview-pill preview-btn" data-preview-track="${escapeAttr(String(first.id || ''))}" data-preview-name="${escapeAttr(String(first.name || ''))}" data-preview-artists="${escapeAttr(String(first.artists || ''))}" data-album-id="${escapeAttr(String(ncmAlbumId))}">试听 / 暂停</button>
          <button class="pill preview-pill preview-next" title="下一首">下一首</button>
        </div>
        <div class="preview-progress">
          <div class="preview-bar"><div class="preview-fill" style="width:0%"></div></div>
          <span class="preview-time">00:00</span>
        </div>
      </div>
    ` : `<div class="sp-ncm-pending">${item._ncmPending ? '正在匹配网易云专辑与曲目…' : (hasScanBackend() ? '暂未自动匹配到网易云曲目（可点下方检索）' : '浏览器直扫模式仅请求 Spotify 官方接口，可点下方在网易云检索该发行')}</div>`;

    return `
      <div class="cover">
        ${imgUrl ? `<img loading="lazy" decoding="async" referrerpolicy="no-referrer" src="${escapeAttr(imgUrl)}" alt="${escapeAttr(item.name)}" />` : ''}
        <div class="sp-cover-badges">
          <span class="sp-badge is-spotify">Spotify</span>
          <span class="sp-badge ${typeInfo.cls}">${typeInfo.text}</span>
          ${matched ? '<span class="sp-badge is-ncm">网易云已关联</span>' : ''}
        </div>
      </div>
      <div class="meta">
        <div class="title" title="${escapeAttr(item.name)}">${escapeHtml(item.name)}</div>
        <div class="artist" title="${escapeAttr(artistsStr)}">${escapeHtml(artistsStr)} · ${escapeHtml(typeInfo.text)}${Number(item.total_tracks) > 1 ? ` · ${Number(item.total_tracks)} 首` : ''}</div>
        <div class="sp-meta-row">
          <button type="button" class="pill label-bar sp-label-link" data-sp-to-summary="${escapeAttr(item.matchedLabel || labelText)}" title="在“厂牌汇总”标签页查看 ${escapeAttr(labelText)}">厂牌：${escapeHtml(labelText)} ↗</button>
          ${heatTag}
        </div>
        ${tracksHTML}
        ${previewHTML}
        <div class="date">发行日期：${escapeHtml(item.release_date || '')}</div>
        <div class="links">
          ${matched
            ? `<a class="pill" href="${escapeAttr(ncmAlbumLink)}" target="_blank" rel="noopener">打开网易云</a>
               ${ncmArtistId ? `<a class="pill" href="https://music.163.com/#/artist?id=${escapeAttr(String(ncmArtistId))}" target="_blank" rel="noopener">艺人主页</a>` : ''}
               <button type="button" class="pill action-pill album-collect-btn sp-local-only" data-album-id="${escapeAttr(String(ncmAlbumId))}" data-album-name="${escapeAttr(item.name)}" data-album-artist="${escapeAttr(artistsStr)}">收藏整专曲目</button>
               <button type="button" class="pill action-pill album-comment-btn sp-local-only" data-comment-type="album" data-resource-id="${escapeAttr(String(ncmAlbumId))}" data-resource-name="${escapeAttr(item.name)}" data-resource-subtitle="${escapeAttr(`${artistsStr} · Spotify 同步`)}">专辑评论</button>`
            : `<a class="pill" href="${escapeAttr(fallbackSearch)}" target="_blank" rel="noopener">网易云搜索</a>
               <button type="button" class="pill sp-local-only"${ncmBtnLabel} data-sp-rematch="${escapeAttr(String(item.id || ''))}">重查网易云</button>`}
          <a class="pill spotify-open-pill" href="${escapeAttr(spotifyUrl)}" target="_blank" rel="noopener">打开 Spotify</a>
        </div>
      </div>
    `;
  }

  function upsertSpotifyCardDom(item) {
    const feed = getEl('spotifyAutoFeed');
    if (!feed || !item) return;
    if (feed.querySelector('.empty')) feed.innerHTML = '';
    feed.className = 'feed';

    const tracks = Array.isArray(item?.ncmMatch?.tracks) ? item.ncmMatch.tracks : [];
    const pubTs = getItemPublishTs(item);
    const relStr = String(item?.release_date || '').trim();
    const dayNum = /^\d{4}-\d{2}-\d{2}$/.test(relStr)
      ? Math.floor((Date.parse(relStr + 'T00:00:00Z') || pubTs) / 86400000)
      : Math.floor((pubTs + 8 * 3600000) / 86400000);
    const sortScore = dayNum * 1000 + getAlbumTypeRank(item) * 100 + Math.min(99, Number(item?.total_tracks || 0));
    const sid = String(item.id || '');
    let article = sid ? feed.querySelector(`article.spotify-card-netease[data-sp-id="${CSS.escape(sid)}"]`) : null;
    if (!article) {
      article = document.createElement('article');
      article.className = 'card spotify-card-netease';
      if (sid) article.setAttribute('data-sp-id', sid);
      article.setAttribute('data-publish', String(pubTs));
      article.setAttribute('data-sort-score', String(sortScore));
      article.setAttribute('data-track-list', encodeTrackListAttr(tracks));
      article.innerHTML = buildSpotifyCardInnerHTML(item);

      const nodes = feed.querySelectorAll('article.card[data-sort-score]');
      let inserted = false;
      for (const n of nodes) {
        if (sortScore > Number(n.getAttribute('data-sort-score') || 0)) {
          n.before(article);
          inserted = true;
          break;
        }
      }
      if (!inserted) feed.appendChild(article);
    } else {
      article.setAttribute('data-publish', String(pubTs));
      article.setAttribute('data-sort-score', String(sortScore));
      article.setAttribute('data-track-list', encodeTrackListAttr(tracks));
      article.innerHTML = buildSpotifyCardInnerHTML(item);
    }

    if (window.__NAF_CARD_API__ && typeof window.__NAF_CARD_API__.ensurePreviewBound === 'function') {
      try { window.__NAF_CARD_API__.ensurePreviewBound(); } catch {}
    }
  }

  function itemMatchesActiveFilters(item) {
    const cat = item.category || Catalog.findCatalogEntry(item.matchedLabel)?.category || 'indie-electronic';
    if (spActiveCategory !== 'all' && cat !== spActiveCategory) return false;
    if (spFilterKeyword) {
      const hay = `${item.name || ''} ${(item.artists || []).map(a => a.name).join(' ')} ${item.label || ''} ${item.matchedLabel || ''}`.toLowerCase();
      if (!hay.includes(spFilterKeyword)) return false;
    }
    return true;
  }

  function renderFilteredSpotifyResults() {
    const feed = getEl('spotifyAutoFeed');
    if (!feed) return;
    renderGenrePills();
    const visible = spResults
      .filter(itemMatchesActiveFilters)
      .sort(compareSpotifyItems);

    if (!visible.length) {
      feed.className = 'feed';
      const emptyMsg = spResults.length
        ? '当前风格或关键词筛选下暂无匹配发行，可切换“全部风格”查看。'
        : (isPublicReadOnly()
          ? `当前日期暂无云端 Spotify 厂牌快照。可切换到前一天查看，或等待每日 00:15 后端定时扫描自动产出（需在仓库 Actions Secrets 预填 SPOTIFY_CLIENT_ID 与 SPOTIFY_REFRESH_TOKEN）；下方已默认展开 ${Catalog.LABEL_CATALOG.length} 厂牌星期热力规律。`
          : '点击上方“开始智能扫描”获取最新厂牌发行（支持按星期热力规律自动优先排序并匹配网易云播放）。');
      feed.innerHTML = `<div class="empty">${escapeHtml(emptyMsg)}</div>`;
      notifySpotifyUpdated();
      return;
    }

    feed.innerHTML = '';
    feed.className = 'feed';
    for (const item of visible) {
      upsertSpotifyCardDom(item);
    }
    notifySpotifyUpdated();
  }

  function queueNeteaseMatch(items, opts = {}) {
    if (!hasScanBackend()) return;
    const list = (Array.isArray(items) ? items : []).filter(it => it && it.id && (!it.ncmMatch || opts.forceRefresh));
    if (!list.length) return;
    for (const it of list) {
      it._ncmPending = true;
      spPendingNcmQueue.push({ item: it, forceRefresh: Boolean(opts.forceRefresh) });
      if (itemMatchesActiveFilters(it)) upsertSpotifyCardDom(it);
    }
    if (!spNcmMatchTimer) {
      spNcmMatchTimer = setTimeout(flushNeteaseMatchQueue, 120);
    }
  }

  function schedulePersistNcmMatchesToCache() {
    if (isPublicReadOnly() || spIsSearching) return;
    if (spNcmCacheSaveTimer) clearTimeout(spNcmCacheSaveTimer);
    spNcmCacheSaveTimer = setTimeout(() => {
      spNcmCacheSaveTimer = null;
      if (isPublicReadOnly() || !spResults.length) return;
      const dateStr = getEl('spBatchDate')?.value || getBeijingTodayStr();
      const range = Math.max(1, Math.min(30, parseInt(getEl('spBatchDays')?.value || '1', 10) || 1));
      const market = getSelectedSpMarket();
      const targetKey = spActiveScanDayKey || `${dateStr}_r${range}_${market}`;
      const scanCacheAll = loadLocalScanCacheAll();
      const bucket = scanCacheAll[targetKey]
        || scanCacheAll[`${dateStr}_r${range}_${market}`]
        || scanCacheAll[`${dateStr}_r${range}`];
      if (!bucket || typeof bucket !== 'object') return;

      const byId = new Map();
      for (const it of spResults) {
        if (it && it.id && it.ncmMatch) byId.set(it.id, slimNcmMatch(it.ncmMatch));
      }
      if (!byId.size) return;

      let touched = false;
      for (const entry of Object.values(bucket)) {
        if (!entry || !Array.isArray(entry.items)) continue;
        for (let i = 0; i < entry.items.length; i++) {
          const item = entry.items[i];
          if (!item || !item.id) continue;
          const match = byId.get(item.id);
          if (match) {
            entry.items[i] = slimSpotifyItem({ ...item, ncmMatch: match }) || item;
            touched = true;
          }
        }
      }
      if (touched) {
        persistScanCacheBuckets(scanCacheAll);
      }
    }, 500);
  }

  async function flushNeteaseMatchQueue() {
    spNcmMatchTimer = null;
    if (!spPendingNcmQueue.length) return;
    const batch = spPendingNcmQueue.splice(0, 6);
    const s = getSettingsObj();
    const payload = {
      apiBase: String(s?.apiBase || 'http://127.0.0.1:3000').trim() || 'http://127.0.0.1:3000',
      cookie: String(s?.cookie || '').trim(),
      items: batch.map(entry => ({
        spotifyId: entry.item.id,
        name: entry.item.name,
        artists: (entry.item.artists || []).map(a => a.name),
        release_date: entry.item.release_date,
        label: entry.item.label || entry.item.matchedLabel || '',
        matchedLabel: entry.item.matchedLabel || '',
        forceRefresh: entry.forceRefresh
      }))
    };

    try {
      const res = await fetch(getScanBackendUrl('/api/spotify-ncm-match'), {
        method: 'POST',
        credentials: 'include',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload)
      });
      if (res.ok) {
        const body = await res.json().catch(() => ({}));
        const matches = body?.matches || {};
        let anyMatched = false;
        for (const entry of batch) {
          entry.item._ncmPending = false;
          if (matches[entry.item.id]) {
            entry.item.ncmMatch = slimNcmMatch(matches[entry.item.id]);
            anyMatched = true;
          }
          if (itemMatchesActiveFilters(entry.item)) {
            upsertSpotifyCardDom(entry.item);
          }
        }
        spNcmMatchedCount = spResults.filter(x => x.ncmMatch?.matched).length;
        updateSpStats();
        if (anyMatched) {
          if (typeof spActiveCacheFlush === 'function') {
            spActiveCacheFlush();
          } else {
            schedulePersistNcmMatchesToCache();
          }
        }
      }
    } catch (e) {
      console.warn('[SpotifyModule] NCM match batch error:', e);
      for (const entry of batch) {
        entry.item._ncmPending = false;
        if (itemMatchesActiveFilters(entry.item)) upsertSpotifyCardDom(entry.item);
      }
    }

    if (spPendingNcmQueue.length) {
      spNcmMatchTimer = setTimeout(flushNeteaseMatchQueue, 150);
    } else if (!spIsSearching && spAutoPublishPending && spResults.length > 0 && hasScanBackend()) {
      spAutoPublishPending = false;
      window.publishSpotifySnapshot();
    }
  }

  async function scanSingleLabelEntry(planItem, ctx) {
    const { entry, heat } = planItem;
    const label = entry.name;
    const { dayLabelCache, validDates, yearQ, range, mode, market, token, albumMetaCache, resultsMap } = ctx;

    const cachedEntry = dayLabelCache[label];
    const hasCachedItems = Array.isArray(cachedEntry?.items) && cachedEntry.items.length > 0;
    const cacheTtl = hasCachedItems ? SP_LABEL_CACHE_TTL_MS : SP_EMPTY_CACHE_TTL_MS;
    const cacheCompatible = cachedEntry
      && (Date.now() - Number(cachedEntry.ts || 0)) < cacheTtl
      && (mode === 'hot' || cachedEntry.mode === mode || cachedEntry.mode === 'full');

    if (cacheCompatible) {
      const cachedItems = Array.isArray(cachedEntry.items) ? cachedEntry.items : [];
      cachedItems.forEach(it => {
        if (!resultsMap.has(it.id)) {
          resultsMap.set(it.id, { ...it, matchedLabel: label, category: entry.category });
        }
      });
      return { cacheHit: true, items: cachedItems };
    }

    let queries = Catalog.buildLabelQueries(entry, {
      rangeDays: range,
      yearQuery: yearQ,
      mode,
      heatTier: heat.tier
    });
    // Optimize Friday smart/hot request budget without sacrificing tag:new, extraLabelQueries (e.g. Lacuna), or artistQueries:
    // Defer unconditional year:YYYY scans to targeted fallback unless full mode or multi-day (>3d) window.
    if (mode !== 'full' && range <= 3 && yearQ) {
      const hasTagNew = queries.some(q => /\btag:new\b/i.test(q.q));
      if (hasTagNew) {
        queries = queries.filter(q => /\btag:new\b/i.test(q.q) || q.kind === 'artist' || q.kind === 'raw');
      }
    }

    const candidateById = new Map();
    const allObserved = [];
    const ranQueries = [];
    const dynamicTagNewCap = mode === 'full' ? 3 : 2;

    async function runSearchSpec(qSpec, allowDynamicPage = true) {
      ranQueries.push(qSpec.q);
      let maxPages = qSpec.maxPages;
      for (let page = 0; page < maxPages; page++) {
        if (!spIsSearching) break;
        const offset = page * 10;
        const url = `https://api.spotify.com/v1/search?q=${encodeURIComponent(qSpec.q)}&type=album&limit=10&offset=${offset}&market=${encodeURIComponent(market)}`;
        const res = await fetchSpotifyWithRetry(url, token, { maxRetries: 4, timeoutMs: SP_FETCH_TIMEOUT_MS });
        const items = res?.albums?.items || [];
        for (const item of items) {
          if (!item || !item.id || !item.release_date) continue;
          allObserved.push(item);
          if (!qSpec.skipDateFilter && item.release_date_precision !== 'day') continue;
          if (qSpec.skipDateFilter || validDates.has(item.release_date)) {
            if (!candidateById.has(item.id)) {
              candidateById.set(item.id, { item, queryKind: qSpec.kind });
            }
          }
        }
        // Pull up to 2 pages in smart/hot mode (3 in full mode) when tag:new fills a page
        if (allowDynamicPage && items.length === 10 && page + 1 >= maxPages && maxPages < dynamicTagNewCap && /\btag:new\b/i.test(qSpec.q)) {
          maxPages = Math.min(dynamicTagNewCap, maxPages + 1);
        }
        if (items.length < 10) break;
        await sleepWithStopCheck(110, false);
      }
    }

    for (const qSpec of queries) {
      if (!spIsSearching) break;
      await runSearchSpec(qSpec, true);
    }

    // Anti-miss & VA compilation fallback:
    // Full mode runs all catalog fallbacks; smart/hot mode runs at most 1 targeted compilation fallback
    // when loose singles exist without a parent compilation (or multi-day empty compilationLabel).
    if (spIsSearching && typeof Catalog.buildCompilationFallbackQueries === 'function') {
      const candidateVals = Array.from(candidateById.values());
      const rawFallbacks = Catalog.buildCompilationFallbackQueries(entry, {
        rangeDays: range,
        yearQuery: yearQ,
        mode,
        heatTier: heat.tier,
        candidates: candidateVals,
        ranQueries
      });
      let fallbackSpecs = rawFallbacks;
      if (mode !== 'full') {
        let singleCount = 0;
        let albumCount = 0;
        let compCount = 0;
        for (const c of candidateVals) {
          const t = String(c?.item?.album_type || '').toLowerCase();
          if (t === 'compilation') compCount++;
          else if (t === 'album') albumCount++;
          else if (t === 'single') singleCount++;
        }
        const shouldRunTargetedFallback = compCount === 0 && (
          (Boolean(entry.compilationLabel) && singleCount >= 1)
          || (singleCount >= 2 && albumCount === 0)
          || (Boolean(entry.compilationLabel) && range > 3 && candidateVals.length === 0)
        );
        if (!shouldRunTargetedFallback || !rawFallbacks.length) {
          fallbackSpecs = [];
        } else {
          const preferredVa = rawFallbacks.find(fb => /artist:"Various Artists"/i.test(fb.q) && /\btag:new\b/i.test(fb.q));
          const chosen = preferredVa || rawFallbacks[0];
          fallbackSpecs = chosen ? [{ ...chosen, maxPages: 1 }] : [];
        }
      }
      for (const fbSpec of fallbackSpecs) {
        if (!spIsSearching) break;
        try {
          await runSearchSpec(fbSpec, false);
        } catch (fbErr) {
          if (fbErr && (fbErr.message === 'Stopped by user' || fbErr.status === 400 || fbErr.status === 401 || fbErr.status === 403)) {
            throw fbErr;
          }
          console.warn('[SpotifyEnhanced] Fallback query skipped cleanly:', label, fbSpec.q, fbErr?.message || fbErr);
        }
      }
    }

    if (allObserved.length) {
      Catalog.recordObservedReleaseDates(spLiveHeatmapStore, label, allObserved);
    }

    const finalItems = [];
    const candidateEntries = Array.from(candidateById.values());
    let cIdx = 0;
    const isStrict = typeof Catalog.isStrictLabelEntry === 'function' ? Catalog.isStrictLabelEntry(entry) : false;
    const metaWorkers = Math.min(2, Math.max(1, candidateEntries.length));
    await Promise.all(Array.from({ length: metaWorkers }, async () => {
      while (cIdx < candidateEntries.length && spIsSearching) {
        const { item, queryKind } = candidateEntries[cIdx++];
        let meta = null;
        try {
          meta = await fetchSingleAlbumMeta(item.id, token, albumMetaCache, { market });
          if (!meta && isStrict && queryKind !== 'artist' && spIsSearching) {
            await sleepWithStopCheck(250, false);
            meta = await fetchSingleAlbumMeta(item.id, token, albumMetaCache, { market });
          }
        } catch (detailErr) {
          if (detailErr && detailErr.message === 'Stopped by user') break;
          if (detailErr && (detailErr.status === 401 || detailErr.status === 403)) {
            console.warn('[SpotifyEnhanced] Single album detail rejected, using search metadata:', detailErr.message);
          } else {
            console.warn('[SpotifyEnhanced] Album meta step failed cleanly:', label, item.id, detailErr?.message || detailErr);
          }
        }
        const resolvedLabel = meta?.label || '';
        if (!Catalog.matchesLabelEntry(entry, resolvedLabel, queryKind)) {
          if (!resolvedLabel && isStrict) {
            console.debug('[SpotifyEnhanced] Skipped unverified empty-label candidate for strict label:', label, item.id, item.name);
          }
          continue;
        }
        const slimmed = slimSpotifyItem({
          ...item,
          album_type: meta?.album_type || item.album_type || 'single',
          total_tracks: Number(meta?.total_tracks || item.total_tracks || 1),
          label: resolvedLabel || label,
          matchedLabel: label,
          category: entry.category
        });
        if (slimmed) finalItems.push(slimmed);
      }
    }));

    dayLabelCache[label] = { ts: Date.now(), mode, items: finalItems };
    return { cacheHit: false, items: finalItems };
  }

  window.probeSpotifyConnection = async function () {
    const activeClientId = getConfiguredSpClientId();
    const activeMode = isPublicReadOnly() ? 'pkce' : (document.querySelector('input[name="spAuthMode"]:checked')?.value || getSettingsObj().spAuthMode || 'pkce');
    const viaProxy = useLocalCorsProxy();
    logStatus(`正在探测 Spotify API（${viaProxy ? '本地代理 8012' : 'HTTPS 浏览器直连'} · Client ID=${formatSpIdPrefix(activeClientId)} · 模式=${activeMode}）...`);
    try {
      let proxyUpstream = 'direct-browser-cors';
      if (viaProxy) {
        const healthRes = await fetch(`${SP_PROXY}/spotify-health`).catch(() => null);
        if (!healthRes || !healthRes.ok) {
          logStatus('❌ 本地代理 http://127.0.0.1:8012 未启动，请先运行 node cors-proxy.js。');
          return;
        }
        const health = await healthRes.json().catch(() => ({}));
        proxyUpstream = health.upstreamProxy || 'direct';
      }
      const token = await ensureValidSpToken();
      if (!token) {
        logStatus(`⚠️ 尚未获取与当前 Client ID (${formatSpIdPrefix(activeClientId)}) 匹配的 Token，请先登录后再试。`);
        return;
      }

      const curYear = new Date().getFullYear();
      const market = getSelectedSpMarket();
      const sData = await fetchSpotifyWithRetry(
        `https://api.spotify.com/v1/search?q=${encodeURIComponent(`label:"Monstercat" year:${curYear}`)}&type=album&limit=3&offset=0&market=${encodeURIComponent(market)}`,
        token,
        { maxRetries: 1, allowWhenIdle: true }
      );
      const items = sData?.albums?.items || [];
      let detailInfo = '无候选专辑可测详情';
      if (items[0]) {
        const metaCache = loadJsonStore(SP_ALBUM_META_CACHE_KEY);
        const meta = await fetchSingleAlbumMeta(items[0].id, token, metaCache, { allowWhenIdle: true, market });
        saveJsonStore(SP_ALBUM_META_CACHE_KEY, metaCache, { suppressQuotaStatus: hasScanBackend() });
        detailInfo = meta ? `单张专辑详情正常（label: "${meta.label || 'API未返回'}"）` : '单张专辑详情未返回';
        const itemObj = { ...items[0], label: meta?.label || 'Monstercat', matchedLabel: 'Monstercat', category: 'house-trance' };
        if (!spRenderedIds.has(itemObj.id)) {
          spRenderedIds.add(itemObj.id);
          spResults.push(itemObj);
        }
        renderFilteredSpotifyResults();
        queueNeteaseMatch([itemObj]);
      }
      logStatus(`✅ Spotify 探测成功！Client ID=${formatSpIdPrefix(activeClientId)} | 链路=${proxyUpstream} | /search 返回 ${items.length} 条 | ${detailInfo}`);
    } catch (e) {
      logStatus(`❌ Spotify 探测失败：${formatSpDiagnosticError(e, activeClientId, activeMode)}`);
    }
  };

  window.startSpBatchSearch = async function () {
    if (isPublicReadOnly()) return;
    const activeClientId = getConfiguredSpClientId();
    const activeMode = document.querySelector('input[name="spAuthMode"]:checked')?.value || getSettingsObj().spAuthMode || 'pkce';
    const validToken = await ensureValidSpToken();
    if (!validToken) {
      return alert(`请先为当前 Client ID (${formatSpIdPrefix(activeClientId)}) 登录并获取有效 Spotify Token`);
    }
    spAccessToken = validToken;
    if (spIsSearching) return;

    window.__stopSpotifyAppScan = true;

    let dateStr = getEl('spBatchDate')?.value;
    if (!dateStr) {
      dateStr = getBeijingTodayStr();
      if (getEl('spBatchDate')) getEl('spBatchDate').value = dateStr;
    }
    const range = Math.max(1, Math.min(30, parseInt(getEl('spBatchDays')?.value || '1', 10) || 1));
    spScanMode = getEl('spScanMode')?.value || spScanMode || 'smart';
    const market = getSelectedSpMarket();

    const baseUtcMs = Date.parse(`${dateStr}T00:00:00Z`) || Date.parse(`${getBeijingTodayStr()}T00:00:00Z`);
    const validDates = new Set();
    for (let i = -1; i < range; i++) {
      validDates.add(new Date(baseUtcMs - i * 86400000).toISOString().slice(0, 10));
    }
    const baseDateObj = new Date(baseUtcMs);
    const year = baseDateObj.getUTCFullYear();
    const prevYearObj = new Date(baseUtcMs - (range + 1) * 86400000);
    const yearQ = (prevYearObj.getUTCFullYear() !== year) ? ` year:${prevYearObj.getUTCFullYear()}-${year}` : ` year:${year}`;

    spIsSearching = true;
    spScanStartedAt = Date.now();
    spRateLimitUntil = 0;
    spResults = [];
    spRenderedIds.clear();
    spNcmMatchedCount = 0;
    spAutoPublishPending = hasScanBackend() && Boolean(getEl('spAutoPublishCloud')?.checked);

    if (getEl('btnSpBatchStart')) getEl('btnSpBatchStart').disabled = true;
    if (getEl('btnSpBatchStop')) getEl('btnSpBatchStop').disabled = false;
    if (getEl('btnSpBatchExport')) getEl('btnSpBatchExport').disabled = true;
    if (getEl('btnSpExportSnapshot')) getEl('btnSpExportSnapshot').disabled = true;
    if (getEl('spBatchProgress')) getEl('spBatchProgress').style.display = 'block';
    if (getEl('spBatchFill')) getEl('spBatchFill').style.width = '0%';

    const feed = getEl('spotifyAutoFeed');
    if (feed) {
      feed.innerHTML = '<div class="empty">正在按星期发布热力规律优先调度并发扫描…</div>';
      feed.className = 'feed';
    }

    const albumMetaCache = loadJsonStore(SP_ALBUM_META_CACHE_KEY);
    const scanCacheAll = loadLocalScanCacheAll();
    const cacheDayKey = `${dateStr}_r${range}_${market}`;
    spActiveScanDayKey = cacheDayKey;
    if (!scanCacheAll[cacheDayKey] || typeof scanCacheAll[cacheDayKey] !== 'object') {
      scanCacheAll[cacheDayKey] = {};
    }
    const dayLabelCache = scanCacheAll[cacheDayKey];

    const syncNcmMatchesIntoDayCache = () => {
      const matchById = new Map();
      for (const it of spResults) {
        if (it && it.id && it.ncmMatch) matchById.set(it.id, slimNcmMatch(it.ncmMatch));
      }
      if (!matchById.size) return;
      for (const entry of Object.values(dayLabelCache)) {
        if (!entry || !Array.isArray(entry.items)) continue;
        for (let i = 0; i < entry.items.length; i++) {
          const item = entry.items[i];
          if (item && item.id && matchById.has(item.id)) {
            entry.items[i] = slimSpotifyItem({ ...item, ncmMatch: matchById.get(item.id) }) || item;
          }
        }
      }
    };

    const flushScanCaches = () => {
      syncNcmMatchesIntoDayCache();
      saveJsonStore(SP_ALBUM_META_CACHE_KEY, albumMetaCache, { suppressQuotaStatus: hasScanBackend() });
      return persistScanCacheBuckets(scanCacheAll);
    };
    spActiveCacheFlush = flushScanCaches;

    const dow = getTargetWeekday(dateStr);
    let planList = Catalog.planLabelScanOrder(Catalog.LABEL_CATALOG, dow, spHeatmapData, spActiveCategory);
    if (spScanMode === 'hot') {
      const onlyHot = planList.filter(p => p.heat.tier === 'hot');
      if (onlyHot.length) planList = onlyHot;
    }

    const total = planList.length;
    let processed = 0;
    let cacheHits = 0;
    let failCount = 0;
    let fatalError = null;
    const resultsMap = new Map();

    updateSpStats({ done: 0, total });

    let cursor = 0;
    const concurrency = 2;

    async function worker() {
      while (spIsSearching && !fatalError) {
        const myIdx = cursor++;
        if (myIdx >= planList.length) break;
        const planItem = planList[myIdx];

        try {
          const outcome = await scanSingleLabelEntry(planItem, {
            dayLabelCache,
            validDates,
            yearQ,
            range,
            mode: spScanMode,
            market,
            token: spAccessToken,
            albumMetaCache,
            resultsMap
          });

          if (outcome.cacheHit) cacheHits++;
          failCount = 0;

          const newlyAdded = [];
          for (const it of outcome.items) {
            if (!spRenderedIds.has(it.id)) {
              spRenderedIds.add(it.id);
              const richItem = slimSpotifyItem({ ...it, category: planItem.entry.category, matchedLabel: planItem.entry.name }) || { ...it, category: planItem.entry.category, matchedLabel: planItem.entry.name };
              spResults.push(richItem);
              newlyAdded.push(richItem);
              if (itemMatchesActiveFilters(richItem)) {
                upsertSpotifyCardDom(richItem);
              }
            }
          }
          if (newlyAdded.length) {
            queueNeteaseMatch(newlyAdded);
          }
        } catch (e) {
          if (e && e.message === 'Stopped by user') break;
          console.error('[SpotifyWorker]', planItem.entry.name, e);
          failCount++;
          if (e && (e.status === 401 || e.status === 403 || e.status === 400)) {
            fatalError = e;
            spIsSearching = false;
            logStatus(`❌ 扫描中止：${formatSpDiagnosticError(e, activeClientId, activeMode)}`);
            break;
          }
          if (failCount >= 6) {
            fatalError = e;
            spIsSearching = false;
            logStatus(`❌ 连续请求失败，自动停止扫描：${e?.message || e}`);
            break;
          }
        }

        processed++;
        const pct = Math.round((processed / Math.max(1, total)) * 100);
        const fill = getEl('spBatchFill');
        if (fill) fill.style.width = `${pct}%`;
        renderGenrePills();
        updateSpStats({ done: processed, total });
        logStatus(
          `并发(${concurrency})扫描 [${processed}/${total}] ${planItem.entry.name} (${planItem.heat.tier === 'hot' ? '今日高热' : (planItem.heat.tier === 'warm' ? '常规' : '低频')}) · 发现 ${spResults.length} 张 · 网易云匹配 ${spResults.filter(x => x.ncmMatch?.matched).length} 张`
        );

        if (processed % 6 === 0) {
          flushScanCaches();
        }
        try {
          await sleepWithStopCheck(120, false);
        } catch (stopErr) {
          if (stopErr && stopErr.message === 'Stopped by user') break;
        }
      }
    }

    const stoppedBeforeFinish = { value: false };
    try {
      await Promise.all(Array.from({ length: concurrency }, worker));
      if (!spIsSearching && !fatalError && processed < total) {
        stoppedBeforeFinish.value = true;
      }
    } finally {
      await flushScanCaches();
      flushObservedHeatmap();
      spActiveCacheFlush = null;
      spIsSearching = false;
      for (const c of spActiveAbortControllers) {
        try { c.abort(); } catch {}
      }
      spActiveAbortControllers.clear();

      if (getEl('btnSpBatchStart')) getEl('btnSpBatchStart').disabled = false;
      if (getEl('btnSpBatchStop')) getEl('btnSpBatchStop').disabled = true;
      if (getEl('btnSpBatchExport')) getEl('btnSpBatchExport').disabled = spResults.length === 0;
      if (getEl('btnSpExportSnapshot')) getEl('btnSpExportSnapshot').disabled = spResults.length === 0;
      updateSpStats();
      renderFilteredSpotifyResults();
    }

    if (!fatalError) {
      const elapsedStr = formatElapsed(Date.now() - spScanStartedAt);
      if (stoppedBeforeFinish.value) {
        logStatus(`⏹️ 已停止扫描并保存缓存（耗时 ${elapsedStr}）：已处理 ${processed}/${total} 厂牌，已保留 ${spResults.length} 张发行（刷新页面可自动恢复）。`);
      } else {
        const tailHint = hasScanBackend()
          ? `正在后台补全网易云匹配 (${spResults.filter(x => x.ncmMatch?.matched).length}/${spResults.length})`
          : '浏览器直扫模式完成（可点击卡片下方在网易云检索）';
        logStatus(`✅ 扫描完成（耗时 ${elapsedStr}）：扫描 ${processed}/${total} 厂牌（缓存 ${cacheHits}），发现 ${spResults.length} 张发行，${tailHint}。`);
        if (spAutoPublishPending && spResults.length > 0 && !spPendingNcmQueue.length && hasScanBackend()) {
          spAutoPublishPending = false;
          window.publishSpotifySnapshot();
        }
      }
    } else {
      spAutoPublishPending = false;
    }
  };

  window.stopSpBatchSearch = function () {
    spIsSearching = false;
    spAutoPublishPending = false;
    window.__stopSpotifyAppScan = true;
    for (const c of spActiveAbortControllers) {
      try { c.abort(); } catch {}
    }
    spActiveAbortControllers.clear();
    if (typeof spActiveCacheFlush === 'function') {
      try { spActiveCacheFlush(); } catch {}
    }
    logStatus(`正在停止扫描并已保存当前 ${spResults.length} 张缓存...`);
  };

  window.showSpMockCard = async function () {
    const todayStr = getBeijingTodayStr();
    const mockItem = {
      id: 'mock_sizeup_vol3',
      name: 'Size Up Vol.3',
      artists: [{ name: 'DnB Allstars' }],
      release_date: todayStr,
      publishTime: Date.now(),
      album_type: 'album',
      images: [],
      external_urls: { spotify: 'https://open.spotify.com/search/Size%20Up%20Vol.3%20DnB%20Allstars' },
      label: 'DnB Allstars Records',
      matchedLabel: 'DnB Allstars Records',
      category: 'dnb'
    };
    const existingIdx = spResults.findIndex(x => x.id === mockItem.id);
    if (existingIdx >= 0) spResults[existingIdx] = mockItem;
    else spResults.unshift(mockItem);
    if (getEl('btnSpBatchExport')) getEl('btnSpBatchExport').disabled = false;
    if (getEl('btnSpExportSnapshot')) getEl('btnSpExportSnapshot').disabled = false;
    renderFilteredSpotifyResults();
    updateSpStats();
    queueNeteaseMatch([mockItem], { forceRefresh: true });
    logStatus('已生成验证卡片（Size Up Vol.3 · DnB Allstars Records）并自动尝试匹配网易云试听曲目。');
  };

  window.publishSpotifySnapshot = async function () {
    if (isPublicReadOnly()) return;
    if (!spResults.length) {
      logStatus('当前没有可导出的 Spotify 结果，请先执行一次扫描。', 'warn');
      return;
    }
    const btn = getEl('btnSpExportSnapshot');
    const prevText = btn ? btn.textContent : '';
    if (btn) {
      btn.disabled = true;
      btn.textContent = '导出中…';
    }
    try {
      const targetDate = getEl('spBatchDate')?.value || getBeijingTodayStr();
      const res = await fetch(getScanBackendUrl('/api/spotify-snapshot/publish'), {
        method: 'POST',
        credentials: 'include',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          date: targetDate,
          items: spResults,
          heatmapLabels: spHeatmapData?.labels || {}
        })
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        throw new Error(data?.message || `HTTP ${res.status}`);
      }
      if (data.pushed) {
        logStatus(`✅ 已导出并自动推送到云端 GitHub Pages（${data.latestDate || targetDate} · ${data.writtenItems || spResults.length} 张专辑 / ${data.matchedNcmCount || 0} 条网易云关联${data.commitSha ? ` · commit ${String(data.commitSha).slice(0, 7)}` : ''}），约 1 分钟内线上生效。`);
      } else if (data.pushError) {
        logStatus(`⚠️ 已写入云端仓库（${data.latestDate || targetDate} · ${data.writtenItems || spResults.length} 张专辑），但自动推送失败：${data.pushError}。请手动推送 D:\\netease-artist-feed-ghpages 到 gh-pages。`, 'warn');
      } else {
        logStatus(`✅ 已导出到云端快照（${data.latestDate || targetDate} · ${data.writtenItems || spResults.length} 张专辑 / ${data.matchedNcmCount || 0} 条网易云关联）。`);
      }
    } catch (e) {
      logStatus(`❌ 导出到云端快照失败：${e?.message || e}`, 'err');
    } finally {
      if (btn) {
        btn.textContent = prevText || '导出到云端快照';
        btn.disabled = spResults.length === 0;
      }
    }
  };

  window.exportSpBatchResults = function () {
    if (!spResults.length) return alert('没有数据可导出');
    let csv = '\uFEFFLabel,Category,Artist,Album,Type,Date,SpotifyLink,NeteaseLink,MatchedTracks\n';
    for (const item of spResults) {
      const artists = (item.artists || []).map(a => a.name).join(' / ');
      const ncmLink = item.ncmMatch?.ncmAlbumLink || '';
      const trackCnt = Number(item.ncmMatch?.trackCount || 0);
      csv += `"${(item.matchedLabel || '').replace(/"/g, '""')}","${item.category || ''}","${artists.replace(/"/g, '""')}","${(item.name || '').replace(/"/g, '""')}","${item.album_type || ''}","${item.release_date || ''}","${item.external_urls?.spotify || ''}","${ncmLink}","${trackCnt}"\n`;
    }
    const blob = new Blob([csv], { type: 'text/csv;charset=utf-8;' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `spotify_labels_${getBeijingTodayStr()}.csv`;
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  };

  window.copySpotifyCloudSecrets = async function () {
    if (isPublicReadOnly()) return;
    const s = getSettingsObj();
    const cid = String(getEl('spClientId')?.value || STORE.getItem('spotify_token_client_id') || s.spClientId || '').trim();
    const rtok = String(STORE.getItem('spotify_refresh_token') || '').trim();
    const lines = [
      `SPOTIFY_CLIENT_ID=${cid || '(请先在本页填写或完成一次 Spotify 登录)'}`,
      `SPOTIFY_REFRESH_TOKEN=${rtok || '(请先用 PKCE 模式登录 Spotify 一次以自动生成 Refresh Token)'}`
    ];
    const text = lines.join('\n');
    try {
      await navigator.clipboard.writeText(text);
      logStatus(rtok ? '✅ 已复制 SPOTIFY_CLIENT_ID 与 SPOTIFY_REFRESH_TOKEN，可粘贴到 GitHub 仓库 Settings -> Secrets and variables -> Actions。' : '⚠️ 已复制 Client ID 模板（尚未检测到 Refresh Token，请先登录 Spotify 一次）。');
    } catch {
      logStatus(`GitHub Actions Secrets 参考：\n${text}`);
    }
  };

  window.reloadCloudSpotifySnapshot = async function () {
    await loadCloudSpotifySnapshot();
  };

  async function loadCloudSpotifySnapshot(preferredDay) {
    try {
      const idxRes = await fetch(`data/mobile/spotify/index.json?_t=${Date.now()}`, { cache: 'no-store' });
      if (!idxRes.ok) {
        spHeatmapVisible = true;
        renderHeatmapDrawer();
        renderFilteredSpotifyResults();
        return;
      }
      const idx = await idxRes.json();
      const dates = Array.isArray(idx?.dates) ? idx.dates.map(d => String(d?.date || '')).filter(Boolean).sort((a, b) => b.localeCompare(a)) : [];
      if (!dates.length) {
        spHeatmapVisible = true;
        renderHeatmapDrawer();
        renderFilteredSpotifyResults();
        updateSpStats();
        const updatedText = idx?.updated_at ? ` · 最近检查：${new Date(idx.updated_at).toLocaleString('zh-CN', { timeZone: 'Asia/Shanghai' })}` : '';
        logStatus(`云端 Spotify 厂牌快照暂未产出数据${updatedText}。请配置 GitHub Secrets（SPOTIFY_CLIENT_ID + SPOTIFY_REFRESH_TOKEN/SECRET）运行每日任务，或在本机扫描后点击“导出到云端快照”发布；下方已展开 ${Catalog.LABEL_CATALOG.length} 厂牌星期热力规律。`);
        return;
      }

      const requestedDay = String(preferredDay || getEl('snapshotDate')?.value || '').trim();
      spStaticActiveDay = (requestedDay && dates.includes(requestedDay)) ? requestedDay : dates[0];
      const fallbackNotice = (requestedDay && !dates.includes(requestedDay))
        ? `（${requestedDay} 暂无云端快照，已自动显示最近一日 ${dates[0]}）`
        : '';
      const range = Math.max(1, Math.min(7, parseInt(getEl('snapshotRange')?.value || '1', 10) || 1));
      const startIdx = Math.max(0, dates.indexOf(spStaticActiveDay));
      const wanted = dates.slice(startIdx, startIdx + range);

      const loaded = [];
      const seen = new Set();
      for (const d of wanted) {
        const res = await fetch(`data/mobile/spotify/${d}.json?_t=${Date.now()}`, { cache: 'no-store' }).catch(() => null);
        if (!res || !res.ok) continue;
        const payload = await res.json().catch(() => null);
        const items = Array.isArray(payload) ? payload : (Array.isArray(payload?.items) ? payload.items : []);
        for (const it of items) {
          const sid = String(it?.id || `${it?.name}:${it?.release_date}`);
          if (seen.has(sid)) continue;
          seen.add(sid);
          const catEntry = Catalog.findCatalogEntry(it?.matchedLabel || it?.label || '');
          const knownCat = (catEntry && Catalog.SP_DEFAULT_LABELS.includes(catEntry.name)) ? catEntry.category : '';
          loaded.push({
            ...it,
            category: knownCat || it?.category || 'indie-electronic'
          });
        }
      }

      spResults = loaded;
      spRenderedIds = new Set(loaded.map(x => x.id).filter(Boolean));
      if (getEl('btnSpBatchExport')) getEl('btnSpBatchExport').disabled = loaded.length === 0;
      if (loaded.length > 0 && spHeatmapVisible) {
        spHeatmapVisible = false;
        renderHeatmapDrawer();
      }
      renderFilteredSpotifyResults();
      updateSpStats();
      const stamp = idx?.updated_at ? new Date(idx.updated_at).toLocaleString('zh-CN', { timeZone: 'Asia/Shanghai' }) : '';
      logStatus(`云端 Spotify 快照 (${wanted.join(', ')}) · 共 ${loaded.length} 张 · 已关联网易云 ${loaded.filter(x => x.ncmMatch?.matched).length} 张${fallbackNotice}${stamp ? ` · 更新于 ${stamp}` : ''}`);
    } catch (e) {
      logStatus(`云端 Spotify 快照读取失败：${e?.message || e}`);
    }
  }

  function extractCachedItemsFromBucket(dayCache) {
    const restored = [];
    const seen = new Set();
    if (!dayCache || typeof dayCache !== 'object') return { restored, seen };
    for (const [label, entry] of Object.entries(dayCache)) {
      if (!entry || !Array.isArray(entry.items)) continue;
      const catEntry = Catalog.findCatalogEntry(label);
      for (const it of entry.items) {
        if (!it || !it.id || seen.has(it.id)) continue;
        seen.add(it.id);
        const normalized = slimSpotifyItem({
          ...it,
          matchedLabel: it.matchedLabel || label,
          category: catEntry?.category || it.category || 'indie-electronic'
        }) || {
          ...it,
          matchedLabel: it.matchedLabel || label,
          category: catEntry?.category || it.category || 'indie-electronic'
        };
        restored.push(normalized);
      }
    }
    return { restored, seen };
  }

  function restoreCachedLocalDayResults() {
    if (isPublicReadOnly()) return;
    const dateStr = getEl('spBatchDate')?.value || getBeijingTodayStr();
    const range = Math.max(1, Math.min(30, parseInt(getEl('spBatchDays')?.value || '1', 10) || 1));
    const market = getSelectedSpMarket();
    const exactKey = `${dateStr}_r${range}_${market}`;
    const legacyKey = `${dateStr}_r${range}`;
    const scanCacheAll = loadLocalScanCacheAll();

    let chosenKey = '';
    let restored = [];
    let seen = new Set();

    const tryBucket = (key) => {
      const bucket = scanCacheAll[key];
      if (!bucket || typeof bucket !== 'object') return false;
      const res = extractCachedItemsFromBucket(bucket);
      if (res.restored.length > 0) {
        chosenKey = key;
        restored = res.restored;
        seen = res.seen;
        return true;
      }
      return false;
    };

    if (!tryBucket(exactKey) && !tryBucket(legacyKey)) {
      const escDate = dateStr.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
      const escMarket = market.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
      const fallbackRe = new RegExp(`^${escDate}_r\\d+_${escMarket}$`, 'i');
      const candidates = Object.keys(scanCacheAll)
        .filter(k => fallbackRe.test(k))
        .map(k => {
          const res = extractCachedItemsFromBucket(scanCacheAll[k]);
          const { maxTs } = getScanBucketFreshness(k, scanCacheAll[k]);
          return { key: k, restored: res.restored, seen: res.seen, count: res.restored.length, maxTs };
        })
        .filter(x => x.count > 0)
        .sort((a, b) => (b.count - a.count) || (b.maxTs - a.maxTs));
      if (candidates.length) {
        chosenKey = candidates[0].key;
        restored = candidates[0].restored;
        seen = candidates[0].seen;
      }
    }

    if (restored.length) {
      spActiveScanDayKey = chosenKey || exactKey;
      spResults = restored;
      spRenderedIds = seen;
      spNcmMatchedCount = restored.filter(x => x.ncmMatch?.matched).length;
      if (getEl('btnSpBatchExport')) getEl('btnSpBatchExport').disabled = false;
      if (getEl('btnSpExportSnapshot')) getEl('btnSpExportSnapshot').disabled = false;
      renderFilteredSpotifyResults();
      updateSpStats();
      const needNcm = restored.filter(x => !x.ncmMatch);
      if (needNcm.length) {
        queueNeteaseMatch(needNcm);
      }
      const keyNote = (chosenKey && chosenKey !== exactKey) ? `（匹配缓存 ${chosenKey}）` : '';
      const ncmNote = needNcm.length
        ? `，已关联 ${spNcmMatchedCount} 张，正在补全剩余 ${needNcm.length} 张网易云匹配…`
        : `，已恢复 ${spNcmMatchedCount} 张网易云关联。`;
      logStatus(`已恢复当日缓存 ${restored.length} 张 Spotify 发行${keyNote}${ncmNote}`);
    } else {
      spActiveScanDayKey = exactKey;
      spResults = [];
      spRenderedIds.clear();
      spNcmMatchedCount = 0;
      if (getEl('btnSpBatchExport')) getEl('btnSpBatchExport').disabled = true;
      if (getEl('btnSpExportSnapshot')) getEl('btnSpExportSnapshot').disabled = true;
      renderFilteredSpotifyResults();
      updateSpStats();
    }
  }

  window.getSpotifyRadarItems = function () {
    return spResults.map(it => ({ ...it }));
  };

  window.getSpotifyHeatmapData = function () {
    return spHeatmapData;
  };

  window.jumpToSpotifyLabel = function (labelName) {
    const q = String(labelName || '').trim();
    spActiveCategory = 'all';
    spFilterKeyword = q.toLowerCase();
    const inp = getEl('spKeywordFilter');
    if (inp) inp.value = q;
    const tabSp = getEl('tabSpotify');
    if (tabSp) tabSp.click();
    renderFilteredSpotifyResults();
    updateSpStats();
    const sec = getEl('spotifyAutoFeed');
    if (sec && typeof sec.scrollIntoView === 'function') {
      sec.scrollIntoView({ behavior: 'smooth', block: 'start' });
    }
  };

  function bindPanelEvents() {
    const pills = getEl('spGenrePills');
    if (pills && !pills.__spBound) {
      pills.__spBound = true;
      pills.addEventListener('click', (ev) => {
        const btn = ev.target?.closest?.('[data-sp-cat]');
        if (!btn) return;
        spActiveCategory = btn.getAttribute('data-sp-cat') || 'all';
        renderFilteredSpotifyResults();
        updateSpStats();
        if (spHeatmapVisible) renderHeatmapDrawer();
      });
    }

    const searchInp = getEl('spKeywordFilter');
    if (searchInp && !searchInp.__spBound) {
      searchInp.__spBound = true;
      searchInp.addEventListener('input', () => {
        spFilterKeyword = String(searchInp.value || '').trim().toLowerCase();
        renderFilteredSpotifyResults();
      });
    }

    const modeSel = getEl('spScanMode');
    if (modeSel && !modeSel.__spBound) {
      modeSel.__spBound = true;
      modeSel.addEventListener('change', () => {
        spScanMode = modeSel.value || 'smart';
      });
    }

    const hmSearch = getEl('spHeatmapSearch');
    if (hmSearch && !hmSearch.__spBound) {
      hmSearch.__spBound = true;
      hmSearch.addEventListener('input', () => {
        if (spHeatmapVisible) renderHeatmapDrawer();
      });
    }

    const hmGrid = getEl('spHeatmapGrid');
    if (hmGrid && !hmGrid.__spHmBound) {
      hmGrid.__spHmBound = true;
      hmGrid.addEventListener('click', (ev) => {
        const tierBtn = ev.target?.closest?.('[data-heat-tier]');
        if (tierBtn) {
          spHeatmapTierFilter = tierBtn.getAttribute('data-heat-tier') || 'all';
          renderHeatmapDrawer();
          return;
        }
        const scaleBtn = ev.target?.closest?.('[data-heat-scale]');
        if (scaleBtn) {
          spHeatmapScale = scaleBtn.getAttribute('data-heat-scale') || 'prob';
          renderHeatmapDrawer();
          return;
        }
        const filterBtn = ev.target?.closest?.('[data-heat-filter-label]');
        if (filterBtn) {
          const lbl = filterBtn.getAttribute('data-heat-filter-label') || '';
          window.jumpToSpotifyLabel(lbl);
          return;
        }
        const jumpBtn = ev.target?.closest?.('[data-sp-to-summary]');
        if (jumpBtn) {
          const lbl = jumpBtn.getAttribute('data-sp-to-summary') || '';
          if (typeof window.jumpToLabelSummary === 'function') {
            window.jumpToLabelSummary(lbl);
          }
        }
      });
    }

    const feed = getEl('spotifyAutoFeed');
    if (feed && !feed.__spRematchBound) {
      feed.__spRematchBound = true;
      feed.addEventListener('click', (ev) => {
        const jumpBtn = ev.target?.closest?.('[data-sp-to-summary]');
        if (jumpBtn) {
          const lbl = jumpBtn.getAttribute('data-sp-to-summary') || '';
          if (typeof window.jumpToLabelSummary === 'function') {
            window.jumpToLabelSummary(lbl);
          }
          return;
        }
        const btn = ev.target?.closest?.('[data-sp-rematch]');
        if (!btn) return;
        const sid = btn.getAttribute('data-sp-rematch');
        const found = spResults.find(x => String(x.id) === String(sid));
        if (found) queueNeteaseMatch([found], { forceRefresh: true });
      });
    }

    if (!isPublicReadOnly()) {
      ['spBatchDate', 'spBatchDays', 'spScanMarket'].forEach(id => {
        const node = getEl(id);
        if (node && !node.__spCacheRestoreBound) {
          node.__spCacheRestoreBound = true;
          node.addEventListener('change', () => {
            if (id === 'spScanMarket') {
              try { STORE.setItem('sp_scan_market', node.value || 'NZ'); } catch {}
            }
            if (!spIsSearching) {
              restoreCachedLocalDayResults();
              updateSpStats();
              if (spHeatmapVisible) renderHeatmapDrawer();
            }
          });
        }
      });
    }

    if (isPublicReadOnly()) {
      ['snapshotDate', 'snapshotRange', 'snapshotPrev', 'snapshotNext'].forEach(id => {
        const node = getEl(id);
        if (node && !node.__spSnapBound) {
          node.__spSnapBound = true;
          const eventName = (id === 'snapshotDate' || id === 'snapshotRange') ? 'change' : 'click';
          node.addEventListener(eventName, () => {
            setTimeout(() => loadCloudSpotifySnapshot(), 60);
          });
        }
      });
      const tabSp = getEl('tabSpotify');
      if (tabSp && !tabSp.__spTabReloadBound) {
        tabSp.__spTabReloadBound = true;
        tabSp.addEventListener('click', () => {
          if (!spResults.length) loadCloudSpotifySnapshot();
        });
      }
    }
  }

  window.addEventListener('load', async () => {
    try {
      const s = getSettingsObj();
      const cid = s.spClientId || s.spotifyClientId || '';
      const csec = s.spClientSecret || s.spotifyClientSecret || '';
      if (cid && getEl('spClientId')) getEl('spClientId').value = cid;
      if (csec && getEl('spClientSecret')) getEl('spClientSecret').value = csec;
      if (s.spAuthMode) {
        const rad = document.querySelector('input[name="spAuthMode"][value="' + s.spAuthMode + '"]');
        if (rad) {
          rad.checked = true;
          window.toggleSpAuthMode();
        }
      }
      if (getEl('spBatchDate') && !getEl('spBatchDate').value) {
        getEl('spBatchDate').value = getBeijingTodayStr();
      }
      const mSel = getEl('spScanMarket');
      if (mSel) {
        mSel.value = getSelectedSpMarket();
      }

      bindPanelEvents();
      await loadHeatmapBaseline();
      updateSpStats();
      renderGenrePills();

      if (isPublicReadOnly()) {
        await loadCloudSpotifySnapshot();
        return;
      }

      await checkPKCECallback();

      const spIdInput = getEl('spClientId');
      const refreshTokenBadge = () => {
        const token = STORE.getItem('spotify_user_token') || STORE.getItem('__spotifyToken');
        const expiry = Number(STORE.getItem('spotify_user_token_expiry') || '0');
        const hasRefresh = Boolean(STORE.getItem('spotify_refresh_token'));
        const tokenCid = String(STORE.getItem('spotify_token_client_id') || '').replace(/[^a-zA-Z0-9]/g, '');
        const currentCid = String(spIdInput?.value || cid || '').replace(/[^a-zA-Z0-9]/g, '');
        if (token) {
          const isExpired = expiry > 0 && Date.now() > expiry;
          if (currentCid && tokenCid !== currentCid) {
            const oldTag = tokenCid ? formatSpIdPrefix(tokenCid) : '未绑定ID';
            setSpTokenUi(`⚠️ 已存 Token (${oldTag}) 与当前 Client ID (${formatSpIdPrefix(currentCid)}) 不一致，请重新登录`, '#f59e0b', true);
          } else if (!isExpired) {
            spAccessToken = token;
            setSpTokenUi(`✅ Token 已配置 (${formatSpIdPrefix(tokenCid || currentCid)})`, '#2dd4bf', false);
          } else if (hasRefresh && currentCid && tokenCid === currentCid) {
            setSpTokenUi(`⚠️ Token 已过期 (${formatSpIdPrefix(tokenCid)})（检索时将自动续期）`, '#f59e0b', true);
          } else {
            setSpTokenUi('⚠️ Token 已过期，请重新登录', '#fb7185', true);
          }
        } else {
          setSpTokenUi('未配置', '#85858f', true);
        }
      };
      if (spIdInput && !spIdInput.__spWatchBound) {
        spIdInput.__spWatchBound = true;
        spIdInput.addEventListener('input', refreshTokenBadge);
      }
      refreshTokenBadge();

      await loadBackendScanCache();
      restoreCachedLocalDayResults();
    } catch (e) {
      console.error('[SpotifyModule] Init error:', e);
    }
  });

  window.__NAF_SPOTIFY_INTERNAL__ = {
    slimSpotifyItem,
    slimAlbumMeta,
    pruneScanCacheBuckets,
    pruneAlbumMetaCache,
    saveJsonStore,
    restoreCachedLocalDayResults,
    SP_LABEL_SCAN_CACHE_KEY,
    SP_ALBUM_META_CACHE_KEY,
    SP_FETCH_TIMEOUT_MS
  };
})();
