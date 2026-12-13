import { ChevronLeft, ChevronRight, Send, UsersRound } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { Button } from '@/components/ui/button';
import { useLocale } from '@/i18n/LocaleProvider';
import { GroupDetail } from './GroupDetail';
import {
  groupCountKey,
  groupMemberCount,
  groupName,
  ME,
  onlyCreatorSends,
  type ChatGroup,
} from './groups';

/**
 * One group, community or broadcast, as a conversation.
 *
 * The shape is the shop thread's, on purpose: a header with the name and a line
 * under it, bubbles on both sides, a composer pinned at the bottom. A farmer who
 * has written to a shop already knows how to write here.
 *
 * The creator is the only writer in a broadcast and a channel. Groups and
 * communities accept a line from everyone; on this phone that is the farmer,
 * because membership is local for now.
 *
 * The name in the header opens the room's own page, the way a shop's name opens
 * the shop: what kind of room it is, who is in it, and the way out.
 */
export function GroupThread({
  group,
  onBack,
  onSend,
  onRemove,
}: {
  group: ChatGroup;
  onBack: () => void;
  onSend: (text: string) => void;
  /** Leaves a joined room, or deletes a room this phone made. */
  onRemove: (groupId: string) => void;
}) {
  const { t } = useLocale();
  const [draft, setDraft] = useState('');
  /* The room's own page sits over the thread, with the thread still behind it. */
  const [detail, setDetail] = useState(false);
  const scroll = useRef<HTMLDivElement | null>(null);
  const count = group.messages.length;

  /* Follow the newest line, the same way the shop thread does. */
  useEffect(() => {
    const node = scroll.current;
    if (!node) return;
    node.scrollTop = node.scrollHeight;
  }, [group.id, count]);

  const submit = () => {
    const text = draft.trim();
    if (!text) return;
    onSend(text);
    setDraft('');
  };

  /*
   * The room's page, after every hook has run.
   *
   * This return is below the scroll effect on purpose: a return above a hook
   * changes how many hooks run between renders, which is fatal as soon as the page
   * opens and closes.
   */
  if (detail) {
    return (
      <GroupDetail
        group={group}
        onBack={() => setDetail(false)}
        onRemove={onRemove}
      />
    );
  }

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
        <span className="grid size-10 shrink-0 place-items-center rounded-full bg-brand-soft text-brand">
          <UsersRound className="size-5" aria-hidden />
        </span>
        <button
          type="button"
          onClick={() => setDetail(true)}
          aria-label={t('chat.group.detail.open')}
          className="min-w-0 flex-1 text-start"
        >
          <span className="block truncate text-subheading">{groupName(group, t)}</span>
          <span className="block truncate text-caption text-muted-foreground">
            {t(groupCountKey(group.kind, groupMemberCount(group)), {
              count: groupMemberCount(group),
            })}
          </span>
        </button>
        {/* The chevron is the affordance: the name opens the room's page. */}
        <ChevronRight className="size-5 shrink-0 text-muted-foreground rtl:rotate-180" aria-hidden />
      </header>

      <div ref={scroll} className="min-h-0 flex-1 space-y-2 overflow-y-auto px-4 py-4">
        {group.messages.length === 0 ? (
          <p className="pt-6 text-center text-body-sm text-muted-foreground">
            {t(onlyCreatorSends(group.kind) ? 'chat.group.adminsEmpty' : 'chat.group.empty')}
          </p>
        ) : (
          group.messages.map((message) => {
            const mine = message.authorId === ME;
            return (
              <div key={message.id} className={`flex ${mine ? 'justify-end' : 'justify-start'}`}>
                <div className="flex min-w-0 max-w-[78%] flex-col gap-1">
                  {!mine && message.authorName ? (
                    <span className="px-1 text-caption font-medium text-brand">
                      {message.authorName}
                    </span>
                  ) : null}
                  <p
                    className={`max-w-full rounded-lg px-3 py-2 text-body-sm leading-relaxed ${
                      mine ? 'bg-brand text-brand-foreground' : 'bg-muted text-foreground'
                    }`}
                  >
                    <span className="sr-only">{mine ? t('chat.you') : message.authorName}: </span>
                    {message.text}
                  </p>
                </div>
              </div>
            );
          })
        )}
      </div>

      {onlyCreatorSends(group.kind) ? (
        <p className="mx-3 mb-2 rounded-md border border-border bg-background px-3 py-2 text-caption text-muted-foreground">
          {t(
            group.kind === 'channel'
              ? 'chat.group.channelOnly'
              : 'chat.group.broadcastOnly',
          )}
        </p>
      ) : null}

      <form
        className="shrink-0 border-t border-border p-3"
        onSubmit={(event) => {
          event.preventDefault();
          submit();
        }}
      >
        <div className="flex items-end gap-1 rounded-lg border border-border bg-card px-1.5 py-1.5">
          <label className="sr-only" htmlFor="group-composer">
            {t('chat.group.compose')}
          </label>
          <textarea
            id="group-composer"
            rows={1}
            value={draft}
            onChange={(event) => setDraft(event.target.value)}
            onKeyDown={(event) => {
              if (event.key === 'Enter' && !event.shiftKey) {
                event.preventDefault();
                submit();
              }
            }}
            placeholder={t('chat.group.compose')}
            className="max-h-28 min-h-9 flex-1 resize-none bg-transparent px-1.5 py-1.5 text-body placeholder:text-muted-foreground focus-visible:outline-none"
          />
          <Button
            type="submit"
            size="icon"
            className="size-9 shrink-0 rounded-full"
            aria-label={t('chat.send')}
            disabled={draft.trim().length === 0}
          >
            <Send className="size-4 rtl:rotate-180" aria-hidden />
          </Button>
        </div>
      </form>
    </div>
  );
}
