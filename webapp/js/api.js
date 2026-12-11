const API = {
  _infoCache: new Map(),
  _listCache: new Map(),
  _MAX_INFO_CACHE: 64,
  _MAX_LIST_CACHE: 32,

  _lruGet(cache, key) {
    if (!cache.has(key)) return undefined;
    const value = cache.get(key);
    cache.delete(key);
    cache.set(key, value);
    return value;
  },

  _lruSet(cache, key, value, maxSize) {
    if (cache.has(key)) cache.delete(key);
    cache.set(key, value);
    if (cache.size > maxSize) {
      cache.delete(cache.keys().next().value);
    }
  },

  checkAuth(response) {
    if (response.status === 401) {
      if (window.location.pathname === '/') {
        window.location.reload();
      } else {
        window.location.replace('/');
      }
      throw new Error('登录状态已过期');
    }
    return response;
  },

  async logout() {
    const resp = await fetch('/auth/logout', {
      method: 'POST',
      credentials: 'same-origin',
    });
    if (!resp.ok) throw new Error(`HTTP ${resp.status}`);
  },

  async listMemes({ search = '', kind = '', page = 1, pageSize = 24, signal } = {}) {
    const params = new URLSearchParams();
    if (search) params.set('search', search);
    if (kind) params.set('kind', kind);
    params.set('page', page);
    params.set('page_size', pageSize);
    const cacheKey = params.toString();
    const cached = this._lruGet(this._listCache, cacheKey);
    if (cached) return cached;

    const resp = this.checkAuth(await fetch(`/memes/list?${cacheKey}`, { signal }));
    if (!resp.ok) throw new Error(`HTTP ${resp.status}`);
    const data = await resp.json();
    this._lruSet(this._listCache, cacheKey, data, this._MAX_LIST_CACHE);
    return data;
  },

  async getMemeInfo(key, signal) {
    const cached = this._lruGet(this._infoCache, key);
    if (cached) return cached;
    const resp = this.checkAuth(await fetch(`/memes/${encodeURIComponent(key)}/info`, { signal }));
    if (!resp.ok) throw new Error(`HTTP ${resp.status}`);
    const data = await resp.json();
    this._lruSet(this._infoCache, key, data, this._MAX_INFO_CACHE);
    return data;
  },

  getPreviewUrl(key) {
    return `/memes/${encodeURIComponent(key)}/preview`;
  },

  async getPreview(key, signal) {
    const resp = this.checkAuth(await fetch(this.getPreviewUrl(key), { signal }));
    if (!resp.ok) throw new Error(`HTTP ${resp.status}`);
    return resp.blob();
  },

  async generate(key, formData, signal) {
    const resp = this.checkAuth(await fetch(`/memes/${encodeURIComponent(key)}/`, {
      method: 'POST',
      body: formData,
      signal,
    }));
    if (!resp.ok) {
      const err = await resp.json().catch(() => ({ detail: `HTTP ${resp.status}` }));
      throw new Error(err.detail || `HTTP ${resp.status}`);
    }
    return resp.blob();
  },
};
