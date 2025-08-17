import express from 'express';
import cors from 'cors';
import dotenv from 'dotenv';

dotenv.config();

const app = express();
app.use(cors());
app.use(express.json());

app.get('/', (req, res) => {
  res.send('Booking-service is running!');
});

const PORT = process.env.PORT || 5000;
app.listen(PORT, () => console.log(`Booking-service running on port ${PORT}`));
