import Users, { type User } from "../models/auth.model";
import { generateOTP, saveOTP, verifyOTP } from "./otp.service";
import { sendEmail } from "./email.service";
import { generateUserToken } from "./token.service";
import { hashPassword, comparePasswords, updateUserPassword } from "./password.service";
import {
    generateVerificationEmailTemplate,
    generateLoginEmailTemplate,
    generatePasswordResetEmailTemplate,
} from "./email-templates.service";

/**
 * Authentication Service
 * Responsibility: Core authentication business logic
 */

export const registerUser = async (userData: User): Promise<{ user?: User; message: string }> => {
    return new Promise(async (resolve, reject) => {
        Users.getByEmail(userData.email, async (err, existingUser) => {
            if (err) {
                console.error("DB error on getByEmail:", err);
                return reject({ message: "DB error" });
            }
            if (existingUser) return reject({ message: "User already exists" });

            try {
                const hashedPwd = await hashPassword(userData.password!);
                const otp = generateOTP();
                const user: User = { ...userData, password: hashedPwd, is_active: false };

                Users.insertUser(user, async (err) => {
                    if (err) {
                        console.error("Error inserting user:", err);
                        return reject({ message: "Error creating user" });
                    }

                    try {
                        await saveOTP(user.email, otp);
                        const emailTemplate = generateVerificationEmailTemplate(user.user_name, otp);
                        await sendEmail(user.email, emailTemplate.subject, emailTemplate.html);
                        resolve({
                            user,
                            message: "User created. Please verify OTP sent to your email to activate your account.",
                        });
                    } catch (error) {
                        console.error("Error in OTP/email flow:", error);
                        reject({ message: "Error sending verification OTP" });
                    }
                });
            } catch (error) {
                console.error("Error hashing password:", error);
                reject({ message: "Error processing registration" });
            }
        });
    });
};

export const loginUserWithEmail = async (email: string, password: string): Promise<{ message: string; success: boolean }> => {
    return new Promise(async (resolve, reject) => {
        Users.getByEmail(email, async (err, user) => {
            if (err) {
                console.error("DB error on getByEmail:", err);
                return reject({ message: "User not found" });
            }
            if (!user) return reject({ message: "User not found" });

            try {
                const validPassword = await comparePasswords(password, user.password!);
                if (!validPassword) return reject({ message: "Invalid password" });

                const otp = generateOTP();
                await saveOTP(email, otp);
                const emailTemplate = generateLoginEmailTemplate(user.user_name, otp);
                await sendEmail(email, emailTemplate.subject, emailTemplate.html);

                resolve({ message: "OTP sent to email", success: true });
            } catch (error) {
                console.error("Error in login flow:", error);
                reject({ message: "Error during login process" });
            }
        });
    });
};

export const verifyUserOTP = async (email: string, otp: string): Promise<{ user: User; token: string; isNewUser: boolean }> => {
    return new Promise((resolve, reject) => {
        verifyOTP(email, otp)
            .then(async (isValid) => {
                if (!isValid) return reject({ message: "Invalid OTP" });

                Users.getByEmail(email, (err, user) => {
                    if (err || !user) return reject({ message: "User not found" });

                    if (!user.is_active) {
                        // New user - mark as verified
                        Users.markVerified(email, (markErr) => {
                            if (markErr) {
                                console.error("Error marking user verified:", markErr);
                                return reject({ message: "Error verifying user" });
                            }
                            const token = generateUserToken(user);
                            resolve({ user, token, isNewUser: true });
                        });
                    } else {
                        // Existing user login
                        const token = generateUserToken(user);
                        resolve({ user, token, isNewUser: false });
                    }
                });
            })
            .catch((error) => {
                console.error("Error verifying OTP:", error);
                reject({ message: "Invalid OTP" });
            });
    });
};

export const resendOTP = async (email: string, mode: 'register' | 'login' | 'forgot-password'): Promise<{ message: string }> => {
    return new Promise(async (resolve, reject) => {
        if (!['register', 'login', 'forgot-password'].includes(mode)) {
            return reject({ message: "Invalid mode" });
        }

        Users.getByEmail(email, async (err, user) => {
            if (err) {
                console.error("DB error on getByEmail:", err);
                return reject({ message: "DB error" });
            }
            if (!user) return reject({ message: "User not found" });
            if (mode === 'register' && user.is_active) {
                return reject({ message: "User already verified" });
            }

            try {
                const otp = generateOTP();
                await saveOTP(email, otp);

                let emailTemplate;
                if (mode === 'register') {
                    emailTemplate = generateVerificationEmailTemplate(user.user_name, otp);
                } else if (mode === 'login') {
                    emailTemplate = generateLoginEmailTemplate(user.user_name, otp);
                } else {
                    emailTemplate = generatePasswordResetEmailTemplate(user.user_name, otp);
                }

                await sendEmail(email, emailTemplate.subject, emailTemplate.html);
                resolve({ message: "OTP resent to email" });
            } catch (error) {
                console.error("Error resending OTP:", error);
                reject({ message: "Error resending OTP" });
            }
        });
    });
};

export const forgotPasswordRequest = async (email: string): Promise<{ message: string; success: boolean }> => {
    return new Promise(async (resolve, reject) => {
        Users.getByEmail(email, async (err, user) => {
            if (err) {
                console.error("DB error on getByEmail:", err);
                return reject({ message: "DB error" });
            }
            if (!user) return reject({ message: "User not found" });

            try {
                const otp = generateOTP();
                await saveOTP(email, otp);
                const emailTemplate = generatePasswordResetEmailTemplate(user.user_name, otp);
                await sendEmail(email, emailTemplate.subject, emailTemplate.html);

                resolve({ message: "OTP sent to email", success: true });
            } catch (error) {
                console.error("Error in forgot password flow:", error);
                reject({ message: "Error processing password reset request" });
            }
        });
    });
};

export const resetPasswordWithOTP = async (email: string, otp: string, newPassword: string): Promise<{ message: string; success: boolean }> => {
    return new Promise(async (resolve, reject) => {
        try {
            const isValid = await verifyOTP(email, otp);
            if (!isValid) return reject({ message: "Invalid OTP" });

            const hashedPwd = await hashPassword(newPassword);
            await updateUserPassword(email, hashedPwd);

            resolve({ message: "Password updated successfully", success: true });
        } catch (error) {
            console.error("Error resetting password:", error);
            reject({ message: "Error resetting password" });
        }
    });
};

export const loginWithSocial = async (
    email: string,
    user_name: string,
    provider: 'facebook' | 'apple' | 'google',
    social_id: string
): Promise<{ user: User; token: string }> => {
    return new Promise((resolve, reject) => {
        Users.getByEmail(email, (err, user) => {
            if (err) {
                console.error("DB error on getByEmail:", err);
                return reject({ message: "DB error" });
            }

            if (!user) {
                // Create new social user
                const newUser: User = {
                    email,
                    user_name,
                    role: "user",
                    social_provider: provider,
                    social_id,
                    is_active: true,
                };
                return Users.insertUser(newUser, (insertErr) => {
                    if (insertErr) {
                        console.error("Error creating social user:", insertErr);
                        return reject({ message: "Error creating user" });
                    }
                    const token = generateUserToken(newUser);
                    return resolve({ user: newUser, token });
                });
            }

            // Existing user
            const token = generateUserToken(user);
            resolve({ user, token });
        });
    });
};

export const getUserProfile = (userId: number): Promise<User> => {
    return new Promise((resolve, reject) => {
        Users.getById(userId, (err, user) => {
            if (err || !user) {
                console.error("Error fetching user profile:", err);
                return reject({ message: "User not found" });
            }
            resolve(user);
        });
    });
};
