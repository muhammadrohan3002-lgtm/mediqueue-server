const express = require('express');
const crypto = require('crypto');
const { getCollection, parseDbId, serializeDoc } = require('../config/db');
const { verifyToken } = require('../middleware/auth');

const router = express.Router();

function toDateKey(value) {
  if (!value) return '';
  const date = value instanceof Date ? value : new Date(value);
  if (Number.isNaN(date.getTime())) return '';
  return date.toISOString().slice(0, 10);
}

function generateSessionToken() {
  return `MQ-${crypto.randomBytes(3).toString('hex').toUpperCase()}`;
}

/**
 * GET /bookings
 * Returns only the bookings belonging to the authenticated student.
 */
router.get('/bookings', verifyToken, async (req, res, next) => {
  try {
    const bookings = getCollection('bookings');
    const results = await bookings.find({ studentEmail: req.user.email }).sort({ createdAt: -1 }).toArray();
    res.json(results.map(serializeDoc));
  } catch (err) {
    next(err);
  }
});

/**
 * POST /bookings
 * Validates slot availability and session start date, atomically decrements totalSlot,
 * and creates a confirmed booking with an auto-generated digital session token.
 */
router.post('/bookings', verifyToken, async (req, res, next) => {
  try {
    const { tutorId, studentName, phone, clientDate } = req.body || {};
    if (!tutorId || !studentName || !String(studentName).trim() || !phone || !String(phone).trim()) {
      return res.status(400).json({ message: 'Tutor ID, student name, and phone number are required.' });
    }

    const tutors = getCollection('tutors');
    const tutorQuery = { _id: parseDbId(tutorId) };
    const tutor = await tutors.findOne(tutorQuery);
    if (!tutor) {
      return res.status(404).json({ message: 'Selected tutor was not found.' });
    }

    // Check Session Date Restriction
    const todayKey = /^\d{4}-\d{2}-\d{2}$/.test(clientDate || '')
      ? clientDate
      : new Date().toISOString().slice(0, 10);
    const sessionDateKey = toDateKey(tutor.sessionStartDate);
    if (sessionDateKey && todayKey < sessionDateKey) {
      return res.status(400).json({
        code: 'SESSION_NOT_STARTED',
        message: 'Booking is not available yet for this tutor',
      });
    }

    // Check Total Slot Availability
    if (Number(tutor.totalSlot) <= 0) {
      return res.status(400).json({
        code: 'NO_SLOTS_LEFT',
        message: 'No available slots left.',
      });
    }

    // Atomically decrement slot when totalSlot > 0
    const decrementResult = await tutors.updateOne(
      { _id: parseDbId(tutorId), totalSlot: { $gt: 0 } },
      { $inc: { totalSlot: -1 } }
    );
    if (decrementResult.matchedCount === 0) {
      return res.status(400).json({
        code: 'NO_SLOTS_LEFT',
        message: 'No available slots left.',
      });
    }

    const updatedTutor = await tutors.findOne(tutorQuery);
    const remainingSlots = updatedTutor ? Number(updatedTutor.totalSlot) : Math.max(0, Number(tutor.totalSlot) - 1);

    const bookings = getCollection('bookings');
    const bookingDoc = {
      tutorId: String(tutor._id),
      tutorName: tutor.tutorName,
      tutorPhoto: tutor.photo,
      subject: tutor.subject,
      availableSchedule: tutor.availableSchedule,
      hourlyFee: tutor.hourlyFee,
      studentName: studentName.trim(),
      studentEmail: req.user.email,
      phone: String(phone).trim(),
      sessionToken: generateSessionToken(),
      bookStatus: 'confirmed',
      createdAt: new Date(),
    };

    const insertResult = await bookings.insertOne(bookingDoc);
    const createdBooking = await bookings.findOne({ _id: insertResult.insertedId });

    res.status(201).json({
      booking: serializeDoc(createdBooking || { ...bookingDoc, _id: insertResult.insertedId }),
      remainingSlots,
      fullyBookedNow: remainingSlots === 0,
      message:
        remainingSlots === 0
          ? 'This session is fully booked. You can’t join at the moment.'
          : 'Session booked successfully! Digital token generated.',
    });
  } catch (err) {
    next(err);
  }
});

/**
 * PATCH /bookings/:id
 * Updates a user's booking status to "cancelled" and restores the tutor slot when applicable.
 */
router.patch('/bookings/:id', verifyToken, async (req, res, next) => {
  try {
    const bookings = getCollection('bookings');
    const bookingQuery = { _id: parseDbId(req.params.id) };
    const existing = await bookings.findOne(bookingQuery);
    if (!existing) {
      return res.status(404).json({ message: 'Booking record not found.' });
    }
    if (existing.studentEmail !== req.user.email) {
      return res.status(403).json({ message: 'Forbidden: you can only cancel your own bookings.' });
    }

    const nextStatus = (req.body?.bookStatus || 'cancelled').toLowerCase();
    if (nextStatus !== 'cancelled') {
      return res.status(400).json({ message: 'Invalid status update requested.' });
    }

    const wasConfirmed = existing.bookStatus !== 'cancelled';
    await bookings.updateOne(bookingQuery, {
      $set: {
        bookStatus: 'cancelled',
        cancelledAt: new Date(),
      },
    });

    if (wasConfirmed && existing.tutorId) {
      const tutors = getCollection('tutors');
      await tutors.updateOne({ _id: parseDbId(existing.tutorId) }, { $inc: { totalSlot: 1 } });
    }

    const updated = await bookings.findOne(bookingQuery);
    res.json({
      booking: serializeDoc(updated),
      message: 'Booking status updated to cancelled.',
    });
  } catch (err) {
    next(err);
  }
});

module.exports = router;
