const Attendance = require("../models/Attendance");
const Course = require("../models/Course");
const Enrollment = require("../models/Enrollment");
const User = require("../models/User");
const { matchAttendance, resolveAttendance, previewKey } = require("../utils/attendanceCopyMatching");
const {
  getDepartmentLineForProgram,
} = require("../constants/bubtAcademicPrograms");

function parseYMD(dateStr) {
  const [y, m, d] = String(dateStr).split("-").map(Number);
  return { y, m, d };
}

// ✅ Always store the exact day as UTC midnight
function dateOnly(dateStr) {
  const { y, m, d } = parseYMD(dateStr);
  return new Date(Date.UTC(y, m - 1, d, 0, 0, 0, 0));
}

// ✅ Day range in UTC (safe for queries)
function dayRange(dateStr) {
  const { y, m, d } = parseYMD(dateStr);
  const start = new Date(Date.UTC(y, m - 1, d, 0, 0, 0, 0));
  const end = new Date(Date.UTC(y, m - 1, d, 23, 59, 59, 999));
  return { start, end };
}


// -------------------- CREATE (single period) --------------------
const createAttendance = async (req, res) => {
  try {
    const teacherId = req.user?.userId || req.user?.id;
    if (!teacherId) {
      return res.status(401).json({ message: "Unauthorized: teacher not found" });
    }

    const { courseId, date, period, records } = req.body;

    if (!courseId || !date || !period || !Array.isArray(records)) {
      return res
        .status(400)
        .json({ message: "courseId, date, period and records are required" });
    }

    // ensure teacher owns course
    const course = await Course.findOne({ _id: courseId, createdBy: teacherId });
    if (!course) {
      return res.status(404).json({ message: "Course not found for this teacher" });
    }

    const docDate = dateOnly(date);
    const p = Number(period);

    // avoid duplicates
    const exists = await Attendance.findOne({
      teacher: teacherId,
      course: courseId,
      date: docDate,
      period: p,
    });

    if (exists) {
      return res
        .status(409)
        .json({ message: `Attendance already exists for Period ${p} on this date.` });
    }

    const attendance = await Attendance.create({
      teacher: teacherId,
      course: courseId,
      section: course.section,
      date: docDate,
      period: p,
      numClasses: 1, // each doc is one class now
      records: records.map((r) => ({
        roll: String(r.roll),
        present: !!r.present,
      })),
    });

    res.status(201).json(attendance);
  } catch (err) {
    console.error("createAttendance error:", err);
    res.status(500).json({ message: "Failed to save attendance" });
  }
};

// -------------------- CREATE (bulk periods) --------------------
// POST /api/attendance/bulk
// body: { courseId, date, periods?: [1,2], numClasses?:2, startPeriod?:1, records:[] }
const createAttendanceBulk = async (req, res) => {
  try {
    const teacherId = req.user?.userId || req.user?.id;
    if (!teacherId) return res.status(401).json({ message: "Unauthorized" });

    const { courseId, date, periods, numClasses, startPeriod, records } = req.body;

    if (!courseId || !date || !Array.isArray(records)) {
      return res.status(400).json({ message: "courseId, date and records are required" });
    }

    const course = await Course.findOne({ _id: courseId, createdBy: teacherId });
    if (!course) return res.status(404).json({ message: "Course not found for this teacher" });

    const docDate = dateOnly(date);

    let periodList = [];
    if (Array.isArray(periods) && periods.length) {
      periodList = periods.map(Number).filter((x) => x >= 1);
    } else {
      const n = Number(numClasses || 0);
      const sp = Number(startPeriod || 1);
      if (!n || n < 1) {
        return res.status(400).json({ message: "Provide periods[] or numClasses (>=1)" });
      }
      periodList = Array.from({ length: n }, (_, i) => sp + i);
    }

    // create docs for each period
    const toInsert = periodList.map((p) => ({
      teacher: teacherId,
      course: courseId,
      section: course.section,
      date: docDate,
      period: Number(p),
      numClasses: 1,
      records: records.map((r) => ({
        roll: String(r.roll),
        present: !!r.present,
      })),
    }));

    // insertMany with ordered:false so duplicates don't stop all inserts
    let inserted = [];
    let skipped = [];

    for (const p of periodList) {
      const ex = await Attendance.findOne({
        teacher: teacherId,
        course: courseId,
        date: docDate,
        period: Number(p),
      });
      if (ex) skipped.push(Number(p));
    }

    const insertActual = toInsert.filter((d) => !skipped.includes(d.period));

    if (insertActual.length) {
      inserted = await Attendance.insertMany(insertActual, { ordered: false });
    }

    return res.status(201).json({
      message: "Bulk attendance processed",
      createdPeriods: inserted.map((d) => d.period).sort((a, b) => a - b),
      skippedPeriods: skipped.sort((a, b) => a - b),
    });
  } catch (err) {
    console.error("createAttendanceBulk error:", err);
    return res.status(500).json({ message: "Failed to save bulk attendance" });
  }
};

// -------------------- SHEET (teacher) --------------------
// Now returns sessions (date+period) instead of dates[] only
const getAttendanceSheet = async (req, res) => {
  try {
    const teacherId = req.user?.userId || req.user?.id;
    if (!teacherId) return res.status(401).json({ message: "Unauthorized" });

    const { courseId } = req.query;
    if (!courseId) return res.status(400).json({ message: "courseId is required" });

    // Ownership is checked from the course itself. Do not reject archived courses:
    // teachers must be able to generate historical attendance sheets for their own courses.
    const course = await Course.findOne({ _id: courseId, createdBy: teacherId });
    if (!course) return res.status(404).json({ message: "Course not found for this teacher" });

    const teacher = await User.findById(teacherId).select(
      "name designation department shortCode"
    );

    // Once course ownership is verified, query by course rather than teacher+course.
    // This keeps archived/legacy attendance readable even if an old attendance document
    // has a stale teacher reference from an earlier account/migration.
    const attendanceDocs = await Attendance.find({
      course: course._id,
    }).sort({ date: 1, period: 1 });

    // Build expanded period-wise attendance safely. Some old/archived data may contain
    // incomplete legacy documents, so ignore unusable dates rather than failing the sheet.
    const expanded = []; // {dateStr, period, records}

    attendanceDocs.forEach((a) => {
      const dateValue = a?.date instanceof Date ? a.date : new Date(a?.date);
      if (!dateValue || Number.isNaN(dateValue.getTime())) return;

      const dateStr = dateValue.toISOString().slice(0, 10);
      const records = Array.isArray(a?.records) ? a.records : [];
      const period = Number(a?.period);

      if (Number.isFinite(period) && period >= 1) {
        expanded.push({ dateStr, period, records });
        return;
      }

      const legacyCount = Math.max(1, Number(a?.numClasses || 1));
      for (let p = 1; p <= legacyCount; p += 1) {
        expanded.push({ dateStr, period: p, records });
      }
    });

    expanded.sort((a, b) => {
      if (a.dateStr < b.dateStr) return -1;
      if (a.dateStr > b.dateStr) return 1;
      return a.period - b.period;
    });

    // Merge duplicate legacy session keys instead of returning duplicate columns.
    const sessionMap = new Map();
    expanded.forEach((item) => {
      const key = `${item.dateStr}|P${item.period}`;
      if (!sessionMap.has(key)) {
        sessionMap.set(key, {
          key,
          date: item.dateStr,
          period: item.period,
          label: `${item.dateStr} (P${item.period})`,
          records: [],
        });
      }

      const session = sessionMap.get(key);
      const recordMap = new Map(
        session.records.map((record) => [String(record.roll), !!record.present])
      );

      (item.records || []).forEach((record) => {
        if (record?.roll === undefined || record?.roll === null) return;
        recordMap.set(String(record.roll), !!record.present);
      });

      session.records = Array.from(recordMap, ([roll, present]) => ({ roll, present }));
    });

    const mergedSessions = Array.from(sessionMap.values()).sort((a, b) => {
      if (a.date < b.date) return -1;
      if (a.date > b.date) return 1;
      return a.period - b.period;
    });

    const sessions = mergedSessions.map(({ records, ...session }) => session);

    // The course enrollment list is the single source of truth for who belongs
    // in an attendance sheet. Old attendance records may still contain rolls for
    // students who were later removed from the course, but those records must not
    // recreate students in current or archived attendance sheets.
    const enrollments = await Enrollment.find({ course: course._id })
      .populate("student", "username name")
      .sort({ createdAt: 1 });

    const studentMap = new Map();

    enrollments.forEach((enrollment) => {
      const student = enrollment?.student;
      if (!student?.username) return;
      const roll = String(student.username);
      studentMap.set(roll, {
        roll,
        name: student.name || "",
      });
    });

    const students = Array.from(studentMap.values()).sort((a, b) =>
      String(a.roll).localeCompare(String(b.roll), undefined, {
        numeric: true,
        sensitivity: "base",
      })
    );

    const matrix = {};
    students.forEach((student) => {
      matrix[student.roll] = {};
    });

    mergedSessions.forEach((session) => {
      (session.records || []).forEach((record) => {
        if (record?.roll === undefined || record?.roll === null) return;
        const roll = String(record.roll);
        if (!Object.prototype.hasOwnProperty.call(matrix, roll)) return;
        matrix[roll][session.key] = !!record.present;
      });
    });

    return res.json({
      course: {
        id: course._id,
        code: course.code,
        title: course.title,
        section: course.section,
        intake: course.intake || "",
        shift: course.shift || "Day",
        department: course.department || "",
        program: course.department || course.program || "",
        year: course.year,
        semester: course.semester,
        archived: course.archived === true,
      },
      teacher: {
        name: teacher?.name || "Course Teacher",
        shortCode: teacher?.shortCode || "",
        designation: teacher?.designation || "Assistant Professor",
        department:
          getDepartmentLineForProgram(course.department) ||
          teacher?.department ||
          "Department of Computer Science & Engineering, BUBT",
      },
      students,
      sessions,
      matrix,
    });
  } catch (err) {
    console.error("getAttendanceSheet error:", err);
    return res.status(500).json({ message: "Failed to generate attendance sheet" });
  }
};

// -------------------- SHEET (student) --------------------
const getStudentAttendanceSheet = async (req, res) => {
  try {
    const studentId = req.user?.userId || req.user?.id;
    if (!studentId) return res.status(401).json({ message: "Unauthorized" });

    const { courseId } = req.query;
    if (!courseId) return res.status(400).json({ message: "courseId is required" });

    const studentUser = await User.findById(studentId).select("username name role");
    if (!studentUser || studentUser.role !== "student") {
      return res.status(403).json({ message: "Student access only" });
    }

    const roll = String(studentUser.username);

    const enrolled = await Enrollment.findOne({ course: courseId, student: studentId });
    if (!enrolled) return res.status(403).json({ message: "You are not enrolled in this course" });

    const course = await Course.findById(courseId).select("code title section year semester courseType");
    if (!course) return res.status(404).json({ message: "Course not found" });

    const attendanceDocs = await Attendance.find({ course: courseId })
      .select("date period numClasses records")
      .sort({ date: 1, period: 1 });

    // expand legacy
    const expanded = [];
    attendanceDocs.forEach((a) => {
      const dStr = a.date.toISOString().slice(0, 10);
      if (a.period && Number(a.period) >= 1) {
        expanded.push({ dateStr: dStr, period: Number(a.period), records: a.records || [] });
      } else {
        const n = Number(a.numClasses || 1);
        for (let p = 1; p <= n; p++) {
          expanded.push({ dateStr: dStr, period: p, records: a.records || [] });
        }
      }
    });

    expanded.sort((a, b) => {
      if (a.dateStr < b.dateStr) return -1;
      if (a.dateStr > b.dateStr) return 1;
      return a.period - b.period;
    });

    const rows = expanded.map((x) => {
      const rec = (x.records || []).find((r) => String(r.roll) === roll);
      const present = !!rec?.present;
      return {
        date: x.dateStr,
        period: x.period,
        status: present ? "P" : "A",
      };
    });

    const totalClasses = rows.length;
    const totalPresent = rows.reduce((sum, r) => sum + (r.status === "P" ? 1 : 0), 0);
    const percentage = totalClasses > 0 ? Number(((totalPresent / totalClasses) * 100).toFixed(2)) : 0;

    return res.json({
      course,
      student: { roll, name: studentUser.name },
      rows,
      totalPresent,
      totalClasses,
      percentage,
    });
  } catch (err) {
    console.error("getStudentAttendanceSheet error:", err);
    return res.status(500).json({ message: "Failed to fetch attendance sheet" });
  }
};

// -------------------- DASHBOARD ALERTS (student) --------------------
// Return only the low-attendance summaries for active enrolled courses.
const getStudentAttendanceAlerts = async (req, res) => {
  try {
    const studentId = req.user?.userId || req.user?.id;
    if (!studentId) return res.status(401).json({ message: "Unauthorized" });

    const [studentUser, enrollments] = await Promise.all([
      User.findById(studentId).select("username role").lean(),
      Enrollment.find({ student: studentId })
        .select("course")
        .populate("course", "code title archived")
        .lean(),
    ]);
    if (!studentUser || studentUser.role !== "student") {
      return res.status(403).json({ message: "Student access only" });
    }

    const courses = new Map();
    for (const enrollment of enrollments) {
      const course = enrollment.course;
      if (course && course.archived !== true) courses.set(String(course._id), course);
    }
    res.set("Cache-Control", "private, no-store");
    if (!courses.size) return res.json([]);

    const roll = String(studentUser.username);
    // The projection keeps only the first matching record, just as the full
    // attendance sheet uses Array.find. Never load other students' records.
    const docs = await Attendance.find({
      course: { $in: Array.from(courses.values(), (course) => course._id) },
    }).select({ course: 1, period: 1, numClasses: 1, records: { $elemMatch: { roll } } }).lean();

    const totals = new Map();
    for (const doc of docs) {
      const id = String(doc.course);
      if (!courses.has(id)) continue;
      // Match the existing sheet's period-wise and legacy multi-class rules.
      const count = doc.period && Number(doc.period) >= 1
        ? 1
        : Math.max(0, Math.floor(Number(doc.numClasses || 1)));
      if (!Number.isFinite(count) || count <= 0) continue;
      const total = totals.get(id) || { totalClasses: 0, totalPresent: 0 };
      total.totalClasses += count;
      if (doc.records?.[0]?.present) total.totalPresent += count;
      totals.set(id, total);
    }

    const alerts = [];
    for (const [id, total] of totals) {
      const { totalClasses, totalPresent } = total;
      const percentage = Math.min(100, Math.max(0, totalPresent / totalClasses * 100));
      if (percentage >= 60) continue;
      const course = courses.get(id);
      alerts.push({ id, code: course.code || "Course", title: course.title || "",
        percentage, totalPresent, totalClasses, isCritical: percentage < 50 });
    }
    alerts.sort((a, b) => Number(b.isCritical) - Number(a.isCritical) || a.percentage - b.percentage);
    return res.json(alerts);
  } catch (err) {
    console.error("getStudentAttendanceAlerts error:", err);
    return res.status(500).json({ message: "Failed to fetch attendance alerts" });
  }
};

// -------------------- RECORDED SESSIONS (teacher) --------------------
// Lightweight dates + periods only: used by Update, Delete and Copy From.
// A legacy multi-period document can be copied, but cannot safely be edited
// or deleted one period at a time with the existing day endpoints.
const getAttendanceSessions = async (req, res) => {
  try {
    const teacherId = req.user?.userId || req.user?.id;
    if (!teacherId) return res.status(401).json({ message: "Unauthorized" });

    const { courseId } = req.query;
    if (!courseId) return res.status(400).json({ message: "courseId is required" });
    const course = await Course.findOne({ _id: courseId, createdBy: teacherId });
    if (!course) return res.status(404).json({ message: "Course not found for this teacher" });

    // Align with the attendance sheet's course-level lookup, including older
    // records imported with a stale teacher reference.
    const docs = await Attendance.find({ course: course._id })
      .select("date period numClasses").lean();
    const byKey = new Map();
    docs.forEach((doc) => {
      const dateValue = doc.date instanceof Date ? doc.date : new Date(doc.date);
      if (!dateValue || Number.isNaN(dateValue.getTime())) return;
      const date = dateValue.toISOString().slice(0, 10);
      const period = Number(doc.period);
      const isPeriodWise = Number.isInteger(period) && period >= 1;
      const periods = isPeriodWise ? [period] : Array.from({ length: Math.max(1, Math.min(20, Number(doc.numClasses) || 1)) }, (_, i) => i + 1);
      periods.forEach((p) => {
        const key = `${date}|${p}`;
        const current = byKey.get(key);
        if (!current || (!current.editable && isPeriodWise)) {
          byKey.set(key, { date, period: p, editable: isPeriodWise });
        }
      });
    });
    const sessions = [...byKey.values()].sort((a, b) => a.date.localeCompare(b.date) || a.period - b.period);
    return res.json({ sessions });
  } catch (err) {
    console.error("getAttendanceSessions error:", err);
    return res.status(500).json({ message: "Failed to fetch recorded attendance dates" });
  }
};

// -------------------- GET (day + period) --------------------
// GET /api/attendance/day?courseId=...&date=YYYY-MM-DD&period=1
const getAttendanceByDay = async (req, res) => {
  try {
    const teacherId = req.user?.userId || req.user?.id;
    if (!teacherId) return res.status(401).json({ message: "Unauthorized" });

    const { courseId, date, period } = req.query;
    if (!courseId || !date) {
      return res.status(400).json({ message: "courseId and date are required" });
    }

    const course = await Course.findOne({ _id: courseId, createdBy: teacherId });
    if (!course) return res.status(404).json({ message: "Course not found for this teacher" });

    const { start, end } = dayRange(date);

    // If period provided -> fetch that period doc
    if (period) {
      const p = Number(period);
      const doc = await Attendance.findOne({
        course: courseId,
        date: { $gte: start, $lte: end },
        period: p,
      }).select("date period records");

      if (!doc) {
        return res.status(404).json({ message: `No attendance found for Period ${p} on this date` });
      }

      return res.json({
        date: doc.date.toISOString().slice(0, 10),
        period: doc.period,
        records: doc.records || [],
      });
    }

    // Legacy fallback: find old doc without period
    const legacy = await Attendance.findOne({
      course: courseId,
      date: { $gte: start, $lte: end },
      period: { $exists: false },
    }).select("date numClasses records");

    if (!legacy) {
      return res.status(404).json({ message: "No attendance found for this date" });
    }

    return res.json({
      date: legacy.date.toISOString().slice(0, 10),
      period: 1,
      legacy: true,
      numClasses: Number(legacy.numClasses || 1),
      records: legacy.records || [],
    });
  } catch (err) {
    console.error("getAttendanceByDay error:", err);
    return res.status(500).json({ message: "Failed to fetch attendance" });
  }
};

// -------------------- UPDATE (day + period) --------------------
// PUT /api/attendance/day  body: { courseId, date, period, records }
const updateAttendanceByDay = async (req, res) => {
  try {
    const teacherId = req.user?.userId || req.user?.id;
    if (!teacherId) return res.status(401).json({ message: "Unauthorized" });

    const { courseId, date, period, records } = req.body;
    if (!courseId || !date || !period || !Array.isArray(records)) {
      return res.status(400).json({ message: "courseId, date, period and records are required" });
    }

    const course = await Course.findOne({ _id: courseId, createdBy: teacherId });
    if (!course) return res.status(404).json({ message: "Course not found for this teacher" });

    const { start, end } = dayRange(date);
    const p = Number(period);

    const doc = await Attendance.findOne({
      course: courseId,
      date: { $gte: start, $lte: end },
      period: p,
    });

    if (!doc) {
      return res.status(404).json({ message: `No attendance found for Period ${p} on this date` });
    }

    doc.records = records.map((r) => ({
      roll: String(r.roll),
      present: !!r.present,
    }));

    await doc.save();

    return res.json({
      message: "Attendance updated successfully",
      date: doc.date.toISOString().slice(0, 10),
      period: doc.period,
      records: doc.records,
    });
  } catch (err) {
    console.error("updateAttendanceByDay error:", err);
    return res.status(500).json({ message: "Failed to update attendance" });
  }
};

// -------------------- COPY (same or different courses) --------------------
// POST /api/attendance/copy — preview: true performs a read-only comparison.
// Commit rechecks both courses, the source records, target roster and target state.
const copyAttendancePeriod = async (req, res) => {
  try {
    const teacherId = req.user?.userId || req.user?.id;
    if (!teacherId) return res.status(401).json({ message: "Unauthorized" });
    const { courseId, sourceDate, sourcePeriod, targetDate, targetPeriod,
      overwrite = false, preview = false, reviewKey, decisions = [] } = req.body || {};
    // courseId remains supported for older same-course clients.
    const sourceCourseId = req.body?.sourceCourseId || courseId;
    const targetCourseId = req.body?.targetCourseId || sourceCourseId;
    const validId = value => typeof value === "string" && /^[a-f0-9]{24}$/i.test(value);
    const validDate = value => typeof value === "string" && /^\d{4}-\d{2}-\d{2}$/.test(value) &&
      !Number.isNaN(dateOnly(value).getTime()) && dateOnly(value).toISOString().slice(0, 10) === value;
    const sourceP = Number(sourcePeriod), targetP = Number(targetPeriod);
    if (!validId(sourceCourseId) || !validId(targetCourseId) || !validDate(sourceDate) || !validDate(targetDate) ||
        !Number.isInteger(sourceP) || sourceP < 1 || sourceP > 20 || !Number.isInteger(targetP) || targetP < 1 || targetP > 20 ||
        typeof overwrite !== "boolean" || typeof preview !== "boolean") {
      return res.status(400).json({ message: "Select valid source and target courses, dates and periods." });
    }
    const [sourceCourse, targetCourse] = await Promise.all([
      Course.findOne({ _id: sourceCourseId, createdBy: teacherId }),
      Course.findOne({ _id: targetCourseId, createdBy: teacherId }),
    ]);
    if (!sourceCourse || !targetCourse) return res.status(404).json({ message: "Source or target course not found for this teacher." });
    const sameCourse = String(sourceCourse._id) === String(targetCourse._id);
    if (sameCourse && sourceDate === targetDate && sourceP === targetP) {
      return res.status(400).json({ message: "Source and target attendance cannot be the same." });
    }
    const sourceRange = dayRange(sourceDate), targetRange = dayRange(targetDate);
    const sourceQuery = { course: sourceCourse._id, date: { $gte: sourceRange.start, $lte: sourceRange.end } };
    const targetQuery = { course: targetCourse._id, date: { $gte: targetRange.start, $lte: targetRange.end } };
    const [periodSource, target, targetLegacy, enrollments] = await Promise.all([
      Attendance.findOne({ ...sourceQuery, period: sourceP }).lean(),
      Attendance.findOne({ ...targetQuery, period: targetP }).lean(),
      Attendance.findOne({ ...targetQuery, period: { $exists: false }, numClasses: { $gte: targetP } }).lean(),
      Enrollment.find({ course: targetCourse._id }).populate("student", "username name").lean(),
    ]);
    const source = periodSource || await Attendance.findOne({ ...sourceQuery, period: { $exists: false }, numClasses: { $gte: sourceP } }).lean();
    if (!source) return res.status(404).json({ message: `No attendance found for Period ${sourceP} on ${sourceDate}.` });
    // Combined legacy periods cannot be individually replaced safely.
    if (targetLegacy && !target) return res.status(409).json({ message: "The target period belongs to a legacy combined attendance record. Choose another target period." });
    if (target && !overwrite) return res.status(409).json({ message: `Attendance already exists for Period ${targetP} on ${targetDate}. Enable replacement to continue.` });
    if (enrollments.some(enrollment => !enrollment.student?.username)) return res.status(409).json({ message: "The target course has an invalid student enrollment. Correct its roster before copying." });
    const roster = enrollments.map(({ student }) => ({ roll: String(student.username), name: student.name || "" }))
      .sort((a, b) => a.roll.localeCompare(b.roll, undefined, { numeric: true }));
    if (!roster.length) return res.status(400).json({ message: "The target course has no enrolled students." });
    const plan = matchAttendance(source.records, roster);
    const key = previewKey({ teacherId: String(teacherId), sourceCourseId: String(sourceCourse._id), targetCourseId: String(targetCourse._id), sourceDate, sourceP, targetDate, targetP, overwrite,
      sourceId: String(source._id), sourceRecords: source.records, roster, targetId: target ? String(target._id) : null, targetUpdatedAt: target?.updatedAt, targetRecords: target?.records });
    const summary = { sourceTotal: plan.sourceTotal, targetTotal: plan.targetTotal,
      matched: plan.matched.length, matchedPresent: plan.matched.filter(student => student.present).length,
      matchedAbsent: plan.matched.filter(student => !student.present).length,
      unmatched: plan.unmatched.length, sourceOnly: plan.sourceOnly.length, targetExists: Boolean(target) };
    if (preview) return res.json({ reviewKey: key, summary, unmatched: plan.unmatched });
    // Older same-course callers remain compatible when no manual decisions are needed.
    const legacyRequest = !req.body?.sourceCourseId && !req.body?.targetCourseId && sameCourse && !plan.unmatched.length && !plan.sourceOnly.length;
    if ((!legacyRequest || reviewKey) && reviewKey !== key) return res.status(409).json({ code: "COPY_REVIEW_REQUIRED", message: "Attendance or enrollment has changed, or no preview was made. Review the latest comparison before copying." });
    const records = resolveAttendance(plan, decisions);
    if (!records) return res.status(400).json({ message: "Choose Present or Absent for every unmatched target student." });
    let action = "created";
    if (target) {
      // Protect against changes made after the comparison was calculated.
      const result = await Attendance.updateOne({ _id: target._id, updatedAt: target.updatedAt ?? { $exists: false }, records: target.records },
        { $set: { records, section: targetCourse.section, numClasses: 1 } }, { runValidators: true });
      if (!result.matchedCount) return res.status(409).json({ code: "COPY_REVIEW_REQUIRED", message: "Target attendance changed. Review again before replacing it." });
      action = "overwritten";
    } else {
      await Attendance.create({ teacher: teacherId, course: targetCourse._id, section: targetCourse.section,
        date: dateOnly(targetDate), period: targetP, numClasses: 1, records });
    }
    const present = records.filter(record => record.present).length;
    return res.json({ message: `Attendance ${action} successfully.`, action,
      source: { courseId: sourceCourseId, date: sourceDate, period: sourceP },
      target: { courseId: targetCourseId, date: targetDate, period: targetP },
      totalStudents: records.length, present, absent: records.length - present, summary });
  } catch (err) {
    console.error("copyAttendancePeriod error:", err);
    if (err?.code === 11000) return res.status(409).json({ code: "COPY_REVIEW_REQUIRED", message: "Target attendance already exists. Review again before replacing it." });
    return res.status(500).json({ message: "Failed to copy attendance" });
  }
};

// -------------------- DELETE (day + period) --------------------
// DELETE /api/attendance/day?courseId=...&date=YYYY-MM-DD&period=1
const deleteAttendanceByDay = async (req, res) => {
  try {
    const teacherId = req.user?.userId || req.user?.id;
    if (!teacherId) return res.status(401).json({ message: "Unauthorized" });

    const { courseId, date, period } = req.query;

    if (!courseId || !date || !period) {
      return res
        .status(400)
        .json({ message: "courseId, date and period are required" });
    }

    const course = await Course.findOne({ _id: courseId, createdBy: teacherId });
    if (!course) {
      return res.status(404).json({ message: "Course not found for this teacher" });
    }

    const { start, end } = dayRange(date);
    const p = Number(period);

    const deleted = await Attendance.findOneAndDelete({
      course: courseId,
      date: { $gte: start, $lte: end },
      period: p,
    });

    if (!deleted) {
      return res
        .status(404)
        .json({ message: `No attendance found for Period ${p} on this date` });
    }

    return res.json({
      message: `Attendance deleted successfully for Period ${p}`,
      date,
      period: p,
    });
  } catch (err) {
    console.error("deleteAttendanceByDay error:", err);
    return res.status(500).json({ message: "Failed to delete attendance" });
  }
};

module.exports = {
  createAttendance,
  createAttendanceBulk,
  getAttendanceSheet,
  getStudentAttendanceSheet,
  getStudentAttendanceAlerts,
  getAttendanceByDay,
  getAttendanceSessions,
  updateAttendanceByDay,
  copyAttendancePeriod,
  deleteAttendanceByDay,
};