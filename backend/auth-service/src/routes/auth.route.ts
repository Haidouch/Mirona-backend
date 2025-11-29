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
  resetPassword,
  resendOTP
} from "../controllers/auth.controller";
import authenticateToken from "../middlewares/auth.middleware";
import { apiLimiter } from "../middlewares/rateLimiter.middleware";

const router = Router();

// =======================
// Registration
// =======================
/**
 * @swagger
 * /auth/register:
 *   post:
 *     summary: Register a new user
 *     tags:
 *       - Registration
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             required:
 *               - user_name
 *               - email
 *               - phone
 *               - password
 *               - role
 *             properties:
 *               user_name:
 *                 type: string
 *                 example: "Marouane"
 *               email:
 *                 type: string
 *                 example: "haidouchmarouan@gmail.com"
 *               phone:
 *                 type: string
 *                 example: "+212600000000"
 *               password:
 *                 type: string
 *                 example: "pwd1234"
 *               role:
 *                 type: string
 *                 example: "client"
 *     responses:
 *       200:
 *         description: User created. OTP sent to email.
 *         content:
 *           application/json:
 *             schema:
 *               type: object
 *               properties:
 *                 email:
 *                   type: string
 *                 message:
 *                   type: string
 *                   example: "User created. Please verify OTP sent to your email to activate your account."
 *                 success:
 *                   type: boolean
 *                   example: true
 */
router.post("/auth/register", apiLimiter, createUser);

/**
 * @swagger
 * /auth/register/verify-otp:
 *   post:
 *     summary: Verify OTP for registration
 *     tags:
 *       - Registration
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             required:
 *               - email
 *               - otp
 *             properties:
 *               email:
 *                 type: string
 *                 example: "haidouchmarouan@gmail.com"
 *               otp:
 *                 type: string
 *                 example: "123456"
 *     responses:
 *       200:
 *         description: OTP verified, user logged in
 *         content:
 *           application/json:
 *             schema:
 *               type: object
 *               properties:
 *                 message:
 *                   type: string
 *                   example: "User verified successfully"
 *                 token:
 *                   type: string
 *                   example: "eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9..."
 *                 user:
 *                   type: object
 *                   properties:
 *                     user_name:
 *                       type: string
 *                       example: "Marouane"
 *                     email:
 *                       type: string
 *                       example: "haidouchmarouan@gmail.com"
 *                     phone:
 *                       type: string
 *                       example: "+212600000000"
 *                     role:
 *                       type: string
 *                       example: "client"
 *                 success:
 *                   type: boolean
 *                   example: true
 */
router.post("/auth/register/verify-otp", apiLimiter, verifyOTP);

// =======================
// Authentication
// =======================
/**
 * @swagger
 * /auth/login:
 *   post:
 *     summary: Login with email and password (sends OTP)
 *     tags:
 *       - Authentication
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             required:
 *               - email
 *               - password
 *             properties:
 *               email:
 *                 type: string
 *                 example: "haidouchmarouan@gmail.com"
 *               password:
 *                 type: string
 *                 example: "pwd1234"
 *     responses:
 *       200:
 *         description: OTP sent
 *         content:
 *           application/json:
 *             schema:
 *               type: object
 *               properties:
 *                 message:
 *                   type: string
 *                   example: "OTP sent to email"
 *                 success:
 *                   type: boolean
 *                   example: true
 */
router.post("/auth/login", apiLimiter, loginUser);

/**
 * @swagger
 * /auth/login/verify-otp:
 *   post:
 *     summary: Verify OTP and log in user
 *     tags:
 *       - Authentication
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             required:
 *               - email
 *               - otp
 *             properties:
 *               email:
 *                 type: string
 *                 example: "m.haidouch3728@uca.ac.ma"
 *               otp:
 *                 type: string
 *                 example: "762015"
 *     responses:
 *       200:
 *         description: Login successful
 *         content:
 *           application/json:
 *             schema:
 *               type: object
 *               properties:
 *                 message:
 *                   type: string
 *                   example: "Login successful"
 *                 token:
 *                   type: string
 *                   example: "eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9..."
 *                 user:
 *                   type: object
 *                   properties:
 *                     id:
 *                       type: integer
 *                       example: 31
 *                     username:
 *                       type: string
 *                       example: "Haidouch Marouane"
 *                     email:
 *                       type: string
 *                       example: "m.haidouch3728@uca.ac.ma"
 *                     phoneNumber:
 *                       type: string
 *                       example: "0654468904"
 *                     role:
 *                       type: string
 *                       example: "user"
 *                 success:
 *                   type: boolean
 *                   example: true
 */
router.post("/auth/login/verify-otp", apiLimiter, verifyOTP);

/**
 * @swagger
 * /auth/resend-otp:
 *   post:
 *     summary: Resend OTP for registration, login, or forgot-password
 *     tags:
 *       - Authentication
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             required:
 *               - email
 *               - mode
 *             properties:
 *               email:
 *                 type: string
 *                 example: "haidouchmarouan@gmail.com"
 *               mode:
 *                 type: string
 *                 enum: ["register", "login", "forgot-password"]
 *                 example: "login"
 *     responses:
 *       200:
 *         description: OTP resent
 *         content:
 *           application/json:
 *             schema:
 *               type: object
 *               properties:
 *                 message:
 *                   type: string
 *                   example: "OTP resent to email"
 *                 success:
 *                   type: boolean
 *                   example: true
 */
router.post("/auth/resend-otp", apiLimiter, resendOTP);

/**
 * @swagger
 * /auth/logout:
 *   post:
 *     summary: Logout user
 *     tags:
 *       - Authentication
 *     security:
 *       - bearerAuth: []
 *     responses:
 *       200:
 *         description: User logged out
 *         content:
 *           application/json:
 *             schema:
 *               type: object
 *               properties:
 *                 message:
 *                   type: string
 *                   example: "Logout successful"
 *                 success:
 *                   type: boolean
 *                   example: true
 */
router.post("/auth/logout", authenticateToken, logoutUser);

/**
 * @swagger
 * /auth/refresh:
 *   post:
 *     summary: Refresh JWT token
 *     tags:
 *       - Authentication
 *     responses:
 *       200:
 *         description: Token refreshed
 *         content:
 *           application/json:
 *             schema:
 *               type: object
 *               properties:
 *                 token:
 *                   type: string
 *                   example: "new_jwt_token_here"
 *                 success:
 *                   type: boolean
 *                   example: true
 */
router.post("/auth/refresh", refreshToken);

// =======================
// Social Logins
// =======================
/**
 * @swagger
 * /auth/login/apple:
 * /auth/login/facebook:
 * /auth/login/google:
 *   post:
 *     summary: Social login via Apple, Facebook, or Google
 *     tags:
 *       - Social Login
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             required:
 *               - token
 *             properties:
 *               token:
 *                 type: string
 *                 example: "social_login_token_here"
 *     responses:
 *       200:
 *         description: Login successful
 *         content:
 *           application/json:
 *             schema:
 *               type: object
 *               properties:
 *                 message:
 *                   type: string
 *                   example: "Login successful"
 *                 token:
 *                   type: string
 *                   example: "eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9..."
 *                 user:
 *                   type: object
 *                   properties:
 *                     id:
 *                       type: integer
 *                       example: 31
 *                     username:
 *                       type: string
 *                       example: "Haidouch Marouane"
 *                     email:
 *                       type: string
 *                       example: "m.haidouch3728@uca.ac.ma"
 *                     phoneNumber:
 *                       type: string
 *                       example: "0654468904"
 *                     role:
 *                       type: string
 *                       example: "user"
 *                 success:
 *                   type: boolean
 *                   example: true
 */
router.post("/auth/login/apple", loginSocial);
router.post("/auth/login/facebook", loginSocial);
router.post("/auth/login/google", loginSocial);

// =======================
// User Profile
// =======================
/**
 * @swagger
 * /auth/me:
 *   get:
 *     summary: Get logged-in user's profile
 *     tags:
 *       - User Profile
 *     security:
 *       - bearerAuth: []
 *     responses:
 *       200:
 *         description: User profile retrieved
 *         content:
 *           application/json:
 *             schema:
 *               type: object
 *               properties:
 *                 user:
 *                   type: object
 *                   properties:
 *                     id:
 *                       type: integer
 *                     username:
 *                       type: string
 *                     email:
 *                       type: string
 *                     phoneNumber:
 *                       type: string
 *                     role:
 *                       type: string
 *                 success:
 *                   type: boolean
 *                   example: true
 */
router.get("/auth/me", authenticateToken, getProfile);

// =======================
// Forgot Password
// =======================
/**
 * @swagger
 * /auth/forgot-password:
 *   post:
 *     summary: Request password reset (OTP sent)
 *     tags:
 *       - Forgot Password
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             required:
 *               - email
 *             properties:
 *               email:
 *                 type: string
 *                 example: "haidouchmarouan@gmail.com"
 *     responses:
 *       200:
 *         description: OTP sent
 *         content:
 *           application/json:
 *             schema:
 *               type: object
 *               properties:
 *                 message:
 *                   type: string
 *                   example: "OTP sent to email"
 *                 success:
 *                   type: boolean
 *                   example: true
 */
router.post("/auth/forgot-password", apiLimiter, forgotPassword);

/**
 * @swagger
 * /auth/forgot-password/reset-password:
 *   post:
 *     summary: Reset password using OTP
 *     tags:
 *       - Forgot Password
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             required:
 *               - email
 *               - otp
 *               - newPassword
 *             properties:
 *               email:
 *                 type: string
 *                 example: "haidouchmarouan@gmail.com"
 *               otp:
 *                 type: string
 *                 example: "123456"
 *               newPassword:
 *                 type: string
 *                 example: "newPwd1234"
 *     responses:
 *       200:
 *         description: Password reset successful
 *         content:
 *           application/json:
 *             schema:
 *               type: object
 *               properties:
 *                 message:
 *                   type: string
 *                   example: "Password reset successfully"
 *                 success:
 *                   type: boolean
 *                   example: true
 */
router.post("/auth/forgot-password/reset-password", apiLimiter, resetPassword);

export default router;
