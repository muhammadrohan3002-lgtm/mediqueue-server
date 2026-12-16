require('dotenv').config();
const { app, ensureReady } = require('./src/app');

const port = process.env.PORT || 5000;

if (require.main === module && !process.env.VERCEL && !process.env.NOW_REGION) {
  ensureReady()
    .then(() => {
      app.listen(port, () => {
        const serverUrl = (process.env.SERVER_URL || `http://localhost:${port}`).trim().replace(/\/+$/, '');
        console.log(`MediQueue server listening on ${serverUrl}`);
      });
    })
    .catch((err) => {
      console.error('Failed to start MediQueue server:', err);
      process.exit(1);
    });
}

module.exports = app;
