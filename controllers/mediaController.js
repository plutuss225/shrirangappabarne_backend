const db = require('../db');
const { getMimeType } = require('../utils/bufferUtils');

// Simple LRU Cache to avoid OOM on large videos during multiple Range requests
const mediaCache = new Map();
const MAX_CACHE_SIZE = 30; // keep up to 30 hot media files in RAM

exports.getMedia = (req, res) => {
  const { table, id, field } = req.params;
  const allowedTables = ['news', 'development_work', 'event', 'images', 'blogs'];
  const allowedFields = ['image', 'video', 'main_image', 'slider_images'];

  if (!allowedTables.includes(table) || !allowedFields.includes(field)) {
    return res.status(400).send('Invalid request');
  }

  const cacheKey = `${table}_${field}_${id}`;

  const serveBuffer = (data) => {
    // If the stored value is a URL string (e.g. Cloudinary URL stored as TEXT), redirect to it
    if (typeof data === 'string') {
      if (data.startsWith('http')) {
        return res.redirect(302, data);
      }
    }

    // Check if it's a Buffer containing a URL string (old records stored as BLOB containing URL text)
    if (Buffer.isBuffer(data)) {
      const preview = data.subarray(0, 8).toString('ascii');
      if (preview.startsWith('http')) {
        const url = data.toString('utf8').trim();
        return res.redirect(302, url);
      }
    }

    const buffer = Buffer.isBuffer(data) ? data : Buffer.from(data);
    const type = getMimeType(buffer);
    const etag = `"${cacheKey}_${buffer.length}"`;

    res.setHeader('ETag', etag);
    res.setHeader('Cache-Control', 'public, max-age=31536000, immutable');

    if (req.headers['if-none-match'] === etag) {
      return res.status(304).end();
    }

    res.setHeader('Content-Type', type);
    res.setHeader('Content-Length', buffer.length);

    // For videos, add Accept-Ranges header to support seeking
    if (type.startsWith('video/')) {
      res.setHeader('Accept-Ranges', 'bytes');

      const range = req.headers.range;
      if (range) {
        const parts = range.replace(/bytes=/, '').split('-');
        const start = parseInt(parts[0], 10);
        const end = parts[1] ? parseInt(parts[1], 10) : buffer.length - 1;

        if (start >= buffer.length || end >= buffer.length) {
          res.status(416).setHeader('Content-Range', `bytes */${buffer.length}`);
          return res.end();
        }

        const chunksize = (end - start) + 1;
        res.status(206);
        res.setHeader('Content-Range', `bytes ${start}-${end}/${buffer.length}`);
        res.setHeader('Content-Length', chunksize);
        return res.end(buffer.subarray(start, end + 1));
      }
    }

    res.setHeader('Content-Length', buffer.length);
    res.end(buffer);
  };

  if (mediaCache.has(cacheKey)) {
    // Refresh position in LRU (delete and re-add)
    const data = mediaCache.get(cacheKey);
    mediaCache.delete(cacheKey);
    mediaCache.set(cacheKey, data);
    return serveBuffer(data);
  }

  // Chunked MySQL Range streaming for videos so we never pull a huge BLOB at once
  if (field === 'video' && req.headers.range) {
    const MAX_CHUNK_SIZE = 2 * 1024 * 1024; // 2 MB per range response
    if (!global.videoMetaCache) global.videoMetaCache = new Map();
    const metaCache = global.videoMetaCache;

    const serveRangeChunk = (totalLen, headBuf) => {
      const parts = req.headers.range.replace(/bytes=/, '').split('-');
      const start = parseInt(parts[0], 10);
      const requestedEnd = parts[1] ? parseInt(parts[1], 10) : totalLen - 1;
      const end = Math.min(requestedEnd, start + MAX_CHUNK_SIZE - 1, totalLen - 1);

      if (isNaN(start) || start >= totalLen || end < start) {
        res.status(416).setHeader('Content-Range', `bytes */${totalLen}`);
        return res.end();
      }

      const chunkSize = end - start + 1;
      db.query(
        `SELECT SUBSTRING(${field}, ?, ?) as chunk FROM ${table} WHERE id = ?`,
        [start + 1, chunkSize, id],
        (chunkErr, chunkRows) => {
          if (chunkErr) return res.status(500).send(chunkErr.message);
          if (!chunkRows || chunkRows.length === 0 || !chunkRows[0].chunk) {
            return res.status(404).send('Not found');
          }
          const chunk = Buffer.isBuffer(chunkRows[0].chunk)
            ? chunkRows[0].chunk
            : Buffer.from(chunkRows[0].chunk);

          const type = getMimeType(headBuf);
          res.status(206);
          res.setHeader('Content-Type', type);
          res.setHeader('Accept-Ranges', 'bytes');
          res.setHeader('Content-Range', `bytes ${start}-${end}/${totalLen}`);
          res.setHeader('Content-Length', chunk.length);
          res.setHeader('Cache-Control', 'public, max-age=31536000, immutable');
          return res.end(chunk);
        }
      );
    };

    if (metaCache.has(cacheKey)) {
      const cachedMeta = metaCache.get(cacheKey);
      return serveRangeChunk(cachedMeta.totalLen, cachedMeta.headBuf);
    }

    return db.query(
      `SELECT OCTET_LENGTH(${field}) as total_len, SUBSTRING(${field}, 1, 16) as head FROM ${table} WHERE id = ?`,
      [id],
      (metaErr, metaRows) => {
        if (metaErr) return res.status(500).send(metaErr.message);
        if (!metaRows || metaRows.length === 0 || !metaRows[0].total_len) {
          return res.status(404).send('Not found');
        }

        const totalLen = Number(metaRows[0].total_len);
        const headBuf = Buffer.isBuffer(metaRows[0].head)
          ? metaRows[0].head
          : Buffer.from(metaRows[0].head || '');

        // If stored as a URL string, fetch full URL and redirect
        if (headBuf.subarray(0, 4).toString('ascii') === 'http') {
          return db.query(`SELECT ${field} FROM ${table} WHERE id = ?`, [id], (uErr, uRows) => {
            if (uErr) return res.status(500).send(uErr.message);
            const url = uRows[0][field].toString('utf8').trim();
            return res.redirect(302, url);
          });
        }

        metaCache.set(cacheKey, { totalLen, headBuf });
        return serveRangeChunk(totalLen, headBuf);
      }
    );
  }

  db.query(`SELECT ${field} FROM ${table} WHERE id = ?`, [id], (err, result) => {
    if (err) return res.status(500).send(err.message);
    if (!result || result.length === 0 || !result[0][field]) {
      return res.status(404).send('Not found');
    }

    const data = result[0][field];

    if (Buffer.isBuffer(data) && data.length > 500) {
      if (mediaCache.size >= MAX_CACHE_SIZE) {
        // Evict oldest (first item in Map)
        const firstKey = mediaCache.keys().next().value;
        mediaCache.delete(firstKey);
      }
      mediaCache.set(cacheKey, data);
    }

    serveBuffer(data);
  });
};

exports.getGalleryMedia = (req, res) => {
  const { table, id, index } = req.params;
  const idx = parseInt(index, 10);
  if (!['event', 'development_work'].includes(table) || isNaN(idx) || idx < 0) {
    return res.status(400).send('Invalid request');
  }

  const cacheKey = `${table}_gallery_${id}_${idx}`;
  const { getMimeType, base64ToBuffer } = require('../utils/bufferUtils');

  const serveGalleryBuffer = (buffer) => {
    const type = getMimeType(buffer);
    const etag = `"${cacheKey}_${buffer.length}"`;
    res.setHeader('ETag', etag);
    res.setHeader('Cache-Control', 'public, max-age=31536000, immutable');
    if (req.headers['if-none-match'] === etag) {
      return res.status(304).end();
    }
    res.setHeader('Content-Type', type);
    res.setHeader('Content-Length', buffer.length);
    return res.end(buffer);
  };

  if (mediaCache.has(cacheKey)) {
    const cached = mediaCache.get(cacheKey);
    mediaCache.delete(cacheKey);
    mediaCache.set(cacheKey, cached);
    return serveGalleryBuffer(cached);
  }

  db.query(`SELECT JSON_UNQUOTE(JSON_EXTRACT(images, ?)) as item FROM ${table} WHERE id = ?`, [`$[${idx}]`, id], (err, result) => {
    if (err) return res.status(500).send(err.message);
    if (!result || result.length === 0 || !result[0].item) {
      return res.status(404).send('Not found');
    }

    const item = result[0].item;
    if (typeof item === 'string' && item.startsWith('http')) {
      return res.redirect(302, item);
    }

    const buffer = Buffer.isBuffer(item) ? item : base64ToBuffer(item);
    if (!buffer || buffer.length === 0) {
      return res.status(404).send('Not found');
    }

    if (mediaCache.size >= MAX_CACHE_SIZE) {
      const firstKey = mediaCache.keys().next().value;
      mediaCache.delete(firstKey);
    }
    mediaCache.set(cacheKey, buffer);

    return serveGalleryBuffer(buffer);
  });
};
