import fs from 'fs/promises';
import path from 'path';
import { getLooseTargetId } from '../../shared/phoneUtils';

export class CSVLogger {
  private filePath: string;

  constructor(outputDir: string) {
    this.filePath = CSVLogger.getTodayFilePath(outputDir);
  }

  static getTodayFilePath(outputDir: string): string {
    return path.join(outputDir, `send_audit_${new Date().toISOString().slice(0, 10)}.csv`);
  }

  static async readTodaySentContacts(outputDir: string, sinceIso?: string): Promise<string[]> {
    const filePath = CSVLogger.getTodayFilePath(outputDir);
    try {
      const content = await fs.readFile(filePath, 'utf-8');
      const lines = content.split(/\r?\n/);
      const sent = new Set<string>();
      for (let i = 1; i < lines.length; i++) {
        const line = lines[i].trim();
        if (!line) continue;
        const c1 = line.indexOf(',');
        if (c1 < 0) continue;
        const c2 = line.indexOf(',', c1 + 1);
        if (c2 < 0) continue;
        const c3 = line.indexOf(',', c2 + 1);
        if (c3 < 0) continue;

        const ts = line.slice(0, c1).trim();
        const contact = line.slice(c1 + 1, c2).trim();
        const status = line.slice(c2 + 1, c3).trim();
        if (status !== 'SENT' || !contact) continue;
        if (sinceIso && ts && ts <= sinceIso) continue;

        const key = getLooseTargetId(contact);
        if (key) sent.add(key);
      }
      return Array.from(sent);
    } catch {
      return [];
    }
  }

  async init(): Promise<void> {
    try {
      await fs.mkdir(path.dirname(this.filePath), { recursive: true });
      await fs.stat(this.filePath);
    } catch {
      await fs.writeFile(
        this.filePath,
        'Timestamp,Contact,Status,MessageID,LatencyMs,Error\n',
        'utf-8'
      );
    }
  }

  async log(contact: string, status: string, messageId?: string, latencyMs?: number, error?: string): Promise<void> {
    const cleanError = error ? error.replace(/[\r\n]+/g, ' ').replace(/"/g, '""') : '';
    const line = `${new Date().toISOString()},${contact},${status},${messageId || ''},${latencyMs || 0},"${cleanError}"\n`;
    await fs.appendFile(this.filePath, line, 'utf-8');
  }
}
