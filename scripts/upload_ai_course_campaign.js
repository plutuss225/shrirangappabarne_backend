const path = require("path");
const xlsx = require("xlsx");
require("dotenv").config({ path: path.join(__dirname, "../.env") });
const db = require("../config/db");

const CAMPAIGN_NAME = "Artificial Intelligence (AI) Course";
const EXCEL_FILE = path.join(__dirname, "../Artificial Intelligence (AI) Course Registration Form (1).xlsx");

const query = (sql, params = []) =>
  new Promise((resolve, reject) => {
    db.query(sql, params, (err, res) => (err ? reject(err) : resolve(res)));
  });

function excelSerialToDate(serial) {
  if (!serial || isNaN(serial)) return { dob: null, day: null, month: null };
  const num = Number(serial);
  if (num < 1000 || num > 60000) return { dob: null, day: null, month: null };
  const utcDays = Math.floor(num - 25569);
  const d = new Date(utcDays * 86400 * 1000);
  if (isNaN(d.getTime())) return { dob: null, day: null, month: null };
  const yyyy = d.getUTCFullYear();
  const mm = String(d.getUTCMonth() + 1).padStart(2, "0");
  const dd = String(d.getUTCDate()).padStart(2, "0");
  return {
    dob: `${yyyy}-${mm}-${dd}`,
    day: d.getUTCDate(),
    month: d.getUTCMonth() + 1,
  };
}

function cleanStr(val) {
  return String(val || "").replace(/\s+/g, " ").trim();
}

async function run() {
  try {
    console.log("Reading Excel file:", EXCEL_FILE);
    const wb = xlsx.readFile(EXCEL_FILE);
    const ws = wb.Sheets[wb.SheetNames[0]];
    const rows = xlsx.utils.sheet_to_json(ws, { defval: "" });
    console.log(`Found ${rows.length} rows in sheet "${wb.SheetNames[0]}".`);

    // 1. Create or ensure campaign exists
    await query(
      `INSERT IGNORE INTO calling_campaigns (name, description, status) VALUES (?, ?, 'active')`,
      [CAMPAIGN_NAME, "Artificial Intelligence (AI) Course Registration Form leads"]
    );
    console.log(`Campaign "${CAMPAIGN_NAME}" ready.`);

    // 2. Prepare rows for batch insert
    const values = [];
    let skipped = 0;

    for (const r of rows) {
      const first = cleanStr(r["Student Name / विद्यार्थ्याचे नाव - First Name / पहिले नाव"]);
      const middle = cleanStr(r["Student Name / विद्यार्थ्याचे नाव - Middle Name / मधले नाव"]);
      const last = cleanStr(r["Student Name / विद्यार्थ्याचे नाव - Last Name / आडनाव"]);
      const name = [first, middle, last].filter(Boolean).join(" ");

      const rawPhone = cleanStr(r["WhatsApp Number / व्हॉट्सॲप नंबर"]).replace(/\D/g, "");
      const phone = rawPhone.length >= 10 ? rawPhone.slice(-10) : rawPhone;

      if (!name && !phone) {
        skipped++;
        continue;
      }

      const { dob, day, month } = excelSerialToDate(r["Date of Birth / जन्म तारीख"]);
      const addr1 = cleanStr(r["Address / पत्ता - Address"]);
      const city = cleanStr(r["Address / पत्ता - City"]);
      const address = [addr1, city].filter(Boolean).join(", ");

      const qualification = cleanStr(r["Educational Qualification / शैक्षणिक पात्रता"]);
      const course = cleanStr(r["Current Course Name / सध्याच्या अभ्यासक्रमाचे नाव"]);
      const college = cleanStr(r["College Name / कॉलेजचे नाव"]);
      const school = cleanStr(r["School Name / शाळेचे नाव"]);
      const gender = cleanStr(r["Gender / लिंग"]);
      const jobInterest = cleanStr(
        r["Are you interested in a job after completing the course? / अभ्यासक्रम पूर्ण केल्यानंतर तुम्ही नोकरीसाठी इच्छुक आहात का?"]
      );
      const email = cleanStr(r["Email / ईमेल"]);

      const remarksParts = [];
      if (gender) remarksParts.push(`Gender: ${gender}`);
      if (email) remarksParts.push(`Email: ${email}`);
      if (college) remarksParts.push(`College: ${college}`);
      if (school) remarksParts.push(`School: ${school}`);
      if (jobInterest) remarksParts.push(`Job Interest: ${jobInterest}`);

      values.push([
        CAMPAIGN_NAME,
        "AI Course Registration",
        qualification || null,
        name || "Unknown",
        phone || "",
        dob,
        day,
        month,
        course || null,
        address || null,
        remarksParts.join(" | ") || null,
      ]);
    }

    console.log(`Prepared ${values.length} valid leads (skipped ${skipped} empty rows).`);

    // 3. Batch insert in chunks of 200
    const BATCH_SIZE = 200;
    let inserted = 0;
    for (let i = 0; i < values.length; i += BATCH_SIZE) {
      const batch = values.slice(i, i + BATCH_SIZE);
      await query(
        `INSERT INTO calling_leads (campaign, category, sub_category, name, phone, dob, dob_day, dob_month, purpose, address, excel_remarks) VALUES ?`,
        [batch]
      );
      inserted += batch.length;
      console.log(`Inserted ${inserted} / ${values.length}...`);
    }

    console.log("Upload complete!");
    process.exit(0);
  } catch (err) {
    console.error("Upload failed:", err);
    process.exit(1);
  }
}

run();
