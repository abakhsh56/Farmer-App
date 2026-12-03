import { act, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it } from 'vitest';
import { App } from '@/App';
import { markOnboardingComplete } from '@/onboarding/OnboardingFlow';

/**
 * The phone's Back, which is not the chevron.
 *
 * Android hands a press to the WebView as either the App plugin's `backButton`
 * event or — when the shell sees no native listener — as a history pop. The
 * second path used to do nothing at all: this app never pushed a history entry,
 * so `canGoBack()` was false and the press vanished. The fix is the sentinel entry
 * plus the `popstate` walk this suite exercises; the native event runs the same
 * function, so what is proven here is the stack logic both paths share.
 */

beforeEach(() => {
  localStorage.clear();
  markOnboardingComplete();
  document.documentElement.lang = 'en';
  document.documentElement.dir = 'ltr';
  document.documentElement.classList.remove('dark');
});

const pressBack = () => {
  act(() => {
    window.dispatchEvent(new PopStateEvent('popstate'));
  });
};

describe('the phone’s Back', () => {
  it('gives the WebView somewhere to go, so a press is not swallowed', () => {
    render(<App />);
    expect(window.history.state).toMatchObject({ farmerApp: true });
  });

  it('leaves a pushed screen and lands on the tab underneath', async () => {
    render(<App />);

    const header = screen.getByRole('banner');
    await userEvent.click(header.querySelectorAll('button')[0] as HTMLElement);
    expect(screen.getByText('Guest farmer')).toBeInTheDocument();

    pressBack();

    expect(await screen.findByText('Welcome back, Guest')).toBeInTheDocument();
  });

  it('walks Home after a tab was opened, rather than exiting', async () => {
    render(<App />);

    await userEvent.click(screen.getByRole('button', { name: 'Shop' }));
    expect(screen.getByRole('heading', { name: 'Shop' })).toBeInTheDocument();

    pressBack();

    expect(await screen.findByText('Welcome back, Guest')).toBeInTheDocument();
    expect(screen.queryByRole('heading', { name: 'Shop' })).toBeNull();
  });
});
