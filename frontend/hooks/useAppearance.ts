import { useLayoutEffect, useState, useSyncExternalStore } from 'react';

type Theme = 'light' | 'dark' | 'system';
type AppearanceProfile = {
    appearance?: string;
    ui_settings?: { appearance?: { theme?: string } } | null;
};

function isTheme(value: unknown): value is Theme {
    return value === 'light' || value === 'dark' || value === 'system';
}

// Legacy appearance has only two colours. The UI preference stores the mode.
export function profileTheme(
    profile: AppearanceProfile,
    fallback: Theme = 'system'
): Theme {
    const mode = profile.ui_settings?.appearance?.theme;
    if (isTheme(mode)) return mode;
    return isTheme(profile.appearance) ? profile.appearance : fallback;
}

const mediaQuery = '(prefers-color-scheme: dark)';
const systemIsDark = () => window.matchMedia(mediaQuery).matches;

function subscribe(notify: () => void) {
    const media = window.matchMedia(mediaQuery);
    media.addEventListener('change', notify);
    // Installed web apps may be suspended during a system theme change.
    window.addEventListener('pageshow', notify);
    document.addEventListener('visibilitychange', notify);
    return () => {
        media.removeEventListener('change', notify);
        window.removeEventListener('pageshow', notify);
        document.removeEventListener('visibilitychange', notify);
    };
}

export function useAppearance() {
    const [mode, setMode] = useState<Theme>(() => {
        const stored = localStorage.getItem('isDarkMode');
        if (stored === 'true') return 'dark';
        if (stored === 'false') return 'light';
        return 'system';
    });
    const dark = useSyncExternalStore(subscribe, systemIsDark);
    const isDarkMode = mode === 'system' ? dark : mode === 'dark';

    function setAppearance(next: Theme) {
        if (next === 'system') localStorage.removeItem('isDarkMode');
        else localStorage.setItem('isDarkMode', String(next === 'dark'));
        setMode(next);
    }

    useLayoutEffect(() => {
        document.documentElement.classList.toggle('dark', isDarkMode);
        document.body.classList.add('blue');
        document.body.classList.toggle('night', isDarkMode);
    }, [isDarkMode]);

    return {
        isDarkMode,
        setAppearance,
        toggleDarkMode: () => setAppearance(isDarkMode ? 'light' : 'dark'),
    };
}
