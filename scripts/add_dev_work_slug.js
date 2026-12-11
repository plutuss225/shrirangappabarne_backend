require("dotenv").config({ path: __dirname + "/../.env" });
const db = require("../config/db");

const q = (sql, params = []) =>
  new Promise((res, rej) => db.query(sql, params, (e, r) => (e ? rej(e) : res(r))));

function generateSlug(title) {
  if (!title) return "";
  return title
    .toLowerCase()
    .replace(/[^a-z0-9\u0900-\u097F\s-]/g, "")
    .trim()
    .replace(/\s+/g, "-")
    .replace(/-+/g, "-");
}

(async () => {
  try {
    const cols = await q("SHOW COLUMNS FROM development_work LIKE 'slug'");
    if (cols.length === 0) {
      await q("ALTER TABLE development_work ADD COLUMN slug VARCHAR(255) NULL AFTER title");
      console.log("Added slug column to development_work.");
    } else {
      console.log("slug column already exists.");
    }

    const rows = await q("SELECT id, title, slug FROM development_work");
    const used = new Set(rows.map((r) => r.slug).filter(Boolean));
    let updated = 0;

    for (const r of rows) {
      if (!r.slug) {
        const base = generateSlug(r.title) || `work-${r.id}`;
        let s = base;
        if (used.has(s)) s = `${base}-${r.id}`;
        used.add(s);
        await q("UPDATE development_work SET slug = ? WHERE id = ?", [s, r.id]);
        updated++;
      }
    }

    console.log(`Backfilled slugs: ${updated} of ${rows.length} rows.`);
    process.exit(0);
  } catch (err) {
    console.error("Error:", err);
    process.exit(1);
  }
})();
