import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { CredentialSheet } from './CredentialSheet';

/**
 * The two ways in, and nothing in between.
 *
 * A contact the server already knows is asked for its password and nothing else —
 * no code, because a farmer who has signed in before has already proved the number.
 * A contact it has never seen proves the number once, chooses a password, and is
 * signed in. The sheet used to ask for a code on every path, which is what these
 * tests pin against.
 */

const signIn = vi.fn(() => ({ ok: true as const }));
const dismiss = vi.fn();

vi.mock('@/i18n/LocaleProvider', () => ({
  useLocale: () => ({
    t: (key: string) => key,
  }),
}));

vi.mock('./SessionProvider', () => ({
  useSession: () => ({ pendingReason: 'session.why.message', signIn, dismiss }),
}));

const auth = {
  signInWithOtp: vi.fn(async () => ({ error: null })),
  verifyOtp: vi.fn(async () => ({ data: { session: { access_token: 'token' } }, error: null })),
  updateUser: vi.fn(async () => ({ error: null })),
  signInWithPassword: vi.fn(async () => ({ data: { session: { access_token: 'token' } }, error: null })),
};

/** The contact lookup: `true` means "this account exists", and that is the default. */
const rpc = vi.fn(async () => ({ data: true, error: null }));

const client = { auth, rpc };

vi.mock('@/services/supabaseClient', () => ({
  getSupabaseClient: async () => client,
  toE164: (value: string) => `+92${value.replace(/^0/, '')}`,
}));

/** Types a known number and lands on the password step, which asks for no code. */
async function reachPasswordStep() {
  await userEvent.type(screen.getByLabelText('credential.contactLabel'), '03001234567');
  await userEvent.click(screen.getByRole('button', { name: 'credential.continue' }));
  await waitFor(() => expect(screen.getByText('credential.passwordPrompt')).toBeInTheDocument());
}

/** The six boxes accept a whole code at once, as a paste or a one-time-code fill does. */
function enterCode(code: string) {
  const boxes = screen.getAllByLabelText('credential.otpDigit');
  fireEvent.change(boxes[0]!, { target: { value: code } });
}

beforeEach(() => {
  vi.clearAllMocks();
  rpc.mockResolvedValue({ data: true, error: null } as never);
});

describe('CredentialSheet returning farmer', () => {
  it('asks for the password straight away and sends no code', async () => {
    render(<CredentialSheet />);

    await reachPasswordStep();

    expect(screen.queryAllByLabelText('credential.otpDigit')).toHaveLength(0);
    expect(auth.signInWithOtp).not.toHaveBeenCalled();
    expect(rpc).toHaveBeenCalledWith('user_exists_by_contact', { p_contact: '03001234567' });
  });

  it('signs in with the password through the provider', async () => {
    render(<CredentialSheet />);

    await reachPasswordStep();
    await userEvent.type(screen.getByLabelText('credential.passwordLabel'), 'secret123');
    await userEvent.click(screen.getByRole('button', { name: 'credential.signIn' }));

    await waitFor(() =>
      expect(auth.signInWithPassword).toHaveBeenCalledWith({
        phone: '+923001234567',
        password: 'secret123',
      }),
    );
    await waitFor(() => expect(signIn).toHaveBeenCalled());
  });
});

describe('CredentialSheet new farmer', () => {
  it('verifies the number once, then chooses a password and is signed in', async () => {
    rpc.mockResolvedValueOnce({ data: false, error: null } as never);
    render(<CredentialSheet />);

    await userEvent.type(screen.getByLabelText('credential.contactLabel'), '03009998887');
    await userEvent.click(screen.getByRole('button', { name: 'credential.continue' }));

    await waitFor(() => expect(screen.getAllByLabelText('credential.otpDigit')).toHaveLength(6));
    expect(auth.signInWithOtp).toHaveBeenCalledWith({
      phone: '+923009998887',
      options: { shouldCreateUser: true },
    });

    enterCode('123456');
    await userEvent.click(screen.getByRole('button', { name: 'credential.continue' }));

    await waitFor(() => expect(screen.getByText('credential.newPasswordPrompt')).toBeInTheDocument());
    expect(auth.verifyOtp).toHaveBeenCalledWith({
      phone: '+923009998887',
      type: 'sms',
      token: '123456',
    });

    await userEvent.type(screen.getByLabelText('credential.createPasswordLabel'), 'secret123');
    await userEvent.click(screen.getByRole('button', { name: 'credential.savePassword' }));

    await waitFor(() => expect(auth.updateUser).toHaveBeenCalledWith({ password: 'secret123' }));
    await waitFor(() => expect(signIn).toHaveBeenCalled());
  });
});

describe('CredentialSheet password reset', () => {
  it('offers a code on the password screen, because that screen can be a dead end', async () => {
    render(<CredentialSheet />);

    await reachPasswordStep();
    expect(screen.getByRole('button', { name: 'credential.forgotPassword' })).toBeInTheDocument();

    await userEvent.click(screen.getByRole('button', { name: 'credential.forgotPassword' }));
    await waitFor(() => expect(screen.getAllByLabelText('credential.otpDigit')).toHaveLength(6));
    /* The request is for an account that must already exist: a mistyped digit must
       not invent one. */
    expect(auth.signInWithOtp).toHaveBeenCalledWith({
      phone: '+923001234567',
      options: { shouldCreateUser: false },
    });
  });

  it('refuses a short password and saves a good one through the verified session', async () => {
    render(<CredentialSheet />);

    await reachPasswordStep();
    await userEvent.click(screen.getByRole('button', { name: 'credential.forgotPassword' }));
    await waitFor(() => expect(screen.getAllByLabelText('credential.otpDigit')).toHaveLength(6));
    enterCode('123456');
    await userEvent.click(screen.getByRole('button', { name: 'credential.continue' }));
    await waitFor(() => expect(screen.getByText('credential.newPasswordPrompt')).toBeInTheDocument());

    await userEvent.type(screen.getByLabelText('credential.createPasswordLabel'), '123');
    await userEvent.click(screen.getByRole('button', { name: 'credential.savePassword' }));
    expect(screen.getByRole('alert')).toHaveTextContent('credential.weakPassword');
    expect(auth.updateUser).not.toHaveBeenCalled();

    await userEvent.type(screen.getByLabelText('credential.createPasswordLabel'), '456');
    await userEvent.click(screen.getByRole('button', { name: 'credential.savePassword' }));

    await waitFor(() => expect(auth.updateUser).toHaveBeenCalledWith({ password: '123456' }));
    await waitFor(() => expect(signIn).toHaveBeenCalled());
  });

  it('reports a code the server refuses instead of pretending the number is proved', async () => {
    auth.verifyOtp.mockResolvedValueOnce({
      data: { session: null },
      error: { message: 'Token has expired or is invalid' },
    } as never);

    render(<CredentialSheet />);

    await reachPasswordStep();
    await userEvent.click(screen.getByRole('button', { name: 'credential.forgotPassword' }));
    await waitFor(() => expect(screen.getAllByLabelText('credential.otpDigit')).toHaveLength(6));
    enterCode('123456');
    await userEvent.click(screen.getByRole('button', { name: 'credential.continue' }));

    await waitFor(() => expect(screen.getByRole('alert')).toHaveTextContent('credential.otpWrong'));
    expect(screen.queryByText('credential.newPasswordPrompt')).not.toBeInTheDocument();
  });
});
