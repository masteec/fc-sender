import { initializeApp, type FirebaseApp } from 'firebase/app';
import { getAuth, onAuthStateChanged, signInAnonymously, type Auth, type User } from 'firebase/auth';
import {
  get,
  getDatabase,
  goOffline,
  goOnline,
  onValue,
  ref,
  set,
  serverTimestamp,
  type Database,
  type Unsubscribe
} from 'firebase/database';
import { COMPANION_CONFIG, isCompanionConfigured } from '../../../src/shared/companionConfig';
import {
  COMMAND_TTL_MS,
  normalizePairingCode,
  type CompanionCommandAck,
  type CompanionCommandType,
  type CompanionDraftMeta,
  type CompanionLiveState
} from '../../../src/shared/companionProtocol';
import type { ContactItem } from '../../../src/shared/campaignTypes';

const PAIRED_HOST_KEY = 'fcs_companion_paired_pc_uid';
const PAIRED_HOST_NAME_KEY = 'fcs_companion_paired_host_name';

export interface PairedSessionInfo {
  pcUid: string;
  hostName: string;
}

class CompanionFirebaseClient {
  private app: FirebaseApp | null = null;
  private auth: Auth | null = null;
  private db: Database | null = null;
  private visibilityBound = false;

  public isConfigured(): boolean {
    return isCompanionConfigured();
  }

  private ensureInit() {
    if (!isCompanionConfigured()) {
      throw new Error('La PWA aún no tiene configuración de Firebase.');
    }
    if (!this.app) {
      this.app = initializeApp({
        apiKey: COMPANION_CONFIG.apiKey,
        authDomain: COMPANION_CONFIG.authDomain,
        databaseURL: COMPANION_CONFIG.databaseURL,
        projectId: COMPANION_CONFIG.projectId,
        appId: COMPANION_CONFIG.appId
      });
      this.auth = getAuth(this.app);
      this.db = getDatabase(this.app);
    }

    if (!this.visibilityBound && typeof document !== 'undefined') {
      this.visibilityBound = true;
      document.addEventListener('visibilitychange', () => {
        if (!this.db) return;
        if (document.hidden) {
          goOffline(this.db);
        } else {
          goOnline(this.db);
        }
      });
    }
  }

  public async ensureSignedIn(): Promise<User> {
    this.ensureInit();
    const auth = this.auth!;
    if (auth.currentUser) return auth.currentUser;

    const existing = await new Promise<User | null>((resolve) => {
      const unsub = onAuthStateChanged(auth, (u) => {
        unsub();
        resolve(u);
      });
    });
    if (existing) return existing;

    const cred = await signInAnonymously(auth);
    return cred.user;
  }

  public getSavedSession(): PairedSessionInfo | null {
    try {
      const pcUid = localStorage.getItem(PAIRED_HOST_KEY);
      if (!pcUid) return null;
      return {
        pcUid,
        hostName: localStorage.getItem(PAIRED_HOST_NAME_KEY) || 'PC FCSender'
      };
    } catch {
      return null;
    }
  }

  public saveSession(session: PairedSessionInfo) {
    try {
      localStorage.setItem(PAIRED_HOST_KEY, session.pcUid);
      localStorage.setItem(PAIRED_HOST_NAME_KEY, session.hostName);
    } catch {
      // ignore storage errors
    }
  }

  public clearSession() {
    try {
      localStorage.removeItem(PAIRED_HOST_KEY);
      localStorage.removeItem(PAIRED_HOST_NAME_KEY);
    } catch {
      // ignore storage errors
    }
  }

  private getDeviceLabel(): string {
    const ua = navigator.userAgent || '';
    if (/iPhone/i.test(ua)) return 'iPhone';
    if (/iPad/i.test(ua)) return 'iPad';
    if (/Android/i.test(ua)) return 'Android';
    return 'Navegador Móvil';
  }

  public async claimPairingCode(rawInput: string): Promise<PairedSessionInfo> {
    const code = normalizePairingCode(rawInput);
    if (!code) {
      throw new Error('Código inválido. Debe tener 8 caracteres (ej: ABCD-2345).');
    }

    const user = await this.ensureSignedIn();
    const db = this.db!;
    goOnline(db);

    try {
      await set(ref(db, `pairings/${code}/claim`), {
        phoneUid: user.uid,
        deviceLabel: this.getDeviceLabel(),
        claimedAt: serverTimestamp()
      });
    } catch {
      throw new Error('Código incorrecto, expirado o ya utilizado. Genera uno nuevo en la PC.');
    }

    const ack = await new Promise<{ pcUid: string; hostName?: string }>((resolve, reject) => {
      const ackRef = ref(db, `pairings/${code}/ack`);
      let settled = false;
      const timer = setTimeout(() => {
        if (!settled) {
          settled = true;
          unsub();
          reject(new Error('La PC no respondió a tiempo. Verifica que FCSender esté abierto y en línea.'));
        }
      }, 15_000);

      const unsub = onValue(
        ackRef,
        (snap) => {
          const val = snap.val() as { pcUid?: string; hostName?: string } | null;
          if (val?.pcUid && !settled) {
            settled = true;
            clearTimeout(timer);
            unsub();
            resolve({ pcUid: val.pcUid, hostName: val.hostName });
          }
        },
        () => {
          if (!settled) {
            settled = true;
            clearTimeout(timer);
            unsub();
            reject(new Error('No se pudo confirmar la vinculación con la PC.'));
          }
        }
      );
    });

    const session: PairedSessionInfo = {
      pcUid: ack.pcUid,
      hostName: ack.hostName || 'PC FCSender'
    };
    this.saveSession(session);
    return session;
  }

  public subscribeLive(
    pcUid: string,
    onData: (live: CompanionLiveState | null) => void,
    onRevoked: () => void
  ): Unsubscribe {
    this.ensureInit();
    const db = this.db!;
    goOnline(db);
    return onValue(
      ref(db, `hosts/${pcUid}/live`),
      (snap) => {
        onData((snap.val() as CompanionLiveState | null) || null);
      },
      (err) => {
        if (String(err?.message || '').toLowerCase().includes('permission')) {
          this.clearSession();
          onRevoked();
        }
      }
    );
  }

  public async fetchDraftMeta(pcUid: string): Promise<CompanionDraftMeta | null> {
    await this.ensureSignedIn();
    const snap = await get(ref(this.db!, `hosts/${pcUid}/draftMeta`));
    return (snap.val() as CompanionDraftMeta | null) || null;
  }

  public async fetchDraftContacts(pcUid: string): Promise<ContactItem[]> {
    await this.ensureSignedIn();
    const snap = await get(ref(this.db!, `hosts/${pcUid}/draftContacts/items`));
    const val = snap.val();
    return Array.isArray(val) ? (val as ContactItem[]) : [];
  }

  public async uploadDirectImage(
    pcUid: string,
    file: { base64: string; mimeType: string; fileName: string }
  ): Promise<CompanionCommandAck> {
    await this.ensureSignedIn();
    const uploadId = `up_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
    await set(ref(this.db!, `hosts/${pcUid}/pendingMediaUpload`), {
      uploadId,
      fileName: file.fileName,
      mimeType: file.mimeType,
      base64: file.base64,
      createdAt: serverTimestamp()
    });
    return this.sendCommand(pcUid, 'attach-uploaded-media', { uploadId }, 20_000);
  }

  public async sendCommand(
    pcUid: string,
    type: CompanionCommandType,
    payload?: Record<string, unknown>,
    timeoutMs = 15_000
  ): Promise<CompanionCommandAck> {
    await this.ensureSignedIn();
    const db = this.db!;
    const commandId = `cmd_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
    const payloadJson = payload ? JSON.stringify(payload) : '';

    const ackPromise = new Promise<CompanionCommandAck>((resolve, reject) => {
      const ackRef = ref(db, `hosts/${pcUid}/acks/${commandId}`);
      let settled = false;
      const timer = setTimeout(() => {
        if (!settled) {
          settled = true;
          unsub();
          reject(new Error('Sin respuesta de la PC. Verifica que FCSender esté encendido y conectado.'));
        }
      }, timeoutMs);

      const unsub = onValue(
        ackRef,
        (snap) => {
          const val = snap.val() as CompanionCommandAck | null;
          if (val && val.commandId === commandId && !settled) {
            settled = true;
            clearTimeout(timer);
            unsub();
            resolve(val);
          }
        },
        (err) => {
          if (!settled) {
            settled = true;
            clearTimeout(timer);
            unsub();
            reject(err);
          }
        }
      );
    });

    await set(ref(db, `hosts/${pcUid}/commands/${commandId}`), {
      commandId,
      type,
      ...(payloadJson ? { payloadJson } : {}),
      createdAt: serverTimestamp(),
      ttlMs: COMMAND_TTL_MS
    });

    const ack = await ackPromise;
    if (ack.status === 'error' || ack.status === 'rejected') {
      throw new Error(ack.error || 'La PC rechazó el comando.');
    }
    return ack;
  }
}

export const companionFirebase = new CompanionFirebaseClient();
