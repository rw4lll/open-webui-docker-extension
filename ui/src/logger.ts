import { recordLog } from './services/logBuffer';

// Production builds may strip console.log()/console.info(), so every entry is also kept in
// memory (with credentials removed) and included in the diagnostics report.

export const log = {
  debug: (...args: unknown[]) => {
    recordLog('DEBUG', args);
    console.log('[DEBUG]', ...args);
  },

  info: (...args: unknown[]) => {
    recordLog('INFO', args);
    console.info('[INFO]', ...args);
  },

  warn: (...args: unknown[]) => {
    recordLog('WARN', args);
    console.warn('[WARN]', ...args);
  },

  error: (...args: unknown[]) => {
    recordLog('ERROR', args);
    console.error('[ERROR]', ...args);
  },
};
