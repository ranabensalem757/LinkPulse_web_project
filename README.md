# LinkPulse — Plateforme de Supervision & Observabilité Web

Plateforme full-stack de surveillance continue de disponibilité, de latence et de santé réseau (DNS, HTTP, TLS) développée avec **Angular 22** et **Node.js / Express**.

---

## 1. Fonctionnalités actuellement implémentées

### Moteur de supervision & diagnostic temps réel (`backend/src/`)
* **Exécution parallèle des sondes (`Promise.allSettled`)** : Vérification simultanée de tous les sites actifs toutes les 15 secondes sans blocage séquentiel en cas de panne ou de délai dépassé.
* **Requêtes HTTP optimisées & chronométrage haute précision** : Envoi de requêtes légères `HEAD` (avec repli automatique sur `GET` si le serveur renvoie `405` ou `501`), en-tête `User-Agent: LinkPulse-Monitor/1.0`, délai d'expiration de 6 secondes et mesure via `perf_hooks` (`performance.now()`).
* **Diagnostic réseau complet (DNS / HTTP / TLS)** :
  * Résolution DNS réelle (`dns.promises.lookup`) avec mesure de latence en millisecondes.
  * Vérification directe du certificat SSL/TLS sur le port `443` (validité et date exacte d'expiration).
  * Détection et catégorisation des erreurs (`DNS_RESOLUTION_FAILED`, `TIMEOUT`, `HTTP_4xx/5xx`).
* **Gestion intelligente des incidents (Règle des 3 échecs consécutifs)** :
  * Ouverture automatique d'un incident critique après **3 échecs consécutifs** en surveillance automatique (ou immédiatement lors d'un contrôle manuel).
  * Clôture automatique dès la reprise du service avec calcul de la durée d'indisponibilité (`MTTR`) et journalisation des preuves horodatées.
* **Base SQLite intégrée (`node:sqlite`)** : tables relationnelles, clés étrangères et transactions ; chaque résultat de sonde est enregistré en une seule fois (contrôle, statistiques, incident, événement) ou pas du tout. Les anciens fichiers JSON sont importés automatiquement au premier démarrage.
* **Statistiques réelles** : disponibilité sur 30 jours (sites actifs uniquement) et courbes **`5 min` / `15 min` / `30 min` / `1 h` / `24 h` / `7 j`** calculées à partir des horodatages (contrôles bruts pour les vues en minutes, agrégats horaires conservés 30 jours pour les autres).
* **Alertes e-mail** : panne, rétablissement (avec la durée) et certificat HTTPS qui expire dans 14 jours ou moins.
* **Rétention** : incidents résolus conservés 90 jours (200 max par utilisateur).
* **Protection anti-SSRF** : les cibles locales / privées et les redirections vers celles-ci sont refusées (sauf `ALLOW_PRIVATE_TARGETS=true` en développement), y compris par **DNS rebinding** (adresse revérifiée au moment de la connexion).

### Authentification & sécurité (`backend/src/auth.js`, `backend/src/routes/auth.js`)
* **Inscription & connexion** (`/api/inscription`, `/api/connexion`) : e-mail normalisé, mot de passe 8 caractères minimum, hachage **scrypt** asynchrone, messages d'erreur identiques pour éviter de deviner quels comptes existent.
* **Sessions persistantes en cookie `httpOnly`** (`SameSite=Strict`, `Secure` en production) : le jeton n'est plus lisible par le JavaScript de la page ; stocké haché en base (valable 24 h, révoqué à la déconnexion et après un changement de mot de passe). Protection CSRF par en-tête `X-Requested-With`.
* **Réinitialisation par code e-mail** (`/api/send-reset-code`, `/api/verify-reset-code`) : code à 6 chiffres, 10 minutes, usage unique, 5 essais maximum, conservé même après un redémarrage, via **Nodemailer** (SMTP réel ou compte de test Ethereal).
* **Durcissement** : `helmet`, CORS restreint, limitation de débit, validation de toutes les entrées, erreurs au format unique `{ succes: false, message }`.
* **Intégration continue** : `.github/workflows/ci.yml` lance les tests backend, ainsi que le lint, les tests et le build du frontend à chaque push.

### Console web Angular (`frontend/linkpulse-ui/`)
* **Rafraîchissement automatique** : le tableau de bord, la liste des sites, le détail d'un site et les incidents se mettent à jour toutes les 15 s ; une session expirée (401) renvoie proprement vers `/login`.
* **Interface responsive & accessible** : navigation latérale en tiroir et menu public mobile sous 768 px, tableaux défilants horizontalement, lien d'évitement, focus visible, attributs ARIA et prise en compte de `prefers-reduced-motion`.
* **États visuels animés** : squelettes shimmer au chargement, transitions de disponibilité, effets au survol et révélation progressive des sections de la page d'accueil.
* **Tableau de bord (`/dashboard`)** : Indicateurs clés en temps réel (disponibilité globale, latence moyenne, sites surveillés, incidents actifs), courbe de latence (de 5 minutes à 7 jours), état des services et export CSV du journal d'événements.
* **Sites surveillés (`/sites` & `/sites/:id`)** : Ajout d'URL avec test immédiat, mise en pause/reprise, suppression, historique détaillé des contrôles et courbe de latence par site (de 5 minutes à 7 jours).
* **Registre d'incidents (`/incidents`)** : Filtrage par statut, calcul du MTTR, chronologie des preuves horodatées et génération de rapport PDF côté client.
* **Diagnostic à la demande (`/diagnostic`)** : Analyse instantanée DNS, HTTP et TLS pour n'importe quel site enregistré.
* **Mode démonstration autonome (`/demo`)** : Navigation complète avec données simulées isolées sans appel au backend.

---

## 2. Structure du projet

```text
LinkPulse_web_project/
├── backend/
│   ├── src/                  # Code de l'API (config, auth, sonde, supervision, routes…)
│   ├── test/                 # Tests d'intégration (npm test)
│   ├── server.js             # Point d'entrée (démarrage + cycle de sondes)
│   └── .env.example          # Modèle de configuration
├── .github/workflows/ci.yml  # Intégration continue
├── frontend/
│   └── linkpulse-ui/         # Application Angular 22 (Signals, composants standalone, proxy API)
└── README.md
```
La base `backend/linkpulse.db` est créée au premier lancement et **ignorée par Git** (tout comme les anciens fichiers JSON et leurs copies `*.backup-*`).

---

## 3. Installation et lancement en local

### Prérequis
* **Node.js** 22.13+ et **npm** (SQLite est intégré à Node : rien d'autre à installer)
* **Angular CLI** (`npm install -g @angular/cli`)

### Étape 1 : Backend (`port 3000`)
```powershell
cd backend
npm install
copy .env.example .env     # optionnel : adapter la configuration
npm start
```
> Pour surveiller un site local pendant le développement (ex. `http://localhost:8080`), mettez `ALLOW_PRIVATE_TARGETS=true` dans `.env`.

### Étape 2 : Frontend (`port 4200`)
Dans un second terminal :
```powershell
cd frontend/linkpulse-ui
npm install
npm start
```
L'interface est accessible sur **`http://localhost:4200`** (`/api` est redirigé vers `http://127.0.0.1:3000` via `proxy.conf.json`).

### Étape 3 : Voir la base de données dans le terminal
Les données sont dans le fichier `backend/linkpulse.db`, créé au premier démarrage du backend. Il faut la commande `sqlite3` ([téléchargement](https://www.sqlite.org/download.html), paquet *sqlite-tools*). Dans un troisième terminal :
```powershell
cd backend

# Lister les tables
sqlite3 -readonly linkpulse.db ".tables"

# Comptes
sqlite3 -readonly -box linkpulse.db "SELECT name, email, created_at FROM users;"

# Sites surveillés
sqlite3 -readonly -box linkpulse.db "SELECT name, url, status, response_time_ms FROM sites ORDER BY seq DESC;"

# 10 derniers contrôles
sqlite3 -readonly -box linkpulse.db "SELECT s.name, c.checked_at, c.success, c.response_time_ms FROM checks c JOIN sites s ON s.id = c.site_id ORDER BY c.seq DESC LIMIT 10;"

# Incidents
sqlite3 -readonly -box linkpulse.db "SELECT id, site_name, status, started_at, duration_minutes FROM incidents ORDER BY seq DESC;"
```
Relancez une commande pour voir les nouvelles données. Les dates sont en UTC, et `-readonly` empêche toute modification accidentelle.

### Tests
```powershell
cd backend && npm test                      # 31 tests du backend
cd frontend/linkpulse-ui && npm test        # tests unitaires Angular (Vitest)
```

---

## 4. Routes API principales

| Méthode | Endpoint | Description |
| :--- | :--- | :--- |
| `POST` | `/api/inscription` | Création d'un compte utilisateur |
| `POST` | `/api/connexion` | Authentification par e-mail et mot de passe |
| `POST` | `/api/send-reset-code` | Envoi d'un code de réinitialisation à 6 chiffres (réponse identique si le compte n'existe pas) |
| `POST` | `/api/verify-reset-code` | Validation du code et mise à jour du mot de passe |
| `GET` | `/api/dashboard/summary` | Métriques globales du tableau de bord |
| `GET` | `/api/dashboard/latency` | Série de mesures de latence (`?range=5m\|15m\|30m\|1h\|24h\|7d`) |
| `GET` | `/api/dashboard/events` | Journal des événements récents |
| `GET` | `/api/dashboard/export.csv` | Export CSV du journal d'événements |
| `GET` / `POST` | `/api/sites` | Liste des sites ou ajout d'un site (URL validée, 50 max) avec sonde initiale |
| `PATCH` / `DELETE` | `/api/sites/:id` | Pause/reprise (`isEnabled`), renommage, intervalle, ou suppression d'un site |
| `POST` | `/api/sites/:id/checks/run` | Exécution d'un contrôle manuel immédiat |
| `GET` | `/api/incidents` | Liste des incidents (`stats` et `/:id` pour les preuves) |
| `POST` | `/api/diagnostics/sites/:id/run` | Lancement d'un diagnostic complet DNS / HTTP / TLS |

Pour le détail complet de l'API et de la sécurité, voir [`backend/README.md`](backend/README.md).
