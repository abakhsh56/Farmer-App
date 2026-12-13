import { Check, Globe2, Megaphone, QrCode, Radio, Search, UsersRound, X } from 'lucide-react';
import { useEffect, useState } from 'react';
import { Button } from '@/components/ui/button';
import { Sheet, SheetContent, SheetHeader, SheetTitle } from '@/components/ui/sheet';
import { useLocale } from '@/i18n/LocaleProvider';
import type { MessageKey } from '@/i18n/catalog';
import {
  isPublic,
  kindLabelKey,
  type GroupKind,
  type GroupMember,
  type PublicRoom,
} from './groups';

export type NewChatMode = 'menu' | GroupKind | 'join';

type Props = {
  /** What is open: the list of actions, one of the forms, or nothing. */
  mode: NewChatMode | null;
  /** People the farmer can add, taken from the community feed. */
  suggestions: GroupMember[];
  /** Only shown when this build is connected to a shop network. */
  shopConfigured: boolean;
  onClose: () => void;
  onPick: (mode: NewChatMode) => void;
  onCreate: (name: string, kind: GroupKind, members: GroupMember[]) => void;
  onShopCode: () => void;
  /** Public communities and channels open to join. */
  rooms: PublicRoom[];
  onJoin: (roomId: string) => void;
};

const TITLE: Record<NewChatMode, MessageKey> = {
  menu: 'chat.new.title',
  group: 'chat.new.group',
  community: 'chat.new.community',
  broadcast: 'chat.new.broadcast',
  channel: 'chat.new.channel',
  join: 'chat.new.join',
};

/**
 * The plus on the Chat tab: the same four doors WhatsApp puts behind its own
 * plus, in the app's own design system.
 *
 * The list comes first, then a short form. A group needs a name and at least one
 * person; the people offered are the ones who already posted in the community, so
 * a farmer does not have to type a number from memory. On this phone the group is
 * kept locally — the sheet says that in one line rather than after the fact.
 */
export function NewChatSheets({
  mode,
  suggestions,
  shopConfigured,
  onClose,
  onPick,
  onCreate,
  onShopCode,
  rooms,
  onJoin,
}: Props) {
  const { t } = useLocale();
  const [name, setName] = useState('');
  const [query, setQuery] = useState('');
  const [person, setPerson] = useState('');
  const [members, setMembers] = useState<GroupMember[]>([]);
  const [error, setError] = useState<MessageKey | null>(null);

  /* A new form starts clean, so a cancelled group does not leak into the next one. */
  useEffect(() => {
    setName('');
    setQuery('');
    setPerson('');
    setMembers([]);
    setError(null);
  }, [mode]);

  const kind: GroupKind | null = mode && mode !== 'menu' && mode !== 'join' ? mode : null;
  /* A channel has followers, not a list of names to pick: its name is enough. */
  const needsMembers = kind !== null && kind !== 'channel';

  const needle = query.trim().toLowerCase();
  const shown = suggestions.filter((person) => person.name.toLowerCase().includes(needle));

  const toggle = (person: GroupMember) => {
    setError(null);
    setMembers((current) =>
      current.some((entry) => entry.id === person.id)
        ? current.filter((entry) => entry.id !== person.id)
        : [...current, person],
    );
  };

  /*
   * Adding somebody by hand.
   *
   * The community feed is the only address book this app has, and a farmer with
   * one post of their own has nobody to pick from. Typing a name or a number is
   * the fallback that keeps a group possible in that case.
   */
  const addPerson = () => {
    const typed = person.trim();
    if (!typed) return;
    const id = `person:${typed.toLowerCase()}`;
    if (!members.some((entry) => entry.id === id)) {
      setMembers((current) => [...current, { id, name: typed }]);
    }
    setPerson('');
    if (error) setError(null);
  };

  const create = () => {
    if (!kind) return;
    if (!name.trim()) {
      setError('chat.group.nameRequired');
      return;
    }
    if (needsMembers && members.length === 0) {
      /* A broadcast has recipients, a group and a community have members. */
      setError(
        kind === 'broadcast' ? 'chat.group.recipientsRequired' : 'chat.group.membersRequired',
      );
      return;
    }
    onCreate(name, kind, members);
  };

  return (
    <Sheet open={mode !== null} onOpenChange={(next) => (next ? null : onClose())}>
      <SheetContent
        side="bottom"
        className="mx-auto max-h-[85dvh] w-full max-w-[430px] overflow-y-auto rounded-t-xl p-0"
      >
        <SheetHeader className="border-b border-border pb-3">
          <SheetTitle>{mode ? t(TITLE[mode]) : ''}</SheetTitle>
          {kind ? (
            <p className="text-body-sm leading-relaxed text-muted-foreground">
              {t(
                isPublic(kind)
                  ? 'chat.new.hintPublic'
                  : kind === 'broadcast'
                    ? 'chat.new.hintBroadcast'
                    : 'chat.new.hint',
              )}
            </p>
          ) : null}
        </SheetHeader>

        {mode === 'menu' ? (
          <ul className="flex flex-col py-1">
            <NewChatRow
              icon={<UsersRound className="size-5" aria-hidden />}
              label={t('chat.new.group')}
              onClick={() => onPick('group')}
            />
            <NewChatRow
              icon={<Globe2 className="size-5" aria-hidden />}
              label={t('chat.new.community')}
              onClick={() => onPick('community')}
            />
            <NewChatRow
              icon={<Megaphone className="size-5" aria-hidden />}
              label={t('chat.new.broadcast')}
              onClick={() => onPick('broadcast')}
            />
            <NewChatRow
              icon={<Radio className="size-5" aria-hidden />}
              label={t('chat.new.channel')}
              onClick={() => onPick('channel')}
            />
            <NewChatRow
              icon={<Search className="size-5" aria-hidden />}
              label={t('chat.new.join')}
              onClick={() => onPick('join')}
            />
            {shopConfigured ? (
              <NewChatRow
                icon={<QrCode className="size-5" aria-hidden />}
                label={t('chat.new.shopCode')}
                onClick={onShopCode}
              />
            ) : null}
          </ul>
        ) : mode === 'join' ? (
          <div className="p-4">
            {rooms.length === 0 ? (
              <p className="text-body-sm leading-relaxed text-muted-foreground">
                {t('chat.join.empty')}
              </p>
            ) : (
              <ul className="flex flex-col">
                {rooms.map((room) => (
                  <li
                    key={room.id}
                    className="flex items-center gap-3 border-b border-border py-3 last:border-b-0"
                  >
                    <span className="grid size-11 shrink-0 place-items-center rounded-full bg-brand-soft text-brand">
                      {room.kind === 'channel' ? (
                        <Radio className="size-5" aria-hidden />
                      ) : (
                        <Globe2 className="size-5" aria-hidden />
                      )}
                    </span>
                    <span className="min-w-0 flex-1">
                      <span className="block truncate text-body font-medium">
                        {t(room.nameKey)}
                      </span>
                      <span className="block truncate text-caption text-muted-foreground">
                        {t(kindLabelKey(room.kind))} ·{' '}
                        {room.kind === 'channel'
                          ? t(
                              room.members === 1 ? 'chat.group.oneFollower' : 'chat.group.followers',
                              { count: room.members },
                            )
                          : t('chat.join.members', { count: room.members })}
                      </span>
                      <span className="mt-0.5 block text-body-sm leading-snug text-muted-foreground">
                        {t(room.aboutKey)}
                      </span>
                    </span>
                    <Button
                      variant="outline"
                      className="h-9 shrink-0 rounded-full"
                      onClick={() => onJoin(room.id)}
                    >
                      {t('chat.join.action')}
                    </Button>
                  </li>
                ))}
              </ul>
            )}
          </div>
        ) : (
          <div className="flex flex-col gap-4 p-4">
            <div>
              <label className="text-label text-muted-foreground" htmlFor="new-chat-name">
                {t('chat.group.name')}
              </label>
              <input
                id="new-chat-name"
                value={name}
                onChange={(event) => {
                  setName(event.target.value);
                  if (error) setError(null);
                }}
                placeholder={t('chat.group.namePlaceholder')}
                className="mt-1.5 h-11 w-full rounded-md border border-border bg-background px-3.5 text-body placeholder:text-muted-foreground focus-visible:outline-none"
              />
            </div>

            {needsMembers ? (
            <div>
              <p className="text-label text-muted-foreground">
                {t(kind === 'broadcast' ? 'chat.group.recipientsLabel' : 'chat.group.members')}
              </p>
              {members.length > 0 ? (
                <div className="mt-1.5 flex flex-wrap gap-2">
                  {members.map((person) => (
                    <button
                      key={person.id}
                      type="button"
                      onClick={() => toggle(person)}
                      className="inline-flex items-center gap-1.5 rounded-full border border-border bg-background px-3 py-1.5 text-body-sm font-medium leading-none text-brand"
                    >
                      {person.name}
                      <X className="size-3.5" aria-hidden />
                      <span className="sr-only">
                        {t('chat.group.removeMember', { name: person.name })}
                      </span>
                    </button>
                  ))}
                </div>
              ) : null}

              <input
                type="search"
                value={query}
                onChange={(event) => setQuery(event.target.value)}
                placeholder={t('chat.group.search')}
                aria-label={t('chat.group.search')}
                className="mt-2 h-11 w-full rounded-md border border-border bg-background px-3.5 text-body placeholder:text-muted-foreground focus-visible:outline-none"
              />

              {shown.length === 0 ? (
                <p className="mt-2 text-body-sm leading-relaxed text-muted-foreground">
                  {t('chat.group.noPeople')}
                </p>
              ) : (
                <ul className="mt-1">
                  {shown.map((person) => {
                    const picked = members.some((entry) => entry.id === person.id);
                    return (
                      <li key={person.id}>
                        <button
                          type="button"
                          aria-pressed={picked}
                          onClick={() => toggle(person)}
                          className="flex w-full items-center gap-3 border-b border-border py-2.5 text-start last:border-b-0"
                        >
                          <span className="grid size-9 shrink-0 place-items-center rounded-full border border-border bg-background text-body-sm font-medium text-foreground">
                            {person.name.slice(0, 1).toUpperCase()}
                          </span>
                          <span className="min-w-0 flex-1 truncate text-body">{person.name}</span>
                          <span
                            className={`grid size-6 shrink-0 place-items-center rounded-full border ${
                              picked
                                ? 'border-brand bg-brand text-brand-foreground'
                                : 'border-border text-transparent'
                            }`}
                          >
                            <Check className="size-3.5" aria-hidden />
                          </span>
                        </button>
                      </li>
                    );
                  })}
                </ul>
              )}

              <div className="mt-2 flex gap-2">
                <input
                  value={person}
                  onChange={(event) => setPerson(event.target.value)}
                  onKeyDown={(event) => {
                    if (event.key === 'Enter') {
                      event.preventDefault();
                      addPerson();
                    }
                  }}
                  placeholder={t('chat.group.addPersonPlaceholder')}
                  aria-label={t('chat.group.addPersonPlaceholder')}
                  className="h-11 min-w-0 flex-1 rounded-md border border-border bg-background px-3.5 text-body placeholder:text-muted-foreground focus-visible:outline-none"
                />
                <Button
                  type="button"
                  variant="outline"
                  className="h-11 shrink-0 rounded-full"
                  onClick={addPerson}
                >
                  {t('chat.group.add')}
                </Button>
              </div>
            </div>
            ) : null}

            {error ? (
              <p role="alert" className="rounded-md border border-border bg-background px-3 py-2 text-body-sm text-foreground">
                {t(error)}
              </p>
            ) : null}

            <Button className="h-11 rounded-full" onClick={create}>
              {t('chat.group.create')}
            </Button>
          </div>
        )}
      </SheetContent>
    </Sheet>
  );
}

function NewChatRow({
  icon,
  label,
  onClick,
}: {
  icon: React.ReactNode;
  label: string;
  onClick: () => void;
}) {
  return (
    <li>
      <button
        type="button"
        onClick={onClick}
        className="flex w-full items-center gap-4 border-b border-border px-4 py-4 text-start last:border-b-0 motion-safe:active:bg-background"
      >
        <span className="grid size-10 shrink-0 place-items-center rounded-full bg-brand-soft text-brand">
          {icon}
        </span>
        <span className="text-body font-medium">{label}</span>
      </button>
    </li>
  );
}
