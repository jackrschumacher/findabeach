// Firebase: sign-in and list sync. Loaded on demand by account.ts, so visitors who never
// sign in download none of it (nor reCAPTCHA).
//
// Development (`vite` dev server) talks to the local emulators under a `demo-` project,
// which can never reach the live project. Production builds use the live project, with
// App Check (reCAPTCHA Enterprise, bound to findabeach.org) on every Firestore request.

import { initializeApp } from 'firebase/app';
import { initializeAppCheck, ReCaptchaEnterpriseProvider } from 'firebase/app-check';
import {
  connectAuthEmulator, createUserWithEmailAndPassword, deleteUser, getAuth, GoogleAuthProvider,
  onAuthStateChanged, sendEmailVerification, sendPasswordResetEmail, signInWithEmailAndPassword,
  signInWithPopup, signOut, type User,
} from 'firebase/auth';
import {
  average, collection, collectionGroup, connectFirestoreEmulator, count, deleteDoc, doc, getAggregateFromServer, getDoc, getDocs,
  initializeFirestore, limit, onSnapshot, orderBy, query, serverTimestamp, setDoc, Timestamp, where, writeBatch,
} from 'firebase/firestore';
import type { BeachList } from './lists.ts';

const DEV = import.meta.env.DEV;

// Public by design: these ship in every page. Access is limited by App Check and firestore.rules.
const config = DEV
  ? { apiKey: 'demo-key', authDomain: 'localhost', projectId: 'demo-findabeach', appId: 'demo' }
  : {
      apiKey: 'AIzaSyDZ7Sh442oDjis91t2NooNCl1EA5e1n_4k',
      authDomain: 'findabeach.firebaseapp.com',
      projectId: 'findabeach',
      storageBucket: 'findabeach.firebasestorage.app',
      messagingSenderId: '91061136874',
      appId: '1:91061136874:web:1915488a6251d282af5693',
    };
const RECAPTCHA_KEY = '6LfsgE8uAAAAAL2AuELSdKXZvXMziGBdLnRQz2k6';

const app = initializeApp(config);
if (!DEV) {
  initializeAppCheck(app, { provider: new ReCaptchaEnterpriseProvider(RECAPTCHA_KEY), isTokenAutoRefreshEnabled: true });
}
const auth = getAuth(app);
// Optional fields left undefined (e.g. a saved beach's `inland`) are dropped rather than failing the save.
const db = initializeFirestore(app, { ignoreUndefinedProperties: true });
if (DEV) {
  const host = location.hostname;   // so a phone on the LAN (vite --host) reaches the emulators too
  connectAuthEmulator(auth, `http://${host}:9099`, { disableWarnings: true });
  connectFirestoreEmulator(db, host, 8080);
}

export type { User };
export const watchUser = (cb: (u: User | null) => void) => onAuthStateChanged(auth, cb);
export const displayName = () => auth.currentUser?.displayName ?? '';

export async function signInGoogle() {
  await signInWithPopup(auth, new GoogleAuthProvider());
}
export async function signInEmail(email: string, password: string) {
  await signInWithEmailAndPassword(auth, email, password);
}
export async function signUpEmail(email: string, password: string) {
  const { user } = await createUserWithEmailAndPassword(auth, email, password);
  await sendEmailVerification(user).catch(() => { /* can resend later */ });
}
export const resendVerification = () => (auth.currentUser ? sendEmailVerification(auth.currentUser) : Promise.resolve());
export const resetPassword = (email: string) => sendPasswordResetEmail(auth, email);
export const signOutUser = () => signOut(auth);

/** Firebase only lets an account be deleted within a few minutes of signing in. */
export function assertRecentSignIn() {
  const t = Date.parse(auth.currentUser?.metadata.lastSignInTime ?? '');
  if (!(Date.now() - t < 4 * 60_000)) throw Object.assign(new Error('stale'), { code: 'auth/requires-recent-login' });
}

/** Deletes the user's stored data (lists, ratings, reports), then the account. */
export async function deleteAccount() {
  const u = auth.currentUser;
  if (!u) return;
  assertRecentSignIn();
  for (const kind of KINDS) {
    const mine = await getDocs(collection(db, 'users', u.uid, kind));
    for (const m of mine.docs) await removeFeedback(kind, m.id);
  }
  await deleteDoc(doc(db, 'users', u.uid));
  await deleteUser(u);
}

const userDoc = (uid: string) => doc(db, 'users', uid);

/** Live remote lists; `null` when the user has no document yet. */
export function watchLists(uid: string, cb: (lists: BeachList[] | null) => void, onError: (e: unknown) => void) {
  return onSnapshot(userDoc(uid), (snap) => {
    if (snap.metadata.hasPendingWrites) return;   // our own write echoing back
    cb(snap.exists() ? ((snap.data().lists ?? []) as BeachList[]) : null);
  }, onError);
}

export const saveLists = (uid: string, lists: BeachList[]) =>
  setDoc(userDoc(uid), { lists, updated: serverTimestamp() });

/** For email accounts: picks up a confirmation made in another tab. Returns whether it's confirmed. */
export async function refreshVerified(): Promise<boolean> {
  const u = auth.currentUser;
  if (!u) return false;
  await u.reload();
  if (u.emailVerified) await u.getIdToken(true);   // the rules read email_verified from the token
  return u.emailVerified;
}

// ---------- ratings and condition reports ----------
// Public: beaches/{beach}/reviews/{id} and beaches/{beach}/reports/{id}, with random ids so
// anonymous posts can't be linked across beaches. Private: users/{uid}/{kind}/{beach} = { id },
// which lets the rules allow one of each per person per beach, editable only by its author.

export type Kind = 'reviews' | 'reports';
const KINDS: Kind[] = ['reviews', 'reports'];
export const REPORT_DAYS = 7;

export interface Review { stars: number; name?: string; updated: number }
/** A condition report: any of cleanliness 1–5 (very dirty → spotless), amenities 1–5 (none → excellent),
 *  water 1–5 (glassy → rough), heads-up tags. */
export const SCALE_IDS = ['clean', 'amenities', 'water'] as const;
export type ScaleId = typeof SCALE_IDS[number];
// parking: estimated spots, 0 = none. daysAgo: when they were there, 0 (today) … 6.
export interface ReportData { clean?: number; amenities?: number; water?: number; parking?: number; tags: string[]; daysAgo?: number }
export const MAX_PARKING = 2000;
export interface Report extends ReportData { name?: string; created: number; observed: number }   // observed: the day they were there
const toReport = (x: Record<string, any>): Report => ({ clean: x.clean, amenities: x.amenities, water: x.water, parking: x.parking, tags: x.tags ?? [], name: x.name, created: ms(x.created), observed: ms(x.observed ?? x.created) });
export interface Feedback {
  avg: number | null; count: number; dist: number[];   // dist[0] = 1-star count
  reviews: Review[];
  reports: Report[];                                    // last REPORT_DAYS days
  overall: Partial<Record<ScaleId | 'parking', { avg: number; n: number }>>;   // every report on record (one per person)
}

const ms = (t: unknown) => (t instanceof Timestamp ? t.toMillis() : Date.now());

export async function getFeedback(beach: string): Promise<Feedback> {
  const reviews = collection(db, 'beaches', beach, 'reviews');
  const reports = collection(db, 'beaches', beach, 'reports');
  const since = Timestamp.fromMillis(Date.now() - REPORT_DAYS * 86400_000);
  const [dist, recent, rep, overall] = await Promise.all([
    Promise.all([1, 2, 3, 4, 5].map((n) => getAggregateFromServer(query(reviews, where('stars', '==', n)), { n: count() }).then((a) => a.data().n))),
    getDocs(query(reviews, orderBy('updated', 'desc'), limit(5))),
    // A report's day is never after it was posted, so everything seen in the window was also posted in it.
    // Querying by `created` keeps reports from before `observed` existed (they count as the day posted).
    getDocs(query(reports, where('created', '>=', since), orderBy('created', 'desc'), limit(50))),
    Promise.all([...SCALE_IDS, 'parking' as const].map((id) => getAggregateFromServer(query(reports, where(id, '>=', id === 'parking' ? 0 : 1)), { n: count(), avg: average(id) })
      .then((a) => [id, a.data()] as const))),
  ]);
  const total = dist.reduce((a, c) => a + c, 0);
  return {
    count: total,
    avg: total ? dist.reduce((a, c, i) => a + c * (i + 1), 0) / total : null,
    dist,
    reviews: recent.docs.map((d) => ({ stars: d.data().stars, name: d.data().name, updated: ms(d.data().updated) })),
    reports: rep.docs.map((d) => toReport(d.data())).filter((r) => r.observed >= since.toMillis()).sort((a, b) => b.observed - a.observed),
    overall: Object.fromEntries(overall.filter(([, a]) => a.n && a.avg !== null).map(([id, a]) => [id, { avg: a.avg!, n: a.n }])),
  };
}

/** The signed-in user's own rating and report for a beach. */
export async function getMine(beach: string): Promise<{ review?: Review; report?: Report }> {
  const u = auth.currentUser;
  if (!u) return {};
  const out: { review?: Review; report?: Report } = {};
  for (const kind of KINDS) {
    const m = await getDoc(doc(db, 'users', u.uid, kind, beach));
    if (!m.exists()) continue;
    const d = await getDoc(doc(db, 'beaches', beach, kind, m.data().id));
    if (!d.exists()) continue;
    const x = d.data();
    if (kind === 'reviews') out.review = { stars: x.stars, name: x.name, updated: ms(x.updated) };
    else out.report = toReport(x);
  }
  return out;
}

/** Site-wide totals for the About page. The filters are required by the rules: they're what keeps
 *  these collection-group queries from ever touching the private pointers (which share the names). */
export interface SiteStats {
  ratings: number; avg: number | null; dist: number[];   // dist[0] = 1-star count
  reports: number; week: number;
  scales: Partial<Record<ScaleId, number>>;   // average over every report that rated it
}
export async function getSiteStats(): Promise<SiteStats> {
  const reviews = query(collectionGroup(db, 'reviews'), where('stars', '>=', 1));
  const reportsQ = (from: Date) => query(collectionGroup(db, 'reports'), where('created', '>=', Timestamp.fromDate(from)));
  const all = reportsQ(new Date('2000-01-01T00:00:00Z'));
  const [r, dist, rep, week, scales] = await Promise.all([
    getAggregateFromServer(reviews, { n: count(), avg: average('stars') }),
    Promise.all([1, 2, 3, 4, 5].map((n) => getAggregateFromServer(query(collectionGroup(db, 'reviews'), where('stars', '==', n)), { n: count() }).then((a) => a.data().n))),
    getAggregateFromServer(all, { n: count() }),
    getAggregateFromServer(reportsQ(new Date(Date.now() - REPORT_DAYS * 86400_000)), { n: count() }),
    Promise.all(SCALE_IDS.map((id) => getAggregateFromServer(all, { avg: average(id) }).then((a) => [id, a.data().avg] as const))),
  ]);
  return {
    ratings: r.data().n, avg: r.data().avg ?? null, dist, reports: rep.data().n, week: week.data().n,
    scales: Object.fromEntries(scales.filter(([, v]) => v !== null)),
  };
}

/** Every rating and report this user has posted, newest first, one entry per beach. */
export interface MyPost { beach: string; review?: Review; report?: Report; when: number }
export async function getMyPosts(): Promise<MyPost[]> {
  const u = auth.currentUser;
  if (!u) return [];
  const byBeach = new Map<string, MyPost>();
  await Promise.all(KINDS.map(async (kind) => {
    const ptrs = await getDocs(collection(db, 'users', u.uid, kind));
    await Promise.all(ptrs.docs.map(async (p) => {
      const d = await getDoc(doc(db, 'beaches', p.id, kind, p.data().id));
      if (!d.exists()) return;
      const x = d.data(), e = byBeach.get(p.id) ?? { beach: p.id, when: 0 };
      if (kind === 'reviews') { e.review = { stars: x.stars, name: x.name, updated: ms(x.updated) }; e.when = Math.max(e.when, e.review.updated); }
      else { e.report = toReport(x); e.when = Math.max(e.when, e.report.created); }
      byBeach.set(p.id, e);
    }));
  }));
  return [...byBeach.values()].sort((a, b) => b.when - a.when);
}

async function putFeedback(kind: Kind, beach: string, data: Record<string, unknown>) {
  const u = auth.currentUser!;
  const mapRef = doc(db, 'users', u.uid, kind, beach);
  const m = await getDoc(mapRef);
  const b = writeBatch(db);
  if (m.exists()) {
    b.set(doc(db, 'beaches', beach, kind, m.data().id), data);
  } else {
    const ref = doc(collection(db, 'beaches', beach, kind));   // new random id
    b.set(ref, data);
    b.set(mapRef, { id: ref.id });
  }
  await b.commit();
}

export const saveReview = (beach: string, stars: number, name?: string) =>
  putFeedback('reviews', beach, { stars, ...(name ? { name } : {}), updated: serverTimestamp() });
export const saveReport = (beach: string, r: ReportData, name?: string) =>
  putFeedback('reports', beach, {
    ...Object.fromEntries(SCALE_IDS.filter((id) => r[id]).map((id) => [id, r[id]])), ...(r.tags.length ? { tags: r.tags } : {}),
    ...(r.parking !== undefined ? { parking: r.parking } : {}),
    ...(name ? { name } : {}), created: serverTimestamp(), observed: observedAt(r.daysAgo ?? 0),
  });

/** Today is the server's time (so a wrong device clock can't date it in the future); earlier days are noon that day. */
function observedAt(daysAgo: number) {
  if (!daysAgo) return serverTimestamp();
  const d = new Date();
  d.setDate(d.getDate() - daysAgo);
  d.setHours(12, 0, 0, 0);
  return Timestamp.fromDate(d);
}

export async function removeFeedback(kind: Kind, beach: string) {
  const u = auth.currentUser!;
  const mapRef = doc(db, 'users', u.uid, kind, beach);
  const m = await getDoc(mapRef);
  if (!m.exists()) return;
  const b = writeBatch(db);
  b.delete(doc(db, 'beaches', beach, kind, m.data().id));
  b.delete(mapRef);
  await b.commit();
}
