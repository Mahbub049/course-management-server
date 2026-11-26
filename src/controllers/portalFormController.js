const mongoose = require('mongoose');
const Course = require('../models/Course');
const Enrollment = require('../models/Enrollment');
const PortalForm = require('../models/PortalForm');
const Submission = require('../models/PortalFormSubmission');
const Notice = require('../models/PortalFormNotice');
const NoticeRead = require('../models/PortalFormNoticeRead');
const Dispute = require('../models/PortalFormDispute');
const {
  uploadProjectSubmissionBuffer,
  deleteProjectSubmissionObject,
  createProjectSubmissionSignedUrl,
  sanitizeFileName,
} = require('../utils/projectSubmissionStorage');

const FIELD_TYPES = new Set(['short_text', 'long_text', 'number', 'email', 'date', 'select', 'radio', 'multi_select', 'checkbox', 'file']);
const idOf = (value) => String(value?._id || value || '');
const error = (code, message) => { const e = new Error(message); e.status = code; return e; };
const safe = (handler) => async (req, res) => {
  try { await handler(req, res); }
  catch (e) {
    if (e?.code === 11000) return res.status(409).json({ message: 'A selected member has already joined another group, or you already submitted. Refresh and try again.' });
    if (e?.name === 'CastError') return res.status(400).json({ message: 'Invalid record ID.' });
    if (e?.name === 'VersionError') return res.status(409).json({ message: 'Another group member updated this group. Refresh to see the latest roster before editing.' });
    console.error('Portal Forms:', e);
    res.status(e.status || 500).json({ message: e.status ? e.message : 'The form request could not be completed.' });
  }
};

async function teacherCourse(req, courseId) {
  if (!mongoose.isValidObjectId(courseId)) throw error(400, 'Invalid course ID.');
  const course = await Course.findOne({ _id: courseId, createdBy: req.user.userId });
  if (!course) throw error(404, 'Course not found or not yours.');
  return course;
}
async function studentCourse(req, courseId) {
  if (!mongoose.isValidObjectId(courseId)) throw error(400, 'Invalid course ID.');
  const enrolled = await Enrollment.exists({ course: courseId, student: req.user.userId });
  if (!enrolled) throw error(403, 'You are not enrolled in this course.');
}
async function teacherForm(req) {
  if (!mongoose.isValidObjectId(req.params.formId)) throw error(400, 'Invalid form ID.');
  const form = await PortalForm.findById(req.params.formId);
  if (!form) throw error(404, 'Form not found.');
  await teacherCourse(req, form.course);
  return form;
}
async function studentForm(req) {
  if (!mongoose.isValidObjectId(req.params.formId)) throw error(400, 'Invalid form ID.');
  const form = await PortalForm.findById(req.params.formId);
  if (!form || form.status === 'draft') throw error(404, 'This form is not available.');
  await studentCourse(req, form.course);
  return form;
}
function cleanFields(input) {
  if (!Array.isArray(input) || input.length > 25) throw error(400, 'Use up to 25 form questions.');
  const keys = new Set();
  return input.map((field, i) => {
    const key = String(field?.key || '').trim();
    const label = String(field?.label || '').trim().slice(0, 180);
    const type = String(field?.type || 'short_text');
    if (!/^[a-zA-Z0-9_]{1,50}$/.test(key) || ['__proto__', 'constructor', 'prototype'].includes(key) || keys.has(key) || !label || !FIELD_TYPES.has(type)) {
      throw error(400, `Invalid field at position ${i + 1}.`);
    }
    keys.add(key);
    const options = Array.isArray(field.options) ? [...new Set(field.options.map((v) => String(v).trim().slice(0, 100)).filter(Boolean))].slice(0, 30) : [];
    if (['select', 'radio', 'multi_select'].includes(type) && !options.length) throw error(400, `Add choices to ${label}.`);
    return { key, label, type, required: Boolean(field.required), options, hint: String(field.hint || '').slice(0, 250) };
  });
}
function formPayload(body) {
  const type = body.type === 'group' ? 'group' : ['general', 'submission'].includes(body.type) ? body.type : null;
  const title = String(body.title || '').trim().slice(0, 160);
  if (!type || !title) throw error(400, 'Form title and type are required.');
  const regularSize = Number(body.groupRules?.regularSize ?? 4);
  const regularLimit = body.groupRules?.regularLimit == null || body.groupRules?.regularLimit === '' ? null : Number(body.groupRules.regularLimit);
  const specialSize = Number(body.groupRules?.specialSize ?? 5);
  const specialLimit = Number(body.groupRules?.specialLimit ?? 1);
  if (![regularSize, specialSize, specialLimit].every(Number.isInteger) || (regularLimit !== null && (!Number.isInteger(regularLimit) || regularLimit < 0 || regularLimit > 100)) || regularSize < 2 || regularSize > 30 || specialSize < 2 || specialSize > 30 || specialLimit < 0 || specialLimit > 100 || (specialLimit && regularSize === specialSize)) {
    throw error(400, 'Group rules must use valid sizes (2–30) and a different exceptional size.');
  }
  let dueAt = null;
  if (body.dueAt) {
    dueAt = new Date(body.dueAt);
    if (Number.isNaN(dueAt.getTime())) throw error(400, 'Invalid deadline.');
  }
  return { title, type, description: String(body.description || '').trim().slice(0, 3000),
    status: ['draft', 'published', 'closed'].includes(body.status) ? body.status : 'draft',
    dueAt, fields: cleanFields(body.fields || []), groupNameEnabled: body.groupNameEnabled !== false, groupRules: { regularSize, regularLimit, specialSize, specialLimit } };
}
function sanitizedSubmission(item) {
  const obj = item?.toObject ? item.toObject() : item;
  if (!obj) return null;
  return { ...obj, attachments: (obj.attachments || []).map(({ storagePath: _omit, ...file }) => file) };
}
async function withSignedAttachments(item) {
  const obj = sanitizedSubmission(item);
  if (!obj) return null;
  obj.attachments = await Promise.all((item.attachments || []).map(async (file) => ({
    fieldKey: file.fieldKey, filename: file.filename, mimeType: file.mimeType, size: file.size,
    url: await createProjectSubmissionSignedUrl(file.storagePath, 900).catch(() => ''),
  })));
  return obj;
}

exports.listTeacher = safe(async (req, res) => {
  await teacherCourse(req, req.params.courseId);
  const forms = await PortalForm.find({ course: req.params.courseId }).sort({ createdAt: -1 }).lean();
  const counts = await Submission.aggregate([
    { $match: { course: new mongoose.Types.ObjectId(req.params.courseId) } },
    { $group: { _id: '$form', count: { $sum: 1 } } },
  ]);
  const countById = new Map(counts.map((row) => [String(row._id), row.count]));
  res.json(forms.map((form) => ({ ...form, responseCount: countById.get(idOf(form._id)) || 0 })));
});
exports.getCourseRoster = safe(async (req, res) => {
  await teacherCourse(req, req.params.courseId);
  const studentIds = await Enrollment.distinct('student', { course: req.params.courseId });
  res.json({ studentCount: studentIds.length });
});
exports.create = safe(async (req, res) => {
  await teacherCourse(req, req.params.courseId);
  const payload = formPayload(req.body);
  const form = await PortalForm.create({ ...payload, course: req.params.courseId, createdBy: req.user.userId });
  res.status(201).json(form);
});
exports.update = safe(async (req, res) => {
  const form = await teacherForm(req);
  const payload = formPayload(req.body);
  const hasResponses = await Submission.exists({ form: form._id });
  if (hasResponses && (
    payload.type !== form.type ||
    JSON.stringify(payload.fields) !== JSON.stringify(form.fields.map((f) => ({ key: f.key, label: f.label, type: f.type, required: f.required, options: f.options, hint: f.hint }))) ||
    ['regularSize', 'specialSize', 'specialLimit'].some((k) => Number(payload.groupRules[k]) !== Number(form.groupRules[k]))
  )) throw error(409, 'Responses already exist. Group rules and form fields cannot be changed. You may update the title, instructions, deadline and availability.');
  if (hasResponses && payload.type === 'group' && payload.groupRules.regularLimit !== form.groupRules.regularLimit) {
    const registered = await Submission.find({ form: form._id }).select('members isSpecialGroup').lean();
    const occupied = registered.filter((entry) => !entry.isSpecialGroup && entry.members.length > 0).length;
    if (payload.groupRules.regularLimit !== null && payload.groupRules.regularLimit < occupied) {
      throw error(409, `Already ${occupied} regular groups are registered. Set the limit to ${occupied} or more.`);
    }
    form.regularTaken = occupied;
  }
  Object.assign(form, payload);
  await form.save();
  res.json(form);
});
exports.remove = safe(async (req, res) => {
  const form = await teacherForm(req);
  if (await Submission.exists({ form: form._id })) throw error(409, 'This form has responses. Close it instead.');
  const notices = await Notice.find({ form: form._id }).select('_id').lean();
  await Promise.all([NoticeRead.deleteMany({ notice: { $in: notices.map((n) => n._id) } }), Notice.deleteMany({ form: form._id }), Dispute.deleteMany({ form: form._id })]);
  await form.deleteOne();
  res.json({ message: 'Form deleted.' });
});
exports.teacherDetails = safe(async (req, res) => {
  const form = await teacherForm(req);
  const [enrollments, submissions, notices, disputes] = await Promise.all([
    Enrollment.find({ course: form.course }).populate('student', 'name username').lean(),
    Submission.find({ form: form._id }).sort({ createdAt: 1 }).populate('submittedBy createdByStudent members', 'name username'),
    Notice.find({ form: form._id }).sort({ createdAt: -1 }).lean(),
    Dispute.find({ form: form._id }).populate('reportedBy', 'name username').sort({ createdAt: -1 }).lean(),
  ]);
  res.json({ form, students: enrollments.map((e) => ({ id: e.student?._id, roll: e.student?.username, name: e.student?.name })).filter((s) => s.id),
    submissions: await Promise.all(submissions.map(withSignedAttachments)), notices, disputes });
});
exports.listStudent = safe(async (req, res) => {
  const enrolled = await Enrollment.find({ student: req.user.userId }).select('course').lean();
  const courseIds = enrolled.map((e) => e.course);
  const forms = await PortalForm.find({ course: { $in: courseIds }, status: { $in: ['published', 'closed'] } }).populate('course', 'code title section').sort({ createdAt: -1 }).lean();
  const submissions = await Submission.find({ form: { $in: forms.map((f) => f._id) },
    $or: [{ submittedBy: req.user.userId }, { members: req.user.userId }] }).select('form submittedBy members groupName').lean();
  const byForm = new Map(submissions.map((s) => [idOf(s.form), s]));
  res.json(forms.map((f) => ({ ...f, mySubmission: byForm.get(idOf(f._id)) || null })));
});
exports.studentDetails = safe(async (req, res) => {
  const form = await studentForm(req);
  const [enrollments, own, submissions, notices, myDisputes] = await Promise.all([
    Enrollment.find({ course: form.course }).populate('student', 'name username').lean(),
    Submission.findOne({ form: form._id, $or: [{ submittedBy: req.user.userId }, { members: req.user.userId }] }).populate('submittedBy createdByStudent members', 'name username'),
    form.type === 'group' ? Submission.find({ form: form._id }).select('members').lean() : [],
    Notice.find({ form: form._id }).sort({ createdAt: -1 }).lean(),
    Dispute.find({ form: form._id, reportedBy: req.user.userId }).sort({ createdAt: -1 }).lean(),
  ]);
  const taken = new Set(submissions.flatMap((s) => (s.members || []).map(idOf)));
  const userId = String(req.user.userId);
  const visibleNotices = notices.filter((n) => n.audience === 'all' ||
    (n.audience === 'student' && idOf(n.targetId) === userId) ||
    (n.audience === 'group' && own && idOf(n.targetId) === idOf(own._id)));
  // Do not expose unavailable students to other groups. Members of the student's
  // own group remain visible so any group member can edit their current roster.
  const ownMembers = new Set((own?.members || []).map(idOf));
  res.json({ form, selfId: req.user.userId, students: form.type === 'group' ? enrollments.map((e) => ({
    id: e.student?._id, roll: e.student?.username, name: e.student?.name,
    available: !taken.has(idOf(e.student?._id)) || ownMembers.has(idOf(e.student?._id)),
  })).filter((e) => e.id && e.available) : [],
    mySubmission: await withSignedAttachments(own), notices: visibleNotices,
    disputes: myDisputes, specialRemaining: Math.max(0, form.groupRules.specialLimit - form.specialTaken),
    regularRemaining: form.groupRules.regularLimit == null ? null : Math.max(0, form.groupRules.regularLimit - form.regularTaken) });
});
function validateAnswers(form, value, uploads) {
  const raw = value && typeof value === 'object' && !Array.isArray(value) ? value : {};
  const answers = {};
  const byKey = new Map(form.fields.map((field) => [field.key, field]));
  for (const f of uploads) {
    const key = f.fieldname.replace(/^file_/, '');
    if (!f.fieldname.startsWith('file_') || byKey.get(key)?.type !== 'file' || uploads.filter((x) => x.fieldname === f.fieldname).length !== 1) {
      throw error(400, 'Unexpected or duplicate file attachment.');
    }
  }
  for (const field of form.fields) {
    if (field.type === 'file') {
      if (field.required && !uploads.some((f) => f.fieldname === `file_${field.key}`)) throw error(400, `${field.label} is required.`);
      continue;
    }
    const value = raw[field.key];
    const blank = value === undefined || value === null || value === '' || (Array.isArray(value) && !value.length);
    if (field.required && (blank || (field.type === 'checkbox' && value !== true))) throw error(400, `${field.label} is required.`);
    if (blank) continue;
    if (field.type === 'checkbox') {
      if (typeof value !== 'boolean') throw error(400, `Invalid answer for ${field.label}.`);
      answers[field.key] = value;
    } else if (field.type === 'multi_select') {
      if (!Array.isArray(value) || value.length > 30 || value.some((v) => !field.options.includes(v))) throw error(400, `Invalid choices for ${field.label}.`);
      answers[field.key] = [...new Set(value)];
    } else if (field.type === 'number') {
      if (value === '' || !Number.isFinite(Number(value))) throw error(400, `Enter a number for ${field.label}.`);
      answers[field.key] = Number(value);
    } else {
      const text = String(value);
      if (text.length > 5000) throw error(400, `${field.label} is too long.`);
      if (['select', 'radio'].includes(field.type) && !field.options.includes(text)) throw error(400, `Invalid choice for ${field.label}.`);
      if (field.type === 'email' && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(text)) throw error(400, `Invalid email for ${field.label}.`);
      if (field.type === 'date' && !/^\d{4}-\d{2}-\d{2}$/.test(text)) throw error(400, `Invalid date for ${field.label}.`);
      answers[field.key] = text;
    }
  }
  return answers;
}
exports.submit = safe(async (req, res) => {
  const form = await studentForm(req);
  if (form.status !== 'published' || (form.dueAt && Date.now() > new Date(form.dueAt).getTime())) throw error(409, 'Submissions are closed.');
  let data;
  try { data = JSON.parse(req.body.payload || '{}'); } catch { throw error(400, 'Invalid submission data.'); }
  const files = req.files || [];
  const answers = validateAnswers(form, data.answers, files);
  let members = [], isSpecialGroup = false, groupName = '';
  if (form.type === 'group') {
    members = Array.isArray(data.members) ? [...new Set(data.members.map(String))] : [];
    const regular = form.groupRules.regularSize;
    const special = form.groupRules.specialSize;
    if (members.length !== regular && !(form.groupRules.specialLimit > 0 && members.length === special)) {
      throw error(400, `Select exactly ${regular}${form.groupRules.specialLimit ? ` or ${special}` : ''} group members.`);
    }
    if (!members.includes(String(req.user.userId))) throw error(400, 'You must be a member of the group you create.');
    if (!members.every(mongoose.isValidObjectId)) throw error(400, 'Invalid group member.');
    const matching = await Enrollment.countDocuments({ course: form.course, student: { $in: members } });
    if (matching !== members.length) throw error(400, 'All group members must belong to this course.');
    isSpecialGroup = members.length === special && special !== regular;
    groupName = String(data.groupName || '').trim().slice(0, 100);
    if (form.groupNameEnabled !== false && !groupName) throw error(400, 'Enter a group name.');
    if (form.groupNameEnabled === false) groupName = '';
    // Helpful early message; unique multikey index is the final concurrency safeguard.
    if (await Submission.exists({ form: form._id, members: { $in: members } })) throw error(409, 'One or more selected students already belong to another group. Refresh the member list.');
  } else {
    members = [];
    if (await Submission.exists({ form: form._id, submittedBy: req.user.userId })) throw error(409, 'You already submitted this form.');
  }
  if (files.reduce((total, f) => total + Number(f.size || 0), 0) > 50 * 1024 * 1024) throw error(400, 'Total file uploads must not exceed 50 MB.');
  if (form.type === 'group') await Submission.init();
  let specialReserved = false;
  let regularReserved = false;
  let uploaded = [];
  try {
    if (isSpecialGroup) {
      const updated = await PortalForm.findOneAndUpdate({ _id: form._id, status: 'published', specialTaken: { $lt: form.groupRules.specialLimit } }, { $inc: { specialTaken: 1 } });
      if (!updated) throw error(409, 'All exceptional-size group slots have already been taken.');
      specialReserved = true;
    }
    if (form.type === 'group' && !isSpecialGroup && form.groupRules.regularLimit != null) {
      const updated = await PortalForm.findOneAndUpdate({ _id: form._id, status: 'published', regularTaken: { $lt: form.groupRules.regularLimit } }, { $inc: { regularTaken: 1 } });
      if (!updated) throw error(409, 'All regular group slots have been taken. An exceptional group may be available.');
      regularReserved = true;
    }
    const attachments = [];
    for (const f of files) {
      const { safeName } = sanitizeFileName(f.originalname);
      const storagePath = `courses/${form.course}/portal-forms/${form._id}/students/${req.user.userId}/${new mongoose.Types.ObjectId()}_${safeName}`;
      await uploadProjectSubmissionBuffer({ buffer: f.buffer, storagePath, mimeType: f.mimetype });
      uploaded.push(storagePath);
      attachments.push({ fieldKey: f.fieldname.slice(5), filename: f.originalname.slice(0, 220), mimeType: f.mimetype, size: f.size, storagePath });
    }
    const created = await Submission.create({ form: form._id, course: form.course, submittedBy: req.user.userId, createdByStudent: req.user.userId, groupName, members, isSpecialGroup, answers, attachments });
    res.status(201).json({ message: 'Form submitted successfully.', submission: sanitizedSubmission(created) });
  } catch (e) {
    if (specialReserved) await PortalForm.updateOne({ _id: form._id }, { $inc: { specialTaken: -1 } }).catch(console.error);
    if (regularReserved) await PortalForm.updateOne({ _id: form._id, regularTaken: { $gt: 0 } }, { $inc: { regularTaken: -1 } }).catch(console.error);
    await Promise.all(uploaded.map((p) => deleteProjectSubmissionObject(p).catch(console.error)));
    throw e;
  }
});
exports.deleteSubmission = safe(async (req, res) => {
  const form = await teacherForm(req);
  const s = await Submission.findOne({ _id: req.params.submissionId, form: form._id });
  if (!s) throw error(404, 'Response not found.');
  await s.deleteOne();
  if (s.isSpecialGroup) await PortalForm.updateOne({ _id: form._id, specialTaken: { $gt: 0 } }, { $inc: { specialTaken: -1 } });
  if (!s.isSpecialGroup && form.groupRules.regularLimit != null && s.members.length === form.groupRules.regularSize) await PortalForm.updateOne({ _id: form._id, regularTaken: { $gt: 0 } }, { $inc: { regularTaken: -1 } });
  await Promise.all([
    Notice.deleteMany({ form: form._id, audience: 'group', targetId: s._id }),
    Dispute.updateMany({ submission: s._id, status: 'open' }, { status: 'resolved', teacherReply: 'The teacher removed this group; membership is now released.' }),
    ...s.attachments.map((f) => deleteProjectSubmissionObject(f.storagePath).catch(console.error)),
  ]);
  res.json({ message: 'Response removed; group members are free to join another group.' });
});

// Teachers may correct individual memberships without deleting the students' entire response.
// An incomplete group can be repaired by adding available students afterward.
exports.updateGroupMembers = safe(async (req, res) => {
  const studentEditing = req.route.path.startsWith('/student/');
  const form = studentEditing ? await studentForm(req) : await teacherForm(req);
  if (form.type !== 'group') throw error(400, 'Only group forms have memberships.');
  const submission = await Submission.findOne({ _id: req.params.submissionId, form: form._id });
  if (!submission) throw error(404, 'Group not found.');
  if (studentEditing) {
    if (form.status !== 'published' || (form.dueAt && Date.now() >= new Date(form.dueAt).getTime())) {
      throw error(409, 'The group editing deadline has passed. Please report a membership issue to your teacher.');
    }
    // All existing group members have equal editing permission, not only its creator.
    if (!submission.members.some((member) => idOf(member) === idOf(req.user.userId))) {
      throw error(403, 'Only a current member of this group may edit its membership.');
    }
  }
  const proposed = req.body.memberIds;
  if (!Array.isArray(proposed) || proposed.length > 30 || proposed.some((v) => !mongoose.isValidObjectId(v))) throw error(400, 'Provide valid student IDs.');
  const members = [...new Set(proposed.map(String))];
  if (members.length !== proposed.length) throw error(400, 'Duplicate members are not allowed.');
  if (studentEditing && members.length > Math.max(form.groupRules.regularSize,
    form.groupRules.specialLimit > 0 ? form.groupRules.specialSize : 0)) {
    throw error(400, 'This group exceeds the maximum permitted group size.');
  }
  if (members.length) {
    const enrolled = await Enrollment.countDocuments({ course: form.course, student: { $in: members } });
    if (enrolled !== members.length) throw error(400, 'One or more students are not enrolled in this course.');
    const taken = await Submission.exists({ form: form._id, _id: { $ne: submission._id }, members: { $in: members } });
    if (taken) throw error(409, 'A member is already in another group. Refresh and choose an available student.');
  }
  const previousIds = submission.members.map(idOf);
  // A group keeps its quota reservation while a member is being replaced.
  // In particular, a five-person exception group with one departure remains
  // an incomplete exception group, not an eighth regular group.
  const wasSpecial = Boolean(submission.isSpecialGroup);
  const wasRegular = !wasSpecial && submission.members.length > 0;
  const isNewSpecial = Boolean(members.length && form.groupRules.specialLimit > 0 &&
    (members.length === form.groupRules.specialSize ||
     (wasSpecial && members.length < form.groupRules.specialSize)));
  const isNewRegular = !isNewSpecial && members.length > 0;
  let reserved = false;
  let regularReserved = false;
  if (isNewSpecial && !wasSpecial) {
    const reservedForm = await PortalForm.findOneAndUpdate(
      { _id: form._id, specialTaken: { $lt: form.groupRules.specialLimit } },
      { $inc: { specialTaken: 1 } }
    );
    if (!reservedForm) throw error(409, 'No exceptional-size group slots remain.');
    reserved = true;
  }
  if (isNewRegular && !wasRegular && form.groupRules.regularLimit != null) {
    const updatedForm = await PortalForm.findOneAndUpdate(
      { _id: form._id, regularTaken: { $lt: form.groupRules.regularLimit } }, { $inc: { regularTaken: 1 } }
    );
    if (!updatedForm) {
      if (reserved) await PortalForm.updateOne({ _id: form._id, specialTaken: { $gt: 0 } }, { $inc: { specialTaken: -1 } });
      throw error(409, 'No regular-group slots remain.');
    }
    regularReserved = true;
  }
  try {
    if (!members.length) {
      await submission.deleteOne();
      await Promise.all([
        Notice.deleteMany({ form: form._id, audience: 'group', targetId: submission._id }),
        Dispute.updateMany({ submission: submission._id, status: 'open' }, { status: 'resolved', teacherReply: 'The teacher dissolved this group.' }),
        ...submission.attachments.map((f) => deleteProjectSubmissionObject(f.storagePath).catch(console.error)),
      ]);
    } else {
      // Keep the original creator for audit while transferring submitter ownership
      // if that student was removed. This also releases the removed creator to register again.
      if (!submission.createdByStudent) submission.createdByStudent = submission.submittedBy;
      submission.members = members;
      if (req.body.groupName !== undefined) {
        const newName = String(req.body.groupName || '').trim();
        if (newName.length > 100 || (form.groupNameEnabled !== false && !newName)) throw error(400, 'Enter a group name up to 100 characters.');
        submission.groupName = newName;
      }
      submission.isSpecialGroup = isNewSpecial;
      if (!members.includes(idOf(submission.submittedBy))) submission.submittedBy = members[0];
      await submission.save();
      const removed = previousIds.filter((id) => !members.includes(id));
      if (removed.length) {
        await Dispute.updateMany({ form: form._id, submission: submission._id, reportedBy: { $in: removed }, status: 'open' },
          { status: 'resolved', teacherReply: 'The teacher removed your membership from this group.' });
      }
    }
    if (wasSpecial && !isNewSpecial) {
      await PortalForm.updateOne({ _id: form._id, specialTaken: { $gt: 0 } }, { $inc: { specialTaken: -1 } });
    }
    if (wasRegular && !isNewRegular && form.groupRules.regularLimit != null) {
      await PortalForm.updateOne({ _id: form._id, regularTaken: { $gt: 0 } }, { $inc: { regularTaken: -1 } });
    }
    res.json({ message: !members.length ? 'Group dissolved; all members released.' : 'Membership updated. Removed students are now free to join another group.', incomplete: members.length > 0 && members.length !== (isNewSpecial ? form.groupRules.specialSize : form.groupRules.regularSize) });
  } catch (e) {
    if (reserved) await PortalForm.updateOne({ _id: form._id, specialTaken: { $gt: 0 } }, { $inc: { specialTaken: -1 } }).catch(console.error);
    if (regularReserved) await PortalForm.updateOne({ _id: form._id, regularTaken: { $gt: 0 } }, { $inc: { regularTaken: -1 } }).catch(console.error);
    throw e;
  }
});

// Save group and individual topic assignments in a single action. Existing
// instruction notices remain supported for backward compatibility.
exports.assignTopics = safe(async (req, res) => {
  const form = await teacherForm(req);
  const groupTopics = Array.isArray(req.body.groupTopics) ? req.body.groupTopics : [];
  const individualTopics = Array.isArray(req.body.individualTopics) ? req.body.individualTopics : [];
  if (groupTopics.length + individualTopics.length === 0 || groupTopics.length + individualTopics.length > 150) throw error(400, 'Choose at least one recipient (maximum 150).');
  if (groupTopics.length && form.type !== 'group') throw error(400, 'Group topics require a group form.');
  const entries = [
    ...groupTopics.map((item) => ({ ...item, audience: 'group' })),
    ...individualTopics.map((item) => ({ ...item, audience: 'student' })),
  ];
  for (const item of entries) {
    if (!mongoose.isValidObjectId(item.targetId)) throw error(400, 'Invalid group or student selection.');
    const title = String(item.title || '').trim();
    const value = String(item.value || '').trim();
    const message = String(item.message || '').trim();
    if (!title || title.length > 160 || !value || value.length > 500 || message.length > 3000) {
      throw error(400, 'Each topic needs a heading and a topic value. Detailed instructions are optional.');
    }
  }
  const groupIds = entries.filter((x) => x.audience === 'group').map((x) => x.targetId);
  const studentIds = entries.filter((x) => x.audience === 'student').map((x) => x.targetId);
  const [groups, students] = await Promise.all([
    Submission.find({ form: form._id, _id: { $in: groupIds }, 'members.0': { $exists: true } }).select('_id').lean(),
    Enrollment.find({ course: form.course, student: { $in: studentIds } }).select('student').lean(),
  ]);
  if (new Set(groups.map((x) => idOf(x._id))).size !== new Set(groupIds).size ||
      new Set(students.map((x) => idOf(x.student))).size !== new Set(studentIds).size) throw error(400, 'A selected recipient is no longer available.');
  const created = await Notice.insertMany(entries.map((item) => ({
    form: form._id, course: form.course, createdBy: req.user.userId, audience: item.audience,
    targetId: item.targetId, title: String(item.title).trim(), value: String(item.value).trim(),
    message: String(item.message || '').trim(), kind: 'topic',
  })));
  res.status(201).json({ count: created.length });
});

async function relevantTopicNotices(req) {
  const enrollments = await Enrollment.find({ student: req.user.userId }).select('course').lean();
  const courses = enrollments.map((e) => e.course);
  if (!courses.length) return [];
  const groups = await Submission.find({ course: { $in: courses }, members: req.user.userId }).select('_id').lean();
  const groupIds = groups.map((g) => g._id);
  return Notice.find({ kind: 'topic', course: { $in: courses }, $or: [
    { audience: 'all' }, { audience: 'student', targetId: req.user.userId },
    { audience: 'group', targetId: { $in: groupIds } },
  ] }).sort({ createdAt: -1 }).limit(150).populate('form', 'title status').populate('course', 'code title').lean();
}
exports.unreadTopicAlerts = safe(async (req, res) => {
  const notices = (await relevantTopicNotices(req)).filter((n) => n.form && n.form.status !== 'draft');
  const seen = await NoticeRead.find({ student: req.user.userId, notice: { $in: notices.map((x) => x._id) } }).select('notice').lean();
  const seenIds = new Set(seen.map((x) => idOf(x.notice)));
  res.json(notices.filter((n) => !seenIds.has(idOf(n._id))).slice(0, 12));
});
exports.markTopicAlertsSeen = safe(async (req, res) => {
  const ids = Array.isArray(req.body.ids) ? [...new Set(req.body.ids.map(String))] : [];
  if (!ids.length || ids.length > 20 || ids.some((id) => !mongoose.isValidObjectId(id))) throw error(400, 'Invalid topics.');
  const allowed = new Set((await relevantTopicNotices(req)).filter((n) => n.form && n.form.status !== 'draft').map((n) => idOf(n._id)));
  if (!ids.every((id) => allowed.has(id))) throw error(403, 'A topic is not available to you.');
  await NoticeRead.bulkWrite(ids.map((notice) => ({ updateOne: {
    filter: { notice, student: req.user.userId }, update: { $setOnInsert: { notice, student: req.user.userId } }, upsert: true,
  } })));
  res.json({ seen: ids.length });
});
exports.addNotice = safe(async (req, res) => {
  const form = await teacherForm(req);
  const audience = String(req.body.audience || 'all');
  const message = String(req.body.message || '').trim();
  const targetId = req.body.targetId || null;
  if (!['all', 'group', 'student'].includes(audience) || !message || message.length > 3000) throw error(400, 'Choose a recipient and enter up to 3000 characters.');
  if (audience !== 'all' && !mongoose.isValidObjectId(targetId)) throw error(400, 'Choose a valid recipient.');
  if (audience === 'student' && !(await Enrollment.exists({ course: form.course, student: targetId }))) throw error(400, 'The student is not enrolled in this course.');
  if (audience === 'group' && !(await Submission.exists({ _id: targetId, form: form._id, 'members.0': { $exists: true } }))) throw error(400, 'Select a group from this form.');
  const notice = await Notice.create({ form: form._id, course: form.course, createdBy: req.user.userId, audience, targetId: audience === 'all' ? null : targetId, message });
  res.status(201).json(notice);
});
exports.deleteNotice = safe(async (req, res) => {
  const form = await teacherForm(req);
  const result = await Notice.deleteOne({ _id: req.params.noticeId, form: form._id });
  if (result.deletedCount) await NoticeRead.deleteMany({ notice: req.params.noticeId });
  if (!result.deletedCount) throw error(404, 'Instruction not found.');
  res.json({ message: 'Instruction removed.' });
});
exports.addDispute = safe(async (req, res) => {
  const form = await studentForm(req);
  if (form.type !== 'group') throw error(400, 'This form is not for groups.');
  const submission = await Submission.findOne({ form: form._id, members: req.user.userId });
  if (!submission) throw error(404, 'You are not assigned to a group.');
  const message = String(req.body.message || '').trim();
  if (message.length < 10 || message.length > 1800) throw error(400, 'Explain the problem in 10–1800 characters.');
  if (await Dispute.exists({ form: form._id, submission: submission._id, reportedBy: req.user.userId, status: 'open' })) throw error(409, 'You already have an open group membership issue.');
  const dispute = await Dispute.create({ form: form._id, course: form.course, submission: submission._id, reportedBy: req.user.userId, message });
  res.status(201).json(dispute);
});
exports.resolveDispute = safe(async (req, res) => {
  const form = await teacherForm(req);
  const issue = await Dispute.findOne({ _id: req.params.disputeId, form: form._id });
  if (!issue) throw error(404, 'Issue not found.');
  issue.status = 'resolved';
  issue.teacherReply = String(req.body.teacherReply || '').trim().slice(0, 2000);
  await issue.save();
  res.json(issue);
});
