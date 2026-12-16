import { connect, migrate } from '../../backend/app/db/connect.js';
import db from '../../backend/app/models/index.js';
try {
  await connect(process.env.MONGODB_URI);
  await migrate();
} finally {
  await db.runs.db.close();
}
