# Extracción Directa de Leads desde WhatsApp en FCSender

*   **Author:** Jhostin
*   **Status:** Proposed
*   **Date:** 2026-12-01

--------------------------------------------------------------------------------

## Overview

FCSender es una aplicación de escritorio (Electron + React + `@whiskeysockets/baileys` v7) para envíos controlados de campañas por WhatsApp. Actualmente el operador debe recolectar manualmente los números de clientes que respondieron a pautas (por ejemplo campañas de Meta Ads) o importarlos desde archivos externos antes de poder lanzar un seguimiento.

Esta funcionalidad agrega un flujo de **Extracción de Leads** directamente sobre la sesión activa de WhatsApp en FCSender. Permite filtrar conversaciones individuales por rango de fechas, término de palabra completa y estado de contacto agendado, descartando grupos, estados, canales y contactos en lista negra. Los leads obtenidos pueden cargarse en un clic a la audiencia de FCSender (sin duplicados y con soporte nativo para identificadores `@lid`) o descargarse como base `.xlsx`.

## The Problem

Hoy existen cuatro fricciones concretas en el flujo comercial de seguimiento de campañas:

1. **Recolección manual propensa a errores:** Cuando una pauta de Meta Ads corre durante 4 días y genera entre 50 y 70 conversaciones, el operador tiene que revisar WhatsApp manualmente, copiar números uno por uno, limpiar prefijos y evitar repetir contactos que ya estaban en la campaña.
2. **Contaminación entre campañas distintas:** Un mismo WhatsApp remitente recibe consultas de múltiples propiedades o anuncios (por ejemplo, *"1ero de mayo"* frente a *"Mayorista"*). Filtrar por coincidencia parcial mezcla leads de campañas distintas (como `"mayo"` coincidiendo con `"mayorista"`).
3. **Leads privados con identificador `@lid`:** WhatsApp entrega cada vez más conversaciones provenientes de anuncios bajo identificadores internos `@lid` sin número telefónico expuesto. Sin soporte nativo en la cola de envío, esos leads quedan fuera de los seguimientos masivos aunque sí puedan recibir mensajes por WhatsApp.
4. **Falta de visibilidad en procesos largos:** Si la sincronización del historial o el filtrado tarda varios segundos sin retroalimentación clara, el usuario percibe la aplicación congelada y abandona o reinicia el proceso.

La solución mantiene un índice local ligero por cuenta sincronizado desde la conexión de Baileys existente y expone un modal dedicado de extracción desde la vista de campaña, integrado con la deduplicación, la lista negra y la exportación a Excel.

## Goals

*   Permitir al operador extraer leads directamente desde la cuenta de WhatsApp conectada en FCSender mediante un botón **"Extraer Leads"** en la vista de campaña.
*   Filtrar chats individuales por rango de fechas (o rango total/máximo) evaluado sobre mensajes coincidentes dentro del rango, de modo que leads recurrentes de meses anteriores que respondan a una nueva pauta queden incluidos.
*   Filtrar por término opcional usando coincidencia de palabra completa sin distinción de mayúsculas ni tildes, habilitando un selector condicional de dirección (recibidos, enviados o ambos) únicamente cuando el usuario ingresa texto.
*   Ofrecer un toggle para incluir o descartar contactos agendados en el teléfono, afectando de manera consistente tanto la carga en FCSender como el archivo `.xlsx`.
*   Excluir automáticamente chats grupales (`@g.us`), estados (`status@broadcast`), canales (`@newsletter`), listas de difusión y contactos registrados en la lista negra (`BlacklistManager`).
*   Mostrar progreso descriptivo sin esperas muertas durante la sincronización y búsqueda, evitando que el indicador parezca detenido.
*   Permitir cargar los resultados en FCSender con normalización de códigos telefónicos, deduplicación exacta contra los destinatarios ya presentes (entre búsquedas repetidas) y soporte nativo para destinatarios `@lid` sin teléfono resoluble.
*   Permitir descargar los leads con teléfono resoluble en un archivo `.xlsx` con formato de una fila por lead (`Número | Nombre | Fecha(s) | Requerimiento(s)`), combinando fechas y hasta los primeros 5 mensajes recibidos recortados en la misma fila sin dejar celdas vacías.
*   Ofrecer una acción clicable **"Iniciar nueva búsqueda"** al finalizar para repetir extracciones consecutivas sin cerrar el flujo.

## Non-Goals

*   No se incorporará un motor de base de datos nativo (`better-sqlite3`) ni búsqueda booleana/regex avanzada en v1.
*   No se almacenarán archivos multimedia (imágenes, videos, audios o documentos) del historial de WhatsApp.
*   No se generarán resúmenes semánticos mediante LLM externo ni modelos locales embebidos en v1.
*   No se inventarán números de teléfono ficticios ("mock") para mostrar o enviar leads `@lid`.
*   No se construirá un CRM ni gestión de etiquetas/embudos dentro de FCSender.

## Critical User Journeys (CUJs)

### CUJ 1: Extraer leads de una campaña de Meta Ads y cargarlos a FCSender sin duplicados

*   **Given**: El usuario tiene su WhatsApp conectado en FCSender con el índice local sincronizado y ya tiene algunos destinatarios cargados en la campaña actual (por ejemplo, de una búsqueda previa).
*   **When**: Hace clic en **"Extraer Leads"**, selecciona un rango de 4 días, escribe `'mayo'`, elige buscar en mensajes recibidos, desactiva los contactos agendados e inicia la búsqueda. Al completarse, hace clic en **"Agregar a FCSender"**.
*   **Then**: El sistema muestra avance descriptivo durante la operación, excluye grupos, estados, canales, contactos agendados y números/JIDs en lista negra, presenta el total encontrado con desglose de leads con teléfono y `@lid`, y agrega a la lista de destinatarios los leads normalizados (incluyendo `@lid` con etiqueta identificable) omitiendo cualquier lead que ya estuviera presente en la lista.

### CUJ 2: Descargar base limpia de leads en `.xlsx`

*   **Given**: El usuario completó una búsqueda en el modal **"Extraer Leads"** que encontró leads con teléfono resoluble y algunos leads `@lid` sin teléfono expuesto.
*   **When**: Hace clic en **"Descargar base en excel"**.
*   **Then**: Se genera un archivo `.xlsx` con una fila por cada lead con teléfono resoluble bajo las columnas `Número | Nombre | Fecha(s) | Requerimiento(s)`, combinando múltiples fechas y hasta los primeros 5 mensajes recibidos recortados en la misma fila (sin celdas vacías ni fórmulas ejecutables en Excel). Los leads `@lid` sin teléfono se omiten del archivo y la interfaz informa cuántos fueron excluidos del `.xlsx`.

### CUJ 3: Usuario con sesión previa a la actualización intenta extraer historial antiguo

*   **Given**: El usuario ya tenía una sesión de WhatsApp vinculada con la versión anterior de FCSender (`syncFullHistory: false`) y no hay ninguna campaña enviándose en ese momento.
*   **When**: Abre **"Extraer Leads"** para buscar leads de una pauta de hace dos semanas.
*   **Then**: La aplicación no cerró su sesión automáticamente al actualizar; en su lugar, el modal indica que el historial anterior a la actualización requiere una revinculación única de QR y ofrece el botón **"Revincular WhatsApp para traer historial"**. Al revincular, el índice se sincroniza de forma aislada para esa cuenta mostrando progreso monotónico real (chats y mensajes indexados) y queda listo para búsquedas futuras.

### CUJ 4: Reiniciar extracción consecutiva para otra campaña

*   **Given**: El usuario acaba de agregar los leads de la campaña `'mayo'` a FCSender desde la pantalla de resultados del modal.
*   **When**: Hace clic en **"Iniciar nueva búsqueda"**, cambia el término a `'Mayorista'` y repite la extracción y carga a FCSender.
*   **Then**: El modal reinicia el estado de resultados conservando el índice sincronizado; si un mismo lead respondió a ambas campañas, FCSender detecta que ya existe en la lista de destinatarios y no lo duplica.

## Technical Plan (Architecture)

La arquitectura extiende la conexión existente de Baileys v7 sin agregar dependencias externas ni bases de datos nativas. Se divide en cuatro capas: captura e indexación local por cuenta, motor de filtrado y exportación, contratos IPC y soporte de clave dual (`phone` / `@lid`) en la tubería de envíos y UI.

```text
+-------------------------------------------------------------------+
|                      Electron Renderer (React)                    |
|                                                                   |
|  CampaignView ("Extraer Leads") ---> LeadExtractorModal           |
|        ^                                |  ^                      |
|        | Agregar sin duplicados         |  | invoke / eventos IPC |
|        | (clave dual: phone | @lid)     v  |                      |
+--------|--------------------------------|--|----------------------+
         |                                v  |
+--------|----------------------------------------------------------+
|        |               Electron Main Process                      |
|        |                                                          |
|  WhatsAppService (IPC + coordinación)                             |
|    |-- EmbeddedEvolutionService (Baileys v7, syncFullHistory:true)|
|    |      |-- messaging-history.set / status                      |
|    |      |-- messages.upsert (notify + append, in + out)         |
|    |      |-- contacts.upsert / update, lid-mapping.update        |
|    |      v                                                       |
|    |-- LeadIndexStore (sender_storage/lead_index/<accountPhone>/) |
|    |      |-- meta.json (estado de sync + progreso monotónico)    |
|    |      |-- contacts.json (escritura atómica .tmp + rename)     |
|    |      |-- messages.jsonl (append-only + compactación)         |
|    |      v                                                       |
|    |-- LeadExtractorService (filtros, unificación, .xlsx)         |
|    |-- BlacklistManager (soporte phone + @lid)                    |
|    |-- BulkSenderService (envío directo a phone o @lid)           |
+-------------------------------------------------------------------+
```

### 1. Captura de eventos de Baileys v7 y aislamiento por cuenta

*   **Configuración del socket:** [`src/main/transport/EmbeddedEvolutionService.ts`](../../src/main/transport/EmbeddedEvolutionService.ts) cambiará `syncFullHistory: true` y reenviará al `LeadIndexStore` los eventos `messaging-history.set`, `messaging-history.status`, `messages.upsert` (tanto `notify` como `append`, entrantes y salientes), `contacts.upsert`, `contacts.update` y `lid-mapping.update`.
*   **Particionado por cuenta:** Al abrir la conexión (`connection === 'open'`), `LeadIndexStore` se inicializa en `sender_storage/lead_index/<accountPhone>/`. Si el usuario hace `logout` y vincula otro número, se cambia de carpeta automáticamente sin mezclar historiales de cuentas distintas.
*   **Detección de sesiones heredadas (`legacy_needs_rescan`):** Si al conectar ya existía `evolution_auth` pero `meta.json` no registra ninguna recepción de `messaging-history.set` con `syncFullHistory: true`, el estado se marca como `legacy_needs_rescan`. Los mensajes en vivo siguen indexándose de inmediato, y el modal informa al usuario que puede pulsar **"Revincular WhatsApp para traer historial"** (acción bloqueada si `WhatsAppService.isCampaignActive()` es `true`).
*   **Progreso monotónico de sincronización:** Dado que Baileys v7 entrega fases múltiples (`INITIAL_BOOTSTRAP`, `RECENT`, `FULL`, `PUSH_NAME`) donde `progress` puede reiniciarse o detenerse antes de 100, `LeadIndexStore` calcula un porcentaje monotónico (`Math.max(prev, normalizedPhaseProgress)`) junto con contadores reales (`chatsIndexed`, `messagesIndexed`) y cierra en `100%` al recibir `isLatest === true` o `messaging-history.status` con `status === 'complete'`.

### 2. Almacenamiento ligero y normalización de mensajes

*   **Exclusión en ingesta:** Se descartan antes de persistir todos los JIDs de grupos (`@g.us`), estados (`status@broadcast`), canales (`@newsletter`), listas de difusión (`@broadcast`), mensajes de sistema (`0@s.whatsapp.net`) y el JID propio (`getOwnJid()`).
*   **Desenvoltura de mensajes (`unwrap`):** Se extraen textos de `conversation`, `extendedTextMessage.text`, `imageMessage.caption`, `videoMessage.caption`, `documentMessage.caption`, `buttonsResponseMessage.selectedDisplayText`, `listResponseMessage`, `templateButtonReplyMessage` e `interactiveResponseMessage`, desenvolviendo previamente contenedores `ephemeralMessage`, `viewOnceMessage`, `viewOnceMessageV2`, `editedMessage` y `documentWithCaptionMessage`. No se guardan binarios multimedia y el texto se trunca a 1,000 caracteres.
*   **Persistencia sin bloqueo:**
    *   `messages.jsonl`: escritura append-only en lotes (buffer en memoria con flush corto) con esquema `{ id, jid, altJid?, fromMe, tsMs, text }`. Al iniciar la cuenta o al superar un umbral de duplicados, se compacta atómicamente por `id`.
    *   `contacts.json` y `meta.json`: escritura atómica (`.tmp` + `rename`) con debounce para almacenar `{ savedName?, pushName?, verifiedName? }` y la tabla bidireccional `lidToPhone` / `phoneToLid`.

### 3. Unificación `@lid` ↔ teléfono y clave dual en FCSender

*   **Resolución canónica:** Al consultar o indexar, `LeadIndexStore` resuelve `@lid` a dígitos telefónicos consultando en orden: `remoteJidAlt`, el mapa acumulado de `lidPnMappings` / `lid-mapping.update`, y `sock.signalRepository.lidMapping.getPNForLID()`. Si un lead tiene mensajes bajo `@s.whatsapp.net` y bajo `@lid`, ambos se consolidan en un único registro de lead con teléfono.
*   **Modelo de clave dual (`targetId`):** Para leads `@lid` sin teléfono resoluble, la aplicación transporta el JID exacto `xxxx@lid` como identificador de envío en lugar de convertirlo a dígitos:
    *   En UI (`ContactItem`), los contactos llevan `isLid?: boolean`, `jid?: string` y `name?: string`; los chips `@lid` ocultan el selector de código de país y muestran su `pushName` o una etiqueta clara (`ID WhatsApp`) con distintivo visual.
    *   En `App.tsx`, `handleAddContacts` deduplica por clave canónica (`phone` normalizado o `@lid`), omite `checkWhatsAppBatch` para `@lid` y los marca listos para envío.
    *   En `BulkSenderService` y `EmbeddedEvolutionService`, `toJid()` respeta JIDs que ya incluyan `@`, `deduplicateTasks()` conserva intactos los `@lid`, `isRegisteredUser()` se omite para `@lid` y `BlacklistManager` admite tanto dígitos telefónicos como JIDs `@lid` exactos.

### 4. Motor de filtrado, exportación `.xlsx` y contratos IPC

*   **Filtros (`LeadExtractorService`):**
    *   **Fechas:** `startDate` y `endDate` en formato `YYYY-MM-DD` convertidos a límites de hora local (`00:00:00.000` y `23:59:59.999`), o modo rango total sin cota. Se evalúan contra `tsMs` de los mensajes del chat.
    *   **Palabra completa sin tildes:** Normalización `NFD` eliminando `[\u0300-\u036f]` y expresión regular Unicode `(?<![\p{L}\p{N}_])<términoEscapado>(?![\p{L}\p{N}_])` con bandera `iu`. Cuando hay texto, se aplica el filtro condicional de dirección (`received | sent | both`). Si el término está vacío, califican todos los chats con actividad en el rango.
    *   **Contactos agendados:** Se determina con `Boolean(contact?.savedName?.trim())`. El toggle aplica por igual a la carga en FCSender y al `.xlsx`.
    *   **Lista negra:** Cada candidato (por teléfono normalizado y por `@lid` si existe) se descarta automáticamente si coincide con `BlacklistManager.isBlacklisted()`.
*   **Exportación `.xlsx`:** Ejecutada en el proceso principal con `xlsx` + `dialog.showSaveDialog` (nombre sugerido `Leads_WhatsApp_YYYY-MM-DD.xlsx`). Incluye únicamente leads con teléfono resoluble (1 fila por lead) con columnas `Número | Nombre | Fecha(s) | Requerimiento(s)`:
    *   `Número`: almacenado explícitamente como texto (`+593...`, tipo `s`) para evitar notación científica.
    *   `Nombre`: `savedName || pushName || verifiedName || ''`.
    *   `Fecha(s)`: fechas únicas en formato local de los mensajes relevantes combinadas en la misma celda (sin celdas vacías).
    *   `Requerimiento(s)`: hasta los **primeros 5 mensajes recibidos** del lead dentro del rango, recortados y combinados en la misma celda; cualquier cadena que inicie con `=`, `+`, `-` o `@` se neutraliza con prefijo `'` para evitar inyección de fórmulas en Excel.
*   **Canales IPC nuevos (`whatsapp.ts` + `preload.ts`):**
    *   `leads-get-sync-status` (invoke) y `leads-sync-status` (evento push).
    *   `leads-relink-for-history` (invoke, protegido por `!isCampaignActive()`).
    *   `leads-extract` (invoke) y `leads-extract-progress` (evento push con `{ percent, stage, detail }`).
    *   `leads-export-excel` (invoke, devuelve `{ ok, filePath?, exportedCount, omittedLidCount, canceled? }`).

## Alternatives Considered

### Alternative A: Resumen semántico de `Requerimiento(s)` con LLM (API externa o modelo local)

*   **Pros**: Generaría una oración sintetizada en lenguaje natural (por ejemplo, *"Busca casa en centro de Ambato"*) incluso cuando el cliente escribe muchos mensajes informales.
*   **Cons**: Una API externa introduce gestión de API keys, costo por token, latencia adicional al generar el `.xlsx` y envío de conversaciones privadas de clientes a terceros. Un modelo local embebido aumenta el instalador de Windows en varios gigabytes y exige memoria/GPU fuera del alcance de equipos de oficina comunes.
*   **Reason for Rejection**: Rejected by author: mantener FCSender 100% local y sin costos ni dependencias externas en v1, reemplazándolo por recorte local de hasta los primeros 5 mensajes recibidos en el rango.

### Alternative B: Base de datos local con `better-sqlite3`

*   **Pros**: Consultas SQL indexadas por fecha y soporte nativo para FTS5 (búsqueda de texto completo) a escala de millones de filas.
*   **Cons**: Introduce un módulo nativo C++ adicional que requiere recompilación por versión de Electron/Node en Windows (`electron-builder` / NSIS), elevando la fragilidad de compilación y empaquetado para un volumen operativo esperado menor a 200 leads por campaña.
*   **Reason for Rejection**: Descartado por complejidad de empaquetado innecesaria frente a JSONL append-only + JSON atómico, que opera en milisegundos sin dependencias nativas.

### Alternative C: Persistir todo el historial en un único archivo JSON reescrito en cada evento

*   **Pros**: Implementación inicial más corta al usar un solo archivo `JSON.stringify` / `JSON.parse`.
*   **Cons**: Reescribir varios megabytes en cada `messages.upsert` o ráfaga de `messaging-history.set` bloquea el bucle de eventos del proceso principal y aumenta el riesgo de corrupción si Electron se cierra abruptamente.
*   **Reason for Rejection**: Descartado por riesgo de bloqueo de I/O y corrupción de datos frente al esquema JSONL append-only con compactación periódica.

### Alternative D: Mostrar números de teléfono ficticios ("mock") en la UI para leads `@lid`

*   **Pros**: Permitiría reutilizar sin cambios los chips de teléfono de `CampaignView` sin diseñar una visualización diferenciada para `@lid`.
*   **Cons**: Rompe `toJid()` (que agrega `@s.whatsapp.net`), falla `onWhatsApp()`, invalida la deduplicación entre búsquedas, rompe el registro en `BlacklistManager` y conlleva el riesgo de intentar enviar mensajes a números reales inexistentes o ajenos.
*   **Reason for Rejection**: Rejected by author: tras validar los riesgos en validación, deduplicación y envío, se eligió soporte nativo de clave dual (`phone` / `@lid`) con etiqueta clara en la UI.

### Alternative E: Nueva pestaña dedicada en la barra lateral (`Sidebar.tsx`)

*   **Pros**: Más espacio vertical fijo en pantalla para filtros y tabla de resultados.
*   **Cons**: Separa la extracción de leads del lugar donde el usuario arma la audiencia de su campaña, obligando a cambiar de vista para verificar si los contactos ya quedaron cargados junto a los ingresos manuales o de Excel.
*   **Reason for Rejection**: Descartado frente a un botón **"Extraer Leads"** dentro de la sección de Audiencia de [`src/renderer/components/CampaignView.tsx`](../../src/renderer/components/CampaignView.tsx) que abre un modal dedicado.

### Alternative F: Forzar `logout` automático al actualizar para activar `syncFullHistory: true`

*   **Pros**: Garantizaría que todas las sesiones activas reciban historial completo inmediatamente tras actualizar la versión.
*   **Cons**: Desconecta sorpresivamente a usuarios que solo quieren enviar campañas con sus listas actuales y podría interrumpir flujos operativos en horario laboral.
*   **Reason for Rejection**: Rejected by author: se mantiene intacta la sesión activa indexando mensajes nuevos desde el primer momento y se ofrece revinculación contextual dentro del modal cuando el usuario requiera historial previo.

## Non-Functional Requirements

*   **Privacidad y Seguridad:** Todo el historial indexado y la extracción permanecen 100% locales bajo `app.getPath('userData')/sender_storage/lead_index/<accountPhone>/`. No se envían conversaciones a APIs externas. Las celdas de texto exportadas a `.xlsx` neutralizan prefijos de fórmulas (`=`, `+`, `-`, `@`).
*   **Rendimiento y Almacenamiento:** Al omitir multimedia y truncar textos a 1,000 caracteres, 50,000 mensajes ocupan aproximadamente 6–10 MB en disco. Las consultas sobre el rango típico (<200 leads) se resuelven en menos de 150 ms; la escritura append-only en JSONL evita congelar el proceso principal al recibir ráfagas de mensajes.
*   **Compatibilidad y Despliegue:** Totalmente compatible hacia atrás con sesiones existentes (`evolution_auth`) y archivos `blacklist.json` / `queueStore` actuales. No se fuerza cierre de sesión al actualizar; los usuarios heredados pueden seguir enviando campañas y revincular solo cuando necesiten historial anterior.

--------------------------------------------------------------------------------

## Detailed Implementation Plan

### Target Files to Create/Modify

#### 1. `src/shared/leadTypes.ts` (Create)

*   **Type / Scope**: Contratos TypeScript compartidos entre `main`, `preload` y `renderer`.
*   **Proposed Changes**: Definir los tipos compartidos para evitar divergencia entre procesos:
    *   `LeadSyncPhase = 'disconnected' | 'legacy_needs_rescan' | 'syncing' | 'ready'`
    *   `LeadSyncStatus`: `{ phase, accountPhone?, percent, chatsIndexed, messagesIndexed, historySyncEnabledAt?, message }`
    *   `LeadMessageDirection = 'received' | 'sent' | 'both'`
    *   `LeadExtractionFilter`: `{ dateMode: 'range' | 'all', startDate?: string, endDate?: string, keyword?: string, direction: LeadMessageDirection, includeSavedContacts: boolean }`
    *   `LeadExtractProgress`: `{ percent: number, stage: 'reading' | 'filtering' | 'resolving' | 'done', detail: string }`
    *   `ExtractedLead`: `{ targetId: string, isLid: boolean, phone?: string, lidJid?: string, name: string, isSavedContact: boolean, dates: string[], requirements: string[], matchCount: number }`
    *   `LeadExtractionResult`: `{ leads: ExtractedLead[], totalFound: number, phoneCount: number, lidOnlyCount: number, excludedSavedCount: number, excludedBlacklistedCount: number }`
    *   `LeadExcelExportResult`: `{ ok: boolean, filePath?: string, exportedCount: number, omittedLidCount: number, canceled?: boolean, error?: string }`
    *   Utilidad pura `isLidRecipient(value: string): boolean` y `getCanonicalTargetId(value: string): string` (preserva `@lid` en minúsculas; normaliza teléfonos a dígitos).
*   **Rationale**: Centralizar el esquema de datos y las reglas de clave dual (`phone` vs `@lid`) evita inconsistencias entre `App.tsx`, `BulkSenderService`, `BlacklistManager` y el extractor.

#### 2. `src/main/services/leadIndexStore.ts` (Create)

*   **Type / Scope**: Servicio de persistencia e indexación local por cuenta en el proceso principal.
*   **Proposed Changes**:
    *   Administrar el directorio `path.join(storageDir, 'lead_index', accountPhone)` con tres archivos: `meta.json`, `contacts.json` y `messages.jsonl`.
    *   Exponer métodos de ingesta invocados desde `EmbeddedEvolutionService`:
        *   `attachAccount(accountPhone: string, hadExistingAuthBeforeStart: boolean)`
        *   `detachAccount()`
        *   `ingestHistorySet(payload)` (chats, contacts, messages, progress, isLatest, syncType, lidPnMappings)
        *   `ingestHistoryStatus(status)` (`complete` / `paused`)
        *   `ingestMessagesUpsert(messages, type)`
        *   `ingestContactsUpsert(contacts)` y `ingestContactsUpdate(contacts)`
        *   `ingestLidMappings(mappings)`
    *   Implementar desenvoltura (`unwrap`) de mensajes (`ephemeralMessage`, `viewOnceMessage`, `viewOnceMessageV2`, `editedMessage`, `documentWithCaptionMessage`) y extracción de texto desde `conversation`, `extendedTextMessage.text`, `imageMessage.caption`, `videoMessage.caption`, `documentMessage.caption`, `buttonsResponseMessage`, `listResponseMessage`, `templateButtonReplyMessage` e `interactiveResponseMessage`, truncando a 1,000 caracteres.
    *   Descartar JIDs de `@g.us`, `status@broadcast`, `@newsletter`, `@broadcast`, `0@s.whatsapp.net` y el propio número conectado.
    *   Mantener un buffer de escritura para `messages.jsonl` (flush asíncrono con debounce de 250 ms y compactación por `id` al arranque si supera el umbral de duplicados) y escritura atómica (`.tmp` + `rename`) para `contacts.json` y `meta.json`.
    *   Mantener progreso monotónico (`Math.max(prev, computed)`) y emitir `onSyncStatus(status)` en cambios relevantes.
    *   Exponer `getSyncStatus()`, `readAllMessages()`, `getContactsSnapshot()` y `resolvePhoneForLid(lidJid, fallbackResolver?)`.
*   **Rationale**: Provee almacenamiento ligero, rápido y seguro ante cierres inesperados sin dependencias nativas ni mezcla de cuentas.

#### 3. `src/main/services/leadExtractorService.ts` (Create)

*   **Type / Scope**: Motor de consulta, filtrado, agregación y exportación `.xlsx` en el proceso principal.
*   **Proposed Changes**:
    *   `extractLeads(filter: LeadExtractionFilter, onProgress?: (p: LeadExtractProgress) => void)`:
        1. Emite progreso por etapas (`reading` -> `filtering` -> `resolving` -> `done`).
        2. Calcula límites de fecha en **hora local** (`startMs = 00:00:00.000`, `endMs = 23:59:59.999`) si `dateMode === 'range'`.
        3. Compila matcher Unicode de palabra completa sin tildes cuando `keyword.trim()` no está vacío (`NFD` sin `[\u0300-\u036f]`, regex `(?<![\p{L}\p{N}_])<escaped>(?![\p{L}\p{N}_])` con bandera `iu`) y aplica `direction` (`received | sent | both`).
        4. Agrupa mensajes por identidad canónica unificada (`phoneDigits` si el `@lid` tiene mapeo, o `@lid` si no tiene teléfono), combinando historiales que hayan llegado por ambos JIDs.
        5. Filtra contactos agendados (`Boolean(contact?.savedName?.trim())`) cuando `includeSavedContacts === false` y cuenta los descartados.
        6. Verifica `BlacklistManager.isBlacklisted()` tanto por teléfono normalizado como por `@lid` asociado y cuenta los descartados.
        7. Construye `ExtractedLead[]`: ordena mensajes del rango cronológicamente, recopila fechas únicas formateadas en hora local (`DD/MM/YYYY`), y para `requirements` toma hasta los **primeros 5 mensajes recibidos** del lead dentro del rango, limpiando saltos múltiples y recortando a longitud segura por mensaje.
    *   `exportLeadsToExcel(window, leads: ExtractedLead[])`:
        1. Filtra leads con `phone` resoluble y contabiliza `omittedLidCount`.
        2. Abre `dialog.showSaveDialog(window, ...)` con nombre sugerido `Leads_WhatsApp_YYYY-MM-DD.xlsx`.
        3. Construye hoja `Leads` con `xlsx` (SheetJS), columnas `Número | Nombre | Fecha(s) | Requerimiento(s)`, una fila por lead, combinando múltiples fechas con ` | ` y múltiples requerimientos con salto de línea (o ` | `), forzando tipo texto (`t: 's'`) en `Número` y neutralizando prefijos de fórmulas (`=`, `+`, `-`, `@`) con `'`.
*   **Rationale**: Mantiene toda la lógica de negocio y generación de `.xlsx` fuera del renderer, testeable y consistente con `ExcelReportGenerator`.

#### 4. `src/renderer/components/LeadExtractorModal.tsx` (Create)

*   **Type / Scope**: Componente React modal para el flujo completo de extracción de leads.
*   **Proposed Changes**:
    *   Estados internos del modal: `idle/filters`, `syncing_warning` (cuando `phase === 'legacy_needs_rescan'` o `'syncing'`), `extracting` (spinner circular SVG con porcentaje dinámico y texto descriptivo de etapa) y `results`.
    *   Controles de filtro:
        *   Selector de rango de fechas (`Rango personalizado` con inputs `Desde`/`Hasta` + opción `Rango total / máximo`).
        *   Campo de término de búsqueda opcional (placeholder con ejemplo `'mayo'`, `'Mayorista'`, indicando coincidencia de palabra completa sin tildes).
        *   Selector condicional de dirección (`Recibidos` / `Enviados` / `Ambos`) visible **solo** cuando el campo de término tiene texto.
        *   Toggle **"Incluir contactos agendados"** con texto aclaratorio (aplica a FCSender y Excel).
    *   Banner contextual si `syncStatus.phase === 'legacy_needs_rescan'` con botón **"Revincular WhatsApp para traer historial"** (deshabilitado si `isSending` es `true`), y barra/spinner de sincronización en vivo si `phase === 'syncing'`.
    *   Vista de resultados:
        *   Mensaje claro de finalización con total de leads encontrados y desglose (cuántos con teléfono, cuántos `@lid` enviables en FCSender y omitidos del Excel, cuántos descartados por agendados y blacklist).
        *   Botón **"Agregar a FCSender"** (deshabilitado si `isSending` es `true` o si `totalFound === 0`), notificando cuántos fueron agregados y cuántos se omitieron por ya existir en la lista.
        *   Botón **"Descargar base en excel"** (deshabilitado si `phoneCount === 0`).
        *   Texto clicable inferior **"Iniciar nueva búsqueda"** que limpia resultados y regresa al formulario de filtros.
*   **Rationale**: Implementa exactamente la UX solicitada con feedback continuo y sin fragmentar la vista de campaña.

#### 5. [`src/main/transport/EmbeddedEvolutionService.ts`](../../src/main/transport/EmbeddedEvolutionService.ts) (Modify)

*   **Type / Scope**: Capa de transporte Baileys v7.
*   **Proposed Changes**:
    *   Cambiar `syncFullHistory: true` en `makeWASocket`.
    *   Registrar detección previa de `evolution_auth` antes de `start()` para informar a `LeadIndexStore` si se trata de una sesión heredada.
    *   Aceptar callbacks o referencia a `LeadIndexStore` para reenviar `messaging-history.set`, `messaging-history.status`, `messages.upsert` (entrantes y salientes, `notify` y `append`), `contacts.upsert`, `contacts.update` y `lid-mapping.update`.
    *   En `messages.upsert` para opt-out (`onIncomingText`), resolver el remitente conservando `@lid` si no tiene teléfono resoluble, de modo que un `@lid` que responda `STOP`/`BAJA` pueda registrarse en `BlacklistManager`.
    *   Actualizar `toJid(recipient)`: si `recipient` ya contiene `@` (por ejemplo `@lid` o `@s.whatsapp.net`), retornarlo intacto; en caso contrario limpiar dígitos y agregar `@s.whatsapp.net`.
    *   Actualizar `isRegisteredUser(recipient)`: si `isLidRecipient(recipient)`, retornar inmediatamente `{ exists: true, verified: true, jid: recipient }` sin llamar `sock.onWhatsApp()`.
    *   Exponer helper `resolveLidToPhone(lidJid: string): Promise<string | null>` consultando `sock.signalRepository?.lidMapping?.getPNForLID(lidJid)`.
*   **Rationale**: Habilita la captura de historial/eventos en Baileys v7 y el envío nativo a `@lid` sin romper los envíos telefónicos actuales.

#### 6. [`src/main/services/blacklistManager.ts`](../../src/main/services/blacklistManager.ts) (Modify)

*   **Type / Scope**: Servicio de lista negra (`blacklist.json`).
*   **Proposed Changes**:
    *   Usar `getCanonicalTargetId()` en `init()`, `isBlacklisted()`, `add()` y `remove()` para aceptar tanto dígitos telefónicos normalizados como JIDs `@lid` exactos.
    *   Mantener compatibilidad total con entradas existentes en `blacklist.json`.
*   **Rationale**: Permite filtrar y bloquear leads `@lid` que respondan `STOP`/`BAJA` o sean excluidos manualmente.

#### 7. [`src/main/bulkSender.ts`](../../src/main/bulkSender.ts) (Modify)

*   **Type / Scope**: Motor de envíos masivos.
*   **Proposed Changes**:
    *   Actualizar `deduplicateTasks()` para deduplicar usando `getCanonicalTargetId(t.number)` en lugar de `.replace(/\D/g, '')`, preservando JIDs `@lid`.
    *   En el bucle de envío (`processQueue`), detectar `isLidRecipient(task.phone)`: omitir `isRegisteredUser()` (usando `resolvedJid = task.phone`), y formatear logs de ventana sin anteponer `+` cuando el destinatario sea `@lid`.
*   **Rationale**: Evita que el motor destruya JIDs `@lid` o los marque como inválidos en `onWhatsApp()`.

#### 8. [`src/main/services/excelReportGenerator.ts`](../../src/main/services/excelReportGenerator.ts) (Modify)

*   **Type / Scope**: Generador de reportes de envío de campaña.
*   **Proposed Changes**:
    *   En el formateo de la columna de destinatario, si `isLidRecipient(r.phone)` es `true`, mostrar el identificador `r.phone` tal cual (o etiqueta `ID WhatsApp (...)`) en lugar de `+${r.phone.replace(/\D/g, '')}`.
*   **Rationale**: Evita que los reportes de campañas enviadas a leads `@lid` muestren números malformados con `+`.

#### 9. [`src/main/whatsapp.ts`](../../src/main/whatsapp.ts) (Modify)

*   **Type / Scope**: Orquestador principal y handlers IPC.
*   **Proposed Changes**:
    *   Instanciar `LeadIndexStore` y `LeadExtractorService`, conectándolos a `EmbeddedEvolutionService`, `BlacklistManager` y `window.webContents`.
    *   Registrar los handlers IPC: `leads-get-sync-status`, `leads-relink-for-history` (bloqueado si `isCampaignActive()`, invoca `evolution.logout()` para generar QR fresco), `leads-extract` (emitiendo `leads-extract-progress`) y `leads-export-excel`, limpiándolos en `dispose()` junto con los demás canales.
    *   Actualizar `handleIncomingMessage` para formatear correctamente el log de opt-out cuando el remitente es `@lid`.
*   **Rationale**: Expone de forma segura y controlada el extractor al renderer respetando el ciclo de vida de campañas activas.

#### 10. [`src/main/preload.ts`](../../src/main/preload.ts) (Modify)

*   **Type / Scope**: Puente `contextBridge` entre `main` y `renderer`.
*   **Proposed Changes**:
    *   Exponer en `window.electronAPI`: `getLeadSyncStatus`, `onLeadSyncStatus`, `relinkForLeadHistory`, `extractLeads`, `onLeadExtractProgress` y `exportLeadsExcel`.
*   **Rationale**: Mantiene el aislamiento de contexto de Electron con tipado estricto.

#### 11. [`src/renderer/types.ts`](../../src/renderer/types.ts) (Modify)

*   **Type / Scope**: Tipos de UI y declaración global de `window.electronAPI`.
*   **Proposed Changes**:
    *   Re-exportar los tipos de `src/shared/leadTypes.ts`.
    *   Extender `ContactItem` con `isLid?: boolean`, `jid?: string` y `name?: string`.
    *   Declarar los 6 métodos nuevos en `Window['electronAPI']`.
*   **Rationale**: Tipado completo para `App.tsx`, `CampaignView.tsx` y `LeadExtractorModal.tsx`.

#### 12. [`src/renderer/App.tsx`](../../src/renderer/App.tsx) (Modify)

*   **Type / Scope**: Estado global de la aplicación y coordinación de contactos/envíos.
*   **Proposed Changes**:
    *   Mantener estado `leadSyncStatus` suscrito a `onLeadSyncStatus` y cargado con `getLeadSyncStatus`.
    *   Agregar handler `handleAddExtractedLeads(leads: ExtractedLead[])` (o extender `handleAddContacts`) que normalice teléfonos con `detectAndFormatPhone`, construya `ContactItem` para `@lid` con `validation: 'valid'`, deduplicando contra `contacts` existentes mediante `getCanonicalTargetId` (teléfono normalizado o `@lid`) y retornando `{ addedCount, duplicateCount }`.
    *   Actualizar `handleStartSend` para preservar `c.jid` cuando `c.isLid` en lugar de aplicar `.replace(/\D/g, '')`.
    *   Actualizar `onBulkSenderProgress` para emparejar eventos de progreso por clave canónica (`getCanonicalTargetId`).
    *   Renderizar `LeadExtractorModal` controlado por estado `isLeadModalOpen`.
*   **Rationale**: Conecta la extracción con la audiencia viva de FCSender garantizando cero duplicados y envío correcto para `@lid`.

#### 13. [`src/renderer/components/CampaignView.tsx`](../../src/renderer/components/CampaignView.tsx) (Modify)

*   **Type / Scope**: Vista principal de armado de campaña.
*   **Proposed Changes**:
    *   Agregar botón **"Extraer Leads"** en la barra de acciones de la sección Audiencia (junto a carga manual / importar Excel), habilitado cuando WhatsApp está conectado (`status === 'READY'`).
    *   En la lista de chips de contactos, cuando `contact.isLid` es `true`, ocultar el selector de país (`CountryPickerPopover`) y mostrar el nombre de perfil o etiqueta `ID WhatsApp` con badge diferenciador.
*   **Rationale**: Integra el punto de entrada del extractor en el flujo habitual y evita confusión visual con chips `@lid`.

#### 14. [`src/renderer/components/BlacklistView.tsx`](../../src/renderer/components/BlacklistView.tsx) (Modify)

*   **Type / Scope**: Vista de lista de exclusiones.
*   **Proposed Changes**:
    *   Formatear las entradas `@lid` sin anteponer `+` (mostrando etiqueta `ID WhatsApp`), manteniendo `+número` para teléfonos normales.
*   **Rationale**: Evita errores visuales si un lead `@lid` responde `STOP`/`BAJA` y aparece en la vista de exclusiones.

### Verification Plan

*   **Compilation/Build**: Ejecutar `npm run build` (`tsc -b && vite build`) sin errores de TypeScript ni de empaquetado de Electron.
*   **Static Analysis & Linting**: Ejecutar `npm run lint` (`eslint .`) sin errores nuevos.
*   **Pruebas unitarias / verificación de lógica pura**:
    *   Validar `LeadExtractorService` con casos de prueba automatizados (script de verificación con Node/TSX):
        *   Palabra completa Unicode: `'mayo'` coincide con `"1ero de mayo"` y `"MAYO!"`, pero **no** con `"mayorista"` ni `"mayonesa"`; `'camion'` coincide con `"camión"`.
        *   Límites de fecha en hora local (`00:00:00.000`–`23:59:59.999`) incluyendo leads recurrentes con historial antiguo y mensaje reciente en el rango.
        *   Dirección condicional: solo aplicada cuando hay término; vacía devuelve todos los chats con actividad en el rango.
        *   Toggle de agendados (`savedName` presente vs solo `pushName`) y exclusión de `@g.us`, `status@broadcast`, `@newsletter` y `BlacklistManager`.
        *   Unificación `@lid` + `@s.whatsapp.net` del mismo cliente sin duplicarlo.
        *   `Requerimiento(s)`: toma máximo los primeros 5 mensajes recibidos en el rango, sin celdas vacías, y neutraliza prefijos `=`, `+`, `-`, `@` en `.xlsx`.
*   **Pruebas manuales E2E en Electron (`npm run dev`)**:
    *   **CUJ 1 & 4:** Extraer campaña A (`'mayo'`), agregar a FCSender, pulsar **"Iniciar nueva búsqueda"**, extraer campaña B (`'Mayorista'`) con un lead en común y verificar cero duplicados en la lista de destinatarios y envío funcional tanto a teléfono como a `@lid`.
    *   **CUJ 2:** Exportar `.xlsx`, abrirlo en Excel y verificar que `Número` no aparece en notación científica, cada lead ocupa una sola fila con fechas y hasta 5 requerimientos combinados, y los `@lid` sin teléfono fueron omitidos con aviso claro.
    *   **CUJ 3:** Probar arranque con `evolution_auth` existente sin `lead_index` (verificando estado `legacy_needs_rescan`, bloqueo de revinculación durante envío activo y sincronización monotónica tras revincular) y cambio de cuenta por `logout` (verificando aislamiento de carpetas en `sender_storage/lead_index/<accountPhone>/`).

--------------------------------------------------------------------------------

*Drafted with EGM*
