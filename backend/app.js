require('dotenv').config();
const express = require('express');
const path = require('path');
const fs = require('fs');
const cors = require('cors');
const helmet = require('helmet');
const compression = require('compression');
const morgan = require('morgan');
const session = require('express-session');
const SequelizeStore = require('connect-session-sequelize')(session.Store);
const plannerModels = require('./models');
const { sequelize, User, configureSqliteRuntime } = plannerModels;
const {
    assertLifePlannerReadiness,
    setLifePlannerReadiness,
    clearLifePlannerReadiness,
    getLifePlannerReadiness,
    readPushConfig,
    validatePushReadiness,
} = require('./modules/planner/readiness');
const pushExternalReceiptRepository = require('./modules/planner/repositories/pushExternalReceiptRepository');
const webPush = require('web-push');
const {
    installConfiguredPushRuntime,
    getPushRuntime,
} = require('./modules/planner/push/runtime');
const cron = require('node-cron');
const { randomUUID } = require('node:crypto');
const {
    createReminderRepository,
} = require('./modules/planner/reminders/reminderRepository');
const {
    runReminderTick,
} = require('./modules/planner/reminders/reminderWorker');
const {
    startPlannerReminderScheduler,
} = require('./modules/planner/reminders/scheduler');
const { validatePlannerTestClock } = require('./modules/planner/domain/clock');
const { formatInTimeZone } = require('date-fns-tz');
const { adoptInheritedWriterLease } = require('./startup/writerLease');
const {
    bindWriterLeaseToServer,
} = require('./startup/bindWriterLeaseToServer');
const {
    consumeRestoredPushRevocation,
} = require('./startup/consumeRestoredPushRevocation');
const { assertRestoreJournalReady } = require('./startup/assertRestoreJournal');
const {
    finalizeRestoredInstance,
} = require('./cmd/finalize-restored-instance');

function waitForListening(server, callbackAlreadyRan) {
    return new Promise((resolve, reject) => {
        if (callbackAlreadyRan() || server.listening) return resolve();
        let settled = false;
        const ready = () => {
            cleanup();
            resolve();
        };
        const failed = (error) => {
            cleanup();
            reject(error);
        };
        const cleanup = () => {
            if (settled) return;
            settled = true;
            const remove = server.off ?? server.removeListener;
            remove?.call(server, 'listening', ready);
            remove?.call(server, 'error', failed);
        };
        server.once('listening', ready);
        server.once('error', failed);
        // Unit-test listener doubles are plain EventEmitters. Give their
        // asynchronous error boundary one turn, while real net.Server values
        // continue waiting for an actual listening/error event.
        if (typeof server.address !== 'function') {
            setImmediate(() => {
                if (settled) return;
                cleanup();
                resolve();
            });
        }
    });
}

async function closeServerAfterStartupFailure(server) {
    if (!server || typeof server.close !== 'function') return;
    await new Promise((resolve) => {
        let settled = false;
        const finish = () => {
            if (settled) return;
            settled = true;
            const remove = server.off ?? server.removeListener;
            remove?.call(server, 'close', finish);
            resolve();
        };
        server.once?.('close', finish);
        try {
            server.close(finish);
        } catch {
            finish();
        }
    });
}

function adoptWriterLeaseForStartup(options) {
    if (
        config.environment === 'test' &&
        process.env.JEST_WORKER_ID &&
        !process.env.LIFE_PLANNER_WRITER_LEASE_HELD &&
        !process.env.LIFE_PLANNER_WRITER_LEASE_FD &&
        !process.env.LIFE_PLANNER_DB_PARENT_FD
    ) {
        return Object.freeze({
            assertHeld: () => undefined,
            race: async (work) => work(),
            stop: async () => undefined,
        });
    }
    return adoptInheritedWriterLease(options);
}
const { installPushBodyParsers } = require('./modules/planner/push/routes');
const {
    registerCalDavRoutes,
    createDeferredSessionStore,
    syncSessionStoreAndStartExpiration,
    initializeRuntime,
    assertLifePlannerSecurityConfiguration,
} = require('./startup/runtime');
const {
    createEarlyLifePlannerDenyMiddleware,
    markCanonicalLifePlannerDenialsInstalled,
    assertCanonicalLifePlannerDenialsInstalled,
} = require('./modules/planner/legacyWriteGate');
const {
    initializeTelegramPolling,
} = require('./modules/telegram/telegramInitializer');
const taskScheduler = require('./modules/tasks/taskScheduler');
const { initializeEmailService } = require('./services/emailService');
const { setConfig, getConfig } = require('./config/config');
const config = getConfig();
const plannerHttp = config.lifePlannerEnabled
    ? require('./modules/planner')
    : null;
const distIndexPath = path.join(__dirname, 'dist', 'index.html');
const serveFromDist = config.production || fs.existsSync(distIndexPath);
const API_VERSION = process.env.API_VERSION || 'v1';
const API_BASE_PATH = `/api/${API_VERSION}`;

if (config.lifePlannerEnabled && API_VERSION !== 'v1') {
    throw new Error('LIFE_PLANNER_API_VERSION_UNSUPPORTED');
}

const app = express();

if (config.trustProxy !== false) {
    app.set('trust proxy', config.trustProxy);
    console.log(`[Trust Proxy] Enabled with value:`, config.trustProxy);
} else {
    console.log(`[Trust Proxy] Disabled (value: false)`);
}

console.log(`[Trust Proxy] Express setting confirmed:`, app.get('trust proxy'));

// Session store
const sessionStore = createDeferredSessionStore({ SequelizeStore, sequelize });

// Middlewares
app.use(
    helmet({
        contentSecurityPolicy: {
            directives: {
                defaultSrc: ["'self'"],
                scriptSrc: ["'self'", "'unsafe-inline'", "'unsafe-eval'"],
                styleSrc: ["'self'", "'unsafe-inline'"],
                imgSrc: ["'self'", 'data:', 'https:'],
                connectSrc: ["'self'"],
                fontSrc: ["'self'"],
                objectSrc: ["'none'"],
                mediaSrc: ["'self'"],
                frameSrc: ["'none'"],
                upgradeInsecureRequests:
                    process.env.UPGRADE_INSECURE_REQUESTS === 'true'
                        ? []
                        : null,
            },
        },
        hsts:
            config.production && process.env.DISABLE_HSTS !== 'true'
                ? {
                      maxAge: 31536000,
                      includeSubDomains: true,
                      preload: true,
                  }
                : false,
    })
);
app.use(
    compression({
        filter: (req, res) => {
            if (
                req.path.startsWith('/caldav/') ||
                req.path.startsWith('/.well-known/caldav') ||
                (req.method === 'PROPFIND' &&
                    (req.path === '/' || req.path === '/principals/'))
            ) {
                return false;
            }
            return compression.filter(req, res);
        },
    })
);
app.use(morgan('combined'));

// CORS configuration
app.use(
    cors({
        origin: config.allowedOrigins,
        credentials: true,
        methods: [
            'GET',
            'POST',
            'PUT',
            'PATCH',
            'DELETE',
            'OPTIONS',
            'PROPFIND',
            'REPORT',
        ],
        allowedHeaders: [
            'Authorization',
            'Content-Type',
            'Accept',
            'X-Requested-With',
            'x-csrf-token',
            'Depth',
            'If-Match',
            'If-None-Match',
            'If-Subscription-Set-Match',
            ...(plannerHttp ? ['Idempotency-Key'] : []),
        ],
        exposedHeaders: ['Content-Type', 'ETag', 'DAV', 'Allow'],
        maxAge: 1728000,
        preflightContinue: true,
    })
);

if (plannerHttp) {
    // cors() intentionally continues preflights; terminate only the three
    // declared Planner paths before readiness, session, and database reads.
    app.use((req, res, next) => {
        if (
            req.method === 'OPTIONS' &&
            plannerHttp.isPlannerDeclaredPath(req.path)
        ) {
            return res.status(204).end();
        }
        return next();
    });
    app.use(plannerHttp.createPlannerNamespaceGuard());
    app.use((req, res, next) => {
        if (
            /^\/api\/v1\/planner(?:\/|$)/i.test(req.path) ||
            /^\/api\/planner[^/]+(?:\/|$)/i.test(req.path)
        ) {
            return res.status(404).json({
                error: 'Not Found',
                message: 'The requested resource could not be found.',
            });
        }
        return next();
    });
}

const LIFE_PLANNER_MCP_PATH = '/api/mcp/life-planner';

function classifyLifePlannerMcpPath(req) {
    const rawPath = req.originalUrl.split('?', 1)[0];
    if (rawPath === LIFE_PLANNER_MCP_PATH) return 'exact';
    let decoded;
    try {
        decoded = decodeURIComponent(rawPath);
    } catch (_error) {
        return 'other';
    }
    if (
        decoded.replace(/\/+$/, '').toLowerCase() ===
        LIFE_PLANNER_MCP_PATH.toLowerCase()
    )
        return 'alias';
    return 'other';
}

app.use((req, res, next) => {
    const classification = classifyLifePlannerMcpPath(req);
    if (config.lifePlannerEnabled && classification === 'alias') {
        return res.status(404).json({ code: 'NOT_FOUND' });
    }
    // Task 12 verifies this late-composition seam byte-for-byte.
    // prettier-ignore
    req.isExactLifePlannerMcpPath = config.lifePlannerEnabled &&
        classification === 'exact';
    return next();
});

const earlyLifePlannerDenyMiddleware = createEarlyLifePlannerDenyMiddleware({
    lifePlannerEnabled: config.lifePlannerEnabled,
});
app.use(earlyLifePlannerDenyMiddleware);

if (plannerHttp) {
    installPushBodyParsers(app);
    app.use('/api/planner', plannerHttp.createPlannerJsonBodyParser());
}

// Body parsing (skip for CalDAV routes which need raw body access)
app.use((req, res, next) => {
    const isCalDAVPath =
        req.path.startsWith('/caldav/') ||
        req.path.startsWith('/.well-known/caldav');
    const isPlannerPath = plannerHttp?.isPlannerNamespacePath(req.path);

    // Task 12 verifies both parser bypasses byte-for-byte.
    // prettier-ignore
    if (isCalDAVPath || isPlannerPath || req.isExactLifePlannerMcpPath) return next();

    express.json({ limit: `${config.fileUploadLimitMB}mb` })(req, res, next);
});

app.use((req, res, next) => {
    const isCalDAVPath =
        req.path.startsWith('/caldav/') ||
        req.path.startsWith('/.well-known/caldav');
    const isPlannerPath = plannerHttp?.isPlannerNamespacePath(req.path);

    // Task 12 verifies both parser bypasses byte-for-byte.
    // prettier-ignore
    if (isCalDAVPath || isPlannerPath || req.isExactLifePlannerMcpPath) return next();

    express.urlencoded({
        extended: true,
        limit: `${config.fileUploadLimitMB}mb`,
    })(req, res, next);
});

// RFC 9728 - Protected Resource Metadata (no auth required)
const oauthRoutes = require('./modules/oauth/routes');
app.use(oauthRoutes);

// Resolves the session cookie's `secure` flag. Defaults to 'auto' (express-session
// sets it based on the request's protocol, respecting `trust proxy`), so cookies are
// sent over HTTPS-only whenever the connection actually is HTTPS. COOKIE_SECURE=false
// is an explicit, documented opt-out (see backend/.env.example) for self-hosted
// deployments that run over plain HTTP with no reverse-proxy TLS termination; it is
// never the default.
// lgtm[js/clear-text-cookie] - secure defaults to 'auto'/true; COOKIE_SECURE=false
// requires explicit deployer opt-in and is logged loudly in production.
function resolveCookieSecure() {
    if (process.env.COOKIE_SECURE === 'false') {
        if (config.production) {
            console.warn(
                '[Security] COOKIE_SECURE=false in production — session cookies will be ' +
                    'sent over plain HTTP. Only use this for deployments with no TLS ' +
                    '(e.g. local networks). See backend/.env.example.'
            );
        }
        return false;
    }
    if (process.env.COOKIE_SECURE === 'true') {
        return true;
    }
    return 'auto';
}

// Session configuration
const sessionMiddleware = session({
    secret: config.secret,
    store: sessionStore,
    resave: false,
    saveUninitialized: false,
    cookie: {
        httpOnly: true,
        secure: resolveCookieSecure(),
        maxAge: 2592000000, // 30 days
        sameSite: 'lax',
    },
});
app.use(sessionMiddleware);

// CalDAV routes (registered after session middleware to support session-based auth for API routes)
const caldavRoutes = require('./modules/caldav/routes');
registerCalDavRoutes({
    app,
    lifePlannerEnabled: config.lifePlannerEnabled,
    caldavRoutes,
});

// CSRF protection using lusca (CodeQL recommended library).
// Only applies to session-authenticated state-changing requests (POST/PUT/PATCH/DELETE).
// CSRF protects against cross-site requests that hijack an existing browser session;
// unauthenticated requests and Bearer-token requests have no session to hijack.
const lusca = require('lusca');
const { csrfMiddleware } = require('./middleware/csrf');

app.use((req, res, next) => {
    const statefulMethods = ['POST', 'PUT', 'PATCH', 'DELETE'];
    const hasSession = !!(req.session && req.session.userId);
    const isTest = process.env.NODE_ENV === 'test';

    if (
        !isTest &&
        hasSession &&
        statefulMethods.includes(req.method) &&
        !req.isExactLifePlannerMcpPath
    ) {
        return csrfMiddleware(req, res, next);
    }
    return next();
});

app.use((error, _req, res, next) => {
    if (
        config.lifePlannerEnabled &&
        error &&
        res.statusCode === 403 &&
        error.statusCode == null
    ) {
        error.statusCode = 403;
    }
    return next(error);
});

// Static files
if (serveFromDist) {
    app.use(express.static(path.join(__dirname, 'dist')));
} else {
    app.use(express.static('public'));
}

// Serve locales
if (serveFromDist) {
    app.use('/locales', express.static(path.join(__dirname, 'dist/locales')));
} else {
    app.use(
        '/locales',
        express.static(path.join(__dirname, '../public/locales'))
    );
}

// Authentication middleware
const { requireAuth } = require('./middleware/auth');
const { uploadsAccessControl } = require('./middleware/uploadsAccess');
const {
    createRequireLifePlannerOwnerSession,
    markLifePlannerPrincipalPartitionInstalled,
    assertLifePlannerPrincipalPartitionInstalled,
} = require('./middleware/lifePlannerPrincipal');
const { INLINE_SAFE_EXTENSIONS } = require('./utils/attachment-utils');
const requireLifePlannerOwnerSession = createRequireLifePlannerOwnerSession({
    getReadiness: getLifePlannerReadiness,
});

// Serve uploaded files - requires authentication so attachments (which may
// include private task/project data) aren't readable by anyone who guesses
// or obtains a URL (GHSA-x24w-9w59-wqhq), and requires the requesting user
// to have read access to the specific task/project the file belongs to, so
// one authenticated user can't read another user's files by guessing a
// filename (GHSA-49fc-pf7x-cj8x). nosniff stops the browser from ignoring
// the declared Content-Type and guessing a different one to render.
// Files whose extension isn't in the inline-safe allowlist are forced to
// download rather than render, so a browser navigating directly to a file
// can't execute it as a top-level document - this covers any file whose
// extension predates a MIME allow-list change, regardless of what the DB
// thinks its type is (GHSA-43p8-ch4p-gqg4).
const registerUploadsStatic = (basePath) => {
    const uploadTail = [
        requireAuth,
        uploadsAccessControl,
        express.static(config.uploadPath, {
            setHeaders: (res, filePath) => {
                res.setHeader('X-Content-Type-Options', 'nosniff');
                const ext = path.extname(filePath).toLowerCase();
                if (!INLINE_SAFE_EXTENSIONS.has(ext)) {
                    res.setHeader('Content-Disposition', 'attachment');
                }
            },
        }),
    ];
    app.use(
        `${basePath}/uploads`,
        ...(config.lifePlannerEnabled
            ? [requireLifePlannerOwnerSession, ...uploadTail]
            : uploadTail)
    );
};

registerUploadsStatic('/api');
if (API_VERSION && API_BASE_PATH !== '/api') {
    registerUploadsStatic(API_BASE_PATH);
}
const { logError } = require('./services/logService');

// Rate limiting middleware
const {
    apiLimiter,
    authenticatedApiLimiter,
} = require('./middleware/rateLimiter');

// Error handler for modular architecture
const errorHandler = require('./shared/middleware/errorHandler');

// Modular routes
const adminModule = require('./modules/admin');
const areasModule = require('./modules/areas');
const goalsModule = require('./modules/goals');
const authModule = require('./modules/auth');
const backupModule = require('./modules/backup');
const featureFlagsModule = require('./modules/feature-flags');
const habitsModule = require('./modules/habits');
const inboxModule = require('./modules/inbox');
const notesModule = require('./modules/notes');
const notificationsModule = require('./modules/notifications');
const projectsModule = require('./modules/projects');
const quotesModule = require('./modules/quotes');
const searchModule = require('./modules/search');
const sharesModule = require('./modules/shares');
const tagsModule = require('./modules/tags');
const tasksModule = require('./modules/tasks');
const telegramModule = require('./modules/telegram');
const urlModule = require('./modules/url');
const usersModule = require('./modules/users');
const viewsModule = require('./modules/views');
const mcpModule = require('./modules/mcp');
const oidcModule = require('./modules/oidc');
const aiAssistantModule = require('./modules/ai-assistant');
const peopleModule = require('./modules/people');
const templatesModule = require('./modules/templates');
const reportsModule = require('./modules/reports');

// Swagger documentation - enabled by default, protected by authentication
// Mounted on /api-docs to avoid conflicts with API routes
if (config.swagger.enabled) {
    const swaggerUi = require('swagger-ui-express');
    const swaggerSpec = require('./config/swagger');

    const swaggerUiOptions = {
        customSiteTitle: 'Tududi API Documentation',
        customfavIcon: '/favicon.ico',
        customCss: '.swagger-ui .topbar { display: none }',
        swaggerOptions: {
            url: '/api-docs/swagger.json',
        },
    };
    // Expose on /api-docs, protected by authentication
    app.use('/api-docs', requireAuth, swaggerUi.serve);
    app.get('/api-docs/swagger.json', requireAuth, (req, res) =>
        res.json(swaggerSpec)
    );
    app.get(
        '/api-docs',
        requireAuth,
        swaggerUi.serveFiles(swaggerSpec, swaggerUiOptions),
        swaggerUi.setup(swaggerSpec, swaggerUiOptions)
    );
}

// Apply rate limiting to API routes
// Use both limiters: apiLimiter for unauthenticated, authenticatedApiLimiter for authenticated
// Each has skip logic to handle their specific use case
const registerRateLimiting = (basePath) => {
    app.use(basePath, apiLimiter);
    app.use(basePath, authenticatedApiLimiter);
};

const rateLimitPath =
    API_VERSION && API_BASE_PATH !== '/api' ? API_BASE_PATH : '/api';
registerRateLimiting(rateLimitPath);
if (plannerHttp) {
    registerRateLimiting('/api/planner');
}

// Health check (before auth middleware) - ensure it's completely bypassed
const registerHealthCheck = (basePath) => {
    app.get(`${basePath}/health`, (req, res) => {
        res.status(200).json({
            status: 'ok',
            timestamp: new Date().toISOString(),
            uptime: process.uptime(),
            environment: config.environment,
            trustProxy: config.trustProxy,
        });
    });
};

const healthPaths = new Set(['/api']);
if (API_VERSION && API_BASE_PATH !== '/api') {
    healthPaths.add(API_BASE_PATH);
}
healthPaths.forEach(registerHealthCheck);

// Task 12 verifies the strict flag boundary byte-for-byte.
// prettier-ignore
if (config.lifePlannerEnabled) {
    const { requireLifePlannerReady, getLifePlannerReadiness } =
        require('./modules/planner/readiness');
    const {
        readPlannerContext,
    } = require('./modules/planner/services/contextService');
    const {
        previewPlannerChanges,
        applyPlannerChanges,
    } = require('./modules/planner/services/plannerService');
    const {
        findValidTokenByValue,
    } = require('./modules/users/apiTokenService');
    const {
        createLifePlannerMcpRouter,
        authenticateLifePlannerMcp,
        createLifePlannerMcpLimiters,
        requireLifePlannerMcpMedia,
        createLifePlannerTools,
        handleLifePlannerMcpHttpRequest,
    } = require('./modules/mcp');
    const tools = createLifePlannerTools({
        readPlannerContext,
        previewPlannerChanges,
        applyPlannerChanges,
    });
    const { limitUnauthenticated, limitAuthenticated } =
        createLifePlannerMcpLimiters();
    // Task 12 verifies the strict mount boundary byte-for-byte.
    // prettier-ignore
    app.use('/api/mcp/life-planner', createLifePlannerMcpRouter({
        mediaGate: requireLifePlannerMcpMedia,
        limitUnauthenticated,
        requireReady: requireLifePlannerReady,
        authenticate: authenticateLifePlannerMcp({
            getReadiness: getLifePlannerReadiness,
            findToken: (raw, { now }) => findValidTokenByValue(raw, {
                now, requiredAbility: 'life-planner:mcp',
            }),
        }),
        limitAuthenticated,
        parseJson: express.json({ limit: 262144, inflate: true, strict: true,
            type: ['application/json','application/*+json'] }),
        handleRequest: handleLifePlannerMcpHttpRequest({ tools }),
    }));
}

// Literal, non-versioned Planner routes must run before the generic /api
// owner/auth stack so an accepted request performs exactly one User read.
if (plannerHttp) {
    app.use('/api/planner', plannerHttp.createPlannerRouter());
}

const registerApiRoutes = (basePath) => {
    app.use(basePath, authModule.routes);
    app.use(basePath, featureFlagsModule.routes);
    app.use(`${basePath}/oidc`, oidcModule.routes);

    if (config.lifePlannerEnabled) {
        app.use(basePath, requireLifePlannerOwnerSession);
    }
    app.use(basePath, requireAuth);
    app.use(basePath, tasksModule.routes);
    app.use(basePath, habitsModule.routes);
    app.use(basePath, projectsModule.routes);
    app.use(basePath, adminModule.routes);
    app.use(basePath, sharesModule.routes);
    app.use(basePath, areasModule.routes);
    app.use(basePath, goalsModule.routes);
    app.use(basePath, notesModule.routes);
    app.use(basePath, tagsModule.routes);
    app.use(basePath, usersModule.routes);
    app.use(basePath, inboxModule.routes);
    app.use(basePath, urlModule.routes);
    app.use(basePath, telegramModule.routes);
    app.use(basePath, quotesModule.routes);
    app.use(basePath, backupModule.routes);
    app.use(basePath, searchModule.routes);
    app.use(basePath, viewsModule.routes);
    app.use(basePath, notificationsModule.routes);
    if (!config.lifePlannerEnabled) app.use(basePath, mcpModule.routes);
    app.use(basePath, aiAssistantModule.routes);
    app.use(basePath, peopleModule.routes);
    app.use(basePath, templatesModule.routes);
    app.use(basePath, reportsModule.routes);
};

// Register routes at both /api and /api/v1 (if versioned) to maintain backwards compatibility
// The requireAuth middleware is applied once per base path, preventing the auth loop
const routeBases = new Set(['/api']);
if (API_VERSION && API_BASE_PATH !== '/api') {
    if (config.lifePlannerEnabled) {
        // The owner partition needs the specific prefix first so /api cannot
        // intercept /api/v1. Baseline mode retains its historical ordering.
        routeBases.clear();
        routeBases.add(API_BASE_PATH);
        routeBases.add('/api');
    } else {
        routeBases.add(API_BASE_PATH);
    }
}
routeBases.forEach(registerApiRoutes);
markLifePlannerPrincipalPartitionInstalled(app);
if (config.lifePlannerEnabled) {
    markCanonicalLifePlannerDenialsInstalled(
        app,
        earlyLifePlannerDenyMiddleware
    );
}

// SPA fallback
app.get('*', (req, res) => {
    if (
        !req.path.startsWith('/api/') &&
        !req.path.match(/\.(js|css|png|jpg|jpeg|gif|ico|svg)$/)
    ) {
        if (serveFromDist) {
            res.sendFile(path.join(__dirname, 'dist', 'index.html'));
        } else {
            res.sendFile(path.join(__dirname, '../public', 'index.html'));
        }
    } else {
        res.status(404).json({
            error: 'Not Found',
            message: 'The requested resource could not be found.',
        });
    }
});

// Error handling middleware (handles AppError and Sequelize errors)
app.use(errorHandler);

// Initialize database and start server
async function startConfiguredReminderScheduler({ readiness }) {
    const enabled = readiness.push.enabled;
    validatePlannerTestClock();
    const push = enabled
        ? getPushRuntime()
        : {
              provider: null,
              subscriptions: {
                  sealedCurrentActiveSnapshot: async () => [],
                  revokeIfVersion: async (
                      _ownerId,
                      _uid,
                      _version,
                      transaction
                  ) => {
                      if (!transaction) throw new Error('TRANSACTION_REQUIRED');
                      return false;
                  },
              },
          };
    const reminders = createReminderRepository({
        ScheduleBlock: plannerModels.ScheduleBlock,
        Notification: plannerModels.Notification,
        Action: plannerModels.Action,
        subscriptions: push.subscriptions,
        ownerLocalStart: async (ownerId, startAt, transaction) => {
            const owner = await plannerModels.User.findByPk(ownerId, {
                attributes: ['timezone'],
                transaction,
            });
            if (!owner?.timezone) throw new Error('OWNER_TIMEZONE_MISSING');
            return formatInTimeZone(
                startAt,
                owner.timezone,
                "yyyy-MM-dd'T'HH:mm:ssXXX"
            );
        },
    });
    return startPlannerReminderScheduler({
        cron,
        worker: () =>
            runReminderTick({
                sequelize: plannerModels.sequelize,
                reminders,
                provider: push.provider,
                webPushEnabled: enabled,
                createAttemptId: randomUUID,
            }),
        logger: console,
    });
}

async function initializeConfiguredPush(pushConfig) {
    return installConfiguredPushRuntime({
        config: pushConfig,
        sequelize: plannerModels.sequelize,
        models: plannerModels,
        receipts: pushExternalReceiptRepository,
        webPush,
        now: Date.now,
    });
}

async function recoverPushExternalAttempts() {
    const now = Date.now();
    await plannerModels.sequelize.transaction(
        { type: 'IMMEDIATE' },
        (transaction) =>
            pushExternalReceiptRepository.recoverExternalAttempts({
                beforeMs: now - 120000,
                transactionNowMs: now,
                transaction,
            })
    );
}

async function startServer({
    initializeLifePlanner = initializeRuntime,
    listen = (port, host, callback) => app.listen(port, host, callback),
    runtimeDependencies = {},
    initializePushRuntime = initializeConfiguredPush,
    adoptLease = adoptWriterLeaseForStartup,
} = {}) {
    let reminderHandle = null;
    let writerLease = null;
    let server = null;
    let reminderStopped = false;
    const stopReminder = () => {
        if (reminderStopped) return;
        reminderStopped = true;
        reminderHandle?.stop();
    };
    try {
        if (config.lifePlannerEnabled)
            writerLease = adoptLease({
                dbPath: path.resolve(__dirname, config.dbFile),
            });
        if (config.lifePlannerEnabled) clearLifePlannerReadiness();
        const caldavSyncScheduler = require('./modules/caldav/services/sync-scheduler');
        const { validateAuthConfiguration } = require('./config/authConfig');
        const pushConfig = readPushConfig(process.env);
        await initializeLifePlanner({
            lifePlannerEnabled: config.lifePlannerEnabled,
            configureDatabase: () => configureSqliteRuntime(sequelize),
            assertReady: () => assertLifePlannerReadiness({ sequelize, User }),
            assertWriterLease: async () => {
                if (!writerLease) throw new Error('WRITER_LEASE_NOT_INHERITED');
                writerLease.assertHeld();
                return writerLease;
            },
            assertRestoreJournalReady: () =>
                assertRestoreJournalReady({
                    operationsRoot:
                        process.env.LIFE_PLANNER_OPERATIONS_ROOT || null,
                    dbPath: path.resolve(__dirname, config.dbFile),
                    mode:
                        process.env.LIFE_PLANNER_RECOVERY_MODE ||
                        (process.env.NODE_ENV === 'test'
                            ? 'disabled'
                            : 'normal'),
                    restoreId:
                        process.env.LIFE_PLANNER_RECOVERY_RESTORE_ID || null,
                    nodeEnv: process.env.NODE_ENV,
                }),
            finalizeRestoredInstance: () =>
                finalizeRestoredInstance({
                    sequelize: plannerModels.sequelize,
                    ApiToken: plannerModels.ApiToken,
                    dbPath: path.resolve(__dirname, config.dbFile),
                    sessionSecret: config.secret,
                }),
            consumeRestoredPushRevocation: () =>
                consumeRestoredPushRevocation({
                    sequelize,
                    dbPath: path.resolve(__dirname, config.dbFile),
                }),
            assertPrincipalPartitionInstalled: () =>
                assertLifePlannerPrincipalPartitionInstalled(app),
            assertCanonicalDenialsInstalled: () =>
                assertCanonicalLifePlannerDenialsInstalled(app),
            syncSessionStore: () =>
                syncSessionStoreAndStartExpiration({ sessionStore }),
            initializeEmail: initializeEmailService,
            initializeTelegram: initializeTelegramPolling,
            initializeTaskScheduler: () => taskScheduler.initialize(),
            initializeCalDavScheduler: () => caldavSyncScheduler.initialize(),
            validateAuthConfiguration,
            ...runtimeDependencies,
            lifePlannerEnabled: config.lifePlannerEnabled,
            assertLifePlannerSecurityConfiguration: (authConfiguration) =>
                assertLifePlannerSecurityConfiguration({
                    sessionSecret: config.secret,
                    configuredSessionSecret: process.env.TUDUDI_SESSION_SECRET,
                    authConfiguration,
                }),
            validatePush: () => validatePushReadiness(pushConfig),
            initializePush:
                runtimeDependencies.initializePush ??
                (() => initializePushRuntime(pushConfig)),
            recoverExternalAttempts:
                runtimeDependencies.recoverExternalAttempts ??
                recoverPushExternalAttempts,
            startReminderScheduler: async (args) => {
                const startReminderScheduler =
                    runtimeDependencies.startReminderScheduler ??
                    startConfiguredReminderScheduler;
                reminderHandle = await startReminderScheduler(args);
                return reminderHandle;
            },
            publishReadiness: setLifePlannerReadiness,
        });
        writerLease?.assertHeld?.();
        let callbackRan = false;
        server = listen(config.port, config.host, () => {
            callbackRan = true;
            console.log(`Server running on port ${config.port}`);
            console.log(`Server listening on http://localhost:${config.port}`);
        });
        server.keepAliveTimeout = 120_000;
        server.headersTimeout = 125_000;
        await waitForListening(server, () => callbackRan);
        writerLease?.assertHeld?.();
        server.on('error', (err) => {
            stopReminder();
            console.error('Server error:', err);
        });
        server.once?.('close', stopReminder);
        bindWriterLeaseToServer({ server, writerLease });
        return server;
    } catch (error) {
        stopReminder();
        await closeServerAfterStartupFailure(server);
        await writerLease?.stop();
        clearLifePlannerReadiness();
        console.error('Failed to start server:', error);
        if (require.main === module) process.exit(1);
        throw error;
    }
}
if (require.main === module) startServer();
module.exports = app;
module.exports.startServer = startServer;
