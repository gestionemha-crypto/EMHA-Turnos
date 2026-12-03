import { initializeApp } from 'https://www.gstatic.com/firebasejs/11.10.0/firebase-app.js';
import { getAuth, onAuthStateChanged, signInWithEmailAndPassword, sendPasswordResetEmail, signOut } from 'https://www.gstatic.com/firebasejs/11.10.0/firebase-auth.js';
import { getFirestore, doc, getDocFromServer, onSnapshot, runTransaction, serverTimestamp } from 'https://www.gstatic.com/firebasejs/11.10.0/firebase-firestore.js';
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

export function connect(ui) {
  if (!firebaseConfig) throw Error('Falta vincular el proyecto Firebase corporativo.');
  const app = initializeApp(firebaseConfig);
  const auth = getAuth(app);
  const db = getFirestore(app);
  const schedule = doc(db, 'scheduling', 'current');
  const profiles = {admin:'Administrador', operations:'Operaciones', viewer:'Consulta'};
  let stop = () => {};
  let generation = 0;
  ui.login.onsubmit = async event => {
    event.preventDefault();
    try {
      await signInWithEmailAndPassword(auth, ui.email.value, ui.password.value);
    } catch {
      ui.status('No se pudo iniciar sesión. Verifica las credenciales corporativas.');
    } finally {
      ui.password.value = '';
    }
  };
  ui.passwordReset.onclick = async () => {
    if (!ui.email.value || !ui.email.reportValidity()) {
      ui.status('Escribe tu correo corporativo.');
      return;
    }
    try {
      auth.languageCode = 'es';
      await sendPasswordResetEmail(auth, ui.email.value);
      ui.status('Si el correo está registrado, recibirás el enlace de restablecimiento.');
    } catch {
      ui.status('No se pudo solicitar el enlace de restablecimiento.');
    }
  };
  ui.logout.onclick = () => signOut(auth).catch(() => ui.status('No se pudo cerrar la sesión.'));
  onAuthStateChanged(auth, async user => {
    const session = ++generation;
    stop();
    ui.signedOut();
    ui.login.hidden = Boolean(user);
    ui.logout.hidden = !user;
    ui.status(user ? 'Comprobando acceso…' : 'Ingresa con tu cuenta corporativa.');
    if (!user) return;
    try {
      const membership = await getDocFromServer(doc(db, 'roles', user.uid));
      if (session !== generation) return;
      const role = membership.data()?.role;
      if (!Object.hasOwn(profiles, role)) {
        ui.status('La cuenta no tiene un perfil asignado.');
        return;
      }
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
      stop = onSnapshot(schedule, {includeMetadataChanges:true}, snapshot => {
        if (session !== generation || snapshot.metadata.hasPendingWrites || snapshot.metadata.fromCache) return;
        const record = snapshot.data();
        ui.receive(record?.state || ui.initial, record?.revision || 0, role, connection);
        ui.status(profiles[role] + ' · ' + user.email);
      }, () => {
        if (session !== generation) return;
        ui.signedOut();
        ui.status('No se pudo consultar la programación. Verifica el acceso al proyecto.');
      });
    } catch {
      if (session === generation) ui.status('No se pudo comprobar el perfil corporativo.');
    }
  });
}

