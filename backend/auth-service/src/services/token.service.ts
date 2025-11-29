import jwt from 'jsonwebtoken';
import { type User } from '../models/auth.model';

/**
 * Token Service
 * Responsibility: Handle JWT token generation and verification
 */

export interface TokenPayload {
    id?: number;
    email: string;
    role?: string;
}

export const generateToken = (payload: TokenPayload, expiresIn = '24h'): string => {
    if (!process.env.JWT_SECRET) {
        throw new Error('JWT_SECRET is not defined');
    }
    return jwt.sign(payload, process.env.JWT_SECRET, { expiresIn: expiresIn as any });
};

export const verifyToken = (token: string): TokenPayload => {
    if (!process.env.JWT_SECRET) {
        throw new Error('JWT_SECRET is not defined');
    }
    try {
        return jwt.verify(token, process.env.JWT_SECRET) as TokenPayload;
    } catch (error) {
        throw new Error('Invalid or expired token');
    }
};

export const generateUserToken = (user: User): string => {
    const payload: TokenPayload = {
        email: user.email,
    };
    if (user.id !== undefined) {
        payload.id = user.id;
    }
    if (user.role !== undefined) {
        payload.role = user.role;
    }
    return generateToken(payload);
};
