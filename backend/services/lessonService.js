// Earning by learning: one question a day, paid out of the central bank's vault when answered
// rightly. No money is made. To make farming with spare accounts slow and costly, each account
// gets one try a day, each lesson once ever, and only after it has made a trade.
const db = require('../db');
const Account = require('../models/Account');
const Transaction = require('../models/Transaction');
const User = require('../models/User');
const ledger = require('./ledger');
const pricing = require('./pricing');
const economy = require('./economyService');
const LESSONS = require('./lessons');
const { LESSON_PAY, LESSON_VAULT_KEEPS } = require('../config/game');
const { addPutIn } = require('./rechargeService');
const { exclusive } = require('../utils/queue');
const { HttpError } = require('../utils/errors');
const { toCents, fromCents } = require('../utils/money');

const hasTraded = (userId) => Transaction.exists("user_id = $1 AND type IN ('buy', 'sell')", [userId]);
const nextFor = (user) => LESSONS.find((l) => !(user.lessonsDone || []).includes(l.id));

const status = async (userId) => {
  const user = await User.row(userId, { fields: ['lessonsDone', 'lessonDay'] });
  const lesson = nextFor(user);
  const locked = !(await hasTraded(userId)) ? 'trade' : user.lessonDay === pricing.dayKey() ? 'tomorrow' : null;
  return {
    pay: LESSON_PAY,
    done: (user.lessonsDone || []).length,
    total: LESSONS.length,
    locked,
    // Already answered rightly, so the player has been shown these answers
    learned: LESSONS.filter((l) => (user.lessonsDone || []).includes(l.id))
      .map(({ id, title, question, options, answer: right, why }) => ({ id, title, question, answer: options[right], why })),
    lesson: lesson && !locked ? { id: lesson.id, title: lesson.title, question: lesson.question, options: lesson.options } : null
  };
};

const answer = async (userId, id, choice) => {
  if (!(await hasTraded(userId))) throw new HttpError(403, 'Make your first trade to unlock lessons');
  return exclusive(async () => {
    let result;
    await db.transaction(async () => {
      economy.assertSound();
      const user = await User.findById(userId);
      const lesson = nextFor(user);
      if (!lesson || lesson.id !== id) throw new HttpError(400, 'That is not your next lesson');
      if (user.lessonDay === pricing.dayKey()) throw new HttpError(403, 'Come back tomorrow for the next try');

      user.lessonDay = pricing.dayKey();
      const correct = choice === lesson.answer;
      let cents = 0;
      if (correct) {
        user.lessonsDone.push(lesson.id);
        const vault = (await Account.get('bank'))?.cents || 0;
        if (vault - toCents(LESSON_PAY) >= toCents(LESSON_VAULT_KEEPS)) cents = toCents(LESSON_PAY);
      }
      if (cents) {
        await ledger.grant(user, cents, 'wage');
        // Counted as money put in, like money from the shop, so it is never shown as a gain
        user.lessonCents += cents;
        await addPutIn(user._id, cents);
      }
      await User.save(user);
      // The answer is only shown once it is right, or a second account could copy it. A wrong one
      // gets a hint that says what to think about.
      result = { correct, paid: fromCents(cents), why: correct ? lesson.why : null, hint: correct ? null : lesson.hint };
    });
    return result;
  });
};

module.exports = { status, answer };
