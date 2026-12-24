# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

## Commands

```bash
npm run dev       # Dev server on port 8080
npm run build     # Production build
npm run lint      # ESLint
npm run test      # Vitest (single run)
npm run test:watch
./deploy.sh       # Deploy to production (requires clean git state)
```

## Architecture

React 18 + TypeScript app with three independent dashboard sections for Karavel's IT inventory:

- **Siège et Groupes** → `src/pages/Index.tsx` → table `inventory_items`
- **Réseau Agences** → `src/pages/Agency.tsx` → table `agency_inventory`
- **ABcroisière** → `src/pages/Abcroisiere.tsx` → table `abcroisiere_inventory`

Each section follows the same pattern: a page component orchestrating stats cards, a data table, charts, and action modals. Components are scoped per section under `src/components/dashboard/`, `src/components/agency/`, `src/components/abcroisiere/`.

## Supabase

Client at `src/integrations/supabase/client.ts`, types in `src/integrations/supabase/types.ts`.
All data fetching goes through custom hooks in `src/hooks/` using TanStack React Query. Mutations invalidate their query key automatically. Batch upserts are used for imports (200 items/batch for siège, 500 for agencies).

## Authentication and Sensitive Actions

Access is gated by **Authelia** in front of Nginx, backed by Active Directory
(`in.karavel.com`). The portal is served at `/authelia` on the same vhost. Two AD
groups: `karinventaire-tech` grants access, `karinventaire-admin` grants the
destructive actions. See `deploy/authelia/README.md`.

The app learns who is connected through `GET /api/me` (`server/index.js`), which
echoes the `Remote-User` / `Remote-Groups` headers Authelia sets. Consume it via
`useMe()` / `useMeAsTechnician()` in `src/hooks/useMe.ts`. `uid` is the AD
`sAMAccountName` and matches both `src/lib/technicians.ts` ids and
`support_appointments.uid_technicien` — no mapping table.

Those headers are only trustworthy because Nginx **overwrites** any client-sent
`Remote-*` and because the API listens on `127.0.0.1` only. Never bind it to
`0.0.0.0`.

**Bulk-destructive actions** (Import, Reset) are reserved for
`karinventaire-admin`: wrap their trigger in `<AdminOnly>` and add
`if (!isAdmin) return <AdminRequired onClose={onClose} />;` inside the modal —
see `src/components/AdminOnly.tsx`. Route any new bulk action through this
pattern.

This is a guardrail against mistakes, **not a security boundary**: an
authenticated technician can still call PostgREST directly with the anon key
from the browser console. A real boundary would require routing writes through
the Express API, which can check `Remote-Groups` server-side.

## Téléphonie (Axialys)

Statistiques de la ligne du support IT, onglet `Support → Téléphonie`
(`src/components/support/SupportTelephonie.tsx`).

**Le point non-évident :** l'API Axialys (`api.axialys.com`, header
`Authorization: APIKey`) **ignore les paramètres de période** `dt` / `dt_end` et
ne renvoie que **le jour courant depuis minuit** (Europe/Paris) — sondé le
11/09/2026 à 11h16 : 3398 appels, tous du 11/09, le plus ancien à 00h36, rien de
la veille. `server/scripts/probe-axialys-window.js` rejoue la mesure.

L'historique n'est donc pas rejouable : il se **constitue** par les crons de
`server/index.js`, qui écrivent dans `axialys_calls`. Ils tournent **pendant la
journée** (toutes les heures, plus une passe de clôture à 23h58) — une ingestion
nocturne ne capturerait rien, ce qui a coûté les journées du 08 au 10/09/2026.
Une journée non capturée est perdue ; seul l'export CSV peut la rattraper.

Le rattrapage du passé se fait par export CSV du portail, via
`server/scripts/import-axialys-csv.js`. Cet export ne porte ni temps d'attente
ni post-appel (colonnes `source='csv'`, moyennes d'attente à `null`).

Variables d'environnement : `AXIALYS_TOKEN` (obligatoire, sinon l'ingestion est
désactivée), `AXIALYS_GROUP` (défaut `Support IT KVL`), `AXIALYS_TZ`,
`AXIALYS_CRON` (défaut `5 * * * *`), `AXIALYS_CRON_CLOSE` (défaut `58 23 * * *`).

La ligne de log d'une passe donne les ingérés **et** le total rendu avant filtre
(`30 appels ingérés sur 3398 rendus`) : c'est ce qui distingue une journée calme
d'une ingestion en panne, les deux affichant sinon le même zéro.

Le token voit **toute** la téléphonie Karavel, relation client sous-traitée
comprise : le filtre sur le groupe est appliqué à l'ingestion, jamais à
l'affichage. Les agents de la ligne sont l'équipe TSI, **distincte** de
`src/lib/technicians.ts`.

### Disponibilité des agents (états Axialys)

Bande « Agents joignables par la file » sous *Couverture par heure* : par heure,
la moyenne des agents prévus au planning TSI, connectés, et joignables
(connectés hors pause). Calcul dans `server/lib/axialysAvailability.js` (testé,
`src/test/axialysAvailability.test.ts`), tables `axialys_agent_status` et
`axialys_status_days`.

**À l'inverse des appels, cet historique se rejoue** : `POST /vm/calls/status`
respecte la période — mais exige `dt`/`dt_end` **et** `date`/`date_end`
ensemble (J, J+1), sinon 400 « check: date ». **Une session n'apparaît qu'à la
déconnexion** : le jour en cours rend « connecté 0 h ». D'où une passe de nuit
sur la veille (`AXIALYS_STATUS_CRON`, défaut `20 3 * * *`), qui rattrape aussi
les jours manqués des 7 derniers (`AXIALYS_STATUS_LOOKBACK`).

Toute pause rend l'agent injoignable, quel qu'en soit le motif. Le motif
(`infos`) est un code : `userN` = « Pause N+1 » du portail (vérifié le
05/10/2026 : Pause Dej → `user6`) ; `user15` = « Indisponible », posé à chaque
connexion et qu'il faut quitter à la main — un agent qui l'oublie est connecté
toute la journée sans que rien ne sonne. **Rien n'est affiché par agent** : on
mesure la ligne, pas les personnes (même principe que le rapport mensuel).
Le détail par agent se lit avec `server/scripts/probe-axialys-status.js`.

`axialys_status_days.fetched` (volume rendu avant filtre) distingue une journée
sans agent d'une journée non relevée ; seuls les jours à `fetched > 0` entrent
au dénominateur. Rattrapage d'une période (admin, vérifié côté serveur), sur le
serveur :
`curl -X POST 127.0.0.1:3001/api/axialys/status/ingest -H 'Remote-Groups: karinventaire-admin' -H 'Content-Type: application/json' -d '{"from":"2026-08-08","to":"2026-10-04"}'`

## Synchronisation de l'inventaire (ESET / OCS)

`inventory_items.windows_version` ne se saisit plus à la main : elle est reprise
aux outils par `syncInventory()` (`server/index.js`), que déclenchent une passe
de nuit et le bouton « Maj » du camembert *Versions Windows*.

**Le périmètre s'arrête à l'OS**, et ce n'est pas un choix : **ESET ne publie pas
le produit installé**. `activeProducts` et `deployedComponents` sont vides sur
les 904 devices, et son API REST n'expose que `/v1/devices` et
`/v1/device_groups` — 404 sur une douzaine d'autres ressources, sans le moindre
401/403, donc ce n'est pas une question de droits (sondé le 16/09/2026). La
colonne « Application de sécurité » de l'export de console vient de son moteur
de rapports, qui n'a pas d'équivalent REST. `eset_app` reste donc alimentée par
l'import Excel, et le camembert *Type app. ESET* n'a **volontairement pas** de
bouton « Maj ». Décision du 16/09/2026 : on n'y revient pas, la solution
antivirus doit changer.

**Lire `/v1/devices`, jamais `/v1/device_groups/{racine}/devices`.** Le premier
rend l'objet complet, OS compris ; le second ne rend que `displayName`,
`groupUuid` et `uuid`, ce qui obligeait à un appel de détail par poste — 700
allers-retours au lieu d'une page. Les deux couvrent le même parc. Le détail
unitaire ne sert plus qu'aux rares devices sans OS (2 sur 904).

**ESET d'abord, OCS en repli.** OCS n'a pas d'endpoint de masse — deux requêtes
par poste — et ne sert donc qu'aux machines absentes d'ESET, sous le plafond
`INVENTORY_SYNC_OCS_MAX` (150). Au-delà, la passe s'arrête et le dit : un parc
soudain absent d'ESET est une panne d'ESET, pas une invitation à lancer 700
recherches OCS.

**OCS ment parfois, de deux façons** (relevé le 12/11/2026), gérées dans
`server/lib/inventoryNormalize.js` (`latestOcsEntry`, `ocsHardwareOs`) :
une machine réinstallée garde son ancienne fiche au même nom, avec l'OS d'avant —
on prend la plus récemment inventoriée, jamais la première ; et certains postes
Windows 11 remontent « Microsoft Windows Vista » 6.2.9200 (version rendue à un
programme sans manifeste) — rejeté, la valeur en base est gardée.

**Les libellés sont normalisés**, dans `server/lib/inventoryNormalize.js` (le
seul morceau testable sans réseau — `src/test/inventoryNormalize.test.ts`).
ESET rend « Microsoft Windows 11 Pro », OCS « Microsoft Windows 11
Professionnel » : sans normalisation le camembert éclate en parts d'un poste.
Le hors-Windows est regroupé en « Linux » / « macOS », Zorin et Rocky compris —
ils sont apparus au premier relevé réel, un poste chacun.

**L'édition N est la seule gardée** (« Windows 11 N ») : ~590 postes sur 1248
dans OCS au 26/11/2026. Pro / Entreprise / Famille sont fondus. Les autres
inventaires ne sont pas synchronisés et portent le texte brut de l'import : le
front applique la même normalisation à l'affichage (`src/lib/windowsVersion.ts`,
badge `WindowsBadge`), tenue égale à celle du serveur par
`src/test/windowsVersion.test.ts`.

**Une valeur nulle n'est jamais écrite.** Un poste éteint depuis un mois sort des
outils ; effacer sa version remplacerait une donnée vieillie par une case vide.
La fraîcheur se lit sur `inventory_items.synced_at` (dernier rapprochement
*réussi*, pas dernière passe) et `sync_source`.

**Le piège, déjà payé sur Axialys :** une source en panne et un parc stable
rendent tous les deux « 0 mis à jour ». `inventory_sync_runs` enregistre donc
aussi `eset_devices`, le volume rendu AVANT rapprochement — 0 device est une
panne, 900 devices sans changement est un parc à jour. L'interface le dit aussi
(« ESET muet le … » sous le titre du camembert).

`POST /api/inventory/sync` vérifie `Remote-Groups` **côté serveur** : contrairement
aux autres actions de masse, celle-ci est une vraie barrière et pas seulement le
garde-fou `<AdminOnly>`, parce qu'elle transite par l'API Express.

Variables d'environnement : `ESET_URL` / `ESET_USER` / `ESET_PASS`, `OCS_URL` /
`OCS_USER` / `OCS_PASS`, `INVENTORY_SYNC_CRON` (défaut `30 2 * * *`),
`INVENTORY_SYNC_TZ` (défaut `Europe/Paris`), `INVENTORY_SYNC_OCS_MAX`.
Sans aucun identifiant, la synchro est désactivée et le dit au démarrage.

`server/scripts/probe-eset-fields.js` revérifie que la source tient ses
promesses : parc complet, OS toujours rempli, et ce que vaudrait le camembert
après normalisation.

Seul le siège est couvert ; `agency_inventory`, `province_inventory` et
`abcroisiere_inventory` suivront et partageront `inventory_sync_runs`
(colonne `table_name`).

## Localiser un collaborateur du réseau agences

`GET /api/ocs/user/:uid` rend les machines sur lesquelles un uid a ouvert une
session, d'après OCS, avec l'agence déduite de l'IP. Il s'exécute **en plus** des
inventaires dans la recherche rapide du support (`OcsUserResult.tsx`), pas
seulement quand ceux-ci ne rendent rien : un collaborateur peut avoir une ligne
au siège et une session relevée ailleurs, et c'est l'écart qui renseigne. Le
volet s'affiche avant le tableau — la correspondance est exacte sur l'uid, donc
plus sûre que les `ilike` des inventaires. L'appel n'est déclenché que si la
saisie ressemble à un identifiant (`looksLikeUid`), sinon chaque frappe
interrogerait OCS pour rien.

**Pourquoi ça ne peut pas venir des tables d'inventaire :** les collaborateurs
du réseau agences n'y sont **volontairement pas saisis**. Ils n'ont pas de poste
attribué et changent d'agence régulièrement — une ligne d'inventaire serait
fausse le mois suivant. Leur uid ne dit donc rien de leur localisation.

**Pourquoi pas ESET :** il est centré machine et n'expose aucun utilisateur
connecté, d'où le `loggedInUsers: null` de `/api/eset/computer`.

**OCS répond** parce que `hardware.USERID` porte la session ouverte au dernier
inventaire, et `IPADDR` l'adresse de la machine. `/computers/search?USERID=`
accepte bien ce critère : une requête, pas un parcours — le parcours complet du
parc prend 21 s pour 1177 machines (`server/scripts/probe-ocs-user.js`). `USERID`
est renseigné sur 1048 d'entre elles.

**L'agence vient du sous-réseau** (`server/lib/agencySubnet.js`, testé dans
`src/test/agencySubnet.test.ts`). `agency_inventory.sous_reseau` n'est affiché
nulle part dans l'interface et rien n'en garantit l'écriture : le rapprochement
accepte `10.12.145.0`, `10.12.145.0/24`, `10.12.145` et `10.12.145.x`, lit
`masque` quand il ressemble à un masque, et retombe sur /24 sinon. Le réseau le
plus spécifique gagne, sans quoi un /8 englobant répondrait à la place d'un /24
d'agence. L'agence est **toujours rendue avec le sous-réseau qui l'a désignée**,
pour qu'un rapprochement faux se voie au lieu de se deviner.

**Ce que la réponse vaut** — et l'interface le dit avant d'afficher la donnée :
c'est la session ouverte **au dernier inventaire**, pas une position en direct.
Quelqu'un qui a changé d'agence depuis apparaît encore à l'ancienne. L'âge est
affiché en clair et vire à l'ambre au-delà de quinze jours ; une IP de trois
semaines ne se tente pas.

La recherche OCS étant un `LIKE`, `dlelong` ramènerait `dlelong2` : la
correspondance exacte sur l'uid est revérifiée côté serveur avant de rendre quoi
que ce soit — le résultat sert à localiser une personne.

**Les écrans** de chaque machine s'affichent dans le même volet : section
`monitors` du détail `/computer/{id}`, déjà lu — aucune requête en plus. La
dalle des portables (ni modèle ni série) est filtrée dans
`server/lib/ocsMonitors.js` (testé, `src/test/ocsMonitors.test.ts`). Ce sont les
écrans branchés **au dernier inventaire** : les docks du parc (Dell WD15 / WD25)
sont en DisplayPort Alt Mode et laissent passer l'EDID — vérifié le 27/10/2026,
deux P2725H et leurs séries sur un portable docké. Un portable sans écran
externe a donc été inventorié hors dock. `usbdevices` n'est pas collecté par
l'agent ; `server/scripts/probe-ocs-monitors.js <uid>` rejoue le relevé.

## Rapport mensuel des techniciens

Le premier jour ouvré du mois à 8 h, chaque technicien régulier
(case « rapport mensuel » de `/gestion`, colonne `technicians.monthly_report` —
pas tous les techniciens, la table sert aussi au planning ; `MONTHLY_REPORT_TECHS`
la remplace s'il est posé) reçoit ses chiffres du mois précédent — tickets RT des
files `sos` + `sos-agences`, et téléphonie — avec une copie cachée au
responsable (`MONTHLY_REPORT_BCC`). Calcul et mise en forme dans
`server/lib/monthlyReport.js` (testé, `src/test/monthlyReport.test.ts`), lecture
des sources et envoi dans `index.js`.

**Le rapport compare à la moyenne de l'équipe et au mois précédent, jamais à un
collègue nommé ni par un rang** — décision du 05/10/2026. La moyenne ne compte
que les techniciens réguliers actifs du mois ; un technicien sans activité ne reçoit rien.

**Le lien RT ↔ Axialys est le champ `axialys` de `TECHNICIANS`** : le prénom
sous lequel la personne apparaît dans `op_name` (`Abdelrahim` = nehad, `Mahran` =
maabid). Sans lui, pas de partie téléphonie. Les manqués ne sont jamais
attribués à un agent, seulement à la ligne.

**Aucun mail plutôt qu'un mail faux :** une réponse RT non-200, ou zéro ticket
clos sur le mois, annule tout l'envoi. Piège déjà rencontré : `rtFieldSearch`
avec `fields=id` seul rend un en-tête sans tabulation, que `parseRTTsv` ne
reconnaît pas — les notes de difficulté disparaissaient sans erreur. Toujours au
moins deux colonnes.

Rejouer ou relire (admin, vérifié côté serveur) :
`GET /api/reports/monthly/preview?month=YYYY-MM[&tech=uid]` affiche le mail ;
`POST /api/reports/monthly/send {month?, tech?, redirectTo?}` envoie —
`redirectTo` détourne tous les rapports vers une adresse, sans copie cachée.

**Premier mois : septembre 2026** (`MONTHLY_REPORT_FIRST_MONTH`). Avant, ni
notes de difficulté ni téléphonie complète : rien d'antérieur ne s'envoie, et le
rapport de septembre n'affiche aucune comparaison avec août.

Variables : `MONTHLY_REPORT_BCC` (défaut `ext-favundo@karavel.com`, vide = pas de
copie), `MONTHLY_REPORT_CRON` (défaut `0 8 1-3 * *`, le code ne garde que le
premier jour ouvré), `MONTHLY_REPORT_TZ`, `MONTHLY_REPORT_DISABLED=1`.

## Techniciens

Table `technicians` (migration `20261027000000_add_technicians.sql`), gérée
depuis `/gestion` (`src/components/gestion/TechniciansManager.tsx`). `id` = login
AD. Écritures via `POST` / `DELETE /api/technicians`, admin **vérifié côté
serveur**. **Supprimer = archiver** (`active = false`) : le technicien quitte les
listes de choix et le rapport mensuel, mais rendez-vous et stats passés gardent
son libellé et sa couleur.

Front : `src/lib/technicians.ts` tient un registre chargé au démarrage
(`loadTechnicians()` dans `App.tsx`) ; `useTechnicians()` (actifs) pour les
listes, `getTechnicianById()` (archivés compris) pour l'affichage. Serveur :
l'objet `TECHNICIANS` est rechargé en place après chaque écriture. Les listes
codées en dur des deux côtés ne sont qu'un repli si la base est injoignable.

## Page /rdm (déménagement)

File RT **provisoire** `RDM`, ouverte le 23/11/2026 pour les suites du
déménagement. Page autonome `src/pages/Rdm.tsx` (lien dans la sous-nav Support),
servie par `GET /api/rt/rdm` (cache 60 s, `?refresh=1` le contourne). Tous les
tickets de la file en une requête, quel que soit l'état ; calcul dans
`server/lib/rtQueueOverview.js` (testé, `src/test/rtQueueOverview.test.ts`).
Délais en heures calendaires, rejets exclus des stats ; « par technicien » =
propriétaire RT. Variables : `RT_RDM_QUEUE` (défaut `RDM`), `RT_RDM_TTL_SEC`.

**Types de problème** (Wi-Fi, réseau, téléphonie…) : mots-clés sur le sujet
(poids 3) et le corps, dans `server/lib/rtCategorize.js` (testé,
`src/test/rtCategorize.test.ts`). Le corps est la transaction `Create` de
l'historique, **jamais l'accusé de réception de RT**, qui recopie le sujet et du
texte type. Signatures et citations sont écartées : un « Tél : 01… » ferait tout
passer en téléphonie. Chaque ticket porte les mots qui l'ont classé (survol dans
la liste). Un mauvais classement se corrige donc en ajoutant ou retirant un mot
de la liste, avec un test. Les corps sont gardés en mémoire du serveur et ne
sont jamais envoyés au navigateur.

À retirer (route, lien, endpoint) quand la file sera fermée.

## Profils LDAP (onglet Arrivées)

La RH crée le compte LDAP en même temps que le ticket : inactif, sans pseudo,
établissement ni renvoi, avec le seul alias prenom.nom. Le bouton « LDAP » d'une
arrivée ouvre `LdapProfileDialog.tsx` : on choisit un **compte modèle** et un
pseudo, l'aperçu montre ce qui sera ajouté, puis on applique. Routes
`GET /api/ldap/models`, `GET /api/ldap/plan`, `POST /api/ldap/apply`
(`server/index.js`) ; calcul du plan dans `server/lib/ldapProfile.js` (testé,
`src/test/ldapProfile.test.ts`).

**Les profils sont des comptes modèles tenus dans ldapadm** (`kvendeurfbk`,
`kvendeurpmvc`, filtre `LDAP_MODEL_FILTER`, défaut `(uid=kvendeur*)`), pas une
table : on en recopie groupes Unix, mailgroups et rôles. Quand les droits d'un
type de vendeur changent, on modifie le modèle à la main dans ldapadm — l'outil
le recopie tel quel (`rdm-users-rh` y est voulu). Alias et renvoi ne peuvent
pas vivre dans un compte : leurs règles sont dans `RULES` de `ldapProfile.js`.

**On ajoute, on ne retire rien.** Ce que la RH a mis est gardé, une valeur
différente est signalée. **Une seule exception, le pseudo** : en saisir un autre
que celui de la fiche le remplace (correction d'une erreur de saisie), et les
alias tirés de l'ancien — d'après n'importe quelle règle de `RULES` — partent
avec lui ; prenom.nom, `{login}@…` et les adresses ajoutées à la main restent.
Champ vide = pseudo actuel gardé. Le compte n'est **ni activé ni doté d'un mot de
passe** : c'est au technicien, ensuite, dans ldapadm. Le plan est recalculé
côté serveur avant d'écrire, et le groupe (`karinventaire-tech` ou `-admin`)
est vérifié côté serveur. Ouvert à tous les techniciens.

**Le compte d'écriture est un compte de service**, `cs-usr-manager`
(`LDAP_WRITE_UID`, ou `LDAP_WRITE_DN`, + `LDAP_WRITE_PASS`), validé DSI/RSI, aux
droits limités par ACI à `nickName`, `mailAlternateAddress`,
`mailForwardingAddress`, `deliveryMode` et à l'appartenance aux groupes. Un
compte personnel, même de technicien, n'a que la lecture. Connexion en LDAPS
(`LDAP_SERVER_URL`, défaut `ldaps://ldap.in.karavel.com:636`, cert
`*.in.karavel.com`) ; la lecture reste anonyme.

**Le piège payé le 23/12/2026 :** la fiche s'écrit en une seule modification
atomique, et le 389 DS ne nomme que le premier attribut refusé. Un seul droit
manquant (`deliveryMode`) a fait refuser pseudo, alias et renvoi en bloc, alors
que les groupes, écrits un par un, passaient. Avant de conclure, lancer
`server/scripts/probe-ldap-rights.js [uid]` : droits effectifs par attribut
(contrôle GetEffectiveRights), sans rien écrire, code 1 si un droit manque.
Réappliquer après correction est sans risque : les groupes déjà posés sont
reconnus, seul le manquant s'écrit.

## Demandes de logiciels (onglet Arrivées)

Le bouton « Logiciels » d'une arrivée ouvre `LogicielsDialog.tsx` : un ticket
RT par logiciel coché, dans la file de l'équipe qui le gère. Catalogue et
rédaction dans `server/lib/logicielsRequests.js` (testé,
`src/test/logicielsRequests.test.ts`), routes `GET` / `POST
/api/arrivees/:id/logiciels` (`server/index.js`), techniciens vérifiés côté
serveur. La case se coche quand les demandes sont créées.

- **Flag venteboo** → file `Paradox` (`RT_PARADOX_QUEUE`), objet « Demande de
  création de flag », corps UID / Pseudo / Nom / Prénom.
- **Catalogue produit** → pas de file RT : un mail à son responsable
  (`CATALOGUE_MAIL_TO`, défaut `sgal@karavel.com`), Nom / Prénom / UID, réponse
  et copie au technicien de l'arrivée. Il affirme « User déjà ajouté à sql
  prod » : rien ne le vérifie, la fenêtre le rappelle et montre le mail avant
  l'envoi. Un mail ne se retrouvant pas comme un ticket, sa date est gardée dans
  `arrivees_workflow.catalogue_mail_at` et bloque un second envoi ; sans la
  colonne (migration `20261224000000`, à passer à la main en prod), l'envoi est
  bloqué, le reste marche.
- **VPN** → file `Sysadmin` (`RT_SYSADMIN_QUEUE`), objet « Demande de creation de
  certifs vpn », UID seul. Facultatif : pour les portables Karavel.

Le bouton « Téléphone » ouvre la même fenêtre (`group="telephone"`,
`?group=telephone`) avec une seule demande, obligatoire et cochée d'avance :
**log téléphonique** → file `Telephonie` (**sans accents** dans RT,
`RT_TELEPHONIE_QUEUE`), objet « Demande de creation de log tel », corps UID /
Nom / Prénom / Pseudo / Service. Le pseudo y est facultatif : absent, sa ligne
est omise. Le **service se choisit dans une liste fermée** (`SERVICES_TEL`),
vérifiée côté serveur : celui de la RH ne suit pas cette liste, il est seulement
rappelé sous le choix.

**Le demandeur est le technicien de l'arrivée** (`arrivees_workflow.technicien`),
pas celui qui clique : les réponses de l'équipe lui arrivent. Sans technicien
choisi, rien ne part. Login, nom et prénom sont relus dans le ticket RH, le
pseudo dans le LDAP : sans pseudo, venteboo attend que le compte LDAP soit
complété.

**Pour les tickets, pas de table : RT est la seule source.** Chaque ticket est lié au ticket
d'arrivée (`RefersTo`, posé par `/ticket/<id>/links` après la création), et
c'est ce lien qui retrouve une demande déjà faite — une demande liée ne peut
pas être refaite. Si le lien échoue, la fenêtre le dit : il faut le poser à la
main, sinon la demande pourrait être doublée. En local, la lecture du
technicien exige le Supabase local (Docker).

## Key Utilities

- `src/lib/parseInventory.ts` — parses Excel files with flexible French/English column name mapping
- `src/lib/exportUtils.ts` — PDF (jsPDF) and Excel (XLSX) export
- `src/lib/zapierWebhook.ts` — Zapier webhook, URL persisted in localStorage

## Deployment

`deploy.sh` pushes to GitHub then SSHs into `karinventaire01.in.karavel.com` to pull, build, and restart PM2 (`karavundoboard-front`). The script requires a clean git working tree before running.
