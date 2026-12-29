const { Tag, Project, Area, Task, Person, Goal } = require('../../../models');
const {
    buildCanonicalTaskReadWhere,
} = require('../../planner/domain/lifecycleState');

const TASK_INCLUDES = [
    {
        model: Tag,
        attributes: ['id', 'name', 'uid', 'color'],
        through: { attributes: [] },
    },
    {
        model: Project,
        attributes: ['id', 'name', 'uid', 'image_url', 'color'],
        required: false,
    },
    {
        model: Area,
        attributes: ['id', 'name', 'uid', 'color'],
        required: false,
    },
    {
        model: Person,
        as: 'AssignedTo',
        attributes: ['uid', 'name', 'color', 'relationship_type'],
        required: false,
    },
    {
        model: Goal,
        as: 'Goal',
        attributes: ['id', 'uid', 'title', 'status'],
        required: false,
    },
];

function getTaskIncludesWithSubtasks(ordinaryTaskWhere = {}) {
    const scopeWhere = Number.isSafeInteger(ordinaryTaskWhere?.user_id)
        ? { user_id: ordinaryTaskWhere.user_id, archived_at: null }
        : null;
    const taskIncludes = scopeWhere
        ? TASK_INCLUDES.map((include) =>
              [Project, Area, Goal].includes(include.model)
                  ? { ...include, where: scopeWhere, required: false }
                  : include.model === Tag
                    ? {
                          ...include,
                          where: { user_id: ordinaryTaskWhere.user_id },
                          required: false,
                      }
                    : include.model === Person
                      ? {
                            ...include,
                            where: { user_id: ordinaryTaskWhere.user_id },
                            required: false,
                        }
                      : include
          )
        : TASK_INCLUDES;

    return [
        ...taskIncludes,
        {
            model: Task,
            as: 'Subtasks',
            required: false,
            where: scopeWhere
                ? buildCanonicalTaskReadWhere(ordinaryTaskWhere)
                : ordinaryTaskWhere,
            include: [
                {
                    model: Tag,
                    attributes: ['id', 'name', 'uid', 'color'],
                    through: { attributes: [] },
                    where: scopeWhere
                        ? { user_id: ordinaryTaskWhere.user_id }
                        : undefined,
                    required: false,
                },
                ...(scopeWhere
                    ? taskIncludes
                          .filter((include) => include.model !== Tag)
                          .map((include) => ({ ...include }))
                    : []),
            ],
            separate: true, // Required for order to work with associations
            order: [
                ['order', 'ASC'],
                ['created_at', 'ASC'],
            ],
        },
    ];
}

const TASK_INCLUDES_WITH_SUBTASKS = getTaskIncludesWithSubtasks();

module.exports = {
    TASK_INCLUDES,
    TASK_INCLUDES_WITH_SUBTASKS,
    getTaskIncludesWithSubtasks,
};
