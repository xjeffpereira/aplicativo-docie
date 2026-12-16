import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

function safeRootDir() {
  try {
    const filename = fileURLToPath(import.meta.url);
    return path.resolve(path.dirname(filename), '..', '..', '..');
  } catch {
    return '';
  }
}

const rootDir = safeRootDir();

function loadEnvFile(filePath) {
  try {
    if (!filePath || !fs.existsSync(filePath)) return;
    const content = fs.readFileSync(filePath, 'utf8');
    for (const rawLine of content.split(/\r?\n/)) {
      const line = rawLine.trim();
      if (!line || line.startsWith('#')) continue;
      const eqIndex = line.indexOf('=');
      if (eqIndex === -1) continue;
      const key = line.slice(0, eqIndex).trim();
      let value = line.slice(eqIndex + 1).trim();
      if ((value.startsWith('"') && value.endsWith('"')) || (value.startsWith("'") && value.endsWith("'"))) {
        value = value.slice(1, -1);
      }
      if (process.env[key] === undefined) {
        process.env[key] = value;
      }
    }
  } catch {
    // Ignore filesystem errors in serverless/Worker runtimes without local .env files
  }
}

if (rootDir) {
  loadEnvFile(path.join(rootDir, '.env'));
  loadEnvFile(path.join(rootDir, 'backend', '.env'));
}

function required(name, devDefault) {
  const value = process.env[name];
  if (value) return value;
  if (process.env.NODE_ENV === 'production') {
    throw new Error(`Variável de ambiente ${name} é obrigatória em produção.`);
  }
  return devDefault;
}

export const env = {
  get port() {
    return Number(process.env.PORT || 3001);
  },
  get databaseUrl() {
    return required('DATABASE_URL', 'postgresql://docie:docie123@localhost:5432/docie_db');
  },
  get jwtSecret() {
    return required('JWT_SECRET', 'docie-dev-secret-change-me');
  },
  get corsOrigin() {
    return process.env.CORS_ORIGIN || 'http://localhost:5173';
  },
  get adminEmail() {
    return process.env.ADMIN_EMAIL || 'admin@docie.com.br';
  },
  get adminPassword() {
    return required('ADMIN_PASSWORD', 'admin123');
  },
  get autoPriceCheckMinutes() {
    return Number(process.env.AUTO_PRICE_CHECK_MINUTES || 0);
  },
};
