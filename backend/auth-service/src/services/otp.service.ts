import crypto from 'crypto';
import Users from '../models/auth.model';

/**
 * OTP Service
 * Responsibility: Generate and manage OTP operations
 */

export const generateOTP = (): string => {
    return crypto.randomInt(100000, 999999).toString();
};

export const saveOTP = (email: string, otp: string): Promise<void> => {
    return new Promise((resolve, reject) => {
        Users.saveOTP(email, otp, (err) => {
            if (err) {
                console.error(`Failed to save OTP for ${email}:`, err);
                reject(err);
            } else {
                resolve();
            }
        });
    });
};

export const verifyOTP = (email: string, otp: string): Promise<boolean> => {
    return new Promise((resolve, reject) => {
        Users.verifyOTP(email, otp, (err, result) => {
            if (err) {
                console.error(`Failed to verify OTP for ${email}:`, err);
                reject(err);
            } else {
                resolve(!!result);
            }
        });
    });
};
