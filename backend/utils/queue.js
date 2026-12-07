// Everything that moves money or prices runs one at a time, so that an order is priced
// on figures that cannot change before it is saved. This assumes a single server process.
let tail = Promise.resolve();

const exclusive = (task) => {
  const result = tail.then(task);
  tail = result.catch(() => {});
  return result;
};

module.exports = { exclusive };
