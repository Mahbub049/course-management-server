const jwt = require("jsonwebtoken");
const User = require("../models/User");

const authenticate = (allowPasswordSetup = false) => async (req, res, next) => {
  const authHeader = req.headers.authorization; // "Bearer token"

  if (!authHeader || !authHeader.startsWith("Bearer ")) {
    return res.status(401).json({ message: "Authorization token missing" });
  }

  const token = authHeader.split(" ")[1];

  try {
    const decoded = jwt.verify(token, process.env.JWT_SECRET);

    req.user = {
      userId: decoded.id,     // make sure your login signs { id, role }
      role: decoded.role,
    };

    // ✅ extra safety
    if (!req.user.userId || !req.user.role) {
      return res.status(401).json({ message: "Invalid token payload" });
    }

    // Check current credentials rather than trusting a long-lived JWT claim.
    // Existing unversioned tokens remain valid only until the next password change.
    // Teachers do not have forced first-login setup.
    let account;
    try {
      account = await User.findById(decoded.id).select("role firstLogin passwordVersion").lean();
    } catch (error) {
      console.error("Account session lookup failed", error);
      return res.status(503).json({ message: "Unable to verify session. Please retry." });
    }
    if (!account || account.role !== decoded.role ||
        Number(decoded.passwordVersion || 0) !== Number(account.passwordVersion || 0)) {
      return res.status(401).json({ message: "Your session has expired. Please sign in again." });
    }
    req.user.rememberMe = Boolean(decoded.rememberMe || (decoded.exp - decoded.iat > 86400));
    if (account.role === "student" && account.firstLogin === true && !allowPasswordSetup) {
      return res.status(403).json({
        code: "PASSWORD_CHANGE_REQUIRED",
        message: "Set your personal password before using the portal.",
      });
    }
    next();
  } catch (err) {
    console.error("JWT error", err);
    return res.status(401).json({ message: "Invalid or expired token" });
  }
};

const authMiddleware = authenticate(false);
const passwordSetupAuth = authenticate(true);

const requireTeacher = (req, res, next) => {
  // ✅ FIX: req.user may be undefined if authMiddleware didn't run
  if (!req.user) {
    return res.status(401).json({ message: "Unauthorized" });
  }

  if (req.user.role !== "teacher") {
    return res.status(403).json({ message: "Teacher access only" });
  }

  next();
};

const requireStudent = (req, res, next) => {
  // ✅ FIX: req.user may be undefined if authMiddleware didn't run
  if (!req.user) {
    return res.status(401).json({ message: "Unauthorized" });
  }

  if (req.user.role !== "student") {
    return res.status(403).json({ message: "Student access only" });
  }

  next();
};

// ✅ convenience wrappers (recommended)
const teacherOnly = [authMiddleware, requireTeacher];
const studentOnly = [authMiddleware, requireStudent];

module.exports = {
  authMiddleware,
  passwordSetupAuth,
  requireTeacher,
  requireStudent,
  teacherOnly,
  studentOnly,
};
