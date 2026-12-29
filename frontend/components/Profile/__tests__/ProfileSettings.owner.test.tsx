import React from 'react';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import ProfileSettings from '../ProfileSettings';

jest.mock('react-i18next', () => ({
    useTranslation: () => ({
        t: (key: string, fallback?: string) => fallback ?? key,
        i18n: { language: 'en', on: () => undefined, off: () => undefined },
    }),
}));
jest.mock('../../../i18n', () => ({
    __esModule: true,
    default: { language: 'en', t: (key: string) => key, on: () => undefined },
}));
jest.mock('../../../utils/userUtils', () => ({
    getCurrentUser: () => ({ uid: 'owner', timezone: 'UTC' }),
}));
jest.mock('../../../utils/csrfService', () => ({
    getCsrfToken: async () => 'synthetic',
}));
jest.mock('../../Shared/ToastContext', () => ({
    useToast: () => ({
        showErrorToast: jest.fn(),
        showSuccessToast: jest.fn(),
    }),
}));
jest.mock('../../Shared/LanguageDropdown', () => () => null);
jest.mock('../../Shared/FirstDayOfWeekDropdown', () => () => null);
jest.mock(
    '../tabs/LifePlannerPlanningTab',
    () =>
        function PlanningEditor({ isActive }: { isActive: boolean }) {
            return isActive ? <div>Planning editor</div> : null;
        }
);

const originalFetch = global.fetch;
const mockFetch = jest.fn();
beforeEach(() => {
    mockFetch.mockReset().mockResolvedValue({
        ok: true,
        json: async () => ({
            uid: 'owner',
            language: 'en',
            timezone: 'UTC',
            features: { pomodoro_enabled: false, ai_assistant_enabled: true },
            telegram_bot_token: 'synthetic',
            ai_profile: 'unrelated preference',
            ui_settings: { life_planner: { private: true } },
        }),
    });
    global.fetch = mockFetch;
});
afterEach(() => {
    global.fetch = originalFetch;
});
const openSettings = (section: string) =>
    render(
        <MemoryRouter initialEntries={['/profile?section=' + section]}>
            <ProfileSettings
                currentUser={{ uid: 'owner', email: 'owner@example.test' }}
            />
        </MemoryRouter>
    );

it.each([
    'telegram',
    'ai-assistant',
    'features',
    'oidc',
    'mcp',
    'caldav',
    'notifications',
])(
    'keeps a legacy %s bookmark on ordinary settings without contacting integrations',
    async (section) => {
        openSettings(section);
        expect(await screen.findByText('Account & Preferences')).toBeVisible();
        expect(
            screen.getByRole('link', { name: 'Plan settings' })
        ).toHaveAttribute('href', '/today?setup=1');
        expect(
            screen.queryAllByRole('button', {
                name: /Telegram|AI Assistant|API Keys|MCP Integration|CalDAV|SSO|Features & Add-ons/i,
            })
        ).toHaveLength(0);
        for (const name of [
            'Life Planner access',
            'Life Planner reminders',
            'Shortcuts',
            'Appearance',
            'Security',
        ]) {
            expect(screen.getByRole('button', { name })).toBeVisible();
        }
        fireEvent.click(screen.getByRole('button', { name: 'Life Planner' }));
        expect(await screen.findByText('Planning editor')).toBeVisible();
        expect(
            screen.queryByRole('button', { name: 'Save Changes' })
        ).not.toBeInTheDocument();
        expect(mockFetch).toHaveBeenCalledTimes(1);
        expect(mockFetch).toHaveBeenCalledWith('/api/profile');
    }
);

it('sends just the timer toggle among features and keeps unrelated preferences off the wire', async () => {
    openSettings('appearance');
    const timer = await screen.findByRole('switch', { name: 'Pomodoro Timer' });
    expect(timer).not.toBeChecked();
    fireEvent.click(timer);
    expect(timer).toBeChecked();
    fireEvent.click(screen.getByRole('button', { name: 'Save Changes' }));
    await waitFor(() => expect(mockFetch).toHaveBeenCalledTimes(2));
    const [url, options] = mockFetch.mock.calls[1];
    expect(url).toBe('/api/profile/preferences');
    const body = JSON.parse(options.body);
    expect(body.features).toEqual({ pomodoro_enabled: true });
    expect(body).not.toHaveProperty('ai_profile');
    expect(body).not.toHaveProperty('telegram_bot_token');
    expect(body).not.toHaveProperty('notification_preferences');
    expect(body).not.toHaveProperty('ui_settings.life_planner');
});

it.each(['light', 'dark'])(
    'keeps System after saving with legacy appearance %s and when the OS changes',
    async (legacy) => {
        const setAppearance = jest.fn();
        const settings = (dark: boolean) => (
            <MemoryRouter initialEntries={['/profile?section=appearance']}>
                <ProfileSettings
                    currentUser={{ uid: 'owner', email: 'owner@example.test' }}
                    isDarkMode={dark}
                    setAppearance={setAppearance}
                />
            </MemoryRouter>
        );
        let theme = legacy;
        mockFetch.mockImplementation(async (_url, options) => {
            if (options)
                theme = JSON.parse(options.body).ui_settings.appearance.theme;
            return {
                ok: true,
                json: async () => ({
                    uid: 'owner',
                    language: 'en',
                    timezone: 'UTC',
                    appearance: legacy,
                    ui_settings: {
                        appearance: { theme, showTaskContextMenu: true },
                    },
                }),
            };
        });
        const view = render(settings(legacy === 'dark'));
        const system = await screen.findByRole('button', { name: 'System' });
        fireEvent.click(system);
        fireEvent.click(screen.getByRole('button', { name: 'Save Changes' }));
        await waitFor(() => expect(setAppearance).toHaveBeenCalled());
        const body = JSON.parse(mockFetch.mock.calls[1][1].body);
        expect(body).not.toHaveProperty('appearance');
        expect(body.ui_settings.appearance).toEqual({
            theme: 'system',
            showTaskContextMenu: true,
        });
        expect(setAppearance).toHaveBeenLastCalledWith('system');
        expect(system).toHaveAttribute('aria-pressed', 'true');
        view.rerender(settings(legacy !== 'dark'));
        expect(system).toHaveAttribute('aria-pressed', 'true');
        view.unmount();
        render(settings(legacy !== 'dark'));
        expect(
            await screen.findByRole('button', { name: 'System' })
        ).toHaveAttribute('aria-pressed', 'true');
    }
);
