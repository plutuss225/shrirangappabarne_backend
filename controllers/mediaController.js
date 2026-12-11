const db = require('../db');

// Byte-aware LRU Cache to avoid OOM while caching images & videos effectively
const mediaCache = new Map();
const MAX_CACHE_ITEMS = 100;
const MAX_CACHE_BYTES = 100 * 1024 * 1024; // 100 MB
let currentCacheBytes = 0;

// Coalesce concurrent DB queries for the same media item (e.g. parallel video Range requests)
const inFlightQueries = new Map();

exports.getMedia = (req, res) => {
  const { table, id, field } = req.params;
  // console.log(`Media Request: table=${table}, id=${id}, field=${field}`);
  const allowedTables = ['news', 'development_work', 'event', 'images', 'blogs'];
  const allowedFields = ['image', 'video', 'main_image', 'slider_images'];
  
  if (!allowedTables.includes(table) || !allowedFields.includes(field)) {
    return res.status(400).send('Invalid request');
  }

  const cacheKey = `${table}_${field}_${id}`;

  const serveBuffer = (data, targetRes = res) => {
    // If the stored value is a URL string (e.g. Cloudinary URL stored as TEXT), redirect to it
    if (typeof data === 'string') {
      if (data.startsWith('http')) {
        return targetRes.redirect(302, data);
      }
    }

    // Check if it's a Buffer containing a URL string (old records stored as BLOB containing URL text)
    if (Buffer.isBuffer(data)) {
      const preview = data.subarray(0, 8).toString('ascii');
      if (preview.startsWith('http')) {
        const url = data.toString('utf8').trim();
        return targetRes.redirect(302, url);
      }
    }

    const buffer = Buffer.isBuffer(data) ? data : Buffer.from(data);
    const { getMimeType } = require('../utils/bufferUtils');
    const type = getMimeType(buffer);
    
    targetRes.setHeader('Content-Type', type);
    targetRes.setHeader('Content-Length', buffer.length);
    targetRes.setHeader('Cache-Control', 'public, max-age=31536000, immutable');
    
    // For videos, add Accept-Ranges header to support seeking
    if (type.startsWith('video/')) {
      targetRes.setHeader('Accept-Ranges', 'bytes');
      
      const range = req.headers.range;
      if (range) {
        const parts = range.replace(/bytes=/, '').split('-');
        const start = parseInt(parts[0], 10);
        const end = parts[1] ? parseInt(parts[1], 10) : buffer.length - 1;
        
        if (start >= buffer.length || end >= buffer.length) {
          targetRes.status(416).setHeader('Content-Range', `bytes */${buffer.length}`);
          return targetRes.end();
        }
        
        const chunksize = (end - start) + 1;
        targetRes.status(206);
        targetRes.setHeader('Content-Range', `bytes ${start}-${end}/${buffer.length}`);
        targetRes.setHeader('Content-Length', chunksize);
        return targetRes.end(buffer.subarray(start, end + 1));
      }
    }
    
    targetRes.setHeader('Content-Length', buffer.length);
    targetRes.end(buffer);
  };

  if (mediaCache.has(cacheKey)) {
    // Refresh position in LRU (delete and re-add)
    const data = mediaCache.get(cacheKey);
    mediaCache.delete(cacheKey);
    mediaCache.set(cacheKey, data);
    return serveBuffer(data);
  }

  if (inFlightQueries.has(cacheKey)) {
    return inFlightQueries.get(cacheKey).push(res);
  }

  inFlightQueries.set(cacheKey, [res]);

  db.query(`SELECT ${field} FROM ${table} WHERE id = ?`, [id], (err, result) => {
    const waiters = inFlightQueries.get(cacheKey) || [res];
    inFlightQueries.delete(cacheKey);

    if (err) {
      return waiters.forEach((w) => w.status(500).send(err.message));
    }
    if (!result || result.length === 0 || !result[0][field]) {
      return waiters.forEach((w) => w.status(404).send('Not found'));
    }

    const data = result[0][field];

    if (Buffer.isBuffer(data) && data.length > 500 && data.length <= MAX_CACHE_BYTES) {
      while (
        (mediaCache.size >= MAX_CACHE_ITEMS || currentCacheBytes + data.length > MAX_CACHE_BYTES) &&
        mediaCache.size > 0
      ) {
        const firstKey = mediaCache.keys().next().value;
        const evicted = mediaCache.get(firstKey);
        if (Buffer.isBuffer(evicted)) currentCacheBytes -= evicted.length;
        mediaCache.delete(firstKey);
      }
      mediaCache.set(cacheKey, data);
      currentCacheBytes += data.length;
    }

    waiters.forEach((w) => serveBuffer(data, w));
  });
};

