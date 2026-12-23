const mongoose = require("mongoose");
const Complaint = require("../models/Complaint");
const Course = require("../models/Course");
const Enrollment = require("../models/Enrollment");
const Assessment = require("../models/Assessment");
const Attendance = require("../models/Attendance");
const { withAttendanceStats } = require("../utils/issueAttendanceStats");
const { categoryAccess, requiredAttendanceSessions, formatIssueSettings, normalizeOverride, CATEGORY_KEYS } = require("../utils/issueSettings");
const { uploadIssueAttachments, cleanupAttachments, attachSignedIssueFiles } = require("../utils/issueAttachments");

const ALLOWED_STATUS = ["open", "in_review", "resolved", "rejected"];
const dateOnly = (ymd) => new Date(`${ymd}T00:00:00.000Z`);
const sessionKey = (ref) => `${ref.date}:${Number(ref.period)}`;
const issueKey = (student, course, ref) => `${student}:${course}:${ref.date}:${Number(ref.period)}`;
const hasValidDate = (value) => typeof value === "string" && /^\d{4}-\d{2}-\d{2}$/.test(value) &&
  !Number.isNaN(Date.parse(`${value}T00:00:00Z`)) &&
  new Date(`${value}T00:00:00Z`).toISOString().slice(0, 10) === value;
const errorWithStatus = (message, status = 400, code) => Object.assign(new Error(message), { status, code });
const getRefs = (issue) => {
  if (issue.attendanceRefs?.length) return issue.attendanceRefs;
  return issue.attendanceRef?.date ? [issue.attendanceRef] : [];
};

function parseRefs(body) {
  let raw = body.attendanceRefs;
  if (typeof raw === "string") {
    try { raw = JSON.parse(raw); } catch { throw errorWithStatus("Invalid attendance dates format"); }
  }
  if (!Array.isArray(raw)) {
    let ref = body.attendanceRef;
    if (typeof ref === "string") {
      try { ref = JSON.parse(ref); } catch { throw errorWithStatus("Invalid attendance date format"); }
    }
    raw = ref ? [ref] : [];
  }
  if (!raw.length) throw errorWithStatus("Select at least one attendance session");
  if (raw.length > 200) throw errorWithStatus("Too many selected sessions");
  const refs = raw.map((row) => ({ date: row?.date, period: Number(row?.period) }));
  for (const ref of refs) {
    if (!hasValidDate(ref.date) || !Number.isInteger(ref.period) || ref.period < 1 || ref.period > 20) {
      throw errorWithStatus("Each session must have a valid date and period (1–20)");
    }
  }
  if (new Set(refs.map(sessionKey)).size !== refs.length) {
    throw errorWithStatus("Remove duplicate selected attendance sessions");
  }
  return refs;
}

async function attendanceContext(courseId, roll, session) {
  // Same expansion/counting rule as /attendance/student-sheet, including legacy documents.
  const docs = await Attendance.find({ course: courseId }).select("date period numClasses records").session(session || null).lean();
  const all = new Map();
  let total = 0;
  let present = 0;
  for (const doc of docs) {
    const date = doc.date.toISOString().slice(0, 10);
    const single = Number.isInteger(doc.period) && doc.period >= 1;
    const count = single ? 1 : Math.max(1, Math.trunc(Number(doc.numClasses) || 1));
    const status = !!(doc.records || []).find((r) => String(r.roll) === String(roll))?.present;
    for (let p = 1; p <= count; p += 1) {
      const ref = { date, period: single ? doc.period : p };
      all.set(sessionKey(ref), { status, legacy: !single && count > 1 });
      total += 1;
      if (status) present += 1;
    }
  }
  return { all, total, present };
}

async function findDuplicatedRefs(studentId, courseId, refs, excludeId, session) {
  const records = await Complaint.find({
    student: studentId, course: courseId, category: "attendance",
    ...(excludeId ? { _id: { $ne: excludeId } } : {}),
    $or: [
      { "attendanceRefs.date": { $in: refs.map((x) => x.date) } },
      { "attendanceRef.date": { $in: refs.map((x) => x.date) } },
    ],
  }).select("attendanceRef attendanceRefs status").session(session || null).lean();
  const taken = new Set(records.flatMap((item) => getRefs(item).map(sessionKey)));
  return refs.filter((ref) => taken.has(sessionKey(ref)));
}

async function signSingle(doc) {
  return (await attachSignedIssueFiles([doc]))[0];
}

// Serialize issue mutations for the same enrollment, including disjoint attendance
// selections. Transactions also make approval and attendance writes atomic.
const PENDING = ["open", "in_review"];
async function lockEnrollment(student, course, session) {
  const enrolled = await Enrollment.findOneAndUpdate({ student, course },
    { $inc: { __v: 1 } }, { session, timestamps: false });
  if (!enrolled) throw errorWithStatus("Student is no longer enrolled in this course", 403);
}
const revisionOf = (issue) => Number(issue.studentRevision || 0);
function checkRevision(issue, expected) {
  // Older clients may still handle untouched records, but must not approve a
  // student's changed application without the revision they actually reviewed.
  if ((expected == null && revisionOf(issue) !== 0) ||
      (expected != null && (!Number.isInteger(Number(expected)) || Number(expected) !== revisionOf(issue)))) {
    throw errorWithStatus("This issue has been updated. Reload it and review the latest application before continuing.", 409, "ISSUE_CHANGED");
  }
}
async function validateStudentSubmission({ studentId, courseId, assessmentId, category, message, files, body, excludeId, session }) {
    if (!mongoose.isValidObjectId(courseId)) {
      throw errorWithStatus("A valid course is required");
    }
    if (!["marks", "attendance", "general"].includes(category)) {
      throw errorWithStatus("Invalid issue category");
    }
    if (files.length > 5) throw errorWithStatus("You can attach up to 5 files");
    if (category === "attendance" && files.some((file) => !file.size)) {
      throw errorWithStatus("Empty attachments are not supported");
    }
    if (!message && (category !== "attendance" || files.length === 0)) {
      throw errorWithStatus(category === "attendance"
        ? "Attach at least one supporting file or write an application"
        : "Written application is required");
    }

    const course = await Course.findById(courseId).select("createdBy archived complaintSettings").session(session || null);
    if (!course || course.archived) throw errorWithStatus("Course not found", 404);
    const access = categoryAccess(course.complaintSettings, category);
    if (!access.allowed) throw errorWithStatus(access.message, 403);
    if (!await Enrollment.exists({ course: courseId, student: studentId }).session(session || null)) {
      throw errorWithStatus("You are not enrolled in this course", 403);
    }
    if (assessmentId) {
      if (!mongoose.isValidObjectId(assessmentId) ||
          !await Assessment.exists({ _id: assessmentId, course: courseId }).session(session || null)) {
        throw errorWithStatus("Invalid assessment for this course");
      }
    }
    if (category === "marks" && !assessmentId) {
      throw errorWithStatus("Select an assessment for a marks issue");
    }
    if (category !== "marks" && assessmentId) {
      throw errorWithStatus("Assessments are only supported for marks issues");
    }
    if (category === "marks" && files.length) {
      throw errorWithStatus("Attachments are supported for general and attendance issues");
    }

    let refs = [];
    if (category === "attendance") {
      refs = parseRefs(body);
      const user = await require("../models/User").findById(studentId).select("username").session(session || null).lean();
      const roll = String(user?.username || "").trim();
      if (!roll) throw errorWithStatus("Student roll not found");
      const context = await attendanceContext(courseId, roll, session);
      if (!context.total) throw errorWithStatus("No recorded attendance sessions for this course");
      const target = formatIssueSettings(course.complaintSettings).attendanceTargetPercentage;
      const needed = requiredAttendanceSessions(context.present, context.total, target);
      if (needed === 0) {
        throw errorWithStatus(`You already meet the ${target}% attendance requirement`, 403);
      }
      const pendingIssues = await Complaint.find({ student: studentId, course: courseId,
        category: "attendance", status: { $in: ["open", "in_review"] },
        ...(excludeId ? { _id: { $ne: excludeId } } : {}) })
        .select("attendanceRef attendanceRefs").session(session || null).lean();
      const pendingAbsent = new Set(pendingIssues.flatMap(getRefs).filter((ref) =>
        context.all.has(sessionKey(ref)) && !context.all.get(sessionKey(ref)).status).map(sessionKey));
      const remaining = Math.max(0, needed - pendingAbsent.size);
      if (!remaining) {
        throw errorWithStatus("Your pending attendance applications already cover the remaining requirement", 409);
      }
      if (refs.length > remaining) {
        throw errorWithStatus(`You may select at most ${remaining} more session${remaining === 1 ? "" : "s"} to reach ${target}% attendance`);
      }
      for (const ref of refs) {
        const session = context.all.get(sessionKey(ref));
        if (!session) throw errorWithStatus(`${ref.date} (P${ref.period}) is not a recorded class`);
        if (session.status) throw errorWithStatus(`${ref.date} (P${ref.period}) is already marked present`);
        if (session.legacy) {
          // Legacy documents represent all periods by a single status; never silently
          // change multiple classes when a student selected only one period.
          const sameDate = [...context.all.entries()].filter(([key, row]) =>
            key.startsWith(`${ref.date}:`) && row.legacy).map(([key]) => key);
          if (sameDate.some((key) => !refs.some((r) => sessionKey(r) === key))) {
            throw errorWithStatus(`All periods on ${ref.date} share one legacy record; please select all periods on that date`);
          }
        }
      }
      const duplicates = await findDuplicatedRefs(studentId, courseId, refs, excludeId, session);
      if (duplicates.length) {
        throw errorWithStatus(`Already reported: ${duplicates.map((r) => `${r.date} (P${r.period})`).join(", ")}`, 409, "DUPLICATE_ATTENDANCE_COMPLAINT");
      }
    }

    const teacherEnrollment = await Enrollment.findOne({ course: courseId, teacher: { $ne: null } })
      .select("teacher").session(session || null).lean();
    const teacher = course.createdBy || teacherEnrollment?.teacher;
    if (!teacher) throw errorWithStatus("No teacher assigned to this course");
    return { refs, teacher };

}

function attendanceFields(student, course, refs) {
  const keys = refs.map((ref) => issueKey(student, course, ref));
  return { attendanceRefs: refs, attendanceRef: refs.length === 1 ? refs[0] : null,
    attendanceDedupKeys: keys, attendanceDedupKey: refs.length === 1 ? keys[0] : undefined };
}
function parseRetainedFiles(raw, issue) {
  if (raw === undefined) return [...(issue.attachments || [])];
  let ids;
  try { ids = typeof raw === "string" ? JSON.parse(raw) : raw; } catch { throw errorWithStatus("Invalid retained attachments"); }
  if (!Array.isArray(ids) || ids.some((id) => typeof id !== "string") || new Set(ids).size !== ids.length) {
    throw errorWithStatus("Invalid retained attachments");
  }
  const existing = new Map((issue.attachments || []).map((file) => [String(file._id), file]));
  if (ids.some((id) => !existing.has(id))) throw errorWithStatus("Attachment does not belong to this issue");
  return ids.map((id) => existing.get(id));
}
async function studentIssueResult(id) {
  const populated = await Complaint.findById(id).select("+attachments.storagePath")
    .populate("course", "code title section intake year semester")
    .populate("assessment", "name").populate("student", "name roll username");
  return signSingle(populated);
}
function sendStudentError(res, err) {
  if (err.code === 11000) return res.status(409).json({ code: "DUPLICATE_ATTENDANCE_COMPLAINT", message: "One or more selected attendance sessions have already been reported" });
  return res.status(err.status || 500).json({ code: err.code, message: err.status ? err.message : "Unable to save issue. Please try again." });
}
async function createStudentComplaint(req, res) {
  let uploaded = [];
  let committed = false;
  try {
    const studentId = req.user?.userId;
    if (!studentId) throw errorWithStatus("Unauthorized", 401);
    const body = req.body || {};
    const { courseId, assessmentId, category = "marks" } = body;
    const message = typeof body.message === "string" ? body.message.trim() : "";
    const files = req.files || [];
    const input = { studentId, courseId, assessmentId, category, message, files, body };
    await validateStudentSubmission(input);
    uploaded = await uploadIssueAttachments(files, studentId, courseId);
    const id = await mongoose.connection.transaction(async (session) => {
      await lockEnrollment(studentId, courseId, session);
      const { refs, teacher } = await validateStudentSubmission({ ...input, session });
      const payload = { student: studentId, teacher, course: courseId, category, message,
        assessment: category === "marks" ? assessmentId : null, status: "open", attachments: uploaded };
      if (category === "attendance") Object.assign(payload, attendanceFields(studentId, courseId, refs));
      const [created] = await Complaint.create([payload], { session });
      return created._id;
    });
    committed = true;
    res.status(201).json(await studentIssueResult(id));
  } catch (err) {
    if (!committed && uploaded.length && !err.hasErrorLabel?.("UnknownTransactionCommitResult")) await cleanupAttachments(uploaded);
    console.error("createStudentComplaint error:", err);
    return sendStudentError(res, err);
  }
}

async function updateStudentComplaint(req, res) {
  let uploaded = [];
  let committed = false;
  try {
    const studentId = req.user?.userId;
    if (!studentId) throw errorWithStatus("Unauthorized", 401);
    const id = req.params.id;
    if (!mongoose.isValidObjectId(id)) throw errorWithStatus("Issue not found", 404);
    const body = req.body || {};
    const files = req.files || [];
    const load = (session) => Complaint.findOne({ _id: id, student: studentId })
      .select("+attachments.storagePath +attendanceDedupKeys +attendanceDedupKey").session(session || null);
    function prepare(issue, session) {
      if (!issue) throw errorWithStatus("Issue not found", 404);
      if (!PENDING.includes(issue.status)) throw errorWithStatus("Approved or rejected issues cannot be edited", 409, "ISSUE_FINALIZED");
      if (body.expectedRevision == null) throw errorWithStatus("Reload this issue before editing", 409, "ISSUE_CHANGED");
      checkRevision(issue, body.expectedRevision);
      const category = issue.category || "marks";
      const courseId = String(issue.course);
      const assessmentId = issue.assessment ? String(issue.assessment) : undefined;
      if ((body.courseId && String(body.courseId) !== courseId) || (body.category && body.category !== category) ||
          (body.assessmentId && String(body.assessmentId) !== assessmentId)) throw errorWithStatus("Course, issue category and assessment cannot be changed");
      const retained = parseRetainedFiles(body.retainedAttachmentIds, issue);
      const message = typeof body.message === "string" ? body.message.trim() : String(issue.message || "").trim();
      const input = { studentId, courseId, assessmentId, category, message, files: [...retained, ...files],
        body: { ...body, attendanceRefs: body.attendanceRefs ?? getRefs(issue) }, excludeId: id, session };
      return { input, retained };
    }
    const initial = await load();
    const pre = prepare(initial);
    await validateStudentSubmission(pre.input);
    uploaded = await uploadIssueAttachments(files, studentId, pre.input.courseId);
    const removed = await mongoose.connection.transaction(async (session) => {
      await lockEnrollment(studentId, pre.input.courseId, session);
      const issue = await load(session);
      const { input, retained } = prepare(issue, session);
      const { refs } = await validateStudentSubmission(input);
      const keep = new Set(retained.map((file) => String(file._id)));
      const removedFiles = (issue.attachments || []).filter((file) => !keep.has(String(file._id)))
        .map((file) => ({ storagePath: file.storagePath }));
      issue.message = input.message;
      issue.attachments = [...retained.map((file) => file.toObject()), ...uploaded];
      if (input.category === "attendance") Object.assign(issue, attendanceFields(studentId, input.courseId, refs));
      issue.studentRevision = revisionOf(issue) + 1;
      issue.studentEditedAt = new Date();
      await issue.save({ session });
      return removedFiles;
    });
    committed = true;
    await cleanupAttachments(removed.filter((file) => file.storagePath));
    res.json(await studentIssueResult(id));
  } catch (err) {
    if (!committed && uploaded.length && !err.hasErrorLabel?.("UnknownTransactionCommitResult")) await cleanupAttachments(uploaded);
    console.error("updateStudentComplaint error:", err);
    return sendStudentError(res, err);
  }
}

async function getStudentComplaints(req, res) {
  try {
    const student = req.user?.userId;
    if (!student) return res.status(401).json({ message: "Unauthorized" });
    // Do not delete historical requests when a student is unenrolled.
    // Restrict both teacher and student lists to current course enrollment.
    const enrollments = await Enrollment.find({ student }).select("course").lean();
    const activeCourseIds = enrollments.map((row) => row.course);
    const results = await Complaint.find({ student, course: { $in: activeCourseIds } })
      .select("+attachments.storagePath")
      .populate("course", "code title section intake year semester")
      .populate("assessment", "name").sort({ createdAt: -1 });
    res.json(await attachSignedIssueFiles(results.filter((item) => item.course)));
  } catch (err) {
    console.error("getStudentComplaints error", err);
    res.status(500).json({ message: "Could not load issues" });
  }
}

async function getTeacherComplaints(req, res) {
  try {
    const teacher = req.user.userId;
    const owned = await Course.find({ createdBy: teacher, archived: { $ne: true } }).select("_id");
    const results = await Complaint.find({
      $or: [{ teacher }, { course: { $in: owned.map((c) => c._id) } }],
    }).select("+attachments.storagePath")
      .populate({
        path: "course", select: "code title section intake year semester archived createdBy",
        match: { archived: { $ne: true } },
      })
      .populate("student", "username name roll")
      .populate("assessment", "name").sort({ createdAt: -1 });
    // Keep submitted issues intact, but only expose those whose student is CURRENTLY
    // enrolled in the issue's course. Re-enrollment makes the history visible again.
    const visibleCourses = results.filter((c) => c.course);
    const pairs = await Enrollment.find({
      course: { $in: [...new Set(visibleCourses.map((c) => String(c.course._id)))] },
      student: { $in: [...new Set(visibleCourses.map((c) => String(c.student?._id || c.student)))] },
    }).select('course student').lean();
    const active = new Set(pairs.map((e) => `${e.course}:${e.student}`));
    const visible = visibleCourses.filter((c) => active.has(`${c.course._id}:${c.student?._id || c.student}`));
    res.json(await attachSignedIssueFiles(await withAttendanceStats(visible)));
  } catch (err) {
    console.error("getTeacherComplaints error", err);
    res.status(500).json({ message: "Could not load issues" });
  }
}

function isTeacherAuthorized(issue, teacher) {
  return String(issue.teacher || "") === String(teacher) ||
    String(issue.course?.createdBy || "") === String(teacher);
}

async function populatedIssue(id) {
  const doc = await Complaint.findById(id).select("+attachments.storagePath")
    .populate("student", "name roll username")
    .populate("course", "code title section intake year semester createdBy")
    .populate("assessment", "name");
  return (await attachSignedIssueFiles(await withAttendanceStats([doc])))[0];
}

async function replyToComplaint(req, res) {
  try {
    const id = await mongoose.connection.transaction(async (session) => {
      const issue = await Complaint.findById(req.params.id).session(session).populate("course", "createdBy");
      if (!issue) throw errorWithStatus("Issue not found", 404);
      if (!isTeacherAuthorized(issue, req.user.userId)) throw errorWithStatus("Not allowed to update this issue", 403);
      await lockEnrollment(issue.student, issue.course._id || issue.course, session);
      const { reply, status, expectedRevision } = req.body;
      checkRevision(issue, expectedRevision);
      if (reply !== undefined) issue.reply = String(reply).trim();
      if (status !== undefined) {
        if (!ALLOWED_STATUS.includes(status)) throw errorWithStatus("Invalid status");
        if (issue.category === "attendance" && status === "resolved") throw errorWithStatus("Use Resolve & Update Attendance for attendance issues");
        issue.status = status;
      }
      await issue.save({ session });
      return issue._id;
    });
    res.json(await populatedIssue(id));
  } catch (err) {
    console.error("replyToComplaint error", err);
    res.status(err.status || 500).json({ code: err.code, message: err.status ? err.message : "Could not update issue" });
  }
}

async function resolveAttendanceComplaint(req, res) {
  try {
    const result = await mongoose.connection.transaction(async (session) => {
      const teacher = req.user.userId;
      const selected = await Complaint.findById(req.params.id).session(session);
      if (!selected) throw errorWithStatus("Issue not found", 404);
      const course = await Course.findById(selected.course).select("createdBy").session(session);
      if (!isTeacherAuthorized({ teacher: selected.teacher, course }, teacher)) throw errorWithStatus("Not allowed to update this issue", 403);
      await lockEnrollment(selected.student, selected.course, session);
      if (selected.category !== "attendance") throw errorWithStatus("This is not an attendance issue");
      if (!["open", "in_review"].includes(selected.status)) {
        throw errorWithStatus("Only pending attendance issues can be approved", 409);
      }
      const student = await require("../models/User").findById(selected.student).select("username").session(session).lean();
      const roll = String(student?.username || "").trim();
      if (!roll) throw errorWithStatus("Student roll not found");
      const includeOthers = req.body?.includePendingForStudent === true;
      const pending = includeOthers
        ? await Complaint.find({ student: selected.student, course: selected.course,
          category: "attendance", status: { $in: ["open", "in_review"] } }).session(session)
        : [selected];
      checkRevision(selected, req.body?.expectedRevision);
      const reviewed = req.body?.reviewedRevisions;
      if (includeOthers && reviewed) {
        if (Object.keys(reviewed).length !== pending.length || pending.some((issue) => !Object.hasOwn(reviewed, String(issue._id)))) {
          throw errorWithStatus("The pending applications changed. Review the latest list before approving.", 409, "ISSUE_CHANGED");
        }
      }
      for (const issue of pending) checkRevision(issue, includeOthers ? reviewed?.[String(issue._id)] : req.body?.expectedRevision);
      const distinctRefs = [...new Map(pending.flatMap(getRefs).map((ref) => [sessionKey(ref), ref])).values()];
      if (!distinctRefs.length) throw errorWithStatus("No dates selected for the attendance issue");

      // Validate every record before writing anything. Retry after a transient error
      // is safe: already-present records are simply kept present.
      const docs = await Attendance.find({ course: selected.course,
        date: { $in: [...new Set(distinctRefs.map((ref) => ref.date))].map(dateOnly) } }).session(session);
      const matched = new Map();
      for (const ref of distinctRefs) {
        const doc = docs.find((item) =>
          item.date.toISOString().slice(0, 10) === ref.date &&
          (Number(item.period) === ref.period ||
            (item.period == null && ref.period <= Number(item.numClasses || 1))));
        if (!doc) throw errorWithStatus(`Attendance record not found: ${ref.date} (P${ref.period})`, 409);
        matched.set(sessionKey(ref), doc);
      }
      // For legacy multi-period documents all periods have a shared status.
      for (const ref of distinctRefs) {
        const doc = matched.get(sessionKey(ref));
        if (doc.period == null && Number(doc.numClasses || 1) > 1) {
          const allPeriods = Array.from({ length: Number(doc.numClasses) }, (_, i) => i + 1);
          if (allPeriods.some((p) => !matched.has(`${ref.date}:${p}`))) {
            throw errorWithStatus(`Cannot partially update the legacy multi-period attendance record on ${ref.date}. Include all its periods.`, 409);
          }
        }
      }

      const uniqueDocs = [...new Map([...matched.values()].map((doc) => [String(doc._id), doc])).values()];
      for (const doc of uniqueDocs) {
        // Explicit read-modify-write preserves legacy attendance record structure.
        const index = doc.records.findIndex((entry) => String(entry.roll) === roll);
        if (index < 0) doc.records.push({ roll, present: true });
        else doc.records[index].present = true;
        await doc.save({ session });
      }
      const reply = String(req.body?.reply || "").trim();
      const message = reply || `Attendance updated for ${distinctRefs.length} selected class${distinctRefs.length === 1 ? "" : "es"}.`;
      const ids = pending.map((issue) => issue._id);
      await Complaint.updateMany({ _id: { $in: ids }, status: { $in: ["open", "in_review"] } },
        { $set: { status: "resolved", reply: message } }, { session });
      return { ids, selectedId: selected._id, updatedSessions: distinctRefs.length };
    });
    const { ids, selectedId, updatedSessions } = result;
    const populated = await Complaint.find({ _id: { $in: ids } })
      .select("+attachments.storagePath")
      .populate("student", "username name roll")
      .populate("course", "code title section intake year semester createdBy")
      .populate("assessment", "name");
    const safe = await attachSignedIssueFiles(await withAttendanceStats(populated));
    res.json({ message: "Attendance updated and issues resolved", resolvedCount: safe.length,
      updatedSessions, complaints: safe,
      complaint: safe.find((x) => String(x._id) === String(selectedId)) });
  } catch (err) {
    console.error("resolveAttendanceComplaint error:", err);
    res.status(err.status || 500).json({ code: err.code, message: err.status ? err.message : "Unable to update attendance" });
  }
}

// Apply teacher-wide issue access to active courses only. Each course retains its
// original permanent settings when a temporary rule is installed.
async function bulkManageIssueAccess(req, res) {
  try {
    const teacher = req.user?.userId;
    if (!teacher) return res.status(401).json({ message: "Unauthorized" });
    const { action, categories } = req.body || {};
    const allowed = ["enable_all", "disable_all", "enable_categories", "disable_categories", "temporary", "clear_temporary"];
    if (!allowed.includes(action)) return res.status(400).json({ message: "Invalid bulk action" });
    const selected = Array.isArray(categories) ? [...new Set(categories)] : [];
    if (["enable_categories", "disable_categories"].includes(action) &&
      (!selected.length || selected.some((category) => !CATEGORY_KEYS.includes(category)))) {
      return res.status(400).json({ message: "Select one or more valid categories" });
    }
    let temporary = null;
    if (action === "temporary") {
      try { temporary = normalizeOverride(req.body.temporaryOverride, { strict: true }); }
      catch (err) { return res.status(400).json({ message: err.message }); }
    }
    const update = {};
    if (action === "enable_all") {
      update["complaintSettings.allowStudentComplaints"] = true;
      for (const cat of CATEGORY_KEYS) {
        update[`complaintSettings.categories.${cat}.enabled`] = true;
        update[`complaintSettings.categories.${cat}.startAt`] = null;
        update[`complaintSettings.categories.${cat}.endAt`] = null;
      }
    }
    if (action === "disable_all") update["complaintSettings.allowStudentComplaints"] = false;
    if (action === "enable_categories" || action === "disable_categories") {
      for (const cat of selected) {
        update[`complaintSettings.categories.${cat}.enabled`] = action === "enable_categories";
        update[`complaintSettings.categories.${cat}.startAt`] = null;
        update[`complaintSettings.categories.${cat}.endAt`] = null;
      }
    }
    if (action !== "temporary") {
      // Explicit teacher-wide immediate commands must win over scheduled rules.
      update["complaintSettings.temporaryOverride"] = null;
    } else {
      update["complaintSettings.temporaryOverride"] = temporary;
    }
    update["complaintSettings.updatedAt"] = new Date();
    const filter = { createdBy: teacher, archived: { $ne: true } };
    const result = await Course.updateMany(filter, { $set: update });
    const courses = await Course.find(filter).select("_id complaintSettings").lean();
    return res.json({ matchedCount: result.matchedCount, modifiedCount: result.modifiedCount,
      courses: courses.map((course) => ({ id: String(course._id), complaintSettings: formatIssueSettings(course) })) });
  } catch (err) {
    console.error("bulkManageIssueAccess error:", err);
    return res.status(500).json({ message: "Unable to update course access" });
  }
}

module.exports = {
  createStudentComplaint, updateStudentComplaint, getStudentComplaints, getTeacherComplaints,
  replyToComplaint, resolveAttendanceComplaint, bulkManageIssueAccess,
};
