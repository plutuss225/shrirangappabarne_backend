const db = require("../db");

// Helper to query promises
const queryPromise = (sql, params = []) => {
  return new Promise((resolve, reject) => {
    db.query(sql, params, (err, res) => {
      if (err) reject(err);
      else resolve(res);
    });
  });
};

// Helper to normalize phone number
function normalizePhone(p) {
  if (!p) return "";
  // In case of multiple phones like "9623478203 / 7028974987", take first phone
  const first = String(p).split(/[\/,\&]/)[0];
  let digits = first.replace(/\D/g, "");
  if (digits.length === 12 && digits.startsWith("91")) {
    digits = digits.slice(2);
  } else if (digits.length > 10) {
    digits = digits.slice(-10);
  }
  return digits;
}

const cleanPhoneNum = normalizePhone;

// Helper to map remark text from Excel to structured call status
function mapRemarkToStatus(remark, category = "") {
  if (!remark) return "pending";
  const r = String(remark).trim().toLowerCase();

  // Completed / Done / Birthday Wished
  if (r === "done" || r === "donw" || r === "completed" || r.includes("wished") || r.includes("birthday")) {
    const isBirthday = !category || String(category).toLowerCase().includes("birthday");
    return isBirthday ? "birthday_wished" : "completed";
  }

  // Invalid / Wrong Number / Out of service
  if (
    r.includes("invalid") ||
    r.includes("wrong") ||
    r.includes("out of ser") ||
    r.includes("not service") ||
    r === "na" ||
    r === "n/a"
  ) {
    return "invalid_number";
  }

  // Not reachable / Not answered / Busy / Switch off / Decline / Network issue
  if (
    r.includes("not rec") ||
    r.includes("not ans") ||
    r.includes("switch off") ||
    r.includes("not a") ||
    r.includes("not avail") ||
    r.includes("busy") ||
    r.includes("decline") ||
    r.includes("network") ||
    r.includes("not conn") ||
    r === "off"
  ) {
    return "not_reachable";
  }

  // Incoming Call in Excel remarks / notes
  if (r.includes("incoming") || r.includes("incomming") || r.includes("आलेला कॉल") || r.includes("इनकमिंग")) {
    return "incoming_call";
  }

  // Callback in Excel remarks
  if (r.includes("callback") || r.includes("call back") || r.includes("पुन्हा")) {
    return "callback";
  }

  // Dialed / Dailed calls in Excel remarks
  if (
    r === "dialed" ||
    r === "dailed" ||
    r.includes("dialed") ||
    r.includes("dailed") ||
    r.includes("डायल") ||
    r.includes("कॉल केला") ||
    r === "dial"
  ) {
    return "dialed";
  }

  return "pending";
}

// Helper to parse date strings
function parseDob(val) {
  if (!val) return { dob: null, dob_day: null, dob_month: null };

  if (typeof val === "number") {
    const parsedDate = new Date(Math.round((val - 25569) * 86400 * 1000));
    if (!isNaN(parsedDate.getTime())) {
      const y = parsedDate.getFullYear();
      const m = parsedDate.getMonth() + 1;
      const d = parsedDate.getDate();
      const ymd = `${y}-${String(m).padStart(2, "0")}-${String(d).padStart(2, "0")}`;
      return { dob: ymd, dob_day: d, dob_month: m };
    }
  }

  const str = String(val).trim();
  if (!str) return { dob: null, dob_day: null, dob_month: null };

  const dmyMatch = str.match(/^(\d{1,2})[\/\-](\d{1,2})[\/\-](\d{2,4})$/);
  if (dmyMatch) {
    const d = parseInt(dmyMatch[1], 10);
    const m = parseInt(dmyMatch[2], 10);
    let y = parseInt(dmyMatch[3], 10);
    if (y < 100) y += y > 30 ? 1900 : 2000;
    const ymd = `${y}-${String(m).padStart(2, "0")}-${String(d).padStart(2, "0")}`;
    return { dob: ymd, dob_day: d, dob_month: m };
  }

  const ymdMatch = str.match(/^(\d{4})[\/\-](\d{1,2})[\/\-](\d{1,2})$/);
  if (ymdMatch) {
    const y = parseInt(ymdMatch[1], 10);
    const m = parseInt(ymdMatch[2], 10);
    const d = parseInt(ymdMatch[3], 10);
    const ymd = `${y}-${String(m).padStart(2, "0")}-${String(d).padStart(2, "0")}`;
    return { dob: ymd, dob_day: d, dob_month: m };
  }

  return { dob: str, dob_day: null, dob_month: null };
}

// GET ALL CAMPAIGNS (With leads & category breakdown)
exports.getCampaigns = async (req, res) => {
  try {
    const isCaller = !req.user || (req.user.role !== "admin" && req.user.role !== "superadmin");
    const callerId = req.user ? req.user.id : null;

    let leadsSql = `
      SELECT 
        campaign,
        COUNT(*) as total_leads,
        COUNT(DISTINCT category) as category_count,
        SUM(CASE WHEN call_status = 'pending' OR call_status IS NULL OR call_status = '' THEN 1 ELSE 0 END) as pending_leads,
        SUM(CASE WHEN call_status != 'pending' AND call_status IS NOT NULL AND call_status != '' THEN 1 ELSE 0 END) as completed_leads,
        SUM(CASE WHEN assigned_to IS NOT NULL AND assigned_to != 0 THEN 1 ELSE 0 END) as assigned_leads,
        SUM(CASE WHEN assigned_to IS NULL OR assigned_to = 0 THEN 1 ELSE 0 END) as unassigned_leads
      FROM calling_leads
    `;
    const leadsParams = [];

    if (isCaller && callerId) {
      leadsSql += " WHERE assigned_to = ?";
      leadsParams.push(callerId);
    }
    leadsSql += " GROUP BY campaign";

    const [campaigns, leadStats] = await Promise.all([
      queryPromise("SELECT * FROM calling_campaigns ORDER BY id ASC"),
      queryPromise(leadsSql, leadsParams)
    ]);

    const statsMap = {};
    for (const s of leadStats) {
      if (s.campaign) {
        statsMap[s.campaign] = {
          total_leads: Number(s.total_leads) || 0,
          category_count: Number(s.category_count) || 0,
          pending_leads: Number(s.pending_leads) || 0,
          completed_leads: Number(s.completed_leads) || 0,
          assigned_leads: Number(s.assigned_leads) || 0,
          unassigned_leads: Number(s.unassigned_leads) || 0
        };
      }
    }

    // Ensure default campaign 'दिवाळी फराळ & दीप महोत्सव' is present if not in table
    const defaultCampName = "दिवाळी फराळ & दीप महोत्सव";
    let hasDefault = campaigns.some(c => c.name === defaultCampName);
    if (!hasDefault) {
      campaigns.unshift({
        id: 1,
        name: defaultCampName,
        description: "दिवाळी फराळ व दीप महोत्सव कॉलिंग अभियान",
        status: "active"
      });
    }

    const result = campaigns.map(c => {
      const stats = statsMap[c.name] || {
        total_leads: 0,
        category_count: 0,
        pending_leads: 0,
        completed_leads: 0,
        assigned_leads: 0,
        unassigned_leads: 0
      };
      return {
        ...c,
        ...stats
      };
    });

    res.json(result);
  } catch (err) {
    console.error("Error in getCampaigns:", err);
    res.status(500).json({ error: err.message });
  }
};

// CREATE NEW CAMPAIGN (Admin)
exports.createCampaign = async (req, res) => {
  try {
    const { name, description = null, status = "active" } = req.body;
    if (!name || !String(name).trim()) {
      return res.status(400).json({ error: "Campaign name is required" });
    }
    const cleanName = String(name).trim();

    // Check if exists
    const existing = await queryPromise("SELECT id, name FROM calling_campaigns WHERE name = ?", [cleanName]);
    if (existing && existing.length > 0) {
      return res.status(400).json({ error: "A campaign with this name already exists." });
    }

    const insertRes = await queryPromise(
      "INSERT INTO calling_campaigns (name, description, status) VALUES (?, ?, ?)",
      [cleanName, description ? String(description).trim() : null, status || "active"]
    );

    res.status(201).json({
      message: "Campaign created successfully",
      campaign: {
        id: insertRes.insertId,
        name: cleanName,
        description,
        status
      }
    });
  } catch (err) {
    console.error("Error in createCampaign:", err);
    res.status(500).json({ error: err.message });
  }
};

// GET ALL LEADS (Paginated & Filtered)
exports.getLeads = async (req, res) => {
  try {
    const {
      campaign,
      category,
      sub_category,
      assigned_to,
      call_status,
      birthday_filter,
      date_filter,
      start_date,
      end_date,
      date_field = "called",
      search,
      page = 1,
      limit = 50,
      sort_by = "id",
      sort_order = "ASC"
    } = req.query;

    const pageNum = Math.max(1, parseInt(page, 10) || 1);
    const limitNum = Math.min(500, Math.max(1, parseInt(limit, 10) || 50));
    const offset = (pageNum - 1) * limitNum;

    const conditions = [];
    const params = [];

    // Campaign filter
    if (campaign && campaign !== "all") {
      conditions.push("c.campaign = ?");
      params.push(campaign);
    }

    // Category filter
    if (category && category !== "all") {
      conditions.push("c.category = ?");
      params.push(category);
    }

    // Sub-category filter (e.g. Male / Female)
    if (sub_category && sub_category !== "all") {
      conditions.push("c.sub_category = ?");
      params.push(sub_category);
    }

    // Role-based visibility:
    const isCaller = !req.user || (req.user.role !== "admin" && req.user.role !== "superadmin");
    
    if (isCaller) {
      // Calling employee can ONLY view leads assigned to their account
      conditions.push("c.assigned_to = ?");
      params.push(req.user.id);
    } else if (assigned_to !== undefined && assigned_to !== "" && assigned_to !== "all") {
      if (assigned_to === "unassigned") {
        conditions.push("(c.assigned_to IS NULL OR c.assigned_to = 0)");
      } else if (assigned_to === "assigned") {
        conditions.push("(c.assigned_to IS NOT NULL AND c.assigned_to > 0)");
      } else {
        const callerIdNum = parseInt(assigned_to, 10);
        if (call_status === "total_dialed" || call_status === "dialed" || call_status === "dailed" || call_status === "all_completed") {
          conditions.push("EXISTS (SELECT 1 FROM call_logs l WHERE l.lead_id = c.id AND l.caller_id = ? AND l.call_status != 'pending' AND l.call_status IS NOT NULL AND l.call_status != '')");
          params.push(callerIdNum);
        } else {
          conditions.push("c.assigned_to = ?");
          params.push(callerIdNum);
        }
      }
    }

    // Call status filter
    if (call_status && call_status !== "all") {
      if (call_status === "pending") {
        conditions.push("(c.call_status = 'pending' OR c.call_status IS NULL OR c.call_status = '')");
      } else if (call_status === "all_completed" || call_status === "total_dialed") {
        if (!assigned_to || assigned_to === "all" || assigned_to === "assigned" || assigned_to === "unassigned") {
          conditions.push("(c.call_status != 'pending' AND c.call_status IS NOT NULL AND c.call_status != '')");
        }
      } else if (call_status === "completed_wished") {
        conditions.push("(c.call_status = 'completed' OR c.call_status = 'called' OR c.call_status = 'resolved' OR c.call_status = 'birthday_wished' OR c.call_status = 'incoming_call')");
      } else if (call_status === "completed") {
        conditions.push("(c.call_status = 'completed' OR c.call_status = 'called' OR c.call_status = 'resolved' OR c.call_status = 'incoming_call')");
      } else if (call_status === "birthday_wished") {
        conditions.push("c.call_status = 'birthday_wished'");
      } else if (call_status === "incoming_call") {
        conditions.push("c.call_status = 'incoming_call'");
      } else if (call_status === "callback") {
        conditions.push("c.call_status = 'callback'");
      } else if (call_status === "unreachable" || call_status === "all_not_reachable") {
        conditions.push("(c.call_status = 'not_reachable' OR c.call_status = 'busy' OR c.call_status = 'switch_off' OR c.call_status = 'not_answered' OR c.call_status = 'wrong_number' OR c.call_status = 'invalid_number')");
      } else if (call_status === "not_reachable") {
        conditions.push("c.call_status = 'not_reachable'");
      } else if (call_status === "busy") {
        conditions.push("c.call_status = 'busy'");
      } else if (call_status === "switch_off") {
        conditions.push("c.call_status = 'switch_off'");
      } else if (call_status === "not_answered") {
        conditions.push("c.call_status = 'not_answered'");
      } else if (call_status === "wrong_number" || call_status === "invalid_number") {
        conditions.push("(c.call_status = 'wrong_number' OR c.call_status = 'invalid_number')");
      } else if (call_status === "dialed" || call_status === "dailed" || call_status === "dialed_call" || call_status === "dialed_calls") {
        conditions.push("(c.call_status IN ('dialed', 'dailed', 'dialed_call', 'dialed_calls'))");
      } else {
        conditions.push("c.call_status = ?");
        params.push(call_status);
      }
    }

    // Birthday Filter
    if (birthday_filter) {
      if (birthday_filter === "today") {
        conditions.push("c.dob_month = MONTH(NOW()) AND c.dob_day = DAY(NOW())");
      } else if (birthday_filter === "this_month") {
        conditions.push("c.dob_month = MONTH(NOW())");
      } else if (birthday_filter === "blank" || birthday_filter === "no_dob") {
        conditions.push("(c.dob IS NULL OR c.dob = '' OR c.dob_month IS NULL)");
      } else if (birthday_filter === "unblank" || birthday_filter === "not_blank" || birthday_filter === "has_dob") {
        conditions.push("(c.dob IS NOT NULL AND c.dob != '' AND c.dob_month IS NOT NULL)");
      } else if (birthday_filter.startsWith("month_")) {
        const monthNum = parseInt(birthday_filter.replace("month_", ""), 10);
        if (monthNum >= 1 && monthNum <= 12) {
          conditions.push("c.dob_month = ?");
          params.push(monthNum);
        }
      }
    }

    // Call Date / Activity Date filter (Today, Yesterday, Custom date)
    if (date_filter && date_filter !== "all") {
      if (date_field === "created") {
        if (date_filter === "today" || date_filter === "todays") {
          conditions.push("DATE(c.created_at) = CURDATE()");
        } else if (date_filter === "yesterday" || date_filter === "yestordays" || date_filter === "yesterdays") {
          conditions.push("DATE(c.created_at) = DATE_SUB(CURDATE(), INTERVAL 1 DAY)");
        } else if (date_filter === "custom") {
          if (start_date && end_date) {
            conditions.push("DATE(c.created_at) BETWEEN ? AND ?");
            params.push(start_date, end_date);
          } else if (start_date) {
            conditions.push("DATE(c.created_at) = ?");
            params.push(start_date);
          } else if (end_date) {
            conditions.push("DATE(c.created_at) = ?");
            params.push(end_date);
          }
        }
      } else {
        // Default: date_field === "called"
        if (call_status === "pending") {
          // For pending calls, they haven't been called yet (called_at is NULL).
          // Filter by leads present till today / target date!
          if (date_filter === "today" || date_filter === "todays") {
            conditions.push("DATE(c.created_at) <= CURDATE()");
          } else if (date_filter === "yesterday" || date_filter === "yestordays" || date_filter === "yesterdays") {
            conditions.push("DATE(c.created_at) <= DATE_SUB(CURDATE(), INTERVAL 1 DAY)");
          } else if (date_filter === "custom") {
            if (end_date) {
              conditions.push("DATE(c.created_at) <= ?");
              params.push(end_date);
            } else if (start_date) {
              conditions.push("DATE(c.created_at) <= ?");
              params.push(start_date);
            }
          }
        } else if (call_status && call_status !== "all") {
          // Dialed/connected status: filter by call date (called_at)
          if (date_filter === "today" || date_filter === "todays") {
            conditions.push("DATE(c.called_at) = CURDATE()");
          } else if (date_filter === "yesterday" || date_filter === "yestordays" || date_filter === "yesterdays") {
            conditions.push("DATE(c.called_at) = DATE_SUB(CURDATE(), INTERVAL 1 DAY)");
          } else if (date_filter === "custom") {
            if (start_date && end_date) {
              conditions.push("DATE(c.called_at) BETWEEN ? AND ?");
              params.push(start_date, end_date);
            } else if (start_date) {
              conditions.push("DATE(c.called_at) = ?");
              params.push(start_date);
            } else if (end_date) {
              conditions.push("DATE(c.called_at) = ?");
              params.push(end_date);
            }
          }
        } else {
          // All statuses: include calls dialed on that date + pending leads present till that date
          if (date_filter === "today" || date_filter === "todays") {
            conditions.push("(((c.call_status != 'pending' AND c.call_status IS NOT NULL AND c.call_status != '') AND DATE(c.called_at) = CURDATE()) OR ((c.call_status = 'pending' OR c.call_status IS NULL OR c.call_status = '') AND DATE(c.created_at) <= CURDATE()))");
          } else if (date_filter === "yesterday" || date_filter === "yestordays" || date_filter === "yesterdays") {
            conditions.push("(((c.call_status != 'pending' AND c.call_status IS NOT NULL AND c.call_status != '') AND DATE(c.called_at) = DATE_SUB(CURDATE(), INTERVAL 1 DAY)) OR ((c.call_status = 'pending' OR c.call_status IS NULL OR c.call_status = '') AND DATE(c.created_at) <= DATE_SUB(CURDATE(), INTERVAL 1 DAY)))");
          } else if (date_filter === "custom") {
            if (start_date && end_date) {
              conditions.push("(((c.call_status != 'pending' AND c.call_status IS NOT NULL AND c.call_status != '') AND DATE(c.called_at) BETWEEN ? AND ?) OR ((c.call_status = 'pending' OR c.call_status IS NULL OR c.call_status = '') AND DATE(c.created_at) <= ?))");
              params.push(start_date, end_date, end_date);
            } else if (start_date) {
              conditions.push("(((c.call_status != 'pending' AND c.call_status IS NOT NULL AND c.call_status != '') AND DATE(c.called_at) = ?) OR ((c.call_status = 'pending' OR c.call_status IS NULL OR c.call_status = '') AND DATE(c.created_at) <= ?))");
              params.push(start_date, start_date);
            } else if (end_date) {
              conditions.push("(((c.call_status != 'pending' AND c.call_status IS NOT NULL AND c.call_status != '') AND DATE(c.called_at) = ?) OR ((c.call_status = 'pending' OR c.call_status IS NULL OR c.call_status = '') AND DATE(c.created_at) <= ?))");
              params.push(end_date, end_date);
            }
          }
        }
      }
    }

    // Text search
    if (search && search.trim()) {
      const q = `%${search.trim()}%`;
      conditions.push("(c.name LIKE ? OR c.phone LIKE ? OR c.visitor_id LIKE ? OR c.address LIKE ? OR c.purpose LIKE ? OR c.excel_remarks LIKE ? OR c.call_notes LIKE ? OR c.sub_category LIKE ?)");
      params.push(q, q, q, q, q, q, q, q);
    }

    const whereClause = conditions.length > 0 ? " WHERE " + conditions.join(" AND ") : "";

    // Count total
    const countSql = `SELECT COUNT(*) as total FROM calling_leads c${whereClause}`;
    const countResult = await queryPromise(countSql, params);
    const total = countResult[0]?.total || 0;

    // Fetch records
    const safeSort = ["id", "name", "phone", "dob_month", "dob_day", "called_at", "created_at"].includes(sort_by) ? sort_by : "id";
    const safeOrder = sort_order && sort_order.toUpperCase() === "DESC" ? "DESC" : "ASC";

    const dataSql = `
      SELECT 
        c.*,
        a.username AS assigned_username,
        a.name AS assigned_name,
        a.phone AS assigned_phone
      FROM calling_leads c
      LEFT JOIN admins a ON c.assigned_to = a.id
      ${whereClause}
      ORDER BY c.${safeSort} ${safeOrder}
      LIMIT ? OFFSET ?
    `;

    const leads = await queryPromise(dataSql, [...params, limitNum, offset]);

    res.json({
      leads,
      pagination: {
        total,
        page: pageNum,
        limit: limitNum,
        totalPages: Math.ceil(total / limitNum)
      }
    });
  } catch (err) {
    console.error("Error in getLeads:", err);
    res.status(500).json({ error: err.message });
  }
};

// GET DISTINCT CATEGORIES (With Sub-categories breakdown, scoped according to assigned leads & campaign)
exports.getCategories = async (req, res) => {
  try {
    const isCaller = !req.user || (req.user.role !== "admin" && req.user.role !== "superadmin");
    const assignedParam = req.query.assigned_to || req.query.assigned || req.query.caller_id;
    const { campaign } = req.query;

    let whereConditions = ["category IS NOT NULL", "category != ''"];
    const params = [];

    // Campaign filter
    if (campaign && campaign !== "all") {
      whereConditions.push("campaign = ?");
      params.push(campaign);
    }

    if (isCaller) {
      whereConditions.push("assigned_to = ?");
      params.push(req.user.id);
    } else if (assignedParam && assignedParam !== "all" && assignedParam !== "assigned" && assignedParam !== "unassigned") {
      whereConditions.push("assigned_to = ?");
      params.push(parseInt(assignedParam, 10));
    }

    const whereClause = " WHERE " + whereConditions.join(" AND ");

    const [rows, subRows] = await Promise.all([
      queryPromise(`
        SELECT 
          category, 
          COUNT(*) as total_count,
          SUM(CASE WHEN call_status = 'pending' OR call_status IS NULL THEN 1 ELSE 0 END) as pending_count,
          SUM(CASE WHEN call_status != 'pending' AND call_status IS NOT NULL THEN 1 ELSE 0 END) as completed_count,
          SUM(CASE WHEN assigned_to IS NOT NULL AND assigned_to != 0 THEN 1 ELSE 0 END) as assigned_count,
          SUM(CASE WHEN assigned_to IS NULL OR assigned_to = 0 THEN 1 ELSE 0 END) as unassigned_count
        FROM calling_leads 
        ${whereClause}
        GROUP BY category
        ORDER BY MIN(id) ASC
      `, params),

      queryPromise(`
        SELECT 
          category, 
          sub_category, 
          COUNT(*) as count
        FROM calling_leads
        ${whereClause} AND sub_category IS NOT NULL AND sub_category != ''
        GROUP BY category, sub_category
        ORDER BY MIN(id) ASC
      `, params)
    ]);

    const subMap = {};
    for (const s of subRows) {
      if (!subMap[s.category]) subMap[s.category] = [];
      subMap[s.category].push({ sub_category: s.sub_category, count: s.count });
    }

    const result = rows.map(r => ({
      ...r,
      sub_categories: subMap[r.category] || []
    }));

    res.json(result);
  } catch (err) {
    console.error("Error in getCategories:", err);
    res.status(500).json({ error: err.message });
  }
};

// GET CALLING METRICS / STATS
exports.getCallingStats = async (req, res) => {
  try {
    const {
      campaign,
      category,
      sub_category,
      assigned_to,
      date_filter,
      start_date,
      end_date,
      date_field = "called"
    } = req.query;
    const isCaller = !req.user || (req.user.role !== "admin" && req.user.role !== "superadmin");
    
    // 1. Base conditions for Category & Grand totals (NEVER filtered by assigned_to or sub_category for Admin)
    const baseCatConditions = [];
    const baseCatParams = [];
    if (campaign && campaign !== "all") {
      baseCatConditions.push("campaign = ?");
      baseCatParams.push(campaign);
    }
    if (category && category !== "all") {
      baseCatConditions.push("category = ?");
      baseCatParams.push(category);
    }
    if (isCaller) {
      baseCatConditions.push("assigned_to = ?");
      baseCatParams.push(req.user.id);
    }
    const baseCatWhere = baseCatConditions.length > 0 ? " WHERE " + baseCatConditions.join(" AND ") : "";

    // 2. Grand total conditions (Campaign wide, NEVER filtered by category or assigned_to for Admin)
    const grandWhere = [];
    const grandTotalParams = [];
    if (campaign && campaign !== "all") {
      grandWhere.push("campaign = ?");
      grandTotalParams.push(campaign);
    }
    if (isCaller) {
      grandWhere.push("assigned_to = ?");
      grandTotalParams.push(req.user.id);
    }
    const grandWhereClause = grandWhere.length > 0 ? " WHERE " + grandWhere.join(" AND ") : "";
    const grandTotalSql = `(SELECT COUNT(*) FROM calling_leads${grandWhereClause}) as grand_total`;

    // 3. Filtered conditions for leads breakdown (WITH assigned_to, sub_category, date_filter)
    const conditions = [...baseCatConditions];
    const params = [...baseCatParams];
    if (!isCaller && assigned_to !== undefined && assigned_to !== "" && assigned_to !== "all") {
      if (assigned_to === "unassigned") {
        conditions.push("(assigned_to IS NULL OR assigned_to = 0)");
      } else if (assigned_to === "assigned") {
        conditions.push("(assigned_to IS NOT NULL AND assigned_to > 0)");
      } else {
        conditions.push("assigned_to = ?");
        params.push(parseInt(assigned_to, 10));
      }
    }
    if (sub_category && sub_category !== "all") {
      conditions.push("sub_category = ?");
      params.push(sub_category);
    }

    // Call Date / Activity Date filter (today, yesterday, custom)
    if (date_filter && date_filter !== "all") {
      if (date_field === "created") {
        if (date_filter === "today" || date_filter === "todays") {
          conditions.push("DATE(created_at) = CURDATE()");
        } else if (date_filter === "yesterday" || date_filter === "yestordays" || date_filter === "yesterdays") {
          conditions.push("DATE(created_at) = DATE_SUB(CURDATE(), INTERVAL 1 DAY)");
        } else if (date_filter === "custom") {
          if (start_date && end_date) {
            conditions.push("DATE(created_at) BETWEEN ? AND ?");
            params.push(start_date, end_date);
          } else if (start_date) {
            conditions.push("DATE(created_at) = ?");
            params.push(start_date);
          } else if (end_date) {
            conditions.push("DATE(created_at) = ?");
            params.push(end_date);
          }
        }
      } else {
        // Default: date_field === "called"
        // Dialed/connected calls match date of call (called_at), while pending calls match uncalled leads present till that date (created_at <= target date)
        if (date_filter === "today" || date_filter === "todays") {
          conditions.push("(((call_status != 'pending' AND call_status IS NOT NULL AND call_status != '') AND DATE(called_at) = CURDATE()) OR ((call_status = 'pending' OR call_status IS NULL OR call_status = '') AND DATE(created_at) <= CURDATE()))");
        } else if (date_filter === "yesterday" || date_filter === "yestordays" || date_filter === "yesterdays") {
          conditions.push("(((call_status != 'pending' AND call_status IS NOT NULL AND call_status != '') AND DATE(called_at) = DATE_SUB(CURDATE(), INTERVAL 1 DAY)) OR ((call_status = 'pending' OR call_status IS NULL OR call_status = '') AND DATE(created_at) <= DATE_SUB(CURDATE(), INTERVAL 1 DAY)))");
        } else if (date_filter === "custom") {
          if (start_date && end_date) {
            conditions.push("(((call_status != 'pending' AND call_status IS NOT NULL AND call_status != '') AND DATE(called_at) BETWEEN ? AND ?) OR ((call_status = 'pending' OR call_status IS NULL OR call_status = '') AND DATE(created_at) <= ?))");
            params.push(start_date, end_date, end_date);
          } else if (start_date) {
            conditions.push("(((call_status != 'pending' AND call_status IS NOT NULL AND call_status != '') AND DATE(called_at) = ?) OR ((call_status = 'pending' OR call_status IS NULL OR call_status = '') AND DATE(created_at) <= ?))");
            params.push(start_date, start_date);
          } else if (end_date) {
            conditions.push("(((call_status != 'pending' AND call_status IS NOT NULL AND call_status != '') AND DATE(called_at) = ?) OR ((call_status = 'pending' OR call_status IS NULL OR call_status = '') AND DATE(created_at) <= ?))");
            params.push(end_date, end_date);
          }
        }
      }
    }
    const whereCat = conditions.length > 0 ? " WHERE " + conditions.join(" AND ") : "";

    const [generalStats, catSubStats, birthdayStats, callerBreakdown, callerHistoryBreakdown, callerCategoryBreakdown, allCategoriesRows] = await Promise.all([
      queryPromise(`
        SELECT 
          COUNT(*) as total,
          SUM(CASE WHEN call_status = 'pending' OR call_status IS NULL OR call_status = '' THEN 1 ELSE 0 END) as pending,
          SUM(CASE WHEN call_status = 'completed' OR call_status = 'called' OR call_status = 'resolved' THEN 1 ELSE 0 END) as completed,
          SUM(CASE WHEN call_status = 'interested' THEN 1 ELSE 0 END) as interested,
          SUM(CASE WHEN call_status = 'not_interested' THEN 1 ELSE 0 END) as not_interested,
          SUM(CASE WHEN call_status = 'coming' THEN 1 ELSE 0 END) as coming,
          SUM(CASE WHEN call_status = 'not_coming' THEN 1 ELSE 0 END) as not_coming,
          SUM(CASE WHEN call_status = 'coming' THEN 1 ELSE 0 END) as coming,
          SUM(CASE WHEN call_status = 'not_coming' THEN 1 ELSE 0 END) as not_coming,
          SUM(CASE WHEN call_status = 'called' THEN 1 ELSE 0 END) as called,
          SUM(CASE WHEN call_status = 'birthday_wished' THEN 1 ELSE 0 END) as birthday_wished,
          SUM(CASE WHEN call_status = 'not_reachable' THEN 1 ELSE 0 END) as not_reachable,
          SUM(CASE WHEN call_status = 'busy' THEN 1 ELSE 0 END) as busy,
          SUM(CASE WHEN call_status = 'switch_off' THEN 1 ELSE 0 END) as switch_off,
          SUM(CASE WHEN call_status = 'not_answered' THEN 1 ELSE 0 END) as not_answered,
          SUM(CASE WHEN call_status = 'wrong_number' OR call_status = 'invalid_number' THEN 1 ELSE 0 END) as wrong_number,
          SUM(CASE WHEN call_status = 'invalid_number' THEN 1 ELSE 0 END) as invalid_number,
          SUM(CASE WHEN call_status = 'callback' THEN 1 ELSE 0 END) as callback,
          SUM(CASE WHEN call_status = 'resolved' THEN 1 ELSE 0 END) as resolved,
          SUM(CASE WHEN call_status = 'in_progress' THEN 1 ELSE 0 END) as in_progress,
          SUM(CASE WHEN call_status = 'incoming_call' THEN 1 ELSE 0 END) as incoming_call,
          SUM(CASE WHEN call_status IN ('dialed', 'dailed', 'dialed_call', 'dialed_calls') THEN 1 ELSE 0 END) as dialed,
          SUM(CASE WHEN call_status != 'pending' AND call_status IS NOT NULL AND call_status != '' THEN 1 ELSE 0 END) as total_dialed,
          SUM(CASE WHEN assigned_to IS NULL OR assigned_to = 0 THEN 1 ELSE 0 END) as unassigned,
          SUM(CASE WHEN assigned_to IS NOT NULL AND assigned_to > 0 THEN 1 ELSE 0 END) as assigned
        FROM calling_leads ${whereCat}
      `, params),

      // Compute category-wide male, female, total, assigned and unassigned counts so they NEVER drop or change when filtering by assigned_to or sub_category
      queryPromise(`
        SELECT 
          ${grandTotalSql},
          COUNT(*) as category_total,
          SUM(CASE WHEN assigned_to IS NOT NULL AND assigned_to > 0 THEN 1 ELSE 0 END) as total_assigned,
          SUM(CASE WHEN assigned_to IS NULL OR assigned_to = 0 THEN 1 ELSE 0 END) as total_unassigned,
          SUM(CASE WHEN sub_category = 'Male' OR sub_category = 'पुरुष' THEN 1 ELSE 0 END) as male_count,
          SUM(CASE WHEN sub_category = 'Female' OR sub_category = 'महिला' THEN 1 ELSE 0 END) as female_count
        FROM calling_leads ${baseCatWhere}
      `, [...grandTotalParams, ...baseCatParams]),

      queryPromise(`
        SELECT 
          SUM(CASE WHEN dob_month = MONTH(NOW()) AND dob_day = DAY(NOW()) THEN 1 ELSE 0 END) as today_birthdays,
          SUM(CASE WHEN dob_month = MONTH(NOW()) THEN 1 ELSE 0 END) as this_month_birthdays,
          SUM(CASE WHEN dob IS NULL OR dob = '' OR dob_month IS NULL THEN 1 ELSE 0 END) as blank_dob,
          SUM(CASE WHEN dob IS NOT NULL AND dob != '' AND dob_month IS NOT NULL THEN 1 ELSE 0 END) as unblank_dob,
          SUM(CASE WHEN dob_month = 1 THEN 1 ELSE 0 END) as month_1,
          SUM(CASE WHEN dob_month = 2 THEN 1 ELSE 0 END) as month_2,
          SUM(CASE WHEN dob_month = 3 THEN 1 ELSE 0 END) as month_3,
          SUM(CASE WHEN dob_month = 4 THEN 1 ELSE 0 END) as month_4,
          SUM(CASE WHEN dob_month = 5 THEN 1 ELSE 0 END) as month_5,
          SUM(CASE WHEN dob_month = 6 THEN 1 ELSE 0 END) as month_6,
          SUM(CASE WHEN dob_month = 7 THEN 1 ELSE 0 END) as month_7,
          SUM(CASE WHEN dob_month = 8 THEN 1 ELSE 0 END) as month_8,
          SUM(CASE WHEN dob_month = 9 THEN 1 ELSE 0 END) as month_9,
          SUM(CASE WHEN dob_month = 10 THEN 1 ELSE 0 END) as month_10,
          SUM(CASE WHEN dob_month = 11 THEN 1 ELSE 0 END) as month_11,
          SUM(CASE WHEN dob_month = 12 THEN 1 ELSE 0 END) as month_12
        FROM calling_leads ${whereCat}
      `, params),

      queryPromise(`
        SELECT 
          a.id as caller_id,
          a.username,
          a.name,
          a.phone,
          a.role,
          a.status,
          COUNT(c.id) as assigned_count,
          SUM(CASE WHEN c.call_status != 'pending' AND c.call_status IS NOT NULL AND c.call_status != '' THEN 1 ELSE 0 END) as assigned_dialed_count,
          SUM(CASE WHEN c.call_status = 'completed' OR c.call_status = 'called' OR c.call_status = 'resolved' THEN 1 ELSE 0 END) as assigned_completed_count,
          SUM(CASE WHEN c.call_status = 'completed' OR c.call_status = 'called' OR c.call_status = 'resolved' THEN 1 ELSE 0 END) as completed_count,
          SUM(CASE WHEN c.call_status = 'interested' THEN 1 ELSE 0 END) as interested_count,
          SUM(CASE WHEN c.call_status = 'not_interested' THEN 1 ELSE 0 END) as not_interested_count,
          SUM(CASE WHEN c.call_status = 'coming' THEN 1 ELSE 0 END) as coming_count,
          SUM(CASE WHEN c.call_status = 'not_coming' THEN 1 ELSE 0 END) as not_coming_count,
          SUM(CASE WHEN c.call_status = 'coming' THEN 1 ELSE 0 END) as coming_count,
          SUM(CASE WHEN c.call_status = 'not_coming' THEN 1 ELSE 0 END) as not_coming_count,
          SUM(CASE WHEN c.call_status != 'pending' AND c.call_status IS NOT NULL AND c.call_status != '' THEN 1 ELSE 0 END) as total_dialed_count,
          SUM(CASE WHEN c.id IS NOT NULL AND (c.call_status = 'pending' OR c.call_status IS NULL OR c.call_status = '') THEN 1 ELSE 0 END) as pending_count,
          SUM(CASE WHEN c.call_status = 'birthday_wished' THEN 1 ELSE 0 END) as birthday_wished_count,
          SUM(CASE WHEN c.call_status = 'called' THEN 1 ELSE 0 END) as called_count,
          SUM(CASE WHEN c.call_status = 'not_reachable' THEN 1 ELSE 0 END) as not_reachable_count,
          SUM(CASE WHEN c.call_status = 'busy' THEN 1 ELSE 0 END) as busy_count,
          SUM(CASE WHEN c.call_status = 'switch_off' THEN 1 ELSE 0 END) as switch_off_count,
          SUM(CASE WHEN c.call_status = 'not_answered' THEN 1 ELSE 0 END) as not_answered_count,
          SUM(CASE WHEN c.call_status = 'wrong_number' OR c.call_status = 'invalid_number' THEN 1 ELSE 0 END) as wrong_number_count,
          SUM(CASE WHEN c.call_status = 'invalid_number' THEN 1 ELSE 0 END) as invalid_count,
          SUM(CASE WHEN c.call_status = 'callback' THEN 1 ELSE 0 END) as callback_count,
          SUM(CASE WHEN c.call_status = 'in_progress' THEN 1 ELSE 0 END) as in_progress_count,
          SUM(CASE WHEN c.call_status = 'incoming_call' THEN 1 ELSE 0 END) as incoming_call_count,
          SUM(CASE WHEN c.call_status = 'resolved' THEN 1 ELSE 0 END) as resolved_count,
          SUM(CASE WHEN c.call_status IN ('dialed', 'dailed', 'dialed_call', 'dialed_calls') THEN 1 ELSE 0 END) as dialed_count,
          MAX(c.called_at) as last_called_at
        FROM admins a
        LEFT JOIN calling_leads c ON c.assigned_to = a.id ${campaign && campaign !== 'all' ? 'AND c.campaign = ?' : ''} ${category && category !== 'all' ? 'AND c.category = ?' : ''} ${sub_category && sub_category !== 'all' ? 'AND c.sub_category = ?' : ''}
        WHERE (a.role = 'employee' OR a.role = 'caller' OR a.role = 'admin') AND (a.isDelete = 0 OR a.isDelete IS NULL) AND (a.isDeleted = 0 OR a.isDeleted IS NULL)
        GROUP BY a.id, a.username, a.name
        ORDER BY assigned_count DESC
      `, [
        ...(campaign && campaign !== 'all' ? [campaign] : []),
        ...(category && category !== 'all' ? [category] : []),
        ...(sub_category && sub_category !== 'all' ? [sub_category] : [])
      ]),

      // 5. Caller actual call history breakdown from call_logs (unique leads dialed by each employee, never counted double)
      queryPromise(`
        SELECT 
          l.caller_id,
          COUNT(DISTINCT l.lead_id) as history_dialed_count,
          COUNT(DISTINCT l.lead_id) as unique_dialed_count,
          COUNT(DISTINCT CASE WHEN l.call_status = 'completed' OR l.call_status = 'called' OR l.call_status = 'resolved' THEN l.lead_id END) as history_completed_count,
          COUNT(DISTINCT CASE WHEN l.call_status = 'interested' THEN l.lead_id END) as history_interested_count,
          COUNT(DISTINCT CASE WHEN l.call_status = 'not_interested' THEN l.lead_id END) as history_not_interested_count,
          COUNT(DISTINCT CASE WHEN l.call_status = 'coming' THEN l.lead_id END) as history_coming_count,
          COUNT(DISTINCT CASE WHEN l.call_status = 'not_coming' THEN l.lead_id END) as history_not_coming_count,
          COUNT(DISTINCT CASE WHEN l.call_status = 'coming' THEN l.lead_id END) as history_coming_count,
          COUNT(DISTINCT CASE WHEN l.call_status = 'not_coming' THEN l.lead_id END) as history_not_coming_count,
          COUNT(DISTINCT CASE WHEN l.call_status = 'not_reachable' THEN l.lead_id END) as history_not_reachable_count,
          COUNT(DISTINCT CASE WHEN l.call_status = 'busy' THEN l.lead_id END) as history_busy_count,
          COUNT(DISTINCT CASE WHEN l.call_status = 'switch_off' THEN l.lead_id END) as history_switch_off_count,
          COUNT(DISTINCT CASE WHEN l.call_status = 'not_answered' THEN l.lead_id END) as history_not_answered_count,
          COUNT(DISTINCT CASE WHEN l.call_status = 'wrong_number' OR l.call_status = 'invalid_number' THEN l.lead_id END) as history_wrong_number_count,
          COUNT(DISTINCT CASE WHEN l.call_status = 'callback' THEN l.lead_id END) as history_callback_count,
          MAX(l.created_at) as history_last_called_at
        FROM call_logs l
        ${(campaign && campaign !== 'all') || (category && category !== 'all') || (sub_category && sub_category !== 'all') ? 'JOIN calling_leads c ON l.lead_id = c.id' : ''}
        WHERE l.call_status != 'pending' AND l.call_status IS NOT NULL AND l.call_status != ''
        ${campaign && campaign !== 'all' ? 'AND c.campaign = ?' : ''}
        ${category && category !== 'all' ? 'AND c.category = ?' : ''}
        ${sub_category && sub_category !== 'all' ? 'AND c.sub_category = ?' : ''}
        GROUP BY l.caller_id
      `, [
        ...(campaign && campaign !== 'all' ? [campaign] : []),
        ...(category && category !== 'all' ? [category] : []),
        ...(sub_category && sub_category !== 'all' ? [sub_category] : [])
      ]),

      // 6. Caller category breakdown from call_logs (unique leads called by each employee per category)
      queryPromise(`
        SELECT 
          l.caller_id,
          c.category,
          COUNT(DISTINCT l.lead_id) as dialed_count
        FROM call_logs l
        JOIN calling_leads c ON l.lead_id = c.id
        WHERE l.call_status != 'pending' AND l.call_status IS NOT NULL AND l.call_status != ''
        ${campaign && campaign !== 'all' ? 'AND c.campaign = ?' : ''}
        ${category && category !== 'all' ? 'AND c.category = ?' : ''}
        ${sub_category && sub_category !== 'all' ? 'AND c.sub_category = ?' : ''}
        GROUP BY l.caller_id, c.category
      `, [
        ...(campaign && campaign !== 'all' ? [campaign] : []),
        ...(category && category !== 'all' ? [category] : []),
        ...(sub_category && sub_category !== 'all' ? [sub_category] : [])
      ]),

      // 7. All distinct categories in database/campaign
      queryPromise(`
        SELECT category, COUNT(*) as lead_count
        FROM calling_leads
        WHERE category IS NOT NULL AND category != ''
        ${campaign && campaign !== 'all' ? 'AND campaign = ?' : ''}
        GROUP BY category
        ORDER BY MIN(id) ASC
      `, [
        ...(campaign && campaign !== 'all' ? [campaign] : [])
      ])
    ]);

    const rawMetrics = generalStats[0] || {};
    const normalizedMetrics = {};
    for (const [k, v] of Object.entries(rawMetrics)) {
      normalizedMetrics[k] = v !== null && v !== undefined && !isNaN(Number(v)) ? Number(v) : v;
    }
    normalizedMetrics.grand_total = Number(catSubStats[0]?.grand_total || 0);
    normalizedMetrics.category_total = catSubStats[0]?.category_total !== undefined ? Number(catSubStats[0].category_total) : (normalizedMetrics.total || 0);
    normalizedMetrics.assigned = catSubStats[0]?.total_assigned !== undefined ? Number(catSubStats[0].total_assigned) : Number(rawMetrics.assigned || 0);
    normalizedMetrics.unassigned = catSubStats[0]?.total_unassigned !== undefined ? Number(catSubStats[0].total_unassigned) : Number(rawMetrics.unassigned || 0);
    normalizedMetrics.male_count = Number(catSubStats[0]?.male_count || 0);
    normalizedMetrics.female_count = Number(catSubStats[0]?.female_count || 0);

    const rawBirthdays = birthdayStats[0] || {};
    const normalizedBirthdays = {};
    for (const [k, v] of Object.entries(rawBirthdays)) {
      normalizedBirthdays[k] = v !== null && v !== undefined && !isNaN(Number(v)) ? Number(v) : v;
    }

    const historyStatsMap = {};
    (callerHistoryBreakdown || []).forEach(h => {
      if (h.caller_id) {
        historyStatsMap[h.caller_id] = h;
      }
    });

    const callerCategoryMap = {};
    const callerCategoryBreakdownMap = {};
    const allCategoriesList = (allCategoriesRows || []).map(r => r.category).filter(Boolean);

    (callerCategoryBreakdown || []).forEach(row => {
      const cId = row.caller_id;
      if (!cId) return;
      if (!callerCategoryMap[cId]) {
        callerCategoryMap[cId] = {};
        callerCategoryBreakdownMap[cId] = [];
      }
      const count = Number(row.dialed_count) || 0;
      callerCategoryMap[cId][row.category] = count;
      callerCategoryBreakdownMap[cId].push({
        category: row.category,
        dialed_count: count
      });
    });

    const normalizedCallers = (callerBreakdown || []).map(c => {
      const norm = { ...c };
      for (const [k, v] of Object.entries(c)) {
        if (k.endsWith('_count') || k === 'assigned_count') {
          norm[k] = Number(v) || 0;
        }
      }

      norm.assigned_count = Number(c.assigned_count) || 0;
      norm.assigned_dialed_count = Number(c.assigned_dialed_count) || Math.max(0, norm.assigned_count - (Number(c.pending_count) || 0));
      norm.assigned_completed_count = Number(c.assigned_completed_count) || 0;
      norm.pending_count = Number(c.pending_count) || 0;

      const hist = historyStatsMap[c.caller_id];
      const histUnique = Number(hist?.unique_dialed_count) || 0;
      norm.history_dialed_count = histUnique;
      norm.unique_dialed_count = histUnique;

      // Count actual unique calls dialed by employee in call_logs history:
      if (histUnique > 0) {
        norm.total_dialed_count = histUnique;
        if (hist.history_completed_count !== undefined) norm.completed_count = Number(hist.history_completed_count) || 0;
        if (hist.history_interested_count !== undefined) norm.interested_count = Number(hist.history_interested_count) || 0;
        if (hist.history_not_interested_count !== undefined) norm.not_interested_count = Number(hist.history_not_interested_count) || 0;
        if (hist.history_coming_count !== undefined) norm.coming_count = Number(hist.history_coming_count) || 0;
        if (hist.history_not_coming_count !== undefined) norm.not_coming_count = Number(hist.history_not_coming_count) || 0;
        if (hist.history_coming_count !== undefined) norm.coming_count = Number(hist.history_coming_count) || 0;
        if (hist.history_not_coming_count !== undefined) norm.not_coming_count = Number(hist.history_not_coming_count) || 0;
        if (hist.history_not_reachable_count !== undefined) norm.not_reachable_count = Number(hist.history_not_reachable_count) || 0;
        if (hist.history_busy_count !== undefined) norm.busy_count = Number(hist.history_busy_count) || 0;
        if (hist.history_switch_off_count !== undefined) norm.switch_off_count = Number(hist.history_switch_off_count) || 0;
        if (hist.history_not_answered_count !== undefined) norm.not_answered_count = Number(hist.history_not_answered_count) || 0;
        if (hist.history_wrong_number_count !== undefined) norm.wrong_number_count = Number(hist.history_wrong_number_count) || 0;
        if (hist.history_callback_count !== undefined) norm.callback_count = Number(hist.history_callback_count) || 0;
        if (hist.history_last_called_at) norm.last_called_at = hist.history_last_called_at;
      }

      norm.category_dialed = callerCategoryMap[c.caller_id] || {};
      norm.category_breakdown = callerCategoryBreakdownMap[c.caller_id] || [];

      return norm;
    });

    normalizedMetrics.all_categories = allCategoriesList;
    normalizedMetrics.total_history_dialed = Object.values(historyStatsMap).reduce((sum, h) => sum + (Number(h.unique_dialed_count) || 0), 0);
    normalizedMetrics.total_history_unique = Object.values(historyStatsMap).reduce((sum, h) => sum + (Number(h.unique_dialed_count) || 0), 0);

    // 5. Hourly dialed calls breakdown (for Today or selected date filter)
    let hourlyBreakdown = [];
    let totalDialedToday = 0;
    let peakHour = null;
    let maxDialedInHour = -1;
    const currentHour = new Date().getHours();

    try {
      const hourlyConditions = [
        "called_at IS NOT NULL",
        "(call_status != 'pending' AND call_status IS NOT NULL AND call_status != '')"
      ];
      const hourlyParams = [];

      if (date_filter === "yesterday" || date_filter === "yestordays" || date_filter === "yesterdays") {
        hourlyConditions.push("DATE(called_at) = DATE_SUB(CURDATE(), INTERVAL 1 DAY)");
      } else if (date_filter === "custom" && start_date && end_date) {
        hourlyConditions.push("DATE(called_at) BETWEEN ? AND ?");
        hourlyParams.push(start_date, end_date);
      } else if (date_filter === "custom" && start_date) {
        hourlyConditions.push("DATE(called_at) = ?");
        hourlyParams.push(start_date);
      } else {
        // Default: Today's hourly calls (date_filter === "today" or "all")
        hourlyConditions.push("DATE(called_at) = CURDATE()");
      }

      if (campaign && campaign !== "all") {
        hourlyConditions.push("campaign = ?");
        hourlyParams.push(campaign);
      }
      if (category && category !== "all") {
        hourlyConditions.push("category = ?");
        hourlyParams.push(category);
      }
      if (sub_category && sub_category !== "all") {
        hourlyConditions.push("sub_category = ?");
        hourlyParams.push(sub_category);
      }
      if (isCaller) {
        hourlyConditions.push("assigned_to = ?");
        hourlyParams.push(req.user.id);
      } else if (assigned_to !== undefined && assigned_to !== "" && assigned_to !== "all") {
        if (assigned_to === "unassigned") {
          hourlyConditions.push("(assigned_to IS NULL OR assigned_to = 0)");
        } else if (assigned_to === "assigned") {
          hourlyConditions.push("(assigned_to IS NOT NULL AND assigned_to > 0)");
        } else {
          hourlyConditions.push("assigned_to = ?");
          hourlyParams.push(parseInt(assigned_to, 10));
        }
      }

      const hourlyWhere = " WHERE " + hourlyConditions.join(" AND ");
      const hourlyRows = await queryPromise(`
        SELECT 
          HOUR(called_at) as hour,
          COUNT(*) as total_dialed,
          SUM(CASE WHEN call_status = 'completed' OR call_status = 'called' OR call_status = 'resolved' OR call_status = 'birthday_wished' THEN 1 ELSE 0 END) as completed,
          SUM(CASE WHEN call_status = 'callback' THEN 1 ELSE 0 END) as callback,
          SUM(CASE WHEN call_status = 'not_reachable' OR call_status = 'busy' OR call_status = 'switch_off' OR call_status = 'not_answered' OR call_status = 'wrong_number' OR call_status = 'invalid_number' THEN 1 ELSE 0 END) as unreachable
        FROM calling_leads
        ${hourlyWhere}
        GROUP BY HOUR(called_at)
        ORDER BY hour ASC
      `, hourlyParams);

      const hourlyMap = new Map();
      let minHour = 8;
      let maxHour = 20;

      (hourlyRows || []).forEach(row => {
        const h = Number(row.hour);
        if (!isNaN(h)) {
          if (h < minHour) minHour = Math.max(0, h);
          if (h > maxHour) maxHour = Math.min(23, h);
          hourlyMap.set(h, {
            dialed: Number(row.total_dialed) || 0,
            completed: Number(row.completed) || 0,
            callback: Number(row.callback) || 0,
            unreachable: Number(row.unreachable) || 0
          });
        }
      });

      if (currentHour > maxHour && currentHour <= 23) {
        maxHour = currentHour;
      }

      function formatHourLabel(h) {
        const period = h >= 12 ? 'PM' : 'AM';
        const hour12 = h === 0 ? 12 : h > 12 ? h - 12 : h;
        return `${hour12} ${period}`;
      }

      function formatHourRange(h) {
        const periodStart = h >= 12 ? 'PM' : 'AM';
        const hourStart = h === 0 ? 12 : h > 12 ? h - 12 : h;
        const nextH = (h + 1) % 24;
        const periodEnd = nextH >= 12 ? 'PM' : 'AM';
        const hourEnd = nextH === 0 ? 12 : nextH > 12 ? nextH - 12 : nextH;
        return `${hourStart}:00 ${periodStart} - ${hourEnd}:00 ${periodEnd}`;
      }

      for (let h = minHour; h <= maxHour; h++) {
        const item = hourlyMap.get(h) || { dialed: 0, completed: 0, callback: 0, unreachable: 0 };
        totalDialedToday += item.dialed;
        if (item.dialed > maxDialedInHour && item.dialed > 0) {
          maxDialedInHour = item.dialed;
          peakHour = {
            hour: h,
            label: formatHourLabel(h),
            range: formatHourRange(h),
            count: item.dialed
          };
        }
        hourlyBreakdown.push({
          hour: h,
          label: formatHourLabel(h),
          range: formatHourRange(h),
          dialed: item.dialed,
          completed: item.completed,
          callback: item.callback,
          unreachable: item.unreachable
        });
      }
    } catch (hourlyErr) {
      console.error("Error computing hourly stats:", hourlyErr);
    }

    res.json({
      metrics: normalizedMetrics,
      birthdays: normalizedBirthdays,
      callers: normalizedCallers,
      categories: allCategoriesList,
      hourly: {
        data: hourlyBreakdown,
        summary: {
          total_dialed: totalDialedToday,
          peak_hour: peakHour,
          current_hour: currentHour,
          active_hours_count: hourlyBreakdown.filter(d => d.dialed > 0).length,
          average_per_active_hour: hourlyBreakdown.filter(d => d.dialed > 0).length > 0
            ? Math.round(totalDialedToday / hourlyBreakdown.filter(d => d.dialed > 0).length)
            : 0
        }
      }
    });
  } catch (err) {
    console.error("Error getting stats:", err);
    res.status(500).json({ error: err.message });
  }
};

// ASSIGN LEADS TO CALLER (Supports bulk assign with campaign, category & sub_category)
exports.assignLeads = async (req, res) => {
  try {
    const { lead_ids, assigned_to, bulk_count, campaign, category, sub_category, filter_status } = req.body;
    const callerId = assigned_to ? parseInt(assigned_to, 10) : null;

    // Option 1: Assign specific selected lead IDs
    if (Array.isArray(lead_ids) && lead_ids.length > 0) {
      const sql = "UPDATE calling_leads SET assigned_to = ? WHERE id IN (?)";
      const result = await queryPromise(sql, [callerId, lead_ids]);
      return res.json({
        message: `Successfully assigned ${result.affectedRows} leads.`,
        assignedCount: result.affectedRows
      });
    }

    // Option 2: Bulk assign next N unassigned leads in a category & sub_category
    if (bulk_count && parseInt(bulk_count, 10) > 0) {
      const count = parseInt(bulk_count, 10);
      let selectSql = "SELECT id FROM calling_leads WHERE (assigned_to IS NULL OR assigned_to = 0)";
      const selectParams = [];

      if (campaign && campaign !== "all") {
        selectSql += " AND campaign = ?";
        selectParams.push(campaign);
      }

      if (category && category !== "all") {
        selectSql += " AND category = ?";
        selectParams.push(category);
      }

      if (sub_category && sub_category !== "all") {
        selectSql += " AND sub_category = ?";
        selectParams.push(sub_category);
      }

      if (filter_status && filter_status !== "all") {
        selectSql += " AND call_status = ?";
        selectParams.push(filter_status);
      }

      selectSql += " ORDER BY id ASC LIMIT ?";
      selectParams.push(count);

      const rowsToAssign = await queryPromise(selectSql, selectParams);
      if (rowsToAssign.length === 0) {
        return res.status(400).json({ message: "No unassigned leads found matching criteria." });
      }

      const ids = rowsToAssign.map(r => r.id);
      const updateSql = "UPDATE calling_leads SET assigned_to = ? WHERE id IN (?)";
      const updateRes = await queryPromise(updateSql, [callerId, ids]);

      return res.json({
        message: `Successfully assigned ${updateRes.affectedRows} leads to caller.`,
        assignedCount: updateRes.affectedRows
      });
    }

    return res.status(400).json({ error: "Please provide either lead_ids array or bulk_count." });
  } catch (err) {
    console.error("Error in assignLeads:", err);
    res.status(500).json({ error: err.message });
  }
};

// UPDATE FULL LEAD DATA (Admin Edit)
exports.updateLead = async (req, res) => {
  try {
    const { id } = req.params;
    const {
      campaign,
      name,
      phone,
      dob,
      category,
      sub_category,
      visitor_id,
      visit_date,
      reference_by,
      purpose,
      address,
      call_status,
      call_notes,
      callback_at,
      assigned_to
    } = req.body;

    const existing = await queryPromise("SELECT id, name, phone, call_status, assigned_to FROM calling_leads WHERE id = ?", [id]);
    if (!existing || existing.length === 0) {
      return res.status(404).json({ error: "Lead not found" });
    }
    const currentLead = existing[0];
    const previousStatus = currentLead.call_status || "pending";
    const statusChanged = Boolean(call_status && call_status !== previousStatus);

    const parsed = parseDob(dob);
    const cleanPhone = normalizePhone(phone);

    const sql = `
      UPDATE calling_leads
      SET 
        campaign = COALESCE(?, campaign),
        name = ?,
        phone = ?,
        dob = ?,
        dob_day = ?,
        dob_month = ?,
        category = COALESCE(?, category),
        sub_category = COALESCE(?, sub_category),
        visitor_id = ?,
        visit_date = ?,
        reference_by = ?,
        purpose = ?,
        address = ?,
        call_status = COALESCE(?, call_status),
        call_notes = ?,
        callback_at = COALESCE(?, callback_at),
        assigned_to = ?,
        ${statusChanged ? (call_status === 'pending' ? 'called_at = NULL,' : 'called_at = NOW(),') : ''}
        updated_at = NOW()
      WHERE id = ?
    `;

    await queryPromise(sql, [
      campaign ? String(campaign).trim() : null,
      name ? String(name).trim() : null,
      cleanPhone || phone,
      parsed.dob || dob || null,
      parsed.dob_day,
      parsed.dob_month,
      category ? String(category).trim() : null,
      sub_category ? String(sub_category).trim() : null,
      visitor_id || null,
      visit_date || null,
      reference_by || null,
      purpose || null,
      address || null,
      call_status || null,
      call_notes !== undefined ? call_notes : null,
      callback_at !== undefined ? callback_at : null,
      assigned_to !== undefined && assigned_to !== "" && assigned_to !== null ? parseInt(assigned_to, 10) : null,
      id
    ]);

    // If status changed or notes updated, insert audit log into call_logs
    if (call_status || call_notes !== undefined) {
      const newStatus = call_status || previousStatus;
      if (statusChanged || call_notes !== undefined) {
        try {
          const callerId = (req.user && req.user.id) || (assigned_to ? parseInt(assigned_to, 10) : currentLead.assigned_to) || null;
          let callerNumber = null;
          let callerName = req.user?.name || req.user?.username || null;
          if (callerId) {
            const callerRows = await queryPromise("SELECT phone, name, username FROM admins WHERE id = ?", [callerId]);
            if (callerRows && callerRows.length > 0) {
              callerNumber = callerRows[0].phone || null;
              callerName = callerRows[0].name || callerRows[0].username || callerName;
            }
          }

          await queryPromise(
            `INSERT INTO call_logs (
              lead_id, caller_id, caller_number, customer_number,
              previous_status, call_status, notes, raw_response, created_at, updated_at
            ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, NOW(), NOW())`,
            [
              id,
              callerId,
              callerNumber,
              cleanPhone || currentLead.phone || "N/A",
              previousStatus,
              newStatus,
              call_notes !== undefined ? call_notes : null,
              JSON.stringify({
                source: "admin_lead_edit",
                admin_id: req.user?.id || null,
                timestamp: new Date().toISOString()
              })
            ]
          );
        } catch (logErr) {
          console.error("Failed to insert call log during updateLead:", logErr);
        }
      }
    }

    res.json({ message: "Lead updated successfully" });
  } catch (err) {
    console.error("Error in updateLead:", err);
    res.status(500).json({ error: err.message });
  }
};

// UPDATE CALL STATUS & NOTES (Logged by Callers / Staff)
exports.updateLeadStatus = async (req, res) => {
  try {
    const { id } = req.params;
    const { call_status, call_notes, callback_at } = req.body;

    if (!call_status) {
      return res.status(400).json({ error: "call_status is required" });
    }

    // 1. Fetch current lead state
    const existing = await queryPromise("SELECT id, name, phone, call_status, assigned_to FROM calling_leads WHERE id = ?", [id]);
    if (!existing || existing.length === 0) {
      return res.status(404).json({ error: "Lead not found" });
    }
    const currentLead = existing[0];
    const previousStatus = currentLead.call_status || "pending";
    const customerNumber = currentLead.phone || "N/A";

    // 2. Determine caller identity
    const callerId = (req.user && req.user.id) || currentLead.assigned_to || null;
    let callerNumber = null;
    let callerName = req.user?.name || req.user?.username || null;
    if (callerId) {
      const callerRows = await queryPromise("SELECT phone, name, username FROM admins WHERE id = ?", [callerId]);
      if (callerRows && callerRows.length > 0) {
        callerNumber = callerRows[0].phone || null;
        callerName = callerRows[0].name || callerRows[0].username || callerName;
      }
    }

    // 3. Update calling_leads
    let sql = "UPDATE calling_leads SET call_status = ?, call_notes = ?";
    if (call_status === "pending") {
      sql += ", called_at = NULL";
    } else {
      sql += ", called_at = NOW()";
    }

    const params = [call_status, call_notes !== undefined ? call_notes : null];

    // If callback status, update callback_at
    if (call_status === "callback") {
      sql += ", callback_at = ?";
      params.push(callback_at || null);
    }

    if (req.user && req.user.id) {
      sql += ", assigned_to = COALESCE(assigned_to, ?)";
      params.push(req.user.id);
    }

    sql += " WHERE id = ?";
    params.push(id);

    const result = await queryPromise(sql, params);
    if (result.affectedRows === 0) {
      return res.status(404).json({ error: "Lead not found" });
    }

    // 4. Insert audit entry into call_logs
    let logId = null;
    try {
      const logResult = await queryPromise(
        `INSERT INTO call_logs (
          lead_id, caller_id, caller_number, customer_number,
          previous_status, call_status, notes, callback_at, raw_response, created_at, updated_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, NOW(), NOW())`,
        [
          id,
          callerId,
          callerNumber,
          customerNumber || "N/A",
          previousStatus,
          call_status,
          call_notes !== undefined ? call_notes : null,
          call_status === "callback" ? (callback_at || null) : null,
          JSON.stringify({
            source: "dashboard_status_update",
            caller_id: callerId,
            caller_name: callerName,
            callback_at: callback_at || null,
            timestamp: new Date().toISOString()
          })
        ]
      );
      logId = logResult.insertId;
    } catch (logErr) {
      console.error("Failed to insert into call_logs:", logErr);
    }

    res.json({
      message: "Call status updated successfully",
      log_id: logId,
      previous_status: previousStatus,
      call_status
    });
  } catch (err) {
    console.error("Error updating lead call status:", err);
    res.status(500).json({ error: err.message });
  }
};

// UPLOAD / IMPORT EXCEL DATA (Handles Marathi Constituency files & Standard reports)
exports.uploadLeads = async (req, res) => {
  try {
    const { campaign = "दिवाळी फराळ & दीप महोत्सव", category = "Birthday Calling", sub_category = null, rows = [] } = req.body;
    const targetCampaign = (campaign && String(campaign).trim()) || "दिवाळी फराळ & दीप महोत्सव";
    const targetCategory = category.trim() || "Birthday Calling";
    const targetSubCategory = sub_category ? sub_category.trim() : null;

    if (!Array.isArray(rows) || rows.length === 0) {
      return res.status(400).json({ error: "No rows provided for import." });
    }

    // Ensure campaign exists in calling_campaigns
    try {
      await queryPromise("INSERT IGNORE INTO calling_campaigns (name, status) VALUES (?, 'active')", [targetCampaign]);
    } catch (cErr) {
      console.warn("Campaign insert note:", cErr.message);
    }

    // 1. Fetch existing phones and visitor IDs in this campaign & category to prevent duplicate entries
    const existingRows = await queryPromise(
      "SELECT phone, visitor_id, sub_category FROM calling_leads WHERE campaign = ? AND category = ?",
      [targetCampaign, targetCategory]
    );

    const existingPhones = new Set();
    const existingVisitorIds = new Set();

    for (const r of existingRows) {
      if (r.phone) {
        const norm = normalizePhone(r.phone);
        if (norm) existingPhones.add(norm);
      }
      if (r.visitor_id) {
        const vid = String(r.visitor_id).trim();
        const sub = r.sub_category ? String(r.sub_category).trim().toLowerCase() : "";
        if (vid) existingVisitorIds.add(`${sub}::${vid}`);
      }
    }

    // 2. Filter and deduplicate incoming rows
    const seenInBatchPhones = new Set();
    const seenInBatchVisitorIds = new Set();
    const rowsToInsert = [];
    let duplicateCount = 0;

    for (const r of rows) {
      // Robust name detection across standard and Marathi formats
      const name = (
        r.name ||
        r["Visitor Name"] ||
        r["पत्रकाराचे नाव"] ||
        r["चिंचवड विधानसभा "] ||
        r["चिंचवड विधानसभा"] ||
        r["पिंपरी विधानसभा "] ||
        r["पिंपरी विधानसभा"] ||
        r["नाव"] ||
        r["Name"] ||
        ""
      ).trim();

      const rawPhone = String(
        r.phone ||
        r["Phone no"] ||
        r.phone_number ||
        r["मोबाईल नं"] ||
        r["मोबाईल"] ||
        r["नंबर"] ||
        r["फोन"] ||
        r["संपर्क क्र."] ||
        r["संपर्क क्र"] ||
        r["संपर्क"] ||
        r["Mobile"] ||
        r["Phone"] ||
        ""
      ).trim();

      const normPhone = normalizePhone(rawPhone);

      const purpose = (
        r.purpose ||
        r["Purpose"] ||
        r["पेपर नाव"] ||
        r["पेपर"] ||
        r["वृत्तपत्र"] ||
        r["माध्यम"] ||
        r["पद "] ||
        r["पद"] ||
        r["Designation"] ||
        null
      );
      const address = (r.address || r["Visitor Address"] || r["कार्यक्षेत्र"] || r["Address"] || null);

      // Still upload even if there is NO phone number (only skip if entire row has no name, purpose or address)
      if (!name && !normPhone && !purpose && !address) continue;

      const rawVisitorId = r.visitor_id || r["Visitor ID"] || r["अ.क्र."] || r["अ.क्र"] || r["Sr No"] || null;
      const visitorId = rawVisitorId ? String(rawVisitorId).trim() : null;

      // Detect sub-category
      let rowSubCategory = r.sub_category || targetSubCategory || null;
      if (!rowSubCategory) {
        const rowGender = String(r.gender || r["लिंग"] || r["पुरुष/महिला"] || "").trim().toLowerCase();
        if (rowGender.includes("पुरुष") || rowGender.includes("male")) rowSubCategory = "Male";
        else if (rowGender.includes("महिला") || rowGender.includes("female")) rowSubCategory = "Female";
      }

      const subKey = rowSubCategory ? rowSubCategory.toLowerCase() : "";
      const vidKey = visitorId ? `${subKey}::${visitorId}` : "";

      // Duplicate check: phone (if valid 10-digit) or visitorId scoped by subcategory
      const isPhoneDuplicate = normPhone && normPhone.length === 10 && (existingPhones.has(normPhone) || seenInBatchPhones.has(normPhone));
      const isVidDuplicate = vidKey && (existingVisitorIds.has(vidKey) || seenInBatchVisitorIds.has(vidKey));

      if (isPhoneDuplicate || isVidDuplicate) {
        duplicateCount++;
        continue;
      }

      // Mark seen
      if (normPhone && normPhone.length === 10) seenInBatchPhones.add(normPhone);
      if (vidKey) seenInBatchVisitorIds.add(vidKey);

      const rawDob = r.dob || r["DOB"] || r["Date of Birth"] || null;
      const { dob, dob_day, dob_month } = parseDob(rawDob);
      const visitDate = r.visit_date || r["Visit Date"] || null;
      const referenceBy = (
        r.reference_by ||
        r["Reference By"] ||
        r["मेल"] ||
        r["ईमेल"] ||
        r["Email"] ||
        null
      );
      // Blank phone no when not provided
      const finalPhone = (normPhone && normPhone.length === 10)
        ? normPhone
        : (rawPhone && rawPhone !== "N/A" && rawPhone !== "null" && rawPhone !== "undefined" ? rawPhone : "");

      const remarks = (
        r.remarks ||
        r["Remarks"] ||
        r.excel_remarks ||
        r["शेरा"] ||
        (rawPhone.includes("/") ? `अतिरिक्त संपर्क: ${rawPhone}` : null) ||
        null
      );

      // Map Excel Remark to initial call status
      const initialStatus = mapRemarkToStatus(remarks, targetCategory);

      rowsToInsert.push([
        targetCampaign,
        targetCategory,
        rowSubCategory,
        visitorId,
        name || "Unknown Visitor",
        finalPhone, // Blank phone no when missing
        dob,
        dob_day,
        dob_month,
        visitDate,
        referenceBy,
        purpose,
        address,
        remarks,
        null,
        initialStatus
      ]);
    }

    if (rowsToInsert.length === 0) {
      return res.json({
        message: `All ${duplicateCount} leads in this file already exist in "${targetCampaign}" > "${targetCategory}" (0 duplicate leads added).`,
        insertedCount: 0,
        duplicateCount,
        totalProcessed: rows.length
      });
    }

    // 3. Batch insert unique records
    const chunkSize = 500;
    let inserted = 0;
    for (let i = 0; i < rowsToInsert.length; i += chunkSize) {
      const chunk = rowsToInsert.slice(i, i + chunkSize);
      const sql = `
        INSERT INTO calling_leads (
          campaign, category, sub_category, visitor_id, name, phone, dob, dob_day, dob_month,
          visit_date, reference_by, purpose, address, excel_remarks,
          assigned_to, call_status
        ) VALUES ?
      `;
      await queryPromise(sql, [chunk]);
      inserted += chunk.length;
    }

    res.status(201).json({
      message: `Successfully imported ${inserted} new leads into "${targetCampaign}" > "${targetCategory}"${targetSubCategory ? ` (${targetSubCategory})` : ""}. (${duplicateCount} duplicates skipped)`,
      insertedCount: inserted,
      duplicateCount,
      totalProcessed: rows.length
    });
  } catch (err) {
    console.error("Error in uploadLeads:", err);
    res.status(500).json({ error: err.message });
  }
};

// GET CALL LOGS FOR A SPECIFIC LEAD
exports.getLeadCallLogs = async (req, res) => {
  try {
    const { id } = req.params;
    const sql = `
      SELECT 
        l.*,
        a.username as caller_username,
        a.name as caller_name
      FROM call_logs l
      LEFT JOIN admins a ON l.caller_id = a.id
      WHERE l.lead_id = ?
      ORDER BY l.created_at DESC
    `;
    const logs = await queryPromise(sql, [id]);
    res.json({ logs });
  } catch (err) {
    console.error("Error in getLeadCallLogs:", err);
    res.status(500).json({ error: err.message });
  }
};

// GET ALL CALL LOGS (Paginated audit trail)
exports.getAllCallLogs = async (req, res) => {
  try {
    const { caller_id, call_status, category, search, page = 1, limit = 50 } = req.query;
    const pageNum = Math.max(1, parseInt(page, 10) || 1);
    const limitNum = Math.min(200, Math.max(1, parseInt(limit, 10) || 50));
    const offset = (pageNum - 1) * limitNum;

    const conditions = [];
    const params = [];

    const isCaller = !req.user || (req.user.role !== "admin" && req.user.role !== "superadmin");
    if (isCaller) {
      conditions.push("l.caller_id = ?");
      params.push(req.user.id);
    } else if (caller_id && caller_id !== "all") {
      conditions.push("l.caller_id = ?");
      params.push(caller_id);
    }

    if (call_status && call_status !== "all") {
      conditions.push("l.call_status = ?");
      params.push(call_status);
    }

    if (category && category !== "all") {
      conditions.push("c.category = ?");
      params.push(category);
    }

    if (search && search.trim()) {
      const q = `%${search.trim()}%`;
      conditions.push("(c.name LIKE ? OR c.phone LIKE ? OR l.customer_number LIKE ? OR a.name LIKE ? OR a.username LIKE ? OR l.notes LIKE ?)");
      params.push(q, q, q, q, q, q);
    }

    const whereClause = conditions.length > 0 ? " WHERE " + conditions.join(" AND ") : "";

    const countRes = await queryPromise(`
      SELECT COUNT(*) as total 
      FROM call_logs l
      LEFT JOIN calling_leads c ON l.lead_id = c.id
      LEFT JOIN admins a ON l.caller_id = a.id
      ${whereClause}
    `, params);
    const total = countRes[0]?.total || 0;

    const dataSql = `
      SELECT 
        l.*,
        c.name as customer_name,
        c.category as lead_category,
        c.sub_category as lead_sub_category,
        c.phone as lead_phone,
        a.username as caller_username,
        a.name as caller_name
      FROM call_logs l
      LEFT JOIN calling_leads c ON l.lead_id = c.id
      LEFT JOIN admins a ON l.caller_id = a.id
      ${whereClause}
      ORDER BY l.created_at DESC
      LIMIT ? OFFSET ?
    `;

    const logs = await queryPromise(dataSql, [...params, limitNum, offset]);

    res.json({
      logs,
      pagination: {
        total,
        page: pageNum,
        limit: limitNum,
        totalPages: Math.ceil(total / limitNum)
      }
    });
  } catch (err) {
    console.error("Error in getAllCallLogs:", err);
    res.status(500).json({ error: err.message });
  }
};

// DELETE LEAD
exports.deleteLead = async (req, res) => {
  try {
    const { id } = req.params;
    await queryPromise("DELETE FROM call_logs WHERE lead_id = ?", [id]);
    const result = await queryPromise("DELETE FROM calling_leads WHERE id = ?", [id]);
    if (result.affectedRows === 0) {
      return res.status(404).json({ error: "Lead not found" });
    }
    res.json({ message: "Lead and associated call logs deleted successfully" });
  } catch (err) {
    console.error("Error deleting lead:", err);
    res.status(500).json({ error: err.message });
  }
};

// BULK DELETE LEADS
exports.bulkDeleteLeads = async (req, res) => {
  try {
    const { lead_ids } = req.body;
    if (!Array.isArray(lead_ids) || lead_ids.length === 0) {
      return res.status(400).json({ error: "No lead_ids provided" });
    }

    await queryPromise("DELETE FROM call_logs WHERE lead_id IN (?)", [lead_ids]);
    const result = await queryPromise("DELETE FROM calling_leads WHERE id IN (?)", [lead_ids]);

    res.json({
      message: `Successfully deleted ${result.affectedRows} leads.`,
      deletedCount: result.affectedRows
    });
  } catch (err) {
    console.error("Error in bulkDeleteLeads:", err);
    res.status(500).json({ error: err.message });
  }
};

// GET CALLER DETAILS & CALLING STATS
exports.getCallerDetails = async (req, res) => {
  try {
    const { id } = req.params;
    const callerId = parseInt(id, 10);

    const [adminRows, statsRows, categoryRows, recentCalls, historyRows, historyCategoryRows, historyRecentCalls] = await Promise.all([
      queryPromise(
        "SELECT id, username, name, phone, '' as email, role, status, created_at FROM admins WHERE id = ?",
        [callerId]
      ),
      queryPromise(`
        SELECT 
          COUNT(*) as total_assigned,
          SUM(CASE WHEN call_status = 'pending' OR call_status IS NULL OR call_status = '' THEN 1 ELSE 0 END) as pending,
          SUM(CASE WHEN call_status = 'completed' THEN 1 ELSE 0 END) as completed,
          SUM(CASE WHEN call_status != 'pending' AND call_status IS NOT NULL AND call_status != '' THEN 1 ELSE 0 END) as total_dialed,
          SUM(CASE WHEN call_status = 'birthday_wished' THEN 1 ELSE 0 END) as birthday_wished,
          SUM(CASE WHEN call_status = 'called' THEN 1 ELSE 0 END) as called,
          SUM(CASE WHEN call_status = 'not_reachable' THEN 1 ELSE 0 END) as not_reachable,
          SUM(CASE WHEN call_status = 'busy' THEN 1 ELSE 0 END) as busy,
          SUM(CASE WHEN call_status = 'switch_off' THEN 1 ELSE 0 END) as switch_off,
          SUM(CASE WHEN call_status = 'not_answered' THEN 1 ELSE 0 END) as not_answered,
          SUM(CASE WHEN call_status = 'wrong_number' OR call_status = 'invalid_number' THEN 1 ELSE 0 END) as wrong_number,
          SUM(CASE WHEN call_status = 'invalid_number' THEN 1 ELSE 0 END) as invalid_number,
          SUM(CASE WHEN call_status = 'callback' THEN 1 ELSE 0 END) as callback,
          SUM(CASE WHEN call_status = 'in_progress' THEN 1 ELSE 0 END) as in_progress,
          SUM(CASE WHEN call_status = 'incoming_call' THEN 1 ELSE 0 END) as incoming_call,
          SUM(CASE WHEN call_status = 'resolved' THEN 1 ELSE 0 END) as resolved,
          SUM(CASE WHEN call_status IN ('dialed', 'dailed', 'dialed_call', 'dialed_calls') THEN 1 ELSE 0 END) as dialed,
          SUM(CASE WHEN call_status IN ('completed', 'called', 'resolved', 'incoming_call', 'birthday_wished', 'dialed', 'dailed') THEN 1 ELSE 0 END) as connected,
          MAX(called_at) as last_called_at
        FROM calling_leads 
        WHERE assigned_to = ?
      `, [callerId]),
      queryPromise(`
        SELECT 
          category,
          COUNT(*) as total,
          SUM(CASE WHEN call_status != 'pending' AND call_status IS NOT NULL AND call_status != '' THEN 1 ELSE 0 END) as dialed,
          SUM(CASE WHEN call_status IN ('completed', 'called', 'resolved', 'incoming_call', 'birthday_wished') THEN 1 ELSE 0 END) as connected,
          SUM(CASE WHEN call_status = 'callback' THEN 1 ELSE 0 END) as callback,
          SUM(CASE WHEN call_status = 'not_reachable' THEN 1 ELSE 0 END) as not_reachable,
          SUM(CASE WHEN call_status = 'busy' THEN 1 ELSE 0 END) as busy,
          SUM(CASE WHEN call_status = 'switch_off' THEN 1 ELSE 0 END) as switch_off,
          SUM(CASE WHEN call_status = 'not_answered' THEN 1 ELSE 0 END) as not_answered,
          SUM(CASE WHEN call_status = 'wrong_number' OR call_status = 'invalid_number' THEN 1 ELSE 0 END) as wrong_number,
          SUM(CASE WHEN call_status = 'invalid_number' THEN 1 ELSE 0 END) as invalid_number,
          SUM(CASE WHEN call_status = 'completed' THEN 1 ELSE 0 END) as completed,
          SUM(CASE WHEN call_status = 'pending' OR call_status IS NULL OR call_status = '' THEN 1 ELSE 0 END) as pending
        FROM calling_leads 
        WHERE assigned_to = ?
        GROUP BY category
      `, [callerId]),
      queryPromise(`
        SELECT id, name, phone, category, dob, call_status, call_notes, called_at
        FROM calling_leads
        WHERE assigned_to = ?
        ORDER BY (CASE WHEN called_at IS NOT NULL THEN called_at ELSE created_at END) DESC
        LIMIT 25
      `, [callerId]),
      // 5. Caller actual call history stats from call_logs (unique leads dialed, never counted double)
      queryPromise(`
        SELECT 
          COUNT(DISTINCT lead_id) as total_history_calls,
          COUNT(DISTINCT lead_id) as unique_history_leads,
          COUNT(DISTINCT CASE WHEN call_status = 'completed' OR call_status = 'called' OR call_status = 'resolved' THEN lead_id END) as history_completed,
          COUNT(DISTINCT CASE WHEN call_status = 'not_reachable' THEN lead_id END) as history_not_reachable,
          COUNT(DISTINCT CASE WHEN call_status = 'busy' THEN lead_id END) as history_busy,
          COUNT(DISTINCT CASE WHEN call_status = 'switch_off' THEN lead_id END) as history_switch_off,
          COUNT(DISTINCT CASE WHEN call_status = 'not_answered' THEN lead_id END) as history_not_answered,
          COUNT(DISTINCT CASE WHEN call_status = 'wrong_number' OR call_status = 'invalid_number' THEN lead_id END) as history_wrong_number,
          COUNT(DISTINCT CASE WHEN call_status = 'callback' THEN lead_id END) as history_callback,
          COUNT(DISTINCT CASE WHEN call_status = 'in_progress' THEN lead_id END) as history_in_progress,
          COUNT(DISTINCT CASE WHEN call_status = 'incoming_call' THEN lead_id END) as history_incoming_call,
          MAX(created_at) as history_last_called_at
        FROM call_logs
        WHERE caller_id = ? AND call_status != 'pending' AND call_status IS NOT NULL AND call_status != ''
      `, [callerId]),
      // 6. Caller categories from call_logs (unique leads)
      queryPromise(`
        SELECT 
          c.category,
          COUNT(DISTINCT l.lead_id) as dialed,
          COUNT(DISTINCT l.lead_id) as total,
          COUNT(DISTINCT CASE WHEN l.call_status = 'completed' OR l.call_status = 'called' OR l.call_status = 'resolved' THEN l.lead_id END) as completed,
          COUNT(DISTINCT CASE WHEN l.call_status = 'callback' THEN l.lead_id END) as callback,
          COUNT(DISTINCT CASE WHEN l.call_status = 'not_reachable' THEN l.lead_id END) as not_reachable,
          COUNT(DISTINCT CASE WHEN l.call_status = 'busy' THEN l.lead_id END) as busy,
          COUNT(DISTINCT CASE WHEN l.call_status = 'switch_off' THEN l.lead_id END) as switch_off,
          COUNT(DISTINCT CASE WHEN l.call_status = 'not_answered' THEN l.lead_id END) as not_answered,
          COUNT(DISTINCT CASE WHEN l.call_status = 'wrong_number' OR l.call_status = 'invalid_number' THEN l.lead_id END) as wrong_number
        FROM call_logs l
        JOIN calling_leads c ON l.lead_id = c.id
        WHERE l.caller_id = ? AND l.call_status != 'pending' AND l.call_status IS NOT NULL AND l.call_status != ''
        GROUP BY c.category
      `, [callerId]),
      // 7. Recent unique calls made by caller from call_logs
      queryPromise(`
        SELECT 
          c.id, c.name, c.phone, c.category, c.dob, l.call_status, l.notes as call_notes, l.created_at as called_at
        FROM (
          SELECT lead_id, MAX(id) as max_id
          FROM call_logs
          WHERE caller_id = ? AND call_status != 'pending' AND call_status IS NOT NULL AND call_status != ''
          GROUP BY lead_id
        ) latest
        JOIN call_logs l ON l.id = latest.max_id
        JOIN calling_leads c ON l.lead_id = c.id
        ORDER BY l.id DESC
        LIMIT 25
      `, [callerId])
    ]);

    if (!adminRows || adminRows.length === 0) {
      return res.status(404).json({ error: "Staff / Caller not found" });
    }

    const rawCallerStats = statsRows[0] || {};
    const normalizedCallerStats = {};
    for (const [k, v] of Object.entries(rawCallerStats)) {
      normalizedCallerStats[k] = v !== null && v !== undefined && !isNaN(Number(v)) ? Number(v) : v;
    }

    normalizedCallerStats.assigned_dialed = Number(rawCallerStats.total_dialed) || 0;
    normalizedCallerStats.assigned_completed = Number(rawCallerStats.completed) || 0;
    normalizedCallerStats.assigned_pending = Number(rawCallerStats.pending) || 0;

    // Merge history stats if calls exist in call_logs
    const hist = historyRows[0] || {};
    const histUnique = Number(hist.unique_history_leads) || 0;
    if (histUnique > 0) {
      normalizedCallerStats.total_dialed = histUnique;
      normalizedCallerStats.unique_leads_dialed = histUnique;
      normalizedCallerStats.completed = Number(hist.history_completed) || 0;
      normalizedCallerStats.not_reachable = Number(hist.history_not_reachable) || 0;
      normalizedCallerStats.busy = Number(hist.history_busy) || 0;
      normalizedCallerStats.switch_off = Number(hist.history_switch_off) || 0;
      normalizedCallerStats.not_answered = Number(hist.history_not_answered) || 0;
      normalizedCallerStats.wrong_number = Number(hist.history_wrong_number) || 0;
      normalizedCallerStats.callback = Number(hist.history_callback) || 0;
      normalizedCallerStats.connected = Number(hist.history_completed) + Number(hist.history_incoming_call || 0);
      if (hist.history_last_called_at) {
        normalizedCallerStats.last_called_at = hist.history_last_called_at;
      }
    }

    const assignedCatMap = {};
    (categoryRows || []).forEach(cat => {
      assignedCatMap[cat.category] = {
        category: cat.category,
        total: Number(cat.total) || 0,
        dialed: Number(cat.dialed) || 0,
        connected: Number(cat.connected) || 0,
        callback: Number(cat.callback) || 0,
        not_reachable: Number(cat.not_reachable) || 0,
        invalid_number: Number(cat.invalid_number) || 0,
        completed: Number(cat.completed) || 0,
        pending: Number(cat.pending) || 0,
      };
    });

    const historyCatMap = {};
    (historyCategoryRows || []).forEach(cat => {
      historyCatMap[cat.category] = {
        category: cat.category,
        total: Number(cat.total) || 0,
        dialed: Number(cat.dialed) || 0,
        connected: Number(cat.completed) || 0,
        callback: Number(cat.callback) || 0,
        not_reachable: Number(cat.not_reachable) || 0,
        invalid_number: Number(cat.wrong_number) || 0,
        completed: Number(cat.completed) || 0,
        pending: 0,
      };
    });

    const allCatNames = Array.from(new Set([
      ...Object.keys(assignedCatMap),
      ...Object.keys(historyCatMap)
    ]));

    let normalizedCategories = allCatNames.map(catName => {
      const a = assignedCatMap[catName];
      const h = historyCatMap[catName];
      const dialed = h ? h.dialed : (a ? a.dialed : 0);
      const total = a ? Math.max(a.total, dialed) : dialed;
      const completed = h ? h.completed : (a ? a.completed : 0);
      const callback = h ? h.callback : (a ? a.callback : 0);
      const not_reachable = h ? h.not_reachable : (a ? a.not_reachable : 0);
      const invalid_number = h ? h.invalid_number : (a ? a.invalid_number : 0);
      const pending = a ? Math.max(0, a.total - dialed) : 0;
      return {
        category: catName,
        total,
        dialed,
        connected: completed,
        callback,
        not_reachable,
        invalid_number,
        completed,
        pending,
      };
    });

    const finalRecent = (historyRecentCalls && historyRecentCalls.length > 0) ? historyRecentCalls : (recentCalls || []);

    res.json({
      caller: adminRows[0],
      stats: normalizedCallerStats,
      categories: normalizedCategories,
      recentLeads: finalRecent
    });
  } catch (err) {
    console.error("Error in getCallerDetails:", err);
    res.status(500).json({ error: err.message });
  }
};


// ==========================================================
// CALL RECORDINGS (Stored directly in MySQL Database LONGBLOB)
// Strictly no Cloudinary or third-party service used!
// ==========================================================

// 1. Upload audio recording and store binary directly in MySQL
exports.uploadCallRecording = async (req, res) => {
  try {
    const { id } = req.params;
    const { log_id } = req.body;
    const file = req.file;

    if (!file || !file.buffer) {
      return res.status(400).json({ error: "कोणतीही ऑडिओ फाईल सापडली नाही (No audio file provided)" });
    }

    // Verify lead exists
    const leads = await queryPromise("SELECT id, name, phone, assigned_to FROM calling_leads WHERE id = ?", [id]);
    if (!leads || leads.length === 0) {
      return res.status(404).json({ error: "Lead not found" });
    }
    const lead = leads[0];
    const callerId = (req.user && req.user.id) || lead.assigned_to || null;

    // Insert directly into MySQL LONGBLOB (no external storage)
    const insertResult = await queryPromise(
      `INSERT INTO call_recordings (lead_id, log_id, caller_id, file_name, mime_type, file_size, audio_data, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, NOW())`,
      [
        id,
        log_id ? parseInt(log_id, 10) : null,
        callerId,
        file.originalname || `recording_lead_${id}_${Date.now()}.mp3`,
        file.mimetype || "audio/mpeg",
        file.size,
        file.buffer
      ]
    );

    const recordingId = insertResult.insertId;
    const recordingUrl = `/api/calling/recordings/${recordingId}`;

    // Update calling_leads table
    await queryPromise("UPDATE calling_leads SET call_recording_url = ? WHERE id = ?", [recordingUrl, id]);

    // Update associated call_log if exists
    if (log_id) {
      await queryPromise("UPDATE call_logs SET recording_url = ? WHERE id = ?", [recordingUrl, log_id]);
    } else {
      await queryPromise(
        "UPDATE call_logs SET recording_url = ? WHERE lead_id = ? ORDER BY id DESC LIMIT 1",
        [recordingUrl, id]
      );
    }

    res.json({
      success: true,
      message: "कॉल रेकॉर्डिंग यशस्वीरित्या SQL डेटाबेसमध्ये सेव्ह केली! (Call recording saved in SQL database)",
      recording: {
        id: recordingId,
        lead_id: Number(id),
        file_name: file.originalname,
        mime_type: file.mimetype,
        file_size: file.size,
        url: recordingUrl,
        created_at: new Date().toISOString()
      }
    });
  } catch (err) {
    console.error("Error in uploadCallRecording:", err);
    res.status(500).json({ error: "कॉल रेकॉर्डिंग सेव्ह करताना त्रुटी आली: " + err.message });
  }
};

// 2. Stream audio file directly from MySQL database LONGBLOB
exports.getRecordingAudio = async (req, res) => {
  try {
    const { id } = req.params;
    const rows = await queryPromise(
      "SELECT id, file_name, mime_type, file_size, audio_data FROM call_recordings WHERE id = ?",
      [id]
    );

    if (!rows || rows.length === 0) {
      return res.status(404).json({ error: "Recording not found" });
    }

    const rec = rows[0];
    const buffer = rec.audio_data;

    if (!buffer || buffer.length === 0) {
      return res.status(404).json({ error: "Audio data is empty" });
    }

    res.setHeader("Content-Type", rec.mime_type || "audio/mpeg");
    res.setHeader("Content-Length", buffer.length);
    res.setHeader("Content-Disposition", `inline; filename="${encodeURIComponent(rec.file_name || 'recording.mp3')}"`);
    res.setHeader("Accept-Ranges", "bytes");
    res.setHeader("Cache-Control", "public, max-age=86400");

    return res.end(buffer);
  } catch (err) {
    console.error("Error in getRecordingAudio:", err);
    res.status(500).json({ error: err.message });
  }
};

// 3. Get latest recording metadata for a specific lead
exports.getLeadRecordingMeta = async (req, res) => {
  try {
    const { id } = req.params;
    const rows = await queryPromise(
      `SELECT id, lead_id, caller_id, file_name, mime_type, file_size, created_at
       FROM call_recordings
       WHERE lead_id = ?
       ORDER BY id DESC
       LIMIT 1`,
      [id]
    );

    if (!rows || rows.length === 0) {
      return res.json({ has_recording: false, recording: null });
    }

    const rec = rows[0];
    res.json({
      has_recording: true,
      recording: {
        id: rec.id,
        lead_id: rec.lead_id,
        caller_id: rec.caller_id,
        file_name: rec.file_name,
        mime_type: rec.mime_type,
        file_size: rec.file_size,
        url: `/api/calling/recordings/${rec.id}`,
        created_at: rec.created_at
      }
    });
  } catch (err) {
    console.error("Error in getLeadRecordingMeta:", err);
    res.status(500).json({ error: err.message });
  }
};

// 4. Delete recording
exports.deleteRecording = async (req, res) => {
  try {
    const { id } = req.params;
    const recRows = await queryPromise("SELECT lead_id FROM call_recordings WHERE id = ?", [id]);
    if (!recRows || recRows.length === 0) {
      return res.status(404).json({ error: "Recording not found" });
    }

    const leadId = recRows[0].lead_id;
    await queryPromise("DELETE FROM call_recordings WHERE id = ?", [id]);

    const remaining = await queryPromise(
      "SELECT id FROM call_recordings WHERE lead_id = ? ORDER BY id DESC LIMIT 1",
      [leadId]
    );
    const nextUrl = remaining && remaining.length > 0 ? `/api/calling/recordings/${remaining[0].id}` : null;
    await queryPromise("UPDATE calling_leads SET call_recording_url = ? WHERE id = ?", [nextUrl, leadId]);

    res.json({ success: true, message: "Recording deleted successfully" });
  } catch (err) {
    console.error("Error in deleteRecording:", err);
    res.status(500).json({ error: err.message });
  }
};
