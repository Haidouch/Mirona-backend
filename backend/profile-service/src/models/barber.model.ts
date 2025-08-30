import { db } from "../config/db.config";

export const profileModel = {

  createBarber: (userId: number, data: any, callback: Function) => {
    const { salon_id, specialty, bio, experience_years } = data;
    const specialtyJson = JSON.stringify(specialty);
    const query = `
      INSERT INTO barbers (user_id, salon_id, specialty, bio, experience_years, created_at)
      VALUES ($1,$2,$3,$4,$5,NOW()) RETURNING *
    `;
    db.query(query, [userId, salon_id, specialtyJson, bio, experience_years], (err, result) => {
      if (err) return callback(err);
      callback(null, result.rows[0]);
    });
  },

  getBarberByUser: (userId: number, callback: Function) => {
    const query = `SELECT * FROM barbers WHERE user_id=$1`;
    db.query(query, [userId], (err, result) => {
      if (err) return callback(err);
      callback(null, result.rows[0]);
    });
  },

  updateBarber: (userId: number, data: any, callback: Function) => {
    const fields: string[] = [];
    const values: any[] = [];
    let idx = 1;

    if (data.specialty !== undefined) {
      fields.push(`specialty = specialty || $${idx++}::jsonb`);
      values.push(JSON.stringify(data.specialty));
    }
    if (data.bio !== undefined) {
      fields.push(`bio = $${idx++}`);
      values.push(data.bio);
    }
    if (data.experience_years !== undefined) {
      fields.push(`experience_years = $${idx++}`);
      values.push(data.experience_years);
    }
    if (data.salon_id !== undefined) {
      fields.push(`salon_id = $${idx++}`);
      values.push(data.salon_id);
    }

    if (fields.length === 0) {
      return callback(new Error("No fields to update"), null);
    }

    fields.push(`updated_at = NOW()`);

    const query = `UPDATE barbers SET ${fields.join(", ")} WHERE user_id = $${idx} RETURNING *`;
    values.push(userId);
     console.log(values, query)
    db.query(query, values, (err, result) => {
      if (err) return callback(err);
      callback(null, result.rows[0]);
    });
  },

  deleteBarber: (userId: number, callback: Function) => {
    const query = `DELETE FROM barbers WHERE user_id=$1`;
    db.query(query, [userId], (err) => {
      if (err) return callback(err);
      callback(null);
    });
  },
  
  getSalonByBarber: (barberId: number, callback: Function) => {
    const query = `
      SELECT s.* FROM salons s
      JOIN barbers b ON b.salon_id = s.id
      WHERE b.id=$1
    `;
    db.query(query, [barberId], (err, result) => {
      if (err) return callback(err);
      callback(null, result.rows[0]);
    });
  },

  getReservationsByBarber: (barberId: number, callback: Function) => {
    const query = `SELECT * FROM reservations WHERE barber_id=$1`;
    db.query(query, [barberId], (err, result) => {
      if (err) return callback(err);
      callback(null, result.rows);
    });
  },
};