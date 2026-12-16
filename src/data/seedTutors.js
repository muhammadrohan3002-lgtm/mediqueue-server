const { getCollection } = require('../config/db');

function offsetDaysISO(days) {
  const date = new Date();
  date.setUTCHours(0, 0, 0, 0);
  date.setUTCDate(date.getUTCDate() + days);
  return date;
}

const INITIAL_TUTORS = [
  {
    tutorName: 'Dr. Rafiqul Islam',
    photo: 'https://images.unsplash.com/photo-1568602471122-7832951cc4c5?auto=format&fit=crop&w=800&q=80',
    subject: 'Mathematics',
    availableSchedule: 'Sun - Thu 5:00 PM - 8:00 PM',
    hourlyFee: 35,
    totalSlot: 8,
    sessionStartDate: offsetDaysISO(-7),
    institutionExperience: 'BUET • 7 Years Teaching Experience',
    location: 'Dhanmondi, Dhaka',
    teachingMode: 'Both',
    creatorEmail: 'rafiq.math@mediqueue.edu',
    creatorName: 'Dr. Rafiqul Islam',
    createdAt: offsetDaysISO(-10),
  },
  {
    tutorName: 'Nusrat Jahan Chowdhury',
    photo: 'https://images.unsplash.com/photo-1573496359142-b8d87734a5a2?auto=format&fit=crop&w=800&q=80',
    subject: 'Physics',
    availableSchedule: 'Sat - Wed 4:00 PM - 7:30 PM',
    hourlyFee: 30,
    totalSlot: 5,
    sessionStartDate: offsetDaysISO(-4),
    institutionExperience: 'University of Dhaka • 5 Years Experience',
    location: 'Banani, Dhaka',
    teachingMode: 'Online',
    creatorEmail: 'nusrat.physics@mediqueue.edu',
    creatorName: 'Nusrat Jahan Chowdhury',
    createdAt: offsetDaysISO(-9),
  },
  {
    tutorName: 'Tanvir Hasan Mahmud',
    photo: 'https://images.unsplash.com/photo-1507003211169-0a1dd7228f2d?auto=format&fit=crop&w=800&q=80',
    subject: 'Computer Science',
    availableSchedule: 'Fri - Tue 7:00 PM - 10:00 PM',
    hourlyFee: 42,
    totalSlot: 4,
    sessionStartDate: offsetDaysISO(-2),
    institutionExperience: 'MITx & NSU • 6 Years Software & Algorithms',
    location: 'Uttara, Dhaka',
    teachingMode: 'Online',
    creatorEmail: 'tanvir.cs@mediqueue.edu',
    creatorName: 'Tanvir Hasan Mahmud',
    createdAt: offsetDaysISO(-8),
  },
  {
    tutorName: 'Dr. Farhana Rahman',
    photo: 'https://images.unsplash.com/photo-1580489944761-15a19d654956?auto=format&fit=crop&w=800&q=80',
    subject: 'Biology',
    availableSchedule: 'Sun - Wed 3:30 PM - 6:30 PM',
    hourlyFee: 32,
    totalSlot: 6,
    sessionStartDate: offsetDaysISO(-3),
    institutionExperience: 'Dhaka Medical College • 8 Years Pre-Med Coach',
    location: 'Mirpur, Dhaka',
    teachingMode: 'Both',
    creatorEmail: 'farhana.bio@mediqueue.edu',
    creatorName: 'Dr. Farhana Rahman',
    createdAt: offsetDaysISO(-7),
  },
  {
    tutorName: 'Mehedi Al Amin',
    photo: 'https://images.unsplash.com/photo-1500648767791-00dcc994a43e?auto=format&fit=crop&w=800&q=80',
    subject: 'Chemistry',
    availableSchedule: 'Mon - Fri 6:00 PM - 9:00 PM',
    hourlyFee: 28,
    totalSlot: 1,
    sessionStartDate: offsetDaysISO(-1),
    institutionExperience: 'Jahangirnagar University • 4 Years Experience',
    location: 'Chattogram City',
    teachingMode: 'Offline',
    creatorEmail: 'mehedi.chem@mediqueue.edu',
    creatorName: 'Mehedi Al Amin',
    createdAt: offsetDaysISO(-6),
  },
  {
    tutorName: 'Sabrina Karim',
    photo: 'https://images.unsplash.com/photo-1544005313-94ddf0286df2?auto=format&fit=crop&w=800&q=80',
    subject: 'IELTS & Spoken English',
    availableSchedule: 'Sat - Thu 8:00 PM - 10:00 PM',
    hourlyFee: 26,
    totalSlot: 9,
    sessionStartDate: offsetDaysISO(0),
    institutionExperience: 'British Council Certified • Band 8.5 Trainer',
    location: 'Gulshan, Dhaka',
    teachingMode: 'Online',
    creatorEmail: 'sabrina.ielts@mediqueue.edu',
    creatorName: 'Sabrina Karim',
    createdAt: offsetDaysISO(-5),
  },
  {
    tutorName: 'Imran Hossain',
    photo: 'https://images.unsplash.com/photo-1519085360753-af0119f7cbe7?auto=format&fit=crop&w=800&q=80',
    subject: 'Economics',
    availableSchedule: 'Sun - Thu 5:30 PM - 8:30 PM',
    hourlyFee: 34,
    totalSlot: 7,
    sessionStartDate: offsetDaysISO(10),
    institutionExperience: 'IBA, University of Dhaka • 5 Years Experience',
    location: 'Motijheel, Dhaka',
    teachingMode: 'Both',
    creatorEmail: 'imran.econ@mediqueue.edu',
    creatorName: 'Imran Hossain',
    createdAt: offsetDaysISO(-4),
  },
  {
    tutorName: 'Tasnim Tabassum',
    photo: 'https://images.unsplash.com/photo-1534528741775-53994a69daeb?auto=format&fit=crop&w=800&q=80',
    subject: 'English Literature',
    availableSchedule: 'Mon - Thu 4:00 PM - 7:00 PM',
    hourlyFee: 25,
    totalSlot: 0,
    sessionStartDate: offsetDaysISO(-5),
    institutionExperience: 'BRAC University • 4 Years Academic Writing',
    location: 'Sylhet City',
    teachingMode: 'Online',
    creatorEmail: 'tasnim.eng@mediqueue.edu',
    creatorName: 'Tasnim Tabassum',
    createdAt: offsetDaysISO(-3),
  },
];

/**
 * Seeds initial tutor records when the `tutors` collection is empty.
 */
async function ensureSeedData() {
  const tutorsCollection = getCollection('tutors');
  const existingCount = await tutorsCollection.countDocuments();
  if (existingCount === 0) {
    await tutorsCollection.insertMany(INITIAL_TUTORS);
  }
}

module.exports = { ensureSeedData, INITIAL_TUTORS };
