import { firebaseConfig, STORE_DOC_ID } from '../domain/firebase-config.mjs';

const SDK_VERSION = '11.6.0';
let lastPushAt = 0;

let initializedPromise = null;
let modules = null;

async function ensureFirebase() {
  if (initializedPromise) return initializedPromise;
  initializedPromise = (async () => {
    const [appMod, authMod, fsMod] = await Promise.all([
      import(`https://www.gstatic.com/firebasejs/${SDK_VERSION}/firebase-app.js`),
      import(`https://www.gstatic.com/firebasejs/${SDK_VERSION}/firebase-auth.js`),
      import(`https://www.gstatic.com/firebasejs/${SDK_VERSION}/firebase-firestore.js`)
    ]);
    const app = appMod.getApps().length
      ? appMod.getApp()
      : appMod.initializeApp(firebaseConfig);
    const auth = authMod.getAuth(app);
    const db = fsMod.getFirestore(app);
    modules = { appMod, authMod, fsMod, app, auth, db };
    return modules;
  })();
  return initializedPromise;
}

export async function signInWithEmail(email, password) {
  const { authMod, auth } = await ensureFirebase();
  const cred = await authMod.signInWithEmailAndPassword(auth, email.trim(), password);
  return cred.user;
}

export async function signOutFirebase() {
  const { authMod, auth } = await ensureFirebase();
  await authMod.signOut(auth);
}

export async function onFirebaseAuth(callback) {
  const { authMod, auth } = await ensureFirebase();
  return authMod.onAuthStateChanged(auth, callback);
}

export async function getUserProfile(uid) {
  const { fsMod, db } = await ensureFirebase();
  const snap = await fsMod.getDoc(fsMod.doc(db, 'users', uid));
  return snap.exists() ? { uid: snap.id, ...snap.data() } : null;
}

export async function upsertUserProfile(uid, profile) {
  const { fsMod, db } = await ensureFirebase();
  await fsMod.setDoc(fsMod.doc(db, 'users', uid), {
    ...profile,
    updatedAt: Date.now()
  }, { merge: true });
}

export async function createStaffAuthAccount(email, password) {
  const { appMod, authMod } = await ensureFirebase();
  const name = 'warox-secondary-create';
  const existing = appMod.getApps().find(a => a.name === name);
  const secondaryApp = existing || appMod.initializeApp(firebaseConfig, name);
  const secondaryAuth = authMod.getAuth(secondaryApp);
  try {
    const cred = await authMod.createUserWithEmailAndPassword(secondaryAuth, email.trim(), password);
    const uid = cred.user.uid;
    await authMod.signOut(secondaryAuth);
    return uid;
  } finally {
    // Keep app instance reusable without touching the primary user's session.
  }
}

export async function pushPosState(state, actorLabel = '', expectedPayload) {
  const { fsMod, auth, db } = await ensureFirebase();
  if (!auth.currentUser) return false;
  const payload = JSON.stringify(state);
  const now = Date.now();
  lastPushAt = now;
  const ref = fsMod.doc(db, 'posState', STORE_DOC_ID);
  const update = {
    payload,
    updatedAt: now,
    updatedBy: String(actorLabel || auth.currentUser.email || auth.currentUser.uid).slice(0, 128),
    resetId: String(state.resetId || '').slice(0, 128)
  };
  if (expectedPayload !== undefined) {
    await fsMod.runTransaction(db, async transaction=>{
      const previous=await transaction.get(ref);
      if ((previous.data()?.payload ?? null)!==expectedPayload) {
        throw new Error('ข้อมูลบนคลาวด์เปลี่ยนแล้ว กรุณาเปิดหน้ารายงานและตรวจยอดอีกครั้ง');
      }
      transaction.set(ref,update);
    });
  } else await fsMod.setDoc(ref,update);
  return true;
}

export async function pullPosStateOnce() {
  const { fsMod, auth, db } = await ensureFirebase();
  if (!auth.currentUser) return null;
  const snap = await fsMod.getDoc(fsMod.doc(db, 'posState', STORE_DOC_ID));
  if (!snap.exists()) return null;
  const data = snap.data();
  if (!data?.payload) return null;
  return { ...data, parsed: JSON.parse(data.payload) };
}

export async function subscribePosState(onRemote) {
  const { fsMod, db } = await ensureFirebase();
  const ref = fsMod.doc(db, 'posState', STORE_DOC_ID);
  return fsMod.onSnapshot(ref, snap => {
    if (!snap.exists()) return;
    const data = snap.data();
    if (!data?.payload || data.updatedAt === lastPushAt) return;
    try {
      onRemote({ ...data, parsed: JSON.parse(data.payload) });
    } catch {}
  }, err => {
    console.warn('Firestore sync listener error:', err);
  });
}

export { firebaseConfig, STORE_DOC_ID };
