import { initializeApp } from 'https://www.gstatic.com/firebasejs/11.10.0/firebase-app.js';
import { getAuth, signInAnonymously, signOut } from 'https://www.gstatic.com/firebasejs/11.10.0/firebase-auth.js';
import { getFirestore, doc, onSnapshot, runTransaction, serverTimestamp } from 'https://www.gstatic.com/firebasejs/11.10.0/firebase-firestore.js';
import { firebaseConfig } from './firebase-config.js';

function changedEntries(previous, next) {
  return [...new Set([...Object.keys(previous), ...Object.keys(next)])]
    .filter(key => JSON.stringify(previous[key]) !== JSON.stringify(next[key]))
    .map(key => ({key, before:previous[key] ?? null, after:next[key] ?? null}));
}

function history(before, after) {
  const byId = workers => Object.fromEntries(workers.map(worker => [worker.id, worker]));
  return {
    workers: changedEntries(byId(before.workers), byId(after.workers)),
    exceptions: changedEntries(before.overrides, after.overrides),
    rotation: changedEntries(
      {reference:before.rotation, dayShift:before.dayShift},
      {reference:after.rotation, dayShift:after.dayShift}
    )
  };
}

export async function connect(ui) {
  if (!firebaseConfig) throw Error('Falta vincular el proyecto Firebase corporativo.');
  const app = initializeApp(firebaseConfig);
  const auth = getAuth(app);
  const db = getFirestore(app);
  const schedule = doc(db, 'scheduling', 'current');
  await auth.authStateReady();
  if (auth.currentUser && !auth.currentUser.isAnonymous) await signOut(auth);
  const user = auth.currentUser || (await signInAnonymously(auth)).user;
  const connection = {
    async commit(state, expected, action) {
      await runTransaction(db, async transaction => {
        const current = await transaction.get(schedule);
        const previous = current.data();
        if ((previous?.revision || 0) !== expected) {
          throw Error('La programación cambió en otro equipo. Revisa los datos y vuelve a intentar.');
        }
        const revision = expected + 1;
        const updatedAt = serverTimestamp();
        const audit = doc(db, 'scheduleAudit', String(revision));
        transaction.set(schedule, {state, revision, updatedAt, uid:user.uid, auditId:audit.id});
        const before = previous?.state || ui.initial;
        const changed = [...new Set([...Object.keys(before), ...Object.keys(state)])]
          .filter(key => JSON.stringify(before[key]) !== JSON.stringify(state[key]));
        transaction.set(audit, {revision, updatedAt, uid:user.uid, action, changed, details:history(before,state), auditId:audit.id});
      });
    }
  };

  onSnapshot(schedule, {includeMetadataChanges:true}, snapshot => {
    if (snapshot.metadata.hasPendingWrites || snapshot.metadata.fromCache) return;
    const record = snapshot.data();
    ui.receive(record?.state || ui.initial, record?.revision || 0, 'admin', connection);
    ui.status('Programación compartida');
  }, () => {
    ui.signedOut();
    ui.status('No se pudo abrir la programación compartida. Recarga la página para reintentar.');
  });
}
