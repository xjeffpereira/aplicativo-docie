import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { defaultPool } from './pool.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));

export async function runMigrations(db = defaultPool) {
  const schemaPath = path.join(__dirname, 'schema.sql');
  const sql = fs.readFileSync(schemaPath, 'utf8');
  await db.query(sql);
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  runMigrations()
    .then(async () => {
      console.log('Migrações PostgreSQL aplicadas com sucesso.');
      await defaultPool.end();
    })
    .catch(async (err) => {
      console.error('Erro ao aplicar migrações PostgreSQL:', err);
      await defaultPool.end();
      process.exit(1);
    });
}
