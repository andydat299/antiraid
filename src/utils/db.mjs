
import { MongoClient } from 'mongodb';

let client;
let db;

export async function getDB() {
  if (db) return db;
  const uri = process.env.MONGO_URI;
  const name = process.env.MONGO_DB || 'antiraid';
  if (!uri) throw new Error('MONGO_URI is not set');
  client = new MongoClient(uri, { maxPoolSize: 5 });
  await client.connect();
  db = client.db(name);
  return db;
}

export async function closeDB() {
  try { await client?.close(); } catch {}
}
