// Beach lists, kept in this browser's localStorage. When signed in, account.ts also syncs
// them to the user's account through onListsWrite.
// Each entry keeps the beach's name and position, so it survives a rebuild of the beach data.

export interface ListBeach { id: string; name: string; sub: string; lat: number; lon: number; inland?: boolean }
export interface BeachList { id: string; name: string; beaches: ListBeach[] }

const KEY = 'fab:lists';
const OLD_SAVED_KEY = 'fab:saved';   // single "saved" list from before lists existed
export const DEFAULT_LIST = 'Favorites';

let writeHook: ((lists: BeachList[]) => void) | null = null;
/** Called after every local change (not after replaceLists). */
export const onListsWrite = (fn: typeof writeHook) => { writeHook = fn; };

function write(lists: BeachList[]) {
  localStorage.setItem(KEY, JSON.stringify(lists));
  writeHook?.(lists);
}

/** Replace every list, e.g. with the copy from the user's account. */
export function replaceLists(lists: BeachList[]) { localStorage.setItem(KEY, JSON.stringify(lists)); }

/** Combine two sets of lists: same id or same name (ignoring case) merge, keeping a's order first. */
export function mergeLists(a: BeachList[], b: BeachList[]): BeachList[] {
  const out: BeachList[] = a.map((l) => ({ ...l, beaches: [...l.beaches] }));
  for (const l of b) {
    const t = out.find((x) => x.id === l.id) ?? out.find((x) => x.name.toLowerCase() === l.name.toLowerCase());
    if (!t) { out.push({ ...l, beaches: [...l.beaches] }); continue; }
    for (const x of l.beaches) if (!t.beaches.some((y) => y.id === x.id)) t.beaches.push(x);
  }
  return out;
}

export function getLists(): BeachList[] {
  let lists: BeachList[] = [];
  try { lists = JSON.parse(localStorage.getItem(KEY) ?? '[]'); } catch { /* corrupt: start over */ }
  // One-time move of the old saved beaches into a Favorites list.
  const old = localStorage.getItem(OLD_SAVED_KEY);
  if (old) {
    try {
      const beaches: ListBeach[] = JSON.parse(old);
      if (beaches.length) lists.unshift({ id: newId(), name: DEFAULT_LIST, beaches });
      write(lists);
    } catch { /* ignore */ }
    localStorage.removeItem(OLD_SAVED_KEY);
  }
  return lists;
}

const newId = () => Date.now().toString(36) + Math.random().toString(36).slice(2, 6);
export const getList = (id: string) => getLists().find((l) => l.id === id);

export function createList(name: string, first?: ListBeach): BeachList {
  const lists = getLists();
  const list = { id: newId(), name: name.trim() || DEFAULT_LIST, beaches: first ? [first] : [] };
  lists.push(list);
  write(lists);
  return list;
}

export function renameList(id: string, name: string) {
  const lists = getLists();
  const l = lists.find((x) => x.id === id);
  if (l && name.trim()) { l.name = name.trim(); write(lists); }
}

export function deleteList(id: string) { write(getLists().filter((l) => l.id !== id)); }

export function setInList(listId: string, b: ListBeach, on: boolean) {
  const lists = getLists();
  const l = lists.find((x) => x.id === listId);
  if (!l) return;
  l.beaches = l.beaches.filter((x) => x.id !== b.id);
  if (on) l.beaches.unshift(b);
  write(lists);
}

/** Ids of every beach in any list. */
export function savedIds(): Set<string> {
  return new Set(getLists().flatMap((l) => l.beaches.map((b) => b.id)));
}

/** Every saved beach once, whichever lists it is in. */
export function allSaved(): ListBeach[] {
  const seen = new Map<string, ListBeach>();
  for (const l of getLists()) for (const b of l.beaches) if (!seen.has(b.id)) seen.set(b.id, b);
  return [...seen.values()];
}
