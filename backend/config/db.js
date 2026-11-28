const mongoose = require('mongoose');

const DEFAULT_URI = 'mongodb://localhost:27017/stockgame?directConnection=true';

const connectDB = async (uri = process.env.MONGODB_URI || DEFAULT_URI) => {
  try {
    const conn = await mongoose.connect(uri, { serverSelectionTimeoutMS: 10000 });
    console.log(`MongoDB Connected: ${conn.connection.host}`);
    return conn;
  } catch (error) {
    console.error(`Error: ${error.message}`);
    process.exit(1);
  }
};

// Trades use multi-document transactions, which a standalone MongoDB server rejects
const assertTransactionsSupported = async () => {
  const hello = await mongoose.connection.db.admin().command({ hello: 1 });
  const isReplicaSet = Boolean(hello.setName);
  const isShardedCluster = hello.msg === 'isdbgrid';
  if (!isReplicaSet && !isShardedCluster) {
    throw new Error('MongoDB must run as a replica set so that trades can be saved atomically. See "MongoDB replica set" in README.md.');
  }
};

module.exports = connectDB;
module.exports.assertTransactionsSupported = assertTransactionsSupported;
