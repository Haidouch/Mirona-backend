import { db } from "../config/db.config";

export interface User {
  id?: number;
  email: string;
  user_name: string;
  phone?: string;
  role: "user" | "admin" | "super_admin";
  password?: string;
  is_active?: boolean;
  social_provider?: "facebook" | "apple" | "google";
  social_id?: string;
}

const Users = {
  /** Create new user */
  insertUser: (user: User, callback: (err: Error | null, result?: any) => void) => {
    const query = `INSERT INTO users(user_name, email, phone, password, role, is_active, social_provider, social_id) VALUES ($1, $2, $3, $4, $5, $6, $7, $8) RETURNING *`;
    db.query(query, [user.user_name, user.email, user.phone, user.password, user.role || "user", user.is_active, user.social_provider || null, user.social_id || null], (err, result) => {
      if (err) return callback(err);
      callback(null, result);
    });
  },

  markVerified: (email: string, callback: (err: Error | null) => void) => {
    const query = "UPDATE users SET is_active = true WHERE email = $1";
        db.query(query, [email], (err) => {
            callback(err);
        });
    },

  /** Get user by email */
  getByEmail: (email: string, callback: (err: Error | null, result?: User) => void) => {
    const query = "SELECT * FROM users WHERE email = $1";
    db.query(query, [email], (err, results: any) => {
      if (err) return callback(err);
      callback(null, results.rows[0]);
    });
  },

  /** Get user by ID */
  getById: (id: number, callback: (err: Error | null, result?: User) => void) => {
    const query = "SELECT * FROM users WHERE id = $1";
    db.query(query, [id], (err, results: any) => {
      if (err) return callback(err);
      callback(null, results.rows[0]);
    });
  },

  /** Update password */
  updatePassword: (email: string, password: string, callback: (err: Error | null, result?: any) => void) => {
    const query = "UPDATE users SET password = $1, updated_at = NOW() WHERE email = $2";
    db.query(query, [password, email], (err, result) => {
      if (err) return callback(err);
      callback(null, result);
    });
  },

  /** Save OTP code */
  saveOTP: (email: string, otp: string, callback: (err: Error | null, result?: any) => void) => {
    const query = "INSERT INTO otp_codes(email, otp, created_at, expires_at) VALUES ($1, $2, NOW(), NOW() + INTERVAL '5 minutes')";
    db.query(query, [email, otp], (err, result) => {
      if (err) return callback(err);
      callback(null, result);
    });
  },

  /** Verify OTP */
  verifyOTP: (email: string, otp: string, callback: (err: Error | null, result?: any) => void) => {
    const query = "SELECT * FROM otp_codes WHERE email = $1 AND otp = $2 and expires_at > NOW() ORDER BY created_at DESC LIMIT 1";
    db.query(query, [email, otp], (err, results: any) => {
      if (err) return callback(err);
      callback(null, results.rows[0]);
    });
  },
};

export default Users;
