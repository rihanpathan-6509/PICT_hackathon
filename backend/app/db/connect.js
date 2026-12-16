import mongoose from 'mongoose';
import db from '../models/index.js';
mongoose.set('transactionAsyncLocalStorage', true);
export const transaction = (work) => mongoose.connection.transaction(work);
export async function connect(uri, options = {}) {
  if (!uri) throw Error('MONGODB_URI is required');
  await mongoose.connect(uri, { ...options, autoIndex: false, serverSelectionTimeoutMS: 5000 });
  const hello = await mongoose.connection.db.admin().command({ hello: 1 });
  if (!hello.setName && hello.msg !== 'isdbgrid')
    throw Error('Transactions require a MongoDB replica set');
}
export async function migrate() {
  for (const model of Object.values(db)) await model.createIndexes();
}
