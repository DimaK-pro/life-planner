export class TaskPreviewCancelled extends Error {
    constructor() {
        super('TASK_STATE_PREVIEW_CANCELLED');
        this.name = 'TaskPreviewCancelled';
    }
}
