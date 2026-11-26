const mongoose = require('mongoose');
const Course = require('../models/Course');
const Complaint = require('../models/Complaint');

// Reporting is independent of the live review queue: archived courses and
// historical applications remain reportable, but only by the course owner.
async function getIssueReport(req, res) {
  try {
    const { semester, year, courseId = 'all', category = 'all', status = 'all' } = req.query;
    if (typeof semester !== 'string' || !semester.trim() ||
        typeof year !== 'string' || !/^\d{4}$/.test(year) ||
        typeof courseId !== 'string' || (courseId !== 'all' && !mongoose.isValidObjectId(courseId)) ||
        !['all', 'marks', 'attendance', 'general'].includes(category) ||
        !['all', 'open', 'in_review', 'resolved', 'rejected'].includes(status)) {
      return res.status(400).json({ message: 'Choose a valid semester, course, issue type and status.' });
    }
    const scope = { createdBy: req.user.userId, semester, year: Number(year) };
    if (courseId !== 'all') scope._id = courseId;
    const courses = await Course.find(scope)
      .select('code title section intake shift department semester year archived').lean();
    if (courseId !== 'all' && !courses.length) {
      return res.status(404).json({ message: 'Course not found in the selected semester.' });
    }
    const filter = { course: { $in: courses.map(c => c._id) } };
    // Legacy complaints without a category are marks complaints, as in the UI.
    if (category === 'marks') filter.$or = [{ category: 'marks' }, { category: null }];
    else if (category !== 'all') filter.category = category;
    if (status !== 'all') filter.status = status;
    const issues = await Complaint.find(filter)
      .select('student course assessment category attendanceRef attendanceRefs attachments.name message reply status createdAt updatedAt')
      .populate('student', 'name roll username')
      .populate('assessment', 'name')
      .sort({ createdAt: -1, _id: -1 }).lean();
    const byId = new Map(courses.map(c => [String(c._id), c]));
    res.set('Cache-Control', 'private, no-store');
    return res.json({ courses, issues: issues.map(issue => ({ ...issue, course: byId.get(String(issue.course)) })),
      filters: { semester, year, courseId, category, status }, generatedAt: new Date().toISOString() });
  } catch (error) {
    console.error('getIssueReport error:', error);
    return res.status(500).json({ message: 'Unable to prepare the issue report.' });
  }
}

module.exports = { getIssueReport };
