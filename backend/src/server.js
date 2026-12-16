require('dotenv').config();
const express = require('express');
const cors = require('cors');

// Express 4 ignores the promise an async route handler returns, so a thrown
// error (a bad date or ID reaching the database, say) never reached the
// error middleware below - the request just hung forever with no response.
// This forwards a rejected handler promise to next(), exactly as a thrown
// error in a synchronous handler already is (same approach as the
// express-async-errors package, without adding a dependency).
const Layer = require('express/lib/router/layer');
Layer.prototype.handle_request = function handleRequest(req, res, next) {
  const fn = this.handle;
  if (fn.length > 3) return next();
  try {
    const result = fn(req, res, next);
    if (result && typeof result.catch === 'function') result.catch(next);
  } catch (err) {
    next(err);
  }
};

const authRoutes = require('./routes/auth');
const userRoutes = require('./routes/users');
const traineeRoutes = require('./routes/trainees');
const syllabusRoutes = require('./routes/syllabus');
const flightRoutes = require('./routes/flights');
const ctlRoutes = require('./routes/ctl');
const checkRoutes = require('./routes/checks');
const phase4Routes = require('./routes/phase4');
const groundSchoolRoutes = require('./routes/ground-school');
const crewRoutes = require('./routes/crew');
const humanFactorsRoutes = require('./routes/humanFactors');
const courseExpiryRoutes = require('./routes/courseExpiry');
const landingAssessmentRoutes = require('./routes/landing-assessment');
const fstdPresetRoutes = require('./routes/fstd-presets');
const surveyRoutes = require('./routes/survey');
const competencyTypeRoutes = require('./routes/competency-types');
const checkFormItemRoutes = require('./routes/check-form-items');
const instructorCheckRoutes = require('./routes/instructor-checks');
const personnelCheckRoutes = require('./routes/personnel-checks');
const planningRoutes = require('./routes/planning');
const coordinatorRoutes = require('./routes/coordinator');
const groundCoordinatorRoutes = require('./routes/groundCoordinator');
const signatureRoutes = require('./routes/signatures');
const dashboardRoutes = require('./routes/dashboard');
const meetingMinutesRoutes = require('./routes/meeting-minutes');
const contentChangeRoutes = require('./routes/content-changes');
const syllabiRoutes = require('./routes/syllabi');
const specialistTrainingRoutes = require('./routes/specialist-training');
const certificateChecklistRoutes = require('./routes/certificate-checklist');
const documentNameRoutes = require('./routes/document-names');
const courseCodeRoutes = require('./routes/course-codes');
const staffDocumentRoutes = require('./routes/staff-documents');
const storageRoutes = require('./routes/storage');
const personalDevelopmentTopicRoutes = require('./routes/personal-development-topics');
const referenceDocRoutes = require('./routes/reference-docs');
const rosteringRoutes = require('./routes/rostering');

const app = express();

// Auth is a Bearer token in the Authorization header, not a cookie (see
// middleware/auth.js) - credentials: true/cookie-parser aren't needed.
app.use(cors({ origin: process.env.CORS_ORIGIN || 'http://localhost:5173' }));
// Default 100kb is too small for the IPC licence-photo capture (a
// compressed base64 JPEG, see checks.js PATCH /:id/licence-photo) - bumped
// again for crew document PDFs (crew.js POST /:id/documents), which
// can run several MB for a multi-page scan and aren't compressed
// client-side the way photos are.
app.use(express.json({ limit: '20mb' }));

// Every reply from this server is personal data or a document: tell browsers and
// proxies not to keep copies, not to guess a different content type, and stop
// advertising the framework in use.
app.disable('x-powered-by');
app.use('/api', (req, res, next) => {
  res.set('Cache-Control', 'no-store');
  res.set('X-Content-Type-Options', 'nosniff');
  next();
});

app.get('/health', (req, res) => res.json({ ok: true }));

app.use('/api/auth', authRoutes);
app.use('/api/users', userRoutes);
app.use('/api/trainees', traineeRoutes);
app.use('/api/syllabus', syllabusRoutes);
app.use('/api/flights', flightRoutes);
app.use('/api/ca-training', require('./routes/caTraining'));
app.use('/api/ctl', ctlRoutes);
app.use('/api/checks', checkRoutes);
app.use('/api/phase4', phase4Routes);
app.use('/api/ground-school', groundSchoolRoutes);
app.use('/api/crew', crewRoutes);
app.use('/api/crew', humanFactorsRoutes);
app.use('/api/crew', courseExpiryRoutes);
app.use('/api/landing-assessment', landingAssessmentRoutes);
app.use('/api/fstd-presets', fstdPresetRoutes);
app.use('/api/survey', surveyRoutes);
app.use('/api/competency-types', competencyTypeRoutes);
app.use('/api/check-form-items', checkFormItemRoutes);
app.use('/api/instructor-checks', instructorCheckRoutes);
app.use('/api/personnel-checks', personnelCheckRoutes);
app.use('/api/planning', planningRoutes);
app.use('/api/coordinator/ground', groundCoordinatorRoutes);
app.use('/api/coordinator', coordinatorRoutes);
app.use('/api/signatures', signatureRoutes);
app.use('/api/dashboard', dashboardRoutes);
app.use('/api/meeting-minutes', meetingMinutesRoutes);
app.use('/api/content-changes', contentChangeRoutes);
app.use('/api/syllabi', syllabiRoutes);
app.use('/api/specialist-training', specialistTrainingRoutes);
app.use('/api/certificate-checklist', certificateChecklistRoutes);
app.use('/api/document-names', documentNameRoutes);
app.use('/api/course-codes', courseCodeRoutes);
app.use('/api/staff-documents', staffDocumentRoutes);
app.use('/api/storage', storageRoutes);
app.use('/api/personal-development-topics', personalDevelopmentTopicRoutes);
app.use('/api/reference-docs', referenceDocRoutes);
// Read-only feed for the rostering software, protected by its own API key
// rather than a user login (see routes/rostering.js).
app.use('/api/rostering', rosteringRoutes);

// eslint-disable-next-line no-unused-vars
app.use((err, req, res, next) => {
  // A request the client got wrong is not a server fault: an oversized body
  // (a document over the upload limit) or malformed JSON, both raised by the
  // body parser with their own 4xx status, used to come back as a blank 500.
  if (err.type === 'entity.too.large' || err.status === 413) {
    return res.status(413).json({ error: 'That upload is too large - the limit is about 15 MB per file' });
  }
  if (err.expose && err.status >= 400 && err.status < 500) {
    return res.status(err.status).json({ error: err.type === 'entity.parse.failed' ? 'The request was not valid JSON' : 'Bad request' });
  }
  // PostgreSQL rejecting the value itself (not a server fault): a malformed id
  // (not a UUID), an unknown enum value such as ?type=BOGUS, an impossible date,
  // a number out of range or text too long. Reported as a 400, not a 500.
  if (['22P02', '22007', '22008', '22003', '22001', '22023'].includes(err.code)) {
    console.warn(`Rejected invalid input (${err.code}) on ${req.method} ${req.path}: ${err.message}`);
    return res.status(400).json({ error: 'Invalid request - check the id, date or value sent' });
  }
  console.error(err);
  res.status(500).json({ error: 'Internal server error' });
});

// Backstop for a rejection that still escapes a handler (e.g. one raised
// outside a request) - without it the process would exit, which the browser
// sees as "Failed to fetch" for everyone until Render restarts it.
process.on('unhandledRejection', (err) => {
  console.error('Unhandled rejection:', err);
});

const PORT = process.env.PORT || 4000;
if (require.main === module) {
  app.listen(PORT, () => console.log(`LOFT Records API listening on :${PORT}`));
}

module.exports = app;
