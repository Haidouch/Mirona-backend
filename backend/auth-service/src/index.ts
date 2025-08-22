import express from 'express';
import cors from 'cors';
import dotenv from 'dotenv';
import { db } from './config/db.config';
import authRoute from './routes/auth.route';

dotenv.config();

db.connect()
  .then(() => console.log('✅ Connected to PostgreSQL DB'))
  .catch((err) => console.error('❌ DB connection failed:', err));


const app = express();
app.use(cors());
app.use(express.json());

app.get('/', (req, res) => {
  res.send('auth-service is running!');
});

app.use('/api', authRoute);

const PORT = process.env.PORT || 5000;
app.listen(PORT, () => console.log(`auth-service running on port ${PORT}`));
