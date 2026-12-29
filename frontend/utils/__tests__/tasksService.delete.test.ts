import * as tasksService from '../tasksService';

it('has no physical Task delete export', () => {
    expect(
        Object.prototype.hasOwnProperty.call(tasksService, 'deleteTask')
    ).toBe(false);
});
