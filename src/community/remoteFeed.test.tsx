import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { App } from '@/App';
import { createServices } from '@/services/registry';
import { SESSION_STORAGE_KEY } from '@/session/SessionProvider';
import { markOnboardingComplete } from '@/onboarding/OnboardingFlow';

/**
 * The Community tab against a backend that has somebody else on it.
 *
 * These tests are about the wiring the local suites cannot reach: that a
 * signed-in farmer's feed is read from the gateway rather than from the seeded
 * document, that the post is attributed to *the server's* author, and that the
 * seeded neighbours disappear once a real feed has answered — a feed that mixes
 * a fictional villager with a real one is worse than an empty one.
 */

const VIEWER = 'aaaaaaaa-1111-4111-8111-aaaaaaaaaaaa';

vi.mock('@/community/remote', () => ({
  feed: vi.fn(async () => [
    {
      post_id: 'cccccccc-3333-4333-8333-cccccccccccc',
      board_code: 'crops',
      kind: 'question',
      body: 'Mere khet mein keede lag gaye hain, kya spray karun?',
      topics: ['cotton', 'pest'],
      crop_code: null,
      area_label: 'wazirabad',
      media_path: null,
      author_id: 'bbbbbbbb-2222-4222-8222-bbbbbbbbbbbb',
      author_name: 'Ayesha Bibi',
      author_expert: false,
      author_tint: 3,
      reply_count: 0,
      reaction_count: 2,
      liked_by_me: false,
      is_mine: false,
      created_at: new Date().toISOString(),
    },
  ]),
  stories: vi.fn(async () => []),
  signedUrls: vi.fn(async () => ({})),
  thread: vi.fn(async () => []),
  publish: vi.fn(async () => 'new-post'),
  respond: vi.fn(async () => 'new-reply'),
  storyPublish: vi.fn(async () => 'new-story'),
  like: vi.fn(async () => ({ liked: true, likes: 3 })),
  withdrawPost: vi.fn(async () => undefined),
  withdrawReply: vi.fn(async () => undefined),
  report: vi.fn(async () => 'case'),
  block: vi.fn(async () => undefined),
  unblock: vi.fn(async () => undefined),
  storySeen: vi.fn(async () => undefined),
  boardFor: vi.fn(() => 'crops'),
  uploadMedia: vi.fn(async () => 'folder/file.jpg'),
  configured: vi.fn(async () => true),
}));

beforeEach(() => {
  localStorage.clear();
  markOnboardingComplete();
  document.documentElement.lang = 'en';
  document.documentElement.dir = 'ltr';

  localStorage.setItem(
    SESSION_STORAGE_KEY,
    JSON.stringify({
      account: {
        id: VIEWER,
        name: 'Bilal Ahmed',
        phone: '0300 3333333',
        email: null,
        method: 'phone',
        verifiedAt: Date.now(),
      },
      contextMigrated: true,
    }),
  );
});

/** A repository that claims to be the real backend, so the feed goes remote. */
function servicesWithRemote() {
  const base = createServices();
  return { ...base, repository: { ...base.repository, isRemote: true } };
}

const openCommunity = async () => {
  render(<App services={servicesWithRemote()} />);
  await userEvent.click(screen.getByRole('button', { name: 'Community' }));
};

describe('community on a connected backend', () => {
  it('shows another farmer\'s post, attributed to them', async () => {
    await openCommunity();

    expect(
      await screen.findByText('Mere khet mein keede lag gaye hain, kya spray karun?', {}, { timeout: 4000 }),
    ).toBeInTheDocument();
    expect(screen.getByText('Ayesha Bibi')).toBeInTheDocument();
    // It is theirs, not this farmer's: no "You" on the meta line.
    expect(screen.queryByText(/^You ·/)).not.toBeInTheDocument();
  });

  /* The seed exists so a first launch is not an empty screen. Once real posts
     arrive it must not linger: two feeds in one list is not a community. */
  it('drops the seeded neighbours once the real feed answers', async () => {
    await openCommunity();

    await screen.findByText('Ayesha Bibi', {}, { timeout: 4000 });
    expect(screen.queryByText('Sajid Khan')).not.toBeInTheDocument();
    expect(screen.queryByText('Dr. Amna')).not.toBeInTheDocument();
  });
});
