import pg from 'pg';
import { config } from './config.js';

const { Pool } = pg;

export const db = new Pool({
  connectionString: config.db.url,
  // Every date the SQL formats, truncates or compares is in UTC, whatever the server's zone.
  options: '-c timezone=UTC',
  ssl: config.env === 'production' && !config.db.url?.includes('localhost') ? { rejectUnauthorized: false } : false,
  max: 20,
  idleTimeoutMillis: 30000,
  connectionTimeoutMillis: 5000,
});

db.on('error', (err) => {
  console.error('Unexpected error on idle database client', err);
});
