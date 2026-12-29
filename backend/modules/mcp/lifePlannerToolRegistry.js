'use strict';

const {
    MCP_CONTEXT_INPUT_SCHEMA,
    MCP_PREVIEW_INPUT_SCHEMA,
    MCP_APPLY_INPUT_SCHEMA,
    validateMcpContextArguments,
    validateMcpPreviewEnvelope,
    validateMcpApplyEnvelope,
} = require('../planner/contracts/schemas');
const { PlannerError } = require('../planner/domain/errors');

function validateMcpEnvelope(validate, value, actor) {
    try {
        return validate(value, actor);
    } catch (error) {
        if (
            error instanceof PlannerError &&
            error.code === 'UNKNOWN_OPERATION_TYPE'
        ) {
            throw new PlannerError(
                error.status,
                'UNKNOWN_OPERATION',
                error.details
            );
        }
        throw error;
    }
}

function createLifePlannerTools(services) {
    return [
        {
            name: 'get_planner_context',
            description: 'Read the bounded owner planner context.',
            inputSchema: MCP_CONTEXT_INPUT_SCHEMA,
            async handler(argumentsValue, { actor }) {
                const value = validateMcpContextArguments(argumentsValue);
                return services.readPlannerContext({
                    actor,
                    from: value.from,
                    to: value.to,
                    query: value.query ?? null,
                    includeArchived: value.include_archived ?? false,
                });
            },
        },
        {
            name: 'preview_planner_changes',
            description:
                'Preview one closed atomic planner batch without writes.',
            inputSchema: MCP_PREVIEW_INPUT_SCHEMA,
            async handler(argumentsValue, { actor }) {
                const envelope = validateMcpEnvelope(
                    validateMcpPreviewEnvelope,
                    argumentsValue,
                    actor
                );
                return services.previewPlannerChanges({ actor, envelope });
            },
        },
        {
            name: 'apply_planner_changes',
            description:
                'Apply one previously sealed planner batch atomically.',
            inputSchema: MCP_APPLY_INPUT_SCHEMA,
            async handler(argumentsValue, { actor }) {
                const envelope = validateMcpEnvelope(
                    validateMcpApplyEnvelope,
                    argumentsValue,
                    actor
                );
                return services.applyPlannerChanges({ actor, envelope });
            },
        },
    ];
}

module.exports = { createLifePlannerTools };
