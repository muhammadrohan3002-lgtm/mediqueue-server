const assert = require('node:assert/strict');
const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');
const { execFileSync } = require('node:child_process');
const { OAuth2Client } = require('google-auth-library');
const { app, ensureReady } = require('../src/app');
const { closeDB, getCollection, parseDbId, isProductionOrServerless } = require('../src/config/db');

const TEST_DB_BACKUP = path.join(__dirname, '..', 'data', 'local-db.json');

async function runTests() {
  let server;
  let originalLocalDb = null;
  let testEmail = null;
  let googleOnlyEmail = null;
  let accessRegEmail = null;
  let otherUserToken = null;
  let createdBookingId = null;
  const createdTutorIds = [];
  const originalVerifyIdToken = OAuth2Client.prototype.verifyIdToken;
  const originalGetTokenInfo = OAuth2Client.prototype.getTokenInfo;
  const originalFetch = global.fetch;
  if (fs.existsSync(TEST_DB_BACKUP)) {
    originalLocalDb = fs.readFileSync(TEST_DB_BACKUP, 'utf8');
  }

  try {
    await ensureReady();
    server = http.createServer(app);
    await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
    const { port } = server.address();
    const baseUrl = `http://127.0.0.1:${port}`;

    async function api(route, options = {}) {
      const res = await fetch(`${baseUrl}${route}`, {
        headers: {
          'Content-Type': 'application/json',
          ...(options.token ? { Authorization: `Bearer ${options.token}` } : {}),
        },
        method: options.method || 'GET',
        body: options.body ? JSON.stringify(options.body) : undefined,
      });
      const data = await res.json();
      return { status: res.status, data };
    }

    // 1. Health & $limit=6
    const health = await api('/health');
    assert.equal(health.status, 200);
    assert.equal(health.data.ok, true);
    if ((process.env.MONGODB_URI || '').trim()) {
      assert.equal(health.data.databaseMode, 'mongodb');
    }

    const featured = await api('/tutors?limit=6');
    assert.equal(featured.status, 200);
    assert.equal(featured.data.length, 6, 'Expected $limit=6 to return 6 tutors');

    // 2. $regex case-insensitive search
    const searchRes = await api('/tutors?search=rafiq');
    assert.equal(searchRes.status, 200);
    assert.ok(searchRes.data.some((t) => t.tutorName.includes('Rafiqul')));

    // 3. Unauthorized private route checks (401)
    const unauthMyTutors = await api('/my-tutors');
    assert.equal(unauthMyTutors.status, 401);
    const unauthBookings = await api('/bookings');
    assert.equal(unauthBookings.status, 401);

    // 4. Auth: uppercase/lowercase/length password validation, duplicate email, login, /auth/me, /auth/profile
    testEmail = `student_${Date.now()}@mediqueue.test`;
    const noUpperReg = await api('/auth/register', {
      method: 'POST',
      body: { name: 'Test Student', email: testEmail, photoURL: '', password: 'password123' },
    });
    assert.equal(noUpperReg.status, 400);

    const noLowerReg = await api('/auth/register', {
      method: 'POST',
      body: { name: 'Test Student', email: testEmail, photoURL: '', password: 'PASSWORD123' },
    });
    assert.equal(noLowerReg.status, 400);

    const shortPwdReg = await api('/auth/register', {
      method: 'POST',
      body: { name: 'Test Student', email: testEmail, photoURL: '', password: 'Ab1' },
    });
    assert.equal(shortPwdReg.status, 400);

    const goodReg = await api('/auth/register', {
      method: 'POST',
      body: {
        name: 'Test Student',
        email: testEmail,
        photoURL: 'https://images.unsplash.com/photo-1535713875002-d1d0cf377fde?w=200',
        password: 'Password123',
      },
    });
    assert.equal(goodReg.status, 201);
    assert.equal(goodReg.data.message, 'Registration successful! Please log in to continue.');
    assert.equal(goodReg.data.token, undefined);
    assert.equal(goodReg.data.user.email, testEmail);
    assert.equal(goodReg.data.user.passwordHash, undefined);
    assert.equal(goodReg.data.user.password, undefined);

    const dupReg = await api('/auth/register', {
      method: 'POST',
      body: { name: 'Test Student', email: testEmail, password: 'Password123' },
    });
    assert.equal(dupReg.status, 409);

    const badLogin = await api('/auth/login', {
      method: 'POST',
      body: { email: testEmail, password: 'WrongPassword1' },
    });
    assert.equal(badLogin.status, 401);

    const goodLogin = await api('/auth/login', {
      method: 'POST',
      body: { email: testEmail, password: 'Password123' },
    });
    assert.equal(goodLogin.status, 200);
    assert.ok(goodLogin.data.token);
    let token = goodLogin.data.token;
    assert.equal(goodLogin.data.user.email, testEmail);
    assert.equal(goodLogin.data.user.passwordHash, undefined);
    assert.equal(goodLogin.data.user.password, undefined);

    const meRes = await api('/auth/me', { token });
    assert.equal(meRes.status, 200);
    assert.equal(meRes.data.email, testEmail);
    assert.equal(meRes.data.passwordHash, undefined);

    const profileRes = await api('/auth/profile', {
      method: 'PATCH',
      token,
      body: { name: 'Updated Student', photoURL: 'https://images.unsplash.com/photo-1535713875002-d1d0cf377fde?w=300' },
    });
    assert.equal(profileRes.status, 200);
    assert.equal(profileRes.data.user.name, 'Updated Student');
    assert.ok(profileRes.data.token);
    token = profileRes.data.token;

    // Verify stored user document uses bcrypt hash and has no plain-text password
    const storedUser = await getCollection('users').findOne({ email: testEmail });
    assert.ok(storedUser);
    assert.equal(storedUser.password, undefined);
    assert.match(storedUser.passwordHash, /^\$2[aby]\$/);

    // 3b. Google Auth: invalid token rejection (real OAuth2Client.verifyIdToken)
    const missingGoogleCred = await api('/auth/google', { method: 'POST', body: {} });
    assert.equal(missingGoogleCred.status, 400);

    const invalidGoogleRes = await api('/auth/google', {
      method: 'POST',
      body: { credential: 'not-a-valid-google-id-token' },
    });
    assert.equal(invalidGoogleRes.status, 401);

    // 3c. Google Auth: unverified email rejection, new Google user, existing Google login, & email linking
    const testGoogleClientId = (process.env.GOOGLE_CLIENT_ID || '').trim();
    assert.ok(testGoogleClientId, 'GOOGLE_CLIENT_ID must be set in .env to run Google auth tests');

    googleOnlyEmail = `google_user_${Date.now()}@mediqueue.test`;
    const googleSub = `google-sub-${Date.now()}`;
    const linkedGoogleSub = `google-linked-sub-${Date.now()}`;

    const payloadByToken = {
      'mock-unverified-token': {
        sub: 'unverified-sub',
        email: `unverified_${Date.now()}@mediqueue.test`,
        email_verified: false,
        name: 'Unverified User',
        aud: testGoogleClientId,
      },
      'mock-wrong-aud-token': {
        sub: 'wrong-aud-sub',
        email: `wrongaud_${Date.now()}@mediqueue.test`,
        email_verified: true,
        name: 'Wrong Aud',
        aud: 'wrong-client-id.apps.googleusercontent.com',
      },
      'mock-new-google-token': {
        sub: googleSub,
        email: googleOnlyEmail,
        email_verified: true,
        name: 'Google Student',
        picture: 'https://lh3.googleusercontent.com/a/test-avatar',
        aud: testGoogleClientId,
      },
      'mock-link-existing-token': {
        sub: linkedGoogleSub,
        email: testEmail,
        email_verified: true,
        name: 'Linked Student',
        picture: 'https://lh3.googleusercontent.com/a/linked-avatar',
        aud: testGoogleClientId,
      },
    };

    OAuth2Client.prototype.verifyIdToken = async function ({ idToken, audience }) {
      const payload = payloadByToken[idToken];
      if (!payload || payload.aud !== audience) {
        throw new Error('Invalid token signature or audience');
      }
      return { getPayload: () => payload };
    };

    accessRegEmail = `google_reg_${Date.now()}@mediqueue.test`;
    const accessRegSub = `google-access-sub-${Date.now()}`;
    const accessTokenMap = {
      'mock-access-register': {
        tokenInfo: {
          aud: testGoogleClientId,
          sub: accessRegSub,
          email: accessRegEmail,
          email_verified: true,
        },
        userInfo: {
          sub: accessRegSub,
          email: accessRegEmail,
          email_verified: true,
          name: 'Google Reg Student',
          picture: 'https://lh3.googleusercontent.com/a/reg-avatar',
        },
      },
      'mock-access-wrong-aud': {
        tokenInfo: {
          aud: 'wrong-client-id.apps.googleusercontent.com',
          sub: 'wrong-access-sub',
          email: 'wrong@mediqueue.test',
          email_verified: true,
        },
        userInfo: null,
      },
    };

    OAuth2Client.prototype.getTokenInfo = async function (token) {
      const entry = accessTokenMap[token];
      if (!entry) throw new Error('Invalid access token');
      return entry.tokenInfo;
    };

    global.fetch = async (url, opts) => {
      if (url === 'https://www.googleapis.com/oauth2/v3/userinfo') {
        const bearer = (opts?.headers?.Authorization || '').replace(/^Bearer\s+/i, '');
        const entry = accessTokenMap[bearer];
        if (!entry || !entry.userInfo) {
          return { ok: false, status: 401, json: async () => ({ error: 'invalid_token' }) };
        }
        return { ok: true, status: 200, json: async () => entry.userInfo };
      }
      return originalFetch(url, opts);
    };

    try {
      const unverifiedRes = await api('/auth/google', {
        method: 'POST',
        body: { credential: 'mock-unverified-token' },
      });
      assert.equal(unverifiedRes.status, 403);

      const wrongAudRes = await api('/auth/google', {
        method: 'POST',
        body: { credential: 'mock-wrong-aud-token' },
      });
      assert.equal(wrongAudRes.status, 401);

      const wrongAccessAudRes = await api('/auth/google', {
        method: 'POST',
        body: { accessToken: 'mock-access-wrong-aud' },
      });
      assert.equal(wrongAccessAudRes.status, 401);

      // Google registration via OAuth accessToken + mode='register' must NOT issue JWT (redirect to /login)
      const googleRegRes = await api('/auth/google', {
        method: 'POST',
        body: { accessToken: 'mock-access-register', mode: 'register' },
      });
      assert.equal(googleRegRes.status, 201);
      assert.equal(googleRegRes.data.token, undefined);
      assert.equal(googleRegRes.data.user.email, accessRegEmail);
      assert.equal(googleRegRes.data.user.googleId, accessRegSub);

      // Then logging in with the same Google accessToken authenticates and issues JWT
      const googleAccessLogin = await api('/auth/google', {
        method: 'POST',
        body: { accessToken: 'mock-access-register', mode: 'login' },
      });
      assert.equal(googleAccessLogin.status, 200);
      assert.ok(googleAccessLogin.data.token);
      assert.equal(googleAccessLogin.data.user._id, googleRegRes.data.user._id);
      await getCollection('users').deleteOne({ email: accessRegEmail });

      // New Google user registration/login (issues JWT and redirects to Home per spec)
      const newGoogleRes = await api('/auth/google', {
        method: 'POST',
        body: { credential: 'mock-new-google-token' },
      });
      assert.equal(newGoogleRes.status, 200);
      assert.ok(newGoogleRes.data.token);
      assert.equal(newGoogleRes.data.user.email, googleOnlyEmail);
      assert.equal(newGoogleRes.data.user.googleId, googleSub);
      assert.equal(newGoogleRes.data.user.passwordHash, undefined);

      const storedGoogleUser = await getCollection('users').findOne({ email: googleOnlyEmail });
      assert.ok(storedGoogleUser);
      assert.equal(storedGoogleUser.googleId, googleSub);
      assert.equal(storedGoogleUser.credential, undefined);
      assert.equal(storedGoogleUser.idToken, undefined);

      // Existing Google user login (must issue JWT and reuse same account, no duplicate)
      const existingGoogleRes = await api('/auth/google', {
        method: 'POST',
        body: { credential: 'mock-new-google-token' },
      });
      assert.equal(existingGoogleRes.status, 200);
      assert.ok(existingGoogleRes.data.token);
      assert.equal(existingGoogleRes.data.user._id, newGoogleRes.data.user._id);
      const googleCount = await getCollection('users').countDocuments({ email: googleOnlyEmail });
      assert.equal(googleCount, 1);

      // Authenticated GET /auth/me for Google user
      const googleMeRes = await api('/auth/me', { token: existingGoogleRes.data.token });
      assert.equal(googleMeRes.status, 200);
      assert.equal(googleMeRes.data.email, googleOnlyEmail);
      assert.equal(googleMeRes.data.googleId, googleSub);
      assert.equal(googleMeRes.data.passwordHash, undefined);

      // Link existing email/password account when verified Google email matches
      const linkRes = await api('/auth/google', {
        method: 'POST',
        body: { credential: 'mock-link-existing-token' },
      });
      assert.equal(linkRes.status, 200);
      assert.equal(linkRes.data.user._id, goodLogin.data.user._id);
      assert.equal(linkRes.data.user.googleId, linkedGoogleSub);
      assert.equal(linkRes.data.user.passwordHash, undefined);

      const linkedDbUser = await getCollection('users').findOne({ email: testEmail });
      assert.equal(linkedDbUser.passwordHash, storedUser.passwordHash, 'passwordHash must not be overwritten');
      assert.equal(linkedDbUser.googleId, linkedGoogleSub);

      // Verify existing email/password login still works after linking Google
      const postLinkLogin = await api('/auth/login', {
        method: 'POST',
        body: { email: testEmail, password: 'Password123' },
      });
      assert.equal(postLinkLogin.status, 200);
      assert.ok(postLinkLogin.data.token);
      token = postLinkLogin.data.token;
      otherUserToken = existingGoogleRes.data.token;
    } finally {
      OAuth2Client.prototype.verifyIdToken = originalVerifyIdToken;
      OAuth2Client.prototype.getTokenInfo = originalGetTokenInfo;
      global.fetch = originalFetch;
    }

    // 5. Add Tutor, My Tutors, Update Tutor (JWT protected + ownership check)
    const todayStr = new Date().toISOString().slice(0, 10);
    const createTutor = await api('/tutors', {
      method: 'POST',
      token,
      body: {
        tutorName: 'Prof. Zaman Kabir',
        photo: 'https://images.unsplash.com/photo-1507003211169-0a1dd7228f2d?w=400',
        subject: 'Mathematics',
        availableSchedule: 'Sun - Thu 5:00 PM - 8:00 PM',
        hourlyFee: 40,
        totalSlot: 1,
        sessionStartDate: todayStr,
        institutionExperience: 'BUET • 5 Years',
        location: 'Dhaka',
        teachingMode: 'Online',
      },
    });
    assert.equal(createTutor.status, 201);
    const createdId = createTutor.data.tutor._id;
    createdTutorIds.push(createdId);

    const myTutors = await api('/my-tutors', { token });
    assert.equal(myTutors.status, 200);
    assert.ok(myTutors.data.some((t) => t._id === createdId));

    const otherMyTutors = await api('/my-tutors', { token: otherUserToken });
    assert.equal(otherMyTutors.status, 200);
    assert.equal(otherMyTutors.data.some((t) => t._id === createdId), false);

    const forbiddenDelete = await api(`/tutors/${createdId}`, { method: 'DELETE', token: otherUserToken });
    assert.equal(forbiddenDelete.status, 403);

    const tutorDetails = await api(`/tutors/${createdId}`, { token });
    assert.equal(tutorDetails.status, 200);
    assert.equal(tutorDetails.data._id, createdId);

    // 6. Date filter $gte / $lte
    const dateFiltered = await api(`/tutors?startDate=${todayStr}&endDate=${todayStr}`);
    assert.equal(dateFiltered.status, 200);
    assert.ok(dateFiltered.data.some((t) => t._id === createdId));

    // 7. Book last slot -> decrements to 0 and shows full message
    const bookLast = await api('/bookings', {
      method: 'POST',
      token,
      body: {
        tutorId: createdId,
        studentName: 'Updated Student',
        phone: '+8801700000000',
        clientDate: todayStr,
      },
    });
    assert.equal(bookLast.status, 201);
    createdBookingId = bookLast.data.booking._id;
    assert.equal(bookLast.data.booking.studentEmail, testEmail);
    assert.equal(bookLast.data.remainingSlots, 0);
    assert.match(bookLast.data.booking.sessionToken, /^MQ-[A-F0-9]{6}$/);
    assert.equal(bookLast.data.message, 'This session is fully booked. You can’t join at the moment.');

    const myBookings = await api('/bookings', { token });
    assert.equal(myBookings.status, 200);
    assert.ok(myBookings.data.some((b) => b._id === createdBookingId));

    const otherBookings = await api('/bookings', { token: otherUserToken });
    assert.equal(otherBookings.status, 200);
    assert.equal(otherBookings.data.some((b) => b._id === createdBookingId), false);

    // 8. Booking when totalSlot === 0 is blocked
    const bookEmpty = await api('/bookings', {
      method: 'POST',
      token,
      body: {
        tutorId: createdId,
        studentName: 'Updated Student',
        phone: '+8801700000000',
        clientDate: todayStr,
      },
    });
    assert.equal(bookEmpty.status, 400);
    assert.equal(bookEmpty.data.message, 'No available slots left.');

    // 9. Booking before sessionStartDate is blocked
    const futureDate = new Date(Date.now() + 86400000 * 5).toISOString().slice(0, 10);
    const futureTutor = await api('/tutors', {
      method: 'POST',
      token,
      body: {
        tutorName: 'Future Tutor',
        photo: 'https://images.unsplash.com/photo-1507003211169-0a1dd7228f2d?w=400',
        subject: 'Physics',
        availableSchedule: 'Mon 6:00 PM',
        hourlyFee: 30,
        totalSlot: 3,
        sessionStartDate: futureDate,
        institutionExperience: 'DU • 3 Years',
        location: 'Dhaka',
        teachingMode: 'Online',
      },
    });
    assert.equal(futureTutor.status, 201);
    createdTutorIds.push(futureTutor.data.tutor._id);

    const bookFuture = await api('/bookings', {
      method: 'POST',
      token,
      body: {
        tutorId: futureTutor.data.tutor._id,
        studentName: 'Updated Student',
        phone: '+8801700000000',
        clientDate: todayStr,
      },
    });
    assert.equal(bookFuture.status, 400);
    assert.equal(bookFuture.data.message, 'Booking is not available yet for this tutor');

    // 10. Cancel booking PATCH (ownership checked)
    const forbiddenCancel = await api(`/bookings/${bookLast.data.booking._id}`, {
      method: 'PATCH',
      token: otherUserToken,
      body: { bookStatus: 'cancelled' },
    });
    assert.equal(forbiddenCancel.status, 403);

    const cancelRes = await api(`/bookings/${bookLast.data.booking._id}`, {
      method: 'PATCH',
      token,
      body: { bookStatus: 'cancelled' },
    });
    assert.equal(cancelRes.status, 200);
    assert.equal(cancelRes.data.booking.bookStatus, 'cancelled');

    // 11. Delete created tutors
    const del1 = await api(`/tutors/${createdId}`, { method: 'DELETE', token });
    assert.equal(del1.status, 200);
    const del2 = await api(`/tutors/${futureTutor.data.tutor._id}`, { method: 'DELETE', token });
    assert.equal(del2.status, 200);

    // 12. Verify Vercel/production never creates data/ or uses local fallback
    assert.equal(isProductionOrServerless(), false, 'Local test runner should not detect Vercel/production by default');
    const prodGuardScript = `
      const assert = require('node:assert/strict');
      const fs = require('node:fs');
      const originalMkdirSync = fs.mkdirSync;
      fs.mkdirSync = () => {
        throw new Error('fs.mkdirSync must never be called in production/serverless');
      };
      const { connectDB, isProductionOrServerless } = require('./src/config/db');
      const { ensureReady } = require('./src/app');
      (async () => {
        assert.equal(isProductionOrServerless(), true);
        await assert.rejects(connectDB(), /MONGODB_URI is required/i);
        await assert.rejects(ensureReady(), /MONGODB_URI is required/i);
        fs.mkdirSync = originalMkdirSync;
      })().catch((err) => {
        console.error(err);
        process.exit(1);
      });
    `;
    const subEnv = { ...process.env, NODE_ENV: 'production', VERCEL: '1', MONGODB_URI: '' };
    execFileSync(process.execPath, ['-e', prodGuardScript], {
      cwd: path.join(__dirname, '..'),
      env: subEnv,
      stdio: 'pipe',
    });

    // Simulate dotenv + empty MONGODB_URI check by verifying localDb also blocks production
    const localDbGuardScript = `
      const assert = require('node:assert/strict');
      const { createLocalDatabase } = require('./src/config/localDb');
      assert.throws(() => createLocalDatabase(), /disabled in production\\/serverless/i);
    `;
    execFileSync(process.execPath, ['-e', localDbGuardScript], {
      cwd: path.join(__dirname, '..'),
      env: subEnv,
      stdio: 'pipe',
    });

    // Simulate Vercel HTTP request handling when MONGODB_URI is missing (returns 500 JSON, never ENOENT mkdir)
    const serverlessRequestScript = `
      const assert = require('node:assert/strict');
      const http = require('node:http');
      const app = require('./index.js');
      (async () => {
        const srv = http.createServer(app);
        await new Promise((resolve) => srv.listen(0, '127.0.0.1', resolve));
        const { port } = srv.address();
        const res = await fetch('http://127.0.0.1:' + port + '/tutors?limit=6');
        const body = await res.json();
        assert.equal(res.status, 500);
        assert.match(body.message, /MONGODB_URI is required/i);
        assert.equal(body.message.includes('mkdir'), false);
        srv.close();
      })().catch((err) => {
        console.error(err);
        process.exit(1);
      });
    `;
    // Pass non-existent DOTENV_CONFIG_PATH or run with MONGODB_URI='' (dotenv does not overwrite existing env vars)
    execFileSync(process.execPath, ['-e', serverlessRequestScript], {
      cwd: path.join(__dirname, '..'),
      env: subEnv,
      stdio: 'pipe',
    });

    console.log('All MediQueue server integration tests passed!');
  } finally {
    try {
      if (testEmail) {
        await getCollection('users').deleteOne({ email: testEmail }).catch(() => {});
      }
      if (googleOnlyEmail) {
        await getCollection('users').deleteOne({ email: googleOnlyEmail }).catch(() => {});
      }
      if (accessRegEmail) {
        await getCollection('users').deleteOne({ email: accessRegEmail }).catch(() => {});
      }
      if (createdBookingId) {
        await getCollection('bookings').deleteOne({ _id: parseDbId(createdBookingId) }).catch(() => {});
      }
      for (const tid of createdTutorIds) {
        await getCollection('tutors').deleteOne({ _id: parseDbId(tid) }).catch(() => {});
      }
    } catch {
      // Ignore cleanup errors if DB was never initialized
    }
    if (server) server.close();
    await closeDB().catch(() => {});
    if (originalLocalDb !== null) {
      fs.writeFileSync(TEST_DB_BACKUP, originalLocalDb);
    } else if (fs.existsSync(TEST_DB_BACKUP)) {
      fs.unlinkSync(TEST_DB_BACKUP);
    }
  }
}

runTests().catch((err) => {
  console.error('Test failure:', err);
  process.exit(1);
});
