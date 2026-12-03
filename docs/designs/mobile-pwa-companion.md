# Companion Móvil PWA para FCSender (Netlify + Firebase RTDB)

*   **Author:** Jhostin
*   **Status:** Proposed
*   **Date:** 2026-12-03

--------------------------------------------------------------------------------

## Overview

FCSender es una aplicación de escritorio (Electron + React + `@whiskeysockets/baileys` v7) que ejecuta la sesión de WhatsApp y el motor de envíos localmente en una computadora Windows ("PC madre"). Las dependencias nativas (`sharp`, almacenamiento local de sesión y socket persistente de Baileys) impiden portar el motor directamente a un navegador móvil o a una PWA independiente.

Esta funcionalidad agrega un **Companion Móvil PWA** instalable en Android e iOS, hospedado en **Netlify** (HTTPS, desplegado con CLI) y conectado a una única PC con FCSender activa (**1 PC – 1 celular**) mediante **Firebase Realtime Database** (plan gratuito Spark, \$0/mes). Desde el celular y fuera de la oficina (datos móviles o cualquier Wi-Fi), el asesor puede monitorear campañas en vivo, pausar/reanudar/detener envíos, extraer leads y armar nuevas campañas completas con imágenes o videos, mientras el procesamiento real ocurre en la PC madre.

## The Problem

1. **Dependencia física del escritorio durante envíos largos:** Una campaña típica dura entre 20 minutos y 3 horas debido a los retardos anti-bloqueo. Si el asesor sale de la oficina, hoy no puede verificar el avance, el tiempo restante (ETA) ni pausar un envío ante una anomalía.
2. **Imposibilidad de operar "on-the-go":** Los asesores reciben consultas o necesitan lanzar seguimientos rápidos desde la calle (por ejemplo, extraer leads de una pauta reciente y enviar una foto de una propiedad), pero hoy deben esperar a regresar a la PC de oficina.
3. **Fricción técnica para usuarios no técnicos:** Exponer puertos en el router, configurar túneles manuales o mostrar un segundo código QR obligatorio (que se confunde con el QR de vinculación de WhatsApp) genera errores de uso y abandono.
4. **Costo cero con transferencia de multimedia:** Un relay gratuito tiene límites estrictos de ancho de banda y tamaño por nodo. Enviar videos pesados a través de la nube saturaría la cuota gratuita en días.

La solución separa la interfaz móvil (PWA estática en Netlify) del motor local (Electron `main`), usando Firebase RTDB Spark únicamente para control, estado ligero e imágenes comprimidas efímeras, y el chat propio de WhatsApp como canal alternativo para videos o archivos pesados.

## Goals

*   Construir una PWA móvil nueva desde cero (ignorando el prototipo antiguo `pwa-port/`) desplegada en HTTPS con **Netlify CLI**, conservando la identidad visual de FCSender en un layout vertical táctil estricto (**sin scroll lateral ni necesidad de zoom**).
*   Conectar celular y PC desde cualquier red (4G/5G o Wi-Fi externo) a costo **\$0/mes** usando **Firebase Realtime Database (Spark)** con presencia automática (`online`/`offline`) y relación estricta **1 PC – 1 celular**.
*   Ofrecer en la pantalla inicial de la PWA un **input para código alfanumérico (`XXXX-XXXX`)** como flujo principal y un texto clicable **"Conectar vía QR"** que abre un escáner de cámara integrado en la PWA (compatible con Android e iOS), generando una sesión persistente sin reenlace en futuras aperturas.
*   Exponer en FCSender Desktop una sección discreta **"Vinculación remota"** en el menú lateral (`Sidebar.tsx`) para generar código/QR temporal y ver o revocar el celular vinculado, sin popups ni recordatorios invasivos.
*   Habilitar en la PWA únicamente las dos vistas operativas móviles: **Campaña** (borrador sincronizado, previsualización, ETA, ingreso manual o Excel/CSV leído localmente en el navegador, iniciar/pausar/reanudar/detener) y **Extraer Leads** (ejecutado en la PC, cargar a campaña o descargar `.xlsx` en el celular).
*   Implementar una **estrategia híbrida de multimedia**: selector nativo de galería para imágenes (comprimidas en el navegador y transferidas en un nodo efímero de RTDB que la PC borra inmediatamente al guardarlas) y flujo alternativo guiado vía chat propio de WhatsApp + botón **"Enviado"** + mini-modal de confirmación para videos o archivos mayores a 1.2 MB.
*   Reflejar en vivo en FCSender Desktop el borrador y el progreso de cualquier campaña iniciada o editada desde el celular, permitiendo pausar desde el celular sin cerrar prematuramente la campaña y abortar desde la PC ante anomalías.
*   Notificar de forma explícita en la PWA cuando la PC madre esté apagada, suspendida o sin conexión.

## Non-Goals

*   No se soportarán multiconexiones (varios celulares conectados a una misma PC ni un celular controlando múltiples PCs simultáneamente).
*   No se implementará encolado offline de campañas mientras la PC madre esté apagada (solo notificación de estado offline).
*   No se portarán al móvil en v1 las vistas de configuración avanzada de escritorio (Protección anti-ban, Actualizaciones, vinculación QR de WhatsApp ni gestión completa de Blacklist).
*   No se transferirán videos ni archivos mayores a 1.2 MB a través de Firebase RTDB ni Netlify.
*   No se reutilizará código del prototipo antiguo `pwa-port/`.

## Critical User Journeys (CUJs)

### CUJ 1: Emparejamiento inicial 1 PC – 1 Celular sin reenlace futuro

*   **Given**: El asesor tiene FCSender abierto y conectado a WhatsApp en su PC de oficina e instaló la PWA en su celular.
*   **When**: En la PC abre la sección **"Vinculación remota"** en el menú lateral y genera un código temporal (`XXXX-XXXX`, vigencia 3 minutos). En la pantalla inicial de la PWA ingresa el código (o pulsa **"Conectar vía QR"** y escanea con el escáner integrado en la PWA).
*   **Then**: La PC valida el reclamo único, autoriza el `auth.uid` anónimo del celular en Firebase y elimina el código temporal. La PWA entra directamente a la vista de Campaña y conserva la sesión vinculada en futuras aperturas sin volver a pedir emparejamiento; desde la PC el asesor puede revocar el vínculo en cualquier momento.

### CUJ 2: Monitorear y pausar/detener una campaña en curso desde la calle

*   **Given**: Una campaña de 150 contactos está enviándose en la PC madre y el asesor se encuentra fuera de la oficina con datos móviles.
*   **When**: Abre la PWA para revisar el progreso y el ETA en vivo; decide pausar temporalmente el envío (o alguien en la oficina decide abortar desde la PC).
*   **Then**: La PWA muestra el estado en tiempo real (enviados, pendientes, pausa actual y ETA calculado localmente). Al pulsar **"Pausar"** en el celular, `BulkSenderService` suspende el envío sin generar el reporte final ni enviar auto-reporte por WhatsApp, conservando contadores y posición del lote; tanto el celular como la PC reflejan el estado pausado y permiten reanudar o detener definitivamente.

### CUJ 3: Crear y lanzar una campaña móvil con imagen directa + Extraer Leads

*   **Given**: La PC madre está encendida y en línea, y el celular está vinculado.
*   **When**: En la PWA el asesor entra a **Extraer Leads**, filtra los últimos 4 días por `'mayo'` y los carga a la campaña; redacta el texto con Spintax, adjunta una foto JPG desde la galería de su celular con el selector nativo y pulsa **"Iniciar campaña"**.
*   **Then**: La PWA comprime la foto en el navegador si supera 900 KB, la sube al nodo efímero de RTDB y la PC la guarda localmente borrando el nodo de inmediato. La PC refleja en vivo el borrador actualizado, bloquea ediciones conflictivas, activa prevención de suspensión (`powerSaveBlocker`) y comienza el envío respetando todas las políticas anti-ban de la PC.

### CUJ 4: Adjuntar un video (o archivo > 1.2 MB) mediante el chat propio de WhatsApp

*   **Given**: El asesor está armando una campaña en la PWA y desea adjuntar un video promocional de 8 MB.
*   **When**: Elige la opción alternativa **"Adjuntar video o archivo pesado por WhatsApp"**, sigue la guía breve para enviarse el video a su propio chat ("Mensajes conmigo mismo") y al volver a la PWA pulsa **"Enviado"**.
*   **Then**: La PC captura el último archivo multimedia recibido en el chat propio (`ownJid`/`ownLid`) dentro de la ventana temporal activa, lo descarga localmente vía Baileys y envía a la PWA su vista previa ligera (`jpegThumbnail` + nombre y tamaño). La PWA muestra un mini-modal de confirmación visual; al confirmar, el video queda adjunto a la campaña en la PC sin haber transferido el archivo por Firebase.

### CUJ 5: PC madre desconectada o suspendida

*   **Given**: El asesor tiene su celular vinculado pero la PC de oficina se apagó o entró en suspensión.
*   **When**: Abre la PWA desde su celular.
*   **Then**: La presencia de Firebase (`onDisconnect` / evento `suspend` de Electron) muestra un estado claro de **"PC desconectada"**, deshabilita acciones de disparo de campaña y extracción, y vuelve a habilitarlas automáticamente en cuanto FCSender Desktop vuelve a estar en línea.

## Technical Plan (Architecture)

La arquitectura mantiene todo el procesamiento de WhatsApp, envío masivo e indexación de leads dentro de Electron `main` en la PC madre, exponiendo una proyección ligera hacia la PWA móvil mediante **Firebase Realtime Database (Spark \$0/mes)**.

```text
+-------------------------------------------------------------------+
|               Companion PWA (Netlify HTTPS - Móvil)               |
|  Splash (XXXX-XXXX + Escáner QR) -> BottomNav (Campaña | Leads)   |
|  Firebase Web SDK (Anon Auth + RTDB onValue/get) + SheetJS local  |
+---------------------------------+---------------------------------+
                                  | wss:// (JSON ligero + img efímera)
                                  v
+-------------------------------------------------------------------+
|          Firebase Realtime Database (Spark $0/mes)                |
|  /pairings/{code}        (blind-claim efímero, TTL 3 min)         |
|  /hosts/{pcUid}/security (pairedPhoneUid, solo escritura PC)      |
|  /hosts/{pcUid}/live     (<500 B: waStatus, progreso, ETA, pausa) |
|  /hosts/{pcUid}/draftMeta & /draftContacts (lectura bajo demanda) |
|  /hosts/{pcUid}/pendingMediaUpload (efímero <=1.6 MB, borrado PC) |
|  /hosts/{pcUid}/commands/{cmdId} & /acks/{cmdId} (TTL 30s)        |
+---------------------------------+---------------------------------+
                                  | HTTPS REST + SSE (fetch nativo)
                                  v
+-------------------------------------------------------------------+
|                 FCSender Desktop (Electron Main)                  |
|  CompanionBridgeService (Anon Auth REST + RTDB SSE + Heartbeat)   |
|    |-- CampaignDraftStore (SSOT borrador + rev, IPC <-> App.tsx)  |
|    |-- BulkSenderService (pause/resume/stop + EventEmitter + PSB) |
|    |-- LeadExtractorService (extracción remota -> JSON compacto)  |
|    |-- EmbeddedEvolutionService (Baileys v7 + Self-Chat Media)    |
+---------------------------------+---------------------------------+
                                  | IPC bidireccional
                                  v
+-------------------------------------------------------------------+
|                 FCSender Desktop (Electron Renderer)              |
|  Sidebar ("Vinculación remota") + CampaignView sincronizado       |
+-------------------------------------------------------------------+
```

### 1. Identidad, seguridad RTDB y emparejamiento 1-a-1 sin backend

*   **Autenticación sin fricción:** Tanto la PC madre (`pcUid`) como la PWA (`mobileUid`) usan **Firebase Anonymous Auth** (gratuito en Spark, sin correos ni contraseñas). La PC persiste su `refreshToken` localmente en `<userData>/sender_storage/companion_auth.json` y renueva su `idToken` vía `securetoken.googleapis.com`; la PWA persiste su sesión anónima en IndexedDB vía el SDK web de Firebase.
*   **Handshake *blind-claim* con código `XXXX-XXXX`:**
    1. En la sección discreta **"Vinculación remota"** del menú lateral de Desktop, la PC genera un código Base32 de 8 caracteres sin caracteres ambiguos (`XXXX-XXXX`, TTL 3 min) y lo registra en `/pairings/{code}` junto con su `expiresAt`. También ofrece un botón secundario para mostrar ese código como QR (`https://<pwa-url>/?code=XXXX-XXXX`).
    2. En la pantalla inicial de la PWA, el asesor ingresa el código o pulsa **"Conectar vía QR"** (escáner de cámara integrado usando `getUserMedia` + `BarcodeDetector` con fallback ligero `jsqr` para iOS Safari).
    3. Las Security Rules de RTDB prohíben `.read` en `/pairings` y `/pairings/{code}`. La PWA escribe únicamente `/pairings/{code}/claim` con su `mobileUid`, permitido solo si `!data.exists()` (un único intento por código).
    4. La PC recibe el claim, valida TTL, escribe `pairedPhoneUid = mobileUid` en `/hosts/{pcUid}/security` (solo escribible por `auth.uid === $pcUid`), escribe el `pcUid` en `/pairings/{code}/ack` (legible solo por ese `mobileUid`) y elimina `/pairings/{code}`.
    5. Todas las rutas bajo `/hosts/{pcUid}/*` exigen `auth.uid === $pcUid || auth.uid === root.child('hosts').child($pcUid).child('security/pairedPhoneUid').val()`. Al pulsar **"Desvincular celular"** en Desktop, borrar `pairedPhoneUid` revoca el acceso móvil de inmediato en Firebase.

### 2. Esquema plano en RTDB, presencia y cliente REST/SSE en Electron `main`

*   **Cero dependencias nuevas en Electron `main`:** En lugar de empaquetar `firebase-admin` o el SDK web completo dentro del proceso `main` de Electron, `CompanionBridgeService` usa `fetch` nativo de Node 22 (Electron 41) contra Firebase Auth REST API y RTDB REST + Server-Sent Events (`Accept: text/event-stream`). Esto mantiene intactos `vite.config.ts`, `asarUnpack` y el tamaño del instalador NSIS.
*   **Separación de nodos para proteger la cuota Spark (10 GB/mes):**
    *   `/hosts/{pcUid}/live` (`< 500 bytes`): único nodo suscrito en vivo por la PWA (`onValue`). Contiene `online`, `lastSeenAt`, `waStatus`, `isSending`, `isPaused`, contadores de avance y `{ delay, reason, etaSeconds, startedAtMs }` (la cuenta regresiva se calcula localmente en la PWA, sin escrituras por segundo).
    *   `/hosts/{pcUid}/draftMeta`, `/draftContacts` y `/acks/{cmdId}`: leídos bajo demanda (`get()`), nunca mezclados en `/live`.
    *   `/hosts/{pcUid}/commands/{cmdId}`: cada orden lleva `{ commandId, type, payload, createdAt, ttlMs: 30000 }`. La PC descarta cualquier comando expirado (`Date.now() - createdAt > ttlMs`) para impedir ejecuciones tardías tras despertar de suspensión, y purga comandos/ACKs antiguos al arrancar.
*   **Presencia y prevención de suspensión:** La PC actualiza `lastSeenAt` con heartbeat cada 30 s, marca `online: false` en `powerMonitor.on('suspend')` y `before-quit`, y activa `powerSaveBlocker.start('prevent-app-suspension')` mientras haya una campaña en ejecución. La PWA considera la PC desconectada si `online === false` o si `Date.now() - lastSeenAt > 75000`.

### 3. Única Fuente de Verdad en Desktop (`CampaignDraftStore` y `pause()` real)

*   **`CampaignDraftStore` en `main`:** Persiste el borrador activo en `<userData>/sender_storage/campaign_draft.json` (escritura atómica con reintento Windows) con versión monotónica `rev`: `{ rev, contacts, messageText, spintaxTags, minDelay, maxDelay, media }`. `App.tsx` sincroniza bidireccionalmente con `main` por IPC y deja de ser dueño exclusivo en `localStorage` (migrando el borrador existente de `localStorage` en el primer arranque). Las ediciones del borrador quedan bloqueadas mientras `isCampaignActive() === true`.
*   **Pausa real en `BulkSenderService`:** Se separa `pause()` de `stop()`. `pause()` suspende el bucle y la espera activa manteniendo `isPaused = true`, `messagesSentInBatch` y los contadores acumulados (`successCount`, `errorCount`, `skippedCount`) **sin** generar el Excel final ni enviar `sendSelfReport()`. `resume()` retoma desde el mismo punto; `stop()` cierra la campaña y genera el reporte final. Además, `BulkSenderService` emite sus eventos a un `EventEmitter` interno (consumido tanto por `BrowserWindow` como por `CompanionBridgeService`) y expone `getLiveCampaignSnapshot()`.

### 4. Estrategia híbrida de multimedia y extracción remota de leads

*   **Imágenes directas desde el celular (flujo principal):** En la PWA, `<input type="file" accept="image/*" />` lee la imagen; si supera 900 KB la comprime en `<canvas>` (ancho máximo 1280 px, JPEG calidad 0.82 → ~200–500 KB) y sube `{ dataUrl, filename, mimeType }` a `/hosts/{pcUid}/pendingMediaUpload` (regla RTDB `<= 1,600,000` caracteres). La PC guarda el binario en `<userData>/sender_storage/remote_media/`, genera miniatura ligera (`<= 320px`, `< 25 KB`) con `sharp`, actualiza `draftMeta.media` y **elimina `/pendingMediaUpload` inmediatamente**.
*   **Videos o archivos > 1.2 MB (flujo alternativo por chat propio de WhatsApp):** La PWA muestra una guía breve de pasos (con atajo `wa.me/<miNumero>`), persiste `pendingMediaReqId` en `localStorage` (tolerando suspensión de iOS Safari al cambiar de app y reconectando en `visibilitychange`), y el asesor pulsa **"Enviado"**. En `EmbeddedEvolutionService`, un listener dedicado de self-chat (`fromMe: true`, `type: 'notify' | 'append'`, comparando contra `ownJid` y `ownLid`) mantiene un buffer circular en memoria de los últimos 5 mensajes multimedia (excluyendo auto-reportes de texto). Al recibir el comando `capture-self-media`, la PC busca un archivo dentro de la ventana temporal activa (esperando hasta 15 s si aún está subiendo), descarga vía `downloadMediaMessage` (tope 25 MB), obtiene vista previa (`videoMessage.jpegThumbnail` para video sin `ffmpeg`, o `sharp` para imagen) y responde a la PWA para el mini-modal de confirmación antes de adjuntarlo al borrador.
*   **Extraer Leads y `.xlsx` en el celular:** El comando `extract-leads` ejecuta `LeadExtractorService` en la PC y devuelve en `/acks/{cmdId}` un resumen compacto (y los leads en JSON ligero para los `<200` leads típicos). Cargar a campaña se ejecuta localmente en `CampaignDraftStore` sin reenviar la lista de vuelta, y descargar el `.xlsx` genera el archivo directamente en el navegador de la PWA usando SheetJS (`xlsx`).

### 5. PWA Móvil en Netlify (`companion-pwa/`)

*   Carpeta independiente `companion-pwa/` en el repositorio (descartando `pwa-port/`), construida con React 19 + Vite + Tailwind CSS + `vite-plugin-pwa`, desplegada en HTTPS mediante `netlify` CLI y compartiendo contratos con Desktop desde `src/shared/companionProtocol.ts` (`protocolVersion: 1`).
*   Layout vertical estricto (`100dvh`, `overflow-x: hidden`, cero scroll lateral ni zoom, controles táctiles `>= 44px`), barra inferior con dos pestañas (**Campaña** | **Extraer Leads**) y banner superior persistente con estado de la PC madre y WhatsApp.

## Alternatives Considered

### Alternative A: 100% Netlify (Netlify Functions + Netlify Blobs con HTTP Polling)

*   **Pros**: Un único proveedor para PWA y backend, desplegable íntegramente con el CLI de Netlify.
*   **Cons**: Netlify Functions no soporta servidores WebSocket persistentes y su cuota gratuita de 125,000 invocaciones/mes se agota en ~8 días con un solo asesor haciendo polling cada 2 segundos durante 8 horas diarias.
*   **Reason for Rejection**: Descartado por inviabilidad de cuota gratuita y falta de WebSockets persistentes frente a Firebase RTDB Spark.

### Alternative B: Supabase Realtime (capa gratuita)

*   **Pros**: Soporta WebSockets persistentes, 200 conexiones simultáneas y 2 millones de mensajes/mes gratis.
*   **Cons**: El plan gratuito de Supabase pausa automáticamente los proyectos tras 7 días de inactividad, dejando desconectados a los asesores si pasan una semana sin usar el companion.
*   **Reason for Rejection**: Descartado por riesgo operativo de pausas automáticas por inactividad frente a Firebase Spark (que no se pausa).

### Alternative C: Bot de comandos en el chat propio de WhatsApp (sin PWA)

*   **Pros**: Cero infraestructura externa, cero costos, cero cuotas y cero mantenimiento de un segundo frontend.
*   **Cons**: Obliga a asesores no técnicos a memorizar comandos de texto (`!estado`, `!pausar`, `!leads`) sin interfaz visual táctil, sin previsualización de mensaje, sin barra de progreso ni ETA en vivo.
*   **Reason for Rejection**: Descartado por el autor porque no cubre la experiencia táctil visual ni la facilidad de uso requerida para asesores no técnicos.

### Alternative D: Emparejamiento exclusivo por código QR

*   **Pros**: Alta entropía inmediata sin necesidad de tipear caracteres en el celular.
*   **Cons**: Un segundo QR obligatorio (además del QR inicial de WhatsApp) confunde a usuarios no técnicos.
*   **Reason for Rejection**: Descartado por el autor como método único; se adoptó código alfanumérico `XXXX-XXXX` como flujo principal con un atajo opcional **"Conectar vía QR"** (escáner integrado en la PWA).

### Alternative E: SDK completo de `firebase` o `firebase-admin` dentro de Electron `main`

*   **Pros**: Reutiliza las mismas llamadas de API cliente que la PWA.
*   **Cons**: `firebase-admin` expone credenciales de servicio dentro del instalador distribuido (riesgo crítico de seguridad) y arrastra `@grpc/grpc-js`; el SDK web de Firebase en Node añade fricción con `vite-plugin-electron` y decenas de subpaquetes en `electron-builder`.
*   **Reason for Rejection**: Descartado frente a Firebase Auth/RTDB REST + SSE usando `fetch` nativo de Electron 41 (cero dependencias adicionales en `main`).

### Alternative F: Enviar todas las imágenes (incluso JPG < 900 KB) por el chat propio de WhatsApp

*   **Pros**: Cero transferencia de imágenes por Firebase RTDB.
*   **Cons**: Añade fricción innecesaria en cada campaña con foto (salir de la PWA, abrir WhatsApp, enviarse la foto, volver a la PWA y confirmar), cuando 1,000 campañas mensuales con imágenes comprimidas consumen menos de 0.5 GB frente a los 10 GB/mes de Spark.
*   **Reason for Rejection**: Descartado por el autor; se adoptó selector nativo de galería en la PWA como flujo principal para imágenes y se dejó el chat propio de WhatsApp como respaldo para videos o archivos > 1.2 MB.

## Non-Functional Requirements

*   **Seguridad y Privacidad:** Sin credenciales de servicio (`firebase-admin`) en el binario distribuido; aislamiento estricto por `auth.uid` en reglas RTDB (`1 PC – 1 celular`); códigos de emparejamiento efímeros (TTL 3 min, blind-claim único) y revocación inmediata desde Desktop. Las imágenes subidas directamente se eliminan de RTDB tras guardarse en disco local.
*   **Cuotas y Rendimiento (Firebase Spark \$0/mes):** Objetivo de carga `< 500 bytes` en `/live` con máximo 1 escritura por transición de contacto/estado; ~200–500 KB por imagen efímera (< 0.5 GB/mes para 1,000 campañas frente a 10 GB/mes gratuitos). Capacidad operativa estimada de hasta ~30–35 pares PC+celular simultáneos dentro del límite de 100 conexiones de Spark.
*   **Compatibilidad y Ciclo de Vida:** `protocolVersion` validado al conectar (degradación informativa si la PWA en Netlify supera la versión mayor soportada por Desktop). Migración automática del borrador previo de `localStorage` a `CampaignDraftStore` sin pérdida de datos en usuarios existentes.

--------------------------------------------------------------------------------

## Detailed Implementation Plan

### Target Files to Create/Modify

#### 1. `src/shared/companionProtocol.ts` (Create)

*   **Type / Scope**: Contratos TypeScript compartidos entre Electron (`main`/`renderer`) y `companion-pwa/`.
*   **Proposed Changes**:
    *   Exportar `COMPANION_PROTOCOL_VERSION = 1` y constantes de TTL (`PAIRING_TTL_MS = 180_000`, `COMMAND_TTL_MS = 30_000`, `HEARTBEAT_INTERVAL_MS = 30_000`, `OFFLINE_THRESHOLD_MS = 75_000`, `MAX_DIRECT_IMAGE_BYTES = 1_200_000`).
    *   Definir tipos del borrador y estado en vivo:
        *   `CampaignMediaMeta`: `{ hasMedia: boolean, mediaType?: 'image' | 'video', filename?: string, mimeType?: string, sizeBytes?: number, thumbnailDataUrl?: string, localPath?: string, source?: 'desktop' | 'pwa-direct' | 'wa-self-chat' }`
        *   `CampaignDraftState`: `{ rev: number, contacts: ContactItem[], messageText: string, spintaxTags: SpintaxTag[], minDelay: number, maxDelay: number, media: CampaignMediaMeta }`
        *   `CompanionLiveState`: `{ protocolVersion: number, appVersion: string, online: boolean, lastSeenAt: number, waStatus: 'DISCONNECTED' | 'CONNECTING' | 'READY', waPhone?: string, isSending: boolean, isPaused: boolean, progress: BulkUpdateData, activeDelay: ActiveDelayState | null, leadSyncPhase: LeadSyncPhase }`
        *   `CompanionPairingState`: `{ paired: boolean, pairedPhoneUid?: string, pairedAt?: string, activeCode?: string, activeCodeExpiresAt?: number, qrDataUrl?: string, pwaUrl: string, bridgeConnected: boolean, lastError?: string }`
        *   `CompanionCommandType`: `'start-campaign' | 'pause-campaign' | 'resume-campaign' | 'stop-campaign' | 'retry-failed' | 'update-draft' | 'add-contacts' | 'clear-contacts' | 'clear-media' | 'extract-leads' | 'stage-extracted-leads' | 'capture-self-media' | 'confirm-self-media'`
        *   `CompanionCommand`: `{ commandId: string, type: CompanionCommandType, payload?: unknown, createdAt: number, ttlMs: number }`
        *   `CompanionCommandAck`: `{ commandId: string, status: 'accepted' | 'done' | 'rejected' | 'error', data?: unknown, error?: string, rev?: number, processedAt: number }`
    *   Utilidad pura `generatePairingCode()` (8 caracteres Base32 sin `0/O/1/I/L`, formato `XXXX-XXXX`) y `normalizePairingCode(raw: string)`.
*   **Rationale**: Mantiene un único contrato versionado entre Electron y la PWA en Netlify evitando deriva de esquemas.

#### 2. `firebase/database.rules.json` y `firebase/firebase.json` (Create)

*   **Type / Scope**: Configuración y reglas de seguridad de Firebase Realtime Database (plan Spark).
*   **Proposed Changes**:
    *   Definir reglas RTDB con `auth != null` global:
        *   `/pairings`: `.read: false`, `.write: false`.
        *   `/pairings/$code/meta`: `.read: false`, `.write: "auth != null && (!data.exists() || data.child('pcUid').val() === auth.uid)"`.
        *   `/pairings/$code/claim`: `.read: "auth != null && root.child('pairings').child($code).child('meta/pcUid').val() === auth.uid"`, `.write: "auth != null && !data.exists() && newData.child('mobileUid').val() === auth.uid"`.
        *   `/pairings/$code/ack`: `.read: "auth != null && root.child('pairings').child($code).child('claim/mobileUid').val() === auth.uid"`, `.write: "auth != null && root.child('pairings').child($code).child('meta/pcUid').val() === auth.uid"`.
        *   `/hosts/$pcUid/security`: `.read` y `.write` exclusivos de `auth.uid === $pcUid`.
        *   `/hosts/$pcUid/live`, `/draftMeta`, `/draftContacts`, `/acks`: `.read` para `pcUid` o `pairedPhoneUid`; `.write` exclusivo de `pcUid`.
        *   `/hosts/$pcUid/commands/$cmdId`: `.read` para `pcUid` o `pairedPhoneUid`; `.write` para `pairedPhoneUid` (creación) o `pcUid` (limpieza), validando tamaño `< 256 KB`.
        *   `/hosts/$pcUid/pendingMediaUpload`: `.read` para `pcUid`; `.write` para `pairedPhoneUid` o `pcUid` (borrado), validando `newData.child('dataUrl').val().length <= 1600000`.
*   **Rationale**: Garantiza aislamiento estricto 1-a-1, protección contra fuerza bruta en Spark sin Cloud Functions y revocación instantánea.

#### 3. `src/main/services/campaignDraftStore.ts` (Create)

*   **Type / Scope**: Única Fuente de Verdad (SSOT) del borrador de campaña en el proceso `main`.
*   **Proposed Changes**:
    *   Persistir `<userData>/sender_storage/campaign_draft.json` con escritura atómica + reintento Windows (`EPERM`/`EBUSY`/`EACCES`) serializada en `writeChain`.
    *   Exponer `init()`, `getDraft()`, `patchDraft(patch, expectedRev?)`, `addContacts(items)` (deduplicando con `getLooseTargetId`), `clearContacts()`, `setMedia(meta)` y `clearMedia()`.
    *   Incrementar `rev` en cada mutación y notificar mediante callback `onChange(draft)` tanto a `BrowserWindow` (IPC `draft-updated`) como a `CompanionBridgeService`.
    *   Bloquear mutaciones si se indica que hay campaña activa (`isCampaignActive()`).
*   **Rationale**: Elimina el split-brain entre `localStorage` del Renderer y el proceso `main` al editar campañas desde PC o celular.

#### 4. `src/main/services/companionBridgeService.ts` (Create)

*   **Type / Scope**: Puente en Electron `main` hacia Firebase Anonymous Auth (REST) y Firebase RTDB (REST + SSE) usando `fetch` nativo de Node 22.
*   **Proposed Changes**:
    *   Persistir `{ pcUid, refreshToken, pairedPhoneUid?, pairedAt? }` en `<userData>/sender_storage/companion_auth.json` (escritura atómica).
    *   Implementar cliente ligero de Firebase Auth REST (`accounts:signUp` anónimo + renovación con `securetoken.googleapis.com` antes de expiración).
    *   Mantener conexión SSE (`Accept: text/event-stream`) sobre `/hosts/{pcUid}/commands`, `/hosts/{pcUid}/pendingMediaUpload` y (cuando hay código activo) `/pairings/{code}/claim`, con reconexión exponencial y limpieza de nodos expirados al arranque.
    *   Exponer `start()`, `stop()` (marca `online: false`), `generatePairingCode()` (genera `XXXX-XXXX`, escribe `/pairings/{code}/meta`, genera QR DataURL con `qrcode` y programa expiración a 3 min), `revokePairedPhone()` (limpia `pairedPhoneUid`), `publishLiveState(state)` (throttled), `publishDraft(draft)` (separando `/draftMeta` de `/draftContacts`) y `getPairingState()`.
    *   Al recibir `/pendingMediaUpload`, decodificar base64 a `<userData>/sender_storage/remote_media/`, generar miniatura `< 25 KB` vía `ImageVariantProcessor.generateThumbnail()`, actualizar `CampaignDraftStore` y ejecutar `DELETE` sobre `/pendingMediaUpload`.
    *   Validar `createdAt` + `ttlMs` en cada comando entrante (descartando comandos expirados), deduplicar por `commandId` en un `Set` circular y escribir resultado en `/hosts/{pcUid}/acks/{cmdId}`.
    *   Mantener heartbeat cada 30 s actualizando `lastSeenAt` y suscribirse a `powerMonitor.on('suspend')` para publicar `online: false`.
*   **Rationale**: Conecta FCSender Desktop con la PWA en tiempo real sin agregar `firebase-admin` ni inflar el empaquetado de `electron-builder`.

#### 5. [`src/main/services/imageProcessor.ts`](../../src/main/services/imageProcessor.ts) (Modify)

*   **Type / Scope**: Servicio de procesamiento con `sharp`.
*   **Proposed Changes**:
    *   Agregar método `generateThumbnailDataUrl(buffer: Buffer, maxWidth = 320): Promise<string>` que redimensiona con `sharp` a JPEG calidad 75 (`< 25 KB`) y retorna `data:image/jpeg;base64,...`.
*   **Rationale**: Reutiliza `sharp` ya empaquetado para devolver miniaturas ligeras en confirmación visual de imágenes/videos hacia la PWA.

#### 6. [`src/main/transport/EmbeddedEvolutionService.ts`](../../src/main/transport/EmbeddedEvolutionService.ts) (Modify)

*   **Type / Scope**: Capa de transporte Baileys v7.
*   **Proposed Changes**:
    *   Guardar `private ownLid: string | null = null` al abrir conexión (`connection === 'open'`).
    *   Mantener un buffer circular en memoria (`selfChatMediaBuffer`, máx. 5 entradas) y una lista de listeners temporales para el self-chat: en `messages.upsert` (`type === 'notify' || type === 'append'`), si `msg.key.fromMe` y `remoteJid` o `remoteJidAlt` coincide con `ownJid` o `ownLid` (normalizando con `stripJidDevice`), desenvolver con `unwrapMessageContent()` y, si contiene `imageMessage`, `videoMessage` o `documentMessage` (imagen/video), almacenar `{ msgId, message, mediaType, mimeType, filename, fileLength, tsMs, jpegThumbnail }`.
    *   Exponer `captureLatestSelfMedia(sinceMs: number, waitMs = 15000)` que devuelve el último multimedia en buffer con `tsMs >= sinceMs` (o espera hasta `waitMs` a que llegue), descarga el binario vía `downloadMediaMessage` (tope 25 MB, usando `reuploadRequest: sock.updateMediaMessage`), lo guarda en `<userData>/sender_storage/remote_media/` y retorna metadatos + miniatura (`videoMessage.jpegThumbnail` o `sharp` para imagen).
*   **Rationale**: Habilita el flujo alternativo de adjuntar videos o archivos > 1.2 MB desde el chat propio sin contaminar `LeadIndexStore` ni depender de `ffmpeg`.

#### 7. [`src/main/bulkSender.ts`](../../src/main/bulkSender.ts) (Modify)

*   **Type / Scope**: Motor de envíos masivos.
*   **Proposed Changes**:
    *   Desacoplar emisiones mediante un `EventEmitter` interno (o callback `onEvent`) para entregar `bulk-update`, `bulk-progress`, `bulk-delay`, `bulk-log`, `bulk-finish` tanto a `BrowserWindow` como a `CompanionBridgeService`.
    *   Agregar estado `isPaused` + método `pause()` que suspende el bucle y la espera activa mediante una promesa `pauseGate` **sin** disparar el bloque `finally` (sin generar Excel parcial ni `sendSelfReport()`), y método `resumeFromPause()` que reanuda preservando contadores y `messagesSentInBatch`.
    *   Activar `powerSaveBlocker.start('prevent-app-suspension')` al iniciar `startExecution()` y liberarlo en `finally`.
    *   Exponer `getLiveSnapshot()` devolviendo el último `BulkUpdateData`, `isPaused` y `ActiveDelayState | null`.
*   **Rationale**: Permite pausa real desde el celular y reconexión móvil a mitad de campaña con estado exacto, evitando suspensión de Windows durante envíos remotos.

#### 8. [`src/main/whatsapp.ts`](../../src/main/whatsapp.ts), [`src/main/preload.ts`](../../src/main/preload.ts) y [`src/main/main.ts`](../../src/main/main.ts) (Modify)

*   **Type / Scope**: Orquestación IPC y ciclo de vida en `main`.
*   **Proposed Changes**:
    *   En `whatsapp.ts`: instanciar `CampaignDraftStore` y `CompanionBridgeService`, registrar handlers IPC (`draft-get`, `draft-patch`, `draft-migrate`, `companion-get-status`, `companion-generate-code`, `companion-revoke`, `pause-bulk-send`, `resume-paused-send`) y limpiarlos en `initializeIPC()`; detener `companionBridge.stop()` dentro de `WhatsAppService.stop()`.
    *   En `preload.ts`: exponer los métodos IPC de borrador, pausa y vinculación remota en `window.electronAPI`.
    *   En `main.ts`: asegurar que `powerMonitor.on('suspend')` notifique a `waService` para marcar `online: false` en RTDB.
*   **Rationale**: Conecta el ecosistema Desktop existente con el puente remoto respetando el cierre limpio y la seguridad IPC.

#### 9. [`src/renderer/types.ts`](../../src/renderer/types.ts), [`src/renderer/App.tsx`](../../src/renderer/App.tsx), [`src/renderer/components/Sidebar.tsx`](../../src/renderer/components/Sidebar.tsx), [`src/renderer/components/CampaignView.tsx`](../../src/renderer/components/CampaignView.tsx) y `src/renderer/components/RemoteLinkView.tsx` (Create/Modify)

*   **Type / Scope**: Interfaz de escritorio en React.
*   **Proposed Changes**:
    *   `types.ts`: añadir `'remote'` a `NavTab`, re-exportar tipos de `companionProtocol.ts` y declarar los nuevos métodos de `window.electronAPI`.
    *   `Sidebar.tsx`: añadir ítem discreto **"Vinculación remota"** (sin badges intrusivos ni popups).
    *   `RemoteLinkView.tsx` (Create): vista limpia para generar código `XXXX-XXXX` con cuenta regresiva de 3 min, enlace/botón opcional para mostrar QR, estado del celular vinculado y botón **"Desvincular celular"**.
    *   `App.tsx` y `CampaignView.tsx`: sincronizar borrador bidireccionalmente con `CampaignDraftStore` (migrando `localStorage` en el primer arranque), mostrar botón **"Pausar / Reanudar"** junto a **"Detener"** y reflejar en vivo campañas disparadas desde el celular.
*   **Rationale**: Mantiene consistencia visual entre Desktop y móvil con control total de aborto y revocación desde la PC.

#### 10. `companion-pwa/` (Create — Nueva app PWA desplegada en Netlify)

*   **Type / Scope**: Aplicación React 19 + Vite + Tailwind CSS + `vite-plugin-pwa` + `firebase` (Auth + Database) + `xlsx` + `jsqr`, desplegada vía `netlify` CLI (`companion-pwa/netlify.toml`).
*   **Proposed Changes**:
    *   `companion-pwa/package.json`, `vite.config.ts`, `netlify.toml`, `index.html`, `public/manifest.webmanifest` e iconos de FCSender.
    *   `src/services/firebaseClient.ts`: inicialización de Firebase Anonymous Auth, `claimPairingCode(code)`, suscripción `onValue` únicamente a `/hosts/{pcUid}/live`, lectura `get()` bajo demanda para `/draftMeta`/`/draftContacts`, envío de comandos con `commandId` + timeout de ACK 10 s, y reconexión en `visibilitychange`.
    *   `src/components/PairingSplash.tsx`: pantalla inicial con logo de FCSender, input principal `XXXX-XXXX` (auto-formateado) y texto clicable **"Conectar vía QR"** que abre `QrScannerModal.tsx` (`getUserMedia` + `BarcodeDetector` / fallback `jsqr` para iOS). Soporta también pre-llenado si se abre con `?code=XXXX-XXXX`.
    *   `src/components/MobileCampaignView.tsx`: vista vertical táctil (`100dvh`, `overflow-x: hidden`, cero scroll lateral/zoom) con barra de progreso + ETA local + botones **Iniciar / Pausar / Reanudar / Detener**, editor de mensaje + Spintax + previsualización, carga manual o importación Excel/CSV parseada en el navegador, selector nativo `<input type="file" accept="image/*" />` con compresión `<canvas>` si > 900 KB, y modal guiado alternativo **"Adjuntar video o archivo pesado por WhatsApp"** (con `pendingMediaReqId` en `localStorage`, botón **"Enviado"** y mini-modal de confirmación visual).
    *   `src/components/MobileLeadsView.tsx`: filtros de **Extraer Leads** ejecutados en la PC, resumen con desglose, botón **"Agregar a campaña"** (en `CampaignDraftStore`) y botón **"Descargar Excel (.xlsx)"** generado localmente en el navegador con SheetJS.
    *   `src/App.tsx`: cabecera fija con indicador de estado de PC madre (`online`/`offline`) y WhatsApp, banner bloqueante si PC está desconectada o si `protocolVersion` es incompatible, y barra inferior de 2 pestañas (**Campaña** | **Extraer Leads**).
*   **Rationale**: Entrega una experiencia móvil nativa instalable en Android e iOS sin duplicar lógica de negocio de envío ni saturar Firebase Spark.

### Verification Plan

*   **Compilation/Build**:
    *   Desktop: `npm run build` (`tsc -b && vite build`) y `npm run lint` sin errores.
    *   PWA: `cd companion-pwa && npm run build` sin errores de TypeScript ni de generación de Service Worker (`vite-plugin-pwa`).
*   **Pruebas unitarias (lógica pura en Node)**:
    *   `generatePairingCode()` / `normalizePairingCode()` (formato Base32 sin ambiguos).
    *   `CampaignDraftStore`: mutaciones atómicas, incremento monotónico de `rev`, deduplicación por `getLooseTargetId` y bloqueo durante campaña activa.
    *   Protocolo de comandos: rechazo de comandos con `Date.now() - createdAt > ttlMs` (30 s) e idempotencia por `commandId`.
    *   `BulkSenderService`: transición `running -> paused -> running` conservando contadores y `messagesSentInBatch` sin emitir `bulk-finish` ni `sendSelfReport`.
*   **Verificación de seguridad Firebase RTDB**:
    *   Validar que `database.rules.json` rechaza lectura en `/pairings`, rechaza segundo `claim` sobre un código ya reclamado, rechaza lectura/escritura de un segundo `mobileUid` no autorizado y corta acceso inmediatamente al borrar `pairedPhoneUid`.
*   **Pruebas manuales E2E (Desktop + PWA en celular real vía Netlify HTTPS en datos móviles 4G/5G)**:
    *   **CUJ 1:** Emparejar con `XXXX-XXXX` y con **"Conectar vía QR"** (Android e iOS), cerrar y reabrir PWA verificando reconexión sin reenlace, y probar revocación desde **"Vinculación remota"** en Desktop.
    *   **CUJ 2:** Iniciar campaña en PC, verificar progreso/ETA en vivo en el celular, pulsar **Pausar** desde el celular, confirmar estado pausado en PC sin reporte final, reanudar y luego abortar desde la PC.
    *   **CUJ 3:** Extraer leads desde la PWA, agregarlos a la campaña, subir imagen JPG desde galería móvil, confirmar que `/pendingMediaUpload` se borra de RTDB y que la PC envía la campaña con la imagen.
    *   **CUJ 4:** Enviar un video > 2 MB al chat propio de WhatsApp desde el celular, pulsar **"Enviado"**, verificar mini-modal de confirmación con vista previa y lanzamiento de campaña.
    *   **CUJ 5:** Cerrar o suspender la PC madre y confirmar notificación de **"PC desconectada"** en la PWA, además de verificar visualmente en pantallas de 360 px y 390 px que no exista scroll horizontal ni zoom.

--------------------------------------------------------------------------------

*Drafted with EGM*
