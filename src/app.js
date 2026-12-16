require('dotenv').config();
const express = require('express');
const cors = require('cors');
const { connectDB, isLocalDbMode } = require('./config/db');
const { ensureSeedData } = require('./data/seedTutors');
const authRoutes = require('./routes/authRoutes');
const tutorRoutes = require('./routes/tutorRoutes');
const bookingRoutes = require('./routes/bookingRoutes');

const app = express();
app.set('trust proxy', 1);

const allowedOrigins = Array.from(
  new Set(
    [process.env.CLIENT_URL, process.env.ALLOWED_ORIGINS]
      .filter(Boolean)
      .flatMap((entry) => entry.split(','))
      .map((origin) => origin.trim().replace(/\/+$/, ''))
      .filter(Boolean)
  )
);

const corsOptions = {
  origin: (origin, callback) => {
    const normalizedOrigin = origin ? origin.replace(/\/+$/, '') : '';
    if (!origin || allowedOrigins.length === 0 || allowedOrigins.includes(normalizedOrigin)) {
      return callback(null, true);
    }
    // Allow localhost ports during local development
    if (/^http:\/\/(localhost|127\.0\.0\.1):\d+$/.test(normalizedOrigin)) {
      return callback(null, true);
    }
    const corsError = new Error('Not allowed by CORS');
    corsError.status = 403;
    return callback(corsError);
  },
  credentials: true,
};

app.use(cors(corsOptions));
app.options('*', cors(corsOptions));

app.use(express.json());

app.get('/favicon.ico', (req, res) => {
  res.status(204).end();
});

let initPromise = null;

async function ensureReady() {
  if (initPromise) {
    try {
      await initPromise;
      await connectDB();
      return;
    } catch {
      initPromise = null;
    }
  }

  initPromise = (async () => {
    await connectDB();
    await ensureSeedData();
  })().catch((err) => {
    initPromise = null;
    throw err;
  });

  return initPromise;
}

// Ensure database connection and seed data before handling API requests
app.use(async (req, res, next) => {
  try {
    await ensureReady();
    next();
  } catch (err) {
    next(err);
  }
});

app.get('/', (req, res) => {
  res.json({
    service: 'MediQueue – Tutor Booking System API',
    status: 'running',
    databaseMode: isLocalDbMode() ? 'local-fallback' : 'mongodb',
    timestamp: new Date().toISOString(),
  });
});

app.get('/health', (req, res) => {
  res.json({ ok: true, databaseMode: isLocalDbMode() ? 'local-fallback' : 'mongodb' });
});

app.use(authRoutes);
app.use(tutorRoutes);
app.use(bookingRoutes);

app.use((req, res) => {
  res.status(404).json({ message: `Route ${req.method} ${req.originalUrl} not found.` });
});

app.use((err, req, res, next) => {
  console.error('[MediQueue Server Error]', err.message);
  res.status(err.status || 500).json({
    message: err.message || 'Internal server error.',
  });
});

module.exports = { app, ensureReady };
