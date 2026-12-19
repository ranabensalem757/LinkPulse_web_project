# LinkPulse — Backend Node.js / Express

API de supervision de **LinkPulse** (Node.js 22.13+, Express 5, SQLite intégré) : sondes DNS / TLS / HTTP, incidents, statistiques, authentification et données cloisonnées par utilisateur.

---

## 1. Démarrage rapide

```powershell
cd backend
npm install
copy .env.example .env      # puis adaptez les valeurs (voir ci-dessous)
npm start                   # http://localhost:3000
```

Les sondes tournent en arrière-plan (cycle toutes les 15 s ; chaque site a son propre intervalle, 10 s minimum).

### Tests

```powershell
npm test
```
La suite (`test/api.test.js` et `test/import.test.js`, 31 tests, `node:test` + `supertest`) démarre l'application en mémoire avec un dossier de données temporaire : **aucun serveur à lancer, aucun accès Internet requis**. Elle couvre l'authentification (cookie httpOnly, CSRF), l'isolation entre utilisateurs, l'anti-SSRF (dont le DNS rebinding), la validation, la réinitialisation de mot de passe, les courbes de latence (5 min → 7 j), les incidents et leurs alertes e-mail, la disponibilité hors sites en pause, la rétention des données, les courses critiques (site supprimé pendant un contrôle, inscriptions simultanées), les suppressions en cascade, l'annulation des transactions et l'import des anciens fichiers JSON.

La CI GitHub (`.github/workflows/ci.yml`) lance ces tests, ainsi que le lint, les tests et le build du frontend, à chaque push et pull request.

### Configuration (`.env`)

| Variable | Rôle |
|---|---|
| `PORT` | Port de l'API (défaut `3000`) |
| `CORS_ORIGIN` | Origines autorisées, séparées par des virgules (défaut `http://localhost:4200`) |
| `DATA_DIR` | Dossier de la base `linkpulse.db` (défaut : `backend/`) |
| `ALLOW_PRIVATE_TARGETS` | `true` autorise localhost/réseau privé comme cibles — **développement uniquement** |
| `TRUST_PROXY` | Nombre de reverse proxys de confiance (pour les limites de débit) |
| `COOKIE_SECURE` | Cookie de session réservé au HTTPS (défaut : `true` si `NODE_ENV=production`) |
| `ALERT_EMAILS` | `false` coupe les alertes e-mail (panne, reprise, certificat) — défaut `true` |
| `SMTP_HOST`, `SMTP_PORT`, `SMTP_SECURE`, `SMTP_USER`, `SMTP_PASS` | E-mails réels (réinitialisation + alertes). Sans SMTP : compte de test **Ethereal** (URL de prévisualisation dans la console) |

---

## 2. Endpoints

Préfixe `/api`. Les routes protégées exigent le **cookie de session** `lp_session` (httpOnly, posé à la connexion) — ou, pour un script, l'en-tête `Authorization: Bearer <valeur du cookie>`. Avec le cookie, toute requête qui modifie des données doit aussi porter l'en-tête `X-Requested-With` (protection CSRF). Les erreurs ont toujours la forme `{ "succes": false, "message": "…" }`.

| Méthode | Endpoint | Auth | Description |
|---|---|---|---|
| `GET` | `/health` | — | État du service |
| `POST` | `/inscription` | — | Création de compte (e-mail normalisé, mot de passe 8–128 car.) |
| `POST` | `/connexion` | — | Connexion (message d'erreur identique si le compte n'existe pas) |
| `POST` | `/oauth` | — | **Désactivé (501)** tant qu'un vrai flux OAuth 2.0 n'existe pas |
| `POST` | `/logout` | — | Révoque la session et efface le cookie |
| `GET` | `/me` | ✔ | Profil de l'utilisateur connecté |
| `POST` | `/send-reset-code` | — | Code à 6 chiffres par e-mail (réponse identique que le compte existe ou non) |
| `POST` | `/verify-reset-code` | — | Valide le code (5 essais max, usage unique), change le mot de passe, révoque les sessions |
| `GET` | `/dashboard/summary` | ✔ | Indicateurs globaux |
| `GET` | `/dashboard/latency?range=5m\|15m\|30m\|1h\|24h\|7d` | ✔ | Courbe de latence réelle des sites actifs, moyennée par tranche (30 s pour 5 min, 1 min pour 15/30 min, 2 min pour 1 h, 1 h pour 24 h, 6 h pour 7 j) |
| `GET` | `/dashboard/events` | ✔ | Journal d'événements (60 max par utilisateur) |
| `GET` | `/dashboard/export.csv` | ✔ | Export CSV (protégé contre l'injection de formules) |
| `GET` `POST` | `/sites` | ✔ | Liste (`?status=`, `?q=`) / ajout (50 sites max, URL validée) |
| `GET` `PATCH` `DELETE` | `/sites/:id` | ✔ | Détail / `name`, `isEnabled`, `checkIntervalSeconds` / suppression |
| `POST` | `/sites/:id/checks/run` | ✔ | Contrôle manuel immédiat |
| `GET` | `/sites/:id/checks` | ✔ | 200 derniers contrôles |
| `GET` | `/sites/:id/latency?range=` | ✔ | Courbe de latence du site |
| `GET` | `/incidents`, `/incidents/stats`, `/incidents/:id` | ✔ | Incidents, MTTR, disponibilité 24 h réelle |
| `GET` `POST` | `/diagnostics/sites/:id/latest` · `/run` | ✔ | Diagnostic DNS / HTTP / TLS |

> `GET /api/clients` (liste publique des comptes) et l'ancien `/api/oauth` (connexion sans mot de passe) ont été supprimés : c'étaient des failles.

---

## 3. Architecture

```text
backend/
├── server.js             # Point d'entrée : démarrage, cycle de sondes, maintenance horaire
├── src/
│   ├── config.js         # Variables d'environnement et constantes
│   ├── app.js            # Application Express (helmet, CORS, routes, erreurs)
│   ├── http.js           # Format d'erreur unique + limites de débit
│   ├── db.js             # Base SQLite : schéma versionné, transactions
│   ├── stockage.js       # Lecture / écriture des tables
│   ├── import-json.js    # Reprise des anciens fichiers JSON (une seule fois)
│   ├── auth.js           # Mots de passe, sessions (cookie httpOnly), codes de réinitialisation
│   ├── securite-cible.js # Anti-SSRF (validation + vérification à la connexion)
│   ├── sonde.js          # Sonde DNS / TLS / HTTP
│   ├── stats.js          # Agrégats horaires et courbes de latence
│   ├── supervision.js    # Incidents, événements, alertes, rétention, cycle
│   ├── mail.js           # E-mails (réinitialisation, alertes)
│   └── routes/           # auth.js, dashboard.js (tableau de bord + incidents), sites.js (sites + diagnostics)
├── test/                 # api.test.js (API), import.test.js (reprise des JSON)
├── .env.example          # Modèle de configuration
└── linkpulse.db          # (généré, ignoré par Git) base de données, avec ses fichiers -wal et -shm
```

**Persistance.** Une base SQLite, `linkpulse.db`, via le module `node:sqlite` intégré à Node (aucune dépendance).

| Table | Contenu |
|---|---|
| `users` | Comptes (`email` unique) |
| `sessions`, `reset_codes` | Jetons et codes, hachés uniquement |
| `sites` | Sites surveillés et leur état courant |
| `checks` | 200 derniers contrôles bruts par site |
| `hourly_stats` | Agrégats horaires, 30 jours |
| `incidents`, `incident_evidence` | Incidents et preuves horodatées |
| `events` | Journal (60 par utilisateur) ; conservé quand un site est supprimé |
| `diagnostics` | Dernier diagnostic par site |

- **Transactions** : le résultat d'une sonde est enregistré entièrement ou pas du tout ; les e-mails d'alerte ne partent qu'après la validation. Le code d'une transaction doit rester synchrone (aucun `await`).
- **Suppression en cascade** : supprimer un site supprime ses contrôles, statistiques, incidents et diagnostic.
- **Évolution du schéma** : ajouter une entrée à la fin de `MIGRATIONS` dans `src/db.js` ; elle est appliquée au démarrage suivant.
- **Sauvegarde** : arrêter le serveur puis copier `linkpulse.db`. Serveur en marche, les dernières écritures peuvent être dans `linkpulse.db-wal` : ne copiez pas le `.db` seul.

**Reprise des anciens fichiers JSON.** Au premier démarrage, `clients.json`, `donnees.json`, `sessions.json` et `resets.json` sont importés dans la base, puis renommés en `*.backup-<date>`. Si un fichier est illisible, rien n'est importé et le serveur refuse de démarrer, pour ne perdre aucune donnée. Les copies contiennent des mots de passe hachés : supprimez-les une fois l'import vérifié.

**Statistiques.** En plus des 200 derniers contrôles bruts par site, des agrégats **horaires conservés 30 jours** alimentent la disponibilité sur 30 jours et les courbes 24 h / 7 j (1 h utilise les contrôles bruts).

---

## 4. Sécurité

- **Mots de passe** : scrypt asynchrone (`scrypt2$sel$hash`), comparaison à temps constant, migration automatique des anciens hachages (SHA-256, `scrypt$`) à la connexion suivante.
- **Sessions** : jetons aléatoires de 256 bits, stockés **hachés** en base (survivent au redémarrage), durée 24 h, révoquées à la déconnexion et après une réinitialisation de mot de passe. Le jeton voyage dans un **cookie `httpOnly` + `SameSite=Strict`** (`Secure` en production) : le JavaScript de la page ne peut pas le lire, donc une faille XSS ne permet plus de le voler. Les modifications faites avec ce cookie exigent l'en-tête `X-Requested-With` (défense CSRF supplémentaire).
- **Codes de réinitialisation** : hachés et persistés en base (un redémarrage ne les annule plus), 10 min, 5 essais, usage unique.
- **Anti-énumération** : même réponse pour compte inconnu / mauvais mot de passe, et pour la demande de code de réinitialisation.
- **Anti-SSRF** : seules les URL `http(s)` sans identifiants sont acceptées ; l'adresse résolue ne doit pas être locale/privée (127/8, 10/8, 172.16/12, 192.168/16, 169.254/16, ::1, fc00::/7, …) ; les redirections sont suivies manuellement (5 max) et **chaque saut est revalidé**. **DNS rebinding bloqué** : l'adresse est revérifiée au moment même de la connexion (HTTP et TLS), via une résolution DNS contrôlée ; un DNS qui répondrait une adresse publique à la validation puis `127.0.0.1` à la requête est refusé.
- **Validation** : intervalle entier 10–86 400 s, nom 1–80 car., `isEnabled` booléen ; le **statut du site est décidé par le serveur**, jamais par le client.
- **Durcissement HTTP** : `helmet`, CORS restreint, corps JSON limité à 50 ko, limitation de débit (connexion/inscription, réinitialisation, contrôles manuels).

---

## 5. Supervision

- Sondes parallèles par lots de 20, `HEAD` avec repli `GET` (405/501), délai 6 s, mesure `performance.now()`.
- DNS chronométré, certificat TLS vérifié sur le port réel de l'URL.
- **3 échecs consécutifs** (ou 1 échec en contrôle manuel) → incident critique ; clôture automatique avec durée (MTTR) à la reprise.
- **Alertes e-mail** au propriétaire du site : panne, rétablissement (avec la durée), et certificat HTTPS qui expire dans 14 jours ou moins (une seule fois par certificat). Coupables avec `ALERT_EMAILS=false`.
- **Rétention** : les incidents résolus sont gardés 90 jours (200 max par utilisateur) ; les incidents en cours ne sont jamais supprimés.
- **Disponibilité globale** et courbe du tableau de bord : calculées sur les **sites actifs** uniquement (un site en pause ne fait plus baisser la moyenne).
- Un site en pause n'est pas sondé et son statut reste `paused`, même après un contrôle manuel.

---

## 6. Limitations connues

- SQLite convient à **un seul serveur** avec un disque persistant. Pour plusieurs instances, ou un hébergeur qui efface le disque au redémarrage, passer à PostgreSQL (accès asynchrone : `db.js`, `stockage.js` et leurs appelants seraient à adapter).
- Chaque contrôle HTTPS ouvre deux connexions (vérification du certificat, puis requête HTTP).
- Une seule sonde (« Tunis · Auto ») : pas encore de sondes multi-régions.
