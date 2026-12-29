import { act, renderHook } from '@testing-library/react';
import { profileTheme, useAppearance } from '../useAppearance';

const originalMedia = window.matchMedia;
let dark: boolean;
let media: EventTarget;

beforeEach(() => {
    localStorage.removeItem('isDarkMode');
    dark = false;
    media = new EventTarget();
    window.matchMedia = jest.fn(
        () => Object.assign(media, { matches: dark }) as MediaQueryList
    );
});

afterEach(() => {
    window.matchMedia = originalMedia;
    localStorage.removeItem('isDarkMode');
    document.documentElement.classList.remove('dark');
    document.body.classList.remove('blue', 'night');
});

it('honours the saved choice on a device with a stale light override, even when System initially looks identical', () => {
    localStorage.setItem('isDarkMode', 'false');
    const { result } = renderHook(useAppearance);
    act(() =>
        result.current.setAppearance(
            profileTheme({
                appearance: 'light',
                ui_settings: { appearance: { theme: 'system' } },
            })
        )
    );
    expect(localStorage.getItem('isDarkMode')).toBeNull();
    expect(result.current.isDarkMode).toBe(false);
    act(() => {
        dark = true;
        media.dispatchEvent(new Event('change'));
    });
    expect(result.current.isDarkMode).toBe(true);
    expect(document.documentElement).toHaveClass('dark');
    expect(document.body).toHaveClass('night');
    act(() => {
        dark = false;
        window.dispatchEvent(new Event('pageshow'));
    });
    expect(document.body).not.toHaveClass('night');
});

it.each(['dark', 'light'] as const)(
    'leaves explicit %s in place until System is selected',
    (mode) => {
        const { result } = renderHook(useAppearance);
        act(() => result.current.setAppearance(mode));
        act(() => {
            dark = mode !== 'dark';
            media.dispatchEvent(new Event('change'));
        });
        expect(result.current.isDarkMode).toBe(mode === 'dark');
        expect(localStorage.getItem('isDarkMode')).toBe(
            String(mode === 'dark')
        );
        act(() => result.current.setAppearance('system'));
        expect(result.current.isDarkMode).toBe(dark);
    }
);

it('supports legacy preferences and ignores unknown UI values', () => {
    expect(profileTheme({ appearance: 'dark' })).toBe('dark');
    expect(
        profileTheme({
            appearance: 'dark',
            ui_settings: { appearance: { theme: 'broken' } },
        })
    ).toBe('dark');
    expect(
        profileTheme({
            appearance: 'light',
            ui_settings: { appearance: { theme: 'dark' } },
        })
    ).toBe('dark');
});
