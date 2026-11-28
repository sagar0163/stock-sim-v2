// Made-up headlines for the simulator. They never name a real company.
const GOOD = [
  ['{sector} demand beats forecasts', 'Orders across the {sector} sector came in stronger than traders expected.'],
  ['Investors rotate into {sector}', 'Fresh money is flowing into {sector} shares.'],
  ['Upbeat outlook for {sector}', 'Analysts in the game have raised their view of the sector.']
];

const BAD = [
  ['{sector} outlook turns cautious', 'Forecasts for the {sector} sector were trimmed.'],
  ['Cost pressure hits {sector}', 'Rising costs are squeezing {sector} margins.'],
  ['Traders take profits in {sector}', 'Sellers are outnumbering buyers in {sector} shares.']
];

const pick = (sector) => {
  const positive = Math.random() < 0.5;
  const list = positive ? GOOD : BAD;
  const [title, description] = list[Math.floor(Math.random() * list.length)];
  const size = Math.round((1 + Math.random() * 3) * 10) / 10;
  return {
    title: title.replace('{sector}', sector),
    description: description.replace('{sector}', sector),
    type: positive ? 'positive' : 'negative',
    impact: positive ? size : -size
  };
};

module.exports = { pick };
