const jwt = require('jsonwebtoken');

function getJwtSecret() {
  const secret = (process.env.JWT_SECRET || process.env.ACCESS_TOKEN_SECRET || '').trim();
  if (!secret) {
    throw new Error('JWT_SECRET is not configured in server environment variables.');
  }
  return secret;
}

/**
 * Signs a JWT payload for an authenticated user.
 * @param {{ id?: string, email: string, name?: string }} user
 * @returns {string}
 */
function signUserToken(user) {
  return jwt.sign(
    {
      userId: user.id ? String(user.id) : undefined,
      email: user.email,
      name: user.name || '',
    },
    getJwtSecret(),
    { expiresIn: '7d' }
  );
}

/**
 * Express middleware that verifies the Bearer JWT token in the Authorization header.
 */
function verifyToken(req, res, next) {
  const authHeader = req.headers.authorization;
  if (!authHeader || !authHeader.startsWith('Bearer ')) {
    return res.status(401).json({ message: 'Unauthorized access: authentication token required.' });
  }

  const token = authHeader.split(' ')[1];
  if (!token) {
    return res.status(401).json({ message: 'Unauthorized access: malformed token.' });
  }

  try {
    const decoded = jwt.verify(token, getJwtSecret());
    req.user = decoded;
    next();
  } catch (err) {
    if (err.message && err.message.includes('JWT_SECRET')) {
      return next(err);
    }
    return res.status(401).json({ message: 'Unauthorized access: invalid or expired token.' });
  }
}

module.exports = {
  signUserToken,
  verifyToken,
};
