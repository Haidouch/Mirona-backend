import bcrypt from 'bcrypt';
import Users from '../models/auth.model';

/**
 * Password Service
 * Responsibility: Handle password hashing and validation
 */

const SALT_ROUNDS = 10;

export const hashPassword = async (password: string): Promise<string> => {
    try {
        return await bcrypt.hash(password, SALT_ROUNDS);
    } catch (error) {
        console.error('Failed to hash password:', error);
        throw new Error('Failed to hash password');
    }
};

export const comparePasswords = async (password: string, hashedPassword: string): Promise<boolean> => {
    try {
        return await bcrypt.compare(password, hashedPassword);
    } catch (error) {
        console.error('Failed to compare passwords:', error);
        return false;
    }
};

export const updateUserPassword = (email: string, newHashedPassword: string): Promise<void> => {
    return new Promise((resolve, reject) => {
        Users.updatePassword(email, newHashedPassword, (err) => {
            if (err) {
                console.error(`Failed to update password for ${email}:`, err);
                reject(err);
            } else {
                resolve();
            }
        });
    });
};
