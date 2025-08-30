import type { Request, Response } from "express";
import Users, { type User } from "../models/auth.model";
import bcrypt from "bcrypt";
import jwt from "jsonwebtoken";
import crypto from "crypto";
import nodemailer from 'nodemailer';
import { validateForgotPassword, validateLogin, validateOTP, validateRegister, validateSocialLogin } from "../utils/validation.util";

const transporter = nodemailer.createTransport({
    service: 'gmail',
    auth: {
        user: process.env.EMAIL_USER,
        pass: process.env.EMAIL_PASS,
    },
});

/* Create new user */
export const createUser = (req: Request, res: Response) => {
    const { user_name, email, phone, password, role } = req.body;
    if (!email || !password || !user_name || !phone) {
        return res.status(400).json({ message: "Missing fields" });
    }

    const validation = validateRegister(req.body);
    if (!validation.valid) {
        return res.status(400).json({ message: validation.message });
    }

    Users.getByEmail(email, (err, existingUser) => {
        if (err) return res.status(500).json({ message: "DB error" });
        if (existingUser) return res.status(400).json({ message: "User already exists" });

        bcrypt.hash(password, 10, (err, hashedPwd) => {
            if (err) return res.status(500).json({ message: "Error hashing password" });

            const otp = crypto.randomInt(100000, 999999).toString();

            const user: User = { 
                user_name, 
                email, 
                phone, 
                password: hashedPwd, 
                role, 
                is_active: false 
            };

            Users.insertUser(user, (err) => {
                if (err) return res.status(500).json({ message: "Error creating user" });

                Users.saveOTP(email, otp, async (err) => {
                    if (err) return res.status(500).json({ message: "Error saving OTP" });

                    await transporter.sendMail({
                        from: process.env.EMAIL_USER,
                        to: email,
                        subject: "Verify Your Account - OTP",
                        html: `
                            <h2>Welcome ${user_name}!</h2>
                            <p>Please use this OTP to verify your account:</p>
                            <div style="font-family: Arial, sans-serif; background-color: #f9f9f9; padding: 30px;">
                                <div style="max-width: 600px; margin: auto; background: #ffffff; border-radius: 10px; padding: 20px; box-shadow: 0 4px 8px rgba(0,0,0,0.05);">
                                
                                <!-- Logo -->
                                <div style="text-align: center; margin-bottom: 20px;">
                                    <img src="url" alt="Company Logo" width="150" style="border-radius: 8px;">
                                </div>

                                <!-- OTP Box -->
                                <div style="text-align: center; margin: 30px 0;">
                                    <span style="display: inline-block; background: #dc3545; color: #fff; font-size: 22px; letter-spacing: 4px; padding: 12px 24px; border-radius: 8px; font-weight: bold;">
                                    ${otp}
                                    </span>
                                </div>
                                
                                <!-- Footer -->
                                <p style="font-size: 14px; color: #777; text-align: center;">
                                    If you didn’t request a verification code, please ignore this email.<br><br>
                                    &copy; ${new Date().getFullYear()} Mirrona. All rights reserved.
                                </p>
                                </div>
                            </div>
                        `
                    });

                    res.status(201).json({ message: "User created. Please verify OTP sent to your email." });
                });
            });
        });
    });
};


/* Verify OTP for signup/login/reset */
export const verifyOTP = (req: Request, res: Response) => {
    const validation = validateOTP(req.body);
    if (!validation.valid) return res.status(400).json({ message: validation.message });

    const { email, otp } = req.body;
    if (!email || !otp) return res.status(400).json({ message: "Missing email or OTP" });

    Users.verifyOTP(email, otp, (err, result) => {
        if (err || !result) return res.status(400).json({ message: "Invalid OTP" });

        Users.getByEmail(email, (err, user) => {
            if (err || !user) return res.status(404).json({ message: "User not found" });

            if (!user.is_active) {
                Users.markVerified(email, () => {
                    const token = jwt.sign(
                        { id: user.id, email: user.email, role: user.role },
                        process.env.JWT_SECRET!,
                        { expiresIn: "24h" }
                    );
                    return res.json({ message: "User verified successfully", token, user });
                });
            } else {
                // Normal login OTP
                const token = jwt.sign(
                    { id: user.id, email: user.email, role: user.role },
                    process.env.JWT_SECRET!,
                    { expiresIn: "24h" }
                );
                res.json({ token, user });
            }
        });
    });
};


/* Login user with email/password */
export const loginUser = (req: Request, res: Response) => {
    const validation = validateLogin(req.body);
    if (!validation.valid) return res.status(400).json({ message: validation.message });

    const { email, password } = req.body;
    if (!email || !password) return res.status(400).json({ message: "Missing fields" });

    Users.getByEmail(email, (err, user) => {
        if (err || !user) return res.status(400).json({ message: "User not found" });

        bcrypt.compare(password, user.password!, async (err, valid) => {
            if (err || !valid) return res.status(401).json({ message: "Invalid password" });

            const otp = crypto.randomInt(100000, 999999).toString();
            Users.saveOTP(email, otp, async (err) => {
                if (err) return res.status(500).json({ message: "Error saving OTP", err });

                const emailOptions = {
                    from: process.env.EMAIL_USER,
                    to: email,
                    subject: 'OTP for Login',
                    html: `
                    <div style="font-family: Arial, sans-serif; background-color: #f9f9f9; padding: 30px;">
                        <div style="max-width: 600px; margin: auto; background: #ffffff; border-radius: 10px; padding: 20px; box-shadow: 0 4px 8px rgba(0,0,0,0.05);">
                        
                        <!-- Logo -->
                        <div style="text-align: center; margin-bottom: 20px;">
                            <img src="https://yourdomain.com/logo.png" alt="Company Logo" width="150" style="border-radius: 8px;">
                        </div>
                        
                        <!-- Title -->
                        <h2 style="color: #333; text-align: center;">Your OTP Code</h2>
                        <p style="font-size: 16px; color: #555; text-align: center;">
                            Hello,<br><br>
                            Use the OTP below to log in securely:
                        </p>
                        
                        <!-- OTP Box -->
                        <div style="text-align: center; margin: 30px 0;">
                            <span style="display: inline-block; background: #007bff; color: #fff; font-size: 22px; letter-spacing: 4px; padding: 12px 24px; border-radius: 8px; font-weight: bold;">
                            ${otp}
                            </span>
                        </div>
                        
                        <!-- Footer -->
                        <p style="font-size: 14px; color: #777; text-align: center;">
                            If you didn’t request this, you can safely ignore this email.<br><br>
                            &copy; ${new Date().getFullYear()} Your Company. All rights reserved.
                        </p>
                        </div>
                    </div>
                    `
                };
                await transporter.sendMail(emailOptions);
                res.json({ message: "OTP sent to email" });
            });
        });
    });
};

/* Social login (Facebook/Apple/Google) */
export const loginSocial = (req: Request, res: Response) => {
    const validation = validateSocialLogin(req.body);
    if (!validation.valid) return res.status(400).json({ message: validation.message });

    const { email, user_name, provider, social_id } = req.body;
    if (!email || !provider || !social_id) return res.status(400).json({ message: "Missing fields" });

    Users.getByEmail(email, (err, user) => {
        if (err) return res.status(500).json({ message: "DB error" });

        if (!user) {
        // Create new social user
        const newUser: User = { email, user_name, role: "user", social_provider: provider, social_id };
        return Users.insertUser(newUser, (err) => {
            if (err) return res.status(500).json({ message: "Error creating social user" });
            const token = jwt.sign({ email }, process.env.JWT_SECRET!, { expiresIn: "24h" });
            return res.json({ token, user: newUser });
        });
        }

        // Existing user
        const token = jwt.sign({ email }, process.env.JWT_SECRET!, { expiresIn: "24h" });
        res.json({ token, user });
    });
};

/* Logout user */
export const logoutUser = (req: Request, res: Response) => {
    res.json({ message: "User logged out" });
};

/* Refresh JWT token */
export const refreshToken = (req: Request, res: Response) => {
    const { token } = req.body;
    if (!token) return res.status(400).json({ message: "Missing token" });
    try {
        const payload: any = jwt.verify(token, process.env.JWT_SECRET!);
        const newToken = jwt.sign({ id: payload.id, email: payload.email }, process.env.JWT_SECRET!, { expiresIn: "24h" });
        res.json({ token: newToken });
    } catch (err) {
        res.status(401).json({ message: "Invalid token" });
    }
};


/* Forgot password */
export const forgotPassword = (req: Request, res: Response) => {
    const validation = validateForgotPassword(req.body);
    if (!validation.valid) return res.status(400).json({ message: validation.message });

    const { email } = req.body;
    if (!email) return res.status(400).json({ message: "Missing email" });

    const otp = crypto.randomInt(100000, 999999).toString();
    Users.saveOTP(email, otp, async (err) => {
        if (err) return res.status(500).json({ message: "Error saving OTP" });

        const emailOptions = {
            from: process.env.EMAIL_USER,
            to: email,
            subject: 'OTP for Password Reset',
            html: `
            <div style="font-family: Arial, sans-serif; background-color: #f9f9f9; padding: 30px;">
                <div style="max-width: 600px; margin: auto; background: #ffffff; border-radius: 10px; padding: 20px; box-shadow: 0 4px 8px rgba(0,0,0,0.05);">
                
                <!-- Logo -->
                <div style="text-align: center; margin-bottom: 20px;">
                    <img src="https://yourdomain.com/logo.png" alt="Company Logo" width="150" style="border-radius: 8px;">
                </div>
                
                <!-- Title -->
                <h2 style="color: #333; text-align: center;">Password Reset OTP</h2>
                <p style="font-size: 16px; color: #555; text-align: center;">
                    Hello,<br><br>
                    Use the OTP below to reset your password securely:
                </p>
                
                <!-- OTP Box -->
                <div style="text-align: center; margin: 30px 0;">
                    <span style="display: inline-block; background: #dc3545; color: #fff; font-size: 22px; letter-spacing: 4px; padding: 12px 24px; border-radius: 8px; font-weight: bold;">
                    ${otp}
                    </span>
                </div>
                
                <!-- Footer -->
                <p style="font-size: 14px; color: #777; text-align: center;">
                    If you didn’t request a password reset, please ignore this email.<br><br>
                    &copy; ${new Date().getFullYear()} Your Company. All rights reserved.
                </p>
                </div>
            </div>
            `
        };

        await transporter.sendMail(emailOptions);
        res.json({ message: "OTP sent to email" });
    });
};
/* Reset password after OTP */
export const resetPassword = (req: Request, res: Response) => {
    const { email, otp, newPassword } = req.body;
    if (!email || !otp || !newPassword) {
        return res.status(400).json({ message: "Missing fields" });
    }

    Users.verifyOTP(email, otp, (err, result) => {
        if (err || !result) return res.status(400).json({ message: "Invalid OTP" });

        bcrypt.hash(newPassword, 10, (err, hashedPwd) => {
            if (err) return res.status(500).json({ message: "Error hashing password" });

            Users.updatePassword(email, hashedPwd, (err) => {
                if (err) return res.status(500).json({ message: "Error updating password" });
                res.json({ message: "Password updated successfully" });
            });
        });
    });
};

/* Get profile */
export const getProfile = (req: Request, res: Response) => {
    const userId = (req as any).user.id;
    Users.getById(userId, (err, user) => {
        if (err || !user) return res.status(404).json({ message: "User not found" });
        res.json({ user });
    });
};
