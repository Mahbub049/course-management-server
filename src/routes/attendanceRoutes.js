const express = require("express");
const router = express.Router();

const {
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
} = require("../controllers/attendanceController");

const {
  authMiddleware,
  requireTeacher,
  requireStudent,
} = require("../middleware/authMiddleware");

// Single-period create
router.post("/", authMiddleware, requireTeacher, createAttendance);

// Bulk-period create
router.post("/bulk", authMiddleware, requireTeacher, createAttendanceBulk);
router.post("/copy", authMiddleware, requireTeacher, copyAttendancePeriod);

router.get("/sheet", authMiddleware, requireTeacher, getAttendanceSheet);
router.get("/sessions", authMiddleware, requireTeacher, getAttendanceSessions);
router.get("/student-sheet", authMiddleware, requireStudent, getStudentAttendanceSheet);
router.get("/student-alerts", authMiddleware, requireStudent, getStudentAttendanceAlerts);

// Teacher: load existing attendance of a day (period-wise)
router.get("/day", authMiddleware, requireTeacher, getAttendanceByDay);

// Teacher: update existing attendance of a day (period-wise)
router.put("/day", authMiddleware, requireTeacher, updateAttendanceByDay);

router.delete("/day", authMiddleware, requireTeacher, deleteAttendanceByDay);

module.exports = router;
