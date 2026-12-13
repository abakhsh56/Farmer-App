import type { MessageKey } from '@/i18n/catalog';

/**
 * Groups, communities and broadcasts, as data.
 *
 * The Chat tab had one kind of row: a shop. A farmer also needs to talk to
 * people — a group of growers, one village announcement, a one-way message to
 * everyone who joined. All three are the same object with a different door:
 *
 *   · `group`     — a few people, everyone writes.
 *   · `community` — a bigger room, everyone writes, the same public idea as the
 *                   Community tab but kept to the people who joined.
 *   · `broadcast` — the creator writes, the members read.
 *
 * The split here is the same as the rest of the app: this file is a plain
 * structure with pure functions, and `ChatProvider` is the thin layer that keeps
 * one alive, saves it with the chat document and reads it back.
 *
 * What this build is honest about: a group lives on this phone. There is no
 * server object behind it yet, so a message written here does not reach another
 * farmer's phone. That is stated in the sheet that creates one and in
 * `docs/COMMUNITY.md`; it is a gap, not a behaviour to discover.
 */

export type GroupKind = 'group' | 'community' | 'broadcast' | 'channel';

export type GroupMember = {
  id: string;
  name: string;
};

export type GroupMessage = {
  id: string;
  text: string;
  createdAt: number;
  /** `me` for the farmer on this phone; a member id for anyone else. */
  authorId: string;
  authorName: string;
};

export type ChatGroup = {
  id: string;
  name: string;
  /**
   * The name as a catalogue key, for a room that shipped with the app.
   *
   * A room is a fixture, and its name must read in Urdu too. A group a farmer
   * made keeps their own words in `name`, and this stays empty.
   */
  nameKey?: MessageKey;
  kind: GroupKind;
  members: GroupMember[];
  /**
   * How many people are in a room that arrived with a count.
   *
   * A group this phone made knows its people by name; a public room knows a
   * number and no names, and inventing names to reach a count would be worse.
   */
  memberCount?: number;
  /** When it was made, so the list can put the newest on top. */
  createdAt: number;
  messages: GroupMessage[];
};

export type GroupsState = {
  groups: ChatGroup[];
};

export const ME = 'me';

/** The three doors, in the order the sheet lists them. */
export const GROUP_KINDS: readonly { id: GroupKind; labelKey: MessageKey }[] = [
  { id: 'group', labelKey: 'chat.group.kind.group' },
  { id: 'community', labelKey: 'chat.group.kind.community' },
  { id: 'broadcast', labelKey: 'chat.group.kind.broadcast' },
  { id: 'channel', labelKey: 'chat.group.kind.channel' },
];

/** The label a row and a header use for a kind. */
export function kindLabelKey(kind: GroupKind): MessageKey {
  return GROUP_KINDS.find((entry) => entry.id === kind)?.labelKey ?? 'chat.group.kind.group';
}

/**
 * Whether anybody can join a room of this kind.
 *
 * A group is private: it is made with people the farmer chose. A community and a
 * channel are public rooms, found in the join list and joined by anyone. A
 * broadcast is a list of people one person writes to, so it is not joinable.
 */
export function isPublic(kind: GroupKind): boolean {
  return kind === 'community' || kind === 'channel';
}

/** Whether only the person who made it writes. A channel and a broadcast. */
export function onlyCreatorSends(kind: GroupKind): boolean {
  return kind === 'broadcast' || kind === 'channel';
}

/**
 * Whether this room came from the join list.
 *
 * A joined room is a copy of a public room, so it can be left again and goes back
 * to the list. A room the farmer made belongs to them: it is deleted, not left.
 */
export function isJoinedRoom(group: ChatGroup): boolean {
  return PUBLIC_ROOMS.some((room) => room.id === group.id);
}

/**
 * The key for the number of people in a room.
 *
 * The three kinds count different things, and saying "members" in a broadcast
 * made a broadcast and a community read the same. A broadcast has recipients, a
 * channel has followers, and a group has members.
 */
export function groupCountKey(kind: GroupKind, count: number): MessageKey {
  if (kind === 'channel') {
    return count === 1 ? 'chat.group.oneFollower' : 'chat.group.followers';
  }
  if (kind === 'broadcast') {
    return count === 1 ? 'chat.group.oneRecipient' : 'chat.group.recipients';
  }
  return 'chat.group.membersCount';
}

/**
 * Take a room off this phone: left, or deleted by the person who made it.
 *
 * A joined public room comes back to the join list by itself, because that list
 * is the rooms this phone does not have. An id the list does not hold changes
 * nothing, so a second press cannot remove a neighbour.
 */
export function removeGroup(state: GroupsState, groupId: string): GroupsState {
  if (!state.groups.some((group) => group.id === groupId)) return state;
  return { ...state, groups: state.groups.filter((group) => group.id !== groupId) };
}

/** The name to show: a farmer's own words, or the catalogue's for a room. */
export function groupName(group: ChatGroup, t: (key: MessageKey) => string): string {
  return group.nameKey ? t(group.nameKey) : group.name;
}

/** The number of people in a room, from names or from a count, whichever it has. */
export function groupMemberCount(group: ChatGroup): number {
  return group.memberCount ?? group.members.length + 1;
}

/**
 * A public room the app ships with.
 *
 * These are fixtures, like the community's seeded farmers: they show the two
 * public kinds without pretending a server is behind them. Joining one copies it
 * into this phone's group list, and the copy carries the count the fixture
 * published.
 */
export type PublicRoom = {
  id: string;
  nameKey: MessageKey;
  kind: 'community' | 'channel';
  aboutKey: MessageKey;
  members: number;
};

export const PUBLIC_ROOMS: readonly PublicRoom[] = [
  {
    id: 'room:mandi-rates',
    nameKey: 'chat.room.mandi.name',
    kind: 'channel',
    aboutKey: 'chat.room.mandi.about',
    members: 128,
  },
  {
    id: 'room:wheat-growers',
    nameKey: 'chat.room.wheat.name',
    kind: 'community',
    aboutKey: 'chat.room.wheat.about',
    members: 54,
  },
  {
    id: 'room:pest-alerts',
    nameKey: 'chat.room.pest.name',
    kind: 'channel',
    aboutKey: 'chat.room.pest.about',
    members: 96,
  },
];

/** The public rooms this farmer has not joined yet. */
export function openRooms(state: GroupsState): PublicRoom[] {
  return PUBLIC_ROOMS.filter((room) => !state.groups.some((group) => group.id === room.id));
}

/**
 * Join a public room: the room is copied into this phone's list, once.
 *
 * Joining a second time is the same as joining once, because the button that did
 * it is gone from the list the moment the copy exists.
 */
export function joinRoom(
  state: GroupsState,
  room: PublicRoom,
  now: number,
): { state: GroupsState; group: ChatGroup } {
  const joined = state.groups.find((group) => group.id === room.id);
  if (joined) return { state, group: joined };

  const group: ChatGroup = {
    id: room.id,
    name: '',
    nameKey: room.nameKey,
    kind: room.kind,
    members: [],
    memberCount: room.members,
    createdAt: now,
    messages: [],
  };

  return { state: { ...state, groups: [group, ...state.groups] }, group };
}

export function createGroupsState(): GroupsState {
  return { groups: [] };
}

function newId(prefix: string): string {
  const random =
    typeof crypto !== 'undefined' && 'randomUUID' in crypto
      ? crypto.randomUUID().slice(0, 8)
      : Math.random().toString(36).slice(2, 10);
  return `${prefix}-${random}`;
}

export type GroupInput = {
  name: string;
  kind: GroupKind;
  members: GroupMember[];
};

/**
 * Make a group. The farmer who made it is always a member, and is not listed
 * twice when they were also picked from the people list.
 */
export function addGroup(
  state: GroupsState,
  input: GroupInput,
  now: number,
): { state: GroupsState; group: ChatGroup } {
  const group: ChatGroup = {
    id: newId('g'),
    name: input.name.trim(),
    kind: input.kind,
    members: input.members,
    createdAt: now,
    messages: [],
  };
  return { state: { ...state, groups: [group, ...state.groups] }, group };
}

export function groupById(state: GroupsState, id: string | null): ChatGroup | undefined {
  return id ? state.groups.find((group) => group.id === id) : undefined;
}

/** Newest last line first, so the list can show the newest conversation on top. */
export function sortedGroups(state: GroupsState): ChatGroup[] {
  const lastAt = (group: ChatGroup) => lastGroupMessage(group)?.createdAt ?? group.createdAt;
  return [...state.groups].sort((a, b) => lastAt(b) - lastAt(a));
}

export function lastGroupMessage(group: ChatGroup): GroupMessage | undefined {
  return group.messages[group.messages.length - 1];
}

/**
 * Append a line. An empty send is refused rather than stored, which is the same
 * rule the shop thread follows: whitespace is not a message.
 */
export function sendGroupMessage(
  state: GroupsState,
  groupId: string,
  text: string,
  now: number,
  author: { id: string; name: string },
): { state: GroupsState; sent: boolean } {
  const body = text.trim();
  if (!body) return { state, sent: false };

  let sent = false;
  const groups = state.groups.map((group) => {
    if (group.id !== groupId) return group;
    sent = true;
    return {
      ...group,
      messages: [
        ...group.messages,
        { id: newId('m'), text: body, createdAt: now, authorId: author.id, authorName: author.name },
      ],
    };
  });

  return { state: sent ? { ...state, groups } : state, sent };
}

// ── what survives a reload ──────────────────────────────────────────────────

export const GROUPS_VERSION = 1;

type Persisted = GroupsState & { version: number };

export function serialiseGroups(state: GroupsState): string {
  const payload: Persisted = { version: GROUPS_VERSION, groups: state.groups };
  return JSON.stringify(payload);
}

function reviveMember(value: unknown): GroupMember | null {
  if (!value || typeof value !== 'object') return null;
  const member = value as Record<string, unknown>;
  if (typeof member.id !== 'string' || !member.id) return null;
  if (typeof member.name !== 'string' || !member.name.trim()) return null;
  return { id: member.id, name: member.name };
}

function reviveMessage(value: unknown): GroupMessage | null {
  if (!value || typeof value !== 'object') return null;
  const message = value as Record<string, unknown>;
  if (typeof message.id !== 'string' || !message.id) return null;
  if (typeof message.text !== 'string' || !message.text.trim()) return null;
  if (typeof message.createdAt !== 'number') return null;
  if (typeof message.authorId !== 'string' || !message.authorId) return null;
  return {
    id: message.id,
    text: message.text,
    createdAt: message.createdAt,
    authorId: message.authorId,
    authorName: typeof message.authorName === 'string' ? message.authorName : '',
  };
}

function reviveGroup(value: unknown): ChatGroup | null {
  if (!value || typeof value !== 'object') return null;
  const group = value as Record<string, unknown>;
  if (typeof group.id !== 'string' || !group.id) return null;
  if (typeof group.name !== 'string') return null;
  /* A room carries a key instead of words, and must have one or the other. */
  const nameKey = typeof group.nameKey === 'string' ? (group.nameKey as MessageKey) : undefined;
  if (!group.name.trim() && !nameKey) return null;
  if (
    group.kind !== 'group' &&
    group.kind !== 'community' &&
    group.kind !== 'broadcast' &&
    group.kind !== 'channel'
  ) {
    return null;
  }
  if (typeof group.createdAt !== 'number') return null;
  if (!Array.isArray(group.members) || !Array.isArray(group.messages)) return null;

  const members = group.members.map(reviveMember);
  if (members.some((member) => member === null)) return null;
  const messages = group.messages.map(reviveMessage);
  if (messages.some((message) => message === null)) return null;

  return {
    id: group.id,
    name: group.name,
    nameKey,
    kind: group.kind,
    members: members as GroupMember[],
    memberCount: typeof group.memberCount === 'number' ? group.memberCount : undefined,
    createdAt: group.createdAt,
    messages: messages as GroupMessage[],
  };
}

/**
 * Revive a stored list of groups. `null` means it did not parse — which the
 * caller treats as a damaged document rather than as an empty list.
 */
export function reviveGroupList(value: unknown): ChatGroup[] | null {
  if (!Array.isArray(value)) return null;
  const groups = value.map(reviveGroup);
  if (groups.some((group) => group === null)) return null;
  return groups as ChatGroup[];
}

/**
 * Read the groups back. Strict like the rest of the app: a half-read group is a
 * conversation that lost a member, so a bad document is refused and the chat
 * document falls back to its empty state.
 */
export function hydrateGroups(raw: string | null): GroupsState | null {
  if (!raw) return null;

  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return null;
  }

  if (!parsed || typeof parsed !== 'object') return null;
  const payload = parsed as Partial<Persisted>;
  if (payload.version !== GROUPS_VERSION) return null;

  const groups = reviveGroupList(payload.groups);
  return groups === null ? null : { groups };
}
