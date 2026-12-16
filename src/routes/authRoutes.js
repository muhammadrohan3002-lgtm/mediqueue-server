const express = require('express');
const bcrypt = require('bcryptjs');
const { OAuth2Client } = require('google-auth-library');
const { getCollection, serializeDoc } = require('../config/db');
const { signUserToken, verifyToken } = require('../middleware/auth');

const router = express.Router();

const EMAIL_REGEX = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const BCRYPT_SALT_ROUNDS = 10;

function isValidPassword(password) {
  if (typeof password !== 'string' || password.length < 6) return false;
  return /[A-Z]/.test(password) && /[a-z]/.test(password);
}

let googleOAuthClient = null;
let cachedGoogleClientId = '';

function getGoogleClientId() {
  return (process.env.GOOGLE_CLIENT_ID || '').trim();
}

function getGoogleOAuthClient() {
  const clientId = getGoogleClientId();
  if (!clientId) return null;
  if (!googleOAuthClient || cachedGoogleClientId !== clientId) {
    googleOAuthClient = new OAuth2Client(clientId);
    cachedGoogleClientId = clientId;
  }
  return googleOAuthClient;
}

function sanitizeUser(user) {
  return {
    _id: user._id ? String(user._id) : undefined,
    name: user.name,
    email: user.email,
    ...(user.photoURL ? { photoURL: user.photoURL } : {}),
    ...(user.googleId ? { googleId: user.googleId } : {}),
    createdAt: user.createdAt,
  };
}

/**
 * POST /auth/register
 * Validates user input, prevents duplicate email accounts, hashes password with bcryptjs,
 * and saves the user profile in the `users` collection.
 */
router.post('/auth/register', async (req, res, next) => {
  try {
    const { name, email, photoURL, password, confirmPassword } = req.body || {};

    if (typeof name !== 'string' || name.trim().length < 2) {
      return res.status(400).json({ message: 'Full name must be at least 2 characters.' });
    }
    if (typeof email !== 'string' || !EMAIL_REGEX.test(email.trim())) {
      return res.status(400).json({ message: 'Please provide a valid email address.' });
    }
    if (!isValidPassword(password)) {
      return res.status(400).json({
        message: 'Password must be at least 6 characters long and contain both an uppercase and a lowercase letter.',
      });
    }
    if (confirmPassword !== undefined && password !== confirmPassword) {
      return res.status(400).json({ message: 'Passwords do not match.' });
    }

    const normalizedEmail = email.trim().toLowerCase();
    const trimmedName = name.trim();
    const normalizedPhotoURL = typeof photoURL === 'string' ? photoURL.trim() : '';
    const users = getCollection('users');

    const existing = await users.findOne({ email: normalizedEmail });
    if (existing) {
      return res.status(409).json({ message: 'An account with this email already exists.' });
    }

    const passwordHash = await bcrypt.hash(password, BCRYPT_SALT_ROUNDS);
    const newUser = {
      name: trimmedName,
      email: normalizedEmail,
      ...(normalizedPhotoURL ? { photoURL: normalizedPhotoURL } : {}),
      passwordHash,
      createdAt: new Date(),
    };

    const result = await users.insertOne(newUser);
    res.status(201).json({
      message: 'Registration successful! Please log in to continue.',
      user: sanitizeUser({ ...newUser, _id: result.insertedId }),
    });
  } catch (err) {
    if (err && err.code === 11000) {
      return res.status(409).json({ message: 'An account with this email already exists.' });
    }
    next(err);
  }
});

/**
 * POST /auth/login
 * Verifies email and password against the stored bcrypt hash and issues a JWT.
 */
router.post('/auth/login', async (req, res, next) => {
  try {
    const { email, password } = req.body || {};

    if (typeof email !== 'string' || !email.trim() || typeof password !== 'string' || !password) {
      return res.status(400).json({ message: 'Email and password are required.' });
    }

    const normalizedEmail = email.trim().toLowerCase();
    const users = getCollection('users');
    const user = await users.findOne({ email: normalizedEmail });

    if (!user || !user.passwordHash) {
      return res.status(401).json({ message: 'Invalid email or password.' });
    }

    const isMatch = await bcrypt.compare(password, user.passwordHash);
    if (!isMatch) {
      return res.status(401).json({ message: 'Invalid email or password.' });
    }

    const safeUser = sanitizeUser(user);
    const token = signUserToken({
      id: safeUser._id,
      email: safeUser.email,
      name: safeUser.name,
    });

    res.json({
      message: 'Login successful!',
      token,
      user: safeUser,
    });
  } catch (err) {
    next(err);
  }
});

/**
 * POST /auth/google
 * Verifies a Google Identity Services ID token, links or creates the user in MongoDB,
 * and issues an application JWT without overwriting any existing passwordHash.
 */
router.post('/auth/google', async (req, res, next) => {
  try {
    const { credential } = req.body || {};
    if (typeof credential !== 'string' || !credential.trim()) {
      return res.status(400).json({ message: 'Google credential token is required.' });
    }

    const clientId = getGoogleClientId();
    const oauthClient = getGoogleOAuthClient();
    if (!clientId || !oauthClient) {
      return res.status(503).json({ message: 'Google authentication is not configured on the server.' });
    }

    let payload;
    try {
      const ticket = await oauthClient.verifyIdToken({
        idToken: credential.trim(),
        audience: clientId,
      });
      payload = ticket.getPayload();
    } catch {
      return res.status(401).json({ message: 'Invalid or expired Google token.' });
    }

    if (!payload || !payload.sub) {
      return res.status(401).json({ message: 'Invalid Google token payload.' });
    }
    if (payload.aud !== clientId) {
      return res.status(401).json({ message: 'Google token audience mismatch.' });
    }
    if (!payload.email || payload.email_verified !== true) {
      return res.status(403).json({ message: 'A verified Google email address is required.' });
    }

    const googleId = String(payload.sub);
    const normalizedEmail = String(payload.email).trim().toLowerCase();
    const displayName =
      typeof payload.name === 'string' && payload.name.trim()
        ? payload.name.trim()
        : normalizedEmail.split('@')[0];
    const photoURL = typeof payload.picture === 'string' ? payload.picture.trim() : '';

    const users = getCollection('users');
    const byGoogleId = await users.findOne({ googleId });
    const byEmail = await users.findOne({ email: normalizedEmail });

    if (byGoogleId && byEmail && String(byGoogleId._id) !== String(byEmail._id)) {
      return res.status(409).json({
        message: 'Account conflict: email and Google ID are linked to different accounts.',
      });
    }

    let userDoc = byGoogleId || byEmail;

    if (userDoc) {
      if (userDoc.googleId && userDoc.googleId !== googleId) {
        return res.status(409).json({
          message: 'This email is already linked to a different Google account.',
        });
      }

      const updates = {};
      if (!userDoc.googleId) updates.googleId = googleId;
      if (!userDoc.name && displayName) updates.name = displayName;
      if (photoURL && userDoc.photoURL !== photoURL) updates.photoURL = photoURL;

      if (Object.keys(updates).length > 0) {
        await users.updateOne({ _id: userDoc._id }, { $set: updates });
        userDoc = { ...userDoc, ...updates };
      }
    } else {
      const newUser = {
        name: displayName,
        email: normalizedEmail,
        googleId,
        ...(photoURL ? { photoURL } : {}),
        createdAt: new Date(),
      };
      const result = await users.insertOne(newUser);
      userDoc = { ...newUser, _id: result.insertedId };
    }

    const safeUser = sanitizeUser(userDoc);
    const token = signUserToken({
      id: safeUser._id,
      email: safeUser.email,
      name: safeUser.name,
    });

    res.json({
      message: 'Login successful!',
      token,
      user: safeUser,
    });
  } catch (err) {
    if (err && err.code === 11000) {
      return res.status(409).json({ message: 'An account with this email or Google ID already exists.' });
    }
    next(err);
  }
});

/**
 * GET /auth/me
 * Returns the currently authenticated user's profile without exposing passwordHash.
 */
router.get('/auth/me', verifyToken, async (req, res, next) => {
  try {
    const users = getCollection('users');
    const user = await users.findOne({ email: req.user.email });
    if (!user) {
      return res.status(404).json({ message: 'User account not found.' });
    }
    const serialized = serializeDoc(user);
    delete serialized.passwordHash;
    res.json(serialized);
  } catch (err) {
    next(err);
  }
});

/**
 * PATCH /auth/profile
 * Updates the authenticated user's display name and photoURL without creating dummy profiles.
 */
router.patch('/auth/profile', verifyToken, async (req, res, next) => {
  try {
    const { name, photoURL } = req.body || {};
    const users = getCollection('users');
    const existing = await users.findOne({ email: req.user.email });
    if (!existing) {
      return res.status(404).json({ message: 'User profile not found.' });
    }

    const updates = {};
    if (typeof name === 'string' && name.trim().length >= 2) {
      updates.name = name.trim();
    }
    if (typeof photoURL === 'string') {
      updates.photoURL = photoURL.trim();
    }

    let updatedUser = existing;
    if (Object.keys(updates).length > 0) {
      await users.updateOne({ _id: existing._id }, { $set: updates });
      updatedUser = { ...existing, ...updates };
    }

    const safeUser = sanitizeUser(updatedUser);
    const token = signUserToken({
      id: safeUser._id,
      email: safeUser.email,
      name: safeUser.name,
    });

    res.json({
      message: 'Profile updated successfully!',
      user: safeUser,
      token,
    });
  } catch (err) {
    next(err);
  }
});

module.exports = router;
