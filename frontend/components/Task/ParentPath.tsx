import React from 'react';
import type { PlannerContextEnvelope } from '../../entities/PlannerContext';
import { parentName } from '../../utils/taskTree';

export function ParentPath({
    context,
    uid,
}: {
    context?: PlannerContextEnvelope | null;
    uid?: string | null;
}) {
    const parent = parentName(context, uid);
    return parent ? (
        <span className="lp-parent-path">
            <span aria-hidden="true">↳</span> {parent}
        </span>
    ) : null;
}
