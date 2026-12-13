import { ChevronLeft, ChevronRight, Globe2, Megaphone, Radio, UsersRound } from 'lucide-react';
import { useState } from 'react';
import { Button } from '@/components/ui/button';
import { useLocale } from '@/i18n/LocaleProvider';
import type { MessageKey } from '@/i18n/catalog';
import {
  groupCountKey,
  groupMemberCount,
  groupName,
  isJoinedRoom,
  kindLabelKey,
  PUBLIC_ROOMS,
  type ChatGroup,
  type GroupKind,
} from './groups';

/**
 * One room's own page, opened from its name in the thread header.
 *
 * The shape is a shop's page: back, the name and what kind of room it is, who is
 * in it, and one action at the bottom. A farmer who taps a room's name is asking
 * "what is this, and how do I get out?", and both answers are here.
 */
const ABOUT: Record<GroupKind, MessageKey> = {
  group: 'chat.group.detail.aboutGroup',
  community: 'chat.group.detail.aboutCommunity',
  broadcast: 'chat.group.detail.aboutBroadcast',
  channel: 'chat.group.detail.aboutChannel',
};

const ICON: Record<GroupKind, typeof UsersRound> = {
  group: UsersRound,
  community: Globe2,
  broadcast: Megaphone,
  channel: Radio,
};

export function GroupDetail({
  group,
  onBack,
  onRemove,
}: {
  group: ChatGroup;
  onBack: () => void;
  /** Leaves a joined room, or deletes a room this phone made. */
  onRemove: (groupId: string) => void;
}) {
  const { t } = useLocale();
  /* The action asks once. Leaving a room by accident is the kind of thing a
     farmer cannot find their way back from, so the second press is the real one. */
  const [asking, setAsking] = useState(false);
  const name = groupName(group, t);
  const count = groupMemberCount(group);
  const joined = isJoinedRoom(group);
  const Icon = ICON[group.kind];
  /* A joined room knows a number and no names; inventing names would be worse. */
  const knownByCount = group.members.length === 0;
  const fixture = PUBLIC_ROOMS.find((room) => room.id === group.id);

  return (
    <div className="flex h-full min-h-0 flex-col">
      <header className="flex shrink-0 items-center gap-2 border-b border-border px-4 py-3">
        <button
          type="button"
          aria-label={t('common.back')}
          onClick={onBack}
          className="-ms-2 grid size-9 shrink-0 place-items-center rounded-full bg-background/80 backdrop-blur"
        >
          <ChevronLeft className="size-5 rtl:rotate-180" aria-hidden />
        </button>
        <h2 className="min-w-0 flex-1 truncate text-subheading">
          {t('chat.group.detail.title')}
        </h2>
      </header>

      <div className="min-h-0 flex-1 overflow-y-auto px-4 py-5">
        <div className="flex flex-col items-center text-center">
          <span className="grid size-16 place-items-center rounded-full bg-brand-soft text-brand">
            <Icon className="size-8" aria-hidden />
          </span>
          <p className="mt-3 text-title">{name}</p>
          <p className="text-body-sm text-muted-foreground">
            {t(kindLabelKey(group.kind))} · {t(groupCountKey(group.kind, count), { count })}
          </p>
          <p className="mt-1 text-caption text-muted-foreground">
            {t(joined ? 'chat.group.detail.joined' : 'chat.group.detail.madeYou')}
          </p>
        </div>

        <section className="mt-6">
          <h3 className="text-caption font-medium uppercase tracking-wide text-muted-foreground">
            {t('chat.group.detail.about')}
          </h3>
          <p className="mt-1.5 text-body-sm leading-relaxed">
            {fixture ? t(fixture.aboutKey) : t(ABOUT[group.kind])}
          </p>
        </section>

        <section className="mt-6">
          <h3 className="text-caption font-medium uppercase tracking-wide text-muted-foreground">
            {t('chat.group.detail.people')}
          </h3>
          <ul className="mt-1.5">
            <li className="flex items-center gap-3 border-b border-border py-2.5">
              <span className="grid size-9 shrink-0 place-items-center rounded-full bg-brand text-body-sm font-medium text-brand-foreground">
                {t('chat.you').slice(0, 1)}
              </span>
              <span className="min-w-0 flex-1 truncate text-body">
                {t('chat.you')} ·{' '}
                {t(joined ? 'chat.group.detail.memberRole' : 'chat.group.detail.creatorRole')}
              </span>
              <ChevronRight className="size-4 shrink-0 text-muted-foreground rtl:rotate-180" aria-hidden />
            </li>
            {group.members.map((member) => (
              <li
                key={member.id}
                className="flex items-center gap-3 border-b border-border py-2.5 last:border-b-0"
              >
                <span className="grid size-9 shrink-0 place-items-center rounded-full border border-border bg-background text-body-sm font-medium">
                  {member.name.slice(0, 1).toUpperCase()}
                </span>
                <span className="min-w-0 flex-1 truncate text-body">{member.name}</span>
              </li>
            ))}
          </ul>
          {knownByCount ? (
            <p className="mt-2 text-caption leading-relaxed text-muted-foreground">
              {t('chat.group.detail.hidden')}
            </p>
          ) : null}
        </section>
      </div>

      <div className="shrink-0 border-t border-border p-4">
        {asking ? (
          <div className="flex flex-col gap-2">
            <p role="alert" className="text-body-sm leading-relaxed">
              {t(joined ? 'chat.group.detail.leaveConfirm' : 'chat.group.detail.deleteConfirm', {
                name,
              })}
            </p>
            <Button
              variant="destructive"
              className="h-11 rounded-full"
              onClick={() => onRemove(group.id)}
            >
              {t(joined ? 'chat.group.detail.leaveYes' : 'chat.group.detail.deleteYes')}
            </Button>
            <Button
              variant="outline"
              className="h-11 rounded-full"
              onClick={() => setAsking(false)}
            >
              {t('common.cancel')}
            </Button>
          </div>
        ) : (
          <Button
            variant="outline"
            className="h-11 w-full rounded-full text-destructive"
            onClick={() => setAsking(true)}
          >
            {t(joined ? 'chat.group.detail.leave' : 'chat.group.detail.delete')}
          </Button>
        )}
      </div>
    </div>
  );
}
