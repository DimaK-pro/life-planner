import i18n from 'i18next';
import { useTranslation } from 'react-i18next';

/** Translate display text only; API values and persistent identifiers stay unchanged. */
export function plannerText(text: string): string {
    return (
        i18n.t(text, {
            ns: 'planner',
            keySeparator: false,
            nsSeparator: false,
            defaultValue: text,
        }) || text
    );
}
export function usePlannerLanguage(): void {
    useTranslation('planner');
}
