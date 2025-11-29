import type { Request, Response } from "express";
import { validateRegister, validateOTP, validateForgotPassword, validateLogin, validateSocialLogin } from "../utils/validation.util";
import * as AuthService from "../services/auth.service";
import { verifyToken, generateToken } from "../services/token.service";

/**
 * Authentication Controller
 * Responsibility: Handle HTTP requests and delegate to services
 */

/* Register new user */
export const createUser = async (req: Request, res: Response): Promise<void> => {
    try {
        const { user_name, email, phone, password, role } = req.body;

        const validation = validateRegister(req.body);
        if (!validation.valid) {
            res.status(400).json({ message: validation.message });
            return;
        }

        const result = await AuthService.registerUser({
            user_name,
            email,
            phone,
            password,
            role: role || "user",
        });

        res.status(201).json({
            message: result.message,
            user: result.user?.email,
        });
    } catch (error: any) {
        console.error("Error in createUser:", error);
        res.status(500).json({ message: error.message || "Error creating user" });
    }
};

/* Verify OTP for signup/login/password reset */
export const verifyOTP = async (req: Request, res: Response): Promise<void> => {
    try {
        const validation = validateOTP(req.body);
        if (!validation.valid) {
            res.status(400).json({ message: validation.message });
            return;
        }

        const { email, otp } = req.body;
        if (!email || !otp) {
            res.status(400).json({ message: "Missing email or OTP" });
            return;
        }

        const result = await AuthService.verifyUserOTP(email, otp);

        res.json({
            message: result.isNewUser ? "User verified successfully" : "Login successful",
            token: result.token,
            user: {
                id: result.user.id,
                username: result.user.user_name,
                email: result.user.email,
                phoneNumber: result.user.phone,
                role: result.user.role,
            },
            success: true,
        });
    } catch (error: any) {
        console.error("Error in verifyOTP:", error);
        res.status(400).json({ message: error.message || "Invalid OTP" });
    }
};

/* Resend OTP for signup/login/password reset */
export const resendOTP = async (req: Request, res: Response): Promise<void> => {
    try {
        const { email, mode } = req.body;

        if (!email || !mode || !["register", "login", "forgot-password"].includes(mode)) {
            res.status(400).json({ message: "Missing or invalid fields" });
            return;
        }

        await AuthService.resendOTP(email, mode as 'register' | 'login' | 'forgot-password');

        res.json({ message: "OTP resent to email" });
    } catch (error: any) {
        console.error("Error in resendOTP:", error);
        const statusCode = error.message?.includes("not found") ? 404 : 500;
        res.status(statusCode).json({
            message: error.message || "Error resending OTP",
        });
    }
};

/* Login with email and password */
export const loginUser = async (req: Request, res: Response): Promise<void> => {
    try {
        const { email, password } = req.body;

        if (!email || !password) {
            res.status(400).json({ message: "Missing email or password" });
            return;
        }

        const result = await AuthService.loginUserWithEmail(email, password);

        res.json({ message: result.message, success: result.success });
    } catch (error: any) {
        console.error("Error in loginUser:", error);
        const statusCode = error.message?.includes("not found") ? 404 : 401;
        res.status(statusCode).json({
            message: error || "Login failed",
        });
    }
};

/* Social login (Facebook/Apple/Google) */
export const loginSocial = async (req: Request, res: Response): Promise<void> => {
    try {
        const validation = validateSocialLogin(req.body);
        if (!validation.valid) {
            res.status(400).json({ message: validation.message });
            return;
        }

        const { email, user_name, provider, social_id } = req.body;

        if (!email || !provider || !social_id) {
            res.status(400).json({ message: "Missing required fields" });
            return;
        }

        const result = await AuthService.loginWithSocial(
            email,
            user_name,
            provider,
            social_id
        );

        res.json({ token: result.token, user: result.user, success: true });
    } catch (error: any) {
        console.error("Error in loginSocial:", error);
        res.status(500).json({ message: error.message || "Social login failed" });
    }
};

/* Logout user */
export const logoutUser = (req: Request, res: Response): void => {
    res.json({ message: "User logged out successfully" });
};

/* Refresh JWT token */
export const refreshToken = (req: Request, res: Response): void => {
    try {
        const { token } = req.body;
        if (!token) {
            res.status(400).json({ message: "Missing token" });
            return;
        }

        try {
            const payload = verifyToken(token);
            const newToken = generateToken(payload);
            res.json({ token: newToken });
        } catch (error) {
            res.status(401).json({ message: "Invalid or expired token" });
        }
    } catch (error: any) {
        console.error("Error in refreshToken:", error);
        res.status(500).json({ message: "Token refresh failed" });
    }
};

/* Request password reset */
export const forgotPassword = async (req: Request, res: Response): Promise<void> => {
    try {
        const validation = validateForgotPassword(req.body);
        if (!validation.valid) {
            res.status(400).json({ message: validation.message });
            return;
        }

        const { email } = req.body;
        if (!email) {
            res.status(400).json({ message: "Missing email" });
            return;
        }

        const result = await AuthService.forgotPasswordRequest(email);

        res.json({ message: result.message, success: result.success });
    } catch (error: any) {
        console.error("Error in forgotPassword:", error);
        const statusCode = error.message?.includes("not found") ? 404 : 500;
        res.status(statusCode).json({
            message: error.message || "Error processing password reset request",
        });
    }
};

/* Reset password after OTP verification */
export const resetPassword = async (req: Request, res: Response): Promise<void> => {
    try {
        const { email, otp, newPassword } = req.body;

        if (!email || !otp || !newPassword) {
            res.status(400).json({ message: "Missing required fields" });
            return;
        }

        const result = await AuthService.resetPasswordWithOTP(email, otp, newPassword);

        res.json({ message: result.message, success: result.success });
    } catch (error: any) {
        console.error("Error in resetPassword:", error);
        res.status(400).json({ message: error.message || "Password reset failed" });
    }
};

/* Get user profile */
export const getProfile = async (req: Request, res: Response): Promise<void> => {
    try {
        const userId = (req as any).user?.id;

        if (!userId) {
            res.status(401).json({ message: "User not authenticated" });
            return;
        }

        const user = await AuthService.getUserProfile(userId);

        res.json({ user });
    } catch (error: any) {
        console.error("Error in getProfile:", error);
        res.status(404).json({ message: error.message || "User not found" });
    }
};
