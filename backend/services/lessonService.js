// Earning by learning: one question a day, paid out of the central bank's vault when answered
// rightly. No money is made. To make farming with spare accounts slow and costly, each account
// gets one try a day, each lesson once ever, and only after it has made a trade.
const mongoose = require('mongoose');
const Account = require('../models/Account');
const Benchmark = require('../models/Benchmark');
const Snapshot = require('../models/Snapshot');
const Transaction = require('../models/Transaction');
const User = require('../models/User');
const ledger = require('./ledger');
const pricing = require('./pricing');
const economy = require('./economyService');
const LESSONS = require('./lessons');
const { LESSON_PAY, LESSON_VAULT_KEEPS } = require('../config/game');
const { exclusive } = require('../utils/queue');
const { HttpError } = require('../utils/errors');
const { toCents, fromCents } = require('../utils/money');

const hasTraded = async (userId) => Boolean(await Transaction.exists({ userId, type: { $in: ['buy', 'sell'] } }));
const nextFor = (user) => LESSONS.find((l) => !(user.lessonsDone || []).includes(l.id));

const status = async (userId) => {
  const user = await User.findById(userId, 'lessonsDone lessonDay').lean();
  const lesson = nextFor(user);
  const locked = !(await hasTraded(userId)) ? 'trade' : user.lessonDay === pricing.dayKey() ? 'tomorrow' : null;
  return {
    pay: LESSON_PAY,
    done: (user.lessonsDone || []).length,
    total: LESSONS.length,
    locked,
    lesson: lesson && !locked ? { id: lesson.id, title: lesson.title, question: lesson.question, options: lesson.options } : null
  };
};

const answer = async (userId, id, choice) => {
  if (!(await hasTraded(userId))) throw new HttpError(403, 'Make your first trade to unlock lessons');
  return exclusive(async () => {
    let result;
    await mongoose.connection.transaction(async (session) => {
      economy.assertSound();
      const user = await User.findById(userId).session(session);
      const lesson = nextFor(user);
      if (!lesson || lesson.id !== id) throw new HttpError(400, 'That is not your next lesson');
      if (user.lessonDay === pricing.dayKey()) throw new HttpError(403, 'Come back tomorrow for the next try');

      user.lessonDay = pricing.dayKey();
      const correct = choice === lesson.answer;
      let cents = 0;
      if (correct) {
        user.lessonsDone.push(lesson.id);
        const vault = (await Account.findById('bank').session(session).lean())?.cents || 0;
        if (vault - toCents(LESSON_PAY) >= toCents(LESSON_VAULT_KEEPS)) cents = toCents(LESSON_PAY);
      }
      if (cents) {
        await ledger.grant(user, cents, 'wage', session);
        // Counted as money put in, like money from the shop, so it is never shown as a gain
        user.lessonCents += cents;
        await Snapshot.updateMany({ userId: user._id }, { $inc: { value: fromCents(cents) } }, { session });
        await Benchmark.updateOne({ userId: user._id }, { $inc: { value: fromCents(cents) } }, { session });
      }
      await user.save({ session });
      // The answer is only shown once it is right, or a second account could copy it
      result = { correct, paid: fromCents(cents), why: correct ? lesson.why : null };
    });
    return result;
  });
};

module.exports = { status, answer };
