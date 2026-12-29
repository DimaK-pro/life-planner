const { QueryTypes, Sequelize } = require('sequelize');
const path = require('path');
const { getConfig } = require('../config/config');
const config = getConfig();

let dbConfig;

dbConfig = {
    dialect: 'sqlite',
    storage: config.dbFile,
    logging: config.environment === 'development' ? console.log : false,
    // Allow concurrent reads under WAL mode; SQLite serializes writes internally
    pool: {
        max: 5,
        min: 1,
        idle: 10000,
        acquire: 60000,
    },
    define: {
        timestamps: true,
        underscored: true,
        createdAt: 'created_at',
        updatedAt: 'updated_at',
    },
};

const sequelize = new Sequelize(dbConfig);

const sqliteConnectionGuards = new WeakMap();

function executeOnSqliteConnection(connection, sql) {
    return new Promise((resolve, reject) => {
        connection.exec(sql, (error) => {
            if (error) reject(error);
            else resolve();
        });
    });
}

function installSqliteConnectionGuard(target) {
    const manager = target?.connectionManager;
    if (!manager || sqliteConnectionGuards.has(manager)) return;

    const originalGetConnection = manager.getConnection;
    const configurations = new WeakMap();
    manager.getConnection = async function guardedGetConnection(...args) {
        const connection = await originalGetConnection.apply(this, args);
        let configuration = configurations.get(connection);
        if (!configuration) {
            configuration = executeOnSqliteConnection(
                connection,
                [
                    'PRAGMA foreign_keys=ON;',
                    'PRAGMA synchronous=FULL;',
                    'PRAGMA busy_timeout=5000;',
                    'PRAGMA cache_size=-64000;',
                    'PRAGMA temp_store=MEMORY;',
                    'PRAGMA mmap_size=268435456;',
                    'PRAGMA wal_autocheckpoint=200;',
                ].join('\n')
            );
            configurations.set(connection, configuration);
            configuration.catch(() => configurations.delete(connection));
        }
        await configuration;
        return connection;
    };
    sqliteConnectionGuards.set(manager, originalGetConnection);
}

function selectRows(result) {
    if (
        Array.isArray(result) &&
        result.length === 2 &&
        Array.isArray(result[0])
    ) {
        return result[0];
    }
    return result;
}

async function readPragma(target, sql) {
    return selectRows(await target.query(sql, { type: QueryTypes.SELECT }));
}

async function configureSqliteRuntime(target = sequelize) {
    installSqliteConnectionGuard(target);
    await target.query('PRAGMA foreign_keys=ON');
    await target.query('PRAGMA synchronous=FULL');
    await target.query('PRAGMA busy_timeout=5000');
    await target.query('PRAGMA journal_mode=WAL');

    const [foreign, journal, synchronous, busy] = await Promise.all([
        readPragma(target, 'PRAGMA foreign_keys'),
        readPragma(target, 'PRAGMA journal_mode'),
        readPragma(target, 'PRAGMA synchronous'),
        readPragma(target, 'PRAGMA busy_timeout'),
    ]);
    const value = (rows) => Object.values(rows?.[0] ?? {})[0];
    const facts = Object.freeze({
        foreignKeys: Number(value(foreign)),
        journalMode: String(value(journal)).toLowerCase(),
        synchronous: Number(value(synchronous)),
        busyTimeout: Number(value(busy)),
    });
    if (
        facts.foreignKeys !== 1 ||
        facts.journalMode !== 'wal' ||
        facts.synchronous !== 2 ||
        facts.busyTimeout !== 5000
    ) {
        const error = new Error('SQLITE_RUNTIME_MISMATCH');
        error.code = 'SQLITE_RUNTIME_MISMATCH';
        throw error;
    }
    return facts;
}

if (dbConfig.dialect === 'sqlite') {
    // Sequelize's SQLite connection manager bypasses afterConnect hooks. Guard
    // getConnection directly so every pooled/transaction connection is configured
    // before its first statement, while WAL remains an awaited startup operation.
    installSqliteConnectionGuard(sequelize);
}

const User = require('./user')(sequelize);
const Area = require('./area')(sequelize);
const Project = require('./project')(sequelize);
const Task = require('./task')(sequelize);
const ScheduleBlock = require('./schedule_block')(sequelize);
const Tag = require('./tag')(sequelize);
const Note = require('./note')(sequelize);
const InboxItem = require('./inbox_item')(sequelize);
const TaskEvent = require('./task_event')(sequelize);
const Role = require('./role')(sequelize);
const Action = require('./action')(sequelize);
const Permission = require('./permission')(sequelize);
const View = require('./view')(sequelize);
const ApiToken = require('./api_token')(sequelize);
const Setting = require('./setting')(sequelize);
const Notification = require('./notification')(sequelize);
const WebPushSubscription = require('./web_push_subscription')(sequelize);
const RecurringCompletion = require('./recurringCompletion')(sequelize);
const TaskAttachment = require('./task_attachment')(sequelize);
const Backup = require('./backup')(sequelize);
const OIDCIdentity = require('./oidc_identity')(sequelize);
const OIDCStateNonce = require('./oidc_state_nonce')(sequelize);
const AuthAuditLog = require('./auth_audit_log')(sequelize);
const CalDAVCalendar = require('./caldav_calendar')(sequelize);
const CalDAVSyncState = require('./caldav_sync_state')(sequelize);
const CalDAVOccurrenceOverride = require('./caldav_occurrence_override')(
    sequelize
);
const CalDAVRemoteCalendar = require('./caldav_remote_calendar')(sequelize);
const CalendarToken = require('./calendar_token')(sequelize);
const Goal = require('./goal')(sequelize);
const Person = require('./person')(sequelize);
const UserProjectArea = require('./user_project_area')(sequelize);

User.hasMany(Area, { foreignKey: 'user_id' });
Area.belongsTo(User, { foreignKey: 'user_id' });

User.hasMany(Goal, { foreignKey: 'user_id', as: 'Goals' });
Goal.belongsTo(User, { foreignKey: 'user_id' });
Area.hasMany(Goal, { foreignKey: 'area_id', as: 'Goals' });
Goal.belongsTo(Area, { foreignKey: 'area_id' });
Goal.hasMany(Project, { foreignKey: 'goal_id', as: 'Projects' });
Goal.hasMany(Task, { foreignKey: 'goal_id', as: 'Tasks' });
Task.belongsTo(Goal, { foreignKey: 'goal_id', allowNull: true, as: 'Goal' });

User.hasMany(Project, { foreignKey: 'user_id' });
Project.belongsTo(User, { foreignKey: 'user_id' });
Project.belongsTo(Area, { foreignKey: 'area_id', allowNull: true });
Area.hasMany(Project, { foreignKey: 'area_id' });
Project.belongsTo(Goal, { foreignKey: 'goal_id', allowNull: true, as: 'Goal' });

User.hasMany(Task, { foreignKey: 'user_id' });
Task.belongsTo(User, { foreignKey: 'user_id' });
Task.belongsTo(Project, { foreignKey: 'project_id', allowNull: true });
Project.hasMany(Task, { foreignKey: 'project_id' });
Task.belongsTo(Area, { foreignKey: 'area_id', allowNull: true });
Area.hasMany(Task, { foreignKey: 'area_id' });

User.hasMany(Tag, { foreignKey: 'user_id' });
Tag.belongsTo(User, { foreignKey: 'user_id' });

User.hasMany(Note, { foreignKey: 'user_id' });
Note.belongsTo(User, { foreignKey: 'user_id' });
Note.belongsTo(Project, { foreignKey: 'project_id', allowNull: true });
Project.hasMany(Note, { foreignKey: 'project_id' });

User.hasMany(InboxItem, { foreignKey: 'user_id' });
InboxItem.belongsTo(User, { foreignKey: 'user_id' });

User.hasMany(TaskEvent, { foreignKey: 'user_id', as: 'TaskEvents' });
TaskEvent.belongsTo(User, { foreignKey: 'user_id', as: 'User' });
Task.hasMany(TaskEvent, { foreignKey: 'task_id', as: 'TaskEvents' });
TaskEvent.belongsTo(Task, { foreignKey: 'task_id', as: 'Task' });

Task.belongsTo(Task, {
    as: 'ParentTask',
    foreignKey: 'parent_task_id',
});
Task.hasMany(Task, {
    as: 'Subtasks',
    foreignKey: 'parent_task_id',
});

Task.belongsTo(Task, {
    as: 'RecurringParent',
    foreignKey: 'recurring_parent_id',
});
Task.hasMany(Task, {
    as: 'RecurringChildren',
    foreignKey: 'recurring_parent_id',
});

User.hasMany(ScheduleBlock, {
    foreignKey: 'user_id',
    as: 'ScheduleBlocks',
    onDelete: 'RESTRICT',
    onUpdate: 'CASCADE',
});
ScheduleBlock.belongsTo(User, {
    foreignKey: 'user_id',
    as: 'User',
    onDelete: 'RESTRICT',
    onUpdate: 'CASCADE',
});
Task.hasMany(ScheduleBlock, {
    foreignKey: 'task_id',
    as: 'ScheduleBlocks',
    onDelete: 'RESTRICT',
    onUpdate: 'CASCADE',
});
ScheduleBlock.belongsTo(Task, {
    foreignKey: 'task_id',
    as: 'Task',
    onDelete: 'RESTRICT',
    onUpdate: 'CASCADE',
});

Task.hasMany(RecurringCompletion, {
    as: 'Completions',
    foreignKey: 'task_id',
});
RecurringCompletion.belongsTo(Task, {
    foreignKey: 'task_id',
    as: 'Task',
});

Task.belongsToMany(Tag, {
    through: 'tasks_tags',
    foreignKey: 'task_id',
    otherKey: 'tag_id',
});
Tag.belongsToMany(Task, {
    through: 'tasks_tags',
    foreignKey: 'tag_id',
    otherKey: 'task_id',
});

Note.belongsToMany(Tag, {
    through: 'notes_tags',
    foreignKey: 'note_id',
    otherKey: 'tag_id',
});
Tag.belongsToMany(Note, {
    through: 'notes_tags',
    foreignKey: 'tag_id',
    otherKey: 'note_id',
});

Project.belongsToMany(Tag, {
    through: 'projects_tags',
    foreignKey: 'project_id',
    otherKey: 'tag_id',
});
Tag.belongsToMany(Project, {
    through: 'projects_tags',
    foreignKey: 'tag_id',
    otherKey: 'project_id',
});

User.hasOne(Role, { foreignKey: 'user_id' });
Role.belongsTo(User, { foreignKey: 'user_id' });

Permission.belongsTo(User, { foreignKey: 'user_id', as: 'User' });
Permission.belongsTo(User, {
    foreignKey: 'granted_by_user_id',
    as: 'GrantedBy',
});
Action.belongsTo(User, { foreignKey: 'actor_user_id', as: 'Actor' });
Action.belongsTo(User, { foreignKey: 'target_user_id', as: 'Target' });

User.hasMany(View, { foreignKey: 'user_id' });
View.belongsTo(User, { foreignKey: 'user_id' });

User.hasMany(ApiToken, { foreignKey: 'user_id', as: 'apiTokens' });
ApiToken.belongsTo(User, { foreignKey: 'user_id', as: 'user' });

User.hasMany(Notification, { foreignKey: 'user_id', as: 'Notifications' });
Notification.belongsTo(User, { foreignKey: 'user_id', as: 'User' });
User.hasMany(WebPushSubscription, {
    foreignKey: 'user_id',
    as: 'WebPushSubscriptions',
});
WebPushSubscription.belongsTo(User, {
    foreignKey: 'user_id',
    as: 'User',
});

// TaskAttachment associations
User.hasMany(TaskAttachment, { foreignKey: 'user_id' });
TaskAttachment.belongsTo(User, { foreignKey: 'user_id' });
Task.hasMany(TaskAttachment, { foreignKey: 'task_id', as: 'Attachments' });
TaskAttachment.belongsTo(Task, { foreignKey: 'task_id' });

// Backup associations
User.hasMany(Backup, { foreignKey: 'user_id', as: 'Backups' });
Backup.belongsTo(User, { foreignKey: 'user_id', as: 'User' });

// OIDC associations
User.hasMany(OIDCIdentity, { foreignKey: 'user_id', as: 'OIDCIdentities' });
OIDCIdentity.belongsTo(User, { foreignKey: 'user_id', as: 'User' });

// Auth audit log associations
AuthAuditLog.belongsTo(User, { foreignKey: 'user_id', as: 'User' });

// CalDAV associations
User.hasMany(CalDAVCalendar, { foreignKey: 'user_id', as: 'CalDAVCalendars' });
CalDAVCalendar.belongsTo(User, { foreignKey: 'user_id', as: 'User' });

CalDAVCalendar.hasMany(CalDAVSyncState, {
    foreignKey: 'calendar_id',
    as: 'SyncStates',
});
CalDAVSyncState.belongsTo(CalDAVCalendar, {
    foreignKey: 'calendar_id',
    as: 'Calendar',
});
Task.hasMany(CalDAVSyncState, {
    foreignKey: 'task_id',
    as: 'CalDAVSyncStates',
});
CalDAVSyncState.belongsTo(Task, { foreignKey: 'task_id', as: 'Task' });

CalDAVCalendar.hasMany(CalDAVOccurrenceOverride, {
    foreignKey: 'calendar_id',
    as: 'OccurrenceOverrides',
});
CalDAVOccurrenceOverride.belongsTo(CalDAVCalendar, {
    foreignKey: 'calendar_id',
    as: 'Calendar',
});
Task.hasMany(CalDAVOccurrenceOverride, {
    foreignKey: 'parent_task_id',
    as: 'CalDAVOccurrenceOverrides',
});
CalDAVOccurrenceOverride.belongsTo(Task, {
    foreignKey: 'parent_task_id',
    as: 'ParentTask',
});

User.hasMany(CalDAVRemoteCalendar, {
    foreignKey: 'user_id',
    as: 'CalDAVRemoteCalendars',
});
CalDAVRemoteCalendar.belongsTo(User, { foreignKey: 'user_id', as: 'User' });
CalDAVRemoteCalendar.belongsTo(CalDAVCalendar, {
    foreignKey: 'local_calendar_id',
    as: 'LocalCalendar',
});
CalDAVCalendar.hasOne(CalDAVRemoteCalendar, {
    foreignKey: 'local_calendar_id',
    as: 'RemoteCalendar',
});

// CalendarToken associations
User.hasMany(CalendarToken, {
    foreignKey: 'user_id',
    as: 'CalendarTokens',
});
CalendarToken.belongsTo(User, { foreignKey: 'user_id', as: 'User' });

// UserProjectArea associations (per-user area placement for shared projects)
User.hasMany(UserProjectArea, {
    foreignKey: 'user_id',
    as: 'ProjectAreaOverrides',
});
UserProjectArea.belongsTo(User, { foreignKey: 'user_id', as: 'User' });
Project.hasMany(UserProjectArea, {
    foreignKey: 'project_id',
    as: 'AreaOverrides',
});
UserProjectArea.belongsTo(Project, { foreignKey: 'project_id', as: 'Project' });
UserProjectArea.belongsTo(Area, { foreignKey: 'area_id', as: 'Area' });

// Person associations
User.hasMany(Person, { foreignKey: 'user_id', as: 'People' });
Person.belongsTo(User, { foreignKey: 'user_id' });
Task.belongsTo(Person, {
    foreignKey: 'assigned_to',
    targetKey: 'uid',
    as: 'AssignedTo',
    allowNull: true,
});
Person.hasMany(Task, {
    foreignKey: 'assigned_to',
    sourceKey: 'uid',
    as: 'AssignedTasks',
});
User.hasOne(Person, { foreignKey: 'linked_user_id', as: 'SelfPerson' });
Person.belongsTo(User, { foreignKey: 'linked_user_id', as: 'LinkedUser' });

// Auto-create a self-person for every new user
User.addHook('afterCreate', async (user, options) => {
    if (config.lifePlannerEnabled) return;

    try {
        const existing = await Person.findOne({
            where: { user_id: user.id, linked_user_id: user.id },
            transaction: options.transaction,
        });
        if (existing) return;

        const nameParts = [user.name, user.surname].filter(Boolean);
        let personName =
            nameParts.length > 0
                ? nameParts.join(' ').trim()
                : user.email.split('@')[0];

        const nameConflict = await Person.findOne({
            where: { user_id: user.id, name: personName },
            transaction: options.transaction,
        });
        if (nameConflict) personName = personName + ' (me)';

        await Person.create(
            {
                user_id: user.id,
                linked_user_id: user.id,
                name: personName,
                email: user.email || null,
                relationship_type: 'other',
                archived: false,
            },
            { transaction: options.transaction }
        );
    } catch (err) {
        const { logError } = require('../services/logService');
        logError(err, `Failed to create self-person for user ${user.id}`);
    }
});

// Sync name/email changes to the self-person
User.addHook('afterUpdate', async (user, options) => {
    if (config.lifePlannerEnabled) return;

    if (
        !user.changed('name') &&
        !user.changed('surname') &&
        !user.changed('email')
    )
        return;
    try {
        const selfPerson = await Person.findOne({
            where: { user_id: user.id, linked_user_id: user.id },
            transaction: options.transaction,
        });
        if (!selfPerson) return;

        const updates = {};
        if (user.changed('name') || user.changed('surname')) {
            const nameParts = [user.name, user.surname].filter(Boolean);
            updates.name =
                nameParts.length > 0
                    ? nameParts.join(' ').trim()
                    : user.email.split('@')[0];
        }
        if (user.changed('email')) updates.email = user.email || null;

        await selfPerson.update(updates, { transaction: options.transaction });
    } catch (err) {
        const { logError } = require('../services/logService');
        logError(err, `Failed to sync self-person for user ${user.id}`);
    }
});

// Sync self-person name changes back to the linked User
// Only fires for self-persons (linked_user_id === user_id) and only syncs name, not email
// (email is auth-sensitive; Person → User email sync is intentionally excluded)
Person.addHook('afterUpdate', async (person, options) => {
    if (config.lifePlannerEnabled) return;

    if (!person.changed('name')) return;
    if (
        person.linked_user_id == null ||
        person.linked_user_id !== person.user_id
    )
        return;
    try {
        const linkedUser = await User.findByPk(person.linked_user_id, {
            transaction: options.transaction,
        });
        if (!linkedUser) return;

        const [firstName, ...rest] = person.name.trim().split(' ');
        const surname = rest.length > 0 ? rest.join(' ') : null;

        await linkedUser.update(
            { name: firstName || null, surname },
            { transaction: options.transaction }
        );
    } catch (err) {
        const { logError } = require('../services/logService');
        logError(err, `Failed to sync user from self-person ${person.id}`);
    }
});

// Seed system tags for every new user
User.addHook('afterCreate', async (user, options) => {
    if (config.lifePlannerEnabled) return;

    try {
        const { seedSystemTagsForUser } = require('../modules/tags/systemTags');
        // Pass the parent transaction so Tag.findOrCreate doesn't open a nested
        // transaction while User.findOrCreate's transaction is still active,
        // which causes SQLITE_BUSY on first-time database initialization.
        await seedSystemTagsForUser(user.id, options.transaction);
    } catch (err) {
        // Non-fatal: system tags can be seeded via migration if this fails
        const { logError } = require('../services/logService');
        logError(err, `Failed to seed system tags for user ${user.id}`);
    }
});

module.exports = {
    sequelize,
    configureSqliteRuntime,
    User,
    Area,
    Goal,
    Project,
    Task,
    ScheduleBlock,
    Tag,
    Note,
    InboxItem,
    TaskEvent,
    Role,
    Action,
    Permission,
    View,
    ApiToken,
    Setting,
    Notification,
    WebPushSubscription,
    RecurringCompletion,
    TaskAttachment,
    Backup,
    OIDCIdentity,
    OIDCStateNonce,
    AuthAuditLog,
    CalDAVCalendar,
    CalDAVSyncState,
    CalDAVOccurrenceOverride,
    CalDAVRemoteCalendar,
    CalendarToken,
    Person,
    UserProjectArea,
};
