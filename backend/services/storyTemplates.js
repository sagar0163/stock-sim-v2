// Made-up stories for the simulator. They never name a real company.
//
// Each has a size (the percent move if the claim comes fully true) and sectors with weights:
// 1 moves by the full size, -0.5 moves half as far the other way.
// `outcomes`: how it can end, each with its chance, what part of the size it is worth, and the
// chance that the middle report looks strong when this is how things will end.

const outcomes = (texts) => [
  { name: 'confirmed', chance: 0.45, value: 1, strong: 0.85, text: texts.confirmed },
  { name: 'partly', chance: 0.2, value: 0.5, strong: 0.55, text: texts.partly },
  { name: 'fizzled', chance: 0.2, value: 0, strong: 0.3, text: texts.fizzled },
  { name: 'reversed', chance: 0.15, value: -0.5, strong: 0.1, text: texts.reversed }
];

// Rates stories end in a decision that moves the policy rate: `leads` is the way the talk
// points, and each ending's `rate` is what the committee then does.
const decisions = (leads, texts) => outcomes(texts).map((o) => ({
  ...o, rate: { confirmed: leads, partly: leads, fizzled: 0, reversed: -leads }[o.name]
}));

module.exports = [
  {
    key: 'rates-up',
    leads: 1,
    size: 5,
    targets: { 'Real Estate': -1, Utilities: -0.5, Finance: 0.6 },
    hint: ['Prices in shops are climbing faster', 'Some economists expect borrowing to be made dearer soon.'],
    strong: ['Rate setters sound worried', 'Two members of the rate committee say they cannot wait much longer.'],
    weak: ['Rate setters in no hurry', 'The committee says it wants to see more figures first.'],
    noise: ['Builders say business is normal', 'A trade group reports no change in orders this week.'],
    outcomes: decisions(1, {
      confirmed: ['Policy rate raised, with more to come', 'The central bank raised its rate and warned that it may rise again. Builders and heavy borrowers will feel it.'],
      partly: ['Policy rate raised a little', 'The central bank raised its rate and said it may now wait.'],
      fizzled: ['Policy rate left alone', 'Rising prices have eased, and the central bank changes nothing.'],
      reversed: ['Surprise cut in the policy rate', 'The central bank moved the other way, to support growth.']
    })
  },
  {
    key: 'rates-down',
    leads: -1,
    size: 5,
    targets: { 'Real Estate': 1, Utilities: 0.5, Finance: -0.6 },
    hint: ['Factories report fewer orders', 'Some economists expect borrowing to be made cheaper soon.'],
    strong: ['Rate setters worry about jobs', 'Several members of the rate committee say the economy needs help.'],
    weak: ['Rate setters still watching prices', 'The committee says it is too early to relax.'],
    noise: ['A large factory opens', 'Planned years ago, it says little about this season.'],
    outcomes: decisions(-1, {
      confirmed: ['Policy rate cut, with more to come', 'The central bank cut its rate and signalled further help. Builders and borrowers gain.'],
      partly: ['Policy rate cut a little', 'The central bank cut its rate and said it may now wait.'],
      fizzled: ['Policy rate left alone', 'Orders have recovered, and the central bank changes nothing.'],
      reversed: ['Surprise rise in the policy rate', 'The central bank moved the other way, to hold down prices.']
    })
  },
  {
    key: 'fuel-shortage',
    size: 8,
    targets: { Energy: 1, Industrials: -0.5, 'Consumer Discretionary': -0.3 },
    hint: ['Fuel stores are lower than usual', 'Traders are watching supplies ahead of the busy season.'],
    strong: ['Producers cut output again', 'Deliveries are running behind, and buyers are paying up.'],
    weak: ['New supplies on the way', 'Several shipments are due, though demand is also rising.'],
    noise: ['Fuel pumps busy over the holiday', 'Drivers queued at some stations, as they do every year.'],
    outcomes: outcomes({
      confirmed: ['Fuel shortage takes hold', 'Energy producers gain. Companies that burn fuel pay more.'],
      partly: ['Fuel supplies stay tight', 'There is enough to go round, at a somewhat higher price.'],
      fizzled: ['Fuel supplies back to normal', 'The worry has passed.'],
      reversed: ['Fuel glut as shipments arrive together', 'Stores are suddenly full and prices drop.']
    })
  },
  {
    key: 'chip-demand',
    size: 8,
    targets: { Technology: 1, Automotive: -0.3 },
    hint: ['Chip makers report longer waits', 'Customers say orders are taking longer to arrive.'],
    strong: ['Large orders booked months ahead', 'Factories say they are full well into next year.'],
    weak: ['Some chip orders cancelled', 'A few buyers have changed their minds, others are still waiting.'],
    noise: ['New gadget draws crowds', 'A popular launch, though it was expected.'],
    outcomes: outcomes({
      confirmed: ['Technology results far above forecasts', 'Demand for chips was even stronger than the talk.'],
      partly: ['Technology results a little ahead', 'Good, but not the boom some hoped for.'],
      fizzled: ['Technology results as forecast', 'The long waits came from a shipping delay, not demand.'],
      reversed: ['Warehouses full of unsold chips', 'Buyers ordered twice to be safe and are now cancelling.']
    })
  },
  {
    key: 'drug-trial',
    size: 7,
    targets: { Healthcare: 1 },
    hint: ['Talk of a promising new treatment', 'Early reports from a trial are said to be encouraging.'],
    strong: ['Trial doctors publish good early figures', 'The full results are still to come.'],
    weak: ['Trial takes longer than planned', 'More patients are being added before anyone can say.'],
    noise: ['Health conference opens', 'Companies show their work, with little that is new.'],
    outcomes: outcomes({
      confirmed: ['New treatment approved', 'A large new market opens for drug makers.'],
      partly: ['Treatment approved for some patients only', 'A smaller market than hoped.'],
      fizzled: ['Approval decision put off', 'Regulators ask for another study.'],
      reversed: ['New treatment rejected over safety', 'Drug makers face closer checks.']
    })
  },
  {
    key: 'shoppers',
    size: 6,
    targets: { 'Consumer Discretionary': 1, Retail: 1, 'Consumer Staples': -0.3 },
    hint: ['Pay packets are growing', 'Shops hope people will start spending on treats again.'],
    strong: ['Card spending jumps', 'Early figures show people buying more than a year ago.'],
    weak: ['Shoppers still cautious', 'Spending is flat in some places and up in others.'],
    noise: ['Weekend sales draw queues', 'Discounts bring people out, as usual.'],
    outcomes: outcomes({
      confirmed: ['Shops report a bumper season', 'People spent freely on things they can do without.'],
      partly: ['Shops report a fair season', 'Sales rose, though not by much.'],
      fizzled: ['A season like any other', 'Higher pay went mostly into savings.'],
      reversed: ['Shoppers cut back hard', 'People are buying only what they need.']
    })
  },
  {
    key: 'bad-loans',
    size: -8,
    targets: { Finance: 1, 'Real Estate': 0.5 },
    hint: ['Property loans have grown very fast', 'A report asks whether all of them can be repaid.'],
    strong: ['Two large builders miss payments', 'Lenders say they are looking into it.'],
    weak: ['Lenders say exposure is manageable', 'Some builders are late, most are paying.'],
    noise: ['A lender opens new branches', 'Nothing to do with its loan book.'],
    outcomes: outcomes({
      confirmed: ['Lenders write off large property loans', 'Losses are far bigger than they had admitted.'],
      partly: ['Lenders set money aside for some bad loans', 'Painful, but they can bear it.'],
      fizzled: ['Builders catch up on their payments', 'The loans look sound after all.'],
      reversed: ['Property sales surge', 'Old loans are repaid early and lenders gain.']
    })
  }
];

// Stories about one bank's loan book. A failed bank's shares are worth nothing, so that
// ending is the whole price. {bank} is the bank's name. Riskier banks fail more often.
const bankStory = (risk, failChance) => ({
  key: `bank-${risk}`,
  bank: risk,
  size: 100,
  targets: {},
  hint: ['{bank} has been lending very fast', 'A report asks whether all of it can be repaid.'],
  strong: ['Borrowers from {bank} miss payments', 'The bank says it is looking into it.'],
  weak: ['{bank} says its loans are sound', 'A few borrowers are late, most are paying.'],
  noise: ['{bank} opens new branches', 'Nothing to do with its loan book.'],
  outcomes: [
    { name: 'confirmed', chance: failChance, value: -0.95, strong: 0.9, bank: 'fail', text: ['{bank} has failed', 'Its losses were too large. Savings are protected only up to the central bank\'s limit.'] },
    { name: 'partly', chance: 0.25, value: -0.25, strong: 0.6, bank: 'lose', text: ['{bank} reports heavy loan losses', 'It survives, with less money than before.'] },
    { name: 'fizzled', chance: 0.6 - failChance, value: 0, strong: 0.25, text: ['{bank} borrowers catch up', 'The loans look sound after all.'] },
    { name: 'reversed', chance: 0.15, value: 0.08, strong: 0.1, text: ['{bank} reports record results', 'The fast lending has paid off.'] }
  ]
});

module.exports.push(bankStory('aggressive', 0.2), bankStory('balanced', 0.1), bankStory('cautious', 0.05));
