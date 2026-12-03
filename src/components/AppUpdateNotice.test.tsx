import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const apply = vi.hoisted(() => vi.fn(async () => {}));
const current = vi.hoisted(() => ({
  value: { status: 'idle' } as { status: string; bundleId?: string },
}));

vi.mock('@/i18n/LocaleProvider', () => ({ useLocale: () => ({ t: (key: string) => key }) }));
vi.mock('@/services/liveUpdate', () => ({
  getLiveUpdateState: () => current.value,
  subscribeLiveUpdate: (listener: (state: unknown) => void) => {
    listener(current.value);
    return () => {};
  },
  applyLiveUpdate: apply,
}));

import { AppUpdateNotice } from './AppUpdateNotice';

beforeEach(() => {
  apply.mockClear();
});

describe('AppUpdateNotice', () => {
  it('stays out of the way until a bundle has been downloaded', () => {
    current.value = { status: 'idle' };
    const { container } = render(<AppUpdateNotice />);
    expect(container).toBeEmptyDOMElement();
  });

  it('shows the bundle that is waiting, and Later puts it away', async () => {
    current.value = { status: 'ready', bundleId: 'bundle-1' };
    render(<AppUpdateNotice />);

    expect(screen.getByText('appUpdate.title')).toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: 'appUpdate.later' }));

    expect(screen.queryByText('appUpdate.title')).toBeNull();
    expect(apply).not.toHaveBeenCalled();
  });

  it('reloads into the new version only when the farmer says so', async () => {
    current.value = { status: 'ready', bundleId: 'bundle-2' };
    render(<AppUpdateNotice />);

    await userEvent.click(screen.getByRole('button', { name: 'appUpdate.now' }));

    expect(apply).toHaveBeenCalledTimes(1);
  });
});
