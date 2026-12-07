const { onCall, HttpsError } = require('firebase-functions/v2/https');
const { initializeApp } = require('firebase-admin/app');
const { getAuth } = require('firebase-admin/auth');
const { getFirestore, FieldValue } = require('firebase-admin/firestore');

initializeApp();
const db = getFirestore();
const auth = getAuth();
const REGION = 'europe-west1';
const ROLES = ['admin', 'manager', 'accountant', 'collector', 'maintenance', 'viewer', 'custom', 'tenant'];
const DOCS = ['params', 'bats', 'locs', 'pay', 'chg', 'trv', 'bail'];
const TABS = ['accueil', 'loyers', 'locaux', 'alertes', 'depenses', 'finances', 'reglages', 'mon-espace'];

async function requireAdmin(request) {
  if (!request.auth) throw new HttpsError('unauthenticated', 'Connexion requise.');
  const snap = await db.doc(`users/${request.auth.uid}`).get();
  if (!snap.exists || snap.data().role !== 'admin' || !snap.data().tenantId) {
    throw new HttpsError('permission-denied', 'Réservé à l’administrateur du patrimoine.');
  }
  return { uid: request.auth.uid, tenantId: snap.data().tenantId };
}
function requiredString(value, field, max = 180) {
  if (typeof value !== 'string' || !value.trim() || value.trim().length > max) {
    throw new HttpsError('invalid-argument', `Champ invalide : ${field}.`);
  }
  return value.trim();
}
function validAmount(value, field, optional = false) {
  if (optional && (value === undefined || value === null || value === '')) return 0;
  const n = Number(value);
  if (!Number.isFinite(n) || n < 0 || n > 100000000000) throw new HttpsError('invalid-argument', `Montant invalide : ${field}.`);
  return n;
}
function permissionList(value, allowed, field) {
  if (value === undefined) return [];
  if (!Array.isArray(value) || value.some(x => typeof x !== 'string' || !allowed.includes(x))) throw new HttpsError('invalid-argument', `Droits invalides : ${field}.`);
  return [...new Set(value)];
}
function occupantData(data) {
  const dueDay = Number(data.dueDay);
  if (!Number.isInteger(dueDay) || dueDay < 1 || dueDay > 28) throw new HttpsError('invalid-argument', 'Le jour d’échéance doit être compris entre 1 et 28.');
  const start = requiredString(data.leaseStart, 'début du bail', 10);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(start)) throw new HttpsError('invalid-argument', 'Date de début du bail invalide.');
  const end = data.leaseEnd ? requiredString(data.leaseEnd, 'fin du bail', 10) : '';
  if (end && (!/^\d{4}-\d{2}-\d{2}$/.test(end) || end < start)) throw new HttpsError('invalid-argument', 'Date de fin du bail invalide.');
  return {
    displayName: requiredString(data.displayName, 'nom complet'),
    localId: requiredString(data.localId, 'référence du logement'),
    rentAmount: validAmount(data.rentAmount, 'loyer'),
    dueDay,
    leaseStart: start,
    leaseEnd: end,
    deposit: validAmount(data.deposit, 'dépôt', true),
    balance: validAmount(data.balance, 'solde', true),
    updatedAt: FieldValue.serverTimestamp()
  };
}

exports.createPropertyUser = onCall({ region: REGION, enforceAppCheck: false }, async request => {
  const admin = await requireAdmin(request);
  const d = request.data || {};
  const email = requiredString(d.email, 'adresse e-mail', 254).toLowerCase();
  const password = requiredString(d.password, 'mot de passe', 128);
  const displayName = requiredString(d.displayName, 'nom complet');
  const role = d.role === 'tenant' ? 'tenant' : requiredString(d.role, 'profil');
  if (!ROLES.includes(role)) throw new HttpsError('invalid-argument', 'Profil non reconnu.');
  if (password.length < 10) throw new HttpsError('invalid-argument', 'Le mot de passe temporaire doit contenir au moins 10 caractères.');
  const permissions = role === 'custom' ? { read: permissionList(d.read, DOCS, 'lecture'), write: permissionList(d.write, DOCS, 'modification'), tabs: permissionList(d.tabs, TABS, 'onglets') } : null;
  let userRecord;
  try {
    userRecord = await auth.createUser({ email, password, displayName, disabled: false });
    const profile = { tenantId: admin.tenantId, role, mustChangePassword: true, createdAt: FieldValue.serverTimestamp() };
    if (permissions) { profile.permissions = permissions; profile.profileLabel = requiredString(d.profileLabel || 'Profil personnalisé', 'libellé du profil'); }
    const batch = db.batch();
    batch.set(db.doc(`users/${userRecord.uid}`), profile);
    if (role === 'tenant') batch.set(db.doc(`tenants/${admin.tenantId}/occupants/${userRecord.uid}`), occupantData(d));
    await batch.commit();
    return { uid: userRecord.uid, email, role };
  } catch (error) {
    if (userRecord) await auth.deleteUser(userRecord.uid).catch(() => {});
    if (error instanceof HttpsError) throw error;
    if (error.code === 'auth/email-already-exists') throw new HttpsError('already-exists', 'Cette adresse e-mail possède déjà un compte.');
    throw new HttpsError('internal', error.message || 'Création du compte impossible.');
  }
});

exports.listPropertyUsers = onCall({ region: REGION, enforceAppCheck: false }, async request => {
  const admin = await requireAdmin(request);
  const snap = await db.collection('users').where('tenantId', '==', admin.tenantId).get();
  const users = await Promise.all(snap.docs.map(async doc => {
    const p = doc.data();
    let account = { disabled: false, email: '' };
    try { const u = await auth.getUser(doc.id); account = { disabled: u.disabled, email: u.email || '', displayName: u.displayName || '' }; }
    catch (_) { account = { disabled: true, email: '', displayName: '' }; }
    let occupant = {};
    if (p.role === 'tenant') {
      const o = await db.doc(`tenants/${admin.tenantId}/occupants/${doc.id}`).get();
      if (o.exists) occupant = o.data();
    }
    return { uid: doc.id, role: p.role || 'viewer', profileLabel: p.profileLabel || '', read: p.permissions?.read || [], write: p.permissions?.write || [], tabs: p.permissions?.tabs || [], displayName: account.displayName || occupant.displayName || p.displayName || '', localId: occupant.localId || '', rentAmount: occupant.rentAmount || 0, dueDay: occupant.dueDay || 1, leaseStart: occupant.leaseStart || '', leaseEnd: occupant.leaseEnd || '', deposit: occupant.deposit || 0, balance: occupant.balance || 0, email: account.email, disabled: account.disabled };
  }));
  users.sort((a, b) => (a.role === 'admin' ? -1 : b.role === 'admin' ? 1 : (a.email || '').localeCompare(b.email || '')));
  return { users };
});

exports.updatePropertyUser = onCall({ region: REGION, enforceAppCheck: false }, async request => {
  const admin = await requireAdmin(request);
  const d = request.data || {};
  const uid = requiredString(d.uid, 'identifiant utilisateur', 128);
  if (uid === admin.uid) throw new HttpsError('failed-precondition', 'Vous ne pouvez pas modifier votre propre profil depuis cet écran.');
  const userRef = db.doc(`users/${uid}`);
  const userSnap = await userRef.get();
  if (!userSnap.exists || userSnap.data().tenantId !== admin.tenantId) throw new HttpsError('not-found', 'Compte introuvable dans ce patrimoine.');
  const role = requiredString(d.role, 'profil');
  if (!ROLES.includes(role)) throw new HttpsError('invalid-argument', 'Profil non reconnu.');
  const batch = db.batch();
  const displayName = requiredString(d.displayName, 'nom complet');
  await auth.updateUser(uid, { displayName });
  const profile = { role, displayName, profileLabel: role === 'custom' ? requiredString(d.profileLabel || 'Profil personnalisé', 'libellé') : null, updatedAt: FieldValue.serverTimestamp() };
  if (role === 'custom') profile.permissions = { read: permissionList(d.read, DOCS, 'lecture'), write: permissionList(d.write, DOCS, 'modification'), tabs: permissionList(d.tabs, TABS, 'onglets') };
  else profile.permissions = FieldValue.delete();
  batch.update(userRef, profile);
  const occupantRef = db.doc(`tenants/${admin.tenantId}/occupants/${uid}`);
  if (role === 'tenant') batch.set(occupantRef, occupantData(d), { merge: true });
  await batch.commit();
  return { ok: true };
});

exports.setPropertyUserDisabled = onCall({ region: REGION, enforceAppCheck: false }, async request => {
  const admin = await requireAdmin(request);
  const d = request.data || {};
  const uid = requiredString(d.uid, 'identifiant utilisateur', 128);
  if (uid === admin.uid) throw new HttpsError('failed-precondition', 'Vous ne pouvez pas suspendre votre propre compte.');
  const profile = await db.doc(`users/${uid}`).get();
  if (!profile.exists || profile.data().tenantId !== admin.tenantId) throw new HttpsError('not-found', 'Compte introuvable dans ce patrimoine.');
  await auth.updateUser(uid, { disabled: d.disabled === true });
  await auth.revokeRefreshTokens(uid);
  return { ok: true, disabled: d.disabled === true };
});


exports.completeFirstLoginPasswordChange = onCall({ region: REGION, enforceAppCheck: false }, async request => {
  if (!request.auth) throw new HttpsError('unauthenticated', 'Connexion requise.');
  const password = requiredString(request.data?.password, 'nouveau mot de passe', 128);
  if (password.length < 10) throw new HttpsError('invalid-argument', 'Le mot de passe doit comporter au moins 10 caractères.');
  const ref = db.doc(`users/${request.auth.uid}`);
  const snap = await ref.get();
  if (!snap.exists || snap.data().mustChangePassword !== true) throw new HttpsError('failed-precondition', 'Aucun changement initial de mot de passe n’est requis.');
  await auth.updateUser(request.auth.uid, { password });
  await ref.update({ mustChangePassword: false, passwordChangedAt: FieldValue.serverTimestamp() });
  return { ok: true };
});
