// Accounts and list sync. Firebase (firebase.ts) is only downloaded when someone opens
// sign-in, or when this browser already has a signed-in user.
//
// Lists stay in localStorage as the working copy; when signed in every change is also
// saved to the account, and changes made on other devices arrive live.

import { getLists, mergeLists, onListsWrite, replaceLists, type BeachList } from './lists.ts';

type Fb = typeof import('./firebase.ts');

export interface Account {
  status: 'out' | 'loading' | 'in';
  email?: string;
  name?: string;        // display name from Google, if any
  verified?: boolean;
  password?: boolean;   // signed in with email and password (not Google)
  error?: string;       // sync problem, shown in the lists view
}

const OWNER = 'fab:account';     // uid whose lists are in this browser; present while signed in
const UNSYNCED = 'fab:unsynced'; // local changes not yet saved to the account

let acct: Account = { status: localStorage.getItem(OWNER) ? 'loading' : 'out' };
const listeners = new Set<() => void>();
let listsChanged = () => {};

export const account = () => acct;
export const onAccountChange = (fn: () => void) => { listeners.add(fn); };
/** Called when lists change because of the account (sign-in merge, another device, sign-out). */
export const onListsSynced = (fn: () => void) => { listsChanged = fn; };

function set(a: Account) {
  if (JSON.stringify(a) === JSON.stringify(acct)) return;   // e.g. the first "signed out" event on load
  acct = a;
  if (a.status !== 'loading') readyWaiters.splice(0).forEach((fn) => fn());
  listeners.forEach((fn) => fn());
}
const readyWaiters: (() => void)[] = [];
/** Resolves once it's known whether someone is signed in. */
const ready = () => (acct.status === 'loading' ? new Promise<void>((r) => readyWaiters.push(r)) : Promise.resolve());

let fbP: Promise<Fb> | null = null;
function fb(): Promise<Fb> {
  return (fbP ??= import('./firebase.ts').then((m) => { m.watchUser(handleUser); return m; }));
}

// Already signed in here: remember edits made before Firebase finishes loading.
if (localStorage.getItem(OWNER)) {
  onListsWrite(() => localStorage.setItem(UNSYNCED, '1'));
  fb().catch(() => set({ ...acct, status: 'in', error: 'Couldn’t load sync. Your lists are saved on this device.' }));
}

let unwatch: (() => void) | null = null;
let uid: string | null = null;

function handleUser(u: import('./firebase.ts').User | null) {
  unwatch?.(); unwatch = null;
  if (!u) {
    // Signed out (or the session ended): the lists belong to the account, so leave none behind.
    onListsWrite(null);
    if (localStorage.getItem(OWNER)) {
      localStorage.removeItem(OWNER); localStorage.removeItem(UNSYNCED);
      replaceLists([]);
      listsChanged();
    }
    uid = null;
    set({ status: 'out' });
    return;
  }
  const owner = localStorage.getItem(OWNER);
  // Lists made while signed out join the account; another account's leftovers are dropped.
  const local: BeachList[] = owner === null || owner === u.uid ? getLists() : [];
  const fresh = owner !== u.uid;
  uid = u.uid;
  localStorage.setItem(OWNER, u.uid);
  set({
    status: 'in', email: u.email ?? undefined, name: u.displayName ?? undefined, verified: u.emailVerified,
    password: u.providerData.some((p) => p.providerId === 'password'),
  });
  onListsWrite((lists) => { localStorage.setItem(UNSYNCED, '1'); push(lists); });

  let first = true;
  fbP!.then((m) => {
    if (uid !== u.uid) return;
    unwatch = m.watchLists(u.uid, (remote) => {
      if (first) {
        first = false;
        if (fresh) {
          const merged = mergeLists(remote ?? [], local);
          replaceLists(merged);
          if (JSON.stringify(merged) !== JSON.stringify(remote)) push(merged, 0);
        } else if (remote === null || localStorage.getItem(UNSYNCED)) {
          push(getLists(), 0);   // unsaved edits from last time win
          return;
        } else {
          replaceLists(remote);
        }
      } else {
        if (pending) return;      // our newer edit is about to replace this
        replaceLists(remote ?? []);
      }
      if (acct.error) set({ ...acct, error: undefined });
      listsChanged();
    }, () => set({ ...acct, error: 'Sync is unavailable right now. Changes are kept on this device.' }));
  });
}

// Saves are batched; the rules allow at most one write a second per account.
let timer = 0;
let pending: BeachList[] | null = null;
function push(lists: BeachList[], delay = 1200) {
  pending = lists;
  clearTimeout(timer);
  timer = window.setTimeout(flush, delay);
}
async function flush() {
  const lists = pending, id = uid;
  if (!lists || !id) return;
  try {
    const m = await fb();
    await m.saveLists(id, lists);
    if (pending === lists) { pending = null; localStorage.removeItem(UNSYNCED); }
    if (acct.error) set({ ...acct, error: undefined });
  } catch {
    set({ ...acct, error: 'Couldn’t save to your account. Retrying…' });
    if (pending === lists) timer = window.setTimeout(flush, 5000);
  }
}

function message(e: unknown): string {
  const code = (e as { code?: string })?.code ?? '';
  switch (code) {
    case 'auth/invalid-credential': case 'auth/wrong-password': case 'auth/user-not-found': case 'auth/invalid-login-credentials':
      return 'That email and password don’t match an account.';
    case 'auth/email-already-in-use': return 'There’s already an account with that email. Sign in instead.';
    case 'auth/weak-password': return 'Use a password of at least 6 characters.';
    case 'auth/invalid-email': case 'auth/missing-email': return 'Enter a valid email address.';
    case 'auth/missing-password': return 'Enter your password.';
    case 'auth/popup-closed-by-user': case 'auth/cancelled-popup-request': case 'auth/user-cancelled': return '';
    case 'auth/popup-blocked': return 'Your browser blocked the sign-in window. Allow pop-ups for this site and try again.';
    case 'auth/too-many-requests': return 'Too many attempts. Try again in a few minutes.';
    case 'auth/network-request-failed':
      return import.meta.env.DEV ? 'Can’t reach the Firebase emulators. Start them with: npm run emulators' : 'Can’t reach the sign-in service. Check your connection.';
    case 'auth/requires-recent-login': return 'For your security, sign out, sign in again, then delete your account.';
    case 'permission-denied':
      return acct.status === 'in' && !acct.verified ? 'Confirm your email address first.' : 'You just posted. Try again in a minute.';
    case 'unavailable': return 'Can’t reach the server. Check your connection.';
    default: return `Something went wrong${code ? ` (${code})` : ''}. Try again.`;
  }
}

/** Runs an account action; resolves to an error message, or '' on success. */
async function run(fn: (m: Fb) => Promise<unknown>): Promise<string> {
  try { await fn(await fb()); return ''; } catch (e) { return message(e); }
}

export const signInGoogle = () => run((m) => m.signInGoogle());
export const signInEmail = (email: string, pw: string) => run((m) => m.signInEmail(email, pw));
export const signUpEmail = (email: string, pw: string) => run((m) => m.signUpEmail(email, pw));
export const resetPassword = (email: string) => run((m) => m.resetPassword(email));
export const resendVerification = () => run((m) => m.resendVerification());

export async function signOut(): Promise<string> {
  if (pending) await flush();   // don't lose the last edit
  return run((m) => m.signOutUser());
}

export function deleteAccount(): Promise<string> {
  return run(async (m) => {
    m.assertRecentSignIn();   // before anything is torn down
    clearTimeout(timer); pending = null;
    onListsWrite(null);
    unwatch?.(); unwatch = null;
    await m.deleteAccount();
  });
}

// ---------- ratings and condition reports ----------

export type { Feedback, Kind, Mine, Report, ReportData, Review } from './firebase.ts';
type Feedback = import('./firebase.ts').Feedback;

const fbCache = new Map<string, { at: number; fb: Feedback }>();

/** A beach's ratings and recent reports (cached for a minute), or an error message. */
export async function beachFeedback(beach: string, fresh = false): Promise<Feedback | string> {
  const hit = fbCache.get(beach);
  if (!fresh && hit && Date.now() - hit.at < 60_000) return hit.fb;
  try {
    const data = await (await fb()).getFeedback(beach);
    fbCache.set(beach, { at: Date.now(), fb: data });
    return data;
  } catch (e) {
    return import.meta.env.DEV && (e as { code?: string }).code === 'unavailable'
      ? 'Can’t reach the Firebase emulators. Start them with: npm run emulators' : 'Ratings are unavailable right now.';
  }
}
export const cachedFeedback = (beach: string) => fbCache.get(beach)?.fb;

/** Site-wide rating and report totals for the About page (cached for 5 minutes). */
let statsCache: { at: number; p: Promise<import('./firebase.ts').SiteStats> } | undefined;
export function siteStats() {
  if (!statsCache || Date.now() - statsCache.at > 300_000) {
    statsCache = { at: Date.now(), p: fb().then((m) => m.getSiteStats()) };
    statsCache.p.catch(() => { statsCache = undefined; });
  }
  return statsCache.p;
}

/** The signed-in user's own rating and report for a beach. */
export async function myFeedback(beach: string): Promise<import('./firebase.ts').Mine> {
  await ready();
  if (acct.status !== 'in') return { reports: [] };
  try { return await (await fb()).getMine(beach); } catch { return { reports: [] }; }
}

/** The signed-in user's own ratings and reports, for their account page. */
// Kept for a minute per account (the profile page redraws often); cleared whenever the user posts or removes.
let postsCache: { uid: string; at: number; p: Promise<import('./firebase.ts').MyPost[]> } | undefined;
export async function myPosts() {
  await ready();
  const me = uid;
  if (acct.status !== 'in' || !me) return [];
  if (!postsCache || postsCache.uid !== me || Date.now() - postsCache.at > 60_000) {
    const p = fb().then((m) => m.getMyPosts());
    postsCache = { uid: me, at: Date.now(), p };
    p.catch(() => { if (postsCache?.p === p) postsCache = undefined; });
  }
  return postsCache.p;
}


/** report: save that day's report; replace: an older-format report it supersedes; removeReport: the pointer key of a report to delete. */
export async function postFeedback(beach: string, p: { stars?: number; report?: import('./firebase.ts').ReportData; replace?: string; removeReport?: string; name?: string }): Promise<string> {
  const err = await run(async (m) => {
    postsCache = undefined;
    if (p.stars) await m.saveReview(beach, p.stars, p.name);
    if (p.report) await m.saveReport(beach, p.report, p.name, p.replace);
    else if (p.removeReport) await m.removeFeedback('reports', p.removeReport);
  });
  fbCache.delete(beach);
  return err;
}

/** Remove the user's rating (key = beach) or one report (key = its pointer). */
export async function removeMine(kind: import('./firebase.ts').Kind, beach: string, key = beach): Promise<string> {
  const err = await run((m) => m.removeFeedback(kind, key));
  fbCache.delete(beach); postsCache = undefined;
  return err;
}

/** After confirming their email elsewhere: refresh, so posting is allowed. */
export async function checkVerified(): Promise<string> {
  let ok = false;
  const err = await run(async (m) => { ok = await m.refreshVerified(); });
  if (err) return err;
  if (ok) set({ ...acct, verified: true });
  return ok ? '' : 'Not confirmed yet. Open the link in the email we sent, then try again.';
}
