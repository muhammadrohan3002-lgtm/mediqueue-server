# MediQueue – Tutor Booking System (Server)

Backend REST API for **MediQueue**, built with Node.js, Express, MongoDB, JWT, and Google Identity Services verification.

## Key Features
- **MongoDB Aggregation & Query Operators**: Implements `$limit` for featured tutors, case-insensitive `$regex` name search, and `$gte` / `$lte` date range filtering.
- **JWT & Google Protected Private Endpoints**: Signs and verifies Bearer JWT tokens for email/password (`bcryptjs`) and Google OAuth (`google-auth-library`) workflows via `verifyToken`.
- **Smart Booking Engine**: Automatically generates unique digital session tokens (`MQ-XXXXXX`), enforces session start date and slot limits, and atomically decrements `totalSlot` using `$inc`.
- **Full CRUD & Status Transitions**: Supports tutor creation, listing, updating, deletion (`PUT`, `DELETE`) and booking cancellation (`PATCH`) scoped to the authenticated user.
- **MongoDB Production + Dev-Only Fallback**: Always connects to MongoDB Atlas via `MONGODB_URI` (required in production and Vercel serverless); optional `localDb.js` JSON fallback is strictly restricted to local non-production development when `MONGODB_URI` is unset.
- **Deployment Ready**: Configured for Vercel Serverless (`vercel.json`, `.vercelignore`, `module.exports = app` in `index.js`) and Node hosts (`npm start`).

## Vercel Deployment Setup
1. Import the repository into Vercel and set **Root Directory** to `mediqueue-server`.
2. Add Environment Variables in Vercel Project Settings:
   - `MONGODB_URI` — MongoDB Atlas connection string (required in production)
   - `DB_NAME` — `mediqueueDB`
   - `JWT_SECRET` — Strong random secret string
   - `GOOGLE_CLIENT_ID` — Google OAuth Web Client ID
   - `CLIENT_URL` — Deployed frontend Vercel URL (e.g. `https://your-client.vercel.app`)
   - `ALLOWED_ORIGINS` — Comma-separated allowed frontend URLs
   - `NODE_ENV` — `production`
3. In MongoDB Atlas **Network Access**, allow Vercel serverless egress (`0.0.0.0/0` or Atlas peering).

## Environment Variables
Create a `.env` file from `.env.example`:

```env
PORT=5000
MONGODB_URI=mongodb+srv://<user>:<password>@cluster.mongodb.net/?retryWrites=true&w=majority
DB_NAME=mediqueueDB
JWT_SECRET=your_random_64_char_secret
GOOGLE_CLIENT_ID=your_google_web_client_id
CLIENT_URL=http://localhost:5173
ALLOWED_ORIGINS=http://localhost:5173
```

## Scripts
- `npm start` — Run production server
- `npm run dev` — Run with Node watch mode
- `npm test` — Execute API integration tests
