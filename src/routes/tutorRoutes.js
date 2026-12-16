const express = require('express');
const { getCollection, parseDbId, serializeDoc } = require('../config/db');
const { verifyToken } = require('../middleware/auth');

const router = express.Router();

const ALLOWED_MODES = ['Online', 'Offline', 'Both'];

function escapeRegex(value) {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function parseDateBoundary(dateStr, endOfDay = false) {
  if (!dateStr) return null;
  const parsed = new Date(dateStr);
  if (Number.isNaN(parsed.getTime())) return null;
  if (endOfDay) {
    parsed.setUTCHours(23, 59, 59, 999);
  } else {
    parsed.setUTCHours(0, 0, 0, 0);
  }
  return parsed;
}

function validateTutorPayload(body) {
  const requiredFields = [
    'tutorName',
    'photo',
    'subject',
    'availableSchedule',
    'hourlyFee',
    'totalSlot',
    'sessionStartDate',
    'institutionExperience',
    'location',
    'teachingMode',
  ];

  for (const field of requiredFields) {
    if (body[field] === undefined || body[field] === null || String(body[field]).trim() === '') {
      return `Field "${field}" is required.`;
    }
  }

  const fee = Number(body.hourlyFee);
  const slot = Number(body.totalSlot);
  if (Number.isNaN(fee) || fee < 0) return 'Hourly fee must be a valid non-negative number.';
  if (!Number.isInteger(slot) || slot < 0) return 'Total slot must be a valid non-negative integer.';
  if (!ALLOWED_MODES.includes(body.teachingMode)) {
    return 'Teaching mode must be Online, Offline, or Both.';
  }

  const sessionDate = parseDateBoundary(body.sessionStartDate, false);
  if (!sessionDate) return 'Session start date must be a valid date.';

  return null;
}

function buildTutorDocument(body, user, isCreate = true) {
  const doc = {
    tutorName: body.tutorName.trim(),
    photo: body.photo.trim(),
    subject: body.subject.trim(),
    availableSchedule: body.availableSchedule.trim(),
    hourlyFee: Number(body.hourlyFee),
    totalSlot: parseInt(body.totalSlot, 10),
    sessionStartDate: parseDateBoundary(body.sessionStartDate, false),
    institutionExperience: body.institutionExperience.trim(),
    location: body.location.trim(),
    teachingMode: body.teachingMode,
  };

  if (isCreate) {
    doc.creatorEmail = user.email;
    doc.creatorName = body.creatorName || user.name || user.email;
    doc.createdAt = new Date();
  } else {
    doc.updatedAt = new Date();
  }

  return doc;
}

/**
 * GET /tutors
 * Supports `$limit` aggregation for featured tutors, `$regex` case-insensitive name search,
 * and `$gte` / `$lte` date range filtering.
 */
router.get('/tutors', async (req, res, next) => {
  try {
    const tutors = getCollection('tutors');
    const { search, startDate, endDate, limit, subject, mode } = req.query;

    const filter = {};
    if (search && search.trim()) {
      filter.tutorName = { $regex: escapeRegex(search.trim()), $options: 'i' };
    }
    if (subject && subject !== 'All') {
      filter.subject = subject;
    }
    if (mode && mode !== 'All') {
      filter.teachingMode = mode;
    }

    const startBoundary = parseDateBoundary(startDate, false);
    const endBoundary = parseDateBoundary(endDate, true);
    if (startBoundary || endBoundary) {
      filter.sessionStartDate = {};
      if (startBoundary) filter.sessionStartDate.$gte = startBoundary;
      if (endBoundary) filter.sessionStartDate.$lte = endBoundary;
    }

    const parsedLimit = parseInt(limit, 10);
    let results;
    if (!Number.isNaN(parsedLimit) && parsedLimit > 0) {
      const pipeline = [{ $match: filter }, { $sort: { createdAt: -1 } }, { $limit: parsedLimit }];
      results = await tutors.aggregate(pipeline).toArray();
    } else {
      results = await tutors.find(filter).sort({ createdAt: -1 }).toArray();
    }

    res.json(results.map(serializeDoc));
  } catch (err) {
    next(err);
  }
});

/**
 * GET /my-tutors
 * Returns only tutors created by the authenticated user.
 */
router.get('/my-tutors', verifyToken, async (req, res, next) => {
  try {
    const tutors = getCollection('tutors');
    const results = await tutors.find({ creatorEmail: req.user.email }).sort({ createdAt: -1 }).toArray();
    res.json(results.map(serializeDoc));
  } catch (err) {
    next(err);
  }
});

/**
 * GET /tutors/:id
 * Private route returning full details for a single tutor.
 */
router.get('/tutors/:id', verifyToken, async (req, res, next) => {
  try {
    const tutors = getCollection('tutors');
    const tutor = await tutors.findOne({ _id: parseDbId(req.params.id) });
    if (!tutor) {
      return res.status(404).json({ message: 'Tutor not found.' });
    }
    res.json(serializeDoc(tutor));
  } catch (err) {
    next(err);
  }
});

/**
 * POST /tutors
 * Creates a new tutor listing owned by the authenticated user.
 */
router.post('/tutors', verifyToken, async (req, res, next) => {
  try {
    const validationError = validateTutorPayload(req.body || {});
    if (validationError) {
      return res.status(400).json({ message: validationError });
    }

    const tutors = getCollection('tutors');
    const doc = buildTutorDocument(req.body, req.user, true);
    const result = await tutors.insertOne(doc);
    const created = await tutors.findOne({ _id: result.insertedId });

    res.status(201).json({
      message: 'Tutor added successfully!',
      tutor: serializeDoc(created || { ...doc, _id: result.insertedId }),
    });
  } catch (err) {
    next(err);
  }
});

/**
 * PUT /tutors/:id
 * Updates a tutor listing owned by the authenticated user.
 */
router.put('/tutors/:id', verifyToken, async (req, res, next) => {
  try {
    const tutors = getCollection('tutors');
    const idQuery = { _id: parseDbId(req.params.id) };
    const existing = await tutors.findOne(idQuery);
    if (!existing) {
      return res.status(404).json({ message: 'Tutor not found.' });
    }
    if (existing.creatorEmail !== req.user.email) {
      return res.status(403).json({ message: 'Forbidden: you can only update tutors you created.' });
    }

    const validationError = validateTutorPayload(req.body || {});
    if (validationError) {
      return res.status(400).json({ message: validationError });
    }

    const updates = buildTutorDocument(req.body, req.user, false);
    await tutors.updateOne(idQuery, { $set: updates });
    const updated = await tutors.findOne(idQuery);

    res.json({
      message: 'Tutor updated successfully!',
      tutor: serializeDoc(updated),
    });
  } catch (err) {
    next(err);
  }
});

/**
 * DELETE /tutors/:id
 * Deletes a tutor listing owned by the authenticated user.
 */
router.delete('/tutors/:id', verifyToken, async (req, res, next) => {
  try {
    const tutors = getCollection('tutors');
    const idQuery = { _id: parseDbId(req.params.id) };
    const existing = await tutors.findOne(idQuery);
    if (!existing) {
      return res.status(404).json({ message: 'Tutor not found.' });
    }
    if (existing.creatorEmail !== req.user.email) {
      return res.status(403).json({ message: 'Forbidden: you can only delete tutors you created.' });
    }

    const result = await tutors.deleteOne(idQuery);
    res.json({
      deletedCount: result.deletedCount,
      message: 'Tutor deleted successfully.',
    });
  } catch (err) {
    next(err);
  }
});

module.exports = router;
