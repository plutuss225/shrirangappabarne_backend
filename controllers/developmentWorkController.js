const db = require("../db");
const { translateText, getTargetLanguage } = require("../utils/translator");
const { base64ToBuffer, bufferToBase64 } = require("../utils/bufferUtils");
const { uploadMedia } = require("../utils/cloudinary");

function formatItem(item) {
  if (item && item.id) {
    if (item.images) {
      if (typeof item.images === 'string') {
        try {
          item.images = JSON.parse(item.images);
        } catch(e) {
          item.images = [];
        }
      }
    } else {
      item.images = [];
    }

    if (item.has_image) {
      const url = item.image_url ? item.image_url.toString() : "";
      if (url && (url.startsWith('http') || url.startsWith('blob:') || url.startsWith('data:'))) {
        item.image = url;
      } else {
        item.image = `/api/media/development_work/${item.id}/image`;
      }
    } else if (item.hasOwnProperty('has_image')) {
      item.image = null;
    }
    
    if (item.has_video) {
      const url = item.video_url ? item.video_url.toString() : "";
      if (url && (url.startsWith('http') || url.startsWith('blob:') || url.startsWith('data:'))) {
        item.video = url;
        if (!item.image || item.image.startsWith('/api/')) item.image = url;
      } else {
        item.video = `/api/media/development_work/${item.id}/video`;
        item.image = item.video;
      }
    } else if (item.hasOwnProperty('has_video')) {
      item.video = null;
    }

    // Fallback: If image is still not set or null, but images array has items, use first image
    if (!item.image && Array.isArray(item.images) && item.images.length > 0) {
      item.image = item.images[0];
    }

    delete item.has_image;
    delete item.has_video;
    delete item.image_url;
    delete item.video_url;
  }
  return item;
}


async function translateDevelopmentWorkItem(item, targetLang) {
  if (!targetLang) return item;
  try {
    const [title, category, description, place] = await Promise.all([
      translateText(item.title, targetLang),
      translateText(item.category, targetLang),
      translateText(item.description, targetLang),
      translateText(item.place, targetLang)
    ]);
    return {
      ...item,
      original_title: item.title,
      original_category: item.category,
      original_description: item.description,
      original_place: item.place,
      title,
      category,
      description,
      place
    };
  } catch (err) {
    console.error("Error in translateDevelopmentWorkItem:", err.message);
    return item;
  }
}

// GET ALL NEWS
exports.getAllDevelopmentWork = (req, res) => {
  const { page, limit, search, category, place, startDate, endDate, year, month } = req.query;

  let sql = "SELECT id, title, slug, category, description, place, news_date, created_at, LENGTH(image) > 0 as has_image, LENGTH(video) > 0 as has_video, CASE WHEN LENGTH(image) < 300 THEN CONVERT(image, CHAR) ELSE NULL END as image_url, CASE WHEN LENGTH(video) < 300 THEN CONVERT(video, CHAR) ELSE NULL END as video_url FROM development_work WHERE 1=1";
  const params = [];

  if (category) {
    sql += " AND category = ?";
    params.push(category);
  }

  if (place) {
    sql += " AND place = ?";
    params.push(place);
  }

  if (search) {
    sql += " AND (title LIKE ? OR description LIKE ?)";
    params.push(`%${search}%`, `%${search}%`);
  }

  if (startDate) {
    sql += " AND DATE(news_date) >= ?";
    params.push(startDate);
  }

  if (endDate) {
    sql += " AND DATE(news_date) <= ?";
    params.push(endDate);
  }

  if (year && year !== "सर्व" && year !== "all") {
    const y = parseInt(year, 10);
    if (!isNaN(y)) {
      sql += " AND YEAR(COALESCE(NULLIF(news_date, ''), created_at)) = ?";
      params.push(y);
    }
  }

  if (month && month !== "सर्व" && month !== "all") {
    const m = parseInt(month, 10);
    if (!isNaN(m) && m >= 1 && m <= 12) {
      sql += " AND MONTH(COALESCE(NULLIF(news_date, ''), created_at)) = ?";
      params.push(m);
    }
  }

  sql += " ORDER BY COALESCE(NULLIF(news_date, ''), created_at) DESC, id DESC";

  if (page && limit) {
    let countSql = "SELECT COUNT(*) as total FROM development_work WHERE 1=1";
    const countParams = [];

    if (category) {
      countSql += " AND category = ?";
      countParams.push(category);
    }

    if (place) {
      countSql += " AND place = ?";
      countParams.push(place);
    }

    if (search) {
      countSql += " AND (title LIKE ? OR description LIKE ?)";
      countParams.push(`%${search}%`, `%${search}%`);
    }

    if (startDate) {
      countSql += " AND DATE(news_date) >= ?";
      countParams.push(startDate);
    }

    if (endDate) {
      countSql += " AND DATE(news_date) <= ?";
      countParams.push(endDate);
    }

    if (year && year !== "सर्व" && year !== "all") {
      const y = parseInt(year, 10);
      if (!isNaN(y)) {
        countSql += " AND YEAR(COALESCE(NULLIF(news_date, ''), created_at)) = ?";
        countParams.push(y);
      }
    }

    if (month && month !== "सर्व" && month !== "all") {
      const m = parseInt(month, 10);
      if (!isNaN(m) && m >= 1 && m <= 12) {
        countSql += " AND MONTH(COALESCE(NULLIF(news_date, ''), created_at)) = ?";
        countParams.push(m);
      }
    }

    db.query(countSql, countParams, (countErr, countResult) => {
      if (countErr) return res.status(500).json({ error: countErr.message });
      const total = countResult[0].total;

      const offset = (parseInt(page) - 1) * parseInt(limit);
      sql += " LIMIT ? OFFSET ?";
      params.push(parseInt(limit), offset);

      db.query(sql, params, async (err, result) => {
        if (err) return res.status(500).json({ error: err.message });

        if (Array.isArray(result)) result.forEach(formatItem);
    let finalResult = result;
        const targetLang = getTargetLanguage(req);
        if (targetLang) {
          try {
            finalResult = [];
            for (let i = 0; i < result.length; i += 10) {
              finalResult.push(...await Promise.all(
                result.slice(i, i + 10).map((item) => translateDevelopmentWorkItem(item, targetLang))
              ));
            }
          } catch (transErr) {
            console.error("Error in parallel translation:", transErr.message);
            finalResult = result;
          }
        }

        return res.json({
          data: finalResult,
          total,
          page: parseInt(page),
          limit: parseInt(limit),
          totalPages: Math.ceil(total / parseInt(limit))
        });
      });
    });
  } else {
    // Backward compatible mode if no page/limit
    sql += " LIMIT 20";
    db.query(sql, params, async (err, result) => {
      if (err) return res.status(500).json({ error: err.message });

      if (Array.isArray(result)) result.forEach(formatItem);
    const targetLang = getTargetLanguage(req);
      if (targetLang) {
        try {
          const translatedResult = [];
          for (let i = 0; i < result.length; i += 10) {
            translatedResult.push(...await Promise.all(
              result.slice(i, i + 10).map((item) => translateDevelopmentWorkItem(item, targetLang))
            ));
          }
          return res.json(translatedResult);
        } catch (transErr) {
          console.error("Error in parallel translation:", transErr.message);
        }
      }

      res.json(result);
    });
  }
};

// GET BY ID OR SLUG
exports.getDevelopmentWorkById = (req, res) => {
  const idOrSlug = req.params.id;
  const isNumeric = /^\d+$/.test(idOrSlug);
  const whereClause = isNumeric ? "WHERE id=?" : "WHERE slug=?";
  const queryParam = isNumeric ? [parseInt(idOrSlug, 10)] : [idOrSlug];

  db.query(`SELECT id, title, slug, category, description, place, news_date, created_at, LENGTH(image) > 0 as has_image, LENGTH(video) > 0 as has_video, CASE WHEN LENGTH(image) < 300 THEN CONVERT(image, CHAR) ELSE NULL END as image_url, CASE WHEN LENGTH(video) < 300 THEN CONVERT(video, CHAR) ELSE NULL END as video_url, images FROM development_work ${whereClause}`, queryParam, async (err, result) => {
    if (err) return res.json(err);
    if (Array.isArray(result)) result.forEach(formatItem);
    if (result.length === 0) return res.json(result);
    
    const targetLang = getTargetLanguage(req);
    if (targetLang) {
      try {
        const translatedItem = await translateDevelopmentWorkItem(result[0], targetLang);
        return res.json([translatedItem]);
      } catch (transErr) {
        console.error("Error in single translation:", transErr.message);
      }
    }
    
    res.json(result);
  });
};

function generateSlug(title) {
  if (!title) return "";
  return title
    .toLowerCase()
    .replace(/[^a-z0-9\u0900-\u097F\s-]/g, "")
    .trim()
    .replace(/\s+/g, "-")
    .replace(/-+/g, "-");
}

function generateUniqueSlug(titleOrSlug) {
  return new Promise((resolve) => {
    const base = generateSlug(titleOrSlug) || `work-${Date.now()}`;
    db.query("SELECT id FROM development_work WHERE slug = ? LIMIT 1", [base], (err, rows) => {
      if (err || !rows || rows.length === 0) {
        return resolve(base);
      }
      resolve(`${base}-${Date.now()}`);
    });
  });
}

// INSERT NEWS
exports.createDevelopmentWork = async (req, res) => {
  const { title, slug, category, description, place, image, video, news_date, images } = req.body;

  let videoUrl = video;
  let uploadedImages = images && Array.isArray(images) ? images : [];
  let primaryImage = image;
  if (!primaryImage && uploadedImages.length > 0) {
    primaryImage = uploadedImages[0];
  }

  const finalSlug = await generateUniqueSlug(slug || title);

  db.query(
    "INSERT INTO development_work (title, slug, category, description, place, image, video, news_date, images) VALUES (?,?,?,?,?,?,?,?,?)",
    [title, finalSlug, category || 'DevelopmentWork', description, place, base64ToBuffer(primaryImage), base64ToBuffer(videoUrl), news_date, JSON.stringify(uploadedImages)],
    (err, result) => {
      if (err) return res.json(err);
      if (Array.isArray(result)) result.forEach(formatItem);
      res.json({ message: "DevelopmentWork added", slug: finalSlug, result });
    }
  );
};

// UPDATE NEWS
exports.updateDevelopmentWork = async (req, res) => {
  const { title, category, description, place, image, video, news_date, images } = req.body;

  let sql = "UPDATE development_work SET title=?, category=?, description=?, place=?, news_date=?";
  let params = [title, category || 'DevelopmentWork', description, place, news_date];

  let uploadedImages = Array.isArray(images) ? images : [];
  let primaryImage = image;
  if (!primaryImage && uploadedImages.length > 0) {
    primaryImage = uploadedImages[0];
  }

  if (primaryImage !== undefined) {
    if (typeof primaryImage === 'string' && primaryImage.startsWith('/api/')) {
      // If the first image in uploadedImages is a new base64 string, update image column with it
      if (uploadedImages.length > 0 && typeof uploadedImages[0] === 'string' && !uploadedImages[0].startsWith('/api/')) {
        sql += ", image=?";
        params.push(base64ToBuffer(uploadedImages[0]));
      }
    } else {
      sql += ", image=?";
      params.push(base64ToBuffer(primaryImage));
    }
  } else if (uploadedImages.length === 0) {
    sql += ", image=NULL";
  }

  if (video !== undefined && !(typeof video === 'string' && (video.startsWith('/api/') || video.startsWith('http')))) {
    let videoUrl = video;
    sql += ", video=?";
    params.push(base64ToBuffer(videoUrl));
  }

  if (images !== undefined) {
    sql += ", images=?";
    params.push(JSON.stringify(uploadedImages));
  }

  sql += " WHERE id=?";
  params.push(req.params.id);

  db.query(sql, params, (err, result) => {
    if (err) return res.json(err);
    if (Array.isArray(result)) result.forEach(formatItem);
    res.json({ message: "Updated" });
  });
};

exports.deleteDevelopmentWork = (req, res) => {
  const development_workId = req.params.id;
  
  db.query("DELETE FROM development_work WHERE id=?", [development_workId], (err, result) => {
    if (err) return res.status(500).json(err);
    if (Array.isArray(result)) result.forEach(formatItem);
    res.json({ message: "Deleted" });
  });
};

// GET CATEGORIES (max 4 distinct from development_work table)
exports.getCategories = (req, res) => {
  db.query(
    "SELECT DISTINCT category FROM development_work WHERE category IS NOT NULL AND TRIM(category) != '' ORDER BY category ASC",
    async (err, result) => {
      if (err) return res.status(500).json({ error: err.message });

      if (Array.isArray(result)) result.forEach(formatItem);
    const targetLang = getTargetLanguage(req);
      const originalCategories = result.map((r) => r.category);

      if (targetLang) {
        try {
          const translated = await Promise.all(
            originalCategories.map((c) => translateText(c, targetLang))
          );
          const categories = originalCategories.map((c, i) => ({
            key: c,
            label: translated[i]
          }));
          return res.json({ categories });
        } catch (transErr) {
          console.error("Error translating categories:", transErr.message);
        }
      }

      const categories = originalCategories.map(c => ({ key: c, label: c }));
      res.json({ categories });
    }
  );
};

// GET ALL NEWS BY CATEGORY (filtered, latest first)
// Usage: GET /development_work/by-category?category=Sports&search=test&page=1&limit=10
// If no category provided, returns all development_work ordered latest first
exports.getDevelopmentWorkByCategory = (req, res) => {
  const { category, search, page, limit } = req.query;

  let sql = "SELECT id, title, slug, category, description, place, news_date, created_at, LENGTH(image) > 0 as has_image, LENGTH(video) > 0 as has_video, CASE WHEN LENGTH(image) < 300 THEN CONVERT(image, CHAR) ELSE NULL END as image_url, CASE WHEN LENGTH(video) < 300 THEN CONVERT(video, CHAR) ELSE NULL END as video_url FROM development_work WHERE 1=1";
  const params = [];

  if (category) {
    sql += " AND category = ?";
    params.push(category);
  }

  if (search) {
    sql += " AND (title LIKE ? OR description LIKE ?)";
    params.push(`%${search}%`, `%${search}%`);
  }

  sql += " ORDER BY id DESC";

  if (page && limit) {
    let countSql = "SELECT COUNT(*) as total FROM development_work WHERE 1=1";
    const countParams = [];
    if (category) {
      countSql += " AND category = ?";
      countParams.push(category);
    }
    if (search) {
      countSql += " AND (title LIKE ? OR description LIKE ?)";
      countParams.push(`%${search}%`, `%${search}%`);
    }

    db.query(countSql, countParams, (countErr, countResult) => {
      if (countErr) return res.status(500).json({ error: countErr.message });
      const total = countResult[0].total;

      const offset = (parseInt(page) - 1) * parseInt(limit);
      sql += " LIMIT ? OFFSET ?";
      params.push(parseInt(limit), offset);

      db.query(sql, params, async (err, result) => {
        if (err) return res.status(500).json({ error: err.message });

        if (Array.isArray(result)) result.forEach(formatItem);
    let finalResult = result;
        const targetLang = getTargetLanguage(req);
        if (targetLang) {
          try {
            finalResult = [];
            for (let i = 0; i < result.length; i += 10) {
              finalResult.push(...await Promise.all(
                result.slice(i, i + 10).map((item) => translateDevelopmentWorkItem(item, targetLang))
              ));
            }
          } catch (transErr) {
            console.error("Error translating development_work by category:", transErr.message);
            finalResult = result;
          }
        }

        return res.json({
          data: finalResult,
          total,
          page: parseInt(page),
          limit: parseInt(limit),
          totalPages: Math.ceil(total / parseInt(limit))
        });
      });
    });
  } else {
    // Backward compatible mode if no page/limit
    sql += " LIMIT 20";
    db.query(sql, params, async (err, result) => {
      if (err) return res.status(500).json({ error: err.message });

      if (Array.isArray(result)) result.forEach(formatItem);
    const targetLang = getTargetLanguage(req);
      if (targetLang) {
        try {
          const translated = [];
          for (let i = 0; i < result.length; i += 10) {
            translated.push(...await Promise.all(
              result.slice(i, i + 10).map((item) => translateDevelopmentWorkItem(item, targetLang))
            ));
          }
          return res.json(translated);
        } catch (transErr) {
          console.error("Error translating development_work by category:", transErr.message);
        }
      }

      res.json(result);
    });
  }
};

// GET TOP 3 NEWS BY CATEGORY (latest 3, useful for homepage sections)
// Usage: GET /development_work/by-category/top?category=Sports
// If no category provided, returns latest 3 across all categories
exports.getTopDevelopmentWorkByCategory = (req, res) => {
  const { category } = req.query;

  let sql = "SELECT id, title, slug, category, description, place, news_date, created_at, LENGTH(image) > 0 as has_image, LENGTH(video) > 0 as has_video, CASE WHEN LENGTH(image) < 300 THEN CONVERT(image, CHAR) ELSE NULL END as image_url, CASE WHEN LENGTH(video) < 300 THEN CONVERT(video, CHAR) ELSE NULL END as video_url FROM development_work";
  const params = [];

  if (category) {
    sql += " WHERE category = ?";
    params.push(category);
  }

  sql += " ORDER BY id DESC LIMIT 3";

  db.query(sql, params, async (err, result) => {
    if (err) return res.status(500).json({ error: err.message });

    if (Array.isArray(result)) result.forEach(formatItem);
    const targetLang = getTargetLanguage(req);
    if (targetLang) {
      try {
        const translated = await Promise.all(
          result.map((item) => translateDevelopmentWorkItem(item, targetLang))
        );
        return res.json(translated);
      } catch (transErr) {
        console.error("Error translating top development_work by category:", transErr.message);
      }
    }

    res.json(result);
  });
};

// GET 1 LATEST DEVELOPMENT WORK PER YEAR (with image/video)
exports.getDevelopmentWorkByYear = (req, res) => {
  const { year, years } = req.query;
  const params = [];
  let yearFilter = "";

  if (years) {
    const yearList = String(years)
      .split(",")
      .map((y) => parseInt(y.trim(), 10))
      .filter((y) => !isNaN(y));
    if (yearList.length > 0) {
      yearFilter = ` AND YEAR(COALESCE(NULLIF(news_date, ''), created_at)) IN (${yearList.map(() => "?").join(",")})`;
      params.push(...yearList);
    }
  } else if (year && year !== "सर्व" && year !== "all") {
    const y = parseInt(year, 10);
    if (!isNaN(y)) {
      yearFilter = " AND YEAR(COALESCE(NULLIF(news_date, ''), created_at)) = ?";
      params.push(y);
    }
  }

  const sql = `
    WITH ranked AS (
      SELECT id, title, slug, category, place, news_date, created_at, 
             IF(COALESCE(LENGTH(image), 0) > 0 OR (images IS NOT NULL AND LENGTH(images) > 5), 1, 0) as has_image, 
             IF(COALESCE(LENGTH(video), 0) > 0, 1, 0) as has_video, 
             CASE WHEN LENGTH(image) < 300 THEN CONVERT(image, CHAR) ELSE NULL END as image_url, 
             CASE WHEN LENGTH(video) < 300 THEN CONVERT(video, CHAR) ELSE NULL END as video_url,
             YEAR(COALESCE(NULLIF(news_date, ''), created_at)) as year,
             ROW_NUMBER() OVER (
               PARTITION BY YEAR(COALESCE(NULLIF(news_date, ''), created_at))
               ORDER BY 
                 (IF(COALESCE(LENGTH(image), 0) > 0 OR (images IS NOT NULL AND LENGTH(images) > 5), 1, 0) OR IF(COALESCE(LENGTH(video), 0) > 0, 1, 0)) DESC,
                 COALESCE(NULLIF(news_date, ''), created_at) DESC, 
                 id DESC
             ) as rn
      FROM development_work
      WHERE YEAR(COALESCE(NULLIF(news_date, ''), created_at)) IS NOT NULL ${yearFilter}
    )
    SELECT id, title, slug, category, place, news_date, created_at,
           has_image, has_video, image_url, video_url, year
    FROM ranked
    WHERE rn = 1
    ORDER BY year DESC
  `;

  db.query(sql, params, async (err, result) => {
    if (err) return res.status(500).json({ error: err.message });

    if (Array.isArray(result)) result.forEach(formatItem);
    const targetLang = getTargetLanguage(req);
    if (targetLang) {
      try {
        const translated = [];
        for (let i = 0; i < result.length; i += 10) {
          translated.push(...await Promise.all(
            result.slice(i, i + 10).map((item) => translateDevelopmentWorkItem(item, targetLang))
          ));
        }
        return res.json(translated);
      } catch (transErr) {
        console.error("Error translating development_work by year:", transErr.message);
      }
    }

    res.json(result);
  });
};

// GET PLACES (distinct places from development_work table)
exports.getPlaces = (req, res) => {
  db.query(
    "SELECT DISTINCT place FROM development_work WHERE place IS NOT NULL AND TRIM(place) != '' ORDER BY place ASC",
    async (err, result) => {
      if (err) return res.status(500).json({ error: err.message });

      if (Array.isArray(result)) result.forEach(formatItem);
      const targetLang = getTargetLanguage(req);
      const originalPlaces = result.map((r) => r.place);

      if (targetLang) {
        try {
          const translated = await Promise.all(
            originalPlaces.map((p) => translateText(p, targetLang))
          );
          const places = originalPlaces.map((p, i) => ({
            key: p,
            label: translated[i]
          }));
          return res.json({ places });
        } catch (transErr) {
          console.error("Error translating places:", transErr.message);
        }
      }

      const places = originalPlaces.map(p => ({ key: p, label: p }));
      res.json({ places });
    }
  );
};

// GET ALL DEVELOPMENT WORK BY PLACE (filtered, latest first)
// Usage: GET /development_work/by-place?place=Pune&search=test&page=1&limit=10
exports.getDevelopmentWorkByPlace = (req, res) => {
  const { place, search, page, limit } = req.query;

  let sql = "SELECT id, title, slug, category, description, place, news_date, created_at, LENGTH(image) > 0 as has_image, LENGTH(video) > 0 as has_video, CASE WHEN LENGTH(image) < 300 THEN CONVERT(image, CHAR) ELSE NULL END as image_url, CASE WHEN LENGTH(video) < 300 THEN CONVERT(video, CHAR) ELSE NULL END as video_url FROM development_work WHERE 1=1";
  const params = [];

  if (place) {
    sql += " AND place = ?";
    params.push(place);
  }

  if (search) {
    sql += " AND (title LIKE ? OR description LIKE ?)";
    params.push(`%${search}%`, `%${search}%`);
  }

  sql += " ORDER BY id DESC";

  if (page && limit) {
    let countSql = "SELECT COUNT(*) as total FROM development_work WHERE 1=1";
    const countParams = [];
    if (place) {
      countSql += " AND place = ?";
      countParams.push(place);
    }
    if (search) {
      countSql += " AND (title LIKE ? OR description LIKE ?)";
      countParams.push(`%${search}%`, `%${search}%`);
    }

    db.query(countSql, countParams, (countErr, countResult) => {
      if (countErr) return res.status(500).json({ error: countErr.message });
      const total = countResult[0].total;

      const offset = (parseInt(page) - 1) * parseInt(limit);
      sql += " LIMIT ? OFFSET ?";
      params.push(parseInt(limit), offset);

      db.query(sql, params, async (err, result) => {
        if (err) return res.status(500).json({ error: err.message });

        if (Array.isArray(result)) result.forEach(formatItem);
        let finalResult = result;
        const targetLang = getTargetLanguage(req);
        if (targetLang) {
          try {
            finalResult = [];
            // Process in batches of 10 to avoid overwhelming translation API
            const batchSize = 10;
            for (let i = 0; i < result.length; i += batchSize) {
              const batch = result.slice(i, i + batchSize);
              const translatedBatch = await Promise.all(
                batch.map((item) => translateDevelopmentWorkItem(item, targetLang))
              );
              finalResult.push(...translatedBatch);
            }
          } catch (transErr) {
            console.error("Error translating development_work by place:", transErr.message);
            finalResult = result; // fallback to original on major error
          }
        }

        return res.json({
          data: finalResult,
          total,
          page: parseInt(page),
          limit: parseInt(limit),
          totalPages: Math.ceil(total / parseInt(limit))
        });
      });
    });
  } else {
    // Backward compatible mode if no page/limit
    sql += " LIMIT 20";
    db.query(sql, params, async (err, result) => {
      if (err) return res.status(500).json({ error: err.message });

      if (Array.isArray(result)) result.forEach(formatItem);
      const targetLang = getTargetLanguage(req);
      if (targetLang) {
        try {
          const translated = [];
          for (let i = 0; i < result.length; i += 10) {
            translated.push(...await Promise.all(
              result.slice(i, i + 10).map((item) => translateDevelopmentWorkItem(item, targetLang))
            ));
          }
          return res.json(translated);
        } catch (transErr) {
          console.error("Error translating development_work by place:", transErr.message);
        }
      }

      res.json(result);
    });
  }
};

// GET LATEST DEVELOPMENT WORK PER PLACE (FOR MAP)
exports.getMapDevelopmentWorks = (req, res) => {
  let sql = `
    SELECT dw.id, dw.title, dw.slug, dw.category, dw.description, dw.place, dw.news_date, dw.created_at, 
           LENGTH(dw.image) > 0 as has_image, LENGTH(dw.video) > 0 as has_video, 
           CASE WHEN LENGTH(dw.image) < 300 THEN CONVERT(dw.image, CHAR) ELSE NULL END as image_url, 
           CASE WHEN LENGTH(dw.video) < 300 THEN CONVERT(dw.video, CHAR) ELSE NULL END as video_url
    FROM development_work dw
    WHERE dw.id = (
        SELECT id
        FROM development_work dw2
        WHERE dw2.place = dw.place
        ORDER BY COALESCE(dw2.news_date, dw2.created_at) DESC, dw2.id DESC
        LIMIT 1
    )
    ORDER BY COALESCE(dw.news_date, dw.created_at) DESC
  `;

  db.query(sql, [], async (err, result) => {
    if (err) return res.status(500).json({ error: err.message });
    if (Array.isArray(result)) result.forEach(formatItem);

    // Skip translation for map works to return the saved language (Marathi)
    res.json({ data: result });
  });
};

exports.getPROfficeWorks = (req, res) => {
  const { lang, limit = 4, office = 'thergaon' } = req.query;
  const targetLang = getTargetLanguage(req);
  
  let keyword1, keyword2;
  if (office === 'panvel') {
    keyword1 = '%Panvel%';
    keyword2 = '%पनवेल%';
  } else {
    keyword1 = '%Thergaon%';
    keyword2 = '%थेरगाव%';
  }

  const sql = "SELECT id, title, slug, category, description, place, news_date, created_at, LENGTH(image) > 0 as has_image, LENGTH(video) > 0 as has_video, CASE WHEN LENGTH(image) < 300 THEN CONVERT(image, CHAR) ELSE NULL END as image_url, CASE WHEN LENGTH(video) < 300 THEN CONVERT(video, CHAR) ELSE NULL END as video_url FROM development_work WHERE category LIKE ? OR category LIKE ? OR title LIKE ? OR title LIKE ? ORDER BY COALESCE(news_date, created_at) DESC LIMIT ?";
  
  db.query(sql, [keyword1, keyword2, keyword1, keyword2, parseInt(limit)], async (err, result) => {
    if (err) return res.status(500).json({ error: err.message });
    if (Array.isArray(result)) result.forEach(formatItem);

    if (targetLang) {
      try {
        const translated = [];
        for (let i = 0; i < result.length; i += 10) {
          translated.push(...await Promise.all(
            result.slice(i, i + 10).map((item) => translateDevelopmentWorkItem(item, targetLang))
          ));
        }
        return res.json({ data: translated });
      } catch (transErr) {
        console.error("Error translating PR Office works:", transErr.message);
      }
    }
    res.json({ data: result });
  });
};
