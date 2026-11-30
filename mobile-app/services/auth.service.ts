import { createUserWithEmailAndPassword, onAuthStateChanged, sendPasswordResetEmail, signInWithEmailAndPassword, signOut as firebaseSignOut, updateProfile } from 'firebase/auth';
import { logAudit } from './audit.service';
import { doc, onSnapshot, setDoc } from 'firebase/firestore';
import type { AppUser } from '@/types/auth.types';
import { firebaseAuth, firestore } from './firebase';

export interface SessionUser { uid: string; email: string; }
export function friendlyAuthError(error: unknown) {
  const code = (error as { code?: string }).code ?? '';
  if (code === 'auth/invalid-credential' || code === 'auth/user-not-found' || code === 'auth/wrong-password') return 'Incorrect email or password.';
  if (code === 'auth/email-already-in-use') return 'An account with this email already exists.';
  if (code === 'auth/weak-password') return 'Password must be at least 6 characters.';
  if (code === 'auth/network-request-failed') return 'Could not reach Firebase. Check your connection.';
  return error instanceof Error ? error.message : 'Something went wrong.';
}

export async function signInWithEmail(email: string, password: string) {
  // FR-AUTH-008: failed sign-ins are recorded by Google (Identity Platform logging), not by the
  // app: a signed-out app cannot write to Firestore, and Cloud Functions are not deployed.
  await signInWithEmailAndPassword(firebaseAuth, email.trim().toLowerCase(), password);
  logAudit('auth.login', 'user', firebaseAuth.currentUser?.uid ?? '');
}
export async function signOut() { await firebaseSignOut(firebaseAuth); }

export function onAuthChanged(callback: (user: SessionUser | null) => void, onError: (error: Error) => void) {
  return onAuthStateChanged(firebaseAuth, (user) => callback(user ? { uid: user.uid, email: user.email ?? '' } : null), onError);
}

export async function registerStudent(input: { displayName: string; email: string; password: string }) {
  const credential = await createUserWithEmailAndPassword(firebaseAuth, input.email.trim().toLowerCase(), input.password);
  await updateProfile(credential.user, { displayName: input.displayName.trim() });
  await setDoc(doc(firestore, 'users', credential.user.uid), {
    uid: credential.user.uid,
    email: input.email.trim().toLowerCase(),
    displayName: input.displayName.trim(),
    role: 'student', active: false, approvalStatus: 'pending',
    degreeId: '', streamId: '', year: 0, batchId: '', batchName: '',
    createdAt: new Date().toISOString(),
  });
  await firebaseSignOut(firebaseAuth);
}

export const resetPassword = (email: string) => sendPasswordResetEmail(firebaseAuth, email.trim().toLowerCase());

const APP_ROLES = ['admin', 'faculty', 'mount', 'student'];

/**
 * Live profile users/{uid}. `reason` explains a null profile.
 * A "missing" answer that only comes from the local cache (server not reached yet) is ignored,
 * so a slow connection is not mistaken for "not authorised".
 */
export function subscribeToProfile(uid: string, onProfile: (profile: AppUser | null, reason?: string) => void, onError: (error: Error) => void) {
  let last = '';
  return onSnapshot(doc(firestore, 'users', uid), { includeMetadataChanges: true }, (snapshot) => {
    const data = snapshot.data();
    // Metadata-only updates (e.g. cache → server confirmation) repeat the same data: skip them.
    const key = `${snapshot.exists()}:${JSON.stringify(data ?? null)}`;
    if (key === last && !(snapshot.exists() === false && !snapshot.metadata.fromCache)) return;
    if (!snapshot.exists() || !data) {
      if (snapshot.metadata.fromCache) return; // wait for the server's answer
      last = key;
      onProfile(null, `No profile exists for this login (user ID ${uid}). Ask the administrator to add it in Admin → User Manager.`);
      return;
    }
    last = key;
    if (!APP_ROLES.includes(data.role)) {
      onProfile(null, `This account's role is "${String(data.role ?? 'none')}", which this app does not support. In Admin → User Manager give it an instructor, recorder (mount) or student role.`);
      return;
    }
    onProfile({ ...data, uid, email: String(data.email ?? ''), displayName: String(data.displayName ?? data.email ?? 'User'), active: data.active !== false } as AppUser);
  }, onError);
}
