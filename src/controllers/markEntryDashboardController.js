const Course = require("../models/Course");
const Enrollment = require("../models/Enrollment");
const Assessment = require("../models/Assessment");
const Mark = require("../models/Mark");
const { summarizeMarkEntry } = require("../utils/markEntryProgress");

exports.getMarkEntryProgress = async (req, res) => {
  res.set("Cache-Control", "no-store");
  try {
    const normalizeTerm = value => String(value || "").toLowerCase().match(/\b(spring|summer|fall|autumn|winter)\b/)?.[1] || String(value || "").toLowerCase().replace(/\b\d{4}\b/g,"").trim();
    const term = normalizeTerm(req.query.semester);
    const year = String(req.query.year || "").trim();
    const all = await Course.find({ createdBy: req.user.userId, archived: { $ne: true } })
      .select("code title intake section semester year courseType").lean();
    const courses = all.filter(course => (!term || normalizeTerm(course.semester) === term)
      && (!year || String(course.year || "").trim() === year));
    const ids = courses.map(course => course._id);
    if (!ids.length) return res.json({ courses: [], scope: { semester: term, year } });
    const query = { course: { $in: ids } };
    const [enrollments, assessments, marks] = await Promise.all([
      Enrollment.find(query).select("course student").lean(),
      Assessment.find(query).select("course name fullMarks structureType isPublished").lean(),
      Mark.find(query).select("course student assessment status obtainedMarks").lean(),
    ]);
    return res.json({ courses: summarizeMarkEntry(courses, enrollments, assessments, marks), scope: { semester: term, year } });
  } catch (error) {
    console.error("Mark entry dashboard error", error);
    return res.status(500).json({ message: "Could not load saved marksheet progress." });
  }
};
