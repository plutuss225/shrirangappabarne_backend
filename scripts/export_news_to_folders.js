const fs = require('fs');
const path = require('path');
require('dotenv').config({ path: __dirname + '/../.env' });
const db = require('../config/db');

const BASE_DIR = process.env.APPA_DATA_DIR || 'C:\\Users\\AMIT\\Downloads\\appaDataWithCap\\appaDataWithCap\\appaDataWithCap';

// Scan existing date directories: 'YYYY-MM-DD' -> dirPath
const existingDateDirs = new Map();

function scanExisting(dir, depth = 0) {
  if (depth > 5) return;
  try {
    const entries = fs.readdirSync(dir, { withFileTypes: true });
    for (const e of entries) {
      if (e.isDirectory()) {
        const fullPath = path.join(dir, e.name);
        const m = e.name.match(/^(\d{2})[-_](\d{2})[-_](\d{4})$/);
        if (m) {
          const [_, d, mon, y] = m;
          const iso = `${y}-${mon.padStart(2, '0')}-${d.padStart(2, '0')}`;
          if (!existingDateDirs.has(iso)) {
            existingDateDirs.set(iso, fullPath);
          }
        }
        scanExisting(fullPath, depth + 1);
      }
    }
  } catch (err) {}
}

// Function to clean up old news folders (matching _News_)
function cleanupOldNewsDirs(dir, depth = 0) {
  if (depth > 6) return 0;
  let removed = 0;
  try {
    const entries = fs.readdirSync(dir, { withFileTypes: true });
    for (const e of entries) {
      if (e.isDirectory()) {
        const fullPath = path.join(dir, e.name);
        if (e.name.includes('_News_')) {
          fs.rmSync(fullPath, { recursive: true, force: true });
          removed++;
        } else {
          removed += cleanupOldNewsDirs(fullPath, depth + 1);
        }
      }
    }
  } catch (err) {}
  return removed;
}

const monthNames = [
  'january', 'february', 'march', 'april', 'may', 'june',
  'july', 'august', 'september', 'october', 'november', 'december'
];

function normalizeDate(dStr, createdAt) {
  if (!dStr) {
    if (createdAt) return normalizeDate(createdAt.toISOString().slice(0, 10));
    return null;
  }
  let s = String(dStr).slice(0, 10);
  if (s.startsWith('1918-')) s = '2018-' + s.slice(5);
  if (s.startsWith('0291-')) s = '2019-' + s.slice(5);
  if (s.startsWith('0025-')) s = '2025-' + s.slice(5);
  return s;
}

function resolveDateDir(isoDate) {
  if (existingDateDirs.has(isoDate)) {
    return existingDateDirs.get(isoDate);
  }

  const [yStr, mStr, dStr] = isoDate.split('-');
  const y = parseInt(yStr, 10);
  const m = parseInt(mStr, 10);
  const mIdx = m - 1;
  const mName = monthNames[mIdx];

  let yPath = path.join(BASE_DIR, String(y));
  if (!fs.existsSync(yPath)) {
    fs.mkdirSync(yPath, { recursive: true });
  }

  const nested = path.join(yPath, String(y));
  if (fs.existsSync(nested) && fs.statSync(nested).isDirectory()) {
    yPath = nested;
  }

  const subDirs = fs.readdirSync(yPath).filter(f => {
    try { return fs.statSync(path.join(yPath, f)).isDirectory(); } catch(e){ return false; }
  });

  let foundMonthDir = null;
  for (const s of subDirs) {
    const sLower = s.toLowerCase();
    if (sLower.includes(mName) || sLower.includes(mName.slice(0, 3))) {
      foundMonthDir = path.join(yPath, s);
      break;
    }
    if (mName === 'february' && sLower.includes('feb')) {
      foundMonthDir = path.join(yPath, s);
      break;
    }
    if (mName === 'october' && sLower.includes('oct')) {
      foundMonthDir = path.join(yPath, s);
      break;
    }
    if (mName === 'september' && sLower.includes('sep')) {
      foundMonthDir = path.join(yPath, s);
      break;
    }
  }

  if (!foundMonthDir) {
    if (y >= 2024) {
      const capName = mName.charAt(0).toUpperCase() + mName.slice(1);
      foundMonthDir = path.join(yPath, `${capName} ${y}`);
    } else {
      foundMonthDir = path.join(yPath, mName);
    }
  }

  const dateDirName = (y >= 2024)
    ? `${dStr}-${mStr}-${yStr}`
    : `${dStr}_${mStr}_${yStr}`;

  const fullDateDir = path.join(foundMonthDir, dateDirName);
  existingDateDirs.set(isoDate, fullDateDir);
  return fullDateDir;
}

function sanitizeForFilename(str, maxLen = 50) {
  if (!str) return '';
  const clean = str
    .replace(/[\\/:*?"<>|\r\n\t]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  return clean.slice(0, maxLen).trim();
}

async function run() {
  const isDryRun = process.argv.includes('--dry-run');
  console.log(`=== EXPORT NEWS TO APPADATA FOLDERS ===`);
  console.log(`Base directory: ${BASE_DIR}`);
  console.log(`Mode: ${isDryRun ? 'DRY RUN (no files will be written)' : 'LIVE EXECUTION'}`);

  if (!isDryRun) {
    console.log(`Cleaning up previously created _News_ folders...`);
    const removedCount = cleanupOldNewsDirs(BASE_DIR);
    console.log(`Removed ${removedCount} previous news folders.`);
  }

  console.log(`Scanning existing date directories...`);
  scanExisting(BASE_DIR);
  console.log(`Found ${existingDateDirs.size} existing date directories.`);

  console.log(`Querying news records from MySQL...`);
  db.query(
    'SELECT id, title, category, description, news_date, created_at, image FROM news ORDER BY news_date ASC, id ASC',
    async (err, rows) => {
      if (err) {
        console.error('Database query failed:', err);
        process.exit(1);
      }

      console.log(`Fetched ${rows.length} news items.`);

      let savedCount = 0;
      let imageSavedCount = 0;
      let errorCount = 0;

      for (let i = 0; i < rows.length; i++) {
        const item = rows[i];
        try {
          const isoDate = normalizeDate(item.news_date, item.created_at);
          if (!isoDate) {
            console.warn(`[Skip] Item #${item.id} has no valid date.`);
            continue;
          }

          const targetDateDir = resolveDateDir(isoDate);

          // Determine date prefix matching the date folder convention
          const [yStr, mStr, dStr] = isoDate.split('-');
          const y = parseInt(yStr, 10);
          const datePrefix = (y >= 2024)
            ? `${dStr}-${mStr}-${yStr}`
            : `${dStr}_${mStr}_${yStr}`;

          // NO ID in folder name! Format: ${datePrefix}_News_${cleanTitle}
          const cleanTitle = sanitizeForFilename(item.title, 50);
          const baseFolderName = cleanTitle
            ? `${datePrefix}_News_${cleanTitle}`
            : `${datePrefix}_News`;

          let folderName = baseFolderName;
          let counter = 2;
          while (fs.existsSync(path.join(targetDateDir, folderName))) {
            folderName = `${baseFolderName}_${counter++}`;
          }

          const itemDir = path.join(targetDateDir, folderName);

          if (!isDryRun) {
            fs.mkdirSync(itemDir, { recursive: true });

            // 1. Single Image only (no duplicate news_<id>.jpg)
            if (item.image && Buffer.isBuffer(item.image) && item.image.length > 0) {
              const imagePath = path.join(itemDir, 'image.jpg');
              fs.writeFileSync(imagePath, item.image);
              imageSavedCount++;
            }

            // 2. New Text Document.txt (no json file!)
            const txtLines = [];
            if (item.title) txtLines.push(item.title);
            if (item.description) txtLines.push('\n' + item.description);

            const txtPath = path.join(itemDir, 'New Text Document.txt');
            fs.writeFileSync(txtPath, txtLines.join('\n'), 'utf8');
          }

          savedCount++;

          if ((i + 1) % 200 === 0 || i + 1 === rows.length) {
            console.log(`Progress: ${i + 1} / ${rows.length} processed (${savedCount} saved, ${imageSavedCount} images).`);
          }
        } catch (itemErr) {
          console.error(`Error processing item #${item.id}:`, itemErr.message);
          errorCount++;
        }
      }

      console.log(`\n=== SUMMARY ===`);
      console.log(`Total news items: ${rows.length}`);
      console.log(`Items saved: ${savedCount}`);
      console.log(`Single images written: ${imageSavedCount}`);
      console.log(`Errors encountered: ${errorCount}`);
      process.exit(0);
    }
  );
}

run();
