const express = require("express");
const router = express.Router();

const {
  login,
  changePassword,
  getProfile,
  updateProfile,
  registerTeacher,
} = require("../controllers/authController");

const { authMiddleware, passwordSetupAuth } = require("../middleware/authMiddleware");

// Public routes
router.post("/login", login);
router.post("/teacher/register", registerTeacher);

// Retain old URLs for deployed clients, but only an enrolled-course teacher
// may initiate a forgotten-password reset. OTP self-service is discontinued.
const teacherResetRequired = (_req, res) => res.status(403).json({
  code: "TEACHER_RESET_REQUIRED",
  message: "Contact a teacher of one of your enrolled courses to reset your password.",
});
router.post("/forgot-password/request-otp", teacherResetRequired);
router.post("/forgot-password/verify-otp", teacherResetRequired);
router.post("/forgot-password/reset", teacherResetRequired);

// Protected routes
router.post("/change-password", passwordSetupAuth, changePassword);
router.get("/profile", passwordSetupAuth, getProfile);
router.put("/profile", authMiddleware, updateProfile);

module.exports = router;