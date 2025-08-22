import { Router } from "express";
import { 
  createUser,
  verifyOTP,
  loginUser,
  loginSocial,
  logoutUser,
  refreshToken,
  forgotPassword,
  getProfile,
  resetPassword
} from "../controllers/auth.controller";
import authenticateToken from "../middlewares/auth.middleware";

const router = Router();

// Registration
router.post("/auth/register", createUser);
router.post("/auth/register/verify-otp", verifyOTP);

// Login
router.post("/auth/login", loginUser);
router.post("/auth/login/verify-otp", verifyOTP);

// Social Logins
router.post("/auth/login/apple", loginSocial);
router.post("/auth/login/facebook", loginSocial);
router.post("/auth/login/google", loginSocial);

// Logout
router.post("/auth/logout", authenticateToken, logoutUser);

// Refresh JWT
router.post("/auth/refresh", refreshToken);

// User profile
router.get("/auth/me", authenticateToken, getProfile);

// Forgot Password
router.post("/auth/forgot-password", forgotPassword);
router.post("/auth/forgot-password/reset-password", resetPassword);

export default router;
