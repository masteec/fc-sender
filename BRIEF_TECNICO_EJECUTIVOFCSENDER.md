# BRIEF TÉCNICO Y EJECUTIVO DE VALORACIÓN TECNOLÓGICA

**Proyecto:** FCSender Evolution (`v1.0` → `v2.2.3`)  
**Tipo de Activo:** Software de Escritorio Corporativo de Distribución, Validación y Extracción de Comunicaciones vía WhatsApp  
**Periodo Analizado:** Enero – Diciembre 2026  
**Propósito:** Respaldo técnico-financiero para propuesta formal de licenciamiento, transferencia tecnológica, migración de infraestructura y contrato de soporte.

---

## 1. FICHA DE ARQUITECTURA Y DIFICULTAD TÉCNICA

### 1.1 Stack Tecnológico y Motores Integrados
Basado en la auditoría de `stack_tecnologico.txt` (`package.json`) y la arquitectura del código fuente, **FCSender Evolution** es una aplicación de escritorio nativa empaquetada para Windows, construida sobre un ecosistema moderno de alto rendimiento:

| Capa | Tecnologías / Motores | Función Crítica |
| :--- | :--- | :--- |
| **Runtime de Escritorio y Empaquetado** | Electron 41.2, `electron-builder` 26.8 (NSIS), `electron-updater` 6.1 | Aplicación Windows nativa con instalador `.exe`, aislamiento de procesos (`contextBridge`/IPC) y actualizaciones automáticas OTA. |
| **Motor de Protocolo WhatsApp** | Evolution Engine (`@whiskeysockets/baileys` v7 + `whatsapp-rust-bridge` en Rust/WASM) | Conexión binaria directa vía protocolo criptográfico **Noise WebSocket Multi-Device** (reemplazando la arquitectura inicial basada en Puppeteer/Chromium headless). |
| **Procesamiento Multimedia Nativo** | `sharp` (bindings nativos C++/libvips), FFmpeg / inyección ISOBMFF | Mutación criptográfica por destinatario (**Píxel Fantasma 2.0** para imágenes y **Vector Fantasma** para video MP4/MOV con `+faststart`). |
| **Interfaz de Usuario (Frontend)** | React 19, TypeScript 6, Vite 8, Tailwind CSS v4, Framer Motion, Lucide | UI corporativa reactiva de alta densidad con métricas en tiempo real, QR integrado, *pills* inteligentes y cálculo de ETA en vivo. |
| **Datos, Auditoría y Extracción** | SheetJS (`xlsx` 0.20), índice local persistente, `pino`, `qrcode` | Importación masiva, extracción directa de leads desde WhatsApp con soporte nativo `@lid`, lista negra atómica (*Opt-Out*) y exportación a Excel. |

### 1.2 Nivel de Complejidad: Por qué supera un desarrollo web convencional
Un sitio o sistema web tradicional se limita a formularios CRUD sobre un servidor HTTP. **FCSender Evolution** corresponde a ingeniería de software de **alta complejidad (Nivel Senior / Arquitectura de Sistemas)** por cinco razones técnicas irrefutables:

1. **Ingeniería de Protocolo en Tiempo Real (Zero-Browser):** La migración desde automatización *headless* (Puppeteer/Chromium, ~600 MB de RAM) a sockets binarios nativos con puente en Rust redujo la huella de memoria a ~30 MB y eliminó dependencias externas (sin Docker, Redis ni navegadores en los equipos de las agencias). Mantener estabilidad ante cambios no documentados de los servidores de WhatsApp (como cierres de sesión error `428`, sincronización `syncFullHistory` y traducción de identificadores privados `@lid`) exige ingeniería inversa y mantenimiento especializado continuo.
2. **Procesamiento Binario y Criptográfico al Vuelo:** Cada imagen y video enviado se transforma individualmente en milisegundos (eliminación de metadatos EXIF/ICC, micro-variación perceptual e inyección de cajas `free` en contenedores ISOBMFF) para generar firmas MD5/SHA256 únicas por destinatario y proteger la reputación de las líneas corporativas.
3. **Máquinas de Estado, Concurrencia y Resiliencia:** El despacho masivo coordina múltiples procesos asíncronos simultáneos: simulación de presencia humana (`available` → `composing` sostenido → `paused`), intervalos gaussianos, pausas por lotes, detección en tiempo real de respuestas de baja (*Opt-Out*), validación previa (`onWhatsApp`) y recuperación automática de sesiones sin caer en bucles de reconexión.
4. **Seguridad de Escritorio (IPC) y Empaquetado Nativo:** Requiere empaquetar módulos nativos compilados (`.node`, `.wasm` para `sharp` y `whatsapp-rust-bridge`) fuera del contenedor ASAR (`asarUnpack`), asegurando que el instalador funcione *out-of-the-box* en equipos Windows con distintos niveles de permisos corporativos.
5. **Distribución OTA (Over-The-Air):** Integra un ciclo completo de compilación, publicación de *releases* y auto-actualización remota para todas las estaciones de trabajo desplegadas.

---

## 2. CRONOLOGÍA DE VERSIONES Y EVOLUCIÓN (ENERO – DICIEMBRE 2026)

### 2.1 Hitos Clave del Ciclo de Vida
Según `historial_commits.txt` y `estadisticas_esfuerzo.txt` (donde solo los últimos 9 commits contabilizados suman **+12,304 líneas añadidas y -3,747 eliminadas** en 99 archivos modificados, sin contar la base inicial v1.0 ni la reescritura completa de v2.0):

| Fase / Hito | Periodo | Commits / Versiones | Alcance Técnico y Valor de Negocio |
| :--- | :--- | :--- | :--- |
| **Fase 1: MVP y Operación Inicial (v1.0)** | Ene – Abr 2026 | Desarrollo inicial y consolidación en repo (`238211f`, 23 Abr) | Prototipo funcional y puesta en producción inicial sobre automatización *headless* (Puppeteer / `whatsapp-web.js`). Validación de flujos de envío masivo y adopción operativa temprana. |
| **Fase 2: Re-arquitectura Mayor (v2.0.0)** | May – Ago 2026 | `5a97c29`, `a9147d7` (21 Ago) | **Reescritura estructural del motor:** eliminación total de Puppeteer y migración a Evolution/Baileys WebSocket. Incorporación de Lista Negra (*Opt-Out*) persistente, validación previa de números y documentación técnica formal. |
| **Fase 3: Multimedia Avanzada y Anti-Ban (v2.1.0 – v2.1.1)** | Sep – Oct 2026 | `2eb14b1`, `1def251` (15 Oct) | Soporte de video con **Vector Fantasma**, presencia de escritura sostenida, auto-reporte ejecutivo, Spintax flexible, parser tolerante a formatos telefónicos y resolución de rutas de video en Windows (`webUtils` + fallback temporal). |
| **Fase 4: Rediseño Corporativo y UX (v2.1.2)** | Nov 2026 | `7b13bc0`, `23b5770` (16 Nov) | Refactorización masiva de interfaz (**50 archivos, +7,831 / -3,298 líneas**): UI/UX corporativo FC, motor Evolution QR integrado, *pills* inteligentes, verificación *on-demand*, ETA en vivo y corrección de empaquetado para `electron-updater`. |
| **Fase 5: Inteligencia de Leads y Estabilidad de Protocolo (v2.2.0 – v2.2.3)** | Dic 2026 | `1e5fc26`, `8635a77`, `1953d8b`, `b4c4c98` (01 Dic) | Nuevo módulo de **extracción directa de leads desde WhatsApp** con índice local, soporte nativo `@lid` y exportación Excel (**+3,146 líneas**). Tres parches críticos de estabilidad: control de bucles de reconexión, regeneración manual de QR, firma `Browsers.windows('Chrome')` e identificación `FCSender Evolution` para eliminar desconexiones error `428`. |

### 2.2 Estimación de Horas Reales de Ingeniería Acumuladas (Ene – Dic 2026)
La estimación contempla ingeniería efectiva (investigación, arquitectura, desarrollo, pruebas de campo anti-ban, empaquetado Windows y despliegues), no únicamente tiempo de escritura de código:

| Rubro de Ingeniería | Horas Estimadas | Justificación Técnica |
| :--- | :---: | :--- |
| Arquitectura y desarrollo MVP v1.0 (Puppeteer / pruebas iniciales) | 110 – 140 h | Diseño inicial, automatización de navegador, flujos de campaña y estabilización temprana. |
| Re-arquitectura v2.0 (Migración a Baileys/Evolution, Opt-Out, validación) | 140 – 170 h | Cambio total de motor, manejo de protocolo Noise/WebSocket, resolución `@lid` y persistencia. |
| Motores multimedia (Píxel Fantasma 2.0, Vector Fantasma, presencia humana) | 70 – 90 h | Integración nativa `sharp`/FFmpeg/ISOBMFF, pruebas de entrega real y calibración anti-bloqueo. |
| Rediseño UI/UX Corporativo FC y módulo de Extracción de Leads (v2.1.2–v2.2.0) | 110 – 130 h | +10,977 líneas nuevas en dos entregas mayores, indexación local y exportación estructurada. |
| Empaquetado Electron, OTA, QA en Windows y parches de protocolo (v2.2.1–v2.2.3) | 60 – 80 h | Resolución de dependencias nativas (`asarUnpack`, `universalify`), manejo de errores `428` y *releases*. |
| **TOTAL INGENIERÍA DE SOFTWARE ACUMULADA** | **490 – 610 h** | **Equivalente a ~3.5 a 4 meses-hombre de un Ingeniero Senior dedicado a tiempo completo.** |

---

## 3. MATRIZ DE ESCALABILIDAD (INTERNO → LOCAL → MULTI-AGENCIA)

El sistema evolucionó orgánicamente desde una herramienta de prueba hasta convertirse en un habilitador operativo desplegable en múltiples sedes a nivel nacional:

| Etapa de Madurez | Perfil Operativo | Retos Técnicos Resueltos para Escalar |
| :--- | :--- | :--- |
| **1. Prueba Interna (Piloto)** | Operación técnica controlada en un solo equipo; dependencia de navegador Chromium local. | Viabilidad de envíos por lotes, lectura de bases Excel/CSV y validación básica de mensajes. |
| **2. Operación en Sede Local** | Uso diario por personal no técnico en una oficina; mayor volumen de contactos y creatividades (imagen/video). | Eliminación de bloqueos mediante **Píxel/Vector Fantasma** y ritmo humano; incorporación de **Lista Negra (Opt-Out)** y validación previa de números para proteger las líneas comerciales. |
| **3. Escalamiento Multi-Agencia Nacional** | Despliegue simultáneo en múltiples sucursales y estaciones Windows con distintos operadores, líneas independientes y alta rotación de personal. | • **Cero fricción de instalación:** instalador Windows `.exe` (NSIS) 100% autónomo (30 MB RAM, sin instalar Chrome/Docker/BD).<br>• **Actualización centralizada (OTA):** `electron-updater` permite corregir cambios del protocolo de WhatsApp (ej. error `428`) en todas las agencias sin intervención presencial.<br>• **Aislamiento de sesiones e índices locales:** cada agencia gestiona su propia sesión QR, índice local de leads y lista negra sin colisiones ni saturación de un servidor central.<br>• **UX a prueba de errores operativos:** botones de regeneración de QR, *pills* inteligentes, ETA en vivo y auto-reportes de auditoría para supervisión gerencial. |

---

## 4. COSTO OCULTO DE IMPLEMENTACIÓN Y CAPACITACIÓN CONTINUA

En proyectos corporativos desplegados en red de agencias, el desarrollo del código representa solo una parte del valor real entregado. Durante 2026 se ha absorbido de manera continua un **costo operativo oculto** de adopción y soporte que en el mercado se factura bajo esquemas de *Implementation, Support SLA & Training*:

1. **Soporte Técnico y Resolución de Incidencias en Vivo:**
   - Atención directa ante cambios repentinos de WhatsApp (como desconexiones masivas `428` o cambios en el formato `@lid`), problemas de antivirus/permisos en equipos Windows de agencias, recuperación de sesiones y diagnóstico de bases de datos mal formateadas.
   - *Estimación conservadora (Ene–Dic 2026):* 8 a 12 horas mensuales ≈ **90 – 130 horas/año**.
2. **Capacitación Recurrente (Local, Seccional y Nacional):**
   - La rotación natural de personal en agencias obliga a repetir inducciones sobre buenas prácticas anti-ban, preparación de plantillas Excel, uso de Spintax, extracción de leads y manejo de Opt-Out. Sin esta capacitación continua, un operador mal entrenado puede provocar el bloqueo de una línea comercial en minutos.
   - *Estimación conservadora (jornadas locales, seccionales y nacionales):* **40 – 70 horas/año** en sesiones en vivo, acompañamiento y material guía.
3. **Impacto Económico Consolidado:**
   - El acompañamiento continuo suma entre **130 y 200 horas adicionales** de consultoría técnica y transferencia operativa en 2026, que hasta la fecha han subsidiado la curva de aprendizaje de la organización sin un contrato de mantenimiento vigente.

---

## 5. RIESGO OPERATIVO Y JUSTIFICACIÓN DE MIGRACIÓN / LICENCIAMIENTO

### 5.1 Situación Actual: Casi un año de operación productiva sin licenciamiento formal
Desde enero de 2026, la organización ha utilizado y escalado la plataforma en producción —beneficiándose de cinco ciclos mayores de evolución hasta la versión `v2.2.3`— sin un acuerdo formal de licenciamiento, propiedad intelectual ni nivel de servicio (SLA). Regularizar esta situación no es solo un asunto comercial, sino una **decisión crítica de continuidad de negocio y gobierno de TI**.

### 5.2 Evidencia de Riesgos Críticos de Continuidad y Auditoría
El análisis directo de `stack_tecnologico.txt` (`package.json`, líneas 87–94) expone una vulnerabilidad estructural inmediata en la cadena de suministro del software:

```json
"publish": [
  {
    "provider": "github",
    "owner": "masteec",
    "repo": "fc-sender",
    "releaseType": "release"
  }
]
```

Mantener herramientas críticas vinculadas a cuentas personales del desarrollador (repositorios GitHub personales como `masteec/fc-sender`, canales de distribución OTA, y en general cualquier servicio de despliegue, nube, hosting o credenciales privadas como Firebase/Netlify en proyectos del ecosistema) genera **cuatro riesgos gerenciales inaceptables**:

1. **Riesgo de Continuidad Operativa (Single Point of Failure):** Las actualizaciones automáticas (`electron-updater`) de todas las agencias dependen del repositorio personal del desarrollador. Una suspensión de cuenta, cambio de credenciales, revocación de tokens o desvinculación detendría inmediatamente la capacidad de parchar el sistema ante cambios de WhatsApp (dejando inoperativas las agencias en cuestión de horas).
2. **Riesgo de Seguridad Informática y Cadena de Suministro:** Los ejecutables `.exe` que se descargan e instalan automáticamente en equipos corporativos se distribuyen desde infraestructura no auditada por TI de la empresa y sin certificados corporativos de firma de código (*Code Signing*).
3. **Riesgo de Auditoría y Cumplimiento:** En una auditoría de sistemas o de protección de datos, la empresa no puede demostrar control exclusivo sobre el código fuente, el historial de cambios ni los canales de distribución de una herramienta que procesa bases de contactos y comunicaciones con clientes.
4. **Inseguridad Jurídica sobre Propiedad Intelectual:** Sin un contrato de licenciamiento o transferencia tecnológica formal, los derechos patrimoniales del software, las actualizaciones futuras y el soporte quedan en un vacío legal para ambas partes.

### 5.3 Recomendación Ejecutiva
Se recomienda a la Dirección aprobar una transición estructurada en tres pilares:

1. **Formalización de Licenciamiento / Transferencia:** Reconocer el valor de ingeniería acumulada (490–610 h de desarrollo + arquitectura `v2.2.3`) mediante un esquema de licencia corporativa multi-agencia o adquisición controlada.
2. **Migración a Infraestructura Corporativa Propia:** Trasladar el repositorio, el servidor de *releases* OTA, los certificados de firma de código y cualquier credencial/dominio asociado desde cuentas personales hacia cuentas institucionales administradas por la empresa.
3. **Contrato de Soporte, Mantenimiento Evolutivo y Capacitación (SLA):** Establecer una póliza mensual/anual que garantice respuesta ágil ante cambios de protocolo de WhatsApp (como los incidentes `428` y `@lid`) y cubra las jornadas recurrentes de inducción para nuevo personal en las agencias.
