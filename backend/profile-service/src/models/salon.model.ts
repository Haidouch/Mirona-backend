import { db } from "../config/db.config";

export const profileModel = {

  // Salon profile
  createSalon: (managerId: number, data: any, callback: Function) => {
    const { name, address, city, about, phone, opening_time, closing_time } = data;
    const query = `
      INSERT INTO salons (manager_id, name, address, city, about, phone, opening_time, closing_time, created_at)
      VALUES ($1,$2,$3,$4,$5,$6,$7,$8,NOW()) RETURNING *
    `;
    db.query(query, [managerId, name, address, city, about, phone, opening_time, closing_time], (err, result) => {
      if (err) return callback(err);
      callback(null, result.rows[0]);
    });
  },
  getSalonByManager: (managerId: number, callback: Function) => {
    const query = `SELECT * FROM salons WHERE manager_id=$1`;
    db.query(query, [managerId], (err, result) => {
      if (err) return callback(err);
      callback(null, result.rows[0]);
    });
  },
  updateSalon: (managerId: number, data: any, callback: Function) => {
    const fields: string[] = [];
    const values: any[] = [];
    let idx = 1;

    if (data.name !== undefined) {
      fields.push(`name = $${idx++}`);
      values.push(data.name);
    }
    if (data.address !== undefined) {
      fields.push(`address = $${idx++}`);
      values.push(data.address);
    }
    if (data.city !== undefined) {
      fields.push(`city = $${idx++}`);
      values.push(data.city);
    }
    if (data.about !== undefined) {
      fields.push(`about = $${idx++}`);
      values.push(data.about);
    }
    if (data.phone !== undefined) {
      fields.push(`phone = $${idx++}`);
      values.push(data.phone);
    }
    if (data.status !== undefined) {
      fields.push(`status = $${idx++}`);
      values.push(data.status);
    }
    if (data.opening_time !== undefined) {
      fields.push(`opening_time = $${idx++}`);
      values.push(data.opening_time);
    }
    if (data.closing_time !== undefined) {
      fields.push(`closing_time = $${idx++}`);
      values.push(data.closing_time);
    }

    if (fields.length === 0) {
      return callback(new Error("No fields to update"), null);
    }

    fields.push(`updated_at = NOW()`);
    const query = `UPDATE salons SET ${fields.join(", ")} WHERE manager_id = $${idx} RETURNING *`;
    values.push(managerId);
    db.query(query, values, (err, result) => {
      if (err) return callback(err);
      callback(null, result.rows[0]);
    });
  },
  deleteSalon: (managerId: number, callback: Function) => {
    const query = `DELETE FROM salons WHERE manager_id=$1`;
    db.query(query, [managerId], (err) => {
      if (err) return callback(err);
      callback(null);
    });
  },

  // Relations / Extra
  getBarbersBySalon: (salonId: number, callback: Function) => {
    const query = `SELECT * FROM barbers WHERE salon_id=$1`;
    db.query(query, [salonId], (err, result) => {
      if (err) return callback(err);
      callback(null, result.rows);
    });
  },
  getReservationsBySalon: (salonId: number, callback: Function) => {
    const query = `SELECT * FROM reservations WHERE salon_id=$1`;
    db.query(query, [salonId], (err, result) => {
      if (err) return callback(err);
      callback(null, result.rows);
    });
  },

  // Services
  createService: (salonId: number, data: any, callback: Function) => {
    const { name, description, price, duration, categoryId } = data;
    const query = `
      INSERT INTO services (salon_id, name, price, duration_minutes, category_id, description, created_at)
      VALUES ($1,$2,$3,$4,$5, $6,NOW()) RETURNING *
    `;
    db.query(query, [salonId, name, price, duration, categoryId, description], (err, result) => {
      if (err) return callback(err);
      callback(null, result.rows[0]);
    });
  },
  getServicesBySalon: (salonId: number, callback: Function) => {
    const query = `SELECT * FROM services WHERE salon_id=$1`;
    db.query(query, [salonId], (err, result) => {
      if (err) return callback(err);
      callback(null, result.rows);
    });
  },
  updateService: (salonId: number, serviceId: number, data: any, callback: Function) => {
    const fields: string[] = [];
    const values: any[] = [];
    let idx = 1;

    if (data.name !== undefined) {
      fields.push(`name = $${idx++}`);
      values.push(data.name);
    }
    if (data.description !== undefined) {
      fields.push(`description = $${idx++}`);
      values.push(data.description);
    }
    if (data.price !== undefined) {
      fields.push(`price = $${idx++}`);
      values.push(data.price);
    }
    if (data.duration !== undefined) {
      fields.push(`duration_minutes = $${idx++}`);
      values.push(data.duration);
    }

    if (fields.length === 0) {
      return callback(new Error("No fields to update"), null);
    }

    fields.push(`updated_at = NOW()`);
    const query = `UPDATE services SET ${fields.join(", ")} WHERE salon_id = $${idx} AND id = $${idx + 1} RETURNING *`;
    values.push(salonId, serviceId);
    db.query(query, values, (err, result) => {
      if (err) return callback(err);
      callback(null, result.rows[0]);
    });
  },
  deleteService: (salonId: number, serviceId: number, callback: Function) => {
    const query = `DELETE FROM services WHERE salon_id=$1 AND id=$2`;
    db.query(query, [salonId, serviceId], (err) => {
      if (err) return callback(err);
      callback(null);
    });
  },

  // Service Categories
  createServiceCategory: (salonId: number, data: any, callback: Function) => {
    const { name, description } = data;
    const query = `
      INSERT INTO service_categories (salon_id, name, created_at, description)
      VALUES ($1,$2,NOW(),$3) RETURNING *
    `;
    db.query(query, [salonId, name, description], (err, result) => {
      if (err) return callback(err);
      callback(null, result.rows[0]);
    });
  },
  getServiceCategoriesBySalon: (salonId: number, callback: Function) => {
    const query = `SELECT * FROM service_categories WHERE salon_id=$1`;
    db.query(query, [salonId], (err, result) => {
      if (err) return callback(err);
      callback(null, result.rows);
    });
  },
  updateServiceCategory: (salonId: number, categoryId: number, data: any, callback: Function) => {
    const fields: string[] = [];
    const values: any[] = [];
    let idx = 1;

    if (data.name !== undefined) {
      fields.push(`name = $${idx++}`);
      values.push(data.name);
    }
    if (data.description !== undefined) {
      fields.push(`description = $${idx++}`);
      values.push(data.description);
    }

    if (fields.length === 0) {
      return callback(new Error("No fields to update"), null);
    }

    fields.push(`updated_at = NOW()`);
    const query = `UPDATE service_categories SET ${fields.join(", ")} WHERE salon_id = $${idx} AND id = $${idx + 1} RETURNING *`;
    values.push(salonId, categoryId);
    db.query(query, values, (err, result) => {
      if (err) return callback(err);
      callback(null, result.rows[0]);
    });
  },
  deleteServiceCategory: (salonId: number, categoryId: number, callback: Function) => {
    const query = `DELETE FROM service_categories WHERE salon_id=$1 AND id=$2`;
    db.query(query, [salonId, categoryId], (err) => {
      if (err) return callback(err);
      callback(null);
    });
  },
};
