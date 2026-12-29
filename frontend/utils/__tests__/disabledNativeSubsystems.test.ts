import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import * as habits from '../habitsService';
import * as tags from '../tagsService';
import * as templates from '../templatesService';
const fetchMock = jest.fn();
Object.defineProperty(global, 'fetch', {
    configurable: true,
    value: fetchMock,
});
const root = path.resolve(__dirname, '../..'),
    read = (name: string) => fs.readFileSync(path.join(root, name), 'utf8');
beforeEach(() => fetchMock.mockReset());
it('rejects every disabled native writer before fetch', async () => {
    const calls = [
        () => habits.createHabit({}),
        () => habits.logHabitCompletion('00000000-0000-4000-8000-000000002015'),
        () => habits.updateHabit('00000000-0000-4000-8000-000000002015', {}),
        () => habits.deleteHabit('00000000-0000-4000-8000-000000002015'),
        () =>
            habits.deleteHabitCompletion(
                '00000000-0000-4000-8000-000000002015',
                1
            ),
        () => tags.createTag({ name: 'x' }),
        () =>
            tags.updateTag('00000000-0000-4000-8000-000000002016', {
                name: 'x',
            }),
        () => tags.deleteTag('00000000-0000-4000-8000-000000002016'),
        () => templates.createTemplate({ name: 'x' }),
        () =>
            templates.updateTemplate('00000000-0000-4000-8000-000000002017', {
                name: 'x',
            }),
        () => templates.deleteTemplate('00000000-0000-4000-8000-000000002017'),
        () =>
            templates.saveProjectAsTemplate(
                '00000000-0000-4000-8000-000000002018'
            ),
        () => templates.cloneTemplate('00000000-0000-4000-8000-000000002017'),
        () =>
            templates.installMarketplaceTemplate(
                '00000000-0000-4000-8000-000000002017'
            ),
    ];
    for (const call of calls)
        await expect(call()).rejects.toThrow(
            'LIFE_PLANNER_NATIVE_WRITE_DISABLED'
        );
    expect(fetchMock).not.toHaveBeenCalled();
});
it('keeps every reachable affordance out of the production graph', () => {
    const app = read('App.tsx'),
        tree = [
            'Layout.tsx',
            'components/Sidebar.tsx',
            'components/Sidebar/SidebarFooter.tsx',
            'components/Sidebar/SidebarAdmin.tsx',
            'components/Sidebar/SidebarBookmarks.tsx',
            'components/Inbox/QuickCaptureInput.tsx',
        ]
            .map(read)
            .join('\n');
    expect(app).toContain('DisabledNativeSubsystem');
    expect(app).not.toMatch(
        /from '.\/components\/(?:Habits|Tags|Tag\/TagDetails|Templates)/
    );
    expect(tree).not.toMatch(
        /createTag|updateTag|unpinTag|TagModal|openTagModal|openNewHabit|SidebarHabits|SidebarTags|saveProjectAsTemplate|installMarketplaceTemplate/
    );
    for (const file of [
        'utils/habitsService.ts',
        'utils/tagsService.ts',
        'utils/templatesService.ts',
    ])
        expect(read(file)).toContain(
            "throw new Error('LIFE_PLANNER_NATIVE_WRITE_DISABLED')"
        );
});
it('keeps the final native-write rewrite restart-safe in both check and normal modes', () => {
    const script = path.resolve(
        root,
        '../scripts/life-planner/disable-native-write-services.js'
    );
    execFileSync(process.execPath, [script, '--check'], { stdio: 'pipe' });
    execFileSync(process.execPath, [script], { stdio: 'pipe' });
});
