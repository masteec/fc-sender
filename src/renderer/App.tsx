import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Sidebar } from './components/Sidebar';
import { TopBar } from './components/TopBar';
import { CampaignView } from './components/CampaignView';
import { LogsView } from './components/LogsView';
import { BlacklistView } from './components/BlacklistView';
import { ProtectionView } from './components/ProtectionView';
import { RemoteLinkView } from './components/RemoteLinkView';
import { UpdatesView } from './components/UpdatesView';
import { QrAuthModal } from './components/QrAuthModal';
import { LeadExtractorModal } from './components/LeadExtractorModal';
import { ConfirmDialog, ToastContainer } from './components/ToastContainer';
import {
  detectAndFormatPhone,
  formatRecipientLabel,
  getLooseTargetId,
  isLidRecipient,
  replacePhoneCountryCode
} from '../shared/phoneUtils';
import type {
  ActiveDelayState,
  AppSettingsData,
  BlacklistEntry,
  BulkFinishData,
  BulkUpdateData,
  CampaignDraftState,
  CompanionPairingState,
  ContactItem,
  ExtractedLead,
  LeadSyncStatus,
  LogEntry,
  NavTab,
  QueueSummary,
  SafetySettings,
  SendTask,
  SpintaxTag,
  ToastItem,
  UpdaterStatus,
  WhatsAppStatus
} from './types';

const DEFAULT_SPINTAX_TAGS: SpintaxTag[] = [
  { label: 'Saludo', value: '{Hola|Buen día|Qué tal|Saludos}' },
  { label: 'Presentación', value: '{Te escribimos de|Somos de|Nos comunicamos desde}' },
  { label: 'CTA', value: '{¡Escríbenos!|Contáctanos hoy|Más información aquí}' }
];

const DEFAULT_SETTINGS: AppSettingsData = {
  safety: {
    maxPerMinute: 3,
    batchSize: 25,
    restMinutes: 5,
    includeOptOutFooter: true,
    optOutFooterText: 'Para no recibir más avisos de este tipo, responde STOP o BAJA.',
    checkRegisteredBeforeSend: true,
    circuitBreakerThreshold: 5
  }
};

function loadInitialContacts(): ContactItem[] {
  try {
    const v3 = localStorage.getItem('ws_contacts_v3');
    if (v3) {
      const parsed = JSON.parse(v3) as unknown;
      if (Array.isArray(parsed)) {
        return parsed
          .filter((c): c is ContactItem => Boolean(c && typeof (c as ContactItem).phone === 'string' && (c as ContactItem).phone.trim().length > 0))
          .map((c) => ({
            ...c,
            validation: c.validation === 'checking' ? 'unknown' : c.validation
          }));
      }
    }
    const v2 = localStorage.getItem('ws_contacts_v2');
    if (v2) {
      const arr = JSON.parse(v2) as { phone: string }[];
      return arr
        .map((c) => {
          const det = detectAndFormatPhone(c.phone);
          return det
            ? {
                phone: det.phone,
                localNumber: det.localNumber,
                countryDial: det.countryDial,
                validation: 'unknown' as const
              }
            : null;
        })
        .filter((x): x is NonNullable<typeof x> => x !== null);
    }
  } catch {
    // ignore corrupt storage
  }
  return [];
}

type ConfirmActionState =
  | null
  | {
      type: 'clear-contacts' | 'clear-queue' | 'clear-logs' | 'logout-wa';
      title: string;
      description: string;
      confirmLabel: string;
    };

function App() {
  const [activeTab, setActiveTab] = useState<NavTab>('campaign');
  const [isDark, setIsDark] = useState<boolean>(() => localStorage.getItem('ws_theme') === 'dark');

  const [waStatus, setWaStatus] = useState<WhatsAppStatus>({
    status: 'CONNECTING',
    message: 'Iniciando motor Evolution...'
  });
  const [qrModalDismissed, setQrModalDismissed] = useState(false);
  const [qrModalManualOpen, setQrModalManualOpen] = useState(false);
  const [isResettingSession, setIsResettingSession] = useState(false);
  const [isLeadExtractorOpen, setIsLeadExtractorOpen] = useState(false);
  const [leadSyncStatus, setLeadSyncStatus] = useState<LeadSyncStatus>({
    phase: 'disconnected',
    percent: 0,
    chatsIndexed: 0,
    messagesIndexed: 0,
    message: 'WhatsApp desconectado'
  });

  const [settings, setSettings] = useState<AppSettingsData>(DEFAULT_SETTINGS);
  const [settingsRevision, setSettingsRevision] = useState(0);
  const [appVersion, setAppVersion] = useState('2.2.3');
  const [updaterStatus, setUpdaterStatus] = useState<UpdaterStatus>({ state: 'idle' });

  const [contacts, setContacts] = useState<ContactItem[]>(loadInitialContacts);
  const [highlightedDuplicates, setHighlightedDuplicates] = useState<string[]>([]);
  const [isVerifyingContacts, setIsVerifyingContacts] = useState(false);
  const [messageText, setMessageText] = useState(() => localStorage.getItem('ws_msg') || '');
  const [spintaxTags, setSpintaxTags] = useState<SpintaxTag[]>(() => {
    try {
      const saved = localStorage.getItem('ws_spintax_tags');
      return saved ? (JSON.parse(saved) as SpintaxTag[]) : DEFAULT_SPINTAX_TAGS;
    } catch {
      return DEFAULT_SPINTAX_TAGS;
    }
  });

  const [mediaPreview, setMediaPreview] = useState(() => localStorage.getItem('ws_imgPrev') || '');
  const [mediaPath, setMediaPath] = useState('');
  const [mediaType, setMediaType] = useState<'image' | 'video'>('image');
  const [mediaExt, setMediaExt] = useState('jpg');
  const [mediaName, setMediaName] = useState('');

  const [minDelay, setMinDelay] = useState<number>(() => Number(localStorage.getItem('ws_minD_v2')) || 30);
  const [maxDelay, setMaxDelay] = useState<number>(() => Number(localStorage.getItem('ws_maxD_v2')) || 120);

  const [bulkProgress, setBulkProgress] = useState<BulkUpdateData>({
    queued: 0,
    total: 0,
    processed: 0,
    successCount: 0,
    errorCount: 0,
    skippedCount: 0,
    isSending: false
  });
  const [activeDelay, setActiveDelay] = useState<ActiveDelayState | null>(null);
  const [etaAnchor, setEtaAnchor] = useState<{ seconds: number; updatedAtMs: number } | null>(null);
  const [lastFinishReport, setLastFinishReport] = useState<BulkFinishData | null>(null);
  const [logs, setLogs] = useState<LogEntry[]>([]);

  const [queueSummary, setQueueSummary] = useState<QueueSummary>({
    total: 0,
    pending: 0,
    sent: 0,
    failed: 0,
    skipped: 0,
    records: []
  });
  const [blacklistEntries, setBlacklistEntries] = useState<BlacklistEntry[]>([]);
  const [optOutKeywords, setOptOutKeywords] = useState<string[]>([]);
  const [liveSentKeys, setLiveSentKeys] = useState<string[]>([]);

  const sentPhonesSet = useMemo(() => {
    const set = new Set<string>();
    for (const raw of queueSummary.sentPhones || []) {
      const key = getLooseTargetId(raw);
      if (key) set.add(key);
    }
    for (const rec of queueSummary.records || []) {
      if (rec.status === 'sent') {
        const key = getLooseTargetId(rec.phone);
        if (key) set.add(key);
      }
    }
    for (const key of liveSentKeys) {
      if (key) set.add(key);
    }
    return set;
  }, [queueSummary.sentPhones, queueSummary.records, liveSentKeys]);

  const { alreadySentCount, pendingToSendCount } = useMemo(() => {
    let sentCount = 0;
    for (const c of contacts) {
      const key = getLooseTargetId(c.phone);
      if (key && sentPhonesSet.has(key)) sentCount++;
    }
    return {
      alreadySentCount: sentCount,
      pendingToSendCount: Math.max(0, contacts.length - sentCount)
    };
  }, [contacts, sentPhonesSet]);

  const [toasts, setToasts] = useState<ToastItem[]>([]);
  const [confirmState, setConfirmState] = useState<ConfirmActionState>(null);
  const [companionStatus, setCompanionStatus] = useState<CompanionPairingState>({
    configured: false,
    paired: false,
    pwaUrl: '',
    bridgeConnected: false
  });
  const [isGeneratingCode, setIsGeneratingCode] = useState(false);
  const [isRevokingPhone, setIsRevokingPhone] = useState(false);
  const draftHydratedRef = useRef(false);
  const lastDraftRevRef = useRef(-1);
  const lastSyncedSnapshotRef = useRef('');
  const draftPushTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const localVideoBlobRef = useRef<{ localPath: string; blobUrl: string } | null>(null);
  const mediaSyncSeqRef = useRef(0);

  const notify = useCallback(
    (title: string, message?: string, type: ToastItem['type'] = 'info') => {
      const id = `${Date.now()}_${Math.random().toString(36).slice(2, 7)}`;
      setToasts((prev) => [...prev.slice(-3), { id, title, message, type }]);
      setTimeout(() => {
        setToasts((prev) => prev.filter((t) => t.id !== id));
      }, 4500);
    },
    []
  );

  const appendLog = useCallback((msg: string, type: LogEntry['type']) => {
    const id = `${Date.now()}_${Math.random().toString(36).slice(2, 6)}`;
    const time = new Date().toLocaleTimeString();
    setLogs((prev) => [{ id, time, msg, type }, ...prev.slice(0, 199)]);
  }, []);

  const refreshQueueAndBlacklist = useCallback(async () => {
    if (!window.electronAPI) return;
    try {
      const [q, bl] = await Promise.all([
        window.electronAPI.getQueueSummary(),
        window.electronAPI.getBlacklist()
      ]);
      setQueueSummary(q);
      setBlacklistEntries(bl.entries);
      setOptOutKeywords(bl.keywords);
    } catch {
      // ignore initial IPC race
    }
  }, []);

  const verifyPhonesAgainstWhatsApp = useCallback(
    async (phones: string[], showSummaryToast = false) => {
      if (!window.electronAPI || phones.length === 0) return;
      setIsVerifyingContacts(true);
      setContacts((prev) =>
        prev.map((c) => (phones.includes(c.phone) ? { ...c, validation: 'checking' } : c))
      );
      try {
        const results = await window.electronAPI.checkWhatsAppBatch(phones);
        const uniquePhones = Array.from(new Set(phones));
        let validCount = 0;
        let invalidCount = 0;
        let blacklistedCount = 0;

        for (const p of uniquePhones) {
          const check = results[p];
          if (!check) continue;
          if (check.blacklisted) {
            blacklistedCount++;
          } else if (check.verified) {
            if (check.valid) validCount++;
            else invalidCount++;
          }
        }

        setContacts((prev) =>
          prev.map((c) => {
            const check = results[c.phone];
            if (!check) return c;
            if (check.blacklisted) return { ...c, validation: 'blacklisted' };
            if (!check.verified) return { ...c, validation: 'unknown' };
            return { ...c, validation: check.valid ? 'valid' : 'invalid' };
          })
        );

        if (showSummaryToast) {
          notify(
            'Verificación completada',
            `Activos: ${validCount} · Sin WhatsApp: ${invalidCount}${blacklistedCount > 0 ? ` · Excluidos: ${blacklistedCount}` : ''}`,
            invalidCount > 0 ? 'warn' : 'success'
          );
        }
      } catch {
        setContacts((prev) =>
          prev.map((c) => (phones.includes(c.phone) && c.validation === 'checking' ? { ...c, validation: 'unknown' } : c))
        );
        if (showSummaryToast) {
          notify('Error de verificación', 'No se pudo completar la consulta en WhatsApp.', 'error');
        }
      } finally {
        setIsVerifyingContacts(false);
      }
    },
    [notify]
  );

  const applyIncomingDraft = useCallback((draft: CampaignDraftState, force = false) => {
    if (!force && draft.rev <= lastDraftRevRef.current) return;
    lastDraftRevRef.current = Math.max(lastDraftRevRef.current, draft.rev);
    if (draftPushTimerRef.current) {
      clearTimeout(draftPushTimerRef.current);
      draftPushTimerRef.current = null;
    }
    const nextMessage = draft.messageText || '';
    const nextContacts = Array.isArray(draft.contacts) ? draft.contacts : [];
    const nextMinDelay = draft.minDelay || 30;
    const nextMaxDelay = draft.maxDelay || 120;
    const nextSpintax =
      Array.isArray(draft.spintaxTags) && draft.spintaxTags.length > 0 ? draft.spintaxTags : DEFAULT_SPINTAX_TAGS;

    lastSyncedSnapshotRef.current = JSON.stringify({
      messageText: nextMessage,
      contacts: nextContacts,
      minDelay: nextMinDelay,
      maxDelay: nextMaxDelay,
      spintaxTags: nextSpintax
    });

    setMessageText(nextMessage);
    setContacts(nextContacts);
    setMinDelay(nextMinDelay);
    setMaxDelay(nextMaxDelay);
    if (Array.isArray(draft.spintaxTags) && draft.spintaxTags.length > 0) {
      setSpintaxTags(draft.spintaxTags);
    }
    if (draft.media?.hasMedia) {
      const preservedBlob =
        localVideoBlobRef.current &&
        draft.media.localPath &&
        localVideoBlobRef.current.localPath === draft.media.localPath
          ? localVideoBlobRef.current.blobUrl
          : '';
      if (!preservedBlob && localVideoBlobRef.current) {
        URL.revokeObjectURL(localVideoBlobRef.current.blobUrl);
        localVideoBlobRef.current = null;
      }
      const resolvedPreview = preservedBlob || draft.media.thumbnailDataUrl || '';
      setMediaPreview(resolvedPreview);
      setMediaPath(draft.media.localPath || '');
      setMediaType(draft.media.mediaType === 'video' ? 'video' : 'image');
      setMediaExt(draft.media.ext || (draft.media.mediaType === 'video' ? 'mp4' : 'jpg'));
      setMediaName(draft.media.filename || '');
    } else {
      if (localVideoBlobRef.current) {
        URL.revokeObjectURL(localVideoBlobRef.current.blobUrl);
        localVideoBlobRef.current = null;
      }
      setMediaPreview('');
      setMediaPath('');
      setMediaType('image');
      setMediaExt('jpg');
      setMediaName('');
    }
  }, []);

  useEffect(() => {
    return () => {
      if (localVideoBlobRef.current) {
        URL.revokeObjectURL(localVideoBlobRef.current.blobUrl);
        localVideoBlobRef.current = null;
      }
    };
  }, []);

  useEffect(() => {
    localStorage.setItem('ws_theme', isDark ? 'dark' : 'light');
    document.documentElement.classList.toggle('dark', isDark);
  }, [isDark]);

  useEffect(() => {
    try {
      localStorage.setItem('ws_msg', messageText);
      localStorage.setItem('ws_contacts_v3', JSON.stringify(contacts));
      localStorage.setItem('ws_minD_v2', minDelay.toString());
      localStorage.setItem('ws_maxD_v2', maxDelay.toString());
      localStorage.setItem('ws_spintax_tags', JSON.stringify(spintaxTags));
      if (mediaPreview && mediaType === 'image' && mediaPreview.startsWith('data:')) {
        localStorage.setItem('ws_imgPrev', mediaPreview);
      } else {
        localStorage.removeItem('ws_imgPrev');
      }
    } catch {
      // ignore quota exceeded for large contact lists or preview images
    }
  }, [messageText, contacts, minDelay, maxDelay, mediaPreview, mediaType, spintaxTags]);

  useEffect(() => {
    const api = window.electronAPI;
    if (!api || !draftHydratedRef.current || bulkProgress.isSending) return;
    const snapshot = JSON.stringify({
      messageText,
      contacts,
      minDelay,
      maxDelay,
      spintaxTags
    });
    if (snapshot === lastSyncedSnapshotRef.current) return;

    if (draftPushTimerRef.current) {
      clearTimeout(draftPushTimerRef.current);
    }
    draftPushTimerRef.current = setTimeout(() => {
      draftPushTimerRef.current = null;
      if (snapshot === lastSyncedSnapshotRef.current) return;
      lastSyncedSnapshotRef.current = snapshot;
      void api
        .patchCampaignDraft({
          messageText,
          contacts,
          minDelay,
          maxDelay,
          spintaxTags
        })
        .then((res) => {
          if (res.ok && res.draft) {
            lastDraftRevRef.current = Math.max(lastDraftRevRef.current, res.draft.rev);
          }
        })
        .catch(() => {});
    }, 300);
    return () => {
      if (draftPushTimerRef.current) {
        clearTimeout(draftPushTimerRef.current);
        draftPushTimerRef.current = null;
      }
    };
  }, [messageText, contacts, minDelay, maxDelay, spintaxTags, bulkProgress.isSending]);

  useEffect(() => {
    const api = window.electronAPI;
    if (!api) return;

    api.getWhatsAppStatus();
    api.getSettings();
    api.getAppVersion().then(setAppVersion).catch(() => {});
    api.getUpdaterStatus().then(setUpdaterStatus).catch(() => {});
    api.getLeadSyncStatus().then(setLeadSyncStatus).catch(() => {});
    api.getCompanionStatus().then(setCompanionStatus).catch(() => {});

    void api
      .migrateCampaignDraft({
        messageText: localStorage.getItem('ws_msg') || '',
        contacts: loadInitialContacts(),
        minDelay: Number(localStorage.getItem('ws_minD_v2')) || 30,
        maxDelay: Number(localStorage.getItem('ws_maxD_v2')) || 120,
        spintaxTags: (() => {
          try {
            const saved = localStorage.getItem('ws_spintax_tags');
            return saved ? (JSON.parse(saved) as SpintaxTag[]) : DEFAULT_SPINTAX_TAGS;
          } catch {
            return DEFAULT_SPINTAX_TAGS;
          }
        })()
      })
      .then((draft) => {
        draftHydratedRef.current = true;
        applyIncomingDraft(draft);
      })
      .catch(() => {
        draftHydratedRef.current = true;
      });

    const unsubDraft = api.onDraftUpdated((draft) => {
      if (draft.updatedBy === 'mobile') {
        applyIncomingDraft(draft);
      }
    });

    const unsubCompanion = api.onCompanionStatusUpdated((status) => {
      setCompanionStatus(status);
    });
    Promise.all([api.getQueueSummary(), api.getBlacklist()])
      .then(([q, bl]) => {
        setQueueSummary(q);
        setBlacklistEntries(bl.entries);
        setOptOutKeywords(bl.keywords);
      })
      .catch(() => {});

    const unsubStatus = api.onWhatsAppStatus((data) => {
      setWaStatus(data);
      if (data.status === 'READY') {
        setQrModalDismissed(false);
        setQrModalManualOpen(false);
      } else {
        setIsLeadExtractorOpen(false);
      }
    });

    const unsubSettings = api.onAppSettingsData((data) => {
      setSettings(data);
      setSettingsRevision((r) => r + 1);
    });

    const unsubUpdater = api.onUpdaterStatus((data) => setUpdaterStatus(data));
    const unsubLeadSync = api.onLeadSyncStatus((data) => setLeadSyncStatus(data));

    const unsubBlacklist = api.onBlacklistUpdated(() => {
      void refreshQueueAndBlacklist();
    });

    const unsubUpdate = api.onBulkSenderUpdate((data) => {
      setBulkProgress(data);
      if (typeof data.etaSeconds === 'number') {
        setEtaAnchor({ seconds: data.etaSeconds, updatedAtMs: Date.now() });
      }
      if (!data.isSending) {
        setEtaAnchor(null);
      }
    });

    const unsubProgress = api.onBulkSenderProgress((data) => {
      setActiveDelay(null);
      const targetKey = getLooseTargetId(data.number);
      if (data.status === 'success') {
        if (targetKey) {
          setLiveSentKeys((prev) => (prev.includes(targetKey) ? prev : [...prev, targetKey]));
        }
        appendLog(`✓ Entregado a ${formatRecipientLabel(data.number)}${data.latencyMs ? ` · ${data.latencyMs}ms` : ''}`, 'success');
      } else if (data.status === 'skipped') {
        appendLog(`↷ Omitido ${formatRecipientLabel(data.number)}: ${data.error || 'Excluido'}`, 'warn');
        if (targetKey) {
          setContacts((prev) =>
            prev.map((c) =>
              getLooseTargetId(c.phone) === targetKey
                ? { ...c, validation: 'invalid' }
                : c
            )
          );
        }
      } else {
        appendLog(`✗ Error en ${formatRecipientLabel(data.number)}: ${data.error || 'Fallo de entrega'}`, 'error');
        if (targetKey) {
          setContacts((prev) =>
            prev.map((c) =>
              getLooseTargetId(c.phone) === targetKey
                ? { ...c, validation: 'invalid' }
                : c
            )
          );
        }
      }
    });

    const unsubDelay = api.onBulkSenderDelay((data) => {
      const now = Date.now();
      setActiveDelay({ ...data, startedAtMs: now });
      if (typeof data.etaSeconds === 'number') {
        setEtaAnchor({ seconds: data.etaSeconds, updatedAtMs: now });
      }
    });

    const unsubLog = api.onBulkSenderLog((data) => {
      appendLog(data.msg, data.type);
    });

    const unsubFinish = api.onBulkSenderFinish((data) => {
      setActiveDelay(null);
      setEtaAnchor(null);
      setLastFinishReport(data);
      void refreshQueueAndBlacklist();
      notify(
        data.circuitBreakerTripped
          ? 'Campaña pausada por protección'
          : data.stoppedByUser
          ? 'Campaña detenida'
          : 'Campaña finalizada',
        `Exitosos: ${data.successCount} · Fallidos: ${data.errorCount} · Omitidos: ${data.skippedCount}`,
        data.circuitBreakerTripped
          ? 'error'
          : data.stoppedByUser && data.successCount === 0 && data.errorCount === 0
          ? 'info'
          : data.errorCount > 0
          ? 'warn'
          : 'success'
      );
    });

    return () => {
      unsubStatus();
      unsubSettings();
      unsubUpdater();
      unsubLeadSync();
      unsubBlacklist();
      unsubUpdate();
      unsubProgress();
      unsubDelay();
      unsubLog();
      unsubFinish();
      unsubDraft();
      unsubCompanion();
    };
  }, [appendLog, applyIncomingDraft, notify, refreshQueueAndBlacklist]);

  const handleAddContacts = useCallback(
    (incoming: ContactItem[], options?: { skipVerification?: boolean; silentDuplicateToast?: boolean }) => {
      const addedPhones: string[] = [];
      const dupPhones: string[] = [];

      const existingKeyToPhone = new Map<string, string>();
      for (const c of contacts) {
        const key = getLooseTargetId(c.phone);
        if (key) existingKeyToPhone.set(key, c.phone);
        if (c.lidJid) existingKeyToPhone.set(getLooseTargetId(c.lidJid), c.phone);
      }

      const toAppend: ContactItem[] = [];
      for (const item of incoming) {
        const primaryKey = getLooseTargetId(item.phone);
        const altLidKey = item.lidJid ? getLooseTargetId(item.lidJid) : '';
        const existingMatch =
          (primaryKey ? existingKeyToPhone.get(primaryKey) : undefined) ||
          (altLidKey ? existingKeyToPhone.get(altLidKey) : undefined);

        if (!primaryKey || existingMatch) {
          if (existingMatch) dupPhones.push(existingMatch);
          continue;
        }
        existingKeyToPhone.set(primaryKey, item.phone);
        if (altLidKey) existingKeyToPhone.set(altLidKey, item.phone);
        toAppend.push(item);
        addedPhones.push(item.phone);
      }

      if (toAppend.length > 0) {
        setContacts((prev) => {
          const seen = new Set<string>();
          for (const c of prev) {
            const key = getLooseTargetId(c.phone);
            if (key) seen.add(key);
            if (c.lidJid) seen.add(getLooseTargetId(c.lidJid));
          }
          const next = [...prev];
          for (const item of toAppend) {
            const pk = getLooseTargetId(item.phone);
            const ak = item.lidJid ? getLooseTargetId(item.lidJid) : '';
            if (!pk || seen.has(pk) || (ak && seen.has(ak))) continue;
            seen.add(pk);
            if (ak) seen.add(ak);
            next.push(item);
          }
          return next;
        });
      }

      if (dupPhones.length > 0) {
        setHighlightedDuplicates(dupPhones);
        setTimeout(() => setHighlightedDuplicates([]), 1500);
        if (!options?.silentDuplicateToast) {
          notify('Números duplicados omitidos', `${dupPhones.length} contacto(s) ya estaban en la lista.`, 'info');
        }
      }

      if (addedPhones.length > 0 && !options?.skipVerification) {
        const verifiable = addedPhones.filter((p) => !isLidRecipient(p));
        if (verifiable.length > 0) {
          void verifyPhonesAgainstWhatsApp(verifiable);
        }
      }

      return { addedCount: addedPhones.length, duplicateCount: dupPhones.length };
    },
    [contacts, notify, verifyPhonesAgainstWhatsApp]
  );

  const handleAddExtractedLeads = useCallback(
    (leads: ExtractedLead[]) => {
      const items: ContactItem[] = [];
      for (const lead of leads) {
        const treatAsLid = lead.isLid || isLidRecipient(lead.targetId);
        if (!treatAsLid) {
          const rawPhone = lead.phone || `+${lead.targetId.replace(/\D/g, '')}`;
          const detected = detectAndFormatPhone(rawPhone);
          if (!detected) continue;
          items.push({
            phone: detected.phone,
            localNumber: detected.localNumber,
            countryDial: detected.countryDial,
            name: lead.name || undefined,
            lidJid: lead.lidJid,
            validation: 'valid'
          });
        } else {
          items.push({
            phone: lead.targetId,
            name: lead.name || undefined,
            lidJid: lead.lidJid || lead.targetId,
            validation: 'valid'
          });
        }
      }
      const stats = handleAddContacts(items, { skipVerification: true, silentDuplicateToast: true });
      if (stats.addedCount > 0) {
        notify(
          'Leads agregados a FCSender',
          `${stats.addedCount} lead(s) cargados en la audiencia.${
            stats.duplicateCount > 0 ? ` ${stats.duplicateCount} duplicado(s) omitidos.` : ''
          }`,
          'success'
        );
      } else if (stats.duplicateCount > 0) {
        notify('Sin nuevos leads', `Todos los ${stats.duplicateCount} lead(s) ya estaban en la lista.`, 'info');
      }
      return stats;
    },
    [handleAddContacts, notify]
  );

  const handleRelinkForHistory = useCallback(async () => {
    if (!window.electronAPI) return;
    const res = await window.electronAPI.logoutWhatsApp();
    if (!res.ok && res.message) {
      notify('No disponible', res.message, 'warn');
      return;
    }
    setIsLeadExtractorOpen(false);
    setQrModalDismissed(false);
    notify('Revinculación iniciada', 'Escanea el nuevo código QR para sincronizar tu historial.', 'info');
  }, [notify]);

  const handleForceResetSession = useCallback(async () => {
    if (!window.electronAPI || isResettingSession) return;
    setIsResettingSession(true);
    try {
      const res = await window.electronAPI.logoutWhatsApp();
      if (!res.ok && res.message) {
        notify('No disponible', res.message, 'warn');
      } else {
        setQrModalDismissed(false);
        notify('Sesión reiniciada', 'Generando un nuevo código QR...', 'info');
      }
    } catch (err: unknown) {
      notify('Error al reiniciar', err instanceof Error ? err.message : 'No se pudo reiniciar la sesión.', 'error');
    } finally {
      setIsResettingSession(false);
    }
  }, [isResettingSession, notify]);

  const handleChangeContactCountry = useCallback(
    async (oldPhone: string, newDial: string) => {
      const target = contacts.find((c) => c.phone === oldPhone);
      if (!target) return;

      const updated = replacePhoneCountryCode(
        target.phone,
        target.countryDial || '',
        newDial,
        target.localNumber
      );

      if (contacts.some((c) => c.phone === updated.phone && c.phone !== oldPhone)) {
        setHighlightedDuplicates([updated.phone]);
        setTimeout(() => setHighlightedDuplicates([]), 1500);
        notify('Número duplicado', `${updated.phone} ya existe en la audiencia.`, 'warn');
        return;
      }

      setContacts((prev) =>
        prev.map((c) =>
          c.phone === oldPhone
            ? {
                ...c,
                phone: updated.phone,
                countryDial: updated.countryDial,
                localNumber: updated.localNumber,
                validation: 'checking'
              }
            : c
        )
      );

      if (!window.electronAPI) return;
      const check = await window.electronAPI.checkWhatsAppNumber(updated.phone);
      const nextStatus = check.blacklisted
        ? ('blacklisted' as const)
        : !check.verified
        ? ('unknown' as const)
        : check.valid
        ? ('valid' as const)
        : ('invalid' as const);

      setContacts((prev) =>
        prev.map((c) => (c.phone === updated.phone ? { ...c, validation: nextStatus } : c))
      );

      if (nextStatus === 'valid') {
        notify('Número verificado en WhatsApp', `${updated.phone} es un destinatario válido.`, 'success');
      } else if (nextStatus === 'invalid') {
        notify('Sin cuenta WhatsApp', `${updated.phone} no figura registrado en WhatsApp.`, 'error');
      } else if (nextStatus === 'blacklisted') {
        notify('Número en exclusión', `${updated.phone} está en la lista Opt-Out.`, 'warn');
      }
    },
    [contacts, notify]
  );

  const handleVerifyAllContacts = useCallback(() => {
    if (contacts.length === 0) return;
    if (waStatus.status !== 'READY') {
      setQrModalDismissed(false);
      notify('Vincula tu WhatsApp', 'Escanea el código QR para verificar los números.', 'warn');
      return;
    }
    const verifiable = contacts.filter((c) => !isLidRecipient(c.phone)).map((c) => c.phone);
    if (verifiable.length === 0) {
      notify('Sin números por verificar', 'Los IDs privados de WhatsApp (@lid) ya provienen de chats activos.', 'info');
      return;
    }
    void verifyPhonesAgainstWhatsApp(verifiable, true);
  }, [contacts, waStatus.status, notify, verifyPhonesAgainstWhatsApp]);

  const handleSaveSafety = async (safety: SafetySettings) => {
    if (!window.electronAPI) return;
    const res = await window.electronAPI.saveSettings({ safety });
    setSettings(res.settings);
    setSettingsRevision((r) => r + 1);
    notify('Política de protección actualizada', 'Los nuevos límites se aplicarán en el próximo envío.', 'success');
  };

  const handleStartSend = () => {
    if (contacts.length === 0) {
      notify('Audiencia vacía', 'Carga o ingresa al menos un contacto antes de iniciar.', 'warn');
      return;
    }
    if (!messageText.trim() && !mediaPath && !mediaPreview) {
      notify('Mensaje vacío', 'Redacta el contenido del mensaje o adjunta multimedia antes de iniciar.', 'warn');
      return;
    }
    if (pendingToSendCount === 0) {
      notify(
        'Campaña ya completada',
        'Todos los contactos de esta lista ya fueron enviados. Usa "Reiniciar progreso" si deseas volver a enviarles.',
        'info'
      );
      return;
    }
    if (waStatus.status !== 'READY') {
      setQrModalDismissed(false);
      setQrModalManualOpen(true);
      notify('Vincula tu WhatsApp', 'Escanea el código QR o reintenta la conexión antes de comenzar el envío.', 'warn');
      return;
    }

    setLastFinishReport(null);
    const tasks: SendTask[] = contacts.map((c) => ({
      number: isLidRecipient(c.phone) ? c.phone : c.phone.replace(/\D/g, ''),
      text: messageText
    }));

    window.electronAPI.startBulkSend(tasks, {
      batchSize: settings.safety.batchSize,
      restMinutes: settings.safety.restMinutes,
      minDelay,
      maxDelay,
      sharedImageDataUrl:
        !mediaPath && mediaType === 'image' && mediaPreview.startsWith('data:') ? mediaPreview : undefined,
      sharedMediaPath: mediaPath || undefined,
      sharedMediaType: mediaPath || mediaPreview ? mediaType : undefined,
      sharedMediaExt: mediaPath || mediaPreview ? mediaExt : undefined
    });
  };

  const handlePauseSend = () => {
    window.electronAPI.pauseBulkSend();
  };

  const handleResumePausedSend = () => {
    window.electronAPI.resumePausedSend();
  };

  const handleStopSend = () => {
    window.electronAPI.stopBulkSend();
    notify('Deteniendo campaña...', 'Cancelando esperas y solicitudes activas de forma segura.', 'info');
  };

  const handleResetSentProgress = useCallback(async () => {
    if (!window.electronAPI) return;
    const summary = await window.electronAPI.clearQueue();
    setQueueSummary(summary);
    setLiveSentKeys([]);
    notify('Progreso reiniciado', 'Se habilitó toda la lista de contactos para un nuevo envío.', 'info');
  }, [notify]);

  const handleReconnectWhatsApp = useCallback(async () => {
    if (!window.electronAPI) return;
    await window.electronAPI.reconnectWhatsApp();
    notify('Reconectando WhatsApp', 'Intentando restaurar la sesión actual...', 'info');
  }, [notify]);

  const handleGenerateCompanionCode = async () => {
    if (!window.electronAPI) return;
    setIsGeneratingCode(true);
    try {
      const res = await window.electronAPI.generateCompanionCode();
      setCompanionStatus(res.status);
      if (!res.ok) {
        notify('Vinculación remota', res.error || 'No se pudo generar el código.', 'error');
      } else {
        notify('Código generado', 'Ingresa el código o escanea el QR desde tu celular (válido 3 min).', 'success');
      }
    } finally {
      setIsGeneratingCode(false);
    }
  };

  const handleRevokeCompanionPhone = async () => {
    if (!window.electronAPI) return;
    setIsRevokingPhone(true);
    try {
      const res = await window.electronAPI.revokeCompanionPhone();
      setCompanionStatus(res.status);
      notify('Celular desvinculado', 'El acceso remoto fue revocado inmediatamente.', 'info');
    } finally {
      setIsRevokingPhone(false);
    }
  };

  const ensureConnectedForQueueAction = (): boolean => {
    if (waStatus.status !== 'READY') {
      setQrModalDismissed(false);
      notify('Vincula tu WhatsApp', 'Escanea el código QR antes de reanudar envíos reales.', 'warn');
      return false;
    }
    return true;
  };

  const handleResumeQueue = () => {
    if (!ensureConnectedForQueueAction()) return;
    setLastFinishReport(null);
    window.electronAPI.resumeBulkSend({
      batchSize: settings.safety.batchSize,
      restMinutes: settings.safety.restMinutes,
      minDelay,
      maxDelay
    });
    setActiveTab('campaign');
  };

  const handleRetryFailed = () => {
    if (!ensureConnectedForQueueAction()) return;
    setLastFinishReport(null);
    window.electronAPI.retryFailedSend({
      batchSize: settings.safety.batchSize,
      restMinutes: settings.safety.restMinutes,
      minDelay,
      maxDelay
    });
    setActiveTab('campaign');
  };

  const handleConfirmAction = async () => {
    if (!confirmState) return;
    const actionType = confirmState.type;
    setConfirmState(null);

    if (actionType === 'clear-contacts') {
      setContacts([]);
      localStorage.removeItem('ws_fileName');
      notify('Lista limpiada', 'Se ha vaciado la audiencia actual.', 'info');
    } else if (actionType === 'clear-queue') {
      if (window.electronAPI) {
        const summary = await window.electronAPI.clearQueue();
        setQueueSummary(summary);
        setLiveSentKeys([]);
      }
      notify('Cola vaciada', 'Se eliminó la cola persistente y su caché multimedia.', 'info');
    } else if (actionType === 'clear-logs') {
      setLogs([]);
      notify('Consola limpia', 'Se limpiaron los mensajes en pantalla.', 'info');
    } else if (actionType === 'logout-wa') {
      if (window.electronAPI) {
        const res = await window.electronAPI.logoutWhatsApp();
        if (!res.ok && res.message) {
          notify('No disponible', res.message, 'warn');
        } else {
          setQrModalDismissed(false);
          notify('Sesión cerrada', 'Escanea un nuevo código QR para vincular otra cuenta.', 'info');
        }
      }
    }
  };

  const handleAddBlacklist = async (phone: string, reason: string) => {
    if (!window.electronAPI) return;
    const added = await window.electronAPI.addToBlacklist(phone, reason);
    if (added) {
      await refreshQueueAndBlacklist();
      notify('Contacto excluido', `${formatRecipientLabel(added.phone)} no recibirá futuras campañas.`, 'success');
    } else {
      notify('Número inválido', 'Ingresa al menos 7 dígitos válidos para excluir.', 'warn');
    }
  };

  const handleRemoveBlacklist = async (phone: string) => {
    if (!window.electronAPI) return;
    await window.electronAPI.removeFromBlacklist(phone);
    await refreshQueueAndBlacklist();
    notify('Exclusión eliminada', `${formatRecipientLabel(phone)} fue removido de la lista.`, 'info');
  };

  const handleCheckUpdates = async () => {
    if (!window.electronAPI) return;
    const res = await window.electronAPI.checkForUpdates();
    if ('message' in res && res.message) {
      notify('Actualizaciones', res.message, res.state === 'error' ? 'error' : 'info');
    }
  };

  const handleInstallUpdate = async () => {
    if (!window.electronAPI) return;
    const res = await window.electronAPI.installUpdate();
    if (res.blocked && res.message) {
      notify('Actualización pospuesta', res.message, 'warn');
    }
  };

  return (
    <div
      className={`h-screen w-screen overflow-hidden flex transition-colors ${
        isDark ? 'bg-[#0D1117] text-slate-100' : 'bg-[#F4F6F8] text-slate-900'
      }`}
    >
      <Sidebar
        activeTab={activeTab}
        onSelectTab={setActiveTab}
        waStatus={waStatus}
        appVersion={appVersion}
        blacklistCount={blacklistEntries.length}
        queuedPendingCount={queueSummary.pending}
        isSending={bulkProgress.isSending}
        isRemotePaired={Boolean(companionStatus.pairedPhoneUid)}
        onOpenQrModal={() => {
          setQrModalDismissed(false);
          setQrModalManualOpen(true);
        }}
        onLogoutWhatsApp={() =>
          setConfirmState({
            type: 'logout-wa',
            title: 'Cerrar sesión de WhatsApp',
            description: 'Se desvinculará el teléfono actual y se generará un nuevo código QR para escanear.',
            confirmLabel: 'Cerrar sesión'
          })
        }
        isDark={isDark}
      />

      <div className="flex-1 flex flex-col min-w-0 overflow-hidden">
        <TopBar
          activeTab={activeTab}
          updaterStatus={updaterStatus}
          isDark={isDark}
          isSending={bulkProgress.isSending}
          isPaused={bulkProgress.isPaused}
          contactsCount={contacts.length}
          pendingCount={pendingToSendCount}
          alreadySentCount={alreadySentCount}
          queuedCount={bulkProgress.queued}
          canStartCampaign={
            pendingToSendCount > 0 && (messageText.trim().length > 0 || Boolean(mediaPath || mediaPreview))
          }
          onToggleTheme={() => setIsDark((d) => !d)}
          onStartSend={handleStartSend}
          onPauseSend={handlePauseSend}
          onResumePausedSend={handleResumePausedSend}
          onStopSend={handleStopSend}
          onInstallUpdate={handleInstallUpdate}
        />

        <main className="flex-1 overflow-y-auto p-6">
          <div className="max-w-7xl mx-auto">
            {activeTab === 'campaign' && (
              <CampaignView
                contacts={contacts}
                onSetContacts={setContacts}
                onAddContacts={handleAddContacts}
                onChangeContactCountry={handleChangeContactCountry}
                onVerifyAllContacts={handleVerifyAllContacts}
                isVerifyingContacts={isVerifyingContacts}
                highlightedDuplicates={highlightedDuplicates}
                messageText={messageText}
                onChangeMessageText={setMessageText}
                spintaxTags={spintaxTags}
                onAddSpintaxTag={(tag) => setSpintaxTags((prev) => [...prev, tag])}
                onDeleteSpintaxTag={(idx) =>
                  setSpintaxTags((prev) => prev.filter((_, i) => i !== idx))
                }
                mediaPreview={mediaPreview}
                mediaType={mediaType}
                mediaName={mediaName}
                hasMedia={Boolean(mediaPath || mediaPreview)}
                onSetMedia={({ preview, path, type, ext, name, thumbnailDataUrl }) => {
                  const seq = ++mediaSyncSeqRef.current;
                  const prevBlob = localVideoBlobRef.current;
                  if (type === 'video' && preview.startsWith('blob:') && path) {
                    localVideoBlobRef.current = { localPath: path, blobUrl: preview };
                  } else {
                    localVideoBlobRef.current = null;
                  }
                  setMediaPreview(preview);
                  setMediaPath(path);
                  setMediaType(type);
                  setMediaExt(ext);
                  setMediaName(name);
                  if (path && window.electronAPI) {
                    const api = window.electronAPI;
                    void api
                      .setDraftMediaFromFile({
                        localPath: path,
                        fileName: name,
                        mediaType: type,
                        mimeType:
                          type === 'video'
                            ? ext === 'mov'
                              ? 'video/quicktime'
                              : `video/${ext || 'mp4'}`
                            : `image/${ext === 'jpg' ? 'jpeg' : ext || 'jpeg'}`,
                        ext: ext || (type === 'video' ? 'mp4' : 'jpg'),
                        ...(thumbnailDataUrl ? { thumbnailDataUrl } : {})
                      })
                      .then((res) => {
                        if (seq !== mediaSyncSeqRef.current) {
                          if (res.ok && res.draft && prevBlob && prevBlob.blobUrl !== localVideoBlobRef.current?.blobUrl) {
                            URL.revokeObjectURL(prevBlob.blobUrl);
                          }
                          if (preview.startsWith('blob:') && preview !== localVideoBlobRef.current?.blobUrl) {
                            URL.revokeObjectURL(preview);
                          }
                          if (res.ok && res.draft) {
                            lastDraftRevRef.current = Math.max(lastDraftRevRef.current, res.draft.rev);
                          }
                          return;
                        }
                        if (res.ok && res.draft) {
                          if (prevBlob && prevBlob.blobUrl !== preview) {
                            URL.revokeObjectURL(prevBlob.blobUrl);
                          }
                          lastDraftRevRef.current = Math.max(lastDraftRevRef.current, res.draft.rev);
                        } else {
                          if (preview.startsWith('blob:') && preview !== prevBlob?.blobUrl) {
                            URL.revokeObjectURL(preview);
                          }
                          localVideoBlobRef.current = prevBlob;
                          notify('No se pudo adjuntar el archivo', res.reason || 'Error leyendo el archivo.', 'warn');
                          if (res.draft) {
                            applyIncomingDraft(res.draft, true);
                          }
                        }
                      })
                      .catch(async () => {
                        if (seq !== mediaSyncSeqRef.current) {
                          if (preview.startsWith('blob:') && preview !== localVideoBlobRef.current?.blobUrl) {
                            URL.revokeObjectURL(preview);
                          }
                          return;
                        }
                        if (preview.startsWith('blob:') && preview !== prevBlob?.blobUrl) {
                          URL.revokeObjectURL(preview);
                        }
                        localVideoBlobRef.current = prevBlob;
                        notify('No se pudo guardar el adjunto', 'Intenta seleccionar el archivo nuevamente.', 'error');
                        const current = await api.getCampaignDraft().catch(() => null);
                        if (seq === mediaSyncSeqRef.current && current) {
                          applyIncomingDraft(current, true);
                        }
                      });
                  } else if (prevBlob && prevBlob.blobUrl !== preview) {
                    URL.revokeObjectURL(prevBlob.blobUrl);
                  }
                }}
                onClearMedia={() => {
                  const seq = ++mediaSyncSeqRef.current;
                  const prevBlob = localVideoBlobRef.current;
                  setMediaPreview('');
                  setMediaPath('');
                  setMediaType('image');
                  setMediaExt('jpg');
                  setMediaName('');
                  if (window.electronAPI) {
                    const api = window.electronAPI;
                    void api
                      .setDraftMediaFromFile(null)
                      .then((res) => {
                        if (seq !== mediaSyncSeqRef.current) {
                          if (prevBlob && prevBlob.blobUrl !== localVideoBlobRef.current?.blobUrl) {
                            URL.revokeObjectURL(prevBlob.blobUrl);
                          }
                          if (res.ok && res.draft) {
                            lastDraftRevRef.current = Math.max(lastDraftRevRef.current, res.draft.rev);
                          }
                          return;
                        }
                        if (res.ok && res.draft) {
                          if (prevBlob) {
                            URL.revokeObjectURL(prevBlob.blobUrl);
                          }
                          localVideoBlobRef.current = null;
                          lastDraftRevRef.current = Math.max(lastDraftRevRef.current, res.draft.rev);
                        } else {
                          localVideoBlobRef.current = prevBlob;
                          notify('No se pudo quitar el adjunto', res.reason || 'Campaña activa.', 'warn');
                          if (res.draft) {
                            applyIncomingDraft(res.draft, true);
                          }
                        }
                      })
                      .catch(async () => {
                        if (seq !== mediaSyncSeqRef.current) return;
                        localVideoBlobRef.current = prevBlob;
                        notify('No se pudo quitar el adjunto', 'Error comunicando con la aplicación.', 'error');
                        const current = await api.getCampaignDraft().catch(() => null);
                        if (seq === mediaSyncSeqRef.current && current) {
                          applyIncomingDraft(current, true);
                        }
                      });
                  } else if (prevBlob) {
                    URL.revokeObjectURL(prevBlob.blobUrl);
                    localVideoBlobRef.current = null;
                  }
                }}
                minDelay={minDelay}
                maxDelay={maxDelay}
                onChangeMinDelay={setMinDelay}
                onChangeMaxDelay={setMaxDelay}
                settings={settings}
                isSending={bulkProgress.isSending}
                bulkProgress={bulkProgress}
                activeDelay={activeDelay}
                etaAnchor={etaAnchor}
                lastFinishReport={lastFinishReport}
                onDismissFinishReport={() => setLastFinishReport(null)}
                onOpenReportFile={(filePath) => void window.electronAPI?.openReportFile(filePath)}
                onStopSend={handleStopSend}
                onRequestConfirmClearContacts={() =>
                  setConfirmState({
                    type: 'clear-contacts',
                    title: 'Vaciar audiencia cargada',
                    description: `Se eliminarán los ${contacts.length} contacto(s) de la lista actual. Esto no afecta el historial ni la lista de exclusión.`,
                    confirmLabel: 'Sí, limpiar lista'
                  })
                }
                onOpenProtectionTab={() => setActiveTab('protection')}
                isWhatsAppReady={waStatus.status === 'READY'}
                onOpenLeadExtractor={() => setIsLeadExtractorOpen(true)}
                onNotify={notify}
                sentPhones={sentPhonesSet}
                onResetSentProgress={() => void handleResetSentProgress()}
                isDark={isDark}
              />
            )}

            {activeTab === 'logs' && (
              <LogsView
                logs={logs}
                queueSummary={queueSummary}
                isSending={bulkProgress.isSending}
                onRequestClearLogs={() =>
                  setConfirmState({
                    type: 'clear-logs',
                    title: 'Limpiar consola en pantalla',
                    description: 'Se limpiarán los registros mostrados en esta consola. Los archivos de auditoría y resúmenes Excel en disco se conservan intactos.',
                    confirmLabel: 'Limpiar consola'
                  })
                }
                onRefreshQueue={refreshQueueAndBlacklist}
                onResumeQueue={handleResumeQueue}
                onRetryFailed={handleRetryFailed}
                onRequestClearQueue={() =>
                  setConfirmState({
                    type: 'clear-queue',
                    title: 'Vaciar cola persistente',
                    description: 'Se eliminarán todos los registros pendientes, enviados y fallidos de la cola guardada.',
                    confirmLabel: 'Vaciar cola'
                  })
                }
                onOpenLogsFolder={() => window.electronAPI?.openLogsFolder()}
                isDark={isDark}
              />
            )}

            {activeTab === 'blacklist' && (
              <BlacklistView
                entries={blacklistEntries}
                keywords={optOutKeywords}
                onAddEntry={handleAddBlacklist}
                onRemoveEntry={handleRemoveBlacklist}
                isDark={isDark}
              />
            )}

            {activeTab === 'protection' && (
              <ProtectionView
                key={`protection-${settingsRevision}`}
                settings={settings}
                onSaveSafety={handleSaveSafety}
                isDark={isDark}
              />
            )}

            {activeTab === 'remote' && (
              <RemoteLinkView
                status={companionStatus}
                onGenerateCode={handleGenerateCompanionCode}
                onRevokePhone={handleRevokeCompanionPhone}
                isGenerating={isGeneratingCode}
                isRevoking={isRevokingPhone}
                onOpenExternal={(url) => window.electronAPI?.openExternal(url)}
                onNotify={notify}
                isDark={isDark}
              />
            )}

            {activeTab === 'updates' && (
              <UpdatesView
                appVersion={appVersion}
                updaterStatus={updaterStatus}
                onCheckUpdates={handleCheckUpdates}
                onInstallUpdate={handleInstallUpdate}
                isDark={isDark}
              />
            )}
          </div>
        </main>
      </div>

      <QrAuthModal
        open={
          !qrModalDismissed &&
          waStatus.status !== 'READY' &&
          (Boolean(waStatus.qr) || Boolean(waStatus.needsManualReset) || qrModalManualOpen)
        }
        waStatus={waStatus}
        onClose={() => {
          setQrModalDismissed(true);
          setQrModalManualOpen(false);
        }}
        onReconnect={() => void handleReconnectWhatsApp()}
        onResetSession={() => void handleForceResetSession()}
        isResetting={isResettingSession}
        isSending={bulkProgress.isSending}
        isDark={isDark}
      />

      <LeadExtractorModal
        open={isLeadExtractorOpen}
        onClose={() => setIsLeadExtractorOpen(false)}
        syncStatus={leadSyncStatus}
        isSending={bulkProgress.isSending}
        isDark={isDark}
        onRelinkForHistory={handleRelinkForHistory}
        onAddLeadsToSender={handleAddExtractedLeads}
        onNotify={notify}
      />

      <ConfirmDialog
        open={confirmState !== null}
        title={confirmState?.title || ''}
        description={confirmState?.description || ''}
        confirmLabel={confirmState?.confirmLabel || 'Confirmar'}
        danger
        isDark={isDark}
        onCancel={() => setConfirmState(null)}
        onConfirm={() => void handleConfirmAction()}
      />

      <ToastContainer
        toasts={toasts}
        onDismiss={(id) => setToasts((prev) => prev.filter((t) => t.id !== id))}
        isDark={isDark}
      />
    </div>
  );
}

export default App;
