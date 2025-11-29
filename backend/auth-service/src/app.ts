import express from 'express';
import cors from 'cors';
import authRoute from './routes/auth.route';
import swaggerDoc from './middlewares/swagger';

const app = express();
app.use(cors());
app.use(express.json());

app.get('/', (req, res) => {
  res.send('auth-service is running!');
});

app.use('/api/v1', authRoute);

swaggerDoc(app);

export default app;
