export interface CompanionFirebaseConfig {
  apiKey: string;
  authDomain: string;
  databaseURL: string;
  projectId: string;
  appId: string;
  pwaUrl: string;
}

// Valores públicos de cliente Firebase Web + URL de la PWA en Netlify.
export const COMPANION_CONFIG: CompanionFirebaseConfig = {
  apiKey: 'AIzaSyAAibQr9lovpqN1o_kXJ-q6KF45VMJVNiU',
  authDomain: 'fcsender-companion-fc.firebaseapp.com',
  databaseURL: 'https://fcsender-companion-fc-default-rtdb.firebaseio.com',
  projectId: 'fcsender-companion-fc',
  appId: '1:215796236304:web:bcd55ce7ea7a81858b8a95',
  pwaUrl: 'https://fcsender-companion.netlify.app'
};

export function isCompanionConfigured(cfg: CompanionFirebaseConfig = COMPANION_CONFIG): boolean {
  return Boolean(
    cfg.apiKey.trim() &&
      cfg.databaseURL.trim() &&
      cfg.projectId.trim()
  );
}
