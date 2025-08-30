const jwt = require('jsonwebtoken');
import type { Request, Response, NextFunction } from 'express';

const authenticateToken = (req: Request, res: Response, next: NextFunction) => {
    const authHeader = req.header('Authorization');
    const token = authHeader?.split(' ')[1];

    if (!token) {
        return res.status(401).json({ error: 'Access Denied' });
    }

    try {
        const verified = jwt.verify(token, process.env.JWT_SECRET! as string);
        (req as any).user = verified;
        next();
    } catch (err) {
        res.status(403).json({ error: 'Invalid Token' });
    }
};

export default authenticateToken;