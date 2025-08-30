import { db } from "../config/db.config";

export const profileModel = {

  getClientByUser: (userId: number, callback: Function) => {
    const query = `SELECT * FROM users where id = $1`;
    db.query(query, [userId], (err, result) => {
      if (err) return callback(err);
      callback(null, result.rows[0]);
    });
  },

  updateClient: (userId: number, data: any, callback: Function) => {
    const fields: string[] = [];
    const values: any[] = [];
    let idx = 1;

    if (data.full_name !== undefined) {
      fields.push(`user_name = $${idx++}`);
      values.push(data.full_name);
    }
    if (data.phone !== undefined) {
      fields.push(`phone = $${idx++}`);
      values.push(data.phone);
    }
    if (data.email !== undefined) {
      fields.push(`email = $${idx++}`);
      values.push(data.email);
    }

    if (fields.length === 0) {
      return callback(new Error("No fields to update"), null);
    }

    fields.push(`updated_at = NOW()`);

    const query = `UPDATE users SET ${fields.join(", ")} WHERE id = $${idx} RETURNING *`;
    values.push(userId);

    db.query(query, values, (err, result) => {
      if (err) return callback(err);
      callback(null, result.rows[0]);
    });
  },

  deleteClient: (userId: number, callback: Function) => {
    const query = `DELETE FROM users WHERE id = $1`;
    db.query(query, [userId], (err) => {
      if (err) return callback(err);
      callback(null);
    });
  },

  getReservationsByClient: (userId: number, callback: Function) => {
    const query = `
      SELECT r.*
      FROM reservations r
      INNER JOIN clients c ON r.client_id = c.id
      WHERE c.user_id = $1
    `;
    db.query(query, [userId], (err, result) => {
      if (err) return callback(err);
      callback(null, result.rows);
    });
  },

  getReviewsByClient: (userId: number, callback: Function) => {
    const query = `
      SELECT rev.*
      FROM reviews rev
      INNER JOIN clients c ON rev.client_id = c.id
      WHERE c.user_id = $1
    `;
    db.query(query, [userId], (err, result) => {
      if (err) return callback(err);
      callback(null, result.rows);
    });
  },
};
