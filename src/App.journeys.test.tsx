import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { App } from '@/App';
import { completeSignIn } from '@/testing/credential';
import { resetPersistence } from '@/services/persistence';
import { markOnboardingComplete } from '@/onboarding/OnboardingFlow';

/**
 * Two journeys that cross several screens each, driven from the outside.
 *
 * The field visit is the one flow that starts at a shop and ends at the shop's
 * own answer, so it is the flow that proves the gate, the request, and the record
 * all agree. The shop answers in the shop's own app, so the answer reaches this
 * phone as a state on the request — which is what the second journey starts from.
 * The sign-out journey is the one that proves the documents belong to an
 * *account* rather than to a phone: a farmer who signs out leaves their work
 * behind, and gets it back by signing in again.
 */

beforeEach(() => {
  localStorage.clear();
  markOnboardingComplete();
  document.documentElement.lang = 'en';
  document.documentElement.dir = 'ltr';
  document.documentElement.classList.remove('dark');
  resetPersistence();
  vi.restoreAllMocks();
});

const READY = { timeout: 5000 };

const signIn = completeSignIn;

/**
 * The first header control on Home is the farmer's own avatar, so the profile is
 * reached from Home rather than from whichever tab the farmer happens to be on.
 */
const openProfile = async () => {
  await userEvent.click(screen.getByRole('button', { name: 'Home' }));
  const header = await screen.findByRole('banner');
  await userEvent.click(header.querySelectorAll('button')[0] as HTMLElement);
  await screen.findByText('Farm Details', {}, READY);
};

const openDealer = async (name: string) => {
  await userEvent.click(screen.getByRole('button', { name: 'Shop' }));
  /* The shelf is the shop's first tab; the counters are the second. */
  await userEvent.click(screen.getByRole('tab', { name: 'Dealers' }));
  await userEvent.click(await screen.findByRole('button', { name: new RegExp(`^${name}`) }, READY));
};

/**
 * Asks the shop for a visit, the way a farmer does: the ask under the shop's
 * numbers, the sheet it opens, and the send in the sheet.
 */
const askForVisit = async () => {
  await userEvent.click(await screen.findByRole('button', { name: 'Ask' }, READY));
  await userEvent.click(await screen.findByRole('button', { name: 'Send request' }, READY));
};

/**
 * The shop's answer, as this phone holds it after the owner has answered in the
 * shop's own app: a state on the request, written into the same document the
 * screens read. No screen in this app answers the farmer's own request.
 */
const withVisitFrom = (dealerKey: string, status: 'accepted' | 'rejected'): void => {
  const now = Date.now();
  localStorage.setItem(
    'agri-shop.visits',
    JSON.stringify({
      requests: [
        {
          id: `visit-${dealerKey}-${now}`,
          dealerKey,
          status,
          createdAt: now - 86_400_000,
          decidedAt: now - 86_000_000,
        },
      ],
    }),
  );
};

const PENDING = 'Field visit requested · waiting for an answer';

describe('the field-visit journey', () => {
  it('asks for an account, sends the request, and survives a restart', async () => {
    const first = render(<App />);

    await openDealer('Ali Traders');
    await askForVisit();

    /* A visit goes to one shop and is answered by a person, so it is accountable
       like every other write — gated, with the reason, and not lost. */
    expect(
      await screen.findByText(
        'A field visit request goes to a specific shop, so it needs your account.',
      ),
    ).toBeInTheDocument();

    await signIn('0300 9998887');

    expect(await screen.findByText(PENDING, {}, READY)).toBeInTheDocument();

    /* The restart: the visit belongs to the account, so it is still there. */
    first.unmount();
    render(<App />);
    await openDealer('Ali Traders');
    expect(await screen.findByText(PENDING, {}, READY)).toBeInTheDocument();
  });

  /**
   * A refusal has to leave the door open.
   *
   * The copy says "You can ask again later" and the store allows it — a second
   * request after a refusal is a new request, not an edit of the old one. But the
   * shop page once read the *latest* request whatever its status and hid the ask
   * whenever one existed, so a refusal locked the farmer out of that shop for
   * good: the one answer that should be recoverable was the only permanent one.
   *
   * This drives the whole loop — a refused visit, then asking again — because the
   * defect is only visible at the end of it.
   */
  it('lets a farmer ask again after a refusal, which the copy promises', async () => {
    withVisitFrom('dealer.aliTraders', 'rejected');
    render(<App />);

    await openDealer('Ali Traders');

    expect(
      await screen.findByText(
        'The dealer cannot come this week. You can ask again later.',
        {},
        READY,
      ),
    ).toBeInTheDocument();

    /* …and "later" has to actually be reachable. */
    await askForVisit();
    await signIn('0300 5554443');

    expect(await screen.findByText(PENDING, {}, READY)).toBeInTheDocument();

    /* Two requests, not one edited twice. The record itself is asserted in
       `visits/store.test.ts`; what belongs here is the screen, because the defect
       was never in the store — it agreed to the retry the whole time. It was the
       shop page refusing to offer it. */
    expect(screen.queryByRole('button', { name: 'Ask' })).not.toBeInTheDocument();
  });
});

describe('signing out and back in', () => {
  it('leaves the account’s work behind on sign-out, and returns it on sign-in', async () => {
    const post = 'Cotton ke daam kab theek honge?';
    const first = render(<App />);

    // Write something as a guest: the gate turns it into an account and publishes.
    await userEvent.click(screen.getByRole('button', { name: 'Community' }));
    await userEvent.click(await screen.findByRole('button', { name: 'Write a post' }, READY));
    await userEvent.type(
      await screen.findByPlaceholderText('What do you want to ask nearby farmers?'),
      post,
    );
    await userEvent.click(screen.getByRole('button', { name: 'Post' }));
    await screen.findByRole('dialog');
    await signIn('0300 2223334');

    expect(await screen.findAllByText(post)).toHaveLength(1);

    // Sign out from the profile.
    await openProfile();
    await userEvent.click(screen.getByRole('button', { name: 'Log Out' }));
    expect(await screen.findByText('Signed out. Your crops stay on this phone.')).toBeInTheDocument();

    /* As a guest the feed is the phone's own document again — the account's post
       is not left lying on a shared phone. */
    await userEvent.click(screen.getByRole('button', { name: 'Back' }));
    await userEvent.click(screen.getByRole('button', { name: 'Community' }));
    await screen.findByRole('button', { name: 'Write a post' }, READY);
    expect(screen.queryByText(post)).not.toBeInTheDocument();

    /* The restart, as a guest, and then the same farmer signing in again on the
       same phone: their work comes back with the account. */
    first.unmount();
    render(<App />);
    await openProfile();
    await userEvent.click(
      await screen.findByRole('button', { name: /Tap to sign in/ }, READY),
    );
    await signIn('0300 2223334');

    await userEvent.click(screen.getByRole('button', { name: 'Back' }));
    await userEvent.click(screen.getByRole('button', { name: 'Community' }));
    expect(await screen.findAllByText(post, {}, READY)).toHaveLength(1);
  });
});
