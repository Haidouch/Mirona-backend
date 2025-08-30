import express from 'express';
import cors from 'cors';
import dotenv from 'dotenv';
import { db } from './config/db.config';
import routes from "./routes";
import swaggerDocs from "./middlewares/swagger";

dotenv.config();

db.connect()
  .then(() => console.log('✅ Connected to PostgreSQL DB'))
  .catch((err) => console.error('❌ DB connection failed:', err));

const app = express();
app.use(cors());
app.use(express.json());

app.get('/', (req, res) => {
  res.send('profile-service is running!');
});

app.use('/api/v1', routes);

swaggerDocs(app);

const PORT = process.env.PORT || 5002;
app.listen(PORT, () => {
  console.log(`Profile service running on port ${PORT}`);
  console.log(`Swagger docs available at http://localhost:${PORT}/api-docs`);
});
