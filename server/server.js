
import dotenv from 'dotenv';
import connectDB from './config/db.js';
import app from './app.js';

dotenv.config({ path: new URL('./.env', import.meta.url) });

if (process.env.TRUST_PROXY === '1' || process.env.TRUST_PROXY === 'true') {
  app.set('trust proxy', 1);
}

// Server
const PORT = process.env.PORT || 5001;

connectDB().then(() => {
  app.listen(PORT, () => {
    console.log(`PaisaPath Server running on port ${PORT}`);
  });
});
