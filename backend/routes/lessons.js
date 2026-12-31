const express = require('express');
const router = express.Router();
const { auth } = require('../middleware/auth');
const lessons = require('../services/lessonService');
const valuation = require('../services/valuationService');
const { asyncHandler } = require('../utils/errors');
const validate = require('../utils/validate');

router.get('/', auth, asyncHandler(async (req, res) => {
  res.json(await lessons.status(req.user.id));
}));

router.post('/answer', auth, asyncHandler(async (req, res) => {
  const id = validate.text(req.body.lesson, 'lesson', { max: 30 });
  if (!Number.isInteger(req.body.choice)) validate.fail('choice must be the number of an answer');
  const result = await lessons.answer(req.user.id, id, req.body.choice);
  valuation.clearCache();
  res.json(result);
}));

module.exports = router;
