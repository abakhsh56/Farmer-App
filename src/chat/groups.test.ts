import { describe, expect, it } from 'vitest';
import {
  addGroup,
  createGroupsState,
  groupById,
  groupCountKey,
  groupMemberCount,
  groupName,
  hydrateGroups,
  isJoinedRoom,
  joinRoom,
  lastGroupMessage,
  openRooms,
  PUBLIC_ROOMS,
  removeGroup,
  sendGroupMessage,
  serialiseGroups,
  sortedGroups,
  ME,
  type GroupInput,
} from './groups';

const NOW = 1_700_000_000_000;

const input = (over: Partial<GroupInput> = {}): GroupInput => ({
  name: '  Cotton growers  ',
  kind: 'group',
  members: [{ id: 'sajid', name: 'Sajid Khan' }],
  ...over,
});

const seed = () => addGroup(createGroupsState(), input(), NOW).state;

describe('making a group', () => {
  it('keeps the name as written, without the spaces around it', () => {
    const { group } = addGroup(createGroupsState(), input(), NOW);

    expect(group.name).toBe('Cotton growers');
    expect(group.kind).toBe('group');
    expect(group.members).toEqual([{ id: 'sajid', name: 'Sajid Khan' }]);
    expect(group.messages).toEqual([]);
  });

  it('puts the newest group first', () => {
    const first = seed();
    const { state } = addGroup(first, input({ name: 'Water' }), NOW + 1000);

    expect(state.groups.map((group) => group.name)).toEqual(['Water', 'Cotton growers']);
  });

  it('finds a group by id, and says nothing for an id it does not know', () => {
    const state = seed();
    const id = state.groups[0]?.id as string;

    expect(groupById(state, id)?.name).toBe('Cotton growers');
    expect(groupById(state, 'g-nope')).toBeUndefined();
    expect(groupById(state, null)).toBeUndefined();
  });
});

describe('public rooms', () => {
  it('offers only the rooms that have not been joined', () => {
    const room = PUBLIC_ROOMS[0]!;
    const state = joinRoom(createGroupsState(), room, NOW).state;

    expect(openRooms(state).map((entry) => entry.id)).not.toContain(room.id);
    expect(openRooms(state)).toHaveLength(PUBLIC_ROOMS.length - 1);
  });

  it('copies the room into the list with its published count, and once only', () => {
    const room = PUBLIC_ROOMS[0]!;
    const first = joinRoom(createGroupsState(), room, NOW);

    expect(first.group.kind).toBe('channel');
    expect(first.group.nameKey).toBe(room.nameKey);
    expect(groupMemberCount(first.group)).toBe(room.members);

    const again = joinRoom(first.state, room, NOW + 1000);
    expect(again.state).toBe(first.state);
    expect(again.group).toBe(first.group);
  });

  it('keeps a room\'s catalogue name through a reload', () => {
    const room = PUBLIC_ROOMS[1]!;
    const state = joinRoom(createGroupsState(), room, NOW).state;

    const read = hydrateGroups(serialiseGroups(state));
    const restored = read?.groups[0];

    expect(restored?.nameKey).toBe(room.nameKey);
    expect(restored?.memberCount).toBe(room.members);
    expect(groupName(restored!, (key) => `t:${key}`)).toBe(`t:${room.nameKey}`);
  });
});

describe('leaving and deleting a room', () => {
  it('takes a joined room off the list and puts it back in the join list', () => {
    const room = PUBLIC_ROOMS[1]!;
    const joined = joinRoom(createGroupsState(), room, NOW).state;
    expect(openRooms(joined).map((entry) => entry.id)).not.toContain(room.id);

    const left = removeGroup(joined, room.id);

    expect(left.groups).toEqual([]);
    expect(openRooms(left).map((entry) => entry.id)).toContain(room.id);
  });

  it('removes a room the farmer made, and changes nothing for an unknown id', () => {
    const state = seed();
    const id = state.groups[0]?.id as string;

    expect(removeGroup(state, id).groups).toEqual([]);
    expect(removeGroup(state, 'g-nope')).toBe(state);
  });

  it('tells a joined room from one this phone made', () => {
    const joined = joinRoom(createGroupsState(), PUBLIC_ROOMS[0]!, NOW).group;
    const own = addGroup(createGroupsState(), input(), NOW).group;

    expect(isJoinedRoom(joined)).toBe(true);
    expect(isJoinedRoom(own)).toBe(false);
  });

  it('counts followers, recipients and members by kind', () => {
    expect(groupCountKey('channel', 3)).toBe('chat.group.followers');
    expect(groupCountKey('channel', 1)).toBe('chat.group.oneFollower');
    expect(groupCountKey('broadcast', 3)).toBe('chat.group.recipients');
    expect(groupCountKey('broadcast', 1)).toBe('chat.group.oneRecipient');
    expect(groupCountKey('group', 3)).toBe('chat.group.membersCount');
    expect(groupCountKey('community', 3)).toBe('chat.group.membersCount');
  });
});

describe('writing in a group', () => {
  it('adds the line to the group it was sent to', () => {
    const state = seed();
    const id = state.groups[0]?.id as string;

    const { state: next, sent } = sendGroupMessage(state, id, '  Salam  ', NOW + 5, {
      id: ME,
      name: '',
    });

    expect(sent).toBe(true);
    const message = lastGroupMessage(next.groups[0]!);
    expect(message?.text).toBe('Salam');
    expect(message?.authorId).toBe(ME);
    expect(next.groups[0]?.messages).toHaveLength(1);
  });

  it('refuses whitespace, and changes nothing when it does', () => {
    const state = seed();
    const id = state.groups[0]?.id as string;

    const { state: next, sent } = sendGroupMessage(state, id, '   ', NOW, { id: ME, name: '' });

    expect(sent).toBe(false);
    expect(next).toBe(state);
  });

  it('refuses a group id it does not know', () => {
    const state = seed();
    const { sent } = sendGroupMessage(state, 'g-nope', 'hello', NOW, { id: ME, name: '' });

    expect(sent).toBe(false);
  });

  it('orders the list by the newest line, not by when the group was made', () => {
    const first = seed();
    const { state, group } = addGroup(first, input({ name: 'Water' }), NOW + 1000);
    /* The older group gets the newer line, so it should rise to the top. */
    const older = state.groups.find((entry) => entry.name === 'Cotton growers');
    const withLine = sendGroupMessage(state, older!.id, 'Ab pani aa gaya', NOW + 2000, {
      id: ME,
      name: '',
    }).state;

    expect(group.name).toBe('Water');
    expect(sortedGroups(withLine).map((entry) => entry.name)).toEqual([
      'Cotton growers',
      'Water',
    ]);
  });
});

describe('what survives a reload', () => {
  it('reads back the groups and their lines', () => {
    const state = seed();
    const id = state.groups[0]?.id as string;
    const sent = sendGroupMessage(state, id, 'Salam', NOW + 1, { id: ME, name: '' }).state;

    const read = hydrateGroups(serialiseGroups(sent));

    expect(read?.groups).toHaveLength(1);
    expect(read?.groups[0]?.name).toBe('Cotton growers');
    expect(read?.groups[0]?.messages[0]?.text).toBe('Salam');
  });

  it('refuses a payload it cannot read whole', () => {
    expect(hydrateGroups(null)).toBeNull();
    expect(hydrateGroups('{oops')).toBeNull();
    expect(hydrateGroups(JSON.stringify({ version: 1 }))).toBeNull();
    expect(hydrateGroups(JSON.stringify({ version: 1, groups: 'nope' }))).toBeNull();
    expect(
      hydrateGroups(
        JSON.stringify({
          version: 1,
          // A group with no kind is a row the screen cannot draw.
          groups: [{ id: 'g-1', name: 'One', createdAt: NOW, members: [], messages: [] }],
        }),
      ),
    ).toBeNull();
  });

  it('reads a broadcast whose member list is empty', () => {
    const { group } = addGroup(createGroupsState(), input({ kind: 'broadcast', members: [] }), NOW);
    const read = hydrateGroups(serialiseGroups({ groups: [group] }));

    expect(read?.groups[0]?.kind).toBe('broadcast');
    expect(read?.groups[0]?.members).toEqual([]);
  });

  it('reads a channel back', () => {
    const { group } = addGroup(
      createGroupsState(),
      input({ name: 'Mandi rates', kind: 'channel', members: [] }),
      NOW,
    );
    const read = hydrateGroups(serialiseGroups({ groups: [group] }));

    expect(read?.groups[0]?.kind).toBe('channel');
  });
});
