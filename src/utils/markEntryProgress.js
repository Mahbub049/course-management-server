// Saved regular marksheet coverage only. A saved zero/absence is a record;
// a missing record is not. No claim is made about Annex/HRM submission.
const id = value => String(value?._id ?? value ?? "");
const normalize = value => String(value ?? "").trim().toLowerCase();
const pair = (student, assessment) => `${id(student)}:${id(assessment)}`;
function summarizeMarkEntry(courses, enrollments, assessments, marks) {
  const rosterByCourse = new Map(), assessmentByCourse = new Map(), markByCourse = new Map();
  for (const row of enrollments) {
    const key = id(row.course);
    if (!row.student) continue;
    if (!rosterByCourse.has(key)) rosterByCourse.set(key, new Set());
    rosterByCourse.get(key).add(id(row.student));
  }
  for (const row of assessments) {
    if (row.structureType === "lab_submission" || !(Number(row.fullMarks) > 0)) continue;
    const key = id(row.course);
    if (!assessmentByCourse.has(key)) assessmentByCourse.set(key, []);
    assessmentByCourse.get(key).push(row);
  }
  for (const row of marks) {
    const key = id(row.course);
    if (!markByCourse.has(key)) markByCourse.set(key, new Map());
    markByCourse.get(key).set(pair(row.student, row.assessment), row);
  }
  return courses.map(course => {
    const key = id(course), roster = rosterByCourse.get(key) || new Set();
    const fields = assessmentByCourse.get(key) || [], saved = markByCourse.get(key) || new Map();
    const details = fields.map(assessment => {
      let entered = 0, incomplete = 0, absent = 0;
      for (const student of roster) {
        const record = saved.get(pair(student, assessment._id));
        if (!record) continue;
        const status = normalize(record.status);
        if (status === "absent" || status === "incomplete" ||
            (record.obtainedMarks !== null && record.obtainedMarks !== undefined &&
             Number.isFinite(Number(record.obtainedMarks)))) {
          entered++;
          if (status === "incomplete") incomplete++;
          if (status === "absent") absent++;
        }
      }
      return { id: id(assessment), name: assessment.name, expected: roster.size,
        entered, missing: roster.size - entered, incomplete, absent, published: Boolean(assessment.isPublished) };
    });
    const sum = key => details.reduce((total, row) => total + row[key], 0);
    const expected = sum("expected"), entered = sum("entered"), missing = sum("missing");
    return { id: key, code: course.code, title: course.title, intake: course.intake, section: course.section,
      semester: course.semester, year: course.year, courseType: course.courseType,
      students: roster.size, assessments: details.length, expected, entered, missing,
      incomplete: sum("incomplete"), absent: sum("absent"),
      unpublished: details.filter(row => !row.published).length,
      percent: expected ? Math.round(100 * entered / expected) : null,
      status: !roster.size ? "no_students" : !details.length ? "no_assessments" : missing ? "pending" : "recorded",
      details };
  });
}
module.exports = { summarizeMarkEntry };
