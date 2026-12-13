import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { App } from '@/App';
import { completeSignIn } from '@/testing/credential';
import { markOnboardingComplete } from '@/onboarding/OnboardingFlow';

/**
 * The dealer conversations, driven the way a farmer drives them.
 *
 * Chat used to live in `App`'s own state, which meant every message a farmer sent
 * was gone the moment the app was reopened. These tests are about the property
 * that replaced it: the conversations are a document on the service layer, so they
 * survive a restart, they migrate into the account when the farmer signs in, and a
 * shop they have never written to gets an empty conversation rather than somebody
 * else's words.
 */

beforeEach(() => {
  localStorage.clear();
  markOnboardingComplete();
  document.documentElement.lang = 'en';
  document.documentElement.dir = 'ltr';
  document.documentElement.classList.remove('dark');
  vi.restoreAllMocks();
});

const READY = { timeout: 5000 };

/**
 * A phone that already carries these conversations, so the tests below are about
 * reading, searching and continuing history rather than about where the history
 * came from. The product starts a farmer with none.
 */
const withHistory = (): void => {
  localStorage.setItem(
    'agri-shop.chat',
    JSON.stringify({
      version: 1,
      threads: {
        'dealer.aliTraders': [
          { id: 1, from: 'me', key: 'chat.msg1' },
          { id: 2, from: 'dealer', key: 'chat.msg2' },
          { id: 3, from: 'dealer', key: 'chat.preview.ali' },
        ],
        'dealer.greenAgro': [{ id: 1, from: 'dealer', key: 'chat.preview.greenAgro' }],
        'dealer.wazirabadAgri': [{ id: 1, from: 'dealer', key: 'chat.preview.wazirabad' }],
        'dealer.malikFertilizers': [{ id: 1, from: 'dealer', key: 'chat.preview.malik' }],
      },
      unread: { 'dealer.aliTraders': 2 },
    }),
  );
};

const openChat = async () => {
  await userEvent.click(screen.getByRole('button', { name: 'Chat' }));
  await screen.findByRole('heading', { name: 'Messages' }, READY);
};

const signIn = completeSignIn;

const openAli = async () => {
  await userEvent.click(
    await screen.findByRole('button', { name: /Open conversation with Ali Traders/ }, READY),
  );
};

describe('chat', () => {
  it('reads a conversation without asking for an account, and the badge clears', async () => {
    withHistory();
    render(<App />);
    await openChat();

    // Two messages were waiting, and the list says so.
    expect(
      screen.getByRole('button', { name: /Ali Traders — 2 unread messages/ }),
    ).toBeInTheDocument();

    await openAli();
    expect(screen.getByText(/Roundup available/)).toBeInTheDocument();
    expect(screen.queryByText('Create your account')).not.toBeInTheDocument();

    await userEvent.click(screen.getByRole('button', { name: 'Back' }));

    // Read once, and it stays read: the badge is gone from the list.
    const row = screen.getByRole('button', { name: /Open conversation with Ali Traders/ });
    expect(row.getAttribute('aria-label')).not.toContain('unread');
  });

  it('starts an empty conversation with a shop the farmer has never written to', async () => {
    render(<App />);

    await userEvent.click(screen.getByRole('button', { name: 'Shop' }));
    /* The shop now opens on its shelf; the counter list is the second tab. */
    await userEvent.click(screen.getByRole('tab', { name: 'Dealers' }));
    await userEvent.click(
      await screen.findByRole('button', { name: 'Chat with Punjab Seed Corner' }, READY),
    );

    /* The thread is this shop's and empty. It used to be seeded with Ali Traders'
       messages, which put words in a shop's mouth the first time a farmer wrote
       to them. */
    expect(screen.getByText('No messages yet — say salam and ask what you need.')).toBeInTheDocument();
    expect(screen.queryByText(/Roundup available/)).not.toBeInTheDocument();
  });

  it('keeps what was sent after the app is reopened, and carries the history into the account', async () => {
    withHistory();
    const first = render(<App />);
    await openChat();
    await openAli();

    await userEvent.type(screen.getByPlaceholderText('Type a message'), 'Two bags of urea please');
    await userEvent.click(screen.getByRole('button', { name: 'Send message' }));

    // Sending is accountable, so it is gated — and the send is what resumes.
    expect(await screen.findByRole('dialog')).toBeInTheDocument();
    await signIn('0300 5556667');

    expect(await screen.findByText('Two bags of urea please')).toBeInTheDocument();
    expect((screen.getByPlaceholderText('Type a message') as HTMLTextAreaElement).value).toBe('');

    /* The restart. A new app instance, the same phone: the signed-in farmer opens
       the conversation and both the history and their own message are still in it. */
    first.unmount();
    render(<App />);
    await openChat();
    await openAli();

    expect(await screen.findByText(/Roundup available/)).toBeInTheDocument();
    expect(screen.getByText('Two bags of urea please')).toBeInTheDocument();
  });

  /*
   * The group path, driven the way a farmer drives it.
   *
   * This exists because a real defect — a return placed above a `useMemo` — only
   * showed up by hand: creating a group changed how many hooks ran and crashed the
   * tab. A test that makes a group, writes in it and restarts the app catches that
   * class of bug where a unit test cannot.
   */
  it('makes a group with a typed member, writes in it, and keeps it after a restart', async () => {
    const first = render(<App />);
    await openChat();

    await userEvent.click(screen.getByRole('button', { name: 'Start something new' }));
    await userEvent.click(await screen.findByRole('button', { name: 'New group' }));

    await userEvent.type(screen.getByLabelText('Name'), 'Cotton growers');
    await userEvent.type(screen.getByLabelText('Name or phone number'), 'Sajid Khan');
    await userEvent.click(screen.getByRole('button', { name: 'Add' }));
    expect(screen.getByRole('button', { name: /Remove Sajid Khan/ })).toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: 'Create' }));

    /* The new room opens, and it is a thread with a composer. */
    expect(await screen.findByText('Cotton growers')).toBeInTheDocument();
    expect(screen.getByText('2 members')).toBeInTheDocument();
    await userEvent.type(screen.getByPlaceholderText('Write a message'), 'Salam, kal pani lagega?');
    await userEvent.click(screen.getByRole('button', { name: 'Send message' }));
    expect(await screen.findByText('Salam, kal pani lagega?')).toBeInTheDocument();

    /* The restart: the group and its line are still on this phone. */
    first.unmount();
    render(<App />);
    await openChat();

    const row = screen.getByRole('button', { name: 'Open conversation with Cotton growers' });
    expect(row).toHaveTextContent('Salam, kal pani lagega?');
    await userEvent.click(row);

    expect(await screen.findByText('Salam, kal pani lagega?')).toBeInTheDocument();
    expect(screen.getByText('2 members')).toBeInTheDocument();
  });

  it('joins a public community from the join list', async () => {
    render(<App />);
    await openChat();

    await userEvent.click(screen.getByRole('button', { name: 'Start something new' }));
    await userEvent.click(
      await screen.findByRole('button', { name: 'Join a community or channel' }),
    );

    /* A farmer can join without anybody selecting them: the room is public. */
    expect(await screen.findByText('Wheat growers')).toBeInTheDocument();
    await userEvent.click(screen.getAllByRole('button', { name: 'Join' })[1]!);

    expect(await screen.findByText('Wheat growers')).toBeInTheDocument();
    expect(screen.getByText('54 members')).toBeInTheDocument();
  });

  /*
   * The way out of a joined room.
   *
   * A farmer who joined a public community could open it and never leave it: the
   * room was copied in on join, and nothing took it out again. The name in the
   * header now opens the room's page, and the page is where leaving lives.
   */
  it('opens a joined room\'s details and leaves it back to the join list', async () => {
    render(<App />);
    await openChat();

    await userEvent.click(screen.getByRole('button', { name: 'Start something new' }));
    await userEvent.click(
      await screen.findByRole('button', { name: 'Join a community or channel' }),
    );
    await userEvent.click(screen.getAllByRole('button', { name: 'Join' })[1]!);
    expect(await screen.findByText('54 members')).toBeInTheDocument();
    /* The bar, and the assistant in it, leaves with the list: a room is an inner
       screen, and the assistant is a destination of the tabs only. */
    expect(screen.queryByRole('navigation', { name: 'Main' })).not.toBeInTheDocument();

    /* The name in the header is the door to the room's page. */
    await userEvent.click(screen.getByRole('button', { name: 'Room details' }));
    expect(await screen.findByRole('heading', { name: 'Room details' })).toBeInTheDocument();
    expect(screen.getByText(/A community for wheat growers/)).toBeInTheDocument();
    /* On the room's page the count sits beside the kind on one line. */
    expect(screen.getByText(/54 members/)).toBeInTheDocument();

    await userEvent.click(screen.getByRole('button', { name: 'Leave room' }));
    /* The confirm warns about the one loss a farmer cannot undo. */
    expect(screen.getByRole('alert')).toHaveTextContent(
      'The messages you wrote in it are deleted and cannot come back.',
    );
    await userEvent.click(screen.getByRole('button', { name: 'Leave' }));

    /* Back on the list, and the room is gone from it. */
    await screen.findByRole('heading', { name: 'Messages' });
    expect(screen.getByRole('navigation', { name: 'Main' })).toBeInTheDocument();
    expect(
      screen.queryByRole('button', { name: 'Open conversation with Wheat growers' }),
    ).not.toBeInTheDocument();

    /* And it is offered again, because leaving is not a refusal. */
    await userEvent.click(screen.getByRole('button', { name: 'Start something new' }));
    await userEvent.click(
      await screen.findByRole('button', { name: 'Join a community or channel' }),
    );
    expect(await screen.findByText('Wheat growers')).toBeInTheDocument();
  });

  it('searches the conversations, and says so when nothing matches', async () => {
    withHistory();
    render(<App />);
    await openChat();

    const search = screen.getByLabelText('Search conversations');
    await userEvent.type(search, 'green');

    expect(screen.getByRole('button', { name: /Open conversation with Green Agro/ })).toBeInTheDocument();
    expect(
      screen.queryByRole('button', { name: /Open conversation with Ali Traders/ }),
    ).not.toBeInTheDocument();

    await userEvent.clear(search);
    await userEvent.type(search, 'zzz');

    // An empty result is a different sentence from an empty inbox.
    expect(screen.getByText('No conversations match')).toBeInTheDocument();
    expect(screen.queryByText('No conversations yet')).not.toBeInTheDocument();
  });
});
