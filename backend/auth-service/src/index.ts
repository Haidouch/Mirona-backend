import dotenv from 'dotenv';
import { db } from './config/db.config';
import app from './app';

dotenv.config();

// Connect DB and then start server
db.connect()
  .then(() => {
    console.log('✅ Connected to PostgreSQL DB');
    const PORT = process.env.PORT || 5000;
    app.listen(PORT, () => console.log(`auth-service running on port ${PORT}`));
  })
  .catch((err) => console.error('❌ DB connection failed:', err));
