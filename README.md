# Gestion locative — Application Android

Socle Android natif basé sur la page HTML fournie « Gestion locative · Émile Kouadio ». L'interface métier est embarquée dans une WebView Android sécurisée et communique avec Firebase Authentication / Cloud Firestore.

## Modules repris de la page source

- Tableau de bord et indicateurs du patrimoine
- Loyers, encaissements, reversements et exports
- Bâtiments et locaux
- Alertes et retards
- Dépenses, charges et travaux
- Finances
- Réglages, rapports, documents et sauvegarde/export

## Architecture technique

- Android natif : Kotlin + WebViewAssetLoader
- Interface : HTML / CSS / JavaScript embarqués dans `app/src/main/assets/index.html`
- Authentification : Firebase Authentication (e-mail / mot de passe)
- Données partagées : Cloud Firestore, isolées par patrimoine (`tenantId`)
- Autorisations : profil utilisateur, navigation filtrée et règles Firestore côté serveur

## Profils standards prévus

| Profil | Interface principale | Actions principales |
|---|---|---|
| Administrateur / Propriétaire (`admin`) | Tous les modules, réglages et finances | Tous droits |
| Gestionnaire immobilier (`manager`) | Vue globale, loyers, locaux, alertes, dépenses, finances | Gestion opérationnelle complète |
| Comptable (`accountant`) | Accueil, loyers, alertes, dépenses, finances | Saisie des encaissements, charges, travaux et reversements |
| Agent de recouvrement (`collector`) | Accueil, loyers, alertes, locaux | Saisie des paiements et suivi des retards |
| Maintenance / Travaux (`maintenance`) | Accueil, locaux, alertes, dépenses | Suivi et mise à jour des charges / travaux |
| Consultation (`viewer`) | Accueil, loyers, locaux, alertes, dépenses, finances | Lecture seule, tableau de bord simplifié |
| Personnalisé (`custom`) | Modules et indicateurs explicitement autorisés | Droits de lecture et d'écriture configurables |
| Locataire (`tenant`) | Espace personnel uniquement | Consultation du bail, du loyer, de ses paiements et création de demandes |

L'accueil est également adapté au profil : l'agent de recouvrement voit les encaissements et les restes à recouvrer ; la maintenance voit les dépenses et travaux ; le comptable voit les indicateurs financiers ; le profil consultation voit des indicateurs patrimoniaux sans tableau financier détaillé.

### Profils personnalisés

Le document Firestore `users/{UID}` doit contenir le profil de l'utilisateur. Exemple :

```json
{
  "tenantId": "patrimoine-emile",
  "role": "custom",
  "profileLabel": "Assistant de gestion",
  "permissions": {
    "read": ["bats", "locs", "pay", "chg"],
    "write": ["pay"],
    "tabs": ["accueil", "loyers", "locaux", "alertes"]
  }
}
```

- `read` : documents Firestore accessibles en lecture (`params`, `bats`, `locs`, `pay`, `chg`, `trv`, `bail`).
- `write` : documents modifiables.
- `tabs` : rubriques affichées dans l'application.
- `profileLabel` : libellé affiché dans l'espace utilisateur.

Pour un profil personnalisé, ces trois listes doivent être renseignées. Les permissions sont contrôlées dans l'interface **et** par les règles Firestore. Les règles serveur restent la sécurité effective.

## Espace locataire

Le rôle `tenant` dispose d’un écran séparé. Il ne lit jamais les données globales `rl/*`. Il accède uniquement à `tenants/{tenantId}/occupants/{UID}`, à son historique de paiements et à ses propres demandes.

Exemple de fiche locataire à créer :

```json
{
  "displayName": "Nom du locataire",
  "localId": "BAT-A / A-01",
  "rentAmount": 75000,
  "dueDay": 5,
  "leaseStart": "2026-01-01",
  "leaseEnd": "2026-12-31",
  "deposit": 150000,
  "balance": 0
}
```

Chemin : `tenants/{tenantId}/occupants/{UID}`. Le profil `users/{UID}` doit contenir le même `tenantId` et `role: "tenant"`. Les paiements personnels sont stockés dans `occupants/{UID}/payments/{paymentId}` avec `date`, `period`, `amount`, `status`. À ce stade, ils doivent être alimentés dans cette sous-collection : ils ne sont pas encore synchronisés automatiquement avec le grand livre global. Les demandes saisies par le locataire sont ajoutées dans `occupants/{UID}/requests`.

L'administrateur crée et modifie désormais les comptes depuis l'onglet **Accès utilisateurs** (visible uniquement au rôle `admin`). Il peut créer un locataire ou un collaborateur, renseigner le logement et les paramètres du bail, attribuer un profil, modifier les droits d'un profil personnalisé et suspendre/réactiver un compte.

Les opérations de création de compte Auth, de suspension et de changement initial de mot de passe passent par des **Cloud Functions** exécutées côté serveur. Le mot de passe temporaire est obligatoirement remplacé à la première connexion. Aucune clé Firebase Admin n'est embarquée dans l'application. Les fonctions vérifient que l'appelant est administrateur du même patrimoine. Les mises à jour de la fiche locataire sont également effectuées par ces fonctions. Les fonctions sont configurées dans la région `europe-west1`. Les paiements visibles dans l'espace locataire doivent encore être alimentés dans sa sous-collection `payments` ; la saisie actuelle dans le grand livre global n'est pas automatiquement répliquée à ce stade.

## Configuration Firebase indispensable

1. Créer un projet Firebase et une application Web dans ce projet.
2. Activer **Authentication > Sign-in method > Email/Password**.
3. Créer une base **Cloud Firestore**.
4. Copier les paramètres Firebase dans `app/src/main/assets/firebase-config.js`.
5. Déployer les règles avec `firebase deploy --only firestore:rules` (ou les publier dans Firestore > Rules).
6. Installer Node.js 20 et Firebase CLI, puis se connecter avec `firebase login`.
7. À la racine du projet, associer le projet Firebase avec `firebase use --add`.
8. Déployer les fonctions sécurisées avec `firebase deploy --only functions` depuis la racine (région `europe-west1`). Le déploiement des Cloud Functions peut nécessiter le forfait Firebase Blaze et un compte de facturation associé.
9. Créer manuellement le tout premier compte administrateur dans Firebase Authentication, puis créer son document `users/{UID}` dans Firestore avec `tenantId` et `role: "admin"`. C'est le compte bootstrap qui pourra ensuite créer les autres comptes dans l'application.
10. Ouvrir l'application avec ce compte administrateur : l'onglet **Accès utilisateurs** permet ensuite de gérer les collaborateurs et locataires.

Exemple de document initial `users/{UID}` pour le premier administrateur :

```json
{
  "tenantId": "patrimoine-emile",
  "role": "admin"
}
```

Ne jamais placer de clé de compte de service Firebase Admin dans l'application Android ou dans les assets Web. Ne jamais autoriser un utilisateur à modifier son propre rôle, son `tenantId` ou ses permissions depuis le client. Les fonctions vérifient le rôle `admin` dans Firestore avant toute opération d'administration.

## Compiler l'APK de test

1. Installer Android Studio récent avec Android SDK 35.
2. Ouvrir le dossier du projet dans Android Studio.
3. Laisser Gradle synchroniser les dépendances.
4. Configurer Firebase selon les étapes précédentes.
5. Lancer sur un émulateur ou un téléphone Android.
6. Pour un APK de test : **Build > Build Bundle(s) / APK(s) > Build APK(s)**.

Le projet fourni est un socle de développement. Il ne contient pas encore d'APK signé ou prêt pour publication Play Store.

## Recette avant mise en production

- Tester chaque profil avec des comptes distincts.
- Vérifier qu'un profil ne peut ni afficher un onglet interdit ni écrire dans un document non autorisé.
- Tester les modifications simultanées et les conflits de synchronisation.
- Vérifier les exports, documents, liens WhatsApp et sauvegardes sur appareils réels.
- Définir les procédures de sauvegarde, restauration, récupération de compte et révocation d'accès.
- Vérifier que chaque fiche locataire référence le bon logement et que le grand livre des loyers est synchronisé avec son historique personnel.
- Tester les fonctions avec des comptes non administrateurs pour confirmer qu'elles refusent toute opération privilégiée.
- Activer Firebase App Check avant une diffusion élargie et définir des quotas / alertes de facturation.
- Faire une recette métier sur des données de test avant d'importer les données réelles.

## Collections

Les données de la page source sont conservées dans `tenants/{tenantId}/rl/{nom}` : `params`, `bats`, `locs`, `pay`, `chg`, `trv`, `bail`.
