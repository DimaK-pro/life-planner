import React from 'react';
import { render, screen } from '@testing-library/react';
import '@testing-library/jest-dom';
import UniversalSearch from '../UniversalSearch';

jest.mock('react-i18next', () => ({
    useTranslation: () => ({
        t: (key: string) =>
            key === 'search.placeholder'
                ? 'Search tasks, projects, notes...'
                : key,
    }),
}));

jest.mock('../SearchMenu', () => () => null);

it('names the global search textbox without changing its placeholder', () => {
    render(<UniversalSearch />);

    expect(
        screen.getByRole('textbox', {
            name: 'Search tasks, projects, notes...',
        })
    ).toHaveAttribute('placeholder', 'Search tasks, projects, notes...');
});
